import { redirect } from '@sveltejs/kit'
import { adminPasscodeProblem, requireSameOrigin } from '#lib/server/guards.js'
import { disconnect, setLoginResult } from '#lib/server/playlist.js'

export async function POST(event) {
  requireSameOrigin(event)
  const form = await event.request.formData()
  const problem = adminPasscodeProblem(form.get('passcode'))
  if (problem) {
    setLoginResult({ ok: false, message: problem })
    redirect(303, '/connect')
  }

  await disconnect()
  setLoginResult({
    ok: true,
    message: 'Disconnected and the saved token is deleted. To revoke it at Spotify too, remove the app at spotify.com/account/apps.',
  })
  redirect(303, '/connect')
}
