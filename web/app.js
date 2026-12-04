// app.js - application shell: grouped sidebar navigation, hash router (#/demo, #/lab, ...), page headings,
// Seminar/Research switch, theme, presentation mode, fullscreen and server status.
import { h, fill, getMeta, isSeminar, setMode, applyMode } from './js/util.js';
import { icon, segmented, appearance, applyAppearance, announce, onboarding, friendlyBox, toast } from './js/ui.js';
import { demoView } from './js/demo.js';
import { labView } from './js/attacklab.js';
import { defensesView } from './js/defenses.js';
import { resultsView } from './js/results.js';
import { comparisonView } from './js/lab.js';
import { recordingsView } from './js/recordings.js';
import { overviewView, settingsView } from './js/views.js';

applyAppearance();

// [id, label, icon, page description, view]
const GROUPS = [
  ['Get started', [
    ['overview', 'Overview', 'home', 'What AgentRange is and how an AI assistant is protected.', overviewView],
    ['demo', 'Guided Demo', 'play', 'Five steps: a normal task, an attack, the investigation, protection, and the comparison.', demoView],
  ]],
  ['Security lab', [
    ['lab', 'Attack Library', 'target', 'Over 100 realistic test cases in which hidden instructions try to misuse an AI assistant. Each says honestly whether it has been tested with a real AI model.', labView],
    ['defenses', 'Security Defenses', 'shield', 'Seven protection settings, from no extra protection to combined protection.', defensesView],
    ['compare', 'Model Comparison', 'compare', 'Run the same scenario against several AI models and compare how each behaves.', comparisonView],
  ]],
  ['Research', [
    ['results', 'Experiment Results', 'chart', 'Measured attack success, task completion and over-blocking from real model runs.', resultsView],
    ['recordings', 'Recordings', 'film', 'Replays of genuine earlier runs. They work without an API key or internet connection.', recordingsView],
  ]],
  ['System', [
    ['settings', 'Settings', 'settings', 'API keys, AI providers, appearance and accessibility preferences.', settingsView],
  ]],
];
const ROUTES = GROUPS.flatMap(([, items]) => items);
// Old bookmarks keep working.
const ALIASES = { range: 'lab', console: 'lab', environments: 'lab', adversarial: 'lab', scenarios: 'lab', gateway: 'defenses', investigate: 'results', benchmarks: 'results', history: 'results', replay: 'recordings' };

const $ = (id) => document.getElementById(id);
const nav = $('nav'), main = $('main');
let current = null; // {el, dispose}

// ---- sidebar ---------------------------------------------------------------------------------------
$('logo').append(icon('shieldcheck'));
function drawNav(active) {
  fill(nav, GROUPS.map(([g, items]) => h('div', { class: 'navgroup', role: 'group', 'aria-label': g },
    h('div', { class: 'navhead', 'aria-hidden': 'true' }, g),
    items.map(([id, label, ic]) => h('a', { href: '#/' + id, class: 'navitem' + (id === active ? ' on' : ''), 'aria-current': id === active ? 'page' : null, title: label },
      icon(ic), h('span', { class: 'navlabel' }, label))))));
}
function drawCollapse() {
  const c = appearance.get().collapsed;
  const b = $('collapsebtn');
  fill(b, icon('chevron'), h('span', { class: 'navlabel' }, c ? 'Expand' : 'Collapse sidebar'));
  b.setAttribute('aria-expanded', c ? 'false' : 'true');
  b.setAttribute('aria-label', c ? 'Expand sidebar' : 'Collapse sidebar');
}
$('collapsebtn').addEventListener('click', () => { appearance.set('collapsed', !appearance.get().collapsed); drawCollapse(); });

// mobile drawer
function setDrawer(open) {
  document.documentElement.classList.toggle('nav-open', open);
  $('menubtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) nav.querySelector('.navitem.on, .navitem')?.focus();
}
$('menubtn').append(icon('menu'));
$('menubtn').addEventListener('click', () => setDrawer(!document.documentElement.classList.contains('nav-open')));
$('scrim').addEventListener('click', () => setDrawer(false));
nav.addEventListener('click', (e) => { if (e.target.closest('.navitem')) setDrawer(false); });

// ---- router ----------------------------------------------------------------------------------------
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  let name = path || 'overview';
  if (ALIASES[name]) { if (name === 'history') params.tab = 'history'; name = ALIASES[name]; }
  return { name, params };
}

