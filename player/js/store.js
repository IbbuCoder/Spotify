/* =========================================================================
   store.js — remembers things on THIS device using localStorage.

   localStorage is a tiny key/value storage area that every website gets in
   the browser. It survives closing the tab and restarting the phone, but it
   stays on this one device and this one browser. Nothing here is ever sent
   anywhere (except the optional token, which is only sent to api.github.com).

   We keep two separate things:
     settings  -> GitHub username, repo, branch, optional token, demo mode
     data      -> liked songs, playlists, recently played, queue, volume…

   `data` is what Export/Import moves between devices. The token is NOT
   included in exports on purpose.
   ========================================================================= */
(function () {
  'use strict';

  const SETTINGS_KEY = 'ibr.settings';
  const DATA_KEY = 'ibr.data';
  const LIBRARY_KEY = 'ibr.libraryCache'; // last song list, so the app opens instantly / offline

  // ---- A tiny "event bus" ---------------------------------------------------
  // Different parts of the app need to know when something changes (e.g. when
  // you like a song, the heart in the player bar AND in the song list should
  // update). App.emit('liked') shouts "likes changed!" and anyone who called
  // App.on('liked', fn) gets told.
  const bus = new EventTarget();
  App.on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
  App.emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

  // Read JSON safely: if it's missing or broken, use the fallback instead of crashing.
  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      console.warn('Could not read', key, err);
      return fallback;
    }
  }
  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.error('Could not save', key, err);
      App.util.toast('Could not save to this device (storage full or blocked).', 'error');
    }
  }

  // ---- Settings -------------------------------------------------------------
  // When the player runs on GitHub Pages, its address tells us which repo it
  // came from:  https://ibbucoder.github.io/Spotify/player/
  //                     ^^^^^^^^^ owner      ^^^^^^^ repo
  // The songs are in that same repo, so nothing needs typing in. Running
  // locally (localhost), you fill these in once in Settings.
  function detectRepo() {
    const host = location.hostname.toLowerCase();
    if (!host.endsWith('.github.io')) return { owner: '', repo: 'Spotify' };
    const owner = host.slice(0, -'.github.io'.length);
    const first = location.pathname.split('/').filter(Boolean)[0];
    // A "user site" (owner.github.io) has no repo name in the path.
    const repo = first && first !== 'player' ? decodeURIComponent(first) : host;
    return { owner, repo };
  }
  const DETECTED = detectRepo();
  // branch '' = use the repo's default branch (the one GitHub uploads go to).
  const DEFAULT_SETTINGS = { owner: DETECTED.owner, repo: DETECTED.repo, branch: '', token: '', demo: false };

  function getSettings() {
    const saved = readJson(SETTINGS_KEY, {});
    // Old setup used a separate "ibr-music" repo. Everything is in one repo
    // now, so swap the old name for the detected one.
    if (saved.repo === 'ibr-music') saved.repo = DEFAULT_SETTINGS.repo;
    if (saved.owner === '') delete saved.owner;
    // Older versions forced "main". Use the default branch instead, so songs
    // uploaded on the GitHub website (which go to the default branch) show up.
    if (saved.branch === 'main') saved.branch = '';
    return { ...DEFAULT_SETTINGS, ...saved };
  }
  function saveSettings(partial) {
    const next = { ...getSettings(), ...partial };
    writeJson(SETTINGS_KEY, next);
    return next;
  }
  // True when we know enough to talk to GitHub. The token is optional:
  // the repo is public, so GitHub lets anyone read it. A token only raises
  // the limit on how many requests per hour you can make.
  function hasGithubSettings(s = getSettings()) {
    return Boolean(s.owner && s.repo);
  }

  // ---- User data (likes, playlists, …) --------------------------------------
  function emptyData() {
    return {
      liked: [],        // song ids, newest like first
      playlists: [],    // [{ id, name, songs: [songId, …], created }]
      recent: [],       // song ids, most recently played first
      queue: null,      // saved queue so it survives a reload (see player.js)
      prefs: { volume: 0.8, muted: false, shuffle: false, repeat: 'off', sort: 'title', level: true, crossfade: 0, keepReady: true },
      durations: {},    // songId -> length in seconds (learned when a song loads)
      plays: {},        // songId -> how many times you've played it (for "On repeat")
      others: {},       // your other devices' { plays, stats } (filled in by sync.js)
      stats: {},        // "2026" -> { secs: {songId: seconds}, plays: {songId: times}, days: {date: seconds} }
      seen: {},         // songId -> when this device first saw it (for Recently added)
    };
  }

  // Merge saved data on top of the defaults so new fields always exist.
  let data = (() => {
    const saved = readJson(DATA_KEY, {});
    const base = emptyData();
    return { ...base, ...saved, prefs: { ...base.prefs, ...(saved.prefs || {}) } };
  })();

  function save() { writeJson(DATA_KEY, data); }

  // ---- Likes ----
  const isLiked = (id) => data.liked.includes(id);
  function toggleLike(id) {
    if (isLiked(id)) data.liked = data.liked.filter((x) => x !== id);
    else data.liked.unshift(id);
    save();
    App.emit('liked', id);
    return isLiked(id);
  }

  // ---- Recently played ----
  function addRecent(id) {
    data.recent = [id, ...data.recent.filter((x) => x !== id)].slice(0, 30);
    save();
    App.emit('recent');
  }

  // ---- Play counts (for "On repeat" and artist pages) ----
  function addPlay(id) {
    data.plays[id] = (data.plays[id] || 0) + 1;
    const y = yearStats();
    y.plays[id] = (y.plays[id] || 0) + 1;
    save();
    App.emit('played', id);
  }
  // Times played, on this device plus your other synced devices.
  const playCount = (id) => Object.values(data.others).reduce((n, d) => n + ((d.plays && d.plays[id]) || 0), data.plays[id] || 0);

  // ---- Listening stats (for "Your year in music") ----
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  function yearStats(year = today().slice(0, 4)) {
    const y = data.stats[year] || (data.stats[year] = {});
    for (const k of ['secs', 'plays', 'days']) if (!y[k]) y[k] = {};
    return y;
  }
  // Called many times a minute while music plays, so it doesn't save by
  // itself; player.js saves every few seconds anyway.
  function addListening(id, seconds) {
    const y = yearStats();
    const day = today();
    y.secs[id] = Math.round(((y.secs[id] || 0) + seconds) * 10) / 10;
    y.days[day] = Math.round(((y.days[day] || 0) + seconds) * 10) / 10;
  }
  // One year's stats from all your devices added together.
  function statsFor(year) {
    const total = { secs: {}, plays: {}, days: {} };
    for (const source of [data, ...Object.values(data.others)]) {
      const y = source.stats && source.stats[year];
      if (!y) continue;
      for (const k of ['secs', 'plays', 'days']) for (const [key, n] of Object.entries(y[k] || {})) total[k][key] = (total[k][key] || 0) + n;
    }
    return total;
  }
  const statYears = () => [...new Set([data, ...Object.values(data.others)].flatMap((s) => Object.keys(s.stats || {})))].sort().reverse();

  // Remember when each song first showed up on this device.
  function markSeen(ids) {
    const now = Date.now();
    let changed = false;
    for (const id of ids) if (!data.seen[id]) { data.seen[id] = now; changed = true; }
    if (changed) save();
  }

  // ---- Sync (see sync.js) ----
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const syncSnapshot = () => copy({ liked: data.liked, playlists: data.playlists, plays: data.plays, stats: data.stats });
  let applyingSync = false;
  function applySync({ liked, playlists, others }) {
    const before = JSON.stringify([data.liked, data.playlists]);
    data.others = others;
    data.liked = liked;
    data.playlists = playlists;
    save();
    if (JSON.stringify([liked, playlists]) === before) return;
    applyingSync = true; // so these changes don't start another sync
    try { ['liked', 'playlists'].forEach((e) => App.emit(e)); } finally { applyingSync = false; }
  }

  // ---- A song was renamed or deleted on GitHub ----
  // Songs are remembered by their path ("music/Artist - Title.mp3"), so a
  // rename has to update every list that mentions the old path.
  function renameSongId(oldId, newId) {
    const swap = (list) => list.map((x) => (x === oldId ? newId : x));
    data.liked = swap(data.liked);
    data.recent = swap(data.recent);
    for (const p of data.playlists) p.songs = swap(p.songs);
    for (const map of [data.durations, data.plays, data.seen, ...Object.values(data.stats).flatMap((y) => [y.secs || {}, y.plays || {}])]) {
      if (oldId in map) { map[newId] = map[oldId]; delete map[oldId]; }
    }
    save();
    ['liked', 'playlists', 'recent'].forEach((e) => App.emit(e));
  }
  function forgetSong(id) {
    const drop = (list) => list.filter((x) => x !== id);
    data.liked = drop(data.liked);
    data.recent = drop(data.recent);
    for (const p of data.playlists) p.songs = drop(p.songs);
    delete data.durations[id];
    delete data.plays[id];
    save();
    ['liked', 'playlists', 'recent'].forEach((e) => App.emit(e));
  }

  // ---- Playlists ----
  const getPlaylist = (id) => data.playlists.find((p) => p.id === id);

  function createPlaylist(name) {
    const pl = { id: App.util.uid('pl'), name, songs: [], created: Date.now() };
    data.playlists.push(pl);
    save();
    App.emit('playlists');
    return pl;
  }
  function renamePlaylist(id, name) {
    const pl = getPlaylist(id);
    if (!pl) return;
    pl.name = name;
    save();
    App.emit('playlists');
  }
  function deletePlaylist(id) {
    data.playlists = data.playlists.filter((p) => p.id !== id);
    save();
    App.emit('playlists');
  }
  // Returns false if the song was already in the playlist.
  function addToPlaylist(id, songId) {
    const pl = getPlaylist(id);
    if (!pl || pl.songs.includes(songId)) return false;
    pl.songs.push(songId);
    save();
    App.emit('playlists');
    return true;
  }
  function removeFromPlaylist(id, songId) {
    const pl = getPlaylist(id);
    if (!pl) return;
    pl.songs = pl.songs.filter((s) => s !== songId);
    save();
    App.emit('playlists');
  }
  // Move a song to where another song is now (used by drag-to-reorder). Uses
  // song ids, not positions: the playlist can hold songs that aren't on screen.
  function movePlaylistSong(id, songId, targetId) {
    const pl = getPlaylist(id);
    if (!pl) return;
    const from = pl.songs.indexOf(songId);
    const to = pl.songs.indexOf(targetId);
    if (from === -1 || to === -1 || from === to) return;
    pl.songs.splice(from, 1);
    pl.songs.splice(to, 0, songId);
    save();
    App.emit('playlists');
  }

  // ---- Queue / prefs / durations ----
  function saveQueue(queue) { data.queue = queue; save(); }
  function setPref(key, value) { data.prefs[key] = value; save(); }
  function setDuration(id, seconds) {
    if (!isFinite(seconds) || seconds <= 0) return;
    if (Math.round(data.durations[id]) === Math.round(seconds)) return;
    data.durations[id] = seconds;
    save();
  }

  // ---- Library cache (song list from last successful load) ----
  // Stored per repo, so switching repos (or demo mode) doesn't mix lists.
  function libraryCacheKey(s = getSettings()) {
    return s.demo ? 'demo' : `${s.owner}/${s.repo}@${s.branch}`;
  }
  function getCachedLibrary() {
    const saved = readJson(LIBRARY_KEY, null);
    return saved && saved.key === libraryCacheKey() ? saved : null;
  }
  function setCachedLibrary(songs, covers, info) {
    writeJson(LIBRARY_KEY, { key: libraryCacheKey(), savedAt: Date.now(), songs, covers, info });
  }

  // ---- Export / Import ------------------------------------------------------
  // Export builds a plain object that gets saved as a .json file.
  function exportData() {
    return {
      app: 'ibr-player',
      version: 1,
      exportedAt: new Date().toISOString(),
      liked: data.liked,
      playlists: data.playlists,
      recent: data.recent,
      queue: data.queue,
      prefs: data.prefs,
      durations: data.durations,
      plays: data.plays,
      stats: data.stats,
      seen: data.seen,
    };
  }

  // Import step 1: check the file looks right and tidy it up.
  // Throws an Error with a readable message if the file is wrong.
  function parseImport(obj) {
    if (!obj || obj.app !== 'ibr-player') {
      throw new Error("This doesn't look like an export from this player.");
    }
    const isStringArray = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');
    if (!isStringArray(obj.liked || [])) throw new Error('Liked songs list is broken.');
    if (!Array.isArray(obj.playlists || [])) throw new Error('Playlists are broken.');
    const playlists = (obj.playlists || [])
      .filter((p) => p && typeof p.name === 'string' && isStringArray(p.songs || []))
      .map((p) => ({ id: typeof p.id === 'string' ? p.id : App.util.uid('pl'), name: p.name, songs: p.songs || [], created: p.created || Date.now() }));
    const base = emptyData();
    return {
      ...base,
      liked: obj.liked || [],
      playlists,
      recent: isStringArray(obj.recent || []) ? obj.recent || [] : [],
      queue: obj.queue && typeof obj.queue === 'object' ? obj.queue : null,
      prefs: { ...base.prefs, ...(obj.prefs || {}) },
      durations: obj.durations && typeof obj.durations === 'object' ? obj.durations : {},
      plays: obj.plays && typeof obj.plays === 'object' ? obj.plays : {},
      stats: obj.stats && typeof obj.stats === 'object' ? obj.stats : {},
      seen: obj.seen && typeof obj.seen === 'object' ? obj.seen : {},
    };
  }

  // Import step 2: REPLACE the current data with the checked data.
  function importData(obj) {
    const others = data.others;
    data = { ...parseImport(obj), others };
    save();
    ['liked', 'playlists', 'recent'].forEach((e) => App.emit(e));
  }

  App.store = {
    get data() { return data; },
    getSettings, saveSettings, hasGithubSettings,
    isLiked, toggleLike, addRecent, addPlay, playCount, addListening, statsFor, statYears, markSeen,
    syncSnapshot, applySync, isApplyingSync: () => applyingSync, renameSongId, forgetSong,
    getPlaylist, createPlaylist, renamePlaylist, deletePlaylist,
    addToPlaylist, removeFromPlaylist, movePlaylistSong,
    saveQueue, setPref, setDuration,
    getCachedLibrary, setCachedLibrary,
    exportData, parseImport, importData,
  };
})();
