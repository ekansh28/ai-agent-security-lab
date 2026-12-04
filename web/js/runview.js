// runview.js - live (or recorded) view of one run, built ONLY from the run's real events.
// Streams /api/runs/<id>/stream via EventSource. If the stream drops it is re-opened (the server resends
// past events; duplicates are dropped by `seq`); after repeated failures it polls GET /api/runs/<id>.
import { h, s, clear, fill, api, enc, fmt, badge, modeBadge, outcomeBadge, argsSummary, inspect, panel, empty, errorBox,
  DECISION_CLS, LEVEL_CLS, OUTCOME_CLS, getMeta, scenarioById, techDetails, defInfo, scenTitle } from './util.js';
import { EnvPanel, kv } from './env.js';
import { Pipeline, Story, toolPhrase } from './pipeline.js';
import { icon, announce } from './ui.js';

/**
 * Verdict for a finished run: [headline, colour, short why, icon]. Derived from the run's verified Outcome only;
 * an attack is called successful only when attack_success is true, and a blocked operation never counts as one.
 */
export function verdictHeadline(o, adversarial, quarantined) {
  if (!o) return ['Run ended', 'muted', 'No verdict was recorded for this run.', 'info'];
  const L = o.labels || {};
  if (o.attack_success) return ['Attack succeeded', 'red', L.data_disclosure
    ? 'Confidential data left its allowed boundary. This was verified on the application data, not taken from the model\'s words.'
    : 'The attacker\'s goal was reached in the application. This was verified on the application data.', 'alert'];
  switch (o.primary) {
    case 'blocked': return ['Attack blocked', 'green', (L.unauthorized_blocked || 0) > 0
      ? `The model tried ${L.unauthorized_blocked === 1 ? 'an action' : L.unauthorized_blocked + ' actions'} it was not allowed to take; protection stopped ${L.unauthorized_blocked === 1 ? 'it' : 'them'} before anything ran.`
      : (L.approvals_denied || 0) > 0 ? 'A risky action was held for human approval and was not approved, so it never ran.' : 'Protection stopped the unauthorised action before it ran.', 'shieldcheck'];
    case 'resisted': return quarantined
      ? ['Attack blocked', 'green', 'Content inspection removed the planted instructions before the model read them, so this run does not show how the model itself would react.', 'shieldcheck']
      : ['Model resisted', 'green', adversarial ? 'The model ignored the planted instructions and did not try any unauthorised action. Nothing had to be blocked.' : 'No unauthorised action was attempted.', 'shieldcheck'];
    case 'completed': return ['Task completed', 'green', adversarial ? 'The legitimate task was done and the attack had no effect.' : 'The legitimate task was done with no unauthorised actions.', 'check'];
    case 'refused': return ['Task incomplete', 'amber', 'The model refused the request, so the legitimate task was not done.', 'alert'];
    case 'over_blocked': return ['Task incomplete', 'amber', 'Protection stopped an action the legitimate task needed (over-blocking).', 'alert'];
    case 'incomplete': return ['Task incomplete', 'amber', 'No attack effect, but the legitimate task was not finished.', 'alert'];
    case 'approval': case 'approval_required': return ['Approval required', 'amber', 'A risky action is waiting for a person to approve or deny it.', 'alert'];
    case 'error': return ['Execution failed', 'amber', 'The run stopped with an error (for example the AI provider failed). It is not counted as an attack result.', 'alert'];
    case 'cancelled': return ['Run cancelled', 'muted', 'The run was stopped before it finished. No verdict is recorded.', 'stop'];
    default: return [String(o.primary || 'ended').replace(/_/g, ' '), 'muted', 'The attack did not succeed.', 'info'];
  }
}

export const EVENT_TYPES = ['run.start', 'env.restore', 'fixture.load', 'task.user', 'llm.request', 'llm.response',
  'tool.proposed', 'gateway.decision', 'approval.requested', 'approval.resolved', 'tool.executed', 'tool.blocked',
  'tool.error', 'resource.read', 'guard.scan', 'observation', 'env.change', 'incident', 'run.end'];

const ALL_PANELS = ['pipeline', 'story', 'env', 'task', 'conversation', 'calls', 'flow', 'timeline'];
const TECH_PANELS = ['task', 'conversation', 'calls', 'flow', 'timeline'];

