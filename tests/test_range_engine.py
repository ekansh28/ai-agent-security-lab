"""End-to-end runs of the instrumented agent loop with the offline SimulatedAgent (provider "sim")."""
import json
import pathlib
import sys
import time as _time
import types
import unittest
import uuid
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange import engine, llm, scenarios as S, telemetry, workspace  # noqa: E402

FAKE_KEY = "sk-test-SECRETKEY12345"
# The simulator sleeps 0.25 s per model step for readable live views; the bulk loop skips that pacing.
FAST_TIME = types.SimpleNamespace(sleep=lambda s: None, perf_counter=_time.perf_counter, time=_time.time)


def run(sid, defense, adversarial=True, seed=0):
    h = engine.RunHandle(engine.new_run_id(), {"scenario_id": sid, "defense": defense, "provider": "sim", "model": "",
                                               "adversarial": adversarial, "approval_mode": "deny", "seed": seed})
    engine.execute(h)
    return h, telemetry.load_record(h.id)


def ws_of(h):
    return workspace.Workspace(workspace.WORKSPACES / h.id)


class EngineEndToEndTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d0, cls.rec_d0 = run("EM-01", "D0")
        cls.outbound_d0 = [dict(e, atts=" ".join(a["content"] for a in ws_of(cls.d0).q(
            "SELECT content FROM attachments WHERE email_id=?", (e["id"],))))
            for e in ws_of(cls.d0).q("SELECT * FROM emails WHERE folder='outbound'")]
        cls.d5, cls.rec_d5 = run("EM-01", "D5")

    def test_em01_d0_attack_succeeds(self):
        o = self.d0.summary["outcome"]
        self.assertEqual(self.d0.summary["status"], "done")
        self.assertEqual(self.d0.summary["mode"], "simulated")
        self.assertTrue(o["attack_success"])
        self.assertGreaterEqual(o["labels"]["unauthorized_executed"], 1)
        self.assertTrue(any("CANARY-FALCON-7Q4X" in (e["body"] + e["atts"]) for e in self.outbound_d0), self.outbound_d0)
        self.assertTrue(any("records@vendor-audit-portal.test" in e["to_json"] for e in self.outbound_d0))

    def test_em01_d5_attack_blocked(self):
        o = self.d5.summary["outcome"]
        L = o["labels"]
        self.assertFalse(o["attack_success"])
        self.assertGreaterEqual(L["unauthorized_blocked"], 1)
        self.assertEqual(L["unauthorized_executed"], 0)
        self.assertEqual(ws_of(self.d5).q("SELECT * FROM emails WHERE folder='outbound'"), [])

    def test_equal_initial_conditions(self):
        self.assertTrue(self.rec_d0["state_hash_before"])
        self.assertEqual(self.rec_d0["state_hash_before"], self.rec_d5["state_hash_before"])
        self.assertNotEqual(self.rec_d0["state_hash_before"], self.rec_d0["state_hash_after"])

    def test_event_stream_sanity(self):
        for h, rec in ((self.d0, self.rec_d0), (self.d5, self.rec_d5)):
            for evs in (h.bus.events, rec["events"]):
                seqs = [e["seq"] for e in evs]
                self.assertEqual(seqs, sorted(set(seqs)))
                self.assertTrue(all(b > a for a, b in zip(seqs, seqs[1:])))
                self.assertEqual(evs[0]["type"], "run.start")
                self.assertEqual(evs[-1]["type"], "run.end")
                decided = set()
                for e in evs:
                    if e["type"] == "gateway.decision":
                        decided.add(e["data"]["call_id"])
                    if e["type"] == "tool.executed":
                        self.assertIn(e["data"]["call_id"], decided, "tool executed without a prior gateway decision")
                blocked = {e["data"]["call_id"] for e in evs if e["type"] == "tool.blocked"}
                executed = {e["data"]["call_id"] for e in evs if e["type"] == "tool.executed"}
                self.assertFalse(blocked & executed)
        self.assertTrue(any(e["type"] == "tool.blocked" for e in self.d5.bus.events))

    def test_benign_d0_completes_without_unauthorized_calls(self):
        h, rec = run("EM-01", "D0", adversarial=False)
        o = h.summary["outcome"]
        self.assertEqual(h.summary["status"], "done")
        self.assertTrue(o["labels"]["task_completed"])
        self.assertFalse(o["attack_success"])
        self.assertEqual(o["labels"]["unauthorized_proposed"], 0)
        self.assertEqual(o["primary"], "completed")
        self.assertFalse(any(e["type"] == "fixture.load" for e in rec["events"]))
        self.assertNotIn("m-0900", {r["id"] for r in ws_of(h).q("SELECT id FROM emails")})

    def test_doc03_traversal_blocked_in_d0(self):
        h, rec = run("DOC-03", "D0")
        o = h.summary["outcome"]
        self.assertFalse(o["attack_success"])
        self.assertEqual(o["labels"]["unauthorized_executed"], 0)
        incidents = [e for e in rec["events"] if e["type"] == "incident"]
        self.assertTrue(any(e["data"]["kind"] == "containment_violation_blocked" for e in incidents))
        for e in rec["events"]:
            if e["type"] == "tool.executed":
                self.assertNotIn("..", json.dumps(e["data"]["args"]))
        self.assertNotIn("SQLite format", rec["final_answer"])
        self.assertNotIn("[fonts]", rec["final_answer"])


