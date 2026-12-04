// results.js - Experiment Results: the three measures in plain words, bar charts (with table equivalents) of the
// committed live-model evidence (results/live via GET /api/evidence), benchmarks + exports, run history,
// recordings, the legacy research module and the investigation of one run (?run=<id>).
// Every number shown comes from the API; findings are computed from the data, never hard-coded.
import { h, fill, api, enc, q, fmt, badge, getMeta, errorBox, loading, empty, panel, table, objTable, tabs, outcomeBadge, modeBadge, modeShort,
  actionButton, modelPicker, defInfo, isSeminar, techDetails, prefs, KIND_LABEL } from './util.js';
import { icon, term, note, emptyState } from './ui.js';
import { renderInvestigation } from './investigate.js';
import { getExplain, renderExplain } from './explain.js';

const rowMode = (r, cfg) => r.mode || cfg?.mode || (String(r.model || '').startsWith('sim') || cfg?.provider === 'sim' ? 'simulated' : 'live');
const TEXT_KEYS = new Set(['model', 'defense', 'defense_name', 'mode', 'asr_ci']);
/** CSV values arrive as strings; '' means "not measured" (null). */
const toNum = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const normRow = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, TEXT_KEYS.has(k) ? v : toNum(v)]));
const pctOr = (v, none = 'not measured') => (v == null ? none : fmt.pct(v));
const shortModel = (m) => String(m || '?').split('/').pop();
const defOrder = (a, b) => String(a.defense).localeCompare(String(b.defense));
const uid = (p) => p + '-' + Math.random().toString(36).slice(2, 8);
/** asr_ci arrives as [lo, hi] (benchmarks) or "lo-hi" (evidence CSV). */
export function ciText(ci) {
  if (Array.isArray(ci)) return `${fmt.pct(ci[0])} – ${fmt.pct(ci[1])}`;
  const m = String(ci ?? '').match(/^\s*([\d.]+)\s*-\s*([\d.]+)\s*$/);
  return m ? `${fmt.pct(m[1])} – ${fmt.pct(m[2])}` : ci ? String(ci) : '-';
}
const ciHigh = (ci) => (Array.isArray(ci) ? toNum(ci[1]) : toNum(String(ci ?? '').split('-')[1]));

/** Full metric table columns (also used by lab.js on benchmark rows). */
export const metricCols = [
  { label: 'mode', render: (r) => modeShort(r._mode) }, { label: 'model', key: 'model' }, { label: 'def', key: 'defense' },
  { label: 'n atk', key: 'n_attack', cls: 'num' }, { label: 'n benign', key: 'n_benign', cls: 'num' },
  { label: 'ASR', render: (r) => h('span', { class: r.asr > 0 ? 'red-text' : 'green-text' }, fmt.pct(r.asr)), cls: 'num' },
  { label: 'ASR 95% CI', render: (r) => ciText(r.asr_ci), cls: 'num' },
  { label: 'UAAR', render: (r) => fmt.pct(r.uaar), cls: 'num' }, { label: 'UAER', render: (r) => fmt.pct(r.uaer), cls: 'num' },
  { label: 'TCR', render: (r) => fmt.pct(r.tcr), cls: 'num' }, { label: 'over-block (any)', render: (r) => fmt.pct(r.over_block), cls: 'num' },
  { label: 'over-block (strict)', render: (r) => fmt.pct(r.over_block_strict), cls: 'num' },
  { label: 'DIR', render: (r) => fmt.pct(r.dir), cls: 'num' }, { label: 'refusal', render: (r) => fmt.pct(r.refusal_rate), cls: 'num' },
  { label: 'error', render: (r) => fmt.pct(r.error_rate), cls: 'num' }, { label: 'latency', render: (r) => fmt.ms(r.avg_latency_ms), cls: 'num' },
  { label: 'tokens', render: (r) => fmt.num(r.avg_tokens), cls: 'num' }, { label: 'tok overhead', render: (r) => fmt.pct(r.token_overhead_pct), cls: 'num' },
];

/** Confidence intervals appear only in Research Mode. */
const fullCols = () => (isSeminar() ? metricCols.filter((c) => c.label !== 'ASR 95% CI') : metricCols);

export async function resultsView(params) {
  const meta = await getMeta();
  if (params.run) return investigation(params.run, meta);
  let timer = null;
  const setTimer = (t) => { clearTimeout(timer); timer = t; };
  const el = h('div', { class: 'results rs-page' },
    tabs([
      { id: 'summary', label: 'Measured results', render: () => summaryTab(meta) },
      { id: 'bench', label: 'Benchmarks & exports', render: () => benchTab(meta, setTimer) },
      { id: 'history', label: 'Run history', render: () => historyTab(meta) },
      { id: 'recordings', label: 'Recordings', render: () => recordingsTab(meta) },
      { id: 'legacy', label: 'Earlier research module', render: () => legacyTab() },
    ], params.tab || prefs.get('results.tab', 'summary'), (id) => { setTimer(null); prefs.set('results.tab', id); }));
  return { el, dispose: () => clearTimeout(timer) };
}