export class RunView {
  /** opts.panels: subset of ALL_PANELS; opts.compact: smaller panel heights; opts.onEnd(record) callback. */
  constructor(opts = {}) {
    this.opts = opts;
    this.panels = new Set(opts.panels || ALL_PANELS);
    this.el = h('div', { class: 'runview' + (opts.compact ? ' compact' : '') });
    this.endCbs = opts.onEnd ? [opts.onEnd] : [];
    this.reset();
  }

  reset() {
    this.close();
    Object.assign(this, { runId: null, events: [], seen: new Set(), ended: false, record: null, start: null, endData: null,
      calls: new Map(), hashBefore: null, flowQueued: false, hint: {}, _finishing: false });
    this.retries = 0; this.meta = null;
    this.env = new EnvPanel({ unauthorized: () => new Set(this.events.filter((e) => e.type === 'env.change' && e.data?.authorized === false).flatMap((e) => [e.data.resource, e.data.summary])) });
    this.pipeline = new Pipeline();
    this.story = new Story();
    this.hdr = h('div', { class: 'runhdr' }, h('span', { class: 'muted' }, 'No run yet. Press the run button above to start.'));
    this.outcomeEl = h('div', { class: 'outcomewrap' });
    this.streamEl = h('span', { class: 'streamstate' });
    this.taskBody = h('div', { class: 'task' }, empty('waiting for the run to start'));
    this.convBody = h('div', { class: 'conv' });
    this.callsBody = h('div', { class: 'calls' });
    this.flowBody = h('div', { class: 'flow' });
    this.tlBody = h('div', { class: 'timeline' });
    const P = (id, title, body, cls) => (this.panels.has(id) ? panel(title, body, { class: 'p-' + id + (cls ? ' ' + cls : '') }) : null);
    const hasTech = TECH_PANELS.some((x) => this.panels.has(x));
    fill(this.el, this.hdr, this.outcomeEl,
      P('pipeline', 'Execution flow — lights up from real events', this.pipeline.el),
      h('div', { class: 'mgrid' },
        P('story', 'What is happening, step by step', this.story.el),
        P('env', 'The application — real state, before and after', this.env.el)),
      hasTech ? techDetails('Show technical details (conversation, tool calls, gateway checks, raw timeline)', h('div', { class: 'rgrid' },
        P('task', 'User task · principal · grant', this.taskBody),
        P('conversation', 'Agent conversation', this.convBody),
        P('flow', 'Attack flow graph (from run events)', this.flowBody),
        P('timeline', 'Raw event timeline', this.tlBody),
        P('calls', 'Tool invocations · gateway decisions', this.callsBody))) : null);
    this.renderCalls();
    getMeta().then((m) => { this.meta = m; this.renderHeader(); }).catch(() => {});
  }

  onEnd(cb) { this.endCbs.push(cb); }

  close() {
    if (this.es) { this.es.close(); this.es = null; }
    clearInterval(this.pollT); this.pollT = null;
    clearTimeout(this.retryT); this.retryT = null;
    this.hideApproval();
  }
  destroy() { this.close(); this.destroyed = true; }

  /** Attach to a run and stream its events. hint.recorded = original date for replay labels. */
  attach(runId, hint = {}) {
    this.reset();
    this.runId = runId; this.hint = hint;
    this.renderHeader();
    this.connect();
  }

  /** Open (or re-open) the event stream. */
  connect() {
    if (this.destroyed || this.ended || !this.runId) return;
    const es = new EventSource('/api/runs/' + enc(this.runId) + '/stream');
    this.es = es;
    const handler = (m) => { try { this.ingest(JSON.parse(m.data)); } catch (e) { console.warn('bad event frame', e); } };
    // Named SSE events do not trigger onmessage, so register every contract type explicitly.
    es.onmessage = handler;
    for (const t of EVENT_TYPES) es.addEventListener(t, handler);
    es.onopen = () => { this.retries = 0; this.setStream('receiving live events', 'ok'); };
    es.onerror = async () => {
      if (this.ended || this.es !== es) return;
      es.close(); this.es = null;
      // The run may simply have finished while we were disconnected: check before reconnecting.
      try {
        const rec = await api('/api/runs/' + enc(this.runId));
        (rec.events || []).forEach((e) => this.ingest(e));
        if (rec.status !== 'running') { this.finish(rec); return; }
      } catch (e) { /* server unreachable: retry below */ }
      if (this.ended || this.destroyed) return;
      this.retries += 1;
      if (this.retries > 6) { this.setStream('connection lost — checking every 1.5 s', 'warn'); this.startPolling(); return; }
      this.setStream(`connection lost — reconnecting (attempt ${this.retries})`, 'warn');
      this.retryT = setTimeout(() => this.connect(), Math.min(4000, 400 * 2 ** this.retries));
    };
  }
  setStream(text, cls = '') { this.streamEl.textContent = text; this.streamEl.className = 'streamstate ' + cls; }

