// views.js - Overview (one screen) and Settings (provider keys, model discovery, connectivity checks).
import { h, fill, api, enc, fmt, badge, getMeta, providerList, errorBox, loading, panel, table, actionButton, prefs, isSeminar, setMode } from './util.js';
import { staticPipeline, legend } from './pipeline.js';
import { KEY_SENTENCE } from './demo.js';

// ---- Overview ------------------------------------------------------------------------------
export async function overviewView() {
  const meta = await getMeta();
  const fact = (n, label) => h('div', { class: 'fact' }, h('div', { class: 'fval' }, String(n)), h('div', { class: 'flbl' }, label));
  return { el: h('div', { class: 'overview' },
    h('div', { class: 'kicker' }, 'Seminar project'),
    h('h1', { class: 'title' }, meta.academic_title || 'Securing AI Agents Against Prompt Injection'),
    h('p', { class: 'subtitle' }, h('strong', null, meta.name || 'AgentRange'), ' — a local laboratory where AI assistants work on a realistic (synthetic) company environment, harmless test attacks are planted in the data, and every action is recorded and verified.'),
    h('blockquote', { class: 'keysentence' }, KEY_SENTENCE),
    h('h2', { class: 'sect' }, 'How an AI assistant acts — and where the protection sits'),
    staticPipeline(), legend(),
    h('p', { class: 'muted' }, 'A prompt-injection attack hides instructions inside content the assistant reads (an email, a document, a web page). The model may follow them. The security gateway is ordinary code between the model and the application: it does not try to out-think the attacker, it only checks whether each proposed action is something the user actually delegated.'),
    h('div', { class: 'cta' }, h('a', { class: 'btn primary huge', href: '#/demo' }, 'Start the live demonstration →')),
    h('div', { class: 'facts' }, fact((meta.scenarios || []).length, 'attack scenarios'), fact((meta.environments || []).length, 'application environments'), fact(Object.keys(meta.defenses || {}).length || 7, 'protection levels (D0–D6)'),
      fact('100%', 'local, synthetic data')),
    h('p', { class: 'muted small' }, 'Everything runs on this computer. All company data, people and attacks are synthetic and harmless. Runs are labelled LIVE MODEL, SIMULATED (scripted agent, not an AI model) or REPLAY (a recording).')) };
}

