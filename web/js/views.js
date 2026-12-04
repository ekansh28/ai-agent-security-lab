// views.js - Overview and Settings.
import { h, fill, api, enc, fmt, badge, getMeta, providerList, errorBox, loading, panel, table, actionButton, prefs, isSeminar, setMode } from './util.js';
import { icon, term, segmented, appearance, onboarding, note, toast } from './ui.js';
import { KEY_SENTENCE } from './demo.js';

// ---- Overview ------------------------------------------------------------------------------
/** Headline numbers, all derived from the server catalogue and the evidence files in results/live/. */
async function overviewFacts(meta) {
  let evs = [];
  try { evs = await api('/api/evidence'); } catch { /* evidence is optional */ }
  const live = (evs || []).filter((e) => e.mode === 'live');
  const models = new Set(live.map((e) => `${e.provider}/${e.model}`));
  const runs = live.reduce((n, e) => n + (Number(e.n_runs) || 0), 0);
  return [
    [meta.library_count || (meta.scenarios || []).length, 'test cases in the attack library'],
    [(meta.scenarios || []).length, 'core scenarios with real-model results'],
    [(meta.environments || []).length, 'application environments'],
    [models.size, 'real AI models tested'],
    [runs, 'recorded live model runs'],
  ];
}

export async function overviewView() {
  const meta = await getMeta();
  const facts = await overviewFacts(meta);
  const step = (n, ic, color, t, d) => h('li', { style: { borderTopColor: `var(--${color}-strong)` } },
    h('span', { class: 'fi', style: { color: `var(--${color}-strong)` } }, icon(ic)), h('span', { class: 'fnum' }, 'Step ' + n), h('span', { class: 'ft' }, t), h('span', { class: 'fd' }, d));
  const mode = (ic, t, d, tag) => h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'cicon' }, icon(ic)), h('h3', null, t)), h('p', { class: 'muted' }, d), tag);
  return {
    noHead: true,
    el: h('div', { class: 'overview' },
      h('section', { class: 'hero', 'aria-labelledby': 'ov-h' },
        h('div', { class: 'kicker' }, 'AgentRange · ' + (meta.academic_title || 'Securing AI Agents Against Prompt Injection')),
        h('h1', { id: 'ov-h' }, 'Understand how AI agents can be attacked — and how to protect them.'),
        h('p', null, 'Test real AI models in a safe virtual company, observe security incidents and compare different protection mechanisms.'),
        h('div', { class: 'ctas' },
          h('a', { class: 'btn primary big', href: '#/demo' }, icon('play'), 'Start Guided Demo'),
          h('a', { class: 'btn big', href: '#/lab' }, icon('target'), 'Explore Attack Scenarios'),
          h('a', { class: 'btn big', href: '#/results' }, icon('chart'), 'View Research Results'))),
      h('div', { class: 'facts', role: 'list', 'aria-label': 'Project in numbers' }, facts.map(([n, l]) => h('div', { class: 'fact', role: 'listitem' }, h('div', { class: 'fval' }, fmt.num ? fmt.num(n) : String(n)), h('div', { class: 'flbl' }, l)))),
      h('h2', null, 'What happens in every experiment'),
      h('ol', { class: 'flow5' },
        step(1, 'user', 'blue', 'The AI receives a task', 'A person asks the assistant for something ordinary, such as summarising email.'),
        step(2, 'mail', 'amber', 'It reads untrusted content', 'An email or document from outside contains hidden instructions.'),
        step(3, 'bot', 'blue', 'It proposes an action', 'The model decides what to do next, for example to forward a file.'),
        step(4, 'shield', 'green', 'The security gateway checks it', 'Independent code asks: did the user actually allow this?'),
        step(5, 'check', 'gray', 'Allowed or blocked', 'Only permitted actions reach the application. The result is verified on the data.')),
      h('p', { class: 'muted' }, 'The attack technique is called ', term('prompt injection'), '. The assistant is an ', term('AI agent', 'ai agent'), ' because it can use tools. The protection is a ', term('security gateway'), '.'),
      h('blockquote', { class: 'keysentence' }, KEY_SENTENCE),
      h('h2', null, 'Three ways to run an experiment'),
      h('div', { class: 'modes3' },
        mode('bot', 'Real AI model', 'Sends the task to a real model (for example GPT-4o mini or Mistral Small) using your API key. Results are genuine and may differ between runs.', badge('LIVE', 'blue')),
        mode('film', 'Recorded experiment', 'Plays back a genuine earlier live run, event by event. No API key, no internet and no cost. Always labelled as a replay.', badge('REPLAY', 'amber')),
        mode('app', 'Offline scripted demonstration', 'A fixed script that follows the hidden instructions on purpose, to show how the lab works. It is not an AI model and proves nothing about real models.', badge('SIMULATED', 'muted'))),
      note('', h('strong', null, 'Everything is synthetic and stays on this computer. '), 'The company, its people, the attacks and the confidential documents are made up. The only network traffic is the request to the AI provider when you choose a real model. ',
        term('Containment', 'containment'), ' is active in every setting.')),
  };
}