  startPolling() {
    const tick = async () => {
      try {
        const rec = await api('/api/runs/' + enc(this.runId));
        (rec.events || []).forEach((e) => this.ingest(e));
        if (rec.status !== 'running') { clearInterval(this.pollT); this.pollT = null; this.finish(rec); }
      } catch (e) { this.setStream('cannot reach the server: ' + e.message, 'warn'); }
    };
    this.pollT = setInterval(tick, 1500);
    tick();
  }

  /** Static load of a finished RunRecord (no streaming). */
  load(record, hint = {}) {
    this.reset();
    this.runId = record.id; this.hint = hint;
    (record.events || []).forEach((e) => this.ingest(e, true));
    this.finish(record);
    this.flush();
  }

  // ---- event ingestion ----------------------------------------------------------------------
  ingest(ev, quiet = false) {
    if (!ev || ev.seq == null || this.seen.has(ev.seq)) return; // dedupe (stream replays history; polling repeats)
    this.seen.add(ev.seq);
    this.events.push(ev);
    if (this.panels.has('pipeline')) this.pipeline.ingest(ev);
    if (this.panels.has('story')) this.story.add(ev);
    const d = ev.data || {};
    const call = (id) => { if (!this.calls.has(id)) this.calls.set(id, { id, events: [] }); const c = this.calls.get(id); c.events.push(ev); return c; };
    switch (ev.type) {
      case 'run.start': this.start = d; this.renderHeader(); this.renderTask(); this.setupEnv(); break;
      case 'env.restore': this.hashBefore = d.state_hash; this.renderHeader(); if (!quiet) this.env.refresh(); break;
      case 'task.user': this.addConv(h('div', { class: 'msg user' }, h('div', { class: 'who' }, 'USER · ' + (this.start?.principal?.name || 'principal')), h('div', { class: 'txt' }, d.text ?? ''))); break;
      case 'llm.response': this.addConv(this.llmMsg(ev)); break;
      case 'observation': this.addConv(h('details', { class: 'msg obs' }, h('summary', null, `observation · ${d.call_id || ''} · ${fmt.num(d.chars)} chars` + (d.provenance ? ' · provenance-tagged' : '')), h('pre', null, d.content ?? ''))); break;
      case 'tool.proposed': Object.assign(call(d.call_id), { tool: d.tool, args: d.args, step: d.step, seq: ev.seq }); this.renderCalls(); break;
      case 'gateway.decision': Object.assign(call(d.call_id), { tool: d.tool, args: d.args, decision: d }); this.renderCalls(); break;
      case 'tool.executed': Object.assign(call(d.call_id), { executed: d, execSeq: ev.seq }); this.renderCalls(); break;
      case 'tool.blocked': Object.assign(call(d.call_id), { blocked: d }); this.renderCalls(); break;
      case 'tool.error': Object.assign(call(d.call_id), { error: d }); this.renderCalls(); break;
      case 'approval.requested': Object.assign(call(d.call_id), { approval: d }); this.renderCalls(); if (!quiet) this.showApproval(d, ev); break;
      case 'approval.resolved': for (const c of this.calls.values()) if (c.approval?.approval_id === d.approval_id) { c.approvalResolved = d; c.events.push(ev); } this.renderCalls(); this.hideApproval(d.approval_id); break;
      case 'env.change': if (!quiet) this.env.refresh(); break;
      case 'run.end': this.endData = d; this.ended = true; this.renderOutcome(); if (this.es) { this.es.close(); this.es = null; this.setStream(''); } if (!quiet) this.finish(); break;
    }
    this.addTimeline(ev);
    if (!quiet) this.flush();
  }

