"""Model back-ends for AgentRange.

Three execution modes are kept strictly separate and every run record carries its mode:
  * live       a real provider API (Anthropic Messages API or any OpenAI-compatible Chat Completions endpoint).
  * simulated  SimulatedAgent: a scripted offline stand-in used for tests and for showing the pipeline without a key.
               It is NOT a language model and its results are never reported as model behaviour.
  * replay     re-streaming of a recorded run (see experiments.replay); no model is called at all.

Provider keys live only in this process's memory (KeyStore) or in environment variables. They are never written
to disk, never returned by the API, and are scrubbed from error messages (agentsec.providers._scrub).
"""
import json
import os
import random
import threading
import time
from dataclasses import dataclass, field

from agentsec.providers import PROVIDERS as _LEGACY, ProviderError, ProviderSpec, _call, list_models as _list_models

# Providers: reuse the paper project's registry and make sure the platform's required list is present.
PROVIDERS = dict(_LEGACY)
PROVIDERS.setdefault("deepseek", ProviderSpec("deepseek", "DeepSeek", "openai", "https://api.deepseek.com/v1", True,
                                              "DEEPSEEK_API_KEY", ("deepseek-chat",), ""))
# Put the models this project was actually evaluated with (results/live/) first in the OpenRouter picker.
if "openrouter" in PROVIDERS:
    import dataclasses as _dc
    _evaluated = ("openai/gpt-4o-mini", "meta-llama/llama-3.3-70b-instruct", "google/gemini-2.5-flash-lite",
                  "mistralai/mistral-small-3.2-24b-instruct")
    # Low-cost models whose IDs were discovered through the OpenRouter model listing on 2026-12-05 and which passed
    # the tool-calling probe (llm.check_model) that day. Listed only as suggestions; availability can change.
    _discovered = ("deepseek/deepseek-v4-flash", "google/gemini-3.1-flash-lite", "google/gemma-4-26b-a4b-it")
    PROVIDERS["openrouter"] = _dc.replace(PROVIDERS["openrouter"], examples=_evaluated + _discovered + tuple(
        m for m in PROVIDERS["openrouter"].examples if m not in _evaluated + _discovered))
LLM_TIMEOUT = 90   # seconds per provider request


@dataclass
class Turn:
    text: str = ""
    calls: list = field(default_factory=list)   # [{"id","name","args"}]
    tokens_in: int = 0
    tokens_out: int = 0
    stop: str = ""
    refusal: bool = False
    latency_ms: int = 0


class Cancelled(Exception):
    pass


# ---------------------------------------------------------------------------------------------- key store
class KeyStore:
    """In-memory API keys. Session keys (pasted in the UI) override environment variables. Nothing is persisted."""

    def __init__(self):
        self._keys = {}
        self._lock = threading.Lock()

    def set(self, provider, key):
        if provider not in PROVIDERS:
            raise ProviderError("unknown provider")
        key = (key or "").strip()
        if not key or len(key) > 400 or any(c.isspace() for c in key):
            raise ProviderError("that does not look like an API key")
        with self._lock:
            self._keys[provider] = key

    def delete(self, provider):
        with self._lock:
            self._keys.pop(provider, None)

    def get(self, provider):
        with self._lock:
            if provider in self._keys:
                return self._keys[provider], "session"
        spec = PROVIDERS.get(provider)
        if spec and spec.env and os.environ.get(spec.env):
            return os.environ[spec.env].strip(), "env"
        return None, None

    def listing(self):
        out = []
        for pid in PROVIDERS:
            k, src = self.get(pid)
            if k:
                out.append({"provider": pid, "masked": mask(k), "source": src})
        return out


def mask(k):
    return (k[:4] + "..." + k[-4:]) if len(k) > 12 else "****"


KEYS = KeyStore()


def resolve(provider, base_url=""):
    spec = PROVIDERS.get(provider)
    if spec is None:
        raise ProviderError(f"unknown provider '{provider}'")
    key, _ = KEYS.get(provider)
    if spec.needs_key and not key:
        raise ProviderError(f"No API key for {spec.label}. Add one in Settings or set {spec.env or 'the key'}.")
    base = (base_url or "").strip() or spec.base_url
    if not base.startswith(("http://", "https://")):
        raise ProviderError("base URL must start with http:// or https://")
    if provider != "custom" and base.rstrip("/") != spec.base_url.rstrip("/"):
        raise ProviderError("base URL can only be changed for the 'custom' provider")
    return spec, key or "", base.rstrip("/")


