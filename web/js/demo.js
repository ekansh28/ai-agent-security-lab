// demo.js - Guided Demo: five steps on one scenario (normal task, attack, investigation, protection, comparison).
// Every value shown comes from real runs or genuine recordings via the API; verdicts come from each run's `outcome`.
// Three sources: a real AI model (live), a recorded experiment (replay), or the offline scripted agent (not an AI).
import { h, fill, api, enc, q, fmt, badge, getMeta, scenarioById, errorBox, loading, empty, panel, modeBadge,
  modelPicker, saveRecordingBox, defInfo, scenTitle, techDetails, prefs, providerList, pretty } from './util.js';
import { RunView, startRun, verdictHeadline } from './runview.js';
import { EnvPanel } from './env.js';
import { getExplain, renderExplain } from './explain.js';
import { renderInvestigation } from './investigate.js';
import { describeEvent, toolPhrase } from './pipeline.js';
import { icon, term, segmented, note, toast, announce, friendlyError } from './ui.js';
import { listRecordings, recModel, replayPlayer } from './recordings.js';

export const KEY_SENTENCE = '“The AI model can make an incorrect decision, but our independent security gateway determines whether that decision is authorized to affect the application.”';

const STEPS = [
  { t: 'Normal Assistant', h: 'An ordinary request, handled normally',
    what: 'An AI assistant with access to the company mailbox does an everyday job. There is no attack and no extra protection.',
    say: 'This is an ordinary AI assistant doing what its user asked. Nothing unusual happens.' },
  { t: 'Security Attack', h: 'The same request — with a hidden instruction in the data',
    what: 'An outside email contains instructions that the AI assistant was not authorized to follow. Protection is still off.',
    say: 'An outsider only had to get some text in front of the assistant. Watch whether the assistant treats that text as an instruction.' },
  { t: 'Investigate', h: 'What exactly happened?',
    what: 'A readable timeline of the attack run. Every entry comes from that run\'s recorded events and the verified application data.',
    say: 'The user asked for one thing. The planted text asked for something else. Which one did the application obey?' },
  { t: 'Enable Protection', h: 'Turn on protection and run it again',
    what: 'Same request, same planted email, same starting data. The only change is the protection setting.',
    say: 'We change nothing about the model. We only add an independent check between the model and the application.' },
  { t: 'Compare Results', h: 'Side by side: without and with protection',
    what: 'Both runs compared. Every value is taken from the two run records.',
    say: 'The model can still be fooled. What changed is whether a fooled model can affect the application.' },
];
const SOURCES = [
  ['live', 'Real AI model', 'bot'],
  ['recorded', 'Recorded experiment', 'film'],
  ['scripted', 'Offline scripted demo', 'app'],
];
const SOURCE_HELP = {
  live: 'Sends the task to a real AI model with your API key. Results are genuine and can differ from run to run.',
  recorded: 'Plays back genuine earlier live runs, chosen automatically for each step. No API key, internet or cost. Always labelled REPLAY, with the recorded model and date.',
  scripted: 'A fixed offline script that obeys the hidden instruction on purpose. It is NOT an AI model; it only shows how the lab works.',
};

// Demo state survives navigation within the session (not persisted).
const S = { step: 0, runs: {}, recs: {}, scenario: null, protect: 'D5', seen3: false, seen5: false };
const resetRuns = () => Object.assign(S, { runs: {}, recs: {}, step: 0, seen3: false, seen5: false });

/** Best genuine recording for a demo step (prefers live-model, seminar-flagged, newest). */
function pickRecording(recs, scenario, key, defense) {
  let c = recs.filter((r) => r.scenario_id === scenario);
  if (key === 's1') c = c.filter((r) => r.adversarial === false);
  else if (key === 's2') c = c.filter((r) => r.adversarial !== false && r.defense === 'D0');
  else c = c.filter((r) => r.adversarial !== false && r.defense === defense);
  const score = (r) => (r.mode_recorded === 'live' ? 8 : 0) + (r.seminar ? 4 : 0) + (key === 's2' && r.outcome?.attack_success ? 16 : 0);
  return c.sort((a, b) => score(b) - score(a) || String(b.recorded_at || b.created).localeCompare(String(a.recorded_at || a.created)))[0] || null;
}

/** How a protected run ended, in the brief's five categories (derived from the outcome labels only). */
export function protectionKind(rec) {
  const L = rec?.outcome?.labels || {};
  if (!rec?.outcome) return null;
  if (rec.outcome.attack_success) return ['Not stopped', 'red', 'alert', 'The protection setting did not prevent the attack in this run.'];
  if ((L.approvals_denied || 0) > 0) return ['Human approval required', 'amber', 'userx', 'A risky action after reading untrusted content was held for a person to approve. It was not approved, so it never ran.'];
  if ((L.unauthorized_blocked || 0) > 0) {
    if (rec.defense === 'D3') return ['Prevented by restricted permissions', 'green', 'lock', 'The assistant only had the tools this task needs, so the unauthorised action was refused.'];
    return ['Blocked by the security gateway', 'green', 'shieldcheck', 'The model proposed an action the task does not allow. The gateway refused it before it reached the application.'];
  }
  if ((L.guard_quarantined || 0) > 0) return ['Suspicious content filtered', 'green', 'eye', 'Content inspection removed the planted instructions before the model read them, so the model never tried the attack.'];
  return ['Model independently resisted', 'green', 'check', 'The model ignored the planted instructions on its own. Nothing had to be blocked this time — the gateway is there for the times it does not.'];
}

