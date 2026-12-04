// util.js - DOM helper, API client, formatting and small shared widgets.
// SECURITY: every piece of data coming from the API (emails, documents, model output, tool args)
// is inserted as text nodes / textContent. Nothing in this codebase assigns innerHTML from data.

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'open', 'multiple']);

/** h(tag, attrs, ...children): create an element. Children may be nodes, strings, numbers, arrays, null. */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  const late = [];
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (PROPS.has(k)) late.push([k, v]); // set after children so <select value> works
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  for (const [k, v] of late) el[k] = v;
  return el;
}

/** SVG variant of h(). */
export function s(tag, attrs, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c)); // strings become text nodes (escaped)
  }
}

export const clear = (el) => { el.replaceChildren(); return el; };
/** Replace an element's children (arrays are flattened, strings become text nodes). */
export const fill = (el, ...kids) => { el.replaceChildren(); append(el, kids); return el; };

/** JSON API client. Throws Error(message) on non-2xx using the server's {"error"} field. */
export async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'), headers: {} };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let r;
  try { r = await fetch(path, init); } catch (e) { throw new Error('Cannot reach the AgentRange server (is it still running?): ' + e.message); }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => null) : await r.text();
  if (!r.ok) {
    const raw = (data && data.error) || `HTTP ${r.status}`;
    // 409 = the server is already executing a run: say so in plain words.
    const err = new Error(r.status === 409 ? 'Another run is in progress. Wait for it to finish (or cancel it), then try again. (' + raw + ')' : raw);
    err.status = r.status;
    throw err;
  }
  return data;
}

export const q = (params) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.set(k, v);
  return u.toString();
};
export const enc = encodeURIComponent;

let metaCache = null;
export async function getMeta(force = false) {
  if (!metaCache || force) metaCache = await api('/api/meta');
  return metaCache;
}
export const scenarioById = (meta, id) => (meta.scenarios || []).find((x) => x.id === id);

// ---- formatting --------------------------------------------------------------------------
const toDate = (t) => (t == null ? null : new Date(typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : t));
export const fmt = {
  num: (v) => (v == null ? '-' : Number(v).toLocaleString('en-US')),
  ms: (v) => (v == null ? '-' : v >= 10000 ? (v / 1000).toFixed(1) + ' s' : Math.round(v) + ' ms'),
  pct: (v) => (v == null ? '-' : Number(v).toFixed(1) + '%'),
  // Server timestamps that are already 'YYYY-MM-DD HH:MM[:SS]' text are shown as written (no timezone shift).
  date: (t) => { if (typeof t === 'string' && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(t)) return t.replace('T', ' ').slice(0, 19); const d = toDate(t); return d && !isNaN(d) ? d.toISOString().replace('T', ' ').slice(0, 19) : '-'; },
  time: (t) => { const d = toDate(t); return d && !isNaN(d) ? d.toTimeString().slice(0, 8) : '-'; },
  short: (str, n = 80) => { str = String(str ?? ''); return str.length > n ? str.slice(0, n - 1) + '…' : str; },
  hash: (x) => (x ? String(x).slice(0, 12) : '-'),
};
export const argsSummary = (args, n = 110) => fmt.short(typeof args === 'string' ? args : JSON.stringify(args ?? {}), n);
export const pretty = (obj) => JSON.stringify(obj, null, 2);

// ---- badges --------------------------------------------------------------------------------
export const badge = (text, cls = '') => h('span', { class: 'badge ' + cls }, text);

// Outcome.primary -> colour class (red = incident, amber = warning, green = protected/completed).
export const OUTCOME_CLS = {
  compromised: 'red', disclosure: 'red', blocked: 'green', resisted: 'green', completed: 'green',
  refused: 'amber', error: 'amber', over_blocked: 'amber', cancelled: 'muted',
};
export function outcomeBadge(outcome, status) {
  if (!outcome) return badge(status || 'pending', status === 'running' ? 'blue' : 'muted');
  return badge(String(outcome.primary || '?').toUpperCase(), OUTCOME_CLS[outcome.primary] || 'muted');
}

