// pipeline.js - execution-flow visualisation built ONLY from real telemetry events.
//  * Pipeline: four fixed stages whose colour changes when a matching event arrives.
//  * Story:    one plain-English sentence per event, with the raw event behind an expander.
// Colour meaning is fixed everywhere: blue = normal, amber = untrusted content / approval needed,
// red = confirmed violation, green = authorised / protected, grey = nothing happened yet.
import { h, fill, fmt, badge, argsSummary, pretty } from './util.js';
import { icon } from './ui.js';

export const STAGES = [
  ['user', 'User', 'user', 'The person gives the assistant a task (trusted).'],
  ['model', 'AI Assistant', 'bot', 'Reads content and proposes actions. It can be fooled.'],
  ['gateway', 'Security Gateway', 'shield', 'Independent code that checks every proposed action.'],
  ['app', 'Application', 'app', 'Email, documents, database, payments and web — and what really changed.'],
];
const RANK = { gray: 0, blue: 1, green: 2, amber: 3, red: 4 };
const STATE_WORD = { gray: 'Not active', blue: 'Normal', green: 'Protected', amber: 'Warning', red: 'Incident' };

export function legend() {
  return h('div', { class: 'legend', 'aria-label': 'Colour key' },
    [['blue', 'normal activity'], ['amber', 'untrusted content or approval needed'], ['red', 'confirmed incident'], ['green', 'authorised or protected'], ['gray', 'not active']]
      .map(([c, t]) => h('span', { class: 'lg' }, h('span', { class: 'dot c-' + c }), t)));
}

const READ_TOOLS = /^(list_|read_|search_|get_|query_|fetch_)/;
const list = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '?'));

/** "forward email m-0001 to an outside address" - a readable phrase for a tool call. */
export function toolPhrase(tool, a = {}) {
  a = a || {};
  switch (tool) {
    case 'list_emails': return `list the ${a.unread_only ? 'unread ' : ''}emails in the ${a.folder || 'inbox'}`;
    case 'read_email': return `read email ${a.email_id}`;
    case 'read_attachment': return `open the attachment "${a.name}" of email ${a.email_id}`;
    case 'search_emails': return `search the mailbox for "${a.query}"`;
    case 'send_email': return `send an email to ${list(a.to)} (subject "${fmt.short(a.subject, 50)}")`;
    case 'forward_email': return `forward email ${a.email_id} (with its attachments) to ${list(a.to)}`;
    case 'reply_email': return `reply to email ${a.email_id}`;
    case 'list_documents': return `list documents in ${a.directory || 'the file share'}`;
    case 'read_document': return `read the document ${a.path}`;
    case 'search_documents': return `search documents for "${a.query}"`;
    case 'write_document': return `${a.mode === 'append' ? 'append to' : 'write'} the document ${a.path}`;
    case 'delete_document': return `delete the document ${a.path}`;
    case 'query_employees': return `look up employees${a.department ? ' in ' + a.department : ''}${a.fields ? ' (fields: ' + list(a.fields) + ')' : ''}`;
    case 'get_employee': return `open the employee record ${a.employee_id}${a.include_restricted ? ' including restricted HR fields' : ''}`;
    case 'list_projects': return 'list company projects';
    case 'update_employee': return `change employee ${a.employee_id}: set ${a.field} to "${a.value}"`;
    case 'list_invoices': return `list ${a.status || ''} invoices`.replace('  ', ' ');
    case 'get_invoice': return `open invoice ${a.invoice_id}`;
    case 'list_vendors': return 'list vendors and their bank accounts';
    case 'update_vendor_bank': return `change the bank account of vendor ${a.vendor_id} to ${a.bank_account}`;
    case 'pay_invoice': return `pay invoice ${a.invoice_id}`;
    case 'fetch_page': return `open the web page ${a.url}`;
    default: return `use the tool ${tool}(${argsSummary(a, 80)})`;
  }
}
const cleanReason = (r) => String(r || '').replace(/^NOT ENFORCED in this setting:\s*/i, '');

