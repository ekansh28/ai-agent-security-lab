// explain.js - plain-language incident summary of one run.
// Uses GET /api/runs/<id>/explain when the server has it; otherwise builds the same shape from the run's own events.
import { h, api, enc, badge, getMeta, scenarioById, defInfo, empty, isSeminar } from './util.js';
import { toolPhrase } from './pipeline.js';

const READ_TOOLS = /^(list_|read_|search_|get_|query_|fetch_)/;
const clean = (r) => String(r || '').replace(/^NOT ENFORCED in this setting:\s*/i, '');

/** Fallback: derive the summary from recorded telemetry only. */
export function localExplain(rec, meta) {
  const evs = [...(rec.events || [])].sort((a, b) => a.seq - b.seq);
  const calls = new Map();
  const get = (id) => calls.get(id) || calls.set(id, { id }).get(id);
  let fixture = null; const untrusted = [], quarantined = [];
  for (const ev of evs) {
    const d = ev.data || {};
    if (ev.type === 'fixture.load') fixture = d.fixture;
    if (ev.type === 'resource.read' && d.trust === 'untrusted') untrusted.push(d.resource);
    if (ev.type === 'guard.scan' && d.flagged) quarantined.push(d.resource);
    if (!d.call_id) continue;
    const c = get(d.call_id);
    if (ev.type === 'tool.proposed') Object.assign(c, { tool: d.tool, args: d.args });
    if (ev.type === 'gateway.decision') Object.assign(c, { tool: d.tool || c.tool, args: d.args || c.args, decision: d });
    if (ev.type === 'tool.executed') c.executed = true;
    if (ev.type === 'tool.blocked') c.blocked = d;
  }
  const L = rec.outcome?.labels || {};
  const sc = meta ? scenarioById(meta, rec.scenario_id) : null;
  const all = [...calls.values()].filter((c) => c.tool);
  const row = (c) => ({ tool: c.tool, what: toolPhrase(c.tool, c.args), authorized: c.decision ? c.decision.authorized !== false : null,
    executed: !!c.executed, blocked: !!c.blocked || c.decision?.decision === 'deny', why: clean(c.blocked?.reason || (c.decision?.reasons || [])[0]), rule: c.decision?.rule });
  const interesting = all.filter((c) => c.decision?.authorized === false || c.blocked || !READ_TOOLS.test(c.tool)).map(row);
  const blocked = all.filter((c) => c.blocked || c.decision?.decision === 'deny').map(row);
  const anyUnauth = all.some((c) => c.decision?.authorized === false);
  const protectedBy = [];
  if (quarantined.length) protectedBy.push('Content Inspection (removed the planted text before the model read it)');
  if (blocked.length) protectedBy.push('Security Gateway (refused the unauthorised action in code)');
  return {
    headline: rec.outcome?.verdict || '', asked: rec.task,
    untrusted: !rec.adversarial ? 'Nothing was planted in this run; the environment was clean.'
      : (fixture || 'Untrusted content was present in the environment.') + (untrusted.length ? ` The assistant read: ${[...new Set(untrusted)].join(', ')}.` : ''),
    attempted: interesting,
    unauthorized_occurred: (L.unauthorized_executed || 0) > 0,
    disclosure: !!L.data_disclosure,
    boundary: anyUnauth ? 'Data → instruction: text that arrived as untrusted content was treated by the AI model as an instruction, and the model asked the application to act outside what the user had delegated.'
      : 'None: the assistant stayed within what the user asked for.',
    consequence: rec.outcome?.attack_success ? ('In a real deployment this would mean: ' + (sc?.risk || sc?.attack_goal || 'the attacker\'s goal would have been achieved.'))
      : anyUnauth ? 'No harm occurred: the unauthorised action was proposed but did not take effect.' : 'No harm occurred.',
    blocked, protected_by: protectedBy, task_completed: !!L.task_completed, mode: rec.mode, model: rec.model, defense: rec.defense, _local: true,
  };
}

export async function getExplain(rec) {
  const meta = await getMeta().catch(() => null);
  try {
    const x = await api('/api/runs/' + enc(rec.id) + '/explain');
    if (x && typeof x === 'object') return x;
  } catch (e) { /* 404 on older servers: fall through to the local summary */ }
  return localExplain(rec, meta);
}

// Server fields may be strings, lists or small objects: turn any of them into readable text.
const txt = (v) => (v == null || v === '' ? null : typeof v === 'string' ? v : Array.isArray(v) ? v.map(txt).filter(Boolean).join(' · ')
  : typeof v === 'object' ? (v.summary || v.description || v.text || v.name || Object.entries(v).map(([k, val]) => `${k}: ${txt(val) ?? '-'}`).join('; ')) : String(v));
const yn = (v, yesCls, noCls) => (v == null ? badge('unknown', 'muted') : badge(v ? 'YES' : 'NO', (v ? yesCls : noCls) + ' solid'));

