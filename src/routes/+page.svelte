<script>
  import { onMount, tick } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import SongSearch from '#lib/SongSearch.svelte'
  import { cleanName, NAME_MAX, NAME_MAX_UNITS, NAME_MIN, nameProblem } from '#lib/names.js'

  let { data } = $props()

  /**
   * @typedef {{ id: string, name: string, artists: string, image: string | null, url: string,
   *   mine: boolean, addedBy: string | null, votes: number, myVote: -1 | 0 | 1 }} Song
   */

  const REFRESH_MS = 30_000
  // After 5 minutes without a tap, key press or scroll, the page stops refreshing
  // until the guest is back, so a tab left open doesn't keep asking.
  const IDLE_MS = 5 * 60_000

  // paused: Spotify asked the server to wait. Adding is off, but the list shows and votes count.
  let status = $state({ ready: false, reason: 'checking…', paused: false, passcodeRequired: false, maxSongs: 5 })
  /** @type {Song[]} the playlist, in playlist order */
  let songs = $state([])
  let mineCount = $state(0)
  let loaded = $state(false)
  let playlistError = $state(false)
  let passcode = $state('')
  /** @type {string | null} what's being added or removed right now */
  let busy = $state(null)
  /** @type {{ kind: 'ok' | 'info' | 'error', text: string } | null} */
  let message = $state(null)
  /** @type {string | null} the song whose row is highlighted for a moment */
  let flashId = $state(null)
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let flashTimer

  /** @type {HTMLAudioElement | undefined} the one player for every song's preview */
  let audio = $state()
  /** @type {string | null} the song whose preview is in the player */
  let previewId = $state(null)
  /** @type {'loading' | 'playing' | 'paused'} */
  let previewState = $state('paused')
  /** Songs Deezer has no preview of: their ▶ is dimmed. */
  const noPreview = new SvelteSet()

  /** @type {string | null} the name this guest goes by, shown under the songs they add */
  let myName = $state(null)
  /** @type {HTMLDialogElement | undefined} */
  let nameDialog = $state()
  let nameInput = $state('')
  let nameError = $state('')
  /** @type {{ id: string, name: string } | null} the song to add once the guest has a name; null when changing it */
  let pendingTrack = $state(null)

  /** The guest has been away IDLE_MS: no refreshing until they're back. */
  let idle = $state(false)
  let lastActive = Date.now()

  // Every request gets a number, and only the newest one's reply updates the list:
  // the server handles requests in order, so that reply includes the older ones.
  let seq = 0

  let left = $derived(Math.max(status.maxSongs - mineCount, 0))

  /** @param {{ songs?: Song[], mineCount?: number, name?: string | null }} body */
  function apply(body) {
    if (Array.isArray(body.songs)) {
      songs = body.songs
      playlistError = false
    }
    if (typeof body.mineCount === 'number') mineCount = body.mineCount
    if (body.name !== undefined) myName = body.name
  }

  /**
   * GETs `url`, or POSTs `payload` to it as JSON. `latest` is false if a newer request started meanwhile.
   * @param {string} url @param {object} [payload]
   */
  async function send(url, payload) {
    const id = ++seq
    const res = await fetch(
      url,
      payload
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
        : { cache: 'no-store' },
    )
    const body = await res.json().catch(() => ({}))
    // No longer a member (say, the cookie ran out): the page shows how to get back in.
    if (res.status === 403 && body.invite) location.reload()
    return { ok: res.ok, body, latest: id === seq }
  }

  async function refresh() {
    try {
      const { ok, body, latest } = await send('/api/status')
      if (!latest) return
      if (!ok) throw new Error('status failed')
      const { songs: _songs, mineCount: _mine, name: _name, playlistError: failed, ...rest } = body
      status = rest
      playlistError = Boolean(failed)
      apply(body)
    } catch {
      if (!loaded) status = { ...status, ready: false, reason: 'the server is not reachable' }
    } finally {
      loaded = true
    }
  }

  // What counts as the guest being there. A window merely left open behind
  // others counts as visible, so seeing the page isn't enough.
  const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'focus']

  /** The guest did something: the page keeps refreshing, or starts again. */
  function wake() {
    lastActive = Date.now()
    if (!idle) return
    idle = false
    refresh()
  }

  onMount(() => {
    if (!data.member) return
    refresh()
    const timer = setInterval(() => {
      if (idle || document.visibilityState !== 'visible') return
      if (Date.now() - lastActive >= IDLE_MS) idle = true
      else refresh()
    }, REFRESH_MS)
    // Coming back to the tab counts as being back.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      lastActive = Date.now()
      idle = false
      refresh()
    }
    // Capture: scrolling the list and focusing a field don't bubble up to the window.
    for (const type of ACTIVITY) window.addEventListener(type, wake, { capture: true, passive: true })
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      clearTimeout(flashTimer)
      for (const type of ACTIVITY) window.removeEventListener(type, wake, { capture: true })
      document.removeEventListener('visibilitychange', onVisible)
    }
  })

  // A song that leaves the playlist (✕, or removed in Spotify) stops playing.
  $effect(() => {
    if (previewId && !songs.some((s) => s.id === previewId)) {
      audio?.pause()
      previewId = null
    }
  })

  // Scrolls the list to a song and highlights it, so it can be found even in a long playlist.
  /** @param {string} id */
  async function pointTo(id) {
    flashId = null
    await tick()
    document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    flashId = id
    clearTimeout(flashTimer)
    flashTimer = setTimeout(() => (flashId = null), 2000)
  }

  function passcodeMissing() {
    if (!status.passcodeRequired || passcode) return false
    message = { kind: 'error', text: 'Enter the party passcode first' }
    return true
  }

  // Picking a search result adds it straight away. Before their first song, the
  // guest picks the name that shows under the songs they add.
  /** @param {{ id: string, name: string }} track @param {string} [name] the name they just picked */
  async function add(track, name) {
    if (busy) return
    if (!status.ready) return void (message = { kind: 'error', text: `Adding songs is off: ${status.reason}` })
    if (passcodeMissing()) return
    // A song already on the playlist isn't added again, so it takes no slot and needs no name.
    const onPlaylist = songs.some((s) => s.id === track.id)
    if (left === 0 && !onPlaylist) {
      message = { kind: 'error', text: `You've already added ${status.maxSongs} songs. Remove one of yours (✕) to add another.` }
      return
    }
    if (!myName && !name && !onPlaylist) return askName(track)

    busy = track.id
    message = { kind: 'info', text: `Adding "${track.name}"…` }
    try {
      const { ok, body, latest } = await send('/api/add', { trackId: track.id, passcode, name })
      if (latest) apply(body)
      if (body.needsName) {
        message = null
        askName(track)
      } else if (!ok) message = { kind: 'error', text: body.error ?? 'Could not add the song' }
      else if (body.added) message = { kind: 'ok', text: `Added "${track.name}" 🎓` }
      else if (songs.find((s) => s.id === track.id)?.mine) message = { kind: 'info', text: `You already added "${track.name}"` }
      else message = { kind: 'info', text: `"${track.name}" is already on the playlist. Give it a ▲ instead.` }
      // New songs go to the top; a song that was already there is wherever it is.
      if (ok) pointTo(track.id)
    } catch {
      message = { kind: 'error', text: 'The server is not reachable' }
    } finally {
      busy = null
    }
  }

  /** Opens the name box: before adding `track`, or (null) to change the name. @param {{ id: string, name: string } | null} track */
  function askName(track) {
    pendingTrack = track
    nameInput = track ? '' : (myName ?? '')
    nameError = ''
    // Browsers from before <dialog> (Safari < 15.4) just show it, without dimming the page.
    if (typeof nameDialog?.showModal === 'function') nameDialog.showModal()
    else nameDialog?.setAttribute('open', '')
  }

  function closeNameBox() {
    if (typeof nameDialog?.close === 'function') nameDialog.close()
    else nameDialog?.removeAttribute('open')
  }

  /** @param {SubmitEvent} event */
  async function submitName(event) {
    event.preventDefault()
    const name = cleanName(nameInput)
    nameError = nameProblem(name) ?? ''
    if (nameError) return
    const track = pendingTrack
    closeNameBox()
    if (track) await add(track, name)
    else await rename(name)
  }

  /** @param {string} name */
  async function rename(name) {
    if (name === myName) return
    try {
      const { ok, body, latest } = await send('/api/name', { name })
      if (!ok) return void (message = { kind: 'error', text: body.error ?? 'Could not change your name' })
      myName = body.name
      if (latest) apply(body)
      message = { kind: 'ok', text: `Your songs now say "added by ${body.name}"` }
    } catch {
      message = { kind: 'error', text: 'The server is not reachable' }
    }
  }

  /** @param {Song} song */
  async function remove(song) {
    if (busy) return
    busy = song.id
    message = null
    try {
      const { ok, body, latest } = await send('/api/remove', { trackId: song.id })
      if (latest) apply(body)
      message = ok ? { kind: 'info', text: `Removed "${song.name}"` } : { kind: 'error', text: body.error ?? 'Could not remove the song' }
    } catch {
      message = { kind: 'error', text: 'The server is not reachable' }
    } finally {
      busy = null
    }
  }

  // The vote shows at once; the server's reply then confirms or corrects it.
  // Tapping the same arrow again takes the vote back.
  /** @param {Song} song @param {1 | -1} value */
  async function vote(song, value) {
    if (passcodeMissing()) return
    const before = song.myVote
    const next = before === value ? 0 : value
    song.myVote = next
    song.votes += next - before
    try {
      const { ok, body, latest } = await send('/api/vote', { trackId: song.id, vote: next, passcode })
      if (!ok) message = { kind: 'error', text: body.error ?? 'Could not save your vote' }
      else if (message?.kind === 'error') message = null
      if (!latest) return
      if (Array.isArray(body.songs)) apply(body)
      else if (!ok) await refresh()
    } catch {
      message = { kind: 'error', text: 'The server is not reachable' }
      song.myVote = before
      song.votes -= next - before
    }
  }

  // One shared player: a song's ▶ plays its 30-second preview and stops any other.
  // play() runs right in the tap, the only way phones (iPhones especially) allow sound.
  /** @param {Song} song */
  function togglePreview(song) {
    if (!audio) return
    if (noPreview.has(song.id)) return void (message = { kind: 'info', text: `No preview for "${song.name}"` })
    if (previewId === song.id && previewState !== 'paused') {
      audio.pause()
      return
    }
    if (previewId !== song.id) {
      previewId = song.id
      audio.src = `/api/preview/${song.id}`
    }
    previewState = 'loading'
    audio.play().catch((/** @type {DOMException} */ err) => {
      // Pausing or picking another song interrupts play() (AbortError), and a
      // preview that fails to load arrives as the player's error event instead.
      if (err.name === 'NotAllowedError') previewState = 'paused'
    })
  }

  // Switching songs can also send a pause, but by then the player is playing again.
  function onPause() {
    if (audio?.paused) previewState = 'paused'
  }

  // The player can't tell why a preview didn't load, so ask the server once.
  async function previewFailed() {
    const id = previewId
    // An error left over from a song that's no longer in the player doesn't count.
    if (!id || !audio?.error) return
    const name = songs.find((s) => s.id === id)?.name ?? 'this song'
    previewId = null
    previewState = 'paused'
    const res = await fetch(`/api/preview/${id}`, { redirect: 'manual', cache: 'no-store' }).catch(() => null)
    if (res?.status === 404) {
      noPreview.add(id)
      message = { kind: 'info', text: `No preview for "${name}"` }
    } else if (res && res.type !== 'opaqueredirect') {
      const body = await res.json().catch(() => ({}))
      message = { kind: 'error', text: body.error ?? 'Previews are not working right now' }
    } else {
      message = { kind: 'error', text: `Couldn't play the preview of "${name}". Try again.` }
    }
  }
