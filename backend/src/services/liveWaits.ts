// Live ER waits that hospitals post on their own websites. There is no
// official U.S. feed, so this covers only the systems that publish one in a
// form we can read: Northwell (every 15 min) and NYU Langone (every 5 min).
// These measure time to first contact with a clinician, not the whole visit,
// so they are shown next to CMS's OP_18b median and never mixed into scores.

export const SOURCE_URLS = {
  northwell: 'https://www.northwell.edu/wait-times',
  nyu: 'https://nyulangone.org/care-services/emergency-care',
} as const
export type Source = keyof typeof SOURCE_URLS

export const SOURCE_LABELS: Record<Source, string> = {
  northwell: 'Northwell Health',
  nyu: 'NYU Langone Health',
}

// Waits above this are treated as feed glitches (Northwell once posted 7,571 min).
export const MAX_PLAUSIBLE_MINUTES = 720
export const CACHE_MS = 10 * 60_000
const FETCH_TIMEOUT_MS = 8_000

export interface LiveWait {
  facilityId: string // CMS ID the campus reports under
  campus: string     // ER site name as we show it
  address: string
  minutes: number
  source: Source
  sourceUrl: string
  asOf: string       // when the source rendered the number, or when we fetched it
}

export interface LiveWaits {
  fetchedAt: string
  waits: LiveWait[]
  failed: Source[] // sources that couldn't be read this time
}

// Each ER campus we know about, keyed by the source's own name for it, mapped
// to the CMS ID its scores are reported under (several campuses share one).
// A location missing here is skipped rather than guessed at.
interface Campus { facilityId: string; campus: string; address: string }

export const NORTHWELL_CAMPUSES: Record<string, Campus> = {
  'North Shore University Hospital': { facilityId: '330106', campus: 'North Shore University Hospital', address: '300 Community Dr, Manhasset' },
  'Long Island Jewish Medical Center': { facilityId: '330195', campus: 'LIJ Medical Center', address: '270-05 76th Ave, New Hyde Park' },
  'Long Island Jewish Forest Hills': { facilityId: '330195', campus: 'LIJ Forest Hills', address: '102-01 66th Rd, Forest Hills' },
  'Long Island Jewish Valley Stream': { facilityId: '330195', campus: 'LIJ Valley Stream', address: '900 Franklin Ave, Valley Stream' },
  'Lenox Hill Hospital': { facilityId: '330119', campus: 'Lenox Hill Hospital', address: '100 E 77th St, New York' },
  'Northwell Greenwich Village Hospital': { facilityId: '330119', campus: 'Greenwich Village Hospital', address: '30 Seventh Ave, New York' },
  'Staten Island University Hospital – Ocean Breeze (north)': { facilityId: '330160', campus: 'SIUH Ocean Breeze (north)', address: '475 Seaview Ave, Staten Island' },
  "Staten Island University Hospital – Prince's Bay (south)": { facilityId: '330160', campus: "SIUH Prince's Bay (south)", address: '375 Seguine Ave, Staten Island' },
  'Glen Cove Hospital': { facilityId: '330181', campus: 'Glen Cove Hospital', address: '101 St Andrews Ln, Glen Cove' },
  'Plainview Hospital': { facilityId: '330331', campus: 'Plainview Hospital', address: '888 Old Country Rd, Plainview' },
  'Syosset Hospital': { facilityId: '330331', campus: 'Syosset Hospital', address: '221 Jericho Tpke, Syosset' },
  'Huntington Hospital': { facilityId: '330045', campus: 'Huntington Hospital', address: '270 Park Ave, Huntington' },
  'South Shore University Hospital': { facilityId: '330043', campus: 'South Shore University Hospital', address: '301 E Main St, Bay Shore' },
  'Mather Hospital': { facilityId: '330185', campus: 'Mather Hospital', address: '75 N Country Rd, Port Jefferson' },
  'Peconic Bay Medical Center': { facilityId: '330107', campus: 'Peconic Bay Medical Center', address: '1 Heroes Way, Riverhead' },
  'Northern Westchester Hospital': { facilityId: '330162', campus: 'Northern Westchester Hospital', address: '400 E Main St, Mount Kisco' },
  'Phelps Memorial Hospital': { facilityId: '330261', campus: 'Phelps Hospital', address: '701 N Broadway, Sleepy Hollow' },
}

// NYU's locations are keyed by street address: its page titles vary more.
export const NYU_CAMPUSES: Record<string, Campus> = {
  '570 First Avenue': { facilityId: '330214', campus: 'NYU Langone – Perelman Center (Manhattan)', address: '570 First Ave, New York' },
  '150 55th Street': { facilityId: '330214', campus: 'NYU Langone Hospital – Brooklyn', address: '150 55th St, Brooklyn' },
  '70 Atlantic Avenue': { facilityId: '330214', campus: 'NYU Langone – Cobble Hill', address: '70 Atlantic Ave, Brooklyn' },
  '259 First Street': { facilityId: '330214', campus: 'NYU Langone Hospital – Long Island', address: '259 First St, Mineola' },
}

