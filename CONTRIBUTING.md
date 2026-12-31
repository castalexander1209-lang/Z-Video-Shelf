# Contributing

## Run it from the code

```
git clone https://github.com/castalexander1209-lang/Z-Video-Shelf.git
cd Z-Video-Shelf
python z_video_shelf.py
```

There is nothing to install or build: the app uses only Python's standard library and plain HTML, CSS and JavaScript. Please keep it that way unless there is a strong reason.

To avoid touching your real library while working, point the app at another folder with the `ZVS_HOME` environment variable. `--no-window` starts it without opening a window; the address is `http://127.0.0.1:8775/`.

On macOS and Linux it opens in your normal browser. Install yt-dlp and FFmpeg yourself there, since the app only fetches the Windows versions.

## How it fits together

| File | What it does |
| --- | --- |
| `z_video_shelf.py` | The local server: library, previews, downloads, clips, photos, password, updates |
| `ui/app.js` | Everything on screen, including the workspace |
| `ui/index.html`, `ui/style.css` | Page structure and looks |
| `Set up Z Video Shelf.bat` | Finds Python, makes the desktop shortcut and starts the app |
| `VERSION` | The version number, which is also how installed copies learn about updates |

The window talks to the server with small JSON requests to `/api/…`. In `z_video_shelf.py`, each one is a `do_…` function listed in `ACTIONS`. Raise `Problem("…")` for an error the person should read.

## Rules worth keeping

- The server listens on `127.0.0.1` only and checks the `Host` and `Origin` of each request, so that websites can't reach it. Everything except the start screen needs an unlocked session.
- Put text on the page with `textContent`, never `innerHTML`. Titles and descriptions come from other sites.
- Embedded players stay sandboxed, without pop-ups.
- Never commit a personal library, links or downloads.

## Test

```
python -m unittest discover tests
```

GitHub runs these on Windows and Linux for every change. Please also try your change in the app.

## Release

**Raising the number in `VERSION` on `main` sends the update to everyone**, so do it only when `main` is ready:

1. Add the changes to `CHANGELOG.md`.
2. Raise `VERSION` (for example `1.0.0` to `1.0.1` for a fix, or `1.1.0` for a new feature).
3. Merge to `main`.

New program files must match `APP_FILES` in `z_video_shelf.py`, or updates will leave them out. Files in `ui/` and `docs/` already do.
