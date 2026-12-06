import { redirect } from '@sveltejs/kit'
import { accessOf, inviteState } from '#lib/server/access.js'
import { guestId } from '#lib/server/guards.js'

// Only shows the invite. Joining takes a tap on its button (a POST to /join),
// so chat apps that open the link to make a preview don't use up its places.
export async function load(event) {
  // Members go straight to the playlist; removed people see there that they were removed.
  if ((await accessOf(event)) !== 'none') redirect(303, '/')
  // Joining checks that this cookie comes back: a browser that refuses cookies
  // couldn't stay in, and mustn't use up a place every time it tries.
  guestId(event)
  const code = event.params.code.toLowerCase()
  return { code, state: await inviteState(code), noCookie: event.url.searchParams.has('nocookie') }
}