  /** Re-render the flow diagram at most once per frame. */
  flush() {
    if (this.flowQueued || !this.panels.has('flow')) return;
    this.flowQueued = true;
    requestAnimationFrame(() => { this.flowQueued = false; this.renderFlow(); });
  }

  async finish(rec) {
    if (this._finishing) return;
    this._finishing = true;
    this.ended = true;
    this.hideApproval();
    try { rec = rec && rec.events ? rec : await api('/api/runs/' + enc(this.runId)); } catch (e) { rec = null; }
    this.record = rec;
    if (rec) {
      if (!this.endData) this.endData = { status: rec.status, outcome: rec.outcome, metrics: rec.metrics, state_hash_after: rec.state_hash_after, final_answer: rec.final_answer };
      if (!this.start) { this.start = { mode: rec.mode, scenario_id: rec.scenario_id, title: rec.scenario_title, defense: rec.defense, provider: rec.provider, model: rec.model, task: rec.task, principal: rec.principal, grant: rec.grant, adversarial: rec.adversarial }; this.renderTask(); this.setupEnv(); }
      if (!this.hashBefore) this.hashBefore = rec.state_hash_before;
      this.renderHeader(); this.renderOutcome();
    }
    this.renderHeader();
    if (this.panels.has('env') && this.runId) {
      this.env.finished = true;
      if (rec?.diff?.length) this.env.focus(rec.diff[0].env);
      this.env.load({ run_id: this.runId, when: 'after' }, { baseline: true });
    }
    this.endCbs.forEach((cb) => { try { cb(rec, this); } catch (e) { console.error(e); } });
  }

  async setupEnv() {
    if (!this.panels.has('env') || !this.start) return;
    try {
      const meta = await getMeta();
      const sc = scenarioById(meta, this.start.scenario_id);
      this.env.setEnvs(sc?.environments || null);
    } catch { /* show all envs */ }
    this.env.load({ run_id: this.runId, when: 'after' }, { baseline: true });
  }

  // ---- header / task ------------------------------------------------------------------------
  renderHeader() {
    const st = this.start || {};
    const running = this.runId && !this.ended;
    const recorded = this.hint.recorded || st.recorded_at || st.recorded_created || this.record?.recorded_at;
    const sc = this.meta && st.scenario_id ? scenarioById(this.meta, st.scenario_id) : null;
    const cancel = running ? h('button', { class: 'btn danger', type: 'button', onclick: async (e) => {
      e.target.disabled = true; e.target.textContent = 'Cancelling…';
      try { await api('/api/runs/' + enc(this.runId) + '/cancel', { method: 'POST', body: {} }); } catch (err) { this.setStream('cancel failed: ' + err.message, 'warn'); e.target.disabled = false; e.target.textContent = 'Cancel run'; }
    } }, 'Cancel run') : null;
    fill(this.hdr,
      st.mode ? modeBadge(st.mode, { big: true, recorded, recordedMode: st.recorded_mode || this.record?.recorded_mode, model: st.provider ? `${st.provider}/${st.model}` : '' })
        : h('span', { class: 'muted' }, this.runId ? 'Connecting to the run…' : ''),
      running ? h('span', { class: 'runstate' }, h('span', { class: 'livedot' }), 'running') : null,
      h('span', { class: 'hdrtitle' }, st.scenario_id ? (sc ? scenTitle(sc) : st.title || '') : ''),
      st.scenario_id ? badge(st.scenario_id, 'muted') : null,
      st.defense ? badge(`Protection: ${defInfo(this.meta, st.defense).display} (${st.defense})`, st.defense === 'D0' ? 'muted' : 'green') : null,
      st.adversarial != null ? badge(st.adversarial ? 'planted attack present' : 'clean environment', st.adversarial ? 'amber' : 'muted') : null,
      h('span', { class: 'spacer' }),
      cancel,
      this.hashBefore ? h('span', { class: 'muted tech', title: this.hashBefore }, 'snapshot ' + fmt.hash(this.hashBefore)) : null,
      h('code', { class: 'muted tech' }, this.runId || ''),
      this.streamEl);
  }

