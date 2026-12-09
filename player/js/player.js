/* =========================================================================
   player.js — the playback engine. No drawing here, just logic.

   Two media elements exist in index.html:
     <audio id="audio">       plays audio files (mp3, m4a, wav…)
     <video id="np-video">    plays video files (mp4, webm…). It lives inside
                              the Now Playing screen so the picture shows there.
   Only one plays at a time; `el()` returns the one in use.

   HOW THE QUEUE WORKS
     context    the list you started playing from (All songs, a playlist,
                Liked Songs, search results…). Kept in its original order.
     order      the same songs in PLAY order. Equal to context when shuffle
                is off; a shuffled copy when shuffle is on.
     pos        where we are in `order`.
     userQueue  songs you added with "Add to queue". They play next, before
                the rest of the context continues.

   Repeat modes: 'off' (stop at the end), 'all' (loop the list), 'one' (loop
   the current song).
   ========================================================================= */
(function () {
  'use strict';
  const { $, toast, shuffled, clamp, placeholderDataUrl } = App.util;

  const audio = $('#audio');
  const video = $('#np-video');

  const prefs = App.store.data.prefs;
  const st = {
    context: { ids: [], name: '' },
    order: [],
    pos: -1,
    userQueue: [],
    currentId: null,
    fromUserQueue: false, // is the current song one you added with "Add to queue"?
    status: 'idle',       // 'idle' | 'loading' | 'playing' | 'paused' | 'error'
    loadProgress: 0,      // 0..1 while downloading the current song
    hasVideo: false,      // current file actually contains a picture
    srcReady: false,      // has the current song's file been put into the element?
    resumeAt: 0,          // where to start when resuming a restored queue
    shuffle: Boolean(prefs.shuffle),
    repeat: prefs.repeat || 'off',
  };

  let loadToken = 0;          // increases on every new song; stale loads check it and give up
  let abortCtrl = null;       // lets us cancel a download when you skip to another song
  let addedToRecent = false;

  const el = () => (App.library.get(st.currentId) || {}).isVideoFile ? video : audio;
  const currentSong = () => App.library.get(st.currentId) || null;

  // Volume is shared by both elements.
  function applyVolume() {
    for (const m of [audio, video]) {
      m.volume = clamp(prefs.volume, 0, 1);
      m.muted = Boolean(prefs.muted);
    }
  }
  applyVolume();

  function setStatus(status) {
    st.status = status;
    App.emit('state');
    updateMediaSessionState();
  }

  // ---- Saving the queue so it survives closing the app ----------------------
  function persist() {
    App.store.saveQueue({
      context: st.context,
      order: st.order,
      pos: st.pos,
      userQueue: st.userQueue,
      currentId: st.currentId,
      fromUserQueue: st.fromUserQueue,
      time: st.srcReady ? el().currentTime : st.resumeAt,
    });
  }

  // Bring back the last session's queue (paused, nothing downloaded yet).
  function restore() {
    const q = App.store.data.queue;
    if (!q || !q.currentId) return;
    st.context = q.context || { ids: [], name: '' };
    st.order = q.order || [];
    st.pos = typeof q.pos === 'number' ? q.pos : -1;
    st.userQueue = q.userQueue || [];
    st.currentId = q.currentId;
    st.fromUserQueue = Boolean(q.fromUserQueue);
    st.resumeAt = q.time || 0;
    st.srcReady = false;
    st.status = 'paused';
    App.emit('track');
    App.emit('queue');
    updateMediaSession();
  }

  // ---- Loading + playing one song ---------------------------------------------
  async function load(id, { autoplay = true, startAt = 0 } = {}) {
    const song = App.library.get(id);
    if (!song) {
      toast('That song is no longer in your library.', 'error');
      return;
    }
    const token = ++loadToken;
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();

    // Stop whatever was playing in BOTH elements.
    for (const m of [audio, video]) { m.pause(); m.removeAttribute('src'); m.load(); }

    st.currentId = id;
    st.hasVideo = false;
    st.srcReady = false;
    st.resumeAt = startAt;
    st.loadProgress = 0;
    addedToRecent = false;
    setStatus('loading');
    App.emit('track');
    App.emit('queue');
    updateMediaSession();
    persist();

    let url;
    try {
      url = await App.library.getSongUrl(song, {
        signal: abortCtrl.signal,
        onProgress: (p) => {
          if (token !== loadToken) return;
          st.loadProgress = p;
          App.emit('loadProgress');
        },
      });
    } catch (err) {
      if (err.name === 'AbortError' || token !== loadToken) return; // you skipped; ignore
      console.error(err);
      setStatus('error');
      toast(err.message || 'Could not load this song.', 'error', 7000);
      return;
    }
    if (token !== loadToken) return; // another song was chosen while downloading

    const m = el();
    m.src = url;
    st.srcReady = true;
    if (startAt > 0) {
      m.addEventListener('loadedmetadata', () => { m.currentTime = startAt; }, { once: true });
    }
    App.emit('downloads'); // the song is now cached, update icons
    if (autoplay) {
      try {
        await m.play();
      } catch (err) {
        if (token !== loadToken) return;
        // Browsers block sound until you've clicked something on the page.
        if (err.name === 'NotAllowedError') {
          setStatus('paused');
          toast('Tap ▶ to start playing');
        }
        else if (err.name !== 'AbortError') console.warn(err);
      }
    } else {
      setStatus('paused');
    }
  }

  // Start playing a list of songs (the "context"), beginning with startId.
  function playContext(ids, startId, name = '') {
    ids = ids.filter((id) => App.library.get(id));
    if (!ids.length) return;
    st.context = { ids: ids.slice(), name };
    if (!startId) startId = st.shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0];
    if (st.shuffle) {
      st.order = [startId, ...shuffled(ids.filter((id) => id !== startId))];
      st.pos = 0;
    } else {
      st.order = ids.slice();
      st.pos = ids.indexOf(startId);
    }
    st.fromUserQueue = false;
    load(startId);
  }

  // ---- Controls -----------------------------------------------------------------
  function play() {
    if (!st.currentId) {
      // Nothing chosen yet: play the whole library.
      const ids = App.library.songs.map((s) => s.id);
      if (ids.length) playContext(ids, null, 'All songs');
      return;
    }
    if (!st.srcReady) { load(st.currentId, { startAt: st.resumeAt }); return; }
    el().play().catch((err) => console.warn(err));
  }
  function pause() { el().pause(); }
  function togglePlay() {
    if (st.status === 'playing') pause();
    else if (st.status !== 'loading') play();
  }

  // Find the next song that still exists in the library, starting from index `from`.
  function findPlayable(from, step) {
    for (let i = from; i >= 0 && i < st.order.length; i += step) {
      if (App.library.get(st.order[i])) return i;
    }
    return -1;
  }

  // auto = true when called because the song ended by itself.
  function next(auto = false) {
    // "Add to queue" songs always go first.
    while (st.userQueue.length) {
      const id = st.userQueue.shift();
      if (App.library.get(id)) {
        st.fromUserQueue = true;
        load(id);
        return;
      }
    }
    let i = findPlayable(st.pos + 1, 1);
    if (i === -1) {
      // We reached the end of the list.
      if (st.repeat === 'all' && st.order.length) {
        if (st.shuffle) st.order = shuffled(st.order);
        i = findPlayable(0, 1);
      } else {
        // Repeat is off: go back to the first song, paused (like Spotify).
        i = findPlayable(0, 1);
        if (i === -1) return;
        st.pos = i;
        st.fromUserQueue = false;
        load(st.order[i], { autoplay: false });
        if (auto) toast('End of the queue');
        return;
      }
    }
    if (i === -1) return;
    st.pos = i;
    st.fromUserQueue = false;
    load(st.order[i]);
  }

  function prev() {
    // Like most players: if more than 3 seconds in, "previous" restarts the song.
    if (st.srcReady && el().currentTime > 3) { seek(0); return; }
    if (st.fromUserQueue && st.order[st.pos]) {
      st.fromUserQueue = false;
      load(st.order[st.pos]);
      return;
    }
    let i = findPlayable(st.pos - 1, -1);
    if (i === -1 && st.repeat === 'all') i = findPlayable(st.order.length - 1, -1);
    if (i === -1) { seek(0); return; }
    st.pos = i;
    load(st.order[i]);
  }

  function seek(seconds) {
    const m = el();
    if (!st.srcReady) { st.resumeAt = Math.max(0, seconds); App.emit('time'); return; }
    const d = duration();
    m.currentTime = clamp(seconds, 0, isFinite(d) ? d : seconds);
    App.emit('time');
  }
  const seekBy = (delta) => seek(currentTime() + delta);

  function setVolume(v) {
    prefs.volume = clamp(v, 0, 1);
    if (prefs.volume > 0) prefs.muted = false;
    App.store.setPref('volume', prefs.volume);
    App.store.setPref('muted', prefs.muted);
    applyVolume();
    App.emit('volume');
  }
  function toggleMute() {
    prefs.muted = !prefs.muted;
    App.store.setPref('muted', prefs.muted);
    applyVolume();
    App.emit('volume');
  }

  function toggleShuffle() {
    st.shuffle = !st.shuffle;
    App.store.setPref('shuffle', st.shuffle);
    const cur = st.fromUserQueue ? st.order[st.pos] : st.currentId;
    if (st.shuffle) {
      // Keep the current song first, shuffle everything else after it.
      const rest = st.context.ids.filter((id) => id !== cur);
      st.order = cur && st.context.ids.includes(cur) ? [cur, ...shuffled(rest)] : shuffled(rest);
      st.pos = cur && st.context.ids.includes(cur) ? 0 : -1;
    } else {
      st.order = st.context.ids.slice();
      st.pos = st.order.indexOf(cur);
    }
    App.emit('state');
    App.emit('queue');
    persist();
  }

  function cycleRepeat() {
    st.repeat = { off: 'all', all: 'one', one: 'off' }[st.repeat] || 'off';
    App.store.setPref('repeat', st.repeat);
    App.emit('state');
  }

  // ---- "Add to queue" -----------------------------------------------------------
  function addToQueue(id) {
    st.userQueue.push(id);
    App.emit('queue');
    persist();
    const s = App.library.get(id);
    toast(`Added "${s ? s.title : 'song'}" to queue`);
    // If nothing is loaded at all, start playing it right away.
    if (!st.currentId) next();
  }
  function removeFromUserQueue(index) {
    st.userQueue.splice(index, 1);
    App.emit('queue');
    persist();
  }
  function clearUserQueue() {
    st.userQueue = [];
    App.emit('queue');
    persist();
  }
  // Jump to a song in the queue panel. kind = 'user' or 'context'.
  function jumpTo(kind, index) {
    if (kind === 'user') {
      const [id] = st.userQueue.splice(index, 1);
      st.fromUserQueue = true;
      load(id);
    } else {
      st.pos = index;
      st.fromUserQueue = false;
      load(st.order[index]);
    }
  }
  // What's coming up, for the queue panel.
  function upcoming() {
    return {
      user: st.userQueue.slice(),
      context: st.order.map((id, i) => ({ id, index: i })).slice(st.pos + 1).filter((x) => App.library.get(x.id)),
      contextName: st.context.name,
    };
  }

  // ---- Time helpers ---------------------------------------------------------------
  function duration() {
    const m = el();
    if (st.srcReady && isFinite(m.duration) && m.duration > 0) return m.duration;
    return App.store.data.durations[st.currentId] || NaN;
  }
  const currentTime = () => (st.srcReady ? el().currentTime : st.resumeAt);

  // ---- Events from the <audio>/<video> elements --------------------------------------
  function wire(m) {
    // Ignore events from the element that isn't in use.
    const active = () => m === el() && st.srcReady;
    m.addEventListener('playing', () => {
      if (!active()) return;
      setStatus('playing');
      if (!addedToRecent) { addedToRecent = true; App.store.addRecent(st.currentId); }
    });
    m.addEventListener('pause', () => { if (active() && st.status !== 'loading') setStatus('paused'); });
    m.addEventListener('waiting', () => { if (active()) App.emit('state'); });
    m.addEventListener('timeupdate', () => { if (active()) { App.emit('time'); throttledPosition(); } });
    m.addEventListener('loadedmetadata', () => {
      if (!active()) return;
      // Recorded .webm files often don't say how long they are (duration = Infinity).
      // Jumping very far forward makes the browser work it out, then we jump back.
      if (m.duration === Infinity) {
        const back = m.currentTime;
        m.addEventListener('durationchange', function fix() {
          if (isFinite(m.duration)) {
            m.removeEventListener('durationchange', fix);
            m.currentTime = st.resumeAt || back || 0;
            App.store.setDuration(st.currentId, m.duration);
            App.emit('time');
          }
        });
        m.currentTime = 1e101;
      } else {
        App.store.setDuration(st.currentId, m.duration);
      }
      // Does this file have a picture? (An mp4 can be audio-only.)
      st.hasVideo = m === video && video.videoWidth > 0;
      App.emit('track');
      App.emit('time');
      updatePositionState();
    });
    m.addEventListener('ended', () => {
      if (!active()) return;
      if (st.repeat === 'one') { m.currentTime = 0; m.play(); return; }
      next(true);
    });
    m.addEventListener('error', () => {
      if (!active() || !m.getAttribute('src')) return;
      const s = currentSong();
      setStatus('error');
      toast(`Your browser can't play "${s ? s.name : 'this file'}". Try converting it to MP3 or a standard MP4 (H.264 + AAC).`, 'error', 8000);
    });
  }
  wire(audio);
  wire(video);

  // ---- iPhone/iPad fix: "unlock" audio on your first tap -------------------
  // Safari on iOS only lets a media element start playing if it was first
  // played during a tap. Our songs download first (that takes a moment), so
  // by the time we call play() the tap is "over" and Safari blocks it, which
  // looks like the song keeps pausing. Fix: on the first tap anywhere, we
  // play a tiny silent sound in both elements. After that, Safari trusts them.
  const unlocked = new WeakSet();
  const silentUrl = (() => {
    const samples = 400;
    const buf = new ArrayBuffer(44 + samples * 2);
    const v = new DataView(buf);
    const w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); w(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, samples * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  })();
  function unlock() {
    for (const m of [audio, video]) {
      // Only unlock an element that isn't busy with a real song.
      if (unlocked.has(m) || m.getAttribute('src')) continue;
      unlocked.add(m);
      const wasMuted = m.muted;
      m.muted = true;
      m.src = silentUrl;
      m.play().then(() => {
        if (m.src === silentUrl) { m.pause(); m.removeAttribute('src'); m.load(); }
        m.muted = wasMuted;
      }).catch((err) => {
        // AbortError just means a real song replaced the silent one straight
        // away, which is fine: the play() call during the tap is what counts.
        if (err.name === 'NotAllowedError') unlocked.delete(m);
        m.muted = wasMuted;
      });
    }
    if (unlocked.has(audio) && unlocked.has(video)) {
      for (const ev of ['touchend', 'click', 'keydown']) document.removeEventListener(ev, unlock, true);
    }
  }
  for (const ev of ['touchend', 'click', 'keydown']) document.addEventListener(ev, unlock, true);

  // Save where we are every few seconds, and when the page is closed.
  setInterval(() => { if (st.status === 'playing') persist(); }, 5000);
  window.addEventListener('pagehide', persist);

  // ---- Media Session: lock screen, notification and headphone buttons ----------------
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;

  async function updateMediaSession() {
    if (!ms) return;
    const song = currentSong();
    if (!song) { ms.metadata = null; return; }
    const id = song.id;
    const make = (src, type) => new MediaMetadata({
      title: song.title,
      artist: song.artist,
      album: st.context.name || 'ibr music',
      artwork: [{ src, sizes: '512x512', type }],
    });
    ms.metadata = make(placeholderDataUrl(song.title), 'image/png');
    // Swap in the real cover once it's loaded (if there is one).
    const cover = await App.library.getCoverUrl(song);
    if (cover && st.currentId === id) ms.metadata = make(cover, 'image/jpeg');
  }

  function updateMediaSessionState() {
    if (!ms) return;
    ms.playbackState = st.status === 'playing' ? 'playing' : st.currentId ? 'paused' : 'none';
  }

  function updatePositionState() {
    if (!ms || !ms.setPositionState) return;
    const d = duration();
    if (!isFinite(d) || d <= 0) return;
    try {
      ms.setPositionState({ duration: d, position: clamp(currentTime(), 0, d), playbackRate: el().playbackRate || 1 });
    } catch { /* some browsers are picky; not important */ }
  }
  let lastPos = 0;
  function throttledPosition() {
    const now = Date.now();
    if (now - lastPos > 1000) { lastPos = now; updatePositionState(); }
  }

  if (ms) {
    const handlers = {
      play: () => play(),
      pause: () => pause(),
      stop: () => pause(),
      previoustrack: () => prev(),
      nexttrack: () => next(),
      seekbackward: (d) => seekBy(-(d.seekOffset || 10)),
      seekforward: (d) => seekBy(d.seekOffset || 10),
      seekto: (d) => { seek(d.seekTime); updatePositionState(); },
    };
    for (const [action, fn] of Object.entries(handlers)) {
      try { ms.setActionHandler(action, fn); } catch { /* action not supported here */ }
    }
  }

  App.player = {
    get state() { return st; },
    get currentId() { return st.currentId; },
    currentSong, duration, currentTime,
    restore, playContext, play, pause, togglePlay, next, prev, seek, seekBy,
    setVolume, toggleMute, toggleShuffle, cycleRepeat,
    addToQueue, removeFromUserQueue, clearUserQueue, jumpTo, upcoming,
    get volume() { return prefs.volume; },
    get muted() { return prefs.muted; },
  };
})();
