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

   The repo is PUBLIC, so no token is needed:
     - listing uses the API without logging in (GitHub allows 60 of these
       per hour per internet connection; one refresh = 2 requests)
     - songs download from raw.githubusercontent.com, GitHub's plain file
       server, which doesn't count toward that 60/hour limit

   If you add a token in Settings, everything goes through the API with
   "Authorization: Bearer …" instead (5,000 requests/hour, and it would also
   work if the repo were made private). The token is only ever sent to
   api.github.com.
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

  // "?ref=branch" picks a branch. With no branch set we leave it off, and
  // GitHub uses the repo's default branch.
  const refQuery = (branch) => (branch ? `?ref=${encodeURIComponent(branch)}` : '');

  // Each part of a path is encoded so spaces, #, ? etc. in filenames are safe in a URL.
  // "music/AC/DC - T.N.T.mp3" stays split on "/" but "AC DC" -> "AC%20DC".
  const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

  function headers(token, accept = 'application/vnd.github+json') {
    const h = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) h.Authorization = `Bearer ${token}`; // only when you added one
    return h;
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
        'GitHub rejected the token (401). It may be mistyped, expired, or deleted. The token is optional for a public repo: clear the token box in Settings, or paste a new one.');
    }
    // Rate limit: GitHub uses 403 or 429, with x-ratelimit-remaining: 0.
    if (res.status === 429 || (res.status === 403 && (remaining === '0' || /rate limit/i.test(msg)))) {
      const when = reset ? new Date(reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'in a while';
      return new GitHubError('rateLimit',
        `GitHub rate limit reached. You can try again at ${when}. (Songs you already played or downloaded still work. Adding a token in Settings raises the limit.)`, { resetAt: reset });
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
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(folder)}${refQuery(branch)}`;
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
        `Repo "${owner}/${repo}" not found. Check the username and repo name in Settings (and that the repo is public, or that your token has access to it).`);
    }
    if (!res.ok) return errorFromResponse(res, `Repo "${owner}/${repo}"`);
    // The repo exists, so it's the branch or the folder.
    if (!branch) return new GitHubError('noMusicFolder', `There's no "${folder}/" folder in ${owner}/${repo} yet.`, { folder });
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
      throw new GitHubError('tooBig', `"${path.split('/').pop()}" is ${App.util.formatBytes(knownSize)}. GitHub can't send files over 100 MB. Make it smaller (see the README).`);
    }
    const { owner, repo, branch, token } = settings;
    let res;
    if (token) {
      // With a token: the API's "raw" download (works for private repos too).
      const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}${refQuery(branch)}`;
      res = await safeFetch(url, { headers: headers(token, 'application/vnd.github.raw'), signal, cache: 'no-store' });
    } else {
      // No token: GitHub's public file server. No login, no hourly API limit.
      const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${branch ? encodePath(branch) : 'HEAD'}/${encodePath(path)}`; // HEAD = default branch
      res = await safeFetch(url, { signal, cache: 'no-store' });
    }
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

  // Which branch is the repo's "default" (where website uploads go)?
  // One small request; remembered for the rest of the session.
  let defaultBranchCache = null;
  async function getDefaultBranch(settings) {
    if (settings.branch) return settings.branch;
    const key = `${settings.owner}/${settings.repo}`;
    if (defaultBranchCache && defaultBranchCache.key === key) return defaultBranchCache.branch;
    const res = await safeFetch(`${API}/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`,
      { headers: headers(settings.token), cache: 'no-store' });
    if (!res.ok) throw await errorFromResponse(res, `Repo "${key}"`);
    const branch = (await res.json()).default_branch || 'main';
    defaultBranchCache = { key, branch };
    return branch;
  }

  // Turn a File (picked from your device) into base64 text, which is how
  // GitHub's API wants file contents sent.
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      // readAsDataURL gives "data:audio/mpeg;base64,AAAA…"; we keep the part after the comma.
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(new Error('Could not read the file from your device.'));
      reader.readAsDataURL(file);
    });
  }

  // Upload one file into the repo (this creates a commit, just like the
  // "Upload files" page on github.com). Needs a token with
  // "Contents: Read and write". onProgress(0..1) reports the upload.
  // To REPLACE a file that's already there, pass its current `sha`.
  // Uses XMLHttpRequest instead of fetch() because only XHR can report
  // upload progress.
  async function uploadFile(settings, path, file, { onProgress, sha, message } = {}) {
    const { owner, repo, branch, token } = settings;
    if (!token) throw new GitHubError('auth', 'Uploading needs a token with "Contents: Read and write" access.');
    const content = await fileToBase64(file);
    const body = JSON.stringify({
      message: message || `Add ${path.split('/').pop()}`,
      content,
      ...(sha ? { sha } : {}),
      ...(branch ? { branch } : {}),
    });
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`;
    const res = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      for (const [k, v] of Object.entries(headers(token))) xhr.setRequestHeader(k, v);
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      // Wrap the XHR answer in a Response so errorFromResponse() can read it.
      xhr.onload = () => resolve(new Response(xhr.responseText || null, {
        status: xhr.status,
        headers: { 'x-ratelimit-remaining': xhr.getResponseHeader('x-ratelimit-remaining') || '', 'x-ratelimit-reset': xhr.getResponseHeader('x-ratelimit-reset') || '' },
      }));
      xhr.onerror = () => reject(new GitHubError('network', "Couldn't reach GitHub. Check your internet connection."));
      xhr.send(body);
    });
    if (res.ok) {
      const saved = await res.json().catch(() => null);
      return (saved && saved.content && saved.content.sha) || true; // the new file's fingerprint
    }
    const name = `"${path.split('/').pop()}"`;
    if (res.status === 422) {
      throw new GitHubError('exists', `${name} is already in your library. Rename it to upload it again.`);
    }
    if (res.status === 403 || res.status === 404) {
      const err = await errorFromResponse(res, name);
      if (err.kind === 'rateLimit') throw err;
      throw new GitHubError('forbidden', 'Your token isn\'t allowed to upload. Edit the token on GitHub and set Contents to "Read and write".');
    }
    if (res.status === 413) throw new GitHubError('tooBig', `${name} is too big to upload from here.`);
    throw await errorFromResponse(res, name);
  }

  // Delete a file from the repo (used when a song's picture is replaced by
  // one with a different file type, e.g. .png -> .jpg).
  async function deleteFile(settings, path, sha) {
    const { owner, repo, branch, token } = settings;
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`;
    const res = await safeFetch(url, {
      method: 'DELETE',
      headers: { ...headers(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `Remove ${path.split('/').pop()}`, sha, ...(branch ? { branch } : {}) }),
    });
    if (!res.ok) throw await errorFromResponse(res, `"${path.split('/').pop()}"`);
  }

  // Rename / move / delete several files in ONE commit, without downloading
  // or re-uploading them. Uses GitHub's lower-level "Git Data" API:
  //   1. find the latest commit on the branch
  //   2. make a new file tree = old tree + your changes
  //   3. make a commit with that tree, and move the branch to it
  // `changes` is a list of { path, sha } — sha = the file's content id
  // (from the folder listing) to put a file at `path`, or null to delete it.
  async function commitChanges(settings, message, changes) {
    const { owner, repo, token } = settings;
    if (!token) throw new GitHubError('auth', 'This needs your upload token. Set it up in Add songs first.');
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git`;
    const branch = await getDefaultBranch(settings);
    const call = async (method, url, body, what) => {
      const res = await safeFetch(url, {
        method,
        headers: { ...headers(token), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
      if (!res.ok) {
        if (res.status === 403 || res.status === 404) {
          throw new GitHubError('forbidden', 'Your token isn\'t allowed to change files. Edit the token on GitHub and set Contents to "Read and write".');
        }
        throw await errorFromResponse(res, what);
      }
      return res.json();
    };
    const ref = await call('GET', `${base}/ref/heads/${encodePath(branch)}`, null, 'The branch');
    const head = await call('GET', `${base}/commits/${ref.object.sha}`, null, 'The latest commit');
    const tree = await call('POST', `${base}/trees`, {
      base_tree: head.tree.sha,
      tree: changes.map((c) => ({ path: c.path, mode: '100644', type: 'blob', sha: c.sha })),
    }, 'The new file list');
    const commit = await call('POST', `${base}/commits`, { message, tree: tree.sha, parents: [ref.object.sha] }, 'The commit');
    await call('PATCH', `${base}/refs/heads/${encodePath(branch)}`, { sha: commit.sha }, 'The branch update');
    return commit.sha;
  }

  // ---- Small data files (JSON) ------------------------------------------------
  // Text <-> base64 (the format GitHub wants), safe for é, 日本 and emoji.
  const toBase64 = (text) => {
    let s = '';
    for (const byte of new TextEncoder().encode(text)) s += String.fromCharCode(byte);
    return btoa(s);
  };
  const fromBase64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  const contentsUrl = ({ owner, repo }, path) => `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`;

  // Read a JSON file. Returns { data, sha }, or null if it doesn't exist yet.
  async function readJson(settings, path) {
    if (!settings.token) {
      // Public file server, so it doesn't use up the 60 requests per hour.
      const url = `https://raw.githubusercontent.com/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/${settings.branch ? encodePath(settings.branch) : 'HEAD'}/${encodePath(path)}`;
      const res = await safeFetch(url, { cache: 'no-store' });
      if (res.status === 404) return null;
      if (!res.ok) throw await errorFromResponse(res, path);
      return { data: await res.json(), sha: '' };
    }
    const res = await safeFetch(contentsUrl(settings, path) + refQuery(settings.branch), { headers: headers(settings.token), cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw await errorFromResponse(res, path);
    const file = await res.json();
    // GitHub leaves the text out for files over 1 MB; fetch it separately then.
    if (!file.content) {
      const raw = await safeFetch(contentsUrl(settings, path) + refQuery(settings.branch), { headers: headers(settings.token, 'application/vnd.github.raw'), cache: 'no-store' });
      if (!raw.ok) throw await errorFromResponse(raw, path);
      return { data: await raw.json(), sha: file.sha };
    }
    return { data: JSON.parse(fromBase64(file.content)), sha: file.sha };
  }

  // Save a JSON file. `sha` is the version you read; if somebody saved a newer
  // one in between, GitHub refuses and we report 'conflict'.
  async function writeJson(settings, path, data, sha, message) {
    const res = await safeFetch(contentsUrl(settings, path), {
      method: 'PUT',
      headers: { ...headers(settings.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content: toBase64(JSON.stringify(data)), ...(sha ? { sha } : {}), ...(settings.branch ? { branch: settings.branch } : {}) }),
    });
    if (res.ok) return;
    if (res.status === 409 || res.status === 422) throw new GitHubError('conflict', 'Another device saved at the same time. Try again.');
    if (res.status === 403 || res.status === 404) {
      const err = await errorFromResponse(res, path);
      if (err.kind === 'rateLimit') throw err;
      throw new GitHubError('forbidden', 'Your token isn\'t allowed to save. Edit the token on GitHub and set Contents to "Read and write".');
    }
    throw await errorFromResponse(res, path);
  }

  // Read a JSON file, change it, save it. Tries again if someone else saved first.
  async function updateJson(settings, path, message, change) {
    for (let attempt = 0; ; attempt++) {
      const file = await readJson(settings, path);
      const data = change(file ? file.data : {});
      try { await writeJson(settings, path, data, file && file.sha, message); return data; }
      catch (err) { if (err.kind !== 'conflict' || attempt >= 3) throw err; }
    }
  }

  // Make a new, separate branch that holds just one JSON file.
  async function createDataBranch(settings, branch, path, data) {
    const base = `${API}/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/git`;
    const post = async (what, body) => {
      const res = await safeFetch(`${base}/${what}`, { method: 'POST', headers: { ...headers(settings.token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) return res.json();
      if (res.status === 422 && what === 'refs') throw new GitHubError('conflict', 'Another device saved at the same time. Try again.');
      if (res.status === 403 || res.status === 404) throw new GitHubError('forbidden', 'Your token isn\'t allowed to save. Edit the token on GitHub and set Contents to "Read and write".');
      throw await errorFromResponse(res, 'The sync file');
    };
    const tree = await post('trees', { tree: [{ path, mode: '100644', type: 'blob', content: JSON.stringify(data) }] });
    const commit = await post('commits', { message: 'Start syncing', tree: tree.sha, parents: [] });
    await post('refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  }

  App.github = { readJson, writeJson, updateJson, createDataBranch, GitHubError, listFolder, downloadFile, testConnection, getDefaultBranch, uploadFile, deleteFile, commitChanges, MAX_FILE_BYTES };
})();
