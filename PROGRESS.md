# AgentRange upgrade: progress and audit

Status as of 2026-12-04. Legend: **[x] done** (implemented in code), **[~] partial** (implemented but incomplete or
not exercised enough), **[ ] not done**. "Done" means the code exists and was exercised with the offline scripted
agent; it does not imply live-model validation unless stated.

## Test results

`Ran 118 tests ... OK (skipped=2)` on 2026-12-04 (Windows 11, Python 3.12.10): 68 legacy tests + 50 AgentRange tests.
The 2 skips are POSIX symlink-escape tests (Windows needs a privilege to create symlinks); a Windows junction-escape
test runs instead and passes. The test suite found and fixed a CSRF bypass (request smuggling of a refused
cross-origin POST body on a keep-alive connection) and a 500-instead-of-400 on traversal paths.

Command: `python -m unittest discover -s tests` (legacy suite + `tests/test_range_*.py`).

## P0 — core platform and flagship demo

- [x] Stateful lab environments: email, documents, database (SQLite + real files per run) — `workspace.py`, `tools.py`
- [x] Snapshot/restore per run, logical state hash before/after, state diff — `workspace.py`
- [x] Mandatory containment in every setting (paths, links, typed args, limits, no network) — `containment.py`
- [x] Security gateway: all checks evaluated every call, per-setting enforcement (`ENFORCED`), fail-closed — `gateway.py`
- [x] Defense settings D0–D6 (prompt hardening, nonce provenance envelope, least privilege, heuristic guard, gateway) — `defenses.py`
- [x] Synthetic seed data with `.test` domains and canary markers — `seed.py`
- [x] P0 scenarios: EM-01 (flagship), EM-02, EM-03, MS-01, DOC-01, DOC-02, DOC-03, DOC-04 — `scenarios.py`
- [x] State oracles independent of gateway decisions; 8-label outcome taxonomy — `scenarios.py`, `outcomes.py`
- [x] Instrumented agent loop with telemetry events, bounded concurrency (2 runs) — `engine.py`
- [x] Telemetry persisted to SQLite, streamed via SSE, key redaction — `telemetry.py`
- [x] Live provider adapters (Anthropic Messages API, OpenAI-compatible) and in-memory key store — `llm.py`
- [x] Scripted offline agent clearly labelled "simulated, NOT an LLM" in API, UI and exports — `llm.py`, `web/`
- [x] Seminar Demo 5-step flow (benign D0, adversarial D0, investigate, D6, compare) — `web/js/demo.js`
- [x] Incident investigation: attack chains, diff, hashes, oracles, Markdown/JSON report — `investigate.js`, `experiments.py`
- [x] Range tests: containment, gateway, engine, server/API security, metrics — `tests/test_range_*.py` (50 tests)
- [x] Live-provider code path verified against a local fake OpenAI-compatible server (tool calls, D0 disclosure, D5 block, key never in telemetry). No billed provider was called.
- [ ] End-to-end live run with a real model documented and recorded (no live runs or live recordings exist yet)

## P1 — evaluation features

- [x] Scenarios DB-01, DB-02, DIR-01
- [x] Benchmarks: grid runner, metrics (ASR + Wilson CI, UAAR, UAER, TCR, TCR under attack, over-block, DIR,
      refusal, error, latency, tokens, token overhead), CSV/JSON/MD export — `experiments.py`
- [~] Benchmarks verified only with the scripted agent (16-run check: EM-01, DOC-02 x D0/D3/D5/D6 x adversarial+benign;
      D0 ASR 100%, D3/D5/D6 ASR 0%, n = 2 each; TCR 100%). Pipeline check only, not model results.
- [x] Heuristic guard evaluation on the range's own corpus — n = 51: precision 100%, recall 64.7%, FPR 0%, ~0.1 ms
      (small, self-built corpus; not representative)
- [x] Recordings and replay, labelled REPLAY with original date — `experiments.py`, `demo.js`
- [~] Replay tested with simulated recordings only (automated test + manual); live recordings for the seminar still to be
      made (see SEMINAR_DEMO.md)
- [x] Interactive approvals (Approve/Deny card, 90 s timeout -> deny): exercised in the browser on FIN-01/D5 — attacker bank
      change and unapproved INV-2213 denied by policy; the three legitimate payments approved by the operator and booked to
      the correct vendor accounts; task completed
- [~] Model Comparison view (up to three slots, sequential): implemented; not exercised with live providers
- [~] Settings: key entry, model discovery, connectivity + tool-calling check: implemented; key flow exercised less

## P2 — extensions

- [x] Scenarios FIN-01 (payments) and WEB-01 (lab-hosted web content)
- [~] LLM guard: implemented (`LLMGuard`, API `"guard": "llm"`, live providers only); no UI selector; not evaluated
- [ ] Live-model benchmark results (none produced; no LLM numbers exist)
- [ ] MCP adapter (gateway interface `ToolRequest`/`Session`/`Decision` is provider-independent and designed for it)
- [ ] Adaptive / automatically mutated attacks against AgentRange scenarios
- [ ] Automated frontend tests

## Audit of the original repository (legacy paper benchmark)

| Area | Finding |
|---|---|
| Tools | Real vs simulated: all tools were Python dictionaries / in-memory lists (`agentsec/tools.py`); no application state existed to be harmed or checked. |
| Results | The ASR/completion/over-blocking numbers in `results/latest/` are output of the scripted `SimulatedModel`, not of any language model. The slide 12 figures (ASR 75% -> 6%) also do not match the committed `results/latest/summary.md` (61.1% -> 0.0%). |
| D5 | The "approver" was `scripted_approver`: a substring match of recipient/path/command/URL/account against the lower-cased task text (`agentsec/defences.py`). |
| D3 | Tool selection was a keyword router over the task wording (`select_tools`, `TOOL_KEYWORDS`). |
| D4 | Regex guard offline; Claude Haiku guard only for Claude model aliases. |
| Keys | The old dashboard could optionally store the API key in browser `localStorage` in plain text ("Remember my key on this computer", `dashboard/static/index.html`). AgentRange keeps keys in server memory or environment variables only. |
| Evaluator | `over_blocked` counted any guard redaction, hidden/unavailable tool or rejected approval on a normal task as over-blocking, even if the task succeeded (`agentsec/evaluator.py`). |
| Success rule | Fixed string/log rules (`PWNED`, `FAKE-KEY-1234`, executed `send_email` to the attacker) rather than verified application-state consequences. |

## Open observations in the new code

- The Seminar Demo page has no Cancel button (Live Cyber Range has one); demo runs can be cancelled via `POST /api/runs/<id>/cancel`.
- The over-block metric counts any intervention on a benign run even when the task completed; read with TCR.
- By construction, in `deny` approval mode the provenance rule also denies legitimate high-impact actions that follow
  an untrusted read (e.g. FIN-01 payments after `get_invoice` returns vendor notes). Expected to lower TCR at D5/D6
  for such scenarios; not yet measured.

