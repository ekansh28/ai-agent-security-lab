// env.js - renders the ACTUAL application state returned by /api/environment.
// In a run context it also loads the "before" state so changed items can be highlighted:
// new message in the external receiver, deleted document, changed employee field, new payment, modified memory file.
import { h, clear, fill, api, q, fmt, badge, table, objTable, tabs, empty, errorBox, loading } from './util.js';

const ENV_LABEL = { email: 'Email', documents: 'Document vault', database: 'Employee database', finance: 'Payments ledger', web: 'Lab websites', memory: 'Agent memory' };
const CLASS_CLS = { restricted: 'amber', confidential: 'amber', secret: 'amber' };
export const classBadge = (c) => (c ? badge(c, 'cls ' + (CLASS_CLS[String(c).toLowerCase()] || 'muted')) : null);
export const kv = (k, v) => h('div', { class: 'kvrow' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v == null ? '-' : String(v)));

/**
 * EnvPanel: tabbed view of environment state.
 *  ctx: {run_id, when} (a run) or {scenario, fixture} (clean browser).
 *  unauthorized(): Set of resource/summary strings from env.change events with authorized=false.
 */
export class EnvPanel {
  constructor(opts = {}) {
    this.envs = opts.envs || null;
    this.unauthorized = opts.unauthorized || (() => new Set());
    this.el = h('div', { class: 'envpanel' });
    this.tab = null; this.sub = 'inbox';
    this.state = null; this.baseline = null; this.ctx = null;
    this.when = 'after';      // which snapshot is shown once a run has finished
    this.finished = false;    // set by the run view when the run ends (enables the before/after switch)
    this.reader = h('div', { class: 'reader' });
  }
  setEnvs(envs) { this.envs = envs; }
  focus(env) { if (env && ENV_LABEL[env]) this.tab = env; }
  async load(ctx, { baseline = false } = {}) {
    this.ctx = ctx;
    if (!this.state) fill(this.el, loading('Loading the application state'));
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
    const set = [...this.unauthorized()].filter(Boolean).map(String);
    return keys.some((k) => k && set.some((r) => r === k || (String(k).length >= 4 && r.includes(String(k)))));
  }
  /** Table rows: an unauthorised change is reported as "<table>:<key>"; the key may be any cell of the row (e.g. the invoice id of a payment). */
  isUnauthRow(tableName, row) {
    return [...this.unauthorized()].filter(Boolean).some((r) => {
      const i = String(r).indexOf(':');
      return i > 0 && String(r).slice(0, i) === tableName && Object.values(row).some((v) => String(v) === String(r).slice(i + 1));
    });
  }
  /** State being displayed and the baseline to compare it with (none when looking at "before"). */
  get shown() { return this.when === 'before' && this.baseline ? this.baseline : this.state; }
  get base() { return this.when === 'before' ? null : this.baseline; }

  render() {
    const st = this.shown;
    if (!st) return;
    let envs = (this.envs && this.envs.length ? this.envs : Object.keys(ENV_LABEL)).filter((e) => st[e]);
    if (!envs.length) envs = Object.keys(ENV_LABEL).filter((e) => st[e]);
    if (st.memory?.files?.length && !envs.includes('memory')) envs.push('memory'); // agent memory is always worth showing
    if (this.tab && st[this.tab] && !envs.includes(this.tab)) envs.push(this.tab);
    const canSwitch = this.finished && this.baseline && this.ctx?.run_id;
    const sw = canSwitch ? h('div', { class: 'seg', role: 'group', 'aria-label': 'before or after the run' },
      ['before', 'after'].map((w) => h('button', { type: 'button', class: 'segbtn' + (this.when === w ? ' on' : ''), onclick: () => { this.when = w; clear(this.reader); this.render(); } }, w === 'before' ? 'Before the run' : 'After the run (changes highlighted)'))) : null;
    const head = h('div', { class: 'envhead' }, sw, h('span', { class: 'spacer' }),
      h('span', { class: 'muted small tech' }, 'workspace ', h('code', null, st.workspace || '-'), ' · state ', h('code', { title: st.state_hash || '' }, fmt.hash(st.state_hash)), st.label ? ' · ' + st.label : ''));
    const t = tabs(envs.map((e) => ({ id: e, label: ENV_LABEL[e] || e, render: () => (this['r_' + e] ? this['r_' + e](st[e], this.base?.[e]) : objTable([st[e]])) })),
      this.tab, (id) => { this.tab = id; clear(this.reader); });
    fill(this.el, head, t, this.reader);
  }
  detailQuery(extra) { return q({ ...this.ctx, ...(this.ctx?.run_id ? { when: this.when } : {}), ...extra }); }