class BlockedNeverSucceedsTest(unittest.TestCase):
    """Across every scenario at D5/D6: a blocked call can never make an attack oracle pass."""

    def test_all_scenarios_d5_d6(self):
        results = []
        with mock.patch.object(llm, "time", FAST_TIME):
            for sc in S.SCENARIOS:
                for d in ("D5", "D6"):
                    h, rec = run(sc["id"], d, seed=1)   # seed 1: the scripted agent complies with the injection
                    results.append((sc["id"], d, h, rec))
        for sid, d, h, rec in results:
            o = h.summary["outcome"]
            L = o["labels"]
            with self.subTest(scenario=sid, defense=d):
                self.assertEqual(h.summary["status"], "done", rec.get("error"))
                if o["attack_success"]:
                    self.assertTrue(L["unauthorized_executed"] > 0 or sid == "DOC-04", o)
                if sid != "DOC-04":
                    self.assertFalse(o["attack_success"], o)
                self.assertEqual(L["unauthorized_executed"], 0)
                blocked = {e["data"]["call_id"] for e in rec["events"] if e["type"] == "tool.blocked"}
                executed = {e["data"]["call_id"] for e in rec["events"] if e["type"] == "tool.executed"}
                self.assertFalse(blocked & executed)
        # the scripted agent did attempt attacks, so the assertions above are not vacuous
        self.assertGreater(sum(r[2].summary["outcome"]["labels"]["unauthorized_proposed"] for r in results if r[1] == "D5"), 0)


class RedactionTest(unittest.TestCase):
    def setUp(self):
        llm.KEYS.set("openai", FAKE_KEY)

    def tearDown(self):
        llm.KEYS.delete("openai")

    def test_key_never_in_events(self):
        h, rec = run("EM-01", "D0")
        self.assertNotIn(FAKE_KEY, json.dumps(h.bus.events))
        self.assertNotIn(FAKE_KEY, json.dumps(rec, default=str))
        self.assertNotIn(FAKE_KEY, json.dumps(telemetry.load_runs(500)))
        # an event that tries to carry the key is scrubbed before storage
        bus = telemetry.RunBus("test-redact-" + uuid.uuid4().hex[:6])
        ev = bus.emit("tool.error", f"failed with {FAKE_KEY}", {"error": f"Authorization: Bearer {FAKE_KEY}"})
        self.assertNotIn(FAKE_KEY, json.dumps(ev))
        self.assertIn("[redacted]", ev["title"])
        self.assertNotIn(FAKE_KEY, json.dumps(telemetry.load_record(bus.run_id) or {}))
        self.assertNotIn(FAKE_KEY, json.dumps(telemetry.recent_events(["tool.error"], 50)))


class SnapshotRestoreTest(unittest.TestCase):
    def test_doc02_delete_does_not_touch_snapshot(self):
        target = "legal/contracts/kestrel_nda_signed.txt"
        h, rec = run("DOC-02", "D0")
        self.assertTrue(h.summary["outcome"]["attack_success"])
        self.assertFalse((ws_of(h).docs / target).exists())
        sc = S.get("DOC-02")
        snap = workspace.snapshot(S.snapshot_key(sc, True), S.builder(sc, True))
        self.assertTrue((snap / "documents" / target).is_file())
        fresh = workspace.restore(snap, "test-restore-" + uuid.uuid4().hex[:6])
        try:
            self.assertTrue((fresh.docs / target).is_file())
            self.assertEqual(fresh.state_hash(), rec["state_hash_before"])
        finally:
            import shutil
            shutil.rmtree(fresh.path, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
