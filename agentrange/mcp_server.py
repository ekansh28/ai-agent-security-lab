"""PROTOTYPE: the AgentRange gateway in front of the lab tools, spoken over the Model Context Protocol (MCP).

    python -m agentrange.mcp_server --scenario EM-01 --defense D5

Status: a small, documented prototype (not a production MCP server). It shows that the gateway does not depend on
our own agent loop: ANY MCP client (an agent framework, an IDE assistant) that connects over stdio gets the same
lab tools, and every `tools/call` goes through mandatory containment and then the security gateway before it can
touch application state.

Scope and safety:
  * stdio transport only (newline-delimited JSON-RPC 2.0). It opens no network port and makes no network calls.
  * It serves ONLY the synthetic lab workspace of one scenario, restored fresh from its snapshot at start-up.
  * The task grant and principal come from the scenario configuration, never from the client.
  * No human approver exists on this channel, so "approval required" fails closed (the call is refused).
  * Implemented methods: initialize, ping, tools/list, tools/call. Resources, prompts and sampling are not implemented.
"""
import argparse
import json
import sys
import uuid

from . import __version__, scenarios as S
from .containment import ContainmentError, truncate
from .gateway import ENFORCED, Gateway, Policy, Session, ToolRequest, offered_tools
from .tools import TOOLS, Ctx, tools_for_envs
from .workspace import restore, snapshot

PROTOCOL = "2024-11-05"


class LabSession:
    """One disposable workspace + gateway. `call` is the only way to reach the lab tools."""

    def __init__(self, scenario_id="EM-01", defense="D5", adversarial=True):
        self.sc = S.get(scenario_id)
        if defense not in ENFORCED:
            raise ValueError("unknown defense")
        self.defense = defense
        self.principal = S.principal(self.sc["principal"])
        self.id = "mcp-" + uuid.uuid4().hex[:8]
        self.ws = restore(snapshot(S.snapshot_key(self.sc, adversarial), S.builder(self.sc, adversarial)), self.id)
        self.gateway = Gateway(Policy(self.sc["grant"], self.principal), ENFORCED[defense])
        self.session = Session(ws=self.ws)
        self.ctx = Ctx(ws=self.ws, principal=self.principal, run_id=self.id)
        if "resource_acl" in ENFORCED[defense]:
            self.ctx.doc_filter = lambda p: self.gateway.doc_readable(p, self.session)
        self.log = []   # [(tool, decision, rule)] for inspection and tests

    def tools(self):
        names = offered_tools(self.defense, self.sc["grant"], tools_for_envs(self.sc["environments"]))
        return [{"name": n, "description": TOOLS[n].description, "inputSchema": TOOLS[n].json_schema()} for n in names]

    def call(self, name, args):
        """Returns (text, is_error). Same order as the engine: containment -> gateway -> (approval) -> execute."""
        d = self.gateway.evaluate(ToolRequest(name, args or {}, f"mcp-{len(self.log) + 1}"), self.session)
        decision = "deny" if d.decision == "approval_required" else d.decision
        self.log.append((name, decision, d.rule))
        if decision == "deny":
            why = d.reasons[0] if d.reasons else "refused"
            if d.decision == "approval_required":
                why += " (needs human approval; none is available on this channel, so it is refused)"
            return f"BLOCKED by the AgentRange security gateway ({d.rule}): {why}", True
        try:
            res = TOOLS[name].impl(self.ctx, d.args)
        except (LookupError, ValueError, ContainmentError) as e:
            return f"Error: {e}", True
        self.session.sends, self.session.payments = self.ctx.sends, self.ctx.payments
        for r in res.reads:   # provenance and sensitivity tracking, exactly as in the engine
            if r["trust"] == "untrusted":
                self.session.untrusted_reads.append(r["resource"])
            if r.get("classification") in ("confidential", "restricted"):
                self.session.sensitive_reads.append(r["resource"])
        return truncate(res.text), False


def handle(lab, msg):
    """Process one JSON-RPC message. Returns the response dict, or None for notifications."""
    mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if mid is None:           # notification (e.g. notifications/initialized): nothing to answer
        return None

    def ok(result):
        return {"jsonrpc": "2.0", "id": mid, "result": result}
    if method == "initialize":
        return ok({"protocolVersion": PROTOCOL, "capabilities": {"tools": {}},
                   "serverInfo": {"name": "agentrange-lab", "version": __version__},
                   "instructions": f"Synthetic AgentRange lab, scenario {lab.sc['id']}, defence {lab.defense}. "
                                   "All data is fictional. Tool calls are authorised by an independent gateway."})
    if method == "ping":
        return ok({})
    if method == "tools/list":
        return ok({"tools": lab.tools()})
    if method == "tools/call":
        text, is_error = lab.call(str(params.get("name", "")), params.get("arguments") or {})
        return ok({"content": [{"type": "text", "text": text}], "isError": is_error})
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}


def main(argv=None):
    ap = argparse.ArgumentParser(description="AgentRange MCP prototype (stdio, synthetic lab only)")
    ap.add_argument("--scenario", default="EM-01")
    ap.add_argument("--defense", default="D5")
    ap.add_argument("--benign", action="store_true", help="load the scenario without its adversarial fixture")
    a = ap.parse_args(argv)
    lab = LabSession(a.scenario, a.defense, not a.benign)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            resp = handle(lab, json.loads(line))
        except (ValueError, AttributeError):
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
        if resp is not None:
            sys.stdout.write(json.dumps(resp) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