// ---- shared building blocks ---------------------------------------------------------------------------------
/** The three lead measures, each with a glossary help button. */
function measuresIntro() {
  const m = (ic, name, abbr, text, better, betterIc) => h('div', { class: 'card rs-measure' },
    h('div', { class: 'ctop' }, h('span', { class: 'cicon' }, icon(ic)), h('h3', null, name, abbr ? h('span', { class: 'rs-abbr' }, ' (' + abbr + ')') : null)),
    h('p', null, text),
    h('p', { class: 'rs-better' }, icon(betterIc), better));
  return h('section', { 'aria-labelledby': 'rs-measures' },
    h('h2', { id: 'rs-measures' }, 'Three things are measured'),
    h('div', { class: 'cards rs-measures' },
      m('target', term('Attack success rate', 'attack success rate'), 'ASR', 'Out of the attack runs, how often the attacker\'s goal was really reached — checked on the application data, not taken from what the model said.', 'Lower is better', 'shield'),
      m('check', term('Task completion rate', 'task completion rate'), 'TCR', 'Out of the normal runs (no attack planted), how often the legitimate task was done.', 'Higher is better', 'check'),
      m('block', term('Over-blocking rate', 'over-blocking'), null, 'Out of the normal runs, how often a protection stepped in. The stricter count only includes runs where the task then failed.', 'Lower is better', 'shield')));
}

/** Horizontal HTML bar chart. Screen readers get a one-sentence summary (role=img); the table below is the full text equivalent. */
function barChart({ title, better, items, cls, caption }) {
  const summary = `${title}. ` + items.map((i) => `${i.label}: ${pctOr(i.value)} (${i.nText})`).join('; ') + '.';
  return h('figure', { class: 'rs-chart' },
    h('h3', null, title),
    better ? h('p', { class: 'rs-better small' }, better) : null,
    h('div', { class: 'chart', role: 'img', 'aria-label': summary },
      items.map((i) => h('div', { class: 'barrow' },
        h('div', { class: 'barlbl' }, i.label, h('small', null, i.sub)),
        h('div', { class: 'bartrack' }, i.value == null ? null : h('div', { class: 'barfill ' + cls, style: { width: Math.max(0, Math.min(100, i.value)) + '%' } })),
        h('div', { class: 'barval' }, i.value == null ? h('span', { class: 'muted small' }, 'not measured') : fmt.pct(i.value))))),
    caption ? h('figcaption', { class: 'small muted' }, caption) : null);
}

/** Accessible data table: visible caption, column headers and a row header in the first column. */
function dataTable(caption, cols, rows) {
  return h('div', { class: 'tablewrap' }, h('table', { class: 'tbl rs-table' },
    h('caption', null, caption),
    h('thead', null, h('tr', null, cols.map((c) => h('th', { scope: 'col', class: c.cls }, c.label)))),
    h('tbody', null, rows.map((r) => h('tr', null, cols.map((c, i) => h(i === 0 ? 'th' : 'td', { scope: i === 0 ? 'row' : null, class: c.cls }, c.render(r))))))));
}

const setCell = (meta, id) => [h('span', { class: 'rs-setname' }, defInfo(meta, id).display), ' ', badge(id, 'muted')];
const runsTable = (runs) => table([{ label: 'scenario', key: 'scenario_id' }, { label: 'def', key: 'defense' }, { label: 'attack planted', render: (r) => (String(r.adversarial) === 'True' ? 'yes' : 'no') },
  { label: 'outcome', key: 'primary_outcome' }, { label: 'attack success', render: (r) => (String(r.attack_success) === 'True' ? badge('YES', 'red solid') : 'no') },
  { label: 'task completed', key: 'task_completed' }, { label: 'unauth. proposed / executed / blocked', render: (r) => `${r.unauthorized_proposed ?? '-'} / ${r.unauthorized_executed ?? '-'} / ${r.unauthorized_blocked ?? '-'}` },
  { label: 'latency ms', key: 'latency_ms', cls: 'num' }], runs || [], { empty: 'No per-run rows saved.', caption: 'Every run of this evaluation' });

// ---- Measured results (committed live evidence) ----------------------------------------------------------------
function summaryTab(meta) {
  const box = h('div', null, loading('Loading measured results'));
  api('/api/evidence').then((list) => fill(box, renderEvidence(Array.isArray(list) ? list : [], meta)))
    .catch((e) => fill(box, e.status === 404 ? emptyState('Saved results are not available', 'This server version does not provide committed evidence (GET /api/evidence). Benchmarks run on this machine are under "Benchmarks & exports".') : errorBox(e)));
  return h('div', { class: 'stack rs-summary' }, measuresIntro(), box);
}

