import { redirect } from '@sveltejs/kit'
import { isAdmin } from '#lib/server/admin.js'
import { requireSameOrigin } from '#lib/server/guards.js'
import { disconnect, setLoginResult } from '#lib/server/playlist.js'

export async function POST(event) {
  requireSameOrigin(event)
  if (!isAdmin(event)) {
    setLoginResult({ ok: false, message: 'Log in first.' })
    redirect(303, '/connect')
  }

  await disconnect()
  setLoginResult({
    ok: true,
    message: 'Disconnected and the saved token is deleted. To revoke it at Spotify too, remove the app at spotify.com/account/apps.',
  })
  redirect(303, '/connect')
}