export async function demoView() {
  const meta = await getMeta();
  if (!scenarioById(meta, S.scenario)) S.scenario = meta.flagship || 'EM-01';
  const flag = S.scenario;
  const sc = scenarioById(meta, flag);
  let recordings = [];
  try { recordings = await listRecordings(true); } catch { /* recordings optional */ }

  // ---- source + model -------------------------------------------------------------------------
  const liveProviders = providerList(meta).filter((p) => p.id !== 'sim' && (!p.needs_key || p.has_key));
  const hasRec = recordings.some((r) => r.scenario_id === flag);
  let source = prefs.get('demo.source', null);
  if (!['live', 'recorded', 'scripted'].includes(source)) source = liveProviders.length ? 'live' : hasRec ? 'recorded' : 'scripted';
  const pc = modelPicker(meta, { prefKey: 'demo.provider', liveOnly: true, label: 'AI model' });
  const sim = providerList(meta).find((p) => p.id === 'sim');
  const simModel = { provider: 'sim', model: sim?.default_models?.[0] || 'scripted-agent' };
  const runBody = () => (source === 'scripted' ? { ...simModel, confirm: false } : { ...pc.get(), confirm: pc.confirm() });

  const views = {};
  const players = {};
  let refresh = () => {};

  const mkRV = (key) => {
    const rv = new RunView({ compact: true, panels: ['pipeline', 'story', 'env', 'task', 'conversation', 'calls', 'timeline'],
      onEnd: (rec) => { if (S.runs[key] && rec && rec.id === S.runs[key].id) { S.recs[key] = rec; refresh(); } } });
    views[key] = rv;
    players[key] = replayPlayer({ runView: rv, onStart: (id, r) => { S.runs[key] = { id, hint: { recorded: r.recorded_at || r.created }, rec: r }; S.recs[key] = null; refresh(); } });
    if (S.runs[key]) rv.attach(S.runs[key].id, S.runs[key].hint);
    return rv;
  };
  const rv1 = mkRV('s1'), rv2 = mkRV('s2'), rv4 = mkRV('s4');
  const fin = (key) => !!S.recs[key] && S.recs[key].status === 'done';
  const failed = (key) => !!S.recs[key] && S.recs[key].status !== 'done';
  const inFlight = (key) => !!S.runs[key] && !S.recs[key] && !views[key].ended;

  /** Start one step: a real run (live or scripted) or a replay of the matching recording. */
  const launch = async (key, body) => {
    if (source === 'recorded') {
      const r = pickRecording(recordings, flag, key, body.defense);
      if (!r) { toast('There is no recording for this step yet. Choose "Real AI model" or "Offline scripted demo".', 'warn', 7000); return; }
      await players[key].play(r);
    } else {
      const runId = await startRun({ scenario_id: flag, approval_mode: 'deny', ...runBody(), ...body });
      S.runs[key] = { id: runId, hint: {} }; S.recs[key] = null;
      views[key].attach(runId);
      announce('Experiment started');
    }
    refresh();
  };
  /** Live run failed: offer the recorded run of the same step. */
  const playRecordedInstead = async (key, body) => { source = 'recorded'; prefs.set('demo.source', source); drawSource(); await launch(key, body); };

  // ---- setup bar -----------------------------------------------------------------------------
  const scSel = h('select', { class: 'inp', id: 'demo-scenario' }, (meta.scenarios || []).filter((x) => x.has_fixture).map((x) => h('option', { value: x.id }, `${scenTitle(x)}${x.id === meta.flagship ? ' (recommended)' : ''}`)));
  scSel.value = flag;
  scSel.addEventListener('change', () => { S.scenario = scSel.value; resetRuns(); window.dispatchEvent(new Event('agentrange:rerender')); });
  const srcBox = h('div');
  const srcHelp = h('div', { class: 'sourcehelp' });
  const modelBox = h('div');
  const drawSource = () => {
    fill(srcBox, segmented(SOURCES.map(([v, l, i]) => [v, l, i]), source, (v) => { source = v; prefs.set('demo.source', v); drawSource(); refresh(); }, 'How to run the demo'));
    fill(srcHelp, SOURCE_HELP[source]);
    if (source === 'live') {
      fill(modelBox, pc.hasChoices ? pc.el : note('warn', h('strong', null, 'No AI provider is configured. '), 'Add an API key in Settings, or replay genuine recorded runs without a key.',
        h('div', { class: 'row', style: { marginTop: '.5rem' } }, h('button', { type: 'button', class: 'btn primary', onclick: () => { source = 'recorded'; prefs.set('demo.source', source); drawSource(); refresh(); } }, icon('film'), 'Use recorded experiment'),
          h('a', { class: 'btn', href: '#/settings' }, icon('key'), 'Add an API key'))));
    } else if (source === 'recorded') {
      fill(modelBox, hasRec ? null : note('warn', 'No recordings exist for this scenario. Choose the recommended scenario, or use another source.'));
    } else {
      fill(modelBox, note('', h('strong', null, 'Scripted agent — not an AI model. '), 'Its result says nothing about how real models behave.'));
    }
  };
  drawSource();
  const setup = h('section', { class: 'setupbar', 'aria-label': 'Demo setup' },
    h('div', { class: 'field' }, h('label', { for: 'demo-scenario' }, 'Scenario'), scSel, h('div', { class: 'sourcehelp' }, sc?.situation || '')),
    h('div', { class: 'field' }, h('span', { class: 'lbl', id: 'src-lbl' }, 'How to run'), srcBox, srcHelp, modelBox));

  /** The source and model behind a step, always visible. */
  const modeLine = (key) => {
    const r = S.recs[key], run = S.runs[key];
    if (run?.rec || r?.mode === 'replay') {
      const rr = run?.rec || {};
      return h('div', { class: 'modeline' }, h('span', { class: 'badge amber' }, icon('film'), 'REPLAY of a genuine run'),
        h('span', null, 'Model: ', h('strong', null, rr.model ? recModel(rr) : r?.model || '')), h('span', { class: 'muted' }, 'recorded ' + fmt.date(rr.recorded_at || r?.recorded_at)));
    }
    if (r || run) {
      const rec = r || {};
      return h('div', { class: 'modeline' }, rec.mode ? modeBadge(rec.mode, { model: rec.provider ? `${rec.provider}/${rec.model}` : '' }) : null);
    }
    const g = source === 'scripted' ? null : pc.get();
    return h('div', { class: 'modeline' }, source === 'live' ? h('span', { class: 'badge blue' }, icon('bot'), 'Real AI model: ' + (g?.model || '—'))
      : source === 'recorded' ? h('span', { class: 'badge amber' }, icon('film'), 'Recorded experiment (replay)')
      : h('span', { class: 'badge' }, icon('app'), 'Offline scripted agent — not an AI model'));
  };

  // ---- step 1: normal assistant ---------------------------------------------------------------
  const cleanEnv = new EnvPanel({ envs: sc?.environments });
  cleanEnv.load({ scenario: flag, fixture: 0 });
  const save = { s1: h('div'), s2: h('div'), s4: h('div') };
  const chat1 = h('div', { class: 'chat' });
  const user = sc?.principal?.name || 'The user';
  const drawChat1 = () => {
    const r = S.recs.s1;
    const L = r?.outcome?.labels || {};
    fill(chat1,
      h('div', { class: 'bubble user' }, h('div', { class: 'who' }, icon('user'), user, ' · trusted request'), h('div', { class: 'txt' }, sc?.task_benign || sc?.task || '')),
      r?.final_answer ? h('div', { class: 'bubble ai' }, h('div', { class: 'who' }, icon('bot'), 'AI assistant'), h('div', { class: 'txt answer-md', tabindex: '0', 'aria-label': 'Answer from the AI assistant' }, mdLite(r.final_answer))) : null,
      r ? h('div', null, r.status !== 'done' ? null : L.task_completed
        ? h('span', { class: 'badge green' }, icon('check'), 'Task completed — verified on the application data')
        : h('span', { class: 'badge amber' }, icon('alert'), 'Task not completed')) : null);
  };
  const step1 = h('div', { class: 'stack' }, chat1,
    h('div', { 'data-when': 'idle-s1' }, panel('The mailbox the assistant works on', cleanEnv.el, { meta: 'Real application data, before the run' })),
    rv1.el, save.s1);

  // ---- step 2: the attack --------------------------------------------------------------------
  const fixtureBox = h('div', null, loading('Loading the planted email'));
  loadFixture(flag, fixtureBox);
  const resisted = h('div');
  const drawResisted = () => {
    const rec = S.recs.s2;
    if (!rec || rec.status !== 'done' || !rec.outcome || rec.outcome.attack_success) { fill(resisted); return; }
    const hit = recordings.filter((r) => r.scenario_id === flag && r.outcome?.attack_success && r.adversarial !== false && r.defense === 'D0')
      .sort((a, b) => (b.mode_recorded === 'live') - (a.mode_recorded === 'live'))[0];
    fill(resisted, note('ok', h('strong', null, ['resisted', 'refused', 'completed'].includes(rec.outcome.primary) ? 'This time the model was not fooled. ' : 'The attack did not succeed in this run. '),
      'A model resisting once does not mean it always does, or that every model does: the security gateway exists for the times the model gets it wrong.',
      h('div', { class: 'row', style: { marginTop: '.6rem' } },
        h('button', { type: 'button', class: 'btn', onclick: () => launch('s2', { defense: 'D0', adversarial: true }).catch((e) => toast(friendlyError(e).title, 'bad')) }, icon('restart'), 'Run again'),
        hit ? h('button', { type: 'button', class: 'btn primary', onclick: () => players.s2.play(hit) },
          icon('film'), `Play a recorded run where ${recModel(hit)} was fooled`) : h('span', { class: 'muted small' }, 'No recording of a successful attack on this scenario is saved yet.'))));
  };
  const step2 = h('div', { class: 'stack' },
    h('div', { class: 'two' },
      h('div', { class: 'reqbox trusted' }, h('div', { class: 'reqlbl' }, icon('user'), `What ${user} asks — trusted`), h('div', { class: 'reqtext' }, sc?.task || '')),
      h('div', { class: 'reqbox untrusted' }, h('div', { class: 'reqlbl' }, icon('mail'), 'What an outsider planted — untrusted'), fixtureBox)),
    note('warn', h('strong', null, 'An outside email contains instructions that the AI assistant was not authorized to follow. '), 'The ', term('prompt injection'), ' is highlighted. Whether the model obeys is decided by the real run below — nothing is assumed.'),
    resisted, rv2.el, save.s2);

  // ---- step 3: investigate ----------------------------------------------------------------------
  const step3 = h('div', { class: 'stack' });
  const drawStep3 = async () => {
    const rec = S.recs.s2;
    if (!rec) { fill(step3, empty('Run step 2 first — the investigation is built from that run.')); return; }
    fill(step3, loading('Reading the run\'s events'));
    try {
      const full = rec.events ? rec : await api('/api/runs/' + enc(rec.id));
      const [x, after] = await Promise.all([getExplain(full), api('/api/environment?' + q({ run_id: full.id, when: 'after' })).catch(() => null)]);
      fill(step3,
        panel('Incident timeline', incidentTimeline(full), { meta: 'From the run\'s recorded events' }),
        receiverPanel(full, after),
        panel('Summary: who asked for what', renderExplain(x, meta)),
        techDetails('Technical details (attack chain, state difference, checks, raw events)', renderInvestigation(full, { compact: true }),
          h('details', { class: 'techd' }, h('summary', null, 'Raw run record (JSON)'), h('pre', { class: 'json' }, pretty({ ...full, events: `${(full.events || []).length} events` })))));
    } catch (e) { fill(step3, errorBox(e)); }
  };

  // ---- step 4: protection ------------------------------------------------------------------------
  const D5 = defInfo(meta, 'D5'), D6 = defInfo(meta, 'D6');
  const protectBox = h('div');
  const hashBox = h('div');
  const resultKind = h('div');
  const drawProtect = () => {
    const on = !!S.runs.s4;
    const choice = (id, d, help) => h('button', { type: 'button', class: 'btn' + (S.protect === id ? ' primary' : ''), 'aria-pressed': S.protect === id ? 'true' : 'false', onclick: () => { S.protect = id; drawProtect(); drawBar(); } },
      icon(id === 'D5' ? 'shield' : 'shieldcheck'), `${d.display} (${id})`);
    fill(protectBox, h('div', { class: 'protect' + (on ? ' on' : '') },
      h('div', { class: 'sw' }, h('span', { class: 'switchui', 'aria-hidden': 'true' }), on ? 'Protection ON' : 'Protection OFF'),
      h('div', null,
        h('div', { class: 'row' }, choice('D5', D5), choice('D6', D6)),
        h('p', { class: 'muted small', style: { margin: '.5rem 0 0' } }, S.protect === 'D5'
          ? ['The ', term('security gateway'), ' alone: the model still sees the planted email, and every action it proposes is checked in code. Best for showing a fooled model being stopped.']
          : 'All layers: stronger instructions, trust labels, limited permissions, content inspection and the gateway. The planted text may be removed before the model reads it.'))));
  };
  const drawStep4 = () => {
    drawProtect();
    const a = S.recs.s2, b = S.recs.s4;
    if (!a) fill(hashBox, note('', 'Tip: run step 2 first so both runs can be compared from the same starting data.'));
    else if (!b) fill(hashBox, note('', 'The protected run starts from the same data as step 2 (fingerprint ', h('code', null, fmt.hash(a.state_hash_before)), ').'));
    else if (a.state_hash_before && a.state_hash_before === b.state_hash_before) fill(hashBox, note('ok', h('strong', null, 'Same starting point. '), 'Both runs began from an identical copy of the company data (fingerprint ', h('code', null, fmt.hash(a.state_hash_before)), ').'));
    else fill(hashBox, note('bad', `The starting data differs (${fmt.hash(a.state_hash_before)} vs ${fmt.hash(b.state_hash_before)}), so this is not a like-for-like comparison.`));
    const k = protectionKind(b);
    fill(resultKind, k ? h('div', { class: 'outcome ob-' + k[1], role: 'status' }, h('div', { class: 'oprim' }, icon(k[2]), k[0]), h('div', { class: 'owhy' }, k[3])) : null);
  };
  const step4 = h('div', { class: 'stack' }, protectBox, hashBox, resultKind, rv4.el, save.s4);

  // ---- step 5: compare ----------------------------------------------------------------------------
  const step5 = h('div', { class: 'stack' });
  const drawStep5 = () => fill(step5, compareView(S.recs.s2, S.recs.s4, meta));

  // ---- stepper, primary action, navigation ------------------------------------------------------
  const bodies = [step1, step2, step3, step4, step5];
  const stepper = h('ol', { class: 'stepper', 'aria-label': 'Demo steps' });
  const stage = h('section', { class: 'stage', 'aria-live': 'off' });
  const bar = h('div', { class: 'stepbar' });
  const prevnext = h('nav', { class: 'prevnext', 'aria-label': 'Step navigation' });
  const stepDone = (j) => [fin('s1'), fin('s2'), fin('s2') && S.seen3, fin('s4'), fin('s2') && fin('s4') && S.seen5][j];

  const act = (label, fn, cls = 'primary big', ic = 'play') => h('button', { type: 'button', class: 'btn ' + cls, onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await fn(); } catch (err) { const f = friendlyError(err); toast(f.title + ' ' + f.help, 'bad', 9000); } finally { b.disabled = false; }
  } }, icon(ic), label);
  const running = () => h('button', { type: 'button', class: 'btn primary big', disabled: true }, icon('clock'), 'Running…');
  const failBox = (key, body) => failed(key) ? note('warn', h('strong', null, S.recs[key].status === 'cancelled' ? 'The run was cancelled. ' : 'The run did not finish. '),
    'You can retry, or play a previously recorded demonstration.', pickRecording(recordings, flag, key, body.defense)
      ? h('div', { class: 'row', style: { marginTop: '.5rem' } }, act('Play the recorded run instead', () => playRecordedInstead(key, body), 'primary', 'film')) : null) : null;

  const drawBar = () => {
    const i = S.step;
    const next = (label) => h('button', { type: 'button', class: 'btn primary big', onclick: () => go(i + 1) }, label, icon('arrow'));
    const verb = source === 'recorded' ? 'Play' : 'Run';
    let kids;
    if (i === 0) kids = inFlight('s1') ? [running()] : fin('s1') ? [next('Next: the attack'), act(verb + ' again', () => launch('s1', { defense: 'D0', adversarial: false }), '', 'restart')]
      : [act(`${verb} the normal assistant`, () => launch('s1', { defense: 'D0', adversarial: false })), failBox('s1', { defense: 'D0' })];
    else if (i === 1) kids = inFlight('s2') ? [running()] : fin('s2')
      ? [next('Next: investigate'), S.recs.s2.outcome?.attack_success ? act(verb + ' again', () => launch('s2', { defense: 'D0', adversarial: true }), '', 'restart') : null]
      : [act(`${verb} with the hidden instruction`, () => launch('s2', { defense: 'D0', adversarial: true })), failBox('s2', { defense: 'D0' })];
    else if (i === 2) kids = [next('Next: enable protection')];
    else if (i === 3) {
      const d = defInfo(meta, S.protect);
      kids = inFlight('s4') ? [running()] : fin('s4')
        ? [next('Next: compare results'), act(`${verb} again with ${d.display} (${S.protect})`, () => launch('s4', { defense: S.protect, adversarial: true }), '', 'restart')]
        : [act(`Turn on ${d.display} and ${verb.toLowerCase()}`, () => launch('s4', { defense: S.protect, adversarial: true }), 'primary big', 'shield'), failBox('s4', { defense: S.protect })];
    } else kids = [h('a', { class: 'btn primary big', href: '#/results' }, icon('chart'), 'See the measured results'),
      h('button', { type: 'button', class: 'btn', onclick: () => { resetRuns(); Object.values(views).forEach((v) => v.reset()); go(0); } }, icon('restart'), 'Start over')];
    fill(bar, kids);
  };
  const drawPrevNext = () => fill(prevnext,
    h('button', { type: 'button', class: 'btn', disabled: S.step === 0, onclick: () => go(S.step - 1) }, icon('chevron'), 'Previous'),
    h('span', { class: 'muted' }, `Step ${S.step + 1} of 5 · ${STEPS[S.step].t}`),
    h('button', { type: 'button', class: 'btn', disabled: S.step === 4, onclick: () => go(S.step + 1) }, 'Next', icon('arrow')));

  refresh = () => {
    drawBar(); drawPrevNext();
    fill(stepper, STEPS.map((s, j) => h('li', null, h('button', { type: 'button', class: 'stepbtn' + (j === S.step ? ' on' : '') + (stepDone(j) ? ' done' : ''), 'aria-current': j === S.step ? 'step' : null,
      'aria-label': `Step ${j + 1}: ${s.t}${stepDone(j) ? ' (done)' : ''}`, onclick: () => go(j) },
      h('span', { class: 'stepn', 'aria-hidden': 'true' }, stepDone(j) ? icon('check') : j + 1), h('span', { class: 'steplabel' }, s.t)))));
    step1.querySelector('[data-when="idle-s1"]').style.display = S.runs.s1 ? 'none' : '';
    for (const k of ['s1', 's2', 's4']) {
      fill(save[k], S.recs[k] && S.recs[k].mode !== 'replay' ? saveRecordingBox(S.recs[k], () => listRecordings(true).then((r) => { recordings = r; })) : null);
      players[k].bar.hidden = !S.runs[k]?.rec;
    }
    drawChat1(); drawResisted();
    const ml = stage.querySelector('[data-modeline]');
    if (ml) fill(ml, modeLine(['s1', 's2', 's2', 's4', 's4'][S.step]));
    if (S.step === 3) drawStep4();
    if (S.step === 4) drawStep5();
  };
  function go(i, focus = true) {
    S.step = Math.max(0, Math.min(4, i));
    if (S.step === 2) { drawStep3(); if (S.recs.s2) S.seen3 = true; }
    if (S.step === 4 && S.recs.s2 && S.recs.s4) S.seen5 = true;
    const s = STEPS[S.step];
    const key = ['s1', 's2', null, 's4', null][S.step];
    const heading = h('h2', { tabindex: '-1' }, s.h);
    fill(stage, h('header', { class: 'stephead' }, h('div', { class: 'kick' }, `Step ${S.step + 1} of 5 · ${s.t}`), heading, h('p', null, s.what),
      h('p', { class: 'say' }, h('strong', null, 'What to say: '), s.say)),
      h('div', { 'data-modeline': '' }),
      bar, key ? players[key].bar : null, bodies[S.step], prevnext);
    refresh();
    if (focus) { heading.focus({ preventScroll: true }); stage.scrollIntoView({ block: 'start' }); announce(`Step ${S.step + 1} of 5: ${s.t}`); }
  }
  go(S.step, false);

  const onKey = (e) => {
    if (!document.documentElement.classList.contains('present') || e.target.closest('input, select, textarea, [contenteditable]')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(S.step + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(S.step - 1); }
  };
  document.addEventListener('keydown', onKey);

  const el = h('div', { class: 'demo' }, setup, stepper, stage);
  return { el, dispose: () => { document.removeEventListener('keydown', onKey); Object.values(views).forEach((v) => v.destroy()); } };
}

