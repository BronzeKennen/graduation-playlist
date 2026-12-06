import { accessOf } from '#lib/server/access.js'

// Only members (browsers that joined with an invite link) get the playlist;
// everyone else is told how to get in, or that the host removed them.
export async function load(event) {
  const access = await accessOf(event)
  return { member: access === 'member', removed: access === 'removed' }
}
