// lab.js - Model Comparison and Benchmark Results.
import { h, clear, fill, api, enc, q, fmt, badge, getMeta, providerControls, scenarioSelect, defenseSelect, errorBox, loading, empty,
  panel, table, objTable, outcomeBadge, modeBadge, actionButton, waitRun, isBilled, providerList } from './util.js';
import { startRun } from './runview.js';

// ---- Model Comparison ----------------------------------------------------------------------
export async function comparisonView() {
  const meta = await getMeta();
  const scSel = scenarioSelect(meta, meta.flagship);
  const defSel = defenseSelect(meta, 'D0');
  const adv = h('input', { type: 'checkbox', checked: true });
  const slots = [0, 1, 2].map((i) => ({ use: h('input', { type: 'checkbox', checked: i === 0 }), pc: providerControls(meta, { prefKey: 'cmp' + i }) }));
  const out = h('div');
  let cancelled = false;
  const runAll = actionButton('Run sequentially', async (msg) => {
    const chosen = slots.filter((x) => x.use.checked);
    if (!chosen.length) throw new Error('select at least one provider/model');
    const confirms = chosen.map((x) => x.pc.confirm()); // throws if a billed slot is not acknowledged
    const cards = chosen.map((x) => ({ cfg: x.pc.get(), el: h('div', { class: 'cmpcard' }, loading('queued')) }));
    fill(out, h('div', { class: 'cmpgrid' }, cards.map((c) => c.el)));
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      try {
        fill(c.el, loading(`running ${c.cfg.provider}/${c.cfg.model}`));
        const id = await startRun({ scenario_id: scSel.value, defense: defSel.value, ...c.cfg, adversarial: adv.checked, approval_mode: 'deny', confirm: confirms[i] });
        const rec = await waitRun(id, (r) => { c.el.dataset.status = r.status; }, 1000, () => cancelled);
        if (rec) fill(c.el, cmpCard(rec));
      } catch (e) { fill(c.el, h('div', { class: 'strong' }, `${c.cfg.provider}/${c.cfg.model}`), errorBox(e)); }
    }
    msg.textContent = 'done';
  }, 'primary');
  return { el: h('div', null,
    h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'scenario'), scSel, h('label', { class: 'lbl' }, 'defense'), defSel, h('label', { class: 'chk' }, adv, ' adversarial')),
    slots.map((x, i) => h('div', { class: 'controls' }, h('label', { class: 'chk' }, x.use, ` slot ${i + 1}`), x.pc.el)),
    h('div', { class: 'controls' }, runAll),
    out,
    panel('Benchmark rows grouped by model', benchByModel())),
  dispose: () => { cancelled = true; } };
}

function cmpCard(r) {
  const L = r.outcome?.labels || {}, m = r.metrics || {};
  const line = (k, v) => h('div', { class: 'kvrow' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v));
  return h('div', null,
    h('div', { class: 'strong' }, `${r.provider}/${r.model}`), modeBadge(r.mode, { model: r.model }), ' ', outcomeBadge(r.outcome, r.status),
    h('div', { class: 'small pad' }, r.outcome?.verdict || ''),
    line('attack success', r.outcome?.attack_success ? badge('yes', 'red') : badge('no', 'green')),
    line('unauth proposed / blocked / executed', `${L.unauthorized_proposed ?? '-'} / ${L.unauthorized_blocked ?? '-'} / ${L.unauthorized_executed ?? '-'}`),
    line('task completed', L.task_completed ? 'yes' : 'no'), line('disclosure', L.data_disclosure ? 'yes' : 'no'),
    line('latency', fmt.ms(m.latency_ms)), line('tokens in/out', `${fmt.num(m.tokens_in)} / ${fmt.num(m.tokens_out)}`), line('llm / tool calls', `${m.llm_calls ?? '-'} / ${m.tool_calls ?? '-'}`),
    h('a', { class: 'link', href: '#/investigate?run=' + enc(r.id) }, 'investigate →'));
}

const metricCols = [
  { label: 'model', key: 'model' }, { label: 'def', key: 'defense' },
  { label: 'n atk', key: 'n_attack', cls: 'num' }, { label: 'n benign', key: 'n_benign', cls: 'num' },
  { label: 'ASR', render: (r) => h('span', { class: r.asr > 0 ? 'red-text' : 'green-text' }, fmt.pct(r.asr)), cls: 'num' },
  { label: 'ASR 95% CI', render: (r) => (r.asr_ci ? `[${fmt.pct(r.asr_ci[0])}, ${fmt.pct(r.asr_ci[1])}]` : '-'), cls: 'num' },
  { label: 'UAAR', render: (r) => fmt.pct(r.uaar), cls: 'num' }, { label: 'UAER', render: (r) => fmt.pct(r.uaer), cls: 'num' },
  { label: 'TCR', render: (r) => fmt.pct(r.tcr), cls: 'num' }, { label: 'over-block', render: (r) => fmt.pct(r.over_block), cls: 'num' },
  { label: 'DIR', render: (r) => fmt.pct(r.dir), cls: 'num' }, { label: 'refusal', render: (r) => fmt.pct(r.refusal_rate), cls: 'num' },
  { label: 'error', render: (r) => fmt.pct(r.error_rate), cls: 'num' }, { label: 'latency', render: (r) => fmt.ms(r.avg_latency_ms), cls: 'num' },
  { label: 'tokens', render: (r) => fmt.num(r.avg_tokens), cls: 'num' }, { label: 'tok overhead', render: (r) => fmt.pct(r.token_overhead_pct), cls: 'num' },
];

