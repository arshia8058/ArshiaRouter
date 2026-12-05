"""
Mobile form regression test (Android Chrome emulation, touch, 390x844).

Bug (v1.3.1): on mobile the on-screen keyboard closed while typing in "Add Provider"
(and every other dialog form). This test reproduces it headlessly:

- every dialog form is opened on a phone-sized touch viewport
- each text field is tapped and a long string (slashes, colons, Persian text) is typed in chunks
- between chunks we simulate what happens on a real phone while typing:
    * the keyboard opens: the viewport shrinks (window.innerHeight / visualViewport resize)
    * the page's background polling fires (fake clock advanced past every poll interval)
- after every chunk the focused element must still be the same DOM node, the node must not
  have been replaced, and the value must contain everything typed so far
- with the keyboard "open" the dialog's primary button must be reachable (inside the visual viewport)

Before the fix this fails: the Modal's focus effect re-ran on each parent re-render and moved
focus to the dialog's first focusable element (the close button), which closes the keyboard.

Usage: npm run build && python3 tests/ui/mobile_forms.py
"""
import json, os, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
USER, PASS = "admin", "Mobile-Check-Pass-123!"
LONG = "openrouter/meta-llama/llama-3.3-70b-instruct:free سلام دنیا 0123456789"
ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, status, obj):
        b = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.endswith("/models"):
            return self._json(200, {"object": "list", "data": [{"id": "gpt-mock", "object": "model"}]})
        self._json(404, {"error": {"message": "nope"}})

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        self.rfile.read(n)
        self._json(200, {"id": "x", "object": "chat.completion", "model": "gpt-mock", "choices": [{"index": 0, "message": {"role": "assistant", "content": "OK"}, "finish_reason": "stop"}]})


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


MARK_JS = """(i) => { const el = document.activeElement; if (!el) return null; el.dataset.mfMark = String(i); window.__mfNode = el; return el.tagName; }"""
CHECK_JS = """(i) => {
  const el = document.activeElement;
  const node = window.__mfNode;
  return {
    same: el === node,
    connected: !!(node && node.isConnected),
    mark: el && el.dataset ? el.dataset.mfMark || null : null,
    active: el ? (el.tagName + (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '')) : null,
    value: node ? node.value : null
  };
}"""


def keyboard_open(page):
    """Simulate the soft keyboard opening: layout viewport shrinks + visualViewport resize event."""
    page.set_viewport_size({"width": 390, "height": 470})
    page.evaluate("() => { window.dispatchEvent(new Event('resize')); window.visualViewport && window.visualViewport.dispatchEvent(new Event('resize')); }")


def keyboard_closed(page):
    page.set_viewport_size({"width": 390, "height": 844})


def poll_tick(page):
    # the panels polls run every 10-20 s; also let in-flight fetches resolve
    page.clock.run_for(21_000)
    page.wait_for_timeout(150)


def exercise_dialog(page, name, failures, stats):
    dlg = page.locator("[role=dialog]").last
    dlg.wait_for(state="visible")
    page.wait_for_timeout(250)
    page.clock.run_for(200)
    fields = dlg.locator("input:not([type=checkbox]):not([type=file]):not([type=radio]):not([type=hidden]):not([type=date]):not([type=datetime-local]):not([type=time]):not([type=color]), textarea")
    count = fields.count()
    if count == 0:
        failures.append((name, "no fields found"))
        return
    for i in range(count):
        f = fields.nth(i)
        if not f.is_visible() or f.is_disabled():
            continue
        typ = f.get_attribute("type") or "text"
        text = "12345" if typ == "number" else LONG
        f.scroll_into_view_if_needed()
        f.tap()
        page.wait_for_timeout(60)
        page.evaluate("() => { const el = document.activeElement; if (el && 'value' in el && el.type !== 'number') { el.select && el.select(); } }")
        page.keyboard.press("Control+A")
        page.keyboard.press("Delete")
        tag = page.evaluate(MARK_JS, i)
        if tag not in ("INPUT", "TEXTAREA"):
            failures.append((name, f"field {i}: tap did not focus it (active={tag})"))
            continue
        chunks = [text[j:j + 12] for j in range(0, len(text), 12)]
        typed = ""
        for k, ch in enumerate(chunks):
            page.keyboard.type(ch)
            typed += ch
            if k == 0:
                keyboard_open(page)
            poll_tick(page)
            r = page.evaluate(CHECK_JS, i)
            stats["checks"] += 1
            want = typed if typ != "number" else typed
            if not (r["same"] and r["connected"]):
                failures.append((name, f"field {i}: focus lost after chunk {k} (active={r['active']}, node connected={r['connected']})"))
                break
            if typ != "number" and want not in (r["value"] or ""):
                failures.append((name, f"field {i}: value lost (have {r['value']!r}, want {want!r})"))
                break
        # with the keyboard open the dialog's action buttons must be reachable inside the visual viewport
        foot = dlg.locator("[data-dialog-footer] button").first
        if foot.count():
            box = foot.bounding_box()
            vvh = page.evaluate("() => window.visualViewport ? window.visualViewport.height : window.innerHeight")
            stats["checks"] += 1
            if not box or box["y"] + box["height"] > vvh + 1 or box["y"] < 0:
                failures.append((name, f"field {i}: footer button outside visible area with keyboard open (box={box}, vv={vvh})"))
        keyboard_closed(page)
        stats["fields"] += 1


