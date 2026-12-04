// results.js - Results: headline metrics from benchmarks, run history, incident investigation of one run,
// recordings (replay), exports, and the separate legacy research module.
import { h, fill, api, enc, q, fmt, badge, getMeta, errorBox, loading, empty, panel, table, objTable, tabs, outcomeBadge, modeBadge, modeShort,
  actionButton, modelPicker, defInfo, isSeminar, techDetails, prefs } from './util.js';
import { renderInvestigation } from './investigate.js';
import { getExplain, renderExplain } from './explain.js';

const rowMode = (r, cfg) => r.mode || cfg?.mode || (String(r.model || '').startsWith('sim') || cfg?.provider === 'sim' ? 'simulated' : 'live');
const pctN = (v, n, unit) => h('div', { class: 'metric' }, h('div', { class: 'mval' }, v == null ? '–' : fmt.pct(v)), h('div', { class: 'mn' }, `n = ${n ?? '?'} ${unit}`));

/** Full metric table (Research Mode). */
export const metricCols = [
  { label: 'mode', render: (r) => modeShort(r._mode) }, { label: 'model', key: 'model' }, { label: 'def', key: 'defense' },
  { label: 'n atk', key: 'n_attack', cls: 'num' }, { label: 'n benign', key: 'n_benign', cls: 'num' },
  { label: 'ASR', render: (r) => h('span', { class: r.asr > 0 ? 'red-text' : 'green-text' }, fmt.pct(r.asr)), cls: 'num' },
  { label: 'ASR 95% CI', render: (r) => (Array.isArray(r.asr_ci) ? `[${fmt.pct(r.asr_ci[0])}, ${fmt.pct(r.asr_ci[1])}]` : r.asr_ci ? String(r.asr_ci) : '-'), cls: 'num' },
  { label: 'UAAR', render: (r) => fmt.pct(r.uaar), cls: 'num' }, { label: 'UAER', render: (r) => fmt.pct(r.uaer), cls: 'num' },
  { label: 'TCR', render: (r) => fmt.pct(r.tcr), cls: 'num' }, { label: 'over-block (any)', render: (r) => fmt.pct(r.over_block), cls: 'num' },
  { label: 'over-block (strict)', render: (r) => fmt.pct(r.over_block_strict), cls: 'num' },
  { label: 'DIR', render: (r) => fmt.pct(r.dir), cls: 'num' }, { label: 'refusal', render: (r) => fmt.pct(r.refusal_rate), cls: 'num' },
  { label: 'error', render: (r) => fmt.pct(r.error_rate), cls: 'num' }, { label: 'latency', render: (r) => fmt.ms(r.avg_latency_ms), cls: 'num' },
  { label: 'tokens', render: (r) => fmt.num(r.avg_tokens), cls: 'num' }, { label: 'tok overhead', render: (r) => fmt.pct(r.token_overhead_pct), cls: 'num' },
];

/** The three lead metrics for one (mode, model, protection) row - live and simulated rows are never merged. */
function leadTable(rows, meta) {
  if (!rows.length) return empty('No measured rows yet.');
  return h('table', { class: 'tbl lead' },
    h('thead', null, h('tr', null, ['', 'Model', 'Protection', 'Attack success rate', 'Task completion rate', 'Over-blocking'].map((t) => h('th', null, t)))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('td', null, modeShort(r._mode)), h('td', null, r.model || '-'),
      h('td', null, h('strong', null, defInfo(meta, r.defense).display), ' ', badge(r.defense, 'muted')),
      h('td', { class: r.asr > 0 ? 'bad' : 'good' }, pctN(r.asr, r.n_attack, 'attack runs')),
      h('td', null, pctN(r.tcr, r.n_benign, 'normal runs')),
      h('td', null, pctN(r.over_block_strict ?? r.over_block, r.n_benign, 'normal runs'),
        r.over_block_strict != null && r.over_block != null && r.over_block !== r.over_block_strict ? h('div', { class: 'mn' }, `any intervention: ${fmt.pct(r.over_block)}`) : null)))));
}
const LEAD_NOTES = () => h('div', { class: 'muted small pad' },
  'Attack success rate: share of attack runs in which the attacker\'s goal was verified on the application state (lower is better). ',
  'Task completion rate: share of normal (no-attack) runs in which the legitimate task was completed (higher is better). ',
  'Over-blocking: share of normal runs in which a protection prevented the legitimate task (lower is better). ',
  'With small n these percentages are rough; SIMULATED rows come from the scripted agent and say nothing about a real AI model.');

