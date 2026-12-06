<script>
  let { data } = $props()

  /** @type {Record<string, string>} */
  const problems = {
    unknown: "This invite link doesn't work. Check that you opened the whole link.",
    disabled: 'This invite link has been turned off.',
    expired: 'This invite link has expired.',
    full: 'This invite link is full: everyone it was meant for has joined.',
  }
</script>

<svelte:head>
  <title>You're invited · Graduation Playlist</title>
</svelte:head>

<main>
  <h1>Graduation Playlist</h1>
  {#if data.state === 'open'}
    <p>You're invited to add songs to the graduation party playlist, and to vote on everyone else's.</p>
    {#if data.noCookie}
      <p class="error">
        Your browser didn't keep this site's cookie, and the playlist needs it to remember you. Allow cookies, or open the link in
        your usual browser, then tap Join again.
      </p>
    {/if}
    <form method="POST" action="/join">
      <input type="hidden" name="code" value={data.code} />
      <button>Join the playlist</button>
    </form>
  {:else}
    <p class="error">{problems[data.state]}</p>
    <p class="hint">Ask the host for a new one.</p>
  {/if}
</main>

<style>
  main {
    width: min(26rem, 100%);
    padding: 4rem 1.5rem;
    box-sizing: border-box;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  h1 {
    color: #1db954;
    margin: 0 0 0.5rem;
  }
  p {
    margin: 0;
  }
  button {
    margin-top: 0.5rem;
    padding: 0.75em 1.6em;
    border-radius: 999px;
    border-color: #1db954;
    background: #1db954;
    color: #000;
    font-weight: 600;
  }
  .hint {
    opacity: 0.75;
  }
  .error {
    color: #e5484d;
  }
</style>
