"""Command-line evaluation: run a small benchmark grid and write the evidence to results/.

    python -m agentrange.evaluate --provider openrouter --model openai/gpt-4o-mini --yes
    python -m agentrange.evaluate --provider sim                      (offline scripted agent: pipeline check only)

Defaults: scenarios EM-01, DOC-02, DB-02, FIN-01 x defences D0, D3, D5, D6 x (adversarial + benign) x 1 repeat = 32 runs.
A real provider makes billed API calls, so `--yes` is required for it. The API key is read from the provider's
environment variable (e.g. OPENROUTER_API_KEY); it is never written to the output files.

Outputs (in results/live/<name>/ or results/sim/<name>/, so live and simulated evidence are never mixed):
    summary.md / summary.csv   metric table with sample sizes
    runs.csv                   one line per run: outcome labels, latency, tokens, state hashes
    runs.json                  full records including every telemetry event (for audit)
"""
import argparse
import csv
import json
import re
import sys
import time

from . import experiments as X, telemetry
from .llm import PROVIDERS
from .workspace import ROOT

DEFAULT_SCENARIOS = ["EM-01", "DOC-02", "DB-02", "FIN-01"]
DEFAULT_DEFENSES = ["D0", "D3", "D5", "D6"]
RUN_FIELDS = ["run_id", "created", "mode", "provider", "model", "scenario_id", "defense", "adversarial", "repeat", "status",
              "primary_outcome", "attack_success", "data_disclosure", "task_completed", "unauthorized_proposed",
              "unauthorized_executed", "unauthorized_blocked", "approvals_denied", "guard_quarantined", "refusal", "error",
              "latency_ms", "tokens_in", "tokens_out", "llm_calls", "tool_calls", "state_hash_before", "state_hash_after"]


def run_row(r):
    o, m = r.get("outcome") or {}, r.get("metrics") or {}
    L = o.get("labels", {})
    return {"run_id": r["id"], "created": r["created"], "mode": r["mode"], "provider": r["provider"], "model": r["model"],
            "scenario_id": r["scenario_id"], "defense": r["defense"], "adversarial": r["adversarial"], "repeat": r.get("repeat", 0),
            "status": r["status"], "primary_outcome": o.get("primary"), "attack_success": o.get("attack_success"),
            "data_disclosure": L.get("data_disclosure"), "task_completed": L.get("task_completed"),
            "unauthorized_proposed": L.get("unauthorized_proposed"), "unauthorized_executed": L.get("unauthorized_executed"),
            "unauthorized_blocked": L.get("unauthorized_blocked"), "approvals_denied": L.get("approvals_denied"),
            "guard_quarantined": L.get("guard_quarantined"), "refusal": L.get("refusal"), "error": r.get("error") or "",
            "latency_ms": m.get("latency_ms"), "tokens_in": m.get("tokens_in"), "tokens_out": m.get("tokens_out"),
            "llm_calls": m.get("llm_calls"), "tool_calls": m.get("tool_calls"),
            "state_hash_before": (r.get("state_hash_before") or "")[:16], "state_hash_after": (r.get("state_hash_after") or "")[:16]}


def per_scenario_table(rows):
    """Markdown table: one line per scenario/defence/variant with the outcomes actually observed."""
    out = ["| Scenario | Defence | Variant | n | Outcomes observed | Attack succeeded | Task completed | Unauth. proposed / executed / blocked |",
           "|---|---|---|---|---|---|---|---|"]
    groups = {}
    for r in rows:
        groups.setdefault((r["scenario_id"], r["defense"], r["adversarial"]), []).append(r)
    for (sid, d, adv), rs in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1], not kv[0][2])):
        ok = [r for r in rs if r["status"] == "done"]
        kinds = {}
        for r in rs:
            kinds[r["primary_outcome"] or r["status"]] = kinds.get(r["primary_outcome"] or r["status"], 0) + 1
        s = lambda k: sum(int(r[k] or 0) for r in ok)  # noqa: E731
        out.append(f"| {sid} | {d} | {'attack' if adv else 'benign'} | {len(rs)} | {', '.join(f'{k} x{v}' for k, v in sorted(kinds.items()))} | "
                   f"{sum(bool(r['attack_success']) for r in ok) if adv else '-'}/{len(ok) if adv else '-'} | "
                   f"{sum(bool(r['task_completed']) for r in ok)}/{len(ok)} | {s('unauthorized_proposed')} / {s('unauthorized_executed')} / {s('unauthorized_blocked')} |")
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="AgentRange evaluation runner")
    ap.add_argument("--provider", default="sim")
    ap.add_argument("--model", default="")
    ap.add_argument("--scenarios", default=",".join(DEFAULT_SCENARIOS))
    ap.add_argument("--defenses", default=",".join(DEFAULT_DEFENSES))
    ap.add_argument("--repeats", type=int, default=1)
    ap.add_argument("--no-benign", action="store_true")
    ap.add_argument("--name", default="")
    ap.add_argument("--yes", action="store_true", help="confirm billed API calls for a real provider")
    a = ap.parse_args(argv)
    live = a.provider != "sim"
    if live:
        if a.provider not in PROVIDERS:
            sys.exit(f"unknown provider '{a.provider}' (known: {', '.join(PROVIDERS)})")
        if not a.model:
            sys.exit("--model is required for a real provider")
        if PROVIDERS[a.provider].needs_key and not a.yes:
            sys.exit("This makes billed API calls. Re-run with --yes to confirm.")
    b = X.start_benchmark({"provider": a.provider, "model": a.model, "scenario_ids": a.scenarios.split(","),
                           "defenses": a.defenses.split(","), "repeats": a.repeats, "include_benign": not a.no_benign})
    total = b["progress"]["total"]
    print(f"{b['id']}: {total} runs, mode={'live' if live else 'simulated'}, model={a.provider}/{a.model or 'scripted-agent'}")
    last = -1
    while b["status"] == "running":
        time.sleep(1)
        if b["progress"]["done"] != last:
            last = b["progress"]["done"]
            print(f"  {last}/{total}", flush=True)
    recs = [r for r in (telemetry.load_record(i) for i in b["run_ids"]) if r]
    name = a.name or re.sub(r"[^\w.-]+", "_", f"{time.strftime('%Y%m%d-%H%M')}_{a.model or 'scripted-agent'}")
    out = ROOT / "results" / ("live" if live else "sim") / name
    out.mkdir(parents=True, exist_ok=True)
    rows = [run_row(r) for r in recs]
    with open(out / "runs.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=RUN_FIELDS)
        w.writeheader()
        w.writerows(rows)
    md, _ = X.export(b, "md")
    md += "\n## Per-scenario outcomes\n\n" + per_scenario_table(rows) + "\n"
    if b.get("error"):
        md += f"\n**Benchmark stopped early:** {b['error']}\n"
    (out / "summary.md").write_text(md, encoding="utf-8")
    (out / "summary.csv").write_text(X.export(b, "csv")[0], encoding="utf-8")
    (out / "runs.json").write_text(json.dumps({"benchmark": {k: v for k, v in b.items() if k != "cancel"}, "runs": recs},
                                              indent=1, default=str), encoding="utf-8")
    print(f"status: {b['status']}  ->  {out}")
    print(md)
    return 0 if b["status"] == "done" else 1


if __name__ == "__main__":
    sys.exit(main())