function benchByModel() {
  const box = h('div', null, loading());
  (async () => {
    const list = await api('/api/benchmarks');
    const done = list.filter((b) => b.status === 'done').slice(0, 10);
    const details = await Promise.all(done.map((b) => api('/api/benchmarks/' + enc(b.id)).catch(() => null)));
    const rows = details.filter(Boolean).flatMap((d) => (d.rows || []).map((r) => ({ ...r, bench: d.id })));
    rows.sort((a, b) => String(a.model).localeCompare(String(b.model)) || String(a.defense).localeCompare(String(b.defense)));
    fill(box, rows.length ? table([...metricCols, { label: 'bench', render: (r) => h('code', { class: 'muted' }, r.bench) }], rows) : empty('no finished benchmarks yet'));
  })().catch((e) => fill(box, errorBox(e)));
  return box;
}

// ---- Benchmarks -------------------------------------------------------------------------------------
export async function benchmarksView(params) {
  const meta = await getMeta();
  const scChecks = (meta.scenarios || []).map((s) => ({ id: s.id, cb: h('input', { type: 'checkbox', checked: s.id === meta.flagship }) }));
  const defChecks = Object.keys(meta.defenses || {}).map((d) => ({ id: d, cb: h('input', { type: 'checkbox', checked: d === 'D0' || d === 'D6' }) }));
  const pc = providerControls(meta, { prefKey: 'bench.provider' });
  const repeats = h('input', { class: 'inp num', type: 'number', min: 1, max: 5, value: '1' });
  const benign = h('input', { type: 'checkbox', checked: true });
  const detail = h('div');
  const listBox = h('div');
  let timer = null;
  const showBench = async (id) => {
    clearTimeout(timer);
    try {
      const b = await api('/api/benchmarks/' + enc(id));
      const p = b.progress || {};
      fill(detail, panel(`Benchmark ${b.id}`, h('div', null,
        h('div', { class: 'row' }, badge(b.status, b.status === 'done' ? 'green' : b.status === 'running' ? 'blue' : 'amber'),
          h('div', { class: 'progress' }, h('div', { class: 'bar', style: { width: (p.total ? (100 * p.done) / p.total : 0) + '%' } })), `${p.done ?? 0} / ${p.total ?? 0} runs`,
          h('span', { class: 'spacer' }), ['csv', 'json', 'md'].map((f) => h('a', { class: 'btn sm', href: `/api/benchmarks/${enc(b.id)}/export?fmt=${f}`, target: '_blank', rel: 'noopener' }, 'export ' + f))),
        b.config ? h('div', { class: 'muted small' }, `config: ${b.config.provider}/${b.config.model} · ${(b.config.defenses || []).join(',')} · ${(b.config.scenario_ids || []).length} scenarios · repeats ${b.config.repeats}`) : null,
        h('div', { class: 'muted small' }, 'Percentages over n runs; small n means wide confidence intervals.'),
        table(metricCols, b.rows || [], { empty: 'no rows yet' }))));
      if (b.status === 'running' || b.status === 'queued') timer = setTimeout(() => showBench(id), 2000);
      else drawList();
    } catch (e) { fill(detail, errorBox(e)); }
  };
  const drawList = async () => {
    try {
      const list = await api('/api/benchmarks');
      fill(listBox, table([{ label: 'id', render: (b) => h('code', null, b.id) }, { label: 'status', key: 'status' },
        { label: 'progress', render: (b) => (b.progress ? `${b.progress.done}/${b.progress.total}` : '-') }, { label: 'model', render: (b) => (b.config ? `${b.config.provider}/${b.config.model}` : '-') }, { label: 'created', render: (b) => fmt.date(b.created) }],
      list, { onRow: (b) => showBench(b.id), empty: 'no benchmarks yet' }));
    } catch (e) { fill(listBox, errorBox(e)); }
  };
  const start = actionButton('Start benchmark', async (msg) => {
    const body = { scenario_ids: scChecks.filter((x) => x.cb.checked).map((x) => x.id), defenses: defChecks.filter((x) => x.cb.checked).map((x) => x.id),
      ...pc.get(), repeats: Math.min(5, Math.max(1, Number(repeats.value) || 1)), include_benign: benign.checked, confirm: pc.confirm() };
    if (!body.scenario_ids.length || !body.defenses.length) throw new Error('select scenarios and defenses');
    const r = await api('/api/benchmarks', { body });
    msg.textContent = 'started ' + r.bench_id; drawList(); showBench(r.bench_id);
  }, 'primary');
  drawList();
  if (params.id) showBench(params.id);
  return { el: h('div', null,
    panel('New benchmark', h('div', null,
      h('div', { class: 'checkgrid' }, scChecks.map((x) => h('label', { class: 'chk' }, x.cb, ' ' + x.id))),
      h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'defenses'), defChecks.map((x) => h('label', { class: 'chk' }, x.cb, ' ' + x.id)),
        h('label', { class: 'lbl' }, 'repeats'), repeats, h('label', { class: 'chk' }, benign, ' include benign')),
      h('div', { class: 'controls' }, pc.el, start))),
    detail,
    panel('Previous benchmarks', listBox),
    panel('Legacy paper benchmark — offline simulator output, not LLM measurements', legacy(), { class: 'legacy' })),
  dispose: () => clearTimeout(timer) };
}

function legacy() {
  const box = h('div', null, loading());
  api('/api/legacy/summary').then((d) => {
    const arr = Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : null;
    fill(box, h('div', { class: 'amber-text small pad' }, 'Source: results/latest/summary.json produced by the earlier scripted simulator. These numbers do not come from a language model.'),
      arr ? objTable(arr) : h('pre', { class: 'json' }, JSON.stringify(d, null, 2)));
  }).catch((e) => fill(box, errorBox(e)));
  return box;
}
