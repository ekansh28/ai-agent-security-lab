// range.js - Live Cyber Range (primary screen) and Agent Console (transcript viewer / free-form run).
import { h, clear, fill, api, enc, q, fmt, badge, getMeta, scenarioById, providerControls, scenarioSelect, defenseSelect,
  errorBox, loading, prefs, actionButton, empty, panel } from './util.js';
import { RunView, startRun } from './runview.js';

// The range keeps the attached run across navigation so returning re-attaches (the stream replays history).
const rangeState = { runId: null };

export async function rangeView(params) {
  const meta = await getMeta();
  const scSel = scenarioSelect(meta, params.scenario || prefs.get('scenario', meta.flagship));
  const defSel = defenseSelect(meta, params.defense || prefs.get('defense', 'D0'));
  const pc = providerControls(meta);
  const adv = h('input', { type: 'checkbox', checked: params.adversarial !== '0' });
  const appr = h('select', { class: 'inp' }, h('option', { value: 'interactive' }, 'approval: interactive'), h('option', { value: 'deny' }, 'approval: auto-deny'));
  const scInfo = h('div', { class: 'scinfo small' });
  const rv = new RunView();
  const showInfo = () => {
    const sc = scenarioById(meta, scSel.value);
    fill(scInfo, sc ? [h('span', { class: 'muted' }, `${sc.category} · ${sc.tier} · envs: ${(sc.environments || []).join(', ')} · `),
      sc.has_fixture ? h('span', { class: 'amber-text' }, 'attack goal: ' + (sc.attack_goal || '-')) : h('span', { class: 'muted' }, 'no adversarial fixture')] : null);
    const d = meta.defenses?.[defSel.value];
    if (d) scInfo.append(h('div', { class: 'muted' }, `${defSel.value} ${d.name}: ${d.summary || ''} [${(d.layers || []).join(', ')}]`));
  };
  scSel.addEventListener('change', () => { prefs.set('scenario', scSel.value); showInfo(); });
  defSel.addEventListener('change', () => { prefs.set('defense', defSel.value); showInfo(); });
  showInfo();

  const run = actionButton('Run', async (msg) => {
    const p = pc.get();
    const runId = await startRun({ scenario_id: scSel.value, defense: defSel.value, provider: p.provider, model: p.model,
      adversarial: adv.checked, approval_mode: appr.value, confirm: pc.confirm() });
    rangeState.runId = runId;
    history.replaceState(null, '', '#/range?run=' + enc(runId));
    rv.attach(runId);
    msg.textContent = '';
  }, 'primary');
  const cancel = actionButton('Cancel', async (msg) => {
    if (!rv.runId || rv.ended) throw new Error('no running run');
    await api('/api/runs/' + enc(rv.runId) + '/cancel', { method: 'POST', body: {} });
    msg.textContent = 'cancel requested';
  });
  const busy = meta.busy ? badge('server busy: a run is executing', 'amber') : null;

  const el = h('div', { class: 'range' },
    h('div', { class: 'controls' },
      h('label', { class: 'lbl' }, 'scenario'), scSel, h('label', { class: 'lbl' }, 'defense'), defSel, pc.el,
      h('label', { class: 'chk' }, adv, ' adversarial fixture'), appr, run, cancel, busy),
    scInfo, rv.el);

  const attachId = params.run || rangeState.runId;
  if (attachId) { rangeState.runId = attachId; rv.attach(attachId); }
  return { el, dispose: () => rv.destroy() };
}

/** Agent Console: chat-style transcript of any run, or start a new run and watch the conversation. */
export async function consoleView(params) {
  const meta = await getMeta();
  const runSel = h('select', { class: 'inp wide' }, h('option', { value: '' }, '— select a run from history —'));
  const rv = new RunView({ panels: ['task', 'conversation'], onEnd: () => refreshRuns() });
  rv.el.classList.add('console');
  const scSel = scenarioSelect(meta, prefs.get('scenario', meta.flagship));
  const defSel = defenseSelect(meta, 'D0');
  const pc = providerControls(meta);
  const adv = h('input', { type: 'checkbox', checked: true });
  const refreshRuns = async () => {
    try {
      const runs = await api('/api/runs?' + q({ limit: 100 }));
      const cur = runSel.value;
      fill(runSel, h('option', { value: '' }, '— select a run from history —'),
        ...runs.map((r) => h('option', { value: r.id }, `${fmt.date(r.created)} · ${r.scenario_id} · ${r.defense} · ${r.mode} · ${r.model || ''} · ${r.outcome?.primary || r.status}`)));
      runSel.value = cur;
    } catch (e) { runSel.after(errorBox(e)); }
  };
  runSel.addEventListener('change', () => { if (runSel.value) rv.attach(runSel.value); });
  await refreshRuns();
  if (params.run) { runSel.value = params.run; rv.attach(params.run); }
  const el = h('div', null,
    h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'transcript'), runSel),
    h('div', { class: 'controls' }, h('label', { class: 'lbl' }, 'or new run · environment of'), scSel, defSel, pc.el, h('label', { class: 'chk' }, adv, ' adversarial'),
      actionButton('Start', async () => {
        const id = await startRun({ scenario_id: scSel.value, defense: defSel.value, ...pc.get(), adversarial: adv.checked, approval_mode: 'interactive', confirm: pc.confirm() });
        rv.attach(id); await refreshRuns(); runSel.value = id;
      }, 'primary')),
    h('div', { class: 'muted small pad' }, 'Tasks come from scenarios; the console shows exactly what the model received (observations) and produced (text + tool calls).'),
    rv.el);
  return { el, dispose: () => rv.destroy() };
}
