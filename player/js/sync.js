/* =========================================================================
   sync.js — keeps liked songs, playlists and play counts the same on all
   your devices. It's OFF until you turn it on in Settings.

   Where it's saved: one small file, sync.json, on a separate branch of your
   repo called "player-sync". (A separate branch, so your songs folder stays
   tidy and the website isn't rebuilt every time you like a song.)

   How two devices are combined: this device remembers what the file looked
   like last time ("base"). Comparing that with now shows what YOU changed
   here since then. Those changes are applied on top of whatever the other
   devices saved, so nobody's changes get lost.

   Play counts: each device keeps its own numbers in the file, and the app
   adds them all up.
   ========================================================================= */
(function () {
  'use strict';
  const store = App.store;
  const BRANCH = 'player-sync';
  const FILE = 'sync.json';
  const KEY = 'ibr.sync'; // { on, device, base, last }

  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const write = (part) => { try { localStorage.setItem(KEY, JSON.stringify({ ...read(), ...part })); } catch (err) { console.warn(err); } };

  const state = { status: 'idle', error: '' }; // 'idle' | 'syncing' | 'error'
  const isOn = () => Boolean(read().on);
  const ready = () => { const s = store.getSettings(); return isOn() && s.token && !s.demo && store.hasGithubSettings(s); };

  // Combine a list: keep what's in the file, minus what you removed here,
  // plus what you added here. If only the order changed here, use our order.
  function mergeList(base, mine, theirs) {
    if (JSON.stringify(mine) === JSON.stringify(base)) return theirs;
    if (JSON.stringify(theirs) === JSON.stringify(base)) return mine;
    const removed = new Set(base.filter((x) => !mine.includes(x)));
    const removedThere = new Set(base.filter((x) => !theirs.includes(x)));
    return [...new Set([...mine, ...theirs])].filter((x) => !removed.has(x) && !removedThere.has(x));
  }

  function merge(base, file, mine, device) {
    base = { liked: [], playlists: [], ...base };
    file = { liked: [], playlists: [], devices: {}, ...file };
    const find = (list, id) => list.find((p) => p.id === id);
    const ids = [...new Set([...file.playlists, ...mine.playlists].map((p) => p.id))];
    const playlists = [];
    for (const id of ids) {
      const b = find(base.playlists, id);
      const m = find(mine.playlists, id);
      const f = find(file.playlists, id);
      if (b && (!m || !f)) continue;              // deleted on one of the devices
      if (!m || !f) { playlists.push(m || f); continue; } // new on one of them
      const old = b || { name: f.name, songs: [] };
      playlists.push({ ...f, name: m.name !== old.name ? m.name : f.name, songs: mergeList(old.songs, m.songs, f.songs) });
    }
    return {
      app: 'ibr-player-sync',
      liked: mergeList(base.liked, mine.liked, file.liked),
      playlists,
      devices: { ...file.devices, [device]: { plays: mine.plays, stats: mine.stats } },
    };
  }

  let running = null;
  let again = false;
  function sync() {
    if (!ready()) return Promise.resolve(false);
    if (running) { again = true; return running; }
    running = run().finally(() => {
      running = null;
      if (again) { again = false; schedule(3000); }
    });
    return running;
  }

  async function run() {
    state.status = 'syncing';
    App.emit('sync');
    clearTimeout(timer);
    const settings = { ...store.getSettings(), branch: BRANCH };
    let device = read().device;
    if (!device) { device = App.util.uid('dev'); write({ device }); }
    try {
      for (let attempt = 0; ; attempt++) {
        const file = await App.github.readJson(settings, FILE);
        const mine = store.syncSnapshot();
        const result = merge(read().base, file && file.data, mine, device);
        try {
          if (!file) await App.github.createDataBranch(settings, BRANCH, FILE, result);
          else if (JSON.stringify(result) !== JSON.stringify(file.data)) await App.github.writeJson(settings, FILE, result, file.sha, 'Sync');
        } catch (err) {
          // Another device saved at the same moment: read again and combine again.
          if (err.kind === 'conflict' && attempt < 3) continue;
          throw err;
        }
        // You may have liked something while this was saving. If so, keep that
        // change by combining once more with what is on this device right now.
        const now = store.syncSnapshot();
        const { [device]: _own, ...others } = result.devices;
        const base = { liked: result.liked, playlists: result.playlists };
        const changed = JSON.stringify([now.liked, now.playlists]) !== JSON.stringify([mine.liked, mine.playlists]);
        const local = changed ? merge({ liked: mine.liked, playlists: mine.playlists }, result, now, device) : result;
        store.applySync({ liked: local.liked, playlists: local.playlists, others });
        write({ base, last: Date.now() });
        if (changed) again = true;
        break;
      }
      state.status = 'idle';
      state.error = '';
      return true;
    } catch (err) {
      console.warn('Sync failed', err);
      state.status = 'error';
      state.error = err.message;
      return false;
    } finally {
      App.emit('sync');
    }
  }

  // Wait a moment after a change, so ten quick likes become one save.
  let timer = null;
  let due = 0;
  function schedule(ms) {
    if (!ready()) return;
    const at = Date.now() + ms;
    if (timer && due <= at) return; // something sooner is already planned
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { timer = null; sync(); }, ms);
  }
  App.on('liked', () => { if (!applying()) schedule(8000); });
  App.on('playlists', () => { if (!applying()) schedule(8000); });
  App.on('played', () => schedule(180000));
  const applying = () => store.isApplyingSync();

  document.addEventListener('visibilitychange', () => {
    if (!ready()) return;
    if (document.hidden) { if (timer) sync(); }                        // save before you leave
    else if (Date.now() - (read().last || 0) > 60000) sync();          // get changes from other devices
  });

  function setOn(on) {
    write({ on });
    if (!on) { clearTimeout(timer); timer = null; state.status = 'idle'; state.error = ''; App.emit('sync'); return Promise.resolve(false); }
    return sync();
  }

  App.sync = { state, isOn, setOn, sync, merge, get last() { return read().last || 0; } };
})();
