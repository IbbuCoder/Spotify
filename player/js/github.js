/* =========================================================================
   github.js — every conversation with GitHub happens in this file.

   We use the GitHub REST API (https://docs.github.com/rest) directly from the
   browser with fetch(). Two kinds of calls:

   1. LIST a folder:
        GET https://api.github.com/repos/{owner}/{repo}/contents/music?ref={branch}
      GitHub answers with a list of files: name, size, sha (a fingerprint
      that changes whenever the file's content changes), etc.

   2. DOWNLOAD a file:
        same URL but for one file, with the header
        Accept: application/vnd.github.raw
      That header tells GitHub "send me the raw bytes of the file", not a
      JSON description of it. Works for private repos because we also send
      the token, and works for files up to 100 MB.

   The token goes in the "Authorization: Bearer …" header. It is only ever
   sent to api.github.com.
   ========================================================================= */
(function () {
  'use strict';

  const API = 'https://api.github.com';
  const MAX_FILE_BYTES = 100 * 1024 * 1024; // GitHub's hard limit per file

  // A custom error type so the UI can show a friendly message AND know what
  // kind of problem it was (bad token, not found, rate limit…).
  class GitHubError extends Error {
    constructor(kind, message, extra = {}) {
      super(message);
      this.name = 'GitHubError';
      this.kind = kind; // 'auth' | 'notFound' | 'noMusicFolder' | 'rateLimit' | 'forbidden' | 'tooBig' | 'lfs' | 'network' | 'other'
      Object.assign(this, extra);
    }
  }

  // Each part of a path is encoded so spaces, #, ? etc. in filenames are safe in a URL.
  // "music/AC/DC - T.N.T.mp3" stays split on "/" but "AC DC" -> "AC%20DC".
  const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

  function headers(token, accept = 'application/vnd.github+json') {
    return {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  // Turn a failed HTTP response into a GitHubError with a human message.
  async function errorFromResponse(res, what) {
    let body = {};
    try { body = await res.clone().json(); } catch { /* not JSON, that's fine */ }
    const msg = (body && body.message) || '';
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;

    if (res.status === 401) {
      return new GitHubError('auth',
        'GitHub rejected the token (401). It may be mistyped, expired, or deleted. Create a new one and paste it in Settings.');
    }
    // Rate limit: GitHub uses 403 or 429, with x-ratelimit-remaining: 0.
    if (res.status === 429 || (res.status === 403 && (remaining === '0' || /rate limit/i.test(msg)))) {
      const when = reset ? new Date(reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'in a while';
      return new GitHubError('rateLimit',
        `GitHub rate limit reached. You can try again at ${when}. (Songs you already played or downloaded still work.)`, { resetAt: reset });
    }
    if (res.status === 403 && /too large|too_large/i.test(msg)) {
      return new GitHubError('tooBig', `${what} is too big for the GitHub API to send (limit is 100 MB).`);
    }
    if (res.status === 403) {
      return new GitHubError('forbidden',
        `GitHub said "forbidden" (403). The token probably doesn't have "Contents: Read" access to this repo. ${msg}`.trim());
    }
    if (res.status === 404) {
      return new GitHubError('notFound', `${what} was not found (404).`);
    }
    return new GitHubError('other', `GitHub error ${res.status} while loading ${what}. ${msg}`.trim());
  }

  // fetch() wrapper: a network failure (offline, DNS, blocked) becomes a
  // GitHubError of kind 'network' instead of a confusing "TypeError".
  async function safeFetch(url, options) {
    try {
      return await fetch(url, options);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new GitHubError('network',
        navigator.onLine === false
          ? "You're offline. Only songs you downloaded for offline will play."
          : "Couldn't reach GitHub. Check your internet connection.");
    }
  }

  // List the files inside a folder of the repo. Returns an array of
  // { name, path, size, sha } for files only (sub-folders are skipped).
  async function listFolder(settings, folder) {
    const { owner, repo, branch, token } = settings;
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(folder)}?ref=${encodeURIComponent(branch)}`;
    const res = await safeFetch(url, { headers: headers(token), cache: 'no-store' });
    if (!res.ok) {
      const err = await errorFromResponse(res, `The "${folder}" folder`);
      if (err.kind === 'notFound') {
        // A 404 could mean three different things. Ask GitHub about the repo
        // itself to work out which one, so the message can be precise.
        throw await explainNotFound(settings, folder);
      }
      throw err;
    }
    const json = await res.json();
    if (!Array.isArray(json)) {
      throw new GitHubError('other', `"${folder}" in your repo is a file, not a folder.`);
    }
    return json
      .filter((item) => item.type === 'file')
      .map((item) => ({ name: item.name, path: item.path, size: item.size, sha: item.sha }));
  }

  async function explainNotFound(settings, folder) {
    const { owner, repo, branch, token } = settings;
    const repoUrl = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const res = await safeFetch(repoUrl, { headers: headers(token), cache: 'no-store' });
    if (res.status === 404) {
      return new GitHubError('notFound',
        `Repo "${owner}/${repo}" not found. Check the username and repo name, and make sure the token was given access to this repo (private repos look "not found" to tokens without access).`);
    }
    if (!res.ok) return errorFromResponse(res, `Repo "${owner}/${repo}"`);
    // The repo exists, so it's the branch or the folder.
    const branchRes = await safeFetch(`${repoUrl}/branches/${encodeURIComponent(branch)}`, { headers: headers(token), cache: 'no-store' });
    if (branchRes.status === 404) {
      const info = await res.json().catch(() => ({}));
      const hint = info.default_branch ? ` The repo's main branch is called "${info.default_branch}".` : '';
      return new GitHubError('notFound', `Branch "${branch}" doesn't exist in ${owner}/${repo}.${hint}`);
    }
    return new GitHubError('noMusicFolder', `There's no "${folder}/" folder in ${owner}/${repo} yet.`, { folder });
  }

  // Quick check used by the Settings "Save & connect" button.
  async function testConnection(settings) {
    const files = await listFolder(settings, 'music');
    return files;
  }

  // Download one file's raw bytes. `onProgress(fraction)` is called as bytes
  // arrive (0 → 1) so the UI can show a percentage. `knownSize` comes from
  // the folder listing, used when GitHub doesn't tell us the length.
  async function downloadFile(settings, path, { signal, onProgress, knownSize } = {}) {
    if (knownSize > MAX_FILE_BYTES) {
      throw new GitHubError('tooBig', `"${path.split('/').pop()}" is ${App.util.formatBytes(knownSize)}. GitHub can't send files over 100 MB. Make it smaller (see the ibr-music README).`);
    }
    const { owner, repo, branch, token } = settings;
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`;
    const res = await safeFetch(url, { headers: headers(token, 'application/vnd.github.raw'), signal, cache: 'no-store' });
    if (!res.ok) throw await errorFromResponse(res, `"${path.split('/').pop()}"`);

    const type = res.headers.get('content-type') || '';
    const total = Number(res.headers.get('content-length')) || knownSize || 0;

    // Read the download in chunks so we can report progress.
    let blob;
    if (res.body && res.body.getReader && onProgress) {
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (total) onProgress(Math.min(1, received / total));
      }
      blob = new Blob(chunks, { type });
    } else {
      blob = await res.blob();
    }

    // Git LFS files come back as a tiny text "pointer" instead of the song.
    if (blob.size < 1024) {
      const text = await blob.text();
      if (text.startsWith('version https://git-lfs')) {
        throw new GitHubError('lfs', `"${path.split('/').pop()}" is stored with Git LFS, which this player can't read. Re-add it as a normal file (under 100 MB).`);
      }
    }
    return blob;
  }

  App.github = { GitHubError, listFolder, downloadFile, testConnection, MAX_FILE_BYTES };
})();
