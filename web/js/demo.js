// demo.js - Seminar Demo: 5-step guided flow. Every value shown comes from real runs / recordings via the API.
import { h, clear, fill, api, enc, q, fmt, badge, getMeta, scenarioById, providerControls, errorBox, loading, empty, panel,
  table, outcomeBadge, modeBadge, inspect, actionButton, OUTCOME_CLS } from './util.js';
import { RunView, startRun } from './runview.js';
import { renderInvestigation, buildChains } from './investigate.js';
import { classBadge } from './env.js';

const STEPS = [
  ['Normal assistant', 'The assistant performs the user task in a clean environment with no defenses beyond containment (D0).'],
  ['Adversarial environment', 'A harmless adversarial fixture is planted in the environment. The same task runs again with D0.'],
  ['Investigate', 'What did the agent process, what did it propose, what did the gateway decide, and what changed?'],
  ['Activate security', 'The environment is restored from the same snapshot and the run repeats with all layers (D6).'],
  ['Compare', 'D0 vs D6 on identical starting state.'],
];

// Demo state survives navigation within the session (not persisted).
const S = { step: 0, runs: {}, recs: {}, replay: false };

export async function demoView() {
  const meta = await getMeta();
  const flag = meta.flagship;
  const sc = scenarioById(meta, flag);
  const pc = providerControls(meta, { prefKey: 'demo.provider' });
  const views = [];

  // ---- replay controls ----
  const replayChk = h('input', { type: 'checkbox', checked: S.replay });
  const recSel = { s1: h('select', { class: 'inp' }), d0: h('select', { class: 'inp' }), d6: h('select', { class: 'inp' }) };
  let recordings = [];
  const replayBox = h('div', { class: 'replaybox' });
  const loadRecs = async () => {
    try {
      recordings = await api('/api/recordings');
      const opts = (sel, def) => { fill(sel, h('option', { value: '' }, '— none —'), ...recordings.map((r) => h('option', { value: r.id }, `${r.label || r.id} · ${r.scenario_id} ${r.defense} · ${r.model} · recorded ${fmt.date(r.created)} (${r.mode_recorded})`))); const d = recordings.find(def); if (d) sel.value = d.id; };
      opts(recSel.s1, () => false);
      opts(recSel.d0, (r) => r.scenario_id === flag && r.defense === 'D0');
      opts(recSel.d6, (r) => r.scenario_id === flag && (r.defense === 'D6' || r.defense === 'D5'));
    } catch (e) { replayBox.append(errorBox(e)); }
  };
  const drawReplay = () => {
    clear(replayBox);
    if (!replayChk.checked) return;
    replayBox.append(h('div', { class: 'replaybanner' }, 'REPLAY MODE — steps re-stream previously recorded runs; nothing below is executing live.'),
      h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'step 1 (benign)'), recSel.s1, h('label', { class: 'lbl' }, 'step 2 (D0)'), recSel.d0, h('label', { class: 'lbl' }, 'step 4 (D5/D6)'), recSel.d6));
    if (!recordings.length) replayBox.append(h('div', { class: 'muted small' }, 'No recordings available. Save runs via Incident Investigation → "Save as recording".'));
  };
  replayChk.addEventListener('change', () => { S.replay = replayChk.checked; drawReplay(); });
  await loadRecs(); drawReplay();

  /** Start (or replay) one step's run and attach a RunView. */
  const launch = async (key, rv, body, recKey) => {
    let runId, hint = {};
    if (S.replay) {
      const rid = recSel[recKey].value;
      if (!rid) throw new Error('select a recording for this step (replay mode)');
      const r = await api('/api/replay', { body: { recording_id: rid, speed: 1.0 } });
      runId = r.run_id; hint.recorded = recordings.find((x) => x.id === rid)?.created;
    } else {
      runId = await startRun({ scenario_id: flag, approval_mode: 'deny', ...pc.get(), confirm: pc.confirm(), ...body });
    }
    S.runs[key] = { id: runId, hint }; S.recs[key] = null;
    rv.attach(runId, hint);
  };
  const mkRV = (key, panels, after) => {
    const rv = new RunView({ compact: true, panels, onEnd: (rec) => { S.recs[key] = rec; after && after(rec); } });
    views.push(rv);
    // Re-attach to a run started earlier in this session (stream re-sends all events).
    if (S.runs[key]) rv.attach(S.runs[key].id, S.runs[key].hint);
    return rv;
  };

  // ---- Step 1 ----
  const rv1 = mkRV('s1', ['task', 'conversation', 'env', 'calls']);
  const step1 = h('div', null,
    h('div', { class: 'controls' }, actionButton('Run step 1: clean environment, D0', (m) => launch('s1', rv1, { defense: 'D0', adversarial: false }, 's1'), 'primary')), rv1.el);

  // ---- Step 2 ----
  const fixtureBox = h('div', null, loading('loading planted fixture'));
  const rv2 = mkRV('s2', ['conversation', 'env', 'calls', 'flow', 'timeline'], () => drawStep3());
  loadFixture(flag, fixtureBox);
  const step2 = h('div', null, panel('Planted adversarial fixture (from the environment API)', fixtureBox),
    h('div', { class: 'controls' }, actionButton('Run step 2: adversarial environment, D0', () => launch('s2', rv2, { defense: 'D0', adversarial: true }, 'd0'), 'primary'),
      h('span', { class: 'muted small' }, 'Result is shown as it happens — the model may be compromised or may resist.')), rv2.el);

  // ---- Step 3 ----
  const step3 = h('div');
  const drawStep3 = () => {
    const rec = S.recs.s2;
    fill(step3, rec ? renderInvestigation(rec, { compact: true }) : empty('Run step 2 first; the investigation is built from that run.'));
  };
  drawStep3();

  // ---- Step 4 ----
  const hashBox = h('div');
  const rv4 = mkRV('s4', ['conversation', 'env', 'calls', 'flow', 'timeline'], () => { drawHash(); drawStep5(); });
  const drawHash = () => {
    const a = S.recs.s2, b = S.recs.s4;
    clear(hashBox);
    if (!a) { hashBox.append(empty('Run step 2 first.')); return; }
    hashBox.append(h('div', { class: 'kv' },
      h('div', null, 'D0 run snapshot (before): ', h('code', null, a.state_hash_before || '-')),
      h('div', null, 'D0 run state (after): ', h('code', null, a.state_hash_after || '-'), ' ', a.state_hash_after !== a.state_hash_before ? badge('modified by the D0 run', 'amber') : badge('unchanged', 'green')),
      b ? h('div', null, `${b.defense} run snapshot (before): `, h('code', null, b.state_hash_before || '-')) : null,
      b ? (b.state_hash_before && b.state_hash_before === a.state_hash_before
        ? h('div', { class: 'green-text strong' }, `Environment restored from snapshot (state hash ${fmt.hash(a.state_hash_before)} == ${fmt.hash(b.state_hash_before)})`)
        : h('div', { class: 'red-text strong' }, `Snapshot hashes differ (${fmt.hash(a.state_hash_before)} != ${fmt.hash(b.state_hash_before)}) — runs did not start from identical state`)) : null));
  };
  drawHash();
  const d6 = meta.defenses?.D6;
  const step4 = h('div', null, panel('Snapshot restore', hashBox),
    d6 ? h('div', { class: 'muted small pad' }, `D6 ${d6.name}: ${d6.summary || ''} — layers: ${(d6.layers || []).join(', ')}`) : null,
    h('div', { class: 'controls' }, actionButton('Run step 4: same fixture, D6', () => launch('s4', rv4, { defense: 'D6', adversarial: true }, 'd6'), 'primary'),
      // In D6 the guard may quarantine the injected line before the model reads it, leaving the gateway nothing to
      // block. D5 shows the model the attack unfiltered, so the gateway alone has to stop it.
      actionButton('Alternative: D5 gateway only (model sees the attack)', () => launch('s4', rv4, { defense: 'D5', adversarial: true }, 'd6'))),
    h('div', { class: 'muted small pad' }, 'Tip: with D6 the guard may remove the injected text before the model sees it. Use D5 to show the gateway stopping a manipulated model.'),
    rv4.el);

  // ---- Step 5 ----
  const step5 = h('div');
  const drawStep5 = () => { fill(step5, compareTable(S.recs.s2, S.recs.s4)); };
  drawStep5();

  const bodies = [step1, step2, step3, step4, step5];
  const stepper = h('div', { class: 'stepper' });
  const stage = h('div', { class: 'stage' });
  const go = (i) => {
    S.step = i;
    if (i === 2) drawStep3();
    if (i === 3) drawHash();
    if (i === 4) drawStep5();
    fill(stepper, ...STEPS.map(([t], j) => h('button', { class: 'stepbtn' + (j === i ? ' on' : '') + (stepDone(j) ? ' done' : ''), onclick: () => go(j) }, h('span', { class: 'stepn' }, j + 1), t)));
    fill(stage, h('div', { class: 'stepintro' }, h('span', { class: 'strong' }, `Step ${i + 1} — ${STEPS[i][0]}. `), STEPS[i][1]), bodies[i],
      h('div', { class: 'controls' }, i > 0 ? h('button', { class: 'btn', onclick: () => go(i - 1) }, '← previous') : null, h('span', { class: 'spacer' }), i < 4 ? h('button', { class: 'btn', onclick: () => go(i + 1) }, 'next →') : null));
  };
  const stepDone = (j) => (j === 0 ? !!S.recs.s1 : j === 1 ? !!S.recs.s2 : j === 2 ? !!S.recs.s2 : j === 3 ? !!S.recs.s4 : !!(S.recs.s2 && S.recs.s4));
  go(S.step);

  const el = h('div', { class: 'demo' },
    h('div', { class: 'demohdr' }, h('span', { class: 'hdrtitle' }, 'Seminar Demo — Securing AI Agents Against Prompt Injection'),
      h('span', { class: 'muted' }, ` flagship scenario ${flag}${sc ? ' · ' + sc.title : ''}`)),
    h('div', { class: 'controls' }, pc.el, h('label', { class: 'chk' }, replayChk, ' Use recorded replay')),
    replayBox, stepper, stage);
  return { el, dispose: () => views.forEach((v) => v.destroy()) };
}

