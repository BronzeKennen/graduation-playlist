import { json } from '@sveltejs/kit'
import { PARTY_PASSCODE } from '$app/env/private'
import { nameOf } from '#lib/server/access.js'
import { guestId } from '#lib/server/guards.js'
import { MAX_SONGS_PER_GUEST, viewFor } from '#lib/server/guest-songs.js'
import { getStatus } from '#lib/server/playlist.js'
import { SpotifyPaused } from '#lib/server/spotify.js'

/**
 * GET /api/status → { ready, reason, passcodeRequired, maxSongs, songs, mineCount, name }
 * `songs` is the playlist in order; `mine` marks the ones this guest added and
 * `addedBy` names who added each. `name` is this guest's own name, or null.
 * If the playlist can't be loaded: `playlistError: true` and no `songs`.
 */
export async function GET(event) {
  const status = await getStatus()
  /** @type {{ songs?: any[], mineCount?: number, name?: string | null, playlistError?: boolean }} */
  let playlist
  try {
    playlist = await viewFor(guestId(event))
  } catch (err) {
    // A pause is logged once, when it starts (spotify.js), not on every guest's refresh.
    if (!(err instanceof SpotifyPaused)) console.error('[api/status] could not load the playlist:', err instanceof Error ? err.message : err)
    // No `songs`, so the page keeps the list it has instead of showing an empty playlist.
    playlist = { playlistError: true, name: await nameOf(guestId(event)) }
  }
  return json(
    { ...status, passcodeRequired: Boolean(PARTY_PASSCODE), maxSongs: MAX_SONGS_PER_GUEST, ...playlist },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
