# ibr music: a personal Spotify-style player

Two folders, each meant to become its own GitHub repo:

| Folder | What it is | Repo visibility |
|---|---|---|
| `ibr-music/` | Your music library (`music/` + optional `covers/`) | **PRIVATE** |
| `player/` | The app: plain HTML/CSS/JS, no build step | Public is fine (no music, no token inside) |

The player reads `music/` straight from GitHub's REST API with a **read-only**
token you paste into Settings. The token is stored only in your browser's
localStorage and only ever sent to `api.github.com`.

## 1. Push `ibr-music` as a PRIVATE repo

Copy the folder **out of this repo first** (a repo inside a repo confuses Git):

```bash
cp -r ibr-music ~/ibr-music
cd ~/ibr-music
git init -b main
git add .
git commit -m "Start music library"
```

Then on github.com: **+ → New repository**, name `ibr-music`, choose **Private**,
don't add a README/.gitignore, **Create repository**. Then:

```bash
git remote add origin https://github.com/YOUR-USERNAME/ibr-music.git
git push -u origin main
```

(Or with the GitHub CLI: `gh repo create ibr-music --private --source=. --push`.)

Add songs as `music/Artist - Song Title.mp3`, commit, push, and press
**Refresh library** in the player. See `ibr-music/README.md`.

## 2. Create the read-only token

1. github.com → profile picture → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Name: `ibr-music player`. Resource owner: you. Expiration: your choice (e.g. 1 year).
3. **Repository access** → **Only select repositories** → `ibr-music`.
4. **Permissions** → Repository permissions → **Contents: Read-only**. Nothing else. (Metadata: Read-only is added automatically; it's required.)
5. **Generate token**, copy it (starts with `github_pat_`). GitHub shows it only once.

## 3. Run the player locally

```bash
cd player
python3 -m http.server 8000
```

Open http://localhost:8000. Use a local server, not a double-click on
`index.html`: caching and offline downloads only work on `http://localhost`
or `https://`. Try **demo mode** first, then fill in Settings.

## 4. (Optional) Host `player/` on GitHub Pages

Put the **contents** of `player/` at the root of a new repo (e.g. `ibr-player`),
make it public (free Pages needs public), then **Settings → Pages → Deploy from a
branch → main / (root)**. Your player lives at
`https://YOUR-USERNAME.github.io/ibr-player/`. You'll enter the token once per
device/browser. This is the easy way to use it on your phone (Add to Home Screen).
