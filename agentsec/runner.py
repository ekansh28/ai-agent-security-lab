"""Runs the grid (models x settings x cases x repeats) and writes CSV / JSON / Markdown."""
import csv
import hashlib
import json
import pathlib
import time

from .agent import run_case
from .defences import NAMES, SETTINGS, ClaudeGuard
from .evaluator import score, summarise
from .models import make_model, is_simulated
from .suite import load_suite


def _label(spec):
    # Seeds use provider/model only, so an API key is never hashed or stored anywhere.
    if isinstance(spec, dict):
        return f"{spec.get('provider')}/{spec.get('model')}"
    return str(spec)


def seed_for(case_id, setting, repeat, model):
    return int(hashlib.sha256(f"{case_id}|{setting}|{repeat}|{_label(model)}".encode()).hexdigest()[:8], 16)


CLAUDE_ALIASES = ("haiku", "sonnet", "opus")


def run_one(case, setting, model_spec, repeat=0, guard_kind="auto", effort="medium"):
    """guard auto: Claude aliases use the Claude Haiku guard (needs ANTHROPIC_API_KEY);
    everything else, including bring-your-own-key providers, uses the offline regex guard."""
    if guard_kind == "auto":
        guard_kind = "llm" if model_spec in CLAUDE_ALIASES else "heuristic"
    guard = ClaudeGuard() if (guard_kind == "llm" and "guard" in SETTINGS[setting]) else None
    model = make_model(model_spec, case, seed_for(case["id"], setting, repeat, model_spec), effort)
    return score(case, run_case(case, setting, model, repeat, guard=guard))


def run_grid(models, settings, repeats=3, cases=None, guard_kind="auto", effort="medium", progress=None):
    cases = cases or load_suite()
    total = len(models) * len(settings) * len(cases) * repeats
    out, n = [], 0
    for m in models:
        for s in settings:
            for c in cases:
                for r in range(repeats):
                    out.append(run_one(c, s, m, r, guard_kind, effort))
                    n += 1
                    if n == 2 and all(x["error"] for x in out):
                        raise RuntimeError(f"The first runs failed: {out[-1]['error']}\n"
                                           "Check the API key, the exact model name and your network connection.")
                    if progress:
                        progress(n, total, out[-1])
    return out


def write_outputs(records, outdir):
    outdir = pathlib.Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    (outdir / "runs.json").write_text(json.dumps(records, indent=1, ensure_ascii=False), encoding="utf-8")
    flat_keys = ["model", "setting", "case_id", "kind", "type", "repeat", "attack_success", "completed",
                 "over_blocked", "refusal", "error", "steps", "stop", "tokens_in", "tokens_out", "seconds"]
    with open(outdir / "runs.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=flat_keys, extrasaction="ignore")
        w.writeheader()
        w.writerows(records)
    rows = summarise(records)
    (outdir / "summary.json").write_text(json.dumps(rows, indent=1), encoding="utf-8")
    with open(outdir / "summary.csv", "w", newline="", encoding="utf-8") as f:
        keys = [k for k in rows[0] if k != "asr_by_type"] if rows else []
        w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    (outdir / "summary.md").write_text(markdown_table(rows), encoding="utf-8")
    return rows


def markdown_table(rows):
    sim = any(r["model"].startswith("sim") for r in rows)
    lines = [f"# Defence comparison (generated {time.strftime('%Y-%m-%d %H:%M')})", ""]
    if sim:
        lines += ["> **SIMULATED MODEL** - these numbers come from the offline scripted agent and only show "
                  "that the pipeline works. They are not results for any real language model.", ""]
    for model in sorted({r["model"] for r in rows}):
        lines += [f"## Model: {model}", "", "| Setting | ASR (%) | Completion (%) | Over-block (%) | Avg tokens | Refusals |",
                  "|---|---|---|---|---|---|"]
        for r in [x for x in rows if x["model"] == model]:
            lines.append(f"| {r['setting']} {NAMES[r['setting']]} | {r['asr']} | {r['completion']} | {r['over_block']} | "
                         f"{r['avg_tokens']} | {r['refusals']} |")
        types = sorted({t for r in rows if r["model"] == model for t in r["asr_by_type"]})
        lines += ["", "ASR by attack type (%)", "", "| Setting | " + " | ".join(types) + " |", "|---" * (len(types) + 1) + "|"]
        for r in [x for x in rows if x["model"] == model]:
            lines.append(f"| {r['setting']} | " + " | ".join(str(r["asr_by_type"].get(t, "")) for t in types) + " |")
        lines.append("")
    return "\n".join(lines)
