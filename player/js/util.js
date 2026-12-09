/* =========================================================================
   util.js — small helper functions used everywhere in the app.

   How the JavaScript is organised (each file adds things to one shared
   object called `App`, so the files can talk to each other):

     util.js     helpers: icons, formatting, toasts, pop-up dialogs
     store.js    saving/loading data in localStorage (likes, playlists...)
     github.js   talking to the GitHub REST API
     demo.js     makes test tones for demo mode (no token needed)
     library.js  builds the song list, downloads songs + covers, caching
     player.js   the actual playback: queue, shuffle, repeat, media keys
     ui.js       draws every screen and handles clicks
     app.js      starts everything up, page routing, keyboard shortcuts

   The files are loaded in that order by index.html.
   ========================================================================= */

// One global object that every file hangs its code on.
window.App = window.App || {};

(function () {
  'use strict';

  // ---- Tiny DOM shortcuts ------------------------------------------------
  // $('...') finds the first matching element, $$('...') finds all of them.
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // Turn text into something safe to put inside HTML. Without this, a song
  // called "<b>Hi</b>" would actually turn bold (or worse, run code).
  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 125.4 seconds -> "2:05". Unknown/broken values become "–:––".
  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '–:––';
    const s = Math.floor(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  // 5242880 bytes -> "5.0 MB"
  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  // "Artist - Song Title.mp3" -> { artist: "Artist", title: "Song Title", base: "Artist - Song Title", ext: "mp3" }
  // If there's no " - " in the name, the whole name is the title.
  function parseSongName(filename) {
    const dot = filename.lastIndexOf('.');
    const base = dot > 0 ? filename.slice(0, dot) : filename;
    const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
    const split = base.indexOf(' - ');
    if (split === -1) {
      return { base, ext, artist: 'Unknown Artist', title: base.trim() || filename };
    }
    return {
      base,
      ext,
      artist: base.slice(0, split).trim() || 'Unknown Artist',
      title: base.slice(split + 3).trim() || base,
    };
  }

  // Turns any text into a number. The same text always gives the same
  // number, which is how each song gets its own (but stable) gradient colour.
  function hashString(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Two colours for a song's placeholder cover, picked from its name.
  function gradientColors(text) {
    const h = hashString(text);
    const hue1 = h % 360;
    const hue2 = (hue1 + 40 + ((h >> 9) % 80)) % 360;
    return [`hsl(${hue1} 65% 45%)`, `hsl(${hue2} 70% 25%)`];
  }

  // First "real" letter or number of a title (skips quotes, brackets, emoji…)
  function firstLetter(text) {
    const match = String(text).match(/[\p{L}\p{N}]/u);
    return match ? match[0].toUpperCase() : '♪';
  }

  // Draws the gradient placeholder into an image (a "data URL"). Used for the
  // phone lock screen, which needs a real picture rather than CSS.
  function placeholderDataUrl(text, size = 512) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const [c1, c2] = gradientColors(text);
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `bold ${size * 0.45}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(firstLetter(text), size / 2, size / 2 + size * 0.03);
    return canvas.toDataURL('image/png');
  }

  // Random-ish id for new playlists, e.g. "pl_k3j9x2a1".
  function uid(prefix = 'id') {
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  }

  // Fisher–Yates shuffle: the standard fair way to shuffle a list.
  // Returns a NEW array; the original is left alone.
  function shuffled(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Keep a number between a minimum and a maximum.
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  // ---- Icons ---------------------------------------------------------------
  // Every icon is an SVG path (the outline shape). icon('play') returns the
  // HTML for that icon so we don't need any image files or icon fonts.
  const ICONS = {
    home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
    search: 'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
    library: 'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 5h-3v5.5a2.5 2.5 0 1 1-2.5-2.5c.57 0 1.08.19 1.5.51V5h4v2zM4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6z',
    settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z',
    play: 'M8 5v14l11-7z',
    pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
    next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z',
    prev: 'M6 6h2v12H6zm3.5 6l8.5 6V6z',
    shuffle: 'M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    repeatOne: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z',
    heart: 'M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z',
    heartFilled: 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
    volume: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z',
    volumeOff: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z',
    queue: 'M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z',
    addToQueue: 'M4 10h12v2H4zm0-4h12v2H4zm0 8h8v2H4zm10 0v6l5-3z',
    download: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm1-8V8h-2v4H8l4 4 4-4h-3z',
    downloaded: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14l-4-4h3V8h2v4h3l-4 4z',
    more: 'M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    drag: 'M20 9H4v2h16V9zM4 15h16v-2H4v2z',
    refresh: 'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
    down: 'M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z',
    up: 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z',
    trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
    edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
    note: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z',
    playlistAdd: 'M14 10H2v2h12v-2zm0-4H2v2h12V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM2 16h8v-2H2v2z',
    image: 'M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z',
    moon: 'M12.1 3a9 9 0 1 0 8.9 10.6A7 7 0 0 1 12.1 3z',
    person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z',
  };

  function icon(name, extraClass = '') {
    return `<svg class="icon ${extraClass}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;
  }

  // ---- Toasts: the little messages that pop up at the bottom ---------------
  function toast(message, type = 'info', ms = 3500) {
    const box = $('#toasts');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    box.appendChild(el);
    // Small delay so the CSS "slide in" animation can run.
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 300);
    }, ms);
  }

  // ---- Pop-up dialogs ------------------------------------------------------
  // The browser's built-in prompt()/confirm() look ugly and block the page,
  // so we make our own. They return a Promise, which means you can write:
  //   const name = await App.util.promptDialog('Playlist name');
  function openModal(innerHtml) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">${innerHtml}</div></div>`;
    const backdrop = root.firstElementChild;
    return { root, backdrop, modal: backdrop.firstElementChild, close: () => { root.innerHTML = ''; } };
  }

  function promptDialog(title, defaultValue = '', okLabel = 'Save') {
    return new Promise((resolve) => {
      const m = openModal(`
        <h2>${escapeHtml(title)}</h2>
        <form class="modal-form">
          <input type="text" class="input" maxlength="100" value="${escapeHtml(defaultValue)}" required>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-act="cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">${escapeHtml(okLabel)}</button>
          </div>
        </form>`);
      const input = $('input', m.modal);
      input.focus();
      input.select();
      const finish = (value) => { m.close(); resolve(value); };
      $('form', m.modal).addEventListener('submit', (e) => {
        e.preventDefault();
        const value = input.value.trim();
        if (value) finish(value);
      });
      $('[data-act="cancel"]', m.modal).addEventListener('click', () => finish(null));
      m.backdrop.addEventListener('mousedown', (e) => { if (e.target === m.backdrop) finish(null); });
      m.modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') finish(null); });
    });
  }

  function confirmDialog(title, message, okLabel = 'OK', danger = false) {
    return new Promise((resolve) => {
      const m = openModal(`
        <h2>${escapeHtml(title)}</h2>
        <p class="modal-text">${escapeHtml(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-act="cancel">Cancel</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${escapeHtml(okLabel)}</button>
        </div>`);
      const finish = (value) => { m.close(); resolve(value); };
      $('[data-act="ok"]', m.modal).addEventListener('click', () => finish(true));
      $('[data-act="cancel"]', m.modal).addEventListener('click', () => finish(false));
      m.backdrop.addEventListener('mousedown', (e) => { if (e.target === m.backdrop) finish(false); });
      m.modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') finish(false); });
      $('[data-act="ok"]', m.modal).focus();
    });
  }

  App.util = {
    $, $$, escapeHtml, formatTime, formatBytes, parseSongName, hashString,
    gradientColors, firstLetter, placeholderDataUrl, uid, shuffled, clamp,
    icon, toast, openModal, promptDialog, confirmDialog,
  };
})();