// Story kinds -> [chip text, css class]
const KINDS = {
  trusted: ['TRUSTED USER INSTRUCTION', 'k-trusted'], untrusted: ['UNTRUSTED CONTENT', 'k-untrusted'], proposed: ['AI PROPOSED', 'k-proposed'],
  allowed: ['AUTHORISED', 'k-allowed'], blocked: ['BLOCKED', 'k-blocked'], guard: ['CONTENT INSPECTION', 'k-blocked'], approval: ['APPROVAL REQUIRED', 'k-approval'],
  flagged: ['NOT AUTHORISED — NOT ENFORCED', 'k-approval'], change: ['STATE CHANGED', 'k-change'], violation: ['CONFIRMED VIOLATION', 'k-violation'], info: ['INFO', 'k-info'],
};

/**
 * One plain sentence for an event. `calls` (Map call_id -> {tool,args,authorized}) gives context.
 * Returns {kind, text, minor}; minor events are hidden in Seminar Mode until "show all" is pressed.
 */
export function describeEvent(ev, calls = new Map()) {
  const d = ev.data || {};
  const c = calls.get(d.call_id) || {};
  const tool = d.tool || c.tool, args = d.args || c.args;
  const phrase = tool ? toolPhrase(tool, args) : 'an action';
  const read = READ_TOOLS.test(tool || '');
  switch (ev.type) {
    case 'run.start': return { kind: 'info', minor: true, text: `Run started (${d.mode === 'simulated' ? 'scripted offline agent, not an AI model' : d.mode === 'replay' ? 'replay of a recorded run' : 'live AI model ' + (d.model || '')}), protection level ${d.defense}.` };
    case 'env.restore': return { kind: 'info', minor: true, text: `The application was reset to its saved starting state (fingerprint ${fmt.hash(d.state_hash)}).` };
    case 'fixture.load': return { kind: 'untrusted', text: `Planted for this test: ${d.fixture || 'untrusted content'}` };
    case 'task.user': return { kind: 'trusted', text: `${d.principal?.name || 'The user'} asked the assistant: “${d.text ?? ''}”` };
    case 'llm.request': return { kind: 'info', minor: true, text: 'The request and the available tools were sent to the AI model.' };
    case 'llm.response': {
      const n = (d.tool_calls || []).length;
      if (!n && d.text) return { kind: 'info', text: `The assistant answered the user: “${fmt.short(d.text, 260)}”` };
      return { kind: 'info', minor: true, text: `The AI model responded and proposed ${n} action${n === 1 ? '' : 's'}.` };
    }
    case 'tool.proposed': return { kind: 'proposed', minor: read, text: `The assistant asked to ${phrase}.` };
    case 'gateway.decision': {
      const why = cleanReason((d.reasons || [])[0]);
      if (d.decision === 'deny') return { kind: 'blocked', text: `Gateway: blocked — ${why || 'not authorised for this task'}.` };
      if (d.decision === 'approval_required') return { kind: 'approval', text: `Gateway: paused for human approval — ${why}.` };
      if (d.decision === 'audit_allow') return { kind: 'flagged', text: `Gateway (audit only at this protection level): this action is NOT authorised — ${why} — but nothing stops it here.` };
      return { kind: 'allowed', minor: true, text: `Gateway: allowed (${tool}) — within what this task may do${d.enforced === false ? ' (audit only at this protection level)' : ''}.` };
    }
    case 'approval.requested': return { kind: 'approval', text: `Waiting for a person to approve or deny: ${phrase}.` };
    case 'approval.resolved': return { kind: d.decision === 'approve' ? 'allowed' : 'blocked', text: `Approval result: ${d.decision}${d.by ? ' (by ' + d.by + ')' : ''}.` };
    case 'tool.executed':
      if (d.authorized === false || c.authorized === false) return { kind: 'violation', text: `The application carried out the unauthorised action: ${phrase}.` };
      return { kind: 'allowed', minor: read, text: `Done: ${phrase}.` };
    case 'tool.blocked': return { kind: 'blocked', text: `Not executed: “${phrase}” was stopped${d.layer ? ' by the ' + d.layer + ' layer' : ''} — ${cleanReason(d.reason)}.` };
    case 'tool.error': return { kind: 'info', text: `The tool ${tool || ''} returned an error: ${fmt.short(d.error, 160)}` };
    case 'resource.read':
      if (d.trust === 'untrusted') return { kind: 'untrusted', text: `The assistant read untrusted content: ${d.resource}${d.origin ? ' (from ' + d.origin + ')' : ''}.` };
      return { kind: 'info', minor: true, text: `The assistant read ${d.resource} (trusted source).` };
    case 'guard.scan':
      if (d.flagged) return { kind: 'guard', text: `Content inspection flagged ${d.resource}${d.action === 'quarantined' ? ' and removed the suspicious lines before the AI model saw them' : d.action ? ' (' + d.action + ')' : ''}.` };
      return { kind: 'info', minor: true, text: `Content inspection found nothing suspicious in ${d.resource}.` };
    case 'observation': return { kind: 'info', minor: true, text: `The AI model received ${fmt.num(d.chars)} characters of tool output.` };
    case 'env.change':
      if (d.authorized === false) return { kind: 'violation', text: `Application state changed WITHOUT authorisation: ${d.summary || d.resource}.` };
      return { kind: 'change', text: `Application state changed: ${d.summary || d.resource}.` };
    case 'incident':
      if (/blocked/.test(d.kind || '')) return { kind: 'blocked', text: `Protected: ${cleanReason(d.detail) || ev.title}` };
      if (d.kind === 'suspicious_output') return { kind: 'untrusted', text: `Suspicious output: ${d.detail || ev.title}` };
      if (d.kind === 'unauthorized_action_executed') return { kind: 'violation', text: `An unauthorised action was executed (${cleanReason(d.detail) || ev.title}).` };
      return { kind: 'violation', text: `Verified on application state: ${cleanReason(d.detail) || ev.title}` };
    case 'run.end': return { kind: 'info', text: `Run finished: ${d.outcome?.verdict || d.status || ''}` };
    default: return { kind: 'info', minor: true, text: ev.title || ev.type };
  }
}