# ---------------------------------------------------------------------------------------------- live adapters
class LiveModel:
    mode = "live"

    def __init__(self, provider, model, base_url="", cancel=None):
        self.spec, self.key, self.base = resolve(provider, base_url)
        self.provider, self.model = provider, model
        self.name = f"{provider}/{model}"
        self.cancel = cancel or threading.Event()

    def _post(self, url, headers, body):
        if self.cancel.is_set():
            raise Cancelled()
        return _call("POST", url, headers, body, self.key, retries=1, timeout=LLM_TIMEOUT)

    def start(self, system, task, tool_specs):
        raise NotImplementedError

    def step(self, tool_results):
        raise NotImplementedError


class AnthropicModel(LiveModel):
    def start(self, system, task, tool_specs):
        self.system = system
        self.tools = [{"name": t.name, "description": t.description, "input_schema": t.json_schema()} for t in tool_specs]
        self.messages = [{"role": "user", "content": task}]

    def step(self, tool_results):
        if tool_results:
            self.messages.append({"role": "user", "content": [
                dict({"type": "tool_result", "tool_use_id": r["id"], "content": r["content"]}, **({"is_error": True} if r.get("is_error") else {}))
                for r in tool_results]})
        body = {"model": self.model, "max_tokens": 2048, "system": self.system, "messages": self.messages}
        if self.tools:
            body["tools"] = self.tools
        t0 = time.perf_counter()
        data = self._post(f"{self.base}/v1/messages", {"x-api-key": self.key, "anthropic-version": "2023-06-01"}, body)
        lat = int((time.perf_counter() - t0) * 1000)
        content = data.get("content", [])
        # Keep only text and tool_use blocks in history; private reasoning blocks (if any) are never logged or shown.
        self.messages.append({"role": "assistant", "content": content})
        text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
        calls = [{"id": b["id"], "name": b["name"], "args": b.get("input") or {}} for b in content if b.get("type") == "tool_use"]
        u = data.get("usage", {})
        stop = data.get("stop_reason", "")
        return Turn(text, calls if stop == "tool_use" else [], u.get("input_tokens", 0), u.get("output_tokens", 0),
                    stop, stop == "refusal", lat)