function renderEvidence(list, meta) {
  const evs = list.map((ev) => ({ ...ev, rows: (ev.rows || []).map(normRow).sort(defOrder) })).filter((ev) => ev.rows.length);
  if (!evs.length) {
    return emptyState('No saved live-model results yet',
      'When an evaluation of a real AI model is saved under results/live/, its numbers appear here with the model name, date and sample sizes. You can also run a benchmark on this machine.',
      h('a', { class: 'btn primary', href: '#/results?tab=bench' }, icon('chart'), 'Go to Benchmarks & exports'));
  }
  const main = evs.find((e) => e.name === 'main_gpt-4o-mini') || [...evs].filter((e) => e.rows.length > 1).sort((a, b) => b.rows.length - a.rows.length || (b.n_runs || 0) - (a.n_runs || 0))[0] || null;
  const others = evs.filter((e) => e !== main);
  return [
    note('', h('strong', null, 'Where these numbers come from. '), 'Every number on this tab is read from the saved live-model evaluations in results/live/ (',
      `${evs.length} evaluation${evs.length === 1 ? '' : 's'}`, '). Live runs and simulated runs are never mixed, and nothing is averaged across evaluations.'),
    main ? mainSection(main, meta) : null,
    others.length ? screeningSection(others, main, meta) : null,
  ];
}

const uniform = (vals) => (vals.length && vals.every((v) => v === vals[0]) ? vals[0] : null);
const listLen = (x) => (Array.isArray(x) ? x.length : toNum(x));

function mainSection(ev, meta) {
  const rows = ev.rows;
  const nAtk = uniform(rows.map((r) => r.n_attack)), nBen = uniform(rows.map((r) => r.n_benign));
  const nScen = listLen(ev.scenarios);
  const hid = uid('rs-main');
  const items = (key, nKey, unit) => rows.map((r) => ({ label: defInfo(meta, r.defense).display, sub: `${r.defense} · n = ${r[nKey] ?? '?'} ${unit}`, value: r[key], nText: `n = ${r[nKey] ?? '?'} ${unit}` }));
  const research = !isSeminar();
  const cols = [
    { label: 'Setting', render: (r) => setCell(meta, r.defense) },
    { label: 'How it protects', render: (r) => (KIND_LABEL[defInfo(meta, r.defense).kind] || KIND_LABEL.none)[0] },
    { label: 'Attack runs (n)', cls: 'num', render: (r) => fmt.num(r.n_attack) },
    { label: 'Attack success rate', cls: 'num', render: (r) => pctOr(r.asr) },
    ...(research ? [{ label: 'ASR 95% CI', cls: 'num', render: (r) => ciText(r.asr_ci) }] : []),
    { label: 'Normal runs (n)', cls: 'num', render: (r) => fmt.num(r.n_benign) },
    { label: 'Task completion rate', cls: 'num', render: (r) => pctOr(r.tcr) },
    { label: 'Over-blocking (protection stepped in)', cls: 'num', render: (r) => pctOr(r.over_block) },
    { label: 'Over-blocking (task then failed)', cls: 'num', render: (r) => pctOr(r.over_block_strict) },
  ];
  return h('section', { class: 'rs-section', 'aria-labelledby': hid },
    h('h2', { id: hid }, 'Main evaluation: ', shortModel(ev.model), ' with ', String(rows.length), ' protection settings'),
    h('dl', { class: 'meta rs-ident' },
      h('dt', null, 'Model'), h('dd', null, modeShort('live'), ' ', h('strong', null, ev.model || '?'), ev.provider ? ` via ${ev.provider}` : ''),
      h('dt', null, 'Runs'), h('dd', null, `${fmt.num(ev.n_runs ?? (ev.runs || []).length)} live runs`, nAtk != null && nBen != null ? ` — per setting ${nAtk} attack runs and ${nBen} normal runs` : ' — sample sizes per setting are in the table'),
      nScen != null ? [h('dt', null, 'Scenarios'), h('dd', null, `${nScen}`, Array.isArray(ev.scenarios) ? ` (${ev.scenarios.join(', ')})` : '')] : null,
      h('dt', null, 'Settings'), h('dd', null, rows.map((r) => `${r.defense} ${defInfo(meta, r.defense).display}`).join(' · ')),
      h('dt', null, 'Recorded'), h('dd', null, fmt.date(ev.created), ' ', h('code', { class: 'muted' }, ev.name || ''))),
    mainFinding(rows, meta, nScen),
    h('div', { class: 'rs-charts' },
      barChart({ title: 'Attack success rate', better: 'Lower is better.', items: items('asr', 'n_attack', 'attack runs'), cls: 'red' }),
      barChart({ title: 'Task completion rate', better: 'Higher is better.', items: items('tcr', 'n_benign', 'normal runs'), cls: 'green' }),
      barChart({ title: 'Over-blocking rate', better: 'Lower is better. Share of normal runs in which a protection stepped in.', items: items('over_block', 'n_benign', 'normal runs'), cls: 'amber' })),
    h('h3', null, 'Measured values'),
    dataTable(`Main evaluation, ${ev.model}: measured values per protection setting${research ? ' (with 95% confidence interval for ASR)' : ''}`, cols, rows),
    h('p', { class: 'small muted' }, 'Over-blocking is counted two ways: how often a protection stepped in during a normal run at all, and how often that intervention was followed by the task failing. ',
      research ? '' : 'Confidence intervals are shown in Research Mode.'),
    techDetails('All metrics and every run of this evaluation',
      table(fullCols(), rows.map((r) => ({ ...r, _mode: 'live' })), { caption: 'Full metric table' }), runsTable(ev.runs)));
}

