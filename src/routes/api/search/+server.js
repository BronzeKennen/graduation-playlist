import { json } from '@sveltejs/kit'
import { limitKey } from '#lib/server/guards.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { searchTracks, SpotifyPaused } from '#lib/server/spotify.js'

// Shorter searches match too much to be useful, and each costs a request to Spotify.
const MIN_LENGTH = 3
const MAX_LENGTH = 100
const MAX_LIMIT = 10

// Per guest, so one guest can't get the shared Spotify token rate-limited for everyone.
const searches = createRateLimiter({ windowMs: 60_000, max: 60 })

/** GET /api/search?q=<text>&limit=<1-10> → [{ id, name, artists, album, image, url, uri }] */
export async function GET(event) {
  const { url } = event
  const q = (url.searchParams.get('q') ?? '').trim()
  if (q.length < MIN_LENGTH) return json([])
  if (q.length > MAX_LENGTH) return json({ error: 'Query too long' }, { status: 400 })

  const client = limitKey(event)
  const wait = searches.blocked(client)
  if (wait) return json({ error: 'Too many searches, slow down' }, { status: 429, headers: { 'Retry-After': String(wait) } })
  searches.hit(client)

  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 8, 1), MAX_LIMIT)

  try {
    // Not cancelled when the guest types on: the results are kept for whoever searches the same.
    const tracks = await searchTracks(q, limit)
    // The server keeps results for 10 minutes; the browser may too.
    return json(tracks, { headers: { 'Cache-Control': 'private, max-age=600' } })
  } catch (err) {
    if (err instanceof SpotifyPaused) return json({ error: err.message }, { status: 503, headers: { 'Retry-After': String(err.seconds) } })
    console.error('[api/search]', err instanceof Error ? err.message : err)
    return json({ error: 'Search unavailable' }, { status: 502 })
  }
}
