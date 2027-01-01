"""Z Video Shelf - your own shelf for videos, audio and photos.

Runs only on this computer, using only what comes with Python 3.9+.
Your list, thumbnails and downloads live in the ".z-video-shelf" folder in your
user folder, so this program can be replaced without losing anything.
"""
import base64
import collections
import glob
import hashlib
import hmac
import html
import html.parser
import io
import itertools
import json
import mimetypes
import os
import re
import secrets
import select
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
import zipfile
from concurrent.futures import ThreadPoolExecutor
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WINDOWS = os.name == "nt"
HERE = os.path.dirname(os.path.abspath(__file__))
UI = os.path.join(HERE, "ui")
BASE = os.environ.get("ZVS_HOME") or os.path.join(os.path.expanduser("~"), ".z-video-shelf")
THUMBS = os.path.join(BASE, "thumbs")
PHOTO_THUMBS = os.path.join(BASE, "photo-thumbs")
TOOLS = os.path.join(BASE, "tools")
DB = os.path.join(BASE, "library.json")
PLAYERS = os.path.join(BASE, "players.json")
LOCK_FILE = os.path.join(BASE, "lock.json")
PORTS = range(8775, 8785)
# Browsers allow six connections at a time to one port. Videos get these to themselves, so that many can play at once.
MEDIA_PORTS = range(8786, 8850)
MEDIA_SERVERS = 12
media_ports = []
UA = "Mozilla/5.0 (compatible; VideoShelf/1.0)"
REPO = "castalexander1209-lang/Z-Video-Shelf"
NO_WINDOW = 0x08000000 if WINDOWS else 0

lock = threading.RLock()
# Each profile is a library of its own, and everything in the lists says which one it is in. The first one has no id, so
# a library from before there were profiles is all in it. Every window says which one it is for; "profile" is the one
# used last, for a window that is opened next. "folders" is only from older versions.
db = {"version": 3, "items": [], "playlists": [], "layouts": [], "folders": [],
      "profile": "", "profiles": [{"id": "", "name": "Main", "folders": []}],
      "settings": {"downloadDir": os.path.join(BASE, "downloads"), "quality": 1080}}
trash = {}
serving = []  # filled in once start-up is done
pool = ThreadPoolExecutor(max_workers=4)


class Problem(Exception):
    """An error whose message is meant for the person using the app."""


# ---------- storage ----------

ITEM = {"url": "", "site": "", "note": "", "title": "", "description": "", "author": "", "thumb": "",
        "status": "ready", "added": 0, "kind": "video", "tags": [], "fav": False, "watched": False,
        "file": "", "linked": False, "embed": None, "clipOf": "", "start": 0, "end": 0, "looked": 0, "color": 100, "edit": None}


def load():
    for d in (THUMBS, PHOTO_THUMBS, TOOLS):
        os.makedirs(d, exist_ok=True)
    for left in glob.glob(os.path.join(glob.escape(TOOLS), "session-*")):
        shutil.rmtree(left) if os.path.isdir(left) else os.remove(left)
    if os.path.exists(DB):
        try:
            with open(DB, encoding="utf-8") as f:
                saved = json.load(f)
            settings = dict(db["settings"], **saved.get("settings", {}))
            db.update(saved)
            db["settings"] = settings
            db["items"] = [dict(ITEM, **v) for v in db["items"]]
            if db.get("version", 0) < 3:
                # GIFs used to be listed with videos and photos. Done once, so a type set by hand stays.
                for v in db["items"]:
                    if v["kind"] == "photo" and v["file"].lower().endswith(".gif") or \
                            v["kind"] == "video" and guess_kind(v["url"]) in ("gif", "photo"):
                        v["kind"] = "gif" if v["file"].lower().endswith(".gif") else guess_kind(v["url"])
                        if is_image(v) and not v["file"] and not v["thumb"]:
                            v["status"] = "pending"
                db["version"] = 3
            for v in db["items"]:
                if v["status"] == "failed" and (x_id(v["url"]) or reddit_post(v["url"]) or reddit_short(v["url"])):
                    v["status"] = "pending"  # these are worth another try after an update
                name = v["title"].strip().lower()
                if v["url"] and not v["clipOf"] and (name in (v["site"], "www." + v["site"]) or re.match(r"reddit (?:-|\u2013)", name)):
                    # Only the site's own name was found before.
                    v["title"], v["status"] = "", "pending"
        except (ValueError, OSError, AttributeError, TypeError):
            # Never overwrite a list we could not read.
            os.replace(DB, DB + ".unreadable-" + time.strftime("%Y%m%d-%H%M%S"))
    else:
        for folder in old_lists():
            try:
                import_old(folder)
                break
            except (OSError, ValueError, KeyError):
                pass
    for v in everything():
        v.setdefault("profile", "")
    here_too = this_profile().setdefault("folders", [])
    here_too += [f for f in db["folders"] if f not in here_too]
    db["folders"] = []
    used = {v["thumb"] for v in db["items"]}
    for name in os.listdir(THUMBS):
        if name not in used:
            os.remove(os.path.join(THUMBS, name))


changes = [0]  # goes up with every save, so open windows know when a phone changed something


asked = threading.local()


def using():
    """The profile that the window asking is for."""
    want = getattr(asked, "profile", None)
    ids = [p["id"] for p in db["profiles"]]
    return want if want in ids else db["profile"] if db["profile"] in ids else ids[0]


def this_profile():
    return next(p for p in db["profiles"] if p["id"] == using())


def everything():
    return db["items"] + db["playlists"] + db["layouts"]


def mine(where):
    """What the profile in use has."""
    now = using()
    return [v for v in db[where] if v.get("profile", "") == now]


def save():
    changes[0] += 1
    for v in everything():
        v.setdefault("profile", using())  # new things belong to the profile in use
    tmp = DB + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(db, f, ensure_ascii=False, indent=1)
    os.replace(tmp, DB)


def old_lists():
    """Places the first version (Video Shelf) may have kept its list, newest first."""
    home = os.path.expanduser("~")
    roots = [os.path.dirname(HERE), os.path.dirname(os.path.dirname(HERE))]
    roots += [os.path.join(home, d) for d in ("Downloads", "Desktop", "Documents")]
    roots += [os.path.join(home, "OneDrive", d) for d in ("Desktop", "Documents")]
    hits = set()
    for r in roots:
        for pattern in ("Video Shelf", os.path.join("*", "Video Shelf")):
            hits.update(glob.glob(os.path.join(glob.escape(r), pattern, "data", "videos.json")))
    return [os.path.dirname(p) for p in sorted(hits, key=os.path.getmtime, reverse=True)]


def import_old(folder):
    """Copy a first-version list in. The old folder is left untouched."""
    for sub in ("", "data", os.path.join("Video Shelf", "data")):
        path = os.path.join(folder, sub)
        if os.path.isfile(os.path.join(path, "videos.json")):
            break
    else:
        raise Problem("No Video Shelf list was found in that folder.")
    with open(os.path.join(path, "videos.json"), encoding="utf-8") as f:
        old = json.load(f)
    count = 0
    with lock:
        seen = {same_key(v["url"]) for v in db["items"]}
        for v in old:
            if same_key(v["url"]) in seen:
                continue
            v = dict(ITEM, **{k: v[k] for k in v if k in ITEM or k == "id"})
            v["tags"], v["kind"] = [], guess_kind(v["url"])
            src = os.path.join(path, "thumbs", os.path.basename(v["thumb"] or "-"))
            if os.path.isfile(src):
                shutil.copy2(src, THUMBS)
            else:
                v["thumb"] = ""
            if x_id(v["url"]) and not v["thumb"]:
                # The first version could not read X posts, so look these up again.
                v["status"] = "pending"
                if v["title"].strip().lower() in ("x", "twitter", "x.com") or v["title"].startswith("JavaScript is not"):
                    v["title"] = v["description"] = ""
            db["items"].append(v)
            count += 1
        save()
        waiting = [v["id"] for v in db["items"] if v["status"] == "pending"]
    if serving:
        for vid in waiting:
            pool.submit(fetch_preview, vid)
    return count


def shelf():
    """Things set aside in the profile in use. It works like a playlist that is always there."""
    return this_profile().setdefault("shelf", {"id": "shelf", "name": "Shelf", "refs": []})


def find(vid, where="items"):
    if where == "playlists" and vid == "shelf":
        return shelf()
    hit = next((v for v in db[where] if v["id"] == vid), None)
    if not hit:
        raise Problem("That is no longer in your library.")
    return hit


# ---------- reading links out of text ----------

LINK = re.compile(
    r"(?:https?://|(?<![\w@./-])(?:www\.|m\.youtube\.com/|youtube\.com/|youtu\.be/|"
    r"vimeo\.com/|x\.com/|twitter\.com/|tiktok\.com/|vm\.tiktok\.com/|twitch\.tv/|dailymotion\.com/))[^\s<>\"'`]+",
    re.I)


def clean_link(raw):
    url = raw
    while url:
        if url[-1] in ".,;:!?*|":
            url = url[:-1]
        elif url[-1] in ")]}" and url.count(url[-1]) > url.count({")": "(", "]": "[", "}": "{"}[url[-1]]):
            url = url[:-1]
        else:
            break
    return url


def parse_links(text):
    """Return [(url, note)]; the note is any other text on a link's line."""
    out = []
    for line in text.splitlines():
        # Markdown links: [name](url)
        line = re.sub(r"\[([^\]]*)\]\((https?://(?:[^\s()]|\([^\s()]*\))+)\)", r"\1 \2 ", line)
        found = [clean_link(m.group(0)) for m in LINK.finditer(line)]
        note = ""
        if len(found) == 1:
            rest = line.replace(found[0], " ")
            rest = re.sub(r"^\s*(?:[-*+\u2022>]|\d+[.)])\s+", "", rest)
            rest = re.sub(r"\(\s*\)|\[\s*\]|<\s*>", " ", rest)
            rest = re.sub(r"\s+", " ", rest).strip(" \t-\u2013\u2014:|,;<>()[]\"'")
            if re.search(r"\w", rest):
                note = rest[:500]
        for url in found:
            if not re.match(r"https?://", url, re.I):
                url = "https://" + url
            try:
                if urllib.parse.urlsplit(url).hostname:
                    out.append((url, note))
            except ValueError:
                pass
    return out


def host_of(url):
    h = (urllib.parse.urlsplit(url).hostname or "").lower()
    return h[4:] if h.startswith("www.") else h


def youtube_id(url):
    p = urllib.parse.urlsplit(url)
    host = host_of(url)
    vid = None
    if host == "youtu.be":
        vid = p.path.strip("/").split("/")[0]
    elif host in ("youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"):
        if p.path == "/watch":
            vid = urllib.parse.parse_qs(p.query).get("v", [None])[0]
        else:
            m = re.match(r"/(?:shorts|live|embed|v)/([^/]+)", p.path)
            vid = m and m.group(1)
    return vid if vid and re.fullmatch(r"[\w-]{11}", vid) else None


def x_id(url):
    """The post number of an X (Twitter) link."""
    if host_of(url) in ("x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com", "m.twitter.com"):
        m = re.match(r"/(?:.+/)?status(?:es)?/(\d+)", urllib.parse.urlsplit(url).path)
        return m and m.group(1)
    return None


def reddit_post(url):
    """The path of a Reddit post, such as r/videos/comments/abc123/a_title."""
    if re.search(r"(?:^|\.)reddit(?:media)?\.com$", host_of(url)):
        m = re.match(r"/((?:(?:r|user|u)/[^/]+/)?comments/\w+(?:/[^/]+)?)", urllib.parse.urlsplit(url).path)
        return m and m.group(1)
    return None


def reddit_short(url):
    """Share links and redd.it links only lead to a post; they don't say which."""
    host, path = host_of(url), urllib.parse.urlsplit(url).path
    return bool(re.fullmatch(r"redd\.it|v\.redd\.it", host) or
                (re.search(r"(?:^|\.)reddit\.com$", host) and re.match(r"/(?:r|u|user)/[^/]+/s/\w+", path)))


def same_key(url):
    vid = youtube_id(url)
    if vid:
        return "yt:" + vid
    if x_id(url):
        return "x:" + x_id(url)
    if reddit_post(url):
        return "reddit:" + re.search(r"comments/(\w+)", reddit_post(url)).group(1)
    p = urllib.parse.urlsplit(url)
    return host_of(url) + p.path.rstrip("/") + ("?" + p.query if p.query else "")


AUDIO_HOSTS = ("soundcloud.com", "open.spotify.com", "podcasts.apple.com", "bandcamp.com", "mixcloud.com",
               "music.youtube.com", "audiomack.com")
