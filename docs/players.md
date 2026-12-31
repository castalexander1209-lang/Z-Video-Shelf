# Adding players for more sites

The app plays a site's videos through the player that site offers for embedding. It knows several sites already, and for others it looks for a player listed on the page. If a site has a player the app can't find, you can describe it in a small file.

```json
{
  "players": [
    {
      "pattern": "(?:www\\.)?example\\.com/watch/(\\d+)",
      "embed": "https://www.example.com/embed/%s"
    }
  ]
}
```

- `pattern` is a regular expression matched from the start of the link, without `https://`. It needs exactly one capturing group: the video's ID.
- `embed` is the player's address, starting with `https://`. The ID replaces `%s`.

Add it with **Settings > Site players > Choose a file**. It replaces any players file added before, stays on your computer, and survives updates.

Only use files from people you trust, since they decide which pages the app shows.
