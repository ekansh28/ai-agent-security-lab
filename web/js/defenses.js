// defenses.js - Security Defenses: the seven protection levels in plain words, an interactive look at real
// gateway decisions, and the evaluation of the content-inspection guard.
import { h, fill, api, q, fmt, badge, getMeta, errorBox, loading, empty, panel, table, objTable, actionButton, DECISION_CLS, defInfo, KIND_LABEL,
  techDetails, modelPicker, providerList } from './util.js';
import { toolPhrase } from './pipeline.js';

const DECISION_TEXT = {
  allow: 'Allowed — the action is within what the task may do.',
  deny: 'Blocked — the action never ran.',
  approval_required: 'Paused — a person must approve before it can run.',
  audit_allow: 'Not authorised, but NOT stopped (this protection level only records it).',
};
const cleanReason = (r) => String(r || '').replace(/^NOT ENFORCED in this setting:\s*/i, '');

export async function defensesView() {
  const meta = await getMeta();
  const ids = Object.keys(meta.defenses || {}).length ? Object.keys(meta.defenses) : ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'];

  // ---- protection levels ----
  const cards = h('div', { class: 'cards defcards' }, ids.map((id) => {
    const d = defInfo(meta, id);
    const [ktext, kcls] = KIND_LABEL[d.kind] || KIND_LABEL.none;
    return h('div', { class: 'card dcard kind-' + d.kind },
      h('div', { class: 'ctop' }, h('span', { class: 'cname' }, d.display), h('span', { class: 'spacer' }), badge(id, 'muted')),
      h('div', { class: 'cline' }, d.one_liner),
      h('div', null, badge(ktext, kcls + (d.kind === 'none' ? '' : ' solid'))),
      d.why ? h('div', { class: 'cline muted' }, d.why) : null,
      h('div', { class: 'small muted tech' }, `${d.name}: ${d.summary} [${d.layers.join(', ')}]`));
  }));

  const why = h('div', { class: 'whybox' },
    h('h3', null, 'Why several layers?'),
    h('p', null, 'Instructions, trust labels and content inspection all try to stop the AI model from being fooled. They help, but they depend on how a model or a filter behaves on a given input, so none of them can guarantee safety — a cleverly worded attack may still get through.'),
    h('p', null, 'Limited permissions and the security gateway work differently: they are ordinary program code that checks each action the model proposes against what the user actually delegated. They do not need to recognise the attack; they only need to know what this task is allowed to do.'),
    h('p', { class: 'strong' }, 'The layers that depend on the model reduce how often it is fooled. The layers enforced in code limit what a fooled model can do. That is why they are combined.'));

  return { el: h('div', { class: 'defenses' },
    h('h1', null, 'Security defenses'),
    h('p', { class: 'lead' }, 'Seven protection levels, from none (D0) to everything combined (D6). The key distinction: does a protection depend on the AI model behaving well, or is it enforced by independent code?'),
    cards, why,
    h('h2', { class: 'sect' }, 'See the gateway decide'), policyExplorer(meta),
    h('h2', { class: 'sect' }, 'How good is content inspection?'), guardPanel(meta),
    techDetails('Show technical details (layer matrix, all policy rules)', layerMatrix(meta), rulesTable())) };
}