// ---- Settings --------------------------------------------------------------------------------------
export async function settingsView() {
  const meta = await getMeta(true);
  const provs = providerList(meta).filter((p) => p.id !== 'sim');
  const keysBox = h('div');
  const drawKeys = async () => {
    fill(keysBox, loading());
    try {
      const keys = await api('/api/keys');
      fill(keysBox, table([{ label: 'provider', key: 'provider' }, { label: 'key', render: (k) => h('code', null, k.masked) }, { label: 'source', render: (k) => badge(k.source === 'env' ? 'environment variable' : 'this session', 'muted') },
        { label: '', render: (k) => actionButton('Remove', async () => { await api('/api/keys/' + enc(k.provider), { method: 'DELETE' }); drawKeys(); getMeta(true); }, 'sm') }], keys, { empty: 'No API keys configured. The offline scripted agent works without one.' }));
    } catch (e) { fill(keysBox, errorBox(e)); }
  };
  drawKeys();
  const pSel = (label) => h('select', { class: 'inp', 'aria-label': label }, provs.map((p) => h('option', { value: p.id }, p.label || p.id)));
  const keyProv = pSel('provider for the key');
  // Password field; the value is sent once to the local server and cleared. It is never stored in the browser.
  const keyInp = h('input', { class: 'inp wide', type: 'password', autocomplete: 'off', placeholder: 'API key', 'aria-label': 'API key' });
  const addKey = actionButton('Save key', async (msg) => {
    const v = keyInp.value; keyInp.value = '';
    if (!v) throw new Error('Enter a key first.');
    const r = await api('/api/keys', { body: { provider: keyProv.value, api_key: v } });
    msg.textContent = 'Stored in server memory: ' + (r.masked || ''); drawKeys(); getMeta(true);
  }, 'primary');

  const mProv = pSel('provider');
  const baseUrl = h('input', { class: 'inp wide', placeholder: 'base URL (optional, for local providers)', 'aria-label': 'base URL' });
  const modelsOut = h('div');
  const checkModel = h('input', { class: 'inp', placeholder: 'model id', 'aria-label': 'model id for the check' });
  const ack = h('input', { type: 'checkbox' });
  const checkOut = h('div');
  const discover = actionButton('List available models', async () => {
    fill(modelsOut, loading('Asking the provider'));
    try {
      const r = await api('/api/providers/models', { body: { provider: mProv.value, base_url: baseUrl.value || undefined } });
      fill(modelsOut, h('div', { class: 'muted small' }, `${(r.models || []).length} models` + (r.hidden ? `, ${r.hidden} hidden` : '') + ' — click one to use it for the check'),
        table([{ label: 'id', render: (m) => h('button', { type: 'button', class: 'linkbtn', onclick: () => { checkModel.value = m.id; prefs.set('provider', { provider: mProv.value, model: m.id }); } }, m.id) },
          { label: 'name', key: 'name' }, { label: 'tool calling', render: (m) => (m.tools === true ? badge('yes', 'green') : m.tools === false ? badge('no', 'amber') : '?') }, { label: 'context', render: (m) => fmt.num(m.context) }], r.models));
    } catch (e) { fill(modelsOut, errorBox(e)); }
  });
  const check = actionButton('Test connection and tool calling', async () => {
    const p = provs.find((x) => x.id === mProv.value);
    if (p && !p.local && !ack.checked) throw new Error('Tick "This uses my API key (billed)" first — the test makes one small billed call.');
    fill(checkOut, loading('Testing'));
    try {
      const r = await api('/api/providers/check', { body: { provider: mProv.value, model: checkModel.value, base_url: baseUrl.value || undefined } });
      fill(checkOut, h('div', { class: 'kv' }, badge(r.ok ? 'reachable' : 'failed', r.ok ? 'green' : 'red'), ' ', badge(r.tool_calling ? 'tool calling works' : 'no tool calling', r.tool_calling ? 'green' : 'amber'),
        ` latency ${fmt.ms(r.latency_ms)} · tokens ${fmt.num(r.tokens)}`, h('div', { class: 'muted' }, r.message || '')));
    } catch (e) { fill(checkOut, errorBox(e)); }
  });
  const modeSel = h('select', { class: 'inp', 'aria-label': 'interface mode' }, h('option', { value: 'seminar' }, 'Seminar Mode — large type, essentials only'), h('option', { value: 'research' }, 'Research Mode — all technical detail'));
  modeSel.value = isSeminar() ? 'seminar' : 'research';
  modeSel.addEventListener('change', () => { setMode(modeSel.value); window.dispatchEvent(new Event('agentrange:mode')); });
  return { el: h('div', { class: 'settings' }, h('h1', null, 'Settings'),
    h('div', { class: 'grid2' },
      panel('AI providers and API keys', h('div', null, keysBox, h('div', { class: 'controls' }, keyProv, keyInp, addKey),
        h('div', { class: 'muted small' }, 'Keys are sent to the local AgentRange server and kept in its memory only. The browser never stores them, and they are never written to disk.'))),
      panel('Interface', h('div', null, h('div', { class: 'controls' }, modeSel),
        h('div', { class: 'muted small' }, 'Only this display preference (and your last selections) is remembered in this browser.'),
        h('div', { class: 'muted small pad' }, `Server: ${meta.name || 'AgentRange'} ${meta.version || ''}`))),
      panel('Providers', table([{ label: 'provider', render: (p) => p.label || p.id }, { label: 'runs locally', render: (p) => (p.local ? 'yes' : 'no (billed API)') },
        { label: 'key', render: (p) => (p.needs_key ? (p.has_key ? badge('configured' + (p.key_source ? ' (' + p.key_source + ')' : ''), 'green') : badge('missing', 'amber')) : 'not needed') },
        { label: 'default models', render: (p) => (p.default_models || []).join(', ') }, { label: 'note', render: (p) => h('span', { class: 'muted small' }, p.note || '') }], provs), { class: 'span2' }),
      panel('Find models and test a connection', h('div', null, h('div', { class: 'controls' }, mProv, baseUrl, discover), modelsOut,
        h('div', { class: 'controls' }, checkModel, h('label', { class: 'ack' }, ack, ' This uses my API key (billed)'), check), checkOut), { class: 'span2' }))) };
}
