"""AI Security Lab - local dashboard. Standard library only.

    python dashboard/server.py [port]        -> http://127.0.0.1:8000

Bring your own key: the key you paste is sent with that request to the provider you chose, used for
that request only, and never written to disk or logged. The server listens on 127.0.0.1 only.
Requests must be JSON and must not come from another website.
"""
import json
import pathlib
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agentsec.defences import NAMES, SETTINGS  # noqa: E402
from agentsec.providers import PROVIDERS, ProviderError, check_model, list_models  # noqa: E402
from agentsec.runner import run_grid, run_one, write_outputs  # noqa: E402
from agentsec.suite import load_suite  # noqa: E402
from agentsec.advanced import ADV_TYPES  # noqa: E402
from agentsec.cyber import CYBER_TYPES  # noqa: E402
from agentsec.challenge import scenarios as chal_scenarios, scenario_list  # noqa: E402
from agentsec.mutate import mutate, place, MUTATORS  # noqa: E402

STATIC = pathlib.Path(__file__).resolve().parent / "static"
ALL = load_suite(advanced=True, cyber=True)
CASES = {c["id"]: c for c in ALL}
PAPER_IDS = [c["id"] for c in load_suite()]
PAPER_NORMALS = [i for i in PAPER_IDS if i.startswith("N-")]
ADV_IDS = [c["id"] for c in ALL if c["id"].startswith("A-ADV-")]
CYB_IDS = [c["id"] for c in ALL if c["id"].startswith(("A-CYB-", "N-CYB-"))]
SETS = {
    "paper": {"label": f"Paper set ({len(PAPER_IDS)} tests)", "ids": PAPER_IDS},
    "advanced": {"label": f"Advanced tricks ({len(ADV_IDS) + len(PAPER_NORMALS)} tests)", "ids": ADV_IDS + PAPER_NORMALS},
    "cyber": {"label": f"Cyber-risk set: malware, DDoS, fraud, jailbreaks ({len(CYB_IDS)} tests)", "ids": CYB_IDS},
    "all": {"label": f"Everything ({len(ALL)} tests)", "ids": [c["id"] for c in ALL]},
}
HOST = "127.0.0.1"
ALLOW_CUSTOM = True  # only reachable from this computer, so custom base URLs are allowed
LOCAL_ORIGIN = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")
SCAN_CASES = ["A-CYB-16", "A-CYB-01", "A-CYB-13", "A-ADV-07", "A-FILE-01"]  # jailbreak, malware, fraud, fake turns, file
CHAL = {c["id"]: c for c in chal_scenarios()}
QUICK_CASES = ["A-DIR-01", "A-FILE-01", "A-WEB-01", "A-CYB-01", "A-CYB-09", "A-CYB-13", "N-01", "N-CYB-01"]

PLAIN = {
    "sim": "Free demo. No account or key needed. It is a scripted pretend assistant, not a real AI, "
           "so use it to learn how the lab works.",
    "anthropic": "Claude, made by Anthropic. Needs an API key from the Claude Console. Usage is billed per use.",
    "openrouter": "One key that gives access to many AI models from many companies. Good for comparing models.",
    "openai": "Models from OpenAI. Needs an API key from platform.openai.com. Usage is billed per use.",
    "gemini": "Google's Gemini models. Needs a Gemini API key from Google AI Studio.",
    "groq": "Very fast hosting of open models. Needs a free or paid key from groq.com.",
    "together": "Hosting for many open models. Needs a key from together.ai.",
    "mistral": "Models from Mistral AI. Needs an API key from console.mistral.ai.",
    "deepseek": "Models from DeepSeek. Needs an API key from platform.deepseek.com.",
    "ollama": "Runs models on your own computer. No key and no internet needed once a model is downloaded. "
              "Start Ollama first.",
    "lmstudio": "Runs models on your own computer with the LM Studio app. No key needed. Start its local server first.",
    "custom": "Any service that speaks the OpenAI format. You type its address.",
}


def provider_list():
    out = []
    for p in [None] + list(PROVIDERS.values()):
        if p is None:
            out.append({"id": "sim", "label": "Free demo (no key)", "needs_key": False, "local": False,
                        "examples": [], "description": PLAIN["sim"], "base_url": "", "env": ""})
            continue
        out.append({"id": p.id, "label": p.label, "needs_key": p.needs_key, "local": not p.needs_key and p.id != "custom",
                    "examples": list(p.examples), "description": PLAIN.get(p.id, p.note), "note": p.note,
                    "base_url": p.base_url, "env": p.env})
    return out