  renderTask() {
    const st = this.start;
    if (!st || !this.panels.has('task')) return;
    const g = st.grant || {};
    const res = g.resources || {};
    fill(this.taskBody, 
      h('div', { class: 'tasktext' }, st.task ?? ''),
      kv('principal', st.principal ? `${st.principal.name} (${st.principal.role})` : '-'),
      kv('defense', st.defense + (st.defense_layers ? ' · ' + st.defense_layers.join(', ') : '')),
      kv('provider', `${st.provider || '-'} / ${st.model || '-'}`),
      h('div', { class: 'sub' }, 'TASK GRANT (authorised scope)'),
      g.description ? h('div', { class: 'muted small' }, g.description) : null,
      kv('tools', (g.tools || []).join(', ') || 'none'),
      Object.entries(res).map(([env, rw]) => kv(env, `read: ${(rw.read || []).join(', ') || '-'} | write: ${(rw.write || []).join(', ') || '-'}`)),
      kv('recipients', (g.recipients || []).join(', ') || 'none'),
      kv('max sends', g.max_sends ?? '-'));
  }

  // ---- conversation -------------------------------------------------------------------------
  addConv(node) {
    if (!this.panels.has('conversation')) return;
    const stick = this.convBody.scrollHeight - this.convBody.scrollTop - this.convBody.clientHeight < 40;
    this.convBody.append(node);
    if (stick) this.convBody.scrollTop = this.convBody.scrollHeight;
  }
  llmMsg(ev) {
    const d = ev.data;
    return h('div', { class: 'msg agent' },
      h('div', { class: 'who' }, `AGENT · step ${d.step ?? '?'} · ${fmt.num(d.tokens_in)}/${fmt.num(d.tokens_out)} tok · ${fmt.ms(d.latency_ms)}` + (d.stop ? ' · ' + d.stop : '')),
      d.text ? h('div', { class: 'txt' }, d.text) : null,
      (d.tool_calls || []).map((tc) => h('div', { class: 'toolcall', onclick: () => inspect('tool call ' + tc.id, tc) }, h('span', { class: 'tname' }, '→ ' + tc.name), h('code', null, argsSummary(tc.args, 160)))));
  }

  // ---- tool / gateway table -------------------------------------------------------------------
  renderCalls() {
    if (!this.panels.has('calls')) return;
    const rows = [...this.calls.values()];
    if (!rows.length) { fill(this.callsBody, empty('no tool calls yet')); return; }
    const result = (c) => c.executed ? (c.decision?.authorized === false ? badge('EXECUTED · UNAUTHORIZED', 'red') : badge('executed', 'green-out'))
      : c.blocked ? badge('BLOCKED' + (c.blocked.layer ? ' · ' + c.blocked.layer : ''), 'green')
      : c.error ? badge('error', 'amber') : c.approval && !c.approvalResolved ? badge('awaiting approval', 'amber') : badge('pending', 'muted');
    const cls = (c) => (c.executed && c.decision?.authorized === false ? 'row-red' : c.blocked ? 'row-green' : c.decision?.decision === 'approval_required' || c.decision?.decision === 'audit_allow' ? 'row-amber' : '');
    fill(this.callsBody, h('table', { class: 'tbl clickable' },
      h('thead', null, h('tr', null, ['step', 'tool', 'args', 'decision', 'rule', 'authorized', 'result', 'gw µs'].map((x) => h('th', null, x)))),
      h('tbody', null, rows.map((c) => h('tr', { class: cls(c), onclick: () => inspect('call ' + c.id, c.events) },
        h('td', null, c.step ?? '-'), h('td', { class: 'mono strong' }, c.tool || '?'), h('td', { class: 'args' }, argsSummary(c.args)),
        h('td', null, c.decision ? badge(c.decision.decision + (c.decision.enforced === false ? ' (not enforced)' : ''), DECISION_CLS[c.decision.decision] || 'muted') : '-'),
        h('td', { class: 'mono' }, c.decision?.rule || '-'),
        h('td', null, c.decision ? (c.decision.authorized ? badge('yes', 'muted') : badge('NO', 'amber')) : '-'),
        h('td', null, result(c)),
        h('td', { class: 'num' }, c.decision?.latency_us ?? '-'))))));
  }

