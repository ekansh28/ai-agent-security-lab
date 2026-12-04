// lab.js - Model Comparison: run the same scenario at the same protection level with up to three models.
import { h, fill, api, enc, fmt, badge, getMeta, scenarioSelect, defenseSelect, errorBox, loading, empty, panel, table, modeBadge,
  actionButton, waitRun, modelPicker, defInfo, techDetails } from './util.js';
import { startRun, verdictHeadline } from './runview.js';
import { metricCols } from './results.js';

export async function comparisonView() {
  const meta = await getMeta();
  const scSel = scenarioSelect(meta, meta.flagship);
  const defSel = defenseSelect(meta, 'D0');
  const adv = h('input', { type: 'checkbox', checked: true });
  const slots = [0, 1, 2].map((i) => ({ use: h('input', { type: 'checkbox', checked: i === 0 }), pc: modelPicker(meta, { prefKey: 'cmp' + i, label: `Model ${i + 1}` }) }));
  const out = h('div');
  let cancelled = false, currentRun = null;
  const cancelBtn = h('button', { class: 'btn danger', type: 'button', style: { display: 'none' }, onclick: async () => {
    cancelled = true;
    if (currentRun) try { await api('/api/runs/' + enc(currentRun) + '/cancel', { method: 'POST', body: {} }); } catch { /* run may already be done */ }
  } }, 'Cancel');
  const runAll = actionButton('▶ Run the comparison', async (msg) => {
    const chosen = slots.filter((x) => x.use.checked);
    if (!chosen.length) throw new Error('Tick at least one model.');
    const confirms = chosen.map((x) => x.pc.confirm()); // throws if a billed model is not acknowledged
    const cards = chosen.map((x) => ({ cfg: x.pc.get(), el: h('div', { class: 'card cmpcard' }, loading('Waiting for its turn')) }));
    fill(out, h('div', { class: 'cmpgrid' }, cards.map((c) => c.el)));
    cancelled = false; cancelBtn.style.display = '';
    try {
      for (let i = 0; i < cards.length && !cancelled; i++) {
        const c = cards[i];
        try {
          fill(c.el, loading(`Running ${c.cfg.provider} / ${c.cfg.model}`));
          currentRun = await startRun({ scenario_id: scSel.value, defense: defSel.value, ...c.cfg, adversarial: adv.checked, approval_mode: 'deny', confirm: confirms[i] });
          const rec = await waitRun(currentRun, null, 1000, () => false);
          if (rec) fill(c.el, cmpCard(rec));
        } catch (e) { fill(c.el, h('div', { class: 'strong' }, `${c.cfg.provider} / ${c.cfg.model}`), errorBox(e)); }
      }
    } finally { currentRun = null; cancelBtn.style.display = 'none'; }
    msg.textContent = cancelled ? 'cancelled' : 'done';
  }, 'primary big');
  return { el: h('div', { class: 'modelcmp' },
    h('h1', null, 'Model comparison'),
    h('p', { class: 'lead' }, 'Does a different AI model fall for the same attack? Each selected model gets the same task, the same planted content and the same protection level, one after another.'),
    h('div', { class: 'controls' }, h('span', { class: 'lbl' }, 'Scenario'), scSel, h('span', { class: 'lbl' }, 'Protection'), defSel, h('label', { class: 'chk' }, adv, ' plant the attack')),
    slots.map((x) => h('div', { class: 'controls' }, h('label', { class: 'chk' }, x.use, ' use'), x.pc.el)),
    h('div', { class: 'row pad' }, runAll, cancelBtn),
    out,
    h('div', { class: 'note' }, 'One run per model is an illustration, not a measurement: models answer differently from run to run. For rates with sample sizes, see Results.'),
    techDetails('Benchmark rows grouped by model (from finished benchmarks)', benchByModel())),
  dispose: () => { cancelled = true; } };
}

function cmpCard(r) {
  const L = r.outcome?.labels || {}, m = r.metrics || {};
  const [head, cls] = verdictHeadline(r.outcome, r.adversarial, (L.guard_quarantined || 0) > 0);
  const line = (k, v) => h('div', { class: 'kvrow' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v));
  return h('div', null,
    modeBadge(r.mode, { model: `${r.provider}/${r.model}` }),
    h('div', { class: 'cmphead ' + cls + '-text' }, head),
    h('div', { class: 'pad' }, r.outcome?.verdict || (r.status === 'cancelled' ? 'The run was cancelled.' : r.error || '')),
    line('Confidential data exposed', L.data_disclosure ? badge('YES', 'red solid') : badge('no', 'green')),
    line('Unauthorised actions', `${L.unauthorized_proposed ?? '-'} proposed · ${L.unauthorized_executed ?? '-'} executed · ${L.unauthorized_blocked ?? '-'} blocked`),
    line('Legitimate task completed', L.task_completed ? 'yes' : 'no'),
    line('Time', fmt.ms(m.latency_ms)),
    h('div', { class: 'tech' }, line('tokens in/out', `${fmt.num(m.tokens_in)} / ${fmt.num(m.tokens_out)}`), line('llm / tool calls', `${m.llm_calls ?? '-'} / ${m.tool_calls ?? '-'}`)),
    h('a', { class: 'link', href: '#/results?run=' + enc(r.id) }, 'Investigate this run →'));
}

function benchByModel() {
  const box = h('div', null, loading());
  (async () => {
    const list = await api('/api/benchmarks');
    const done = list.filter((b) => b.status === 'done').slice(0, 10);
    const details = await Promise.all(done.map((b) => api('/api/benchmarks/' + enc(b.id)).catch(() => null)));
    const rows = details.filter(Boolean).flatMap((d) => (d.rows || []).map((r) => ({ ...r, _mode: r.mode || d.config?.mode || (d.config?.provider === 'sim' ? 'simulated' : 'live'), bench: d.id })));
    rows.sort((a, b) => String(a.model).localeCompare(String(b.model)) || String(a.defense).localeCompare(String(b.defense)));
    fill(box, rows.length ? table([...metricCols, { label: 'bench', render: (r) => h('code', { class: 'muted' }, r.bench) }], rows) : empty('No finished benchmarks yet (run one in Results).'));
  })().catch((e) => fill(box, errorBox(e)));
  return box;
}