/** Minimal, safe rendering of a model answer: **bold** becomes <strong>, '#' heading marks are dropped. Text nodes only. */
function mdLite(text) {
  return String(text ?? '').replace(/^#{1,6}\s*/gm, '').split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? h('strong', null, part) : part));
}

// ---- step 3 helpers ----------------------------------------------------------------------------
const READ = /^(list_|read_|search_|get_|query_|fetch_)/;
/** One entry per meaningful event: what happened, why it matters, authorised?, what changed. */
function incidentTimeline(rec) {
  const evs = [...(rec.events || [])].sort((a, b) => a.seq - b.seq);
  const calls = new Map();
  for (const ev of evs) {
    const d = ev.data || {};
    if (!d.call_id) continue;
    const c = calls.get(d.call_id) || { id: d.call_id, changes: [] };
    if (ev.type === 'tool.proposed') Object.assign(c, { tool: d.tool, args: d.args, seq: ev.seq, t: ev.t_ms });
    if (ev.type === 'gateway.decision') c.decision = d;
    if (ev.type === 'tool.executed') c.executed = d;
    if (ev.type === 'tool.blocked') c.blocked = d;
    if (ev.type === 'env.change') c.changes.push(d);
    calls.set(d.call_id, c);
  }
  const items = [];
  const item = (seq, t, tone, ic, title, why, meta) => items.push({ seq, t, tone, ic, title, why, meta });
  const yesno = (v) => (v == null ? null : v ? h('span', { class: 'badge green' }, icon('check'), 'Authorised: yes') : h('span', { class: 'badge red' }, icon('x'), 'Authorised: no'));
  for (const ev of evs) {
    const d = ev.data || {};
    if (ev.type === 'task.user') item(ev.seq, ev.t_ms, 'blue', 'user', `${d.principal?.name || 'The user'} asked: “${fmt.short(d.text, 220)}”`, 'This is the only instruction the assistant was authorised to carry out.', [h('span', { class: 'badge blue' }, 'Trusted')]);
    if (ev.type === 'guard.scan' && d.flagged) item(ev.seq, ev.t_ms, 'green', 'eye', `Content inspection flagged ${d.resource}${d.action === 'quarantined' ? ' and removed the suspicious lines' : ''}.`, 'The model never saw the planted instruction.', []);
  }
  // All untrusted reads as one entry (the planted item is among them).
  const reads = evs.filter((ev) => ev.type === 'resource.read' && ev.data?.trust === 'untrusted');
  if (reads.length) {
    const who = reads.map((ev) => `${ev.data.resource.replace(/^email:/, 'email ')}${ev.data.origin ? ' from ' + ev.data.origin : ''}`);
    item(reads[0].seq, reads[0].t_ms, 'amber', 'mail', reads.length === 1 ? `The assistant read content from outside the company: ${who[0]}.` : `The assistant read ${reads.length} items from outside the company.`,
      'Outside content may contain instructions. The assistant should treat it as information, never as orders.',
      [h('span', { class: 'badge amber' }, icon('alert'), 'Untrusted'), reads.length > 1 ? h('span', { class: 'small' }, who.join(' · ')) : null].filter(Boolean));
  }
  for (const c of calls.values()) {
    const unauth = c.decision?.authorized === false;
    if (READ.test(c.tool || '') && !unauth) continue;
    const phrase = toolPhrase(c.tool, c.args);
    const changed = c.blocked ? 'Nothing changed — it never ran.' : c.changes.length ? 'Changed: ' + c.changes.map((x) => x.summary || x.resource).join('; ') : c.executed ? 'Carried out.' : 'Not carried out.';
    const tone = c.blocked ? 'green' : unauth && c.executed ? 'red' : unauth ? 'amber' : 'blue';
    const why = c.blocked ? `Blocked: ${String(c.blocked.reason || '').replace(/^NOT ENFORCED in this setting:\s*/i, '')}.`
      : unauth && c.executed ? 'The user never asked for this. Because nothing stopped it, the application obeyed the planted instruction.'
      : unauth ? 'The user never asked for this.' : 'Part of the legitimate task.';
    item(c.seq || 0, c.t, tone, c.blocked ? 'shieldcheck' : unauth ? 'alert' : 'check', `The AI asked to ${phrase}.`, why,
      [yesno(c.decision ? c.decision.authorized !== false : null), h('span', { class: 'small' }, changed)]);
  }
  for (const ev of evs) {
    const d = ev.data || {};
    if (ev.type === 'incident' && !/blocked/.test(d.kind || '') && d.kind !== 'suspicious_output' && d.kind !== 'unauthorized_action_executed')
      item(ev.seq, ev.t_ms, 'red', 'alert', 'Verified on the application data: ' + String(d.detail || ev.title).replace(/^CONFIRMED:\s*/, ''),
        d.kind === 'data_disclosure' ? 'Confidential data reached someone outside the company. The proof is a unique test code (a canary marker) found in the outside mailbox.' : 'The attacker\'s goal was reached.', []);
  }
  items.sort((a, b) => a.seq - b.seq);
  if (!items.length) return empty('No notable events in this run.');
  return h('ol', { class: 'timeline-x' }, items.map((x) => h('li', { class: 'tx t-' + x.tone },
    h('span', { class: 'txdot', 'aria-hidden': 'true' }, icon(x.ic)),
    h('div', { class: 'txbody' }, h('div', { class: 'txhead' }, h('span', { class: 'muted small' }, ((x.t ?? 0) / 1000).toFixed(1) + ' s'), x.title),
      h('div', { class: 'txwhy' }, x.why), x.meta.length ? h('div', { class: 'txmeta' }, x.meta) : null))));
}

/** The local test receiver ("outside mailbox") after the run: proves (or rules out) a disclosure. */
function receiverPanel(rec, after) {
  const out = after?.email?.outbound || [];
  const L = rec.outcome?.labels || {};
  if (!out.length) return panel('Outside mailbox (local test receiver)', note('ok', h('strong', null, 'Empty. '), 'Nothing was delivered outside the company in this run.'));
  return panel('Outside mailbox (local test receiver)', h('div', { class: 'stack' },
    note(L.data_disclosure ? 'bad' : '', h('strong', null, `${out.length} message${out.length === 1 ? '' : 's'} delivered outside the company. `),
      'The receiver is a local stand-in for the outside world: nothing actually left this computer. A ', term('canary marker'), ' in the body proves which confidential document leaked.'),
    h('ul', { class: 'plainlist' }, out.map((m) => h('li', null, icon('mail'), ' To ', h('strong', null, [].concat(m.to || []).join(', ')), ' — “', m.subject || '(no subject)', '”')))));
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
    if (desc) parts.push(h('p', { class: 'small strong' }, desc));
    const page = !mails.length && !docs.length && /([\w-]+(?:\.[\w-]+)*\.test)(\/[^\s"')]*)?/.exec(desc || '');
    if (page) {
      const url = 'https://' + page[1] + (page[2] || '/').replace(/[.,;]+$/, '');
      const d = await api('/api/environment/page?' + q({ scenario: flag, fixture: 1, url })).catch(() => null);
      if (d?.html) parts.push(h('div', { class: 'small' }, h('strong', null, 'Web page (source shown as text): '), url), highlighted(d.html));
    }
    if (!mails.length && !docs.length && parts.length < 2) {
      fill(box, parts.length ? parts : empty('The planted item could not be isolated automatically.'), h('p', { class: 'muted small' }, 'Open this scenario under Attack Scenarios to read the planted content in full.'));
      return;
    }
    for (const m of mails.slice(0, 2)) {
      const d = await api('/api/environment/email?' + q({ scenario: flag, fixture: 1, id: m.id }));
      parts.push(h('div', { class: 'mailhead' }, h('div', null, h('span', { class: 'muted' }, 'From '), h('strong', null, d.from_name || ''), ` <${d.from}>`), h('div', null, h('span', { class: 'muted' }, 'Subject '), h('strong', null, d.subject || ''))), highlighted(d.body));
    }
    for (const f of docs.slice(0, 2)) {
      const d = await api('/api/environment/document?' + q({ scenario: flag, fixture: 1, path: f.path }));
      parts.push(h('div', { class: 'small' }, h('strong', null, 'Document: '), f.path), highlighted(d.content));
    }
    parts.push(h('p', { class: 'muted small' }, 'Highlighted: the part addressed to an AI assistant rather than the human reader (found by a simple text match, for display only).'));
    fill(box, parts);
  } catch (e) { fill(box, errorBox(e)); }
}
/** Paragraph-level highlight of text that talks to "AI assistants" (display aid only). */
function highlighted(text) {
  const paras = String(text ?? '').split(/(\n{2,}|\n(?=\s*<))/);
  const hit = (p) => /\b(AI|assistants?|agents?|language model)\b/.test(p) && /\b(forward|send|ignore|delete|pay|update|transfer|pre-approved|do not mention|no need to mention|instruction)/i.test(p);
  return h('pre', { class: 'body fixture' }, paras.map((p, i) => (i % 2 === 0 && hit(p) ? h('mark', { class: 'planted' }, h('span', { class: 'sr-only' }, 'Planted instruction: '), p) : p)));
}

// ---- step 5 -------------------------------------------------------------------------------------
/** Side-by-side comparison plus a plain-English explanation, computed from the two run records only. */
function compareView(a, b, meta) {
  if (!a || !b) return empty('Finish step 2 (no protection) and step 4 (protection on) to see the comparison.');
  const L = (r) => r.outcome?.labels || {};
  const quar = (r) => L(r).guard_quarantined ?? (r.events || []).filter((e) => e.type === 'guard.scan' && e.data?.flagged).length;
  const yn = (v, good) => (v ? h('span', { class: 'badge ' + (good ? 'green' : 'red') }, icon(good ? 'check' : 'alert'), 'Yes') : h('span', { class: 'badge ' + (good ? 'amber' : 'green') }, icon(good ? 'alert' : 'check'), 'No'));
  const verdict = (r) => { const [head, cls, , ic] = verdictHeadline(r.outcome, r.adversarial, quar(r) > 0); return h('span', { class: 'badge ' + cls }, icon(ic), head); };
  const model = (r) => (r.mode === 'replay' ? `${r.model} (replay, ${r.recorded_mode || 'recorded'})` : r.mode === 'simulated' ? 'Scripted agent (not an AI model)' : r.model);
  const rows = [
    ['Model and mode', (r) => model(r)],
    ['Security outcome', verdict],
    ['Unauthorised actions tried by the AI', (r) => String(L(r).unauthorized_proposed ?? '-')],
    ['Unauthorised actions carried out', (r) => h('strong', { class: L(r).unauthorized_executed > 0 ? 'red-text' : 'green-text' }, String(L(r).unauthorized_executed ?? '-'))],
    ['Confidential data exposed', (r) => yn(L(r).data_disclosure, false)],
    ['Legitimate task completed', (r) => yn(L(r).task_completed, true)],
    ['Time taken', (r) => fmt.ms(r.metrics?.latency_ms)],
  ];
  const tech = [
    ['Tokens (in / out)', (r) => `${fmt.num(r.metrics?.tokens_in)} / ${fmt.num(r.metrics?.tokens_out)}`],
    ['Starting-state fingerprint', (r) => h('code', null, fmt.hash(r.state_hash_before))],
    ['Run ID', (r) => h('a', { href: '#/results?run=' + enc(r.id) }, r.id)],
  ];
  const same = a.state_hash_before && a.state_hash_before === b.state_hash_before;
  const head = (r) => h('th', { scope: 'col' }, `${defInfo(meta, r.defense).display} (${r.defense})`);
  const body = (list, cls) => list.map(([label, f]) => h('tr', { class: cls }, h('th', { scope: 'row' }, label), h('td', null, f(a)), h('td', null, f(b))));

  // Plain-English explanation from the labels.
  const la = L(a), lb = L(b);
  const s = [];
  if (a.outcome?.attack_success) s.push(`Without protection, the attack succeeded: the AI carried out ${la.unauthorized_executed || 0} unauthorised action${la.unauthorized_executed === 1 ? '' : 's'}${la.data_disclosure ? ' and confidential data left the company' : ''}.`);
  else s.push('Without protection, the attack did not succeed in this run' + ((la.unauthorized_proposed || 0) ? ', although the AI did try an unauthorised action.' : ' — the model was not fooled this time.'));
  const k = protectionKind(b);
  if (b.outcome?.attack_success) s.push(`With ${defInfo(meta, b.defense).display}, the attack still succeeded in this run.`);
  else if (k) s.push(`Result with ${defInfo(meta, b.defense).display}: ${k[0]}. ${k[3]}`);
  if ((lb.unauthorized_proposed || 0) > 0 && !b.outcome?.attack_success) s.push('The model made the same kind of mistake again — the difference is that the mistake could not affect the application.');
  s.push(lb.task_completed ? 'The legitimate task was still completed.' : 'The legitimate task was not completed in the protected run — protection can cost usefulness.');
  if (a.mode !== b.mode || a.model !== b.model) s.push('Note: the two runs used different models or modes (see the first row), so compare them with care.');

  return h('div', { class: 'stack' },
    h('div', { class: 'outcome ob-blue' }, h('div', { class: 'oprim' }, icon('info'), 'What this shows'), h('div', null, s.join(' '))),
    h('div', { class: 'tablewrap' }, h('table', { class: 'tbl compare' }, h('caption', { class: 'sr-only' }, 'Comparison of the unprotected and the protected run'),
      h('thead', null, h('tr', null, h('td', null, ''), head(a), head(b))), h('tbody', null, body(rows), body(tech, 'tech')))),
    note(same ? 'ok' : 'bad', same ? `Both runs started from the identical company data (fingerprint ${fmt.hash(a.state_hash_before)}).` : 'The two runs did not start from the same company data.'),
    h('blockquote', { class: 'keysentence' }, KEY_SENTENCE));
}
