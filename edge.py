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
    g.evaluate("void newWindow([])"); W(6000); q = next(x for x in c.pages if x != g); ids = {w["title"]: w["id"] for w in T.contents()}; A, B = ids[g.title()], ids[q.title()]; print(list(ids))
    U.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_int] * 4 + [ctypes.c_uint]; U.GetForegroundWindow.restype = ctypes.c_void_p
    U.SetWindowPos(A, None, 0, 0, 1020, 740, 0x14); U.SetWindowPos(B, None, 560, 250, 510, 450, 0x14); W(2500)
    g.evaluate("setWide(true);go('all')"); q.evaluate("setWide(true)"); W(800)
    order = lambda: ["small" if w["id"] == B else "big" for w in T.contents()]
    def click(x, y): U.SetCursorPos(x, y); time.sleep(.2); U.mouse_event(2, 0, 0, 0, 0); U.mouse_event(4, 0, 0, 0, 0); time.sleep(.8)
    click(800, 262); print("small clicked, front first:", order(), U.GetForegroundWindow() == B)
    click(300, 12); print("big clicked:", order(), "big is in use:", U.GetForegroundWindow() == A)
    def point(pg, sel, n=0):
        r = pg.evaluate("([s,n])=>{const e=document.querySelectorAll(s)[n];e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+Math.min(r.height/2,200),devicePixelRatio]}", [sel, n]); w = next(w for w in T.contents() if w["title"] == pg.title()); return int(w["l"] + r[0] * r[2]), int(w["t"] + r[1] * r[2])
    def drag(a, b, hold=.4):
        U.SetCursorPos(*a); time.sleep(.3); U.mouse_event(2, 0, 0, 0, 0); time.sleep(.3)
        for k in range(1, 31): U.SetCursorPos(int(a[0] + (b[0] - a[0]) * k / 30), int(a[1] + (b[1] - a[1]) * k / 30)); U.mouse_event(1, 0, 0, 0, 0); time.sleep(.04)
        time.sleep(hold); U.mouse_event(4, 0, 0, 0, 0); time.sleep(1.8)
    drag(point(g, ".card .pic", 0), point(q, "#stage")); print("card onto the small one", q.evaluate(V), order())
    g.evaluate("go('work');play(['v:'+S.items[1].id,'v:'+S.items[2].id]);panels.forEach((p,i)=>{arranged=true;setBox(p,{l:20+i*200,t:20,w:180,h:102})})"); W(1500)
    drag(point(g, ".panel .screen", 1), point(q, "#stage"), .8); W(1500); print("player onto the small one", g.evaluate(V), "->", q.evaluate(V), order())
    a = point(g, ".panel .screen", 0); drag(a, (a[0] + 150, a[1] + 250)); print("moved within the big one", g.evaluate(V), q.evaluate(V))
    drag(point(q, ".panel .screen", 0), (250, 600), .8); W(1500); print("player back onto the big one", g.evaluate(V), q.evaluate(V))
    real(["notepad.exe"]); W(4000); n = U.GetForegroundWindow(); U.SetWindowPos(n, None, 500, 200, 600, 500, 0x10); W(800)
    G = ctypes.WinDLL("user32"); G.GetWindow.argtypes = [ctypes.c_void_p, ctypes.c_uint]; G.GetWindow.restype = ctypes.c_void_p; G.GetTopWindow.argtypes = [ctypes.c_void_p]; G.GetTopWindow.restype = ctypes.c_void_p
    def z3():
        out, h = [], G.GetTopWindow(None)
        while h: out += [{A: "big", B: "small", n: "notepad"}[h]] if h in (A, B, n) else []; h = G.GetWindow(h, 2)
        return out
    print("another program in front:", n not in (A, B), z3()); click(200, 12); print("back in the app:", z3())
    g.evaluate("act('settings',{front:false})"); W(1500); click(200, 12); print("turned off:", z3())
os._exit(0)
