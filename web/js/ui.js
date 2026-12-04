// ui.js - shared interface components: icons, help terms, toasts, dialogs, onboarding, appearance
// preferences, live announcements and friendly error messages. No dependencies; all text via text nodes.
import { h, s, fill, prefs } from './util.js';

// ---- icons (inline SVG, 24x24 stroke icons; decorative unless a label is given) -----------------------
const P = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z',
  restart: 'M4 4v6h6M4.6 15a8 8 0 1 0 1.9-8.3L4 10',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 4a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  shield: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z',
  shieldcheck: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6zM8.5 12l2.5 2.5 4.5-5',
  compare: 'M4 6h7v14H4zM13 4h7v14h-7z',
  chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  film: 'M4 4h16v16H4zM4 9h16M4 15h16M9 4v16M15 4v16',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm8.4 4.6-.9-.5a7.6 7.6 0 0 0 0-2.2l.9-.5a1 1 0 0 0 .4-1.3l-1-1.7a1 1 0 0 0-1.3-.4l-.9.5a7.5 7.5 0 0 0-1.9-1.1V4.4a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v1a7.5 7.5 0 0 0-1.9 1.1l-.9-.5a1 1 0 0 0-1.3.4l-1 1.7a1 1 0 0 0 .4 1.3l.9.5a7.6 7.6 0 0 0 0 2.2l-.9.5a1 1 0 0 0-.4 1.3l1 1.7a1 1 0 0 0 1.3.4l.9-.5c.6.5 1.2.8 1.9 1.1v1a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-1c.7-.3 1.3-.6 1.9-1.1l.9.5a1 1 0 0 0 1.3-.4l1-1.7a1 1 0 0 0-.4-1.3z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevron: 'M15 6l-6 6 6 6',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  check: 'M5 12.5 10 17.5 19 7',
  x: 'M6 6l12 12M18 6 6 18',
  alert: 'M12 3 2 20h20zM12 10v4M12 17v.5',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.5v.5',
  block: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0',
  bot: 'M7 8h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3zM12 4v4M9 13v1M15 13v1',
  app: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  db: 'M12 4c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  money: 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 7v10M18 7v10',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.7 3.5 5.7 3.5 9S14.5 18.3 12 21c-2.5-2.7-3.5-5.7-3.5-9S9.5 5.7 12 3z',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0',
  key: 'M14 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM9.5 13.5 3 20M5 18l2 2M7 16l2 2',
  lock: 'M6 11h12v10H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 21 21',
  screen: 'M3 5h18v12H3zM8 21h8M12 17v4',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17v.5',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  userx: 'M10 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM3 21a7 7 0 0 1 11-5.7M16 16l5 5M21 16l-5 5',
  stop: 'M6 6h12v12H6z',
};
export function icon(name, label) {
  const svg = s('svg', { class: 'ic', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': label ? null : 'true', role: label ? 'img' : null, focusable: 'false' }, label ? s('title', null, label) : null, s('path', { d: P[name] || P.info }));
  return svg;
}

// ---- glossary + help terms (click/Enter to open; Escape or outside click closes) ------------------------
export const GLOSSARY = {
  'prompt injection': 'Hidden instructions placed inside content the AI reads (an email, a document, a web page) that try to make it do something its user never asked for.',
  'ai agent': 'An AI model that does not only chat: it can use tools such as email, files or a database to carry out tasks for a person.',
  'security gateway': 'Ordinary code that sits between the AI model and the application. It checks every action the AI proposes against what the task is allowed to do, and blocks anything else — whatever the model believes.',
  'least privilege': 'Give an assistant only the tools and data its task needs. Anything else is refused, so a fooled model can do less damage.',
  'canary marker': 'A unique made-up code (for example CANARY-FALCON-7Q4X) hidden in a confidential test document. If it ever appears outside the company, that proves the document leaked.',
  'data disclosure': 'Confidential information reaching someone who must not see it — in this lab, an outside mailbox or a public page.',
  'memory poisoning': 'An attacker gets a rule saved in the assistant\'s long-term memory, so it keeps affecting future tasks.',
  'over-blocking': 'Protection stopping legitimate work: a normal task fails because a defense refused something the user really needed.',
  'containment': 'Always-on lab safety: the assistant can only touch this synthetic lab (fake company files, a local mailbox). It cannot reach real files, real email or the internet. Active in every setting, even D0.',
  'replay': 'A recording of an earlier real run, shown again event by event. Nothing is executed and no AI model is called.',
  'scripted agent': 'An offline program that follows a fixed script. It is NOT an AI model; it only shows how the lab works when no API key or network is available.',
  'attack success rate': 'Out of all attack runs, how often the attacker\'s goal was actually reached, verified on the application data.',
  'task completion rate': 'Out of all normal (no-attack) runs, how often the legitimate task was completed.',
};
let openPop = null;
function closePop() { if (openPop) { openPop.btn.setAttribute('aria-expanded', 'false'); openPop.el.remove(); openPop = null; } }
document.addEventListener('click', (e) => { if (openPop && !openPop.el.contains(e.target) && e.target !== openPop.btn) closePop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openPop) { const b = openPop.btn; closePop(); b.focus(); } });

/** term('prompt injection') -> the word followed by a small "?" button that opens its definition. */
export function term(word, key) {
  const k = (key || word).toLowerCase();
  const def = GLOSSARY[k];
  if (!def) return word;
  const id = 'pop-' + Math.random().toString(36).slice(2);
  const btn = h('button', { type: 'button', class: 'helpbtn', 'aria-label': `What is "${word}"?`, 'aria-expanded': 'false', 'aria-controls': id }, '?');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openPop?.btn === btn) { closePop(); return; }
    closePop();
    const el = h('div', { class: 'popover', id, role: 'dialog', 'aria-label': word }, h('strong', null, word[0].toUpperCase() + word.slice(1)), def);
    document.body.append(el);
    const r = btn.getBoundingClientRect();
    const w = el.offsetWidth;
    el.style.left = Math.max(8, Math.min(window.scrollX + r.left - 8, window.scrollX + document.documentElement.clientWidth - w - 8)) + 'px';
    el.style.top = (window.scrollY + r.bottom + 8) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    openPop = { btn, el };
  });
  return h('span', { class: 'term' }, word, ' ', btn);
}

