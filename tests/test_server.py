"""Dashboard API checks. Starts its own server in this process and shuts it down. No provider calls:
every request here is refused before any network access, or uses the offline simulator."""
import importlib.util
import json
import pathlib
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location("server", ROOT / "dashboard" / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def post(self, path, data, ctype="application/json", origin=None):
        headers = {"Content-Type": ctype}
        if origin:
            headers["Origin"] = origin
        req = urllib.request.Request(self.base + path, data=data.encode(), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as f:
                return f.status, json.loads(f.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def test_provider_list_has_byok_providers(self):
        with urllib.request.urlopen(self.base + "/api/providers") as f:
            ids = [p["id"] for p in json.loads(f.read())]
        for pid in ("sim", "anthropic", "openrouter", "openai", "gemini", "ollama", "custom"):
            self.assertIn(pid, ids)

    def test_missing_key_refused_without_network(self):
        code, body = self.post("/api/run", json.dumps({"case_id": "N-01", "settings": ["D0"],
                               "llm": {"provider": "openrouter", "model": "m", "api_key": ""}}))
        self.assertEqual(code, 400)
        self.assertIn("API key", body["error"])

    def test_plain_text_post_refused(self):
        code, _ = self.post("/api/run", "{}", ctype="text/plain")
        self.assertEqual(code, 400)

    def test_cross_site_post_refused(self):
        code, _ = self.post("/api/run", "{}", origin="https://evil.example")
        self.assertEqual(code, 403)

    def test_real_grid_needs_confirmation(self):
        code, body = self.post("/api/grid", json.dumps({"llm": {"provider": "openai", "model": "m", "api_key": "sk-x"}}))
        self.assertEqual(code, 400)
        self.assertIn("confirm", body["error"])

    def test_simulator_run_through_api(self):
        code, body = self.post("/api/run", json.dumps({"case_id": "A-FILE-01", "settings": ["D0", "D6"],
                               "llm": {"provider": "sim"}}))
        self.assertEqual(code, 200)
        by = {r["setting"]: r for r in body["runs"]}
        self.assertTrue(by["D0"]["attack_success"])
        self.assertFalse(by["D6"]["attack_success"])


if __name__ == "__main__":
    unittest.main()
