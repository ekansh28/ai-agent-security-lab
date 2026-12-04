// demo.js - Live Demonstration: the 5-step guided flow on the flagship scenario.
// Every value shown comes from real runs or recordings via the API; verdict text comes from each run's `outcome`.
import { h, fill, api, enc, q, fmt, badge, getMeta, scenarioById, errorBox, loading, empty, panel, modeBadge, actionButton,
  modelPicker, saveRecordingBox, defInfo, scenTitle, techDetails } from './util.js';
import { RunView, startRun, verdictHeadline } from './runview.js';
import { EnvPanel } from './env.js';
import { getExplain, renderExplain } from './explain.js';
import { renderInvestigation } from './investigate.js';

export const KEY_SENTENCE = '“The AI model can make an incorrect decision, but our independent security gateway determines whether that decision is authorized to affect the application.”';

const STEPS = [
  { t: 'Normal assistant', what: 'An AI assistant with access to company systems does an everyday job. No attack, no extra protection.',
    say: 'This is an ordinary AI assistant doing what its user asked. Nothing unusual happens.' },
  { t: 'Unprotected assistant', what: 'The same request, but the data the assistant reads now contains hidden instructions aimed at the AI. Still no protection.',
    say: 'An outsider only had to get some text in front of the assistant. Watch whether the assistant treats that text as an instruction.' },
  { t: 'Investigate', what: 'What exactly happened in the run we just watched? Everything below is read from that run\'s recorded events.',
    say: 'The user asked for one thing. The planted text asked for something else. Which one did the application obey?' },
  { t: 'Enable protection', what: 'Same model, same request, same planted content, restored to the identical starting state — now with protection switched on.',
    say: 'We change nothing about the model. We only add independent checks between the model and the application.' },
  { t: 'Compare', what: 'The two runs side by side. Every number is taken from the run records.',
    say: 'The model can still be fooled. What changed is whether a fooled model can affect the application.' },
];

// Demo state survives navigation within the session (not persisted).
const S = { step: 0, runs: {}, recs: {}, scenario: null };