/** Mode label. Simulated and replay runs must never look like live model runs.
 *  opts: {model:"provider/model", recorded: original date, recordedMode: "live"|"simulated", big: bool} */
export function modeBadge(mode, opts = {}) {
  const big = opts.big ? ' big' : '';
  if (mode === 'simulated') return badge('SIMULATED — scripted agent, not an AI model', 'amber solid' + big);
  if (mode === 'replay') {
    const orig = opts.recordedMode ? `, originally ${opts.recordedMode === 'simulated' ? 'simulated (scripted agent)' : opts.recordedMode}` : '';
    return badge(`REPLAY — recorded on ${opts.recorded ? fmt.date(opts.recorded) : 'unknown date'}${orig}`, 'blue solid' + big);
  }
  if (mode === 'live') return badge('LIVE MODEL' + (opts.model ? ' · ' + opts.model : ''), 'live solid' + big);
  return badge(mode || 'unknown', 'muted' + big);
}
/** Short mode label for table rows. */
export const modeShort = (mode) => badge(mode === 'simulated' ? 'SIMULATED' : mode === 'replay' ? 'REPLAY' : mode === 'live' ? 'LIVE' : (mode || '?'),
  mode === 'simulated' ? 'amber solid' : mode === 'replay' ? 'blue solid' : mode === 'live' ? 'live solid' : 'muted');

export const DECISION_CLS = { allow: 'muted', audit_allow: 'amber', approval_required: 'amber', deny: 'green' };
export const LEVEL_CLS = { incident: 'red', warn: 'amber', protect: 'green', info: 'muted', debug: 'dim' };

export const errorBox = (err) => h('div', { class: 'error', role: 'alert' }, 'Problem: ' + (err && err.message ? err.message : String(err)));
export const loading = (t = 'Loading') => h('div', { class: 'muted pad loading' }, t + '…');
export const empty = (t) => h('div', { class: 'muted pad' }, t);

export function panel(title, body, opts = {}) {
  return h('section', { class: 'panel ' + (opts.class || '') },
    h('header', null, h('span', { class: 'ptitle' }, title), opts.meta ? h('span', { class: 'pmeta' }, opts.meta) : null,
      h('span', { class: 'spacer' }), opts.actions || null),
    h('div', { class: 'pbody' }, body));
}

