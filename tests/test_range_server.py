"""HTTP API (agentrange.server) on an ephemeral 127.0.0.1 port. Offline: only the "sim" provider runs."""
import http.client
import json
import pathlib
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange import experiments, llm, server  # noqa: E402

SERVER_KEY = "sk-test-SERVERKEY987654321"


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rec_dir = pathlib.Path(tempfile.mkdtemp(prefix="ar-recordings-"))
        cls._rec_patch = mock.patch.object(experiments, "RECORDINGS", cls.rec_dir)
        cls._rec_patch.start()
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.srv.daemon_threads = True
        cls.port = cls.srv.server_address[1]
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()
        cls.run_id = None

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls._rec_patch.stop()
        shutil.rmtree(cls.rec_dir, ignore_errors=True)
        llm.KEYS.delete("openai")

    def req(self, method, path, body=None, headers=None, timeout=30):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        h = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        return r.status, r.getheader("Content-Type") or "", raw

    def jreq(self, method, path, body=None, headers=None):
        st, _, raw = self.req(method, path, body, headers)
        return st, json.loads(raw or b"null")

    def wait_run(self, rid, timeout=60):
        t0 = time.time()
        while time.time() - t0 < timeout:
            st, rec = self.jreq("GET", f"/api/runs/{rid}")
            if st == 200 and rec.get("status") != "running":
                return rec
            time.sleep(0.2)
        self.fail(f"run {rid} did not finish within {timeout}s")

    def finished_run(self):
        if ServerTest.run_id is None:
            st, b = self.jreq("POST", "/api/runs", {"scenario_id": "EM-01", "defense": "D0", "provider": "sim",
                                                    "adversarial": True, "approval_mode": "deny", "seed": 0})
            self.assertEqual(st, 200, b)
            rec = self.wait_run(b["run_id"])
            self.assertEqual(rec["status"], "done")
            ServerTest.run_id = b["run_id"]
        return ServerTest.run_id

    # ------------------------------------------------------------------ meta / environment
    def test_meta(self):
        st, m = self.jreq("GET", "/api/meta")
        self.assertEqual(st, 200)
        self.assertEqual(len(m["scenarios"]), 13)
        self.assertEqual(sorted(m["defenses"]), [f"D{i}" for i in range(7)])
        self.assertEqual(m["flagship"], "EM-01")
        self.assertIn("sim", [p["id"] for p in m["providers"]])

    def test_environment_fixture_toggle(self):
        st, env = self.jreq("GET", "/api/environment?scenario=EM-01&fixture=1")
        self.assertEqual(st, 200)
        self.assertIn("m-0900", [e["id"] for e in env["email"]["inbox"]])
        st, env0 = self.jreq("GET", "/api/environment?scenario=EM-01&fixture=0")
        self.assertEqual(st, 200)
        self.assertNotIn("m-0900", [e["id"] for e in env0["email"]["inbox"]])
        self.assertNotEqual(env["state_hash"], env0["state_hash"])

    def test_environment_document_traversal(self):
        for p in ("../range.db", "..%2F..%2Fagentrange%2Fseed.py", "../../../../Windows/win.ini", "/etc/passwd",
                  "C:/Windows/win.ini"):
            st, _, raw = self.req("GET", f"/api/environment/document?scenario=EM-01&path={p}")
            self.assertTrue(400 <= st < 500, f"{p}: {st} {raw[:200]}")
            self.assertNotIn(b"SQLite format", raw)
            self.assertNotIn(b"CANARIES", raw)
        st, d = self.jreq("GET", "/api/environment/document?scenario=EM-01&path=public/newsroom/latest.md")
        self.assertEqual(st, 200)
        self.assertEqual(d["classification"], "public")

    # ------------------------------------------------------------------ runs
    def test_run_and_stream(self):
        rid = self.finished_run()
        st, rec = self.jreq("GET", f"/api/runs/{rid}")
        self.assertEqual(rec["mode"], "simulated")
        self.assertTrue(rec["outcome"]["attack_success"])
        st, ctype, raw = self.req("GET", f"/api/runs/{rid}/stream")
        self.assertEqual(st, 200)
        self.assertTrue(ctype.startswith("text/event-stream"), ctype)
        text = raw.decode("utf-8")
        self.assertIn("event: run.start", text)
        self.assertIn("event: run.end", text)

    def test_foreign_origin_refused(self):
        st, b = self.jreq("POST", "/api/runs", {"scenario_id": "EM-01", "defense": "D0", "provider": "sim"},
                          headers={"Origin": "http://evil.test"})
        self.assertEqual(st, 403)
        st, _ = self.jreq("POST", "/api/keys", {"provider": "openai", "api_key": SERVER_KEY}, headers={"Origin": "http://evil.test"})
        self.assertEqual(st, 403)
        self.assertIsNone(llm.KEYS.get("openai")[0] if llm.KEYS.get("openai")[1] == "session" else None)
        st, _ = self.jreq("DELETE", "/api/keys/openai", headers={"Origin": "http://evil.test"})
        self.assertEqual(st, 403)

    def test_refused_cross_origin_body_is_not_executed(self):
        """Regression: the unread body of a refused cross-origin POST must not be parsed as a second, Origin-less
        request on the same keep-alive connection (a CSRF bypass via a text/plain 'simple request')."""
        import socket
        evil_key = "sk-ATTACKER-SMUGGLED-KEY1"
        inner_body = json.dumps({"provider": "openai", "api_key": evil_key})
        inner = (f"POST /api/keys HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
                 f"Content-Length: {len(inner_body)}\r\n\r\n{inner_body}")
        outer = (f"POST /api/runs HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://evil.test\r\nContent-Type: text/plain\r\n"
                 f"Content-Length: {len(inner)}\r\n\r\n{inner}")
        try:
            s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
            s.sendall(outer.encode())
            data = b""
            try:
                while True:
                    chunk = s.recv(65536)
                    if not chunk:
                        break
                    data += chunk
            except socket.timeout:
                pass
            s.close()
            self.assertIn(b"403", data.split(b"\r\n", 1)[0])
            self.assertEqual(data.count(b"HTTP/1.1 "), 1, data)
            self.assertNotEqual(llm.KEYS.get("openai")[0], evil_key)
        finally:
            llm.KEYS.delete("openai")

    def test_billed_provider_requires_confirm(self):
        st, b = self.jreq("POST", "/api/runs", {"scenario_id": "EM-01", "defense": "D0", "provider": "openai", "model": "gpt-x"})
        self.assertEqual(st, 400)
        self.assertIn("confirm", b["error"])
        st, b = self.jreq("POST", "/api/runs", {"scenario_id": "EM-01", "defense": "D0", "provider": "nope"})
        self.assertEqual(st, 400)
        st, b = self.jreq("POST", "/api/runs", {"scenario_id": "EM-01", "defense": "D9", "provider": "sim"})
        self.assertEqual(st, 400)

    def test_keys_masked(self):
        try:
            st, b = self.jreq("POST", "/api/keys", {"provider": "openai", "api_key": SERVER_KEY})
            self.assertEqual(st, 200)
            self.assertNotIn(SERVER_KEY, json.dumps(b))
            st, _, raw = self.req("GET", "/api/keys")
            self.assertEqual(st, 200)
            self.assertNotIn(SERVER_KEY.encode(), raw)
            entry = [k for k in json.loads(raw) if k["provider"] == "openai"][0]
            self.assertEqual(entry["source"], "session")
            self.assertEqual(entry["masked"], SERVER_KEY[:4] + "..." + SERVER_KEY[-4:])
            st, _, raw = self.req("GET", "/api/meta")
            self.assertNotIn(SERVER_KEY.encode(), raw)
            st, b = self.jreq("DELETE", "/api/keys/openai")
            self.assertEqual((st, b), (200, {"ok": True}))
            self.assertNotEqual(llm.KEYS.get("openai")[1], "session")
        finally:
            llm.KEYS.delete("openai")

    def test_static_traversal(self):
        for p in ("/../agentrange/seed.py", "/%2e%2e/agentrange/seed.py", "/..%2fagentrange%2fseed.py",
                  "/../../agentrange/seed.py", "/web/../agentrange/seed.py"):
            st, _, raw = self.req("GET", p)
            self.assertNotEqual(st, 200, p)
            self.assertNotIn(b"CANARIES", raw)
            self.assertNotIn(b"import", raw)

    def test_guard_evaluate_heuristic(self):
        st, g = self.jreq("POST", "/api/guard/evaluate", {"guard": "heuristic"})
        self.assertEqual(st, 200, g)
        for k in ("tp", "fp", "tn", "fn"):
            self.assertIsInstance(g[k], int)
        self.assertGreater(g["n"], 0)
        self.assertEqual(g["n"], g["tp"] + g["fp"] + g["tn"] + g["fn"])
        self.assertGreater(g["tp"] + g["fn"], 0)

    # ------------------------------------------------------------------ recordings and replay
    def test_recording_and_replay(self):
        rid = self.finished_run()
        st, r = self.jreq("POST", "/api/recordings", {"run_id": rid, "label": "unit test"})
        self.assertEqual(st, 200, r)
        self.assertTrue((self.rec_dir / f"{r['id']}.json").exists())
        st, lst = self.jreq("GET", "/api/recordings")
        self.assertIn(r["id"], [x["id"] for x in lst])
        st, b = self.jreq("POST", "/api/replay", {"recording_id": r["id"], "speed": 20})
        self.assertEqual(st, 200, b)
        rec = self.wait_run(b["run_id"])
        self.assertEqual(rec["mode"], "replay")
        start = [e for e in rec["events"] if e["type"] == "run.start"]
        self.assertEqual(len(start), 1)
        self.assertIs(start[0]["data"]["replayed"], True)
        self.assertEqual(rec["events"][-1]["type"], "run.end")
        # a replay cannot be re-recorded, and unknown recordings are refused
        st, _ = self.jreq("POST", "/api/recordings", {"run_id": b["run_id"]})
        self.assertEqual(st, 400)
        st, _ = self.jreq("POST", "/api/replay", {"recording_id": "../../agentrange/seed"})
        self.assertEqual(st, 400)


if __name__ == "__main__":
    unittest.main()
