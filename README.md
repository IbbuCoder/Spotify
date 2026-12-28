# Spotify: my personal music player

Everything lives in this one repo:

| Folder | What it is |
|---|---|
| `music/` | **Your songs.** Every MP3/MP4 in here shows up in the player. |
| `covers/` | Optional cover images (same name as the song, e.g. `Drake - Song.jpg`). |
| `data/` | Album names, dates and loudness. Updated by the app. |
| `player/` | The app itself: plain HTML, CSS and JavaScript. |

> ⚠️ This repo is **public**, so anyone who finds it can download the songs
> in `music/`. Only add music you're OK sharing.

## Open the player

**https://ibbucoder.github.io/Spotify/player/**

On that site nothing needs setting up: it works out the username and repo
from the address and loads your songs.

### On iPhone (lock screen + Dynamic Island)

1. Open the link in **Safari** → **Share** → **Add to Home Screen**. You get
   the Spotify icon and it opens full-screen like a real app.
2. Press play once. After that the song keeps going when you lock the phone
   or switch apps, and the lock screen / Dynamic Island / Control Center show
   the song name, artist and picture with ⏮ ⏯ ⏭ and a seek bar.
3. The next song is downloaded in the background while the current one plays,
   so it keeps going to the next track even while locked.

Things iPhone itself decides (the website can't change them): volume is only
the phone's buttons, and videos only show their picture while the player is
open. With the screen locked an MP4 plays as audio.

## Add a song

Picture guides: [iPhone](docs/how-to-add-music-iphone.png) · [computer](docs/how-to-add-music-computer.png)

**Easiest:** drag your song files onto the player (anywhere on the page), or
press the green **Add songs** button (top right).

The player reads the **title, artist and picture stored inside the file**
(MP3, M4A and MP4 all work, e.g. songs bought on iTunes or downloaded with
their album info). The file name doesn't matter. If a file has no info inside,
the name is used instead (`Artist - Song Title.mp3`). You can fix anything
before pressing **Upload**.

- **Upload right here:** pick songs from your phone/computer, check the artist
  and title, press **Upload**. The first time, it walks you through making a
  token with **Contents: Read and write** (about 2 minutes, only once per device).
- **Or open GitHub's upload page:** the same window has a button that opens
  github.com's upload page already inside `music/`. Drag songs in, press
  **Commit changes**, then press **Refresh library** in the player.

By hand: on github.com open this repo → **music** folder → **Add file →
Upload files** → **Commit changes**.

Name files like `Artist - Song Title.mp3` so the artist shows. Without the
` - `, the whole name becomes the title and the artist shows "Unknown Artist".

### Song pictures

A song's picture comes from (first match wins):

1. **`covers/` folder:** an image with the same name as the song, e.g.
   `covers/Artist - Song Title.jpg` (`.jpg`, `.png` or `.webp`).
2. **The picture inside the MP3** (album art), if it has one. It shows up
   the first time the song is played.
3. Otherwise a colored square with the song's first letter.

Easiest way to set one: tap **•••** on a song → **Change picture** and pick an
image. It's shrunk and saved to `covers/` for you (needs the upload token).
When you upload with **Add songs**, the MP3's own album art is used
automatically, or tap the picture square next to a song to choose one.

**Real album covers:** press **Find real covers** in the **Add songs** window
(before uploading), or **Find covers** on Home for songs you already have. The
app looks each song up by artist and title in Apple's free music search. You
see every cover before it's saved, so you can undo or untick wrong ones.

**Size limits:** the GitHub website only accepts files up to **25 MB**.
The player's **Add songs** button takes up to 50 MB. Keep songs small; a normal MP3 is 5–10 MB.

## Extras

- **Lock screen after a long pause (iPhone):** iPhones put a paused Home Screen
  app to sleep after about 30 seconds, and then play does nothing. While you're
  paused with the phone locked, the player now plays silence for up to an hour so
  it stays awake. Turn it off in Settings → **Stay ready while paused**.
- **Even volume** (Settings): loud songs are turned down to match the others.
- **Crossfade** (Settings): blends songs together. Not possible on iPhone.
- **Sync** (Settings, off by default): same likes, playlists and play counts on all
  your devices. Saved in `sync.json` on the `player-sync` branch, which is public.
- **Library:** albums, Most played, Recently added, Never played and Your year in
  music. A play counts after 30 seconds.
- `data/song-info.json` holds each song's album, date added and loudness. The app
  updates it for you.
- **Edit or delete a song:** tap **•••** on a song → **Edit info** (change the
  artist or title) or **Delete song**. The file on GitHub is renamed or removed
  for you, together with its picture. Likes and playlists keep working.
  Needs the upload key (the same one **Add songs** uses).
- **Artist pages:** tap an artist's name (in Now Playing, in Search, or
  ••• → **Go to artist**) to see all their songs, most-played first.
- **Sleep timer:** the 🌙 button in Now Playing stops the music after 5–60
  minutes or at the end of the song. Works with the phone locked.
- **On repeat:** Home shows the songs you've played the most.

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
