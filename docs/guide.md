# User guide

## Adding things

Click **+ Add new** and paste links, or use **Choose a file** to read them from a text file. The file is never changed. Other words on the same line as a link are kept as a note, and links you already have are skipped. If you add links while looking at a playlist, they go into that playlist too.

If a card has no picture or title, choose **Try again**, or fill it in with **Edit**. Previews for X posts show text at first; pictures appear once the download tools are installed.

## Finding and organizing

- **Search** looks at titles, descriptions, notes, authors, links and tags in the current view.
- **Playlists:** press **+** beside Playlists. Drag cards onto a playlist's name to add them. Inside a playlist, drag a card onto another to put it before that one.
- **Tags:** add them with **Edit**. Each tag appears in the side menu.
- **Select** lets you open, tag or add several cards to a playlist at once.

## The workspace

Click a thumbnail to play it. Then:

| To do this | Do this |
| --- | --- |
| Move a player | Drag its title bar |
| Resize it | Drag any edge or corner |
| Fill the workspace | Double-click the title bar |
| Move or resize by keyboard | Select the player, then use the arrow keys, or Shift with the arrow keys |
| Play or pause everything | **Play all / Pause all** |
| Line everything up again | **Tidy up** |
| Send everything to a new window | **Pop out** |
| Send one player elsewhere | **Move to…** on that player |

**Layouts** saves which players are open, their positions and sizes, and the point each one is at. Saving under an existing name replaces it.

## Playlists that play in order

**Play in order** opens one player that works through the list. It moves on by itself after downloaded files, YouTube, Vimeo and photos. For other sites, click **Next**.

## Downloads

The first download offers to fetch yt-dlp and FFmpeg (about 230 MB) and checks them against the checksums their makers publish. Set the quality and folder in **Settings**.

## Clips

1. Open a downloaded video or audio file and click **Clip**.
2. Set the start and end. **Set here** uses the current point, or type a time such as `1:23.5`.
3. **Preview**, then **Save clip**.

A clip is a separate file, so it keeps working after the original is deleted.

## Photos

Choose **Photos**, then a folder. Pictures stay where they are. JPG, PNG, GIF, WebP, AVIF and BMP are shown.

## Password

Set, change or turn it off in **Settings**. **Lock** locks every open window. There is no reset link, because nothing leaves your computer. If you forget it, close the app and delete `lock.json` in the `.z-video-shelf` folder; the app then asks you to choose a new one. This is also why the password is a lock and not encryption.

## If something goes wrong

- **The app won't open:** run **Set up Z Video Shelf.bat** again and read the message it shows.
- **A site stopped downloading:** update the download tools in Settings.
- **An update caused trouble:** the files it replaced are in `.z-video-shelf/previous-version`. Close the app and copy them back into the program folder.
