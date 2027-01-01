"""Run with: python -m unittest discover tests   (no internet needed)"""
import io
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile

HOME = tempfile.mkdtemp()
os.environ["ZVS_HOME"] = HOME
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import z_video_shelf as z  # noqa: E402

PROGRAM = ["z_video_shelf.py", "VERSION", "ui"]


def copy_program(folder):
    for name in PROGRAM:
        src = os.path.join(ROOT, name)
        (shutil.copytree if os.path.isdir(src) else shutil.copy2)(src, os.path.join(folder, name))


def zipped(changes=None, leave_out=()):
    """A zip laid out like GitHub's."""
    files = {}
    for name in PROGRAM:
        src = os.path.join(ROOT, name)
        for path in ([os.path.join(name, n) for n in os.listdir(src)] if os.path.isdir(src) else [name]):
            with open(os.path.join(ROOT, path), "rb") as f:
                files[path.replace(os.sep, "/")] = f.read()
    files.update(changes or {})
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for path, data in files.items():
            if path not in leave_out:
                archive.writestr("Z-Video-Shelf-main/" + path, data)
    return out.getvalue()


class Links(unittest.TestCase):
    def test_reading_links_and_notes(self):
        self.assertEqual(z.parse_links("- watch later: https://youtu.be/dQw4w9WgXcQ?t=3"),
                         [("https://youtu.be/dQw4w9WgXcQ?t=3", "watch later")])
        self.assertEqual(z.parse_links("[Name](https://a.com/x_(y))"), [("https://a.com/x_(y)", "Name")])
        self.assertEqual(z.parse_links("www.youtube.com/watch?v=dQw4w9WgXcQ, "),
                         [("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "")])
        self.assertEqual(z.parse_links("no links here"), [])

    def test_same_video_is_recognized(self):
        self.assertEqual(z.same_key("https://youtu.be/dQw4w9WgXcQ?si=q"),
                         z.same_key("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=1"))
        self.assertEqual(z.same_key("https://x.com/a/status/123?s=20"), z.same_key("https://twitter.com/i/status/123"))

    def test_kinds(self):
        self.assertEqual(z.guess_kind("https://soundcloud.com/a/b"), "audio")
        self.assertEqual(z.guess_kind("https://a.com/song.MP3"), "audio")
        self.assertEqual(z.guess_kind("https://vimeo.com/1"), "video")
        for link in ("https://a.com/cat.GIF?x=1", "https://i.example.com/cat.gifv", "https://www.manygifs.com/watch/a", "https://media.giphy.com/x"):
            self.assertEqual(z.guess_kind(link), "gif")
        self.assertEqual(z.guess_kind("https://a.com/cat.jpg"), "photo")
        self.assertEqual(z.guess_kind("https://gift.com/video/1"), "video")


class Players(unittest.TestCase):
    def test_built_in(self):
        self.assertEqual(z.known_embed("https://vimeo.com/123"), "https://player.vimeo.com/video/123")
        self.assertIn("/embed/dQw4w9WgXcQ", z.known_embed("https://youtu.be/dQw4w9WgXcQ"))
        self.assertIsNone(z.known_embed("https://example.com/watch/5"))

    def test_reddit(self):
        post = "https://www.reddit.com/r/videos/comments/abc123/a_nice_day/?utm=1"
        self.assertEqual(z.known_embed(post), "https://embed.reddit.com/r/videos/comments/abc123/a_nice_day/?embed=true")
        self.assertEqual(z.same_key(post), z.same_key("https://old.reddit.com/comments/abc123"))
        self.assertTrue(z.reddit_short("https://www.reddit.com/r/videos/s/XyZ12"))
        self.assertFalse(z.reddit_short(post) or z.reddit_post("https://notreddit.com/r/a/comments/b"))
        real, z.get_text = z.get_text, lambda url: (_ for _ in ()).throw(OSError())
        self.addCleanup(setattr, z, "get_text", real)
        info = z.lookup(post)
        self.assertEqual((info["title"], info["author"]), ("A nice day", "r/videos"))

    def test_added_from_a_file(self):
        good = {"players": [{"pattern": r"(?:www\.)?example\.com/watch/(\d+)", "embed": "https://example.com/e/%s"}]}
        self.assertEqual(z.do_players({"text": json.dumps(good)}), {"count": 1})
        self.addCleanup(os.remove, z.PLAYERS)
        self.assertEqual(z.known_embed("https://www.example.com/watch/5"), "https://example.com/e/5")
        for bad in ("nonsense", '{"players":[{"pattern":"a","embed":"https://b/%s"}]}',
                    '{"players":[{"pattern":"(a)","embed":"javascript:%s"}]}'):
            with self.assertRaises(z.Problem):
                z.do_players({"text": bad})


    def test_players_described_on_the_page(self):
        real = z.get_text
        self.addCleanup(setattr, z, "get_text", real)
        pages = {
            '<script type="application/ld+json">{"embedUrl":"https:\\/\\/v.example.com\\/embed\\/9"}</script>': "https://v.example.com/embed/9",
            '<link itemprop="embedURL" href="https://example.com/e/7">': "https://example.com/e/7",
            '<textarea>&lt;iframe width="1" src="https://www.example.com/embed/5"&gt;</textarea>': "https://www.example.com/embed/5",
            '<iframe src="https://ads.other.net/embed/1"></iframe>': None,
        }
        for page, found in pages.items():
            z.get_text = lambda url, page=page: (page, "https://www.example.com/watch/5")
            self.assertEqual(z.page_embed("https://www.example.com/watch/5"), found)

    def test_audio_pages(self):
        page = """<title>Site</title><div class="jp-title" aria-label="title">Rain &amp; wind</div>
            <div class="jp-description"><p>An hour<br>of weather</p></div>
            <script>$("#p").jPlayer({ready:function(){$(this).jPlayer("setMedia",{m4a: "https://media.example.net/sounds/ab12.m4a"})}})</script>"""
        self.assertEqual(z.page_audio(page, "https://example.net/u/ann/rain"), "https://media.example.net/sounds/ab12.m4a")
        self.assertIsNone(z.page_audio(page + "<video src='a.mp4'></video>", "https://example.net/"))
        self.assertIsNone(z.page_audio("<p>nothing: here</p>", "https://example.net/"))
        real = z.get_text
        self.addCleanup(setattr, z, "get_text", real)
        z.get_text = lambda url: (page, url)
        info = z.lookup("https://example.net/u/ann/rain")
        self.assertEqual((info["title"], info["description"], info["author"], info["kind"]),
                         ("Rain & wind", "An hour\nof weather", "ann", "audio"))

    def test_segmented_video_goes_through_the_app(self):
        stream = {"token": "t", "urls": ["https://a.com/v/main.m3u8"]}
        text = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\nhttps://b.com/seg2.ts?x=1\n'
        self.assertEqual(z.rewrite_playlist(text, "https://a.com/v/main.m3u8", stream),
                         '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/stream/t/1.key"\n#EXTINF:4,\n/stream/t/2.ts\n#EXTINF:4,\n/stream/t/3.ts\n')
        self.assertEqual(stream["urls"][1:], ["https://a.com/v/k.key", "https://a.com/v/seg1.ts", "https://b.com/seg2.ts?x=1"])


class Details(unittest.TestCase):
    def test_what_the_tool_learns_fills_only_gaps(self):
        v = dict(z.ITEM, id="f" * 32, url="https://x.com/ann/status/123", title="Post by @ann", author="@ann", tags=[])
        z.db["items"].append(v)
        self.addCleanup(z.db["items"].remove, v)
        z.keep_details(v["id"], {"title": "Ann - A fine day", "description": "A fine day", "uploader": "Ann"})
        self.assertEqual((v["title"], v["description"], v["author"]), ("Ann - A fine day", "A fine day", "@ann"))
        v["title"] = "My own title"
        z.keep_details(v["id"], {"title": "Ann - A fine day"})
        self.assertEqual(v["title"], "My own title")


class Reopening(unittest.TestCase):
    """The password comes back when the app is reopened while it was still running."""

    def setUp(self):
        real, z.password_record = z.password_record, lambda: {"salt": "00", "hash": z.hash_password("open sesame", "00")}
        self.addCleanup(setattr, z, "password_record", real)
        self.server = z.Server(("127.0.0.1", 0), z.Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(z.sessions.clear)

    def ask(self, path, body=None, cookie=""):
        r = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path), body and json.dumps(body).encode(),
                                   {"Content-Type": "application/json", "Cookie": cookie})
        return urllib.request.urlopen(r, timeout=5)

    def until(self, count):
        end = time.time() + 1.5  # sooner than anyone could start the app again
        while z.windows["open"] != count and time.time() < end:
            time.sleep(0.02)
        self.assertEqual(z.windows["open"], count)

    def test_asks_again_once_the_last_window_closed(self):
        cookie = self.ask("/api/login", {"password": "open sesame"}).headers["Set-Cookie"].split(";")[0]
        unlocked = lambda: json.load(self.ask("/api/auth", cookie=cookie))["unlocked"]
        z.sessions.add("a phone")
        window = socket.create_connection(("127.0.0.1", self.port))
        window.sendall(b"GET /events HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % self.port)
        self.until(1)
        z.tell_opening(self.port)
        self.assertTrue(unlocked(), "a second window while one is open")
        window.close()
        self.until(0)
        self.assertTrue(unlocked(), "a window that only reloads")
        z.tell_opening(self.port)
        self.assertFalse(unlocked())
        self.assertIn("a phone", z.sessions)


class Profiles(unittest.TestCase):
    def setUp(self):
        kept = json.loads(json.dumps(z.db))
        self.addCleanup(lambda: (z.db.clear(), z.db.update(kept)))
        self.addCleanup(setattr, z.asked, "profile", None)
        real, z.fetch_preview = z.fetch_preview, lambda vid: None
        self.addCleanup(setattr, z, "fetch_preview", real)
        z.asked.profile = ""
        z.db.update(items=[dict(z.ITEM, id="a" * 32, url="https://example.com/1", title="Old", profile="")], playlists=[{"id": "b" * 32, "name": "P", "refs": ["v:" + "a" * 32], "profile": ""}], layouts=[], folders=[],
                    profiles=[{"id": "", "name": "Main", "folders": ["/one"]}])
        z.save()

    def names(self):
        return [v["url"][-1] for v in z.do_state({})["items"]]

    def test_each_has_its_own_library(self):
        z.do_profile({"do": "rename", "id": "", "name": "First"})
        with self.assertRaises(z.Problem):
            z.do_profile({"do": "new", "name": "first"})
        z.do_playlist({"id": "shelf", "add": ["v:" + "a" * 32], "name": "Other"})
        self.assertEqual(z.do_state({})["shelf"], {"id": "shelf", "name": "Shelf", "refs": ["v:" + "a" * 32]})
        second = z.do_profile({"do": "new", "name": "Second"})["id"]
        self.assertEqual(self.names(), ["1"], "the window that asked stays where it is until it says otherwise")
        z.asked.profile = second
        state = z.do_state({})
        self.assertEqual((state["profile"], state["items"], state["playlists"], state["folders"], state["shelf"]["refs"]), (second, [], [], [], []))
        self.assertEqual(z.do_add({"text": "https://example.com/1 https://example.com/2"})["added"], 2)
        with self.assertRaises(z.Problem):
            z.do_profile({"do": "delete", "id": second})
        z.asked.profile = ""
        self.assertEqual((self.names(), z.do_state({})["folders"]), (["1"], ["/one"]))
        with self.assertRaises(z.Problem):
            z.do_profile({"do": "delete", "id": second})
        z.do_profile({"do": "move", "id": second, "ids": ["a" * 32]})
        self.assertEqual((self.names(), z.do_state({})["playlists"][0]["refs"]), ([], []))
        z.asked.profile = second
        self.assertEqual(len(self.names()), 3)
        z.asked.profile = "gone"  # deleted meanwhile: the one used last
        self.assertEqual(z.do_state({})["profile"], second)

    def test_copies_between_them_share_the_file(self):
        handle, path = tempfile.mkstemp(".mp4")
        os.close(handle)
        self.addCleanup(lambda: os.path.exists(path) and os.remove(path))
        z.find("a" * 32).update(file=path, tags=["x"], edit={"rot": 90}, fav=True)
        second = z.do_profile({"do": "new", "name": "Second"})["id"]
        z.asked.profile = second
        got = z.do_adopt({"refs": ["v:" + "a" * 32, "v:" + "c" * 32]})
        new = got["places"]["v:" + "a" * 32][2:]
        self.assertEqual((list(got["places"]), got["from"], got["copied"]), (["v:" + "a" * 32], "Main", ["a" * 32]))
        v = z.find(new)
        self.assertEqual((v["profile"], v["file"], v["tags"], v["edit"], v["fav"]), (second, path, ["x"], {"rot": 90}, False))
        self.assertEqual(z.do_adopt({"refs": ["v:" + "a" * 32]})["copied"], [], "not twice")
        z.do_delete({"id": "a" * 32, "file": True})
        self.assertTrue(os.path.exists(path), "the copy still needs it")
        z.do_delete({"id": new, "file": True})
        self.assertFalse(os.path.exists(path))

    def test_folders_from_older_versions(self):
        z.db["folders"] = ["/two"]
        with open(z.DB, "w", encoding="utf-8") as f:
            json.dump(z.db, f)
        z.load()
        self.assertEqual(z.do_state({})["folders"], ["/one", "/two"])

class WebPictures(unittest.TestCase):
    def test_keeps_a_copy(self):
        kept = json.loads(json.dumps(z.db))
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        self.addCleanup(lambda: (z.db.clear(), z.db.update(kept)))
        z.db["settings"]["downloadDir"] = folder
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 20
        real, z.get = z.get, lambda url, limit=0: (png if "page" not in url else b"<html>", "utf-8", url)
        self.addCleanup(setattr, z, "get", real)
        src = "https://example.com/pics/A%20cat.jpg?w=900"
        v = z.find(z.do_add_image({"src": src})["ids"][0])
        self.assertEqual((v["title"], v["url"], v["kind"], os.path.splitext(v["file"])[1]), ("A cat", src, "photo", ".png"))
        self.assertEqual(z.do_add_image({"src": src})["duplicates"], 1)
        v = z.find(z.do_add_image({"src": "data:image/png;base64," + z.base64.b64encode(png).decode(), "title": 'a/b: "c"'})["ids"][0])
        self.assertEqual((v["title"], v["url"], os.path.dirname(v["file"])), ('a/b: "c"', "", folder))
        for bad in ("https://example.com/page", "file:///etc/passwd", "data:text/html,x", ""):
            with self.assertRaises(z.Problem):
                z.do_add_image({"src": bad})


class Edits(unittest.TestCase):
    def test_only_what_changed_is_kept(self):
        self.assertIsNone(z.clean_edit({"light": 100, "warm": 0, "rot": 0, "fx": 1, "crop": {"x": 0, "y": 0, "w": 1, "h": 1}}))
        self.assertEqual(z.clean_edit({"light": 120, "blur": 900, "rot": 90, "fy": -1, "sharp": "x", "crop": {"x": .5, "y": .2, "w": .9, "h": .4}}),
                         {"light": 120, "rot": 90, "fy": -1, "crop": {"x": .5, "y": .2, "w": .5, "h": .4}})
        self.assertEqual(z.clean_edit({"bg": "white", "bgTol": 0, "bgAll": True}), {"bg": "white", "bgAll": True})
        with self.assertRaises(z.Problem):
            z.do_edit({"ref": "p:" + "f" * 32, "edit": {}})


class Monitors(unittest.TestCase):
    LEFT, RIGHT = (0, 0, 1920, 1080), (1920, 0, 4480, 1440)

    def test_each_window_goes_to_its_own(self):
        both = [self.LEFT, self.RIGHT]
        self.assertEqual(z.share_monitors([(3000, 700), (900, 500)], both), [self.RIGHT, self.LEFT])
        # Both seem to be on the left one: the one further right moves over.
        self.assertEqual(z.share_monitors([(1700, 500), (600, 500)], both), [self.RIGHT, self.LEFT])
        self.assertEqual(z.share_monitors([(3000, 700), (900, 500)], [self.LEFT]), [self.LEFT, self.LEFT])
        self.assertEqual(z.share_monitors([], both), [])

    def test_card_colors(self):
        self.assertFalse(z.card_colors())
        self.addCleanup(z.db["settings"].pop, "cardColors", None)
        z.do_settings({"cardColors": True})
        self.assertTrue(z.card_colors())
        z.do_settings({"cardColors": False})
        self.assertFalse(z.card_colors())

    def test_only_a_smaller_page_over_a_bigger_one_stays_in_front(self):
        big, small, beside, same = (0, 0, 1900, 1000), (100, 100, 700, 600), (1900, 0, 2400, 500), (10, 10, 1880, 990)
        front = lambda a, *others: z.front_page(0, dict(enumerate((a,) + others)))
        self.assertTrue(front(small, big))
        self.assertFalse(front(big, small))
        self.assertFalse(front(beside, big), "not over it")
        self.assertFalse(front(same, big), "about as large")
        self.assertTrue(z.WINDOW_TITLE.fullmatch("Page 2, screen 1 - Z Video Shelf"))

    def test_choices_are_kept_for_each_tab(self):
        self.addCleanup(z.db["settings"].pop, "view", None)
        z.do_settings({"view": {"off": ["gif"], "offs": {"fav": ["audio", "other"], "new": [], "clips": "x"}}})
        self.assertEqual((z.db["settings"]["view"]["off"], z.db["settings"]["view"]["offs"]), (["gif"], {"fav": ["audio"]}))


class PhoneRules(unittest.TestCase):
    """What gets in through the private address, and what it may do."""

    def request(self, host="pc.tail1.ts.net:8443", login="me@example.com", origin=None):
        handler = object.__new__(z.Handler)
        handler.headers = {k: v for k, v in (("Host", host), ("Tailscale-User-Login", login), ("Origin", origin)) if v is not None}
        handler.server = type("Server", (), {"server_port": 8775})()
        return handler

    def setUp(self):
        z.db["settings"]["phone"] = {"host": "pc.tail1.ts.net:8443", "login": "me@example.com"}
        self.addCleanup(z.db["settings"].pop, "phone", None)

    def test_only_the_owners_own_devices(self):
        self.assertTrue(self.request().remote())
        self.assertTrue(self.request(origin="https://pc.tail1.ts.net:8443").remote())
        for bad in ({"login": None}, {"login": "friend@example.com"}, {"host": "other.ts.net:8443"}, {"origin": "https://evil.example"}):
            self.assertFalse(self.request(**bad).remote(), bad)
            self.assertFalse(self.request(**bad).local(), bad)
        z.db["settings"].pop("phone")
        self.assertFalse(self.request().local())

    def test_a_phone_never_skips_the_password(self):
        real, z.password_record = z.password_record, lambda: {"open": True}
        self.addCleanup(setattr, z, "password_record", real)
        self.assertFalse(self.request().unlocked())

    def test_no_control_of_the_computer(self):
        for name in ("pick", "pick-files", "add-paths", "add-folder", "tools", "signin", "players", "settings", "update-app", "phone",
                     "password", "quit", "import", "window", "open-downloads", "startup", "setup", "opening", "spread"):
            self.assertNotIn(name, z.PHONE_MAY)
        self.assertTrue(z.PHONE_MAY <= {n[5:] for n in z.ACTIONS})

    def test_needs_a_password_first(self):
        with self.assertRaises(z.Problem):
            z.do_phone({"on": True})


class SignIn(unittest.TestCase):
    X = "https://x.com/ann/status/123"
    COOKIES = "# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t1999999999\tauth_token\tvalue\n"

    def setUp(self):
        os.makedirs(z.TOOLS, exist_ok=True)
        self.addCleanup(z.do_signin, {"choice": "off"})

    def test_off_unless_chosen(self):
        with z.SignIn(self.X) as args:
            self.assertEqual(args, [])

    def test_file_is_checked_copied_and_forgotten(self):
        with self.assertRaises(z.Problem):
            z.do_signin({"choice": "file", "text": "my password"})
        z.do_signin({"choice": "file", "text": self.COOKIES})
        with z.SignIn(self.X) as args:
            self.assertEqual(args[0], "--cookies")
            self.assertNotEqual(args[1], z.COOKIES)
            self.assertTrue(os.path.exists(args[1]))
        self.assertFalse(os.path.exists(args[1]))
        with z.SignIn("https://example.com/1") as other:
            self.assertEqual(other, [])
        z.do_signin({"choice": "off"})
        self.assertFalse(os.path.exists(z.COOKIES))

    def test_fresh_firefox_signin_for_one_site_only(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, "cookies.sqlite")
        base = sqlite3.connect(path)
        self.addCleanup(base.close)
        base.execute("pragma journal_mode=wal")
        base.execute("create table moz_cookies (host, path, isSecure, expiry, name, value, originAttributes)")
        base.commit()
        base.execute("pragma wal_checkpoint(truncate)")
        # As when Firefox is still open: these are only in the second file so far.
        base.executemany("insert into moz_cookies values (?,?,?,?,?,?,?)", [
            (".reddit.com", "/", 1, 1999999999000, "reddit_session", "abc", ""), (".notreddit.com", "/", 1, 1999999999, "other", "x", ""),
            (".bank.example", "/", 1, 1999999999, "secret", "x", ""), (".reddit.com", "/", 1, 1999999999, "reddit_session", "work", "^userContextId=2")])
        base.commit()
        real, z.firefox_profiles = z.firefox_profiles, lambda: [path]
        self.addCleanup(setattr, z, "firefox_profiles", real)
        self.assertEqual(z.firefox_cookies("reddit.com"), [".reddit.com\tTRUE\t/\tTRUE\t1999999999\treddit_session\tabc"])
        z.db["settings"]["signin"] = "firefox"
        self.assertEqual(z.do_signin_check({})["sites"], [["X", False], ["Reddit", True]])
        with z.SignIn("https://v.redd.it/abc") as args:
            with open(args[1]) as f:
                text = f.read()
        self.assertIn("reddit_session", text)
        self.assertNotIn("bank", text)
        self.assertIn("not signed in to X in Firefox", z.friendly_error(self.X, "NSFW tweet requires authentication"))
        self.assertEqual([n for n in os.listdir(z.TOOLS) if n.startswith("session-")], [])

    def test_other_sites_get_it_only_after_asking(self):
        z.do_signin({"choice": "file", "text": self.COOKIES})
        calls = []

        def fake(cmd, **_):
            calls.append("--cookies" in cmd)
            return subprocess.CompletedProcess(cmd, 0 if calls[-1] else 1, b"{}", b"ERROR: Please log in to see this")

        real, z.subprocess.run = z.subprocess.run, fake
        self.addCleanup(setattr, z.subprocess, "run", real)
        self.addCleanup(z.wants_signin.discard, "example.org")
        z.run_tool("https://www.example.org/v/1", ["-J"], 5)
        self.assertEqual(calls, [False, True])

    def test_messages(self):
        self.assertIn("signed in", z.friendly_error(self.X, "[twitter] 1: No video could be found in this tweet"))
        z.do_signin({"choice": "file", "text": self.COOKIES})
        self.assertEqual(z.friendly_error(self.X, "[twitter] 1: No video could be found in this tweet"), "No video was found in this post.")
        self.assertIn("didn't accept", z.friendly_error(self.X, "NSFW tweet requires authentication. Use --cookies"))


class Updates(unittest.TestCase):
    def test_versions_compare_as_numbers(self):
        self.assertGreater(z.version_key("1.10.0"), z.version_key("1.9.9"))
        with self.assertRaises(z.Problem):
            z.version_key("404: Not Found")

    def test_broken_updates_are_refused(self):
        with self.assertRaises(z.Problem):
            z.unpack_update(zipped(leave_out=["ui/app.js"]))
        with self.assertRaises(z.Problem):
            z.unpack_update(zipped({"z_video_shelf.py": b"def broken("}))

    def test_stray_files_are_left_out(self):
        files = z.unpack_update(zipped({"../evil.py": b"x", "ui/../../evil.js": b"x", "other.exe": b"x"}))
        self.assertFalse([f for f in files if "evil" in f or "other" in f])

    def test_files_are_replaced_and_kept(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        copy_program(folder)
        z.write_update(z.unpack_update(zipped({"VERSION": b"99.0.0\n"})), folder)
        with open(os.path.join(folder, "VERSION")) as f:
            self.assertEqual(f.read().strip(), "99.0.0")
        with open(os.path.join(HOME, "previous-version", "VERSION")) as f:
            self.assertEqual(f.read().strip(), z.current_version())


class Running(unittest.TestCase):
    """Starts the real program and talks to it."""

    def setUp(self):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", 8775)) == 0:
                self.skipTest("Close Z Video Shelf first, so the tests don't touch your library.")
        self.folder, self.home = tempfile.mkdtemp(), tempfile.mkdtemp()
        copy_program(self.folder)
        self.start()

    def tearDown(self):
        self.program.kill()
        self.program.wait()
        shutil.rmtree(self.folder, ignore_errors=True)
        shutil.rmtree(self.home, ignore_errors=True)

    def start(self, *args):
        self.program = subprocess.Popen([sys.executable, os.path.join(self.folder, "z_video_shelf.py"), "--no-window", *args],
                                        env=dict(os.environ, ZVS_HOME=self.home))
        for _ in range(60):
            try:
                if self.ask("/api/ping")[0] == 200:
                    return
            except OSError:
                time.sleep(0.25)
        self.fail("The program did not start.")

    def ask(self, path, body=None, **headers):
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        request = urllib.request.Request("http://127.0.0.1:8775" + path, data=body, headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=10) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_password_and_other_websites(self):
        self.assertEqual(self.ask("/api/state", {})[0], 401)
        cookie = self.ask("/api/setup", {"password": "opensesame"})[2]["Set-Cookie"].split(";")[0]
        self.assertEqual(self.ask("/api/state", {})[0], 401)
        self.assertEqual(self.ask("/api/state", {}, Cookie=cookie)[0], 200)
        self.assertEqual(self.ask("/api/state", {}, Cookie=cookie, Origin="https://example.com")[0], 403)
        self.assertEqual(self.ask("/api/state", {}, Cookie=cookie, Host="example.com")[0], 403)
        self.assertEqual(self.ask("/api/login", {"password": "wrong"})[0], 400)
        self.ask("/api/lock", {}, Cookie=cookie)
        self.assertEqual(self.ask("/api/state", {}, Cookie=cookie)[0], 401)
        with open(os.path.join(self.home, "lock.json")) as f:
            self.assertNotIn("opensesame", f.read())

    def test_library_survives_a_restart_on_the_same_port(self):
        self.ask("/api/setup", {"password": ""})
        self.ask("/api/playlist", {"name": "Évening ☾"})
        self.program.kill()
        self.program.wait()
        self.start("--restarted=8775")
        state = json.loads(self.ask("/api/state", {})[1])
        self.assertEqual([p["name"] for p in state["playlists"]], ["Évening ☾"])
        self.assertEqual(state["version"], z.current_version())

    def test_layouts_and_colors_are_kept(self):
        self.ask("/api/setup", {"password": ""})
        panel = {"ref": "v:" + "a" * 32, "x": 0, "y": -0.1, "w": 0.5, "h": 0.5, "time": 12.25, "screen": 1,
                 "sound": {"volume": 0.3, "muted": True}, "rate": 1.5}
        desk = {"x": 1920, "y": 0, "w": 1920, "h": 1040}
        self.assertEqual(self.ask("/api/layout", {"name": "Two", "panels": [panel], "screens": [desk, desk]})[0], 200)
        colors = ["#101010", "#202020", "#ffffff", "#ffcc00", "#000000"]
        self.assertEqual(self.ask("/api/settings", {"theme": {"name": "Custom", "colors": colors}})[0], 200)
        self.assertEqual(self.ask("/api/settings", {"theme": {"name": "Bad", "colors": ["red;}"] * 5}})[0], 400)
        self.ask("/api/layout", {"name": "Other", "panels": [panel]})
        first = json.loads(self.ask("/api/state", {})[1])["layouts"][0]["id"]
        self.assertEqual(self.ask("/api/rename-layout", {"id": first, "name": "other"})[0], 400)
        self.assertEqual(self.ask("/api/rename-layout", {"id": first, "name": "Both screens"})[0], 200)
        state = json.loads(self.ask("/api/state", {})[1])
        self.assertEqual([l["name"] for l in state["layouts"]], ["Both screens", "Other"])
        self.assertEqual(state["settings"]["theme"]["colors"], colors)
        saved = state["layouts"][0]
        self.assertEqual(saved["panels"][0]["sound"], {"volume": 0.3, "muted": True})
        self.assertEqual(saved["panels"][0]["rate"], 1.5)
        self.assertEqual((saved["panels"][0]["screen"], saved["panels"][0]["time"], len(saved["screens"])), (1, 12.25, 2))

    def test_files_from_this_computer(self):
        self.ask("/api/setup", {"password": ""})
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        mine = os.path.join(folder, "Trip é.mp4")
        for path in (mine, os.path.join(folder, "notes.docx")):
            with open(path, "wb") as f:
                f.write(b"12345")
        text = '"%s"\n%s' % (mine, os.path.join(folder, "notes.docx"))
        first = json.loads(self.ask("/api/add-paths", {"text": text})[1])
        self.assertEqual((first["added"], first["skipped"]), (1, ["notes.docx"]))
        self.assertEqual(json.loads(self.ask("/api/add-paths", {"text": mine})[1])["duplicates"], 1)
        self.assertEqual(self.ask("/media/" + first["ids"][0])[1], b"12345")
        # The person's own file is never deleted, whatever is asked.
        self.assertEqual(self.ask("/api/delete-file", {"id": first["ids"][0]})[0], 400)
        self.assertEqual(self.ask("/api/delete", {"id": first["ids"][0], "file": True})[0], 200)
        self.assertTrue(os.path.exists(mine))

    def test_media_ports_only_serve_media_to_this_app(self):
        self.ask("/api/setup", {"password": ""})
        port = json.loads(self.ask("/api/auth")[1])["ports"][0]

        def ask(path, **headers):
            request = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), headers=headers)
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=10) as r:
                    return r.status, r.headers
            except urllib.error.HTTPError as e:
                return e.code, e.headers

        self.assertEqual(ask("/")[0], 404)
        self.assertEqual(ask("/api/auth")[0], 404)
        self.assertEqual(ask("/media/" + "0" * 32, Origin="https://example.com")[0], 403)
        self.assertIsNone(ask("/media/" + "0" * 32, Origin="https://example.com")[1]["Access-Control-Allow-Origin"])
        self.assertEqual(ask("/media/" + "0" * 32, Origin="http://127.0.0.1:8775")[1]["Access-Control-Allow-Origin"],
                         "http://127.0.0.1:8775")

    def test_dropped_files_are_copied(self):
        self.ask("/api/setup", {"password": ""})

        def drop(name, data=b"abc", **headers):
            request = urllib.request.Request("http://127.0.0.1:8775/api/upload?name=" + name, data=data,
                                             headers=dict({"Content-Type": "application/octet-stream"}, **headers))
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=10) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e:
                return e.code, {}

        ours = {"X-Z-Video-Shelf": "1"}
        self.assertEqual(drop("a.mp4")[0], 403)
        self.assertEqual(drop("a.mp4", Origin="https://example.com", **ours)[0], 403)
        self.assertEqual(drop("a.exe", **ours)[0], 400)
        status, body = drop("..%5C..%2Fpic%3A1.png", **ours)
        self.assertEqual((status, body["added"]), (200, 1))
        saved = os.listdir(os.path.join(self.home, "downloads"))
        self.assertEqual(len(saved), 1)
        self.assertRegex(saved[0], r"^[^/\\\\:]*pic1 \[zv-\w+\]\.png$")
        self.assertEqual(self.ask("/media/" + body["ids"][0])[1], b"abc")

    def test_photos(self):
        self.ask("/api/setup", {"password": ""})
        pictures = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, pictures)
        data = bytes(range(256)) * 10
        with open(os.path.join(pictures, "one.jpg"), "wb") as f:
            f.write(data)
        found = json.loads(self.ask("/api/add-folder", {"path": pictures})[1])["photos"]
        self.assertEqual([p["name"] for p in found], ["one.jpg"])
        status, body, headers = self.ask("/photo/" + found[0]["id"], Range="bytes=10-19")
        self.assertEqual((status, body, headers["Content-Range"]), (206, data[10:20], "bytes 10-19/2560"))


