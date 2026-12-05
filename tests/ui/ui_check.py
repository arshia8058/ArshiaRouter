"""
Headless UI check for every panel page at 390px (mobile) and 1366px (desktop).

- starts a tiny OpenAI-compatible mock upstream (Python) and the built server (dist/server/index.js)
- seeds real data through the admin API (provider, model fetch, real model tests, combo, API key, requests)
- opens every page in Chromium, fails on console errors / page errors / horizontal overflow
- saves screenshots to $SHOT_DIR (default ../screenshots-v1.1)

Usage: npm run build && python3 tests/ui/ui_check.py
"""
import json, os, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SHOT_DIR = os.environ.get("SHOT_DIR", os.path.join(os.path.dirname(ROOT), "screenshots-v1.1"))
PAGES = ["dashboard", "providers", "models", "combos", "testing", "keys", "analytics", "logs", "settings"]
USER, PASS = "admin", "Ui-Check-Pass-123!"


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
            return self._json(200, {"object": "list", "data": [{"id": i, "object": "model"} for i in ["gpt-mock", "fast-mock", "embed-mock", "broken-mock"]]})
        self._json(404, {"error": {"message": "nope"}})

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        if self.path.endswith("/embeddings"):
            return self._json(200, {"object": "list", "data": [{"embedding": [0.1, 0.2]}], "model": body.get("model"), "usage": {"prompt_tokens": 2, "total_tokens": 2}})
        if body.get("model") == "broken-mock":
            return self._json(503, {"error": {"message": "model overloaded"}})
        if body.get("stream"):
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            for w in ["OK", "!"]:
                self.wfile.write(f"data: {json.dumps({'model': body.get('model'), 'choices': [{'index': 0, 'delta': {'content': w}}]})}\n\n".encode())
            self.wfile.write(f"data: {json.dumps({'model': body.get('model'), 'choices': [], 'usage': {'prompt_tokens': 4, 'completion_tokens': 2}})}\n\ndata: [DONE]\n\n".encode())
            return
        self._json(200, {"id": "x", "object": "chat.completion", "model": body.get("model"), "choices": [{"index": 0, "message": {"role": "assistant", "content": "OK"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 4, "completion_tokens": 1}})


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def main():
    os.makedirs(SHOT_DIR, exist_ok=True)
    mock = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    mock_url = f"http://127.0.0.1:{mock.server_address[1]}/v1"
    port = free_port()
    data = tempfile.mkdtemp(prefix="arshia-ui-")
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", DATA_DIR=data, ADMIN_USERNAME=USER, ADMIN_PASSWORD=PASS, WEB_DIR=os.path.join(ROOT, "dist/web"))
    srv = subprocess.Popen(["node", os.path.join(ROOT, "dist/server/index.js")], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{port}"
    failures = []
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(base + "/healthz")
                break
            except Exception:
                time.sleep(0.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context()
            req = ctx.request
            r = req.post(base + "/api/auth/login", data={"username": USER, "password": PASS}, headers={"x-arshia-csrf": "1"})
            assert r.ok, r.text()
            H = {"x-arshia-csrf": "1"}
            api = lambda m, u, d=None: getattr(req, m)(base + u, data=d, headers=H) if d is not None else getattr(req, m)(base + u, headers=H)
            assert api("put", "/api/admin/settings", {"allowPrivateProviderUrls": True}).ok
            p1 = api("post", "/api/admin/providers", {"name": "mock-openai", "adapter": "openai-compatible", "baseUrl": mock_url, "apiKey": "sk-ui-check-0000000001"}).json()
            p2 = api("post", "/api/admin/providers", {"name": "backup", "adapter": "openai-compatible", "baseUrl": mock_url, "apiKey": "sk-ui-check-0000000002"}).json()
            for p in (p1, p2):
                assert api("post", f"/api/admin/providers/{p['id']}/sync-models", {}).ok
            models = api("get", "/api/admin/models").json()
            assert api("post", "/api/admin/model-tests/batch", {"providerId": p1["id"]}).ok
            api("post", f"/api/admin/models/{models[0]['id']}/test", {"mode": "stream"})
            c = api("post", "/api/admin/combos", {"name": "smart", "description": "primary → backup", "models": ["mock-openai/broken-mock", "backup/gpt-mock"], "retries": 0}).json()
            api("post", "/api/admin/combos", {"name": "fast-chain", "models": ["mock-openai/fast-mock", "backup/fast-mock"], "timeoutMs": 20000, "failover": "any"})
            api("post", f"/api/admin/combos/{c['id']}/test", {})
            key = api("post", "/api/admin/api-keys", {"name": "ui-check"}).json()
            for model in ["smart", "mock-openai/gpt-mock", "fast-chain", "backup/fast-mock"]:
                r = req.post(base + "/v1/chat/completions", data={"model": model, "messages": [{"role": "user", "content": "hi"}]}, headers={"authorization": f"Bearer {key['secret']}"})
                assert r.ok, (model, r.status, r.text())
            time.sleep(1.2)  # batched log writer

            for width, height, tag in [(390, 844, "mobile-390"), (1366, 900, "desktop-1366")]:
                page = ctx.new_page()
                page.set_viewport_size({"width": width, "height": height})
                errors = []
                page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
                page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
                for name in PAGES:
                    errors.clear()
                    page.goto(f"{base}/#/{name}")
                    page.wait_for_load_state("networkidle")
                    page.wait_for_timeout(700)
                    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                    page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-{name}.png"), full_page=True)
                    status = "ok" if not errors and overflow <= 0 else "FAIL"
                    print(f"{tag:13} {name:10} overflow={overflow:<4} console_errors={len(errors)} {status}")
                    if errors or overflow > 0:
                        failures.append((tag, name, overflow, list(errors)))
                # extra interactive views: combo test modal and model test detail
                page.goto(f"{base}/#/combos"); page.wait_for_load_state("networkidle")
                page.get_by_role("button", name="تست").first.click()
                page.get_by_role("button", name="اجرا").click()
                page.wait_for_timeout(1200)
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-combos-test-modal.png"))
                page.close()
            browser.close()
    finally:
        srv.terminate()
        try:
            srv.wait(10)
        except Exception:
            srv.kill()
        mock.shutdown()
        shutil.rmtree(data, ignore_errors=True)
    if failures:
        for f in failures:
            print("FAILURE:", f)
        sys.exit(1)
    print(f"UI check passed: {len(PAGES)} pages x 2 viewports, screenshots in {SHOT_DIR}")


if __name__ == "__main__":
    main()
