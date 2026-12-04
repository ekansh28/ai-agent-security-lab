// app.js - shell: sidebar navigation and hash router (#/range, #/demo, ...).
import { h, clear, fill, getMeta, errorBox, loading, badge } from './js/util.js';
import { rangeView, consoleView } from './js/range.js';
import { demoView } from './js/demo.js';
import { investigateView } from './js/investigate.js';
import { overviewView, environmentsView, adversarialView, gatewayView, historyView, settingsView } from './js/views.js';
import { comparisonView, benchmarksView } from './js/lab.js';

const ROUTES = [
  ['demo', 'Seminar Demo', demoView, 'demo'],
  ['overview', 'Overview', overviewView],
  ['range', 'Live Cyber Range', rangeView],
  ['console', 'Agent Console', consoleView],
  ['environments', 'Application Environments', environmentsView],
  ['adversarial', 'Adversarial Testing', adversarialView],
  ['gateway', 'Security Gateway', gatewayView],
  ['investigate', 'Incident Investigation', investigateView],
  ['compare', 'Model Comparison', comparisonView],
  ['benchmarks', 'Benchmark Results', benchmarksView],
  ['history', 'Run History', historyView],
  ['settings', 'Settings', settingsView],
];
const DEFAULT = 'range';

const nav = document.getElementById('nav');
const main = document.getElementById('main');
const titleEl = document.getElementById('viewtitle');
let current = null; // {dispose}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return { name: path || DEFAULT, params: Object.fromEntries(new URLSearchParams(qs || '')) };
}

async function route() {
  const { name, params } = parseHash();
  const r = ROUTES.find((x) => x[0] === name) || ROUTES.find((x) => x[0] === DEFAULT);
  if (current?.dispose) try { current.dispose(); } catch { /* ignore */ }
  current = null;
  document.getElementById('inspector').classList.remove('open');
  fill(nav, ...ROUTES.map(([id, label, , cls]) => h('a', { href: '#/' + id, class: 'navitem' + (id === r[0] ? ' on' : '') + (cls ? ' ' + cls : '') }, label)));
  titleEl.textContent = r[1];
  const token = Symbol('route');
  route.token = token;
  fill(main, loading());
  try {
    const v = await r[2](params);
    if (route.token !== token) { v?.dispose && v.dispose(); return; } // user navigated away meanwhile
    current = v;
    fill(main, v.el);
  } catch (e) { fill(main, errorBox(e)); }
}

async function status() {
  const el = document.getElementById('srvstatus');
  try {
    const m = await getMeta(true);
    fill(el, h('span', { class: 'muted' }, `${m.name || 'AgentRange'} ${m.version || ''}`), ' ', m.busy ? badge('run executing', 'amber') : badge('idle', 'muted'));
  } catch (e) { fill(el, badge('API unreachable', 'red')); }
}

window.addEventListener('hashchange', route);
// Escape closes the inspector drawer.
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('inspector').classList.remove('open'); });
route();
status();
setInterval(status, 10000);
