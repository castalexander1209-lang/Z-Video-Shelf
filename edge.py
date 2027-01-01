import os, sys, time, threading, tempfile, json, ctypes
H = tempfile.mkdtemp(); os.environ["ZVS_HOME"] = H; import z_video_shelf as z
json.dump(dict(version=3, items=[dict(id="%032x" % n, url="https://example.com/%d" % n, site="example.com", title="V%d" % n, status="ready") for n in range(1, 9)], playlists=[], layouts=[], folders=[]), open(H + "/library.json", "w")); json.dump({"open": True}, open(H + "/lock.json", "w"))
real = z.subprocess.Popen
class Edge(real):
    def __init__(self, a, *r, **k): super().__init__(a + ["--remote-debugging-port=9222"] if "msedge" in str(a[0]) else a, *r, **k)
z.subprocess.Popen = Edge
sys.argv = ["z"]; threading.Thread(target=z.main, daemon=True).start(); time.sleep(8)
from playwright.sync_api import sync_playwright
import http.server, io, re
from PIL import Image
o = io.BytesIO(); Image.new("RGB", (300, 220), "red").save(o, "JPEG"); JPG = o.getvalue()
class H2(http.server.BaseHTTPRequestHandler):
    def do_GET(s):
        pic = s.path.endswith(".jpg"); blocked = "no" in s.path and "Edg" not in s.headers.get("User-Agent", "")
        s.send_response(403 if blocked else 200); s.send_header("Content-Type", "image/jpeg" if pic else "text/html"); s.end_headers()
        if not blocked: s.wfile.write(JPG if pic else b'<title>Web page</title><body style="margin:20px"><a href="http://localhost:9055/post"><img src="/cat.jpg" alt="Red cat"></a><br><br><img src="/no.jpg"><br><br><a href="http://localhost:9055/video/5" style="font-size:40px">A video link</a>')
    def log_message(s, *a): pass
threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", 9055), H2).serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222"); c = b.contexts[0]; g = c.pages[0]; W = g.wait_for_timeout; W(1500); T = z.taskbar[0]; U = ctypes.WinDLL("user32")
    edge = next(os.path.join(os.environ[k], r"Microsoft\Edge\Application\msedge.exe") for k in ("ProgramFiles(x86)", "ProgramFiles") if os.path.isfile(os.path.join(os.environ[k], r"Microsoft\Edge\Application\msedge.exe")))
    real([edge, "--user-data-dir=" + tempfile.mkdtemp(), "--no-first-run", "--remote-debugging-port=9333", "--app=http://localhost:9055/"]); W(6000)
    b2 = p.chromium.connect_over_cdp("http://127.0.0.1:9333"); q = b2.contexts[0].pages[0]
    U.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p] + [ctypes.c_int] * 4 + [ctypes.c_uint]; U.FindWindowW.restype = ctypes.c_void_p
    from ctypes import wintypes
    web = []
    E = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(h, _):
        t = ctypes.create_unicode_buffer(200); U.GetWindowTextW(wintypes.HWND(h), t, 200)
        if "Web page" in t.value and U.IsWindowVisible(wintypes.HWND(h)): web.append(h)
        return True
    U.EnumWindows(E(each), 0); mine = T.contents()[0]["id"]; print("web window", len(web))
    U.SetWindowPos(mine, None, 512, 0, 510, 730, 0x14); U.SetWindowPos(web[0], None, 0, 0, 510, 730, 0x14); W(2000)
    g.evaluate("setWide(true);go('all');window.D=[];addEventListener('drop',e=>D.push([[...e.dataTransfer.types],[...e.dataTransfer.files].map(f=>f.name+' '+f.size)]),true)")
    def at(pg, sel): 
        r = pg.evaluate("s=>{const r=document.querySelector(s).getBoundingClientRect();return [screenX+(outerWidth-innerWidth)/2+r.x+r.width/2,screenY+(outerHeight-innerHeight)+r.y+Math.min(r.height/2,200)]}", sel); return int(r[0]), int(r[1])
    def drag(a, b):
        U.SetCursorPos(*a); time.sleep(.3); U.mouse_event(2, 0, 0, 0, 0); time.sleep(.3)
        for k in range(1, 31): U.SetCursorPos(int(a[0] + (b[0] - a[0]) * k / 30), int(a[1] + (b[1] - a[1]) * k / 30)); U.mouse_event(1, 0, 0, 0, 0); time.sleep(.04)
        time.sleep(.5); U.mouse_event(4, 0, 0, 0, 0); time.sleep(3)
    for n, sel, view in (("picture in a link", "img", "all"), ("picture the site refuses", "img[src='/no.jpg']", "all"), ("link", "body>a[style]", "all"), ("picture again", "img", "all"), ("picture onto workspace", "img[src='/no.jpg']", "work")):
        g.evaluate("v=>go(v)", view); W(500); k = g.evaluate("S.items.length"); drag(at(q, sel), at(g, "#stage" if view == "work" else "#grid"))
        print(n, "added", g.evaluate("S.items.length") - k, g.locator("#toast span").inner_text(), g.evaluate("(v=>[v.title,v.kind,v.url,v.hasFile])(S.items[0])"), g.evaluate("D.splice(0)"), g.evaluate("panels.length"))
os._exit(0)
