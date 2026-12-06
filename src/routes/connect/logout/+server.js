import { redirect } from '@sveltejs/kit'
import { endAdminSession } from '#lib/server/admin.js'
import { requireSameOrigin } from '#lib/server/guards.js'

/** POST /connect/logout → this browser is no longer the admin (it keeps using the playlist). */
export async function POST(event) {
  requireSameOrigin(event)
  endAdminSession(event)
  redirect(303, '/connect')
}