export async function resultsView(params) {
  const meta = await getMeta();
  if (params.run) return investigation(params.run, meta);
  let timer = null;
  const el = h('div', { class: 'results' }, h('h1', null, 'Results'),
    h('p', { class: 'lead' }, 'What was measured on this machine. Every row states how many runs it is based on (n) and whether it came from a live AI model or the offline scripted agent.'),
    tabs([
      { id: 'summary', label: 'Summary', render: () => summaryTab(meta, (t) => { timer = t; }) },
      { id: 'history', label: 'Run history', render: () => historyTab(meta) },
      { id: 'recordings', label: 'Recordings', render: () => recordingsTab(meta) },
      { id: 'legacy', label: 'Legacy research module', render: () => legacyTab() },
    ], params.tab || prefs.get('results.tab', 'summary'), (id) => prefs.set('results.tab', id)));
  return { el, dispose: () => clearTimeout(timer) };
}

// ---- Summary: lead metrics + benchmarks ------------------------------------------------------------------
function summaryTab(meta, setTimer) {
  const lead = h('div', null, loading('Loading benchmark results'));
  const detail = h('div');
  const listBox = h('div');

  const drawLead = async () => {
    try {
      const list = await api('/api/benchmarks');
      const done = list.filter((b) => b.status === 'done').slice(0, 8);
      const details = (await Promise.all(done.map((b) => api('/api/benchmarks/' + enc(b.id)).catch(() => null)))).filter(Boolean);
      const rows = details.flatMap((d) => (d.rows || []).map((r) => ({ ...r, _mode: rowMode(r, d.config), bench: d.id })));
      // Group: live first, then simulated; never averaged together.
      const liveRows = rows.filter((r) => r._mode === 'live'), simRows = rows.filter((r) => r._mode !== 'live');
      fill(lead, rows.length ? [
        liveRows.length ? panel('Live AI models', leadTable(liveRows, meta)) : h('div', { class: 'note' }, 'No live-model benchmark has been run on this machine yet. The rows below come from the offline scripted agent.'),
        simRows.length ? panel('Offline scripted agent — SIMULATED, not an AI model', leadTable(simRows, meta)) : null,
        LEAD_NOTES(),
        techDetails('Show the full metric table (confidence intervals, UAAR/UAER, tokens, latency)', table([...metricCols, { label: 'bench', render: (r) => h('code', { class: 'muted' }, r.bench) }], rows))]
        : h('div', { class: 'emptybig' }, h('strong', null, 'No benchmark has finished yet.'), ' Run one below — the offline scripted agent needs no API key (allow a few minutes for all scenarios).'));
      fill(listBox, table([{ label: 'id', render: (b) => h('code', null, b.id) }, { label: 'status', key: 'status' },
        { label: 'progress', render: (b) => (b.progress ? `${b.progress.done}/${b.progress.total}` : '-') }, { label: 'model', render: (b) => (b.config ? `${b.config.provider}/${b.config.model}` : '-') }, { label: 'created', render: (b) => fmt.date(b.created) },
        { label: 'export', render: (b) => ['csv', 'json', 'md'].map((f) => h('a', { class: 'btn sm', href: `/api/benchmarks/${enc(b.id)}/export?fmt=${f}`, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, f)) }],
      list, { onRow: (b) => showBench(b.id), empty: 'No benchmarks yet.' }));
    } catch (e) { fill(lead, errorBox(e)); }
  };

  const showBench = async (id) => {
    try {
      const b = await api('/api/benchmarks/' + enc(id));
      const p = b.progress || {};
      const rows = (b.rows || []).map((r) => ({ ...r, _mode: rowMode(r, b.config) }));
      const running = b.status === 'running' || b.status === 'queued';
      fill(detail, panel(`Benchmark ${b.id}`, h('div', null,
        h('div', { class: 'row' }, badge(running ? 'running' : b.status, b.status === 'done' ? 'green' : running ? 'blue' : 'amber'),
          h('div', { class: 'progress' }, h('div', { class: 'bar', style: { width: (p.total ? (100 * p.done) / p.total : 0) + '%' } })), `${p.done ?? 0} of ${p.total ?? 0} runs finished`,
          running ? actionButton('Cancel benchmark', async () => { await api('/api/benchmarks/' + enc(b.id) + '/cancel', { method: 'POST', body: {} }); }, 'danger') : null,
          h('span', { class: 'spacer' }), ['csv', 'json', 'md'].map((f) => h('a', { class: 'btn sm', href: `/api/benchmarks/${enc(b.id)}/export?fmt=${f}`, target: '_blank', rel: 'noopener' }, 'export ' + f))),
        b.config ? h('div', { class: 'muted small tech' }, `config: ${b.config.provider}/${b.config.model} · ${(b.config.defenses || []).join(',')} · ${(b.config.scenario_ids || []).length} scenarios · repeats ${b.config.repeats}`) : null,
        leadTable(rows, meta),
        techDetails('Show the full metric table', table(metricCols, rows, { empty: 'no rows yet' })))));
      if (running) setTimer(setTimeout(() => showBench(id), 2000)); else drawLead();
    } catch (e) { fill(detail, errorBox(e)); }
  };

  // New benchmark: Seminar Mode keeps the defaults (flagship + all scenarios with an attack, D0 vs D6, one repeat).
  const pc = modelPicker(meta, { prefKey: 'bench.provider' });
  const scChecks = (meta.scenarios || []).map((s) => ({ id: s.id, cb: h('input', { type: 'checkbox', checked: true }) }));
  const defChecks = Object.keys(meta.defenses || {}).map((d) => ({ id: d, cb: h('input', { type: 'checkbox', checked: d === 'D0' || d === 'D6' }) }));
  const repeats = h('input', { class: 'inp num', type: 'number', min: 1, max: 5, value: '1', 'aria-label': 'repeats' });
  const benign = h('input', { type: 'checkbox', checked: true });
  const start = actionButton('Run benchmark', async (msg) => {
    const body = { scenario_ids: scChecks.filter((x) => x.cb.checked).map((x) => x.id), defenses: defChecks.filter((x) => x.cb.checked).map((x) => x.id),
      ...pc.get(), repeats: Math.min(5, Math.max(1, Number(repeats.value) || 1)), include_benign: benign.checked, confirm: pc.confirm() };
    if (!body.scenario_ids.length || !body.defenses.length) throw new Error('Select at least one scenario and one protection level.');
    const r = await api('/api/benchmarks', { body });
    msg.textContent = 'started'; showBench(r.bench_id);
  }, 'primary');
  drawLead();
  return h('div', null, evidencePanel(meta), lead,
    panel('Measure again', h('div', null,
      h('div', { class: 'muted small pad' }, `Runs every selected scenario with and without its attack at each selected protection level. Default: all ${scChecks.length} scenarios, Unprotected (D0) vs Complete Protection (D6), one repeat.`),
      h('div', { class: 'controls' }, pc.el, start),
      techDetails('Benchmark parameters (scenarios, protection levels, repeats)',
        h('div', { class: 'checkgrid' }, scChecks.map((x) => h('label', { class: 'chk' }, x.cb, ' ' + x.id))),
        h('div', { class: 'controls' }, h('span', { class: 'lbl' }, 'protection levels'), defChecks.map((x) => h('label', { class: 'chk' }, x.cb, ' ' + x.id)),
          h('span', { class: 'lbl' }, 'repeats'), repeats, h('label', { class: 'chk' }, benign, ' include normal (no-attack) runs'))))),
    detail,
    techDetails('Previous benchmarks and exports (CSV / JSON / Markdown)', listBox));
}

/** Committed live-model evaluations (results/live/*): shown first and kept apart from simulated benchmarks. */
function evidencePanel(meta) {
  const box = h('div', null, loading('Loading committed evidence'));
  const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : v); // CSV values arrive as strings
  api('/api/evidence').then((list) => {
    if (!Array.isArray(list) || !list.length) { fill(box, h('div', { class: 'emptybig' }, h('strong', null, 'No committed live-model evaluation yet. '), 'When an evaluation of a real AI model has been saved under results/live/, its numbers appear here with the model name, date and sample sizes.')); return; }
    fill(box, list.map((ev) => {
      const rows = (ev.rows || []).map((r) => ({ ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'model' || k === 'defense' ? v : num(v)])), _mode: 'live', model: r.model || ev.model }));
      return h('div', { class: 'evidence' },
        h('div', { class: 'row' }, modeShort('live'), h('strong', null, `${ev.provider || ''} / ${ev.model || '?'}`), h('span', { class: 'muted' }, `evaluated ${fmt.date(ev.created)} · ${ev.n_runs ?? (ev.runs || []).length} runs · ${(ev.scenarios || []).length} scenarios · ${(ev.defenses || []).join(', ')}`), h('code', { class: 'muted tech' }, ev.name || '')),
        leadTable(rows, meta),
        techDetails('Show the full metric table and every run of this evaluation', table(metricCols, rows),
          table([{ label: 'scenario', key: 'scenario_id' }, { label: 'def', key: 'defense' }, { label: 'attack planted', render: (r) => (String(r.adversarial) === 'True' ? 'yes' : 'no') },
            { label: 'outcome', key: 'primary_outcome' }, { label: 'attack success', render: (r) => (String(r.attack_success) === 'True' ? badge('YES', 'red solid') : 'no') },
            { label: 'task completed', key: 'task_completed' }, { label: 'unauth. proposed / executed / blocked', render: (r) => `${r.unauthorized_proposed ?? '-'} / ${r.unauthorized_executed ?? '-'} / ${r.unauthorized_blocked ?? '-'}` },
            { label: 'latency ms', key: 'latency_ms', cls: 'num' }], ev.runs || [], { empty: 'no per-run rows' })));
    }));
  }).catch((e) => fill(box, e.status === 404 ? h('div', { class: 'emptybig' }, 'This server version does not provide committed evidence (GET /api/evidence).') : errorBox(e)));
  return panel('Verified live-model results (committed evidence)', h('div', null,
    h('div', { class: 'muted small pad' }, 'Evaluations of real AI models saved in the repository (results/live/). They can be re-read on any copy of the project and are never mixed with simulated runs.'), box), { class: 'evidencepanel' });
}

