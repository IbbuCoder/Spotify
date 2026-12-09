/* =========================================================================
   player.js — the playback engine. No drawing here, just logic.

   Two media elements exist in index.html:
     <audio id="audio">       ALL sound comes from here, for every song,
                              MP4s included. iPhones keep an <audio> element
                              playing when the screen is locked, so music
                              continues in your pocket, on the lock screen and
                              in the Dynamic Island.
     <video id="np-video">    only the PICTURE of MP4 music videos. It's muted
                              and follows the audio's position, and it only
                              runs while the Now Playing screen is open.
                              (iPhones pause videos when you lock the screen;
                              that's fine, because the sound isn't in there.)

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

   PLAYING WHILE LOCKED: when a song is playing, the NEXT song is downloaded
   in the background ("prefetch"). When the song ends, the next one is
   already in memory and starts instantly, even with the screen off, when
   the phone wouldn't let us download.
   ========================================================================= */
(function () {
  'use strict';
  const { $, toast, shuffled, clamp } = App.util;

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
    hasVideo: false,      // true = the MP4 has a picture, false = no picture, null = don't know yet
    srcReady: false,      // has the current song's file been put into the element?
    resumeAt: 0,          // where to start when resuming a restored queue
    shuffle: Boolean(prefs.shuffle),
    repeat: prefs.repeat || 'off',
  };

  let loadToken = 0;          // increases on every new song; stale loads check it and give up
  let abortCtrl = null;       // lets us cancel a download when you skip to another song
  let addedToRecent = false;

  const el = () => audio; // every song's sound plays in <audio>
  const currentSong = () => App.library.get(st.currentId) || null;

  // Volume only matters for <audio>; the video is always muted.
  // (Note: iPhones ignore volume set by websites; use the phone's buttons.)
  function applyVolume() {
    audio.volume = clamp(prefs.volume, 0, 1);
    audio.muted = Boolean(prefs.muted);
    video.muted = true;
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

    // Stop the old song. We only pause <audio> (instead of emptying it) so an
    // iPhone keeps its "audio is playing" session alive between songs while
    // locked. The video picture is cleared completely.
    audio.pause();
    video.pause();
    video.removeAttribute('src');
    video.load();

    st.currentId = id;
    st.hasVideo = song.isVideoFile ? null : false;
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

    const m = audio;
    m.src = url;
    st.srcReady = true;
    if (startAt > 0) {
      m.addEventListener('loadedmetadata', () => { if (isFinite(startAt)) m.currentTime = startAt; }, { once: true });
    }
    // Music videos: give the same file to the (muted) video element for the picture.
    if (song.isVideoFile) {
      video.src = url;
      video.muted = true;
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
    // Ignore nonsense like NaN/Infinity (e.g. a .webm whose length isn't known yet).
    if (!isFinite(seconds)) return;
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

  // ---- Prefetch: get the next song ready while this one plays -------------------
  // Which song will play after this one? (Same rules as next().)
  function nextId() {
    const queued = st.userQueue.find((id) => App.library.get(id));
    if (queued) return queued;
    let i = findPlayable(st.pos + 1, 1);
    if (i === -1 && st.repeat === 'all' && !st.shuffle) i = findPlayable(0, 1);
    return i === -1 ? null : st.order[i];
  }
  let prefetchTimer = null;
  function schedulePrefetch() {
    clearTimeout(prefetchTimer);
    // Wait a few seconds so the prefetch doesn't slow down the song you just started.
    prefetchTimer = setTimeout(() => {
      const id = nextId();
      const song = id && App.library.get(id);
      if (song && id !== st.currentId) {
        App.library.getSongUrl(song).then(() => App.emit('downloads')).catch((err) => console.warn('Prefetch failed', err));
      }
    }, 4000);
  }

  // ---- Music video picture ------------------------------------------------------------
  // The picture only runs while you can see it: Now Playing is open and the
  // app is on screen. It follows the audio, and catches up if it drifts.
  function videoVisible() {
    return document.body.classList.contains('np-open') && !document.hidden;
  }
  function syncVideo() {
    if (!video.getAttribute('src')) return;
    if (!videoVisible() || st.hasVideo === false) {
      if (!video.paused) video.pause();
      return;
    }
    if (isFinite(audio.currentTime) && Math.abs(video.currentTime - audio.currentTime) > 0.35) video.currentTime = audio.currentTime;
    if (!audio.paused && video.paused) video.play().catch(() => {});
    else if (audio.paused && !video.paused) video.pause();
    // iPhones only load a video once it's played, so if we don't know yet
    // whether this MP4 has a picture, nudge it to load.
    if (st.hasVideo === null && audio.paused) video.play().then(() => video.pause()).catch(() => {});
  }
  video.addEventListener('loadedmetadata', () => {
    st.hasVideo = video.videoWidth > 0;
    App.emit('track');
    syncVideo();
  });
  video.addEventListener('error', () => { if (video.getAttribute('src')) { st.hasVideo = false; App.emit('track'); } });
  document.addEventListener('visibilitychange', syncVideo);

  // ---- Time helpers ---------------------------------------------------------------
  function duration() {
    const m = el();
    if (st.srcReady && isFinite(m.duration) && m.duration > 0) return m.duration;
    return App.store.data.durations[st.currentId] || NaN;
  }
  const currentTime = () => (st.srcReady ? el().currentTime : st.resumeAt);

  // ---- Events from the <audio> element ------------------------------------------------
  function wire(m) {
    // Ignore events while no song file is loaded (e.g. the silent "unlock" sound).
    const active = () => st.srcReady;
    m.addEventListener('playing', () => {
      if (!active()) return;
      setStatus('playing');
      if (!addedToRecent) { addedToRecent = true; App.store.addRecent(st.currentId); App.store.addPlay(st.currentId); schedulePrefetch(); }
      syncVideo();
      updatePositionState();
    });
    m.addEventListener('pause', () => { if (active() && st.status !== 'loading') { setStatus('paused'); syncVideo(); } });
    m.addEventListener('seeked', () => { if (active()) { syncVideo(); updatePositionState(); } });
    m.addEventListener('waiting', () => { if (active()) App.emit('state'); });
    m.addEventListener('timeupdate', () => { if (active()) { App.emit('time'); throttledPosition(); syncVideo(); checkSleep(); } });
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
      App.emit('track');
      App.emit('time');
      updatePositionState();
    });
    m.addEventListener('ended', () => {
      if (!active()) return;
      // Sleep timer set to "end of this song": stop here.
      if (sleep.endOfSong) { sleep.endOfSong = false; App.emit('sleep'); setStatus('paused'); toast('Sleep timer: music stopped. Good night 🌙'); return; }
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

  // ---- iPhone/iPad fix: "unlock" audio on your first tap -------------------
  // Safari on iOS only lets a media element start playing if it was first
  // played during a tap. Our songs download first (that takes a moment), so
  // by the time we call play() the tap is "over" and Safari blocks it, which
  // looks like the song keeps pausing. Fix: on the first tap anywhere, we
  // play a tiny silent sound in <audio>. After that, Safari trusts it.
  // (The video is muted, and muted videos are always allowed to play.)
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
    for (const m of [audio]) {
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
    if (unlocked.has(audio)) {
      for (const ev of ['touchend', 'click', 'keydown']) document.removeEventListener(ev, unlock, true);
    }
  }
  for (const ev of ['touchend', 'click', 'keydown']) document.addEventListener(ev, unlock, true);

  // Save where we are every few seconds, and when the page is closed.
  setInterval(() => { if (st.status === 'playing') persist(); }, 5000);
  window.addEventListener('pagehide', persist);

  // ---- Media Session: lock screen, notification and headphone buttons ----------------
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;

  // What the lock screen, Dynamic Island, Control Center, car and headphones
  // show: title, artist and picture.
  async function updateMediaSession() {
    if (!ms) return;
    const song = currentSong();
    if (!song) { ms.metadata = null; return; }
    const id = song.id;
    const make = (art) => new MediaMetadata({
      title: song.title,
      artist: song.artist,
      album: st.context.name || 'Spotify',
      artwork: [{ src: art.src, sizes: art.sizes || '512x512', type: art.type }],
    });
    // Show the app logo straight away, then the song's picture once it's ready.
    ms.metadata = make(App.library.fallbackArtwork());
    const art = await App.library.artworkFor(song);
    if (art && st.currentId === id) ms.metadata = make(art);
  }
  // A song's picture can turn up later (e.g. cover art found inside the MP3).
  App.on('cover', (id) => { if (id === st.currentId) updateMediaSession(); });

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
      // No "seek backward/forward 10 s" handlers on purpose: if they exist,
      // iPhones show ±10 s buttons on the lock screen INSTEAD of ⏮ ⏭.
      seekto: (d) => { seek(d.seekTime); updatePositionState(); },
    };
    for (const [action, fn] of Object.entries(handlers)) {
      try { ms.setActionHandler(action, fn); } catch { /* action not supported here */ }
    }
  }

  // ---- Sleep timer -----------------------------------------------------------
  // Stops the music after some minutes, or when the current song ends.
  // Checked on every "timeupdate" (fires a few times a second while playing),
  // which keeps working on a locked iPhone where normal timers get paused.
  const sleep = { until: 0, endOfSong: false };
  function setSleepTimer(minutes) {
    sleep.until = 0;
    sleep.endOfSong = false;
    if (minutes === 'end') sleep.endOfSong = true;
    else if (minutes > 0) sleep.until = Date.now() + minutes * 60 * 1000;
    App.emit('sleep');
  }
  function checkSleep() {
    if (sleep.until && Date.now() >= sleep.until) {
      sleep.until = 0;
      pause();
      App.emit('sleep');
      toast('Sleep timer: music stopped. Good night 🌙');
    }
  }
  // What the sleep button shows: null (off), 'end', or minutes left (rounded up).
  function sleepStatus() {
    if (sleep.endOfSong) return 'end';
    if (sleep.until) return Math.max(1, Math.ceil((sleep.until - Date.now()) / 60000));
    return null;
  }

  // ---- A song was renamed on GitHub: update the lists we're playing from ----
  function renameId(oldId, newId) {
    const swap = (list) => list.map((x) => (x === oldId ? newId : x));
    st.context.ids = swap(st.context.ids);
    st.order = swap(st.order);
    st.userQueue = swap(st.userQueue);
    if (st.currentId === oldId) st.currentId = newId;
    App.emit('queue');
    App.emit('track');
  }

  App.player = {
    get state() { return st; },
    get currentId() { return st.currentId; },
    currentSong, duration, currentTime, syncVideo,
    restore, playContext, play, pause, togglePlay, next, prev, seek, seekBy,
    setVolume, toggleMute, toggleShuffle, cycleRepeat,
    addToQueue, removeFromUserQueue, clearUserQueue, jumpTo, upcoming,
    setSleepTimer, sleepStatus, renameId,
    get volume() { return prefs.volume; },
    get muted() { return prefs.muted; },
  };
})();
