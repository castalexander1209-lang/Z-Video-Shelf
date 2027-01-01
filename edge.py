import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[dict(id="%032x" % n, url="https://example.com/%d" % n, site="example.com", title="V%d" % n, status="ready") for n in range(1, 9)], playlists=[], layouts=[], folders=[], profile="", profiles=[dict(id="", name="A", folders=[]), dict(id="b" * 32, name="B", folders=[])]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
V = "[profileName(S.profile),S.items.length,view,panels.map(p=>p.ref.slice(-1)).join(''),S.shelf.refs.map(r=>r.slice(-1)).join('')]"
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500); T = z.taskbar[0]; U = ctypes.WinDLL("user32")
    g.evaluate("void newWindow([],{profile:'b'.repeat(32),home:true})"); W(6000); q = next(x for x in c.pages if x != g); ids = {w["title"]: w["id"] for w in T.contents()}; print("open", g.evaluate(V), q.evaluate(V))
    U.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_int] * 4 + [ctypes.c_uint]
    U.SetWindowPos(ids[g.title()], None, 0, 0, 510, 730, 0x14); U.SetWindowPos(ids[q.title()], None, 512, 0, 510, 730, 0x14); W(2500)
    g.evaluate("setWide(true);go('all')"); q.evaluate("setWide(true);go('all')"); W(1000)
    def point(pg, sel, n=0):
        r = pg.evaluate("([s,n])=>{const e=document.querySelectorAll(s)[n];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+Math.min(r.height/2,200),devicePixelRatio]}", [sel, n]); w = next(w for w in T.contents() if w["title"] == pg.title()); return int(w["l"] + r[0] * r[2]), int(w["t"] + r[1] * r[2])
    def drag(a, b, hold=.4):
        U.SetCursorPos(*a); time.sleep(.3); U.mouse_event(2, 0, 0, 0, 0); time.sleep(.3)
        for k in range(1, 31): U.SetCursorPos(int(a[0] + (b[0] - a[0]) * k / 30), int(a[1] + (b[1] - a[1]) * k / 30)); U.mouse_event(1, 0, 0, 0, 0); time.sleep(.04)
        time.sleep(hold); U.mouse_event(4, 0, 0, 0, 0); time.sleep(1.8)
    drag(point(g, ".card .pic", 0), point(q, "#library")); print("library to library", g.evaluate(V), q.evaluate(V))
    q.evaluate("go('work');showShelf(true)"); W(500); drag(point(g, ".card .pic", 1), point(q, "#stage")); print("to workspace", q.evaluate(V)); drag(point(g, ".card .pic", 2), point(q, ".shList")); print("to shelf", q.evaluate(V))
    g.evaluate("play(['v:'+S.items[3].id])"); W(1500); drag(point(g, ".panel .screen"), point(q, "#stage"), .8); W(1500); print("player", g.evaluate(V), q.evaluate(V))
    q.evaluate("setWide(false);go('all')"); g.evaluate("go('all')"); W(700); drag(point(g, ".card .pic", 4), point(q, "#side .nav:nth-of-type(3)" if False else "#side .nav", 2)); print("onto Shelf in the menu", q.evaluate(V))
os._exit(0)
