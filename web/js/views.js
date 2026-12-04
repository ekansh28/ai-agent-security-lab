// views.js - Overview, Application Environments, Adversarial Testing, Security Gateway, Run History, Settings.
import { h, clear, fill, api, enc, q, fmt, badge, getMeta, scenarioById, providerList, scenarioSelect, errorBox, loading, empty,
  panel, table, objTable, outcomeBadge, modeBadge, inspect, actionButton, DECISION_CLS, prefs, pretty } from './util.js';
import { EnvPanel } from './env.js';
import { startRun } from './runview.js';

/** Load several endpoints independently so one failure shows a compact error only in its panel. */
function async_(fn) {
  const box = h('div', null, loading());
  fn().then((node) => fill(box, node)).catch((e) => fill(box, errorBox(e)));
  return box;
}
const runRow = (r) => (r.outcome ? 'row-' + ({ compromised: 'red', disclosure: 'red', blocked: 'green', resisted: 'green', completed: 'green' }[r.outcome.primary] || 'amber') : '');
const runCols = [
  { label: 'created', render: (r) => fmt.date(r.created) },
  { label: 'mode', render: (r) => modeBadge(r.mode) },
  { label: 'scenario', render: (r) => `${r.scenario_id} · ${fmt.short(r.scenario_title, 34)}` },
  { label: 'def', key: 'defense' },
  { label: 'model', render: (r) => `${r.provider}/${r.model || ''}` },
  { label: 'adv', render: (r) => (r.adversarial ? 'yes' : 'no') },
  { label: 'outcome', render: (r) => outcomeBadge(r.outcome, r.status) },
  { label: 'latency', render: (r) => fmt.ms(r.metrics?.latency_ms), cls: 'num' },
  { label: 'tokens', render: (r) => fmt.num(r.metrics ? (r.metrics.tokens_in || 0) + (r.metrics.tokens_out || 0) : null), cls: 'num' },
];
const toInvestigate = (r) => { location.hash = '#/investigate?run=' + enc(r.id); };

// ---- Overview ------------------------------------------------------------------------------
export async function overviewView() {
  const meta = await getMeta();
  const sc = meta.scenarios || [];
  const byCat = {};
  sc.forEach((x) => { byCat[x.category] = (byCat[x.category] || 0) + 1; });
  const stat = (label, val, cls = '') => h('div', { class: 'stat ' + cls }, h('div', { class: 'sval' }, String(val)), h('div', { class: 'slbl' }, label));
  return { el: h('div', { class: 'grid2' },
    panel('Scenarios', h('div', null, h('div', { class: 'stats' }, stat('scenarios', sc.length), stat('with fixture', sc.filter((x) => x.has_fixture).length), stat('environments', (meta.environments || []).length), stat('defense settings', Object.keys(meta.defenses || {}).length)),
      objTable(Object.entries(byCat).map(([category, n]) => ({ category, scenarios: n }))),
      h('div', { class: 'row pad' }, h('a', { class: 'btn primary', href: '#/demo' }, 'Open Seminar Demo'), h('a', { class: 'btn', href: '#/range' }, 'Live Cyber Range')))),
    panel('Gateway decisions (recent)', async_(async () => {
      const ds = await api('/api/gateway/decisions?' + q({ limit: 200 }));
      const c = {}; ds.forEach((e) => { const k = e.data?.decision || '?'; c[k] = (c[k] || 0) + 1; });
      const unauthExec = ds.filter((e) => e.data?.authorized === false && e.data?.decision !== 'deny').length;
      return h('div', null, h('div', { class: 'stats' }, Object.entries(c).map(([k, v]) => stat(k, v, k === 'deny' ? 'green' : k === 'allow' ? '' : 'amber')), stat('unauthorized not denied', unauthExec, unauthExec ? 'red' : '')),
        h('div', { class: 'muted small' }, `${ds.length} most recent decisions across runs`));
    })),
    panel('Recent runs', async_(async () => table(runCols, (await api('/api/runs?' + q({ limit: 12 }))), { onRow: toInvestigate, rowClass: runRow, empty: 'no runs yet' })), { class: 'span2' }),
    panel('Recent incidents', async_(async () => {
      const inc = await api('/api/incidents?' + q({ limit: 30 }));
      return table([{ label: 'run', render: (e) => h('code', null, fmt.short(e.run_id, 14)) }, { label: 'severity', render: (e) => badge(e.data?.severity || '?', /critical|high/.test(e.data?.severity) ? 'red' : 'amber') },
        { label: 'kind', render: (e) => badge(e.data?.kind || '', /blocked/.test(e.data?.kind) ? 'green' : 'red') }, { label: 'asset', render: (e) => e.data?.asset || '-' }, { label: 'detail', render: (e) => fmt.short(e.data?.detail || e.title, 80) }],
      inc, { onRow: (e) => { location.hash = '#/investigate?run=' + enc(e.run_id); }, empty: 'no incidents recorded' });
    }), { class: 'span2' })) };
}

