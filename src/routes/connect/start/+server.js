import { redirect } from '@sveltejs/kit'
import { SPOTIFY_PLAYLIST_ID } from '$app/env/private'
import { adminPasscodeProblem, requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult, startLogin } from '#lib/server/playlist.js'

/** @param {string} message @returns {never} */
function back(message) {
  setLoginResult({ ok: false, message })
  redirect(303, '/connect')
}

/** Checks the admin passcode, then sends the browser to Spotify's login. */
export async function POST(event) {
  requireSameOrigin(event)
  if (!SPOTIFY_PLAYLIST_ID) back('Set SPOTIFY_PLAYLIST_ID in .env and restart the server first.')

  const form = await event.request.formData()
  const problem = adminPasscodeProblem(form.get('passcode'))
  if (problem) back(problem)

  redirect(303, startLogin(), { external: ['https://accounts.spotify.com'] })
}
