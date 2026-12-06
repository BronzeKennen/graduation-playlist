import QRCode from 'qrcode'
import { ADMIN_PASSCODE } from '$app/env/private'
import { listInvites, listPeople, MAX_INVITE_USES } from '#lib/server/access.js'
import { isAdmin } from '#lib/server/admin.js'
import { existingGuestId, hashGuest } from '#lib/server/guards.js'
import { songCounts } from '#lib/server/guest-songs.js'
import { getAdminStatus, SCOPE, takeLoginResult } from '#lib/server/playlist.js'

// In the server's time zone: the computer at the party.
const when = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** @param {string} iso */
function at(iso) {
  const time = Date.parse(iso)
  return Number.isNaN(time) ? 'at an unknown time' : when.format(time)
}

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

  const [allInvites, allPeople, counts] = await Promise.all([listInvites(), listPeople(), songCounts()])
  const invites = await Promise.all(
    allInvites.map(async (invite) => {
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
        created: at(invite.createdAt),
      }
    }),
  )

  // Which invite each person came with: its name, or for one without, when it was created.
  const inviteNames = new Map(invites.map((invite) => [invite.id, invite.label || `an unnamed invite (created ${invite.created})`]))
  const own = existingGuestId(event.cookies)
  const me = own ? hashGuest(own) : null
  const people = allPeople.map((person) => ({
    id: person.guest,
    name: person.name,
    via: person.invite === null ? 'the admin login' : (inviteNames.get(person.invite) ?? 'an invite that no longer exists'),
    joined: at(person.joinedAt),
    songs: counts.get(person.guest) ?? 0,
    removed: person.removed,
    // This browser: it can't be removed from here.
    you: person.guest === me,
  }))

  return {
    admin: true,
    result,
    passcodeConfigured,
    status: await getAdminStatus(),
    scope: SCOPE,
    invites,
    maxInviteUses: MAX_INVITE_USES,
    people,
  }
}
