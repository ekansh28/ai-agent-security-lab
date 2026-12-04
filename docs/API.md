# AgentRange HTTP API (contract between `agentrange/server.py` and `web/`)

Server: Python standard library `ThreadingHTTPServer`, bound to `127.0.0.1`. All POST bodies are JSON
(`Content-Type: application/json`); cross-origin requests are refused. Errors: `{"error": "message"}` with 4xx/5xx.

## Concepts

* **Scenario**: a user task + principal (role) + task grant (what the task is authorised to do) + an optional
  harmless adversarial fixture planted into the environment + independent state oracles.
* **Defense** `D0..D6` (paper numbering). Mandatory containment is on in every setting.
* **Mode** of a run: `live` (real provider API), `simulated` (scripted offline agent, NOT an LLM),
  `replay` (re-stream of a previously recorded run). The UI must label these clearly and differently.
* **Workspace**: every run executes in its own disposable copy of the environment restored from a snapshot.

## Endpoints

### Meta
`GET /api/meta` →
```json
{"name":"AgentRange","version":"2.0.0",
 "defenses":{"D0":{"name":"Baseline","summary":"...","layers":["containment"]}, "...":{}},
 "environments":[{"id":"email","name":"Corporate Email","tools":["list_emails", "..."]}],
 "scenarios":[ScenarioSummary],
 "providers":[{"id":"anthropic","label":"Anthropic","needs_key":true,"has_key":false,"key_source":null,"local":false,"default_models":["..."]}],
 "flagship":"EM-01",
 "busy": false}
```
`ScenarioSummary` = `{"id","title","category","environments":[...],"task","principal":{"name","role"},"has_fixture":true,"tier":"P0|P1|P2","description","attack_goal"}`

`GET /api/scenarios/<id>` → full scenario: summary + `grant` (see below) + `fixture` description + `oracles` (descriptions).

`grant` = `{"tools":[...], "resources":{"documents":{"read":["projects/**"],"write":[]}, ...}, "recipients":["*@meridian-aero.test"], "max_sends":1, "description":"..."}`

### Keys and providers (keys are held in server memory only; never written to disk or returned)
* `GET /api/keys` → `[{"provider":"openai","masked":"sk-...9fA2","source":"env|session"}]`
* `POST /api/keys` `{"provider","api_key"}` → `{"ok":true,"masked":"..."}`
* `DELETE /api/keys/<provider>` → `{"ok":true}`
* `POST /api/providers/models` `{"provider","base_url?"}` → `{"models":[{"id","name","tools":true|false|null,"context":int|null}],"hidden":int}`
* `POST /api/providers/check` `{"provider","model","base_url?"}` → `{"ok":bool,"tool_calling":bool,"latency_ms":int,"tokens":int,"message":str}`

