import { isMember } from '#lib/server/access.js'

// Only members (browsers that joined with an invite link) get the playlist;
// everyone else is told how to get in.
export async function load(event) {
  return { member: await isMember(event) }
}