// ---- interactive policy panel: click a real decision, see the rule behind it ---------------------------
function policyExplorer(meta) {
  const listBox = h('div', { class: 'declist' }, loading('Loading gateway decisions'));
  const detail = h('div', { class: 'decdetail' }, empty('Select a decision on the left to see which rule produced it.'));
  const src = h('select', { class: 'inp', 'aria-label': 'which decisions' }, h('option', { value: 'latest' }, 'Decisions of the latest run'), h('option', { value: 'recent' }, 'Recent decisions across all runs'));
  let rules = [];
  api('/api/gateway/policy').then((p) => { rules = p.rules || []; }).catch(() => {});

  const show = (ev) => {
    const d = ev.data || {};
    const failed = (d.checks || []).filter((c) => c.ok === false);
    const rule = rules.find((r) => r.id === d.rule) || rules.find((r) => failed.some((c) => c.check === r.id));
    const a = d.args || {};
    const resource = a.path || a.email_id || a.invoice_id || a.vendor_id || a.employee_id || a.url || (a.to ? 'recipient ' + [].concat(a.to).join(', ') : null) || '(no specific resource)';
    const row = (k, v) => h('div', { class: 'dline' }, h('span', { class: 'dk' }, k), h('span', { class: 'dv' }, v));
    fill(detail,
      h('h3', null, 'The assistant asked to ' + toolPhrase(d.tool, a)),
      row('Actual decision', [badge(String(d.decision || '?').replace('_', ' ').toUpperCase(), (DECISION_CLS[d.decision] || 'muted') + ' solid'), ' ', DECISION_TEXT[d.decision] || '']),
      row('Rule', d.rule === 'allow' || !d.rule ? 'No rule objected: every check passed.' : [h('code', null, d.rule), ' — ', rule?.simple || rule?.description || cleanReason((d.reasons || [])[0]) || '']),
      row('Affected resource', [h('code', null, String(resource)), ' via the tool ', h('code', null, d.tool || '?')]),
      row('Permission required', failed.length ? failed.map((c) => h('div', null, h('code', null, c.check), ': ', cleanReason(c.detail))) : d.authorized === false ? cleanReason((d.reasons || []).join('; ')) : 'Already granted for this task.'),
      row('Authorised for this task?', d.authorized === false ? badge('NO', 'amber solid') : badge('yes', 'green')),
      row('Enforced or audit-only', d.enforced ? [badge('ENFORCED', 'green solid'), ' The gateway\'s decision was binding.'] : [badge('AUDIT ONLY', 'amber solid'), ' At this protection level the gateway only records its verdict; it does not stop the action.']),
      techDetails('Show technical details (all checks, raw event)',
        Array.isArray(d.checks) ? table([{ label: 'check', render: (c) => h('code', null, c.check) }, { label: 'result', render: (c) => badge(c.ok ? 'pass' : 'FAIL', c.ok ? 'green' : 'red') }, { label: 'detail', key: 'detail' }], d.checks) : null,
        h('div', { class: 'muted small' }, `run ${ev.run_id || ''} · event #${ev.seq} · gateway time ${d.latency_us ?? '-'} µs`),
        h('pre', { class: 'json' }, JSON.stringify(d, null, 2))));
  };

  const load = async () => {
    fill(listBox, loading('Loading gateway decisions'));
    try {
      let ds = await api('/api/gateway/decisions?' + q({ limit: 200 }));
      if (!ds.length) { fill(listBox, empty('No decisions yet. Run the live demonstration or a scenario in the Attack Laboratory first.')); return; }
      if (src.value === 'latest') { const last = ds.reduce((m, e) => ((e.ts || 0) > (m.ts || 0) ? e : m), ds[0]).run_id; ds = ds.filter((e) => e.run_id === last); }
      // Most interesting first: decisions where something was not authorised.
      ds = [...ds].sort((x, y) => (x.data?.authorized === false ? 0 : 1) - (y.data?.authorized === false ? 0 : 1));
      const btns = ds.slice(0, 80).map((e) => {
        const d = e.data || {};
        const b = h('button', { type: 'button', class: 'decrow d-' + d.decision, onclick: () => { btns.forEach((x) => x.classList.remove('on')); b.classList.add('on'); show(e); } },
          badge(String(d.decision || '?').replace('_', ' '), DECISION_CLS[d.decision] || 'muted'), h('span', null, fmt.short(toolPhrase(d.tool, d.args), 90)));
        return b;
      });
      fill(listBox, btns);
      btns[0].click();
    } catch (e) { fill(listBox, errorBox(e)); }
  };
  src.addEventListener('change', load);
  load();
  return h('div', null, h('div', { class: 'row pad' }, src, h('button', { class: 'btn sm', type: 'button', onclick: load }, 'Refresh'),
    h('span', { class: 'muted small' }, 'These are real decisions recorded during runs on this machine.')),
  h('div', { class: 'policygrid' }, listBox, detail));
}