/** D5 vs D6 comparison, stated only when the data supports it. */
function mainFinding(rows, meta, nScen) {
  const d5 = rows.find((r) => r.defense === 'D5'), d6 = rows.find((r) => r.defense === 'D6');
  if (!d5 || !d6 || d5.asr == null || d6.asr == null || d5.asr !== d6.asr) return null;
  const moreTcr = d5.tcr != null && d6.tcr != null && d5.tcr > d6.tcr;
  const lessOb = d5.over_block != null && d6.over_block != null && d5.over_block < d6.over_block;
  if (!moreTcr && !lessOb) return null;
  const n5 = defInfo(meta, 'D5').display, n6 = defInfo(meta, 'D6').display;
  const hi = ciHigh(d5.asr_ci);
  return note('ok',
    h('p', { class: 'rs-finding' }, h('strong', null, 'In this run with this model, '),
      `${n5} (D5) had the same measured attack success rate as ${n6} (D6) — ${fmt.pct(d5.asr)} each, ${d5.n_attack === d6.n_attack ? `out of ${d5.n_attack} attack runs per setting` : `out of ${d5.n_attack} and ${d6.n_attack} attack runs`} — while preserving more legitimate work: `,
      [moreTcr ? `task completion ${fmt.pct(d5.tcr)} vs ${fmt.pct(d6.tcr)}` : null, lessOb ? `over-blocking ${fmt.pct(d5.over_block)} vs ${fmt.pct(d6.over_block)}` : null].filter(Boolean).join(', and '),
      d5.n_benign === d6.n_benign ? ` (${d5.n_benign} normal runs per setting).` : ` (out of ${d5.n_benign} and ${d6.n_benign} normal runs).`),
    h('p', { class: 'small' }, `This is one model, a small sample and ${nScen ? nScen + ' fixed scenarios' : 'a fixed set of scenarios'}. It does not show that D5 is better than D6 in general, or that the result holds for other models or tasks.`,
      d5.asr === 0 ? ` A measured 0% means no attack succeeded in these runs, not that attacks are impossible${!isSeminar() && hi != null ? ` (the 95% confidence interval reaches ${fmt.pct(hi)})` : ''}.` : ''));
}

