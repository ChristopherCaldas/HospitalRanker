import type { LiveWait, LiveWaits } from '../types'

// Matches the server's STALE_LIMIT_MS: older numbers aren't shown at all.
export const MAX_AGE_MINUTES = 45

export const minutesAgo = (iso: string, now: number) => Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))

// Fresh waits grouped by CMS ID, campuses in the order the sources list them.
export function waitsByHospital(data: LiveWaits | null, now: number): Map<string, LiveWait[]> {
  const byId = new Map<string, LiveWait[]>()
  for (const w of data?.waits ?? []) {
    if (Number.isNaN(Date.parse(w.asOf)) || minutesAgo(w.asOf, now) > MAX_AGE_MINUTES) continue
    byId.set(w.facilityId, [...(byId.get(w.facilityId) ?? []), w])
  }
  return byId
}

export const formatWait = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`

export const formatAge = (minutes: number) => (minutes <= 1 ? 'just now' : `${minutes} min ago`)

export const SOURCE_NAMES: Record<LiveWait['source'], string> = {
  northwell: 'Northwell Health',
  nyu: 'NYU Langone Health',
}