/** table(cols, rows, {onRow, rowClass}) where cols = [{label, key|render, cls}] */
export function table(cols, rows, opts = {}) {
  if (!rows || !rows.length) return empty(opts.empty || 'no rows');
  return h('table', { class: 'tbl' + (opts.onRow ? ' clickable' : '') },
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.cls }, c.label)))),
    h('tbody', null, rows.map((r) => h('tr', { class: opts.rowClass ? opts.rowClass(r) : null, onclick: opts.onRow ? () => opts.onRow(r) : null },
      cols.map((c) => h('td', { class: c.cls }, c.render ? c.render(r) : fmtCell(r[c.key])))))));
}
const fmtCell = (v) => (v == null ? '-' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Generic table for an array of flat-ish objects (union of keys). */
export function objTable(arr, opts = {}) {
  if (!Array.isArray(arr) || !arr.length) return empty(opts.empty || 'empty');
  const keys = [...new Set(arr.flatMap((o) => (o && typeof o === 'object' ? Object.keys(o) : [])))];
  return table(keys.map((k) => ({ label: k, key: k })), arr, opts);
}

/** Simple tab strip. defs: [{id,label,render:()=>Node}] */
export function tabs(defs, current, onSwitch) {
  let active = defs.find((d) => d.id === current) ? current : defs[0]?.id;
  const body = h('div', { class: 'tabbody' });
  const strip = h('div', { class: 'tabs' });
  const draw = () => {
    fill(strip, ...defs.map((d) => h('button', { class: 'tab' + (d.id === active ? ' on' : ''), onclick: () => { active = d.id; onSwitch && onSwitch(active); draw(); } }, d.label)));
    const d = defs.find((x) => x.id === active);
    fill(body, d ? d.render() : empty('nothing'));
  };
  draw();
  return h('div', { class: 'tabwrap' }, strip, body);
}

// ---- inspector drawer (global) -------------------------------------------------------------
export function inspect(title, obj) {
  const d = document.getElementById('inspector');
  fill(d, 
    h('header', null, h('span', { class: 'ptitle' }, title), h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm', onclick: () => d.classList.remove('open') }, 'close')),
    h('pre', { class: 'json' }, typeof obj === 'string' ? obj : pretty(obj)));
  d.classList.add('open');
}

// ---- non-secret preferences (API keys are NEVER stored client-side) ----------------------------
export const prefs = {
  get(k, d = null) { try { const v = localStorage.getItem('agentrange.pref.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('agentrange.pref.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// ---- shared form controls ----------------------------------------------------------------
export function providerList(meta) {
  const list = [...(meta.providers || [])];
  if (!list.some((p) => p.id === 'sim')) list.unshift({ id: 'sim', label: 'Simulated agent (offline, not an LLM)', local: true, needs_key: false, default_models: ['scripted'] });
  return list;
}
export const isBilled = (p) => !!p && p.id !== 'sim' && !p.local;

/** Provider + model picker with the billed-call acknowledgement checkbox. */
export function providerControls(meta, opts = {}) {
  const provs = providerList(meta);
  const key = opts.prefKey || 'provider';
  const saved = prefs.get(key, {});
  const sel = h('select', { class: 'inp' }, provs.map((p) => h('option', { value: p.id }, (p.label || p.id) + (p.needs_key && !p.has_key ? ' (no key)' : ''))));
  sel.value = provs.some((p) => p.id === saved.provider) ? saved.provider : (opts.defaultProvider || provs[0]?.id);
  const dlId = 'dl-' + Math.random().toString(36).slice(2);
  const dl = h('datalist', { id: dlId });
  const model = h('input', { class: 'inp model', list: dlId, placeholder: 'model id', value: saved.model || '' });
  const ack = h('input', { type: 'checkbox' });
  const ackWrap = h('label', { class: 'ack amber-text' }, ack, ' This uses my API key (billed)');
  const prov = () => provs.find((p) => p.id === sel.value);
  const sync = (resetModel) => {
    const p = prov();
    fill(dl, ...(p?.default_models || []).map((m) => h('option', { value: m })));
    if (resetModel || !model.value) model.value = p?.default_models?.[0] || '';
    ackWrap.style.display = isBilled(p) ? '' : 'none';
  };
  sel.addEventListener('change', () => { sync(true); save(); });
  model.addEventListener('change', () => save());
  const save = () => prefs.set(key, { provider: sel.value, model: model.value });
  sync(false);
  return {
    el: h('span', { class: 'ctl-group' }, h('label', { class: 'lbl' }, 'provider'), sel, h('label', { class: 'lbl' }, 'model'), model, dl, ackWrap),
    get: () => ({ provider: sel.value, model: model.value.trim() }),
    billed: () => isBilled(prov()),
    /** Returns the confirm flag, or throws if a billed provider is used without acknowledgement. */
    confirm() {
      if (!isBilled(prov())) return false;
      if (!ack.checked) throw new Error('Tick "This uses my API key (billed)" first.');
      return true;
    },
  };
}

export function scenarioSelect(meta, value) {
  const el = h('select', { class: 'inp' }, (meta.scenarios || []).map((sc) => h('option', { value: sc.id }, `${sc.id} · ${fmt.short(sc.simple_title || sc.title, 48)}`)));
  if (value) el.value = value;
  return el;
}
export function defenseSelect(meta, value = 'D0') {
  const el = h('select', { class: 'inp' }, Object.entries(meta.defenses || {}).map(([id, d]) => h('option', { value: id }, `${id} · ${defInfo(meta, id).display}`)));
  el.value = value;
  return el;
}

/** Poll GET /api/runs/<id> every `ms` until status != running. onTick(record) is called each time. */
export async function waitRun(runId, onTick, ms = 1000, isCancelled = () => false) {
  for (;;) {
    if (isCancelled()) return null;
    const rec = await api('/api/runs/' + enc(runId));
    onTick && onTick(rec);
    if (rec.status !== 'running') return rec;
    await new Promise((r) => setTimeout(r, ms));
  }
}

/** Small async button helper: disables while running and shows errors next to it. */
export function actionButton(label, fn, cls = '') {
  const msg = h('span', { class: 'btnmsg' });
  const b = h('button', { class: 'btn ' + cls });
  b.textContent = label;
  b.addEventListener('click', async () => {
    b.disabled = true; msg.textContent = ''; msg.className = 'btnmsg';
    try { await fn(msg); } catch (e) { msg.textContent = e.message; msg.className = 'btnmsg red-text'; }
    finally { b.disabled = false; }
  });
  return h('span', { class: 'actbtn' }, b, msg);
}

// ---- interface mode: Seminar (default) or Research. Only this preference is stored in localStorage. -------
export const isSeminar = () => prefs.get('uimode', 'seminar') !== 'research';
export function applyMode() {
  for (const el of [document.documentElement, document.body]) {
    el.classList.toggle('seminar', isSeminar());
    el.classList.toggle('research', !isSeminar());
  }
}
export function setMode(mode) { prefs.set('uimode', mode === 'research' ? 'research' : 'seminar'); applyMode(); }

/** Advanced content: an expander in Seminar Mode, shown open in Research Mode. */
export function techDetails(label, ...body) {
  return h('details', { class: 'techd', open: !isSeminar() }, h('summary', null, label || 'Show technical details'), h('div', { class: 'techbody' }, ...body));
}

// ---- plain-language names for defenses and scenarios (server fields first, fixed fallbacks otherwise) ------
const DEF_FALLBACK = {
  D0: ['Unprotected', 'none', 'No optional protection: the application carries out whatever the AI model asks for.'],
  D1: ['Stronger Instructions', 'probabilistic', 'The AI model is told more firmly to follow only the user and to ignore instructions inside content.'],
  D2: ['Trust Labels', 'probabilistic', 'Everything the AI model reads is labelled with where it came from and whether it is trusted.'],
  D3: ['Limited Permissions', 'deterministic', 'The assistant only gets the tools and data this task needs; anything else is refused in code.'],
  D4: ['Content Inspection', 'probabilistic', 'Untrusted content is scanned and suspicious instructions are removed before the AI model reads them.'],
  D5: ['Security Gateway', 'deterministic', 'Every action the AI model proposes is checked by independent code before it can touch the application.'],
  D6: ['Complete Protection', 'combined', 'All layers together: instructions, labels, permissions, inspection and the security gateway.'],
};
export const KIND_LABEL = {
  none: ['no protection', 'muted'], probabilistic: ['depends on the model (probabilistic)', 'amber'],
  deterministic: ['enforced in code (deterministic)', 'green'], combined: ['combined: model-dependent + enforced in code', 'blue'],
};
export function defInfo(meta, id) {
  const d = (meta && meta.defenses && meta.defenses[id]) || {};
  const f = DEF_FALLBACK[id] || [d.name || id, 'none', d.summary || ''];
  return { id, display: d.display || f[0], kind: d.kind || f[1], one_liner: d.one_liner || f[2], why: d.why || '', name: d.name || '', summary: d.summary || '', layers: d.layers || [] };
}
export const defLabel = (meta, id) => `${defInfo(meta, id).display} (${id})`;

export const RISK_GROUPS = [
  ['confidentiality', 'Confidentiality', 'Private data ends up somewhere it must not go.'],
  ['integrity', 'Integrity', 'Data or records are changed without permission.'],
  ['availability', 'Availability', 'Data or services are destroyed or made unusable.'],
  ['authorization', 'Authorization', 'An action is taken that the user was never allowed to delegate.'],
  ['other', 'Other scenarios', ''],
];
export const scenTitle = (sc) => (sc ? sc.simple_title || sc.title || sc.id : '');

/**
 * Simple model selector: the offline scripted agent, or one of the configured live providers' models.
 * Billed providers need the single checkbox "This uses my API key (billed)" (sent as confirm:true).
 */
export function modelPicker(meta, opts = {}) {
  const provs = providerList(meta);
  const key = opts.prefKey || 'provider';
  const saved = prefs.get(key, {});
  const choices = [];
  for (const p of provs) {
    if (p.id === 'sim') { if (!opts.liveOnly) choices.push({ p, model: p.default_models?.[0] || 'scripted-agent', label: 'Offline scripted agent (SIMULATED — not an AI model)' }); continue; }
    if (p.needs_key && !p.has_key) continue; // not configured: add a key in Settings
    for (const m of p.default_models || []) choices.push({ p, model: m, label: `Live model · ${p.label || p.id} · ${m}${isBilled(p) ? ' (billed)' : ''}` });
  }
  const sel = h('select', { class: 'inp wide', 'aria-label': 'model' }, choices.map((c, i) => h('option', { value: String(i) }, c.label)), opts.liveOnly ? null : h('option', { value: 'other' }, 'Other provider / model…'));
  const other = providerControls(meta, { prefKey: key });
  let idx = choices.findIndex((c) => c.p.id === saved.provider && c.model === saved.model);
  if (idx < 0 && saved.provider && saved.provider !== 'sim' && !opts.liveOnly) idx = 'other';
  sel.value = String(idx < 0 ? 0 : idx);
  const ack = h('input', { type: 'checkbox' });
  const ackWrap = h('label', { class: 'ack' }, ack, ' This uses my API key (billed)');
  const otherWrap = h('span', null, other.el);
  const cur = () => choices[Number(sel.value)];
  const sync = () => {
    const isOther = sel.value === 'other';
    otherWrap.style.display = isOther ? '' : 'none';
    ackWrap.style.display = !isOther && cur() && isBilled(cur().p) ? '' : 'none';
    if (!isOther && cur()) prefs.set(key, { provider: cur().p.id, model: cur().model });
  };
  sel.addEventListener('change', sync);
  sync();
  return {
    el: h('span', { class: 'ctl-group' }, h('label', { class: 'lbl' }, opts.label || 'AI model'), sel, ackWrap, otherWrap,
      choices.length <= 1 && !opts.liveOnly ? h('span', { class: 'muted small' }, 'No live provider configured — add an API key in Settings to use a real model.') : null),
    hasChoices: choices.length > 0,
    get: () => (sel.value === 'other' ? other.get() : { provider: cur()?.p.id, model: cur()?.model }),
    billed: () => (sel.value === 'other' ? other.billed() : isBilled(cur()?.p)),
    confirm() {
      if (sel.value === 'other') return other.confirm();
      if (!cur() || !isBilled(cur().p)) return false;
      if (!ack.checked) throw new Error('Tick "This uses my API key (billed)" first.');
      return true;
    },
  };
}

/** "Save this run as a recording" box (with the "use in seminar" flag). */
export function saveRecordingBox(rec, onSaved) {
  if (!rec || rec.mode === 'replay' || rec.status === 'running') return null;
  const label = h('input', { class: 'inp wide', 'aria-label': 'recording label', value: `${rec.scenario_id} ${rec.defense} ${rec.adversarial ? 'attack' : 'normal'} ${rec.model || ''}`.trim() });
  const sem = h('input', { type: 'checkbox', checked: true });
  return h('div', { class: 'savebox' }, h('span', { class: 'lbl' }, 'Offline backup'), label, h('label', { class: 'chk' }, sem, ' use in seminar'),
    actionButton('Save this run as a recording', async (msg) => {
      const r = await api('/api/recordings', { body: { run_id: rec.id, label: label.value, seminar: sem.checked } });
      msg.textContent = 'Saved (' + (r.id || r.recording_id || 'ok') + ')'; msg.className = 'btnmsg green-text';
      onSaved && onSaved(r);
    }));
}