def main():
    mock = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    mock_url = f"http://127.0.0.1:{mock.server_address[1]}/v1"
    port = free_port()
    data = tempfile.mkdtemp(prefix="arshia-mobile-")
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", DATA_DIR=data, ADMIN_USERNAME=USER, ADMIN_PASSWORD=PASS, WEB_DIR=os.path.join(ROOT, "dist/web"))
    srv = subprocess.Popen(["node", os.path.join(ROOT, "dist/server/index.js")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{port}"
    failures = []
    stats = {"fields": 0, "checks": 0, "dialogs": 0}
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(base + "/healthz")
                break
            except Exception:
                time.sleep(0.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=3, user_agent=ANDROID_UA)
            req = ctx.request
            H = {"x-arshia-csrf": "1"}
            assert req.post(base + "/api/auth/login", data={"username": USER, "password": PASS}, headers=H).ok
            api = lambda m, u, d=None: getattr(req, m)(base + u, data=d, headers=H) if d is not None else getattr(req, m)(base + u, headers=H)
            assert api("put", "/api/admin/settings", {"allowPrivateProviderUrls": True, "adminRateLimitPerMin": 100000}).ok
            p = api("post", "/api/admin/providers", {"name": "mock", "adapter": "openai-compatible", "baseUrl": mock_url, "apiKey": "sk-mobile-000000001"}).json()
            api("post", f"/api/admin/providers/{p['id']}/sync-models", {})
            api("post", "/api/admin/combos", {"name": "c1", "models": ["mock/gpt-mock"]})

            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.clock.install()

            def open_dialog(route, button, setup=None):
                page.goto(f"{base}/#/{route}")
                page.reload()
                page.wait_for_load_state("networkidle")
                page.clock.run_for(500)
                if setup:
                    setup()
                try:
                    page.get_by_role("button", name=button).first.click(timeout=10_000)
                except Exception:
                    page.screenshot(path="/tmp/mf-fail.png")
                    print(page.evaluate("() => document.body.innerText.slice(0, 600)"))
                    raise

            def provider_tabs(label):
                for tab in ["عمومی", "احراز هویت و هدرها", "مسیرها و پارامترها"]:
                    page.locator("[role=dialog]").last.get_by_role("button", name=tab, exact=True).click()
                    if tab == "احراز هویت و هدرها":
                        page.locator("[role=dialog]").last.get_by_role("button", name="افزودن هدر").click()
                    exercise_dialog(page, f"{label} / {tab}", failures, stats)
                stats["dialogs"] += 1

            # 1. Add Provider (the reported bug), every tab
            open_dialog("providers", "افزودن Provider")
            provider_tabs("add-provider")
            page.keyboard.press("Escape")
            # 2. Edit Provider
            open_dialog("providers", "ویرایش")
            provider_tabs("edit-provider")
            page.keyboard.press("Escape")
            # 3. Add key
            open_dialog("providers", "افزودن کلید")
            exercise_dialog(page, "add-key", failures, stats); stats["dialogs"] += 1
            page.keyboard.press("Escape")
            # 4. Add model
            open_dialog("models", "افزودن دستی")
            exercise_dialog(page, "add-model", failures, stats); stats["dialogs"] += 1
            page.keyboard.press("Escape")
            # 5. Combo
            open_dialog("combos", "Combo جدید")
            exercise_dialog(page, "new-combo", failures, stats); stats["dialogs"] += 1
            page.keyboard.press("Escape")
            # 6. API key
            open_dialog("keys", "ساخت کلید")
            exercise_dialog(page, "new-api-key", failures, stats); stats["dialogs"] += 1
            page.keyboard.press("Escape")
            if errors:
                failures.append(("pageerror", errors))
            browser.close()
    finally:
        srv.terminate()
        try:
            srv.wait(10)
        except Exception:
            srv.kill()
        mock.shutdown()
        shutil.rmtree(data, ignore_errors=True)
    print(f"dialogs={stats['dialogs']} fields={stats['fields']} checks={stats['checks']}")
    if failures:
        for f in failures[:40]:
            print("FAILURE:", f)
        print(f"{len(failures)} failure(s)")
        sys.exit(1)
    print("mobile form check passed")


if __name__ == "__main__":
    main()