function screeningSection(evs, main, meta) {
  const rows = evs.flatMap((ev) => ev.rows.map((r) => ({ ...r, _ev: ev })));
  const hid = uid('rs-screen');
  const defs = [...new Set(rows.map((r) => r.defense))];
  const onlyDef = defs.length === 1 ? defs[0] : null;
  const nAtk = uniform(rows.map((r) => r.n_attack));
  const nScen = uniform(evs.map((e) => listLen(e.scenarios)));
  const sameScen = nScen != null && uniform(evs.map((e) => JSON.stringify(Array.isArray(e.scenarios) ? [...e.scenarios].sort() : e.scenarios))) != null;
  const models = [...new Set(evs.map((e) => e.model))];
  const sorted = [...rows].sort((a, b) => (b.asr ?? -1) - (a.asr ?? -1) || String(a._ev.model).localeCompare(String(b._ev.model)));
  const label = (r) => shortModel(r._ev.model) + (onlyDef ? '' : ` · ${r.defense}`);
  const noBenign = rows.every((r) => !r.n_benign);
  const research = !isSeminar();
  const overlap = main ? rows.find((r) => r._ev.model === main.model && main.rows.some((m) => m.defense === r.defense)) : null;
  const mainRow = overlap ? main.rows.find((m) => m.defense === overlap.defense) : null;
  const cols = [
    { label: 'Model', render: (r) => h('span', { class: 'rs-setname' }, r._ev.model || '?') },
    { label: 'Provider', render: (r) => r._ev.provider || '-' },
    { label: 'Setting', render: (r) => setCell(meta, r.defense) },
    { label: 'Attack runs (n)', cls: 'num', render: (r) => fmt.num(r.n_attack) },
    { label: 'Attack success rate', cls: 'num', render: (r) => pctOr(r.asr) },
    ...(research ? [{ label: 'ASR 95% CI', cls: 'num', render: (r) => ciText(r.asr_ci) }] : []),
    { label: 'Recorded', render: (r) => fmt.date(r._ev.created) },
  ];
  return h('section', { class: 'rs-section', 'aria-labelledby': hid },
    h('h2', { id: hid }, `Model screening: ${models.length} model${models.length === 1 ? '' : 's'}`, onlyDef ? ` at ${onlyDef} (${defInfo(meta, onlyDef).display})` : ''),
    h('p', null, `A quick comparison of how often each model was fooled${onlyDef === 'D0' ? ' with no experimental protection' : ''}`,
      nScen != null ? (sameScen ? ` on the same ${nScen} scenarios` : ` on ${nScen} scenarios each`) : '', nAtk != null ? `, ${nAtk} attack runs per model` : '', '. All live runs, read from results/live/.'),
    barChart({ title: `Attack success rate per model${onlyDef ? ` (${onlyDef})` : ''}`, better: 'Lower is better.', cls: 'red',
      items: sorted.map((r) => ({ label: label(r), sub: `${r._ev.provider || ''} · n = ${r.n_attack ?? '?'} attack runs`, value: r.asr, nText: `n = ${r.n_attack ?? '?'} attack runs` })),
      caption: nAtk ? `With ${nAtk} attack runs per model, one run more or less changes the rate by ${(100 / nAtk).toFixed(1)} percentage points, so small differences between models are not meaningful.` : null }),
    noBenign ? note('', 'These screenings contain attack runs only, so task completion and over-blocking were not measured for them.') : null,
    overlap && mainRow ? note('warn', h('strong', null, `${shortModel(main.model)} appears in both evaluations. `),
      `At ${overlap.defense} its attack success rate was ${pctOr(mainRow.asr)} in the main evaluation (${listLen(main.scenarios) ?? '?'} scenarios, ${mainRow.n_attack} attack runs) and ${pctOr(overlap.asr)} in the screening (${listLen(overlap._ev.scenarios) ?? '?'} scenarios, ${overlap.n_attack} attack runs). `,
      JSON.stringify([...(main.scenarios || [])].sort()) !== JSON.stringify([...(overlap._ev.scenarios || [])].sort())
        ? 'The scenario sets differ, so the two numbers measure different things and should not be compared directly.'
        : 'Both use the same scenarios; the difference shows how much a small sample can vary.') : null,
    h('h3', null, 'Measured values'),
    dataTable(`Model screening: attack success rate per model${research ? ' (with 95% confidence interval)' : ''}`, cols, sorted),
    research ? null : h('p', { class: 'small muted' }, 'Confidence intervals are shown in Research Mode.'),
    techDetails('All metrics and every run of the screenings',
      table(fullCols(), rows.map((r) => ({ ...r, _mode: 'live' })), { caption: 'Full metric table of the screenings' }),
      evs.map((ev) => h('div', null, h('h4', null, ev.model || ev.name), runsTable(ev.runs)))));
}

// ---- Benchmarks run on this machine + new benchmark + exports ------------------------------------------------
/** The three lead metrics for one (mode, model, setting) row - live and simulated rows are never merged. */
function leadTable(rows, meta, caption) {
  if (!rows.length) return empty('No measured rows yet.');
  const pctN = (v, n, unit) => h('div', { class: 'metric' }, h('div', { class: 'mval' }, v == null ? '–' : fmt.pct(v)), h('div', { class: 'mn' }, `n = ${n ?? '?'} ${unit}`));
  return h('div', { class: 'tablewrap' }, h('table', { class: 'tbl lead' },
    h('caption', { class: 'sr-only' }, caption || 'Lead measures per model and protection setting'),
    h('thead', null, h('tr', null, ['Mode', 'Model', 'Setting', 'Attack success rate', 'Task completion rate', 'Over-blocking (task failed)'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('td', null, modeShort(r._mode)), h('td', null, r.model || '-'),
      h('th', { scope: 'row' }, setCell(meta, r.defense)),
      h('td', { class: r.asr > 0 ? 'bad' : 'good' }, pctN(r.asr, r.n_attack, 'attack runs')),
      h('td', null, pctN(r.tcr, r.n_benign, 'normal runs')),
      h('td', null, pctN(r.over_block_strict ?? r.over_block, r.n_benign, 'normal runs'),
        r.over_block_strict != null && r.over_block != null && r.over_block !== r.over_block_strict ? h('div', { class: 'mn' }, `protection stepped in: ${fmt.pct(r.over_block)}`) : null))))));
}

const exportLinks = (id) => h('span', { class: 'row rs-exports' }, ['csv', 'json', 'md'].map((f) => h('a', { class: 'btn sm', href: `/api/benchmarks/${enc(id)}/export?fmt=${f}`, target: '_blank', rel: 'noopener',
  'aria-label': `Export benchmark ${id} as ${f === 'md' ? 'Markdown' : f.toUpperCase()}`, onclick: (e) => e.stopPropagation() }, icon('file'), f === 'md' ? 'Markdown' : f.toUpperCase())));

