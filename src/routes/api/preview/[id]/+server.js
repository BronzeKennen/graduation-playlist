import { json } from '@sveltejs/kit'
import { limitKey } from '#lib/server/guards.js'
import { TRACK_ID, UnavailableError } from '#lib/server/playlist.js'
import { previewFor } from '#lib/server/preview.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'
import { SpotifyError } from '#lib/server/spotify.js'

// Per guest. One tap can mean a few requests: phones fetch audio in pieces.
const perMinute = createRateLimiter({ windowMs: 60_000, max: 60 })

/** @param {number} status @param {string} error @param {number} [retryAfter] */
const fail = (status, error, retryAfter) =>
  json({ error }, { status, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined })

/**
 * GET /api/preview/<track ID> → redirects to the song's 30-second MP3 (this is
 * an <audio> element's src), or 404 if the song isn't on the playlist or has no preview.
 */
export async function GET(event) {
  const { params } = event
  if (!TRACK_ID.test(params.id)) return fail(400, 'Invalid song')

  const client = limitKey(event)
  const wait = perMinute.blocked(client)
  if (wait) return fail(429, 'Slow down a little', wait)
  perMinute.hit(client)

  try {
    const url = await previewFor(params.id)
    if (!url) return fail(404, 'No preview for this song')
    return new Response(null, {
      status: 302,
      headers: {
        Location: url,
        // The link expires, so the browser mustn't keep this redirect. Deezer
        // doesn't need to know which site sent the guest either.
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
  } catch (err) {
    if (err instanceof UnavailableError) return fail(503, `Previews are off: ${err.message}`)
    if (err instanceof SpotifyError && err.status === 429) return fail(429, 'Spotify is busy, try again in a minute')
    console.error('[api/preview]', err instanceof Error ? err.message : err)
    return fail(502, 'Previews are not working right now')
  }
}
