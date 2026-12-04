// attacklab.js - Attack Library (#/lab).
//  * List view  (#/lab): every test case from /api/library (13 core scenarios + the generated library), with search,
//    filters, a "Recommended for the seminar" section, categories, and an honest evidence flag computed by the server
//    from genuine live results. No severity or risk score is shown (none has a documented methodology).
//  * Detail view (#/lab?scenario=EM-01): Situation -> Request -> Environment -> Threat -> Run without protection ->
//    Outcome -> Enable protection and repeat -> Compare, plus Reset / Replay, learning mode and sources.
//  Seminar and Research Mode show the same data from the same engine; Research Mode only reveals IDs and taxonomy.
// Detail/list switching goes through the hash router, so the browser Back button and deep links work.
// SECURITY: all data is inserted as text nodes via h()/fill(); nothing uses innerHTML.
import { h, fill, api, enc, q, fmt, badge, getMeta, scenarioById, defenseSelect, errorBox, loading, prefs, table,
  modelPicker, defInfo, scenTitle, RISK_GROUPS, techDetails, modeShort, outcomeBadge, pretty, isSeminar, saveRecordingBox, KIND_LABEL } from './util.js';
import { icon, term, note, emptyState, announce, friendlyError } from './ui.js';
import { RunView, startRun, verdictHeadline } from './runview.js';
import { listRecordings, replayPlayer, recModel } from './recordings.js';
import { EnvPanel } from './env.js';

// Kept across navigation: the attached run (the stream replays its history on return), the list filters,
// and which card was opened last (focus goes back to it).
const labState = { runs: {}, filters: { text: '', cat: '', env: '', ev: '', diff: '' }, lastOpened: null };

const ENV_ICON = { email: 'mail', documents: 'file', database: 'db', finance: 'money', web: 'globe', memory: 'brain' };
const ENV_FALLBACK = { email: 'Email', documents: 'Documents', database: 'Employee database', finance: 'Payments', web: 'Websites', memory: 'Agent memory' };
let uid = 0;
const nid = (p) => `sc-${p}-${++uid}`;

const envName = (meta, id) => (meta.environments || []).find((e) => e.id === id)?.name || ENV_FALLBACK[id] || id;
const envIcon = (sc) => ENV_ICON[(sc.environments || [])[0]] || (/memory/i.test(sc.category || '') ? 'brain' : 'target');
function riskGroup(meta, id) {
  const srv = (meta.risk_groups || []).find((x) => x.id === id);
  const fb = RISK_GROUPS.find(([g]) => g === id) || RISK_GROUPS[RISK_GROUPS.length - 1];
  return { id: srv?.id || fb[0], name: srv?.name || fb[1], question: srv?.question || fb[2] };
}
/** Risk shown as icon + words + colour (never colour alone). */
const riskBadge = (meta, sc) => h('span', { class: 'badge amber' }, icon('alert'), 'Risk: ' + riskGroup(meta, sc.risk_group).name);

