import { redirect } from '@sveltejs/kit'
import { setInviteDisabled } from '#lib/server/access.js'
import { isAdmin } from '#lib/server/admin.js'
import { requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult } from '#lib/server/playlist.js'

/** @param {string} message @param {boolean} [ok] @returns {never} */
function back(message, ok = false) {
  setLoginResult({ ok, message })
  redirect(303, '/connect#invites')
}

/** POST /connect/invites/<id> (form: disabled=true|false) → disables the invite, or enables it again. */
export async function POST(event) {
  requireSameOrigin(event)
  if (!isAdmin(event)) back('Log in first.')
  const form = await event.request.formData()
  const disabled = form.get('disabled') === 'true'

  const invite = await setInviteDisabled(event.params.id, disabled)
  if (!invite) back('That invite no longer exists.')
  const name = invite.label ? `"${invite.label}"` : 'The invite'
  back(disabled ? `${name} is disabled: nobody new can join with it.` : `${name} works again.`, true)
}
