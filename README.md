# Z Video Shelf

Your own shelf for videos, audio and photos. Paste links and get cards you can click, organize and play side by side. It runs on your computer, and there is no account to make.

![The library: cards with pictures, titles, notes and tags](docs/library.png)

## What it does

- **Cards from links.** Paste one link or a whole list, or load a text file. Each link gets a picture, title and description where the site provides them.
- **Your own files too.** Choose videos, audio and photos from your computer, or drop them on the app.
- **See it your way.** Full details, just pictures at any size, or just names.
- **Plays from most video sites.** It uses the site's own player, or plays the video itself on the many sites [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md).
- **A workspace for playing several things at once.** Just the pictures, with controls when you point at them. Drag, resize and overlap them, and play or pause them together.
- **More than one monitor.** Extend a workspace across windows, or open separate ones, and drag players between them.
- **Saved workspaces.** Keep an arrangement, including where each video was up to and which window it was in.
- **Playlists, tags, favorites and watched marks.** A playlist can mix videos, audio and photos.
- **Downloads.** Save a copy to your computer using [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [FFmpeg](https://ffmpeg.org), which the app offers to fetch the first time.
- **Clips.** Cut a piece out of a downloaded video or audio file. It gets its own card and file.
- **Thumbnails you choose.** Pause a downloaded video and use that frame.
- **Photos.** Show folders of pictures without moving them.
- **On your iPhone too**, through a private connection to your computer.
- **Color schemes**, ready-made or your own.
- **A password** when the app opens, if you want one.
- **Updates from inside the app.**

![The workspace: several players arranged together](docs/workspace.png)

## Install (Windows)

1. Install [Python](https://www.python.org/downloads/) 3.9 or newer if you don't have it. Tick **Add python.exe to PATH** during setup.
2. [Download the app](https://github.com/castalexander1209-lang/Z-Video-Shelf/archive/refs/heads/main.zip), right-click the zip and choose **Extract All**.
3. Put the extracted folder somewhere permanent. The desktop shortcut will point to it.
4. Double-click **Set up Z Video Shelf.bat**. It adds the shortcut and opens the app.

Windows may warn you about a downloaded file. If so, choose **More info**, then **Run anyway**.

The app opens in its own window using Microsoft Edge or Google Chrome. It is made for Windows; [the development notes](CONTRIBUTING.md) cover running it on other systems.

## Update

When a new version is out, **Update to …** appears at the bottom of the side menu. You can also use **Settings > Check for updates**. The app replaces its own files and restarts. Your library is stored elsewhere and isn't touched.

## Where your things are kept

Everything personal is in a folder named `.z-video-shelf` in your user folder: your library, thumbnails, settings and, unless you change it, downloads. To back up the app, copy that folder. To remove the app completely, delete that folder, the program folder and the desktop shortcut.

## Privacy

- The app only accepts connections from your own computer, and it sends no usage data. If you turn on phone access, it also accepts your own devices through your private Tailscale network, with a password.
- It does contact the sites you add links from, to get previews and play videos. It contacts GitHub to check for updates each time you open it, and to get the download tools.
- **The password locks the app. It does not encrypt files.** Someone using your Windows account could still open the folder above.

## Good to know

- **Play all**, saved positions and similar controls work with downloaded files, the app's own player, YouTube and Vimeo. Other sites' players don't accept them, so for those choose **⋯ > Switch to the app's player**, or make it the default in Settings.
- Some videos can't be played in the app at all, such as those that need you to sign in. Those cards offer to open the website instead.
- Clips need a downloaded copy.
- Many sites restrict downloading in their terms. Only save what you have the right to save. The app does not work around copy protection.
- If a site stops downloading, try **Settings > Update** next to the download tools.

More help: [User guide](docs/guide.md) · [Adding players for more sites](docs/players.md) · [What changed](CHANGELOG.md)

## Contributing

Bug reports and changes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). yt-dlp and FFmpeg are separate projects with their own licenses, and are not included here.
