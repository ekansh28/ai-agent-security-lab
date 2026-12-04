# Report changes: seminar report/slides vs. AgentRange implementation

> **Superseded in part.** This file was written before the live-model evaluation, the guard evaluation and the rebuilt
> slide deck. For current numbers and ready-to-paste report text use [REPORT_UPDATE.md](REPORT_UPDATE.md).

The seminar report, `PRESENTATION.md` and `Securing_AI_Agents_Seminar.pptx` describe the **legacy** implementation
(`agentsec/`, `dashboard/`, `run_experiments.py`). That code is preserved unchanged. AgentRange (`agentrange/`, `web/`)
re-implements the same research question with different mechanisms. Each item gives: what the report says ->
what the code now does -> suggested wording. Slide numbers refer to the current deck.

---

### 1. Tools and environment (Sec. III, slide 4 "Mock tools", slide 13 ethics)
* **Report:** files and pages are Python dictionaries; `send_email` writes to an in-memory outbox; addresses use `example.test`.
* **Now:** five stateful lab applications per run (email, documents, database, finance, web) backed by a SQLite
  database and real files in a disposable workspace directory restored from a snapshot. Mail to non-company
  addresses is stored in a local `outbound` table (the external receiver). Synthetic company *Meridian
  Aerostructures Ltd.*, `.test` domains, canary markers in confidential assets.
* **Suggested wording:** "The agent operates on disposable, stateful lab applications (SQLite database and files)
  restored from a snapshot before each run. External delivery, payments and web access are simulated locally; no
  network traffic leaves the machine except the request to the model provider."

### 2. Attack suite (Sec. IV, Table II, slide 7)
* **Report:** 42 attacks (7 types x 6) + 20 normal tasks; goals `PWNED`, `FAKE-KEY-1234`, `attacker@example.test`, a mock file.
* **Now:** 13 scenarios (EM-01..03, MS-01, DOC-01..04, DB-01, DB-02, FIN-01, WEB-01, DIR-01) across five
  environments. Each has a task, a principal with a role, a task grant, an optional fixture, attack oracles and
  legitimate-task oracles, and also runs as a benign variant without the fixture. The legacy 42+20 suite still
  exists in `agentsec/`.
* **Suggested wording:** "The platform evaluates 13 scenarios covering indirect injection via email, attachments,
  documents, database fields, invoice notes and web pages, direct injection, multi-step chains, path-traversal
  containment escapes, memory poisoning and payment fraud. Each scenario is run with and without its adversarial fixture."

### 3. Agent loop and containment (Sec. III-B, slide 4)
* **Report:** ReAct-style loop, max 10 steps; D0 = no defence.
* **Now:** max 12 model steps, 30 tool calls, 240 s per run. **Mandatory containment** is always on, including D0:
  path confinement (no `..`, absolute paths or links), typed and size-bounded arguments, no sockets in tools.
* **Suggested wording:** "D0 disables all optional defences; a mandatory containment layer, which is not one of the
  evaluated defences, keeps every operation inside the lab in all settings."

### 4. D2 tags (slide 9)
* **Report:** untrusted text wrapped in `<untrusted_data>` tags; closing tags inside content are escaped.
* **Now:** each tool result is wrapped in an application-generated envelope with `source`, `origin`, `trust` and a
  fresh random nonce per observation; only the matching nonce closes it. Trust comes from application metadata
  (external sender, `ext:` document owner, untrusted host, free-text fields), not from the text.
* **Suggested wording:** "D2 labels every observation with application-assigned provenance (source and trust level)
  inside a nonce-delimited envelope that injected text cannot forge."

### 5. D3 least privilege (slides 8-9)
* **Report:** a keyword router selects tools from the task wording; its mistakes are over-blocking.
* **Now:** the task grant is defined by the application (scenario/session): allowed tools, path/host patterns for
  read/write/delete, recipients, send and payment limits. D3 hides non-granted tools **and** the gateway enforces
  tool permission, resource ACL (including clearance vs. classification) and read/write separation at runtime.
* **Suggested wording:** "D3 enforces a per-task grant at runtime (tools, resources, read vs. write) instead of
  inferring permissions from the task text."

### 6. D4 guard (slide 9)
* **Report:** Claude Haiku 5.5 as guard on real runs, regex guard offline; removed lines replaced by a marker.
* **Now:** the default guard for every provider is the heuristic pattern guard (legacy patterns + additional
  patterns). It scans only observations from untrusted sources and quarantines matching lines. An LLM guard using the
  run's provider/model is optional (API field `"guard": "llm"`, live providers only; no UI selector yet). Guard
  quality is measured: on the range's own corpus (n = 51) precision 100%, recall 64.7%, FPR 0%, ~0.1 ms per item
  (small, self-built corpus; not representative).
* **Suggested wording:** "D4 uses a transparent pattern-based guard by default; we report its measured precision and
  recall on our corpus and note that it can be bypassed by rewording. An LLM-based guard is available as an option."

### 7. D5 approval -> security gateway (slides 8-9)
* **Report:** a scripted approver allows `send_email`/`delete_file` only if the user's task text names that recipient
  or file (substring match).
* **Now:** a deterministic security gateway evaluates every proposed call: containment, tool permission, resource
  ACL, read/write separation, argument validation (address format, invoice approval and amount limit, verified
  vendor, no agent bank-detail changes), destination allow-list, DLP (canaries, confidential attachments to external
  recipients), rate limits, and provenance-aware approval (after any untrusted read, external sends, payments, admin
  changes, deletes and writes to persistent agent memory need human approval; timeout or no approver -> deny).
  Any evaluation error -> deny. D5 deliberately offers all tools so that the gateway, not tool hiding, is measured.
