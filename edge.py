import os, sys, time, threading, tempfile, subprocess, json, shutil
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z, imageio_ffmpeg
os.makedirs(H + "/downloads"); f = H + "/downloads/v1.mp4"
subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-f", "lavfi", "-i", "testsrc2=d=90:s=960x540:r=30", "-f", "lavfi", "-i", "sine=d=90", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "4M", "-pix_fmt", "yuv420p", "-c:a", "aac", f], check=True)
items = []
for i in range(1, 10):
    n = H + "/downloads/v%d.mp4" % i
    if i > 1: shutil.copy(f, n)
    items.append(dict(id="%032x" % i, url="https://example.com/%d" % i, site="example.com", title="V%d" % i, status="ready", file=n))
json.dump(dict(version=2, items=items, playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
V = "panels.map(p=>{const m=p.screen.querySelector('video');return m?[+m.currentTime.toFixed(1),m.paused?1:0]:p.screen.innerText.slice(0,60)})"
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500)
    g.evaluate("newWindow([])"); W(6000); q = next(x for x in c.pages if x != g)
    g.evaluate("extend()"); W(6000); e = next(x for x in c.pages if x not in (g, q))
    g.evaluate("play([1,2,3,4,5,6].map(n=>'v:'+String(n).padStart(32,'0')))"); e.evaluate("play([7,8,9].map(n=>'v:'+String(n).padStart(32,'0')))"); W(6000); print("D start", g.evaluate(V), e.evaluate(V))
    g.evaluate("playAll()"); W(20000); a = g.evaluate(V), e.evaluate(V); print("D paused 45s", a)
    g.evaluate("playAll()"); W(8000); d = g.evaluate(V), e.evaluate(V); print("D resumed", d)
    g.evaluate("playAll()"); W(1000); g.evaluate("tap(panels[2])"); W(3000); print("D one clicked", g.evaluate(V))
    print("D windows", [w["title"] for w in z.do_desktop({})["windows"]]); e.evaluate("setTimeout(closeWindow)"); W(4000); print("D after closing one", [w["title"] for w in z.do_desktop({})["windows"]])
    q.evaluate("document.title"); print("D by app", z.do_close_window({"title": q.title()})); W(3000); print("D left", [w["title"] for w in z.do_desktop({})["windows"]])
os._exit(0)
