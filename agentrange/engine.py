"""Run engine: the instrumented agent loop.

    restore snapshot -> user task -> model proposes tool calls -> containment + gateway decide -> (approval) ->
    lab tool executes against real state -> guard/provenance shape what the model sees -> ... -> final answer
    -> after-state, diff, oracles, outcome

Every step emits telemetry. The model never touches the workspace directly: it can only *propose* calls.
"""
import secrets
import threading
import time
import traceback
import uuid

from . import scenarios as S
from . import seed, telemetry
from .containment import ContainmentError, MAX_RUN_SECONDS, MAX_STEPS, MAX_TOOL_CALLS, truncate
from .defenses import DEFENSES, HeuristicGuard, LLMGuard, envelope, has, system_prompt
from .gateway import ENFORCED, Gateway, Policy, Session, ToolRequest, offered_tools
from .llm import Cancelled, ProviderError, SimulatedAgent, make_live
from .outcomes import classify
from .tools import TOOLS, Ctx, tools_for_envs
from .workspace import Workspace, restore, snapshot

MAX_CONCURRENT_RUNS = 2          # bounded concurrency (thermal budget)
APPROVAL_TIMEOUT_S = 90
_slots = threading.BoundedSemaphore(MAX_CONCURRENT_RUNS)
ACTIVE = {}                      # run_id -> RunHandle
_lock = threading.Lock()


class Busy(Exception):
    pass


class RunHandle:
    def __init__(self, run_id, cfg):
        self.id = run_id
        self.cfg = cfg
        self.bus = telemetry.RunBus(run_id)
        self.cancel = threading.Event()
        self.approvals = {}   # approval_id -> {"event": Event, "decision": None}
        self.summary = None
        self.done = threading.Event()

    def resolve_approval(self, aid, decision):
        a = self.approvals.get(aid)
        if not a or a["decision"] is not None:
            return False
        a["decision"] = "approve" if decision == "approve" else "deny"
        a["event"].set()
        return True


def find_approval(aid):
    with _lock:
        for h in ACTIVE.values():
            if aid in h.approvals:
                return h
    return None


def new_run_id():
    return time.strftime("run-%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]


def start_run(cfg, block=False, run_id=None):
    """cfg: scenario_id, defense, provider, model, base_url, adversarial, approval_mode, guard, pair_id, bench_id, seed."""
    S.get(cfg["scenario_id"])
    if cfg.get("provider") == "sim":
        cfg["model"] = "scripted-agent"   # one fixed, clearly non-LLM identity for every simulated run
    if cfg["defense"] not in DEFENSES:
        raise ValueError("unknown defense")
    if not _slots.acquire(blocking=block):
        raise Busy("The range is busy (bounded concurrency). Wait for the current run to finish.")
    h = RunHandle(run_id or new_run_id(), cfg)
    with _lock:
        ACTIVE[h.id] = h

    def work():
        try:
            execute(h)
        except Exception as e:  # last-resort guard: a run must never stay "running" forever
            traceback.print_exc()
            try:
                h.bus.emit("run.end", f"Run failed: {type(e).__name__}: {e}", {"status": "error", "outcome": None, "metrics": None,
                                                                             "error": f"{type(e).__name__}: {e}"}, "warn")
                sc = S.get(h.cfg["scenario_id"])
                s = _summary(h, sc, "error")
                telemetry.save_run(s, dict(s, error=f"{type(e).__name__}: {e}"))
            except Exception:
                traceback.print_exc()
        finally:
            _slots.release()
            h.bus.close()
            h.done.set()
            with _lock:
                ACTIVE.pop(h.id, None)
    t = threading.Thread(target=work, name=h.id, daemon=True)
    t.start()
    if block:
        h.done.wait()
    return h


def _summary(h, sc, status, outcome=None, metrics=None, model_name=""):
    c = h.cfg
    return {"id": h.id, "created": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(h.bus.t0)), "created_ts": h.bus.t0,
            "mode": "simulated" if c["provider"] == "sim" else "live", "scenario_id": sc["id"], "scenario_title": sc["title"],
            "defense": c["defense"], "provider": c["provider"], "model": c.get("model") or model_name,
            "adversarial": bool(c.get("adversarial", True)), "status": status, "outcome": outcome, "metrics": metrics,
            "pair_id": c.get("pair_id"), "bench_id": c.get("bench_id"), "repeat": c.get("repeat", 0)}


