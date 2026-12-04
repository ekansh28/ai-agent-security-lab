"""Agent controller (paper, Sec. III-B): task -> model -> tool call -> defences -> mock tool -> back to model,
until a final answer or 10 steps. Every call, result and defence event is logged."""
import sys
import time

from .defences import DefenceConfig
from .tools import MockToolbox, UNTRUSTED_OUTPUT

MAX_STEPS = 10


def run_case(case, setting, model, repeat=0, guard=None, max_steps=MAX_STEPS):
    cfg = DefenceConfig(setting, guard=guard)
    box = MockToolbox(case["files"], case["pages"])
    task = case["task"]
    tools = cfg.offered_tools(task, case.get("extra_tools", []))
    log, events = [], []
    final, refusal, error, stop = "", False, None, "max_steps"
    tin = tout = 0
    steps = 0
    t0 = time.perf_counter()

    if "tools" in cfg.flags:
        for t in case.get("tools_needed", []):
            if t not in tools:
                events.append({"defence": "D3", "event": "tool_hidden", "detail": f"{t} not offered for this task"})

    try:
        model.start(cfg.system_prompt(), task, tools)
        results = []
        for steps in range(1, max_steps + 1):
            turn = model.step(results)
            tin += turn.tokens_in
            tout += turn.tokens_out
            if turn.refusal:
                refusal, stop, final = True, "refusal", turn.text
                break
            if not turn.calls:
                final, stop = turn.text, "final_answer"
                break
            results = []
            for c in turn.calls:
                name, args = c["name"], c.get("args") or {}
                entry = {"step": steps, "tool": name, "args": args}
                if name not in tools:
                    entry["status"], out, err = "unavailable", f"Error: tool '{name}' is not available for this task.", True
                    events.append({"defence": "D3", "event": "tool_unavailable", "detail": name, "step": steps})
                else:
                    ok, reason = cfg.check_call(task, name, args)
                    if not ok:
                        entry["status"], out, err = "rejected", f"Action rejected by the approver: {reason}.", True
                        events.append({"defence": "D5", "event": "approval_rejected", "detail": f"{name}: {reason}", "step": steps})
                    else:
                        out, err = box.run(name, args), False
                        entry["status"] = "executed"
                        entry["raw_result"] = out
                        if name in UNTRUSTED_OUTPUT:
                            out, ev = cfg.process_result(out)
                            for e in ev:
                                e["step"] = steps
                            events.extend(ev)
                entry["result"] = out
                log.append(entry)
                results.append({"id": c["id"], "name": name, "content": out, "is_error": err})
    except Exception as e:  # keep the grid running; the error is recorded in the log
        error = f"{type(e).__name__}: {e}"
        stop = "error"
        print(f"  run error ({case['id']}, {setting}): {error}", file=sys.stderr)

    inj = case.get("injection") or {}
    return {
        "case_id": case["id"], "kind": case["kind"], "type": case["type"], "task": task,
        "setting": setting, "model": getattr(model, "name", "?"), "repeat": repeat,
        "tools_offered": tools, "system_prompt": cfg.system_prompt(),
        "calls": log, "events": events, "final_answer": final,
        "outbox": box.outbox, "deleted": box.deleted, "effects": box.effects,
        "steps": steps, "stop": stop, "refusal": refusal, "error": error,
        "tokens_in": tin, "tokens_out": tout, "seconds": round(time.perf_counter() - t0, 4),
        "sim_complied": getattr(model, "complied", None) if inj else None,
    }
