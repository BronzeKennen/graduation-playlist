import { redirect } from '@sveltejs/kit'
import { addAdminMember } from '#lib/server/access.js'
import { startAdminSession } from '#lib/server/admin.js'
import { adminPasscodeProblem, guestId, requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult } from '#lib/server/playlist.js'

/** POST /connect/login (form: passcode) → logs this browser in as the admin for 12 hours. */
export async function POST(event) {
  requireSameOrigin(event)
  const form = await event.request.formData()
  const problem = adminPasscodeProblem(form.get('passcode'))
  if (problem) {
    setLoginResult({ ok: false, message: problem })
  } else {
    startAdminSession(event)
    // The host can use the playlist from this browser too, without an invite.
    await addAdminMember(guestId(event))
  }
  redirect(303, '/connect')
}