@unittest.skipUnless(os.name == "nt" and os.environ.get("CI"), "Changes the desktop, so it only runs on GitHub")
class Windows(unittest.TestCase):
    def test_setup_file_makes_the_shortcut(self):
        folder = tempfile.mkdtemp(suffix=" with space")
        copy_program(folder)
        env = dict(os.environ, ZVS_HOME=tempfile.mkdtemp())
        with socket.socket() as s:  # nothing should be listening yet
            self.assertNotEqual(s.connect_ex(("127.0.0.1", 8775)), 0)
        r = subprocess.run([sys.executable, os.path.join(folder, "z_video_shelf.py"), "--setup"], env=env, capture_output=True, text=True, timeout=90)
        self.assertIn("now on your desktop", r.stdout, r.stderr)
        for _ in range(60):  # the windowless app it starts should answer
            if z.already_running(8775):
                break
            time.sleep(0.5)
        else:
            self.fail("The app did not start without a console window.")
        self.addCleanup(subprocess.run, ["taskkill", "/F", "/IM", "pythonw.exe"], capture_output=True)
        # The app's window should carry our icon and name, not the browser's.
        taskbar = z.Taskbar()
        for _ in range(60):
            found = taskbar.windows()
            if found and self.app_id(taskbar, found[0]) == z.APP_ID:
                break
            time.sleep(0.5)
        else:
            self.fail("The window was not labelled. Found: %r" % found)
        time.sleep(3)
        first = taskbar.message(found[0], 0x7F, 1)
        time.sleep(3)
        self.assertTrue(first)
        self.assertEqual(taskbar.message(found[0], 0x7F, 1), first, "The icon keeps changing.")

    def app_id(self, t, hwnd):
        c, store = t.c, t.c.c_void_p()
        t.shell.SHGetPropertyStoreForWindow(hwnd, c.byref(t.store_id), c.byref(store))
        get = c.WINFUNCTYPE(c.c_long, c.c_void_p, c.c_void_p, c.c_void_p)(
            c.cast(store, c.POINTER(c.POINTER(c.c_void_p)))[0][5])
        key, value = t.Key(t.app_group, 5), t.Value()
        get(store, c.byref(key), c.byref(value))
        return value.text


if __name__ == "__main__":
    unittest.main()