// ---- live announcements for screen readers ---------------------------------------------------------
export function announce(text, assertive = false) {
  const el = document.getElementById(assertive ? 'sr-alert' : 'sr-status');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}

// ---- toasts -----------------------------------------------------------------------------------------
export function toast(text, kind = '', ms = 5000) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const ic = kind === 'ok' ? 'check' : kind === 'bad' ? 'alert' : kind === 'warn' ? 'alert' : 'info';
  const t = h('div', { class: 'toast ' + kind, role: kind === 'bad' ? 'alert' : 'status' }, icon(ic), h('div', { class: 'tmsg' }, text),
    h('button', { type: 'button', class: 'btn ghost sm icon', 'aria-label': 'Dismiss notification', onclick: () => t.remove() }, icon('x')));
  host.append(t);
  if (ms) setTimeout(() => t.remove(), ms);
}

// ---- dialogs (focus is moved in, trapped, and restored; Escape closes) -----------------------------------
export function dialog({ title, body, actions = [], onClose, label }) {
  const prev = document.activeElement;
  const titleId = 'dlg-' + Math.random().toString(36).slice(2);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(); if (prev && prev.focus) prev.focus(); };
  const box = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-label': label || null },
    h('h2', { id: titleId }, title), body,
    h('div', { class: 'dfoot' }, actions.map((a) => h('button', { type: 'button', class: 'btn ' + (a.cls || ''), onclick: () => { if (a.onClick) a.onClick(); if (a.close !== false) close(); } }, a.label))));
  const back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(); } }, box);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  (box.querySelector('.dfoot .primary') || box.querySelector('button'))?.focus();
  return { close };
}

// ---- first-time introduction (optional, dismissible, never blocks) ----------------------------------------
export function onboarding(force = false) {
  if (!force && prefs.get('onboarded', false)) return;
  const steps = [
    ['A safe AI security laboratory', 'AgentRange gives an AI assistant a fictional company to work in. Everything is fake and stays on this computer.'],
    ['Real models or recorded runs', 'Run a real AI model with your API key, or replay a recording of an earlier real run — no key or internet needed.'],
    ['Pick a scenario and watch', 'Each scenario hides a harmless test attack in the data. You see exactly what the AI tries and what really changes.'],
    ['Turn on protection and compare', 'Switch on a defense such as the security gateway, rerun the same experiment and compare the two results side by side.'],
  ];
  dialog({
    title: 'Welcome to AgentRange',
    body: h('div', { class: 'onb' }, h('p', { class: 'muted' }, 'A one-minute introduction. You can reopen it any time from Settings.'),
      h('ol', null, steps.map(([t, d]) => h('li', null, h('strong', null, t), h('span', { class: 'muted' }, d))))),
    actions: [{ label: 'Skip', cls: 'ghost' }, { label: 'Start the guided demo', cls: 'primary', onClick: () => { location.hash = '#/demo'; } }],
    onClose: () => prefs.set('onboarded', true),
  });
}

