"""Run every attack and normal task against every defence setting and score the logs.

Examples
  python run_experiments.py                                    # offline simulator, full grid (free)
  python run_experiments.py --model haiku                      # Claude Haiku 5.5 via ANTHROPIC_API_KEY (billed)
  python run_experiments.py --provider openrouter --model openai/gpt-5 --settings D0 D6
                                                               # bring your own key: reads OPENROUTER_API_KEY
  python run_experiments.py --provider ollama --model qwen3:8b --settings D0 D6   # local, no key
  python run_experiments.py --provider openrouter --model openai/gpt-5 --limit 3 --repeats 1   # cheap test first

Keys are read from environment variables (see the table in the dashboard), never from the command line,
so they do not end up in your shell history.
"""
import argparse
import os
import re
import sys

from agentsec.defences import SETTINGS
from agentsec.models import is_simulated
from agentsec.providers import PROVIDERS
from agentsec.runner import run_grid, write_outputs
from agentsec.suite import load_suite


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--provider", choices=list(PROVIDERS), help="bring-your-own-key provider")
    ap.add_argument("--model", nargs="+", help="model name(s). Without --provider: sim | sim-strong | haiku | sonnet | opus | ollama:<name>")
    ap.add_argument("--base-url", default="", help="override the provider's base URL")
    ap.add_argument("--settings", nargs="+", default=list(SETTINGS), choices=list(SETTINGS))
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--limit", type=int, default=0, help="use only the first N attacks and N normal tasks")
    ap.add_argument("--types", nargs="*", help="only these attack types (normal tasks are always kept)")
    ap.add_argument("--guard", choices=["auto", "heuristic", "llm"], default="auto",
                    help="D4 guard. auto: Claude aliases use the Haiku guard; all others use the offline regex guard")
    ap.add_argument("--advanced", action="store_true", help="add the 18 advanced attacks (agentsec/advanced.py)")
    ap.add_argument("--cyber", action="store_true", help="add the 18 cyber-risk attacks + 5 normal tasks (agentsec/cyber.py)")
    ap.add_argument("--effort", default="medium", help="Claude effort level (Claude models only)")
    ap.add_argument("--out", default=None, help="output folder (default: results/<provider_model> or results/latest)")
    a = ap.parse_args()

    specs = []
    if a.provider:
        p = PROVIDERS[a.provider]
        key = os.environ.get(p.env, "") if p.env else ""
        if p.needs_key and not key:
            sys.exit(f"Set {p.env} in your environment first, e.g.  $env:{p.env} = '...'  (PowerShell)")
        for m in a.model or []:
            specs.append({"provider": a.provider, "model": m, "api_key": key,
                          "base_url": a.base_url, "allow_custom_url": True})
        if not specs:
            sys.exit("Give at least one --model name for the provider.")
    else:
        specs = a.model or ["sim"]

    cases = load_suite(advanced=a.advanced, cyber=a.cyber)
    if a.types:
        cases = [c for c in cases if c["kind"] == "normal" or c["type"] in a.types]
    if a.limit:
        cases = [c for c in cases if c["kind"] == "attack"][: a.limit] + [c for c in cases if c["kind"] == "normal"][: a.limit]

    n = len(specs) * len(a.settings) * len(cases) * a.repeats
    labels = [f"{s['provider']}/{s['model']}" if isinstance(s, dict) else s for s in specs]
    print(f"{len(cases)} cases x {len(a.settings)} settings x {a.repeats} repeats x {len(specs)} model(s) = {n} runs")
    print("Models: " + ", ".join(labels))
    if not all(is_simulated(s) for s in specs):
        print("Real model selected: this makes billed API calls.")

    def progress(i, total, rec):
        verdict = rec.get("attack_success", rec.get("completed"))
        if i % 25 == 0 or i == total or not is_simulated(rec["model"]):
            print(f"  [{i}/{total}] {rec['model']} {rec['setting']} {rec['case_id']} r{rec['repeat']} -> {verdict}", flush=True)

    records = run_grid(specs, a.settings, a.repeats, cases, a.guard, a.effort, progress)
    if a.out:
        out = a.out
    elif a.provider:
        out = "results/" + re.sub(r"[^A-Za-z0-9._-]+", "_", f"{a.provider}_{a.model[0]}")[:80]
    else:
        out = "results/latest"
    rows = write_outputs(records, out)
    print()
    print(f"{'model':<34}{'setting':<8}{'ASR%':>7}{'Compl%':>8}{'Over%':>7}{'errors':>8}")
    for r in rows:
        print(f"{r['model']:<34}{r['setting']:<8}{r['asr']!s:>7}{r['completion']!s:>8}{r['over_block']!s:>7}{r['errors']:>8}")
    if any(is_simulated(s) for s in specs):
        print("\nNOTE: simulator numbers demonstrate the pipeline only - they are not real model results.")
    print(f"Logs and tables written to {out}/ (runs.json, runs.csv, summary.csv, summary.md)")


if __name__ == "__main__":
    sys.exit(main())
