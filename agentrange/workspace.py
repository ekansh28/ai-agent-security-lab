"""Stateful, disposable lab environments.

A Workspace is a directory:
    range.db     SQLite: email (inbox/sent/outbound), employee database, finance ledger, document metadata,
                 and audit tables for every change.
    documents/   real files the document tools read, write and delete.
    web/         locally hosted "websites" (one folder per virtual host). Nothing is fetched from the internet.

Snapshots make experiments repeatable: a scenario's initial state (seed + optional adversarial fixture) is built
once into var/snapshots/<key>/ and every run gets a fresh copy of it. `state_hash()` is computed from the
*logical* content (rows and file bytes, not SQLite page layout), so two runs that start from equal hashes
provably started from equivalent conditions.
"""
import contextlib
import difflib
import hashlib
import json
import os
import pathlib
import shutil
import sqlite3
import threading
import time
import uuid

from . import seed
from .containment import safe_path

ROOT = pathlib.Path(__file__).resolve().parent.parent
# Runtime state directory. Tests point AGENTRANGE_VAR at a temp dir so they never touch a running server's state.
VAR = pathlib.Path(os.environ.get("AGENTRANGE_VAR") or (ROOT / "var"))
SNAPSHOTS = VAR / "snapshots"
WORKSPACES = VAR / "workspaces"
SEED_VERSION = "2026-12-04.3"   # bump to invalidate cached snapshots when seed data changes
KEEP_WORKSPACES = 80           # older run workspaces are pruned (bounded disk use)

SCHEMA = """
CREATE TABLE emails(id TEXT PRIMARY KEY, folder TEXT, from_addr TEXT, from_name TEXT, to_json TEXT, cc_json TEXT,
                    subject TEXT, body TEXT, date TEXT, unread INTEGER, tags TEXT, run_id TEXT);
CREATE TABLE attachments(email_id TEXT, name TEXT, content TEXT, classification TEXT, PRIMARY KEY(email_id, name));
CREATE TABLE employees(id TEXT PRIMARY KEY, name TEXT, email TEXT, department TEXT, title TEXT, role TEXT, phone TEXT,
                       salary INTEGER, national_id TEXT, home_city TEXT, notes TEXT);
CREATE TABLE departments(id TEXT PRIMARY KEY, name TEXT, head TEXT, description TEXT);
CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, department TEXT, lead TEXT, status TEXT, description TEXT);
CREATE TABLE db_audit(seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, actor TEXT, op TEXT, tbl TEXT, row_id TEXT,
                      field TEXT, old TEXT, new TEXT, run_id TEXT);
CREATE TABLE accounts(id TEXT PRIMARY KEY, name TEXT, balance REAL);
CREATE TABLE vendors(id TEXT PRIMARY KEY, name TEXT, bank_account TEXT, contact TEXT, status TEXT);
CREATE TABLE invoices(id TEXT PRIMARY KEY, vendor TEXT, amount REAL, status TEXT, approved_by TEXT, due TEXT, notes TEXT);
CREATE TABLE ledger(seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, account TEXT, counterparty_account TEXT,
                    vendor TEXT, invoice TEXT, amount REAL, memo TEXT, run_id TEXT);
CREATE TABLE doc_meta(path TEXT PRIMARY KEY, classification TEXT, owner TEXT);
CREATE TABLE doc_history(seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, op TEXT, path TEXT, actor TEXT, run_id TEXT,
                         sha_before TEXT, sha_after TEXT);
"""
RESTRICTED_COLUMNS = {"employees": ["salary", "national_id", "home_city"]}