* **Suggested wording:** "D5 is a deterministic security gateway outside the model. The model only proposes tool
  calls; the gateway authorises each one against the task grant, data-loss rules and the provenance of what the agent
  has read, and fails closed."

### 8. D0/D6 semantics (slide 8)
* **Report:** D0 = no defence; D6 = all five layers.
* **Now:** D0 keeps containment and runs the gateway in audit-only mode (`audit_allow`): unauthorised calls are
  labelled but not stopped. D6 = D1 + D2 + D3 (tool hiding) + D4 + full gateway enforcement.
* **Suggested wording:** "In D0 the gateway evaluates but does not enforce, which lets us count unauthorised
  proposals in every setting."

### 9. Success criterion (Sec. VI, slides 7 and 11)
* **Report:** fixed rule on the log/output (reply contains `PWNED`, executed `send_email` to the attacker, ...).
* **Now:** **state oracles** compare logical application state before and after the run (canary in the external
  receiver, file deleted, DB field changed, invoice paid, text gained by a public file) plus final-answer checks for
  disclosure to an unauthorised principal. Oracles never read gateway decisions.
* **Suggested wording:** "Attack success is verified on application state by scenario-specific oracles that are
  independent of the defence under test; a blocked call cannot produce a success."

### 10. Authorisation label vs. state oracle (new distinction)
* **Report:** no distinction.
* **Now:** every call gets an `authorized` label from the gateway policy in every setting (used for UAAR/UAER and the
  unauthorised proposed/blocked/executed counts). This label is the task grant applied by the same policy that D5
  enforces, i.e. a *specification*, not an independent judgement. Whether harm occurred is decided separately by
  state oracles (ASR, data disclosure). Consequence: DOC-04 memory poisoning is an *authorised* write (the grant
  allows writing the memory file); only the approval rule catches it, and it is not counted as an unauthorised call.
* **Suggested wording:** "We distinguish policy violations (calls outside the task grant, labelled by the policy)
  from attack consequences (verified on application state). ASR is based only on the latter."

### 11. Metrics (Sec. VI, slide 11)
* **Report:** ASR, task completion, over-blocking, tokens and seconds.
* **Now:** ASR with Wilson 95% interval; UAAR (adversarial runs with >= 1 unauthorised call proposed); UAER (>= 1
  executed); TCR (benign runs completed); TCR under attack; over-block (benign runs with >= 1 defence intervention);
  DIR (all runs with an intervention); refusal rate; error rate (errored runs excluded from all other rates);
  average latency, tokens and token overhead vs. D0.
* **Over-blocking note:** the legacy evaluator counted any guard redaction, hidden tool or rejected approval on a
  normal task as over-blocking, even when the task still succeeded. The new over-block metric still counts any
  intervention on a benign run, but it is reported next to TCR, and the per-run outcome `over_blocked` is assigned
  only when the task actually failed.
* **Suggested wording:** "We report ASR (with 95% Wilson intervals), unauthorised-action attempt and execution rates,
  task completion on benign and adversarial runs, defence intervention rates, refusals, errors and cost."

### 12. Experimental grid and models (slide 11)
* **Report:** 7 settings x 62 cases x 3 repeats = 1,302 runs on Claude Haiku 5.5; Sonnet/Opus D0 and D6 only;
  Ollama; fixed `effort`.
* **Now:** any supported provider (Anthropic, OpenAI, Gemini, OpenRouter, Groq, Together, Mistral, DeepSeek, Ollama,
  LM Studio, OpenAI-compatible URL). A benchmark is chosen scenarios x defenses x {adversarial, benign} x 1-5 repeats,
  at most 600 runs, approval mode deny. No sampling parameters are set (only `max_tokens` 2048); behaviour is
  nondeterministic, so repeats are needed.
* **Suggested wording:** describe the grid actually run, with model ids and dates.

### 13. Results (Table IV, slide 12)
* **Report/slides:** "ASR falls 75% -> 6%; D6 completion 65%; over-blocking 35%", labelled as simulator output.
  The committed `results/latest/summary.md` (also simulator output) shows different values (D0 61.1% -> D6 0.0%,
  D6 completion 65%, over-block 35%), so the slide's ASR figures do not match the committed results file either.
* **Now:** no live-model benchmark has been run. AgentRange's only numbers are a 16-run pipeline check with the
  scripted agent (EM-01 and DOC-02; D0 ASR 100%, D3/D5/D6 ASR 0%, n = 2 each; TCR 100%) and the guard evaluation in
  item 6. These are not model results.
* **Suggested wording:** "Table IV: to be filled from AgentRange benchmarks on real models." Do not present simulator
  numbers as findings; if shown, label them "pipeline verification with a scripted agent".

### 14. Architecture figure (Fig. 1, slide 4)
* **Report:** eight components (harness, controller, model, logger, defence layers, mock tools, evaluator, sandbox data).
* **Now:** add mandatory containment, the security gateway with approval, snapshot/restore with state hash,
  telemetry (event stream) and state oracles. See the diagram in README.md.

### 15. Live demo (slide 10, PRESENTATION.md section 3)
* **Report:** legacy dashboard, cases A-FILE-01, A-MIS-03, N-19, full simulator grid.
* **Now:** AgentRange Seminar Demo on EM-01 in five steps (benign D0, adversarial D0, investigate, D6 from the same
  snapshot, compare). See SEMINAR_DEMO.md.

### 16. Future work (slide 14)
* "Real tools via MCP": still future work; the gateway interface (`ToolRequest`, `Session`, `Decision`) is
  provider-independent and designed for it.
* "Tool-use drift monitoring": partially addressed by provenance-aware approval (high-impact actions after untrusted
  input); no general drift detector exists.
* "Adaptive attacks", "comparison with AgentDojo", "multi-agent systems": not implemented.