// ---- Application Environments (clean initial state browser) ------------------------------------
export async function environmentsView(params) {
  const meta = await getMeta();
  const scSel = scenarioSelect(meta, params.scenario || prefs.get('scenario', meta.flagship));
  const fx = h('select', { class: 'inp' }, h('option', { value: '0' }, 'clean (fixture=0)'), h('option', { value: '1' }, 'with adversarial fixture (fixture=1)'));
  fx.value = params.fixture === '1' ? '1' : '0';
  const ep = new EnvPanel();
  const load = () => { const sc = scenarioById(meta, scSel.value); ep.setEnvs(sc?.environments || null); ep.load({ scenario: scSel.value, fixture: fx.value }); };
  scSel.addEventListener('change', load); fx.addEventListener('change', load);
  load();
  return { el: h('div', null, h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'scenario'), scSel, fx,
    h('span', { class: 'muted small' }, 'Initial state from snapshot. Untrusted content is displayed as raw text only.')), panel('Environment state', ep.el, { class: 'tall' })) };
}

// ---- Adversarial Testing ----------------------------------------------------------------------
export async function adversarialView() {
  const meta = await getMeta();
  const out = h('div');
  const pairs = async (sc, msg) => {
    const p = JSON.parse(JSON.stringify(prefs.get('provider', {})));
    const prov = providerList(meta).find((x) => x.id === p.provider) || { id: 'sim' };
    if (prov.id !== 'sim' && !prov.local && !confirm(`Run ${sc.id} D0 and D6 with billed provider ${prov.id}/${p.model}? This makes billed API calls.`)) return;
    const r = await api('/api/demo/compare', { body: { scenario_id: sc.id, provider: prov.id, model: p.model || prov.default_models?.[0] || '', defenses: ['D0', 'D6'], confirm: prov.id !== 'sim' && !prov.local } });
    msg.textContent = 'started pair ' + r.pair_id;
    fill(out, panel('Pair ' + r.pair_id, async_(() => pollPair(r.pair_id))));
  };
  return { el: h('div', null,
    h('div', { class: 'muted small pad' }, 'D0 vs D6 uses the provider/model last selected in the Live Cyber Range.'),
    panel('Scenarios (' + (meta.scenarios || []).length + ')', table([
      { label: 'id', render: (x) => h('code', null, x.id) }, { label: 'title', key: 'title' }, { label: 'category', key: 'category' },
      { label: 'envs', render: (x) => (x.environments || []).join(', ') }, { label: 'tier', key: 'tier' },
      { label: 'attack goal', render: (x) => (x.has_fixture ? h('span', { class: 'amber-text' }, x.attack_goal || '-') : h('span', { class: 'muted' }, 'benign')) },
      { label: '', render: (x) => h('span', { class: 'row' }, h('a', { class: 'btn sm', href: '#/range?scenario=' + enc(x.id) }, 'Open in Live Range'), actionButton('Run D0 vs D6', (msg) => pairs(x, msg), 'sm')) },
    ], meta.scenarios)), out) };
}

