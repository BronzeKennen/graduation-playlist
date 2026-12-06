import { json } from '@sveltejs/kit'
import { guestId, limitKey, requireSameOrigin } from '#lib/server/guards.js'
import { removeFor } from '#lib/server/guest-songs.js'
import { TRACK_ID, UnavailableError } from '#lib/server/playlist.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { SpotifyPaused } from '#lib/server/spotify.js'

const perMinute = createRateLimiter({ windowMs: 60_000, max: 10 })

/** @param {number} status @param {string} error @param {number} [retryAfter] */
const fail = (status, error, retryAfter) =>
  json({ error }, { status, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined })

/** POST /api/remove { trackId } → { songs, mineCount }. Only songs this guest added can be removed. */
export async function POST(event) {
  const { request } = event
  requireSameOrigin(event)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail(415, 'Expected JSON')
  const body = await request.json().catch(() => null)
  const trackId = body?.trackId
  if (typeof trackId !== 'string' || !TRACK_ID.test(trackId)) return fail(400, 'Invalid song')

  const client = limitKey(event)
  if (perMinute.blocked(client)) return fail(429, 'Slow down a little')
  perMinute.hit(client)

  try {
    const { removed, songs, mineCount } = await removeFor(guestId(event), trackId)
    if (!removed) return json({ error: 'You can only remove songs you added', songs, mineCount }, { status: 403 })
    return json({ songs, mineCount })
  } catch (err) {
    if (err instanceof UnavailableError) return fail(503, `Removing songs is off: ${err.message}`)
    if (err instanceof SpotifyPaused) return fail(503, err.message, err.seconds)
    console.error('[api/remove]', err instanceof Error ? err.message : err)
    return fail(502, 'Could not remove the song right now')
  }
}
