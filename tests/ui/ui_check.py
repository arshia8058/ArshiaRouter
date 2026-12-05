"""
Headless UI check for every panel page at 390px (mobile) and 1366px (desktop).

- starts a tiny OpenAI-compatible mock upstream (Python) and the built server (dist/server/index.js)
- seeds real data through the admin API (provider, model fetch, real model tests, combo, API key, requests)
- opens every page in Chromium, fails on console errors / page errors / horizontal overflow
- saves screenshots to $SHOT_DIR (default ../screenshots-v1.2)

Usage: npm run build && python3 tests/ui/ui_check.py
"""
import json, os, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SHOT_DIR = os.environ.get("SHOT_DIR", os.path.join(os.path.dirname(ROOT), "screenshots-v1.4"))
PAGES = ["dashboard", "providers", "models", "combos", "testing", "keys", "analytics", "logs", "settings"]
USER, PASS = "admin", "Ui-Check-Pass-123!"
GH_TOKEN = "github_pat_UI_CHECK_0000000000"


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
        # fake GitHub API for the in-panel updater (private repo: 404 without the token)
        if self.path.startswith("/gh/repos/"):
            if self.headers.get("authorization") != "Bearer " + GH_TOKEN:
                return self._json(404, {"message": "Not Found"})
            if self.path == "/gh/repos/arshia8058/ArshiaRouter/releases/latest":
                return self._json(200, {"tag_name": "v9.9.0", "name": "ArshiaRouter v9.9.0", "draft": False, "prerelease": False,
                                        "published_at": "2026-12-05T10:00:00Z", "html_url": "https://github.com/arshia8058/ArshiaRouter/releases/tag/v9.9.0",
                                        "body": "## تغییرات\n- به‌روزرسانی از داخل پنل\n- رفع چند اشکال کوچک\n- Improved streaming stability",
                                        "assets": [{"name": "ArshiaRouter-v9.9.0.zip", "state": "uploaded", "size": 1280000, "url": "http://127.0.0.1:1/asset", "browser_download_url": "https://example.invalid/a.zip"}]})
            return self._json(404, {"message": "Not Found"})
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
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", DATA_DIR=data, ADMIN_USERNAME=USER, ADMIN_PASSWORD=PASS, WEB_DIR=os.path.join(ROOT, "dist/web"),
               ARSHIA_SELF_UPDATE="1", UPDATE_API_BASE=f"http://127.0.0.1:{mock.server_address[1]}/gh")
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
            p3 = api("post", "/api/admin/providers", {
                "name": "سرویس سفارشی من", "adapter": "custom-http", "baseUrl": mock_url, "apiKey": "ui-custom-key-1234567890",
                "headers": {"X-Client": "ui-check", "X-Signature": "sig_0123456789abcdef0123456789"},
                "options": {"authStyle": "header", "authHeaderName": "X-Custom-Token", "paths": {"chat": "/chat/completions", "models": "/models"},
                            "extraBody": {"tenant": "ui"}, "defaultModel": "gpt-mock",
                            "custom": {"requestTemplate": json.dumps({"model": "{{model}}", "messages": "{{messages}}", "max_tokens": "{{max_tokens}}"}),
                                       "response": {"content": "choices[0].message.content", "promptTokens": "usage.prompt_tokens", "completionTokens": "usage.completion_tokens"},
                                       "models": {"listPath": "data", "idField": "id"}, "stream": {"mode": "none"}}}}).json()
            assert "id" in p3, p3
            assert api("post", f"/api/admin/providers/{p3['id']}/sync-models", {}).ok
            r = api("post", f"/api/admin/providers/{p3['id']}/test-message", {})
            assert r.json().get("valid"), r.text()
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
            # updater: first a check without the token (private repo → clear error), then with it
            r = api("post", "/api/admin/update/check", {})
            assert r.status == 502 and r.json().get("code") == "github_token_required", r.text()
            assert api("put", "/api/admin/update/config", {"token": GH_TOKEN}).ok
            r = api("post", "/api/admin/update/check", {})
            assert r.ok and r.json()["newer"] and GH_TOKEN not in r.text(), r.text()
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
                # updater card (Settings → System) and its install confirmation (cancelled)
                errors.clear()
                page.goto(f"{base}/#/settings?tab=update"); page.reload(); page.wait_for_load_state("networkidle"); page.wait_for_timeout(700)
                assert page.get_by_text("منبع به‌روزرسانی (GitHub Releases)").count() > 0, "update card missing"
                overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-settings-update.png"), full_page=True)
                status = "ok" if not errors and overflow <= 0 else "FAIL"
                print(f"{tag:13} update     overflow={overflow:<4} console_errors={len(errors)} {status}")
                if errors or overflow > 0:
                    failures.append((tag, "settings-update", overflow, list(errors)))
                page.get_by_role("button", name="نصب نسخهٔ 9.9.0").click()
                page.wait_for_timeout(400)
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-settings-update-confirm.png"))
                page.keyboard.press("Escape")
                # extra interactive views: combo test modal and model test detail
                page.goto(f"{base}/#/combos"); page.wait_for_load_state("networkidle")
                page.get_by_role("button", name="تست").first.click()
                page.get_by_role("button", name="اجرا").click()
                page.wait_for_timeout(1200)
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-combos-test-modal.png"))
                # custom provider dialog: every tab of the edit dialog + the new-provider dialog
                page.goto(f"{base}/#/providers"); page.wait_for_load_state("networkidle"); page.wait_for_timeout(500)
                card = page.locator("section.card", has_text="سرویس سفارشی من").first
                card.get_by_role("button", name="ویرایش").first.click()
                page.wait_for_timeout(400)
                for i, tab in enumerate(["عمومی", "احراز هویت و هدرها", "مسیرها و پارامترها", "Custom HTTP"]):
                    errors.clear()
                    page.get_by_role("button", name=tab, exact=True).click()
                    page.wait_for_timeout(300)
                    overflow = page.evaluate("() => Math.max(document.documentElement.scrollWidth - window.innerWidth, ...[...document.querySelectorAll('[role=dialog], .modal, dialog')].map(d => d.scrollWidth - d.clientWidth))")
                    page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-custom-provider-{i + 1}.png"))
                    status = "ok" if not errors and overflow <= 0 else "FAIL"
                    print(f"{tag:13} custom-tab{i + 1} overflow={overflow:<4} console_errors={len(errors)} {status}")
                    if errors or overflow > 0:
                        failures.append((tag, f"custom-tab{i + 1}", overflow, list(errors)))
                page.keyboard.press("Escape")
                # full provider diagnostics dialog (real requests to the mock; its tool test fails → classified)
                card = page.locator("section.card", has_text="mock-openai").first
                card.get_by_role("button", name="تست کامل").first.click()
                page.get_by_role("button", name="اجرای تست‌ها").click()
                page.wait_for_timeout(2500)
                overflow = page.evaluate("() => Math.max(document.documentElement.scrollWidth - window.innerWidth, ...[...document.querySelectorAll('[role=dialog]')].map(d => d.scrollWidth - d.clientWidth))")
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-provider-diagnose.png"))
                assert page.get_by_text("Streaming").count() > 0, "diagnose results missing"
                print(f"{tag:13} diagnose   overflow={overflow:<4} console_errors={len(errors)} {'ok' if not errors and overflow <= 0 else 'FAIL'}")
                if errors or overflow > 0:
                    failures.append((tag, "diagnose", overflow, list(errors)))
                page.keyboard.press("Escape")
                card = page.locator("section.card", has_text="سرویس سفارشی من").first
                card.get_by_role("button", name="ویرایش").first.click()
                page.wait_for_timeout(400)
                page.get_by_role("button", name="پیام تست").click()
                page.wait_for_timeout(1500)
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-custom-provider-test-message.png"))
                assert page.get_by_text("پاسخ gpt-mock").count() > 0, "test message result not shown"
                page.keyboard.press("Escape")
                page.goto(f"{base}/#/dashboard"); page.goto(f"{base}/#/providers"); page.wait_for_load_state("networkidle")
                page.get_by_role("button", name="افزودن Provider").first.click()
                page.wait_for_timeout(300)
                page.locator("select").first.select_option("custom-http")
                page.wait_for_timeout(300)
                page.get_by_role("button", name="Custom HTTP", exact=True).click()
                page.wait_for_timeout(300)
                page.screenshot(path=os.path.join(SHOT_DIR, f"{tag}-custom-provider-new.png"))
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