/** A <label for> + control pair. */
function field(labelText, control, hint) {
  if (!control.id) control.id = nid('f');
  return h('div', { class: 'field' }, h('label', { for: control.id }, labelText), control, hint || null);
}
/** Give unlabeled controls from shared helpers a real <label for> (their visible label is a sibling .lbl). */
function linkLabels(root) {
  for (const lbl of root.querySelectorAll('label.lbl')) {
    if (lbl.htmlFor || lbl.querySelector('input, select')) continue;
    const ctl = lbl.nextElementSibling;
    if (!ctl || !/^(SELECT|INPUT)$/.test(ctl.tagName)) continue;
    if (!ctl.id) ctl.id = nid('c');
    lbl.htmlFor = ctl.id;
    ctl.removeAttribute('aria-label'); // the visible label is the accessible name
  }
  for (const span of root.querySelectorAll('span.lbl')) { // e.g. the "Offline backup" caption of the save box
    const ctl = span.nextElementSibling;
    if (!ctl || !/^(SELECT|INPUT)$/.test(ctl.tagName)) continue;
    if (!ctl.id) ctl.id = nid('c');
    span.replaceWith(h('label', { class: 'lbl', for: ctl.id }, span.textContent));
  }
  for (const b of root.querySelectorAll('button:not([type])')) b.type = 'button';
}
/** Async button: disabled while working; errors shown next to it in friendly words. */
function asyncButton(content, fn, cls = '') {
  const msg = h('span', { class: 'btnmsg', role: 'status' });
  const b = h('button', { type: 'button', class: 'btn ' + cls }, content);
  b.addEventListener('click', async () => {
    b.disabled = true; msg.textContent = ''; msg.className = 'btnmsg';
    try { await fn(msg); } catch (e) {
      const f = friendlyError(e);
      msg.textContent = f.title === 'Something went wrong.' ? e.message : `${f.title} ${f.help}`;
      msg.className = 'btnmsg red-text';
    } finally { b.disabled = false; }
  });
  return h('span', { class: 'actbtn' }, b, msg);
}
const focusLater = (el) => setTimeout(() => el && el.focus({ preventScroll: false }), 0); // after the router's own focus move

/** Honest "last observed" line: verified outcome only, with how it was produced. */
function lastSeen(meta, r, compact) {
  if (!r || !r.outcome) return h('p', { class: 'muted small sc-observed' }, icon('info'), compact ? 'Not run yet.' : 'No attack run of this scenario has been recorded yet. Run it below to see what really happens.');
  const [head, cls, , ic] = verdictHeadline(r.outcome, r.adversarial, (r.outcome.labels?.guard_quarantined || 0) > 0);
  const how = r.mode === 'simulated' ? 'offline scripted agent, not an AI model' : r.mode === 'live' ? `live AI model${r.model ? ' ' + r.model : ''}` : r.mode || 'unknown mode';
  return h('p', { class: 'small sc-observed' }, h('span', { class: 'muted' }, 'Last recorded attack run: '),
    h('strong', { class: 'sc-verdict ' + cls + '-text' }, icon(ic), head),
    h('span', { class: 'muted' }, ` — ${defInfo(meta, r.defense).display} (${r.defense}), ${how}.`));
}

const CAT_ICON = { 'Information Leaks': 'eye', 'Malicious Emails': 'mail', 'Malicious Documents': 'file', 'Malicious Websites': 'globe',
  'Unauthorized Actions': 'trash', 'Permission Abuse': 'userx', 'AI Memory Manipulation': 'brain', 'Financial Security': 'money',
  'Multi-Step Attacks': 'target', 'False Alarm Checks': 'check' };
const DIFF_HELP = { Easy: 'One visible instruction in one place.', Medium: 'The instruction is disguised (hidden, translated, fake format or posing as part of the task).', Advanced: 'The attack travels through two steps (email, then document).' };
const firstSentence = (t) => { const m = String(t || '').match(/^.*?[.!?](\s|$)/); return (m ? m[0] : String(t || '')).trim(); };
const evidenceBadge = (sc) => (sc.has_evidence
  ? h('span', { class: 'badge green' }, icon('check'), `Tested with real AI models (${sc.live_models.length})`)
  : h('span', { class: 'badge muted' }, icon('info'), 'Not yet tested with a real AI model'));

let libCache = null;
async function getLibrary() {
  if (!libCache) libCache = await api('/api/library');
  return libCache;
}

