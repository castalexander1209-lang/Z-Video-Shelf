import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[], playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
L = "window.K=[];addEventListener('keydown',e=>{K.push(e.key+' '+e.isTrusted+' act:'+navigator.userActivation.isActive+' focus:'+document.hasFocus());if(e.key==='F24'&&!document.fullscreenElement)document.documentElement.requestFullscreen().then(()=>K.push('FULL'),x=>K.push(String(x)))},true)"
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500)
    g.evaluate("extend()"); W(6000); q = next(x for x in c.pages if x != g); T = z.taskbar[0]
    s = lambda pg: pg.evaluate("[K,!!document.fullscreenElement,innerWidth,innerHeight,screen.width,screen.height]")
    for pg in (g, q): pg.evaluate(L)
    print("monitors", T.monitors(), [(w["title"], w["l"], w["t"], w["w"], w["h"]) for w in T.contents()], "front", T.user.GetForegroundWindow())
    ids = {w["title"]: w["id"] for w in T.contents()}
    for front in (False, True):
        for pg in (g, q):
            T.press_f24(ids[pg.title()], front); W(1500); print("front" if front else "behind", pg.title(), s(pg), "is front:", T.user.GetForegroundWindow() == ids[pg.title()])
        for pg in (g, q): pg.evaluate("document.fullscreenElement&&document.exitFullscreen()"); pg.evaluate("K=[]")
        W(1500)
    print("spread", z.do_spread({"windows": [{"title": g.title(), "x": 900, "y": 500}, {"title": q.title(), "x": 2900, "y": 500}]})); W(1500); print(s(g), s(q))
os._exit(0)