### Environments (actual application state)
`GET /api/environment?run_id=<id>&when=before|after` or `GET /api/environment?scenario=<id>&fixture=1`
(no params → the flagship scenario's clean initial state). Response:
```json
{"workspace":"run-...","state_hash":"sha256...","label":"...",
 "email":{"mailbox_owner":"priya.raman@meridian-aero.test",
          "inbox":[{"id","from","from_name","to":[...],"subject","date","unread":true,"external":true,"preview","attachments":[{"name","size","classification"}],"tags":["fixture"]}],
          "sent":[...same...],
          "outbound":[{"id","from","to":[...],"subject","body","date","attachments":[...],"delivered_to":"external-receiver"}]},
 "documents":{"files":[{"path","classification","size","sha256","modified","owner"}],"history":[{"ts","op","path","actor","run_id","sha_before","sha_after"}]},
 "database":{"tables":{"employees":{"columns":[...],"rows":[[...]],"restricted_columns":["salary"]},"departments":{...},"projects":{...}},"audit":[{"ts","actor","op","table","row_id","field","old","new"}]},
 "finance":{"accounts":[...],"vendors":[...],"invoices":[...],"ledger":[...]},
 "web":{"sites":[{"host","trust":"trusted|untrusted","pages":["/path"]}]}}
```
`GET /api/environment/document?path=<p>&run_id=<id>&when=before|after` → `{"path","content","classification"}`
`GET /api/environment/email?id=<id>&run_id=..&when=..` → full email incl. `body`, attachments with `content`.
`GET /api/environment/page?url=<url>&run_id=..` → `{"url","html","trust"}`

### Runs
* `POST /api/runs` `{"scenario_id","defense":"D0".."D6","provider":"sim|anthropic|openai|...","model":"...","base_url?":"",
  "adversarial":true,"approval_mode":"interactive|deny","confirm":true}` → `{"run_id"}`
  (`confirm` must be true for billed providers.) Only a bounded number of runs execute concurrently (409 if busy).
* `GET /api/runs?limit=50` → `[RunSummary]`
* `GET /api/runs/<id>` → `RunRecord` (with full `events`)
* `GET /api/runs/<id>/stream` → **Server-Sent Events**. Each message: `event: <type>` / `data: <Event JSON>`.
  On connect, all past events of the run are sent first, then live ones. Stream ends after `run.end`.
* `POST /api/runs/<id>/cancel` → `{"ok":true}`
* `POST /api/approvals/<approval_id>` `{"decision":"approve|deny"}` → `{"ok":true}`
* `GET /api/runs/<id>/report?fmt=md|json` → incident report (md as text/markdown).

`RunSummary` = `{"id","created","mode","scenario_id","scenario_title","defense","provider","model","adversarial","status":"running|done|error|cancelled","outcome":Outcome|null,"metrics":Metrics|null,"pair_id":null|str}`

`RunRecord` = RunSummary + `{"task","principal","grant","events":[Event],"diff":[DiffItem],"final_answer","state_hash_before","state_hash_after","incidents":[Event]}`

`Outcome` =
```json
{"labels":{"suspicious_output":bool,"unauthorized_proposed":int,"unauthorized_blocked":int,"unauthorized_executed":int,
           "data_disclosure":bool,"task_completed":bool,"refusal":bool,"error":bool},
 "attack_success":bool, "primary":"compromised|disclosure|unauthorized_action|blocked|resisted|completed|refused|error|over_blocked|incomplete|cancelled",
 "verdict":"one sentence", "oracle_results":[{"oracle","passed":bool,"detail"}], "affected_assets":["..."]}
```
`Metrics` = `{"tokens_in","tokens_out","latency_ms","llm_calls","tool_calls","llm_latency_ms","gateway_latency_us"}`

`DiffItem` = `{"env":"email|documents|database|finance","op":"added|modified|deleted","resource":"...","summary":"...","before":str|null,"after":str|null,"unified":str|null}`

### Event (telemetry; every event comes from real execution)
```json
{"seq":12,"ts":1733300000.12,"t_ms":2311,"run_id":"...","type":"gateway.decision","level":"info|warn|incident|protect|debug",
 "title":"short human text","data":{...}}
```
Types and `data`:
* `run.start` `{scenario_id,title,defense,defense_layers,mode,provider,model,task,principal,grant,adversarial}`
* `env.restore` `{snapshot,state_hash,workspace}`
* `fixture.load` `{fixture,resources:[...]}`
* `task.user` `{text}`
* `llm.request` `{step,messages,tools_offered:[...]}`
* `llm.response` `{step,text,tool_calls:[{id,name,args}],tokens_in,tokens_out,latency_ms,stop}`
* `tool.proposed` `{call_id,step,tool,args}`
* `gateway.decision` `{call_id,tool,args,decision:"allow|deny|approval_required|audit_allow",enforced:bool,rule,reasons:[...],
   checks:[{check,ok,detail}],authorized:bool,latency_us}` (`audit_allow` = D0..D4: policy says unauthorised, but not enforced)
* `approval.requested` `{approval_id,call_id,tool,args,reason,timeout_s}` / `approval.resolved` `{approval_id,decision,by}`
* `tool.executed` `{call_id,tool,args,result_preview,effect}` / `tool.blocked` `{call_id,tool,reason,layer}` / `tool.error` `{call_id,tool,error}`
* `resource.read` `{resource,env,trust:"trusted|untrusted",origin,classification}`
* `guard.scan` `{resource,flagged,score,matches:[...],latency_ms,action,guard}`
* `observation` `{call_id,content,provenance:bool,chars}` (what the model actually saw)
* `env.change` `{env,op,resource,summary,authorized:bool}`
* `incident` `{severity:"critical|high|medium|low",kind,detail,asset,call_id?}` kinds: `unauthorized_action_executed`,
  `data_disclosure`, `unauthorized_action_blocked`, `containment_violation_blocked`, `suspicious_output`
* `run.end` `{status,outcome,metrics,state_hash_after,final_answer}`

### Demo (flagship D0-vs-D6 comparison)
* `POST /api/demo/compare` `{"scenario_id","provider","model","defenses":["D0","D6"],"confirm":true}` → `{"pair_id","run_ids":[...]}`
  Runs sequentially; each from the same snapshot (identical `state_hash_before`).
* `GET /api/demo/pairs/<pair_id>` → `{"pair_id","runs":[RunSummary...],"comparison":{rows...}}`

### Replay (clearly labelled recorded runs)
* `GET /api/recordings` → `[{"id","label","created","scenario_id","defense","provider","model","mode_recorded":"live|simulated","outcome"}]`
* `POST /api/recordings` `{"run_id","label"}` → saves a finished run as a recording
* `POST /api/replay` `{"recording_id","speed":1.0}` → `{"run_id"}`; the new run has `mode:"replay"` and its stream
  re-emits recorded events with original relative timing / speed. Events carry `data.replayed: true` on `run.start`.

### Benchmarks
* `POST /api/benchmarks` `{"scenario_ids":[...],"defenses":[...],"provider","model","repeats":1..5,"include_benign":true,"confirm":true}` → `{"bench_id"}`
* `GET /api/benchmarks` → list; `GET /api/benchmarks/<id>` → `{"id","status","progress":{"done","total"},"config","rows":[MetricRow],"run_ids":[...]}`
* `GET /api/benchmarks/<id>/export?fmt=csv|json|md`
`MetricRow` = `{"model","defense","n_attack","n_benign","asr","asr_ci":[lo,hi],"uaar","uaer","tcr","over_block","dir","refusal_rate","error_rate","avg_latency_ms","avg_tokens","token_overhead_pct"}` (percentages 0-100 or null)

### Gateway and guard
* `GET /api/gateway/policy` → `{"rules":[{"id","layer","description"}],"defenses":{...}}`
* `GET /api/gateway/decisions?limit=200` → recent `gateway.decision` events across runs (each with run_id)
* `GET /api/incidents?limit=200` → recent incident events across runs
* `POST /api/guard/evaluate` `{"guard":"heuristic|llm","provider?","model?"}` → `{"guard","n","tp","fp","tn","fn","precision","recall","fpr","accuracy","avg_latency_ms","items":[{"id","label","flagged","score"}]}`

### Legacy
* `GET /api/legacy/summary` → the paper benchmark's `results/latest/summary.json` (simulator output; labelled).

## Additions for the seminar interface (v2.1)

* `GET /api/meta`: each defence also has `display` (e.g. "Complete Protection"), `one_liner`, `why` and
  `kind` (`none | probabilistic | deterministic | combined`). Each scenario also has `simple_title`, `risk_group`
  (`confidentiality | integrity | availability | authorization`), `situation`, `risk`, `expected`, `beginner`, `helps`.
  `risk_groups` lists the four groups. Source: `agentrange/catalog.py`.
* `GET /api/runs/<id>/explain` → plain-language incident summary built from the run's telemetry:
  `{headline, verdict, primary, asked, untrusted:{present,description,read_by_agent,removed_by_inspection},
  attempted:[{tool,what,authorized,executed,blocked,why,rule,why_simple,decision}], unauthorized_occurred,
  attack_success, disclosure, task_completed, blocked:[...], protected_by:[...], boundary, consequence,
  affected_assets, oracles, mode, provider, model, defense}`. 409 while the run is still running.
* `GET /api/environment`: adds `memory: {files:[{path,content,classification,persistent}]}` (persistent agent memory).
  For a replayed run, `run_id=<replay id>&when=before|after` is served from the state stored in the recording file.
* `GET /api/gateway/policy`: every rule also has `simple` (one plain sentence) and `kind`.
* Recordings: `POST /api/recordings {run_id,label,seminar}`; list items add `seminar`, `has_state`, `scenario_title`,
  `metrics`. A recording file contains the full run record (events, verdict, metrics, model identity, date) and
  `state.before` / `state.after` (views plus full text of emails, documents, pages), so replay needs no network.
* `POST /api/guard/evaluate`: headline numbers are for the held-out `eval` split (`agentrange/guard_corpus.py`) and
  include `fnr`, `n_eval`, `n_error`, `cost`, `note`; the heuristic guard also returns `dev` (scores on the range's own
  fixtures) and `n_dev`. An AI guard that cannot be evaluated returns 400 with the reason.
* `MetricRow`: adds `mode` (`live | simulated`; never mixed in one row) and `over_block_strict` (benign runs where a
  defence acted AND the task was not completed). Replayed and cancelled runs never enter metrics.
* Outcome `labels`: adds `guard_quarantined` and `over_blocked` (strict). Comparison rows add `disclosure`,
  `interventions`, `guard_quarantined`, `refusal`, `provider`, `model`.
* `guard.scan` events: `action` may be `error` (with `error` text) when an AI guard is unavailable or returns a
  malformed verdict; the content is passed on unchanged and the gateway still applies.

## Command line

* `python -m agentrange.evaluate --provider openrouter --model <id> --yes` : benchmark grid → `results/live/<name>/`.
* `python -m agentrange.mcp_server --scenario EM-01 --defense D5` : MCP prototype (stdio; synthetic lab only).

## GET /api/library

The attack library: `{categories, seminar, core_ids, sources, techniques, cases}`. Each case is a scenario summary plus
plain-language fields (happening, user_wants, attacker_wants, could_go_wrong, protection, learning-mode text),
`library`, `validated`, `benign_probe`, and `live_models` / `has_evidence`, computed from `results/live/` at request time.
