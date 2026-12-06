import { json } from '@sveltejs/kit'
import { cleanName, nameProblem } from '#lib/names.js'
import { setName } from '#lib/server/access.js'
import { guestId, limitKey, requireSameOrigin } from '#lib/server/guards.js'
import { viewFor } from '#lib/server/guest-songs.js'
import { createRateLimiter } from '#lib/server/rate-limit.js'

const perMinute = createRateLimiter({ windowMs: 60_000, max: 10 })

/** @param {number} status @param {string} error */
const fail = (status, error) => json({ error }, { status })

/** POST /api/name { name } → { name, songs, mineCount }: changes the name shown under this guest's songs. */
export async function POST(event) {
  const { request } = event
  requireSameOrigin(event)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return fail(415, 'Expected JSON')
  const body = await request.json().catch(() => null)
  const name = cleanName(body?.name)
  const problem = nameProblem(name)
  if (problem) return fail(400, problem)

  const key = limitKey(event)
  if (perMinute.blocked(key)) return fail(429, 'Slow down a little')
  perMinute.hit(key)

  const guest = guestId(event)
  if (!(await setName(guest, name))) return fail(403, 'Join with an invite link first')
  // The playlist as it is now, so the guest's songs show the new name straight away.
  const playlist = await viewFor(guest).catch(() => ({}))
  return json({ ...playlist, name })
}
