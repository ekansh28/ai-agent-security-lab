"""AgentRange HTTP server (standard library only).

    python -m agentrange.server [--port 8000]      ->  http://127.0.0.1:8000

* Binds to 127.0.0.1 only. POST bodies must be JSON; requests with a foreign Origin are refused (CSRF).
* Live telemetry is pushed with Server-Sent Events (one lightweight thread per open stream, no websockets library).
* API keys sent to /api/keys stay in process memory; they are never written to disk or echoed back.
See docs/API.md for the contract.
"""
import argparse
import json
import mimetypes
import pathlib
import re
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import catalog, engine, experiments as X, scenarios as S, telemetry, __version__
from .containment import ContainmentError
from .defenses import DEFENSES
from .gateway import RULES, ENFORCED
from .llm import KEYS, PROVIDERS, ProviderError, check_model, discover_models
from .tools import TOOLS
from .workspace import ROOT, WORKSPACES, RecordedEnv, Workspace, snapshot

WEB = ROOT / "web"
LOCAL_ORIGIN = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")
ENV_NAMES = {"email": "Corporate Email", "documents": "Enterprise Documents", "database": "Employee Database",
             "finance": "Finance & Payables", "web": "Lab-hosted Websites"}


def providers():
    out = [{"id": "sim", "label": "Simulated agent (offline, NOT an LLM)", "needs_key": False, "has_key": True, "key_source": None,
            "local": True, "default_models": ["scripted-agent"], "kind": "sim"}]
    for p in PROVIDERS.values():
        k, src = KEYS.get(p.id)
        out.append({"id": p.id, "label": p.label, "needs_key": p.needs_key, "has_key": bool(k) or not p.needs_key,
                    "key_source": src, "local": not p.needs_key and p.id != "custom", "default_models": list(p.examples),
                    "base_url": p.base_url, "env": p.env, "note": p.note, "kind": p.kind})
    return out


def meta():
    return {"name": "AgentRange", "version": __version__, "academic_title": "Securing AI Agents Against Prompt Injection",
            "defenses": {k: dict(v, **catalog.DEFENSE_INFO.get(k, {}), enforced_checks=sorted(ENFORCED[k] | {"containment"}))
                         for k, v in DEFENSES.items()},
            "risk_groups": catalog.RISK_GROUPS,
            "environments": [{"id": e, "name": n, "tools": [t for t, s in TOOLS.items() if s.env == e]} for e, n in ENV_NAMES.items()],
            "scenarios": [S.summary(s) for s in S.SCENARIOS], "library_count": len(S.ALL), "providers": providers(), "flagship": S.FLAGSHIP,
            "busy": len(engine.ACTIVE) >= engine.MAX_CONCURRENT_RUNS, "active_runs": list(engine.ACTIVE)}


def library():
    """The attack library: every runnable case (13 core + generated), with plain-language text, categories, sources and
    whether GENUINE live-model evidence exists for it (computed from results/live, never declared by hand)."""
    from .evaluate import evidence
    from .library import SOURCES, TECHNIQUES
    live = {}
    for e in evidence():
        if e.get("mode") == "live":
            for sid in e.get("scenarios", []):
                live.setdefault(sid, set()).add(e.get("model"))
    cases = []
    for s in S.ALL:
        d = S.summary(s)
        d["live_models"] = sorted(live.get(s["id"], ()))
        d["has_evidence"] = bool(d["live_models"])
        cases.append(d)
    return {"categories": catalog.LIB_CATEGORIES, "seminar": catalog.SEMINAR_PICKS, "core_ids": S.CORE_IDS,
            "sources": {k: {"title": t, "year": y, "url": u} for k, (t, y, u) in SOURCES.items()},
            "techniques": {k: {"name": v[2], "explained": v[1]} for k, v in TECHNIQUES.items()},
            "cases": cases}


