<script>
  /**
   * @typedef {{ id: string, name: string, artists: string, album: string,
   *   image: string | null, url: string, uri: string }} Track
   */

  /** @type {{ onselect?: (track: Track) => void }} */
  let { onselect } = $props()

  // Every search can cost a request to Spotify, so only once typing has paused
  // for a moment, and with at least 3 letters (the server ignores fewer).
  const DEBOUNCE_MS = 600
  const MIN_LENGTH = 3

  let query = $state('')
  /** @type {Track[]} */
  let results = $state([])
  let loading = $state(false)
  let error = $state('')
  let open = $state(false)
  let active = $state(-1)

  // Wait until typing pauses, then search. A new keystroke clears the timer
  // and aborts the previous request, so a slow old reply can't overwrite a newer one.
  $effect(() => {
    const q = query.trim()
    if (q.length < MIN_LENGTH) {
      results = []
      loading = false
      error = ''
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      loading = true
      error = ''
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        const body = await res.json()
        if (!res.ok) throw new Error(body.error ?? 'Search failed')
        results = body
        active = -1
        open = true
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return
        error = e instanceof Error ? e.message : 'Search failed'
        results = []
      } finally {
        if (!controller.signal.aborted) loading = false
      }
    }, DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  })

  // Picking a song hands it to the page and clears the box for the next search.
  /** @param {Track} track */
  function choose(track) {
    query = ''
    open = false
    onselect?.(track)
  }

  /** @param {KeyboardEvent} e */
  function onkeydown(e) {
    if (!open || results.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      active = (active + 1) % results.length
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      active = (active - 1 + results.length) % results.length
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault()
      choose(results[active])
    } else if (e.key === 'Escape') {
      open = false
    }
  }
</script>

<div class="search">
  <input
    type="search"
    placeholder="Search for a song…"
    autocomplete="off"
    role="combobox"
    aria-expanded={open && results.length > 0}
    aria-controls="song-results"
    aria-activedescendant={active >= 0 ? `song-${results[active]?.id}` : undefined}
    bind:value={query}
    {onkeydown}
    onfocus={() => (open = results.length > 0)}
    onblur={() => setTimeout(() => (open = false), 150)}
  />

  {#if loading}<span class="status">Searching…</span>{/if}
  {#if error}<p class="error">{error}</p>{/if}

  {#if open && results.length > 0}
    <ul id="song-results" role="listbox">
      {#each results as track, i (track.id)}
        <li
          id="song-{track.id}"
          role="option"
          aria-selected={i === active}
          class:active={i === active}
          onmousedown={(e) => {
            e.preventDefault()
            choose(track)
          }}
          onmouseenter={() => (active = i)}
        >
          {#if track.image}
            <img src={track.image} alt="" width="40" height="40" />
          {:else}
            <div class="placeholder"></div>
          {/if}
          <div class="text">
            <strong>{track.name}</strong>
            <span>{track.artists} · {track.album}</span>
          </div>
        </li>
      {/each}
    </ul>
  {:else if open && !loading && query.trim().length >= MIN_LENGTH && !error}
    <p class="status">No songs found</p>
  {/if}
</div>

<style>
  .search {
    position: relative;
    width: min(32rem, 100%);
  }
  input {
    width: 100%;
    box-sizing: border-box;
    font: inherit;
    padding: 0.75em 1em;
    border-radius: 999px;
    border: 1px solid #888;
    background: transparent;
    color: inherit;
  }
  .status {
    position: absolute;
    right: 1em;
    top: 0.8em;
    font-size: 0.85em;
    opacity: 0.6;
  }
  p.status {
    position: static;
    padding: 0 1em;
  }
  .error {
    color: #e5484d;
    padding: 0 1em;
  }
  ul {
    position: absolute;
    z-index: 10;
    left: 0;
    right: 0;
    margin: 0.4em 0 0;
    padding: 0.3em;
    list-style: none;
    border-radius: 12px;
    border: 1px solid #8884;
    background: Canvas;
    box-shadow: 0 8px 24px #0003;
  }
  li {
    display: flex;
    align-items: center;
    gap: 0.75em;
    padding: 0.4em 0.6em;
    border-radius: 8px;
    cursor: pointer;
    text-align: left;
  }
  li.active {
    background: #1db95433;
  }
  img,
  .placeholder {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 4px;
    background: #8883;
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .text strong,
  .text span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .text span {
    font-size: 0.85em;
    opacity: 0.7;
  }
</style>