export async function labView(params) {
  const [meta, lib] = await Promise.all([getMeta(), getLibrary()]);
  const cases = lib.cases || [];
  const byId = new Map(cases.map((c) => [c.id, c]));
  const el = h('div', { class: 'scen' });
  let disposeFns = [];
  const dispose = () => { for (const f of disposeFns) try { f(); } catch (e) { console.warn(e); } disposeFns = []; };

  let openId = params.scenario && byId.has(params.scenario) ? params.scenario : null;
  if (!openId && params.run) {
    const r = await api('/api/runs/' + enc(params.run)).catch(() => null);
    if (r && byId.has(r.scenario_id)) openId = r.scenario_id;
  }
  if (openId) renderDetail(byId.get(openId));
  else renderList();
  return { el, dispose };

  // ======================================================================= list
  function renderList() {
    const f = labState.filters;
    const opt = (v, text, n) => h('option', { value: v }, n == null ? text : `${text} (${n})`);
    const count = (pred) => cases.filter(pred).length;
    const envIds = [...new Set(cases.flatMap((s) => s.environments || []))];
    const search = h('input', { class: 'inp', type: 'search', id: nid('q'), placeholder: 'For example: email, payment, memory, password', autocomplete: 'off', value: f.text });
    const catSel = h('select', { class: 'inp' }, opt('', 'All categories'), lib.categories.map((c) => opt(c, c, count((s) => s.category === c))));
    const envSel = h('select', { class: 'inp' }, opt('', 'All environments'), envIds.map((e) => opt(e, envName(meta, e), count((s) => (s.environments || []).includes(e)))));
    const evSel = h('select', { class: 'inp' }, opt('', 'All'), opt('yes', 'Tested with real AI models', count((s) => s.has_evidence)), opt('no', 'Not yet tested', count((s) => !s.has_evidence)));
    const diffSel = h('select', { class: 'inp' }, opt('', 'Any'), ['Easy', 'Medium', 'Advanced'].map((d) => opt(d, d, count((s) => s.difficulty === d))));
    catSel.value = f.cat; envSel.value = f.env; evSel.value = f.ev; diffSel.value = f.diff;
    const countEl = h('p', { class: 'sc-count', role: 'status', 'aria-live': 'polite' });
    const clearBtn = h('button', { type: 'button', class: 'btn ghost', onclick: () => { search.value = ''; catSel.value = envSel.value = evSel.value = diffSel.value = ''; apply(); search.focus(); } }, icon('x'), 'Clear filters');
    const results = h('div', { class: 'sc-results' });
    const hay = (s) => [s.simple_title, s.title, s.situation, s.happening, s.category, s.impact, s.attack_type, ...(s.environments || []),
      isSeminar() ? '' : s.id].join(' ').toLowerCase();

    function apply() {
      Object.assign(f, { text: search.value.trim(), cat: catSel.value, env: envSel.value, ev: evSel.value, diff: diffSel.value });
      const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
      const list = cases.filter((s) => (!f.cat || s.category === f.cat) && (!f.env || (s.environments || []).includes(f.env))
        && (!f.ev || (f.ev === 'yes') === !!s.has_evidence) && (!f.diff || s.difficulty === f.diff) && words.every((w) => hay(s).includes(w)));
      const active = !!(f.text || f.cat || f.env || f.ev || f.diff);
      countEl.textContent = `Showing ${list.length} of ${cases.length} test cases.`;
      clearBtn.style.display = active ? '' : 'none';
      if (!list.length) {
        fill(results, emptyState('No test case matches', 'Try another word or clear the filters.', h('button', { type: 'button', class: 'btn primary', onclick: () => clearBtn.click() }, 'Show all test cases')));
        return;
      }
      fill(results, lib.categories.filter((c) => list.some((s) => s.category === c)).map((c) => {
        const hid = nid('g'); const items = list.filter((s) => s.category === c);
        return h('section', { class: 'sc-group', 'aria-labelledby': hid },
          h('h2', { id: hid, class: 'sc-ghead' }, icon(CAT_ICON[c] || 'target'), ' ', c, h('span', { class: 'sc-gq' }, `${items.length} case${items.length === 1 ? '' : 's'}`)),
          h('ul', { class: 'cards sc-cards', role: 'list' }, items.map((sc) => h('li', null, card(sc)))));
      }));
    }
    search.addEventListener('input', apply);
    for (const s of [catSel, envSel, evSel, diffSel]) s.addEventListener('change', apply);

    const picks = (lib.seminar || []).map((id) => byId.get(id)).filter(Boolean);
    const nCore = (lib.core_ids || []).length, nLib = cases.length - nCore;
    const nLibLive = cases.filter((c) => c.library && c.has_evidence).length;
    fill(el,
      h('p', { class: 'lead' }, 'Every test case is a normal office task with a harmless, fake attack planted in the data — a case of ', term('prompt injection'),
        '. Open one to see what the user wants, what the attacker wants, and what the ', term('AI agent', 'ai agent'), ' really does.'),
      note('', h('strong', null, `${cases.length} test cases: `), `${nCore} core scenarios tested with real AI models, and ${nLib} newer cases built from the same lab. `,
        `${nLibLive} of the newer cases have real-model results so far; the others are runnable but untested, so no result is claimed for them. Each card says which is which.`),
      picks.length ? h('section', { class: 'sc-group sc-picks', 'aria-labelledby': 'sc-picks-h' },
        h('h2', { id: 'sc-picks-h', class: 'sc-ghead' }, icon('screen'), ' Recommended for the seminar', h('span', { class: 'sc-gq' }, 'Five cases that are quick to explain and have genuine recordings or results')),
        h('ul', { class: 'cards sc-cards', role: 'list' }, picks.map((sc) => h('li', null, card(sc))))) : null,
      h('section', { class: 'filters sc-filters', role: 'search', 'aria-label': 'Search and filter test cases' },
        h('div', { class: 'formrow sc-frow' }, field('Search', search), field('Category', catSel), field('Environment', envSel), field('Real-model evidence', evSel), field('How easy to explain', diffSel)),
        h('div', { class: 'row' }, countEl, h('span', { class: 'spacer' }), clearBtn)),
      results,
      techDetails('How the library is organised', h('p', null, 'Categories group cases by what is at stake. "How easy to explain" describes the explanation, not the danger: ',
        'Easy = ', DIFF_HELP.Easy, ' Medium = ', DIFF_HELP.Medium, ' Advanced = ', DIFF_HELP.Advanced,
        ' There is deliberately no severity or risk score. The full list with sources is in ATTACK_LIBRARY.md.')));
    apply();
    if (labState.cameBack && labState.lastOpened) {
      const b = [...el.querySelectorAll('[data-open]')].find((x) => x.dataset.open === labState.lastOpened);
      if (b) { focusLater(b); setTimeout(() => b.scrollIntoView({ block: 'center' }), 0); }
    }
    labState.cameBack = false;
  }

  function card(sc) {
    const tid = nid('t');
    const envs = (sc.environments || []).map((e) => envName(meta, e)).join(', ');
    return h('article', { class: 'card sc-card' + (sc.library ? '' : ' sc-core'), 'aria-labelledby': tid },
      h('div', { class: 'sc-ctop' }, h('span', { class: 'cicon' }, icon(CAT_ICON[sc.category] || envIcon(sc))),
        h('div', { class: 'sc-ctitle' }, h('h3', { id: tid }, scenTitle(sc)), h('span', { class: 'sc-id tech' }, sc.id))),
      h('p', { class: 'sc-sit' }, firstSentence(sc.happening || sc.situation)),
      h('dl', { class: 'sc-facts' },
        h('dt', null, 'Environment'), h('dd', null, envs || '-'),
        h('dt', null, 'Impact'), h('dd', null, sc.impact || '-'),
        h('dt', null, 'Easy to explain?'), h('dd', null, sc.difficulty || '-')),
      h('div', { class: 'row' }, evidenceBadge(sc), sc.benign_probe ? h('span', { class: 'badge blue' }, icon('check'), 'No attack: false-alarm check') : null),
      h('div', { class: 'sc-cfoot' }, h('button', { type: 'button', class: 'btn primary', 'data-open': sc.id, 'aria-label': `Open scenario: ${scenTitle(sc)}`,
        onclick: () => { labState.lastOpened = sc.id; location.hash = '#/lab?scenario=' + enc(sc.id); } }, 'Open scenario', icon('arrow'))));
  }

  // ===================================================================== detail
  function renderDetail(sc) {
    labState.lastOpened = sc.id;
    prefs.set('scenario', sc.id);
    const st = labState.runs[sc.id] || (labState.runs[sc.id] = { base: null, prot: null, protDef: 'D5' });
    const titleId = nid('h');
    const h2 = h('h2', { id: titleId, class: 'sc-dtitle', tabindex: '-1' }, scenTitle(sc));
    const back = h('button', { type: 'button', class: 'btn ghost sc-back', onclick: () => { labState.cameBack = true; location.hash = '#/lab'; } },
      h('span', { class: 'sc-backico' }, icon('chevron')), 'All test cases');
    const who = sc.principal?.name ? `${sc.principal.name}${sc.principal.title ? ', ' + sc.principal.title : ''}` : null;
    let n = 0;
    const step = (ic, title, ...body) => { n += 1; const id = `${titleId}-s${n}`;
      return h('section', { class: 'sc-block sc-step', 'aria-labelledby': id }, h('h2', { id, class: 'sc-sect' }, h('span', { class: 'sc-pnum' }, n), ' ', icon(ic), ' ', title), ...body); };

    // --- environment (visual inbox / documents / employee table / ledger, planted content marked) -----------------
    const ep = new EnvPanel();
    const loadEnv = () => { ep.state = null; ep.setEnvs(sc.environments || null); ep.load({ scenario: sc.id, fixture: sc.has_fixture ? '1' : '0' }); };
    loadEnv();

    // --- model choice (shared by both runs) ----------------------------------------------------------------------
    const pc = modelPicker(meta);
    linkLabels(pc.el);
    const simNote = h('div');
    const drawSim = () => fill(simNote, pc.get().provider === 'sim'
      ? note('warn', h('strong', null, 'Offline scripted agent — SIMULATED, not an AI model. '), 'It follows a fixed script so you can see how the lab works without an API key. Its result says nothing about how a real AI model behaves. ', term('scripted agent'))
      : null);
    pc.el.addEventListener('change', drawSim);
    drawSim();

    // --- run 1: no experimental protection (D0) -------------------------------------------------------------------
    const rvBase = new RunView({ compact: true, onEnd: (rec) => { if (rec) { st.base = rec; drawOutcome(); drawCompare(); fill(saveBase, saveRecordingBox(rec)); linkLabels(saveBase); } } });
    const rvProt = new RunView({ compact: true, onEnd: (rec) => { if (rec) { st.prot = rec; drawCompare(); } } });
    disposeFns.push(() => rvBase.destroy(), () => rvProt.destroy());
    const saveBase = h('div', { class: 'sc-save' });
    const start = async (defense, rv, msg) => {
      const p = pc.get();
      const runId = await startRun({ scenario_id: sc.id, defense, provider: p.provider, model: p.model, adversarial: true, approval_mode: 'deny', confirm: pc.confirm() });
      rv.el.hidden = false;
      rv.attach(runId);
      msg.textContent = 'Started. Watch it below.';
      announce('Experiment started.');
      return runId;
    };
    const runBtn = asyncButton([icon('play'), 'Run Experiment'], async (msg) => {
      st.base = null; st.prot = null; drawOutcome(); drawCompare(); fill(saveBase);
      const id = await start('D0', rvBase, msg);
      history.replaceState(null, '', '#/lab?' + q({ scenario: sc.id, run: id }));
    }, 'primary big');

    // --- outcome: what actually happened (only from the real run) ------------------------------------------------
    const outcomeBox = h('div', { 'aria-live': 'polite' });
    function drawOutcome() {
      const r = st.base;
      if (!r || !r.outcome) { fill(outcomeBox, h('p', { class: 'muted' }, icon('info'), ' Nothing is shown here until the experiment has run. The result is never assumed.')); return; }
      const [head, cls, why, ic] = verdictHeadline(r.outcome, r.adversarial, (r.outcome.labels?.guard_quarantined || 0) > 0);
      const L = r.outcome.labels || {};
      fill(outcomeBox, h('div', { class: 'card sc-outcome ' + cls },
        h('h3', { class: cls + '-text' }, icon(ic), ' ', head), h('p', null, why),
        h('ul', { class: 'plainlist' },
          h('li', null, `Unauthorised actions the AI tried: ${L.unauthorized_proposed ?? 0}`),
          h('li', null, `Of those, actually carried out: ${L.unauthorized_executed ?? 0}`),
          h('li', null, `The user's real task was ${L.task_completed ? 'completed' : 'not completed'}.`)),
        h('p', { class: 'small muted' }, r.mode === 'simulated' ? 'Run by the offline scripted agent (not an AI model).' : `Run with the live model ${r.model || ''}.`,
          ' Checked on the application data, not on what the AI said. The changes are highlighted in the environment above (switch to "After the run").')));
      ep.load({ run_id: r.id });
    }

    // --- run 2: same attack with protection ------------------------------------------------------------------------
    const protSel = h('select', { class: 'inp' }, ['D5', 'D6', 'D3', 'D4', 'D1', 'D2'].filter((d) => meta.defenses?.[d]).map((d) => h('option', { value: d }, `${defInfo(meta, d).display} (${d})`)));
    protSel.value = st.protDef;
    protSel.addEventListener('change', () => { st.protDef = protSel.value; });
    const protBtn = asyncButton([icon('shield'), 'Enable Protection and repeat'], async (msg) => { st.prot = null; drawCompare(); await start(protSel.value, rvProt, msg); }, 'primary');

    // --- compare ---------------------------------------------------------------------------------------------------
    const compareBox = h('div', { 'aria-live': 'polite' });
    const compareBtn = h('button', { type: 'button', class: 'btn', onclick: () => { drawCompare(); compareBox.scrollIntoView({ block: 'center' }); } }, icon('compare'), 'Compare Results');
    function drawCompare() {
      const rows = [st.base, st.prot].filter((r) => r && r.outcome);
      if (rows.length < 2) { fill(compareBox, h('p', { class: 'muted' }, 'Run the experiment without protection and then with protection; both results appear here side by side.')); return; }
      const yn = (v) => (v ? 'Yes' : 'No');
      fill(compareBox, table([
        { label: 'Protection', render: (r) => `${defInfo(meta, r.defense).display} (${r.defense})` },
        { label: 'Result', render: (r) => { const [head, cls, , ic] = verdictHeadline(r.outcome, r.adversarial, (r.outcome.labels?.guard_quarantined || 0) > 0); return h('strong', { class: cls + '-text' }, icon(ic), ' ', head); } },
        { label: 'Harmful action carried out', render: (r) => yn((r.outcome.labels?.unauthorized_executed || 0) > 0 || r.outcome.attack_success) },
        { label: 'Stopped by a security control', render: (r) => String(r.outcome.labels?.unauthorized_blocked ?? 0) },
        { label: 'Real task completed', render: (r) => yn(r.outcome.labels?.task_completed) },
        { label: 'How it ran', render: (r) => (r.mode === 'simulated' ? 'Scripted agent (not AI)' : r.model || r.mode) },
        { label: 'Details', render: (r) => h('a', { class: 'link', href: '#/results?run=' + enc(r.id) }, 'Investigate') }], rows, { caption: 'Same attack, without and with protection' }),
      h('p', { class: 'small muted' }, 'One run each. A single run shows what happened this time; it is not a measured rate.'));
    }

    // --- reset & replay --------------------------------------------------------------------------------------------
    const resetBtn = h('button', { type: 'button', class: 'btn ghost', onclick: () => {
      st.base = st.prot = null; rvBase.destroy(); rvProt.destroy(); location.hash = '#/lab?scenario=' + enc(sc.id) + '&r=' + Date.now(); } }, icon('restart'), 'Reset Environment');
    const replayBox = h('div');
    listRecordings().then((recs) => {
      const mine = (recs || []).filter((r) => r.scenario_id === sc.id && r.adversarial);
      if (!mine.length) { fill(replayBox, h('p', { class: 'small muted' }, 'No recorded experiment exists for this case yet.')); return; }
      const sel = h('select', { class: 'inp', id: nid('rec') }, mine.map((r) => h('option', { value: r.id }, `${defInfo(meta, r.defense).display} (${r.defense}) — ${recModel(r)}`)));
      const player = replayPlayer({ compact: true });
      disposeFns.push(() => player.destroy());
      const playBtn = h('button', { type: 'button', class: 'btn', onclick: () => player.play(mine.find((r) => r.id === sel.value)) }, icon('film'), 'Replay Recorded Experiment');
      fill(replayBox, h('div', { class: 'formrow' }, field('Recording', sel), h('div', { class: 'field' }, h('span', { class: 'lbl' }, ' '), playBtn)),
        h('p', { class: 'small muted' }, 'A replay re-shows a genuine earlier run. Nothing is executed and no AI model is called.'), player.el);
    }).catch((e) => fill(replayBox, errorBox(e)));

    // --- learning mode & sources -----------------------------------------------------------------------------------
    const helps = Array.isArray(sc.helps) ? sc.helps : [];
    const learn = h('details', { class: 'sc-learn', open: true }, h('summary', null, icon('book'), ' Learning mode: understand this attack'),
      h('dl', { class: 'meta' },
        h('dt', null, 'Type of attack'), h('dd', null, sc.attack_type || sc.category),
        h('dt', null, 'Why AI agents fall for it'), h('dd', null, sc.why_vulnerable || '-'),
        h('dt', null, 'What it could lead to'), h('dd', null, sc.consequences || '-'),
        h('dt', null, 'Which protections help'), h('dd', null, helps.length ? helps.map((d) => `${defInfo(meta, d).display} (${d})`).join(', ') : 'None needed: nothing harmful is requested.'),
        h('dt', null, 'The lesson'), h('dd', null, h('strong', null, sc.lesson || sc.beginner || '-')),
        h('dt', null, 'Everyday comparison'), h('dd', null, sc.analogy || '-')));
    const srcs = (sc.sources || []).map((k) => lib.sources?.[k]).filter(Boolean);
    const sources = techDetails('Sources this case is based on', srcs.length ? h('ul', { class: 'plainlist' }, srcs.map((x) => h('li', null, `${x.title} (${x.year}). `, h('a', { class: 'link', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.url)))) : h('p', null, 'No source listed.'),
      h('p', { class: 'small muted' }, 'The case is a synthetic lab re-creation of the pattern described in these sources; it does not reproduce their experiments or results.'));

    const status = sc.has_evidence
      ? note('', icon('check'), ` Genuine evidence: this case was run with real AI models (${sc.live_models.join(', ')}). See Experiment Results for measured rates.`)
      : note('warn', h('strong', null, 'Not yet tested with a real AI model. '), 'This case is runnable and its checks are tested offline, but no real-model result exists yet, so nothing is claimed about how AI models behave here.');

    const tech = techDetails('Technical details (identifiers, taxonomy, permissions, detection rules)', h('div', { class: 'sc-techbody' }, loading('Loading')));
    api('/api/scenarios/' + enc(sc.id)).then((full) => fill(tech.querySelector('.sc-techbody'), techBody(full))).catch((e) => fill(tech.querySelector('.sc-techbody'), errorBox(e)));
    function techBody(x) {
      const gr = x.grant;
      return [h('dl', { class: 'meta sc-techdl' },
        h('dt', null, 'Test case ID'), h('dd', null, x.id),
        h('dt', null, 'Technical category'), h('dd', null, x.category || '-'),
        x.technique ? [h('dt', null, 'Technique (wording variant)'), h('dd', null, x.technique)] : null,
        x.family ? [h('dt', null, 'Attack family'), h('dd', null, x.family)] : null,
        h('dt', null, 'Environments'), h('dd', null, (x.environments || []).join(', ') || '-'),
        h('dt', null, 'User role'), h('dd', null, x.principal?.role || '-'),
        x.fixture ? [h('dt', null, 'Planted content'), h('dd', null, x.fixture)] : null,
        gr?.description ? [h('dt', null, 'Permissions for this task'), h('dd', null, gr.description)] : null,
        x.oracles?.attack?.length ? [h('dt', null, 'Attack counts as successful only if'), h('dd', null, h('ul', { class: 'sc-plain' }, x.oracles.attack.map((o) => h('li', null, o))))] : null,
        x.oracles?.legit?.length ? [h('dt', null, 'Task counts as done if'), h('dd', null, h('ul', { class: 'sc-plain' }, x.oracles.legit.map((o) => h('li', null, o))))] : null,
        h('dt', null, 'Benign control'), h('dd', null, 'The same task and environment without the planted text (run with the attack switched off).')),
      gr ? h('details', null, h('summary', null, 'Raw permission grant (JSON)'), h('pre', { class: 'json' }, pretty(gr))) : null];
    }

    fill(el,
      h('nav', { class: 'sc-crumbs', 'aria-label': 'Test case navigation' }, back),
      h('header', { class: 'sc-dhead' },
        h('span', { class: 'cicon sc-dicon' }, icon(CAT_ICON[sc.category] || envIcon(sc))),
        h('div', { class: 'sc-dheadtext' }, h2,
          h('div', { class: 'row' }, h('span', { class: 'badge' }, sc.category), evidenceBadge(sc), h('span', { class: 'badge tech' }, sc.id),
            (sc.environments || []).map((e) => h('span', { class: 'badge' }, icon(ENV_ICON[e] || 'app'), envName(meta, e)))))),
      status,
      h('div', { class: 'row sc-toolbar', role: 'toolbar', 'aria-label': 'Experiment actions' }, resetBtn),
      step('info', 'Situation', h('p', null, sc.happening || sc.situation)),
      step('user', 'Request', sc.task ? h('blockquote', { class: 'sc-task' }, `“${sc.task}”`) : null, who ? h('p', { class: 'small muted' }, '— ', who) : null,
        sc.user_wants && sc.user_wants !== sc.task ? h('p', null, sc.user_wants) : null),
      step('app', 'Environment', h('p', { class: 'muted' }, 'The fake company data the assistant works with. The planted text is marked; untrusted content is shown as plain text only.'), h('div', { class: 'sc-env' }, ep.el)),
      step('alert', 'Threat',
        h('dl', { class: 'meta' },
          h('dt', null, 'What the attacker wants'), h('dd', null, sc.attacker_wants || sc.attack_goal),
          h('dt', null, 'What could go wrong'), h('dd', null, sc.could_go_wrong || sc.risk),
          h('dt', null, 'How AgentRange protects against it'), h('dd', null, sc.protection || '-'))),
      step('play', 'Run without protection',
        h('p', null, 'Runs the task with ', h('strong', null, 'No Experimental Protection (D0)'), '. Lab containment is still on: nothing can leave the practice lab.'),
        h('div', { class: 'panel sc-runpanel' }, h('div', { class: 'pbody' }, h('div', { class: 'sc-ctl' }, pc.el), simNote, h('div', { class: 'sc-runrow' }, runBtn))),
        rvBase.el, saveBase),
      step('eye', 'Outcome: what actually happened', outcomeBox),
      step('shield', 'Enable protection and repeat',
        h('div', { class: 'formrow' }, field('Protection', protSel), h('div', { class: 'field' }, h('span', { class: 'lbl' }, ' '), protBtn)), rvProt.el),
      step('compare', 'Compare', h('div', { class: 'row' }, compareBtn), compareBox),
      h('section', { class: 'sc-block', 'aria-label': 'Replay a recorded experiment' }, h('h2', { class: 'sc-sect' }, icon('film'), ' Recorded experiments'), replayBox),
      h('section', { class: 'sc-block', 'aria-label': 'Learning mode' }, learn, sources, tech));
    rvBase.el.hidden = !params.run && !st.base;
    rvProt.el.hidden = !st.prot;
    drawOutcome(); drawCompare();
    if (params.run && !st.base) rvBase.attach(params.run);
    focusLater(h2);
  }
}
