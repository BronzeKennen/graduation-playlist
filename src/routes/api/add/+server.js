import { json } from '@sveltejs/kit'
import { cleanName, nameProblem } from '#lib/names.js'
import { guestId, limitKey, partyPasscodeProblem, requireSameOrigin } from '#lib/server/guards.js'
import { addFor, MAX_SONGS_PER_GUEST } from '#lib/server/guest-songs.js'
import { TRACK_ID, UnavailableError } from '#lib/server/playlist.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { SpotifyError } from '#lib/server/spotify.js'

// Per guest, on top of the 3 slots: one song every 5 seconds, at most 10 an
// hour (so removing and re-adding can't flood the playlist).
const perBurst = createRateLimiter({ windowMs: 5_000, max: 1 })
const perHour = createRateLimiter({ windowMs: 60 * 60_000, max: 10 })

/** @param {number} status @param {string} error @param {number} [retryAfter] */
const fail = (status, error, retryAfter) =>
  json({ error }, { status, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined })

/**
 * POST /api/add { trackId, passcode?, name? } → { added, songs, mineCount, name }
 * (added is false if it was already there). A guest needs a name for their
 * first song: without one the reply is 400 with `needsName: true`.
 */
export async function POST(event) {
  const { request } = event
  requireSameOrigin(event)
  // JSON only: browsers can't send it cross-site without permission we never give.
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail(415, 'Expected JSON')
  const body = await request.json().catch(() => null)
  const trackId = body?.trackId
  if (typeof trackId !== 'string' || !TRACK_ID.test(trackId)) return fail(400, 'Invalid song')

  /** @type {string | undefined} the name the guest just picked */
  let name
  if (body.name !== undefined) {
    name = cleanName(body.name)
    const problem = nameProblem(name)
    if (problem) return fail(400, problem)
  }

  const key = limitKey(event)
  const passcode = partyPasscodeProblem(body.passcode, key)
  if (passcode) return fail(passcode.status, passcode.error, passcode.retryAfter)

  const wait = perBurst.blocked(key) || perHour.blocked(key)
  if (wait) return fail(429, `Slow down: you can add another song in ${wait < 120 ? `${wait} s` : `${Math.ceil(wait / 60)} min`}.`, wait)

  try {
    const { result, songs, mineCount, name: saved } = await addFor(guestId(event), trackId, name)
    if (result === 'full') return fail(409, `You've already added ${MAX_SONGS_PER_GUEST} songs. Remove one of yours to add another.`)
    if (result === 'unknown') return fail(404, 'Spotify does not know that song')
    if (result === 'needsName') return json({ error: 'Pick a name first', needsName: true, songs, mineCount, name: saved }, { status: 400 })
    if (result === 'added') {
      perBurst.hit(key)
      perHour.hit(key)
    }
    return json({ added: result === 'added', songs, mineCount, name: saved })
  } catch (err) {
    if (err instanceof UnavailableError) return fail(503, `Adding songs is off: ${err.message}`)
    if (err instanceof SpotifyError && err.status === 429) return fail(429, 'Spotify is busy, try again in a minute')
    console.error('[api/add]', err instanceof Error ? err.message : err)
    return fail(502, 'Could not add the song right now')
  }
}