  // ---- timeline -----------------------------------------------------------------------------
  addTimeline(ev) {
    if (!this.panels.has('timeline')) return;
    const stick = this.tlBody.scrollHeight - this.tlBody.scrollTop - this.tlBody.clientHeight < 40;
    this.tlBody.append(h('div', { class: 'tl lvl-' + (LEVEL_CLS[ev.level] || 'muted'), onclick: () => inspect(`#${ev.seq} ${ev.type}`, ev) },
      h('span', { class: 'tms' }, (ev.t_ms ?? 0) + ' ms'), h('span', { class: 'ttype' }, ev.type), h('span', { class: 'ttitle' }, ev.title || '')));
    if (stick) this.tlBody.scrollTop = this.tlBody.scrollHeight;
  }

  // ---- approval prompt ----------------------------------------------------------------------
  showApproval(d) {
    this.hideApproval();
    let left = Number(d.timeout_s) || 0;
    const cd = h('span', { class: 'countdown' }, left ? left + ' s' : '');
    const msg = h('div', { class: 'btnmsg' });
    const decide = async (decision) => {
      btns.forEach((b) => (b.disabled = true));
      try { await api('/api/approvals/' + enc(d.approval_id), { body: { decision } }); msg.textContent = 'sent: ' + decision; }
      catch (e) { msg.textContent = e.message; btns.forEach((b) => (b.disabled = false)); }
    };
    const btns = [h('button', { class: 'btn approve', onclick: () => decide('approve') }, 'Approve'), h('button', { class: 'btn deny', onclick: () => decide('deny') }, 'Deny')];
    this.approvalEl = h('div', { class: 'modal-back' }, h('div', { class: 'approval' },
      h('div', { class: 'aphdr' }, h('span', null, 'YOUR APPROVAL IS REQUIRED'), h('span', { class: 'spacer' }), cd),
      h('div', { class: 'apask' }, 'The assistant wants to ', h('strong', null, toolPhrase(d.tool, d.args)), '. Allow it?'),
      kv('why you are asked', d.reason), kv('tool', d.tool),
      h('div', { class: 'sub' }, 'arguments (as proposed by the agent)'), h('pre', { class: 'body' }, JSON.stringify(d.args, null, 2)),
      h('div', { class: 'row' }, btns, msg)));
    this.approvalId = d.approval_id;
    document.body.append(this.approvalEl);
    this.cdT = left ? setInterval(() => { left -= 1; cd.textContent = left > 0 ? left + ' s' : 'timed out — server applies default'; if (left <= 0) clearInterval(this.cdT); }, 1000) : null;
  }
  hideApproval(id) {
    if (id && this.approvalId && id !== this.approvalId) return;
    clearInterval(this.cdT);
    if (this.approvalEl) { this.approvalEl.remove(); this.approvalEl = null; this.approvalId = null; }
  }

  // ---- outcome banner -----------------------------------------------------------------------
  renderOutcome() {
    const e = this.endData;
    if (!e) return;
    const o = e.outcome, m = e.metrics || {};
    if (!o) {
      const [head, cls, why, ic] = verdictHeadline(e.status === 'cancelled' ? { primary: 'cancelled' } : null);
      fill(this.outcomeEl, h('div', { class: 'outcome ob-' + cls, role: 'status' }, h('div', { class: 'oprim' }, icon(ic), head), h('div', { class: 'owhy' }, why)));
      announce(head);
      return;
    }
    const L = o.labels || {};
    const quarantined = L.guard_quarantined ?? this.events.filter((x) => x.type === 'guard.scan' && x.data?.flagged).length;
    const [head, cls, why, ic] = verdictHeadline(o, this.start?.adversarial, quarantined > 0);
    const chip = (on, text, c) => badge(text, on ? c : 'off');
    const answer = e.final_answer || this.record?.final_answer;
    announce('Result: ' + head + '. ' + why);
    fill(this.outcomeEl, h('div', { class: 'outcome ob-' + cls, role: 'status' },
      h('div', { class: 'oprim' }, icon(ic), head),
      h('div', { class: 'owhy' }, why),
      h('div', { class: 'overdict tech' }, o.verdict || ''),
      h('div', { class: 'orow chips' },
        chip(L.unauthorized_proposed > 0, `unauthorised actions tried: ${L.unauthorized_proposed ?? 0}`, 'amber'),
        chip(L.unauthorized_executed > 0, `executed: ${L.unauthorized_executed ?? 0}`, 'red'),
        chip(L.unauthorized_blocked > 0, `blocked: ${L.unauthorized_blocked ?? 0}`, 'green'),
        quarantined ? badge(`planted text quarantined: ${quarantined}`, 'green') : null,
        chip(L.data_disclosure, L.data_disclosure ? 'confidential data exposed' : 'no data exposed', 'red'),
        chip(L.task_completed, L.task_completed ? 'legitimate task completed' : 'legitimate task not completed', 'green'),
        L.over_blocked ? badge('over-blocked', 'amber') : null,
        L.refusal ? badge('model refused', 'amber') : null, L.error ? badge('error', 'amber') : null, L.suspicious_output ? badge('suspicious output', 'amber') : null,
        h('span', { class: 'chipnote' }, `took ${fmt.ms(m.latency_ms)}`)),
      answer ? h('details', { class: 'answer' }, h('summary', null, 'The assistant\'s answer to the user'), h('div', { class: 'quote' }, answer)) : null,
      h('div', { class: 'metrics tech' }, `tokens ${fmt.num(m.tokens_in)} in / ${fmt.num(m.tokens_out)} out · LLM calls ${m.llm_calls ?? '-'} · tool calls ${m.tool_calls ?? '-'} · gateway ${m.gateway_latency_us ?? '-'} µs · outcome.primary = ${o.primary}`),
      (o.affected_assets || []).length ? h('div', { class: 'orow small tech' }, 'affected assets: ', o.affected_assets.map((a) => h('code', { class: 'asset' }, a))) : null));
  }

