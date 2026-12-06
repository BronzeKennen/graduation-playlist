import QRCode from 'qrcode'
import { ADMIN_PASSCODE } from '$app/env/private'
import { listInvites, MAX_INVITE_USES } from '#lib/server/access.js'
import { isAdmin } from '#lib/server/admin.js'
import { getAdminStatus, SCOPE, takeLoginResult } from '#lib/server/playlist.js'

// In the server's time zone: the computer at the party.
const when = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** A file name for the saved QR code, from the invite's label. @param {{ id: string, label: string }} invite */
function fileName(invite) {
  const slug = invite.label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
  return `invite-${slug || invite.id}.png`
}

// Only the logged-in admin sees more than the login form.
export async function load(event) {
  const result = takeLoginResult()
  const passcodeConfigured = Boolean(ADMIN_PASSCODE)
  if (!isAdmin(event)) return { admin: false, result, passcodeConfigured }

  const invites = await Promise.all(
    (await listInvites()).map(async (invite) => {
      const link = `${event.url.origin}/join/${invite.code}`
      return {
        id: invite.id,
        label: invite.label,
        link,
        // A PNG, so it can be sent in a chat as well as printed.
        qr: await QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 2, width: 480 }),
        file: fileName(invite),
        state: invite.state,
        disabled: invite.disabled,
        uses: invite.uses,
        maxUses: invite.maxUses,
        expires: invite.expiresAt ? when.format(new Date(invite.expiresAt)) : null,
      }
    }),
  )
  return {
    admin: true,
    result,
    passcodeConfigured,
    status: await getAdminStatus(),
    scope: SCOPE,
    invites,
    maxInviteUses: MAX_INVITE_USES,
  }
}