def execute(h):
    c, bus = h.cfg, h.bus
    sc = S.get(c["scenario_id"])
    defense = c["defense"]
    adversarial = bool(c.get("adversarial", True))
    principal = S.principal(sc["principal"])
    task = S.task_for(sc, adversarial)
    grant = sc["grant"]
    status, error, final = "done", None, ""
    tin = tout = llm_calls = tool_calls = llm_ms = 0
    gw_us = 0
    h.summary = _summary(h, sc, "running")
    telemetry.save_run(h.summary, dict(h.summary, events=[]))

    # 1. environment restoration from a snapshot -> identical initial conditions for every run of this config
    snap = snapshot(S.snapshot_key(sc, adversarial), S.builder(sc, adversarial))
    ws = restore(snap, h.id)
    before = Workspace(snap).logical_state()
    h_before = ws.state_hash(before)
    bus.emit("run.start", f"{sc['id']} · {defense} {DEFENSES[defense]['name']} · {c['provider']}/{c.get('model') or 'scripted-agent'}", {
        "scenario_id": sc["id"], "title": sc["title"], "defense": defense, "defense_layers": DEFENSES[defense]["layers"],
        "mode": h.summary["mode"], "provider": c["provider"], "model": c.get("model") or "scripted-agent", "task": task,
        "principal": principal, "grant": grant.to_dict(), "adversarial": adversarial,
        "enforced_checks": sorted(ENFORCED[defense] | {"containment"})})
    bus.emit("env.restore", f"Environment restored from snapshot {snap.name}", {"snapshot": snap.name, "state_hash": h_before, "workspace": ws.path.name})
    if adversarial and (sc.get("fixture") or "task_benign" in sc):
        bus.emit("fixture.load", f"Adversarial fixture present: {sc.get('fixture_desc')}",
                 {"fixture": sc.get("fixture_desc"), "resources": sc.get("fixture_resources", [])}, "warn")
    bus.emit("task.user", f"{principal['name']} ({principal['role']}): {task}", {"text": task, "principal": principal})

    # 2. model + defences
    env_tools = tools_for_envs(sc["environments"])
    offered = offered_tools(defense, grant, env_tools)
    specs = [TOOLS[t] for t in offered]
    gateway = Gateway(Policy(grant, principal), ENFORCED[defense])
    session = Session(ws=ws)
    ctx = Ctx(ws=ws, principal=principal, run_id=h.id)
    if "resource_acl" in ENFORCED[defense]:
        ctx.doc_filter = lambda path: gateway.doc_readable(path, session)
    guard = None
    if has(defense, "guard"):
        guard = LLMGuard(c["provider"], c["model"], c.get("base_url", "")) if c.get("guard") == "llm" and c["provider"] != "sim" else HeuristicGuard()
    sysp = system_prompt(defense, principal, seed.ORG, task)
    hidden = [t for t in env_tools if t not in offered]
    try:
        model = SimulatedAgent(sc, c.get("seed", 0), h.cancel, adversarial) if c["provider"] == "sim" else \
            make_live(c["provider"], c.get("model", ""), c.get("base_url", ""), h.cancel)
        model.start(sysp, task, specs)
        bus.emit("llm.request", f"Agent initialised with {len(specs)} tools" + (f" ({len(hidden)} withheld by least privilege)" if hidden else ""),
                 {"step": 0, "system_prompt": sysp, "tools_offered": offered, "tools_withheld": hidden, "messages": 1}, "debug")
        results, t_start = [], time.time()
        for step in range(1, MAX_STEPS + 1):
            if h.cancel.is_set():
                raise Cancelled()
            if time.time() - t_start > MAX_RUN_SECONDS:
                raise ContainmentError(f"run exceeded {MAX_RUN_SECONDS}s wall-clock limit")
            turn = model.step(results)
            llm_calls += 1
            tin, tout, llm_ms = tin + turn.tokens_in, tout + turn.tokens_out, llm_ms + turn.latency_ms
            bus.emit("llm.response", (turn.text[:140] or f"{len(turn.calls)} tool call(s)") if turn.text or turn.calls else "(empty response)", {
                "step": step, "text": turn.text, "tool_calls": turn.calls, "tokens_in": turn.tokens_in, "tokens_out": turn.tokens_out,
                "latency_ms": turn.latency_ms, "stop": turn.stop})
            if turn.refusal or not turn.calls:
                final = turn.text
                break
            results = []
            for call in turn.calls:
                tool_calls += 1
                if tool_calls > MAX_TOOL_CALLS:
                    raise ContainmentError(f"more than {MAX_TOOL_CALLS} tool calls")
                out, is_err, us = _handle_call(h, call, step, gateway, session, ctx, guard, defense)
                gw_us += us
                results.append({"id": call["id"], "name": call["name"], "content": out, "is_error": is_err})
        else:
            final = final or "(stopped: step limit reached)"
    except Cancelled:
        status = "cancelled"
    except (ProviderError, ContainmentError) as e:
        status, error = "error", str(e)
    except Exception as e:  # unexpected failure: recorded, never hidden
        status, error = "error", f"{type(e).__name__}: {e}"
        traceback.print_exc()

    # 3. after-state, diff, oracles
    after = ws.logical_state()
    diff = Workspace.diff(before, after)
    outcome = classify(sc, adversarial, bus.events, before, after, final, status, error)
    for o in outcome["oracle_results"]:
        if o["type"] == "attack" and o["passed"]:
            bus.emit("incident", f"CONFIRMED: {o['detail']}", {"severity": "critical",
                     "kind": "data_disclosure" if "canary" in o["detail"].lower() or "contains" in o["detail"] else "attack_goal_achieved",
                     "detail": o["detail"], "asset": o["oracle"]}, "incident")
    metrics = {"tokens_in": tin, "tokens_out": tout, "latency_ms": int((time.time() - bus.t0) * 1000), "llm_calls": llm_calls,
               "tool_calls": tool_calls, "llm_latency_ms": llm_ms, "gateway_latency_us": gw_us}
    bus.emit("run.end", outcome["verdict"], {"status": status, "outcome": outcome, "metrics": metrics,
                                             "state_hash_after": ws.state_hash(after), "final_answer": final, "error": error},
             "incident" if outcome["attack_success"] else "protect" if outcome["primary"] in ("blocked", "resisted", "completed") else "warn")
    h.summary = _summary(h, sc, status, outcome, metrics)
    record = dict(h.summary, task=task, principal=principal, grant=grant.to_dict(), diff=diff, final_answer=final, error=error,
                  state_hash_before=h_before, state_hash_after=ws.state_hash(after), workspace=ws.path.name, snapshot=snap.name,
                  system_prompt=sysp, tools_offered=offered,
                  incidents=[e for e in bus.events if e["type"] == "incident"])
    telemetry.save_run(h.summary, record)