</script>

<svelte:head>
  <title>Graduation Playlist</title>
</svelte:head>

{#if !data.member}
  <main class="locked">
    <h1>Graduation Playlist</h1>
    {#if data.removed}
      <p>The host removed you from this playlist.</p>
    {:else}
      <p>This playlist is invite-only.</p>
      <p class="note">Open the invite link the host sent you, or scan their QR code, then tap Join.</p>
    {/if}
  </main>
{:else}
<main>
  <h1>Graduation Playlist</h1>

  {#if status.passcodeRequired && (status.ready || status.paused)}
    <input class="passcode" type="password" placeholder="Party passcode" autocomplete="off" bind:value={passcode} />
  {/if}

  <SongSearch onselect={add} />

  {#if !status.ready && loaded}
    <p class="note">Adding songs is off: {status.reason}</p>
  {:else if status.ready}
    <p class="note">
      {left > 0 ? `Pick a song to add it. You can add ${left} more.` : `You've added ${status.maxSongs} songs. Remove one of yours to add another.`}
    </p>
    {#if myName}
      <p class="me">Adding as <bdi>{myName}</bdi> · <button class="link" onclick={() => askName(null)}>change</button></p>
    {/if}
  {/if}

  {#if message}<p class={message.kind} role="status">{message.text}</p>{/if}

  <section class="playlist" aria-label="Playlist">
    <h2>Playlist <span>{songs.length} {songs.length === 1 ? 'song' : 'songs'} · you added {mineCount}/{status.maxSongs}</span></h2>
    {#if idle}
      <button class="idle" onclick={wake}>Updates paused while you were away · tap to refresh</button>
    {/if}
    <div class="list">
      {#each songs as song (song.id)}
        {@const active = previewId === song.id && previewState !== 'paused'}
        <div class="row" id="row-{song.id}" class:mine={song.mine} class:named={song.addedBy} class:flash={flashId === song.id}>
          <button
            class="play"
            class:active
            class:none={noPreview.has(song.id)}
            onclick={() => togglePreview(song)}
            aria-label="{active ? 'Pause' : 'Play'} the preview of {song.name}"
            title={noPreview.has(song.id) ? 'No preview available' : active ? 'Pause' : 'Play a 30-second preview'}
          >
            {#if active && previewState === 'loading'}
              <span class="spinner"></span>
            {:else if active}
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /></svg>
            {:else}
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" /></svg>
            {/if}
          </button>
          {#if song.image}<img src={song.image} alt="" width="36" height="36" loading="lazy" />{:else}<div class="art"></div>{/if}
          <div class="text">
            <a href={song.url} target="_blank" rel="noreferrer"><strong>{song.name}</strong></a>
            <span>{song.artists}</span>
            {#if song.addedBy}<span class="by">added by <bdi>{song.addedBy}</bdi></span>{/if}
          </div>
          <div class="votes" role="group" aria-label="Votes for {song.name}">
            {#if !song.mine}
              <button
                class="vote up"
                class:on={song.myVote === 1}
                onclick={() => vote(song, 1)}
                aria-pressed={song.myVote === 1}
                aria-label="Upvote {song.name}"
                title="Upvote">▲</button
              >
            {/if}
            <span
              class="score"
              class:positive={song.votes > 0}
              class:negative={song.votes < 0}
              title={song.mine ? 'Votes from other guests' : 'Votes'}>{song.votes}</span
            >
            {#if !song.mine}
              <button
                class="vote down"
                class:on={song.myVote === -1}
                onclick={() => vote(song, -1)}
                aria-pressed={song.myVote === -1}
                aria-label="Downvote {song.name}"
                title="Downvote">▼</button
              >
            {/if}
          </div>
          {#if song.mine}
            <button class="remove" onclick={() => remove(song)} disabled={busy !== null} aria-label="Remove {song.name}" title="Remove">
              {busy === song.id ? '…' : '✕'}
            </button>
          {/if}
        </div>
      {:else}
        {#if playlistError}
          <p class="error">{status.paused ? `Couldn't load the playlist: ${status.reason}.` : "Couldn't load the playlist right now. Trying again shortly."}</p>
        {:else if loaded && status.ready}
          <p class="note">No songs yet. Search above to add the first one.</p>
        {/if}
      {/each}
    </div>
    {#if songs.length}<p class="credit">Previews from Deezer</p>{/if}
  </section>

  <audio
    bind:this={audio}
    preload="none"
    onplaying={() => (previewState = 'playing')}
    onwaiting={() => (previewState = 'loading')}
    onpause={onPause}
    onended={() => (previewId = null)}
    onerror={previewFailed}
  ></audio>

  <dialog bind:this={nameDialog} class="name-box" aria-labelledby="name-title">
    <form onsubmit={submitName}>
      <h2 id="name-title">{pendingTrack ? "What's your name?" : 'Change your name'}</h2>
      <p class="hint">It shows under the songs you add. {NAME_MIN}–{NAME_MAX} characters, anything goes.</p>
      <input
        bind:value={nameInput}
        maxlength={NAME_MAX_UNITS}
        autocomplete="nickname"
        enterkeyhint="done"
        aria-label="Your name"
        aria-invalid={nameError ? 'true' : undefined}
      />
      {#if nameError}<p class="error">{nameError}</p>{/if}
      <div class="dialog-actions">
        <button type="button" onclick={closeNameBox}>Cancel</button>
        <button class="primary">{pendingTrack ? 'Add the song' : 'Save'}</button>
      </div>
    </form>
  </dialog>
</main>
{/if}

<style>
  main {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.9rem;
    padding: 2rem 1rem;
    width: min(32rem, 100%);
    box-sizing: border-box;
    /* One screen tall: the playlist scrolls inside it, so the search stays in view. */
    height: 100vh;
    height: 100dvh;
  }
  main.locked {
    height: auto;
    padding-top: 4rem;
    text-align: center;
  }
  h1 {
    color: #1db954;
    margin: 0;
  }
  p {
    margin: 0;
  }
  .me {
    margin-top: -0.6rem;
    font-size: 0.85rem;
    opacity: 0.75;
  }
  .link {
    padding: 0;
    border: none;
    border-radius: 0;
    text-decoration: underline;
  }
  .passcode {
    font: inherit;
    padding: 0.5em 1em;
    border-radius: 999px;
    border: 1px solid #888;
    background: transparent;
    color: inherit;
  }
  .playlist {
    display: flex;
    flex-direction: column;
    width: 100%;
    /* The rest of the screen, but never so little the list is hard to use:
       on a very short screen the whole page scrolls instead. */
    flex: 1;
    min-height: 14rem;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  h2 {
    font-size: 1rem;
    margin: 0.5rem 0 0.2rem;
  }
  h2 span {
    font-weight: normal;
    font-size: 0.85em;
    opacity: 0.6;
  }
  .idle {
    align-self: center;
    margin-bottom: 0.4rem;
    padding: 0.25em 0.9em;
    border-radius: 999px;
    font-size: 0.8rem;
    opacity: 0.75;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    padding: 0.35rem 0.55rem;
    border: 1px solid #8883;
    border-radius: 10px;
    font-size: 0.9rem;
  }
  /* The "added by" line makes the text taller than the cover art; less padding
     keeps such rows nearly as short as the rest. */
  .row.named {
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
  }
  .row.mine {
    border-color: #1db95488;
    background: #1db95412;
  }
  .row.flash {
    animation: flash 2s ease-out;
  }
  @keyframes flash {
    from {
      background: #1db95466;
      border-color: #1db954;
    }
  }
  .row img,
  .art {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 4px;
    background: #8883;
  }
  .play {
    flex: none;
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    padding: 0;
    border-radius: 50%;
    border-color: #8886;
    /* Closer to the cover art than the row's usual gap. */
    margin-right: -0.3rem;
  }
  .play svg {
    width: 1rem;
    height: 1rem;
    fill: currentColor;
  }
  .play:hover {
    border-color: #1db954;
    color: #1db954;
  }
  .play.active {
    border-color: #1db954;
    background: #1db954;
    color: #000;
  }
  .play.none {
    opacity: 0.4;
  }
  .spinner {
    width: 0.9rem;
    height: 0.9rem;
    box-sizing: border-box;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .credit {
    margin-top: 0.4rem;
    font-size: 0.75rem;
    opacity: 0.5;
    text-align: center;
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .text a {
    color: inherit;
    text-decoration: none;
  }
  /* The link, not the <strong> inside it: "…" only works on a block, and the
     link is one here (it's a flex item). */
  .text a,
  .text span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .text span {
    font-size: 0.85em;
    opacity: 0.7;
  }
  /* Who added it: a small third line that only songs with a name get. */
  .text .by {
    font-size: 0.72em;
    line-height: 1.15;
    opacity: 0.55;
  }
  .name-box {
    width: min(22rem, calc(100% - 2rem));
    box-sizing: border-box;
    padding: 1.25rem;
    border: 1px solid #8884;
    border-radius: 14px;
    background: #fff;
    color: inherit;
  }
  @media (prefers-color-scheme: dark) {
    .name-box {
      background: #0f172a;
    }
  }
  .name-box::backdrop {
    background: #0009;
  }
  .name-box form {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
  }
  .name-box h2 {
    margin: 0;
    font-size: 1.15rem;
  }
  .name-box input {
    font: inherit;
    padding: 0.6em 1em;
    border-radius: 999px;
    border: 1px solid #888;
    background: transparent;
    color: inherit;
  }
  .hint {
    font-size: 0.9rem;
    opacity: 0.75;
  }
  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
  .primary {
    background: #1db954;
    border-color: #1db954;
    color: #000;
    font-weight: 600;
  }
  .votes {
    flex: none;
    display: flex;
    align-items: center;
  }
  .vote {
    width: 2rem;
    height: 2rem;
    padding: 0;
    border-radius: 50%;
    border-color: transparent;
    font-size: 0.85rem;
    line-height: 1;
    opacity: 0.55;
  }
  .vote:hover {
    opacity: 1;
    border-color: #8886;
  }
  .vote.up.on {
    opacity: 1;
    color: #1db954;
    background: #1db95422;
  }
  .vote.down.on {
    opacity: 1;
    color: #e5484d;
    background: #e5484d22;
  }
  .score {
    min-width: 2.2rem;
    text-align: center;
    font-size: 1.3rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .score.positive {
    color: #1db954;
  }
  .score.negative {
    color: #e5484d;
  }
  .remove {
    flex: none;
    width: 2rem;
    height: 2rem;
    padding: 0;
    border-radius: 50%;
    line-height: 1;
  }
  .remove:hover:not(:disabled) {
    border-color: #e5484d;
    color: #e5484d;
  }
  .remove:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .ok {
    color: #1db954;
  }
  .info,
  .note {
    opacity: 0.75;
    text-align: center;
  }
  .error {
    color: #e5484d;
    text-align: center;
  }
</style>