async function route() {
  const { name, params } = parseHash();
  const r = ROUTES.find((x) => x[0] === name) || ROUTES[0];
  const [id, label, , desc, view] = r;
  if (current?.dispose) try { current.dispose(); } catch (e) { console.warn(e); }
  current = null;
  $('inspector').classList.remove('open');
  drawNav(id);
  fill($('crumb'), label);
  document.title = `${label} — AgentRange`;
  const token = Symbol('route');
  route.token = token;
  const head = h('header', { class: 'pagehead' }, h('h1', null, label), h('p', null, desc));
  fill(main, head, h('div', { class: 'loading', role: 'status' }, 'Loading ' + label.toLowerCase() + '…'));
  try {
    const v = await view(params);
    if (route.token !== token) { v?.dispose && v.dispose(); return; } // navigated away meanwhile
    current = v;
    fill(main, v.noHead ? null : head, v.el);
    if (route.moved) { main.focus({ preventScroll: true }); announce(label + ' page'); }
    window.scrollTo(0, 0);
  } catch (e) {
    fill(main, head, friendlyBox(e));
  }
  route.moved = true;
}

// ---- top bar controls ------------------------------------------------------------------------------
function drawMode() {
  applyMode();
  fill($('modetoggle'), segmented([['seminar', 'Seminar'], ['research', 'Research']], isSeminar() ? 'seminar' : 'research', (v) => {
    setMode(v); drawMode(); route();
    toast(v === 'seminar' ? 'Seminar Mode: essentials only.' : 'Research Mode: all technical detail is shown.', '', 3000);
  }, 'Detail level: Seminar or Research Mode'));
  $('modetoggle').title = 'Seminar Mode shows the essentials; Research Mode adds all technical detail.';
}
window.addEventListener('agentrange:mode', () => { drawMode(); route(); });
window.addEventListener('agentrange:rerender', () => route());

function isDark() { return document.documentElement.dataset.theme === 'dark'; }
function drawTheme() {
  const b = $('themebtn');
  fill(b, icon(isDark() ? 'sun' : 'moon'));
  b.setAttribute('aria-label', isDark() ? 'Switch to light theme' : 'Switch to dark theme');
  b.title = b.getAttribute('aria-label');
}
$('themebtn').addEventListener('click', () => { appearance.set('theme', isDark() ? 'light' : 'dark'); drawTheme(); });
window.addEventListener('agentrange:appearance', () => { drawTheme(); drawPresent(); drawCollapse(); });

function drawPresent() {
  const on = appearance.get().present;
  const b = $('presentbtn');
  fill(b, icon(on ? 'x' : 'screen'), h('span', { class: 'hide-sm' }, on ? 'Exit presentation' : 'Present'));
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.setAttribute('aria-label', on ? 'Exit presentation mode (Escape)' : 'Presentation mode: hide navigation, larger text');
  b.title = b.getAttribute('aria-label');
}
function setPresent(on) {
  appearance.set('present', on);
  drawPresent();
  announce(on ? 'Presentation mode on. Press Escape to leave.' : 'Presentation mode off.');
}
$('presentbtn').addEventListener('click', () => setPresent(!appearance.get().present));

const fsBtn = $('fsbtn');
function drawFs() {
  const on = !!document.fullscreenElement;
  fill(fsBtn, icon(on ? 'x' : 'expand'));
  fsBtn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Fullscreen');
  fsBtn.title = fsBtn.getAttribute('aria-label');
}
fsBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => toast('Fullscreen is not available in this browser. Press F11 instead.', 'warn'));
});
document.addEventListener('fullscreenchange', drawFs);

async function status() {
  const el = $('srvstatus');
  try {
    const m = await getMeta(true);
    fill(el, m.busy ? h('span', { class: 'status warn' }, 'Experiment running') : h('span', { class: 'status ok' }, 'Server ready'));
  } catch (e) { fill(el, h('span', { class: 'status bad' }, 'Server unreachable')); }
}

// Escape: close the inspector or the drawer first, then leave presentation mode.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-back, .popover')) return;
  if ($('inspector').classList.contains('open')) { $('inspector').classList.remove('open'); return; }
  if (document.documentElement.classList.contains('nav-open')) { setDrawer(false); $('menubtn').focus(); return; }
  if (appearance.get().present && !document.fullscreenElement) setPresent(false);
});
window.addEventListener('hashchange', route);
drawMode(); drawTheme(); drawPresent(); drawFs(); drawCollapse();
route();
status();
setInterval(status, 10000);
setTimeout(() => onboarding(), 400);
