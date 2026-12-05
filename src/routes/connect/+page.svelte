<script>
  let { data } = $props()
</script>

<svelte:head>
  <title>Spotify connection · Graduation Playlist</title>
</svelte:head>

<main>
  <h1>Spotify connection</h1>
  <p class="hint">Needs the admin passcode. Log in as the <strong>party</strong> Spotify account, not your own.</p>

  {#if data.result}
    <p class={data.result.ok ? 'ok' : 'error'}>{data.result.message}</p>
  {/if}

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

  {#if data.status.connectedAs}
    <form method="POST" action="/disconnect">
      <input name="passcode" type="password" placeholder="Admin passcode" autocomplete="current-password" required />
      <button>Disconnect</button>
    </form>
  {:else}
    <form method="POST" action="/connect/start">
      <input name="passcode" type="password" placeholder="Admin passcode" autocomplete="current-password" required />
      <button disabled={!data.passcodeConfigured || !data.status.playlistConfigured}>Connect Spotify account</button>
    </form>
    {#if !data.passcodeConfigured}
      <p class="error">Set ADMIN_PASSCODE in .env and restart the server.</p>
    {/if}
  {/if}

  <p class="hint">
    After the party, remove the app at
    <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">spotify.com/account/apps</a>
    while logged in as the party account. That revokes the access for good.
  </p>
</main>

<style>
  main {
    width: min(36rem, 100%);
    padding: 2rem 1rem;
    box-sizing: border-box;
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
  button:disabled {
    opacity: 0.5;
    cursor: default;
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