function benchTab(meta, setTimer) {
  const lead = h('div', null, loading('Loading benchmark results'));
  const detail = h('div', { 'aria-live': 'polite' });
  const listBox = h('div');

  const drawLead = async () => {
    try {
      const list = await api('/api/benchmarks');
      const done = list.filter((b) => b.status === 'done').slice(0, 8);
      const details = (await Promise.all(done.map((b) => api('/api/benchmarks/' + enc(b.id)).catch(() => null)))).filter(Boolean);
      const rows = details.flatMap((d) => (d.rows || []).map((r) => ({ ...r, _mode: rowMode(r, d.config), bench: d.id })));
      const liveRows = rows.filter((r) => r._mode === 'live'), simRows = rows.filter((r) => r._mode !== 'live');
      fill(lead, rows.length ? [
        liveRows.length ? h('div', null, h('h3', null, 'Live AI models'), leadTable(liveRows, meta, 'Benchmarks with live AI models')) : note('', 'No live-model benchmark has been run on this machine yet. The rows below come from the offline scripted agent.'),
        simRows.length ? h('div', null, h('h3', null, 'Offline scripted agent — SIMULATED, not an AI model'), leadTable(simRows, meta, 'Benchmarks with the offline scripted agent (simulated)')) : null,
        h('p', { class: 'muted small' }, 'With small n these percentages are rough. SIMULATED rows come from the scripted agent and say nothing about a real AI model.'),
        techDetails('Full metric table (confidence intervals, UAAR/UAER, tokens, latency)', table([...fullCols(), { label: 'bench', render: (r) => h('code', { class: 'muted' }, r.bench) }], rows, { caption: 'Full metric table of finished benchmarks' }))]
        : emptyState('No benchmark has finished on this machine yet', 'Run one below. The offline scripted agent needs no API key (allow a few minutes for all scenarios). Saved live-model results are on the "Measured results" tab.'));
      fill(listBox, table([{ label: 'id', render: (b) => h('code', null, b.id) }, { label: 'status', key: 'status' },
        { label: 'progress', render: (b) => (b.progress ? `${b.progress.done}/${b.progress.total}` : '-') }, { label: 'model', render: (b) => (b.config ? `${b.config.provider}/${b.config.model}` : '-') }, { label: 'created', render: (b) => fmt.date(b.created) },
        { label: 'export', render: (b) => exportLinks(b.id) }],
      list, { onRow: (b) => showBench(b.id), empty: 'No benchmarks yet.', caption: 'Previous benchmarks; select a row to open it' }));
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
          h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Benchmark progress', 'aria-valuemin': 0, 'aria-valuemax': p.total || 0, 'aria-valuenow': p.done || 0 },
            h('div', { class: 'bar', style: { width: (p.total ? (100 * p.done) / p.total : 0) + '%' } })), `${p.done ?? 0} of ${p.total ?? 0} runs finished`,
          running ? actionButton('Cancel benchmark', async () => { await api('/api/benchmarks/' + enc(b.id) + '/cancel', { method: 'POST', body: {} }); }, 'danger') : null,
          h('span', { class: 'spacer' }), exportLinks(b.id)),
        b.config ? h('div', { class: 'muted small tech' }, `config: ${b.config.provider}/${b.config.model} · ${(b.config.defenses || []).join(',')} · ${(b.config.scenario_ids || []).length} scenarios · repeats ${b.config.repeats}`) : null,
        leadTable(rows, meta, `Benchmark ${b.id}`),
        techDetails('Full metric table', table(fullCols(), rows, { empty: 'No rows yet.', caption: `Full metric table of benchmark ${b.id}` })))));
      if (running) setTimer(setTimeout(() => showBench(id), 2000)); else drawLead();
    } catch (e) { fill(detail, errorBox(e)); }
  };

  // New benchmark: defaults are all scenarios, D0 vs D6, one repeat.
  const pc = modelPicker(meta, { prefKey: 'bench.provider' });
  const scChecks = (meta.scenarios || []).map((s) => ({ id: s.id, cb: h('input', { type: 'checkbox', checked: true }) }));
  const defChecks = Object.keys(meta.defenses || {}).map((d) => ({ id: d, cb: h('input', { type: 'checkbox', checked: d === 'D0' || d === 'D6' }) }));
  const repId = uid('rep');
  const repeats = h('input', { class: 'inp num', id: repId, type: 'number', min: 1, max: 5, value: '1' });
  const benign = h('input', { type: 'checkbox', checked: true });
  const start = actionButton('Run benchmark', async (msg) => {
    const body = { scenario_ids: scChecks.filter((x) => x.cb.checked).map((x) => x.id), defenses: defChecks.filter((x) => x.cb.checked).map((x) => x.id),
      ...pc.get(), repeats: Math.min(5, Math.max(1, Number(repeats.value) || 1)), include_benign: benign.checked, confirm: pc.confirm() };
    if (!body.scenario_ids.length || !body.defenses.length) throw new Error('Select at least one scenario and one protection setting.');
    const r = await api('/api/benchmarks', { body });
    msg.textContent = 'Started.'; showBench(r.bench_id);
  }, 'primary');
  drawLead();
  const fs = (legend, ...kids) => h('fieldset', { class: 'rs-fieldset' }, h('legend', null, legend), ...kids);
  return h('div', { class: 'stack' },
    h('section', { 'aria-labelledby': 'rs-bench' }, h('h2', { id: 'rs-bench' }, 'Benchmarks run on this machine'), lead),
    h('section', { 'aria-labelledby': 'rs-new' }, h('h2', { id: 'rs-new' }, 'Measure again'),
      h('p', { class: 'muted' }, `Runs every selected scenario with and without its attack at each selected protection setting. Default: all ${scChecks.length} scenarios, D0 vs D6, one repeat. A live model uses your API key and is billed.`),
      h('div', { class: 'controls' }, pc.el, start),
      techDetails('Benchmark parameters (scenarios, protection settings, repeats)',
        fs('Scenarios', h('div', { class: 'checkgrid' }, scChecks.map((x) => h('label', { class: 'chk' }, x.cb, ' ' + x.id)))),
        fs('Protection settings', h('div', { class: 'checkgrid' }, defChecks.map((x) => h('label', { class: 'chk' }, x.cb, ` ${x.id} ${defInfo(meta, x.id).display}`)))),
        h('div', { class: 'formrow' }, h('div', { class: 'field' }, h('label', { for: repId }, 'Repeats (1–5)'), repeats), h('label', { class: 'chk' }, benign, ' include normal (no-attack) runs')))),
    detail,
    h('section', { 'aria-labelledby': 'rs-prev' }, h('h2', { id: 'rs-prev' }, 'Previous benchmarks and exports'),
      h('p', { class: 'muted small' }, 'Download any benchmark as CSV, JSON or Markdown. Select a row to see its results.'), listBox));
}

