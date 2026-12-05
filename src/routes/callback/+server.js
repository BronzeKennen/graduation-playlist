import { redirect } from '@sveltejs/kit'
import { finishLogin, LoginError, setLoginResult } from '#lib/server/playlist.js'
import { SpotifyError } from '#lib/server/spotify.js'

/**
 * Spotify sends the browser back here after the one-time login. Only a login
 * started with the admin passcode has a valid `state`; anything else is refused.
 */
export async function GET(event) {
  const params = event.url.searchParams
  const refused = params.get('error')
  const code = params.get('code')
  const state = params.get('state')

  if (refused) {
    const message = refused === 'access_denied' ? 'The Spotify login was cancelled.' : `Spotify refused the login (${refused.slice(0, 60)}).`
    setLoginResult({ ok: false, message })
  } else if (!code || !state) {
    setLoginResult({ ok: false, message: 'The reply from Spotify was incomplete. Start again.' })
  } else {
    try {
      const { accountId, playlistName } = await finishLogin(code, state)
      setLoginResult({ ok: true, message: `Connected as ${accountId}. Songs will go to "${playlistName}".` })
    } catch (err) {
      if (err instanceof LoginError || err instanceof SpotifyError) {
        setLoginResult({ ok: false, message: err.message })
      } else {
        console.error('[callback]', err)
        setLoginResult({ ok: false, message: 'Connecting failed; see the server terminal.' })
      }
    }
  }
  redirect(303, '/connect')
}