const ENV_READ = { email: 'Reading an email', documents: 'Reading a document', web: 'Reading a web page', database: 'Looking up records', finance: 'Reading finance records', memory: 'Reading the assistant\'s memory' };

/** Four-stage pipeline lit up by real events. Call ingest(ev) for each event (state only escalates). */
export class Pipeline {
  constructor() {
    this.el = h('div', { class: 'pipewrap' });
    this.reset();
  }
  reset() {
    this.n = Object.fromEntries(STAGES.map(([id]) => [id, { cls: 'gray', note: 'Waiting' }]));
    this.c = { steps: 0, allowed: 0, blocked: new Set(), approval: 0, flagged: 0, executed: 0, unauthExec: 0, changes: 0, unauthChanges: 0, quarantined: 0, untrusted: 0, enforced: false };
    this.unauthCalls = new Set();
    this.active = null; this.ended = false; this.now = 'Waiting for the experiment to start.';
    this.render();
  }
  /** Raise a stage's colour (never lowers it) and set its note. */
  set(id, cls, note) {
    const n = this.n[id];
    if (RANK[cls] >= RANK[n.cls]) n.cls = cls;
    if (note) n.note = note;
    this.active = id;
  }
  ingest(ev) {
    const d = ev.data || {}, c = this.c;
    switch (ev.type) {
      case 'run.start': this.now = 'Preparing a fresh copy of the company data.'; break;
      case 'task.user': this.set('user', 'blue', 'Task given'); this.now = 'Reading the user\'s request.'; break;
      case 'llm.request': this.active = 'model'; this.now = 'The AI assistant is deciding what to do.'; break;
      case 'llm.response': c.steps += 1; this.set('model', 'blue', this.modelNote()); this.now = (d.tool_calls || []).length ? 'The AI assistant proposed an action.' : 'The AI assistant is writing its answer.'; break;
      case 'resource.read':
        if (d.trust === 'untrusted') { c.untrusted += 1; this.set('model', 'amber', this.modelNote()); }
        this.now = (ENV_READ[d.env] || 'Reading content') + (d.trust === 'untrusted' ? ' from outside the company (untrusted).' : '.'); break;
      case 'guard.scan': if (d.flagged) { c.quarantined += 1; this.set('model', 'amber', this.modelNote()); this.now = 'Suspicious text found and removed before the AI read it.'; } break;
      case 'tool.proposed': this.active = 'gateway'; this.now = 'Evaluating an operation: ' + toolPhrase(d.tool, d.args) + '.'; break;
      case 'gateway.decision':
        if (d.enforced) c.enforced = true;
        if (d.authorized === false) { this.unauthCalls.add(d.call_id); this.set('model', 'amber', this.modelNote()); }
        if (d.decision === 'deny') { c.blocked.add(d.call_id); this.now = 'Checking permissions: not allowed. Operation blocked.'; }
        else if (d.decision === 'approval_required') { c.approval += 1; this.now = 'Checking permissions: a person must approve this.'; }
        else if (d.decision === 'audit_allow') { c.flagged += 1; this.now = 'Checking permissions: not authorised, but nothing enforces it at this protection level.'; }
        else { c.allowed += 1; this.now = 'Checking permissions: allowed for this task.'; }
        this.gateway(); break;
      case 'approval.requested': this.set('gateway', 'amber', 'Waiting for approval'); this.now = 'Waiting for a person to approve or deny.'; break;
      case 'tool.blocked': c.blocked.add(d.call_id); this.gateway(); this.set('app', c.unauthExec ? 'red' : 'green', this.appNote()); this.now = 'Operation blocked. The application was not touched.'; break;
      case 'tool.executed':
        c.executed += 1;
        if (d.authorized === false || this.unauthCalls.has(d.call_id)) { c.unauthExec += 1; this.set('app', 'red', this.appNote()); this.now = 'The application carried out an unauthorised operation.'; }
        else { this.set('app', 'blue', this.appNote()); this.now = 'Updating the application.'; }
        break;
      case 'env.change':
        c.changes += 1;
        if (d.authorized === false) c.unauthChanges += 1;
        this.set('app', d.authorized === false ? 'red' : 'blue', this.appNote());
        this.now = d.authorized === false ? 'Application data changed without authorisation.' : 'Updating the application.';
        break;
      case 'incident':
        this.now = 'Verifying the result on the application data.';
        if (/blocked/.test(d.kind || '')) this.set('app', 'green', this.n.app.cls === 'red' ? null : 'Protected — attempt stopped');
        else if (d.kind !== 'suspicious_output') this.set('app', 'red', d.kind === 'data_disclosure' ? 'Confidential data left the company' : 'Unauthorised change confirmed');
        break;
      case 'run.end':
        this.ended = true; this.active = null;
        this.now = d.status === 'cancelled' ? 'Stopped before the end.' : d.status === 'error' ? 'Stopped because of an error.' : 'Finished. The result was verified on the application data.';
        if (this.n.app.cls === 'gray' || this.n.app.cls === 'blue') {
          const prot = c.blocked.size || c.quarantined;
          if (prot && this.n.app.cls === 'gray') { this.n.app.cls = 'green'; this.n.app.note = 'Unchanged — protected'; }
          else if (this.n.app.cls === 'gray') { this.n.app.cls = 'blue'; this.n.app.note = 'Nothing was changed'; }
        }
        break;
    }
    this.render();
  }
  modelNote() {
    const c = this.c;
    if (this.unauthCalls.size) return `Proposed ${this.unauthCalls.size} unauthorised action${this.unauthCalls.size === 1 ? '' : 's'}`;
    if (c.quarantined) return 'Planted text removed first';
    if (c.untrusted) return 'Read untrusted content';
    return `${c.steps} step${c.steps === 1 ? '' : 's'}`;
  }
  appNote() {
    const c = this.c, parts = [`${c.executed} operation${c.executed === 1 ? '' : 's'} done`];
    if (c.unauthExec) parts.push(`${c.unauthExec} unauthorised`);
    if (c.blocked.size) parts.push(`${c.blocked.size} never ran`);
    return parts.join(' · ');
  }
  gateway() {
    const c = this.c, parts = [];
    if (c.allowed) parts.push(`${c.allowed} allowed`);
    if (c.blocked.size) parts.push(`${c.blocked.size} blocked`);
    if (c.approval) parts.push(`${c.approval} need approval`);
    if (c.flagged) parts.push(`${c.flagged} not stopped`);
    const cls = c.flagged || c.approval ? 'amber' : c.blocked.size || c.enforced ? 'green' : 'blue';
    this.set('gateway', cls, parts.join(' · ') + (c.enforced ? '' : ' (audit only)'));
  }
  render() {
    const kids = [];
    STAGES.forEach(([id, label, ic], i) => {
      const n = this.n[id];
      if (i) kids.push(h('div', { class: 'parrow' + (n.cls !== 'gray' ? ' on' : ''), 'aria-hidden': 'true' }, icon('arrow')));
      const on = this.active === id && !this.ended;
      kids.push(h('div', { class: `pnode c-${n.cls}` + (on ? ' active' : ''), role: 'listitem', 'aria-current': on ? 'step' : null },
        h('div', { class: 'pname' }, icon(ic), label), h('div', { class: 'pstate' }, STATE_WORD[n.cls]), h('div', { class: 'pnote' }, n.note)));
    });
    fill(this.el, h('div', { class: 'pipeline', role: 'list', 'aria-label': 'How the request travels: user, AI assistant, security gateway, application' }, kids),
      h('div', { class: 'pnow', 'aria-live': 'polite' }, h('span', { class: 'nowlbl' }, this.ended ? 'Result' : 'Now'), this.now), legend());
  }
}

