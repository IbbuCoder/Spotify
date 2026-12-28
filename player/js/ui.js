/* =========================================================================
   ui.js — draws everything you see and reacts to clicks.

   The idea: each "page" is a function that returns HTML text (renderHome,
   renderSearch, …). We put that text into <div id="view">. Clicks are handled
   with "event delegation": instead of adding a click listener to every song
   row, we add ONE listener to the whole page and look at what was clicked
   (via data-action="…" attributes). That keeps it fast even with 1000 songs.

   When data changes (a like, a new song playing…), other files call
   App.emit('something') and the listeners at the bottom of this file update
   just the parts of the screen that need it.
   ========================================================================= */
(function () {
  'use strict';
  const U = App.util;
  const { $, $$, escapeHtml: esc, icon, formatTime, toast } = U;
  const store = App.store;
  const lib = App.library;
  const player = App.player;

  const view = $('#view');
  let currentRoute = { name: 'home', param: '' };

  // Lists currently on screen, so a click on a row knows which list to play.
  // key -> { ids: [...], name: 'Liked Songs' }
  const lists = new Map();
  let listCounter = 0;

  // ======================================================================
  //  Small building blocks
  // ======================================================================

  // A cover: gradient + letter placeholder. If a real cover image exists it
  // gets loaded later by hydrateCovers() when it scrolls into view.
  function coverHtml(song, cls = '') {
    const [c1, c2] = U.gradientColors(song.title);
    const url = lib.peekCoverUrl(song);
    const img = url ? `<img src="${url}" alt="">` : '';
    const lazy = !url && lib.hasCover(song) ? `data-cover-id="${esc(song.id)}"` : '';
    return `<div class="cover ${cls}" data-song="${esc(song.id)}" ${lazy} style="--c1:${c1};--c2:${c2}"><span>${esc(U.firstLetter(song.title))}</span>${img}</div>`;
  }

  // Load real cover images only when they become visible on screen.
  const coverObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        coverObserver.unobserve(entry.target);
        loadCoverInto(entry.target);
      }
    }, { rootMargin: '200px' })
    : null;

  async function loadCoverInto(el) {
    const song = lib.get(el.dataset.coverId);
    if (!song) return;
    const url = await lib.getCoverUrl(song);
    if (url && !el.querySelector('img')) {
      const img = new Image();
      img.alt = '';
      img.src = url;
      el.appendChild(img);
    }
  }

  function hydrateCovers(root = document) {
    for (const el of $$('[data-cover-id]', root)) {
      if (el.dataset.hydrated) continue;
      el.dataset.hydrated = '1';
      if (coverObserver) coverObserver.observe(el);
      else loadCoverInto(el);
    }
  }

  function likeBtnHtml(id) {
    const liked = store.isLiked(id);
    return `<button class="icon-btn like-btn ${liked ? 'on' : ''}" data-action="like" data-like-id="${esc(id)}" aria-label="${liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}" title="${liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}">${icon(liked ? 'heartFilled' : 'heart')}</button>`;
  }

  // The per-song "Download for offline" button. Three looks:
  // grey arrow (not downloaded), green (downloaded), ring with % (downloading).
  function dlBtnInner(id) {
    const progress = lib.state.downloading.get(id);
    if (progress !== undefined) {
      const pct = Math.round(progress * 100);
      return { cls: 'busy', html: `<span class="dl-ring" style="--p:${pct}"></span>`, label: `Downloading ${pct}%` };
    }
    if (lib.isOffline(id)) return { cls: 'on', html: icon('downloaded'), label: 'Downloaded. Click to remove the download' };
    return { cls: '', html: icon('download'), label: 'Download for offline' };
  }
  function dlBtnHtml(id) {
    const d = dlBtnInner(id);
    return `<button class="icon-btn dl-btn ${d.cls}" data-action="download" data-dl-id="${esc(id)}" aria-label="${d.label}" title="${d.label}">${d.html}</button>`;
  }

  // One row in a song list.
  function songRowHtml(song, index, opts) {
    const playing = player.currentId === song.id;
    const dur = store.data.durations[song.id];
    const handle = opts.draggable
      ? `<button class="icon-btn drag-handle" data-drag-handle aria-label="Drag to reorder" title="Drag to reorder">${icon('drag')}</button>` : '';
    return `
      <div class="song-row ${playing ? 'playing' : ''}" data-action="play-row" data-id="${esc(song.id)}" data-index="${index}">
        <div class="sr-num">
          <span class="sr-index">${index + 1}</span>
          <span class="sr-eq" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="sr-play">${icon('play')}</span>
        </div>
        ${coverHtml(song, 'sm')}
        <div class="sr-text">
          <div class="sr-title">${esc(song.title)}${song.isVideoFile ? `<span class="badge">${esc(song.ext.toUpperCase())}</span>` : ''}</div>
          <div class="sr-artist">${artistLink(song.artist)}</div>
        </div>
        <div class="sr-actions">
          ${likeBtnHtml(song.id)}
          ${dlBtnHtml(song.id)}
          <span class="sr-dur">${dur ? formatTime(dur) : ''}</span>
          <button class="icon-btn" data-action="song-menu" aria-label="More options" title="More options">${icon('more')}</button>
          ${handle}
        </div>
      </div>`;
  }

  // A full list of songs. `name` is shown as "Playing from …".
  // opts.playlistId: list belongs to a playlist (enables "remove" + dragging)
  function songListHtml(songs, name, opts = {}) {
    const key = `l${++listCounter}`;
    lists.set(key, { ids: songs.map((s) => s.id), name, playlistId: opts.playlistId || null });
    if (!songs.length) return `<div class="empty-small">${esc(opts.emptyText || 'No songs here yet.')}</div>`;
    return `<div class="song-list" data-list="${key}" ${opts.playlistId ? `data-playlist="${esc(opts.playlistId)}"` : ''}>
      ${songs.map((s, i) => songRowHtml(s, i, opts)).join('')}
    </div>`;
  }

  // Big green "play this list" + shuffle buttons used on list pages.
  function listButtonsHtml(listName, ids, extra = '') {
    const disabled = ids.length ? '' : 'disabled';
    return `<div class="list-actions">
      <button class="play-btn big" data-action="play-list" data-list-name="${esc(listName)}" ${disabled} aria-label="Play">${icon('play')}</button>
      <button class="icon-btn big" data-action="shuffle-list" data-list-name="${esc(listName)}" ${disabled} aria-label="Shuffle play" title="Shuffle play">${icon('shuffle')}</button>
      ${extra}
    </div>`;
  }

  // Song objects for a list of ids, skipping ids that aren't in the library
  // any more (e.g. you deleted the file from GitHub).
  const countSongs = (n) => `${n} song${n === 1 ? '' : 's'}`;
  const songsFor = (ids) => ids.map((id) => lib.get(id)).filter(Boolean);

  // ---- Artists ----
  // "#/artist/Name" opens that artist's page. Artist names are links everywhere.
  const artistHref = (name) => `#/artist/${encodeURIComponent(name)}`;
  // "Pritam, KK" is two artists; each gets their own link and page.
  // ("Tyler, The Creator" is one, so a comma before "The" doesn't split.)
  const artistNames = (artist) => artist.split(/,\s+(?!the\b)/i).map((x) => x.trim()).filter(Boolean);
  const artistLink = (artist) => artistNames(artist).map((name) => `<a class="artist-link" href="${esc(artistHref(name))}" data-action="open-artist">${esc(name)}</a>`).join(', ');
  const sameArtist = (artist, name) => [artist, ...artistNames(artist)].some((x) => x.trim().toLowerCase() === name.trim().toLowerCase());
  // Most played first, then A-Z (like Spotify's "Popular").
  const byPopular = (a, b) => store.playCount(b.id) - store.playCount(a.id) || a.title.localeCompare(b.title);

  // ======================================================================
  //  Status / error messages
  // ======================================================================
  function libraryMessageHtml() {
    const st = lib.state;
    const settings = store.getSettings();
    if (st.status === 'loading' && !lib.songs.length) {
      return `<div class="message"><div class="spinner"></div><p>Loading your library…</p></div>`;
    }
    if (st.status === 'error' && st.error) {
      const e = st.error;
      const titles = {
        noSettings: 'Not connected yet',
        auth: 'Bad token',
        forbidden: 'Token has no access',
        notFound: 'Repo not found',
        noMusicFolder: 'No music/ folder yet',
        rateLimit: 'GitHub rate limit reached',
        network: 'Offline',
        tooBig: 'File too big',
      };
      const title = titles[e.kind] || 'Something went wrong';
      let body = `<p>${esc(e.message)}</p>`;
      if (e.kind === 'noMusicFolder') {
        body += `<p>Drop an MP3 or MP4 into <code>music/</code> and push it, then press <b>Refresh library</b>. Or press <b>Add songs</b>.</p>`;
      }
      const showSettings = ['noSettings', 'auth', 'forbidden', 'notFound'].includes(e.kind);
      const buttons = `
        ${showSettings ? '<a class="btn btn-primary" href="#/settings">Open Settings</a>' : ''}
        ${e.kind === 'noSettings' ? '<button class="btn btn-ghost" data-action="demo-on">Try demo mode</button>' : '<button class="btn btn-ghost" data-action="refresh">Try again</button>'}`;
      const note = st.fromCache && lib.songs.length ? '<p class="muted">Showing the song list saved from last time.</p>' : '';
      return `<div class="message ${lib.songs.length ? 'compact' : ''} message-${esc(e.kind)}"><h2>${esc(title)}</h2>${body}${note}<div class="message-actions">${buttons}</div></div>`;
    }
    if (st.status === 'ready' && !lib.songs.length) {
      return `<div class="message">
        <div class="message-icon">${icon('note')}</div>
        <h2>Your library is empty</h2>
        <p>Drop an MP3 or MP4 into <code>music/</code> and push it.</p>
        <p class="muted">Name files like <code>Artist - Song Title.mp3</code>. Repo: <code>${esc(settings.owner)}/${esc(settings.repo)}</code>, branch <code>${esc(settings.branch || 'default')}</code>.</p>
        <div class="message-actions"><button class="btn btn-primary" data-action="upload-songs">Add songs</button><button class="btn btn-ghost" data-action="refresh">Refresh library</button></div>
      </div>`;
    }
    return '';
  }

  // ======================================================================
  //  Pages
  // ======================================================================
  function greeting() {
    const h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  // A row of big song cards (used by "Recently played" and "On repeat").
  function cardRowHtml(title, songs, listName, sub = '') {
    if (!songs.length) return '';
    const key = `l${++listCounter}`;
    lists.set(key, { ids: songs.map((x) => x.id), name: listName });
    return `<section class="section">
      <h2 class="section-title">${esc(title)}</h2>
      ${sub ? `<p class="muted section-sub">${esc(sub)}</p>` : ''}
      <div class="card-grid" data-list="${key}">
        ${songs.map((x, i) => `
          <div class="card ${player.currentId === x.id ? 'playing' : ''}" data-action="play-row" data-id="${esc(x.id)}" data-index="${i}">
            <div class="card-art">${coverHtml(x, 'lg')}<span class="card-play">${icon('play')}</span></div>
            <div class="card-title">${esc(x.title)}</div>
            <div class="card-sub">${artistLink(x.artist)}</div>
          </div>`).join('')}
      </div>
    </section>`;
  }

  function recentSectionHtml() {
    const recent = songsFor(store.data.recent).slice(0, 8);
    // "On repeat": the songs you've played most (at least 3 times).
    const top = lib.songs.filter((x) => store.playCount(x.id) >= 3).sort(byPopular).slice(0, 8);
    return cardRowHtml('Recently played', recent, 'Recently played')
      + cardRowHtml('On repeat', top, 'On repeat', 'The songs you play the most');
  }

  function renderHome() {
    const songs = lib.songs;
    const sort = store.data.prefs.sort;
    return `
      <h1 class="page-title">${greeting()}</h1>
      ${libraryMessageHtml()}
      <div id="recent-section">${recentSectionHtml()}</div>
      ${songs.length ? `
      <section class="section">
        <div class="section-head">
          <h2 class="section-title">All songs <span class="count">${songs.length}</span></h2>
          <button class="btn btn-ghost btn-sm" data-action="find-covers" title="Look up the real album covers">${icon('image')} Find covers</button>
          <label class="sort">Sort
            <select data-action="sort" aria-label="Sort songs">
              <option value="title" ${sort === 'title' ? 'selected' : ''}>Title</option>
              <option value="artist" ${sort === 'artist' ? 'selected' : ''}>Artist</option>
            </select>
          </label>
        </div>
        ${listButtonsHtml('All songs', songs)}
        ${songListHtml(songs, 'All songs')}
      </section>` : ''}`;
  }

  // Does a song match the search text? Every word you type must appear
  // somewhere in the title, artist or filename (in any order, any case).
  function matches(song, query) {
    const hay = `${song.title} ${song.artist} ${song.album} ${song.name}`.toLowerCase();
    return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
  }

  function searchResultsHtml(q) {
    if (!lib.songs.length) return libraryMessageHtml();
    if (!q.trim()) {
      return `<p class="muted search-hint">Search ${lib.songs.length} song${lib.songs.length === 1 ? '' : 's'} by title or artist.</p>`;
    }
    const found = lib.songs.filter((s) => matches(s, q));
    if (!found.length) return `<div class="empty-small">No songs match “${esc(q)}”.</div>`;
    // Artists whose name matches get a round button that opens their page.
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const artists = [...new Set(lib.songs.map((x) => x.artist))]
      .filter((a) => a !== 'Unknown Artist' && words.every((w) => a.toLowerCase().includes(w)));
    const artistsHtml = artists.length ? `<h2 class="section-title">Artists</h2>
      <div class="artist-chips">${artists.map((a) => {
        const pic = lib.songs.find((x) => sameArtist(x.artist, a) && lib.hasCover(x)) || lib.songs.find((x) => sameArtist(x.artist, a));
        return `<a class="artist-chip" href="${esc(artistHref(a))}">${coverHtml(pic, 'sm round')}<span>${esc(a)}</span></a>`;
      }).join('')}</div>` : '';
    return `${artistsHtml}<h2 class="section-title">Songs <span class="count">${found.length}</span></h2>${songListHtml(found, `Search: ${q}`)}`;
  }

  function renderSearch(param) {
    const q = new URLSearchParams(param).get('q') || '';
    return `
      <div class="search-box">
        ${icon('search')}
        <input type="search" id="search-input" class="input" placeholder="What do you want to listen to?" value="${esc(q)}" autocomplete="off" aria-label="Search songs">
      </div>
      <div id="search-results">${searchResultsHtml(q)}</div>`;
  }

  function renderLibrary() {
    const liked = songsFor(store.data.liked);
    const offline = lib.songs.filter((s) => lib.isOffline(s.id));
    const pls = store.data.playlists;
    return `
      <div class="page-head-row">
        <h1 class="page-title">Your Library</h1>
        <button class="btn btn-primary" data-action="new-playlist">${icon('add')} New playlist</button>
      </div>
      <div class="tile-grid">
        <a class="tile tile-liked" href="#/liked">
          <div class="tile-art liked-art">${icon('heartFilled')}</div>
          <div><div class="tile-title">Liked Songs</div><div class="tile-sub">${liked.length} song${liked.length === 1 ? '' : 's'}</div></div>
        </a>
        <a class="tile" href="#/downloads">
          <div class="tile-art downloads-art">${icon('downloaded')}</div>
          <div><div class="tile-title">Downloaded</div><div class="tile-sub">${offline.length} song${offline.length === 1 ? '' : 's'} available offline</div></div>
        </a>
        ${pls.map((p) => playlistTileHtml(p)).join('')}
      </div>
      ${pls.length ? '' : '<p class="muted lib-gap">No playlists yet. Create one, then add songs with the ••• button on any song.</p>'}
      ${lib.songs.length ? `
      <h2 class="section-title">Made for you</h2>
      <div class="tile-grid">
        ${Object.entries(SMART).map(([id, x]) => tileHtml(`#/smart/${id}`, `smart-${id}`, x.icon, x.title, x.about)).join('')}
        ${tileHtml('#/year', 'smart-year', 'note', 'Your year in music', 'Top songs, artists and minutes')}
      </div>` : ''}
      ${albumList().length ? `
      <div class="section-head"><h2 class="section-title">Albums</h2><a class="link-btn" href="#/albums">Show all</a></div>
      ${albumGridHtml(albumList().slice(0, 6))}` : ''}`;
  }

  // ---- Smart playlists: lists that make themselves ----
  function tileHtml(href, art, iconName, title, sub) {
    return `<a class="tile" href="${href}">
      <div class="tile-art"><div class="smart-art ${art}">${icon(iconName)}</div></div>
      <div><div class="tile-title">${esc(title)}</div><div class="tile-sub">${esc(sub)}</div></div>
    </a>`;
  }
  const addedAt = (x) => x.added || store.data.seen[x.id] || 0;
  const SMART = {
    most: { title: 'Most played', icon: 'repeat', about: 'Your top 50', empty: 'Play some songs and your favorites show up here. A song counts after 30 seconds.',
      songs: () => lib.songs.filter((x) => store.playCount(x.id) > 0).sort(byPopular).slice(0, 50) },
    recent: { title: 'Recently added', icon: 'add', about: 'Newest songs first', empty: 'Add some songs first.',
      songs: () => lib.songs.slice().sort((a, b) => addedAt(b) - addedAt(a)).slice(0, 50) },
    never: { title: 'Never played', icon: 'play', about: "Songs you haven't tried yet", empty: "You've played every song. Nice!",
      songs: () => lib.songs.filter((x) => !store.playCount(x.id)) },
  };
  function renderSmart(id) {
    const x = SMART[id];
    if (!x) return renderLibrary();
    const songs = x.songs();
    return `
      ${pageHeaderHtml({ kind: 'Made for you', title: x.title, sub: countSongs(songs.length), art: `<div class="smart-art smart-${id}">${icon(x.icon)}</div>` })}
      ${listButtonsHtml(x.title, songs)}
      ${songListHtml(songs, x.title, { emptyText: x.empty })}`;
  }

  // ---- Albums ----
  const albumHref = (name) => `#/album/${encodeURIComponent(name)}`;
  const albumSongs = (name) => lib.songs.filter((x) => x.album && x.album.toLowerCase() === name.trim().toLowerCase());
  function albumList() {
    const map = new Map();
    for (const x of lib.songs) {
      if (!x.album) continue;
      const key = x.album.toLowerCase();
      if (!map.has(key)) map.set(key, { name: x.album, songs: [] });
      map.get(key).songs.push(x);
    }
    // Biggest albums first, then A-Z.
    return [...map.values()].sort((a, b) => b.songs.length - a.songs.length || a.name.localeCompare(b.name));
  }
  // The artist shown for an album: the one on every song, or "Various artists".
  function albumArtist(songs) {
    const shared = artistNames(songs[0].artist).filter((n) => songs.every((x) => sameArtist(x.artist, n)));
    return shared.length ? shared.join(', ') : 'Various artists';
  }
  function albumGridHtml(albums) {
    return `<div class="card-grid">${albums.map((a) => `
      <a class="card" href="${esc(albumHref(a.name))}">
        <div class="card-art">${coverHtml(a.songs.find((x) => lib.hasCover(x)) || a.songs[0], 'lg')}</div>
        <div class="card-title">${esc(a.name)}</div>
        <div class="card-sub">${esc(albumArtist(a.songs))} · ${countSongs(a.songs.length)}</div>
      </a>`).join('')}</div>`;
  }
  function renderAlbums() {
    const albums = albumList();
    const left = lib.songs.filter((x) => !x.album).length;
    return `
      <h1 class="page-title">Albums</h1>
      ${albums.length ? albumGridHtml(albums) : '<p class="muted">No albums yet.</p>'}
      ${left ? `<p class="muted lib-gap">${countSongs(left)} ${left === 1 ? "doesn't" : "don't"} have an album yet. <b>Find covers</b> on Home adds the album name too.</p>` : ''}`;
  }
  function renderAlbum(name) {
    const songs = albumSongs(name);
    if (!songs.length) {
      if (lib.state.status === 'loading') return '<div class="message"><div class="spinner"></div></div>';
      return `<div class="message"><h2>Album not found</h2><p>Its songs may have been deleted.</p><a class="btn btn-primary" href="#/albums">All albums</a></div>`;
    }
    const artist = albumArtist(songs);
    return `
      ${pageHeaderHtml({ kind: 'Album', title: songs[0].album, sub: `${artist === 'Various artists' ? artist : artistLink(artist)} · ${countSongs(songs.length)}`, art: coverHtml(songs.find((x) => lib.hasCover(x)) || songs[0], 'fill') })}
      ${listButtonsHtml(songs[0].album, songs)}
      ${songListHtml(songs, songs[0].album)}`;
  }

  // ---- Your year in music ----
  function renderYear(param) {
    const years = store.statYears();
    const year = years.includes(param) ? param : years[0] || String(new Date().getFullYear());
    const y = store.statsFor(year);
    const minutes = Object.values(y.secs).reduce((a, b) => a + b, 0) / 60;
    const mins = (secs) => { const m = Math.round(secs / 60); return m < 1 ? 'under a minute' : `${m.toLocaleString()} minute${m === 1 ? '' : 's'}`; };
    const top = Object.entries(y.secs).sort((a, b) => b[1] - a[1]);
    const artists = {};
    for (const [id, secs] of top) {
      const who = U.parseSongName(id.split('/').pop()).artist;
      for (const n of artistNames(who)) artists[n] = (artists[n] || 0) + secs;
    }
    const topArtists = Object.entries(artists).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const bestDay = Object.entries(y.days).sort((a, b) => b[1] - a[1])[0];
    const first = Object.keys(y.days).sort()[0];
    const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
    const songs = songsFor(top.map(([id]) => id)).slice(0, 10);
    const stat = (big, small) => `<div class="year-stat"><b>${esc(big)}</b><span>${esc(small)}</span></div>`;
    return `
      <div class="page-head-row"><h1 class="page-title">Your ${esc(year)} in music</h1>
        ${years.length > 1 ? `<div class="year-tabs">${years.map((x) => `<a class="btn btn-sm ${x === year ? 'btn-primary' : 'btn-ghost'}" href="#/year/${x}">${x}</a>`).join('')}</div>` : ''}</div>
      ${!top.length ? '<p class="muted">Nothing here yet. Play some music and check back!</p>' : `
      <div class="year-stats">
        ${stat(minutes < 1 ? '<1' : Math.round(minutes).toLocaleString(), 'minutes listened')}
        ${stat(top.length, `different song${top.length === 1 ? '' : 's'}`)}
        ${stat(Object.keys(y.days).length, `day${Object.keys(y.days).length === 1 ? '' : 's'} with music`)}
        ${bestDay ? stat(day(bestDay[0]), `biggest day (${mins(bestDay[1])})`) : ''}
      </div>
      <h2 class="section-title">Top artists</h2>
      <ol class="year-artists">${topArtists.map(([n, secs]) => `<li><a class="artist-link" href="${esc(artistHref(n))}">${esc(n)}</a><i style="--w:${Math.round((secs / topArtists[0][1]) * 100)}%"></i><span class="muted">${mins(secs)}</span></li>`).join('')}</ol>
      <h2 class="section-title">Top songs</h2>
      ${listButtonsHtml(`Top songs ${year}`, songs)}
      ${songListHtml(songs, `Top songs ${year}`)}
      <p class="muted lib-gap">Counted since ${day(first)}.</p>`}`;
  }

  function playlistArt(p) {
    const first = songsFor(p.songs)[0];
    if (first) return coverHtml(first, 'fill');
    return `<div class="cover fill empty-art">${icon('note')}</div>`;
  }
  function playlistTileHtml(p) {
    const n = songsFor(p.songs).length;
    return `<a class="tile" href="#/playlist/${encodeURIComponent(p.id)}">
      <div class="tile-art">${playlistArt(p)}</div>
      <div><div class="tile-title">${esc(p.name)}</div><div class="tile-sub">Playlist · ${n} song${n === 1 ? '' : 's'}</div></div>
    </a>`;
  }

  function pageHeaderHtml({ kind, title, sub, art, cls = '' }) {
    return `<header class="page-header ${cls}">
      <div class="ph-art">${art}</div>
      <div class="ph-text">
        <div class="ph-kind">${esc(kind)}</div>
        <h1 class="ph-title">${esc(title)}</h1>
        <div class="ph-sub">${sub}</div>
      </div>
    </header>`;
  }

  function renderLiked() {
    const songs = songsFor(store.data.liked);
    return `
      ${pageHeaderHtml({ kind: 'Playlist', title: 'Liked Songs', sub: `${songs.length} song${songs.length === 1 ? '' : 's'}`, art: `<div class="liked-art big">${icon('heartFilled')}</div>`, cls: 'ph-liked' })}
      ${listButtonsHtml('Liked Songs', songs)}
      ${songListHtml(songs, 'Liked Songs', { emptyText: 'Songs you like will appear here. Tap the heart on any song.' })}`;
  }

  function renderDownloads() {
    const songs = lib.songs.filter((s) => lib.isOffline(s.id));
    const note = lib.hasCacheApi ? '' : '<p class="muted">Offline downloads need the player to run on https:// (e.g. GitHub Pages) or http://localhost.</p>';
    return `
      ${pageHeaderHtml({ kind: 'Offline', title: 'Downloaded', sub: `${songs.length} song${songs.length === 1 ? '' : 's'} saved on this device`, art: `<div class="downloads-art big">${icon('downloaded')}</div>`, cls: 'ph-downloads' })}
      ${note}
      ${listButtonsHtml('Downloaded', songs)}
      ${songListHtml(songs, 'Downloaded', { emptyText: 'Press the download button next to a song to keep it on this device.' })}`;
  }

  function renderPlaylist(id) {
    const p = store.getPlaylist(id);
    if (!p) return `<div class="message"><h2>Playlist not found</h2><p>It may have been deleted.</p><a class="btn btn-primary" href="#/library">Back to Library</a></div>`;
    const songs = songsFor(p.songs);
    const missing = p.songs.length - songs.length;
    const extra = `
      <button class="btn btn-ghost btn-sm" data-action="add-songs" data-playlist-id="${esc(p.id)}">${icon('playlistAdd')} Add songs</button>
      <button class="icon-btn" data-action="rename-playlist" data-playlist-id="${esc(p.id)}" aria-label="Rename playlist" title="Rename">${icon('edit')}</button>
      <button class="icon-btn" data-action="delete-playlist" data-playlist-id="${esc(p.id)}" aria-label="Delete playlist" title="Delete">${icon('trash')}</button>`;
    return `
      ${pageHeaderHtml({ kind: 'Playlist', title: p.name, sub: `${songs.length} song${songs.length === 1 ? '' : 's'}${missing ? ` · ${missing} not in library right now` : ''}`, art: playlistArt(p) })}
      ${listButtonsHtml(p.name, songs, extra)}
      ${songs.length > 1 ? '<p class="muted hint">Drag the ☰ handle to reorder.</p>' : ''}
      ${songListHtml(songs, p.name, { playlistId: p.id, draggable: true, emptyText: 'This playlist is empty. Press “Add songs”, or use ••• → Add to playlist on any song.' })}`;
  }

  function renderArtist(name) {
    const songs = lib.songs.filter((x) => sameArtist(x.artist, name)).sort(byPopular);
    if (!songs.length) {
      if (lib.state.status === 'loading') return libraryMessageHtml() || '<div class="message"><div class="spinner"></div></div>';
      return `<div class="message"><h2>No songs by ${esc(name)}</h2><p>They may have been renamed or deleted.</p><a class="btn btn-primary" href="#/home">Back home</a></div>`;
    }
    const realName = songs.flatMap((x) => [x.artist, ...artistNames(x.artist)]).find((x) => x.toLowerCase() === name.trim().toLowerCase()) || name;
    const plays = songs.reduce((n, x) => n + store.playCount(x.id), 0);
    // Header picture: the first of their songs that has one.
    const pic = songs.find((x) => lib.hasCover(x)) || songs[0];
    const sub = `${songs.length} song${songs.length === 1 ? '' : 's'}${plays ? ` · ${plays} play${plays === 1 ? '' : 's'}` : ''}`;
    return `
      ${pageHeaderHtml({ kind: 'Artist', title: realName, sub, art: coverHtml(pic, 'fill'), cls: 'ph-artist' })}
      ${listButtonsHtml(realName, songs)}
      <h2 class="section-title">Popular</h2>
      ${songListHtml(songs, realName)}`;
  }

  function renderSettings() {
    const s = store.getSettings();
    const firstRun = !s.demo && !store.hasGithubSettings(s);
    return `
      <h1 class="page-title">Settings</h1>
      ${firstRun ? `<div class="welcome">
        <h2>Welcome 👋</h2>
        <p>Type your GitHub username and the repo your songs are in, then press <b>Save &amp; connect</b>. (On your GitHub Pages site this is filled in for you.)</p>
        <p>Just want to look around first? <button class="link-btn" data-action="demo-on">Try demo mode</button>. It plays generated test tones.</p>
      </div>` : ''}
      ${s.demo ? `<div class="welcome demo-note">
        <h2>Demo mode is on</h2>
        <p>The library is made of generated test tones. Press <b>Turn off demo mode</b> to go back to your real music.</p>
        <button class="btn btn-ghost btn-sm" data-action="demo-off">Turn off demo mode</button>
      </div>` : ''}

      <section class="settings-card">
        <h2>Where your songs are</h2>
        <p class="muted">The player plays every MP3/MP4 in the <code>music/</code> folder of this GitHub repo.</p>
        <form id="settings-form" class="form" autocomplete="off">
          <label>GitHub username
            <input class="input" name="owner" value="${esc(s.owner)}" placeholder="your-username" required spellcheck="false" autocapitalize="off">
          </label>
          <label>Repo name
            <input class="input" name="repo" value="${esc(s.repo)}" placeholder="Spotify" required spellcheck="false" autocapitalize="off">
          </label>
          <label>Branch
            <input class="input" name="branch" value="${esc(s.branch)}" placeholder="Leave empty" spellcheck="false" autocapitalize="off">
            <small class="muted">Leave empty to use the repo's default branch (where GitHub website uploads go).</small>
          </label>
          <label><span>Token <span class="muted">(optional, leave empty)</span></span>
            <div class="token-row">
              <input class="input" name="token" type="password" value="${esc(s.token)}" placeholder="Not needed for a public repo" spellcheck="false" autocapitalize="off">
              <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-token">Show</button>
            </div>
            <small class="muted">Only needed if you see a “rate limit” message or make the repo private. Stored only in this browser.</small>
          </label>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary">Save &amp; connect</button>
            ${s.token ? '<button type="button" class="btn btn-ghost" data-action="forget-token">Forget token</button>' : ''}
          </div>
          <div id="settings-status" class="settings-status" aria-live="polite"></div>
        </form>
        <details class="howto">
          <summary>How do I add songs?</summary>
          <p>Easiest: press <b>Add songs</b> (green button, top right) and follow the steps. Or by hand on github.com:</p>
          <ol>
            <li>On github.com, open your repo and click the <b>music</b> folder.</li>
            <li>Click <b>Add file → Upload files</b>, drag your songs in, then click <b>Commit changes</b>.</li>
            <li>Name songs like <code>Artist - Song Title.mp3</code> so the artist shows up.</li>
            <li>Come back here and press <b>Refresh library</b> (top right).</li>
          </ol>
          <p class="muted">The GitHub website only takes files up to 25 MB. Keep songs under that, or use GitHub Desktop for files up to 100 MB.</p>
        </details>
        <details class="howto">
          <summary>How do I make a token? (only if you need one)</summary>
          <ol>
            <li>On GitHub: profile picture → <b>Settings</b> → <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b>.</li>
            <li><b>Repository access</b>: <b>Only select repositories</b> → pick your songs repo.</li>
            <li><b>Permissions</b> → Repository permissions → <b>Contents</b> → <b>Read-only</b>. Nothing else.</li>
            <li>Click <b>Generate token</b>, copy it (starts with <code>github_pat_</code>) and paste it above.</li>
          </ol>
        </details>
      </section>

      <section class="settings-card">
        <h2>Playback</h2>
        <label class="switch-row"><input type="checkbox" data-pref="level" ${store.data.prefs.level ? 'checked' : ''}>
          <span><b>Even volume</b><small class="muted">Turns loud songs down so they match. Starts with the next song.${player.isIOS ? ' On iPhone this works for MP3s, not MP4s.' : ''}</small></span></label>
        <label class="switch-row"><select data-pref="crossfade" aria-label="Crossfade" ${player.canFade ? '' : 'disabled'}>
            ${[[0, 'Off'], [3, '3 s'], [6, '6 s'], [10, '10 s']].map(([v, t]) => `<option value="${v}" ${player.canFade && Number(store.data.prefs.crossfade) === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
          <span><b>Crossfade</b><small class="muted">${player.canFade ? 'Blends the end of a song into the next one.' : "iPhones don't let websites do this."}</small></span></label>
        ${player.isIOS ? `<label class="switch-row"><input type="checkbox" data-pref="keepReady" ${store.data.prefs.keepReady ? 'checked' : ''}>
          <span><b>Stay ready while paused</b><small class="muted">Lets you press play on the lock screen after a long pause. Uses a little battery, for up to an hour after you pause.</small></span></label>` : ''}
      </section>

      <section class="settings-card">
        <h2>Sync between devices</h2>
        <p class="muted">Keeps your liked songs, playlists and play counts the same on every device where you turn this on.</p>
        ${lib.state.status && s.demo ? '<p class="muted">Turn off demo mode first.</p>' : s.token ? `
        <label class="switch-row"><input type="checkbox" id="sync-toggle" ${App.sync.isOn() ? 'checked' : ''}>
          <span><b>Sync this device</b><small class="muted">Your repo is public, so anyone who looks could see these lists and counts. Your token is never saved there.</small></span></label>
        <div id="sync-status" class="settings-status" aria-live="polite">${syncStatusHtml()}</div>` : '<p class="muted">First set up your upload key: press <b>Add songs</b> (top right) and follow the steps. You need to do this once on each device.</p>'}
      </section>

      <section class="settings-card">
        <h2>Demo mode</h2>
        <p class="muted">Plays a few generated test tones (and one short test video) without a token, so you can check the player works.</p>
        ${s.demo
          ? '<button class="btn btn-ghost" data-action="demo-off">Turn off demo mode</button>'
          : '<button class="btn btn-ghost" data-action="demo-on">Turn on demo mode</button>'}
      </section>

      <section class="settings-card">
        <h2>Backup &amp; move to another device</h2>
        <p class="muted">Export saves your liked songs, playlists, listening stats and queue to a .json file. Import it on another device to get the same setup. (Your token is <b>not</b> included.) Importing <b>replaces</b> what's on this device.</p>
        <div class="form-actions">
          <button class="btn btn-ghost" data-action="export">Export</button>
          <button class="btn btn-ghost" data-action="import">Import</button>
          <input type="file" id="import-file" accept="application/json,.json" hidden>
        </div>
      </section>

      <section class="settings-card">
        <h2>Storage on this device</h2>
        <div id="storage-info" class="muted">Checking…</div>
        <div class="form-actions">
          <button class="btn btn-ghost btn-sm" data-action="clear-recent">Clear recently-played cache</button>
          <button class="btn btn-ghost btn-sm" data-action="clear-offline">Remove all downloads</button>
        </div>
      </section>

      <section class="settings-card">
        <h2>Keyboard shortcuts</h2>
        <table class="shortcuts">
          <tr><td><kbd>Space</kbd></td><td>Play / pause</td></tr>
          <tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Seek back / forward 5 seconds (hold Shift for 15)</td></tr>
          <tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Volume up / down</td></tr>
        </table>
      </section>`;
  }

  function syncStatusHtml() {
    if (!App.sync.isOn()) return '';
    const st = App.sync.state;
    if (st.status === 'syncing') return '<span class="spinner small"></span> Syncing…';
    if (st.status === 'error') return `<span class="sync-bad">${esc(st.error)}</span> <button class="link-btn" data-action="sync-now">Try again</button>`;
    const last = App.sync.last;
    return `${last ? `Last synced ${esc(new Date(last).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}` : 'Not synced yet'} · <button class="link-btn" data-action="sync-now">Sync now</button>`;
  }
  App.on('sync', () => { const box = $('#sync-status'); if (box) box.innerHTML = syncStatusHtml(); });

  async function fillStorageInfo() {
    const box = $('#storage-info');
    if (!box) return;
    const sizes = await lib.cacheSizes();
    if (!sizes.available) {
      box.innerHTML = 'Caching is off because the player isn\'t running on https:// or http://localhost. Songs will re-download every time.';
      return;
    }
    let quota = '';
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (est.quota) quota = ` · Browser allows this site about ${U.formatBytes(est.quota)}`;
    }
    box.innerHTML = `Downloaded for offline: <b>${sizes.offlineCount}</b> song(s), ${U.formatBytes(sizes.offline)}<br>
      Recently played cache: <b>${sizes.recentCount}</b> song(s), ${U.formatBytes(sizes.recent)} (keeps the last 25)${quota}`;
  }

  // ======================================================================
  //  Router: which page to show, based on the part of the URL after "#"
  //  e.g.  #/home   #/search?q=abc   #/playlist/pl_123
  // ======================================================================
  const safeDecode = (text) => { try { return decodeURIComponent(text); } catch { return text; } }; // a stray % won't crash the app
  function parseRoute() {
    const hash = location.hash.replace(/^#\/?/, '');
    const [pathPart, query = ''] = hash.split('?');
    const [name, ...rest] = pathPart.split('/');
    return { name: name || 'home', param: name === 'search' ? query : safeDecode(rest.join('/')) };
  }

  function render() {
    const route = parseRoute();
    const sameRoute = route.name === currentRoute.name && route.param === currentRoute.param;
    currentRoute = route;
    lists.clear();
    const pages = {
      home: renderHome, search: renderSearch, library: renderLibrary, liked: renderLiked,
      downloads: renderDownloads, playlist: renderPlaylist, settings: renderSettings,
      artist: renderArtist, smart: renderSmart, albums: renderAlbums, album: renderAlbum, year: renderYear,
    };
    const page = pages[route.name] || renderHome;
    const main = $('#main');
    const scroll = main.scrollTop;
    view.innerHTML = page(route.param);
    view.dataset.page = route.name;
    // Keep the scroll position when the same page is re-drawn; jump to top on a new page.
    main.scrollTop = sameRoute ? scroll : 0;
    hydrateCovers(view);
    updateNav();
    renderTopbar();
    if (route.name === 'settings') fillStorageInfo();
    if (route.name === 'search') {
      const input = $('#search-input');
      // Don't pop up the phone keyboard on re-draws, only when arriving at Search.
      if (!sameRoute) input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
  }

  // ======================================================================
  //  Sidebar, tab bar, top bar
  // ======================================================================
  const NAV = [
    { name: 'home', label: 'Home', icon: 'home' },
    { name: 'search', label: 'Search', icon: 'search' },
    { name: 'library', label: 'Your Library', short: 'Library', icon: 'library' },
    { name: 'settings', label: 'Settings', icon: 'settings' },
  ];
  function navHtml(mobile) {
    return NAV.map((n) => `<a href="#/${n.name}" data-nav="${n.name}">${icon(n.icon)}<span>${mobile && n.short ? n.short : n.label}</span></a>`).join('');
  }

  function updateNav() {
    // Liked / playlist / downloads pages belong to the "Library" tab.
    const active = ['liked', 'playlist', 'downloads', 'smart', 'albums', 'album', 'year'].includes(currentRoute.name) ? 'library' : currentRoute.name;
    for (const a of $$('[data-nav]')) a.classList.toggle('active', a.dataset.nav === active);
    for (const a of $$('#sidebar-lib [data-href]')) {
      a.classList.toggle('active', a.getAttribute('href') === location.hash);
    }
  }

  function renderSidebarLibrary() {
    const pls = store.data.playlists;
    $('#sidebar-lib').innerHTML = `
      <a class="side-item" href="#/liked" data-href>
        <div class="side-art liked-art">${icon('heartFilled')}</div>
        <div><div class="side-title">Liked Songs</div><div class="side-sub">${countSongs(songsFor(store.data.liked).length)}</div></div>
      </a>
      <a class="side-item" href="#/downloads" data-href>
        <div class="side-art downloads-art">${icon('downloaded')}</div>
        <div><div class="side-title">Downloaded</div><div class="side-sub">Offline</div></div>
      </a>
      ${pls.map((p) => `
        <a class="side-item" href="#/playlist/${encodeURIComponent(p.id)}" data-href>
          <div class="side-art">${playlistArt(p)}</div>
          <div><div class="side-title">${esc(p.name)}</div><div class="side-sub">Playlist · ${countSongs(songsFor(p.songs).length)}</div></div>
        </a>`).join('')}`;
    hydrateCovers($('#sidebar-lib'));
    updateNav();
  }

  function renderTopbar() {
    const s = store.getSettings();
    const st = lib.state;
    const bits = [];
    if (s.demo) bits.push('<span class="pill pill-demo">Demo mode</span>');
    if (st.fromCache && st.status === 'error') bits.push('<span class="pill pill-warn">Offline · saved list</span>');
    if (st.status === 'loading') bits.push('<span class="pill">Refreshing…</span>');
    $('#topbar-status').innerHTML = bits.join('');
    const btn = $('#refresh-btn');
    btn.innerHTML = `${icon('refresh', st.status === 'loading' ? 'spin' : '')}<span class="long-label">Refresh library</span><span class="short-label">Refresh</span>`;
    const add = $('#add-songs-btn');
    add.innerHTML = `${icon('add')}<span>Add songs</span>`;
    add.hidden = s.demo; // nothing to upload to in demo mode
    btn.disabled = st.status === 'loading';
  }

  // ======================================================================
  //  Player bar + Now Playing
  // ======================================================================
  function renderTrack() {
    const song = player.currentSong();
    const st = player.state;
    $('#player-bar').classList.toggle('empty', !song);
    document.body.classList.toggle('has-track', Boolean(song));
    if (!song) {
      $('#pb-cover').innerHTML = '';
      $('#pb-title').textContent = 'Nothing playing';
      $('#pb-artist').textContent = lib.songs.length ? 'Pick a song to start' : '';
      $('#pb-like').hidden = true;
    } else {
      $('#pb-cover').innerHTML = coverHtml(song, 'sm');
      $('#pb-title').textContent = song.title;
      $('#pb-artist').innerHTML = artistLink(song.artist);
      $('#pb-like').hidden = false;
      $('#np-cover').innerHTML = coverHtml(song, 'fill');
      $('#np-title').textContent = song.title;
      $('#np-artist').innerHTML = artistLink(song.artist);
      $('#np-context').textContent = st.fromUserQueue ? 'Your queue' : (st.context.name || 'Your library');
      // Blurry coloured background in Now Playing, based on the song.
      const [c1] = U.gradientColors(song.title);
      $('#np-bg').style.setProperty('--np-color', c1);
      hydrateCovers($('#player-bar'));
      hydrateCovers($('#now-playing'));
    }
    // Show the video instead of the cover when the file has a picture.
    $('#now-playing').classList.toggle('show-video', Boolean(song && st.hasVideo === true));
    document.title = song ? `${song.title} · ${song.artist}` : 'Spotify';
    updateLikeButtons();
    updateDownloadButtons();
    updatePlayingRows();
    renderState();
    renderTime();
  }

  function renderState() {
    const st = player.state;
    const playing = st.status === 'playing';
    const loading = st.status === 'loading';
    for (const id of ['#pb-play', '#np-play', '#pb-play-mobile']) {
      const b = $(id);
      b.innerHTML = loading ? '<span class="spinner small"></span>' : icon(playing ? 'pause' : 'play');
      b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      b.classList.toggle('loading', loading);
    }
    for (const id of ['#pb-shuffle', '#np-shuffle']) {
      $(id).innerHTML = icon('shuffle');
      $(id).classList.toggle('on', st.shuffle);
      $(id).title = st.shuffle ? 'Shuffle: on' : 'Shuffle: off';
    }
    const repeatTitle = { off: 'Repeat: off', all: 'Repeat: all', one: 'Repeat: one song' }[st.repeat];
    for (const id of ['#pb-repeat', '#np-repeat']) {
      $(id).innerHTML = icon(st.repeat === 'one' ? 'repeatOne' : 'repeat');
      $(id).classList.toggle('on', st.repeat !== 'off');
      $(id).title = repeatTitle;
      $(id).setAttribute('aria-label', repeatTitle);
    }
    const npLoading = $('#np-loading');
    npLoading.hidden = !loading;
    npLoading.innerHTML = loading ? `<span class="spinner"></span><span>Loading ${Math.round(st.loadProgress * 100)}%</span>` : '';
    document.body.classList.toggle('is-playing', playing);
    updatePlayingRows();
  }

  // The seek bars. While you drag one, we stop moving it from the code.
  let dragging = false;
  function renderTime() {
    const d = player.duration();
    const t = player.currentTime();
    const st = player.state;
    let pct = isFinite(d) && d > 0 ? (t / d) * 100 : 0;
    if (st.status === 'loading') pct = 0;
    for (const [seekId, timeId, durId] of [['#pb-seek', '#pb-time', '#pb-duration'], ['#np-seek', '#np-time', '#np-duration']]) {
      if (!dragging) {
        $(seekId).value = Math.round(pct * 10);
        $(seekId).style.setProperty('--pct', `${pct}%`);
        $(timeId).textContent = formatTime(t);
      }
      $(durId).textContent = formatTime(d);
    }
    // Mobile mini-player: the thin bar shows download progress while loading.
    const mini = st.status === 'loading' ? st.loadProgress * 100 : pct;
    $('#pb-mini-progress').style.width = `${mini}%`;
    $('#pb-mini-progress').classList.toggle('loading', st.status === 'loading');
  }

  function renderVolume() {
    const v = player.muted ? 0 : player.volume;
    $('#pb-volume').value = Math.round(v * 100);
    $('#pb-volume').style.setProperty('--pct', `${v * 100}%`);
    $('#pb-mute').innerHTML = icon(v === 0 ? 'volumeOff' : 'volume');
    $('#pb-mute').title = player.muted ? 'Unmute' : 'Mute';
  }

  // Update every heart on screen without re-drawing the whole page.
  function updateLikeButtons() {
    for (const b of $$('[data-like-id]')) {
      const liked = store.isLiked(b.dataset.likeId);
      b.classList.toggle('on', liked);
      b.innerHTML = icon(liked ? 'heartFilled' : 'heart');
      b.title = b.ariaLabel = liked ? 'Remove from Liked Songs' : 'Save to Liked Songs';
    }
    const id = player.currentId;
    for (const sel of ['#pb-like', '#np-like']) {
      const b = $(sel);
      const liked = id && store.isLiked(id);
      b.classList.toggle('on', Boolean(liked));
      b.innerHTML = icon(liked ? 'heartFilled' : 'heart');
      b.title = liked ? 'Remove from Liked Songs' : 'Save to Liked Songs';
    }
  }

  function updateDownloadButtons(onlyId) {
    for (const b of $$('[data-dl-id]')) {
      if (onlyId && b.dataset.dlId !== onlyId) continue;
      const d = dlBtnInner(b.dataset.dlId);
      b.className = `icon-btn dl-btn ${d.cls}`;
      b.innerHTML = d.html;
      b.title = d.label;
      b.setAttribute('aria-label', d.label);
    }
    const id = player.currentId;
    const npd = $('#np-download');
    if (id) {
      const d = dlBtnInner(id);
      npd.className = `icon-btn dl-btn ${d.cls}`;
      npd.innerHTML = d.html;
      npd.title = d.label;
    }
  }

  // Highlight (green text + bouncing bars) the song that's playing.
  function updatePlayingRows() {
    const id = player.currentId;
    for (const row of $$('#view .song-row, #view .card')) {
      row.classList.toggle('playing', row.dataset.id === id);
    }
  }

  // ---- Now Playing open/close ----
  function openNowPlaying() {
    if (!player.currentSong()) return;
    $('#now-playing').hidden = false;
    document.body.classList.add('np-open');
    renderTrack();
    player.syncVideo(); // start the music video picture, if there is one
  }
  // Swipe down on Now Playing to close it (like Spotify / Apple Music).
  // Ignored when you're dragging the seek bar or the page is scrolled down.
  function wireSwipeToClose() {
    const np = $('#now-playing');
    let startY = null, dy = 0;
    np.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('input') || np.scrollTop > 0) { startY = null; return; }
      startY = e.touches[0].clientY; dy = 0;
      np.classList.add('dragging');
    }, { passive: true });
    np.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      dy = Math.max(0, e.touches[0].clientY - startY);
      np.style.transform = dy ? `translateY(${dy}px)` : '';
    }, { passive: true });
    const end = () => {
      if (startY === null) return;
      startY = null;
      np.classList.remove('dragging');
      np.style.transform = '';
      if (dy > 110) closeNowPlaying();
    };
    np.addEventListener('touchend', end);
    np.addEventListener('touchcancel', end);
  }

  function closeNowPlaying() {
    $('#now-playing').hidden = true;
    document.body.classList.remove('np-open');
    player.syncVideo(); // stop the picture (the sound keeps playing)
  }

  // ======================================================================
  //  Queue panel
  // ======================================================================
  let queueOpen = false;
  function toggleQueue(force) {
    queueOpen = typeof force === 'boolean' ? force : !queueOpen;
    $('#queue-panel').hidden = !queueOpen;
    document.body.classList.toggle('queue-open', queueOpen);
    $('#pb-queue').classList.toggle('on', queueOpen);
    if (queueOpen) renderQueue();
  }

  function queueRowHtml(song, attrs, removable) {
    return `<div class="queue-row song-row" data-id="${esc(song.id)}" ${attrs}>
      ${coverHtml(song, 'sm')}
      <div class="sr-text"><div class="sr-title">${esc(song.title)}</div><div class="sr-artist">${esc(song.artist)}</div></div>
      ${removable}
    </div>`;
  }

  function renderQueue() {
    if (!queueOpen) return;
    const panel = $('#queue-panel');
    const cur = player.currentSong();
    const up = player.upcoming();
    const userSongs = up.user.map((id, i) => ({ song: lib.get(id), i })).filter((x) => x.song);
    const ctx = up.context.slice(0, 100);
    panel.innerHTML = `
      <div class="queue-head">
        <h2>Queue</h2>
        <button class="icon-btn" data-action="close-queue" aria-label="Close queue">${icon('close')}</button>
      </div>
      <div class="queue-body">
        <h3>Now playing</h3>
        ${cur ? `<div class="queue-row song-row queue-now-row playing" data-id="${esc(cur.id)}">${coverHtml(cur, 'sm')}<div class="sr-text"><div class="sr-title">${esc(cur.title)}</div><div class="sr-artist">${esc(cur.artist)}</div></div></div>` : '<p class="muted">Nothing playing.</p>'}
        ${userSongs.length ? `
          <div class="queue-sub"><h3>Next in queue</h3><button class="link-btn" data-action="clear-queue">Clear</button></div>
          ${userSongs.map(({ song, i }) => queueRowHtml(song, `data-action="queue-jump" data-kind="user" data-qindex="${i}"`,
            `<button class="icon-btn" data-action="queue-remove" data-qindex="${i}" aria-label="Remove from queue" title="Remove from queue">${icon('close')}</button>`)).join('')}` : ''}
        ${ctx.length ? `
          <div class="queue-sub"><h3>Next from: ${esc(up.contextName || 'your library')}</h3></div>
          ${ctx.map(({ id, index }) => queueRowHtml(lib.get(id), `data-action="queue-jump" data-kind="context" data-qindex="${index}"`, '')).join('')}
          ${up.context.length > ctx.length ? `<p class="muted">…and ${up.context.length - ctx.length} more</p>` : ''}` : ''}
        ${!userSongs.length && !ctx.length && cur ? `<p class="muted">Nothing after this song${player.state.repeat === 'all' ? ' (repeat all will start over)' : ''}.</p>` : ''}
      </div>`;
    hydrateCovers(panel);
  }

  // ======================================================================
  //  "•••" song menu
  // ======================================================================
  function closeMenu() { $('#menu-root').innerHTML = ''; }

  function openSongMenu(songId, anchor, playlistId) {
    const song = lib.get(songId);
    if (!song) return;
    const pls = store.data.playlists;
    const offline = lib.isOffline(songId);
    $('#menu-root').innerHTML = `
      <div class="menu-backdrop" data-action="close-menu"></div>
      <div class="menu" role="menu">
        <div class="menu-head"><b>${esc(song.title)}</b><span>${esc(song.artist)}</span></div>
        <button role="menuitem" data-menu="queue">${icon('addToQueue')} Add to queue</button>
        <button role="menuitem" data-menu="like">${icon(store.isLiked(songId) ? 'heartFilled' : 'heart')} ${store.isLiked(songId) ? 'Remove from Liked Songs' : 'Save to Liked Songs'}</button>
        <button role="menuitem" data-menu="download">${icon(offline ? 'downloaded' : 'download')} ${offline ? 'Remove download' : 'Download for offline'}</button>
        ${playlistId ? `<button role="menuitem" data-menu="remove-from-playlist">${icon('trash')} Remove from this playlist</button>` : ''}
        <button role="menuitem" data-menu="picture">${icon('image')} Change picture</button>
        <button role="menuitem" data-menu="artist">${icon('person')} Go to artist</button>
        ${song.album ? `<button role="menuitem" data-menu="album">${icon('note')} Go to album</button>` : ''}
        <button role="menuitem" data-menu="edit">${icon('edit')} Edit info</button>
        <button role="menuitem" data-menu="delete" class="danger">${icon('trash')} Delete song</button>
        <div class="menu-sep">Add to playlist</div>
        <button role="menuitem" data-menu="new-playlist">${icon('add')} New playlist…</button>
        ${pls.map((p) => `<button role="menuitem" data-menu="add-to" data-pid="${esc(p.id)}">${icon('playlistAdd')} ${esc(p.name)}${p.songs.includes(songId) ? ' <span class="muted">(added)</span>' : ''}</button>`).join('')}
      </div>`;
    const menu = $('#menu-root .menu');
    // Position the menu next to the button, but keep it on screen.
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = r.right - mw;
    let top = r.bottom + 4;
    if (left < 8) left = 8;
    if (left + mw > innerWidth - 8) left = innerWidth - mw - 8;
    if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.querySelector('button').focus();

    menu.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-menu]');
      if (!b) return;
      closeMenu();
      switch (b.dataset.menu) {
        case 'queue': player.addToQueue(songId); break;
        case 'like': store.toggleLike(songId); break;
        case 'download': offline ? lib.removeDownload(song) : lib.downloadForOffline(song); break;
        case 'remove-from-playlist':
          store.removeFromPlaylist(playlistId, songId);
          toast(`Removed from ${store.getPlaylist(playlistId).name}`);
          break;
        case 'artist': closeNowPlaying(); location.hash = artistHref(artistNames(song.artist)[0] || song.artist); break;
        case 'album': closeNowPlaying(); location.hash = albumHref(song.album); break;
        case 'edit': App.upload.editInfo(song); break;
        case 'delete': App.upload.deleteSong(song); break;
        case 'picture': App.upload.changeCover(song); break;
        case 'new-playlist': {
          const name = await U.promptDialog('New playlist', `My playlist #${pls.length + 1}`, 'Create');
          if (!name) return;
          const p = store.createPlaylist(name);
          store.addToPlaylist(p.id, songId);
          toast(`Added to ${p.name}`, 'success');
          break;
        }
        case 'add-to': {
          const p = store.getPlaylist(b.dataset.pid);
          if (store.addToPlaylist(p.id, songId)) toast(`Added to ${p.name}`, 'success');
          else toast(`Already in ${p.name}`);
          break;
        }
      }
    });
  }

  // ======================================================================
  //  Sleep timer
  // ======================================================================
  function renderSleep() {
    const st = player.sleepStatus();
    const label = st === 'end' ? 'End' : st ? `${st}m` : '';
    for (const id of ['#np-sleep', '#pb-sleep']) {
      const b = $(id);
      if (!b) continue;
      b.innerHTML = `${icon('moon')}${label ? `<span class="sleep-left">${label}</span>` : ''}`;
      b.classList.toggle('on', Boolean(st));
      b.title = st === 'end' ? 'Sleep timer: end of this song' : st ? `Sleep timer: ${st} min left` : 'Sleep timer';
    }
  }

  function openSleepMenu(anchor) {
    const st = player.sleepStatus();
    const opts = [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], ['end', 'End of this song']];
    $('#menu-root').innerHTML = `
      <div class="menu-backdrop" data-action="close-menu"></div>
      <div class="menu sleep-menu" role="menu">
        <div class="menu-head"><b>Sleep timer</b><span>${st ? (st === 'end' ? 'Stops when this song ends' : `Stops in ${st} min`) : 'Stop the music after…'}</span></div>
        ${opts.map(([v, t]) => `<button role="menuitem" data-sleep="${v}">${icon('moon')} ${t}</button>`).join('')}
        ${st ? `<button role="menuitem" data-sleep="0" class="danger">${icon('close')} Turn off timer</button>` : ''}
      </div>`;
    const menu = $('#menu-root .menu');
    const r = anchor.getBoundingClientRect();
    let left = Math.min(Math.max(8, r.left + r.width / 2 - menu.offsetWidth / 2), innerWidth - menu.offsetWidth - 8);
    let top = r.top - menu.offsetHeight - 6;
    if (top < 8) top = r.bottom + 6;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sleep]');
      if (!b) return;
      closeMenu();
      const v = b.dataset.sleep;
      player.setSleepTimer(v === 'end' ? 'end' : Number(v));
      if (v === '0') toast('Sleep timer off');
      else toast(v === 'end' ? 'Music will stop when this song ends' : `Music will stop in ${b.textContent.trim()}`, 'success');
    });
  }
  App.on('sleep', renderSleep);

  // ======================================================================
  //  "Add songs" picker for playlists
  // ======================================================================
  function openAddSongs(playlistId) {
    const m = U.openModal(`
      <h2>Add songs</h2>
      <input type="search" class="input" placeholder="Search your library" aria-label="Search songs to add">
      <div class="picker-list"></div>
      <div class="modal-actions"><button class="btn btn-primary" data-act="done">Done</button></div>`);
    const input = $('input', m.modal);
    const listEl = $('.picker-list', m.modal);
    const draw = () => {
      const p = store.getPlaylist(playlistId);
      const found = lib.songs.filter((s) => matches(s, input.value));
      listEl.innerHTML = found.map((s) => {
        const added = p.songs.includes(s.id);
        return `<div class="picker-row">
          ${coverHtml(s, 'sm')}
          <div class="sr-text"><div class="sr-title">${esc(s.title)}</div><div class="sr-artist">${esc(s.artist)}</div></div>
          <button class="btn btn-sm ${added ? 'btn-ghost' : 'btn-primary'}" data-add="${esc(s.id)}">${added ? 'Added' : 'Add'}</button>
        </div>`;
      }).join('') || '<p class="muted">No songs found.</p>';
      hydrateCovers(listEl);
    };
    draw();
    input.focus();
    input.addEventListener('input', draw);
    listEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-add]');
      if (!b) return;
      const p = store.getPlaylist(playlistId);
      if (p.songs.includes(b.dataset.add)) store.removeFromPlaylist(playlistId, b.dataset.add);
      else store.addToPlaylist(playlistId, b.dataset.add);
      draw();
    });
    const close = () => m.close();
    $('[data-act="done"]', m.modal).addEventListener('click', close);
    m.backdrop.addEventListener('mousedown', (e) => { if (e.target === m.backdrop) close(); });
    m.modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }

  // ======================================================================
  //  Drag to reorder (playlists). Uses "pointer events", which work the same
  //  for mouse, touch and pen, so it also works on phones.
  // ======================================================================
  function startDrag(e, handle) {
    const row = handle.closest('.song-row');
    const listEl = row.parentElement;
    const playlistId = listEl.dataset.playlist;
    if (!playlistId) return;
    e.preventDefault();
    const rows = $$('.song-row', listEl);
    const from = rows.indexOf(row);
    const startY = e.clientY;
    const rowH = row.offsetHeight;
    let to = from;
    row.classList.add('dragging');
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev) => {
      const dy = ev.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      to = U.clamp(from + Math.round(dy / rowH), 0, rows.length - 1);
      // Slide the other rows out of the way to show where it will land.
      rows.forEach((r, i) => {
        if (r === row) return;
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -rowH;
        if (from > to && i < from && i >= to) shift = rowH;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      rows.forEach((r) => { r.style.transform = ''; });
      row.classList.remove('dragging');
      if (to !== from) store.movePlaylistSong(playlistId, row.dataset.id, rows[to].dataset.id); // re-draws the page
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  // ======================================================================
  //  Actions: what happens when you click things
  // ======================================================================
  async function newPlaylist() {
    const name = await U.promptDialog('New playlist', `My playlist #${store.data.playlists.length + 1}`, 'Create');
    if (!name) return;
    const p = store.createPlaylist(name);
    location.hash = `#/playlist/${encodeURIComponent(p.id)}`;
  }

  async function setDemo(on) {
    store.saveSettings({ demo: on });
    closeNowPlaying();
    player.pause();
    lib.forgetCovers();
    lib.state.songs = [];
    App.emit('library');
    location.hash = '#/home';
    await lib.loadLibrary();
    toast(on ? 'Demo mode on: playing generated test tones' : 'Demo mode off', 'success');
  }

  function exportFile() {
    const blob = new Blob([JSON.stringify(store.exportData(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `spotify-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Exported. Check your downloads folder.', 'success');
  }

  async function importFile(file) {
    try {
      let obj;
      try { obj = JSON.parse(await file.text()); } catch { throw new Error('That file is not valid JSON.'); }
      store.parseImport(obj); // throws if the file is wrong, BEFORE asking to replace anything
      const ok = await U.confirmDialog('Import backup?',
        `This replaces the liked songs, playlists, recently played and queue on this device with the ones in "${file.name}".`, 'Import');
      if (!ok) return;
      store.importData(obj);
      player.restore();
      toast('Imported!', 'success');
      render();
      renderSidebarLibrary();
    } catch (err) {
      toast(`Import failed: ${err.message}`, 'error', 6000);
    }
  }

  async function handleSettingsSubmit(form) {
    const fd = new FormData(form);
    const next = {
      owner: String(fd.get('owner')).trim(),
      repo: String(fd.get('repo')).trim(),
      branch: String(fd.get('branch')).trim(),
      token: String(fd.get('token')).trim(),
    };
    // Looks the status line up fresh each time, because the page may be re-drawn.
    const showStatus = (cls, html) => {
      const el = $('#settings-status');
      if (!el) return;
      el.className = `settings-status ${cls}`;
      el.innerHTML = html;
    };
    showStatus('', '<span class="spinner small"></span> Connecting to GitHub…');
    let message;
    try {
      const files = await App.github.testConnection(next);
      const songCount = files.filter((f) => /\.(mp3|mp4|m4a|aac|wav|ogg|oga|opus|flac|m4v|webm|mov)$/i.test(f.name)).length;
      message = songCount
        ? `Connected! Found ${songCount} song${songCount === 1 ? '' : 's'} in music/.`
        : 'Connected! The music/ folder is empty: drop an MP3 or MP4 into music/ and push it.';
      store.saveSettings({ ...next, demo: false });
      lib.forgetCovers();
      await lib.loadLibrary();
      render(); // re-draw Settings (removes the welcome box)
      showStatus('ok', U.escapeHtml(message));
      if (songCount) setTimeout(() => { if (currentRoute.name === 'settings') location.hash = '#/home'; }, 900);
    } catch (err) {
      // Save anyway when the only problem is the missing folder: the connection works.
      if (err.kind === 'noMusicFolder') {
        store.saveSettings({ ...next, demo: false });
        await lib.loadLibrary();
        render();
        showStatus('ok', 'Connected! But there is no music/ folder in this repo yet. Drop an MP3 or MP4 into music/ and push it.');
        return;
      }
      showStatus('error', U.escapeHtml(err.message));
    }
  }

  // ---- One click listener for the whole app ----
  document.addEventListener('click', async (e) => {
    let target = e.target.closest('[data-action]');
    if (!target) return;
    // On phones, tapping a song row / card / the mini player should play or
    // open it, even if your finger lands on the artist name. So there the
    // artist name acts like the rest of the row instead of being a link.
    if (target.dataset.action === 'open-artist' && window.matchMedia('(max-width: 768px)').matches
        && target.closest('.song-row, .card, #player-bar')) {
      e.preventDefault();
      target = target.parentElement.closest('[data-action]');
      if (!target) return;
    }
    const action = target.dataset.action;
    const listEl = target.closest('[data-list]');
    const list = listEl ? lists.get(listEl.dataset.list) : null;

    switch (action) {
      case 'open-artist':
        if (e.defaultPrevented) return; // already handled (the mini player on phones)
        // Otherwise it's a normal link: the browser opens the page. Just get Now Playing out of the way.
        if (!$('#now-playing').hidden) closeNowPlaying();
        return;
      case 'play-row': {
        if (!list) return;
        const id = target.dataset.id;
        // Clicking the song that's already loaded just pauses/resumes it.
        if (player.currentId === id && player.state.context.name === list.name) player.togglePlay();
        else player.playContext(list.ids, id, list.name);
        break;
      }
      case 'play-list':
      case 'shuffle-list': {
        const l = [...lists.values()].find((x) => x.name === target.dataset.listName);
        if (!l || !l.ids.length) return;
        if (action === 'shuffle-list' && !player.state.shuffle) player.toggleShuffle();
        if (action === 'play-list' && player.state.context.name === l.name && player.currentId && l.ids.includes(player.currentId)) {
          player.togglePlay();
        } else {
          player.playContext(l.ids, null, l.name);
        }
        break;
      }
      case 'like':
        e.stopPropagation();
        store.toggleLike(target.dataset.likeId);
        break;
      case 'download': {
        e.stopPropagation();
        const song = lib.get(target.dataset.dlId);
        if (!song) return;
        if (lib.isOffline(song.id)) {
          if (await U.confirmDialog('Remove download?', `"${song.title}" will need the internet to play again.`, 'Remove', true)) lib.removeDownload(song);
        } else {
          lib.downloadForOffline(song);
        }
        break;
      }
      case 'song-menu': {
        e.stopPropagation();
        const row = target.closest('[data-id]');
        openSongMenu(row.dataset.id, target, list && list.playlistId);
        break;
      }
      case 'close-menu': closeMenu(); break;
      case 'sort': break; // handled by the "change" listener below
      case 'refresh': refreshLibrary(); break;
      case 'new-playlist': newPlaylist(); break;
      case 'add-songs': openAddSongs(target.dataset.playlistId); break;
      case 'rename-playlist': {
        const p = store.getPlaylist(target.dataset.playlistId);
        const name = await U.promptDialog('Rename playlist', p.name, 'Save');
        if (name) store.renamePlaylist(p.id, name);
        break;
      }
      case 'delete-playlist': {
        const p = store.getPlaylist(target.dataset.playlistId);
        if (await U.confirmDialog('Delete playlist?', `"${p.name}" will be deleted. The songs stay in your library.`, 'Delete', true)) {
          store.deletePlaylist(p.id);
          location.hash = '#/library';
          toast('Playlist deleted');
        }
        break;
      }
      case 'demo-on': setDemo(true); break;
      case 'demo-off': setDemo(false); break;
      case 'toggle-token': {
        const input = $('#settings-form [name="token"]');
        input.type = input.type === 'password' ? 'text' : 'password';
        target.textContent = input.type === 'password' ? 'Show' : 'Hide';
        break;
      }
      case 'forget-token':
        if (await U.confirmDialog('Forget token?', 'The token will be deleted from this device. You can paste it again any time.', 'Forget', true)) {
          store.saveSettings({ token: '' });
          render();
          toast('Token removed from this device');
        }
        break;
      case 'sync-now': App.sync.sync(); break;
      case 'export': exportFile(); break;
      case 'import': $('#import-file').click(); break;
      case 'clear-recent':
        await lib.clearCache('recent');
        toast('Cleared the recently-played cache');
        fillStorageInfo();
        break;
      case 'clear-offline':
        if (await U.confirmDialog('Remove all downloads?', 'Downloaded songs will need the internet to play again.', 'Remove all', true)) {
          await lib.clearCache('offline');
          toast('All downloads removed');
          fillStorageInfo();
        }
        break;
      case 'close-queue': toggleQueue(false); break;
      case 'queue-jump': player.jumpTo(target.dataset.kind, Number(target.dataset.qindex)); break;
      case 'queue-remove': e.stopPropagation(); player.removeFromUserQueue(Number(target.dataset.qindex)); break;
      case 'clear-queue': player.clearUserQueue(); break;
    }
  });

  // Sort dropdown + import file picker.
  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-action="sort"]')) {
      store.setPref('sort', e.target.value);
      lib.resort();
    }
    if (e.target.dataset.pref) {
      const t = e.target;
      player.setPref(t.dataset.pref, t.type === 'checkbox' ? t.checked : Number(t.value));
    }
    if (e.target.id === 'sync-toggle') App.sync.setOn(e.target.checked);
    if (e.target.id === 'import-file' && e.target.files[0]) {
      importFile(e.target.files[0]);
      e.target.value = '';
    }
  });

  // Settings form.
  document.addEventListener('submit', (e) => {
    if (e.target.id === 'settings-form') {
      e.preventDefault();
      handleSettingsSubmit(e.target);
    }
  });

  // Instant search: re-draw only the results while you type (not the input,
  // so the cursor and phone keyboard stay put). The URL is updated too, so
  // the browser's back button returns to the same search.
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'search-input') return;
    const q = e.target.value;
    lists.clear();
    $('#search-results').innerHTML = searchResultsHtml(q);
    hydrateCovers($('#search-results'));
    const newHash = q ? `#/search?q=${encodeURIComponent(q)}` : '#/search';
    history.replaceState(null, '', newHash);
    currentRoute = parseRoute();
  });

  // Drag handles.
  document.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-drag-handle]');
    if (handle) startDrag(e, handle);
  });
  // Stop a click on a drag handle from also playing the song.
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-drag-handle]')) e.stopPropagation();
  }, true);

  // Close menus with Escape or when the page scrolls/resizes.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#menu-root').innerHTML) closeMenu();
      else if (!$('#now-playing').hidden) closeNowPlaying();
    }
  });
  window.addEventListener('resize', closeMenu);
  $('#main').addEventListener('scroll', closeMenu, { passive: true });

  function refreshLibrary() {
    lib.forgetCovers();
    lib.loadLibrary().then(() => {
      const st = lib.state;
      if (st.status === 'ready') toast(`Library refreshed: ${lib.songs.length} song${lib.songs.length === 1 ? '' : 's'}`, 'success');
      else if (st.error) toast(st.error.message, 'error', 7000);
    });
  }

  // ======================================================================
  //  Player bar + Now Playing buttons
  // ======================================================================
  function wireControls() {
    const on = (sel, fn) => $(sel).addEventListener('click', fn);
    on('#pb-play', () => player.togglePlay());
    on('#pb-play-mobile', (e) => { e.stopPropagation(); player.togglePlay(); });
    on('#np-play', () => player.togglePlay());
    on('#pb-next', () => player.next());
    on('#np-next', () => player.next());
    on('#pb-prev', () => player.prev());
    on('#np-prev', () => player.prev());
    on('#pb-shuffle', () => player.toggleShuffle());
    on('#np-shuffle', () => player.toggleShuffle());
    on('#pb-repeat', () => player.cycleRepeat());
    on('#np-repeat', () => player.cycleRepeat());
    on('#pb-queue', () => toggleQueue());
    on('#np-queue', () => { closeNowPlaying(); toggleQueue(true); });
    on('#pb-mute', () => player.toggleMute());
    on('#pb-expand', () => openNowPlaying());
    on('#pb-open', () => openNowPlaying());
    on('#np-close', () => closeNowPlaying());
    on('#np-done', () => closeNowPlaying());
    wireSwipeToClose();
    on('#pb-like', () => { if (player.currentId) store.toggleLike(player.currentId); });
    on('#np-like', () => { if (player.currentId) store.toggleLike(player.currentId); });
    on('#np-download', async () => {
      const song = player.currentSong();
      if (!song) return;
      if (lib.isOffline(song.id)) {
        if (await U.confirmDialog('Remove download?', `"${song.title}" will need the internet to play again.`, 'Remove', true)) lib.removeDownload(song);
      } else lib.downloadForOffline(song);
    });
    on('#np-more', (e) => { if (player.currentId) openSongMenu(player.currentId, e.currentTarget); });
    on('#np-sleep', (e) => openSleepMenu(e.currentTarget));
    on('#pb-sleep', (e) => openSleepMenu(e.currentTarget));
    renderSleep();
    setInterval(renderSleep, 20000); // keep "12m" counting down
    // On phones, tapping the mini player (not a button) opens Now Playing.
    $('#player-bar').addEventListener('click', (e) => {
      if (window.matchMedia('(max-width: 768px)').matches && !e.target.closest('button, input')) {
        e.preventDefault(); // the artist name in it is a link; here it should just open Now Playing
        openNowPlaying();
      }
    });
    on('#sb-new-playlist', () => newPlaylist());
    on('#refresh-btn', () => refreshLibrary());

    // Seek bars: "input" fires while dragging (just update the time text),
    // "change" fires when you let go (actually jump there).
    for (const id of ['#pb-seek', '#np-seek']) {
      const input = $(id);
      input.addEventListener('input', () => {
        dragging = true;
        const d = player.duration();
        const pct = input.value / 10;
        input.style.setProperty('--pct', `${pct}%`);
        if (isFinite(d)) {
          $(id === '#pb-seek' ? '#pb-time' : '#np-time').textContent = formatTime((pct / 100) * d);
        }
      });
      // If you let go where you started, there's no "change", so stop here too.
      for (const ev of ['pointerup', 'pointercancel', 'touchend', 'blur']) input.addEventListener(ev, () => setTimeout(() => { dragging = false; }, 0));
      input.addEventListener('change', () => {
        dragging = false;
        const d = player.duration();
        if (isFinite(d)) player.seek((input.value / 1000) * d);
        renderTime();
      });
    }
    $('#pb-volume').addEventListener('input', (e) => player.setVolume(e.target.value / 100));

    // Static icons that never change.
    $('#pb-prev').innerHTML = icon('prev');
    $('#pb-next').innerHTML = icon('next');
    $('#np-prev').innerHTML = icon('prev');
    $('#np-next').innerHTML = icon('next');
    $('#pb-queue').innerHTML = icon('queue');
    $('#np-queue').innerHTML = icon('queue');
    $('#pb-expand').innerHTML = icon('up');
    $('#np-close').innerHTML = icon('down');
    $('#np-more').innerHTML = icon('more');
    $('#sb-new-playlist').innerHTML = icon('add');
    $('#lib-title').innerHTML = `${icon('library')}<span>Your Library</span>`;
    $('#side-nav').innerHTML = navHtml(false);
    $('#tabbar').innerHTML = navHtml(true);
  }

  // ======================================================================
  //  Listen for changes from the rest of the app
  // ======================================================================
  App.on('library', () => {
    // Don't re-draw Settings while you're on it (it would wipe what you typed).
    if (currentRoute.name === 'settings') { renderTopbar(); fillStorageInfo(); } else render();
    renderSidebarLibrary();
    renderTrack();
    renderQueue();
  });
  App.on('liked', () => {
    updateLikeButtons();
    if (currentRoute.name === 'liked' || currentRoute.name === 'library') render();
    renderSidebarLibrary();
  });
  App.on('playlists', () => {
    if (['playlist', 'library'].includes(currentRoute.name)) render();
    renderSidebarLibrary();
  });
  App.on('played', () => { if (['smart', 'artist', 'year'].includes(currentRoute.name) && !$('#menu-root').innerHTML) render(); });
  App.on('recent', () => {
    const box = $('#recent-section');
    if (box) { box.innerHTML = recentSectionHtml(); hydrateCovers(box); }
  });
  App.on('track', () => {
    renderTrack();
    renderQueue();
    // Fill in the length of the song in any list row, now that we know it.
    const id = player.currentId;
    const d = store.data.durations[id];
    if (d) for (const row of $$('#view .song-row')) if (row.dataset.id === id) $('.sr-dur', row).textContent = formatTime(d);
  });
  App.on('state', renderState);
  App.on('time', renderTime);
  App.on('loadProgress', () => { renderState(); renderTime(); });
  App.on('volume', renderVolume);
  App.on('queue', renderQueue);
  App.on('downloads', () => {
    updateDownloadButtons();
    if (currentRoute.name === 'downloads') render();
  });
  App.on('downloadProgress', (id) => updateDownloadButtons(id));
  // A picture turned up for a song (e.g. cover art found inside the MP3, or
  // you changed it): put it into every copy of that song's cover on screen.
  App.on('cover', async (id) => {
    const song = lib.get(id);
    // Not loaded yet (e.g. the picture was just changed)? Load it now.
    const url = song && (lib.peekCoverUrl(song) || (lib.hasCover(song) ? await lib.getCoverUrl(song) : null));
    for (const el of $$('.cover[data-song]')) {
      if (el.dataset.song !== id) continue;
      const img = el.querySelector('img');
      if (!url) { if (img) el.removeChild(img); continue; }
      if (img) { img.src = url; continue; }
      const fresh = new Image();
      fresh.alt = '';
      fresh.src = url;
      el.appendChild(fresh);
    }
  });

  App.ui = {
    init() {
      wireControls();
      renderVolume();
      renderSidebarLibrary();
      renderTrack();
    },
    render,
    parseRoute,
    openNowPlaying,
    closeNowPlaying,
    toggleQueue,
    isTyping: () => Boolean($('#modal-root').innerHTML),
  };
})();