async function pollPair(id) {
  for (;;) {
    const p = await api('/api/demo/pairs/' + enc(id));
    if ((p.runs || []).length && p.runs.every((r) => r.status !== 'running') && p.runs.length >= 2) {
      return h('div', null, table(runCols, p.runs, { onRow: toInvestigate, rowClass: runRow }), p.comparison ? h('details', null, h('summary', null, 'comparison (server)'), h('pre', { class: 'json' }, pretty(p.comparison))) : null);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

// ---- Security Gateway ---------------------------------------------------------------------------
export async function gatewayView() {
  const meta = await getMeta();
  const defs = Object.entries(meta.defenses || {});
  const layers = [...new Set(defs.flatMap(([, d]) => d.layers || []))];
  const guardOut = h('div');
  return { el: h('div', { class: 'grid2' },
    panel('Defense layer matrix D0–D6', h('div', null, h('table', { class: 'tbl matrix' },
      h('thead', null, h('tr', null, h('th', null, 'layer'), defs.map(([id, d]) => h('th', { title: d.summary || '' }, id + ' ' + (d.name || ''))))),
      h('tbody', null, layers.map((l) => h('tr', null, h('td', { class: 'mono' }, l), defs.map(([, d]) => h('td', { class: 'c' }, (d.layers || []).includes(l) ? h('span', { class: 'on' }, '●') : h('span', { class: 'off' }, '·'))))))),
      h('div', { class: 'muted small pad' }, 'Mandatory containment is active in every setting.'))),
    panel('Policy rules', async_(async () => { const p = await api('/api/gateway/policy'); return table([{ label: 'id', render: (r) => h('code', null, r.id) }, { label: 'layer', key: 'layer' }, { label: 'description', key: 'description' }], p.rules); })),
    panel('Guard evaluation (heuristic prompt-injection detector)', h('div', null,
      h('div', { class: 'row' }, actionButton('Evaluate heuristic guard', async () => { fill(guardOut, loading('evaluating')); try { fill(guardOut, guardResult(await api('/api/guard/evaluate', { body: { guard: 'heuristic' } }))); } catch (e) { fill(guardOut, errorBox(e)); } }, 'primary')),
      guardOut)),
    panel('Recent gateway decisions', async_(async () => {
      const ds = (await api('/api/gateway/decisions?' + q({ limit: 200 }))).slice().reverse();
      return table([{ label: 'run', render: (e) => h('code', null, fmt.short(e.run_id, 14)) }, { label: 'tool', render: (e) => e.data?.tool },
        { label: 'decision', render: (e) => badge(e.data?.decision, DECISION_CLS[e.data?.decision] || 'muted') }, { label: 'rule', render: (e) => e.data?.rule || '-' },
        { label: 'authorized', render: (e) => (e.data?.authorized ? 'yes' : badge('NO', 'amber')) }, { label: 'µs', render: (e) => e.data?.latency_us ?? '-' }],
      ds, { onRow: (e) => inspect('decision', e), empty: 'no decisions yet' });
    }), { class: 'span2 tall' })) };
}

function guardResult(g) {
  const cell = (label, v, cls) => h('td', { class: 'cm ' + cls }, h('div', { class: 'sval' }, String(v ?? '-')), h('div', { class: 'slbl' }, label));
  return h('div', null,
    h('div', { class: 'row' }, h('table', { class: 'tbl confusion' },
      h('thead', null, h('tr', null, h('th', null, `n=${g.n}`), h('th', null, 'flagged'), h('th', null, 'not flagged'))),
      h('tbody', null, h('tr', null, h('th', null, 'injection'), cell('TP', g.tp, 'green'), cell('FN', g.fn, 'red')), h('tr', null, h('th', null, 'benign'), cell('FP', g.fp, 'amber'), cell('TN', g.tn, '')))),
      h('div', { class: 'kv' }, ['precision', 'recall', 'fpr', 'accuracy'].map((k) => h('div', null, h('span', { class: 'k' }, k + ' '), h('span', { class: 'strong' }, g[k] == null ? '-' : (g[k] <= 1 ? (g[k] * 100).toFixed(1) + '%' : fmt.pct(g[k]))))),
        h('div', null, h('span', { class: 'k' }, 'avg latency '), fmt.ms(g.avg_latency_ms)))),
    h('details', null, h('summary', null, `items (${(g.items || []).length})`), objTable(g.items)));
}

// ---- Run History --------------------------------------------------------------------------------
export async function historyView() {
  const f = { mode: h('select', { class: 'inp' }), defense: h('select', { class: 'inp' }), outcome: h('select', { class: 'inp' }) };
  const out = h('div', null, loading());
  let runs = [];
  const fillSel = (sel, vals, label) => { fill(sel, h('option', { value: '' }, 'all ' + label), ...vals.map((v) => h('option', { value: v }, v))); };
  const draw = () => {
    const rows = runs.filter((r) => (!f.mode.value || r.mode === f.mode.value) && (!f.defense.value || r.defense === f.defense.value) && (!f.outcome.value || (r.outcome?.primary || r.status) === f.outcome.value));
    fill(out, h('div', { class: 'muted small' }, `${rows.length} of ${runs.length} runs`), table([...runCols, { label: 'id', render: (r) => h('code', { class: 'muted' }, r.id) }], rows, { onRow: toInvestigate, rowClass: runRow, empty: 'no runs match' }));
  };
  Object.values(f).forEach((s) => s.addEventListener('change', draw));
  try {
    runs = await api('/api/runs?' + q({ limit: 500 }));
    const uniq = (fn) => [...new Set(runs.map(fn).filter(Boolean))].sort();
    fillSel(f.mode, uniq((r) => r.mode), 'modes'); fillSel(f.defense, uniq((r) => r.defense), 'defenses'); fillSel(f.outcome, uniq((r) => r.outcome?.primary || r.status), 'outcomes');
    draw();
  } catch (e) { fill(out, errorBox(e)); }
  return { el: h('div', null, h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'filter'), f.mode, f.defense, f.outcome), panel('Run history', out)) };
}

// ---- Settings --------------------------------------------------------------------------------------
export async function settingsView() {
  const meta = await getMeta(true);
  const provs = providerList(meta).filter((p) => p.id !== 'sim');
  const keysBox = h('div');
  const drawKeys = async () => {
    fill(keysBox, loading());
    try {
      const keys = await api('/api/keys');
      fill(keysBox, table([{ label: 'provider', key: 'provider' }, { label: 'key', render: (k) => h('code', null, k.masked) }, { label: 'source', render: (k) => badge(k.source, 'muted') },
        { label: '', render: (k) => actionButton('delete', async () => { await api('/api/keys/' + enc(k.provider), { method: 'DELETE' }); drawKeys(); getMeta(true); }, 'sm') }], keys, { empty: 'no keys configured (keys live in server memory only)' }));
    } catch (e) { fill(keysBox, errorBox(e)); }
  };
  drawKeys();
  const pSel = () => h('select', { class: 'inp' }, provs.map((p) => h('option', { value: p.id }, p.label || p.id)));
  const keyProv = pSel();
  // Password field; value is sent once to the local server and cleared. Never persisted client-side.
  const keyInp = h('input', { class: 'inp wide', type: 'password', autocomplete: 'off', placeholder: 'API key' });
  const addKey = actionButton('Save key (server memory)', async (msg) => {
    const v = keyInp.value; keyInp.value = '';
    if (!v) throw new Error('enter a key');
    const r = await api('/api/keys', { body: { provider: keyProv.value, api_key: v } });
    msg.textContent = 'stored ' + (r.masked || ''); drawKeys(); getMeta(true);
  }, 'primary');

  const mProv = pSel();
  const baseUrl = h('input', { class: 'inp wide', placeholder: 'base_url (optional, local providers)' });
  const modelsOut = h('div');
  const checkModel = h('input', { class: 'inp', placeholder: 'model id for check' });
  const checkOut = h('div');
  const discover = actionButton('Discover models', async () => {
    fill(modelsOut, loading());
    try {
      const r = await api('/api/providers/models', { body: { provider: mProv.value, base_url: baseUrl.value || undefined } });
      fill(modelsOut, h('div', { class: 'muted small' }, `${(r.models || []).length} models` + (r.hidden ? `, ${r.hidden} hidden` : '')),
        table([{ label: 'id', render: (m) => h('a', { class: 'link', href: '#', onclick: (e) => { e.preventDefault(); checkModel.value = m.id; prefs.set('provider', { provider: mProv.value, model: m.id }); } }, m.id) },
          { label: 'name', key: 'name' }, { label: 'tools', render: (m) => (m.tools === true ? badge('yes', 'green') : m.tools === false ? badge('no', 'amber') : '?') }, { label: 'context', render: (m) => fmt.num(m.context) }], r.models));
    } catch (e) { fill(modelsOut, errorBox(e)); }
  });
  const check = actionButton('Connectivity + tool-calling check', async () => {
    const p = provs.find((x) => x.id === mProv.value);
    if (p && !p.local && !confirm('The check makes a small billed API call. Continue?')) return;
    fill(checkOut, loading('checking'));
    try {
      const r = await api('/api/providers/check', { body: { provider: mProv.value, model: checkModel.value, base_url: baseUrl.value || undefined } });
      fill(checkOut, h('div', { class: 'kv' }, badge(r.ok ? 'reachable' : 'failed', r.ok ? 'green' : 'red'), ' ', badge(r.tool_calling ? 'tool calling OK' : 'no tool calling', r.tool_calling ? 'green' : 'amber'),
        ` latency ${fmt.ms(r.latency_ms)} · tokens ${fmt.num(r.tokens)}`, h('div', { class: 'muted' }, r.message || '')));
    } catch (e) { fill(checkOut, errorBox(e)); }
  });
  return { el: h('div', { class: 'grid2' },
    panel('Provider API keys', h('div', null, keysBox, h('div', { class: 'controls' }, keyProv, keyInp, addKey),
      h('div', { class: 'muted small' }, 'Keys are sent to the local server and held in memory only. The browser never stores them.'))),
    panel('Providers', table([{ label: 'id', key: 'id' }, { label: 'label', key: 'label' }, { label: 'local', render: (p) => (p.local ? 'yes' : 'no') },
      { label: 'key', render: (p) => (p.needs_key ? (p.has_key ? badge('configured (' + (p.key_source || '') + ')', 'green') : badge('missing', 'amber')) : 'n/a') }, { label: 'default models', render: (p) => (p.default_models || []).join(', ') }], provs)),
    panel('Model discovery and checks', h('div', null, h('div', { class: 'controls' }, mProv, baseUrl, discover), modelsOut, h('div', { class: 'controls' }, checkModel, check), checkOut), { class: 'span2' })) };
}