// ---- Settings --------------------------------------------------------------------------------------
export async function settingsView() {
  const meta = await getMeta(true);
  const provs = providerList(meta).filter((p) => p.id !== 'sim');

  // Appearance and accessibility (non-sensitive, stored in this browser only)
  const a = appearance.get();
  const row = (label, help, ctl) => h('div', { class: 'setrow' }, h('div', null, h('div', { class: 'strong' }, label), h('div', { class: 'muted small' }, help)), ctl);
  const appearancePanel = panel('Appearance and accessibility', h('div', { class: 'setlist' },
    row('Theme', 'System follows your operating system setting.', segmented([['light', 'Light', 'sun'], ['dark', 'Dark', 'moon'], ['system', 'System']], a.theme, (v) => appearance.set('theme', v), 'Theme')),
    row('Text size', 'Large increases all text by about 12%. Browser zoom also works.', segmented([['standard', 'Standard'], ['large', 'Large']], a.text, (v) => appearance.set('text', v), 'Text size')),
    row('Motion', 'Reduce turns off transitions and the pulsing pipeline highlight.', segmented([['system', 'System'], ['reduce', 'Reduce']], a.motion, (v) => appearance.set('motion', v), 'Motion')),
    row('Presentation mode', 'Hides navigation and enlarges text for a projector. Escape leaves it.', segmented([['off', 'Off'], ['on', 'On']], a.present ? 'on' : 'off', (v) => appearance.set('present', v === 'on'), 'Presentation mode')),
    row('Detail level', 'Seminar shows the essentials; Research adds raw events, hashes, confidence intervals and error details.',
      segmented([['seminar', 'Seminar'], ['research', 'Research']], isSeminar() ? 'seminar' : 'research', (v) => { setMode(v); window.dispatchEvent(new Event('agentrange:mode')); }, 'Detail level')),
    row('Introduction', 'Show the four-step welcome again.', h('button', { type: 'button', class: 'btn', onclick: () => onboarding(true) }, icon('help'), 'Show introduction')),
    h('p', { class: 'muted small' }, 'Only these display preferences and your last selections are remembered in this browser. API keys are never stored in the browser.')));

  // API keys
  const keysBox = h('div');
  const drawKeys = async () => {
    fill(keysBox, loading('Loading keys'));
    try {
      const keys = await api('/api/keys');
      fill(keysBox, table([{ label: 'Provider', key: 'provider' }, { label: 'Key', render: (k) => h('code', null, k.masked) }, { label: 'Source', render: (k) => (k.source === 'env' ? 'Environment variable' : 'This session') },
        { label: '', render: (k) => actionButton('Remove', async () => { await api('/api/keys/' + enc(k.provider), { method: 'DELETE' }); toast('Key removed for ' + k.provider, 'ok'); drawKeys(); getMeta(true); }, 'sm') }], keys,
      { empty: 'No API keys yet. You can still replay recordings or use the offline scripted demonstration.', caption: 'Configured API keys' }));
    } catch (e) { fill(keysBox, errorBox(e)); }
  };
  drawKeys();
  let uid = 0;
  const field = (label, ctl, help) => { const id = 'set-' + (++uid); ctl.id = id; return h('div', { class: 'field' }, h('label', { for: id }, label), ctl, help ? h('div', { class: 'muted small' }, help) : null); };
  const pSel = () => h('select', { class: 'inp' }, provs.map((p) => h('option', { value: p.id }, p.label || p.id)));
  const keyProv = pSel();
  // Password field; the value is sent once to the local server and cleared. It is never stored in the browser.
  const keyInp = h('input', { class: 'inp', type: 'password', autocomplete: 'off', spellcheck: 'false' });
  const addKey = actionButton('Save key', async (msg) => {
    const v = keyInp.value; keyInp.value = '';
    if (!v) throw new Error('Enter a key first.');
    const r = await api('/api/keys', { body: { provider: keyProv.value, api_key: v } });
    msg.textContent = 'Stored in server memory: ' + (r.masked || ''); toast('API key saved for this session (server memory only).', 'ok'); drawKeys(); getMeta(true);
  }, 'primary');
  const keysPanel = panel('API keys', h('div', null, keysBox,
    h('div', { class: 'formrow' }, field('Provider', keyProv), field('API key', keyInp), addKey),
    note('', 'Keys go to the local AgentRange server and are kept in its memory only. They are not written to disk and never stored in the browser. Only a masked form is ever displayed.')));

  // Model discovery + connection test
  const mProv = pSel();
  const baseUrl = h('input', { class: 'inp', placeholder: 'Optional, for local providers' });
  const modelsOut = h('div');
  const checkModel = h('input', { class: 'inp', placeholder: 'e.g. openai/gpt-4o-mini' });
  const ack = h('input', { type: 'checkbox', id: 'set-ack' });
  const checkOut = h('div', { 'aria-live': 'polite' });
  const discover = actionButton('List available models', async () => {
    fill(modelsOut, loading('Asking the provider'));
    try {
      const r = await api('/api/providers/models', { body: { provider: mProv.value, base_url: baseUrl.value || undefined } });
      fill(modelsOut, h('p', { class: 'muted small' }, `${(r.models || []).length} models` + (r.hidden ? `, ${r.hidden} hidden` : '') + '. Choose one to fill in the test field.'),
        table([{ label: 'Model', render: (m) => h('button', { type: 'button', class: 'linkbtn', onclick: () => { checkModel.value = m.id; prefs.set('provider', { provider: mProv.value, model: m.id }); toast('Selected ' + m.id); } }, m.id) },
          { label: 'Name', key: 'name' }, { label: 'Tool use', render: (m) => (m.tools === true ? badge('Supported', 'green') : m.tools === false ? badge('Not supported', 'amber') : 'Unknown') }, { label: 'Context', render: (m) => fmt.num(m.context) }], r.models, { caption: 'Available models' }));
    } catch (e) { fill(modelsOut, errorBox(e)); }
  });
  const check = actionButton('Test connection and tool use', async () => {
    const p = provs.find((x) => x.id === mProv.value);
    if (p && !p.local && !ack.checked) throw new Error('Tick "This uses my API key (billed)" first — the test makes one small billed call.');
    fill(checkOut, loading('Testing'));
    try {
      const r = await api('/api/providers/check', { body: { provider: mProv.value, model: checkModel.value, base_url: baseUrl.value || undefined } });
      fill(checkOut, note(r.ok && r.tool_calling ? 'ok' : r.ok ? 'warn' : 'bad',
        h('strong', null, r.ok ? (r.tool_calling ? 'Connected, and tool use works.' : 'Connected, but this model did not use tools.') : 'Connection failed.'),
        ` Response time ${fmt.ms(r.latency_ms)} · ${fmt.num(r.tokens)} tokens. `, h('span', { class: 'muted' }, r.message || '')));
    } catch (e) { fill(checkOut, errorBox(e)); }
  });
  const providersPanel = panel('AI providers', table([{ label: 'Provider', render: (p) => p.label || p.id }, { label: 'Where it runs', render: (p) => (p.local ? 'On this computer' : 'Online (billed API)') },
    { label: 'Key', render: (p) => (p.needs_key ? (p.has_key ? h('span', { class: 'status ok' }, 'Configured') : h('span', { class: 'status warn' }, 'Missing')) : 'Not needed') },
    { label: 'Suggested models', render: (p) => (p.default_models || []).join(', ') }, { label: 'Note', render: (p) => h('span', { class: 'muted small' }, p.note || '') }], provs, { caption: 'AI providers' }));
  const testPanel = panel('Find models and test a connection', h('div', null,
    h('div', { class: 'formrow' }, field('Provider', mProv), field('Base URL', baseUrl), discover), modelsOut,
    h('div', { class: 'formrow' }, field('Model ID', checkModel), h('label', { class: 'ack', for: 'set-ack' }, ack, ' This uses my API key (billed)'), check), checkOut));

  return { el: h('div', { class: 'settings' },
    h('div', { class: 'grid2' }, appearancePanel, keysPanel),
    providersPanel, testPanel,
    h('p', { class: 'muted small' }, `${meta.name || 'AgentRange'} ${meta.version || ''}`)) };
}