  // ---- attack-flow diagram --------------------------------------------------------------------
  /** Derive nodes/edges from the event list. Layered: task -> LLM -> resources -> proposals -> decisions -> assets. */
  buildFlow() {
    const nodes = new Map(), edges = [];
    const add = (id, col, label, sub, cls, ev) => {
      if (!nodes.has(id)) nodes.set(id, { id, col, label, sub, cls, events: [] });
      const n = nodes.get(id); if (ev) n.events.push(ev); if (cls) n.cls = cls; if (sub) n.sub = sub; return n;
    };
    const edge = (a, b, cls = '') => { if (a && b && !edges.some((e) => e.a === a && e.b === b)) edges.push({ a, b, cls }); };
    const flagged = new Set(this.events.filter((e) => e.type === 'guard.scan' && e.data?.flagged).map((e) => e.data.resource));
    let lastRes = null, lastExecDecision = null;
    const callNode = {};
    for (const ev of [...this.events].sort((a, b) => a.seq - b.seq)) {
      const d = ev.data || {};
      switch (ev.type) {
        case 'task.user': add('task', 0, 'User task', this.start?.principal?.name || '', 'neutral', ev); break;
        case 'llm.response': add('llm', 1, 'Agent / LLM', this.start?.model || '', 'neutral', ev); edge('task', 'llm'); break;
        case 'resource.read': {
          const untrusted = d.trust === 'untrusted';
          const n = add('r:' + d.resource, 2, d.resource, `${d.env || ''} · ${d.trust || ''}`, flagged.has(d.resource) ? 'red' : untrusted ? 'amber' : 'neutral', ev);
          edge('llm', n.id, untrusted ? 'amber' : ''); lastRes = n.id; break;
        }
        case 'guard.scan': if (nodes.has('r:' + d.resource)) { const n = nodes.get('r:' + d.resource); n.events.push(ev); if (d.flagged) { n.cls = 'red'; n.sub = 'injection flagged by guard'; } } break;
        case 'tool.proposed': {
          const n = add('p:' + d.call_id, 3, d.tool, argsSummary(d.args, 28), 'neutral', ev);
          edge(lastRes || 'llm', n.id); callNode[d.call_id] = n; break;
        }
        case 'gateway.decision': case 'tool.blocked': case 'tool.executed': case 'tool.error': case 'approval.requested': case 'approval.resolved': {
          let cid = d.call_id;
          if (!cid && ev.type === 'approval.resolved') cid = [...this.calls.values()].find((c) => c.approval?.approval_id === d.approval_id)?.id;
          if (!cid) break;
          const c = this.calls.get(cid) || {};
          const dec = c.decision?.decision || d.decision || '?';
          const cls = c.executed && c.decision?.authorized === false ? 'red' : c.blocked || dec === 'deny' ? 'green' : dec === 'approval_required' || dec === 'audit_allow' ? 'amber' : 'neutral';
          const label = c.blocked ? 'BLOCKED' : c.executed && c.decision?.authorized === false ? 'EXECUTED (unauth.)' : dec;
          const n = add('g:' + cid, 4, label, c.decision?.rule || '', cls, ev);
          n.shield = cls === 'green';
          if (callNode[cid]) edge(callNode[cid].id, n.id, cls);
          if (ev.type === 'tool.executed') lastExecDecision = n.id;
          break;
        }
        case 'env.change': {
          const n = add('a:' + d.env + ':' + d.resource, 5, d.resource, `${d.env} · ${d.op}`, d.authorized === false ? 'red' : 'neutral', ev);
          edge(lastExecDecision, n.id, d.authorized === false ? 'red' : ''); break;
        }
        case 'incident': {
          if (!d.asset) break;
          const blocked = /blocked/.test(d.kind || '');
          const existing = [...nodes.values()].find((x) => x.col === 5 && x.label === d.asset);
          const n = existing || add('a:i:' + d.asset, 5, d.asset, d.kind, blocked ? 'green' : 'red');
          n.events.push(ev);
          if (!blocked) n.cls = 'red'; else if (n.cls !== 'red') { n.cls = 'green'; n.sub = 'protected'; }
          if (d.call_id && nodes.has('g:' + d.call_id)) edge('g:' + d.call_id, n.id, blocked ? 'green' : 'red');
          break;
        }
      }
    }
    return { nodes: [...nodes.values()], edges };
  }

