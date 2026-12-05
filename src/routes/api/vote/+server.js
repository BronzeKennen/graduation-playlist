import { json } from '@sveltejs/kit'
import { guestId, partyPasscodeProblem, requireSameOrigin } from '#lib/server/guards.js'
import { voteFor } from '#lib/server/guest-songs.js'
import { TRACK_ID, UnavailableError } from '#lib/server/playlist.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { SpotifyError } from '#lib/server/spotify.js'

// Per device; plenty for people tapping arrows, not for a script.
const perMinute = createRateLimiter({ windowMs: 60_000, max: 60 })

/** @param {number} status @param {string} error @param {number} [retryAfter] */
const fail = (status, error, retryAfter) =>
  json({ error }, { status, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined })

/**
 * POST /api/vote { trackId, vote, passcode? } → { songs, mineCount }
 * vote: 1 (up), -1 (down) or 0 (take it back). Only for songs on the playlist
 * that this guest didn't add.
 */
export async function POST(event) {
  const { request, getClientAddress } = event
  requireSameOrigin(event)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail(415, 'Expected JSON')
  const body = await request.json().catch(() => null)
  const trackId = body?.trackId
  const vote = body?.vote
  if (typeof trackId !== 'string' || !TRACK_ID.test(trackId)) return fail(400, 'Invalid song')
  if (vote !== 1 && vote !== -1 && vote !== 0) return fail(400, 'Invalid vote')

  const client = getClientAddress()
  const passcode = partyPasscodeProblem(body.passcode, client)
  if (passcode) return fail(passcode.status, passcode.error, passcode.retryAfter)

  const wait = perMinute.blocked(client)
  if (wait) return fail(429, 'Slow down a little', wait)
  perMinute.hit(client)

  try {
    const { result, songs, mineCount } = await voteFor(guestId(event), trackId, vote)
    if (result === 'missing') return json({ error: "That song isn't on the playlist anymore", songs, mineCount }, { status: 404 })
    if (result === 'own') return json({ error: "You can't vote for a song you added", songs, mineCount }, { status: 403 })
    return json({ songs, mineCount })
  } catch (err) {
    if (err instanceof UnavailableError) return fail(503, `Voting is off: ${err.message}`)
    if (err instanceof SpotifyError && err.status === 429) return fail(429, 'Spotify is busy, try again in a minute')
    console.error('[api/vote]', err instanceof Error ? err.message : err)
    return fail(502, 'Could not save your vote right now')
  }
}