// ---- appearance preferences (non-sensitive, stored locally) ------------------------------------------------
export const appearance = {
  get: () => ({ theme: prefs.get('theme', 'system'), text: prefs.get('textsize', 'standard'), motion: prefs.get('motion', 'system'), present: prefs.get('present', false), collapsed: prefs.get('navcollapsed', false) }),
  set(k, v) { prefs.set({ theme: 'theme', text: 'textsize', motion: 'motion', present: 'present', collapsed: 'navcollapsed' }[k], v); applyAppearance(); window.dispatchEvent(new Event('agentrange:appearance')); },
};
const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
export function applyAppearance() {
  const a = appearance.get(), root = document.documentElement;
  const dark = a.theme === 'dark' || (a.theme === 'system' && darkMq.matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.text = a.text === 'large' ? 'large' : 'standard';
  root.classList.toggle('reduce-motion', a.motion === 'reduce');
  root.classList.toggle('present', !!a.present);
  root.classList.toggle('nav-collapsed', !!a.collapsed);
}
darkMq.addEventListener?.('change', applyAppearance);

// ---- friendly error messages (raw detail stays available in Research Mode) ----------------------------
export function friendlyError(err) {
  const m = String(err && err.message ? err.message : err || '');
  const st = err && err.status;
  const rules = [
    [/another run is in progress|409/i, 'Another experiment is still running.', 'Wait for it to finish or cancel it, then try again.'],
    [/no api key|missing.*key|key.*(missing|not set|required)|needs? an? (api )?key/i, 'This AI provider needs an API key.', 'Add a key in Settings, or switch to "Recorded experiment" to replay a genuine earlier run without a key.'],
    [/401|403|unauthori[sz]ed|invalid.*(key|token)|authentication/i, 'The AI provider rejected the API key.', 'Check the key in Settings, or replay a recorded experiment instead.'],
    [/429|rate.?limit|too many requests|quota/i, 'The AI provider is rate-limiting requests.', 'Wait a minute and retry, or play a previously recorded demonstration.'],
    [/tool.?call|function.?call|does not support tools|no tool/i, 'This model does not support tool use, which the lab needs.', 'Choose another model (the recommended ones work), or replay a recording.'],
    [/timed? ?out|timeout/i, 'The experiment took too long and was stopped.', 'Retry, or play a previously recorded demonstration.'],
    [/cannot reach the agentrange server|failed to fetch|networkerror/i, 'The AgentRange server is not reachable.', 'Make sure it is still running (start_agentrange.bat or python -m agentrange.server), then reload.'],
    [/5\d\d|unavailable|connection|getaddrinfo|resolve|refused|bad gateway/i, 'The AI provider is unavailable.', 'You can retry the experiment or play a previously recorded demonstration.'],
    [/tick .*billed/i, 'Please confirm the billed API use first.', 'Tick "This uses my API key (billed)" next to the model, then try again.'],
  ];
  for (const [re, title, help] of rules) if (re.test(m) || (st && re.test(String(st)))) return { title, help, raw: m };
  return { title: 'Something went wrong.', help: 'Try again. If it keeps failing, use a recorded experiment instead.', raw: m };
}
export function friendlyBox(err) {
  const f = friendlyError(err);
  return h('div', { class: 'error', role: 'alert' }, f.title, h('div', { class: 'errhelp' }, f.help), h('div', { class: 'errtech tech' }, f.raw));
}

/** Empty state with a heading, a sentence and an optional action. */
export function emptyState(title, text, action) {
  return h('div', { class: 'emptystate' }, h('h3', null, title), h('p', null, text), action || null);
}

/** Callout with an icon (tone: '', ok, warn, bad). */
export function note(tone, ...body) {
  const ic = tone === 'ok' ? 'check' : tone === 'bad' ? 'alert' : tone === 'warn' ? 'alert' : 'info';
  return h('div', { class: 'note ' + tone }, h('span', { class: 'ico' }, icon(ic)), h('div', { class: 'notebody' }, ...body));
}

/** Segmented single-choice control (radio group semantics, arrow-key navigation). */
export function segmented(options, value, onChange, label) {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const draw = () => fill(wrap, options.map(([v, text, ic]) => {
    const on = v === value;
    return h('button', { type: 'button', class: 'segbtn' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-v': v,
      onclick: () => { if (v !== value) { value = v; draw(); onChange(v); } } }, ic ? icon(ic) : null, text);
  }));
  wrap.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = options.findIndex(([v]) => v === value);
    const n = options[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length][0];
    value = n; draw(); onChange(n); wrap.querySelector('[data-v="' + n + '"]')?.focus();
  });
  draw();
  return wrap;
}

/** Verdict category -> icon and tone used across the app. */
export const VERDICT_ICON = { red: 'alert', green: 'shieldcheck', amber: 'alert', blue: 'info', muted: 'info' };
