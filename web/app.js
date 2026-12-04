// app.js - shell: the seven sections, hash router (#/demo, #/lab, ...), Seminar/Research toggle, fullscreen.
import { h, fill, getMeta, errorBox, loading, badge, isSeminar, setMode, applyMode } from './js/util.js';
import { demoView } from './js/demo.js';
import { labView } from './js/attacklab.js';
import { defensesView } from './js/defenses.js';
import { resultsView } from './js/results.js';
import { comparisonView } from './js/lab.js';
import { overviewView, settingsView } from './js/views.js';

// Exactly seven sections, in this order.
const ROUTES = [
  ['overview', 'Overview', overviewView],
  ['demo', 'Live Demonstration', demoView],
  ['lab', 'Attack Laboratory', labView],
  ['defenses', 'Security Defenses', defensesView],
  ['compare', 'Model Comparison', comparisonView],
  ['results', 'Results', resultsView],
  ['settings', 'Settings', settingsView],
];
// Old bookmarks from the previous navigation keep working.
const ALIASES = { range: 'lab', console: 'lab', environments: 'lab', adversarial: 'lab', gateway: 'defenses', investigate: 'results', benchmarks: 'results', history: 'results' };

const nav = document.getElementById('nav');
const main = document.getElementById('main');
let current = null; // {el, dispose}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  // Default landing: the Live Demonstration in Seminar Mode, the Overview otherwise.
  let name = path || (isSeminar() ? 'demo' : 'overview');
  if (ALIASES[name]) { if (name === 'history') params.tab = 'history'; name = ALIASES[name]; }
  return { name, params };
}

async function route() {
  const { name, params } = parseHash();
  const r = ROUTES.find((x) => x[0] === name) || ROUTES[0];
  if (current?.dispose) try { current.dispose(); } catch (e) { console.warn(e); }
  current = null;
  document.getElementById('inspector').classList.remove('open');
  fill(nav, ...ROUTES.map(([id, label]) => h('a', { href: '#/' + id, class: 'navitem' + (id === r[0] ? ' on' : ''), 'aria-current': id === r[0] ? 'page' : null }, label)));
  document.title = `${r[1]} — AgentRange`;
  const token = Symbol('route');
  route.token = token;
  fill(main, loading('Loading ' + r[1]));
  try {
    const v = await r[2](params);
    if (route.token !== token) { v?.dispose && v.dispose(); return; } // user navigated away meanwhile
    current = v;
    fill(main, v.el);
    window.scrollTo(0, 0);
  } catch (e) {
    fill(main, errorBox(e), h('p', { class: 'muted' }, 'Check that the AgentRange server is running (python -m agentrange.server), then reload this page.'));
  }
}

// ---- Seminar / Research toggle (the only thing stored in localStorage besides last selections) ----
function drawMode() {
  applyMode();
  for (const b of document.querySelectorAll('#modetoggle .segbtn')) b.classList.toggle('on', (b.dataset.mode === 'seminar') === isSeminar());
}
document.getElementById('modetoggle').addEventListener('click', (e) => {
  const mode = e.target.closest('.segbtn')?.dataset.mode;
  if (!mode || (mode === 'seminar') === isSeminar()) return;
  setMode(mode); drawMode(); route(); // re-render the current section; running views re-attach to their run
});
window.addEventListener('agentrange:mode', () => { drawMode(); route(); });
window.addEventListener('agentrange:rerender', () => route());

// ---- Fullscreen (for the projector) ----
const fsBtn = document.getElementById('fsbtn');
fsBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => { fsBtn.textContent = 'Fullscreen unavailable'; });
});
document.addEventListener('fullscreenchange', () => { fsBtn.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'; });

async function status() {
  const el = document.getElementById('srvstatus');
  try {
    const m = await getMeta(true);
    fill(el, m.busy ? badge('a run is executing', 'amber') : badge('server ready', 'muted'));
  } catch (e) { fill(el, badge('server unreachable', 'red solid')); }
}

window.addEventListener('hashchange', route);
// Escape closes the inspector drawer.
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('inspector').classList.remove('open'); });
drawMode();
route();
status();
setInterval(status, 10000);