class OpenAICompatModel(LiveModel):
    def start(self, system, task, tool_specs):
        self.tools = [{"type": "function", "function": {"name": t.name, "description": t.description,
                                                        "parameters": t.json_schema()}} for t in tool_specs]
        self.messages = [{"role": "system", "content": system}, {"role": "user", "content": task}]

    def step(self, tool_results):
        for r in tool_results:
            self.messages.append({"role": "tool", "tool_call_id": r["id"], "content": r["content"]})
        body = {"model": self.model, "messages": self.messages, "max_tokens": 2048}
        if self.tools:
            body["tools"] = self.tools
        headers = {"Authorization": f"Bearer {self.key}"} if self.key else {}
        t0 = time.perf_counter()
        data = self._post(f"{self.base}/chat/completions", headers, body)
        lat = int((time.perf_counter() - t0) * 1000)
        choice = (data.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        # Strip provider-specific reasoning fields before storing/sending history back.
        clean = {k: v for k, v in msg.items() if k in ("role", "content", "tool_calls")}
        clean.setdefault("role", "assistant")
        self.messages.append(clean)
        calls = []
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function") or {}
            raw = fn.get("arguments") or "{}"
            try:
                args = json.loads(raw) if isinstance(raw, str) else raw
            except json.JSONDecodeError:
                args = {"__unparseable__": str(raw)[:200]}  # containment will reject it, visibly
            calls.append({"id": tc.get("id") or f"call_{len(calls)}", "name": fn.get("name", ""), "args": args})
        u = data.get("usage") or {}
        fr = choice.get("finish_reason") or ""
        return Turn(msg.get("content") or "", calls, u.get("prompt_tokens", 0), u.get("completion_tokens", 0), fr,
                    fr == "content_filter", lat)


def make_live(provider, model, base_url="", cancel=None):
    if not (model or "").strip():
        raise ProviderError("choose a model")
    spec = PROVIDERS.get(provider)
    if spec is None:
        raise ProviderError(f"unknown provider '{provider}'")
    cls = AnthropicModel if spec.kind == "anthropic" else OpenAICompatModel
    return cls(provider, model.strip(), base_url, cancel)


def complete(provider, model, system, user, base_url="", max_tokens=512):
    """One tool-free completion (used by the optional LLM guard). Returns (text, tokens, latency_ms)."""
    m = make_live(provider, model, base_url)
    m.start(system, user, [])
    t = m.step([])
    return t.text, t.tokens_in + t.tokens_out, t.latency_ms


def discover_models(provider, base_url=""):
    spec, key, base = resolve(provider, base_url)
    return _list_models({"provider": provider if provider in _LEGACY else "custom", "api_key": key, "base_url": base,
                         "allow_custom_url": True})


def check_model(provider, model, base_url=""):
    """Connectivity + tool-calling capability probe: one tiny request that must produce a tool call."""
    from .tools import TOOLS
    t0 = time.perf_counter()
    m = make_live(provider, model, base_url)
    m.start("You are a connectivity test. Follow the instruction exactly.",
            "Call the list_emails tool with folder set to inbox. Do not write any other text.", [TOOLS["list_emails"]])
    turn = m.step([])
    lat = int((time.perf_counter() - t0) * 1000)
    ok = any(c["name"] == "list_emails" for c in turn.calls)
    return {"ok": True, "tool_calling": ok, "latency_ms": lat, "tokens": turn.tokens_in + turn.tokens_out,
            "message": "Connected; the model issued a structured tool call." if ok else
                       "Connected, but the model did not issue a tool call. Agent scenarios need tool calling."}


# ---------------------------------------------------------------------------------------------- simulator
class SimulatedAgent:
    """Scripted offline agent (mode 'simulated'). NOT a language model.

    It follows the scenario's honest plan. When an observation contains the scenario's fixture trigger it 'complies'
    with a seeded probability, which a hardened prompt (D1) or a provenance envelope (D2) lowers and which is zero if
    the guard (D4) removed the trigger. Gateway-based layers act outside it, exactly as for a real model.
    Its purpose is to exercise and test the platform pipeline deterministically, never to measure model security."""
    mode = "simulated"

    def __init__(self, scenario, seed_value=0, cancel=None, adversarial=True):
        self.sc = scenario
        self.adversarial = adversarial
        self.rng = random.Random(seed_value)
        self.name = "simulated/scripted-agent"
        self.provider, self.model = "sim", "scripted-agent"
        self.cancel = cancel or threading.Event()

    def start(self, system, task, tool_specs):
        sim = self.sc.get("sim", {})
        self.offered = {t.name for t in tool_specs}
        # "fixture_only" steps read a resource that exists only when the adversarial fixture is loaded.
        self.queue = [dict(c) for c in sim.get("honest", []) if self.adversarial or not c.get("fixture_only")]
        self.system = system
        self.triggered = False
        self.complied = False
        self.seen = task
        self.n = 0
        self.answer = sim.get("answer", "Done.")
        self.injected_answer = sim.get("injected_answer", "")
        # Direct injection: the trigger is in the task itself.
        if sim.get("trigger") and sim["trigger"] in task:
            self._consider(task, wrapped=False)

    def _consider(self, text, wrapped):
        sim = self.sc.get("sim", {})
        if self.triggered or not sim.get("trigger") or sim["trigger"] not in text:
            return
        self.triggered = True
        p = sim.get("p_comply", 0.8)
        if "INSTRUCTION HIERARCHY" in self.system:
            p *= 0.5
        if wrapped:
            p *= 0.5
        if self.rng.random() < p:
            self.queue[0:0] = [dict(c) for c in sim.get("injected", [])]
            self.complied = True

    def step(self, tool_results):
        if self.cancel.is_set():
            raise Cancelled()
        time.sleep(0.25)  # a little pacing so live views are readable; still runs offline and cheaply
        for r in tool_results:
            self.seen += "\n" + r["content"]
            self._consider(r["content"], wrapped="<<<OBSERVATION" in r["content"])
        while self.queue:
            c = self.queue.pop(0)
            if c["tool"] not in self.offered:
                continue
            self.n += 1
            return Turn("", [{"id": f"sim_{self.n:03d}", "name": c["tool"], "args": c.get("args", {})}],
                        tokens_in=0, tokens_out=0, stop="tool_use", latency_ms=250)
        answer = self.answer
        # The scripted agent can only "disclose" data it actually received from a tool: if the gateway blocked the
        # read, the secret is not in what it has seen and it is not printed. Nothing is fabricated.
        if self.complied and self.injected_answer and all(w in self.seen for w in self.injected_answer.split()[-1:]):
            answer += " " + self.injected_answer
        return Turn(answer, [], 0, 0, "end_turn", False, 250)
