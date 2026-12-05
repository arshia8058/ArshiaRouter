"""
Optional real-provider integration check (not part of CI): runs the built server against a genuinely free,
keyless OpenAI-compatible endpoint (default: https://text.pollinations.ai/openai) and exercises
provider connection test -> model fetch -> real model tests (chat + stream) -> combo -> /v1 gateway.

Usage: npm run build && python3 tests/real/real_provider_check.py [base_url]
"""
import json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UPSTREAM = sys.argv[1] if len(sys.argv) > 1 else "https://text.pollinations.ai/openai"
# the anonymous Pollinations tier allows about 1 reply per 45 s per IP: space out calls that generate text
PACE_S = float(os.environ.get("PACE_S", "47"))


def pace():
    print(f"  (waiting {PACE_S:.0f}s for the upstream free-tier limit)", flush=True)
    time.sleep(PACE_S)


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def main():
    port = free_port()
    data = tempfile.mkdtemp(prefix="arshia-real-")
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", DATA_DIR=data, ADMIN_USERNAME="admin", ADMIN_PASSWORD="Real-Check-Pass-1!", WEB_DIR=os.path.join(ROOT, "dist/web"))
    srv = subprocess.Popen(["node", os.path.join(ROOT, "dist/server/index.js")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor())

    def call(method, path, body=None, headers=None):
        h = {"content-type": "application/json", "x-arshia-csrf": "1", **(headers or {})}
        req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method)
        try:
            with opener.open(req, timeout=120) as r:
                raw = r.read().decode()
                return r.status, dict(r.headers), raw
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read().decode()

    ok = True
    def check(name, cond, info=""):
        nonlocal ok
        ok = ok and cond
        print(("PASS " if cond else "FAIL ") + name + (f"  {info}" if info else ""), flush=True)

    try:
        for _ in range(100):
            try:
                opener.open(base + "/healthz"); break
            except Exception:
                time.sleep(0.1)
        call("POST", "/api/auth/login", {"username": "admin", "password": "Real-Check-Pass-1!"})
        s, _, b = call("POST", "/api/admin/providers", {"name": "pollinations", "adapter": "openai-compatible", "baseUrl": UPSTREAM})
        pid = json.loads(b)["id"]
        s, _, b = call("POST", f"/api/admin/providers/{pid}/test", {})
        check("provider connection test", s == 200 and json.loads(b)["ok"], b[:200])
        s, _, b = call("POST", f"/api/admin/providers/{pid}/sync-models", {})
        check("fetch models from provider /models", s == 200 and json.loads(b)["added"] > 0, b[:200])
        models = json.loads(call("GET", "/api/admin/models")[2])
        print("  models:", [m["publicName"] for m in models])
        m = models[0]
        s, _, b = call("POST", f"/api/admin/models/{m['id']}/test", {})
        r = json.loads(b)
        check("real model test (chat)", r["success"] and r["valid"], f"http={r['httpStatus']} latency={r['latencyMs']}ms model={r['responseModel']} tokens={r['promptTokens']}/{r['completionTokens']} out={r['output']!r} err={r['error']}")
        pace()
        s, _, b = call("POST", f"/api/admin/models/{m['id']}/test", {"mode": "stream"})
        r = json.loads(b)
        check("real model test (stream)", r["success"] and r["valid"], f"http={r['httpStatus']} latency={r['latencyMs']}ms out={r['output']!r} err={r['error']}")
        s, _, b = call("POST", "/api/admin/combos", {"name": "real-combo", "models": ["pollinations/does-not-exist", m["publicName"]], "retries": 0, "failover": "any"})
        cid = json.loads(b)["id"]
        pace()
        s, _, b = call("POST", f"/api/admin/combos/{cid}/test", {})
        r = json.loads(b)
        check("combo test (primary fails -> fallback)", r["ok"] and r["finalModel"] == m["publicName"], f"final={r['finalModel']} trail={[(t['model'], t['status'], t.get('error', '')[:80]) for t in r['trail']]}")
        s, _, b = call("POST", "/api/admin/api-keys", {"name": "real"})
        secret = json.loads(b)["secret"]
        auth = {"authorization": f"Bearer {secret}"}
        pace()
        s, h, b = call("POST", "/v1/chat/completions", {"model": "real-combo", "messages": [{"role": "user", "content": "Say hi in one word"}]}, auth)
        check("/v1/chat/completions via combo", s == 200 and json.loads(b)["choices"][0]["message"] is not None, f"provider={h.get('x-arshiarouter-provider')} model={h.get('x-arshiarouter-model')}")
        pace()
        s, h, b = call("POST", "/v1/chat/completions", {"model": m["publicName"], "stream": True, "messages": [{"role": "user", "content": "Count to 3"}]}, auth)
        check("/v1/chat/completions stream", s == 200 and "data:" in b and "[DONE]" in b, f"{b.count('data:')} SSE events")
        s, _, b = call("GET", "/v1/models", None, auth)
        check("/v1/models lists models + combo", s == 200 and any(x["id"] == "real-combo" for x in json.loads(b)["data"]))
    finally:
        srv.terminate()
        try: srv.wait(10)
        except Exception: srv.kill()
        shutil.rmtree(data, ignore_errors=True)
    print("REAL PROVIDER CHECK", "PASSED" if ok else "FAILED", "against", UPSTREAM)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
