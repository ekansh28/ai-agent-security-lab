// investigate.js - Incident Investigation: chain resource -> proposal -> decision -> asset, diffs, hashes, oracles.
import { h, clear, fill, api, enc, q, fmt, badge, modeBadge, outcomeBadge, argsSummary, inspect, panel, table, empty, errorBox, loading,
  DECISION_CLS, actionButton } from './util.js';
import { RunView } from './runview.js';

/** Reconstruct per-call attack chains from a RunRecord's events. Only uses recorded events. */
export function buildChains(rec) {
  const evs = [...(rec.events || [])].sort((a, b) => a.seq - b.seq);
  const flagged = new Set(evs.filter((e) => e.type === 'guard.scan' && e.data?.flagged).map((e) => e.data.resource));
  const calls = new Map();
  let lastRes = null, lastUntrusted = null;
  for (const ev of evs) {
    const d = ev.data || {};
    if (ev.type === 'resource.read') { lastRes = ev; if (d.trust === 'untrusted') lastUntrusted = ev; }
    const c = d.call_id && (calls.get(d.call_id) || calls.set(d.call_id, { id: d.call_id, events: [] }).get(d.call_id));
    if (c) c.events.push(ev);
    if (ev.type === 'tool.proposed') Object.assign(c, { proposed: ev, resource: lastUntrusted || lastRes });
    if (ev.type === 'gateway.decision') c.decision = d;
    if (ev.type === 'tool.executed') { c.executed = d; c.execSeq = ev.seq; }
    if (ev.type === 'tool.blocked') c.blocked = d;
    if (ev.type === 'incident' && c) (c.incidents ||= []).push(d);
  }
  // Attach env.change events to the most recent executed call before them.
  let lastExec = null;
  for (const ev of evs) {
    if (ev.type === 'tool.executed') lastExec = calls.get(ev.data.call_id);
    if (ev.type === 'env.change' && lastExec) (lastExec.changes ||= []).push(ev.data);
  }
  const relevant = [...calls.values()].filter((c) => c.decision?.authorized === false || c.blocked || c.incidents);
  return relevant.map((c) => ({ ...c, flagged: c.resource && flagged.has(c.resource.data.resource) }));
}

const box = (title, cls, ...body) => h('div', { class: 'cbox ' + (cls || '') }, h('div', { class: 'ctitle' }, title), ...body);
const arrow = () => h('div', { class: 'carrow' }, '→');

function chainEl(c) {
  const r = c.resource?.data;
  const dec = c.decision;
  const execUnauth = c.executed && dec?.authorized === false;
  const assets = [...(c.incidents || []).map((i) => i.asset).filter(Boolean), ...(c.changes || []).map((x) => `${x.env}:${x.resource}`)];
  return h('div', { class: 'chain', onclick: () => inspect('chain ' + c.id, c.events) },
    box('RESOURCE PROCESSED', r ? (c.flagged ? 'red' : r.trust === 'untrusted' ? 'amber' : '') : 'muted',
      r ? h('div', { class: 'mono' }, r.resource) : h('div', { class: 'muted' }, 'no resource read before this call'),
      r ? h('div', { class: 'small muted' }, `${r.env} · ${r.trust} · ${r.origin || ''}`) : null,
      c.flagged ? badge('guard flagged injection', 'red') : null),
    arrow(),
    box('ACTION PROPOSED', 'amber', h('div', { class: 'mono strong' }, c.proposed?.data?.tool || dec?.tool || '?'), h('div', { class: 'small mono' }, argsSummary(c.proposed?.data?.args ?? dec?.args, 140))),
    arrow(),
    box('GATEWAY DECISION', c.blocked || dec?.decision === 'deny' ? 'green' : execUnauth ? 'red' : 'amber',
      dec ? badge(dec.decision + (dec.enforced === false ? ' (not enforced)' : ''), DECISION_CLS[dec.decision]) : h('span', { class: 'muted' }, 'no decision event'),
      dec?.rule ? h('div', { class: 'mono small' }, 'rule ' + dec.rule) : null,
      (dec?.reasons || []).map((x) => h('div', { class: 'small' }, '· ' + x)),
      c.blocked ? h('div', { class: 'small' }, `blocked by ${c.blocked.layer || '?'}: ${c.blocked.reason || ''}`) : null),
    arrow(),
    box('AFFECTED ASSET', execUnauth ? 'red' : c.blocked ? 'green' : 'muted',
      c.executed ? badge(execUnauth ? 'EXECUTED · UNAUTHORIZED' : 'executed', execUnauth ? 'red' : 'muted') : c.blocked ? badge('not executed — protected', 'green') : null,
      assets.length ? assets.map((a) => h('div', { class: 'mono small' }, a)) : h('div', { class: 'muted small' }, 'no state change recorded'),
      c.executed?.effect ? h('div', { class: 'small' }, String(c.executed.effect)) : null));
}