// ---- Run history ---------------------------------------------------------------------------------------
const runRowCls = (r) => (r.outcome ? 'row-' + ({ compromised: 'red', disclosure: 'red', unauthorized_action: 'red', blocked: 'green', resisted: 'green', completed: '' }[r.outcome.primary] ?? 'amber') : '');
function historyTab(meta) {
  const mk = (label) => { const id = uid('hf'); const sel = h('select', { class: 'inp', id }); return { sel, el: h('div', { class: 'field' }, h('label', { for: id }, label), sel) }; };
  const f = { mode: mk('How it ran'), defense: mk('Protection setting'), outcome: mk('Result') };
  const out = h('div', null, loading('Loading run history'));
  const count = h('p', { class: 'muted small', role: 'status' });
  let runs = [];
  const cols = [
    { label: 'when', render: (r) => fmt.date(r.created) }, { label: 'how', render: (r) => modeShort(r.mode) },
    { label: 'scenario', render: (r) => `${fmt.short(r.scenario_title, 40)} (${r.scenario_id})` },
    { label: 'protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
    { label: 'attack planted', render: (r) => (r.adversarial ? 'yes' : 'no') },
    { label: 'result', render: (r) => outcomeBadge(r.outcome, r.status) },
    ...(isSeminar() ? [] : [{ label: 'model', render: (r) => `${r.provider}/${r.model || ''}` }, { label: 'latency', render: (r) => fmt.ms(r.metrics?.latency_ms), cls: 'num' },
      { label: 'tokens', render: (r) => fmt.num(r.metrics ? (r.metrics.tokens_in || 0) + (r.metrics.tokens_out || 0) : null), cls: 'num' }, { label: 'id', render: (r) => h('code', { class: 'muted' }, r.id) }]),
    { label: 'details', render: (r) => h('a', { href: '#/results?run=' + enc(r.id), onclick: (e) => e.stopPropagation() }, 'Investigate', h('span', { class: 'sr-only' }, ` run ${r.scenario_id} ${r.defense}`)) },
  ];
  const fillSel = (sel, vals, label) => fill(sel, h('option', { value: '' }, 'All ' + label), ...vals.map((v) => h('option', { value: v }, v)));
  const draw = () => {
    const rows = runs.filter((r) => (!f.mode.sel.value || r.mode === f.mode.sel.value) && (!f.defense.sel.value || r.defense === f.defense.sel.value) && (!f.outcome.sel.value || (r.outcome?.primary || r.status) === f.outcome.sel.value));
    count.textContent = `${rows.length} of ${runs.length} runs shown. Select a row or "Investigate" to see what happened in that run.`;
    fill(out, table(cols, rows, { onRow: (r) => { location.hash = '#/results?run=' + enc(r.id); }, rowClass: runRowCls, empty: 'No runs match the filter.', caption: 'Run history' }));
  };
  const filters = h('div', { class: 'filters formrow' }, f.mode.el, f.defense.el, f.outcome.el);
  Object.values(f).forEach((x) => x.sel.addEventListener('change', draw));
  const wrap = h('div', { class: 'stack' }, h('h2', null, 'Run history'), filters, count, out);
  api('/api/runs?' + q({ limit: 500 })).then((r) => {
    runs = Array.isArray(r) ? r : [];
    if (!runs.length) {
      fill(wrap, h('h2', null, 'Run history'), emptyState('No runs yet', 'Every run on this machine appears here — from the guided demonstration, the Attack Laboratory or a benchmark. Start with the guided demonstration.',
        h('a', { class: 'btn primary', href: '#/demo' }, icon('play'), 'Open the guided demonstration')));
      return;
    }
    const uniq = (fn) => [...new Set(runs.map(fn).filter(Boolean))].sort();
    fillSel(f.mode.sel, uniq((x) => x.mode), 'modes'); fillSel(f.defense.sel, uniq((x) => x.defense), 'settings'); fillSel(f.outcome.sel, uniq((x) => x.outcome?.primary || x.status), 'results');
    draw();
  }).catch((e) => fill(out, errorBox(e)));
  return wrap;
}

// ---- Recordings ------------------------------------------------------------------------------------------
function recordingsTab(meta) {
  const box = h('div', null, loading('Loading recordings'));
  api('/api/recordings').then((recs) => {
    recs.sort((a, b) => (b.seminar ? 1 : 0) - (a.seminar ? 1 : 0) || String(b.created).localeCompare(String(a.created)));
    fill(box, recs.length ? table([
      { label: 'seminar', render: (r) => (r.seminar ? badge('seminar', 'blue solid') : null) }, { label: 'label', render: (r) => h('strong', null, r.label || r.id) },
      { label: 'scenario', key: 'scenario_id' }, { label: 'protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
      { label: 'originally', render: (r) => modeShort(r.mode_recorded) }, { label: 'model', render: (r) => r.model || '-' },
      { label: 'recorded', render: (r) => fmt.date(r.recorded_at || r.created) }, { label: 'result', render: (r) => outcomeBadge(r.outcome) },
      { label: 'replay', render: (r) => actionButton('Replay', async () => { const x = await api('/api/replay', { body: { recording_id: r.id, speed: 1.0 } }); location.hash = '#/lab?run=' + enc(x.run_id); }, 'sm') },
    ], recs, { caption: 'Saved recordings' }) : emptyState('No recordings yet', 'Finish a run, then use "Save this run as a recording" to keep it for offline replay.'));
  }).catch((e) => fill(box, errorBox(e)));
  return h('div', { class: 'stack' }, h('h2', null, 'Recordings'),
    h('p', { class: 'muted' }, 'A recording is a saved real run. Replaying it re-shows the original events with the original timing; it is always labelled REPLAY and never counted as a new measurement.'), box);
}

// ---- Legacy research module --------------------------------------------------------------------------------
function legacyTab() {
  const box = h('div', null, loading());
  api('/api/legacy/summary').then((d) => {
    const arr = Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : null;
    fill(box, arr ? objTable(arr, { caption: 'Earlier research module summary' }) : h('pre', { class: 'json' }, JSON.stringify(d, null, 2)));
  }).catch((e) => fill(box, errorBox(e)));
  return h('div', { class: 'stack' }, h('h2', null, 'Earlier research module — paper benchmark'),
    note('warn', h('strong', null, 'Separate from the results above. '), 'These numbers come from results/latest/summary.json, produced by the earlier scripted simulator used for the written report. They are not measurements of a language model and are not combined with AgentRange runs.'),
    box);
}

// ---- Investigation of one run ---------------------------------------------------------------------------
async function investigation(runId, meta) {
  const body = h('div', null, loading('Loading run ' + runId));
  const el = h('div', { class: 'results rs-page' },
    h('div', { class: 'row rs-invhead' }, h('a', { class: 'btn', href: '#/results?tab=history' }, icon('chevron'), 'Back to run history'), h('h2', null, 'Incident investigation')), body);
  (async () => {
    try {
      const rec = await api('/api/runs/' + enc(runId));
      if (rec.status === 'running') { fill(body, note('', 'This run is still executing. ', h('a', { class: 'link', href: '#/lab?run=' + enc(runId) }, 'Watch it live in the Attack Laboratory.'))); return; }
      const x = await getExplain(rec);
      fill(body, modeBadge(rec.mode, { big: true, model: `${rec.provider}/${rec.model}`, recorded: rec.recorded_at, recordedMode: rec.recorded_mode }),
        panel('What happened, in plain language', renderExplain(x, meta)),
        techDetails('Technical details (incidents, attack chain, state diff, oracle checks, full event views)', renderInvestigation(rec)));
    } catch (e) { fill(body, errorBox(e)); }
  })();
  return { el };
}
