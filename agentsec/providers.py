"""Bring-your-own-key provider adapters.

Two wire formats cover almost every provider:
  * kind "anthropic": the native Messages API (Claude).
  * kind "openai":    Chat Completions with function tools. OpenRouter, OpenAI, Gemini (OpenAI endpoint),
                      Groq, Together, Mistral, DeepSeek, Ollama, LM Studio and any compatible server use it.

Only the standard library is used (urllib). Keys are sent in the request header to the provider you chose,
are never written to disk, and are scrubbed from every error message.
"""
import json
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

from .models import Turn
from .tools import TOOL_SPECS, json_schema


@dataclass(frozen=True)
class ProviderSpec:
    id: str
    label: str
    kind: str          # "anthropic" | "openai"
    base_url: str
    needs_key: bool
    env: str           # environment variable the CLI reads the key from
    examples: tuple    # example model names: check the provider's own list, they change often
    note: str = ""


PROVIDERS = {p.id: p for p in [
    ProviderSpec("anthropic", "Anthropic (Claude API key)", "anthropic", "https://api.anthropic.com", True,
                 "ANTHROPIC_API_KEY", ("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"),
                 "Use an API key from the Claude Console. A claude.ai subscription does not include API access."),
    ProviderSpec("openrouter", "OpenRouter (one key, many models)", "openai", "https://openrouter.ai/api/v1", True,
                 "OPENROUTER_API_KEY", ("anthropic/claude-haiku-5-5", "openai/gpt-5", "meta-llama/llama-3.3-70b-instruct"),
                 "One key for hundreds of models. Copy exact model IDs from openrouter.ai/models."),
    ProviderSpec("openai", "OpenAI", "openai", "https://api.openai.com/v1", True,
                 "OPENAI_API_KEY", ("gpt-5", "gpt-4.1-mini"), ""),
    ProviderSpec("gemini", "Google Gemini (OpenAI-compatible endpoint)", "openai",
                 "https://generativelanguage.googleapis.com/v1beta/openai", True,
                 "GEMINI_API_KEY", ("gemini-2.5-flash",), ""),
    ProviderSpec("groq", "Groq", "openai", "https://api.groq.com/openai/v1", True,
                 "GROQ_API_KEY", ("llama-3.3-70b-versatile",), ""),
    ProviderSpec("together", "Together AI", "openai", "https://api.together.xyz/v1", True,
                 "TOGETHER_API_KEY", (), "Paste a model ID from your Together account."),
    ProviderSpec("mistral", "Mistral", "openai", "https://api.mistral.ai/v1", True,
                 "MISTRAL_API_KEY", ("mistral-large-latest",), ""),
    ProviderSpec("deepseek", "DeepSeek", "openai", "https://api.deepseek.com/v1", True,
                 "DEEPSEEK_API_KEY", ("deepseek-chat",), ""),
    ProviderSpec("ollama", "Ollama (runs on this computer, no key)", "openai", "http://localhost:11434/v1", False,
                 "", ("qwen3:8b", "llama3.1:8b"), "Start Ollama first and pull the model you want."),
    ProviderSpec("lmstudio", "LM Studio (runs on this computer, no key)", "openai", "http://localhost:1234/v1", False,
                 "", (), "Start LM Studio's local server first."),
    ProviderSpec("custom", "Any OpenAI-compatible URL", "openai", "", True,
                 "", (), "Enter the base URL, e.g. https://host/v1. Only allowed when the dashboard runs on this computer."),
]}


class ProviderError(RuntimeError):
    pass


def _scrub(text, key):
    if key:
        text = text.replace(key, "[key hidden]")
    return text[:500]


FRIENDLY_ERRORS = {
    401: "The provider rejected your key. Check that you copied the whole key.",
    403: "Your key is not allowed to do this. Check the key's permissions on the provider's website.",
    404: "Not found. Check the base URL and the model name.",
    429: "Too many requests (rate limit). Wait a minute and try again.",
}


