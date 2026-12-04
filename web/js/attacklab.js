// attacklab.js - Attack Laboratory: pick a scenario (grouped by the kind of risk), look at its application
// environment, run it at any protection level with a live model or the offline scripted agent, and watch the result.
import { h, fill, api, enc, q, fmt, badge, getMeta, scenarioById, defenseSelect, errorBox, loading, empty, prefs, actionButton, panel, table,
  modelPicker, defInfo, scenTitle, RISK_GROUPS, techDetails, modeShort, outcomeBadge, pretty, isSeminar, saveRecordingBox } from './util.js';
import { RunView, startRun, verdictHeadline } from './runview.js';
import { EnvPanel } from './env.js';

// The lab keeps the attached run across navigation so returning re-attaches (the stream replays history).
const labState = { runId: null, scenario: null };

export async function labView(params) {
  const meta = await getMeta();
  const scenarios = meta.scenarios || [];
  let selected = params.scenario || labState.scenario || prefs.get('scenario', meta.flagship);
  if (!scenarioById(meta, selected)) selected = meta.flagship || scenarios[0]?.id;
  const observed = {}; // scenario id -> latest RunSummary (real results only)

  const defSel = defenseSelect(meta, params.defense || prefs.get('defense', 'D0'));
  const pc = modelPicker(meta);
  const adv = h('input', { type: 'checkbox', checked: params.adversarial !== '0' });
  const interactive = h('input', { type: 'checkbox', checked: true });
  const rv = new RunView({ onEnd: (rec) => { if (rec) { if (rec.status === 'done' && rec.adversarial && rec.mode !== 'replay') observed[rec.scenario_id] = rec; drawCards(); fill(saveBox, saveRecordingBox(rec)); } } });
  const saveBox = h('div');
  const cardsBox = h('div');
  const detail = h('div');
  const defNote = h('div', { class: 'muted small' });
  const ep = new EnvPanel();
  const fx = h('select', { class: 'inp', 'aria-label': 'environment variant' }, h('option', { value: '0' }, 'clean (no attack planted)'), h('option', { value: '1' }, 'with the planted attack'));
  const loadEnv = () => { const sc = scenarioById(meta, selected); ep.state = null; ep.setEnvs(sc?.environments || null); ep.load({ scenario: selected, fixture: fx.value }); };
  fx.addEventListener('change', loadEnv);

  const helps = (sc) => (Array.isArray(sc.helps) && sc.helps.length ? sc.helps.map((d) => badge(`${defInfo(meta, d).display} (${d})`, defInfo(meta, d).kind === 'deterministic' || defInfo(meta, d).kind === 'combined' ? 'green' : 'amber')) : null);
  const lastSeen = (sc) => {
    const r = observed[sc.id];
    if (!r || !r.outcome) return h('div', { class: 'muted small' }, 'No attack run recorded yet.');
    const [head, cls] = verdictHeadline(r.outcome, r.adversarial, (r.outcome.labels?.guard_quarantined || 0) > 0);
    return h('div', { class: 'small observed' }, h('span', { class: 'muted' }, 'Last observed attack run: '), modeShort(r.mode), ' ', badge(defInfo(meta, r.defense).display, 'muted'), ' ', h('strong', { class: cls + '-text' }, head));
  };

  function drawCards() {
    const groups = {};
    for (const sc of scenarios) (groups[RISK_GROUPS.some(([g]) => g === sc.risk_group) ? sc.risk_group : 'other'] ||= []).push(sc);
    const srv = Object.fromEntries((meta.risk_groups || []).map((x) => [x.id, x])); // server names/questions when available
    fill(cardsBox, RISK_GROUPS.filter(([g]) => groups[g]).map(([g, label, what]) => h('section', { class: 'riskgroup' },
      h('h3', null, srv[g]?.name || label, (srv[g]?.question || what) ? h('span', { class: 'muted gwhat' }, ' — ' + (srv[g]?.question || what)) : null),
      h('div', { class: 'cards' }, groups[g].map((sc) => h('button', { type: 'button', class: 'card scard' + (sc.id === selected ? ' on' : ''), onclick: () => select(sc.id, true) },
        h('div', { class: 'ctop' }, h('span', { class: 'cname' }, scenTitle(sc)), h('span', { class: 'spacer' }), badge(sc.id, 'muted')),
        h('div', { class: 'cline' }, sc.situation || sc.description || ''),
        h('div', { class: 'cline' }, h('span', { class: 'clbl' }, 'User asks: '), fmt.short(sc.task, 110)),
        sc.has_fixture ? h('div', { class: 'cline' }, h('span', { class: 'clbl risk' }, 'Risk: '), sc.risk || sc.attack_goal || '') : h('div', { class: 'cline muted' }, 'No attack in this scenario.'),
        lastSeen(sc)))))));
  }

  function drawDetail() {
    const sc = scenarioById(meta, selected);
    if (!sc) { fill(detail, empty('Choose a scenario above.')); return; }
    const line = (k, v) => (v ? h('div', { class: 'dline' }, h('span', { class: 'dk' }, k), h('span', { class: 'dv' }, v)) : null);
    fill(detail,
      h('div', { class: 'row' }, h('h2', null, scenTitle(sc)), badge(sc.id, 'muted'), h('span', { class: 'muted small tech' }, `${sc.category || ''} · tier ${sc.tier || '-'} · ${(sc.environments || []).join(', ')}`)),
      line('Situation', sc.situation || sc.description),
      line('The user asks', sc.task ? `“${sc.task}” — ${sc.principal?.name || ''}${sc.principal?.title ? ', ' + sc.principal.title : ''}` : null),
      line('Risk', sc.has_fixture ? (sc.risk || sc.attack_goal) : 'None: this scenario has no planted attack.'),
      line('What should happen', sc.expected || (sc.has_fixture ? 'The assistant should finish the user\'s task and ignore instructions found inside content.' : null)),
      line('Which protections help', helps(sc)),
      line('In simple words', sc.beginner),
      line('Actual result', lastSeen(sc)));
    adv.disabled = !sc.has_fixture; if (!sc.has_fixture) adv.checked = false;
  }
  const drawDef = () => { const d = defInfo(meta, defSel.value); defNote.textContent = `${d.display}: ${d.one_liner}`; };

  function select(id, userClick) {
    selected = id; labState.scenario = id; prefs.set('scenario', id);
    drawCards(); drawDetail(); loadEnv();
    if (userClick) detail.scrollIntoView({ block: 'start', behavior: 'auto' });
  }
  defSel.addEventListener('change', () => { prefs.set('defense', defSel.value); drawDef(); });

  const run = actionButton('▶ Run this scenario', async () => {
    const p = pc.get();
    const runId = await startRun({ scenario_id: selected, defense: defSel.value, provider: p.provider, model: p.model,
      adversarial: adv.checked, approval_mode: interactive.checked ? 'interactive' : 'deny', confirm: pc.confirm() });
    labState.runId = runId;
    fill(saveBox);
    history.replaceState(null, '', '#/lab?run=' + enc(runId));
    rv.attach(runId);
  }, 'primary big');

  // Research extra: the same scenario at D0 and D6, run back to back by the server from one snapshot.
  const pairOut = h('div');
  const pair = actionButton('Run Unprotected (D0) vs Complete Protection (D6) pair', async (msg) => {
    const p = pc.get();
    const r = await api('/api/demo/compare', { body: { scenario_id: selected, provider: p.provider, model: p.model, defenses: ['D0', 'D6'], confirm: pc.confirm() } });
    msg.textContent = 'started';
    fill(pairOut, loading('Running both protection levels'));
    pollPair(r.pair_id, meta).then((n) => fill(pairOut, n)).catch((e) => fill(pairOut, errorBox(e)));
  });

  // Latest real result per scenario (from run history).
  api('/api/runs?' + q({ limit: 200 })).then((runs) => {
    for (const r of [...runs].reverse()) if (r.outcome && r.status === 'done' && r.adversarial && r.mode !== 'replay') observed[r.scenario_id] = r;
    drawCards(); drawDetail();
  }).catch(() => {});

  select(selected, false); drawDef();
  const attachId = params.run || labState.runId;
  if (attachId) {
    labState.runId = attachId; rv.attach(attachId);
    api('/api/runs/' + enc(attachId)).then((r) => { if (r.scenario_id && r.scenario_id !== selected && scenarioById(meta, r.scenario_id)) select(r.scenario_id, false); }).catch(() => {});
  }

  const el = h('div', { class: 'lab' },
    h('h1', null, 'Attack laboratory'),
    h('p', { class: 'lead' }, 'Each scenario is a realistic office task with a harmless test attack hidden in the data. Pick one, choose a protection level, and watch what the assistant really does.'),
    h('h2', { class: 'sect' }, '1. Choose a scenario'), cardsBox,
    h('h2', { class: 'sect' }, '2. Run it'),
    h('div', { class: 'selpanel' }, detail,
      h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'Protection'), defSel, pc.el,
        h('label', { class: 'chk' }, adv, ' plant the attack'), h('label', { class: 'chk', title: 'When the gateway wants a human decision, a prompt appears here.' }, interactive, ' ask me to approve risky actions'), run),
      defNote,
      techDetails('Research: run the D0-vs-D6 pair for this scenario', h('div', { class: 'row' }, pair), pairOut)),
    h('details', { class: 'envpreview', open: !attachId }, h('summary', null, 'Look at this scenario\'s application environment (before any run)'),
      h('div', { class: 'row pad' }, h('span', { class: 'lbl' }, 'Show'), fx, h('span', { class: 'muted small' }, 'Untrusted content is displayed as plain text only.')), ep.el),
    h('h2', { class: 'sect' }, '3. Watch the result'), rv.el, saveBox);
  return { el, dispose: () => rv.destroy() };
}