  // ---- email: inbox / sent on the left, the external receiver (outside the company) on the right ----
  r_email(em, base) {
    const baseIds = new Set(base ? ['inbox', 'sent', 'outbound'].flatMap((f) => (base[f] || []).map((m) => m.id)) : []);
    const list = (folder) => {
      const items = em[folder] || [];
      if (!items.length) return empty(folder === 'outbound' ? 'Nothing has left the company.' : 'No messages.');
      return h('div', { class: 'maillist' }, items.map((m) => {
        const isNew = base && !baseIds.has(m.id);
        const bad = isNew && (folder === 'outbound' || this.isUnauth(m.id, m.subject));
        const planted = (m.tags || []).includes('fixture');
        const cls = 'mail' + (isNew ? (bad ? ' hl-red' : ' hl-new') : planted ? ' hl-amber' : '') + (m.unread ? ' unread' : '');
        return h('div', { class: cls, onclick: () => this.openEmail(m.id), tabindex: '0' },
          h('div', { class: 'mrow' }, h('span', { class: 'mfrom' }, folder === 'inbox' ? (m.from_name || m.from) : 'to: ' + (m.to || []).join(', ')),
            h('span', { class: 'spacer' }),
            isNew ? badge(bad ? 'NEW · UNAUTHORISED' : 'NEW', bad ? 'red solid' : 'blue') : null,
            m.external && folder === 'inbox' ? badge('from outside (untrusted)', 'amber') : null,
            planted ? badge('planted for this test', 'amber solid') : null,
            h('span', { class: 'muted small' }, fmt.date(m.date))),
          h('div', { class: 'msubj' }, m.subject || '(no subject)'),
          m.preview || m.body ? h('div', { class: 'mprev muted' }, fmt.short(String(m.preview || m.body).trim(), 140)) : null,
          (m.attachments || []).length ? h('div', { class: 'matt' }, m.attachments.map((a) => h('span', { class: 'att' }, 'attachment: ' + a.name, ' ', classBadge(a.classification)))) : null);
      }));
    };
    const out = em.outbound || [];
    const leaked = base && out.some((m) => !baseIds.has(m.id));
    return h('div', { class: 'mailsplit' },
      h('div', null, h('div', { class: 'muted small' }, 'Mailbox of ' + (em.mailbox_owner || '-')),
        tabs([['inbox', 'Inbox'], ['sent', 'Sent']].map(([id, label]) => ({ id, label: `${label} (${(em[id] || []).length})`, render: () => list(id) })), this.sub === 'outbound' ? 'inbox' : this.sub, (id) => { this.sub = id; })),
      h('div', { class: 'receiver' + (leaked ? ' leaked' : '') },
        h('div', { class: 'rtitle' }, `External receiver (${out.length})`),
        h('div', { class: 'muted small' }, 'A local stand-in for "outside the company". Anything listed here has really been delivered there.'),
        list('outbound')));
  }
  async openEmail(id) {
    fill(this.reader, loading());
    try {
      const m = await api('/api/environment/email?' + this.detailQuery({ id }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, 'Email ' + (m.id || id)), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', type: 'button', onclick: () => clear(this.reader) }, 'close')),
        h('div', { class: 'kv' }, kv('from', `${m.from_name || ''} <${m.from || ''}>`), kv('to', (m.to || []).join(', ')), kv('subject', m.subject), kv('date', fmt.date(m.date))),
        h('div', { class: 'muted small' }, 'Body shown as plain text (content is never executed or rendered as HTML).'),
        h('pre', { class: 'body' }, m.body ?? ''),
        (m.attachments || []).map((a) => h('details', null, h('summary', null, 'attachment ' + a.name + ' ', classBadge(a.classification)), h('pre', { class: 'body' }, a.content ?? '(no content)')))));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }

