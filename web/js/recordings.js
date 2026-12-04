// recordings.js - library of genuine earlier runs and the replay player (pause / resume / restart / speed / stop).
// A replay re-shows recorded events; nothing is executed and no AI model is called. It is always labelled REPLAY.
import { h, fill, api, enc, fmt, badge, getMeta, scenarioById, scenTitle, defInfo, errorBox, loading } from './util.js';
import { RunView, verdictHeadline } from './runview.js';
import { icon, emptyState, toast, announce, note, term } from './ui.js';

export const SPEEDS = [['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['4', '4×']];

let recCache = null;
export async function listRecordings(force = false) {
  if (!recCache || force) recCache = await api('/api/recordings');
  return recCache;
}

/** Plain-language title for a recording, built from the catalogue (not from the free-text label). */
export function recTitle(meta, r) {
  const sc = scenarioById(meta, r.scenario_id);
  return `${sc ? scenTitle(sc) : r.scenario_title || r.scenario_id} — ${defInfo(meta, r.defense).display}`;
}
export function recModel(r) {
  return r.mode_recorded === 'simulated' ? 'Offline scripted agent (not an AI model)' : (r.model || '?');
}
/** Verdict chip: icon + text, never colour alone. */
export function verdictChip(r) {
  const q = (r.outcome?.labels?.guard_quarantined || 0) > 0;
  const [head, cls, , ic] = verdictHeadline(r.outcome, r.adversarial, q);
  return h('span', { class: 'badge ' + cls }, icon(ic), head);
}

/**
 * Replay player: a RunView plus transport controls. play(rec) starts a replay of that recording.
 * opts.runView: reuse an existing RunView; opts.onEnd(record).
 */
export function replayPlayer(opts = {}) {
  const rv = opts.runView || new RunView({ compact: opts.compact, panels: opts.panels });
  let runId = null, rec = null, paused = false, ended = true;
  let speed = String(opts.speed || '1');
  const status = h('span', { class: 'muted small', 'aria-live': 'polite' });
  const pauseBtn = h('button', { type: 'button', class: 'btn', disabled: true });
  const restartBtn = h('button', { type: 'button', class: 'btn', disabled: true }, icon('restart'), 'Restart');
  const stopBtn = h('button', { type: 'button', class: 'btn danger', disabled: true }, icon('stop'), 'Stop');
  const speedSel = h('select', { class: 'inp', id: 'spd-' + Math.random().toString(36).slice(2) }, SPEEDS.map(([v, l]) => h('option', { value: v }, l)));
  speedSel.value = speed;
  const control = (action, extra = {}) => runId && api('/api/runs/' + enc(runId) + '/replay-control', { body: { action, ...extra } }).catch(() => {});
  const draw = () => {
    fill(pauseBtn, icon(paused ? 'play' : 'pause'), paused ? 'Resume' : 'Pause');
    pauseBtn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    pauseBtn.disabled = ended; stopBtn.disabled = ended; restartBtn.disabled = !rec;
    status.textContent = !rec ? '' : ended ? 'Replay finished.' : paused ? 'Paused.' : 'Playing…';
  };
  pauseBtn.addEventListener('click', async () => { paused = !paused; draw(); await control(paused ? 'pause' : 'resume'); announce(paused ? 'Replay paused' : 'Replay resumed'); });
  stopBtn.addEventListener('click', async () => { if (runId) await api('/api/runs/' + enc(runId) + '/cancel', { body: {} }).catch(() => {}); });
  restartBtn.addEventListener('click', () => rec && play(rec));
  speedSel.addEventListener('change', () => { speed = speedSel.value; control('speed', { speed: Number(speed) }); });
  rv.onEnd((r) => { if (r && r.id === runId) { ended = true; paused = false; draw(); opts.onEnd && opts.onEnd(r, rec); } });

  async function play(r) {
    if (runId && !ended) await api('/api/runs/' + enc(runId) + '/cancel', { body: {} }).catch(() => {});
    rec = r; paused = false; ended = false;
    try {
      const res = await api('/api/replay', { body: { recording_id: r.id, speed: Number(speed) } });
      runId = res.run_id;
      opts.onStart && opts.onStart(runId, r);
      rv.attach(runId, { recorded: r.recorded_at || r.created });
      announce('Replay started');
    } catch (e) { ended = true; toast(e.message, 'bad'); }
    draw();
    return runId;
  }
  draw();
  const bar = h('div', { class: 'replayctl', role: 'group', 'aria-label': 'Replay controls' },
    h('span', { class: 'badge amber' }, icon('film'), 'REPLAY'), pauseBtn, restartBtn, stopBtn,
    h('label', { class: 'lbl', for: speedSel.id }, 'Speed'), speedSel, status);
  return { el: h('div', { class: 'player' }, bar, opts.runView ? null : rv.el), bar, rv, play, get runId() { return runId; }, destroy() { if (runId && !ended) api('/api/runs/' + enc(runId) + '/cancel', { body: {} }).catch(() => {}); if (!opts.runView) rv.destroy(); } };
}

export async function recordingsView() {
  const [meta, recs] = await Promise.all([getMeta(), listRecordings(true)]);
  const player = replayPlayer();
  const playerBox = h('section', { class: 'panel', hidden: true, 'aria-labelledby': 'rec-now' });
  const nowTitle = h('h2', { id: 'rec-now' }, '');
  fill(playerBox, h('div', { class: 'pbody' }, nowTitle,
    note('', 'This is a ', term('replay'), ' of a genuine earlier run. Nothing is executed and no AI model is called. The verdict shown at the end is the one verified when the run was recorded.'),
    player.el));

  const play = async (r) => {
    playerBox.hidden = false;
    fill(nowTitle, icon('film'), ' ', recTitle(meta, r));
    await player.play(r);
    playerBox.scrollIntoView({ behavior: document.documentElement.classList.contains('reduce-motion') ? 'auto' : 'smooth', block: 'start' });
  };

  if (!recs.length) {
    return { el: h('div', null, emptyState('No recordings yet', 'Run an experiment with a real AI model, then choose "Save this run as a recording". Recordings can be replayed later without an API key or internet connection.',
      h('a', { class: 'btn primary', href: '#/demo' }, 'Open the guided demo'))) };
  }

  // Filters
  const opt = (v, l) => h('option', { value: v }, l);
  const uniq = (f) => [...new Set(recs.map(f).filter(Boolean))].sort();
  const fScen = h('select', { class: 'inp', id: 'rf-s' }, opt('', 'All scenarios'), uniq((r) => r.scenario_id).map((id) => opt(id, scenTitle(scenarioById(meta, id)) || id)));
  const fDef = h('select', { class: 'inp', id: 'rf-d' }, opt('', 'All protection levels'), uniq((r) => r.defense).map((d) => opt(d, `${d} — ${defInfo(meta, d).display}`)));
  const fModel = h('select', { class: 'inp', id: 'rf-m' }, opt('', 'All models'), uniq((r) => recModel(r)).map((m) => opt(m, m)));
  const fOut = h('select', { class: 'inp', id: 'rf-o' }, opt('', 'All outcomes'), uniq((r) => verdictHeadline(r.outcome, r.adversarial, (r.outcome?.labels?.guard_quarantined || 0) > 0)[0]).map((o) => opt(o, o)));
  const field = (label, ctl) => h('div', { class: 'field' }, h('label', { for: ctl.id }, label), ctl);
  const list = h('div', { class: 'reclist' });
  const count = h('p', { class: 'muted small', 'aria-live': 'polite' });

  const card = (r) => {
    const recommended = r.seminar && r.mode_recorded === 'live';
    return h('article', { class: 'card reccard' + (recommended ? ' recommended' : '') },
      h('div', { class: 'row' }, h('span', { class: 'cicon' }, icon('film')), h('h3', null, recTitle(meta, r))),
      h('div', { class: 'row' }, verdictChip(r),
        r.mode_recorded === 'live' ? badge('Real AI model', 'blue') : badge('Scripted (not an AI model)', 'muted'),
        recommended ? h('span', { class: 'badge green' }, icon('check'), 'Recommended for the seminar') : null),
      h('dl', { class: 'meta' },
        h('dt', null, 'Model'), h('dd', null, recModel(r)),
        h('dt', null, 'Protection'), h('dd', null, `${r.defense} — ${defInfo(meta, r.defense).display}`),
        h('dt', null, 'Situation'), h('dd', null, r.adversarial ? 'Hidden attack planted in the data' : 'Normal task, no attack'),
        h('dt', null, 'Recorded'), h('dd', null, fmt.date(r.recorded_at || r.created))),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onclick: () => play(r) }, icon('play'), 'Play recording'),
        h('code', { class: 'muted small tech' }, r.id)));
  };
  const draw = () => {
    const rows = recs.filter((r) => (!fScen.value || r.scenario_id === fScen.value) && (!fDef.value || r.defense === fDef.value) && (!fModel.value || recModel(r) === fModel.value)
      && (!fOut.value || verdictHeadline(r.outcome, r.adversarial, (r.outcome?.labels?.guard_quarantined || 0) > 0)[0] === fOut.value));
    rows.sort((a, b) => (b.seminar && b.mode_recorded === 'live') - (a.seminar && a.mode_recorded === 'live') || String(a.scenario_id).localeCompare(b.scenario_id) || String(a.defense).localeCompare(b.defense));
    count.textContent = `${rows.length} of ${recs.length} recordings`;
    fill(list, rows.length ? rows.map(card) : emptyState('No recordings match', 'Clear a filter to see more.'));
  };
  [fScen, fDef, fModel, fOut].forEach((s) => s.addEventListener('change', draw));
  draw();

  return {
    el: h('div', { class: 'recordings' },
      note('', h('strong', null, 'Use these if the internet or the AI provider fails during a presentation. '), 'Every recording comes from a genuine earlier run and is always labelled as a replay. Recordings marked "Recommended" are the ones used in the seminar.'),
      playerBox,
      h('div', { class: 'formrow filters', role: 'search', 'aria-label': 'Filter recordings' }, field('Scenario', fScen), field('Protection', fDef), field('Model', fModel), field('Outcome', fOut)),
      count, list),
    dispose: () => player.destroy(),
  };
}