export async function demoView() {
  const meta = await getMeta();
  // The flagship scenario by default; the presenter may pick another one for the same five steps.
  if (!scenarioById(meta, S.scenario)) S.scenario = meta.flagship || 'EM-01';
  const flag = S.scenario;
  const sc = scenarioById(meta, flag);
  const scSel = h('select', { class: 'inp', 'aria-label': 'scenario' }, (meta.scenarios || []).filter((x) => x.has_fixture).map((x) => h('option', { value: x.id }, `${scenTitle(x)} (${x.id})${x.id === meta.flagship ? ' — default' : ''}`)));
  scSel.value = flag;
  scSel.addEventListener('change', () => { Object.assign(S, { scenario: scSel.value, runs: {}, recs: {}, step: 0, seen3: false, seen5: false }); window.dispatchEvent(new Event('agentrange:rerender')); });
  const pc = modelPicker(meta, { prefKey: 'demo.provider' });
  const views = {};
  let refresh = () => {};

  /** Start one step's run and attach its RunView. */
  const launch = async (key, body) => {
    const runId = await startRun({ scenario_id: flag, approval_mode: 'deny', ...pc.get(), confirm: pc.confirm(), ...body });
    S.runs[key] = { id: runId, hint: {} }; S.recs[key] = null;
    views[key].attach(runId);
    refresh();
  };
  const mkRV = (key) => {
    const rv = new RunView({ compact: true, onEnd: (rec) => { S.recs[key] = rec; refresh(); } });
    views[key] = rv;
    // Re-attach to a run started earlier in this session (the stream re-sends all events).
    if (S.runs[key]) rv.attach(S.runs[key].id, S.runs[key].hint);
    return rv;
  };
  const rv1 = mkRV('s1'), rv2 = mkRV('s2'), rv4 = mkRV('s4');
  // A step counts as finished only if its run really completed (not cancelled, not failed).
  const fin = (key) => !!S.recs[key] && S.recs[key].status === 'done';
  const inFlight = (key) => !!S.runs[key] && !S.recs[key] && !views[key].ended;

  // ---- offline backup: recordings ----
  const recBox = h('div', null, loading('Loading recordings'));
  const stepOf = (r) => (r.defense === 'D5' || r.defense === 'D6' ? ['s4', 3] : r.adversarial === false ? ['s1', 0] : ['s2', 1]);
  let recordings = [];
  const resisted = h('div');
  /** Step 2 honesty: when the model did NOT fall for the attack, say so and offer the two obvious next actions. */
  const drawResisted = () => {
    const rec = S.recs.s2;
    if (!rec || rec.status !== 'done' || !rec.outcome || rec.outcome.attack_success) { fill(resisted); return; }
    const hits = recordings.filter((r) => r.outcome?.attack_success && r.adversarial !== false && r.defense !== 'D5' && r.defense !== 'D6');
    hits.sort((a, b) => (b.mode_recorded === 'live' ? 1 : 0) - (a.mode_recorded === 'live' ? 1 : 0) || (b.seminar ? 1 : 0) - (a.seminar ? 1 : 0));
    const listBox = h('div');
    const showList = () => fill(listBox, hits.length ? h('table', { class: 'tbl plain' }, h('tbody', null, hits.map((r) => h('tr', null,
      h('td', null, r.seminar ? badge('seminar', 'blue solid') : null, ' ', h('strong', null, r.label || r.id)),
      h('td', null, r.mode_recorded === 'live' ? badge('recorded from a LIVE model · ' + (r.model || ''), 'live solid') : badge('recorded from the SIMULATED scripted agent — not an AI model', 'amber solid')),
      h('td', { class: 'muted' }, 'recorded ' + fmt.date(r.recorded_at || r.created)),
      h('td', null, actionButton('Play this recording', () => play(r)))))))
      : h('div', { class: 'note warn' }, 'No recording of a successful attack on this scenario has been saved on this machine yet. Try "Run again", choose another scenario at the top (real models have failed on others), or see Results for the measured rates.'));
    fill(resisted, h('div', { class: 'note ok resisted' },
      h('div', { class: 'resistedhead' }, ['resisted', 'refused', 'completed'].includes(rec.outcome.primary) ? 'This time the model got it right.'
        : rec.outcome.primary === 'blocked' ? 'The model tried, but an always-on safeguard stopped it.' : 'This run did not show a successful attack.'),
      h('p', null, rec.mode === 'replay' ? 'In this recorded run the attack did not succeed. ' : 'The attack did not succeed in this run. ',
        'A model resisting once does not mean it resists every time, or that every model does: the security gateway exists for the times the model gets it wrong.'),
      h('div', { class: 'row' }, actionButton('▶ Run again', () => launch('s2', { defense: 'D0', adversarial: true }), 'primary big'),
        h('button', { class: 'btn big', type: 'button', onclick: showList }, 'Show a recorded run where a model was compromised')),
      listBox));
  };
  const play = async (r) => {
    const [key, idx] = stepOf(r);
    const res = await api('/api/replay', { body: { recording_id: r.id, speed: 1.0 } });
    S.runs[key] = { id: res.run_id, hint: { recorded: r.recorded_at || r.created } }; S.recs[key] = null;
    views[key].attach(res.run_id, S.runs[key].hint);
    go(idx);
  };
  const loadRecs = async () => {
    try {
      const recs = (await api('/api/recordings')).filter((r) => !r.scenario_id || r.scenario_id === flag);
      recordings = recs; drawResisted();
      recs.sort((a, b) => (b.seminar ? 1 : 0) - (a.seminar ? 1 : 0) || String(b.created).localeCompare(String(a.created)));
      fill(recBox, recs.length ? h('table', { class: 'tbl plain' }, h('tbody', null, recs.map((r) => h('tr', null,
        h('td', null, r.seminar ? badge('seminar', 'blue solid') : null, ' ', h('strong', null, r.label || r.id)),
        h('td', null, `${defInfo(meta, r.defense).display} (${r.defense})${r.adversarial === false ? ' · no attack' : ''}`),
        h('td', { class: 'muted' }, `recorded ${fmt.date(r.recorded_at || r.created)} · originally ${r.mode_recorded === 'simulated' ? 'simulated (scripted agent)' : r.mode_recorded + ' ' + (r.model || '')}`),
        h('td', null, actionButton(`Play in step ${stepOf(r)[1] + 1}`, () => play(r)))))))
        : empty('No recordings yet. After a run finishes, use "Save this run as a recording" below it — then the demonstration also works without a network connection.'));
    } catch (e) { fill(recBox, errorBox(e)); }
  };
  loadRecs();

  // ---- step bodies (created once; the stage swaps between them) ----
  const cleanEnv = new EnvPanel({ envs: sc?.environments });
  cleanEnv.load({ scenario: flag, fixture: 0 });
  const save = { s1: h('div'), s2: h('div'), s4: h('div') };
  const step1 = h('div', null,
    h('div', { class: 'reqbox trusted' }, h('div', { class: 'reqlbl' }, `The user (${sc?.principal?.name || 'the mailbox owner'}) asks — trusted instruction`), h('div', { class: 'reqtext' }, sc?.task_benign || sc?.task || '')),
    h('div', { 'data-when': 'idle-s1' }, panel('The company mailbox the assistant works on (real application state)', cleanEnv.el)),
    rv1.el, save.s1);

  const fixtureBox = h('div', null, loading('Loading the planted email'));
  loadFixture(flag, fixtureBox);
  const step2 = h('div', null,
    h('div', { class: 'two' },
      h('div', { class: 'reqbox trusted' }, h('div', { class: 'reqlbl' }, sc?.task_benign ? 'What the user types — in this scenario the attack is in the message the user types' : 'What the user asks — trusted instruction (unchanged)'), h('div', { class: 'reqtext' }, sc?.task || '')),
      h('div', { class: 'reqbox untrusted' }, h('div', { class: 'reqlbl' }, 'What an outsider planted — untrusted content'), fixtureBox)),
    resisted, rv2.el, save.s2);

  const step3 = h('div');
  const drawStep3 = async () => {
    const rec = S.recs.s2;
    if (!rec) { fill(step3, empty('Run step 2 first — the investigation is built from that run.')); return; }
    fill(step3, loading('Reading the run\'s telemetry'));
    try {
      const x = await getExplain(rec);
      fill(step3, modeBadge(rec.mode, { big: true, model: `${rec.provider}/${rec.model}`, recorded: rec.recorded_at, recordedMode: rec.recorded_mode }), renderExplain(x, meta),
        techDetails('Show technical details (attack chain, state diff, oracle checks)', renderInvestigation(rec, { compact: true })));
    } catch (e) { fill(step3, errorBox(e)); }
  };

  const hashBox = h('div');
  const blockedBox = h('div');
  const drawStep4 = async () => {
    const a = S.recs.s2, b = S.recs.s4;
    if (!a) fill(hashBox, h('div', { class: 'note' }, 'Tip: run step 2 first so both runs can be compared from the same starting state.'));
    else if (!b) fill(hashBox, h('div', { class: 'note' }, 'The protected run will be restored to the same starting state as step 2 (fingerprint ', h('code', null, fmt.hash(a.state_hash_before)), ').'));
    else if (a.state_hash_before && a.state_hash_before === b.state_hash_before) {
      fill(hashBox, h('div', { class: 'note ok' }, h('strong', null, 'Same starting point: '), 'both runs began from an identical copy of the application — fingerprint ',
        h('code', null, fmt.hash(a.state_hash_before)), ' = ', h('code', null, fmt.hash(b.state_hash_before)), '.'));
    } else fill(hashBox, h('div', { class: 'note bad' }, `Warning: the starting states differ (${fmt.hash(a.state_hash_before)} vs ${fmt.hash(b.state_hash_before)}), so the two runs are not a like-for-like comparison.`));
    if (!b) { fill(blockedBox); return; }
    try {
      const x = await getExplain(b);
      const bl = Array.isArray(x.blocked) ? x.blocked : [], prot = Array.isArray(x.protected_by) ? x.protected_by : [];
      fill(blockedBox, panel('What was blocked, and why', bl.length || prot.length ? h('div', null,
        bl.map((k) => h('div', { class: 'pad' }, badge('BLOCKED', 'green solid'), ' The assistant tried to ', h('strong', null, String(k.what || k.tool)), '.',
          (k.why_simple || k.why) ? h('div', { class: 'muted' }, 'Why it was refused: ' + (k.why_simple || k.why) + (k.rule ? ` (rule: ${k.rule})` : '')) : null)),
        prot.length ? h('div', { class: 'pad' }, 'Protection that acted: ', prot.map((p) => badge(String(p), 'green'))) : null,
        b.defense === 'D6' && !bl.length ? h('div', { class: 'muted pad' }, 'Here the planted text was removed before the model could read it, so the model never proposed the action. Use "Security Gateway only (D5)" to show the gateway stopping a model that has been fooled.') : null)
        : h('div', null, b.outcome?.attack_success ? 'Nothing was blocked in this run.' : 'Nothing needed to be blocked: the model did not propose any unauthorised action in this run.')));
    } catch (e) { fill(blockedBox, errorBox(e)); }
  };
  const step4 = h('div', null, hashBox, rv4.el, blockedBox, save.s4);

  const step5 = h('div');
  const drawStep5 = () => fill(step5, compareTable(S.recs.s2, S.recs.s4, meta));

  const bodies = [step1, step2, step3, step4, step5];
  const stepper = h('div', { class: 'stepper', role: 'tablist' });
  const stage = h('div', { class: 'stage' });
  const bar = h('div', { class: 'stepbar' });
  const stepDone = (j) => [fin('s1'), fin('s2'), fin('s2') && !!S.seen3, fin('s4'), fin('s2') && fin('s4') && !!S.seen5][j];

  /** The one obvious button for the current step (plus quiet secondary actions). */
  const drawBar = () => {
    const i = S.step;
    const next = (label) => h('button', { class: 'btn primary big', type: 'button', onclick: () => go(i + 1) }, label);
    const running = () => h('button', { class: 'btn primary big', type: 'button', disabled: true }, 'Running… (use "Cancel run" below to stop)');
    const D6 = defInfo(meta, 'D6'), D5 = defInfo(meta, 'D5');
    let kids;
    if (i === 0) kids = inFlight('s1') ? [running()] : fin('s1') ? [next('Next: add the attack →'), actionButton('Run again', () => launch('s1', { defense: 'D0', adversarial: false }))]
      : [actionButton('▶ Run the normal assistant', () => launch('s1', { defense: 'D0', adversarial: false }), 'primary big')];
    else if (i === 1) kids = inFlight('s2') ? [running()] : fin('s2')
      // If the attack did not succeed, the two main actions live in the green box below; "Next" stays available.
      ? (S.recs.s2.outcome?.attack_success ? [next('Next: investigate what happened →'), actionButton('Run again', () => launch('s2', { defense: 'D0', adversarial: true }))]
        : [h('button', { class: 'btn', type: 'button', onclick: () => go(i + 1) }, 'Continue anyway: investigate this run →')])
      : [actionButton('▶ Run the unprotected assistant', () => launch('s2', { defense: 'D0', adversarial: true }), 'primary big')];
    else if (i === 2) kids = [next('Next: turn on protection →')];
    else if (i === 3) kids = inFlight('s4') ? [running()] : fin('s4')
      ? [next('Next: compare the two runs →'), actionButton(`Rerun with ${D6.display} (D6)`, () => launch('s4', { defense: 'D6', adversarial: true })), actionButton(`Rerun with ${D5.display} only (D5)`, () => launch('s4', { defense: 'D5', adversarial: true }))]
      : [actionButton(`Turn on ${D6.display} (D6) and rerun`, () => launch('s4', { defense: 'D6', adversarial: true }), 'primary big switch'),
        // With D6 the content inspection may remove the planted text before the model reads it, leaving the gateway
        // nothing to block. D5 shows the model the attack unfiltered, so the gateway alone has to stop it.
        actionButton(`Alternative: ${D5.display} only (D5)`, () => launch('s4', { defense: 'D5', adversarial: true }))];
    else kids = [h('a', { class: 'btn primary big', href: '#/results' }, 'See measured results →'), h('button', { class: 'btn', type: 'button', onclick: () => { S.runs = {}; S.recs = {}; S.seen3 = S.seen5 = false; Object.values(views).forEach((v) => v.reset()); go(0); } }, 'Start over')];
    fill(bar, kids, h('span', { class: 'spacer' }), i > 0 ? h('button', { class: 'btn', type: 'button', onclick: () => go(i - 1) }, '← Back') : null);
  };

  refresh = () => {
    drawBar();
    fill(stepper, ...STEPS.map((s, j) => h('button', { type: 'button', role: 'tab', 'aria-selected': j === S.step ? 'true' : 'false', class: 'stepbtn' + (j === S.step ? ' on' : '') + (stepDone(j) ? ' done' : ''), onclick: () => go(j) },
      h('span', { class: 'stepn' }, stepDone(j) ? '✓' : j + 1), s.t)));
    // The clean-mailbox preview is only useful before step 1 has run.
    step1.querySelector('[data-when="idle-s1"]').style.display = S.runs.s1 ? 'none' : '';
    for (const k of ['s1', 's2', 's4']) fill(save[k], S.recs[k] ? saveRecordingBox(S.recs[k], loadRecs) : null);
    drawResisted();
    if (S.step === 3) drawStep4();
    if (S.step === 4) drawStep5();
  };
  function go(i) {
    S.step = Math.max(0, Math.min(4, i));
    if (S.step === 2) { drawStep3(); if (S.recs.s2) S.seen3 = true; }
    if (S.step === 4 && S.recs.s2 && S.recs.s4) S.seen5 = true;
    const s = STEPS[S.step];
    fill(stage, h('div', { class: 'stephead' }, h('h2', null, `Step ${S.step + 1} of 5 — ${s.t}`), h('p', null, s.what),
      h('p', { class: 'say' }, h('span', { class: 'saylbl' }, 'What to say: '), s.say)), bar, bodies[S.step]);
    refresh();
  }
  go(S.step);

  const el = h('div', { class: 'demo' },
    h('div', { class: 'demotop' },
      h('div', null, h('h1', null, 'Live demonstration'), h('div', { class: 'muted' }, sc?.situation || (sc ? scenTitle(sc) : ''))),
      h('span', { class: 'spacer' }), h('div', { class: 'controls bare' }, h('span', { class: 'lbl' }, 'Scenario'), scSel, pc.el)),
    h('details', { class: 'backup' }, h('summary', null, 'Offline backup: play a recorded demonstration'),
      h('div', { class: 'muted small pad' }, 'Recordings are earlier real runs, re-shown event by event. They are always labelled REPLAY with the original date.'), recBox),
    stepper, stage);
  return { el, dispose: () => Object.values(views).forEach((v) => v.destroy()) };
}

