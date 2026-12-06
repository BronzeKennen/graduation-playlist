import { json } from '@sveltejs/kit'
import { limitKey } from '#lib/server/guards.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { searchTracks, SpotifyError } from '#lib/server/spotify.js'

const MIN_LENGTH = 2
const MAX_LENGTH = 100
const MAX_LIMIT = 10

// Per guest, so one guest can't get the shared Spotify token rate-limited for everyone.
const searches = createRateLimiter({ windowMs: 60_000, max: 60 })

/** GET /api/search?q=<text>&limit=<1-10> → [{ id, name, artists, album, image, url, uri }] */
export async function GET(event) {
  const { url, request } = event
  const q = (url.searchParams.get('q') ?? '').trim()
  if (q.length < MIN_LENGTH) return json([])
  if (q.length > MAX_LENGTH) return json({ error: 'Query too long' }, { status: 400 })

  const client = limitKey(event)
  const wait = searches.blocked(client)
  if (wait) return json({ error: 'Too many searches, slow down' }, { status: 429, headers: { 'Retry-After': String(wait) } })
  searches.hit(client)

  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 8, 1), MAX_LIMIT)

  try {
    const tracks = await searchTracks(q, limit, request.signal)
    // Let the browser reuse identical searches for a minute.
    return json(tracks, { headers: { 'Cache-Control': 'private, max-age=60' } })
  } catch (err) {
    if (err instanceof SpotifyError) {
      console.error('[api/search]', err.message)
      const headers = err.retryAfter ? { 'Retry-After': err.retryAfter } : undefined
      return json({ error: err.status === 429 ? 'Too many searches, slow down' : 'Search unavailable' }, { status: err.status, headers })
    }
    // The browser cancelled (user kept typing); nobody is waiting for an answer.
    if (err instanceof Error && err.name === 'AbortError') return new Response(null, { status: 499 })
    throw err
  }
}