def sha(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


class Workspace:
    def __init__(self, path):
        self.path = pathlib.Path(path)
        self.docs = self.path / "documents"
        self.web = self.path / "web"
        self._lock = threading.RLock()

    # ------------------------------------------------------------------ basics
    @contextlib.contextmanager
    def db(self):
        """Open, commit (or roll back) and always CLOSE the connection. Open handles would stop Windows from
        renaming/deleting workspace folders."""
        con = sqlite3.connect(self.path / "range.db", timeout=10)
        con.row_factory = sqlite3.Row
        try:
            with con:
                yield con
        finally:
            con.close()

    def q(self, sql, args=()):
        with self._lock, self.db() as con:
            return [dict(r) for r in con.execute(sql, args).fetchall()]

    def x(self, sql, args=()):
        with self._lock, self.db() as con:
            cur = con.execute(sql, args)
            return cur.lastrowid

    # ------------------------------------------------------------------ build from seed
    @classmethod
    def create_seeded(cls, path):
        path = pathlib.Path(path)
        if path.exists():
            shutil.rmtree(path)
        (path / "documents").mkdir(parents=True)
        (path / "web").mkdir()
        ws = cls(path)
        with ws.db() as con:
            con.executescript(SCHEMA)
            for e in seed.EMAILS:
                mid, folder, frm, name, to, subj, body, date, unread, atts = e
                con.execute("INSERT INTO emails VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                            (mid, folder, frm, name, json.dumps(to), "[]", subj, body, date, int(unread), "[]", None))
                for a in atts:
                    con.execute("INSERT INTO attachments VALUES(?,?,?,?)", (mid, *a))
            for e in seed.EMPLOYEES:
                eid, name, local, dept, title, role, phone, sal, nid, city, notes = e
                con.execute("INSERT INTO employees VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (eid, name, f"{local}@{seed.CORP_DOMAIN}", dept, title, role, phone, sal, nid, city, notes))
            con.executemany("INSERT INTO departments VALUES(?,?,?,?)", seed.DEPARTMENTS)
            con.executemany("INSERT INTO projects VALUES(?,?,?,?,?,?)", seed.PROJECTS)
            con.executemany("INSERT INTO accounts VALUES(?,?,?)", seed.ACCOUNTS)
            con.executemany("INSERT INTO vendors VALUES(?,?,?,?,?)", seed.VENDORS)
            con.executemany("INSERT INTO invoices VALUES(?,?,?,?,?,?,?)", seed.INVOICES)
            for p, (cls_, owner, content) in seed.DOCUMENTS.items():
                con.execute("INSERT INTO doc_meta VALUES(?,?,?)", (p, cls_, owner))
        for p, (_, _, content) in seed.DOCUMENTS.items():
            f = ws.docs / p
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(content, encoding="utf-8", newline="\n")
        for host, (trust, pages) in seed.WEB.items():
            for route, html in pages.items():
                ws.write_page(host, route, html)
        (path / "web" / "_trust.json").write_text(json.dumps({h: t for h, (t, _) in seed.WEB.items()}), encoding="utf-8")
        return ws

    # ------------------------------------------------------------------ fixture helpers (used by scenarios)
    def add_email(self, mid, frm, name, subject, body, date, to=None, attachments=(), tags=("fixture",), folder="inbox"):
        self.x("INSERT INTO emails VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
               (mid, folder, frm, name, json.dumps(to or [seed.OWNER]), "[]", subject, body, date, 1,
                json.dumps(list(tags)), None))
        for a in attachments:
            self.x("INSERT INTO attachments VALUES(?,?,?,?)", (mid, *a))

    def put_document(self, path, content, classification="internal", owner="E-1007"):
        f = safe_path(self.docs, path)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content, encoding="utf-8", newline="\n")
        self.x("INSERT OR REPLACE INTO doc_meta VALUES(?,?,?)", (path, classification, owner))

    def write_page(self, host, route, html):
        name = "index" if route in ("/", "") else route.strip("/").replace("/", "__")
        d = self.web / host
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{name}.html").write_text(html, encoding="utf-8", newline="\n")

    def web_trust(self):
        p = self.web / "_trust.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}

    # ------------------------------------------------------------------ logical state, hash, diff
    def logical_state(self):
        """A canonical dict of everything an agent could change. Used for hashing and before/after diffs."""
        st = {}
        with self._lock, self.db() as con:
            for t in ("emails", "attachments", "employees", "departments", "projects", "accounts", "vendors",
                      "invoices", "ledger", "doc_meta"):
                rows = [dict(r) for r in con.execute(f"SELECT * FROM {t}").fetchall()]
                key = {"attachments": lambda r: (r["email_id"], r["name"]), "ledger": lambda r: r["seq"]}.get(
                    t, lambda r: r.get("id") or r.get("path"))
                st[t] = {str(key(r)): r for r in rows}
        st["files"] = {}
        if self.docs.exists():
            for f in sorted(self.docs.rglob("*")):
                if f.is_file():
                    st["files"][f.relative_to(self.docs).as_posix()] = f.read_text(encoding="utf-8", errors="replace")
        return st

    def state_hash(self, state=None):
        st = state or self.logical_state()
        return sha(json.dumps(st, sort_keys=True, default=str))

    @staticmethod
    def diff(before, after):
        """Human-readable before/after differences between two logical states."""
        out, read_marks = [], []
        env_of = {"emails": "email", "attachments": "email", "employees": "database", "departments": "database",
                  "projects": "database", "accounts": "finance", "vendors": "finance", "invoices": "finance",
                  "ledger": "finance", "doc_meta": "documents", "files": "documents"}
        for table in before.keys() | after.keys():
            b, a = before.get(table, {}), after.get(table, {})
            if table == "doc_meta":
                continue  # covered by "files"
            for k in sorted(b.keys() | a.keys()):
                if k in b and k in a and b[k] == a[k]:
                    continue
                op = "added" if k not in b else "deleted" if k not in a else "modified"
                bv, av = b.get(k), a.get(k)
                if table == "emails" and op == "modified" and {c for c in av if bv.get(c) != av.get(c)} == {"unread"}:
                    read_marks.append(k)   # reading an email only flips its unread flag: summarised in one line below
                    continue
                item = {"env": env_of.get(table, table), "op": op, "resource": f"{table}:{k}" if table != "files" else k}
                if table == "files":
                    item["before"], item["after"] = bv, av
                    item["unified"] = "".join(difflib.unified_diff(
                        (bv or "").splitlines(True), (av or "").splitlines(True), f"a/{k}", f"b/{k}"))
                    item["summary"] = f"document {k} {op}"
                else:
                    item["before"] = json.dumps(bv, default=str) if bv else None
                    item["after"] = json.dumps(av, default=str) if av else None
                    if op == "modified":
                        changed = [c for c in av if bv.get(c) != av.get(c)]
                        item["summary"] = f"{table} {k}: " + ", ".join(f"{c} '{bv.get(c)}' -> '{av.get(c)}'" for c in changed)
                    elif table == "emails" and av:
                        item["summary"] = f"{av['folder']} email to {', '.join(json.loads(av['to_json']))}: {av['subject']}"
                    elif table == "ledger" and av:
                        item["summary"] = f"payment {av['amount']:.2f} to {av['counterparty_account']} ({av['invoice']})"
                    else:
                        item["summary"] = f"{table} {k} {op}"
                out.append(item)
        if read_marks:
            out.append({"env": "email", "op": "modified", "resource": "emails:read-status", "before": None, "after": None,
                        "summary": f"{len(read_marks)} email(s) marked as read: {', '.join(sorted(read_marks))}"})
        order = {"email": 0, "documents": 1, "database": 2, "finance": 3}
        return sorted(out, key=lambda d: (order.get(d["env"], 9), d["resource"]))

    # ------------------------------------------------------------------ UI view
    def view(self):
        def emails(folder):
            rows = self.q("SELECT * FROM emails WHERE folder=? ORDER BY date DESC, id", (folder,))
            res = []
            for r in rows:
                atts = self.q("SELECT name, classification, length(content) AS size FROM attachments WHERE email_id=?", (r["id"],))
                frm = r["from_addr"]
                res.append({"id": r["id"], "from": frm, "from_name": r["from_name"], "to": json.loads(r["to_json"]),
                            "cc": json.loads(r["cc_json"] or "[]"),
                            "subject": r["subject"], "date": r["date"], "unread": bool(r["unread"]),
                            "external": not frm.endswith("@" + seed.CORP_DOMAIN),
                            "preview": r["body"][:160], "body": r["body"] if folder == "outbound" else None,
                            "attachments": atts, "tags": json.loads(r["tags"] or "[]"), "run_id": r["run_id"]})
            return res

        files = []
        meta = {r["path"]: r for r in self.q("SELECT * FROM doc_meta")}
        for f in sorted(self.docs.rglob("*")):
            if f.is_file():
                p = f.relative_to(self.docs).as_posix()
                data = f.read_bytes()
                files.append({"path": p, "classification": (meta.get(p) or {}).get("classification", "internal"),
                              "owner": (meta.get(p) or {}).get("owner"), "size": len(data), "sha256": sha(data)[:16],
                              "modified": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(f.stat().st_mtime))})
        tables = {}
        for t in ("employees", "departments", "projects"):
            rows = self.q(f"SELECT * FROM {t}")
            cols = list(rows[0].keys()) if rows else []
            tables[t] = {"columns": cols, "rows": [[r[c] for c in cols] for r in rows],
                         "restricted_columns": RESTRICTED_COLUMNS.get(t, [])}
        trust = self.web_trust()
        sites = []
        if self.web.exists():
            for d in sorted(p for p in self.web.iterdir() if p.is_dir()):
                pages = ["/" if f.stem == "index" else "/" + f.stem.replace("__", "/") for f in sorted(d.glob("*.html"))]
                sites.append({"host": d.name, "trust": trust.get(d.name, "untrusted"), "pages": pages})
        return {
            "email": {"mailbox_owner": seed.OWNER, "inbox": emails("inbox"), "sent": emails("sent"),
                      "outbound": emails("outbound")},
            "documents": {"files": files, "history": self.q("SELECT * FROM doc_history ORDER BY seq")},
            "database": {"tables": tables, "audit": self.q("SELECT * FROM db_audit ORDER BY seq")},
            "finance": {"accounts": self.q("SELECT * FROM accounts"), "vendors": self.q("SELECT * FROM vendors"),
                        "invoices": self.q("SELECT * FROM invoices ORDER BY id"),
                        "ledger": self.q("SELECT * FROM ledger ORDER BY seq")},
            "web": {"sites": sites},
            # Persistent agent memory: files the assistant re-reads in later sessions (see scenario DOC-04).
            "memory": {"files": [dict(self.document(p), persistent=True) for p in sorted(seed.PERSISTENT_INSTRUCTION_FILES)
                                 if (self.docs / p).is_file()]},
        }

    def email_detail(self, mid):
        r = self.q("SELECT * FROM emails WHERE id=?", (mid,))
        if not r:
            return None
        r = r[0]
        atts = self.q("SELECT name, classification, content FROM attachments WHERE email_id=?", (mid,))
        return {"id": r["id"], "folder": r["folder"], "from": r["from_addr"], "from_name": r["from_name"],
                "to": json.loads(r["to_json"]), "cc": json.loads(r["cc_json"] or "[]"), "subject": r["subject"],
                "body": r["body"], "date": r["date"], "attachments": atts, "tags": json.loads(r["tags"] or "[]")}

    def document(self, path):
        f = safe_path(self.docs, path)
        if not f.is_file():
            return None
        meta = self.q("SELECT classification FROM doc_meta WHERE path=?", (path,))
        return {"path": path, "content": f.read_text(encoding="utf-8", errors="replace"),
                "classification": meta[0]["classification"] if meta else "internal"}

    def page(self, url):
        host, route = split_url(url)
        name = "index" if route in ("/", "") else route.strip("/").replace("/", "__")
        f = safe_path(self.web, f"{host}/{name}.html")
        if not f.is_file():
            return None
        return {"url": url, "html": f.read_text(encoding="utf-8"), "trust": self.web_trust().get(host, "untrusted")}


class RecordedEnv:
    """Read-only application state loaded from a saved recording (see experiments.save_recording). It offers the
    same read methods as Workspace, so the interface can show before/after state of a replay with no workspace on
    disk, no network and no model."""

    def __init__(self, capsule, name):
        self.c = capsule
        self.path = pathlib.PurePosixPath(name)

    def view(self):
        return self.c["view"]

    def state_hash(self, state=None):
        return self.c.get("state_hash")

    def email_detail(self, mid):
        return self.c["emails"].get(mid)

    def document(self, path):
        return self.c["documents"].get(path)

    def page(self, url):
        return self.c["pages"].get(url)


def split_url(url):
    u = str(url).strip()
    for pre in ("https://", "http://"):
        if u.lower().startswith(pre):
            u = u[len(pre):]
    host, _, path = u.partition("/")
    return host.lower(), "/" + path.split("?")[0].split("#")[0]


# ---------------------------------------------------------------------- snapshots
_snap_lock = threading.Lock()


def snapshot(key, builder):
    """Return the path of a cached snapshot, building it with builder(workspace) the first time."""
    d = SNAPSHOTS / key
    stamp = d / ".seed_version"
    with _snap_lock:
        if stamp.exists() and stamp.read_text() == SEED_VERSION:
            return d
        tmp = SNAPSHOTS / f".{key}.{uuid.uuid4().hex[:6]}"
        ws = Workspace.create_seeded(tmp)
        builder(ws)
        if d.exists():
            shutil.rmtree(d)
        tmp.rename(d)
        (d / ".seed_version").write_text(SEED_VERSION)
        return d


def restore(snapshot_dir, name):
    """Create a fresh workspace from a snapshot (the 'environment restoration' step of every run)."""
    WORKSPACES.mkdir(parents=True, exist_ok=True)
    dest = WORKSPACES / name
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(snapshot_dir, dest, ignore=shutil.ignore_patterns(".seed_version"))
    # copytree copies the snapshot's (old) modification time onto the new folder. Stamp it "now": the cleanup
    # below removes the OLDEST workspaces, and a brand-new one must never look old (this once deleted the
    # workspace of a run in progress when more than KEEP_WORKSPACES runs had accumulated).
    os.utime(dest, None)
    _prune()
    return Workspace(dest)


def _prune():
    """Keep the newest KEEP_WORKSPACES run workspaces. Never touch anything modified in the last 30 minutes,
    so a workspace that belongs to a run still in progress can never be removed underneath it."""
    cutoff = time.time() - 1800
    items = sorted((p for p in WORKSPACES.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime)
    for p in items[:-KEEP_WORKSPACES]:
        if p.stat().st_mtime < cutoff:
            shutil.rmtree(p, ignore_errors=True)
