import { Router } from 'express'
import type { Request, Response } from 'express'
import { CACHE_MS, SOURCE_LABELS, SOURCE_URLS, getLiveWaits } from '../services/liveWaits'

const router = Router()

// GET /api/live-waits: every ER wait the supported hospital systems post,
// keyed by CMS ID on the client. Cached at the CDN so the hospitals' sites
// are read at most about once per cache period, however busy this site gets.
router.get('/', async (_req: Request, res: Response) => {
  try {
    const data = await getLiveWaits()
    const seconds = CACHE_MS / 1000
    res.set('Cache-Control', `public, max-age=60, s-maxage=${seconds}, stale-while-revalidate=${seconds}`)
    res.json({
      ...data,
      sources: (Object.keys(SOURCE_URLS) as (keyof typeof SOURCE_URLS)[]).map(id => ({ id, label: SOURCE_LABELS[id], url: SOURCE_URLS[id] })),
    })
  } catch (err) {
    console.error(err)
    res.status(502).json({ error: 'Failed to load live wait times' })
  }
})

export default router