AUDIO_EXT = (".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".flac")
VIDEO_EXT = (".mp4", ".m4v", ".webm", ".mov", ".ogv")


def guess_kind(url):
    host, path = host_of(url), urllib.parse.urlsplit(url).path.lower()
    if path.endswith(AUDIO_EXT) or any(host == h or host.endswith("." + h) for h in AUDIO_HOSTS):
        return "audio"
    if path.endswith((".gif", ".gifv")) or re.search(r"gifs?\.\w+$|(?:^|\.)(?:gfycat|giphy|tenor)\.com$", host):
        return "gif"
    if path.endswith(PHOTO_EXT):
        return "photo"
    return "video"


def is_image(v):
    """Whether it is shown as a picture. A GIF can be a real .gif, or a short silent video."""
    return (v["file"] or urllib.parse.urlsplit(v["url"]).path).lower().endswith(PHOTO_EXT)


# ---------- fetching previews ----------

def get(url, limit=4_000_000):
    if not re.match(r"https?://", url, re.I):
        raise ValueError("not a web address")
    parts = urllib.parse.urlsplit(url)
    url = urllib.parse.urlunsplit(parts._replace(
        netloc=parts.netloc.encode("idna").decode() if not parts.netloc.isascii() else parts.netloc,
        path=urllib.parse.quote(parts.path, safe="/%:@!$&'()*+,;=~-._"),
        query=urllib.parse.quote(parts.query, safe="/%:@!$&'()*+,;=~-._?[]"), fragment=""))
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read(limit), r.headers.get_content_charset() or "utf-8", r.geturl()


def leads_to(url):
    """Where a short link ends up, even if that page then refuses to open."""
    try:
        return get(url, 1)[2]
    except urllib.error.HTTPError as e:
        return e.geturl() or url
    except Exception:
        return url


def get_text(url):
    body, charset, final = get(url)
    try:
        return body.decode(charset, "replace"), final
    except LookupError:
        return body.decode("utf-8", "replace"), final


class PageInfo(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta, self.oembed, self.title, self._in_title = {}, None, "", False

    def handle_starttag(self, tag, attrs):
        a = {k: v or "" for k, v in attrs}
        if tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key and a.get("content"):
                self.meta.setdefault(key, a["content"].strip())
        elif tag == "link" and a.get("type", "").lower() == "application/json+oembed":
            self.oembed = self.oembed or a.get("href")
        elif tag == "title" and not self.title:
            self._in_title = True

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._in_title:
            self.title += data

    def first(self, *keys):
        return next((self.meta[k] for k in keys if self.meta.get(k)), "")


def oembed(url):
    data = json.loads(get_text(url)[0])
    return data if isinstance(data, dict) else {}


def lookup(url):
    """Return dict of title, description, author, image (any may be empty)."""
    info = {"title": "", "description": "", "author": "", "image": ""}

    def fill(**kw):
        for k, v in kw.items():
            if isinstance(v, str) and v.strip() and not info[k]:
                info[k] = v.strip()

    def from_oembed(address):
        try:
            d = oembed(address)
            fill(title=d.get("title"), author=d.get("author_name"),
                 description=d.get("description"), image=d.get("thumbnail_url"))
        except Exception:
            pass

    host, quoted, yt = host_of(url), urllib.parse.quote(url, safe=""), youtube_id(url)
    if yt:
        watch = "https://www.youtube.com/watch?v=" + yt
        from_oembed("https://www.youtube.com/oembed?format=json&url=" + urllib.parse.quote(watch, safe=""))
        if not info["title"]:
            return info  # private, removed, or offline
        try:
            text, _ = get_text(watch)
            m = re.search(r'"shortDescription":("(?:[^"\\]|\\.)*")', text)
            if m:
                fill(description=json.loads(m.group(1)))
        except Exception:
            pass
        return info
    if x_id(url):
        # X gives the words and the author here, but no picture.
        try:
            d = {}
            for home, site in (("publish.x.com", "https://x.com"), ("publish.twitter.com", "https://twitter.com")):
                try:
                    d = oembed("https://%s/oembed?omit_script=1&dnt=true&url=%s" % (
                        home, urllib.parse.quote("%s/i/status/%s" % (site, x_id(url)), safe="")))
                except Exception:
                    continue
                if d.get("html"):
                    break
            m = re.search(r"<p[^>]*>(.*?)</p>", d.get("html", ""), re.S)
            words = html.unescape(re.sub(r"<[^>]+>", "", re.sub(r"<br\s*/?>", "\n", m.group(1)))) if m else ""
            words = re.sub(r"(?:https?://t\.co/\S+|pic\.(?:twitter|x)\.com/\S+)", "", words).strip()
            line = re.sub(r"\s+", " ", words)
            fill(author=d.get("author_name"), description=words if len(line) > 90 else "",
                 title=(line[:90].rsplit(" ", 1)[0] + "…" if len(line) > 90 else line)
                 or ("Post by " + d["author_name"] if d.get("author_name") else ""))
        except Exception:
            pass
        # X tells apps nothing about some posts, such as private or age-restricted ones. The link still names the account.
        who = re.match(r"/(\w{1,15})/status", urllib.parse.urlsplit(url).path)
        if who and who.group(1).lower() != "i":
            fill(author="@" + who.group(1), title="Post by @" + who.group(1))
        return info
    if reddit_short(url):
        url = leads_to(url)
        host, quoted = host_of(url), urllib.parse.quote(url, safe="")
    if reddit_post(url):
        from_oembed("https://www.reddit.com/oembed?url=" + quoted)
        # Reddit often turns apps away. The link itself still names the community and the post.
        m = re.match(r"(?:(r|u|user)/([^/]+)/)?comments/\w+(?:/([^/]+))?", reddit_post(url))
        words = urllib.parse.unquote(m.group(3) or "").replace("_", " ").strip()
        fill(title=words[:1].upper() + words[1:], author="%s/%s" % ("r" if m.group(1) == "r" else "u", m.group(2)) if m.group(2) else "")
        return info
    if host == "vimeo.com":
        from_oembed("https://vimeo.com/api/oembed.json?url=" + quoted)
    elif host.endswith("tiktok.com"):
        from_oembed("https://www.tiktok.com/oembed?url=" + quoted)

    if not (info["title"] and info["image"] and info["description"]):
        try:
            text, final = get_text(url)
            page = PageInfo()
            page.feed(text)
            if page_audio(text, final):
                info["kind"] = "audio"
                fill(**player_labels(text))
                who = re.match(r"/(?:u|user|users)/([^/]+)/", urllib.parse.urlsplit(url).path)
                fill(author=urllib.parse.unquote(who.group(1)) if who else "")
            image = page.first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src")
            fill(title=page.first("og:title", "twitter:title"),
                 description=page.first("og:description", "twitter:description", "description"),
                 image=urllib.parse.urljoin(final, image) if image else "")
            if page.oembed and not (info["title"] and info["image"]):
                from_oembed(urllib.parse.urljoin(final, page.oembed))
            fill(title=re.sub(r"\s+", " ", page.title))
        except Exception:
            pass
    return info


def image_type(b):
    if b[:3] == b"\xff\xd8\xff":
        return "jpg"
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if b[:4] == b"GIF8":
        return "gif"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp"
    if b[4:12] in (b"ftypavif", b"ftypavis"):
        return "avif"
    return None


# ---------- signing in ----------
# Some sites show some videos only to people who are signed in. If the person chooses to, the download tool may use
# their own sign-in, from Firefox or from a cookies file. It is used only for the sites that ask for it.

COOKIES = os.path.join(BASE, "cookies.txt")
SIGNED_OUT = re.compile(r"NSFW|authenticat|log.?in\b|logged.?in|sign.?in\b|not authorized|protected|age.?restrict|confirm your age|"
                        r"cookies-from-browser|private subreddit|quarantined", re.I)
wants_signin = {"x.com", "twitter.com", "reddit.com", "redd.it"}


def site_of(url):
    return ".".join(host_of(url).split(".")[-2:])


def signin_ready():
    choice = db["settings"].get("signin")
    return choice == "firefox" or (choice == "file" and os.path.isfile(COOKIES))


# The sites where being signed in matters most, and the cookie that shows it.
KNOWN_SIGNINS = {"x.com": ("X", "auth_token"), "reddit.com": ("Reddit", "reddit_session")}


def cookie_site(url):
    site = site_of(url)
    return {"twitter.com": "x.com", "redd.it": "reddit.com"}.get(site, site)


def firefox_profiles():
    roots = [os.path.join(os.environ.get("APPDATA", "-"), "Mozilla", "Firefox", "Profiles", "*"),
             os.path.join(os.environ.get("LOCALAPPDATA", "-"), "Packages", "Mozilla.Firefox*", "LocalCache", "Roaming", "Mozilla", "Firefox", "Profiles", "*"),
             os.path.join(os.path.expanduser("~"), ".mozilla", "firefox", "*")]
    found = [os.path.join(p, "cookies.sqlite") for root in roots for p in glob.glob(root)]
    return sorted((f for f in found if os.path.isfile(f)), key=os.path.getmtime, reverse=True)


def firefox_cookies(site):
    """One site's cookies from Firefox, as lines of a cookies file. Nothing else is taken.

    Firefox keeps the newest ones in a second file until later, so both are read. Otherwise a fresh sign-in is missed.
    """
    best = []
    for source in firefox_profiles():
        folder = os.path.join(TOOLS, "session-" + uuid.uuid4().hex)
        os.makedirs(folder)
        try:
            for end in ("", "-wal"):
                if os.path.isfile(source + end):
                    shutil.copyfile(source + end, os.path.join(folder, "c.sqlite" + end))
            base = sqlite3.connect(os.path.join(folder, "c.sqlite"))
            try:
                rows = base.execute("select host, path, isSecure, expiry, name, value, originAttributes from moz_cookies "
                                    "where host = ? or host like ?", (site, "%." + site)).fetchall()
            finally:
                base.close()
        except (OSError, sqlite3.Error):
            continue
        finally:
            shutil.rmtree(folder, ignore_errors=True)
        lines = []
        for host, path, secure, expiry, name, value, group in rows:
            if group or re.search(r"[\t\r\n]", "%s%s%s%s" % (host, path, name, value)):
                continue  # other groups are for separate Firefox containers
            expiry = int(expiry or 0)
            expiry = expiry // 1000 if expiry > 10 ** 11 else expiry  # newer versions count in thousandths
            lines.append("\t".join([host, "TRUE" if host.startswith(".") else "FALSE", path, "TRUE" if secure else "FALSE", str(expiry), name, value]))
        login = KNOWN_SIGNINS.get(site, ("", ""))[1]
        if login and any("\t%s\t" % login in l for l in lines):
            return lines
        best = best or lines
    return best


def signed_in(site):
    """Whether the chosen sign-in covers one of the known sites. None when that can't be told."""
    if site not in KNOWN_SIGNINS or not signin_ready():
        return None
    if db["settings"]["signin"] == "firefox":
        lines = firefox_cookies(site)
    else:
        with open(COOKIES, encoding="utf-8", errors="replace") as f:
            lines = [l.replace("#HttpOnly_", "", 1) for l in f if l.replace("#HttpOnly_", "", 1).split("\t")[0].lstrip(".").endswith(site)]
    return any("\t%s\t" % KNOWN_SIGNINS[site][1] in l for l in lines)


def do_signin_check(body):
    return {"sites": [[name, signed_in(site)] for site, (name, _) in KNOWN_SIGNINS.items()]}


class SignIn:
    """Options that let the download tool use the person's sign-in for a link, if they allowed it."""

    def __init__(self, url):
        self.url, self.args, self.copy = url, [], None

    def __enter__(self):
        if not signin_ready() or site_of(self.url) not in wants_signin:
            return self.args
        # The tool writes to the file it is given, so it gets one of its own, which is removed afterwards.
        copy = os.path.join(TOOLS, "session-%s.txt" % uuid.uuid4().hex)
        if db["settings"]["signin"] == "file":
            self.copy = copy
            shutil.copyfile(COOKIES, copy)
        else:
            lines = firefox_cookies(cookie_site(self.url))
            if not lines:
                self.args = ["--cookies-from-browser", "firefox"]
                return self.args
            self.copy = copy
            with open(copy, "w", encoding="utf-8", newline="\n") as f:
                f.write("# Netscape HTTP Cookie File\n" + "\n".join(lines) + "\n")
        self.args = ["--cookies", self.copy]
        return self.args

    def __exit__(self, *_):
        if self.copy and os.path.exists(self.copy):
            os.remove(self.copy)


def run_tool(url, options, timeout):
    """Run the download tool once, and again with the person's sign-in if the site turns out to want one."""
    while True:
        with SignIn(url) as extra:
            r = subprocess.run([tool("yt-dlp"), "--ignore-config", "--no-warnings", "--no-playlist", "--encoding", "utf-8"] + extra + options + ["--", url],
                               capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout, creationflags=NO_WINDOW)
        if r.returncode and signin_ready() and site_of(url) not in wants_signin and SIGNED_OUT.search(r.stderr.decode("utf-8", "replace")):
            wants_signin.add(site_of(url))
            continue
        return r


def do_signin(body):
    choice = body.get("choice")
    if choice == "file":
        text = str(body.get("text", ""))
        if not re.search(r"^[^#\n][^\t\n]*\t(?:TRUE|FALSE)\t[^\t\n]*\t(?:TRUE|FALSE)\t\d+\t", text, re.M):
            raise Problem("That isn't a cookies file. It has to be in the Netscape cookies.txt format.")
        with open(COOKIES, "w", encoding="utf-8", newline="\n") as f:
            f.write(text.replace("\r\n", "\n"))
    elif choice in ("firefox", "off"):
        if choice == "firefox" and WINDOWS and not (glob.glob(os.path.join(os.environ.get("APPDATA", ""), "Mozilla", "Firefox", "Profiles", "*")) or
                glob.glob(os.path.join(os.environ.get("LOCALAPPDATA", ""), "Packages", "Mozilla.Firefox*"))):
            raise Problem("Firefox wasn't found on this computer. Install it, sign in to the site there, then try again.")
        if os.path.exists(COOKIES):
            os.remove(COOKIES)
    else:
        raise Problem("Choose how to sign in.")
    with lock:
        db["settings"]["signin"] = choice
        found_streams.clear()
        again = [v["id"] for v in db["items"] if choice != "off" and not v["thumb"] and v["url"] and site_of(v["url"]) in wants_signin]
        for v in db["items"]:
            v["looked"] = 0
            if v["id"] in again:
                v["status"] = "pending"
        save()
    for vid in again:
        pool.submit(fetch_preview, vid)
    return {"ok": True}


def ask_downloader(url):
    """The download tool can often find a picture and title where the page itself gives none."""
    if not tool("yt-dlp"):
        return {}
    r = run_tool(url, ["--playlist-items", "1", "--socket-timeout", "20", "-J"], 90)
    d = json.loads(r.stdout.decode("utf-8", "replace") or "{}") or {}
    d = (d.get("entries") or [d])[0] or {}
    return {k: d.get(f) or "" for k, f in (("title", "title"), ("description", "description"),
                                          ("author", "uploader"), ("image", "thumbnail"))}


def store_thumb(body):
    ext = image_type(body)
    if not ext:
        raise Problem("That is not a picture this app can use.")
    name = "%s.%s" % (uuid.uuid4().hex, ext)
    with open(os.path.join(THUMBS, name), "wb") as f:
        f.write(body)
    return name


def fetch_preview(vid):
    with lock:
        v = next((v for v in db["items"] if v["id"] == vid), None)
        if not v:
            return
        url = v["url"]
    info, thumb = {}, ""
    try:
        path = urllib.parse.urlsplit(url).path
        if path.lower().endswith(AUDIO_EXT + VIDEO_EXT):
            info = {"title": urllib.parse.unquote(path.rsplit("/", 1)[-1].rsplit(".", 1)[0])}
        elif path.lower().endswith(PHOTO_EXT):
            info = {"title": urllib.parse.unquote(path.rsplit("/", 1)[-1].rsplit(".", 1)[0]), "image": url}
        else:
            info = lookup(url)
            if not info["image"]:
                try:
                    more = ask_downloader(url)
                    info.update({k: info[k] or more.get(k, "") for k in ("title", "description", "author", "image")})
                except Exception:
                    pass
        if info.get("image"):
            # Keep a local copy, because many sites' image addresses expire.
            thumb = store_thumb(get(info["image"], 60_000_000 if info["image"] == url else 15_000_000)[0])
    except Exception:
        pass
    with lock:
        # Only fill gaps, so anything typed by hand stays.
        for k in ("title", "description", "author"):
            v[k] = v[k] or info.get(k, "")
        v["thumb"] = v["thumb"] or thumb
        if info.get("kind"):
            v["kind"] = info["kind"]
        v["status"] = "ready" if v["title"] or v["thumb"] else "failed"
        save()


# ---------- playing inside the app ----------

EMBEDS = [
    (r"(?:www\.)?vimeo\.com/(?:.*/)?(\d+)", "https://player.vimeo.com/video/%s"),
    (r"(?:www\.)?streamable\.com/(?:e/)?(\w+)$", "https://streamable.com/e/%s"),
    (r"(?:www\.)?bitchute\.com/video/([\w-]+)", "https://www.bitchute.com/embed/%s"),
    (r"(?:www\.)?bilibili\.com/video/(BV\w+)", "https://player.bilibili.com/player.html?bvid=%s"),
    (r"(?:www\.)?loom\.com/share/(\w+)", "https://www.loom.com/embed/%s"),
    (r"(?:www\.)?ted\.com/talks/(\w+)", "https://embed.ted.com/talks/%s"),
    (r"(?:www\.)?archive\.org/details/([\w.-]+)", "https://archive.org/embed/%s"),
    (r"(?:www\.)?coub\.com/view/(\w+)", "https://coub.com/embed/%s"),
    (r"(?:www\.)?rutube\.ru/video/(\w+)", "https://rutube.ru/play/embed/%s"),
    (r"(?:www\.|m\.)?ok\.ru/video/(\d+)", "https://ok.ru/videoembed/%s"),
    (r"(?:[\w-]+\.)?wistia\.com/medias/(\w+)", "https://fast.wistia.net/embed/iframe/%s"),
    (r"(?:www\.)?nicovideo\.jp/watch/(\w+)", "https://embed.nicovideo.jp/watch/%s"),
    (r"(?:www\.)?instagram\.com/(?:[\w.]+/)?(?:p|reels?|tv)/([\w-]+)", "https://www.instagram.com/p/%s/embed"),
    (r"drive\.google\.com/file/d/([\w-]+)", "https://drive.google.com/file/d/%s/preview"),
    (r"podcasts\.apple\.com/(.+)", "https://embed.podcasts.apple.com/%s"),
    (r"(?:www\.)?dailymotion\.com/video/(\w+)", "https://www.dailymotion.com/embed/video/%s"),
    (r"(?:www\.)?tiktok\.com/.*/video/(\d+)", "https://www.tiktok.com/embed/v2/%s"),
    (r"open\.spotify\.com/(?:intl-\w+/)?((?:track|album|playlist|episode|show)/\w+)", "https://open.spotify.com/embed/%s"),
]


def read_players(text):
    """Check a players file: {"players": [{"pattern": "...", "embed": "https://...%s"}]}"""
    out = []
    for p in json.loads(text)["players"]:
        if re.compile(p["pattern"]).groups != 1 or not re.fullmatch(r"https://[^%]*%s[^%]*", p["embed"]):
            raise ValueError("bad entry")
        out.append((p["pattern"], p["embed"]))
    return out


def extra_players():
    """Players added on this computer only. See docs/players.md."""
    try:
        with open(PLAYERS, encoding="utf-8") as f:
            return read_players(f.read())
    except (OSError, ValueError, KeyError, TypeError, re.error):
        return []


def do_players(body):
    try:
        found = read_players(str(body.get("text", "")))
    except (ValueError, KeyError, TypeError, re.error):
        raise Problem("That is not a players file this app can read.")
    with open(PLAYERS, "w", encoding="utf-8") as f:
        json.dump({"players": [{"pattern": p, "embed": e} for p, e in found]}, f, indent=2)
    return {"count": len(found)}


def known_embed(url):
    if x_id(url):
        return "https://platform.twitter.com/embed/Tweet.html?dnt=true&id=" + x_id(url)
    yt = youtube_id(url)
    if yt:
        return "https://www.youtube.com/embed/%s?enablejsapi=1" % yt
    if reddit_post(url):
        return "https://embed.reddit.com/%s/?embed=true" % reddit_post(url)
    if host_of(url).endswith("soundcloud.com"):
        return "https://w.soundcloud.com/player/?visual=true&url=" + urllib.parse.quote(url, safe="")
    if re.search(r"(?:^|\.)facebook\.com$", host_of(url)) and re.search(r"/(?:videos?|watch|reel)\b", url):
        return "https://www.facebook.com/plugins/video.php?href=" + urllib.parse.quote(url, safe="")
    if host_of(url).endswith("mixcloud.com"):
        return "https://player-widget.mixcloud.com/widget/iframe/?feed=" + urllib.parse.quote(urllib.parse.urlsplit(url).path, safe="")
    bare = re.sub(r"^https?://", "", url, flags=re.I)
    for pattern, target in EMBEDS + extra_players():
        m = re.match(pattern, bare, re.I)
        if m:
            return target % m.group(1)
    return None


def page_embed(url):
    """Ask the page itself for its embeddable player."""
    text, final = get_text(url)
    page = PageInfo()
    page.feed(text)
    site = ".".join(host_of(final).split(".")[-2:])
    plain = html.unescape(text).replace("\\/", "/")
    # Most video sites describe their player for search engines, or offer it as code to paste into other pages.
    labelled = re.findall(r'"embedUrl"\s*:\s*"([^"]+)"', plain, re.I)
    labelled += re.findall(r'itemprop=["\']embedURL["\'][^>]*?(?:content|href)=["\']([^"\']+)', plain, re.I)
    shared = [u for u in re.findall(r'<iframe[^>]+?src=["\']((?:https?:)?//[^"\']+)', plain, re.I)
              if site in u.split("/")[2] and re.search(r"embed", u, re.I)]
    options = labelled[:1] + shared[:1] + [page.first("twitter:player"),
               page.first("og:video:secure_url", "og:video:url", "og:video")]
    if page.oembed:
        try:
            m = re.search(r'<iframe[^>]+src=["\']([^"\']+)', oembed(urllib.parse.urljoin(final, page.oembed)).get("html", ""))
            options.insert(0, html.unescape(m.group(1)) if m else "")
        except Exception:
            pass
    for o in options:
        o = urllib.parse.urljoin(final, o) if o else ""
        if o.startswith("https://") and not o.lower().endswith(".swf"):
            return o
    return None


finding = threading.BoundedSemaphore(4)  # the tool is heavy to start, so a few at a time is quicker overall
found_streams = {}  # (link, quality) -> (token, when), so reopening a video is instant
streams = collections.OrderedDict()  # token -> what a video needs to be fetched


def do_stream(body):
    """Find the video itself with the download tool, for sites whose own player can't be used here."""
    with lock:
        url, quality = find(body.get("id"))["url"], db["settings"]["quality"]
    if not tool("yt-dlp"):
        raise Problem("This needs the download tools.")
    if not url:
        raise Problem("This has no link.")
    key = (url, quality)
    with lock:
        known = found_streams.get(key)
        if known and not body.get("fresh") and known[0] in streams and time.time() - known[1] < 1200:
            return {"type": "media", "src": "/stream/%s/0" % known[0]}
    direct = re.fullmatch(r"https?://v\.redd\.it/(\w+)/?(?:\?.*)?", url)
    if direct:
        token = uuid.uuid4().hex
        with lock:
            streams[token] = {"urls": ["https://v.redd.it/%s/HLSPlaylist.m3u8" % direct.group(1)], "headers": {"User-Agent": UA}}
            found_streams[key] = (token, time.time())
        return {"type": "media", "src": "/stream/%s/0" % token}
    ok = "[protocol^=http][protocol!*=dash]"
    finding.acquire()
    try:
        r = run_tool(leads_to(url) if reddit_short(url) and "v.redd.it" not in url else url, [
            "--playlist-items", "1", "--socket-timeout", "20", "-S", "res:%d,hdr:SDR,vcodec:h264,proto:https" % quality,  # HDR looks too strong on most screens
            "-f", "b[ext=mp4]%s/b%s/b[protocol^=m3u8]/bv[protocol^=m3u8]/ba%s" % (ok, ok, ok), "-J"], 75)
    except subprocess.TimeoutExpired:
        raise Problem("The site took too long to answer.")
    finally:
        finding.release()
    try:
        d = json.loads(r.stdout.decode("utf-8", "replace")) or {}
        found = d = (d.get("entries") or [d])[0]
        d = (d.get("requested_downloads") or [d])[0]
        source = d["url"]
        if d.get("acodec") in (None, "none") and "m3u8" in str(d.get("protocol")) and d.get("manifest_url"):
            source = d["manifest_url"]  # picture and sound are separate here, and only this list has both
    except (ValueError, KeyError, TypeError, IndexError):
        lines = [l[6:].strip() for l in r.stderr.decode("utf-8", "replace").splitlines() if l.startswith("ERROR:")]
        raise Problem(friendly_error(url, lines[-1] if lines else "No video was found on that page."))
    headers = {k: v for k, v in (d.get("http_headers") or {}).items() if k.lower() in ("user-agent", "referer", "origin", "accept-language")}
    keep_details(body.get("id"), found)
    if d.get("cookies"):
        headers["Cookie"] = "; ".join(re.findall(r"(?:^|; )(?!(?:Domain|Path|Expires|Secure|HttpOnly|SameSite)\b)([^=;]+=[^;]*)", d["cookies"]))
    token = uuid.uuid4().hex
    with lock:
        streams[token] = {"urls": [source], "headers": headers}
        found_streams[key] = (token, time.time())
        while len(streams) > 200:
            streams.popitem(last=False)
    return {"type": "media", "src": "/stream/%s/0" % token}


def keep_details(vid, found):
    """While looking for a video, the tool also learns its picture and words. Use them where the card has none."""
    with lock:
        v = next((v for v in db["items"] if v["id"] == vid), None)
        if not v:
            return
        if x_id(v["url"]) and v["title"].startswith("Post by @") and found.get("title"):
            v["title"] = str(found["title"])[:200]
        for k, f in (("title", "title"), ("description", "description"), ("author", "uploader")):
            v[k] = v[k] or str(found.get(f) or "")
        need = not v["thumb"] and found.get("thumbnail")
        save()

    def picture():
        try:
            name = store_thumb(get(found["thumbnail"], 15_000_000)[0])
        except Exception:
            return  # the page takes a frame from the video instead
        with lock:
            v["thumb"] = v["thumb"] or name
            save()
    if need:
        pool.submit(picture)


def do_looked(body):
    """Remember that a picture was looked for, so that posts without one aren't tried on every start."""
    with lock:
        find(body.get("id"))["looked"] = int(time.time())
        save()
    return {"ok": True}


def friendly_error(url, text):
    x, reddit = x_id(url), reddit_post(url) or reddit_short(url)
    tried = signin_ready() and site_of(url) in wants_signin
    if (x or reddit) and tried and (SIGNED_OUT.search(text) or "No video" in text) and signed_in(cookie_site(url)) is False:
        name = "X" if x else "Reddit"
        return ("You're not signed in to %s in Firefox. Sign in there, then open this again." % name if db["settings"]["signin"] == "firefox" else
                "Your cookies file has no sign-in for %s. Choose a newer one in Settings." % name)
    if x and "No video" in text:
        # X answers the same for a post without a video and for one it hides from people who aren't signed in.
        return ("No video was found in this post." if tried else
                "X found no video for the app. That is also what it says about age-restricted posts, which need you to be signed in.")
    if reddit and "No media" in text:
        return "There is no video in this post."
    if SIGNED_OUT.search(text) or (reddit and re.search(r"403|IP address", text)):
        name = "X" if x else "Reddit" if reddit else "This site"
        return (name + " didn't accept the sign-in. Sign in there again in Firefox, or choose a new cookies file in Settings." if tried else
                name + " only shows this to people who are signed in.")
    return text[:400]


def rewrite_playlist(text, base, stream):
    """Point the pieces of an HLS video back at this app, which knows the headers they need."""
    token, seen = stream["token"], {u: i for i, u in enumerate(stream["urls"])}

    def local(address):
        full = urllib.parse.urljoin(base, address)
        if not re.match(r"https?://", full, re.I):
            return address
        if full not in seen:
            seen[full] = len(stream["urls"])
            stream["urls"].append(full)
        # Browsers go by the ending to tell what kind of piece it is.
        end = re.search(r"\.(m3u8|ts|m4s|mp4|aac|m4a|vtt|key)$", urllib.parse.urlsplit(full).path.lower())
        return "/stream/%s/%d%s" % (token, seen[full], end.group(0) if end else "")

    out = []
    for line in text.splitlines():
        if line.startswith("#"):
            line = re.sub(r'URI="([^"]+)"', lambda m: 'URI="%s"' % local(m.group(1)), line)
        elif line.strip():
            line = local(line.strip())
        out.append(line)
    return "\n".join(out) + "\n"


def page_audio(text, base):
    """The sound file of a page that is about one recording, or None."""
    if re.search(r"<video\b|og:video|\bm4v\s*:", text, re.I):
        return None
    plain, end = html.unescape(text).replace("\\/", "/"), r"\.(?:m4a|mp3|aac|ogg|oga|opus|wav|flac)(?:\?[^\"'\s<>]*)?"
    for pattern in (r"<(?:audio|source)\b[^>]*?\bsrc=[\"']([^\"']+%s)[\"']" % end,
                    # Players set up by a script list their files as  m4a: "https://..."
                    r"\b(?:m4a|mp3|oga|ogg|wav|flac|audio|file|src)[\"']?\s*:\s*[\"']((?:https?:)?//[^\"'\s]+%s)[\"']" % end,
                    r"og:audio(?::secure_url|:url)?[\"'][^>]*?content=[\"']([^\"']+)"):
        m = re.search(pattern, plain, re.I)
        if m:
            found = urllib.parse.urljoin(base, m.group(1))
            return found if re.match(r"https?://", found) else None
    return None


def player_labels(text):
    """Title and description as jPlayer, a common audio player, labels them on the page."""
    def inside(name):
        m = re.search(r"""<(\w+)[^>]*(?:class=["'][^"']*\bjp-%s\b|aria-label=["']%s["'])[^>]*>(.*?)</\1>""" % (name, name), text, re.S | re.I)
        words = re.sub(r"<br\s*/?>|</p>", "\n", m.group(2), flags=re.I) if m else ""
        return html.unescape(re.sub(r"<[^>]+>", "", words)).strip()
    return {"title": re.sub(r"\s+", " ", inside("title")), "description": inside("description")}


def framing_blocked(url):
    """True only when the site plainly says its player may not be shown in other apps."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=8) as r:
            headers = r.headers
    except urllib.error.HTTPError as e:
        headers = e.headers
    except Exception:
        return False
    policy = " ".join(headers.get_all("Content-Security-Policy") or [])
    m = re.search(r"frame-ancestors([^;]*)", policy, re.I)
    if m:
        return not {"*", "http:", "http://*"} & set(m.group(1).split())
    return bool(headers.get("X-Frame-Options"))


def do_player(body):
    with lock:
        v = find(body.get("id"))
        url, src = v["url"], v["embed"]
    if not url:
        return {"type": "none"}
    if urllib.parse.urlsplit(url).path.lower().endswith(AUDIO_EXT + VIDEO_EXT):
        return {"type": "media", "src": url}
    if not src:
        try:
            src = known_embed(leads_to(url) if reddit_short(url) else url)
            if not src and not reddit_short(url):
                src = page_embed(url)
                if src and framing_blocked(src):
                    src = None
        except Exception:
            src = None
        if src:
            with lock:
                v["embed"] = src
                save()
    if not src and not reddit_short(url):
        try:
            text, final = get_text(url)
            sound = page_audio(text, final)
        except Exception:
            sound = None
        if sound:
            token = uuid.uuid4().hex
            with lock:
                streams[token] = {"urls": [sound], "headers": {"User-Agent": UA, "Referer": final}}
                if v["kind"] != "audio":
                    v["kind"] = "audio"
                    save()
            return {"type": "media", "kind": "audio", "src": "/stream/%s/0" % token}
    if not src:
        return {"type": "none"}
    path = urllib.parse.urlsplit(src).path.lower()
    return {"type": "media" if path.endswith(AUDIO_EXT + VIDEO_EXT) else "embed", "src": src}


# ---------- downloads ----------

YTDLP = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/"
FFMPEG = "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/"
FFMPEG_ZIP = "ffmpeg-master-latest-win64-gpl.zip"
tools = {"busy": False, "text": "", "error": ""}
jobs, procs = {}, {}
downloads = ThreadPoolExecutor(max_workers=2)


def tool(name):
    local = os.path.join(TOOLS, name + (".exe" if WINDOWS else ""))
    return local if os.path.isfile(local) else shutil.which(name)


def fetch_checked(base, name, sums, label):
    """Download one file and make sure it is exactly what its makers published."""
    listing = get_text(base + sums)[0]
    want = next((l.split()[0].lower() for l in listing.splitlines()
                 if len(l.split()) == 2 and l.split()[1].lstrip("*") == name), None)
    if not want:
        raise Problem("Could not verify %s, so it was not installed." % label)
    part, digest, done = os.path.join(TOOLS, name + ".part"), hashlib.sha256(), 0
    req = urllib.request.Request(base + name, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        while True:
            chunk = r.read(1 << 18)
            if not chunk:
                break
            f.write(chunk)
            digest.update(chunk)
            done += len(chunk)
            tools["text"] = "Getting %s: %d%%" % (label, done * 100 // total if total else 0)
    if digest.hexdigest() != want:
        os.remove(part)
        raise Problem("The %s download did not match its published checksum, so it was not installed." % label)
    return part


def install_tools(update):
    try:
        if update or not tool("yt-dlp"):
            os.replace(fetch_checked(YTDLP, "yt-dlp.exe", "SHA2-256SUMS", "yt-dlp"), os.path.join(TOOLS, "yt-dlp.exe"))
        if not (tool("ffmpeg") and tool("ffprobe")):
            part = fetch_checked(FFMPEG, FFMPEG_ZIP, "checksums.sha256", "FFmpeg")
            tools["text"] = "Unpacking FFmpeg"
            with zipfile.ZipFile(part) as z:
                for n in z.namelist():
                    base = n.rsplit("/", 1)[-1]
                    if base in ("ffmpeg.exe", "ffprobe.exe"):
                        with z.open(n) as a, open(os.path.join(TOOLS, base + ".part"), "wb") as b:
                            shutil.copyfileobj(a, b)
                        os.replace(os.path.join(TOOLS, base + ".part"), os.path.join(TOOLS, base))
            os.remove(part)
        with lock:
            bare = [v for v in db["items"] if not v["thumb"] and v["kind"] in ("video", "gif") and v["url"] and not v["clipOf"]]
            for v in bare:
                v["status"] = "pending"
                pool.submit(fetch_preview, v["id"])
    except Problem as e:
        tools["error"] = str(e)
    except Exception as e:
        tools["error"] = "Could not get the download tools: %s" % e
    finally:
        tools.update(busy=False, text="")


def do_tools(body):
    if not WINDOWS:
        raise Problem("Install yt-dlp and ffmpeg with your system's package manager.")
    with lock:
        if tools["busy"]:
            return {"ok": True}
        if jobs and any(j["state"] != "error" for j in jobs.values()):
            raise Problem("Wait for the current downloads to finish first.")
        tools.update(busy=True, text="Starting", error="")
    threading.Thread(target=install_tools, args=(bool(body.get("update")),), daemon=True).start()
    return {"ok": True}


def tools_ready():
    return bool(tool("yt-dlp") and tool("ffmpeg"))


def do_download(body):
    with lock:
        v = find(body.get("id"))
        if not tools_ready() and not is_image(v):
            raise Problem("The download tools are not installed yet.")
        if not v["url"]:
            raise Problem("This came from your computer, so there is nothing to download.")
        if v["clipOf"]:
            raise Problem("Clips are made from a downloaded video, not downloaded themselves.")
        if jobs.get(v["id"], {}).get("state") in ("queued", "running"):
            return {"ok": True}
        jobs[v["id"]] = {"state": "queued", "pct": 0, "error": ""}
    downloads.submit(run_download, v["id"])
    return {"ok": True}


def tagged_files(folder, tag):
    try:
        return [os.path.join(folder, n) for n in os.listdir(folder) if tag in n]
    except OSError:
        return []


def run_download(vid):
    with lock:
        job = jobs.get(vid)
        v = next((v for v in db["items"] if v["id"] == vid), None)
        if not job or not v:
            jobs.pop(vid, None)
            return
        job["state"] = "running"
        url, kind = v["url"], v["kind"]
        folder, quality = db["settings"]["downloadDir"], db["settings"]["quality"]
    tag = "[zv-%s]" % vid[:12]
    error, last, raw_error = "", "", ""
    if is_image(v):
        # A picture is simply fetched; the video tool has nothing to do.
        try:
            os.makedirs(folder, exist_ok=True)
            body = get(url, 200_000_000)[0]
            if not image_type(body):
                raise Problem("That link no longer leads to a picture.")
            name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", v["title"])[:90].strip(" .") or "Picture"
            path = os.path.join(folder, "%s %s.%s" % (name, tag, image_type(body)))
            with open(path, "wb") as f:
                f.write(body)
            with lock:
                v["file"] = path
                jobs.pop(vid, None)
                save()
        except Exception as e:
            job.update(state="error", error=str(e)[:400])
        return
    signin = SignIn(url)
    try:
        os.makedirs(folder, exist_ok=True)
        cmd = [tool("yt-dlp"), "--ignore-config", "--no-playlist", "--newline", "--progress", "--no-mtime",
               "--windows-filenames", "--socket-timeout", "30", "--encoding", "utf-8",
               "--progress-template", "download:ZP %(progress._percent_str)s",
               "--ffmpeg-location", os.path.dirname(tool("ffmpeg")),
               *signin.__enter__(), "-P", folder, "-o", "%(title).90B " + tag + ".%(ext)s"]
        if kind == "audio":
            cmd += ["-f", "ba/b", "-S", "acodec:aac"]
        else:
            cmd += ["-f", "bv*+ba/b", "-S", "res:%d,hdr:SDR,vcodec:h264,acodec:aac,ext" % quality, "--merge-output-format", "mp4"]
        p = subprocess.Popen(cmd + ["--", url], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
        procs[vid] = p
        for raw in p.stdout:
            line = raw.decode("utf-8", "replace").strip()
            m = re.match(r"ZP\s+([\d.]+)%", line)
            if m:
                job["pct"] = int(float(m.group(1)))
            elif line.startswith("ERROR:"):
                raw_error = line[6:].strip()
                last = friendly_error(url, raw_error)
        if p.wait():
            error = last or "The download did not finish."
    except Exception as e:
        error = str(e)
    finally:
        signin.__exit__()
    procs.pop(vid, None)
    if error and not job.get("cancelled") and signin_ready() and site_of(url) not in wants_signin and SIGNED_OUT.search(raw_error):
        wants_signin.add(site_of(url))
        return run_download(vid)
    files = tagged_files(folder, tag)
    done = [f for f in files if not re.search(r"\.(part|ytdl|temp|jpg|webp|png)$|\.f[\w-]+\.\w+$|\.part-|\.temp\.", f)]
    with lock:
        gone = job.get("cancelled") or v not in db["items"]
        if not error and done and not gone:
            v["file"] = max(done, key=os.path.getsize)
            jobs.pop(vid, None)
            save()
            return
        if gone:
            jobs.pop(vid, None)
        else:
            job.update(state="error", error=(error or "No file was saved.")[:400])
    for f in files:
        if f != v["file"]:
            try:
                os.remove(f)
            except OSError:
                pass


# ---------- clips ----------
# A clip is a separate file with its own card, so it does not depend on the original afterwards.

def do_clip(body):
    try:
        start, end = round(float(body.get("start")), 2), round(float(body.get("end")), 2)
    except (TypeError, ValueError):
        raise Problem("Set a start and an end first.")
    if not (0 <= start < end < 1e6) or end - start < 0.2:
        raise Problem("The end has to come after the start.")
    with lock:
        src = find(body.get("id"))
        if not (src["file"] and os.path.isfile(src["file"])):
            raise Problem("Download this first, then make clips from it.")
        v = dict(ITEM, id=uuid.uuid4().hex, url=src["url"], site=src["site"], author=src["author"], kind=src["kind"],
                 title=str(body.get("title", "")).strip()[:200] or src["title"] + " (clip)", tags=list(src["tags"]),
                 added=int(time.time()), clipOf=src["id"], start=start, end=end, profile=src.get("profile", ""), edit=src["edit"], color=src["color"],
                 thumb=src["thumb"] if src["kind"] == "audio" else "")
        start_clip(v)
        db["items"].insert(0, v)
        save()
    return {"id": v["id"]}


def do_remake(body):
    with lock:
        start_clip(find(body.get("id")))
    return {"ok": True}


def start_clip(v):
    if not tool("ffmpeg"):
        raise Problem("Clips need the download tools. You can get them in Settings.")
    if jobs.get(v["id"], {}).get("state") in ("queued", "running"):
        return
    jobs[v["id"]] = {"state": "queued", "pct": 0, "error": ""}
    downloads.submit(run_clip, v["id"])


def run_clip(vid):
    with lock:
        job = jobs.get(vid)
        v = next((v for v in db["items"] if v["id"] == vid), None)
        if not job or not v:
            jobs.pop(vid, None)
            return
        job["state"] = "running"
        src = next((s for s in db["items"] if s["id"] == v["clipOf"]), None)
        source, folder = src["file"] if src else "", db["settings"]["downloadDir"]
    audio, length = v["kind"] == "audio", v["end"] - v["start"]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", v["title"])[:90].strip(" .") or "Clip"
    out = os.path.join(folder, "%s [zv-%s].%s" % (name, vid[:12], "m4a" if audio else "mp4"))
    error, last, thumb = "", "", ""
    try:
        if not source or not os.path.isfile(source):
            raise Problem("The original video is no longer downloaded.")
        os.makedirs(folder, exist_ok=True)
        cmd = [tool("ffmpeg"), "-v", "error", "-nostdin", "-nostats", "-progress", "pipe:1", "-y",
               "-ss", str(v["start"]), "-i", source, "-t", "%.2f" % length, "-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k"]
        if audio:
            cmd += ["-vn"]
        else:
            cmd += ["-map", "0:v:0", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast",
                    "-crf", "18", "-pix_fmt", "yuv420p"]
        p = subprocess.Popen(cmd + ["-sn", "-dn", "-movflags", "+faststart", out], stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
        procs[vid] = p
        for raw in p.stdout:
            line = raw.decode("utf-8", "replace").strip()
            m = re.match(r"out_time_us=(\d+)", line)
            if m:
                job["pct"] = min(99, int(int(m.group(1)) / 10000 / length))
            elif line and not re.match(r"\w+=", line):
                last = line
        if p.wait():
            error = last or "The clip could not be made."
        elif not audio and not v["thumb"]:
            r = subprocess.run([tool("ffmpeg"), "-v", "error", "-nostdin", "-i", out, "-frames:v", "1", "-vf",
                                "scale='min(960,iw)':-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-"],
                               capture_output=True, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
            thumb = store_thumb(r.stdout) if image_type(r.stdout) else ""
    except Exception as e:
        error = str(e)
    procs.pop(vid, None)
    with lock:
        cancelled = job.get("cancelled")
        if not error and not cancelled and v in db["items"]:
            v["file"], v["thumb"] = out, v["thumb"] or thumb
            jobs.pop(vid, None)
            save()
            return
        if cancelled or v not in db["items"]:
            jobs.pop(vid, None)
            if v in db["items"]:
                db["items"].remove(v)
                for pl in db["playlists"]:
                    pl["refs"] = [r for r in pl["refs"] if r != "v:" + vid]
                save()
        else:
            job.update(state="error", error=error[:400])
    if os.path.exists(out) and out != v["file"]:
        try:
            os.remove(out)
        except OSError:
            pass


def do_cancel(body):
    vid = body.get("id")
    with lock:
        job = jobs.get(vid)
        if not job:
            return {"ok": True}
        job["cancelled"] = True
        p = procs.get(vid)
        if job["state"] != "running":
            jobs.pop(vid)
    if p:
        if WINDOWS:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True, creationflags=NO_WINDOW)
        else:
            p.kill()
    return {"ok": True}


def do_delete_file(body):
    with lock:
        v = find(body.get("id"))
        if v["linked"]:
            raise Problem("This is your own file, so the app won't delete it.")
        shared = any(o is not v and o["file"] == v["file"] for o in db["items"])  # a copy in another profile uses it too
        if v["file"] and not shared and os.path.exists(v["file"]):
            try:
                os.remove(v["file"])
            except OSError:
                raise Problem("The file is in use. Close its player, then try again.")
        v["file"] = ""
        save()
    return {"ok": True}


# ---------- photos ----------

PHOTO_EXT = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp")
FILE_KINDS = dict({e: "photo" for e in PHOTO_EXT}, **{e: "audio" for e in AUDIO_EXT}, **{e: "video" for e in VIDEO_EXT + (".mkv",)})
FILE_KINDS[".gif"] = "gif"
photos = {}


def scan_photos():
    found = {}
    with lock:
        folders = list(dict.fromkeys(f for p in db["profiles"] for f in p.get("folders", [])))
    for root in folders:
        for path, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if not d.startswith((".", "$"))]
            for n in names:
                if n.lower().endswith(PHOTO_EXT) and not n.startswith("."):
                    full = os.path.join(path, n)
                    try:
                        when = int(os.path.getmtime(full))
                    except OSError:
                        continue
                    pid = hashlib.sha1(os.path.normcase(full).encode("utf-8", "replace")).hexdigest()[:32]
                    found.setdefault(pid, {"id": pid, "name": n, "folders": [], "when": when, "path": full})["folders"].append(root)
    photos.clear()
    photos.update(found)


def photo_list():
    made = set(os.listdir(PHOTO_THUMBS))
    with lock:
        own = set(this_profile().get("folders", []))
    rows = sorted((p for p in list(photos.values()) if own.intersection(p["folders"])), key=lambda p: (-p["when"], p["name"]))
    return [{"id": p["id"], "name": p["name"], "folder": next(f for f in p["folders"] if f in own), "when": p["when"],
             "small": "%s-%d.jpg" % (p["id"], p["when"]) in made} for p in rows]


def do_scan(body):
    scan_photos()
    return {"photos": photo_list()}


def do_photo_thumb(body):
    p = photos.get(body.get("id"))
    data = base64.b64decode(body.get("data", ""))
    if p and image_type(data) == "jpg":
        with open(os.path.join(PHOTO_THUMBS, "%s-%d.jpg" % (p["id"], p["when"])), "wb") as f:
            f.write(data)
    return {"ok": True}


PICKER = """import sys, tkinter as tk
from tkinter import filedialog
r = tk.Tk(); r.withdraw(); r.attributes("-topmost", True)
sys.stdout.buffer.write((filedialog.askdirectory(parent=r, title="Choose a folder") or "").encode("utf-8"))
"""


def do_pick(body):
    """Show the normal folder window. The page asks for a typed path if it can't open."""
    try:
        r = subprocess.run([sys.executable, "-c", PICKER], capture_output=True, creationflags=NO_WINDOW)
    except OSError:
        return {"typed": True}
    if r.returncode:
        return {"typed": True}
    return {"path": os.path.normpath(r.stdout.decode("utf-8")) if r.stdout else ""}


FILE_PICKER = """import sys, tkinter as tk
from tkinter import filedialog
r = tk.Tk(); r.withdraw(); r.attributes("-topmost", True)
kinds = [("Videos, audio and photos", sys.argv[1]), ("All files", "*.*")]
found = filedialog.askopenfilenames(parent=r, title="Choose videos, audio or photos", filetypes=kinds)
sys.stdout.buffer.write("\\n".join(found).encode("utf-8"))
"""


def do_pick_files(body):
    try:
        r = subprocess.run([sys.executable, "-c", FILE_PICKER, " ".join("*" + e for e in FILE_KINDS)],
                           capture_output=True, creationflags=NO_WINDOW)
    except OSError:
        return {"typed": True}
    if r.returncode:
        return {"typed": True}
    return add_files([os.path.normpath(p) for p in r.stdout.decode("utf-8").splitlines() if p], True, body.get("playlist"))


def do_add_paths(body):
    paths = [os.path.expanduser(p.strip().strip('"')) for p in str(body.get("text", "")).splitlines() if p.strip()]
    return add_files(paths, True, body.get("playlist"))


def add_files(paths, linked, playlist=None, names=None):
    """Make cards for files. A linked file stays where it is and is never deleted by the app."""
    added, dupes, skipped = [], 0, []
    with lock:
        have = {os.path.normcase(v["file"]) for v in mine("items") if v["file"]}
        for path in paths:
            name = (names or {}).get(path) or os.path.basename(path)
            kind = FILE_KINDS.get(os.path.splitext(path)[1].lower())
            if not kind or not os.path.isabs(path) or not os.path.isfile(path):
                skipped.append(name)
            elif os.path.normcase(path) in have:
                dupes += 1
            else:
                have.add(os.path.normcase(path))
                added.append(dict(ITEM, id=uuid.uuid4().hex, title=os.path.splitext(name)[0], site="Your computer",
                                  tags=[], kind=kind, file=path, linked=linked, added=int(time.time())))
        if added:
            db["items"][:0] = added
            if playlist:
                find(playlist, "playlists")["refs"] += ["v:" + v["id"] for v in added]
            save()
    return {"added": len(added), "duplicates": dupes, "skipped": skipped, "ids": [v["id"] for v in added]}


def folder_arg(body):
    path = os.path.expanduser(str(body.get("path", "")).strip().strip('"'))
    if not os.path.isabs(path) or not os.path.isdir(path):
        raise Problem("That folder could not be found.")
    return os.path.normpath(path)


def do_add_folder(body):
    path = folder_arg(body)
    with lock:
        folders = this_profile().setdefault("folders", [])
        if path not in folders:
            folders.append(path)
            save()
    return do_scan({})


def do_remove_folder(body):
    with lock:
        this_profile()["folders"] = [f for f in this_profile().get("folders", []) if f != body.get("path")]
        save()
    return do_scan({})


# ---------- list, playlists, layouts, settings ----------

def do_add(body):
    links = parse_links(str(body.get("text", "")))
    added, dupes, ids = [], 0, []
    with lock:
        seen = {same_key(v["url"]): v["id"] for v in mine("items") if not v["clipOf"]}
        for url, note in links:
            key = same_key(url)
            if key in seen:
                dupes += 1
                ids.append(seen[key])
                continue
            seen[key] = uuid.uuid4().hex
            ids.append(seen[key])
            added.append(dict(ITEM, id=seen[key], url=url, site=host_of(url), note=note, tags=[],
                              kind=guess_kind(url), status="pending", added=int(time.time())))
        if added:
            db["items"][:0] = added
            if body.get("playlist"):
                find(body["playlist"], "playlists")["refs"] += ["v:" + v["id"] for v in added]
            save()
    for v in added:
        pool.submit(fetch_preview, v["id"])
    return {"added": len(added), "duplicates": dupes, "ids": ids[:50]}


def do_add_image(body):
    """Keep a copy of a picture that was dragged in from a web page."""
    src, name = str(body.get("src", "")), ""
    web = bool(re.match(r"https?://", src, re.I))
    if web:
        with lock:
            have = next((v for v in mine("items") if v["url"] and same_key(v["url"]) == same_key(src)), None)
        if have:
            return {"added": 0, "duplicates": 1, "skipped": [], "ids": [have["id"]]}
        name = os.path.splitext(urllib.parse.unquote(urllib.parse.urlsplit(src).path).rsplit("/", 1)[-1])[0]
    try:
        if web:
            data = get(src, 100_000_000)[0]
        else:
            data = base64.b64decode(re.fullmatch(r"data:image/[\w.+-]+;base64,(.+)", src, re.S).group(1))
    except Exception:
        raise Problem("That website didn't give the app the picture. Save it to your computer, then drop the file here.")
    ext = image_type(data)
    if not ext:
        raise Problem("That isn't a kind of picture the app can keep.")
    title = re.sub(r"\s+", " ", str(body.get("title") or "")).strip()[:200] or name or "Picture"
    folder = db["settings"]["downloadDir"]
    os.makedirs(folder, exist_ok=True)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", title)[:90].strip(" .") or "Picture"
    path = os.path.join(folder, "%s [zv-%s].%s" % (stem, uuid.uuid4().hex[:12], ext))
    with open(path, "wb") as f:
        f.write(data)
    with lock:
        result = add_files([path], False, body.get("playlist") or None)
        for vid in result["ids"]:
            v = find(vid)
            v["title"] = title
            if web:
                v["url"], v["site"] = src, host_of(src)
        save()
    return result


def clean_tags(tags):
    out = []
    for t in tags:
        t = re.sub(r"\s+", " ", str(t)).strip(" #")[:40]
        if t and t.lower() not in [o.lower() for o in out]:
            out.append(t)
    return out


def do_update(body):
    image, thumb = str(body.get("image") or "").strip(), None
    if image:
        try:
            thumb = store_thumb(get(image, 15_000_000)[0])
        except Exception:
            raise Problem("Couldn't get a picture from that image address.")
    elif body.get("frame"):
        thumb = store_thumb(base64.b64decode(body["frame"]))
    with lock:
        v = find(body.get("id"))
        for k in ("title", "description", "note"):
            if k in body:
                v[k] = str(body[k]).strip()
        for k in ("fav", "watched"):
            if k in body:
                v[k] = bool(body[k])
        if isinstance(body.get("color"), int) and 0 <= body["color"] <= 200:
            v["color"] = body["color"]
        if body.get("kind") in ("video", "audio", "gif", "photo"):
            v["kind"] = body["kind"]
        if "tags" in body:
            v["tags"] = clean_tags(body["tags"])
        if thumb:
            v["thumb"] = thumb
        if v["status"] == "failed" and (v["title"] or v["thumb"]):
            v["status"] = "ready"
        save()
    return {"ok": True}


def do_tag(body):
    with lock:
        for vid in body.get("ids", []):
            v = find(vid)
            v["tags"] = clean_tags(v["tags"] + body.get("tags", []))
        save()
    return {"ok": True}


def do_retry(body):
    with lock:
        v = find(body.get("id"))
        v["status"] = "pending"
        save()
    pool.submit(fetch_preview, v["id"])
    return {"ok": True}


def do_delete(body):
    if body.get("file") and not find(body.get("id"))["linked"]:
        do_delete_file(body)
    do_cancel(body)
    with lock:
        v = find(body.get("id"))
        ref = "v:" + v["id"]
        # Remember playlist places too, so Undo brings everything back.
        places = [(p["id"], p["refs"].index(ref)) for p in db["playlists"] if ref in p["refs"]]
        trash[v["id"]] = (db["items"].index(v), v, places)
        db["items"].remove(v)
        for p in db["playlists"]:
            p["refs"] = [r for r in p["refs"] if r != ref]
        save()
    return {"ok": True}


def do_restore(body):
    with lock:
        hit = trash.pop(body.get("id"), None)
        if hit:
            db["items"].insert(hit[0], hit[1])
            for pid, at in hit[2]:
                for p in db["playlists"]:
                    if p["id"] == pid:
                        p["refs"].insert(at, "v:" + hit[1]["id"])
            save()
    return {"ok": True}


def named(body):
    name = str(body.get("name", "")).strip()[:80]
    if not name:
        raise Problem("Give it a name first.")
    return name


def refs_arg(body):
    return [r for r in body.get("refs", []) if isinstance(r, str) and re.fullmatch(r"[vp]:[0-9a-f]{32}", r)]


def do_playlist(body):
    """Create, rename, add to, or reorder a playlist."""
    with lock:
        if body.get("id"):
            p = find(body["id"], "playlists")
        else:
            p = {"id": uuid.uuid4().hex, "name": named(body), "refs": []}
            db["playlists"].append(p)
        if "name" in body and p["id"] != "shelf":
            p["name"] = named(body)
        if "refs" in body:
            p["refs"] = list(dict.fromkeys(refs_arg(body)))
        if "add" in body:
            p["refs"] = list(dict.fromkeys(p["refs"] + refs_arg({"refs": body["add"]})))
        save()
    return {"id": p["id"]}


def do_delete_playlist(body):
    with lock:
        db["playlists"].remove(find(body.get("id"), "playlists"))
        save()
    return {"ok": True}


def do_layout(body):
    name, panels = named(body), []
    for p in body.get("panels", [])[:40]:
        if refs_arg({"refs": [p.get("ref")]}):
            at = float(p.get("time") or 0)
            panels.append(dict({k: float(p[k]) for k in "xywh"}, ref=p["ref"],
                               time=round(at, 2) if 0 <= at < 1e7 else 0, paused=bool(p.get("paused")),
                               screen=min(max(int(p.get("screen") or 0), 0), 7)))
            sound = p.get("sound")
            if isinstance(sound, dict):
                panels[-1]["sound"] = {"volume": min(max(float(sound.get("volume", 1)), 0), 1), "muted": bool(sound.get("muted"))}
            panels[-1]["loop"] = "off" if p.get("loop") == "off" else bool(p.get("loop"))  # False = whatever the setting says
            angle = float(p.get("angle") or 0)
            panels[-1]["angle"] = angle % 360 if abs(angle) < 1e6 else 0
            panels[-1]["rate"] = min(max(float(p.get("rate") or 1), 0.25), 4)
    # One entry for each window the layout covers: where it was on the desktop.
    # cx and cy are its middle in real pixels, which tells which monitor it was on.
    screens = [{k: float(s[k]) for k in ("x", "y", "w", "h", "cx", "cy") if k in "xywh" or s.get(k) is not None} for s in body.get("screens", [])[:8]]
    if not panels:
        raise Problem("There is nothing on the page to save.")
    with lock:
        same = next((l for l in mine("layouts") if l["name"].lower() == name.lower()), None)
        if same:
            same.update(panels=panels, screens=screens)
            saved = same
        else:
            saved = {"id": uuid.uuid4().hex, "name": name, "panels": panels, "screens": screens}
            db["layouts"].append(saved)
        save()
        return {"id": saved["id"]}


def do_rename_layout(body):
    name = named(body)
    with lock:
        l = find(body.get("id"), "layouts")
        if any(o is not l and o["name"].lower() == name.lower() for o in mine("layouts")):
            raise Problem("Another saved page already has that name.")
        l["name"] = name
        save()
    return {"ok": True}


def do_delete_layout(body):
    with lock:
        db["layouts"].remove(find(body.get("id"), "layouts"))
        save()
    return {"ok": True}


# Lowest, highest and usual value of each adjustment.
ADJUST = {"light": (30, 170, 100), "contrast": (30, 170, 100), "warm": (-100, 100, 0), "sharp": (0, 100, 0), "blur": (0, 100, 0), "tilt": (-45, 45, 0)}


def clean_edit(e):
    """How a picture or video is to be shown. None when that is as it is."""
    out = {}
    for k, (low, high, usual) in ADJUST.items():
        n = e.get(k)
        if isinstance(n, (int, float)) and low <= n <= high and n != usual:
            out[k] = n
    if e.get("rot") in (90, 180, 270):
        out["rot"] = e["rot"]
    for k in ("fx", "fy"):
        if e.get(k) == -1:
            out[k] = -1
    if e.get("bg") in ("keep", "white", "black"):
        out["bg"] = e["bg"]
    if isinstance(e.get("bgTol"), (int, float)) and 1 <= e["bgTol"] <= 100:
        out["bgTol"] = e["bgTol"]
    if e.get("bgAll") is True:
        out["bgAll"] = True
    c = e.get("crop")
    if isinstance(c, dict) and all(isinstance(c.get(k), (int, float)) for k in "xywh"):
        x, y = min(max(c["x"], 0), .98), min(max(c["y"], 0), .98)
        w, h = min(max(c["w"], .02), 1 - x), min(max(c["h"], .02), 1 - y)
        if w < .999 or h < .999:
            out["crop"] = {"x": x, "y": y, "w": w, "h": h}
    return out or None


def do_edit(body):
    """Keep how something is cropped and adjusted. The file itself never changes."""
    ref, e = str(body.get("ref", "")), body.get("edit") if isinstance(body.get("edit"), dict) else {}
    color = e.get("color") if isinstance(e.get("color"), (int, float)) and 0 <= e["color"] <= 200 else 100
    with lock:
        if ref.startswith("v:"):
            find(ref[2:]).update(edit=clean_edit(e), color=color)
        elif photos.get(ref[2:]):
            kept = dict(clean_edit(e) or {}, **({"color": color} if color != 100 else {}))
            edits = db.setdefault("photoEdits", {})
            edits.pop(ref[2:], None)
            if kept:
                edits[ref[2:]] = kept
        else:
            raise Problem("That picture can't be found.")
        save()
    return {"ok": True}


def do_profile(body):
    """Switch to a profile, or make, rename or delete one, or move items to one."""
    with lock:
        def profile(pid):
            hit = next((p for p in db["profiles"] if p["id"] == pid), None)
            if not hit:
                raise Problem("That profile no longer exists.")
            return hit

        what = body.get("do")
        if what in ("new", "rename"):
            name = named(body)
            if any(p["name"].lower() == name.lower() and (what == "new" or p["id"] != body.get("id")) for p in db["profiles"]):
                raise Problem("Another profile already has that name.")
        if what == "rename":
            profile(body.get("id"))["name"] = name
        elif what == "delete":
            p = profile(body.get("id"))
            if p["id"] == using():
                raise Problem("Switch to another profile first.")
            if any(v.get("profile", "") == p["id"] for v in db["items"]):
                raise Problem("That profile still has items in it. Move or remove them first.")
            for k in ("playlists", "layouts"):
                db[k] = [v for v in db[k] if v.get("profile", "") != p["id"]]
            db["profiles"].remove(p)
        elif what == "move":
            to, ids = profile(body.get("id"))["id"], set(body.get("ids", []))
            ids |= {v["id"] for v in db["items"] if v["clipOf"] in ids}  # clips go with their video
            for v in db["items"]:
                if v["id"] in ids:
                    v["profile"] = to
            for p in db["playlists"]:
                if p.get("profile", "") != to:
                    p["refs"] = [r for r in p["refs"] if r[2:] not in ids]
        else:
            if what == "new":
                to = {"id": uuid.uuid4().hex, "name": name, "folders": []}
                db["profiles"].append(to)
            else:
                to = profile(body.get("id"))
            db["profile"] = to["id"]
            save()
            return {"id": to["id"]}
        save()
    return {"ok": True}


def do_adopt(body):
    """Copy things from other profiles into this one. A copy uses the same file."""
    now, places, source, fresh = using(), {}, "", []
    with lock:
        names = {p["id"]: p["name"] for p in db["profiles"]}
        for ref in refs_arg(body)[:200]:
            if ref.startswith("p:"):
                p = photos.get(ref[2:])
                if not p:
                    continue
                if set(p["folders"]) & set(this_profile().get("folders", [])):
                    places[ref] = ref
                    continue
                have = next((v for v in mine("items") if v["file"] and os.path.normcase(v["file"]) == os.path.normcase(p["path"])), None)
                vid = have["id"] if have else (add_files([p["path"]], True)["ids"] or [None])[0]
                if vid:
                    places[ref] = "v:" + vid
                    kept = db.get("photoEdits", {}).get(ref[2:])
                    if kept and not have:
                        find(vid).update(edit=clean_edit(kept), color=kept.get("color", 100))
                continue
            v = next((v for v in db["items"] if v["id"] == ref[2:]), None)
            if not v:
                continue
            if v.get("profile", "") == now:
                places[ref] = ref
                continue
            source = names.get(v.get("profile", ""), "")
            have = next((o for o in mine("items") if (v["file"] and o["file"] == v["file"]) or
                         (v["url"] and not v["clipOf"] and not o["clipOf"] and o["url"] and same_key(o["url"]) == same_key(v["url"]))), None)
            if not have:
                have = dict(v, id=uuid.uuid4().hex, profile=now, added=int(time.time()), tags=list(v["tags"]), fav=False, watched=False)
                db["items"].insert(0, have)
                fresh.append(v["id"])
                if have["status"] == "pending":
                    pool.submit(fetch_preview, have["id"])
            places[ref] = "v:" + have["id"]
        save()
    return {"places": places, "from": source, "copied": fresh}


def do_settings(body):
    with lock:
        if body.get("quality") in (480, 720, 1080, 2160):
            db["settings"]["quality"] = body["quality"]
        if isinstance(body.get("showAll"), bool):
            db["settings"]["showAll"] = body["showAll"]
        if body.get("open") in ("workspace", "here"):
            db["settings"]["open"] = body["open"]
        if body.get("drag") in ("picture", "outline"):
            db["settings"]["drag"] = body["drag"]
        if body.get("fits") in range(1, 1000):
            db["settings"]["fits"] = int(body["fits"])
        if isinstance(body.get("loop"), bool):
            db["settings"]["loop"] = body["loop"]
        if body.get("bg") in ("off", "white", "black", "both"):
            db["settings"]["bg"] = body["bg"]
        if body.get("bgTol") in range(1, 101):
            db["settings"]["bgTol"] = int(body["bgTol"])
        if isinstance(body.get("front"), bool):
            db["settings"]["front"] = body["front"]
        if isinstance(body.get("cardColors"), bool):
            db["settings"]["cardColors"] = body["cardColors"]
        if isinstance(body.get("dblclick"), bool):
            db["settings"]["dblclick"] = body["dblclick"]
        if body.get("corners") in (0, 8, 18):
            db["settings"]["corners"] = body["corners"]
        if body.get("player") in ("site", "app"):
            db["settings"]["player"] = body["player"]
        if isinstance(body.get("view"), dict):
            view = body["view"]
            offs = view.get("offs") if isinstance(view.get("offs"), dict) else {}
            db["settings"]["view"] = {"mode": view.get("mode") if view.get("mode") in ("details", "pictures", "names") else "details",
                                      "size": min(max(int(view.get("size") or 260), 90), 640), "hide": bool(view.get("hide")),
                                      "off": [k for k in ("video", "gif", "audio", "photo") if k in (view.get("off") or [])],
                                      # The same choice for the other tabs, by tab.
                                      "offs": {str(name)[:100]: [k for k in ("video", "gif", "audio", "photo") if k in off]
                                               for name, off in list(offs.items())[:300] if isinstance(off, list) and off}}
        if "theme" in body:
            t = body["theme"]
            if t is not None:
                colors = [str(c) for c in t.get("colors", [])]
                if len(colors) != 5 or not all(re.fullmatch(r"#[0-9a-fA-F]{6}", c) for c in colors):
                    raise Problem("Those colors could not be saved.")
                t = {"name": str(t.get("name", "Custom"))[:40], "colors": colors}
            db["settings"]["theme"] = t
        if body.get("path"):
            db["settings"]["downloadDir"] = folder_arg(body)
        save()
    return {"ok": True}


def do_open_downloads(body):
    folder = db["settings"]["downloadDir"]
    os.makedirs(folder, exist_ok=True)
    if WINDOWS:
        os.startfile(folder)
    return {"ok": True}


def do_import(body):
    try:
        return {"added": import_old(folder_arg(body))}
    except (OSError, ValueError, KeyError):
        raise Problem("That list could not be read.")


handoffs = {}


def do_window(body):
    """Open another app window, passing along what its workspace should show."""
    token = secrets.token_hex(8)
    handoffs[token] = dict({k: body[k] for k in ("as", "bounds", "layout", "home") if body.get(k)}, panels=body.get("panels", [])[:40],
                           profile=body.get("profile", using()))
    url = "http://127.0.0.1:%d/?w=%s" % (serving[0], token)
    open_window(url)
    return {"url": url}


def do_handoff(body):
    return handoffs.pop(body.get("token"), {})


def do_state(body):
    with lock:
        items = [dict({k: v[k] for k in v if k not in ("file", "embed")}, hasFile=bool(v["file"]) and os.path.isfile(v["file"]), image=is_image(v))
                 for v in mine("items")]
        # Copied as text while locked, so nothing changes halfway through sending it.
        return json.loads(json.dumps({"items": items, "playlists": mine("playlists"), "shelf": shelf(), "layouts": mine("layouts"), "folders": this_profile().get("folders", []),
                "photoEdits": db.get("photoEdits", {}), "profile": using(), "profiles": [{"id": p["id"], "name": p["name"]} for p in db["profiles"]],
                "settings": db["settings"], "jobs": jobs, "tools": dict(tools, ready=tools_ready()),
                "version": current_version(), "phone": dict(phone, on=bool(db["settings"].get("phone")), host=(db["settings"].get("phone") or {}).get("host", ""),
                                                           installed=bool(tailscale()), startup=WINDOWS and os.path.exists(startup_shortcut())), "players": len(extra_players()), "signin": signin_ready() and db["settings"]["signin"] or "off", "hasPassword": bool(password_record().get("hash"))}))


# ---------- updates ----------
# The newest version is whatever VERSION says on the main branch.

APP_FILES = re.compile(r"(?:VERSION|z_video_shelf\.py|Set up Z Video Shelf\.bat|README\.md|CHANGELOG\.md|LICENSE|ui/[\w.-]+|docs/[\w./-]+)")
NEEDED = {"VERSION", "z_video_shelf.py", "ui/index.html", "ui/app.js", "ui/style.css", "ui/icon.ico", "ui/icon.png"}


def version_key(text):
    m = re.fullmatch(r"\s*(\d+)\.(\d+)\.(\d+)\s*", text)
    if not m:
        raise Problem("The version number could not be read.")
    return tuple(map(int, m.groups()))


def current_version():
    try:
        with open(os.path.join(HERE, "VERSION"), encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return "0.0.0"


def do_check_update(body):
    try:
        latest = get_text("https://raw.githubusercontent.com/%s/main/VERSION" % REPO)[0].strip()
    except Exception:
        raise Problem("Couldn't reach GitHub to check for updates.")
    return {"current": current_version(), "latest": latest, "newer": version_key(latest) > version_key(current_version())}


def unpack_update(blob):
    """Return {path: contents} from GitHub's zip, refusing anything incomplete or broken."""
    files = {}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        for n in z.namelist():
            path = n.split("/", 1)[-1]  # GitHub puts everything in one top folder
            if APP_FILES.fullmatch(path) and ".." not in path and not n.endswith("/"):
                files[path] = z.read(n)
    if not NEEDED <= set(files):
        raise Problem("The update is incomplete, so nothing was changed.")
    try:
        compile(files["z_video_shelf.py"], "z_video_shelf.py", "exec")
    except (SyntaxError, ValueError):
        raise Problem("The update has an error in it, so nothing was changed.")
    return files


def write_update(files, folder):
    """Replace the program's files, putting the old ones back if anything goes wrong."""
    backup = os.path.join(BASE, "previous-version")
    shutil.rmtree(backup, ignore_errors=True)
    changed = []
    try:
        for path, data in files.items():
            target, old = os.path.join(folder, *path.split("/")), os.path.join(backup, *path.split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            os.makedirs(os.path.dirname(old), exist_ok=True)
            existed = os.path.exists(target)
            if existed:
                shutil.copy2(target, old)
            with open(target + ".new", "wb") as f:
                f.write(data)
            os.replace(target + ".new", target)
            changed.append((target, old if existed else None))
    except OSError as e:
        for target, old in changed:
            shutil.copy2(old, target) if old else os.remove(target)
        raise Problem("The update could not be saved, so the old version was put back. %s" % e)


def do_update_app(body):
    if os.path.exists(os.path.join(HERE, ".git")):
        raise Problem("This copy is a Git checkout. Use “git pull” to update it.")
    with lock:
        if tools["busy"] or any(j["state"] in ("queued", "running") for j in jobs.values()):
            raise Problem("Wait for downloads and clips to finish first.")
    try:
        blob = get("https://github.com/%s/archive/refs/heads/main.zip" % REPO, 50_000_000)[0]
        files = unpack_update(blob)
    except Problem:
        raise
    except Exception:
        raise Problem("Couldn't get the update from GitHub. Nothing was changed.")
    new = files["VERSION"].decode("utf-8", "replace").strip()
    if version_key(new) <= version_key(current_version()):
        raise Problem("You already have the newest version.")
    write_update(files, HERE)
    threading.Thread(target=restart, daemon=True).start()
    return {"version": new}


def restart():
    time.sleep(1)  # let the reply reach the window first
    with lock:
        subprocess.Popen([quiet_python(), os.path.abspath(__file__), "--restarted=%d" % serving[0]], cwd=HERE,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os._exit(0)


# ---------- phone ----------
# The app itself only ever listens on this computer. Tailscale, a private network between the person's own devices,
# passes a phone's requests on to it, encrypted, and says whose device they come from.

PHONE_PORT = 8443
phone = {"busy": False, "visit": "", "error": ""}
phone_command = []
PHONE_MAY = {"state", "add", "update", "retry", "delete", "restore", "player", "stream", "download", "cancel", "delete-file",
             "looked", "scan", "photo-thumb", "playlist", "delete-playlist", "profile", "lock"}


def tailscale():
    places = [os.path.join(os.environ.get(k, "-"), "Tailscale", "tailscale.exe") for k in ("ProgramFiles", "ProgramFiles(x86)")]
    return next((p for p in places if os.path.isfile(p)), None) or shutil.which("tailscale")


def run_tailscale(*args, timeout=20):
    return subprocess.run([tailscale()] + list(args), capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout, creationflags=NO_WINDOW)


def phone_identity():
    """This computer's private address, and the account it belongs to."""
    if not tailscale():
        raise Problem("Tailscale isn't installed on this computer yet.")
    try:
        d = json.loads(run_tailscale("status", "--json").stdout.decode("utf-8", "replace"))
        me = d["Self"]
        name, login = me["DNSName"].rstrip("."), d["User"][str(me["UserID"])]["LoginName"]
    except (ValueError, KeyError, TypeError, subprocess.TimeoutExpired, OSError):
        name = login = ""
    if not name or not login or d.get("BackendState") != "Running":
        raise Problem("Tailscale is installed but not signed in. Open Tailscale, sign in, then try again.")
    return "%s:%d" % (name, PHONE_PORT), login


def start_phone():
    """Ask Tailscale to pass the private address on to this app. The first time, it wants approval on its website."""
    try:
        host, login = phone_identity()
        p = subprocess.Popen([tailscale(), "serve", "--bg", "--https=%d" % PHONE_PORT, "http://127.0.0.1:%d" % serving[0]],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
        phone_command[:] = [p]
        said = ""
        for raw in p.stdout:
            said += raw.decode("utf-8", "replace")
            m = re.search(r"https://login\.tailscale\.com/\S+", said)
            phone["visit"] = m.group(0) if m else ""
        if p.wait():
            if phone["visit"]:
                raise Problem("Tailscale is waiting for your approval. Approve it on its website, then turn this on again.")
            raise Problem("Tailscale said: " + (said.strip()[-300:] or "it could not share the app."))
        with lock:
            db["settings"]["phone"] = {"host": host, "login": login}
            save()
        phone.update(error="", visit="")
    except Problem as e:
        phone["error"] = str(e)
    except Exception as e:
        phone["error"] = "Could not turn on phone access: %s" % e
    finally:
        phone["busy"] = False


def resume_phone():
    """After the computer starts, Tailscale may need a little longer to connect than this app."""
    for _ in range(12):
        phone["busy"] = True
        start_phone()
        if not phone["error"] or not db["settings"].get("phone"):
            return
        time.sleep(15)


def do_phone(body):
    if body.get("on"):
        if not password_record().get("hash"):
            raise Problem("Set a password first. Phone access needs one.")
        if not phone["busy"]:
            phone.update(busy=True, visit="", error="")
            threading.Thread(target=start_phone, daemon=True).start()
        return {"ok": True}
    with lock:
        db["settings"].pop("phone", None)
        save()
    for p in phone_command:
        if p.poll() is None:
            p.kill()
    phone.update(busy=False, visit="", error="")
    try:
        if tailscale():
            run_tailscale("serve", "--https=%d" % PHONE_PORT, "off")
    except (OSError, subprocess.TimeoutExpired):
        pass  # requests are refused from now on in any case
    if WINDOWS and body.get("startup") is not False:
        start_with_windows(False)
    return {"ok": True}


def startup_shortcut():
    return os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Z Video Shelf.lnk")


def start_with_windows(on):
    if not WINDOWS:
        return
    if on:
        make_shortcut(startup_shortcut(), "--background")
    elif os.path.exists(startup_shortcut()):
        os.remove(startup_shortcut())


def do_startup(body):
    start_with_windows(bool(body.get("on")))
    return {"ok": True}


def do_quit(body):
    def leave():
        time.sleep(0.6)
        with lock:
            os._exit(0)
    threading.Thread(target=leave, daemon=True).start()
    return {"ok": True}


# ---------- password ----------
# This locks the app. It does not encrypt the files on disk.

sessions = set()
here = set()  # the ones for windows on this computer; phones have their own


def password_record():
    try:
        with open(LOCK_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def hash_password(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 400_000).hex()


def set_password(password):
    if password and len(password) < 4:
        raise Problem("Use at least 4 characters.")
    record = {"open": True}
    if password:
        salt = secrets.token_hex(16)
        record = {"salt": salt, "hash": hash_password(password, salt)}
    with open(LOCK_FILE, "w", encoding="utf-8") as f:
        json.dump(record, f)


wrong = {"count": 0, "until": 0}


def check_password(password):
    if time.time() < wrong["until"]:
        raise Problem("Too many wrong tries. Wait a minute, then try again.")
    r = password_record()
    if r.get("hash") and not hmac.compare_digest(hash_password(password, r["salt"]), r["hash"]):
        wrong["count"] += 1
        if wrong["count"] >= 8:
            wrong.update(count=0, until=time.time() + 60)
        time.sleep(0.8)
        raise Problem("That password isn't right.")
    wrong["count"] = 0


def new_session():
    token = secrets.token_urlsafe(32)
    sessions.add(token)
    return {"ok": True, "_cookie": token}


def do_setup(body):
    with lock:
        if password_record():
            raise Problem("A password choice was already made.")
        set_password(str(body.get("password", "")))
    return new_session()


def do_login(body):
    check_password(str(body.get("password", "")))
    return new_session()


def do_password(body):
    check_password(str(body.get("old", "")))
    if not body.get("password") and db["settings"].get("phone"):
        raise Problem("Turn off phone access first. It needs a password.")
    set_password(str(body.get("password", "")))
    sessions.clear()
    return new_session()


def do_lock(body):
    sessions.clear()
    return {"ok": True}


def lock_here():
    """Ask for the password again on this computer. A phone that is watching isn't interrupted."""
    sessions.difference_update(here)
    here.clear()


def do_opening(body):
    """The app was started again while it was still running in the background."""
    with lock:
        if windows["open"] <= 0:
            lock_here()
    return {"ok": True}


PUBLIC = {"/api/setup": do_setup, "/api/login": do_login, "/api/opening": do_opening}
ACTIONS = {"/api/" + k: f for k, f in {
    "state": do_state, "add": do_add, "add-image": do_add_image, "update": do_update, "tag": do_tag, "retry": do_retry, "delete": do_delete,
    "restore": do_restore, "player": do_player, "stream": do_stream, "signin": do_signin, "signin-check": do_signin_check, "looked": do_looked, "phone": do_phone, "startup": do_startup, "quit": do_quit, "close-window": lambda body: do_close_window(body), "spread": lambda body: do_spread(body), "desktop": lambda body: do_desktop(body), "tools": do_tools, "download": do_download, "cancel": do_cancel,
    "delete-file": do_delete_file, "players": do_players, "check-update": do_check_update,
    "update-app": do_update_app, "clip": do_clip, "remake": do_remake, "scan": do_scan, "photo-thumb": do_photo_thumb, "pick": do_pick, "pick-files": do_pick_files, "add-paths": do_add_paths,
    "add-folder": do_add_folder, "remove-folder": do_remove_folder, "playlist": do_playlist,
    "delete-playlist": do_delete_playlist, "profile": do_profile, "adopt": do_adopt, "edit": do_edit, "layout": do_layout, "delete-layout": do_delete_layout, "rename-layout": do_rename_layout,
    "settings": do_settings, "open-downloads": do_open_downloads, "import": do_import, "window": do_window, "handoff": do_handoff,
    "password": do_password, "lock": do_lock}.items()}


# ---------- web server ----------

STATIC = {"/": ("index.html", "text/html; charset=utf-8"), "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/style.css": ("style.css", "text/css; charset=utf-8"), "/icon.png": ("icon.png", "image/png"),
          "/favicon.ico": ("icon.ico", "image/x-icon"), "/phone": ("phone.html", "text/html; charset=utf-8"),
          "/phone.js": ("phone.js", "text/javascript; charset=utf-8"), "/phone.css": ("phone.css", "text/css; charset=utf-8"),
          "/phone-icon.png": ("phone-icon.png", "image/png"), "/phone.webmanifest": ("phone.webmanifest", "application/manifest+json")}
MEDIA_TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/webm",
               ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg",
               ".wav": "audio/wav", ".flac": "audio/flac", ".oga": "audio/ogg", ".ogv": "video/ogg", ".bmp": "image/bmp", ".avif": "image/avif", ".webp": "image/webp"}
CHUNK = 4 * 1024 * 1024
RUNNING = current_version()
windows = {"open": 0, "since": time.time() + 600}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body=b"", ctype="application/json; charset=utf-8", cache="no-store", extra=()):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        for k, val in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", cache),
                       ("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"),
                       ("Cross-Origin-Resource-Policy", "same-origin")) + tuple(extra):
            self.send_header(k, val)
        self.end_headers()
        self.wfile.write(body)

    def remote(self):
        """Whether this comes from the person's own phone, through Tailscale.

        Tailscale adds the account's name itself and removes any that a device tries to send. It sends none for visitors
        from the public internet, so those are refused even if the address were ever made public.
        """
        p = db["settings"].get("phone")
        if not p or self.server.server_port in media_ports or self.headers.get("Host") != p["host"]:
            return False
        return (hmac.compare_digest(self.headers.get("Tailscale-User-Login", "").encode("utf-8"), p["login"].encode("utf-8")) and
                self.headers.get("Origin") in (None, "https://" + p["host"]))

    def local(self):
        """Refuse requests that other websites try to send to this app."""
        if self.remote():
            return True
        port = self.server.server_port
        origin = self.headers.get("Origin")
        home = serving[0] if serving else port
        return self.headers.get("Host") == "127.0.0.1:%d" % port and origin in (None, "http://127.0.0.1:%d" % home)

    def end_headers(self):
        # Lets the app's own page, and no other, use pictures from videos that come through the media ports.
        origin = self.headers.get("Origin") if getattr(self, "headers", None) else None
        if origin and serving and origin == "http://127.0.0.1:%d" % serving[0]:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length")
            self.send_header("Vary", "Origin")
        super().end_headers()

    def unlocked(self):
        r = password_record()
        if r.get("open"):
            return not self.remote()
        c = SimpleCookie(self.headers.get("Cookie", "")).get("zvs")
        return bool(c and c.value in sessions)

    def do_GET(self):
        try:
            self.route_get()
        except (ConnectionError, TimeoutError):
            pass

    def route_get(self):
        if not self.local():
            return self.reply(403, {"error": "Not allowed"})
        path = urllib.parse.urlsplit(self.path).path
        if self.server.server_port in media_ports and not re.match(r"/(?:media|stream|events)\b", path):
            return self.reply(404, {"error": "Not found"})
        if path == "/" and self.remote():
            path = "/phone"
        if path in STATIC:
            name, ctype = STATIC[path]
            with open(os.path.join(UI, name), "rb") as f:
                return self.reply(200, f.read(), ctype)
        if path == "/api/ping":
            return self.reply(200, {"app": "z-video-shelf", "version": RUNNING})
        if path == "/api/auth":
            return self.reply(200, {"ports": [] if self.remote() else media_ports, "setup": not password_record(), "unlocked": bool(password_record()) and self.unlocked()})
        if path == "/events":
            return self.reply(404, {"error": "Not found"}) if self.remote() else self.stay_open()
        if not self.unlocked():
            return self.reply(401, {"error": "Locked"})
        m = re.fullmatch(r"/stream/([0-9a-f]{32})/(\d+)(?:\.\w+)?", path)
        if m:
            return self.relay(m.group(1), int(m.group(2)))
        m = re.fullmatch(r"/(thumbs|media|photo|photo-small)/([0-9a-f]{32})(\.\w+)?", path)
        if m:
            kind, key, ext = m.groups()
            if kind == "thumbs":
                return self.send_file(os.path.join(THUMBS, key + (ext or "")), "max-age=31536000, immutable")
            if kind == "media":
                with lock:
                    v = next((v for v in db["items"] if v["id"] == key), None)
                if v and v["file"]:
                    return self.send_file(v["file"])
            p = photos.get(key)
            if p and kind == "photo":
                return self.send_file(p["path"], "max-age=86400")
            if p and kind == "photo-small":
                return self.send_file(os.path.join(PHOTO_THUMBS, "%s-%d.jpg" % (key, p["when"])), "max-age=86400")
        self.reply(404, {"error": "Not found"})

    def relay(self, token, number):
        """Pass a site's video through, a piece at a time."""
        with lock:
            stream = streams.get(token)
            address = stream["urls"][number] if stream and number < len(stream["urls"]) else None
        if not address:
            return self.reply(404, {"error": "Not found"})
        headers, m = dict(stream["headers"]), re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if m:
            start = int(m.group(1))
            end = min(int(m.group(2) or start + CHUNK - 1), start + CHUNK - 1)
            headers["Range"] = m.group(0) if self.remote() else "bytes=%d-%d" % (start, end)
        try:
            r = urllib.request.urlopen(urllib.request.Request(address, headers=headers), timeout=25)
        except urllib.error.HTTPError as e:
            return self.reply(416 if e.code == 416 else 502, {"error": "The site answered %d." % e.code})
        except OSError:
            return self.reply(502, {"error": "The site did not answer."})
        with r:
            kind = r.headers.get_content_type().lower()
            if "mpegurl" in kind or urllib.parse.urlsplit(address).path.lower().endswith(".m3u8"):
                text = r.read(8_000_000).decode("utf-8", "replace")
                with lock:
                    stream["token"] = token
                    text = rewrite_playlist(text, r.geturl(), stream)
                return self.reply(200, text.encode("utf-8"), "application/vnd.apple.mpegurl")
            # Never pass on anything that a browser could run as a page of this app.
            self.send_response(r.status)
            piece = urllib.parse.urlsplit(address).path.lower()
            self.send_header("Content-Type", "video/mp2t" if piece.endswith(".ts") else
                             kind if re.fullmatch(r"(?:video|audio)/[\w.+-]+", kind) else
                             "application/octet-stream" if stream.get("token") else "video/mp4")
            for name in ("Content-Length", "Content-Range"):
                if r.headers.get(name):
                    self.send_header(name, r.headers[name])
            for k, val in (("Accept-Ranges", "bytes"), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
                           ("Content-Security-Policy", "sandbox"), ("Cross-Origin-Resource-Policy", "same-origin")):
                self.send_header(k, val)
            self.end_headers()
            shutil.copyfileobj(r, self.wfile, 1 << 17)

    def send_file(self, path, cache="no-store"):
        try:
            f = open(path, "rb")
        except OSError:
            return self.reply(404, {"error": "Not found"})
        with f:
            size = os.fstat(f.fileno()).st_size
            ctype = MEDIA_TYPES.get(os.path.splitext(path)[1].lower()) or mimetypes.guess_type(path)[0] or "application/octet-stream"
            m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if not m or not (m.group(1) or m.group(2)):
                self.send_response(200)
                start, length = 0, size
            else:
                if m.group(1):
                    start = int(m.group(1))
                    end = min(int(m.group(2) or size - 1), size - 1)
                else:
                    start, end = max(size - int(m.group(2)), 0), size - 1
                if start >= size or end < start:
                    return self.reply(416, extra=(("Content-Range", "bytes */%d" % size),))
                # Short pieces, so many videos can play at once without using up
                # the few connections a browser allows.
                length = end - start + 1 if self.remote() else min(end - start + 1, CHUNK)
                self.send_response(206)
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, start + length - 1, size))
            for k, val in (("Content-Type", ctype), ("Content-Length", str(length)), ("Accept-Ranges", "bytes"),
                           ("Cache-Control", cache), ("X-Content-Type-Options", "nosniff"),
                           ("Cross-Origin-Resource-Policy", "same-origin")):
                self.send_header(k, val)
            self.end_headers()
            f.seek(start)
            while length:
                block = f.read(min(length, 1 << 18))
                if not block:
                    break
                self.wfile.write(block)
                length -= len(block)

    def stay_open(self):
        """Each app window holds this open, so the program can stop when the last one closes."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        with lock:
            windows["open"] += 1
        try:
            seen = changes[0]
            while True:
                self.wfile.write(b"data: changed\n\n" if changes[0] != seen else b":\n\n")
                seen = changes[0]
                self.wfile.flush()
                # The window never sends anything here, so anything to read means it was closed.
                if select.select([self.connection], [], [], 2)[0]:
                    break
        except (OSError, ValueError):
            pass
        finally:
            with lock:
                windows["open"] -= 1
                windows["since"] = time.time()

    def do_POST(self):
        want = self.headers.get("X-Profile")
        asked.profile = "" if want == "main" else want
        try:
            self.route_post()
        except (ConnectionError, TimeoutError):
            pass

    def receive_file(self):
        """Save a file that was dropped on the window. The browser gives its contents, not where it is."""
        size = int(self.headers.get("Content-Length") or 0)
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", query.get("name", [""])[0])
        stem, ext = os.path.splitext(name)
        folder = db["settings"]["downloadDir"]
        os.makedirs(folder, exist_ok=True)
        problem = None
        if ext.lower() not in FILE_KINDS:
            problem = "The app can't play %s files." % (ext or "these")
        elif not size or size > shutil.disk_usage(folder).free - 200_000_000:
            problem = "There isn't enough space for that file." if size else "That file is empty."
        if problem:
            self.close_connection = True
            return self.reply(400, {"error": problem})
        path = os.path.join(folder, "%s [zv-%s]%s" % (stem[:90].strip(" .") or "File", uuid.uuid4().hex[:12], ext.lower()))
        left = size
        try:
            with open(path + ".part", "wb") as f:
                while left:
                    block = self.rfile.read(min(left, 1 << 20))
                    if not block:
                        raise ConnectionError
                    f.write(block)
                    left -= len(block)
            os.replace(path + ".part", path)
        except OSError:
            if os.path.exists(path + ".part"):
                os.remove(path + ".part")
            raise
        self.reply(200, add_files([path], False, query.get("playlist", [None])[0], {path: name}))

    def do_OPTIONS(self):
        # Asked before a request for part of a video, for some kinds of request.
        if not self.local():
            return self.reply(403, {"error": "Not allowed"})
        self.send_response(204)
        self.send_header("Access-Control-Allow-Headers", "Range")
        self.send_header("Access-Control-Allow-Methods", "GET")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def route_post(self):
        # The special header can't be sent by another website without permission, which it never gets.
        if self.server.server_port in media_ports:
            return self.reply(404, {"error": "Not found"})
        if urllib.parse.urlsplit(self.path).path == "/api/upload":
            if not self.local() or not self.headers.get("X-Z-Video-Shelf"):
                return self.reply(403, {"error": "Not allowed"})
            if not self.unlocked():
                return self.reply(401, {"error": "Locked"})
            return self.receive_file()
        if not self.local() or self.headers.get_content_type() != "application/json":
            return self.reply(403, {"error": "Not allowed"})
        size = int(self.headers.get("Content-Length") or 0)
        if size > 30_000_000:
            return self.reply(413, {"error": "That is too large."})
        raw = self.rfile.read(size)
        name = self.path[5:]
        if self.remote() and name != "login" and name not in PHONE_MAY:
            return self.reply(403, {"error": "That can only be done on the computer."})
        action = PUBLIC.get(self.path)
        if not action:
            if not self.unlocked():
                return self.reply(401, {"error": "Locked"})
            action = ACTIONS.get(self.path)
        if not action:
            return self.reply(404, {"error": "Not found"})
        try:
            body = json.loads(raw)
            if self.remote() and name == "lock":
                c = SimpleCookie(self.headers.get("Cookie", "")).get("zvs")
                sessions.discard(c.value if c else "")
                return self.reply(200, {"ok": True})
            result = action(body)
        except Problem as e:
            return self.reply(400, {"error": str(e)})
        except Exception as e:
            return self.reply(500, {"error": "Something went wrong: %s" % e})
        extra = ()
        if "_cookie" in result:
            result = dict(result)
            if not self.remote():
                here.add(result["_cookie"])
            extra = (("Set-Cookie", "zvs=%s; HttpOnly; SameSite=Strict; Path=/%s" % (
                result.pop("_cookie"), "; Secure; Max-Age=43200" if self.remote() else "")),)
        self.reply(200, result, extra=extra)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64
    # On Windows this option would let two copies share one port.
    allow_reuse_address = not WINDOWS


# ---------- starting and stopping ----------

# Windows lets the graphics card draw some videos by itself, a few at a time. Those skip the browser's colors, and the
# card's own video "improvements" and HDR can make them far too strong. These have the browser draw every video.
PLAIN_COLORS = ["--disable_direct_composition_video_overlays", "--disable_vp_auto_hdr", "--disable_vp_super_resolution"]


def card_colors():
    try:  # this may be a second start, which hasn't loaded the library
        with open(os.path.join(BASE, "library.json"), encoding="utf-8") as f:
            return json.load(f)["settings"].get("cardColors") is True
    except (OSError, ValueError, KeyError, AttributeError):
        return False


def open_window(url):
    """Open the app in its own window: no tabs, no address bar, separate from normal browsing."""
    places = [os.environ.get(k, "") for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for exe in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
        for place in places:
            full = os.path.join(place, exe)
            if place and os.path.isfile(full):
                subprocess.Popen([full, "--app=" + url, "--user-data-dir=" + os.path.join(BASE, "window"),
                                  "--no-first-run", "--no-default-browser-check", "--disable-sync",
                                  "--autoplay-policy=no-user-gesture-required", "--window-size=1360,860"] + ([] if card_colors() else PLAIN_COLORS))
                return
    webbrowser.open(url)


def alert(text):
    if WINDOWS:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, text, "Z Video Shelf", 0x10)
    else:
        print(text)


def tell_opening(port):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        opener.open(urllib.request.Request("http://127.0.0.1:%d/api/opening" % port, b"{}", {"Content-Type": "application/json"}), timeout=3).close()
    except Exception:
        pass  # an older copy is still running


def already_running(port):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open("http://127.0.0.1:%d/api/ping" % port, timeout=1) as r:
            return json.loads(r.read()).get("app") == "z-video-shelf"
    except Exception:
        return False


APP_ID = "ZVideoShelf.App"
def room(r):
    return max(0, r[2] - r[0]) * max(0, r[3] - r[1])


def front_page(hwnd, places):
    """Whether a window is clearly smaller than another that it is over."""
    a = places[hwnd]
    return any(h != hwnd and room(a) < .85 * room(b) and min(a[2], b[2]) - max(a[0], b[0]) > 20 and min(a[3], b[3]) - max(a[1], b[1]) > 20
               for h, b in places.items())


def share_monitors(points, monitors):
    """Which monitor each window goes on: the nearest, but each its own while there are enough."""
    if not monitors or not points:
        return []

    def far(p, m):
        return ((p[0] - (m[0] + m[2]) / 2) ** 2 + (p[1] - (m[1] + m[3]) / 2) ** 2) ** 0.5

    if len(points) > min(len(monitors), 6):
        return [min(monitors, key=lambda m: far(p, m)) for p in points]
    return list(min(itertools.permutations(monitors[:6], len(points)), key=lambda ms: sum(map(far, points, ms))))


WINDOW_TITLE = re.compile(r"(?:(?:Page|Workspace) \d+(?:, screen \d+)? - )?Z Video Shelf")


class Taskbar:
    """Gives our windows their own taskbar button and icon.

    The windows are drawn by Edge or Chrome, so Windows would otherwise show that browser's icon.
    """

    def __init__(self):
        import ctypes
        from ctypes import wintypes as w
        self.c, self.w = ctypes, w

        class Guid(ctypes.Structure):
            _fields_ = [("a", w.DWORD), ("b", w.WORD), ("c", w.WORD), ("d", ctypes.c_ubyte * 8)]

        class Key(ctypes.Structure):
            _fields_ = [("group", Guid), ("number", w.DWORD)]

        class Value(ctypes.Structure):
            _fields_ = [("type", ctypes.c_ushort), ("pad", ctypes.c_ushort * 3), ("text", ctypes.c_wchar_p),
                        ("rest", ctypes.c_void_p)]

        def guid(text):
            return Guid.from_buffer_copy(uuid.UUID(text).bytes_le)

        self.Key, self.Value = Key, Value
        self.store_id = guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99")
        self.app_group = guid("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3")
        self.user, self.shell = ctypes.WinDLL("user32"), ctypes.WinDLL("shell32")
        ctypes.WinDLL("ole32").CoInitialize(None)
        self.callback = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        self.user.EnumWindows.argtypes = [self.callback, w.LPARAM]
        self.user.IsWindowVisible.argtypes = [w.HWND]
        self.user.GetClassNameW.argtypes = self.user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
        self.user.LoadImageW.argtypes = [w.HINSTANCE, w.LPCWSTR, w.UINT, ctypes.c_int, ctypes.c_int, w.UINT]
        self.user.LoadImageW.restype = w.HANDLE
        self.user.SendMessageTimeoutW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM, w.UINT, w.UINT,
                                                  ctypes.POINTER(ctypes.c_size_t)]
        self.shell.SHGetPropertyStoreForWindow.argtypes = [w.HWND, ctypes.c_void_p, ctypes.c_void_p]
        self.shell.SHGetPropertyStoreFromParsingName.argtypes = [w.LPCWSTR, ctypes.c_void_p, ctypes.c_int,
                                                                 ctypes.c_void_p, ctypes.c_void_p]
        icon = os.path.join(UI, "icon.ico")
        # 1 = an icon, 0x10 = from a file. The numbers in icons are Windows' names for small and big.
        self.icons = {0: self.user.LoadImageW(None, icon, 1, 32, 32, 0x10),
                      1: self.user.LoadImageW(None, icon, 1, 64, 64, 0x10)}

    def windows(self):
        found = []

        def look(hwnd, _):
            name, title = self.c.create_unicode_buffer(64), self.c.create_unicode_buffer(200)
            self.user.GetClassNameW(hwnd, name, 64)
            self.user.GetWindowTextW(hwnd, title, 200)
            # An ordinary browser window ends its title with the browser's name, so it never matches.
            if name.value.startswith("Chrome_WidgetWin") and WINDOW_TITLE.fullmatch(title.value) and self.user.IsWindowVisible(hwnd):
                found.append(hwnd)
            return True

        self.user.EnumWindows(self.callback(look), 0)
        return found

    def contents(self):
        """Where each window's page is on the desktop, in real pixels, front window first.

        Browsers report positions in scaled units that don't line up between monitors. Real pixels do.
        """
        c, w, user = self.c, self.w, self.user
        user.SetThreadDpiAwarenessContext.argtypes, user.SetThreadDpiAwarenessContext.restype = [c.c_void_p], c.c_void_p
        user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
        user.EnumChildWindows.argtypes = [w.HWND, self.callback, w.LPARAM]
        before = user.SetThreadDpiAwarenessContext(c.c_void_p(-4))  # -4 = every monitor in its own pixels
        try:
            out = []
            for hwnd in self.windows():
                title, areas = c.create_unicode_buffer(200), []
                user.GetWindowTextW(hwnd, title, 200)

                def look(child, _):
                    name, r = c.create_unicode_buffer(64), w.RECT()
                    user.GetClassNameW(child, name, 64)
                    if name.value == "Chrome_RenderWidgetHostHWND" and user.IsWindowVisible(child) and user.GetWindowRect(child, c.byref(r)):
                        areas.append((r.right - r.left, r.bottom - r.top, r.left, r.top))
                    return True

                user.EnumChildWindows(hwnd, self.callback(look), 0)
                if areas:
                    wide, high, left, top = max(areas, key=lambda a: a[0] * a[1])
                    out.append({"id": hwnd, "title": title.value, "l": left, "t": top, "w": wide, "h": high})
            return out
        finally:
            if before:
                user.SetThreadDpiAwarenessContext(c.c_void_p(before))

    def keep_front(self):
        """A smaller page in front of a bigger one stays there when the bigger one is clicked, so things can be dragged onto it.

        Only while one of our windows is in use. When another program is, ours go behind it as usual.
        """
        c, w, user = self.c, self.w, self.user
        user.GetForegroundWindow.restype = w.HWND
        user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
        user.GetWindowLongW.argtypes = [w.HWND, c.c_int]
        user.SetWindowPos.argtypes = [w.HWND, w.HWND, c.c_int, c.c_int, c.c_int, c.c_int, w.UINT]
        user.IsIconic.argtypes = [w.HWND]
        on_top = lambda hwnd: bool(user.GetWindowLongW(hwnd, -20) & 8)
        put = lambda hwnd, after: user.SetWindowPos(hwnd, after, 0, 0, 0, 0, 0x13)  # no move, no size, no activation

        def rect(hwnd):
            r = w.RECT()
            user.GetWindowRect(hwnd, c.byref(r))
            return r.left, r.top, r.right, r.bottom

        front_ones, filled = set(), None
        while True:
            time.sleep(0.15)
            try:
                front = user.GetForegroundWindow()
                if not front:
                    continue
                ours = [h for h in self.windows() if not user.IsIconic(h)]
                # Also those left by an earlier run of the program, such as before an update.
                front_ones = {h for h in front_ones if h in ours} | {h for h in ours if on_top(h)}
                if front not in ours or db["settings"].get("front") is False:
                    if not (front not in ours and on_top(front)):  # the taskbar and such cover nothing
                        for h in front_ones:
                            if on_top(h):
                                put(h, -2 if front in ours else front)
                    if front in ours:
                        front_ones = set()
                    continue
                places = {h: rect(h) for h in ours}
                full = places[front] in self.monitors()
                if full and filled != front:  # going full screen is meant to cover the rest
                    for h in front_ones - {front}:
                        put(h, front)
                    front_ones = set()
                filled = front if full else None
                if front_page(front, places):
                    front_ones.add(front)
                front_ones = {h for h in front_ones if front_page(h, places)}
                for h in sorted(ours, key=lambda h: -room(places[h])):
                    if h in front_ones and not on_top(h):
                        put(h, -1)
                    elif h not in front_ones and on_top(h):
                        put(h, -2)
            except Exception:
                time.sleep(2)

    def monitors(self):
        """Every monitor's place in real pixels: left, top, right, bottom."""
        c, w, found = self.c, self.w, []
        each = c.WINFUNCTYPE(w.BOOL, w.HANDLE, w.HDC, c.POINTER(w.RECT), w.LPARAM)

        def look(_, __, r, ___):
            found.append((r[0].left, r[0].top, r[0].right, r[0].bottom))
            return True

        self.user.EnumDisplayMonitors.argtypes = [w.HDC, c.c_void_p, each, w.LPARAM]
        self.user.EnumDisplayMonitors(None, None, each(look), 0)
        return found

    def spread(self, wanted):
        """Put windows on the monitors they belong to. wanted is a list of (title, middle), or None for where it is now."""
        c, w, user = self.c, self.w, self.user
        now = {o["title"]: o for o in self.contents()}
        here = [(now[t]["id"], p or (now[t]["l"] + now[t]["w"] / 2, now[t]["t"] + now[t]["h"] / 2)) for t, p in wanted if t in now]
        user.SetThreadDpiAwarenessContext.argtypes, user.SetThreadDpiAwarenessContext.restype = [c.c_void_p], c.c_void_p
        user.IsZoomed.argtypes = user.IsIconic.argtypes = [w.HWND]
        user.ShowWindow.argtypes = [w.HWND, c.c_int]
        user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
        user.SetWindowPos.argtypes = [w.HWND, w.HWND, c.c_int, c.c_int, c.c_int, c.c_int, w.UINT]
        before = user.SetThreadDpiAwarenessContext(c.c_void_p(-4))
        try:
            for (hwnd, _), (left, top, right, bottom) in zip(here, share_monitors([p for _, p in here], self.monitors())):
                if user.IsIconic(hwnd):
                    user.ShowWindow(hwnd, 9)  # 9 = back to its normal size
                at = w.RECT()
                user.GetWindowRect(hwnd, c.byref(at))
                x, y = (at.left + at.right) // 2, (at.top + at.bottom) // 2
                if left <= x < right and top <= y < bottom:
                    continue
                if user.IsZoomed(hwnd):
                    user.ShowWindow(hwnd, 9)
                wide, high = right - left, bottom - top
                for _ in range(2):  # the first move can change its size, when the monitors are scaled differently
                    user.SetWindowPos(hwnd, None, left + wide // 10, top + high // 10, wide * 8 // 10, high * 8 // 10, 0x14)
        finally:
            if before:
                user.SetThreadDpiAwarenessContext(c.c_void_p(before))
        return [hwnd for hwnd, _ in here]

    def press_f24(self, hwnd, front=True):
        """Press a key that no keyboard has in one of our windows.

        A page may only go full screen after a key or a click in that window, and one click can't count for two windows.
        """
        c, w, user = self.c, self.w, self.user
        if front:
            user.SetForegroundWindow.argtypes = user.BringWindowToTop.argtypes = [w.HWND]
            user.GetForegroundWindow.restype = w.HWND
            user.GetWindowThreadProcessId.argtypes = [w.HWND, c.c_void_p]
            if user.GetForegroundWindow() != hwnd and not user.SetForegroundWindow(hwnd):
                # Windows may refuse this to a program in the background, unless it shares the front window's input.
                mine, other = c.windll.kernel32.GetCurrentThreadId(), user.GetWindowThreadProcessId(user.GetForegroundWindow(), None)
                user.AttachThreadInput(mine, other, True)
                user.BringWindowToTop(hwnd)
                user.SetForegroundWindow(hwnd)
                user.AttachThreadInput(mine, other, False)
            time.sleep(0.15)
        user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        user.PostMessageW(hwnd, 0x100, 0x87, 0x00760001)
        user.PostMessageW(hwnd, 0x101, 0x87, 0xC0760001 - (1 << 32))

    def message(self, hwnd, number, a, b=0):
        out = self.c.c_size_t()
        self.user.SendMessageTimeoutW(hwnd, number, a, b, 2, 500, self.c.byref(out))
        return out.value

    def write(self, store, values):
        """Set text properties through the IPropertyStore interface, then let it go."""
        call = lambda n, *types: self.c.WINFUNCTYPE(self.c.c_long, self.c.c_void_p, *types)(
            self.c.cast(store, self.c.POINTER(self.c.POINTER(self.c.c_void_p)))[0][n])
        try:
            for number, text in values:
                key, value = self.Key(self.app_group, number), self.Value(31, text=text)
                if call(6, self.c.c_void_p, self.c.c_void_p)(store, self.c.byref(key), self.c.byref(value)) < 0:
                    return False
            return call(7)(store) >= 0
        finally:
            call(2)(store)

    def label_window(self, hwnd):
        store = self.c.c_void_p()
        if self.shell.SHGetPropertyStoreForWindow(hwnd, self.c.byref(self.store_id), self.c.byref(store)) < 0:
            return False
        # These also make "Pin to taskbar" open this app. Windows wants the app's ID (5) set last.
        return self.write(store, [(2, '"%s" "%s"' % (quiet_python(), os.path.abspath(__file__))),
                                  (3, os.path.join(UI, "icon.ico") + ",0"), (4, "Z Video Shelf"), (5, APP_ID)])

    def label_shortcut(self, path):
        store = self.c.c_void_p()
        if self.shell.SHGetPropertyStoreFromParsingName(path, None, 2, self.c.byref(self.store_id), self.c.byref(store)) < 0:
            return False
        return self.write(store, [(5, APP_ID)])

    def watch(self):
        labelled = set()
        while True:
            now = set(self.windows())
            for hwnd in now:
                if hwnd not in labelled and self.label_window(hwnd):
                    labelled.add(hwnd)
                for size, icon in self.icons.items():
                    # The browser can put its own icon back, so keep checking.
                    if icon and self.message(hwnd, 0x7F, size) != icon:
                        self.message(hwnd, 0x80, size, icon)
            labelled &= now
            time.sleep(1)


taskbar = []


def do_desktop(body):
    try:
        return {"windows": taskbar[0].contents() if taskbar else []}
    except Exception:
        return {"windows": []}  # the page then falls back to the browser's own numbers


def do_spread(body):
    """Put each window on its monitor, then let each go full screen."""
    if not taskbar:
        return {"done": 0}
    wanted = [(str(x.get("title")), (float(x["x"]), float(x["y"])) if x.get("x") is not None else None) for x in body.get("windows", [])[:8]]
    try:
        ids = taskbar[0].spread(wanted)
        time.sleep(0.4)
        for hwnd in reversed(ids):
            taskbar[0].press_f24(hwnd)
            time.sleep(0.5)
        return {"done": len(ids)}
    except Exception:
        return {"done": 0}  # the windows then ask for a click instead


def do_close_window(body):
    """For when the browser won't let the page close its own window."""
    if taskbar:
        for w in taskbar[0].contents():
            if w["title"] == body.get("title"):
                taskbar[0].user.PostMessageW.argtypes = [taskbar[0].w.HWND, taskbar[0].w.UINT, taskbar[0].w.WPARAM, taskbar[0].w.LPARAM]
                taskbar[0].user.PostMessageW(w["id"], 0x10, 0, 0)  # the same as clicking the X
                break
    return {"ok": True}


def brand_windows():
    try:
        taskbar.append(Taskbar())
        threading.Thread(target=taskbar[0].keep_front, daemon=True).start()
        taskbar[0].watch()
    except Exception:
        pass  # only the icon is affected


def quiet_python():
    """pythonw runs without a black window."""
    exe = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    return exe if os.path.isfile(exe) else sys.executable


def make_shortcut(path, extra=""):
    """Make a shortcut with the Z icon. Returns where it is, or None. "Desktop" finds the desktop by itself."""
    script = ("[Console]::OutputEncoding=[Text.Encoding]::UTF8;$p=$env:ZVS_LINK;"
              "if($p -eq 'Desktop'){$p=[IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'Z Video Shelf.lnk')};"
              "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($p);"
              "$s.TargetPath=$env:ZVS_EXE;$s.Arguments='\"'+$env:ZVS_APP+'\" '+$env:ZVS_EXTRA;"
              "$s.WorkingDirectory=$env:ZVS_DIR;$s.IconLocation=$env:ZVS_ICON;$s.Save();$s.FullName")
    env = dict(os.environ, ZVS_LINK=path, ZVS_EXE=quiet_python(), ZVS_APP=os.path.abspath(__file__), ZVS_EXTRA=extra,
               ZVS_DIR=HERE, ZVS_ICON=os.path.join(UI, "icon.ico"))
    r = subprocess.run(["powershell", "-NoProfile", "-Command", script], env=env, stdout=subprocess.PIPE, creationflags=NO_WINDOW)
    if r.returncode:
        return None
    made = r.stdout.decode("utf-8", "replace").strip("\ufeff\r\n ")
    try:
        Taskbar().label_shortcut(made)
    except Exception:
        pass  # the shortcut still works
    return made


def setup():
    """Put a shortcut on the desktop, then start the app."""
    made = make_shortcut("Desktop")
    print("A Z Video Shelf shortcut is now on your desktop." if made
          else "Could not make the desktop shortcut, but the app still works.")
    subprocess.Popen([quiet_python(), os.path.abspath(__file__)], cwd=HERE)


def watch_windows():
    while True:
        time.sleep(2)
        with lock:
            if windows["open"] <= 0 and time.time() - windows["since"] > 8:
                lock_here()
            busy = tools["busy"] or any(j["state"] in ("queued", "running") for j in jobs.values())
            # With phone access on, it stays ready for the phone until the person quits it in Settings.
            if not db["settings"].get("phone") and windows["open"] <= 0 and time.time() - windows["since"] > 8 and not busy:
                os._exit(0)


def main():
    if "--setup" in sys.argv:
        return setup()
    show = "--no-window" not in sys.argv
    server = None
    # After an update the open windows are waiting for this exact port.
    again = next((int(a.split("=")[1]) for a in sys.argv if a.startswith("--restarted=")), None)
    for _ in range(40 if again else 0):
        try:
            server, port = Server(("127.0.0.1", again), Handler), again
            break
        except OSError:
            time.sleep(0.25)
    for port in [port] if server else PORTS:
        if server:
            break
        if already_running(port):
            if show and "--background" not in sys.argv:
                tell_opening(port)
                open_window("http://127.0.0.1:%d/" % port)
            return
        try:
            server = Server(("127.0.0.1", port), Handler)
            break
        except OSError:
            continue
    if not server:
        return alert("Z Video Shelf could not start: ports 8775-8784 are all in use.")
    load()
    serving.append(port)
    for p in MEDIA_PORTS:
        if len(media_ports) == MEDIA_SERVERS:
            break
        try:
            extra = Server(("127.0.0.1", p), Handler)
        except OSError:
            continue
        media_ports.append(p)
        threading.Thread(target=extra.serve_forever, daemon=True).start()
    threading.Thread(target=scan_photos, daemon=True).start()
    for v in db["items"]:
        if v["status"] == "pending":
            pool.submit(fetch_preview, v["id"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if show:
        if WINDOWS:
            threading.Thread(target=brand_windows, daemon=True).start()
        if db["settings"].get("phone") and not phone["busy"]:
            phone["busy"] = True
            threading.Thread(target=resume_phone, daemon=True).start()
        if not again and "--background" not in sys.argv:
            open_window("http://127.0.0.1:%d/" % port)
        watch_windows()
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        alert("Z Video Shelf could not start.\n\n%s" % e)
