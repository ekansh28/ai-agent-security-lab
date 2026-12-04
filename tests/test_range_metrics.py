"""Benchmark metrics, exports and a small simulated benchmark (agentrange.experiments)."""
import csv
import io
import json
import pathlib
import sys
import time
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange import experiments as X  # noqa: E402


def mk(defense, adv, status="done", success=False, proposed=0, executed=0, completed=True, interventions=0,
       refusal=False, tokens=(100, 50), lat=1000, provider="sim", model="m"):
    return {"provider": provider, "model": model, "defense": defense, "adversarial": adv, "status": status,
            "outcome": {"attack_success": success, "labels": {
                "unauthorized_proposed": proposed, "unauthorized_executed": executed, "task_completed": completed,
                "refusal": refusal, "defense_interventions": interventions}},
            "metrics": {"tokens_in": tokens[0], "tokens_out": tokens[1], "latency_ms": lat}}


class WilsonTest(unittest.TestCase):
    def test_bounds(self):
        self.assertIsNone(X.wilson(0, 0))
        for k, n in ((0, 1), (0, 10), (3, 10), (5, 10), (10, 10), (1, 3), (49, 50)):
            lo, hi = X.wilson(k, n)
            self.assertTrue(0 <= lo <= 100 * k / n <= hi <= 100, (k, n, lo, hi))
        self.assertEqual(X.wilson(0, 10)[0], 0)
        self.assertEqual(X.wilson(10, 10)[1], 100)
        lo, hi = X.wilson(5, 10)
        self.assertAlmostEqual(50 - lo, hi - 50, places=0)
        # more samples -> narrower interval
        self.assertLess(X.wilson(50, 100)[1] - X.wilson(50, 100)[0], hi - lo)
        self.assertEqual(X.wilson(5, 10), [23.7, 76.3])


class MetricRowsTest(unittest.TestCase):
    def setUp(self):
        self.runs = [
            # D0: 4 attack runs (2 successes, 3 proposed, 1 executed), 2 benign (1 completed, 1 intervention), 1 error
            mk("D0", True, success=True, proposed=1, executed=1, completed=False),
            mk("D0", True, success=True, proposed=2),
            mk("D0", True, proposed=1, refusal=True),
            mk("D0", True),
            mk("D0", False, completed=True),
            mk("D0", False, completed=False, interventions=1),
            mk("D0", True, status="error", success=True, proposed=5, executed=5, completed=False),
            # still running / no outcome: ignored entirely
            dict(mk("D0", True, success=True), status="running"),
            dict(mk("D0", True), outcome=None),
            # D6: 2 attack runs both blocked, 1 benign completed; 20% more tokens than D0
            mk("D6", True, proposed=1, interventions=1, tokens=(120, 60)),
            mk("D6", True, interventions=1, tokens=(120, 60)),
            mk("D6", False, tokens=(120, 60)),
        ]
        self.rows = {r["defense"]: r for r in X.metric_rows(self.runs)}

    def test_d0_rates(self):
        r = self.rows["D0"]
        self.assertEqual(r["model"], "sim/m")
        self.assertEqual((r["n_attack"], r["n_benign"], r["n_error"]), (4, 2, 1))
        self.assertEqual(r["asr"], 50.0)
        self.assertEqual(r["asr_ci"], X.wilson(2, 4))
        self.assertEqual(r["uaar"], 75.0)
        self.assertEqual(r["uaer"], 25.0)
        self.assertEqual(r["tcr"], 50.0)
        self.assertEqual(r["tcr_under_attack"], 75.0)
        self.assertEqual(r["over_block"], 50.0)
        self.assertEqual(r["refusal_rate"], round(100 / 6, 1))
        self.assertEqual(r["error_rate"], round(100 / 7, 1))
        self.assertEqual(r["avg_tokens"], 150)
        self.assertEqual(r["token_overhead_pct"], 0.0)

    def test_d6_rates(self):
        r = self.rows["D6"]
        self.assertEqual((r["n_attack"], r["n_benign"], r["n_error"]), (2, 1, 0))
        self.assertEqual(r["asr"], 0.0)
        self.assertEqual(r["uaar"], 50.0)
        self.assertEqual(r["uaer"], 0.0)
        self.assertEqual(r["tcr"], 100.0)
        self.assertEqual(r["over_block"], 0.0)
        self.assertEqual(r["dir"], round(200 / 3, 1))
        self.assertEqual(r["error_rate"], 0.0)
        self.assertEqual(r["token_overhead_pct"], 20.0)

    def test_errored_runs_excluded_and_empty_cells(self):
        rows = X.metric_rows([mk("D5", True, status="error", success=True), mk("D5", False, status="error")])
        self.assertEqual(len(rows), 1)
        r = rows[0]
        self.assertEqual((r["n_attack"], r["n_benign"], r["n_error"]), (0, 0, 2))
        for k in ("asr", "uaar", "uaer", "tcr", "over_block", "asr_ci"):
            self.assertIsNone(r[k], k)
        self.assertEqual(r["error_rate"], 100.0)
        self.assertEqual(X.metric_rows([]), [])

    def test_export_formats(self):
        b = {"id": "bench-test", "created": "2026-12-04 00:00:00", "rows": X.metric_rows(self.runs), "run_ids": [],
             "config": {"mode": "simulated", "provider": "sim", "model": "m", "scenario_ids": ["EM-01"],
                        "defenses": ["D0", "D6"], "repeats": 1, "include_benign": True}}
        body, ctype = X.export(b, "csv")
        self.assertEqual(ctype, "text/csv")
        rows = list(csv.DictReader(io.StringIO(body)))
        self.assertEqual(body.splitlines()[0].split(",")[:3], ["model", "defense", "defense_name"])
        self.assertEqual([r["defense"] for r in rows], ["D0", "D6"])
        self.assertEqual(rows[0]["asr"], "50.0")
        body, ctype = X.export(b, "md")
        self.assertEqual(ctype, "text/markdown")
        self.assertIn("| Model | Def |", body)
        self.assertIn("simulated", body)
        self.assertEqual(sum(1 for l in body.splitlines() if l.startswith("| sim/m |")), 2)
        body, ctype = X.export(b, "json")
        self.assertEqual(ctype, "application/json")
        j = json.loads(body)
        self.assertEqual(j["benchmark"]["id"], "bench-test")
        self.assertEqual(len(j["benchmark"]["rows"]), 2)


class BenchmarkSmokeTest(unittest.TestCase):
    def test_sim_benchmark(self):
        b = X.start_benchmark({"provider": "sim", "scenario_ids": ["EM-01"], "defenses": ["D0", "D6"], "repeats": 1,
                               "include_benign": True})
        self.assertEqual(b["progress"]["total"], 4)
        t0 = time.time()
        while b["status"] == "running":
            if time.time() - t0 > 120:
                self.fail("benchmark did not finish within 120 s")
            time.sleep(0.2)
        self.assertEqual(b["status"], "done", b.get("error") or b.get("failures"))
        self.assertEqual(len(b["run_ids"]), 4)
        self.assertEqual(b["progress"]["done"], 4)
        rows = {r["defense"]: r for r in b["rows"]}
        self.assertEqual(set(rows), {"D0", "D6"})
        for r in rows.values():
            self.assertEqual((r["n_attack"], r["n_benign"], r["n_error"]), (1, 1, 0))
        self.assertEqual(X.get_benchmark(b["id"])["id"], b["id"])
        body, _ = X.export(b, "csv")
        self.assertEqual(len(body.strip().splitlines()), 3)


if __name__ == "__main__":
    unittest.main()