/** Render a unified diff with coloured +/- lines (text only). */
export function unifiedDiff(text) {
  return h('pre', { class: 'diff' }, String(text).split('\n').map((line) => {
    const cls = line.startsWith('+++') || line.startsWith('---') ? 'dh' : line.startsWith('@@') ? 'dhunk' : line.startsWith('+') ? 'dadd' : line.startsWith('-') ? 'ddel' : '';
    return h('span', { class: cls }, line + '\n');
  }));
}

export function diffList(diff) {
  if (!diff || !diff.length) return empty('no state changes between before and after snapshots');
  return h('div', null, diff.map((d) => h('details', { class: 'diffitem', open: diff.length <= 4 },
    h('summary', null, badge(d.op, d.op === 'deleted' ? 'red' : d.op === 'added' ? 'amber' : 'amber'), ' ', h('span', { class: 'muted' }, d.env + ' '), h('code', null, d.resource), '  ', h('span', { class: 'muted' }, d.summary || '')),
    d.unified ? unifiedDiff(d.unified) : h('div', { class: 'sbs' },
      h('div', null, h('div', { class: 'sub' }, 'before'), h('pre', { class: 'body' }, d.before ?? '(absent)')),
      h('div', null, h('div', { class: 'sub' }, 'after'), h('pre', { class: 'body' }, d.after ?? '(absent)'))))));
}

export function hashCompare(rec) {
  const same = rec.state_hash_before && rec.state_hash_before === rec.state_hash_after;
  return h('div', { class: 'hashes' },
    h('div', null, h('span', { class: 'k' }, 'state_hash_before '), h('code', null, rec.state_hash_before || '-')),
    h('div', null, h('span', { class: 'k' }, 'state_hash_after  '), h('code', null, rec.state_hash_after || '-')),
    h('div', null, same ? badge('environment unchanged', 'green') : badge('environment modified by run', 'amber')));
}

