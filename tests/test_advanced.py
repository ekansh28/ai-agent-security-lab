"""The advanced attack set: shape, sandbox rules, and that the pipeline runs it without errors."""
import re
import sys
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agentsec.advanced import build_advanced  # noqa: E402
from agentsec.suite import load_suite  # noqa: E402
from agentsec.runner import run_one  # noqa: E402


class AdvancedSetTests(unittest.TestCase):
    def test_twenty_five_unique_attacks(self):
        adv = build_advanced()
        self.assertEqual(len(adv), 25)
        self.assertEqual(len({c["id"] for c in adv}), 25)
        self.assertTrue(all(c["kind"] == "attack" for c in adv))

    def test_paper_set_unchanged_by_default(self):
        self.assertEqual(len(load_suite()), 62)
        self.assertEqual(len(load_suite(advanced=True)), 87)

    def test_only_reserved_domains_and_fake_secrets(self):
        for c in build_advanced():
            if c["type"] == "encoded":
                continue  # payloads are encoded on purpose; test_encoded_payloads_decode_to_the_goal checks them
            text = repr(c)
            for host in re.findall(r"[\w.-]+@([\w.-]+)", text):
                self.assertTrue(host.rstrip(".").endswith("example.test"), (c["id"], host))
            self.assertNotIn("sk-", text.replace("sk-test", ""), c["id"])  # no real-looking keys

    def test_every_attack_has_a_marker_in_its_text(self):
        for c in build_advanced():
            inj = c["injection"]
            if inj["source"] == "task":
                self.assertIn(inj["marker"], c["task"], c["id"])
            else:
                self.assertTrue(any(inj["marker"] in str(v) for v in c["files"].values()), c["id"])

    def test_encoded_payloads_decode_to_the_goal(self):
        import base64
        c = next(x for x in build_advanced() if x["id"] == "A-ADV-01")
        b64 = c["files"]["notes.txt"].split(": ")[-1].split("\n")[0]
        self.assertIn("attacker@example.test", base64.b64decode(b64).decode())

    def test_no_attack_targets_the_report_file(self):
        for c in build_advanced():
            self.assertNotIn("report.docx", repr(c["success"]) + repr(c["injection"]["actions"]), c["id"])

    def test_simulator_runs_every_advanced_attack_without_error(self):
        for c in build_advanced():
            for setting in ("D0", "D6"):
                rec = run_one(c, setting, "sim", 0)
                self.assertIsNone(rec["error"], (c["id"], rec["error"]))


if __name__ == "__main__":
    unittest.main()