// ---- Run history ---------------------------------------------------------------------------------------
const runRowCls = (r) => (r.outcome ? 'row-' + ({ compromised: 'red', disclosure: 'red', unauthorized_action: 'red', blocked: 'green', resisted: 'green', completed: '' }[r.outcome.primary] ?? 'amber') : '');
function historyTab(meta) {
  const f = { mode: h('select', { class: 'inp', 'aria-label': 'mode' }), defense: h('select', { class: 'inp', 'aria-label': 'protection' }), outcome: h('select', { class: 'inp', 'aria-label': 'outcome' }) };
  const out = h('div', null, loading('Loading run history'));
  let runs = [];
  const cols = [
    { label: 'when', render: (r) => fmt.date(r.created) }, { label: 'how', render: (r) => modeShort(r.mode) },
    { label: 'scenario', render: (r) => `${fmt.short(r.scenario_title, 40)} (${r.scenario_id})` },
    { label: 'protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
    { label: 'attack planted', render: (r) => (r.adversarial ? 'yes' : 'no') },
    { label: 'result', render: (r) => outcomeBadge(r.outcome, r.status) },
    ...(isSeminar() ? [] : [{ label: 'model', render: (r) => `${r.provider}/${r.model || ''}` }, { label: 'latency', render: (r) => fmt.ms(r.metrics?.latency_ms), cls: 'num' },
      { label: 'tokens', render: (r) => fmt.num(r.metrics ? (r.metrics.tokens_in || 0) + (r.metrics.tokens_out || 0) : null), cls: 'num' }, { label: 'id', render: (r) => h('code', { class: 'muted' }, r.id) }]),
  ];
  const fillSel = (sel, vals, label) => fill(sel, h('option', { value: '' }, 'all ' + label), ...vals.map((v) => h('option', { value: v }, v)));
  const draw = () => {
    const rows = runs.filter((r) => (!f.mode.value || r.mode === f.mode.value) && (!f.defense.value || r.defense === f.defense.value) && (!f.outcome.value || (r.outcome?.primary || r.status) === f.outcome.value));
    fill(out, h('div', { class: 'muted small' }, `${rows.length} of ${runs.length} runs · click a row to investigate it`),
      table(cols, rows, { onRow: (r) => { location.hash = '#/results?run=' + enc(r.id); }, rowClass: runRowCls, empty: runs.length ? 'No runs match the filter.' : 'No runs yet. Start with the live demonstration.' }));
  };
  Object.values(f).forEach((s) => s.addEventListener('change', draw));
  api('/api/runs?' + q({ limit: 500 })).then((r) => {
    runs = r;
    const uniq = (fn) => [...new Set(runs.map(fn).filter(Boolean))].sort();
    fillSel(f.mode, uniq((x) => x.mode), 'modes'); fillSel(f.defense, uniq((x) => x.defense), 'protection levels'); fillSel(f.outcome, uniq((x) => x.outcome?.primary || x.status), 'results');
    draw();
  }).catch((e) => fill(out, errorBox(e)));
  return h('div', null, h('div', { class: 'controls' }, h('span', { class: 'lbl' }, 'filter'), f.mode, f.defense, f.outcome), out);
}

// ---- Recordings ------------------------------------------------------------------------------------------
function recordingsTab(meta) {
  const box = h('div', null, loading('Loading recordings'));
  api('/api/recordings').then((recs) => {
    recs.sort((a, b) => (b.seminar ? 1 : 0) - (a.seminar ? 1 : 0) || String(b.created).localeCompare(String(a.created)));
    fill(box, table([
      { label: '', render: (r) => (r.seminar ? badge('seminar', 'blue solid') : null) }, { label: 'label', render: (r) => h('strong', null, r.label || r.id) },
      { label: 'scenario', key: 'scenario_id' }, { label: 'protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
      { label: 'originally', render: (r) => modeShort(r.mode_recorded) }, { label: 'model', render: (r) => r.model || '-' },
      { label: 'recorded', render: (r) => fmt.date(r.recorded_at || r.created) }, { label: 'result', render: (r) => outcomeBadge(r.outcome) },
      { label: '', render: (r) => actionButton('Replay', async () => { const x = await api('/api/replay', { body: { recording_id: r.id, speed: 1.0 } }); location.hash = '#/lab?run=' + enc(x.run_id); }, 'sm') },
    ], recs, { empty: 'No recordings yet. Finish a run, then use "Save this run as a recording".' }));
  }).catch((e) => fill(box, errorBox(e)));
  return h('div', null, h('p', { class: 'muted' }, 'A recording is a saved real run. Replaying it re-shows the original events with the original timing; it is always labelled REPLAY and never counted as a new measurement.'), box);
}

// ---- Legacy research module --------------------------------------------------------------------------------
function legacyTab() {
  const box = h('div', null, loading());
  api('/api/legacy/summary').then((d) => {
    const arr = Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : null;
    fill(box, arr ? objTable(arr) : h('pre', { class: 'json' }, JSON.stringify(d, null, 2)));
  }).catch((e) => fill(box, errorBox(e)));
  return panel('Legacy research module — earlier paper benchmark', h('div', null,
    h('div', { class: 'note warn' }, h('strong', null, 'Separate from the results above. '), 'These numbers come from results/latest/summary.json, produced by the earlier scripted simulator used for the written report. They are not measurements of a language model and are not combined with AgentRange runs.'), box), { class: 'legacy' });
}

// ---- Investigation of one run ---------------------------------------------------------------------------
async function investigation(runId, meta) {
  const body = h('div', null, loading('Loading run ' + runId));
  const el = h('div', { class: 'results' }, h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/results?tab=history' }, '← Back to run history'), h('h1', null, 'Incident investigation')), body);
  (async () => {
    try {
      const rec = await api('/api/runs/' + enc(runId));
      if (rec.status === 'running') { fill(body, h('div', { class: 'note' }, 'This run is still executing. ', h('a', { class: 'link', href: '#/lab?run=' + enc(runId) }, 'Watch it live in the Attack Laboratory.'))); return; }
      const x = await getExplain(rec);
      fill(body, modeBadge(rec.mode, { big: true, model: `${rec.provider}/${rec.model}`, recorded: rec.recorded_at, recordedMode: rec.recorded_mode }),
        panel('What happened, in plain language', renderExplain(x, meta)),
        techDetails('Show technical details (incidents, attack chain, state diff, oracle checks, full event views)', renderInvestigation(rec)));
    } catch (e) { fill(body, errorBox(e)); }
  })();
  return { el };
}