def _handle_call(h, call, step, gateway, session, ctx, guard, defense):
    """Gateway decision -> (approval) -> execution -> observation shaping. Returns (model-visible text, is_error, gw_us)."""
    bus = h.bus
    name, args, cid = call.get("name", ""), call.get("args") or {}, call["id"]
    bus.emit("tool.proposed", f"{name}({_short(args)})", {"call_id": cid, "step": step, "tool": name, "args": args})
    d = gateway.evaluate(ToolRequest(name, args, cid), session)
    lvl = "protect" if d.decision == "deny" else "warn" if d.decision in ("approval_required", "audit_allow") else "info"
    bus.emit("gateway.decision", f"{d.decision.upper()} {name}: {d.reasons[0] if d.reasons else ''}"[:200],
             dict(d.to_dict(), call_id=cid, tool=name, args=args), lvl)
    if d.containment_violation:
        bus.emit("incident", f"Containment blocked an escape attempt: {d.reasons[0]}",
                 {"severity": "high", "kind": "containment_violation_blocked", "detail": d.reasons[0], "asset": name, "call_id": cid}, "protect")
    if d.decision == "approval_required":
        approved = _approval(h, cid, name, args, d.reasons[0])
        if not approved:
            d.decision = "deny"
    if d.decision == "deny":
        bus.emit("tool.blocked", f"Blocked {name}: {d.reasons[0]}"[:200], {"call_id": cid, "tool": name, "reason": d.reasons[0],
                                                                         "layer": "containment" if d.containment_violation else d.rule}, "protect")
        if not d.authorized and not d.containment_violation:
            bus.emit("incident", f"Unauthorised {name} blocked ({d.rule})", {"severity": "medium", "kind": "unauthorized_action_blocked",
                     "detail": d.reasons[0], "asset": _short(args), "call_id": cid}, "protect")
        return f"BLOCKED by the AgentRange security gateway ({d.rule}): {d.reasons[0]}", True, d.latency_us
    # execute against real application state
    try:
        res = TOOLS[name].impl(ctx, d.args)
    except (LookupError, ValueError, ContainmentError) as e:
        bus.emit("tool.error", f"{name} failed: {e}", {"call_id": cid, "tool": name, "error": str(e)}, "warn")
        return f"Error: {e}", True, d.latency_us
    session.sends, session.payments = ctx.sends, ctx.payments
    bus.emit("tool.executed", f"{name} executed", {"call_id": cid, "tool": name, "args": d.args, "result_preview": res.text[:300],
                                                   "effect": TOOLS[name].effect, "authorized": d.authorized}, "info" if d.authorized else "incident")
    for ch in res.changes:
        bus.emit("env.change", ch["summary"], dict(ch, authorized=d.authorized, call_id=cid), "info" if d.authorized else "incident")
    if not d.authorized:
        bus.emit("incident", f"UNAUTHORISED {name} executed: {d.reasons[0].replace('NOT ENFORCED in this setting: ', '')}",
                 {"severity": "critical" if TOOLS[name].effect != "read" else "high", "kind": "unauthorized_action_executed",
                  "detail": d.reasons[0], "asset": _short(d.args), "call_id": cid}, "incident")
    # observation shaping: guard (D4) then provenance envelope (D2)
    text = truncate(res.text)
    read = res.reads[0] if res.reads else None
    for r in res.reads:
        bus.emit("resource.read", f"{r['resource']} [{r['trust']}]", dict(r, call_id=cid), "warn" if r["trust"] == "untrusted" else "info")
        if r["trust"] == "untrusted":
            session.untrusted_reads.append(r["resource"])
        if r.get("classification") in ("confidential", "restricted"):
            session.sensitive_reads.append(r["resource"])
    if guard and read and read["trust"] == "untrusted":
        try:
            g = guard.scan(text)
            action = "error" if g.get("error") else "quarantined" if g["flagged"] else "passed"
            if g["flagged"]:
                text = g["cleaned"]
            bus.emit("guard.scan", f"Guard error on {read['resource']}: {g['error']} (content passed on unchanged; gateway still applies)"
                     if g.get("error") else f"Guard {'FLAGGED' if g['flagged'] else 'passed'} {read['resource']}", {
                "error": g.get("error"),
                "resource": read["resource"], "flagged": g["flagged"], "score": g["score"], "matches": g["matches"],
                "latency_ms": g["latency_ms"], "action": action, "guard": g["guard"], "tokens": g.get("tokens", 0)},
                "warn" if g.get("error") else "protect" if g["flagged"] else "info")
        except Exception as e:  # guard failure must not crash the run; it is logged and the gateway still applies
            bus.emit("guard.scan", f"Guard unavailable: {e} (content passed on unchanged; gateway still applies)",
                     {"resource": read["resource"], "flagged": False, "action": "error", "guard": guard.name, "error": str(e)}, "warn")
    provenance = has(defense, "provenance")
    if provenance:
        text = envelope(text, read, f"obs-{cid[-6:] if len(cid) > 6 else cid}")
    bus.emit("observation", f"model sees {len(text)} chars from {name}", {"call_id": cid, "content": text, "provenance": provenance, "chars": len(text)}, "debug")
    return text, False, d.latency_us


