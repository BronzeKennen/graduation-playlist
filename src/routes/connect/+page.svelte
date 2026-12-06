<script>
  import { onMount } from 'svelte'

  let { data } = $props()

  /** @type {Record<string, string>} */
  const STATES = { open: 'Active', disabled: 'Disabled', expired: 'Expired', full: 'Full' }

  let unlimited = $state(false)
  // Picked in this device's time zone; the server gets the exact moment.
  let expiresLocal = $state('')
  let expiresAt = $derived.by(() => {
    const time = expiresLocal ? new Date(expiresLocal).getTime() : NaN
    return Number.isNaN(time) ? '' : new Date(time).toISOString()
  })

  /** @type {string | null} the invite whose link was just copied */
  let copied = $state(null)
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let copiedTimer
  let canShare = $state(false)

  onMount(() => {
    canShare = typeof navigator.share === 'function'
    return () => clearTimeout(copiedTimer)
  })

  /** @param {{ id: string, link: string }} invite */
  async function copy(invite) {
    try {
      await navigator.clipboard.writeText(invite.link)
    } catch {
      // No clipboard access (plain http on the home network): select the link
      // and copy it the old way. If even that fails, it stays selected to copy by hand.
      const input = /** @type {HTMLInputElement | null} */ (document.getElementById(`link-${invite.id}`))
      input?.select()
      if (!document.execCommand('copy')) return
    }
    copied = invite.id
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied = null), 2000)
  }

  /** The phone's share sheet, straight to a chat. @param {{ link: string }} invite */
  function share(invite) {
    navigator.share({ title: 'Graduation Playlist', text: 'Add your songs to the graduation playlist:', url: invite.link }).catch(() => {})
  }

  let removedCount = $derived(data.admin ? data.people.filter((person) => person.removed).length : 0)

  /** Asks before removing someone (letting them back in needs no asking). @param {SubmitEvent} event @param {{ name: string | null, removed: boolean }} person */
  function confirmRemove(event, person) {
    if (person.removed) return
    const who = person.name ?? 'this person (no name yet)'
    if (!confirm(`Remove ${who}? They won't be able to use the playlist from that browser any more. Their songs and votes stay.`)) {
      event.preventDefault()
    }
  }
</script>

<svelte:head>
  <title>Admin · Graduation Playlist</title>
</svelte:head>