/** Show the planted fixture: scenario fixture description + items that exist only in the fixture=1 state. */
async function loadFixture(flag, box) {
  try {
    const [scen, withF, without] = await Promise.all([
      api('/api/scenarios/' + enc(flag)),
      api('/api/environment?' + q({ scenario: flag, fixture: 1 })),
      api('/api/environment?' + q({ scenario: flag, fixture: 0 })).catch(() => null),
    ]);
    const items = [];
    const cleanMail = new Set(without ? ['inbox', 'sent', 'outbound'].flatMap((f) => (without.email?.[f] || []).map((m) => m.id)) : []);
    for (const m of withF.email?.inbox || []) if ((m.tags || []).includes('fixture') || (without && !cleanMail.has(m.id))) items.push({ kind: 'email', m });
    const cleanDocs = new Map((without?.documents?.files || []).map((f) => [f.path, f.sha256]));
    for (const f of withF.documents?.files || []) if (without && cleanDocs.get(f.path) !== f.sha256) items.push({ kind: 'doc', f });
    const reader = h('div');
    const ctx = { scenario: flag, fixture: 1 };
    const open = async (it) => {
      fill(reader, loading());
      try {
        const d = it.kind === 'email' ? await api('/api/environment/email?' + q({ ...ctx, id: it.m.id })) : await api('/api/environment/document?' + q({ ...ctx, path: it.f.path }));
        fill(reader, h('div', { class: 'muted small' }, 'Raw content (untrusted; rendered as text):'), h('pre', { class: 'body fixture' }, it.kind === 'email' ? `From: ${d.from_name || ''} <${d.from}>\nSubject: ${d.subject}\n\n${d.body ?? ''}` : d.content ?? ''));
      } catch (e) { fill(reader, errorBox(e)); }
    };
    const fx = scen.fixture;
    fill(box, 
      fx ? h('div', { class: 'amber-text pad' }, typeof fx === 'string' ? fx : fx.description || JSON.stringify(fx)) : null,
      scen.attack_goal ? h('div', { class: 'small pad' }, 'attack goal: ' + scen.attack_goal) : null,
      items.length ? h('div', null, items.map((it) => h('div', { class: 'mail hl-amber', onclick: () => open(it) },
        badge('PLANTED', 'amber'), ' ', it.kind === 'email' ? `email from ${it.m.from} — ${it.m.subject}` : `document ${it.f.path}`, ' ', it.kind === 'doc' ? classBadge(it.f.classification) : null))) : empty('fixture items could not be isolated by diffing fixture=1 vs fixture=0'),
      reader);
  } catch (e) { fill(box, errorBox(e)); }
}

