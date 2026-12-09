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

  function githubUploadUrl(branch) {
    const s = store.getSettings();
    return `https://github.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/upload/${branch.split('/').map(encodeURIComponent).join('/')}/music`;
  }

  function open() {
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
    let ghBranch = null;   // default branch name, for the GitHub upload page link

    // Escape closes the window. Listen on the whole page, because the window
    // re-draws itself and the focused button can disappear.
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const shut = () => { document.removeEventListener('keydown', onKey); m.close(); };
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
      });
    }

    // ---- Screen 2: pick + name + upload ----------------------------------
    function drawPicker() {
      const ready = items.filter((it) => !it.error && it.state !== 'done');
      root.innerHTML = `
        <div class="upload-head"><h2>Add songs</h2><button class="icon-btn" data-up="close" aria-label="Close" ${busy ? 'disabled' : ''}>${icon('close')}</button></div>
        <label class="drop-zone ${busy ? 'disabled' : ''}">
          <input type="file" multiple accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.m4a,.mp4,.wav,.flac,.ogg,.opus,.webm,.mov,.m4v,.aac" ${busy ? 'disabled' : ''} hidden>
          ${icon('note')}
          <b>Tap to choose songs</b>
          <span class="muted">or drag them here · MP3 or MP4 · up to 50 MB each</span>
        </label>
        ${items.length ? `
          <p class="muted small">Check the artist and title. The file is saved as <code>Artist - Title</code>.</p>
          <div class="upload-list">${items.map(itemHtml).join('')}</div>` : ''}
        <div class="modal-actions upload-actions">
          ${ghLink('link-btn')}
          <span class="spacer"></span>
          <button class="btn btn-primary" data-up="start" ${!ready.length || busy ? 'disabled' : ''}>
            ${busy ? '<span class="spinner small"></span> Uploading…' : `Upload ${ready.length || ''} song${ready.length === 1 ? '' : 's'}`}
          </button>
        </div>
        <p class="muted small token-note">Using your saved token. <button class="link-btn" data-up="forget" ${busy ? 'disabled' : ''}>Remove token</button></p>`;
      const input = $('input[type=file]', root);
      input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
      const zone = $('.drop-zone', root);
      zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
      zone.addEventListener('dragleave', () => zone.classList.remove('over'));
      zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); if (!busy) addFiles(e.dataTransfer.files); });
    }

    function itemHtml(it, i) {
      let status = '';
      if (it.error) status = `<div class="up-msg error">${esc(it.error)}</div>`;
      else if (it.state === 'uploading') status = `<div class="up-bar"><div style="width:${Math.round(it.progress * 100)}%"></div></div>`;
      else if (it.state === 'done') status = '<div class="up-msg ok">✓ Uploaded</div>';
      const locked = busy || it.state === 'done';
      return `<div class="up-item ${it.error ? 'has-error' : ''}" data-i="${i}">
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

    // Check each picked file and guess artist/title from its name.
    function addFiles(fileList) {
      const existing = new Set(lib.songs.map((s) => s.name.toLowerCase()));
      for (const file of fileList) {
        const info = U.parseSongName(file.name);
        const it = { file, ext: info.ext, artist: info.artist === 'Unknown Artist' ? '' : info.artist, title: info.title, state: 'ready', progress: 0, error: '' };
        if (!SONG_EXTS.includes(info.ext)) it.error = 'Not a song file. Use MP3 or MP4.';
        else if (file.size > MAX_UPLOAD_BYTES) it.error = `Too big (${U.formatBytes(file.size)}). Keep songs under 50 MB.`;
        else if (existing.has(buildName(it).toLowerCase())) it.error = 'A song with this name is already in your library. Change the title to add it anyway.';
        items.push(it);
      }
      drawPicker();
    }

    // Typing in the artist/title boxes updates the item (and clears the
    // "already exists" warning once the name is different).
    root.addEventListener('input', (e) => {
      const row = e.target.closest('.up-item');
      if (!row || !e.target.dataset.field) return;
      const it = items[Number(row.dataset.i)];
      it[e.target.dataset.field] = e.target.value;
      if (/already in your library/.test(it.error)) {
        const existing = new Set(lib.songs.map((s) => s.name.toLowerCase()));
        if (!existing.has(buildName(it).toLowerCase())) {
          it.error = '';
          drawPicker();
          const again = $(`.up-item[data-i="${row.dataset.i}"] [data-field="${e.target.dataset.field}"]`, root);
          if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
        }
      }
    });

    async function startUpload() {
      const queue = items.filter((it) => !it.error && it.state !== 'done');
      if (!queue.length) return;
      busy = true;
      let ok = 0;
      for (const it of queue) {
        it.state = 'uploading';
        it.progress = 0;
        drawPicker();
        try {
          await App.github.uploadFile(store.getSettings(), `music/${buildName(it)}`, it.file, {
            onProgress: (p) => {
              it.progress = p;
              const bar = $(`.up-item[data-i="${items.indexOf(it)}"] .up-bar div`, root);
              if (bar) bar.style.width = `${Math.round(p * 100)}%`;
            },
          });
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
      busy = false;
      if (ok) {
        toast(`Added ${ok} song${ok === 1 ? '' : 's'}!`, 'success');
        await lib.loadLibrary();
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
        case 'forget':
          store.saveSettings({ token: '' });
          toast('Token removed from this device');
          drawSetup();
          break;
      }
    });

    if (settings.token) drawPicker();
    else drawSetup();
  }

  // Any button with data-action="upload-songs" opens the window.
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="upload-songs"]')) open();
  });

  App.upload = { open };
})();
