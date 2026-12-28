/* =========================================================================
   upload.js — the "Add songs" window.

   Two ways to add music, both shown in the window:

   1. Upload right here (best). Pick songs from your phone/computer, check
      the artist + title, press Upload. The app sends each file to the
      music/ folder of your repo through the GitHub API. This needs a token
      with "Contents: Read and write" (one-time setup, explained in the window).

   2. Open GitHub's upload page. A button that takes you straight to
      github.com's "Upload files" page for the music/ folder. No token needed,
      but GitHub's website only accepts files up to 25 MB.

   Song info: most song files carry their own title, artist and cover art
   inside them (MP3 "ID3 tags", M4A/MP4 "iTunes tags"). When you drop a
   file, those are filled in automatically. If a file has none, the artist
   and title are guessed from the file name ("Artist - Title.mp3").

   Drag and drop works anywhere on the page: drop songs on the player and
   this window opens with them already added.

   Pictures: each song in the window has a picture slot, filled from the
   cover art inside the file when there is one; tap it to choose a
   different image. Pictures are saved to covers/ as "Artist - Title.jpg".
   The same code powers "Change picture" in every song's ••• menu.
   ========================================================================= */
(function () {
  'use strict';
  const U = App.util;
  const { $, escapeHtml: esc, icon, toast } = U;
  const store = App.store;
  const lib = App.library;

  const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // bigger files upload slowly and play slowly
  const SONG_EXTS = [...lib.AUDIO_EXTS, ...lib.VIDEO_EXTS];

  // Remove characters that aren't allowed (or are risky) in file names.
  const clean = (text) => String(text).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();

  // Artist + title + extension -> "Artist - Title.mp3"
  function buildName(item) {
    const title = clean(item.title) || 'Untitled';
    const artist = clean(item.artist);
    return `${artist && artist !== 'Unknown Artist' ? `${artist} - ` : ''}${title}.${item.ext}`;
  }

  // ---- Pictures --------------------------------------------------------------
  // Let you pick one image from your device. Resolves to the File, or null.
  function pickImage() {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.addEventListener('change', () => resolve(input.files[0] || null));
      input.click();
    });
  }

  // Shrink a picture to at most 600 x 600 and save it as JPEG. Phone photos
  // can be 5+ MB; this makes them ~50-150 KB, so they load instantly.
  async function resizeImage(blob, max = 600) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error("That picture couldn't be opened. Try a JPG or PNG.");
    }
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  }

  // Save `image` as the picture for the song whose name is `base`
  // ("Artist - Title"). Replaces an older picture if there was one.
  async function uploadCover(base, image, oldFile) {
    const settings = store.getSettings();
    const path = `covers/${base}.jpg`;
    const sameFile = oldFile && oldFile.path === path;
    await App.github.uploadFile(settings, path, image, {
      sha: sameFile ? oldFile.sha : undefined,
      message: `${sameFile ? 'Update' : 'Add'} picture for ${base}`,
    });
    // An old picture with a different file type (e.g. .png) would compete
    // with the new one, so remove it.
    if (oldFile && !sameFile) {
      await App.github.deleteFile(settings, oldFile.path, oldFile.sha).catch((err) => console.warn(err));
    }
  }

  // "Change picture" in a song's ••• menu.
  async function changeCover(song) {
    const settings = store.getSettings();
    if (settings.demo) { toast('Demo mode is on. Turn it off in Settings to change pictures.', 'info', 5000); return; }
    if (!settings.token) {
      toast('Changing pictures needs the upload key. Set it up here once, then try again.', 'info', 7000);
      open();
      return;
    }
    const file = await pickImage();
    if (!file) return;
    toast('Saving picture…', 'info', 2500);
    try {
      const image = await resizeImage(file);
      await uploadCover(song.base, image, lib.coverFileFor(song));
      lib.forgetCovers();
      await lib.loadLibrary({ fresh: true });
      App.emit('cover', song.id);
      toast('Picture updated', 'success');
    } catch (err) {
      console.error(err);
      toast(`Couldn't save the picture: ${err.message}`, 'error', 7000);
    }
  }

  // ---- Manage songs: edit info + delete ---------------------------------------
  // Both need the upload token. Returns false (and explains) if it can't go ahead.
  function canChangeFiles(what) {
    const settings = store.getSettings();
    if (settings.demo) { toast(`Demo mode is on. Turn it off in Settings to ${what}.`, 'info', 5000); return false; }
    if (!settings.token) {
      toast(`To ${what}, the app needs your upload key. Set it up here once, then try again.`, 'info', 7000);
      open();
      return false;
    }
    return true;
  }

  // "Edit info": change a song's artist and/or title. The file on GitHub is
  // renamed to "Artist - Title.ext" (and its picture in covers/ too), in one
  // commit. Likes, playlists and play counts follow the song.
  function editInfo(song) {
    if (!canChangeFiles('edit songs')) return;
    const m = U.openModal(`
      <h2>Edit info</h2>
      <form class="form edit-form">
        <label>Title <input class="input" name="title" value="${esc(song.title)}" required autocomplete="off"></label>
        <label>Artist <input class="input" name="artist" value="${esc(song.artist === 'Unknown Artist' ? '' : song.artist)}" placeholder="Unknown Artist" autocomplete="off"></label>
        <p class="muted small edit-preview"></p>
        <p class="up-msg error edit-error" hidden></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-edit="cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>`);
    const form = $('.edit-form', m.modal);
    const err = $('.edit-error', form);
    const newItem = () => ({ title: form.title.value, artist: form.artist.value, ext: song.ext });
    const preview = () => { $('.edit-preview', form).textContent = `Saved as: ${buildName(newItem())}`; };
    preview();
    form.addEventListener('input', preview);
    $('[data-edit="cancel"]', form).addEventListener('click', () => m.close());
    form.title.focus();
    form.title.select();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = buildName(newItem());
      const newPath = `music/${name}`;
      if (newPath === song.path) { m.close(); return; }
      // Another song already has this name? (Only a change in capitals is fine.)
      const clash = lib.songs.find((x) => x.path.toLowerCase() === newPath.toLowerCase() && x.id !== song.id);
      if (clash) { err.hidden = false; err.textContent = 'Another song already has this name.'; return; }
      const save = $('button[type=submit]', form);
      save.disabled = true;
      save.innerHTML = '<span class="spinner small"></span> Saving…';
      const newBase = name.replace(/\.[^.]+$/, '');
      const changes = [{ path: song.path, sha: null }, { path: newPath, sha: song.sha }];
      const cover = lib.coverFileFor(song);
      if (cover) {
        const coverExt = cover.name.split('.').pop();
        changes.push({ path: cover.path, sha: null }, { path: `covers/${newBase}.${coverExt}`, sha: cover.sha });
      }
      try {
        await App.github.commitChanges(store.getSettings(), `Rename ${song.name} to ${name}`, changes);
        const oldId = song.id;
        await lib.loadLibrary({ fresh: true });
        store.renameSongId(oldId, newPath);
        App.player.renameId(oldId, newPath);
        m.close();
        toast('Song updated', 'success');
      } catch (ex) {
        console.error(ex);
        err.hidden = false;
        err.textContent = ex.message;
        save.disabled = false;
        save.textContent = 'Save';
      }
    });
  }

  // "Delete": removes the song (and its picture) from your repo.
  async function deleteSong(song) {
    if (!canChangeFiles('delete songs')) return;
    const ok = await U.confirmDialog('Delete this song?',
      `"${song.title}" by ${song.artist} will be removed from your library and from GitHub, on every device. (GitHub keeps a copy in the repo's history.)`,
      'Delete', true);
    if (!ok) return;
    const changes = [{ path: song.path, sha: null }];
    const cover = lib.coverFileFor(song);
    if (cover) changes.push({ path: cover.path, sha: null });
    try {
      // If it's playing right now, move on to the next song first.
      if (App.player.currentId === song.id) App.player.next();
      await App.github.commitChanges(store.getSettings(), `Delete ${song.name}`, changes);
      if (lib.isOffline(song.id)) await lib.removeDownload(song).catch(() => {});
      store.forgetSong(song.id);
      await lib.loadLibrary({ fresh: true });
      toast(`Deleted "${song.title}"`, 'success');
    } catch (ex) {
      console.error(ex);
      toast(`Couldn't delete: ${ex.message}`, 'error', 7000);
    }
  }

  function githubUploadUrl(branch) {
    const s = store.getSettings();
    return `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/upload/${branch.split('/').map(encodeURIComponent).join('/')}/music`;
  }

  let current = null; // the open window's addFiles(), so page drops go into it

  function open(initialFiles) {
    if (current) { if (initialFiles) current(initialFiles); return; }
    const settings = store.getSettings();
    if (settings.demo) {
      toast('Demo mode is on. Turn it off in Settings to add your own songs.', 'info', 5000);
      return;
    }
    if (!store.hasGithubSettings(settings)) {
      toast('Fill in your GitHub username and repo in Settings first.', 'error', 5000);
      location.hash = '#/settings';
      return;
    }

    const m = U.openModal('<div class="upload"></div>');
    m.modal.classList.add('modal-wide');
    const root = $('.upload', m.modal);
    let items = [];        // songs picked so far
    let busy = false;      // true while uploading
    let finding = false;   // true while looking for real covers
    let ghBranch = null;   // default branch name, for the GitHub upload page link
    let waiting = initialFiles ? [...initialFiles] : []; // dropped before the token was set up

    // Escape closes the window. Listen on the whole page, because the window
    // re-draws itself and the focused button can disappear.
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const shut = () => { document.removeEventListener('keydown', onKey); current = null; m.close(); };
    const close = () => { if (!busy) shut(); };
    document.addEventListener('keydown', onKey);
    m.backdrop.addEventListener('mousedown', (e) => { if (e.target === m.backdrop) close(); });

    // Find the default branch in the background so the GitHub link is right.
    App.github.getDefaultBranch(settings).then((b) => {
      ghBranch = b;
      const a = $('[data-gh-upload]', root);
      if (a) a.href = githubUploadUrl(b);
    }).catch(() => {});

    function ghLink(cls) {
      const s = store.getSettings();
      const href = ghBranch ? githubUploadUrl(ghBranch) : `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/tree/HEAD/music`;
      return `<a class="${cls}" data-gh-upload href="${esc(href)}" target="_blank" rel="noopener">${icon('add')} Open GitHub's upload page</a>`;
    }

    // ---- Screen 1: no token yet ------------------------------------------
    function drawSetup() {
      root.innerHTML = `
        <div class="upload-head"><h2>Add songs</h2><button class="icon-btn" data-up="close" aria-label="Close">${icon('close')}</button></div>
        ${waiting.length ? `<p class="up-waiting">${waiting.length} song${waiting.length === 1 ? '' : 's'} ready. Do the one-time setup below and ${waiting.length === 1 ? 'it' : 'they'}'ll be added.</p>` : ''}
        <div class="upload-option">
          <h3>Quick way: upload on GitHub</h3>
          <p class="muted">Opens GitHub's upload page, already inside your <code>music</code> folder. Drag your songs in, press <b>Commit changes</b>, then come back and press <b>Refresh library</b>. Files up to 25 MB.</p>
          ${ghLink('btn btn-ghost')}
        </div>
        <div class="upload-option">
          <h3>Easiest way: upload right here</h3>
          <p class="muted">Pick songs straight from this device, fix the names, done. Needs a one-time key (a “token”) so the app is allowed to add files to your repo.</p>
          <ol class="setup-steps">
            <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub's new-token page</a> (log in if asked).</li>
            <li><b>Token name</b>: <code>music uploader</code>. <b>Expiration</b>: pick one, e.g. 1 year.</li>
            <li><b>Repository access</b>: <b>Only select repositories</b> → <code>${esc(settings.repo)}</code>.</li>
            <li><b>Permissions</b> → <b>Add permissions</b> → <b>Contents</b> → set it to <b>Read and write</b>.</li>
            <li>Press <b>Generate token</b>, copy it, and paste it here:</li>
          </ol>
          <form class="token-form">
            <input class="input" type="password" placeholder="github_pat_…" autocomplete="off" spellcheck="false" autocapitalize="off" required>
            <button class="btn btn-primary" type="submit">Save</button>
          </form>
          <p class="muted small">The token is saved only in this browser. It can only touch your ${esc(settings.repo)} repo.</p>
        </div>`;
      $('.token-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        const token = $('.token-form input', root).value.trim();
        if (!token) return;
        store.saveSettings({ token });
        toast('Token saved', 'success');
        drawPicker();
        if (waiting.length) { const files = waiting; waiting = []; addFiles(files); }
      });
    }

    // ---- Screen 2: pick + name + upload ----------------------------------
    function drawPicker() {
      const ready = items.filter((it) => !it.error && it.state !== 'done');
      const reading = items.some((it) => it.reading);
      root.innerHTML = `
        <div class="upload-head"><h2>Add songs</h2><button class="icon-btn" data-up="close" aria-label="Close" ${busy ? 'disabled' : ''}>${icon('close')}</button></div>
        <label class="drop-zone ${busy || finding ? 'disabled' : ''}">
          <input type="file" multiple accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.m4a,.mp4,.wav,.flac,.ogg,.opus,.webm,.mov,.m4v,.aac" ${busy ? 'disabled' : ''} hidden>
          ${icon('note')}
          <b>Tap to choose songs</b>
          <span class="muted">or drag them here · MP3, M4A or MP4 · up to 50 MB each</span>
        </label>
        ${items.length ? `
          <p class="muted small">Name, artist and picture are read from inside each file. Fix anything that's wrong; the song is saved as <code>Artist - Title</code>.</p>
          <button class="btn btn-ghost find-covers-btn" data-up="find" ${!ready.length || busy || reading || finding ? 'disabled' : ''}>
            ${finding ? '<span class="spinner small"></span> Finding covers…' : `${icon('image')} Find real covers`}
          </button>
          <div class="upload-list">${items.map(itemHtml).join('')}</div>` : ''}
        <div class="modal-actions upload-actions">
          ${ghLink('link-btn')}
          <span class="spacer"></span>
          <button class="btn btn-primary" data-up="start" ${!ready.length || busy || reading || finding ? 'disabled' : ''}>
            ${busy ? '<span class="spinner small"></span> Uploading…' : `Upload ${ready.length || ''} song${ready.length === 1 ? '' : 's'}`}
          </button>
        </div>
        <p class="muted small token-note">Using your saved token. <button class="link-btn" data-up="forget" ${busy ? 'disabled' : ''}>Remove token</button></p>`;
      const input = $('input[type=file]', root);
      input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
      const zone = $('.drop-zone', root);
      zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
      zone.addEventListener('dragleave', () => zone.classList.remove('over'));
      zone.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.remove('over'); if (!busy && !finding) addFiles(e.dataTransfer.files); });
    }

    function itemHtml(it, i) {
      let status = '';
      if (it.error) status = `<div class="up-msg error">${esc(it.error)}</div>`;
      else if (it.reading) status = '<div class="up-msg muted">Reading song info…</div>';
      else if (it.coverMsg && it.state === 'ready') status = `<div class="up-msg ${it.oldCover ? 'ok' : 'muted'}">${esc(it.coverMsg)}${it.oldCover && !finding ? ` <button class="link-btn" data-up="undo" data-i="${i}">Undo</button>` : ''}</div>`;
      else if (it.fromTags && it.state === 'ready') status = '<div class="up-msg ok">✓ Info found inside the file</div>';
      else if (it.state === 'uploading') status = `<div class="up-bar"><div style="width:${Math.round(it.progress * 100)}%"></div></div>`;
      else if (it.state === 'done') status = '<div class="up-msg ok">✓ Uploaded</div>';
      const locked = busy || finding || it.state === 'done' || it.reading;
      const pic = it.coverUrl
        ? `<img src="${esc(it.coverUrl)}" alt="">`
        : `${icon('add')}<span>Picture</span>`;
      return `<div class="up-item ${it.error ? 'has-error' : ''}" data-i="${i}">
        <button class="up-pic" data-up="pic" data-i="${i}" ${locked ? 'disabled' : ''} title="Choose a picture (optional)" aria-label="Choose a picture">${pic}</button>
        <div class="up-fields">
          <input class="input" data-field="artist" value="${esc(it.artist)}" placeholder="Artist" aria-label="Artist" ${locked ? 'disabled' : ''}>
          <input class="input" data-field="title" value="${esc(it.title)}" placeholder="Title" aria-label="Title" ${locked ? 'disabled' : ''}>
        </div>
        <div class="up-side">
          <span class="muted small">${esc(it.ext.toUpperCase())} · ${U.formatBytes(it.file.size)}</span>
          ${locked ? '' : `<button class="icon-btn" data-up="remove" data-i="${i}" aria-label="Remove">${icon('close')}</button>`}
        </div>
        ${status}
      </div>`;
    }

    // "Already in your library?" check, run again whenever the name changes.
    const existingNames = () => new Set(lib.songs.map((x) => x.name.toLowerCase()));
    function checkDuplicate(it) {
      const dup = existingNames().has(buildName(it).toLowerCase());
      if (dup && !it.error) it.error = 'A song with this name is already in your library. Change the title to add it anyway.';
      if (!dup && /already in your library/.test(it.error)) it.error = '';
    }

    // Add picked/dropped files: guess artist/title from the file name first,
    // then read the real info stored inside the file and use that instead.
    function addFiles(fileList) {
      for (const file of fileList) {
        const info = U.parseSongName(file.name);
        const it = { file, ext: info.ext, artist: info.artist === 'Unknown Artist' ? '' : info.artist, title: info.title, state: 'ready', progress: 0, error: '', typed: {} };
        if (!SONG_EXTS.includes(info.ext)) it.error = 'Not a song file. Use MP3, M4A or MP4.';
        else if (file.size > MAX_UPLOAD_BYTES) it.error = `Too big (${U.formatBytes(file.size)}). Keep songs under 50 MB.`;
        items.push(it);
        if (!it.error) {
          it.reading = true;
          readInfo(it);
        }
      }
      drawPicker();
    }

    async function readInfo(it) {
      const tags = await lib.readTags(it.file).catch(() => null);
      if (tags) {
        // Only replace what you haven't typed over yourself.
        if (tags.title && !it.typed.title) { it.title = tags.title; it.fromTags = true; }
        if (tags.artist && !it.typed.artist) { it.artist = tags.artist; it.fromTags = true; }
        if (tags.album) it.album = tags.album;
        if (tags.picture && !it.cover) {
          const img = await resizeImage(tags.picture).catch(() => null);
          if (img && !it.cover) { it.cover = img; it.coverUrl = URL.createObjectURL(img); it.fromTags = true; }
        }
      }
      it.reading = false;
      checkDuplicate(it);
      if (!busy) drawPicker();
    }

    // Typing in the artist/title boxes updates the item (and clears the
    // "already exists" warning once the name is different).
    root.addEventListener('input', (e) => {
      const row = e.target.closest('.up-item');
      if (!row || !e.target.dataset.field) return;
      const it = items[Number(row.dataset.i)];
      it[e.target.dataset.field] = e.target.value;
      it.typed[e.target.dataset.field] = true;
      if (/already in your library/.test(it.error)) {
        checkDuplicate(it);
        if (!it.error) {
          drawPicker();
          const again = $(`.up-item[data-i="${row.dataset.i}"] [data-field="${e.target.dataset.field}"]`, root);
          if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
        }
      }
    });

    // "Find real covers": look up each song's album cover (see covers.js) and
    // use it instead of the picture that came with the file.
    async function findCovers() {
      finding = true;
      for (const it of items.filter((x) => !x.error && x.state !== 'done')) {
        if (current !== mine) return; // the window was closed
        it.coverMsg = 'Looking for the cover…';
        drawPicker();
        const old = it.oldCover || { cover: it.cover, coverUrl: it.coverUrl };
        try {
          const found = await App.covers.find(it.artist, it.title, () => { it.coverMsg = 'Apple asked us to slow down. Trying again soon…'; drawPicker(); });
          if (found) {
            it.oldCover = old;
            it.cover = found.image;
            it.coverUrl = URL.createObjectURL(found.image);
            it.oldAlbum = it.album;
            it.album = found.album;
            it.coverMsg = `✓ Cover found: ${found.album}`;
          } else it.coverMsg = "No cover found. Tap the picture to choose one.";
        } catch (err) {
          console.error(err);
          it.coverMsg = err.message;
        }
      }
      finding = false;
      if (current === mine) drawPicker();
    }

    async function startUpload() {
      const queue = items.filter((it) => !it.error && !it.reading && it.state !== 'done');
      if (!queue.length) return;
      busy = true;
      let ok = 0;
      const facts = {}; // album, date and loudness of the new songs
      for (const it of queue) {
        it.state = 'uploading';
        it.progress = 0;
        drawPicker();
        try {
          const sha = await App.github.uploadFile(store.getSettings(), `music/${buildName(it)}`, it.file, {
            onProgress: (p) => {
              it.progress = p;
              const bar = $(`.up-item[data-i="${items.indexOf(it)}"] .up-bar div`, root);
              if (bar) bar.style.width = `${Math.round(p * 100)}%`;
            },
          });
          if (typeof sha === 'string') {
            const lufs = await App.leveling.measure(it.file).catch((err) => { console.warn('Could not measure', err); return null; });
            facts[sha] = { added: new Date().toISOString(), ...(it.album ? { album: lib.tidyAlbum(it.album) } : {}), ...(lufs !== null ? { lufs } : {}) };
          }
          // Then the picture, if the song has one. A failed picture doesn't
          // undo the song: you can add it later with "Change picture".
          if (it.cover) {
            const base = buildName(it).replace(/\.[^.]+$/, '');
            // A leftover picture with this name (e.g. the song was deleted
            // and added again) gets replaced instead of blocking the upload.
            await uploadCover(base, it.cover, lib.coverFileForName(base)).catch((err) => {
              console.warn('Picture upload failed', err);
              toast(`Song added, but its picture didn't save: ${err.message}. Use ••• → Change picture.`, 'error', 8000);
            });
          }
          it.state = 'done';
          ok++;
        } catch (err) {
          console.error(err);
          it.state = 'ready';
          it.error = err.message;
          // A bad token will fail every file the same way, so stop here.
          if (['auth', 'forbidden', 'rateLimit', 'network'].includes(err.kind)) break;
        }
      }
      await lib.saveSongInfo(facts).catch((err) => console.warn('Song info not saved', err));
      busy = false;
      if (ok) {
        toast(`Added ${ok} song${ok === 1 ? '' : 's'}!`, 'success');
        await lib.loadLibrary({ fresh: true });
      }
      if (items.every((it) => it.state === 'done')) shut();
      else drawPicker();
    }

    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-up]');
      if (!b) return;
      switch (b.dataset.up) {
        case 'close': close(); break;
        case 'remove': items.splice(Number(b.dataset.i), 1); drawPicker(); break;
        case 'start': startUpload(); break;
        case 'find': findCovers(); break;
        case 'undo': {
          const it = items[Number(b.dataset.i)];
          Object.assign(it, it.oldCover, { oldCover: null, coverMsg: '', album: it.oldAlbum });
          drawPicker();
          break;
        }
        case 'pic': {
          const it = items[Number(b.dataset.i)];
          const file = await pickImage();
          if (!file) return;
          try {
            it.cover = await resizeImage(file);
            it.coverUrl = URL.createObjectURL(it.cover);
            it.oldCover = null;
            it.coverMsg = '';
            drawPicker();
          } catch (err) {
            toast(err.message, 'error');
          }
          break;
        }
        case 'forget':
          store.saveSettings({ token: '' });
          toast('Token removed from this device');
          drawSetup();
          break;
      }
    });

    const mine = (files) => {
      if (busy || finding) return;
      if (store.getSettings().token) addFiles(files);
      else { waiting.push(...files); drawSetup(); }
    };
    current = mine;
    if (settings.token) {
      drawPicker();
      if (waiting.length) { const files = waiting; waiting = []; addFiles(files); }
    } else drawSetup();
  }

  // ---- Drop songs anywhere on the page ---------------------------------------
  // While you drag files over the player, a big "Drop to add" overlay shows.
  // Dropping opens the Add songs window with those files already in it.
  const overlay = document.createElement('div');
  overlay.className = 'drop-overlay';
  overlay.innerHTML = `<div class="drop-overlay-box">${icon('note')}<b>Drop to add songs</b><span>Name, artist and picture are read from the file</span></div>`;
  document.body.appendChild(overlay);
  let dragDepth = 0; // dragenter/leave fire for every element, so count them
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const showOverlay = (on) => {
    overlay.classList.toggle('show', on && !current && !store.getSettings().demo);
  };
  document.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dragDepth++; showOverlay(true); });
  document.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) showOverlay(false); });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // otherwise the browser would just open the file
    dragDepth = 0;
    showOverlay(false);
    if (e.dataTransfer.files.length) open(e.dataTransfer.files);
  });

  // Any button with data-action="upload-songs" opens the window.
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="upload-songs"]')) open();
  });

  App.upload = { open, changeCover, editInfo, deleteSong, resizeImage, uploadCover, canChangeFiles };
})();
