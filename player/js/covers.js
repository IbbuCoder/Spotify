/* =========================================================================
   covers.js — finds the real album cover for a song.

   It asks Apple's free music search (the "iTunes Search API", no account or
   key needed) for the artist + title, picks the best match, and downloads
   that song's album cover.

   Used in two places:
     1. The "Add songs" window: the "Find real covers" button (upload.js)
     2. Home: the "Find covers" button, for songs already in your library.
        It shows every cover first, and only saves the ones you tick.

   Only the artist and title are sent to Apple. Never your songs or token.
   ========================================================================= */
(function () {
  'use strict';
  const U = App.util;
  const { $, $$, escapeHtml: esc, icon, toast } = U;
  const store = App.store;
  const lib = App.library;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Make text easy to compare: "Beyoncé & JAY-Z!" -> "beyonce jay z"
  const norm = (text) => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  // Remove video-site leftovers such as "(Official Video)" or "[Lyrics]".
  const JUNK = /\s*[([][^)\]]*\b(official|lyrics?|video|audio|visuali[sz]er|prod|hd|4k)\b[^)\]]*[)\]]/gi;
  const tidyTitle = (title) => String(title || '').replace(JUNK, '').trim() || String(title || '');

  // The main part of a title, without "(feat. X)" or "[Piano Version]".
  const coreTitle = (title) => norm(String(title || '').replace(/\s*[([][^)\]]*[)\]]/g, '')) || norm(title);

  // "Pritam, Mika Singh" -> ["pritam", "mika singh"]
  const artistList = (artist) => (artist === 'Unknown Artist' ? [] : String(artist || '')
    .split(/,|&|;|\/|\bfeat\.?\s|\bft\.?\s|\sx\s/i).map(norm).filter(Boolean));

  // Words that mean "a different version", which often has a different cover.
  const VERSIONS = ['remix', 'live', 'acoustic', 'sped', 'slowed', 'cover', 'karaoke', 'instrumental', 'reprise', 'edit'];

  // How well does one search result fit the song? 0 = not the same song.
  function score(track, artists, title) {
    const theirArtist = ` ${norm(track.artistName)} `;
    const sameArtists = artists.filter((a) => theirArtist.includes(` ${a} `)).length;
    if (artists.length && !sameArtists) return 0;
    let points;
    if (norm(track.trackName) === norm(title)) points = 100;
    else if (coreTitle(track.trackName) === coreTitle(title)) points = 60;
    // Apple sometimes lacks the song itself but has its album, e.g. "Another
    // Love" on "Songs From Another Love". Only trust titles of 2+ words here.
    else if (artists.length && coreTitle(title).includes(' ')
      && ` ${norm(track.collectionName)} `.includes(` ${coreTitle(title)} `)) points = 50;
    else return 0;
    const theirs = ` ${norm(track.trackName)} ${norm(track.collectionName)} `;
    const ours = ` ${norm(title)} `;
    for (const w of VERSIONS) if (theirs.includes(` ${w} `) && !ours.includes(` ${w} `)) points -= 30;
    if (/various artists/i.test(track.collectionArtistName || '')) points -= 10; // a "best of" album
    points += Math.min(sameArtists, 3) * 5;
    if (!/ - Single$/.test(track.collectionName || '')) points += 2; // the album's cover over the single's
    return Math.max(0, points);
  }

  // Ask Apple. It allows roughly 20 searches a minute, so if it says no,
  // wait a little and try again before giving up.
  async function search(term, onWait) {
    const url = `https://itunes.apple.com/search?media=music&entity=song&limit=25&term=${encodeURIComponent(term)}`;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url);
        if (res.ok) return (await res.json()).results || [];
      } catch (err) {
        console.warn('Cover search failed', err);
      }
      if (attempt === 2) throw new Error("Couldn't reach the cover search. Wait a minute and try again.");
      if (onWait) onWait();
      await wait(attempt ? 30000 : 10000);
    }
  }

  // Find the cover for one song.
  // Returns { image, album } (image is a small JPEG), or null if nothing fits.
  async function find(artist, title, onWait) {
    const clean = tidyTitle(title);
    const artists = artistList(artist);
    const first = artists[0] || '';
    const terms = [...new Set([`${first} ${clean}`.trim(), `${first} ${coreTitle(clean)}`.trim()])];
    for (const term of terms) {
      const best = (await search(term, onWait))
        .filter((t) => t.artworkUrl100)
        .map((track) => ({ track, points: score(track, artists, clean) }))
        .sort((a, b) => b.points - a.points)[0]; // ties keep Apple's own order
      if (!best || best.points < 50) continue;
      // Apple gives the address of a tiny picture; asking for 600x600 instead works too.
      const res = await fetch(best.track.artworkUrl100.replace(/\d+x\d+bb/, '600x600bb'));
      if (!res.ok) throw new Error("The cover didn't download. Try again.");
      return { image: await App.upload.resizeImage(await res.blob()), album: best.track.collectionName || '' };
    }
    return null;
  }

  // ---- Home: "Find covers" for songs already in the library ------------------
  async function openFinder() {
    if (!App.upload.canChangeFiles('save covers')) return;
    const rows = lib.songs.map((song) => ({ song, text: 'Waiting…', keep: false }));
    if (!rows.length) { toast('Add some songs first.'); return; }

    const m = U.openModal('<div class="upload"></div>');
    m.modal.classList.add('modal-wide');
    const root = $('.upload', m.modal);
    let open = true;       // false once the window is closed, which stops the search
    let searching = true;
    let saving = false;
    const close = () => {
      if (saving) return;
      open = false;
      document.removeEventListener('keydown', onKey);
      rows.forEach((r) => r.url && URL.revokeObjectURL(r.url));
      m.close();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    m.backdrop.addEventListener('mousedown', (e) => { if (e.target === m.backdrop) close(); });

    function draw() {
      if (!open) return;
      const list = $('.upload-list', root);
      const scroll = list ? list.scrollTop : 0;
      const count = rows.filter((r) => r.keep && !r.saved).length;
      root.innerHTML = `
        <div class="upload-head"><h2>Find covers</h2><button class="icon-btn" data-cover="close" aria-label="Close" ${saving ? 'disabled' : ''}>${icon('close')}</button></div>
        <p class="muted small">Untick any cover that's wrong. Songs that already have a saved picture start unticked, so nothing gets replaced by accident.</p>
        <div class="upload-list cover-list">${rows.map((r, i) => `
          <label class="cover-row">
            <input type="checkbox" data-i="${i}" ${r.keep ? 'checked' : ''} ${!r.found || saving || r.saved ? 'disabled' : ''}>
            <span class="cover-pic">${r.url ? `<img src="${esc(r.url)}" alt="">` : icon('image')}</span>
            <span class="cover-text"><b>${esc(r.song.title)}</b><span class="muted small">${esc(r.song.artist)}</span><span class="small ${r.saved ? 'cover-ok' : 'muted'}">${esc(r.text)}</span></span>
          </label>`).join('')}</div>
        <div class="modal-actions upload-actions">
          <span class="spacer"></span>
          <button class="btn btn-primary" data-cover="save" ${searching || saving || !count ? 'disabled' : ''}>
            ${searching ? '<span class="spinner small"></span> Searching…' : saving ? '<span class="spinner small"></span> Saving…' : `Save ${count || ''} cover${count === 1 ? '' : 's'}`}
          </button>
        </div>`;
      $('.upload-list', root).scrollTop = scroll;
    }

    root.addEventListener('change', (e) => {
      if (!e.target.dataset.i) return;
      rows[Number(e.target.dataset.i)].keep = e.target.checked;
      draw();
    });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cover]');
      if (!b) return;
      if (b.dataset.cover === 'close') close();
      if (b.dataset.cover === 'save') save();
    });

    async function save() {
      saving = true;
      draw();
      let ok = 0;
      const facts = {};
      for (const r of rows.filter((x) => x.keep && !x.saved)) {
        r.text = 'Saving…';
        draw();
        try {
          await App.upload.uploadCover(r.song.base, r.found.image, lib.coverFileFor(r.song));
          r.saved = true;
          r.text = '✓ Saved';
          if (r.found.album) facts[r.song.sha] = { album: lib.tidyAlbum(r.found.album) };
          ok++;
        } catch (err) {
          console.error(err);
          r.text = err.message;
          if (['auth', 'forbidden', 'rateLimit', 'network'].includes(err.kind)) { toast(err.message, 'error', 8000); break; }
        }
      }
      await lib.saveSongInfo(facts).catch((err) => console.warn('Album names not saved', err));
      saving = false;
      if (ok) {
        lib.forgetCovers();
        await lib.loadLibrary({ fresh: true });
        rows.filter((r) => r.saved).forEach((r) => App.emit('cover', r.song.id));
        toast(`Saved ${ok} cover${ok === 1 ? '' : 's'}`, 'success');
      }
      if (rows.some((r) => r.keep && !r.saved)) draw();
      else close();
    }

    draw();
    for (const r of rows) {
      if (!open) return;
      r.text = 'Searching…';
      draw();
      try {
        r.found = await find(r.song.artist, r.song.title, () => { r.text = 'Apple asked us to slow down. Trying again soon…'; draw(); });
        if (!open) return;
        if (r.found) {
          r.url = URL.createObjectURL(r.found.image);
          const has = !!lib.coverFileFor(r.song);
          r.keep = !has;
          r.text = `${r.found.album}${has ? ' · already has a picture' : ''}`;
        } else r.text = 'No cover found';
      } catch (err) {
        r.text = err.message;
      }
      draw();
    }
    searching = false;
    draw();
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="find-covers"]')) openFinder();
  });

  App.covers = { find, score, openFinder };
})();