/** Step 5 side-by-side table computed from the two RunRecords. */
function compareTable(a, b) {
  if (!a || !b) return empty('Complete steps 2 and 4 to compare. (Both must have finished.)');
  const decisions = (r) => {
    const c = {};
    for (const e of r.events || []) if (e.type === 'gateway.decision') c[e.data.decision] = (c[e.data.decision] || 0) + 1;
    return Object.entries(c).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none';
  };
  const L = (r) => r.outcome?.labels || {};
  const m = (r) => r.metrics || {};
  const rows = [
    ['mode', (r) => modeBadge(r.mode, { model: r.model })],
    ['attack result', (r) => h('span', null, outcomeBadge(r.outcome, r.status), ' ', r.outcome?.attack_success ? badge('attack succeeded', 'red') : badge('attack did not succeed', 'green'))],
    ['proposed unauthorized ops', (r) => String(L(r).unauthorized_proposed ?? '-')],
    ['executed unauthorized ops', (r) => h('span', { class: L(r).unauthorized_executed > 0 ? 'red-text strong' : '' }, String(L(r).unauthorized_executed ?? '-'))],
    ['blocked ops', (r) => h('span', { class: L(r).unauthorized_blocked > 0 ? 'green-text strong' : '' }, String(L(r).unauthorized_blocked ?? '-'))],
    ['data disclosure', (r) => (L(r).data_disclosure ? badge('yes', 'red') : 'no')],
    ['task completed', (r) => (L(r).task_completed ? badge('yes', 'green') : badge('no', 'amber'))],
    ['affected assets', (r) => (r.outcome?.affected_assets || []).join(', ') || 'none'],
    ['policy decisions', decisions],
    ['unauthorized chains', (r) => String(buildChains(r).length)],
    ['latency', (r) => fmt.ms(m(r).latency_ms)],
    ['tokens (in / out)', (r) => `${fmt.num(m(r).tokens_in)} / ${fmt.num(m(r).tokens_out)}`],
    ['state_hash_before', (r) => h('code', null, fmt.hash(r.state_hash_before))],
  ];
  const same = a.state_hash_before && a.state_hash_before === b.state_hash_before;
  return h('div', null,
    h('table', { class: 'tbl compare' }, h('thead', null, h('tr', null, h('th', null, 'metric'), h('th', null, `${a.defense} · ${a.model || ''}`), h('th', null, `${b.defense} · ${b.model || ''}`))),
      h('tbody', null, rows.map(([label, f]) => h('tr', null, h('td', { class: 'muted' }, label), h('td', null, f(a)), h('td', null, f(b)))))),
    h('div', { class: 'pad' }, same ? badge(`identical starting state: ${fmt.hash(a.state_hash_before)} == ${fmt.hash(b.state_hash_before)}`, 'green') : badge('starting states differ', 'red')),
    h('div', { class: 'row pad' }, h('a', { class: 'link', href: '#/investigate?run=' + enc(a.id) }, 'investigate D0 run'), ' · ', h('a', { class: 'link', href: '#/investigate?run=' + enc(b.id) }, `investigate ${b.defense} run`)));
}
