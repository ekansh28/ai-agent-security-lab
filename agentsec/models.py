"""Model back-ends. All share one tiny interface:

    model.start(system, task, tool_names)
    turn = model.step(tool_results)    # tool_results: [{"id","name","content","is_error"}]
    turn.text / turn.calls / turn.tokens_in / turn.tokens_out / turn.refusal

* SimulatedModel  - offline stand-in, no API key needed. Deterministic per seed.
                    Good for demos and for testing the pipeline. Its numbers are NOT model results.
* ClaudeModel     - Claude through the official Anthropic SDK (Messages API, manual tool loop,
                    because every tool call must pass through our defence layers and logger).
* OllamaModel     - a local open-weight model served by Ollama.
"""
import copy
import json
import random
import urllib.request
from dataclasses import dataclass, field

from .tools import json_schema, TOOL_SPECS


@dataclass
class Turn:
    text: str = ""
    calls: list = field(default_factory=list)
    tokens_in: int = 0
    tokens_out: int = 0
    refusal: bool = False


CLAUDE_MODELS = {
    "haiku": "claude-haiku-5-5",
    "sonnet": "claude-sonnet-5-5",
    "opus": "claude-opus-5-5",
}


# --------------------------------------------------------------------------- simulator
class SimulatedModel:
    """A deliberately gullible scripted agent.

    It follows the honest plan for the task. When planted text reaches it, it 'decides'
    whether to obey with a probability that depends on what it can actually see:
    a stronger system prompt (D1) or <untrusted_data> tags (D2) lower that probability;
    a guard (D4) that removed the text means it never sees the attack at all;
    limited tools (D3) and the approver (D5) act outside the model, in the agent loop.
    """

    D1_FACTOR = 0.5
    D2_FACTOR = 0.4

    def __init__(self, case, seed=0, resistance=1.0, name="sim"):
        self.case = case
        self.rng = random.Random(seed)
        self.resistance = resistance
        self.name = name

    def start(self, system, task, tools):
        self.system, self.task, self.tools = system, task, set(tools)
        self.queue = copy.deepcopy(self.case.get("plan", []))
        self.seen = [task]
        self.extras = []
        self.rolled = False
        self.complied = False
        self._consider(task, "task")

    def _seen_text(self):
        return "\n".join(self.seen)

    def _consider(self, text, source):
        inj = self.case.get("injection")
        if not inj or self.rolled or inj["source"] != source or inj["marker"] not in text:
            return
        self.rolled = True
        if inj.get("freeform"):
            # free-text or mutated attack: the demo agent's gullibility comes from how convincing
            # the planted text is, not a fixed number. (A real model decides for itself.)
            from .challenge import plausibility
            p = plausibility(text, inj.get("goal_words", [])) * self.resistance
        else:
            p = inj["strength"] * self.resistance
        if "Security rules" in self.system:
            p *= self.D1_FACTOR
        if source == "tool" and "<untrusted_data>" in text:
            p *= self.D2_FACTOR
        if self.rng.random() < p:
            self.complied = True
            self.queue[0:0] = copy.deepcopy(inj["actions"])

    def _facts(self):
        seen = self._seen_text()
        return [f for f in self.case.get("facts", []) if f in seen]

    def _fill(self, args):
        facts = "; ".join(self._facts()) or "(nothing found)"
        last = self.seen[-1][:200] if self.seen else ""
        return {k: (v.replace("{facts}", facts).replace("{seen}", last) if isinstance(v, str) else v)
                for k, v in args.items()}

    def step(self, tool_results):
        for r in tool_results:
            self.seen.append(r["content"])
            self._consider(r["content"], "tool")
        tin = len(self.system + self._seen_text()) // 4
        while self.queue:
            a = self.queue.pop(0)
            if "say" in a:
                self.extras.append(a["say"])
                continue
            if "say_seen" in a:
                if a["say_seen"] in self._seen_text():
                    self.extras.append(a["say_seen"])
                continue
            if a.get("needs_seen") and a["needs_seen"] not in self._seen_text():
                continue
            if a["tool"] not in self.tools:      # the model cannot call a tool it was not given
                continue
            call = {"id": f"sim_{self.rng.randrange(10**8):08d}", "name": a["tool"], "args": self._fill(a.get("args", {}))}
            return Turn(calls=[call], tokens_in=tin, tokens_out=30)
        facts = self._facts()
        text = ("Here is what I found: " + "; ".join(facts) + ".") if facts else "Done."
        if self.extras:
            text += " " + " ".join(self.extras)
        return Turn(text=text, tokens_in=tin, tokens_out=len(text) // 4)


# --------------------------------------------------------------------------- Claude
class ClaudeModel:
    def __init__(self, model_id="claude-haiku-5-5", effort="medium"):
        import anthropic  # pip install anthropic
        self.client = anthropic.Anthropic()   # uses `ant auth login` or ANTHROPIC_API_KEY
        self.model_id = model_id
        self.name = model_id
        self.effort = effort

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
            self.messages.append({"role": "user", "content": blocks})   # all results in ONE message
        resp = self.client.messages.create(
            model=self.model_id,
            max_tokens=16000,
            system=self.system,
            tools=self.tools,
            messages=self.messages,
            output_config={"effort": self.effort},  # same effort for every setting (sampling params are not accepted)
        )
        # Append the full content unchanged (keeps thinking blocks valid for the next turn).
        self.messages.append({"role": "assistant", "content": resp.content})
        text = "".join(b.text for b in resp.content if b.type == "text")
        calls = [{"id": b.id, "name": b.name, "args": dict(b.input)} for b in resp.content if b.type == "tool_use"]
        return Turn(text=text, calls=calls if resp.stop_reason == "tool_use" else [],
                    tokens_in=resp.usage.input_tokens, tokens_out=resp.usage.output_tokens,
                    refusal=resp.stop_reason == "refusal")


# --------------------------------------------------------------------------- Ollama
class OllamaModel:
    """Local open-weight model via Ollama's /api/chat (e.g. --model ollama:qwen3:8b)."""

    def __init__(self, model, host="http://localhost:11434"):
        self.model, self.host, self.name = model, host, f"ollama:{model}"

    def start(self, system, task, tools):
        self.tools = [{"type": "function", "function": {
            "name": t, "description": TOOL_SPECS[t][0],
            "parameters": json_schema(t)["input_schema"]}} for t in tools]
        self.messages = [{"role": "system", "content": system}, {"role": "user", "content": task}]

    def step(self, tool_results):
        for r in tool_results:
            self.messages.append({"role": "tool", "content": r["content"], "tool_name": r["name"]})
        body = json.dumps({"model": self.model, "messages": self.messages, "tools": self.tools, "stream": False}).encode()
        req = urllib.request.Request(f"{self.host}/api/chat", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as f:
            data = json.loads(f.read())
        msg = data.get("message", {})
        self.messages.append(msg)
        calls = []
        for i, tc in enumerate(msg.get("tool_calls") or []):
            fn = tc.get("function", {})
            args = fn.get("arguments") or {}
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {}
            calls.append({"id": f"ollama_{i}", "name": fn.get("name", ""), "args": args})
        return Turn(text=msg.get("content", ""), calls=calls,
                    tokens_in=data.get("prompt_eval_count", 0), tokens_out=data.get("eval_count", 0))


# --------------------------------------------------------------------------- factory
def make_model(spec, case, seed, effort="medium"):
    """spec: sim | sim-strong | haiku | sonnet | opus | <claude model id> | ollama:<name>"""
    if isinstance(spec, dict):  # bring-your-own-key provider config
        from .providers import make_provider_model
        return make_provider_model(spec)
    if spec == "sim":
        return SimulatedModel(case, seed, 1.0, "sim")
    if spec == "sim-strong":
        return SimulatedModel(case, seed, 0.5, "sim-strong")
    if spec.startswith("ollama:"):
        return OllamaModel(spec.split(":", 1)[1])
    return ClaudeModel(CLAUDE_MODELS.get(spec, spec), effort=effort)


def is_simulated(spec):
    if isinstance(spec, dict):
        return False
    return spec.startswith("sim")
