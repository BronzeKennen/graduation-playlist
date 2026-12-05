import { json } from '@sveltejs/kit'
import { guestId, partyPasscodeProblem, requireSameOrigin } from '#lib/server/guards.js'
import { addFor, MAX_SONGS_PER_GUEST } from '#lib/server/guest-songs.js'
import { TRACK_ID, UnavailableError } from '#lib/server/playlist.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { SpotifyError } from '#lib/server/spotify.js'

// Per device, on top of the 3 slots: one song every 5 seconds, at most 10 an
// hour (so removing and re-adding can't flood the playlist).
const perBurst = createRateLimiter({ windowMs: 5_000, max: 1 })
const perHour = createRateLimiter({ windowMs: 60 * 60_000, max: 10 })

/** @param {number} status @param {string} error @param {number} [retryAfter] */
const fail = (status, error, retryAfter) =>
  json({ error }, { status, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined })

/** POST /api/add { trackId, passcode? } → { added, songs, mineCount } (added is false if it was already there) */
export async function POST(event) {
  const { request, getClientAddress } = event
  requireSameOrigin(event)
  // JSON only: browsers can't send it cross-site without permission we never give.
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail(415, 'Expected JSON')
  const body = await request.json().catch(() => null)
  const trackId = body?.trackId
  if (typeof trackId !== 'string' || !TRACK_ID.test(trackId)) return fail(400, 'Invalid song')

  const client = getClientAddress()
  const passcode = partyPasscodeProblem(body.passcode, client)
  if (passcode) return fail(passcode.status, passcode.error, passcode.retryAfter)

  const wait = perBurst.blocked(client) || perHour.blocked(client)
  if (wait) return fail(429, `Slow down: you can add another song in ${wait < 120 ? `${wait} s` : `${Math.ceil(wait / 60)} min`}.`, wait)

  try {
    const { result, songs, mineCount } = await addFor(guestId(event), trackId)
    if (result === 'full') return fail(409, `You've already added ${MAX_SONGS_PER_GUEST} songs. Remove one of yours to add another.`)
    if (result === 'unknown') return fail(404, 'Spotify does not know that song')
    if (result === 'added') {
      perBurst.hit(client)
      perHour.hit(client)
    }
    return json({ added: result === 'added', songs, mineCount })
  } catch (err) {
    if (err instanceof UnavailableError) return fail(503, `Adding songs is off: ${err.message}`)
    if (err instanceof SpotifyError && err.status === 429) return fail(429, 'Spotify is busy, try again in a minute')
    console.error('[api/add]', err instanceof Error ? err.message : err)
    return fail(502, 'Could not add the song right now')
  }
}