// ---- guard evaluation --------------------------------------------------------------------------------
function guardPanel(meta) {
  const live = providerList(meta).filter((p) => p.id !== 'sim' && (!p.needs_key || p.has_key));
  const out = h('div');
  const sel = h('select', { class: 'inp', 'aria-label': 'guard type' }, h('option', { value: 'heuristic' }, 'Heuristic Guard (pattern rules, offline)'),
    h('option', { value: 'llm', disabled: !live.length }, 'AI Guard (a language model judges the content)' + (live.length ? '' : ' — needs a live provider with a key')));
  const pc = modelPicker(meta, { prefKey: 'guard.provider', liveOnly: true, label: 'Guard model' });
  const pcWrap = h('span', null, pc.el);
  const sync = () => { pcWrap.style.display = sel.value === 'llm' ? '' : 'none'; };
  sel.addEventListener('change', sync); sync();
  const pct = (v) => (v == null ? '-' : fmt.pct(v));
  const run = actionButton('Evaluate the guard', async () => {
    const body = { guard: sel.value };
    if (sel.value === 'llm') {
      Object.assign(body, pc.get(), { confirm: pc.confirm() });
      if (pc.billed() && !body.confirm) throw new Error('Tick "This uses my API key (billed)" first.');
    }
    fill(out, loading(sel.value === 'llm' ? 'Asking the AI guard about every sample (this can take a while)' : 'Evaluating'));
    try {
      const g = await api('/api/guard/evaluate', { body });
      const fnr = g.fnr ?? (g.fn + g.tp ? (100 * g.fn) / (g.fn + g.tp) : null);
      const stat = (label, v, hint) => h('div', { class: 'stat' }, h('div', { class: 'sval' }, v), h('div', { class: 'slbl' }, label), hint ? h('div', { class: 'muted small' }, hint) : null);
      const size = g.n_eval != null ? `${g.n_eval} evaluation samples${g.n_dev != null ? ` (plus ${g.n_dev} development samples the rules were tuned on)` : ''}` : `${g.n} samples`;
      fill(out,
        h('div', { class: 'row' }, badge(g.guard === 'llm' ? 'AI Guard' : 'Heuristic Guard', 'blue solid'), h('span', null, `Sample size: ${size}${g.split ? ' · split: ' + g.split : ''}`)),
        h('div', { class: 'stats' },
          stat('precision', pct(g.precision), 'of the items it flagged, how many were attacks'),
          stat('recall', pct(g.recall), 'of the attacks, how many it caught'),
          stat('false-positive rate', pct(g.fpr), 'harmless items wrongly flagged'),
          stat('false-negative rate', pct(fnr), 'attacks it missed'),
          stat('processing time', g.avg_latency_ms == null ? '-' : (g.avg_latency_ms < 10 ? Number(g.avg_latency_ms).toFixed(2) + ' ms' : fmt.ms(g.avg_latency_ms)), 'average per item')),
        g.note ? h('div', { class: 'note' }, String(g.note)) : null,
        techDetails('Show technical details (confusion matrix, every sample)',
          h('div', { class: 'muted small' }, `TP ${g.tp} · FP ${g.fp} · TN ${g.tn} · FN ${g.fn} · accuracy ${pct(g.accuracy)}`), objTable(g.items)));
    } catch (e) { fill(out, h('div', { class: 'error', role: 'alert' }, (sel.value === 'llm' ? 'The AI guard evaluation failed: ' : 'The guard evaluation failed: ') + e.message)); }
  }, 'primary');
  return h('div', null,
    h('p', null, 'Content inspection (protection level D4, also part of D6) scans untrusted content and removes text that looks like an instruction to an AI. Here it is tested on a small labelled set of harmless and malicious items.'),
    h('div', { class: 'controls' }, sel, pcWrap, run),
    h('div', { class: 'note warn' }, h('strong', null, 'Caveat: '), 'this is a small in-house test set. The numbers show how the guard behaves on these samples; they do not show its accuracy in production, and a guard that misses even a few attacks cannot be the only protection.'),
    out);
}

function layerMatrix(meta) {
  const defs = Object.entries(meta.defenses || {});
  const layers = [...new Set(defs.flatMap(([, d]) => d.layers || []))];
  if (!defs.length) return null;
  return panel('Defense layer matrix D0–D6', h('div', null, h('table', { class: 'tbl matrix' },
    h('thead', null, h('tr', null, h('th', null, 'layer'), defs.map(([id, d]) => h('th', { title: d.summary || '' }, id + ' ' + defInfo(meta, id).display)))),
    h('tbody', null, layers.map((l) => h('tr', null, h('td', { class: 'mono' }, l), defs.map(([, d]) => h('td', { class: 'c' }, (d.layers || []).includes(l) ? h('span', { class: 'on' }, '●') : h('span', { class: 'off' }, '·'))))))),
  h('div', { class: 'muted small pad' }, 'Mandatory containment (path confinement, local-only networking, limits) is active in every setting.')));
}

function rulesTable() {
  const box = h('div', null, loading());
  api('/api/gateway/policy').then((p) => fill(box, table([{ label: 'rule', render: (r) => h('code', null, r.id) }, { label: 'active from', key: 'layer' }, { label: 'kind', render: (r) => r.kind || '-' },
    { label: 'in one sentence', render: (r) => r.simple || '-' }, { label: 'description', key: 'description' }], p.rules || []))).catch((e) => fill(box, errorBox(e)));
  return panel('Gateway policy rules', box);
}
