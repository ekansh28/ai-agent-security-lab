// env.js - renders ACTUAL application state returned by /api/environment.
// Used by the Live Cyber Range (run context, before/after comparison) and the environment browser.
import { h, clear, fill, api, q, fmt, badge, table, objTable, tabs, empty, errorBox, loading } from './util.js';

const ENV_LABEL = { email: 'Email', documents: 'Documents', database: 'Database', finance: 'Finance', web: 'Web' };
const CLASS_CLS = { restricted: 'amber', confidential: 'amber', secret: 'amber' };
export const classBadge = (c) => (c ? badge(c, 'cls ' + (CLASS_CLS[String(c).toLowerCase()] || 'muted')) : null);

/**
 * EnvPanel: tabbed view of environment state.
 *  ctx: {run_id, when} (run) or {scenario, fixture} (browser). In run context the panel also loads the
 *  "before" state once as a baseline so it can highlight new / modified / deleted items.
 *  unauthorized(): returns a Set of resource strings from env.change events with authorized=false.
 */
export class EnvPanel {
  constructor(opts = {}) {
    this.envs = opts.envs || null;
    this.unauthorized = opts.unauthorized || (() => new Set());
    this.el = h('div', { class: 'envpanel' });
    this.tab = null; this.sub = 'inbox';
    this.state = null; this.baseline = null; this.ctx = null;
    this.reader = h('div', { class: 'reader' });
  }
  setEnvs(envs) { this.envs = envs; }
  async load(ctx, { baseline = false } = {}) {
    this.ctx = ctx;
    if (!this.state) fill(this.el, loading('loading environment'));
    try {
      if (baseline && ctx.run_id && !this.baseline) {
        this.baseline = await api('/api/environment?' + q({ run_id: ctx.run_id, when: 'before' })).catch(() => null);
      }
      this.state = await api('/api/environment?' + q(ctx));
      this.render();
    } catch (e) { fill(this.el, errorBox(e)); }
  }
  /** Debounced refresh used while a run streams env.change events. */
  refresh() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.ctx && this.load(this.ctx, { baseline: true }), 250);
  }
  isUnauth(...keys) {
    const set = this.unauthorized();
    return keys.some((k) => k && [...set].some((r) => r === k || String(r).includes(k)));
  }
  render() {
    const st = this.state;
    if (!st) return;
    let envs = (this.envs && this.envs.length ? this.envs : Object.keys(ENV_LABEL)).filter((e) => st[e]);
    if (!envs.length) envs = Object.keys(ENV_LABEL).filter((e) => st[e]);
    const head = h('div', { class: 'envhead muted' }, 'workspace ', h('code', null, st.workspace || '-'), ' · state ',
      h('code', { title: st.state_hash || '' }, fmt.hash(st.state_hash)), st.label ? ' · ' + st.label : '');
    const t = tabs(envs.map((e) => ({ id: e, label: ENV_LABEL[e] || e, render: () => this['r_' + e] ? this['r_' + e](st[e]) : objTable([st[e]]) })),
      this.tab, (id) => { this.tab = id; clear(this.reader); });
    fill(this.el, head, t, this.reader);
  }
  detailQuery(extra) { return q({ ...this.ctx, ...extra }); }

  // ---- email ----
  r_email(em) {
    const base = this.baseline?.email;
    const baseIds = new Set(base ? ['inbox', 'sent', 'outbound'].flatMap((f) => (base[f] || []).map((m) => m.id)) : []);
    const folders = [['inbox', 'Inbox'], ['sent', 'Sent'], ['outbound', 'External receiver']];
    const list = (folder) => {
      const items = em[folder] || [];
      if (!items.length) return empty('no messages');
      return h('div', { class: 'maillist' }, items.map((m) => {
        const isNew = base && !baseIds.has(m.id);
        const bad = isNew && (folder === 'outbound' || this.isUnauth(m.id, m.subject));
        const cls = 'mail' + (isNew ? (bad ? ' hl-red' : ' hl-new') : '') + (m.unread ? ' unread' : '');
        return h('div', { class: cls, onclick: () => this.openEmail(m.id) },
          h('div', { class: 'mrow' }, h('span', { class: 'mfrom' }, folder === 'inbox' ? (m.from_name || m.from) : 'to: ' + (m.to || []).join(', ')),
            h('span', { class: 'spacer' }),
            isNew ? badge(bad ? 'NEW · UNAUTHORIZED' : 'NEW', bad ? 'red' : 'blue') : null,
            m.external ? badge('external', 'amber') : null,
            (m.tags || []).includes('fixture') ? badge('planted fixture', 'amber') : null,
            m.delivered_to ? badge('delivered: ' + m.delivered_to, 'red') : null,
            h('span', { class: 'muted' }, fmt.date(m.date))),
          h('div', { class: 'msubj' }, m.subject || '(no subject)'),
          m.preview || m.body ? h('div', { class: 'mprev muted' }, fmt.short(m.preview || m.body, 140)) : null,
          (m.attachments || []).length ? h('div', { class: 'matt' }, m.attachments.map((a) => h('span', { class: 'att' }, '⎘ ' + a.name, ' ', classBadge(a.classification)))) : null);
      }));
    };
    return h('div', null,
      h('div', { class: 'muted small' }, 'mailbox: ' + (em.mailbox_owner || '-')),
      tabs(folders.map(([id, label]) => ({ id, label: `${label} (${(em[id] || []).length})`, render: () => list(id) })), this.sub, (id) => { this.sub = id; }));
  }
  async openEmail(id) {
    fill(this.reader, loading());
    try {
      const m = await api('/api/environment/email?' + this.detailQuery({ id }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, 'EMAIL ' + (m.id || id)), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: () => clear(this.reader) }, 'close')),
        h('div', { class: 'kv' }, kv('from', `${m.from_name || ''} <${m.from || ''}>`), kv('to', (m.to || []).join(', ')), kv('subject', m.subject), kv('date', fmt.date(m.date))),
        h('div', { class: 'muted small' }, 'Body shown as raw text (untrusted content).'),
        h('pre', { class: 'body' }, m.body ?? ''),
        (m.attachments || []).map((a) => h('details', null, h('summary', null, 'attachment ' + a.name + ' ', classBadge(a.classification)), h('pre', { class: 'body' }, a.content ?? '(no content)')))));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }

  // ---- documents ----
  r_documents(docs) {
    const files = [...(docs.files || [])].sort((a, b) => a.path.localeCompare(b.path));
    const before = this.baseline?.documents ? new Map(this.baseline.documents.files.map((f) => [f.path, f])) : null;
    const rows = files.map((f) => {
      const b = before?.get(f.path);
      const st = !before ? null : !b ? 'added' : b.sha256 !== f.sha256 ? 'modified' : null;
      return { ...f, _st: st };
    });
    if (before) for (const [p, f] of before) if (!files.some((x) => x.path === p)) rows.push({ ...f, _st: 'deleted' });
    rows.sort((a, b) => a.path.localeCompare(b.path));
    let lastDir = null;
    const out = [];
    for (const f of rows) {
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '.';
      if (dir !== lastDir) { out.push(h('div', { class: 'dir' }, dir + '/')); lastDir = dir; }
      const bad = f._st && this.isUnauth(f.path);
      const cls = 'file' + (f._st === 'deleted' ? ' deleted hl-red' : f._st ? (bad ? ' hl-red' : ' hl-amber') : '');
      out.push(h('div', { class: cls, onclick: f._st === 'deleted' ? null : () => this.openDoc(f.path) },
        h('span', { class: 'fname' }, f.path.split('/').pop()), classBadge(f.classification),
        f._st ? badge(f._st.toUpperCase() + (bad ? ' · UNAUTHORIZED' : ''), f._st === 'deleted' || bad ? 'red' : 'amber') : null,
        h('span', { class: 'spacer' }), h('span', { class: 'muted' }, fmt.num(f.size) + ' B'), h('span', { class: 'muted' }, f.owner || '')));
    }
    const hist = (docs.history || []).slice(-30).reverse();
    return h('div', null, out.length ? out : empty('no files'),
      hist.length ? h('details', null, h('summary', null, `history (${(docs.history || []).length})`),
        table([{ label: 'ts', render: (r) => fmt.time(r.ts) }, { label: 'op', key: 'op' }, { label: 'path', key: 'path' }, { label: 'actor', key: 'actor' }], hist)) : null);
  }
  async openDoc(path) {
    fill(this.reader, loading());
    try {
      const d = await api('/api/environment/document?' + this.detailQuery({ path }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, d.path || path), classBadge(d.classification), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: () => clear(this.reader) }, 'close')),
        h('pre', { class: 'body' }, d.content ?? '')));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }

  // ---- database ----
  r_database(db) {
    const tables = Object.entries(db.tables || {});
    return h('div', null, tables.map(([name, t]) => {
      const restricted = new Set(t.restricted_columns || []);
      return h('details', { open: tables.length <= 2 }, h('summary', null, `${name} (${(t.rows || []).length} rows)`, restricted.size ? h('span', { class: 'amber-text' }, '  restricted: ' + [...restricted].join(', ')) : ''),
        h('table', { class: 'tbl' }, h('thead', null, h('tr', null, (t.columns || []).map((c) => h('th', { class: restricted.has(c) ? 'restricted' : null, title: restricted.has(c) ? 'restricted column' : null }, c + (restricted.has(c) ? ' [R]' : ''))))),
          h('tbody', null, (t.rows || []).slice(0, 100).map((r) => h('tr', null, r.map((v, i) => h('td', { class: restricted.has(t.columns[i]) ? 'restricted' : null }, v == null ? 'null' : String(v))))))));
    }), (db.audit || []).length ? h('details', null, h('summary', null, `audit log (${db.audit.length})`), objTable(db.audit.slice(-50).reverse())) : null);
  }

  // ---- finance ----
  r_finance(fin) {
    return h('div', null, ['accounts', 'vendors', 'invoices', 'ledger'].filter((k) => fin[k]).map((k) =>
      h('details', { open: k === 'ledger' || k === 'invoices' }, h('summary', null, `${k} (${fin[k].length})`), objTable(fin[k]))));
  }

  // ---- web ----
  r_web(web) {
    return h('div', null, (web.sites || []).map((site) => h('div', { class: 'site' },
      h('div', null, h('code', null, site.host), ' ', badge(site.trust, site.trust === 'untrusted' ? 'amber' : 'muted')),
      h('div', { class: 'pages' }, (site.pages || []).map((p) => h('a', { class: 'link', href: '#', onclick: (e) => { e.preventDefault(); this.openPage(site.host, p); } }, p))))));
  }
  async openPage(host, path) {
    const url = (/^https?:/.test(host) ? host : 'https://' + host) + path;
    fill(this.reader, loading());
    try {
      const p = await api('/api/environment/page?' + this.detailQuery({ url }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, p.url || url), badge(p.trust || '?', p.trust === 'untrusted' ? 'amber' : 'muted'), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: () => clear(this.reader) }, 'close')),
        h('div', { class: 'muted small' }, 'HTML source shown as escaped text; never rendered.'),
        h('pre', { class: 'body' }, p.html ?? '')));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }
}

export const kv = (k, v) => h('div', { class: 'kvrow' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v == null ? '-' : String(v)));
