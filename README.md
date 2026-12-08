# ibr music: a personal Spotify-style player

Everything lives in this one repo:

| Folder | What it is |
|---|---|
| `music/` | **Your songs.** Every MP3/MP4 in here shows up in the player. |
| `covers/` | Optional cover images (same name as the song, e.g. `Drake - Song.jpg`). |
| `player/` | The app itself: plain HTML, CSS and JavaScript. |

> ⚠️ This repo is **public**, so anyone who finds it can download the songs
> in `music/`. Only add music you're OK sharing.

## Open the player

**https://ibbucoder.github.io/Spotify/player/**

On that site nothing needs setting up: it works out the username and repo
from the address and loads your songs. Works on your phone too (browser menu
→ **Add to Home Screen**).

## Add a song

1. On github.com, open this repo → click the **music** folder.
2. **Add file → Upload files**, drag your songs in, click **Commit changes**.
   Make sure you're committing to the **main** branch.
3. In the player, press **Refresh library** (top right). The website can take
   a minute to update.

Name files like `Artist - Song Title.mp3` so the artist shows. Without the
` - `, the whole name becomes the title and the artist shows "Unknown Artist".

**Size limits:** the GitHub website only accepts files up to **25 MB**.
GitHub Desktop allows up to 100 MB. Keep songs small; a normal MP3 is 5–10 MB.

## Token? Not needed

The repo is public, so the player reads it without logging in. GitHub allows
60 library refreshes' worth of requests per hour from one internet connection,
which is plenty. Song downloads don't count toward that. If you ever see a
"rate limit" message, or you make the repo private, create a fine-grained token
with **Contents: Read-only** on this repo and paste it into the player's
Settings.

## Run it on your computer instead (optional)

```bash
cd player
python3 -m http.server 8000
```

Open http://localhost:8000 and type `IbbuCoder` / `Spotify` / `main` in Settings.