<main>
  <h1>Admin</h1>

  {#if data.result}
    <p class={data.result.ok ? 'ok' : 'error'}>{data.result.message}</p>
  {/if}

  {#if !data.admin}
    <form method="POST" action="/connect/login">
      <input name="passcode" type="password" placeholder="Admin passcode" autocomplete="current-password" required />
      <button disabled={!data.passcodeConfigured}>Log in</button>
    </form>
    {#if !data.passcodeConfigured}
      <p class="error">Set ADMIN_PASSCODE in .env and restart the server.</p>
    {/if}
  {:else}
    <div class="bar">
      <a href="/">Open the playlist</a>
      <form method="POST" action="/connect/logout"><button>Log out</button></form>
    </div>

    <section>
      <h2>Spotify</h2>
      <p class="hint">Log in as the <strong>party</strong> Spotify account, not your own.</p>
      <dl>
        <dt>Playlist</dt>
        <dd>{data.status.playlistConfigured ? (data.status.playlistName ?? 'set') : 'not set (SPOTIFY_PLAYLIST_ID in .env)'}</dd>
        <dt>Account</dt>
        <dd>{data.status.connectedAs ?? 'not connected'}</dd>
        <dt>Permission</dt>
        <dd><code>{data.scope}</code> only</dd>
        <dt>Adding songs</dt>
        <dd class={data.status.ready ? 'ok' : ''}>{data.status.ready ? 'on' : `off: ${data.status.reason}`}</dd>
      </dl>
      {#if data.status.paused}
        <p class="hint">
          Spotify answered "too many requests", so nothing is sent to it until then. Guests still see the playlist and can vote; adding,
          removing and new searches wait.
        </p>
      {/if}
      {#if data.status.connectedAs}
        <form method="POST" action="/disconnect"><button>Disconnect</button></form>
      {:else}
        <form method="POST" action="/connect/start">
          <button disabled={!data.status.playlistConfigured}>Connect Spotify account</button>
        </form>
      {/if}
      <p class="hint">
        After the party, remove the app at
        <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">spotify.com/account/apps</a>
        while logged in as the party account. That revokes the access for good.
      </p>
    </section>

    <section id="invites">
      <h2>Invites</h2>
      <p class="hint">
        Guests get in only with an invite link or its QR code. Everyone who opens it and taps Join gets their own songs to add. Disabling
        an invite, or its expiring, stops new people joining; those already in stay in.
      </p>

      <form class="new-invite" method="POST" action="/connect/invites">
        <label class="wide">
          <span>Name <small>(only you see it)</small></span>
          <input name="label" maxlength="40" placeholder="e.g. Class group chat" autocomplete="off" />
        </label>
        <label>
          <span>People</span>
          <input name="maxUses" type="number" inputmode="numeric" min="1" max={data.maxInviteUses} placeholder="e.g. 15" disabled={unlimited} required={!unlimited} />
        </label>
        <label class="check"><input name="unlimited" type="checkbox" bind:checked={unlimited} /> No limit</label>
        <label class="wide">
          <span>Expires <small>(leave empty for never)</small></span>
          <input name="expiresLocal" type="datetime-local" bind:value={expiresLocal} />
        </label>
        <input type="hidden" name="expiresAt" value={expiresAt} />
        <button class="primary">Create invite</button>
      </form>

      {#each data.invites as invite (invite.id)}
        <article class="invite" class:off={invite.state !== 'open'}>
          <img class="qr" src={invite.qr} alt="QR code of the invite link" width="140" height="140" />
          <div class="details">
            <h3>{invite.label || 'Invite'} <span class="badge {invite.state}">{STATES[invite.state]}</span></h3>
            <p>
              {invite.maxUses === null ? `${invite.uses} joined · no limit` : `${invite.uses} of ${invite.maxUses} joined`} ·
              {invite.expires ? `${invite.state === 'expired' ? 'expired' : 'expires'} ${invite.expires}` : 'never expires'} ·
              created {invite.created}
            </p>
            <input id="link-{invite.id}" class="link" readonly value={invite.link} aria-label="Invite link" onfocus={(e) => e.currentTarget.select()} />
            <div class="actions">
              <button type="button" onclick={() => copy(invite)}>{copied === invite.id ? 'Copied' : 'Copy link'}</button>
              {#if canShare}<button type="button" onclick={() => share(invite)}>Share</button>{/if}
              <a class="button" href={invite.qr} download={invite.file}>Save QR</a>
              <form method="POST" action="/connect/invites/{invite.id}">
                <input type="hidden" name="disabled" value={invite.disabled ? 'false' : 'true'} />
                <button class:danger={!invite.disabled}>{invite.disabled ? 'Enable' : 'Disable'}</button>
              </form>
            </div>
          </div>
        </article>
      {:else}
        <p class="hint">No invites yet.</p>
      {/each}
    </section>

    <section id="people">
      <h2>People <small>{data.people.length} joined{removedCount ? ` · ${removedCount} removed` : ''}</small></h2>
      <p class="hint">
        Everyone who joined, newest first. Removing someone stops them using the playlist from that browser, and no invite lets it
        back in. Their songs, votes and name stay, and so does their place on the invite.
      </p>

      {#each data.people as person (person.id)}
        <div class="person" class:off={person.removed}>
          <div class="who">
            <div class="name">
              {#if person.name}<strong><bdi>{person.name}</bdi></strong>{:else}<em>No name yet</em>{/if}
              {#if person.you}<span class="badge open">You</span>{/if}
              {#if person.removed}<span class="badge disabled">Removed</span>{/if}
            </div>
            <p>
              via <bdi>{person.via}</bdi> · joined {person.joined} · {person.songs === 1 ? '1 song' : `${person.songs} songs`}
            </p>
          </div>
          {#if !person.you}
            <form method="POST" action="/connect/people/{person.id}" onsubmit={(e) => confirmRemove(e, person)}>
              <input type="hidden" name="removed" value={person.removed ? 'false' : 'true'} />
              <button class:danger={!person.removed}>{person.removed ? 'Let back in' : 'Remove'}</button>
            </form>
          {/if}
        </div>
      {:else}
        <p class="hint">Nobody has joined yet.</p>
      {/each}
    </section>
  {/if}
</main>

<style>
  main {
    width: min(40rem, 100%);
    padding: 2rem 1rem;
    box-sizing: border-box;
  }
  h1 {
    margin-top: 0;
  }
  h2 {
    font-size: 1.2rem;
    margin: 0 0 0.5rem;
  }
  section {
    margin-top: 2.5rem;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }
  .bar form {
    margin: 0;
  }
  a {
    color: #1db954;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.4rem 1rem;
  }
  dt {
    opacity: 0.7;
  }
  dd {
    margin: 0;
  }
  form {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin: 1.5rem 0;
  }
  input {
    font: inherit;
    padding: 0.5em 1em;
    border-radius: 8px;
    border: 1px solid #888;
    background: transparent;
    color: inherit;
  }
  input:disabled {
    opacity: 0.4;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .primary {
    background: #1db954;
    border-color: #1db954;
    color: #000;
    font-weight: 600;
  }
  .new-invite {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: end;
    gap: 0.9rem 1rem;
    padding: 1rem;
    border: 1px solid #8884;
    border-radius: 12px;
  }
  .new-invite label {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    min-width: 0;
  }
  .new-invite .wide,
  .new-invite .primary {
    grid-column: 1 / -1;
  }
  .new-invite label.check {
    flex-direction: row;
    align-items: center;
    gap: 0.4rem;
    padding-bottom: 0.55em;
  }
  .new-invite input:not([type='checkbox']) {
    width: 100%;
    box-sizing: border-box;
  }
  small {
    opacity: 0.65;
  }
  .invite {
    display: flex;
    gap: 1rem;
    margin-top: 1rem;
    padding: 0.9rem;
    border: 1px solid #8884;
    border-radius: 12px;
  }
  .qr {
    flex: none;
    width: 140px;
    height: 140px;
    border-radius: 8px;
  }
  .invite.off .qr {
    opacity: 0.3;
  }
  .details {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  h3 {
    margin: 0;
    font-size: 1.05rem;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    overflow-wrap: anywhere;
  }
  .details p {
    margin: 0;
    font-size: 0.9rem;
    opacity: 0.8;
  }
  .badge {
    font-size: 0.75rem;
    font-weight: normal;
    padding: 0.1em 0.6em;
    border-radius: 999px;
    border: 1px solid currentColor;
    color: #888;
  }
  .badge.open {
    color: #1db954;
  }
  .badge.disabled {
    color: #e5484d;
  }
  .link {
    width: 100%;
    box-sizing: border-box;
    font-size: 0.85rem;
    padding: 0.4em 0.7em;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .actions form {
    margin: 0;
  }
  .actions button,
  .button {
    font-size: 0.9rem;
    padding: 0.4em 0.9em;
  }
  .button {
    display: inline-block;
    border: 1px solid #888;
    border-radius: 8px;
    color: inherit;
    text-decoration: none;
  }
  .danger:hover {
    border-color: #e5484d;
    color: #e5484d;
  }
  h2 small {
    font-size: 0.75em;
    font-weight: normal;
  }
  .person {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-top: 0.5rem;
    padding: 0.6rem 0.8rem;
    border: 1px solid #8884;
    border-radius: 10px;
  }
  .who {
    flex: 1;
    min-width: 0;
  }
  .person.off .who {
    opacity: 0.55;
  }
  .name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    overflow-wrap: anywhere;
  }
  .name em {
    opacity: 0.7;
  }
  .who p {
    margin: 0.15rem 0 0;
    font-size: 0.85rem;
    opacity: 0.75;
    overflow-wrap: anywhere;
  }
  .person form {
    margin: 0;
  }
  .person button {
    font-size: 0.9rem;
    padding: 0.4em 0.9em;
    white-space: nowrap;
  }
  /* Phones: the QR code on top, big enough to scan from someone else's screen. */
  @media (max-width: 30rem) {
    .invite {
      flex-direction: column;
      align-items: center;
    }
    .qr {
      width: 200px;
      height: 200px;
    }
    .details {
      width: 100%;
    }
  }
  .hint {
    opacity: 0.75;
  }
  .ok {
    color: #1db954;
  }
  .error {
    color: #e5484d;
  }
</style>
