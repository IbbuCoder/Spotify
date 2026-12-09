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
  };

  // In-memory blob URLs for this session. A "blob URL" is a temporary
  // address like blob:http://localhost/1234 that points at data in memory,
  // which <audio> and <img> can use just like a normal URL.
  const songUrls = new Map(); // id -> url   (only the last few, they use RAM)
  const coverUrls = new Map(); // base -> url | null (null = no cover)
  const MAX_SONGS_IN_MEMORY = 4;

  const isDemo = () => App.store.getSettings().demo;

  // ---- Building song objects ----------------------------------------------
  function toSong(file) {
    const info = parseSongName(file.name);
    return {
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

  function resort() {
    state.songs = sortSongs(state.songs);
    App.emit('library');
  }

  // ---- Loading the library -----------------------------------------------
  // Show the saved list immediately (fast start + works offline).
  function loadFromCache() {
    const saved = App.store.getCachedLibrary();
    if (!saved) return false;
    setSongs(saved.songs || [], saved.covers || []);
    state.status = 'ready';
    state.fromCache = true;
    App.emit('library');
    return true;
  }

  let loadingPromise = null;
  // Read the music/ folder for real. Safe to call many times.
  function loadLibrary() {
    if (loadingPromise) return loadingPromise;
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
          const [musicFiles, covers] = await Promise.all([
            App.github.listFolder(settings, 'music'),
            App.github.listFolder(settings, 'covers').catch((err) => {
              if (err.kind !== 'noMusicFolder') console.warn('Could not read covers/', err);
              return [];
            }),
          ]);
          files = musicFiles;
          coverFiles = covers;
        }
        setSongs(files, coverFiles);
        App.store.setCachedLibrary(files, coverFiles);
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
    App.emit('downloads');
  }

  // Fetch a file's bytes from wherever the current mode gets them.
  function fetchFile(file, options) {
    if (isDemo()) return App.demo.getFile(file.path, options);
    return App.github.downloadFile(App.store.getSettings(), file.path, { ...options, knownSize: file.size });
  }

  // ---- Songs ------------------------------------------------------------------
  function rememberUrl(id, url) {
    songUrls.set(id, url);
    // Free memory used by old songs. (The current song is the newest, so it's never freed here.)
    while (songUrls.size > MAX_SONGS_IN_MEMORY) {
      const [oldId, oldUrl] = songUrls.entries().next().value;
      if (App.player && App.player.currentId === oldId) break;
      URL.revokeObjectURL(oldUrl);
      songUrls.delete(oldId);
    }
  }

  // Get a playable URL for a song (see the top of this file for the order).
  async function getSongUrl(song, { signal, onProgress } = {}) {
    if (songUrls.has(song.id)) {
      // Move to the "newest" end of the memory list.
      const url = songUrls.get(song.id);
      songUrls.delete(song.id);
      songUrls.set(song.id, url);
      return url;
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
    const url = URL.createObjectURL(new Blob([blob], { type: mimeFor(song.ext) }));
    rememberUrl(song.id, url);
    return url;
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
  const coverFileFor = (song) => state.covers.get(song.base.toLowerCase()) || null;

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
    const base = song.base.toLowerCase();
    if (coverUrls.has(base)) return Promise.resolve(coverUrls.get(base));
    const file = coverFileFor(song);
    if (!file) return Promise.resolve(null);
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
  const peekCoverUrl = (song) => coverUrls.get(song.base.toLowerCase());

  // After a refresh, forget covers so changed images are picked up.
  function forgetCovers() {
    for (const url of coverUrls.values()) if (url) URL.revokeObjectURL(url);
    coverUrls.clear();
  }

  App.library = {
    state,
    hasCacheApi,
    get songs() { return state.songs; },
    get: (id) => state.byId.get(id),
    loadFromCache, loadLibrary, resort, refreshCacheStatus,
    getSongUrl, downloadForOffline, removeDownload, cacheSizes, clearCache,
    hasCover: (song) => Boolean(coverFileFor(song)),
    getCoverUrl, peekCoverUrl, forgetCovers,
    isOffline: (id) => state.offline.has(id),
    AUDIO_EXTS, VIDEO_EXTS, mimeFor,
    isCached: (id) => state.offline.has(id) || state.cachedRecent.has(id) || songUrls.has(id),
  };
})();
