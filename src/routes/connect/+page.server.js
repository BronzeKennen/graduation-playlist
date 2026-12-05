import { ADMIN_PASSCODE } from '$app/env/private'
import { getAdminStatus, SCOPE, takeLoginResult } from '#lib/server/playlist.js'

// Anyone can view this page; connecting and disconnecting need the admin passcode.
export async function load() {
  return {
    status: await getAdminStatus(),
    result: takeLoginResult(),
    passcodeConfigured: Boolean(ADMIN_PASSCODE),
    scope: SCOPE,
  }
}
