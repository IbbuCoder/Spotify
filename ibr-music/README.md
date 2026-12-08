# ibr-music

This is my private music library. The player app reads this repo directly through
the GitHub API, so **whatever is inside `music/` IS the library**. There is no
manifest or database to update: add a file, push, then press **Refresh library**
in the player.

> Keep this repo **PRIVATE**. Only my own token can read it.

## Adding a song

1. Name the file like this:

   ```
   Artist - Song Title.mp3
   ```

   or, for a music video:

   ```
   Artist - Song Title.mp4
   ```

   The player splits the name at the first ` - ` (space, dash, space).
   Everything before it is the artist, everything after it is the title.
   If there is no ` - `, the whole filename becomes the title and the artist
   shows as "Unknown Artist".

2. Put the file in the `music/` folder.

3. Commit and push:

   ```bash
   git add music
   git commit -m "Add Artist - Song Title"
   git push
   ```

4. In the player, press **Refresh library**.

## Adding a cover image (optional)

Put an image in `covers/` with **exactly the same name** as the song, just a
different extension:

```
music/Artist - Song Title.mp3
covers/Artist - Song Title.jpg
```

`.jpg`, `.jpeg`, `.png` and `.webp` all work. Square images look best
(500 x 500 is plenty). Songs without a cover get a coloured gradient with the
first letter of the title.

## File size limits

- GitHub **blocks any file over 100 MB**. The push will fail.
- GitHub warns about files over 50 MB. **Keep each song under ~50 MB.**
- A 4-minute MP3 at 320 kbps is about 10 MB, so audio is rarely a problem.
  Videos are the ones to watch. Shrink a big MP4 before adding it, for example:

  ```bash
  ffmpeg -i big.mp4 -vf "scale=-2:720" -c:v libx264 -crf 28 -c:a aac -b:a 160k "Artist - Song Title.mp4"
  ```

- A free GitHub account works best with repos under about 1 GB in total.
- Don't use Git LFS for these files. The player reads files through the normal
  contents API, and that only returns a small pointer for LFS files.

## Supported files

`.mp3` and `.mp4` are the main ones. `.m4a`, `.aac`, `.wav`, `.ogg`, `.opus`,
`.flac`, `.webm`, `.m4v` and `.mov` also show up, as long as your browser can
play them. Any other file in `music/` (like `.gitkeep`) is ignored.