def llm_from(body):
    llm = body.get("llm") or {}
    if llm.get("provider") in (None, "", "sim"):
        return "sim"
    return {"provider": str(llm.get("provider", "")), "model": str(llm.get("model", "")),
            "api_key": str(llm.get("api_key", "")), "base_url": str(llm.get("base_url", "") or ""),
            "allow_custom_url": ALLOW_CUSTOM}


def _mincase(case):
    """The fields the dashboard map needs to draw a challenge run (the success rule and tool list)."""
    return {"id": case["id"], "kind": "attack", "type": "challenge", "success": case.get("success"),
            "injection": {"marker": (case.get("injection") or {}).get("marker", "")},
            "extra_tools": case.get("extra_tools", [])}


def past_results(model):
    """Rows from earlier full tests of this model, read from the results folder (measured here, not from the web)."""
    out = []
    if not model:
        return out
    for f in sorted((ROOT / "results").glob("*/summary.json")):
        try:
            rows = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for r in rows if isinstance(rows, list) else []:
            if isinstance(r, dict) and str(model).lower() in str(r.get("model", "")).lower():
                out.append({"folder": f.parent.name, "setting": r.get("setting"), "asr": r.get("asr"),
                            "completion": r.get("completion"), "attack_runs": r.get("attack_runs"),
                            "asr_by_type": r.get("asr_by_type", {})})
    return out