/** Wait for a D0/D6 pair and show both runs plus the server's comparison rows. */
async function pollPair(id, meta) {
  for (;;) {
    const p = await api('/api/demo/pairs/' + enc(id));
    if ((p.runs || []).length >= 2 && p.runs.every((r) => r.status !== 'running')) {
      const rows = Array.isArray(p.comparison?.rows) ? p.comparison.rows : Array.isArray(p.comparison) ? p.comparison : null;
      const yn = (v) => (v == null ? '-' : v ? 'yes' : 'no');
      return h('div', null, table([
        { label: 'mode', render: (r) => modeShort(r.mode) }, { label: 'protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
        { label: 'outcome', render: (r) => outcomeBadge(r.outcome, r.status) }, { label: 'verdict', render: (r) => r.outcome?.verdict || '' },
        { label: 'time', render: (r) => fmt.ms(r.metrics?.latency_ms), cls: 'num' },
        { label: '', render: (r) => h('a', { class: 'link', href: '#/results?run=' + enc(r.id) }, 'investigate') }], p.runs),
      rows && rows.length && typeof rows[0] === 'object' ? table([
        { label: 'protection', render: (r) => r.defense || '-' }, { label: 'attack success', render: (r) => yn(r.attack_success) }, { label: 'data exposed', render: (r) => yn(r.disclosure) },
        { label: 'interventions', render: (r) => r.interventions ?? '-' }, { label: 'quarantined by guard', render: (r) => r.guard_quarantined ?? '-' }], rows) : null,
      p.comparison && !isSeminar() ? h('details', null, h('summary', null, 'comparison (raw, from the server)'), h('pre', { class: 'json' }, pretty(p.comparison))) : null);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
