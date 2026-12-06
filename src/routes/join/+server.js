import { error, redirect } from '@sveltejs/kit'
import { join } from '#lib/server/access.js'
import { existingGuestId, requireSameOrigin } from '#lib/server/guards.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'

// Per address, and generous: through Tailscale Funnel everyone can share one
// address, and a whole group chat may tap Join at once.
const perMinute = createRateLimiter({ windowMs: 60_000, max: 60 })

/** POST /join (form: code) → this browser joins with the invite, then goes on to the playlist. */
export async function POST(event) {
  requireSameOrigin(event)
  const form = await event.request.formData()
  const code = String(form.get('code') ?? '').toLowerCase()
  if (!code) redirect(303, '/')
  const invitePage = `/join/${encodeURIComponent(code)}`

  const client = event.getClientAddress()
  if (perMinute.blocked(client)) error(429, 'Too many people are joining right now. Wait a minute, then tap Join again.')
  perMinute.hit(client)

  // The invite page gave this browser a guest cookie. If it didn't come back,
  // the browser refuses cookies and couldn't stay in: don't use up a place.
  const guest = existingGuestId(event.cookies)
  if (!guest) redirect(303, `${invitePage}?nocookie`)

  const result = await join(code, guest)
  // The playlist page also tells removed people they were removed. Anything
  // else: the invite page says why (disabled, expired, full).
  redirect(303, result === 'joined' || result === 'member' || result === 'removed' ? '/' : invitePage)
}