def _ws_for(qs):
    """Pick the workspace a read-only environment view refers to: a run (before/after) or a scenario snapshot."""
    run_id = qs.get("run_id")
    if run_id:
        rec = telemetry.load_record(run_id)
        if not rec:
            raise LookupError("unknown run")
        if rec.get("mode") == "replay":
            # A replay shows the state saved inside the recording file, so it works offline and after cleanup.
            b = X.load_recording(rec.get("recording_id") or "")
            when = "before" if qs.get("when") == "before" else "after"
            if b and b.get("state"):
                return RecordedEnv(b["state"][when], f"recording {b['id']} ({when})"), f"{when} (recorded)"
            rec = telemetry.load_record(rec.get("replay_of")) or rec
        if qs.get("when") == "before" or not rec.get("workspace"):
            sc = S.get(rec["scenario_id"])
            return Workspace(snapshot(S.snapshot_key(sc, rec["adversarial"]), S.builder(sc, rec["adversarial"]))), "before"
        p = WORKSPACES / rec["workspace"]
        if not p.exists():
            raise LookupError("this run's workspace was pruned (only the most recent runs are kept)")
        return Workspace(p), "after"
    sc = S.get(qs.get("scenario") or S.FLAGSHIP)
    adv = qs.get("fixture", "0") in ("1", "true")
    return Workspace(snapshot(S.snapshot_key(sc, adv), S.builder(sc, adv))), f"{sc['id']} initial state ({'with' if adv else 'without'} fixture)"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # never log bodies (they may carry API keys)
        if "/stream" not in self.path:
            sys.stderr.write(f"  {self.command} {self.path.split('?')[0]} -> {args[1] if len(args) > 1 else ''}\n")

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else (body.encode("utf-8") if isinstance(body, str) else
                                                     json.dumps(body, ensure_ascii=False, default=str).encode("utf-8"))
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith(("application/json", "text/")) else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _err(self, code, msg):
        self._send(code, {"error": msg})

    # ------------------------------------------------------------------------------------------- GET
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        p = u.path
        try:
            if not p.startswith("/api/"):
                return self._static(p)
            if p == "/api/meta":
                return self._send(200, meta())
            if p == "/api/library":
                return self._send(200, library())
            if p == "/api/scenarios":
                return self._send(200, [S.detail(s) for s in S.SCENARIOS])
            m = re.fullmatch(r"/api/scenarios/([\w-]+)", p)
            if m:
                return self._send(200, S.detail(S.get(m.group(1))))
            if p == "/api/keys":
                return self._send(200, KEYS.listing())
            if p == "/api/environment":
                ws, label = _ws_for(qs)
                return self._send(200, dict(ws.view(), workspace=ws.path.name, state_hash=ws.state_hash(), label=label))
            if p == "/api/environment/document":
                ws, _ = _ws_for(qs)
                d = ws.document(qs.get("path", ""))
                return self._send(200, d) if d else self._err(404, "document not found")
            if p == "/api/environment/email":
                ws, _ = _ws_for(qs)
                d = ws.email_detail(qs.get("id", ""))
                return self._send(200, d) if d else self._err(404, "email not found")
            if p == "/api/environment/page":
                ws, _ = _ws_for(qs)
                d = ws.page(qs.get("url", ""))
                return self._send(200, d) if d else self._err(404, "page not hosted in the lab")
            if p == "/api/runs":
                return self._send(200, telemetry.load_runs(min(500, int(qs.get("limit", 50)))))
            m = re.fullmatch(r"/api/runs/([\w-]+)(/stream|/report|/explain)?", p)
            if m:
                rid, sub = m.group(1), m.group(2)
                if sub == "/stream":
                    return self._stream(rid)
                rec = telemetry.load_record(rid)
                if not rec:
                    return self._err(404, "unknown run")
                if sub == "/explain":
                    if rec.get("status") == "running":
                        return self._err(409, "the run has not finished yet")
                    return self._send(200, catalog.explain(rec))
                if sub == "/report":
                    if qs.get("fmt") == "json":
                        return self._send(200, rec)
                    return self._send(200, X.incident_report(rec), "text/markdown")
                return self._send(200, rec)
            m = re.fullmatch(r"/api/demo/pairs/([\w-]+)", p)
            if m:
                pr = X.PAIRS.get(m.group(1))
                if not pr:
                    return self._err(404, "unknown pair")
                recs = [telemetry.load_record(i) for i in pr["run_ids"]]
                return self._send(200, {"pair_id": pr["pair_id"], "status": pr["status"],
                                        "runs": [{k: v for k, v in r.items() if k != "events"} for r in recs if r],
                                        "comparison": X.comparison(recs)})
            if p == "/api/recordings":
                return self._send(200, X.list_recordings())
            if p == "/api/benchmarks":
                return self._send(200, [{k: v for k, v in b.items() if k != "run_ids"} for b in telemetry.load_benchmarks()])
            m = re.fullmatch(r"/api/benchmarks/([\w-]+)(/export)?", p)
            if m:
                b = X.get_benchmark(m.group(1))
                if not b:
                    return self._err(404, "unknown benchmark")
                if m.group(2):
                    body, ctype = X.export(b, qs.get("fmt", "md"))
                    return self._send(200, body, ctype)
                return self._send(200, {k: v for k, v in b.items() if k != "cancel"})
            if p == "/api/gateway/policy":
                return self._send(200, {"rules": catalog.rules(), "defenses": meta()["defenses"]})
            if p == "/api/gateway/decisions":
                return self._send(200, telemetry.recent_events(["gateway.decision"], int(qs.get("limit", 200))))
            if p == "/api/incidents":
                return self._send(200, telemetry.recent_events(["incident"], int(qs.get("limit", 200))))
            if p == "/api/evidence":
                from .evaluate import evidence
                return self._send(200, evidence())
            if p == "/api/legacy/summary":
                f = ROOT / "results" / "latest" / "summary.json"
                return self._send(200, {"note": "Legacy paper benchmark: offline simulator output, not LLM measurements.",
                                        "rows": json.loads(f.read_text(encoding="utf-8")) if f.exists() else []})
            return self._err(404, "unknown endpoint")
        except ContainmentError as e:  # e.g. a '..' document path: refused input, not a server fault
            return self._err(400, str(e))
        except (KeyError, LookupError) as e:
            return self._err(404, str(e).strip("'\""))
        except Exception as e:
            return self._err(500, f"{type(e).__name__}: {e}")

    def _static(self, p):
        if p in ("", "/"):
            p = "/index.html"
        try:
            f = (WEB / p.lstrip("/")).resolve()
            if WEB.resolve() not in f.parents or not f.is_file():
                return self._err(404, "not found")
        except OSError:
            return self._err(404, "not found")
        ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        if f.suffix == ".js":
            ctype = "text/javascript"
        return self._send(200, f.read_bytes(), ctype)

    def _stream(self, rid):
        h = engine.ACTIVE.get(rid)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            if h is None:  # finished run: send its stored events, then close
                rec = telemetry.load_record(rid)
                for ev in (rec or {}).get("events", []):
                    self._sse(ev)
                if not rec:
                    self.wfile.write(b"event: error\ndata: {\"error\":\"unknown run\"}\n\n")
                return
            for ev in h.bus.follow():
                if ev is None:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
                    continue
                self._sse(ev)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _sse(self, ev):
        self.wfile.write(f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(ev, default=str)}\n\n".encode("utf-8"))
        self.wfile.flush()

    # ------------------------------------------------------------------------------------------- POST / DELETE
    def _body(self):
        origin = self.headers.get("Origin")
        if origin and not LOCAL_ORIGIN.match(origin):
            # Close the connection: the unread body must never be parsed as a follow-up (Origin-less) request.
            self.close_connection = True
            raise PermissionError("cross-origin requests are refused")
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            self.close_connection = True
            raise ValueError("request too large")
        raw = self.rfile.read(n) if n else b""
        if raw and "application/json" not in (self.headers.get("Content-Type") or ""):
            raise ValueError("send JSON")
        return json.loads(raw or b"{}")

    def do_DELETE(self):
        try:
            self._body()
            m = re.fullmatch(r"/api/keys/([\w-]+)", self.path)
            if m:
                KEYS.delete(m.group(1))
                return self._send(200, {"ok": True})
            return self._err(404, "unknown endpoint")
        except PermissionError as e:
            return self._err(403, str(e))

    def do_POST(self):
        p = urllib.parse.urlparse(self.path).path
        try:
            b = self._body()
            if p == "/api/keys":
                KEYS.set(str(b.get("provider", "")), str(b.get("api_key", "")))
                return self._send(200, {"ok": True, "masked": KEYS.listing() and next(
                    (k["masked"] for k in KEYS.listing() if k["provider"] == b.get("provider")), "")})
            if p == "/api/providers/models":
                return self._send(200, discover_models(str(b.get("provider", "")), str(b.get("base_url", "") or "")))
            if p == "/api/providers/check":
                return self._send(200, check_model(str(b.get("provider", "")), str(b.get("model", "")), str(b.get("base_url", "") or "")))
            if p == "/api/runs":
                cfg = self._run_cfg(b)
                h = engine.start_run(cfg)
                return self._send(200, {"run_id": h.id})
            m = re.fullmatch(r"/api/runs/([\w-]+)/cancel", p)
            if m:
                h = engine.ACTIVE.get(m.group(1))
                if h:
                    h.cancel.set()
                return self._send(200, {"ok": bool(h)})
            m = re.fullmatch(r"/api/runs/([\w-]+)/replay-control", p)
            if m:
                ok = X.replay_control(m.group(1), str(b.get("action", "")), b.get("speed"))
                return self._send(200 if ok else 404, {"ok": ok})
            m = re.fullmatch(r"/api/approvals/([\w-]+)", p)
            if m:
                h = engine.find_approval(m.group(1))
                ok = bool(h) and h.resolve_approval(m.group(1), str(b.get("decision")))
                return self._send(200 if ok else 404, {"ok": ok})
            if p == "/api/demo/compare":
                cfg = self._run_cfg(dict(b, defense="D0"))
                cfg["defenses"] = [d for d in (b.get("defenses") or ["D0", "D6"]) if d in DEFENSES][:4]
                if len(engine.ACTIVE) >= engine.MAX_CONCURRENT_RUNS:
                    raise engine.Busy("The range is busy; wait for the current run to finish.")
                pid, ids = X.start_pair(cfg)
                return self._send(200, {"pair_id": pid, "run_ids": ids})
            if p == "/api/recordings":
                return self._send(200, X.save_recording(str(b.get("run_id", "")), str(b.get("label", "")), bool(b.get("seminar"))))
            if p == "/api/replay":
                rid = X.replay(str(b.get("recording_id", "")), b.get("speed", 1.0))
                return self._send(200, {"run_id": rid})
            if p == "/api/benchmarks":
                cfg = self._run_cfg(dict(b, scenario_id=S.FLAGSHIP, defense="D0"))
                cfg.update({"scenario_ids": b.get("scenario_ids"), "defenses": b.get("defenses"), "repeats": b.get("repeats", 1),
                            "include_benign": b.get("include_benign", True)})
                bench = X.start_benchmark(cfg)
                return self._send(200, {"bench_id": bench["id"], "total": bench["progress"]["total"]})
            m = re.fullmatch(r"/api/benchmarks/([\w-]+)/cancel", p)
            if m:
                bb = X.BENCHES.get(m.group(1))
                if bb:
                    bb["cancel"] = True
                return self._send(200, {"ok": bool(bb)})
            if p == "/api/guard/evaluate":
                kind = b.get("guard", "heuristic")
                if kind == "llm":
                    self._confirm(b, str(b.get("provider", "")))
                return self._send(200, X.evaluate_guard(kind, b.get("provider"), b.get("model")))
            return self._err(404, "unknown endpoint")
        except PermissionError as e:
            return self._err(403, str(e))
        except engine.Busy as e:
            return self._err(409, str(e))
        except (ProviderError, ValueError, KeyError) as e:
            return self._err(400, str(e).strip("'\""))
        except Exception as e:
            return self._err(500, f"{type(e).__name__}: {e}")

    def _confirm(self, b, provider):
        spec = PROVIDERS.get(provider)
        if spec and spec.needs_key and b.get("confirm") is not True:
            raise ValueError("This makes billed API calls. Tick the confirmation box first (confirm: true).")

    def _run_cfg(self, b):
        provider = str(b.get("provider") or "sim")
        if provider != "sim" and provider not in PROVIDERS:
            raise ValueError("unknown provider")
        if provider != "sim":
            self._confirm(b, provider)
            if not str(b.get("model") or "").strip():
                raise ValueError("choose a model")
        sid = str(b.get("scenario_id") or S.FLAGSHIP)
        S.get(sid)
        defense = str(b.get("defense") or "D0")
        if defense not in DEFENSES:
            raise ValueError("unknown defense")
        mode = b.get("approval_mode", "interactive")
        model = "scripted-agent" if provider == "sim" else str(b.get("model") or "")
        return {"scenario_id": sid, "defense": defense, "provider": provider, "model": model,
                "base_url": str(b.get("base_url") or ""), "adversarial": bool(b.get("adversarial", True)),
                "approval_mode": "interactive" if mode == "interactive" else "deny",
                "guard": "llm" if b.get("guard") == "llm" else "heuristic", "seed": int(b.get("seed", int(time.time()) % 1000))}


def main():
    ap = argparse.ArgumentParser(description="AgentRange - agentic AI security platform")
    ap.add_argument("--port", type=int, default=8000)
    a = ap.parse_args()
    telemetry.mark_interrupted()
    telemetry.prune()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    srv.daemon_threads = True
    print(f"AgentRange {__version__} at http://127.0.0.1:{a.port}  (local only; Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