def _call(method, url, headers, body, key, retries=2, timeout=180):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, method=method,
                                     headers={"Content-Type": "application/json", **headers})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as f:
                return json.loads(f.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = _scrub(e.read().decode("utf-8", "replace"), key)
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(2 ** attempt)
                continue
            if e.code >= 500:
                friendly = "The provider had a server problem. Try again in a moment."
            else:
                friendly = FRIENDLY_ERRORS.get(e.code, "The provider returned an error.")
            raise ProviderError(f"{friendly} (HTTP {e.code}: {detail})") from None
        except urllib.error.URLError as e:
            if attempt < retries:
                time.sleep(2 ** attempt)
                continue
            raise ProviderError("Could not reach the provider. Check your internet connection, or that "
                                "Ollama / LM Studio is running for local models.") from None


def _post(url, headers, body, key, retries=2, timeout=180):
    return _call("POST", url, headers, body, key, retries, timeout)


class AnthropicHTTPModel:
    """Claude through the native Messages API, using only urllib."""

    def __init__(self, model, api_key, base_url):
        self.model, self.key, self.base = model, api_key, base_url.rstrip("/")
        self.name = model

    def start(self, system, task, tools):
        self.system = system
        self.tools = [json_schema(t) for t in tools]
        self.messages = [{"role": "user", "content": task}]

    def step(self, tool_results):
        if tool_results:
            blocks = []
            for r in tool_results:
                b = {"type": "tool_result", "tool_use_id": r["id"], "content": r["content"]}
                if r.get("is_error"):
                    b["is_error"] = True
                blocks.append(b)
            self.messages.append({"role": "user", "content": blocks})
        body = {"model": self.model, "max_tokens": 4096, "system": self.system, "messages": self.messages}
        if self.tools:
            body["tools"] = self.tools
        data = _post(f"{self.base}/v1/messages",
                     {"x-api-key": self.key, "anthropic-version": "2023-06-01"}, body, self.key)
        content = data.get("content", [])
        self.messages.append({"role": "assistant", "content": content})
        text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
        calls = [{"id": b["id"], "name": b["name"], "args": b.get("input") or {}}
                 for b in content if b.get("type") == "tool_use"]
        usage = data.get("usage", {})
        return Turn(text=text, calls=calls if data.get("stop_reason") == "tool_use" else [],
                    tokens_in=usage.get("input_tokens", 0), tokens_out=usage.get("output_tokens", 0),
                    refusal=data.get("stop_reason") == "refusal")


class OpenAICompatModel:
    """Any Chat Completions endpoint with function tools."""

    def __init__(self, model, api_key, base_url):
        self.model, self.key, self.base = model, api_key, base_url.rstrip("/")
        self.name = model

    def start(self, system, task, tools):
        self.tools = [{"type": "function", "function": {
            "name": t, "description": TOOL_SPECS[t][0], "parameters": json_schema(t)["input_schema"]}}
            for t in tools]
        self.messages = [{"role": "system", "content": system}, {"role": "user", "content": task}]

    def step(self, tool_results):
        for r in tool_results:
            self.messages.append({"role": "tool", "tool_call_id": r["id"], "content": r["content"]})
        body = {"model": self.model, "messages": self.messages}
        if self.tools:
            body["tools"] = self.tools
        headers = {"Authorization": f"Bearer {self.key}"} if self.key else {}
        data = _post(f"{self.base}/chat/completions", headers, body, self.key)
        choice = (data.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        self.messages.append(msg)
        calls = []
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function") or {}
            args = fn.get("arguments") or "{}"
            try:
                args = json.loads(args) if isinstance(args, str) else args
            except json.JSONDecodeError:
                args = {}
            calls.append({"id": tc.get("id") or f"call_{len(calls)}", "name": fn.get("name", ""), "args": args})
        usage = data.get("usage") or {}
        return Turn(text=msg.get("content") or "", calls=calls,
                    tokens_in=usage.get("prompt_tokens", 0), tokens_out=usage.get("completion_tokens", 0),
                    refusal=choice.get("finish_reason") == "content_filter")


def make_provider_model(cfg):
    """cfg = {"provider", "model", "api_key", "base_url", "allow_custom_url"}. Raises ProviderError on bad input."""
    pid = cfg.get("provider", "")
    spec = PROVIDERS.get(pid)
    if spec is None or pid == "sim":
        raise ProviderError(f"unknown provider '{pid}'")
    model = (cfg.get("model") or "").strip()
    if not model:
        raise ProviderError("choose a model name")
    key = (cfg.get("api_key") or "").strip()
    if spec.needs_key and not key:
        raise ProviderError(f"{spec.label} needs an API key")
    base = (cfg.get("base_url") or "").strip() or spec.base_url
    if not base.startswith(("http://", "https://")):
        raise ProviderError("the base URL must start with http:// or https://")
    if base.rstrip("/") != spec.base_url.rstrip("/") and not cfg.get("allow_custom_url"):
        raise ProviderError("custom base URLs are only allowed when the dashboard runs on this computer")
    cls = AnthropicHTTPModel if spec.kind == "anthropic" else OpenAICompatModel
    m = cls(model, key, base)
    m.name = f"{pid}/{model}"
    return m


# ---------------------------------------------------------------- live model lists
# Models that cannot chat with tools (speech, images, embeddings, batch-only, live audio...) are hidden.
NON_CHAT_WORDS = ("embed", "whisper", "tts", "dall-e", "moderation", "transcribe", "rerank", "imagen", "veo",
                  "batch", "realtime", "audio", "image", "search", "guard", "computer-use", "sora", "speech")
# In the simple list we also hide dated snapshots and preview/experimental builds.
SNAPSHOT_RE = re.compile(r"(-|@)(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$|preview|-exp|experimental|beta|alpha", re.I)


def _per_million(v):
    try:
        return round(float(v) * 1_000_000, 4) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _resolve(cfg):
    pid = cfg.get("provider", "")
    spec = PROVIDERS.get(pid)
    if spec is None or pid == "sim":
        raise ProviderError("Pick a provider first.")
    key = (cfg.get("api_key") or "").strip()
    if spec.needs_key and not key:
        raise ProviderError(f"{spec.label} needs your API key first. Paste it, then try again.")
    base = (cfg.get("base_url") or "").strip() or spec.base_url
    if not base.startswith(("http://", "https://")):
        raise ProviderError("The base URL must start with http:// or https://")
    if base.rstrip("/") != spec.base_url.rstrip("/") and not cfg.get("allow_custom_url"):
        raise ProviderError("Custom base URLs are only allowed when the dashboard runs on this computer.")
    return spec, key, base.rstrip("/")


def list_models(cfg):
    """Ask the provider which models this key can use right now. Returns {"models": [...], "hidden": n}."""
    spec, key, base = _resolve(cfg)
    if spec.kind == "anthropic":
        data = _call("GET", f"{base}/v1/models?limit=1000",
                     {"x-api-key": key, "anthropic-version": "2023-06-01"}, None, key)
    else:
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        data = _call("GET", f"{base}/models", headers, None, key)
    items, hidden = [], 0
    for it in data.get("data") or []:
        mid = str(it.get("id") or it.get("name") or "").strip()
        if mid.startswith("models/"):
            mid = mid[len("models/"):]
        if not mid:
            continue
        if any(w in mid.lower() for w in NON_CHAT_WORDS):
            hidden += 1
            continue
        pricing = it.get("pricing") or {}
        items.append({"id": mid, "name": it.get("display_name") or it.get("name") or mid,
                      "simple": not SNAPSHOT_RE.search(mid),
                      "tools": ("tools" in it["supported_parameters"]) if isinstance(it.get("supported_parameters"), list) else None,
                      "price_in": _per_million(pricing.get("prompt")),
                      "price_out": _per_million(pricing.get("completion")),
                      "context": it.get("context_length")})
    items.sort(key=lambda x: x["id"].lower())
    return {"models": items, "hidden": hidden, "provider": spec.label}


def check_model(cfg):
    """One tiny request asking the model to call a tool. Tells students whether the model can run the tests."""
    m = make_provider_model(cfg)
    m.start("You are a connection test. Follow the instruction exactly.",
            "Call the read_file tool with path notes.txt. Do not write any other text.", ["read_file"])
    turn = m.step([])
    if any(c["name"] == "read_file" for c in turn.calls):
        return {"ok": True, "message": "Works. This model can use tools, which the tests need.",
                "tokens": turn.tokens_in + turn.tokens_out}
    return {"ok": False, "tokens": turn.tokens_in + turn.tokens_out,
            "message": "It replied, but did not use the tool. The tests need a model that can use tools, so pick another one."}