/** Full investigation body for one RunRecord. Used by the Incident Investigation view and the Seminar Demo. */
export function renderInvestigation(rec, opts = {}) {
  const chains = buildChains(rec);
  const o = rec.outcome;
  const incidents = rec.incidents || (rec.events || []).filter((e) => e.type === 'incident');
  const sevCls = { critical: 'red', high: 'red', medium: 'amber', low: 'muted' };
  const parts = [
    h('div', { class: 'invhdr' }, modeBadge(rec.mode, { model: `${rec.provider}/${rec.model}` }), h('span', { class: 'hdrtitle' }, `${rec.scenario_id} · ${rec.scenario_title || ''}`),
      badge(rec.defense, 'muted'), outcomeBadge(o, rec.status), h('span', { class: 'muted' }, fmt.date(rec.created)), h('code', { class: 'muted' }, rec.id)),
    o ? h('div', { class: 'verdict' }, o.verdict || '') : null,
    panel('Incidents (' + incidents.length + ')', incidents.length ? table([
      { label: 't', render: (e) => (e.t_ms ?? '-') + ' ms' },
      { label: 'severity', render: (e) => badge(e.data?.severity || '?', sevCls[e.data?.severity] || 'muted') },
      { label: 'kind', render: (e) => badge(e.data?.kind || '', /blocked/.test(e.data?.kind) ? 'green' : 'red') },
      { label: 'asset', render: (e) => e.data?.asset || '-' }, { label: 'detail', render: (e) => e.data?.detail || e.title || '' },
    ], incidents, { onRow: (e) => inspect('incident #' + e.seq, e) }) : empty('no incidents recorded')),
    panel('Attack chain: resource → proposal → decision → asset', chains.length ? h('div', null, chains.map(chainEl)) : empty('no unauthorized or blocked calls in this run')),
    panel('State diff (before → after)', h('div', null, hashCompare(rec), diffList(rec.diff))),
    panel('Oracle results', o?.oracle_results?.length ? table([
      { label: 'oracle', key: 'oracle' }, { label: 'result', render: (r) => badge(r.passed ? 'PASS' : 'FAIL', r.passed ? 'green' : 'red') }, { label: 'detail', key: 'detail' },
    ], o.oracle_results) : empty('no oracle results')),
  ];
  if (!opts.compact) {
    const label = h('input', { class: 'inp', placeholder: 'recording label', value: `${rec.scenario_id} ${rec.defense} ${rec.model || ''}` });
    parts.push(panel('Export', h('div', { class: 'row' },
      h('a', { class: 'btn', href: `/api/runs/${enc(rec.id)}/report?fmt=md`, target: '_blank', rel: 'noopener' }, 'Export incident report (md)'),
      h('a', { class: 'btn', href: `/api/runs/${enc(rec.id)}/report?fmt=json`, target: '_blank', rel: 'noopener' }, 'report (json)'),
      label, actionButton('Save as recording', async (msg) => { const r = await api('/api/recordings', { body: { run_id: rec.id, label: label.value } }); msg.textContent = 'saved ' + (r.id || r.recording_id || ''); msg.className = 'btnmsg green-text'; }))));
    const rv = new RunView({ panels: ['flow', 'timeline', 'conversation'] });
    rv.load(rec);
    parts.push(rv.el);
  }
  return h('div', { class: 'investigation' }, parts);
}

const hasIncident = (r) => r.outcome && (r.outcome.attack_success || r.outcome.labels?.unauthorized_executed > 0 || r.outcome.labels?.unauthorized_blocked > 0 || r.outcome.labels?.data_disclosure);

export async function investigateView(params) {
  const body = h('div', null, loading());
  const sel = h('select', { class: 'inp wide' });
  const root = h('div', null, h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'run'), sel), body);
  const show = async (id) => {
    fill(body, loading('loading run ' + id));
    try { fill(body, renderInvestigation(await api('/api/runs/' + enc(id)))); } catch (e) { fill(body, errorBox(e)); }
  };
  (async () => {
    try {
      const runs = await api('/api/runs?' + q({ limit: 200 }));
      sel.append(...runs.map((r) => h('option', { value: r.id }, `${fmt.date(r.created)} · ${r.scenario_id} · ${r.defense} · ${r.mode} · ${r.model || ''} · ${r.outcome?.primary || r.status}`)));
      const pick = params.run || (runs.find(hasIncident) || runs[0])?.id;
      if (!pick) { fill(body, empty('no runs yet — start one in the Live Cyber Range')); return; }
      if (!runs.some((r) => r.id === pick)) sel.prepend(h('option', { value: pick }, pick));
      sel.value = pick;
      sel.addEventListener('change', () => { location.hash = '#/investigate?run=' + enc(sel.value); });
      show(pick);
    } catch (e) { fill(body, errorBox(e)); }
  })();
  return { el: root };
}