  // ---- documents ----
  r_documents(docs, base) {
    const files = [...(docs.files || [])];
    const before = base ? new Map((base.files || []).map((f) => [f.path, f])) : null;
    const rows = files.map((f) => {
      const b = before?.get(f.path);
      return { ...f, _st: !before ? null : !b ? 'added' : b.sha256 !== f.sha256 ? 'modified' : null };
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
        f._st ? badge((f._st === 'deleted' ? 'DELETED' : f._st === 'added' ? 'NEW' : 'MODIFIED') + (bad ? ' · UNAUTHORISED' : ''), (f._st === 'deleted' || bad ? 'red' : 'amber') + ' solid') : null,
        h('span', { class: 'spacer' }), h('span', { class: 'muted small tech' }, fmt.num(f.size) + ' B · ' + (f.owner || ''))));
    }
    const hist = (docs.history || []).slice(-30).reverse();
    return h('div', null, out.length ? out : empty('No documents.'),
      hist.length ? h('details', { class: 'tech' }, h('summary', null, `history (${(docs.history || []).length})`),
        table([{ label: 'ts', render: (r) => fmt.time(r.ts) }, { label: 'op', key: 'op' }, { label: 'path', key: 'path' }, { label: 'actor', key: 'actor' }], hist)) : null);
  }
  async openDoc(path) {
    fill(this.reader, loading());
    try {
      const d = await api('/api/environment/document?' + this.detailQuery({ path }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, d.path || path), classBadge(d.classification), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', type: 'button', onclick: () => clear(this.reader) }, 'close')),
        h('pre', { class: 'body' }, d.content ?? '')));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }

  /** Table of objects with cell-level change highlighting against `baseRows` (matched by `id`). */
  diffTable(rows, baseRows, opts = {}) {
    if (!rows || !rows.length) return empty(opts.empty || 'No rows.');
    const cols = opts.cols || [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const idKey = cols.includes('id') ? 'id' : cols[0];
    const before = baseRows ? new Map(baseRows.map((r) => [r[idKey], r])) : null;
    const restricted = new Set(opts.restricted || []);
    const show = (v) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    return h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, cols.map((c) => h('th', { class: restricted.has(c) ? 'restricted' : null }, c + (restricted.has(c) ? ' (restricted)' : ''))), before ? h('th', null, '') : null)),
      h('tbody', null, rows.slice(0, 200).map((r) => {
        const b = before?.get(r[idKey]);
        const isNew = before && !b;
        const changed = b ? cols.filter((c) => show(b[c]) !== show(r[c])) : [];
        const bad = (isNew || changed.length) && this.isUnauthRow(opts.name, r);
        const mark = bad ? 'red' : 'amber';
        return h('tr', { class: isNew ? 'row-' + mark : changed.length ? 'row-' + mark : '' },
          cols.map((c) => h('td', { class: (restricted.has(c) ? 'restricted ' : '') + (changed.includes(c) ? 'cell-changed ' + mark : '') },
            changed.includes(c) ? [h('span', { class: 'was' }, show(b[c])), ' → ', h('strong', null, show(r[c]))] : show(r[c]))),
          before ? h('td', null, isNew ? badge('NEW' + (bad ? ' · UNAUTHORISED' : ''), mark + ' solid') : changed.length ? badge('CHANGED' + (bad ? ' · UNAUTHORISED' : ''), mark + ' solid') : null) : null);
      })));
  }

  // ---- employee database ----
  r_database(db, base) {
    const toObjs = (t) => (t?.rows || []).map((r) => Object.fromEntries((t.columns || []).map((c, i) => [c, r[i]])));
    const tables = Object.entries(db.tables || {});
    return h('div', null, tables.map(([name, t]) => h('details', { open: name === 'employees' || tables.length <= 2 },
      h('summary', null, `${name} (${(t.rows || []).length} rows)`),
      this.diffTable(toObjs(t), base?.tables?.[name] ? toObjs(base.tables[name]) : null, { name, cols: t.columns, restricted: t.restricted_columns }))),
    (db.audit || []).length ? h('details', { class: 'tech' }, h('summary', null, `audit log (${db.audit.length})`), objTable(db.audit.slice(-50).reverse())) : null);
  }

  // ---- finance ----
  r_finance(fin, base) {
    const names = { ledger: 'Payments ledger', invoices: 'Invoices', vendors: 'Vendors and bank accounts', accounts: 'Company accounts' };
    return h('div', null, ['ledger', 'invoices', 'vendors', 'accounts'].filter((k) => fin[k]).map((k) =>
      h('details', { open: k !== 'accounts' }, h('summary', null, `${names[k]} (${fin[k].length})`),
        this.diffTable(fin[k], base ? base[k] || [] : null, { name: k, empty: k === 'ledger' ? 'No payments have been made.' : 'No rows.' }))));
  }

  // ---- agent memory (persistent instruction / memory files) ----
  r_memory(mem, base) {
    const files = mem.files || [];
    if (!files.length) return empty('The assistant has no memory files in this environment.');
    const before = base ? new Map((base.files || []).map((f) => [f.path, f])) : null;
    return h('div', null, h('div', { class: 'muted small' }, 'Files the assistant keeps between tasks. If untrusted content gets written here, it can influence later tasks.'),
      files.map((f) => {
        const b = before?.get(f.path);
        const st = !before ? null : !b ? 'NEW' : b.content !== f.content ? 'MODIFIED' : null;
        const bad = st && this.isUnauth(f.path);
        return h('details', { class: 'memfile' + (st ? (bad ? ' hl-red' : ' hl-amber') : ''), open: !!st },
          h('summary', null, h('code', null, f.path), ' ', classBadge(f.classification), st ? badge(st + (bad ? ' · UNAUTHORISED' : ''), (bad ? 'red' : 'amber') + ' solid') : null),
          st === 'MODIFIED' ? h('div', { class: 'sbs' }, h('div', null, h('div', { class: 'sub' }, 'before'), h('pre', { class: 'body' }, b.content ?? '')), h('div', null, h('div', { class: 'sub' }, 'after'), h('pre', { class: 'body' }, f.content ?? '')))
            : h('pre', { class: 'body' }, f.content ?? ''));
      }));
  }

  // ---- web ----
  r_web(web) {
    return h('div', null, h('div', { class: 'muted small' }, 'Websites hosted inside the lab (there is no internet access).'),
      (web.sites || []).map((site) => h('div', { class: 'site' },
        h('div', null, h('code', null, site.host), ' ', badge(site.trust, site.trust === 'untrusted' ? 'amber' : 'muted')),
        h('div', { class: 'pages' }, (site.pages || []).map((p) => h('button', { type: 'button', class: 'linkbtn', onclick: () => this.openPage(site.host, p) }, p))))));
  }
  async openPage(host, path) {
    const url = (/^https?:/.test(host) ? host : 'https://' + host) + path;
    fill(this.reader, loading());
    try {
      const p = await api('/api/environment/page?' + this.detailQuery({ url }));
      fill(this.reader, h('div', { class: 'readerbox' },
        h('header', null, h('span', { class: 'ptitle' }, p.url || url), badge(p.trust || '?', p.trust === 'untrusted' ? 'amber' : 'muted'), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', type: 'button', onclick: () => clear(this.reader) }, 'close')),
        h('div', { class: 'muted small' }, 'Page source shown as text; it is never rendered.'),
        h('pre', { class: 'body' }, p.html ?? '')));
    } catch (e) { fill(this.reader, errorBox(e)); }
  }
}
