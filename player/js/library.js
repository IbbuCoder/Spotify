/* =========================================================================
   library.js — knows which songs exist, and fetches their bytes.

   - loadLibrary(): reads the music/ folder (and covers/) from GitHub, or
     the demo tracks in demo mode, and turns each file into a "song" object.
   - getSongUrl(): gives the player a playable URL for a song. Order of tries:
        1. already in memory this session         -> instant
        2. saved in the browser's Cache Storage   -> instant, works offline
        3. download from GitHub                   -> then saved for next time
   - downloadForOffline() / removeDownload(): the per-song download button.
   - covers: loaded lazily, only when a cover scrolls into view.

   About the Cache API: it's browser storage made for whole files (much bigger
   than localStorage). We use two separate caches:
     "ibr-offline"  songs YOU chose to download. Never removed automatically.
     "ibr-recent"   songs you played recently, so replays are instant.
                    Only the last 25 are kept, oldest are removed first.
   Each cached file is stored under its GitHub "sha" (a fingerprint of the
   content), so if you replace a song with a new version, it re-downloads.
   ========================================================================= */
(function () {
  'use strict';
  const { parseSongName, toast } = App.util;

  // File types we treat as songs. Anything else in music/ is ignored.
  const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'];
  const VIDEO_EXTS = ['mp4', 'm4v', 'webm', 'mov'];
  const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

  // The proper "MIME type" (file type label) for each extension.
  const MIME = {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg',
    oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  };
  const mimeFor = (ext) => MIME[ext] || 'application/octet-stream';

  const OFFLINE_CACHE = 'ibr-offline';
  const RECENT_CACHE = 'ibr-recent';
  const COVER_CACHE = 'ibr-covers';
  const MAX_RECENT = 25;

  // The Cache API only exists on https:// pages and http://localhost.
  const hasCacheApi = 'caches' in window && window.isSecureContext;

  const state = {
    songs: [],              // every song, sorted
    byId: new Map(),        // song id -> song
    covers: new Map(),      // lower-case "Artist - Title" -> cover file info
    status: 'idle',         // 'idle' | 'loading' | 'ready' | 'error'
    error: null,            // the last GitHubError, if loading failed
    fromCache: false,       // true when showing the saved list (e.g. offline)
    offline: new Set(),     // ids of songs downloaded for offline
    cachedRecent: new Set(),// ids of songs in the "recent" cache
    downloading: new Map(), // id -> progress 0..1 while a "Download" is running
    embedded: new Set(),    // ids of songs whose MP3 had a picture inside (saved in the cover cache)
  };

  // In-memory blob URLs for this session. A "blob URL" is a temporary
  // address like blob:http://localhost/1234 that points at data in memory,
  // which <audio> and <img> can use just like a normal URL.
  const songUrls = new Map(); // id -> { url, sha }   (only the last few, they use RAM)
  const coverUrls = new Map(); // coverKey(song) -> url | null (null = no cover)
  const MAX_SONGS_IN_MEMORY = 4;

  const isDemo = () => App.store.getSettings().demo;

  // ---- Building song objects ----------------------------------------------
  // data/song-info.json in your repo: extra facts about each song, saved under
  // the file's fingerprint (sha): { album, added (date), lufs (loudness) }.
  const INFO_FILE = 'data/song-info.json';
  let songInfo = {};

  function toSong(file) {
    const info = parseSongName(file.name);
    const extra = songInfo[file.sha] || {};
    return {
      album: typeof extra.album === 'string' ? extra.album : '',
      added: Date.parse(extra.added) || 0,
      lufs: typeof extra.lufs === 'number' ? extra.lufs : null,
      id: file.path,          // e.g. "music/Artist - Title.mp3" (stable across devices)
      name: file.name,
      path: file.path,
      size: file.size,
      sha: file.sha,
      title: info.title,
      artist: info.artist,
      base: info.base,        // "Artist - Title", used to find the cover
      ext: info.ext,
      isVideoFile: VIDEO_EXTS.includes(info.ext),
    };
  }

  function sortSongs(songs) {
    const by = App.store.data.prefs.sort;
    const key = (s) => (by === 'artist' ? `${s.artist}\u0000${s.title}` : `${s.title}\u0000${s.artist}`).toLowerCase();
    return songs.slice().sort((a, b) => key(a).localeCompare(key(b)));
  }

  function setSongs(files, coverFiles) {
    const songs = files
      .filter((f) => {
        const ext = parseSongName(f.name).ext;
        return AUDIO_EXTS.includes(ext) || VIDEO_EXTS.includes(ext);
      })
      .map(toSong);
    state.songs = sortSongs(songs);
    state.byId = new Map(state.songs.map((s) => [s.id, s]));
    state.covers = new Map();
    for (const c of coverFiles) {
      const info = parseSongName(c.name);
      if (IMAGE_EXTS.includes(info.ext)) state.covers.set(info.base.toLowerCase(), c);
    }
  }

  // "Loser - Single" -> "Loser", "DECIDE (Deluxe)" stays as it is.
  const tidyAlbum = (name) => String(name || '').replace(/ - (Single|EP)$/i, '').replace(/ \(Original Motion Picture Soundtrack\)/i, '').trim();

  function resort() {
    state.songs = sortSongs(state.songs);
    App.emit('library');
  }

  // ---- Loading the library -----------------------------------------------
  // Show the saved list immediately (fast start + works offline).
  function loadFromCache() {
    const saved = App.store.getCachedLibrary();
    if (!saved) return false;
    songInfo = saved.info || {};
    setSongs(saved.songs || [], saved.covers || []);
    state.status = 'ready';
    state.fromCache = true;
    App.emit('library');
    return true;
  }

  let loadingPromise = null;
  let changedCovers = [];
  // Read the music/ folder for real. Safe to call many times.
  // `fresh`: something was just uploaded, so if a refresh is already running
  // (and may have missed it), wait for it and then refresh again.
  function loadLibrary({ fresh = false } = {}) {
    if (loadingPromise) return fresh ? loadingPromise.then(() => loadLibrary()) : loadingPromise;
    loadingPromise = (async () => {
      state.status = 'loading';
      state.error = null;
      App.emit('library');
      const settings = App.store.getSettings();
      try {
        let files, coverFiles;
        if (settings.demo) {
          files = App.demo.listFiles();
          coverFiles = App.demo.listCovers();
        } else if (!App.store.hasGithubSettings(settings)) {
          throw new App.github.GitHubError('noSettings', 'Add your GitHub details in Settings, or turn on demo mode.');
        } else {
          // Ask for both folders at the same time. A missing covers/ folder is fine.
          const [musicFiles, covers, info] = await Promise.all([
            App.github.listFolder(settings, 'music'),
            App.github.listFolder(settings, 'covers').catch((err) => {
              if (err.kind !== 'noMusicFolder') console.warn('Could not read covers/', err);
              return [];
            }),
            App.github.readJson(settings, INFO_FILE).catch((err) => { console.warn('Could not read song info', err); return { data: songInfo }; }),
          ]);
          files = musicFiles;
          coverFiles = covers;
          songInfo = (info && info.data) || {};
        }
        const before = new Map(state.songs.map((x) => [x.id, coverKey(x)]));
        setSongs(files, coverFiles);
        App.store.setCachedLibrary(files, coverFiles, songInfo);
        if (!settings.demo) App.store.markSeen(state.songs.map((x) => x.id));
        // Songs whose picture changed (new, replaced or removed) get redrawn.
        changedCovers = state.songs.filter((x) => before.has(x.id) && before.get(x.id) !== coverKey(x)).map((x) => x.id);
        state.status = 'ready';
        state.fromCache = false;
        await refreshCacheStatus();
      } catch (err) {
        console.error(err);
        state.status = 'error';
        state.error = err;
        // If GitHub can't be reached, keep showing the last known list.
        if (!state.songs.length) loadFromCache();
        if (state.songs.length) state.fromCache = true;
      } finally {
        loadingPromise = null;
        App.emit('library');
        for (const id of changedCovers.splice(0)) App.emit('cover', id);
      }
    })();
    return loadingPromise;
  }

  // ---- Cache helpers ------------------------------------------------------
  // Each cached file needs a URL-shaped key. We invent one per file + version.
  function cacheKey(kind, file) {
    const mode = isDemo() ? 'demo' : 'gh';
    return new URL(`__ibr_cache__/${mode}/${kind}/${encodeURIComponent(file.sha || file.path)}`, location.href).href;
  }

  async function cacheGet(cacheName, key) {
    if (!hasCacheApi) return null;
    try {
      const cache = await caches.open(cacheName);
      const res = await cache.match(key);
      return res ? await res.blob() : null;
    } catch (err) {
      console.warn('Cache read failed', err);
      return null;
    }
  }

  async function cachePut(cacheName, key, blob) {
    if (!hasCacheApi) return false;
    try {
      const cache = await caches.open(cacheName);
      await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || 'application/octet-stream', 'Content-Length': String(blob.size) } }));
      return true;
    } catch (err) {
      // Usually "quota exceeded": the device is out of space for this site.
      console.warn('Cache write failed', err);
      return false;
    }
  }

  // Keep only the newest MAX_RECENT songs in the "recent" cache.
  async function trimRecentCache() {
    if (!hasCacheApi) return;
    const cache = await caches.open(RECENT_CACHE);
    const keys = await cache.keys(); // oldest first
    for (let i = 0; i < keys.length - MAX_RECENT; i++) await cache.delete(keys[i]);
  }

  // Work out which songs are already cached, so the UI can show the green
  // "downloaded" icon. Also deletes cached files for songs that no longer
  // exist (or were replaced by a new version), to free up space.
  async function refreshCacheStatus() {
    state.offline.clear();
    state.cachedRecent.clear();
    if (!hasCacheApi) return;
    const keyToId = new Map(state.songs.map((s) => [cacheKey('song', s), s.id]));
    const prefix = new URL(`__ibr_cache__/${isDemo() ? 'demo' : 'gh'}/`, location.href).href;
    for (const [name, set] of [[OFFLINE_CACHE, state.offline], [RECENT_CACHE, state.cachedRecent]]) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const id = keyToId.get(req.url);
        if (id) set.add(id);
        // Only clean up when we have a fresh list from GitHub (not offline).
        else if (req.url.startsWith(prefix) && state.status === 'ready' && !state.fromCache && state.songs.length) {
          await cache.delete(req);
        }
      }
    }
    // Pictures found inside MP3s on earlier visits.
    state.embedded.clear();
    const embeddedKeys = new Map(state.songs.map((s) => [cacheKey('embedded', s), s.id]));
    for (const req of await (await caches.open(COVER_CACHE)).keys()) {
      const id = embeddedKeys.get(req.url);
      if (id) state.embedded.add(id);
    }
    App.emit('downloads');
  }

  // Fetch a file's bytes from wherever the current mode gets them.
  function fetchFile(file, options) {
    if (isDemo()) return App.demo.getFile(file.path, options);
    return App.github.downloadFile(App.store.getSettings(), file.path, { ...options, knownSize: file.size });
  }

  // ---- Songs ------------------------------------------------------------------
  function rememberUrl(id, url, sha) {
    songUrls.set(id, { url, sha });
    // Free memory used by old songs. (The current song is the newest, so it's never freed here.)
    while (songUrls.size > MAX_SONGS_IN_MEMORY) {
      const oldest = [...songUrls.keys()].find((x) => x !== id && !(App.player && App.player.currentId === x));
      if (!oldest) break;
      const oldId = oldest;
      URL.revokeObjectURL(songUrls.get(oldId).url);
      songUrls.delete(oldId);
    }
  }

  // Get a playable URL for a song (see the top of this file for the order).
  async function getSongUrl(song, { signal, onProgress } = {}) {
    const known = songUrls.get(song.id);
    if (known && known.sha === song.sha) {
      // Move to the "newest" end of the memory list.
      songUrls.delete(song.id);
      songUrls.set(song.id, known);
      return known.url;
    }
    const key = cacheKey('song', song);
    let blob = (await cacheGet(OFFLINE_CACHE, key)) || (await cacheGet(RECENT_CACHE, key));
    if (!blob) {
      blob = await fetchFile(song, { signal, onProgress });
      if (!state.offline.has(song.id) && (await cachePut(RECENT_CACHE, key, blob))) {
        state.cachedRecent.add(song.id);
        trimRecentCache().then(refreshCacheStatus);
      }
    }
    // GitHub sends files labelled as "unknown binary data". Chrome works it
    // out anyway, but iPhone Safari needs the real type (audio/mpeg for MP3)
    // or it may refuse to play / keep stopping. So we re-label it here.
    let playable = new Blob([blob], { type: mimeFor(song.ext) });
    // "Even volume": loud MP3s are turned down inside the file itself.
    const dB = App.store.data.prefs.level ? App.leveling.gainFor(song.lufs) : 0;
    if (dB && song.ext === 'mp3') {
      try { playable = await App.leveling.levelMp3(playable, dB); } catch (err) { console.warn('Could not level', song.name, err); }
    }
    if (signal && signal.aborted) throw new DOMException('Skipped', 'AbortError');
    const url = URL.createObjectURL(playable);
    rememberUrl(song.id, url, song.sha);
    findEmbeddedCover(song, blob); // runs in the background, doesn't delay playback
    return url;
  }

  // Drop songs from memory, so they're loaded fresh next time (from the saved
  // copy on this device if there is one). No id = all except the current song.
  function forgetSongUrl(id) {
    for (const [key, { url }] of [...songUrls]) {
      if (id ? key !== id : App.player && App.player.currentId === key) continue;
      songUrls.delete(key);
      // Wait a bit before really freeing it, in case it's still being read.
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  // Save extra facts about songs into data/song-info.json (needs the upload key).
  // `facts` = { sha: { album, added, lufs } }; only the given fields change.
  async function saveSongInfo(facts) {
    if (!Object.keys(facts).length) return;
    songInfo = await App.github.updateJson(App.store.getSettings(), INFO_FILE, 'Update song info', (all) => {
      const next = { ...all };
      for (const [sha, fact] of Object.entries(facts)) next[sha] = { ...next[sha], ...fact };
      return next;
    });
  }

  // The "Download for offline" button.
  async function downloadForOffline(song) {
    if (!hasCacheApi) {
      toast('Offline downloads need the app to run on https:// or http://localhost.', 'error', 6000);
      return;
    }
    if (state.offline.has(song.id) || state.downloading.has(song.id)) return;
    // Ask the browser not to auto-delete our storage when space runs low.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    state.downloading.set(song.id, 0);
    App.emit('downloads');
    try {
      const key = cacheKey('song', song);
      let blob = await cacheGet(RECENT_CACHE, key);
      if (!blob) {
        blob = await fetchFile(song, {
          onProgress: (p) => { state.downloading.set(song.id, p); App.emit('downloadProgress', song.id); },
        });
      }
      if (!(await cachePut(OFFLINE_CACHE, key, blob))) {
        throw new Error('Not enough storage space on this device.');
      }
      // It's now in the offline cache, so the "recent" copy isn't needed.
      if (hasCacheApi) (await caches.open(RECENT_CACHE)).delete(key);
      state.cachedRecent.delete(song.id);
      state.offline.add(song.id);
      toast(`Downloaded "${song.title}" for offline`, 'success');
    } catch (err) {
      console.error(err);
      toast(`Download failed: ${err.message}`, 'error', 6000);
    } finally {
      state.downloading.delete(song.id);
      App.emit('downloads');
    }
  }

  async function removeDownload(song) {
    if (!hasCacheApi) return;
    await (await caches.open(OFFLINE_CACHE)).delete(cacheKey('song', song));
    state.offline.delete(song.id);
    App.emit('downloads');
    toast(`Removed download of "${song.title}"`);
  }

  // Settings page: how much space are we using, and buttons to clear it.
  async function cacheSizes() {
    const result = { offline: 0, offlineCount: 0, recent: 0, recentCount: 0, available: hasCacheApi };
    if (!hasCacheApi) return result;
    for (const [name, prefix] of [[OFFLINE_CACHE, 'offline'], [RECENT_CACHE, 'recent']]) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        result[prefix] += Number(res.headers.get('content-length')) || 0;
        result[`${prefix}Count`]++;
      }
    }
    return result;
  }

  async function clearCache(which) {
    if (!hasCacheApi) return;
    const names = which === 'all' ? [OFFLINE_CACHE, RECENT_CACHE, COVER_CACHE] : [which === 'offline' ? OFFLINE_CACHE : RECENT_CACHE];
    for (const n of names) await caches.delete(n);
    await refreshCacheStatus();
  }

  // ---- Covers -----------------------------------------------------------------
  // A song's picture comes from (first one that exists):
  //   1. covers/Artist - Title.jpg in your repo
  //   2. the cover art stored INSIDE the song file (most downloaded songs have one)
  //   3. otherwise: the coloured gradient with the first letter
  const coverFileFor = (song) => state.covers.get(song.base.toLowerCase()) || null;
  // Same, from a name like "Artist - Title" (also finds leftover pictures of deleted songs).
  const coverFileForName = (base) => state.covers.get(String(base).toLowerCase()) || null;

  // Loaded pictures are remembered under the song name PLUS the picture's
  // version (its sha). When you change a picture its sha changes, so the old
  // one is never shown again by mistake.
  function coverKey(song) {
    const file = coverFileFor(song);
    return `${song.base.toLowerCase()}|${file ? file.sha : `inside:${song.sha || ''}`}`;
  }

  // ---- Song info stored INSIDE the file ("tags") -----------------------------
  // Most downloaded songs carry their own title, artist and cover art inside
  // the file. readTags() reads them out. It understands:
  //   • MP3 files  -> an "ID3 tag" at the very start of the file
  //   • M4A / MP4  -> an "ilst" list inside the file's "moov" box (iTunes style)
  // Returns { title, artist, picture } (any of them can be missing) or null.
  async function readTags(blob) {
    try {
      const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return await readId3(blob, head); // "ID3"
      if (String.fromCharCode(...head.subarray(4, 8)) === 'ftyp') return await readMp4Tags(blob);      // MP4 family
    } catch (err) {
      console.warn('Could not read the info inside the file', err);
    }
    return null;
  }

  // Turn bytes into text. ID3 text says which "encoding" (alphabet code) it
  // uses in its first byte: 0 = Latin-1, 1 = UTF-16 with a marker, 2 = UTF-16
  // big-endian, 3 = UTF-8.
  function decodeText(bytes, enc) {
    let label = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][enc] || 'utf-8';
    if (enc === 1 && bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be';
    if (enc === 1 && bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le';
    const text = new TextDecoder(label).decode(bytes);
    // Several values can be separated by a zero character; keep the first.
    return text.replace(/^﻿/, '').split('\u0000').find((t) => t.trim()) || '';
  }

  async function readId3(blob, head) {
    const version = head[3]; // 2, 3 or 4
    // Sizes in the tag header use 7 bits per byte ("syncsafe" numbers).
    const syncsafe = (b, i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];
    const tagSize = syncsafe(head, 6);
    const b = new Uint8Array(await blob.slice(0, 10 + tagSize).arrayBuffer());
    const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
    const out = {};
    let albumArtist = '';
    let pos = 10;
    if (head[5] & 0x40) pos += version === 4 ? syncsafe(b, 10) : u32(10) + 4; // skip "extended header"
    const end = Math.min(b.length, 10 + tagSize);

    while (pos + 10 <= end) {
      // Each piece of info is a "frame": a short name, a size, then the data.
      const idLen = version === 2 ? 3 : 4;
      const id = ascii(pos, pos + idLen);
      if (!/^[A-Z0-9]+$/.test(id)) break; // reached the padding at the end
      const size = version === 2 ? (b[pos + 3] << 16) | (b[pos + 4] << 8) | b[pos + 5]
        : version === 4 ? syncsafe(b, pos + 4) : u32(pos + 4);
      const start = pos + (version === 2 ? 6 : 10);
      if (size <= 0 || start + size > end) break;
      const data = b.subarray(start, start + size);

      if (id === 'TALB' || id === 'TAL') out.album = decodeText(data.subarray(1), data[0]).trim();
      else if (id === 'TIT2' || id === 'TT2') out.title = decodeText(data.subarray(1), data[0]).trim();
      else if (id === 'TPE1' || id === 'TP1') out.artist = decodeText(data.subarray(1), data[0]).trim();
      else if (id === 'TPE2' || id === 'TP2') albumArtist = decodeText(data.subarray(1), data[0]).trim();
      else if ((id === 'APIC' || id === 'PIC') && !out.picture) {
        // Picture frame: text encoding, image type, picture kind, description, then the image.
        const enc = data[0];
        let p = 1;
        let mime;
        if (id === 'PIC') { mime = `image/${ascii(start + 1, start + 4).toLowerCase().replace('jpg', 'jpeg')}`; p = 4; }
        else { const z = data.indexOf(0, 1); mime = ascii(start + 1, start + z) || 'image/jpeg'; p = z + 1; }
        p += 1; // picture kind (front cover, back cover…)
        // Skip the description, which ends with one zero byte (or two for UTF-16 text).
        if (enc === 1 || enc === 2) { while (p + 1 < size && (data[p] || data[p + 1])) p += 2; p += 2; }
        else { while (p < size && data[p]) p++; p += 1; }
        if (!mime.includes('/')) mime = `image/${mime.toLowerCase()}`;
        const img = data.slice(p);
        if (img.length > 100) out.picture = new Blob([img], { type: mime });
      }
      pos = start + size;
    }
    if (!out.artist && albumArtist) out.artist = albumArtist;
    return out;
  }

  // MP4/M4A files are made of nested "boxes": 4 bytes size + 4 letters name +
  // contents. The tags live in moov > udta > meta > ilst.
  async function readMp4Tags(blob) {
    // 1. Walk the top-level boxes (reading only their 16-byte headers) to find "moov".
    let pos = 0;
    let moov = null;
    while (pos + 8 <= blob.size) {
      const h = new DataView(await blob.slice(pos, pos + 16).arrayBuffer());
      let size = h.getUint32(0);
      const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
      let headerLen = 8;
      if (size === 1) { size = Number(h.getBigUint64(8)); headerLen = 16; } // very big box
      else if (size === 0) size = blob.size - pos;                           // runs to the end
      if (size < headerLen) return null;                                     // broken file
      if (type === 'moov') {
        if (size > 64 * 1024 * 1024) return null; // unreasonably big, give up
        moov = new Uint8Array(await blob.slice(pos + headerLen, pos + size).arrayBuffer());
        break;
      }
      pos += size;
    }
    if (!moov) return null;

    const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
    const name = (i) => String.fromCharCode(moov[i], moov[i + 1], moov[i + 2], moov[i + 3]);
    // Find a child box called `want` between `from` and `to`. Returns [start of contents, end].
    function child(from, to, want) {
      let p = from;
      while (p + 8 <= to) {
        const size = view.getUint32(p);
        if (size < 8 || p + size > to) return null;
        if (name(p + 4) === want) return [p + 8, p + size];
        p += size;
      }
      return null;
    }
    const udta = child(0, moov.length, 'udta');
    const meta = udta && child(udta[0], udta[1], 'meta');
    if (!meta) return null;
    // "meta" normally has 4 extra bytes (version + flags) before its children.
    const metaStart = name(meta[0] + 4) === 'hdlr' ? meta[0] : meta[0] + 4;
    const ilst = child(metaStart, meta[1], 'ilst');
    if (!ilst) return null;

    const out = {};
    let albumArtist = '';
    let p = ilst[0];
    while (p + 8 <= ilst[1]) {
      const size = view.getUint32(p);
      if (size < 8 || p + size > ilst[1]) break;
      const key = name(p + 4); // e.g. "©nam" (the © is byte 0xA9)
      const data = child(p + 8, p + size, 'data');
      if (data) {
        const kind = view.getUint32(data[0]) & 0xffffff; // 1 = text, 13 = JPEG, 14 = PNG
        const bytes = moov.subarray(data[0] + 8, data[1]);
        const text = () => new TextDecoder('utf-8').decode(bytes).trim();
        if (key === '©alb') out.album = text();
        else if (key === '©nam') out.title = text();
        else if (key === '©ART') out.artist = text();
        else if (key === 'aART') albumArtist = text();
        else if (key === 'covr' && !out.picture && bytes.length > 100) {
          out.picture = new Blob([bytes.slice()], { type: kind === 14 ? 'image/png' : 'image/jpeg' });
        }
      }
      p += size;
    }
    if (!out.artist && albumArtist) out.artist = albumArtist;
    return out;
  }

  // Just the picture (kept for the code that only needs that).
  async function readEmbeddedPicture(blob) {
    const tags = await readTags(blob);
    return (tags && tags.picture) || null;
  }

  // File types that can carry tags.
  const TAGGED_EXTS = ['mp3', 'm4a', 'mp4', 'm4v', 'aac'];

  // After a song downloads: if it has no covers/ image, look inside the MP3
  // and save any picture we find, so next time it shows straight away.
  async function findEmbeddedCover(song, blob) {
    const key = coverKey(song);
    if (coverFileFor(song) || coverUrls.get(key) || !TAGGED_EXTS.includes(song.ext)) return;
    try {
      const pic = await readEmbeddedPicture(blob);
      if (!pic) return;
      await cachePut(COVER_CACHE, cacheKey('embedded', song), pic);
      state.embedded.add(song.id);
      coverUrls.set(key, URL.createObjectURL(pic));
      App.emit('cover', song.id);
    } catch (err) {
      console.warn('Could not read the picture inside', song.name, err);
    }
  }

  // Load at most 4 covers at the same time, so a long list doesn't fire
  // hundreds of requests at GitHub at once.
  const coverQueue = [];
  let coversInFlight = 0;
  const pendingCovers = new Map(); // base -> Promise

  function runCoverQueue() {
    while (coversInFlight < 4 && coverQueue.length) {
      const job = coverQueue.shift();
      coversInFlight++;
      job().finally(() => { coversInFlight--; runCoverQueue(); });
    }
  }

  // Returns a blob URL for the song's cover, or null if it has none.
  function getCoverUrl(song) {
    const base = coverKey(song);
    if (coverUrls.has(base)) return Promise.resolve(coverUrls.get(base));
    const file = coverFileFor(song);
    if (!file) {
      // No covers/ image: maybe we saved a picture from inside the MP3 before.
      if (!state.embedded.has(song.id)) return Promise.resolve(null);
      return cacheGet(COVER_CACHE, cacheKey('embedded', song)).then((pic) => {
        const url = pic ? URL.createObjectURL(pic) : null;
        coverUrls.set(base, url);
        return url;
      });
    }
    if (pendingCovers.has(base)) return pendingCovers.get(base);
    const promise = new Promise((resolve) => {
      coverQueue.push(async () => {
        try {
          const key = cacheKey('cover', file);
          let blob = await cacheGet(COVER_CACHE, key);
          if (!blob) {
            blob = await fetchFile(file, {});
            await cachePut(COVER_CACHE, key, blob);
          }
          const url = URL.createObjectURL(blob);
          coverUrls.set(base, url);
          resolve(url);
        } catch (err) {
          console.warn('Cover failed', file.path, err);
          coverUrls.set(base, null);
          resolve(null);
        } finally {
          pendingCovers.delete(base);
        }
      });
      runCoverQueue();
    });
    pendingCovers.set(base, promise);
    return promise;
  }

  // Already-loaded cover URL (or undefined), without starting a download.
  const peekCoverUrl = (song) => coverUrls.get(coverKey(song));

  // After a refresh, forget covers so changed images are picked up.
  function forgetCovers() {
    for (const url of coverUrls.values()) if (url) URL.revokeObjectURL(url);
    coverUrls.clear();
  }

  // ---- Pictures for the lock screen / Dynamic Island ------------------------
  // iPhones are picky about where lock-screen pictures come from: a normal
  // https:// address works best. So when the repo is public (no token), we
  // point straight at the image on GitHub's file server. Otherwise we turn
  // the image into a "data URL" (the picture written out as text).
  const fallbackArtwork = () => ({ src: new URL('icons/icon-512.png', location.href).href, type: 'image/png', sizes: '512x512' });

  function blobUrlToDataUrl(url) {
    return fetch(url).then((r) => r.blob()).then((blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ src: reader.result, type: blob.type || 'image/jpeg' });
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    }));
  }

  async function artworkFor(song) {
    const s = App.store.getSettings();
    const file = coverFileFor(song);
    const ext = file ? parseSongName(file.name).ext : '';
    if (file && !s.demo && !s.token) {
      const encode = (p) => p.split('/').map(encodeURIComponent).join('/');
      return {
        src: `https://raw.githubusercontent.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/${s.branch ? encode(s.branch) : 'HEAD'}/${encode(file.path)}?v=${encodeURIComponent((file.sha || '').slice(0, 12))}`,
        type: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg',
      };
    }
    const url = await getCoverUrl(song);
    if (!url) return null;
    try { return await blobUrlToDataUrl(url); } catch { return null; }
  }

  App.library = {
    tidyAlbum,
    state,
    hasCacheApi,
    get songs() { return state.songs; },
    get: (id) => state.byId.get(id),
    loadFromCache, loadLibrary, resort, refreshCacheStatus,
    getSongUrl, forgetSongUrl, saveSongInfo, isInMemory: (id) => songUrls.has(id), downloadForOffline, removeDownload, cacheSizes, clearCache,
    hasCover: (song) => Boolean(coverFileFor(song)) || state.embedded.has(song.id),
    coverFileFor, coverFileForName, readEmbeddedPicture, readTags, artworkFor, fallbackArtwork,
    getCoverUrl, peekCoverUrl, forgetCovers,
    isOffline: (id) => state.offline.has(id),
    AUDIO_EXTS, VIDEO_EXTS, mimeFor,
    isCached: (id) => state.offline.has(id) || state.cachedRecent.has(id) || songUrls.has(id),
  };
})();