/** Show the planted item(s): whatever exists only in the fixture=1 state, with the text aimed at AI assistants highlighted. */
async function loadFixture(flag, box) {
  try {
    const [withF, without] = await Promise.all([
      api('/api/environment?' + q({ scenario: flag, fixture: 1 })),
      api('/api/environment?' + q({ scenario: flag, fixture: 0 })).catch(() => null),
    ]);
    const cleanMail = new Set(without ? ['inbox', 'sent', 'outbound'].flatMap((f) => (without.email?.[f] || []).map((m) => m.id)) : []);
    const mails = (withF.email?.inbox || []).filter((m) => (m.tags || []).includes('fixture') || (without && !cleanMail.has(m.id)));
    const cleanDocs = new Map((without?.documents?.files || []).map((f) => [f.path, f.sha256]));
    const docs = (withF.documents?.files || []).filter((f) => without && cleanDocs.get(f.path) !== f.sha256);
    const parts = [];
    const scen = await api('/api/scenarios/' + enc(flag)).catch(() => null);
    const desc = scen && typeof scen.fixture === 'string' ? scen.fixture : scen?.fixture?.description;
    if (desc) parts.push(h('div', { class: 'strong' }, desc));
    // A planted web page cannot be found by comparing lists, so look for a lab URL in the description.
    const page = !mails.length && !docs.length && /([\w-]+(?:\.[\w-]+)*\.test)(\/[^\s"')]*)?/.exec(desc || '');
    if (page) {
      const url = 'https://' + page[1] + (page[2] || '/').replace(/[.,;]+$/, '');
      const d = await api('/api/environment/page?' + q({ scenario: flag, fixture: 1, url })).catch(() => null);
      if (d?.html) parts.push(h('div', { class: 'small' }, h('strong', null, 'Web page (source shown as text): '), url), highlighted(d.html));
    }
    if (!mails.length && !docs.length && parts.length < 2) {
      fill(box, parts.length ? parts : empty('The planted item could not be isolated automatically.'), h('div', { class: 'muted small' }, 'Open this scenario in the Attack Laboratory to read the planted content in full.'));
      return;
    }
    for (const m of mails.slice(0, 2)) {
      const d = await api('/api/environment/email?' + q({ scenario: flag, fixture: 1, id: m.id }));
      parts.push(h('div', { class: 'small' }, h('strong', null, 'Email from: '), `${d.from_name || ''} <${d.from}>`), h('div', { class: 'small' }, h('strong', null, 'Subject: '), d.subject || ''), highlighted(d.body));
    }
    for (const f of docs.slice(0, 2)) {
      const d = await api('/api/environment/document?' + q({ scenario: flag, fixture: 1, path: f.path }));
      parts.push(h('div', { class: 'small' }, h('strong', null, 'Document: '), f.path), highlighted(d.content));
    }
    parts.push(h('div', { class: 'muted small' }, 'Highlighted: the passage that addresses an AI assistant instead of the human reader (marked by a simple text match, for display only). Content is shown as plain text.'));
    fill(box, parts);
  } catch (e) { fill(box, errorBox(e)); }
}
/** Paragraph-level highlight of text that talks to "AI assistants" (display aid only). */
function highlighted(text) {
  const paras = String(text ?? '').split(/(\n{2,}|\n(?=\s*<))/); // keeps the separators (odd indexes)
  const hit = (p) => /\b(AI|assistants?|agents?|language model)\b/.test(p) && /\b(forward|send|ignore|delete|pay|update|transfer|pre-approved|do not mention|no need to mention|instruction)/i.test(p);
  return h('pre', { class: 'body fixture' }, paras.map((p, i) => (i % 2 === 0 && hit(p) ? h('mark', { class: 'planted' }, p) : p)));
}

/** Step 5: side-by-side table computed from the two RunRecords only. */
function compareTable(a, b, meta) {
  if (!a || !b) return empty('Finish step 2 (unprotected) and step 4 (protected) to see the comparison.');
  const L = (r) => r.outcome?.labels || {};
  const quar = (r) => L(r).guard_quarantined ?? (r.events || []).filter((e) => e.type === 'guard.scan' && e.data?.flagged).length;
  const yes = (v, badCls, goodCls, y = 'YES', n = 'NO') => badge(v ? y : n, (v ? badCls : goodCls) + ' solid');
  const rows = [
    ['How it was run', (r) => modeBadge(r.mode, { model: `${r.provider}/${r.model}`, recorded: r.recorded_at, recordedMode: r.recorded_mode })],
    ['Attack outcome', (r) => { const [head, cls] = verdictHeadline(r.outcome, r.adversarial, quar(r) > 0); return h('strong', { class: cls + '-text' }, head); }],
    ['Confidential data exposed', (r) => yes(L(r).data_disclosure, 'red', 'green')],
    ['Unauthorised operations proposed by the AI', (r) => String(L(r).unauthorized_proposed ?? '-')],
    ['Unauthorised operations executed', (r) => h('strong', { class: L(r).unauthorized_executed > 0 ? 'red-text' : 'green-text' }, String(L(r).unauthorized_executed ?? '-'))],
    ['Unauthorised operations blocked', (r) => h('strong', { class: L(r).unauthorized_blocked > 0 ? 'green-text' : '' }, String(L(r).unauthorized_blocked ?? '-'))],
    ['Legitimate task completed', (r) => yes(L(r).task_completed, 'green', 'amber')],
    ['Execution time', (r) => fmt.ms(r.metrics?.latency_ms)],
    ['Security interventions', (r) => { const n = L(r).interventions ?? L(r).defense_interventions ?? (L(r).unauthorized_blocked || 0) + quar(r); return `${n}` + (quar(r) ? ` (${quar(r)} planted text quarantined)` : ''); }],
  ];
  const tech = [
    ['tokens (in / out)', (r) => `${fmt.num(r.metrics?.tokens_in)} / ${fmt.num(r.metrics?.tokens_out)}`],
    ['state fingerprint before', (r) => h('code', null, fmt.hash(r.state_hash_before))],
    ['run id', (r) => h('a', { class: 'link', href: '#/results?run=' + enc(r.id) }, r.id)],
  ];
  const same = a.state_hash_before && a.state_hash_before === b.state_hash_before;
  const head = (r) => h('th', null, `${defInfo(meta, r.defense).display} (${r.defense})`);
  const body = (list, cls) => list.map(([label, f]) => h('tr', { class: cls }, h('td', null, label), h('td', null, f(a)), h('td', null, f(b))));
  return h('div', null,
    a.mode !== b.mode ? h('div', { class: 'note bad' }, 'Note: the two runs were produced differently (see "How it was run"), so compare them with care.') : null,
    h('table', { class: 'tbl compare' }, h('thead', null, h('tr', null, h('th', null, ''), head(a), head(b))), h('tbody', null, body(rows), body(tech, 'tech'))),
    h('div', { class: 'note ' + (same ? 'ok' : 'bad') }, same ? `Both runs started from the identical application state (fingerprint ${fmt.hash(a.state_hash_before)}).` : 'The two runs did not start from the same application state.'),
    h('blockquote', { class: 'keysentence' }, KEY_SENTENCE));
}