// Names arrive with a mojibake'd or real en dash depending on encoding.
const normalizeName = (s: string) => s.replace(/\s*(?:�|–|—|-)\s*/g, ' – ').replace(/\s+/g, ' ').trim()
const CAMPUS_BY_NAME = new Map(Object.entries(NORTHWELL_CAMPUSES).map(([k, v]) => [normalizeName(k), v]))

const plausible = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_PLAUSIBLE_MINUTES

// Northwell embeds its map data as `mapLocations[templateIndex] = [...]`
// script blocks; each hospital appears in more than one block.
export function parseNorthwell(html: string, fetchedAt: string): LiveWait[] {
  const out = new Map<string, LiveWait>()
  for (const m of html.matchAll(/mapLocations\[templateIndex\]\s*=\s*(\[[\s\S]*?\]);\s*\n/g)) {
    let records: any[]
    try {
      records = JSON.parse(m[1])
    } catch {
      continue
    }
    for (const r of records) {
      const header = r?.wait_time_header
      if (header?.location_type !== 'hospital' || header.status !== 'open') continue
      const campus = CAMPUS_BY_NAME.get(normalizeName(String(header.location ?? '')))
      const minutes = r?.wait_time?.numeric
      if (!campus || !plausible(minutes) || out.has(campus.campus)) continue
      out.set(campus.campus, { ...campus, minutes, source: 'northwell', sourceUrl: SOURCE_URLS.northwell, asOf: fetchedAt })
    }
  }
  return [...out.values()]
}

// NYU renders each location as a tile: title, address, then the wait number
// and a `<!-- Rendered <ISO time> -->` comment.
export function parseNyu(html: string, fetchedAt: string): LiveWait[] {
  const out = new Map<string, LiveWait>()
  const tiles = html.split('our-locations__location-title').slice(1)
  for (const tile of tiles) {
    const address = tile.match(/our-locations__address-details">\s*([^<]+?)\s*</)?.[1] ?? ''
    const key = Object.keys(NYU_CAMPUSES).find(k => address.startsWith(k))
    const number = tile.match(/our-locations__wait-time-number">\s*(\d+)\s*</)?.[1]
    if (!key || number === undefined) continue
    const minutes = Number(number)
    const campus = NYU_CAMPUSES[key]
    if (!plausible(minutes) || out.has(campus.campus)) continue
    const rendered = tile.match(/<!--\s*Rendered\s+(\S+)\s*-->/)?.[1]
    const asOf = rendered && !Number.isNaN(Date.parse(rendered)) ? new Date(rendered).toISOString() : fetchedAt
    out.set(campus.campus, { ...campus, minutes, source: 'nyu', sourceUrl: SOURCE_URLS.nyu, asOf })
  }
  return [...out.values()]
}

const PARSERS: Record<Source, (html: string, fetchedAt: string) => LiveWait[]> = {
  northwell: parseNorthwell,
  nyu: parseNyu,
}

async function fetchPage(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'HospitalRanker/1.0 (+https://hospital-ranker.vercel.app)', Accept: 'text/html' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  return res.text()
}

// A source that fails can fall back to its last good read for this long; the
// waits keep their original asOf, so the page shows how old they are.
export const STALE_LIMIT_MS = 45 * 60_000

export type LastGood = Partial<Record<Source, { at: number; waits: LiveWait[] }>>

// Every source is read in parallel; one failing (or parsing to nothing,
// which usually means the page changed or a bot check answered) doesn't hide
// the others. Sites behind bot protection sometimes refuse a request; we
// don't try to get around that, we just reuse the last good read for a while.
export async function loadLiveWaits(
  get: (url: string) => Promise<string> = fetchPage,
  now = () => new Date(),
  lastGood: LastGood = {}
): Promise<LiveWaits> {
  const at = now()
  const fetchedAt = at.toISOString()
  const sources = Object.keys(SOURCE_URLS) as Source[]
  const results = await Promise.allSettled(sources.map(async s => PARSERS[s](await get(SOURCE_URLS[s]), fetchedAt)))
  const waits: LiveWait[] = []
  const failed: Source[] = []
  results.forEach((r, i) => {
    const source = sources[i]
    if (r.status === 'fulfilled' && r.value.length > 0) {
      waits.push(...r.value)
      lastGood[source] = { at: at.getTime(), waits: r.value }
      return
    }
    failed.push(source)
    console.error(`live waits: ${source}`, r.status === 'rejected' ? String(r.reason) : 'no locations parsed')
    const previous = lastGood[source]
    if (previous && at.getTime() - previous.at <= STALE_LIMIT_MS) waits.push(...previous.waits)
  })
  return { fetchedAt, waits, failed }
}

// One in-flight or recent load per instance; the CDN caches the response too.
let cached: { at: number; value: Promise<LiveWaits> } | null = null
const lastGood: LastGood = {}

export function getLiveWaits(): Promise<LiveWaits> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  const value = loadLiveWaits(fetchPage, () => new Date(), lastGood)
  cached = { at: Date.now(), value }
  value.catch(() => { cached = null })
  return value
}
