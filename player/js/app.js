/* =========================================================================
   app.js — starts the app. Runs last, after every other file has loaded.
   ========================================================================= */
(function () {
  'use strict';

  // ---- Keyboard shortcuts ------------------------------------------------
  //   Space       play / pause
  //   ← / →       seek back / forward 5 s (Shift = 15 s)
  //   ↑ / ↓       volume up / down
  // Ignored while you're typing in a text box, so you can still type spaces.
  function isTypingTarget(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName === 'INPUT') return !['range', 'checkbox', 'radio', 'button', 'submit'].includes(el.type);
    return false;
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;   // leave browser shortcuts alone
    if (isTypingTarget(e.target) || App.ui.isTyping()) return;
    const onRange = e.target.type === 'range';
    switch (e.key) {
      case ' ':
      case 'Spacebar':
        // preventDefault stops the page from scrolling, and stops a focused
        // button from ALSO being "clicked" by the space bar.
        e.preventDefault();
        if (!e.repeat) App.player.togglePlay();
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (onRange) return; // a focused slider uses arrows itself
        e.preventDefault();
        App.player.seekBy((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 15 : 5));
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        if (onRange) return;
        e.preventDefault(); // otherwise the page scrolls
        App.player.setVolume((App.player.muted ? 0 : App.player.volume) + (e.key === 'ArrowUp' ? 0.05 : -0.05));
        break;
    }
  });
  // Buttons "click" when Space is RELEASED; block that so Space only toggles once.
  document.addEventListener('keyup', (e) => {
    if (e.key === ' ' && !isTypingTarget(e.target) && !App.ui.isTyping()) e.preventDefault();
  });

  // ---- Page routing -------------------------------------------------------
  window.addEventListener('hashchange', () => {
    App.ui.closeNowPlaying();
    App.ui.render();
  });

  // ---- Start up -----------------------------------------------------------
  function start() {
    const settings = App.store.getSettings();
    const connected = settings.demo || App.store.hasGithubSettings(settings);

    // First launch (nothing set up): go straight to Settings.
    if (!connected) location.hash = '#/settings';
    else if (!location.hash) location.hash = '#/home';

    App.ui.init();
    // Show last time's song list instantly, then ask GitHub for the latest.
    App.library.loadFromCache();
    App.player.restore();
    App.ui.render();
    if (connected) {
      App.library.loadLibrary().then(() => App.library.refreshCacheStatus());
      App.sync.sync(); // does nothing unless you turned it on in Settings
    }
  }
  start();

  // ---- Service worker: lets the app itself open without internet ---------
  // (Your downloaded songs are stored separately by library.js.)
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed', err));
    });
  }

  // Tell the user when the internet comes and goes.
  window.addEventListener('offline', () => App.util.toast("You're offline. Downloaded songs still play.", 'info', 5000));
  window.addEventListener('online', () => {
    App.util.toast('Back online', 'success');
    if (App.library.state.status === 'error') App.library.loadLibrary();
  });

  // Handy for debugging in the browser console: type App and press Enter.
  console.log('%cSpotify%c ready. Type "App" in this console to poke around.', 'color:#1ed760;font-weight:bold', '');
})();
