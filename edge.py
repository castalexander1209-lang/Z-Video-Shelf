import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[dict(id="%032x" % n, url="https://example.com/%d" % n, site="example.com", title="V%d" % n, status="ready") for n in range(1, 9)], playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
V = "[document.title,view,panels.map(p=>p.ref.slice(-1)).join(''),innerWidth,innerHeight]"
from PIL import ImageGrab
import base64, io
def shot(name):
    im = ImageGrab.grab(); im.thumbnail((900, 700)); o = io.BytesIO(); im.save(o, "JPEG", quality=45); print("SHOT", name, base64.b64encode(o.getvalue()).decode())
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500); T = z.taskbar[0]; U = ctypes.WinDLL("user32")
    log = "window.L=[];for(const n of ['dragstart','dragenter','dragover','drop','dragend'])addEventListener(n,e=>{if(L.at(-1)!==n)L.push(n)},true)"
    g.evaluate("void newWindow([])"); W(6000); q = next(x for x in c.pages if x != g)
    ids = {w["title"]: w["id"] for w in T.contents()}
    U.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_int] * 4 + [ctypes.c_uint]
    U.SetWindowPos(ids[g.title()], None, 0, 0, 510, 730, 0x14); U.SetWindowPos(ids[q.title()], None, 512, 0, 510, 730, 0x14); W(2500)
    g.evaluate("setWide(true)"); q.evaluate("setWide(true)"); W(800)
    for x in (g, q): x.evaluate(log)
    def point(pg, sel, n=0):
        r = pg.evaluate("([s,n])=>{const e=document.querySelectorAll(s)[n];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}", [sel, n]); w = next(w for w in T.contents() if w["title"] == pg.title()); return int(w["l"] + r[0] * r[2]), int(w["t"] + r[1] * r[2])
    def drag(a, b, hold=0.6):
        U.SetCursorPos(*a); time.sleep(.3); U.mouse_event(2, 0, 0, 0, 0); time.sleep(.3)
        for k in range(1, 31): U.SetCursorPos(int(a[0] + (b[0] - a[0]) * k / 30), int(a[1] + (b[1] - a[1]) * k / 30)); U.mouse_event(1, 0, 0, 0, 0); time.sleep(.04)
        time.sleep(hold); shot("mid"); U.mouse_event(4, 0, 0, 0, 0); time.sleep(1.5)
    def report(what): print(what, g.evaluate(V), g.evaluate("L.splice(0)"), "->", q.evaluate(V), q.evaluate("L.splice(0)"))
    print([(w["title"], w["l"], w["t"], w["w"], w["h"]) for w in T.contents()])
    q.evaluate("go('all')"); W(500); drag(point(g, ".card .pic", 0), point(q, "#grid")); report("to a window showing All")
    q.evaluate("go('all')"); W(500); drag(point(g, ".card .pic", 1), point(q, "#grid"), 0); report("same, dropped at once")
    q.evaluate("go('all')"); W(500); drag(point(g, ".card .pic", 2), point(q, "#heading")); report("on its top bar")
    for m, sel in (("pictures", "#grid > *"), ("names", "#grid > *")):
        g.evaluate("m=>setLook({mode:m})", m); W(700); drag(point(g, sel, 3 if m == "pictures" else 4), point(q, "#stage")); report(m)
    g.evaluate("setLook({mode:'details'})"); W(600); g.evaluate("setSelecting(true);tapped('v:'+'6'.padStart(32,'0'),()=>{})();tapped('v:'+'7'.padStart(32,'0'),()=>{})()"); W(400); drag(point(g, ".card .pic", 5), point(q, "#stage")); report("two selected"); g.evaluate("setSelecting(false)")
    g.evaluate("setWide(false)"); W(600); drag(point(g, ".card .pic", 0), point(g, "#side .nav")); report("same window, onto Workspace")
os._exit(0)
