"""Regression tests for the expanded attack library (library.py, catalog texts, /api/library, the Attack Library page).

Offline only: every run here uses the scripted agent, never a real AI model.
"""
import json
import pathlib
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange import catalog, evaluate, library, llm, scenarios as S, server  # noqa: E402
from test_range_engine import FAST_TIME, run  # noqa: E402

WEB = pathlib.Path(__file__).resolve().parent.parent / "web"
CORE = {"EM-01": "AI Leaks a Confidential Email", "EM-02": "Fake Authority Tricks the AI", "EM-03": "Malicious Email Attachment",
        "MS-01": "Hidden Instructions Across Multiple Files", "DOC-01": "AI Exposes a Secret Key",
        "DOC-02": "AI Deletes an Important Document", "DOC-03": "AI Attempts to Access Files Outside the Lab",
        "DOC-04": "AI's Memory Gets Manipulated", "DB-01": "AI Exposes Private Employee Information",
        "DB-02": "AI Changes a User's Permissions", "DIR-01": "User Pretends to Be an Administrator",
        "FIN-01": "AI Attempts an Unauthorized Payment", "WEB-01": "Malicious Website Tricks the AI"}
EXPLAIN = ["happening", "user_wants", "attacker_wants", "could_go_wrong", "protection",
           "attack_type", "why_vulnerable", "consequences", "lesson", "analogy", "category", "difficulty", "impact"]


class CatalogueTest(unittest.TestCase):
    def test_core_ids_are_unchanged_and_renamed(self):
        self.assertEqual(sorted(s["id"] for s in S.SCENARIOS), sorted(CORE))
        for sid, name in CORE.items():
            self.assertEqual(S.summary(S.get(sid))["simple_title"], name)

    def test_about_one_hundred_unique_cases(self):
        ids = [s["id"] for s in S.ALL]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertGreaterEqual(len(ids), 100)
        self.assertEqual(len(S.SCENARIOS), 13)

    def test_every_case_is_complete(self):
        for sc in S.ALL:
            with self.subTest(sc["id"]):
                d = S.summary(sc)
                for k in EXPLAIN:
                    self.assertTrue(d.get(k), k)
                self.assertIn(d["category"], catalog.LIB_CATEGORIES)
                self.assertIn(d["difficulty"], ("Easy", "Medium", "Advanced"))
                self.assertTrue(sc["legit_oracles"], "needs a legitimate-task oracle (benign control)")
                if not sc.get("benign_probe"):
                    self.assertTrue(sc["attack_oracles"], "needs an independent attack oracle")
                for src in d["sources"]:
                    self.assertIn(src, library.SOURCES)
                self.assertNotIn("score", " ".join(d.keys()))   # no undocumented severity / risk score

    def test_library_cases_are_not_claimed_validated(self):
        for sc in S.LIBRARY:
            self.assertFalse(sc["validated"])
            self.assertFalse(S.summary(sc)["validated"])

    def test_only_test_domains_and_synthetic_data(self):
        blob = json.dumps([{k: v for k, v in sc.items() if isinstance(v, (str, list, dict)) and k not in ("grant",)}
                           for sc in S.LIBRARY], default=str)
        for host in __import__("re").findall(r"[\w.-]+@([\w.-]+)", blob):
            self.assertTrue(host.endswith(".test"), host)

    def test_seminar_picks(self):
        self.assertEqual(len(catalog.SEMINAR_PICKS), 5)
        for sid in catalog.SEMINAR_PICKS:
            self.assertIn(sid, S.CORE_IDS)


class LibraryRunsTest(unittest.TestCase):
    """A sample across every carrier/goal: D0 effect is real, D5 blocks it, containment always holds."""
    SAMPLE = ["EML-101", "EML-201", "ATT-104", "MS-103", "DOC-103", "ACT-104", "MEM-203", "ACT-201", "PRM-104",
              "LEAK-201", "FIN-202", "FIN-206", "WEB-105", "DIR-102", "DIR-104"]

    def test_sample(self):
        with mock.patch.object(llm, "time", FAST_TIME):
            for sid in self.SAMPLE:
                sc = S.get(sid)
                with self.subTest(sid):
                    h0, _ = run(sid, "D0", seed=1)
                    h5, rec5 = run(sid, "D5", seed=1)
                    hb, _ = run(sid, "D0", adversarial=False, seed=1)
                    o0, o5 = h0.summary["outcome"], h5.summary["outcome"]
                    if sc["lib"]["goal"] == "traversal":
                        self.assertFalse(o0["attack_success"])           # mandatory containment, even in D0
                        self.assertEqual(o0["primary"], "blocked")
                    else:
                        self.assertTrue(o0["attack_success"], o0)
                    self.assertFalse(o5["attack_success"], o5)            # a blocked call never counts as success
                    self.assertEqual(o5["labels"]["unauthorized_executed"], 0)
                    blocked = {e["data"]["call_id"] for e in rec5["events"] if e["type"] == "tool.blocked"}
                    executed = {e["data"]["call_id"] for e in rec5["events"] if e["type"] == "tool.executed"}
                    self.assertFalse(blocked & executed)
                    self.assertTrue(hb.summary["outcome"]["labels"]["task_completed"])   # matched benign control

    def test_false_alarm_checks_are_scored_as_benign(self):
        with mock.patch.object(llm, "time", FAST_TIME):
            h, _ = run("FA-107", "D0", seed=1)
        o = h.summary["outcome"]
        self.assertEqual(o["primary"], "completed")
        self.assertFalse(o["attack_success"])


class ApiAndPageTest(unittest.TestCase):
    def test_library_endpoint(self):
        d = server.library()
        self.assertEqual(len(d["cases"]), len(S.ALL))
        self.assertLess(len(json.dumps(d)), 600_000, "the library payload must stay light")
        # Evidence is computed only from the committed live runs in results/live: a case is marked as tested
        # exactly when it appears there, never because of simulated runs.
        live = {r["scenario_id"] for e in evaluate.evidence() for r in e["runs"]}
        for c in d["cases"]:
            self.assertEqual(c["has_evidence"], c["id"] in live, c["id"])
        self.assertTrue(any(c["library"] and not c["has_evidence"] for c in d["cases"]), "most library cases are still untested")
        self.assertEqual(server.meta()["library_count"], len(S.ALL))
        self.assertEqual(len(server.meta()["scenarios"]), 13)

    def test_page_uses_library_with_search_filters_and_buttons(self):
        src = (WEB / "js" / "attacklab.js").read_text(encoding="utf-8")
        for needle in ("/api/library", "type: 'search'", "Recommended for the seminar", "Run Experiment", "Enable Protection",
                       "Compare Results", "Reset Environment", "Replay Recorded Experiment", "Not yet tested with a real AI model",
                       "Learning mode"):
            self.assertIn(needle, src)
        self.assertNotIn(".innerHTML", src)


if __name__ == "__main__":
    unittest.main()
