import { redirect } from '@sveltejs/kit'
import { SPOTIFY_PLAYLIST_ID } from '$app/env/private'
import { isAdmin } from '#lib/server/admin.js'
import { requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult, startLogin } from '#lib/server/playlist.js'
import { spotifyPause } from '#lib/server/spotify.js'

/** @param {string} message @returns {never} */
function back(message) {
  setLoginResult({ ok: false, message })
  redirect(303, '/connect')
}

/** Sends the logged-in admin to Spotify's login. */
export async function POST(event) {
  requireSameOrigin(event)
  if (!isAdmin(event)) back('Log in first.')
  if (!SPOTIFY_PLAYLIST_ID) back('Set SPOTIFY_PLAYLIST_ID in .env and restart the server first.')
  // Finishing the login takes requests to Spotify, which wait while it's paused.
  const pause = await spotifyPause()
  if (pause) back(`${pause.message}. Connect after that.`)

  redirect(303, startLogin(), { external: ['https://accounts.spotify.com'] })
}
