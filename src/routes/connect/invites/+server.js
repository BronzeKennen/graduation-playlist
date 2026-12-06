import { redirect } from '@sveltejs/kit'
import { cleanName } from '#lib/names.js'
import { createInvite, MAX_INVITE_USES } from '#lib/server/access.js'
import { isAdmin } from '#lib/server/admin.js'
import { requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult } from '#lib/server/playlist.js'

const LABEL_MAX = 40
const MAX_AHEAD_MS = 366 * 24 * 60 * 60_000

/** @param {string} message @param {boolean} [ok] @returns {never} */
function back(message, ok = false) {
  setLoginResult({ ok, message })
  redirect(303, '/connect#invites')
}

/**
 * POST /connect/invites (form: label, maxUses or unlimited=on, expiresAt?) → a new invite.
 * expiresAt is an exact time (ISO); the page works it out from the admin's local time.
 */
export async function POST(event) {
  requireSameOrigin(event)
  if (!isAdmin(event)) back('Log in first.')
  const form = await event.request.formData()

  const label = [...cleanName(form.get('label'))].slice(0, LABEL_MAX).join('')

  const unlimited = form.get('unlimited') === 'on'
  const maxUses = unlimited ? null : Number(form.get('maxUses'))
  if (maxUses !== null && !(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= MAX_INVITE_USES)) {
    back(`People must be a whole number from 1 to ${MAX_INVITE_USES}, or tick "No limit".`)
  }

  /** @type {string | null} */
  let expiresAt = null
  const when = String(form.get('expiresAt') ?? '')
  if (when) {
    const time = Date.parse(when)
    if (!(time > Date.now() && time < Date.now() + MAX_AHEAD_MS)) back('The expiry must be in the future, and within a year.')
    expiresAt = new Date(time).toISOString()
  } else if (form.get('expiresLocal')) {
    back("Couldn't read the expiry time. Pick it again.")
  }

  await createInvite({ label, maxUses, expiresAt })
  back(label ? `Invite "${label}" created.` : 'Invite created.', true)
}