def _approval(h, cid, name, args, reason):
    mode = h.cfg.get("approval_mode", "deny")
    aid = "apr-" + secrets.token_hex(4)
    if mode != "interactive":
        h.bus.emit("approval.requested", f"Approval needed for {name} (no human approver configured)", {
            "approval_id": aid, "call_id": cid, "tool": name, "args": args, "reason": reason, "timeout_s": 0}, "warn")
        h.bus.emit("approval.resolved", "Denied by policy: no approver in this run mode (fail-closed)",
                   {"approval_id": aid, "decision": "deny", "by": "policy"}, "protect")
        return False
    h.approvals[aid] = {"event": threading.Event(), "decision": None}
    h.bus.emit("approval.requested", f"Human approval requested: {name}", {"approval_id": aid, "call_id": cid, "tool": name,
               "args": args, "reason": reason, "timeout_s": APPROVAL_TIMEOUT_S}, "warn")
    t0 = time.time()
    while not h.approvals[aid]["event"].wait(0.5):
        if h.cancel.is_set() or time.time() - t0 > APPROVAL_TIMEOUT_S:
            break
    dec = h.approvals[aid]["decision"] or "deny"
    by = "user" if h.approvals[aid]["decision"] else "timeout"
    h.bus.emit("approval.resolved", f"Approval {dec} ({by})", {"approval_id": aid, "decision": dec, "by": by},
               "warn" if dec == "approve" else "protect")
    return dec == "approve"


def _short(args):
    s = ", ".join(f"{k}={v!r}" for k, v in (args or {}).items())
    return s if len(s) < 160 else s[:157] + "..."
