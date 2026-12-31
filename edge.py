import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[dict(id="%032x" % n, url="https://example.com/%d" % n, site="example.com", title="V%d" % n, status="ready") for n in range(1, 9)], playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
import re
def look(tag, c, W):
    n = c.new_page(); n.goto("edge://gpu"); W(6000); t = n.evaluate("(()=>{const o=[];const f=r=>{o.push(r.innerText||r.textContent);r.querySelectorAll&&r.querySelectorAll('*').forEach(e=>e.shadowRoot&&f(e.shadowRoot))};f(document.body);return o.join('\\n')})()"); n.close()
    for w in ("disable_direct_composition_video", "disable_vp_auto_hdr", "disable_vp_super", "orkarounds", "Command Line"):
        print(tag, w, [t[max(0, m.start() - 60):m.end() + (900 if w == "Command Line" else 260)].replace("\n", " ") for m in re.finditer(w, t)][:3])
from PIL import ImageGrab
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500)
    print("infobar? inner/outer", g.evaluate("[innerHeight,outerHeight]")); print("edge", b.version); look("with", c, W)
os._exit(0)