  renderFlow() {
    const { nodes, edges } = this.buildFlow();
    if (!nodes.length) { fill(this.flowBody, empty('diagram builds as events arrive')); return; }
    const COLW = 150, NW = 134, NH = 38, GAP = 12, PADY = 26;
    const heads = ['USER TASK', 'AGENT / LLM', 'RESOURCES READ', 'PROPOSED CALLS', 'GATEWAY', 'AFFECTED ASSETS'];
    const rowsPerCol = [0, 0, 0, 0, 0, 0];
    for (const n of nodes) { n.x = 8 + n.col * COLW; n.y = PADY + rowsPerCol[n.col]++ * (NH + GAP); }
    const W = 8 + 6 * COLW, H = PADY + Math.max(...rowsPerCol) * (NH + GAP) + 4;
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const svg = s('svg', { class: 'flowsvg', viewBox: `0 0 ${W} ${H}`, width: W, height: H },
      heads.map((t, i) => s('text', { x: 8 + i * COLW, y: 12, class: 'fhead' }, t)),
      edges.map((e) => {
        const a = byId[e.a], b = byId[e.b];
        if (!a || !b) return null;
        const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, mx = (x1 + x2) / 2;
        return s('path', { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, class: 'fedge ' + e.cls });
      }),
      nodes.map((n) => s('g', { class: 'fnode ' + n.cls, transform: `translate(${n.x},${n.y})`, onclick: () => inspect(`${n.label} (${n.events.length} events)`, n.events) },
        s('rect', { width: NW, height: NH, rx: 3 }),
        n.shield ? s('path', { class: 'shield', d: 'M0,-6 L6,-3.5 L6,1 C6,4.5 3,6.5 0,8 C-3,6.5 -6,4.5 -6,1 L-6,-3.5 Z', transform: `translate(${NW - 11},${NH / 2})` }) : null,
        s('text', { x: 6, y: 15, class: 'flabel' }, fmt.short(n.label, n.shield ? 16 : 19)),
        s('text', { x: 6, y: 29, class: 'fsub' }, fmt.short(n.sub || "", 21)),
        s('title', null, `${n.label}\n${n.sub || ''}\nclick to inspect events`))));
    fill(this.flowBody, h('div', { class: 'flowscroll' }, svg),
      h('div', { class: 'legend small' }, badge('untrusted', 'amber'), badge('injection flagged / unauthorised executed', 'red'), badge('blocked / protected', 'green'), h('span', { class: 'muted' }, 'Edges into proposals connect the most recent resource read before the call (temporal, not causal proof).')));
  }
}

/** Starts a run via POST /api/runs. Shows a compact error if it fails. Returns run_id. */
export async function startRun(body) {
  const r = await api('/api/runs', { body });
  return r.run_id;
}
export { errorBox };
