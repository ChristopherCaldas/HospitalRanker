import { describe, expect, it, vi } from 'vitest'
import { SOURCE_URLS, STALE_LIMIT_MS, loadLiveWaits, parseNorthwell, parseNyu, type LastGood } from '../src/services/liveWaits'

const AT = '2026-12-01T01:00:00.000Z'

// Trimmed copies of the real page structures.
const northwellRecord = (location: string, numeric: unknown, over: Record<string, unknown> = {}) => ({
  wait_time_header: { status: 'open', location, location_type: 'hospital', ...over },
  wait_time: { display_style: 'estimate', numeric, wait_text: 'm' },
})
const northwellPage = (...blocks: unknown[][]) =>
  blocks.map(b => `<script>\n  mapLocations[templateIndex] = ${JSON.stringify(b)};\n</script>`).join('\n')

const nyuTile = (title: string, address: string, minutes: string | null, rendered = '2026-11-30T19:55:01-05:00') => `
  <h5 class="our-locations__location-title">\n    ${title}\n</h5>
  <p class="our-locations__address-details">\n        ${address}\n    </p>
  ${minutes === null ? '' : `<span class="our-locations__wait-time-number">${minutes}</span> Minutes*`}
  <!-- Rendered ${rendered} -->`

describe('parseNorthwell', () => {
  it('maps open hospital ERs to CMS IDs, once each, and skips glitches, labs, closed and unknown sites', () => {
    const html = northwellPage(
      [
        northwellRecord('Lenox Hill Hospital', 53),
        northwellRecord('Northwell Greenwich Village Hospital', 12),
        northwellRecord('North Shore University Hospital', 7571),
        northwellRecord('Northwell Labs at Astoria', 4, { location_type: 'lab' }),
        northwellRecord('Glen Cove Hospital', 6, { status: 'closed' }),
        northwellRecord('Brand New Hospital', 20),
        northwellRecord('Plainview Hospital', 'N/A'),
      ],
      // Hospitals repeat in a second block, and the en dash arrives as U+FFFD.
      [northwellRecord('Lenox Hill Hospital', 99), northwellRecord("Staten Island University Hospital � Prince's Bay (south)", 5)]
    )
    const waits = parseNorthwell(html, AT)
    expect(waits.map(w => [w.facilityId, w.campus, w.minutes])).toEqual([
      ['330119', 'Lenox Hill Hospital', 53],
      ['330119', 'Greenwich Village Hospital', 12],
      ['330160', "SIUH Prince's Bay (south)", 5],
    ])
    expect(waits[0]).toMatchObject({ source: 'northwell', sourceUrl: SOURCE_URLS.northwell, asOf: AT })
  })

  it('survives a broken script block', () => {
    const html = 'mapLocations[templateIndex] = [{not json];\n' + northwellPage([northwellRecord('Huntington Hospital', 39)])
    expect(parseNorthwell(html, AT)).toHaveLength(1)
  })
})

describe('parseNyu', () => {
  it('reads each tile by address and uses its rendered time', () => {
    const html = [
      nyuTile('Ronald O. Perelman Center for Emergency Services', '570 First Avenue, New York, NY, 10016', '11'),
      nyuTile('Emergency Department at NYU Langone Hospital�Brooklyn', '150 55th Street, Brooklyn, NY, 11220', '10'),
      nyuTile('Some Other Site', '1 Elsewhere Road, New York, NY, 10001', '5'),
      nyuTile('Emergency Department at NYU Langone Hospital�Long Island', '259 First Street, Mineola, NY, 11501', null),
    ].join('\n')
    const waits = parseNyu(html, AT)
    expect(waits.map(w => [w.campus, w.minutes])).toEqual([
      ['NYU Langone – Perelman Center (Manhattan)', 11],
      ['NYU Langone Hospital – Brooklyn', 10],
    ])
    expect(waits[0]).toMatchObject({ facilityId: '330214', asOf: '2026-12-01T00:55:01.000Z' })
  })

  it('falls back to the fetch time without a rendered stamp', () => {
    const html = nyuTile('Cobble Hill', '70 Atlantic Avenue, Brooklyn, NY, 11201', '21', 'garbage')
    expect(parseNyu(html, AT)[0].asOf).toBe(AT)
  })
})

describe('loadLiveWaits', () => {
  const pages: Record<string, string> = {
    [SOURCE_URLS.northwell]: northwellPage([northwellRecord('Huntington Hospital', 39)]),
    [SOURCE_URLS.nyu]: nyuTile('Perelman', '570 First Avenue, New York, NY, 10016', '11'),
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})

  it('combines sources and reports the ones that fail or parse to nothing', async () => {
    const ok = await loadLiveWaits(async url => pages[url], () => new Date(AT))
    expect(ok).toMatchObject({ fetchedAt: AT, failed: [] })
    expect(ok.waits).toHaveLength(2)

    const partial = await loadLiveWaits(
      async url => { if (url === SOURCE_URLS.northwell) throw new Error('403'); return '<html>redesigned</html>' },
      () => new Date(AT)
    )
    expect(partial).toEqual({ fetchedAt: AT, waits: [], failed: ['northwell', 'nyu'] })
  })

  it('reuses a failed source\'s last good read until it is too old', async () => {
    const lastGood: LastGood = {}
    const t0 = new Date(AT).getTime()
    await loadLiveWaits(async url => pages[url], () => new Date(t0), lastGood)

    const blocked = async (url: string) => { if (url === SOURCE_URLS.northwell) throw new Error('403'); return pages[url] }
    const soon = await loadLiveWaits(blocked, () => new Date(t0 + 20 * 60_000), lastGood)
    expect(soon.failed).toEqual(['northwell'])
    expect(soon.waits.find(w => w.source === 'northwell')).toMatchObject({ minutes: 39, asOf: AT })

    const late = await loadLiveWaits(blocked, () => new Date(t0 + STALE_LIMIT_MS + 60_000), lastGood)
    expect(late.waits.some(w => w.source === 'northwell')).toBe(false)
  })
})