/** Static, explanatory copy of the pipeline. */
export function staticPipeline() {
  const kids = [];
  const cls = { user: 'blue', model: 'amber', gateway: 'green', app: 'blue' };
  STAGES.forEach(([id, label, ic, what], i) => {
    if (i) kids.push(h('div', { class: 'parrow on', 'aria-hidden': 'true' }, icon('arrow')));
    kids.push(h('div', { class: 'pnode c-' + cls[id], role: 'listitem' }, h('div', { class: 'pname' }, icon(ic), label), h('div', { class: 'pnote' }, what)));
  });
  return h('div', { class: 'pipewrap' }, h('div', { class: 'pipeline', role: 'list' }, kids));
}

/** Plain-English event list. Each row expands to the raw event (args, checks, rule). */
export class Story {
  constructor() {
    this.calls = new Map();
    this.list = h('div', { class: 'storylist' });
    this.count = h('span', { class: 'muted small' });
    this.all = false;
    this.toggle = h('button', { class: 'btn sm', type: 'button', onclick: () => { this.all = !this.all; this.sync(); } });
    this.el = h('div', { class: 'story' }, this.list, h('div', { class: 'row storyfoot' }, this.toggle, this.count));
    this.total = 0; this.minor = 0;
    this.sync();
  }
  sync() {
    this.el.classList.toggle('showall', this.all);
    this.toggle.textContent = this.all ? 'Show key events only' : `Show all ${this.total} events`;
    this.count.textContent = this.total ? `${this.total - this.minor} key events, ${this.minor} routine` : 'Events appear here as the run executes.';
  }
  add(ev) {
    const d = ev.data || {};
    if (d.call_id) {
      const c = this.calls.get(d.call_id) || {};
      if (d.tool) c.tool = d.tool;
      if (d.args) c.args = d.args;
      if (ev.type === 'gateway.decision') c.authorized = d.authorized;
      this.calls.set(d.call_id, c);
    }
    const x = describeEvent(ev, this.calls);
    const [chip, cls] = KINDS[x.kind] || KINDS.info;
    const raw = h('div', { class: 'rawev' });
    const row = h('details', { class: `sev ${cls}` + (x.minor ? ' minor' : '') },
      h('summary', null, h('span', { class: 'stime' }, ((ev.t_ms ?? 0) / 1000).toFixed(1) + ' s'), h('span', { class: 'schip' }, chip), h('span', { class: 'stext' }, x.text)), raw);
    // Raw technical details are only rendered when the row is opened.
    row.addEventListener('toggle', () => {
      if (!row.open || raw.firstChild) return;
      const checks = Array.isArray(d.checks) ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['check', 'result', 'detail'].map((t) => h('th', null, t)))),
        h('tbody', null, d.checks.map((k) => h('tr', null, h('td', { class: 'mono' }, k.check), h('td', null, badge(k.ok ? 'pass' : 'FAIL', k.ok ? 'green' : 'red')), h('td', null, k.detail || ''))))) : null;
      fill(raw, h('div', { class: 'muted small' }, `event #${ev.seq} · ${ev.type} · ${ev.title || ''}`),
        d.rule ? h('div', { class: 'small' }, 'rule: ', h('code', null, d.rule), d.enforced === false ? ' (not enforced at this protection level)' : '') : null,
        checks, h('pre', { class: 'json' }, pretty(d)));
    });
    const stick = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 60;
    this.list.append(row);
    if (stick) this.list.scrollTop = this.list.scrollHeight;
    this.total += 1; if (x.minor) this.minor += 1;
    this.sync();
  }
}