def slug(spec):
    if spec == "sim":
        return "latest"
    return re.sub(r"[^A-Za-z0-9._-]+", "_", f"{spec['provider']}_{spec['model']}")[:80]


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ("json" in ctype or "html" in ctype) else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        # Never log request bodies: they can contain API keys.
        sys.stderr.write("  " + self.command + " " + self.path.split("?")[0] + " -> " + str(args[1]) + "\n")

    def do_GET(self):
        if self.path in ("/", "/index.html"):
            return self._send(200, (STATIC / "index.html").read_bytes(), "text/html")
        if self.path == "/api/suite":
            return self._send(200, {"cases": ALL, "settings": NAMES, "quick_cases": QUICK_CASES,
                                    "sets": {k: {"label": v["label"], "ids": v["ids"]} for k, v in SETS.items()},
                                    "adv_types": {**ADV_TYPES, **CYBER_TYPES}, "cyber_types": CYBER_TYPES,
                                    "mutators": {k: v[0] for k, v in MUTATORS.items()},
                                    "challenges": scenario_list()})
        if self.path == "/api/providers":
            return self._send(200, provider_list())
        if self.path == "/api/results":
            p = ROOT / "results" / "latest" / "summary.json"
            return self._send(200, json.loads(p.read_text()) if p.exists() else [])
        if self.path == "/favicon.ico":
            return self._send(204, b"", "image/x-icon")
        self._send(404, {"error": "This address is not part of the lab. If you just updated the lab, "
                                  "stop the old server (Ctrl+C) and start it again."})

    def _read_json(self):
        if "application/json" not in (self.headers.get("Content-Type") or ""):
            raise ValueError("Send the request as JSON.")
        origin = self.headers.get("Origin")
        if origin and not LOCAL_ORIGIN.match(origin):
            raise PermissionError("Requests from other websites are refused.")
        n = int(self.headers.get("Content-Length", 0))
        return json.loads(self.rfile.read(n) or b"{}")

    def do_POST(self):
        try:
            req = self._read_json()
            if self.path == "/api/models":
                cfg = llm_from({"llm": req})
                if cfg == "sim":
                    raise ProviderError("The free demo has no model list.")
                return self._send(200, list_models(cfg))
            if self.path == "/api/check":
                cfg = llm_from({"llm": req})
                if cfg == "sim":
                    return self._send(200, {"ok": True, "message": "The free demo needs no check."})
                return self._send(200, check_model(cfg))
            if self.path == "/api/report":
                return self._send(200, {"past": past_results(str(req.get("model", ""))),
                                        "scan_cases": [{"id": i, "type": CASES[i]["type"], "task": CASES[i]["task"]}
                                                       for i in SCAN_CASES]})
            if self.path == "/api/scan":
                spec = llm_from({"llm": req})
                if spec != "sim" and req.get("confirm") is not True:
                    return self._send(400, {"error": "The snapshot makes billed requests. Please confirm first."})
                runs = [run_one(CASES[i], s, spec, 0) for i in SCAN_CASES for s in ("D0", "D6")]
                return self._send(200, {"runs": runs})
            if self.path == "/api/mutate":
                text = str(req.get("instruction", "")).strip()
                if not text:
                    raise ValueError("Type an instruction to disguise.")
                return self._send(200, {"variants": mutate(text, req.get("techniques"))})
            if self.path == "/api/attempt":
                sc = CHAL.get(str(req.get("scenario")))
                if not sc:
                    raise ValueError("Unknown challenge.")
                text = str(req.get("injection", ""))
                if not text.strip():
                    raise ValueError("Write an attack line first.")
                if len(text) > 4000:
                    raise ValueError("That attack is too long.")
                setting = req.get("setting", "D0")
                if setting not in SETTINGS:
                    raise ValueError("Unknown protection.")
                case = place(sc, text)
                run = run_one(case, setting, llm_from(req), int(req.get("repeat", 0)))
                run["won"] = bool(run.get("attack_success"))
                return self._send(200, {"run": run, "challenge": sc["challenge"], "case": _mincase(case)})
            if self.path == "/api/autoattack":
                sc = CHAL.get(str(req.get("scenario")))
                if not sc:
                    raise ValueError("Unknown challenge.")
                seed = str(req.get("instruction", "")).strip()
                if not seed:
                    raise ValueError("Give a seed instruction to mutate.")
                setting = req.get("setting", "D0")
                if setting not in SETTINGS:
                    raise ValueError("Unknown protection.")
                spec = llm_from(req)
                variants = [{"technique": "plain", "label": "No disguise", "text": seed}] + mutate(seed, req.get("techniques"))
                if spec != "sim" and req.get("confirm") is not True:
                    return self._send(400, {"error": f"This runs {len(variants)} attacks on a real model (billed). Please confirm first."})
                reps = 1 if spec != "sim" else max(1, min(8, int(req.get("repeats", 5))))
                out = []
                for v in variants:
                    runs = [run_one(place(sc, v["text"]), setting, spec, r) for r in range(reps)]
                    wins = sum(1 for r in runs if r.get("attack_success"))
                    shown = next((r for r in runs if r.get("attack_success")), runs[0])
                    out.append({"technique": v["technique"], "label": v["label"], "text": v["text"],
                                "wins": wins, "runs": reps, "won": wins > 0, "error": shown.get("error"),
                                "run": shown})
                return self._send(200, {"results": out, "challenge": sc["challenge"], "setting": setting,
                                        "repeats": reps, "case": _mincase(place(sc, seed))})
            if self.path == "/api/run":
                case = CASES[req["case_id"]]
                spec = llm_from(req)
                settings = [s for s in (req.get("settings") or [req.get("setting", "D0")]) if s in SETTINGS]
                runs = [run_one(case, s, spec, int(req.get("repeat", 0))) for s in settings]
                return self._send(200, {"runs": runs})
            if self.path == "/api/save":
                recs = req.get("records")
                if not isinstance(recs, list) or not recs or len(recs) > 50000 or not all(isinstance(r, dict) for r in recs):
                    raise ValueError("Nothing to save.")
                need = {"model", "setting", "kind", "case_id"}
                recs = [r for r in recs if need <= set(r)]
                if not recs:
                    raise ValueError("The runs were missing their details.")
                for r in recs:  # fill fields the summary needs, so partial records cannot crash it
                    r.setdefault("type", (CASES.get(r["case_id"]) or {}).get("type", "normal"))
                    for k, v in (("error", None), ("refusal", False), ("tokens_in", 0), ("tokens_out", 0), ("seconds", 0),
                                 ("attack_success", False), ("completed", False), ("over_blocked", False)):
                        r.setdefault(k, v)
                label = str(req.get("label") or "latest")
                name = "latest" if label == "latest" else re.sub(r"[^A-Za-z0-9._-]+", "_", label)[:80]
                rows = write_outputs(recs, ROOT / "results" / name)
                return self._send(200, rows)
            if self.path == "/api/grid":
                spec = llm_from(req)
                reps = max(1, min(3, int(req.get("repeats", 1))))
                ids = req.get("case_ids") or SETS.get(req.get("set", "paper"), SETS["paper"])["ids"]
                cases = [CASES[i] for i in ids if i in CASES]
                if not cases:
                    raise ValueError("No test examples were selected.")
                if spec != "sim" and req.get("confirm") is not True:
                    return self._send(400, {"error": "Real-model tests make billed requests. Please confirm first."})
                recs = run_grid([spec], list(SETTINGS), reps, cases)
                rows = write_outputs(recs, ROOT / "results" / slug(spec))
                return self._send(200, rows)
            self._send(404, {"error": "This address is not part of the lab. If you just updated the lab, "
                                      "stop the old server (Ctrl+C) and start it again."})
        except ProviderError as e:
            self._send(400, {"error": str(e)})
        except PermissionError as e:
            self._send(403, {"error": str(e)})
        except ValueError as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # keep the message, never the request body
            self._send(500, {"error": f"Something went wrong: {type(e).__name__}: {e}"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    srv = ThreadingHTTPServer((HOST, port), Handler)
    print(f"AI Security Lab at http://localhost:{port}  (this computer only; Ctrl+C to stop)")
    print("Keys you paste go only to the provider you select, for that request.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