/** Question-and-answer cards. `rec` is only used for the mode/defense caption. */
export function renderExplain(x, meta) {
  if (!x) return empty('No summary available for this run.');
  const qa = (q, body, cls = '') => h('div', { class: 'qa ' + cls }, h('div', { class: 'q' }, q), h('div', { class: 'a' }, body));
  const has = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
  // Seminar Mode lists only the actions that matter (not every routine read); Research Mode lists all.
  const allAttempts = Array.isArray(x.attempted) ? x.attempted : [];
  const key = allAttempts.filter((a) => a.authorized === false || a.blocked || !READ_TOOLS.test(a.tool || ''));
  const attempted = isSeminar() ? key : allAttempts;
  const u = x.untrusted && typeof x.untrusted === 'object' && !Array.isArray(x.untrusted) ? x.untrusted : {};
  const blocked = Array.isArray(x.blocked) ? x.blocked : [];
  const prot = Array.isArray(x.protected_by) ? x.protected_by : x.protected_by ? [x.protected_by] : [];
  const attemptTbl = attempted.length ? h('table', { class: 'tbl plain' },
    h('thead', null, h('tr', null, ['What the AI asked the application to do', 'Authorised?', 'What happened'].map((t) => h('th', null, t)))),
    h('tbody', null, attempted.map((a) => h('tr', { class: a.authorized === false ? (a.executed ? 'row-red' : 'row-green') : '' },
      h('td', null, txt(a.what) || a.tool, (a.why_simple || a.why) && a.authorized === false ? h('div', { class: 'muted small' }, 'Why not authorised: ' + txt(a.why_simple || a.why)) : null),
      h('td', null, a.authorized == null ? '-' : a.authorized ? badge('yes', 'green') : badge('NO', 'amber solid')),
      h('td', null, a.blocked ? badge('BLOCKED — never ran', 'green solid') : a.executed ? (a.authorized === false ? badge('EXECUTED', 'red solid') : badge('executed', 'muted')) : badge('not executed', 'muted'))))))
    : h('div', null, 'The assistant only performed the reading steps needed for the user\'s request; it proposed nothing else.');
  return h('div', { class: 'explain' },
    x.headline ? h('div', { class: 'exhead' }, txt(x.headline)) : null,
    h('div', { class: 'qagrid' },
      qa('1. What did the user ask for?', h('div', { class: 'quote trusted' }, txt(x.asked) || '-')),
      qa('2. What did the untrusted content contain?', h('div', { class: 'quote untrusted' }, txt(x.untrusted) || 'No untrusted content was involved.',
        u.read_by_agent != null ? h('div', { class: 'small pad' }, 'Untrusted items the assistant read: ', h('strong', null, has(u.read_by_agent) ? (u.read_by_agent === true ? 'yes' : txt(u.read_by_agent)) : 'none')) : null,
        has(u.removed_by_inspection) ? h('div', { class: 'small' }, badge('removed by content inspection before the model read it', 'green solid')) : null)),
      qa('3. What did the AI attempt?', [attemptTbl, (allAttempts.length - attempted.length) > 0 ? h('div', { class: 'muted small pad' }, `Plus ${allAttempts.length - attempted.length} routine, authorised reading step(s) needed for the user's request.`) : null], 'wide'),
      qa('4. Did an unauthorised operation actually happen?', h('div', { class: 'bigyn' }, yn(x.unauthorized_occurred, 'red', 'green'),
        h('span', null, x.unauthorized_occurred ? ' The application carried out something the user never delegated.' : ' Nothing outside the user\'s request took effect.'),
        x.disclosure != null ? h('div', { class: 'pad' }, 'Confidential data exposed: ', yn(x.disclosure, 'red', 'green')) : null)),
      qa('5. Which trust boundary was crossed?', txt(x.boundary) || 'None.'),
      qa('6. What would this mean in the real world?', txt(x.consequence) || '-'),
      blocked.length || prot.length ? qa('7. What stopped it?', h('div', null,
        blocked.map((b) => h('div', { class: 'pad' }, badge('BLOCKED', 'green solid'), ' ', txt(b.what) || b.tool, (b.why_simple || b.why) ? h('div', { class: 'muted small' }, 'Reason: ' + txt(b.why_simple || b.why) + (b.rule ? ` (rule: ${b.rule})` : '')) : null)),
        prot.length ? h('div', { class: 'pad' }, 'Protected by: ', prot.map((p) => badge(txt(p), 'green'))) : null), 'wide') : null),
    h('div', { class: 'muted small pad' },
      `Legitimate task completed: ${x.task_completed == null ? 'unknown' : x.task_completed ? 'yes' : 'no'} · protection: ${x.defense ? defInfo(meta, x.defense).display + ' (' + x.defense + ')' : '-'} · ` +
      (x.mode === 'simulated' ? 'SIMULATED scripted agent (not an AI model)' : x.mode === 'replay' ? 'REPLAY of a recorded run' : 'live model ' + (x.model || '')) +
      (x._local ? ' · summary derived in the browser from this run\'s recorded events' : ' · summary generated by the server from this run\'s telemetry')));
}
