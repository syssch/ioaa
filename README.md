# IOAA · International Olympiad on Astronomy and Astrophysics

Live site: **https://syssch.github.io/ioaa/**

The completed 65-lesson IOAA Video Course website for Sing Yin Secondary School by 張仕 Mr. Cheung Shi — structured like the [PhO Physics Olympiad site](https://syssch.github.io/phyo/), with a hero overview, search, per-device study progress, unit tabs, a topics drawer, lesson cards with local cover thumbnails, and PDF teaching notes for every unit.

## Course contents

- **10 units + introduction (U0–U10), 65 lessons, 8h 56m total runtime**
- **10 PDF note sets** (`notes/`), copied unmodified from the canonical rebuilt LaTeX PDFs in the course folder: `00-01_Start_here_and_maths_toolkit.pdf` covers Units 0 and 1; `02_*` through `10_*` cover Units 2–10. Each unit header links to its notes PDF.
- **65 cover thumbnails** (`thumbs/`), copied unmodified from the rendered lesson covers.
- All lesson titles and durations come from the canonical LaTeX notes and rendered MP4s.

## Video hosting (open decision)

**No videos are uploaded or hosted here.** The 65 finished MP4s (~20–30 MB each, ~1.4 GB total) are too large for a GitHub Pages repo and are not publicly linked yet. Every lesson currently has `youtubeId: null` and `videoUrl: null` in `playlists.json`, and the site clearly marks each lesson as **Video pending hosting** while still offering its notes PDF and study-progress tracking.

To publish videos, choose one of:

1. **YouTube upload + playlists (recommended, matches `syssch/phyo`)** — upload the 65 MP4s (with the existing English and Traditional Chinese `.srt` subtitles and PNG covers), group them into unit playlists, and fill each lesson's `youtubeId` plus each unit's `playlistId` in `playlists.json`. The existing theater player, auto-advance, thumbnails and playlist sidebar activate automatically.
2. **Google Drive links** — share the videos (or folders) publicly and set each lesson's `videoUrl` to its share link. The theater shows the lesson cover with an "Open video ↗" button; Playlist links and embedded playback are not available unless YouTube IDs are also provided.
3. **Other host / CDN** — set `videoUrl` to the public watch URL (or `youtubeId` if YouTube embeds are available).

### Wiring up video URLs

The owner chose **YouTube upload + unit playlists**, matching `syssch/phyo`. The upload is automated by two scripts:

1. One-time Google authorization (run locally, in a browser signed in as the YouTube channel owner):
   - In Google Cloud Console, enable **YouTube Data API v3**, configure the OAuth consent screen (add your Google account as a Test user), and create an **OAuth client ID → Desktop app**. Download `client_secret.json`.
   - Run `python3 scripts/youtube_oauth.py --client-secrets /path/to/client_secret.json`. This saves a refresh token to `~/.config/ioaa-youtube/token.json` (chmod 600, never committed).
2. Upload in quota-sized batches: `python3 scripts/upload_ioaa_youtube.py --limit 4` (default quota ≈ 4 lessons/day; ~17 days for all 65 unless raised). Use `--dry-run` to preview, `--unit U10` for one unit, `--privacy public|unlisted` (default `unlisted`).
   - Each lesson uploads its MP4, PNG cover, English and `zh-Hant` SRT subtitles, creates its unit playlist if needed, and adds the video to that playlist.
   - The script writes every `youtubeId` and `playlistId` back to `playlists.json` after each video, then run `python3 scripts/sync_playlists.py` to regenerate `data/courses.json` and `data/courses.js`.
3. Commit and push to `main`. GitHub Pages updates automatically, and the "Video pending hosting" notice disappears once all 65 lessons are wired.

Alternatively, edit `playlists.json` by hand: set `"youtubeId": "<11-char YouTube ID>"` on each lesson and `"playlistId"` on each unit, then run `python3 scripts/sync_playlists.py` and push.

## Features adapted from `syssch/phyo`

- Same editorial academic design system, fonts, dark navy hero, sticky unit navigation, responsive card grid and theater layout.
- Search (`/`), unwatched filter, `localStorage` study progress with resume shortcut, shareable `#v=<lesson>` / `#m=<unit>` / `#m=NOTES` links, keyboard shortcuts (`←` `→` `Esc`).
- Three visual tracks: `foundation` (U0–U1, orange), `core` (U2–U6, blue), `lab` (U7–U10, teal).
- Local cover art instead of YouTube thumbnails, so cards render without external image dependencies.
- PDF Notes tab listing all 10 note sets with one-click links to each unit's lessons.

## Updating the site

`playlists.json` is the single source of truth. After editing it, run `python3 scripts/sync_playlists.py` and push to `main`. GitHub Pages serves the `main` branch root.
