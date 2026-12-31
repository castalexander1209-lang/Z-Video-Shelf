import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[dict(id="%032x" % n, url="https://example.com/%d" % n, site="example.com", title="V%d" % n, status="ready") for n in (1, 2, 3)], playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
X = "[document.title,!!document.fullscreenElement,!$('fullAsk').hidden,panels.length]"
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500); T = z.taskbar[0]
    T.user.GetForegroundWindow.restype = ctypes.c_void_p
    all = lambda: [x.evaluate(X) for x in c.pages]
    g.evaluate("play(['v:'+'1'.padStart(32,'0')])"); g.evaluate("extend()"); W(6000); q = next(x for x in c.pages if x != g); q.evaluate("play(['v:'+'2'.padStart(32,'0')])"); W(1500)
    g.evaluate("void saveLayout('Two')"); W(2500); print("saved", z.db["layouts"][0]["screens"], [(w["title"], w["l"], w["t"], w["w"], w["h"]) for w in T.contents()])
    g.evaluate("void fullAll()"); W(5000); print("this workspace", all())
    g.evaluate("void fullAll()"); W(5000); print("again while full", all())
    q.evaluate("void closeWindow()"); W(4000); print("one left", all())
    g.evaluate("void openLayout(S.layouts[0],true)"); W(12000); print("opened full", all(), [(w["title"], w["w"], w["h"]) for w in T.contents()])
    for x in c.pages: x.evaluate("document.exitFullscreen()")
    W(1000); real(["notepad.exe"]); W(4000); f = T.user.GetForegroundWindow(); print("another program in front:", f not in [w["id"] for w in T.contents()])
    g.evaluate("void fullAll()"); W(5000); print("from behind", all())
os._exit(0)
