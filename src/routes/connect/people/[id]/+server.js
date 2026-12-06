import { redirect } from '@sveltejs/kit'
import { setRemoved } from '#lib/server/access.js'
import { isAdmin } from '#lib/server/admin.js'
import { existingGuestId, hashGuest, requireSameOrigin } from '#lib/server/guards.js'
import { setLoginResult } from '#lib/server/playlist.js'

/** @param {string} message @param {boolean} [ok] @returns {never} */
function back(message, ok = false) {
  setLoginResult({ ok, message })
  redirect(303, '/connect#people')
}

/**
 * POST /connect/people/<hashed guest ID> (form: removed=true|false) → removes the
 * person, or lets them back in. Their songs, votes, name and invite stay either way.
 */
export async function POST(event) {
  requireSameOrigin(event)
  if (!isAdmin(event)) back('Log in first.')
  const form = await event.request.formData()
  const removed = form.get('removed') === 'true'
  const guest = event.params.id

  const own = existingGuestId(event.cookies)
  if (removed && own && hashGuest(own) === guest) back("That's this browser: you can't remove yourself.")

  const person = await setRemoved(guest, removed)
  if (!person) back('That person is no longer on the list.')
  const who = person.name ?? 'That person'
  back(removed ? `${who} can't use the playlist any more. Their songs and votes stay.` : `${who} is back in.`, true)
}
