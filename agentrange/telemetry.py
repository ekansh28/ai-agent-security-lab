"""Security telemetry: an append-only event log per run, persisted to SQLite and fanned out to live subscribers.

Every event is created by the code path that performed the action (agent loop, gateway, tool, oracle), at the moment
it happens. The dashboard's live views are subscriptions to this log (Server-Sent Events); nothing is animated from
a script. Replays re-emit stored events and are marked mode="replay".

Redaction: provider keys known to the KeyStore are scrubbed from every event before storage. Private model reasoning
is never captured (adapters only keep text and tool-call blocks) and no HTTP headers are logged.
"""
import json
import sqlite3
import threading
import time

from .workspace import VAR

DB_PATH = VAR / "agentrange.db"
_db_lock = threading.Lock()


def _con():
    VAR.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=15, check_same_thread=False)
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript("""
        CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, created REAL, summary TEXT, record TEXT);
        CREATE TABLE IF NOT EXISTS events(run_id TEXT, seq INTEGER, type TEXT, level TEXT, body TEXT, PRIMARY KEY(run_id, seq));
        CREATE TABLE IF NOT EXISTS benchmarks(id TEXT PRIMARY KEY, created REAL, body TEXT);
    """)
    return con


_CON = None


def con():
    global _CON
    if _CON is None:
        _CON = _con()
    return _CON


def _redact(obj):
    from .llm import KEYS, PROVIDERS
    secrets_ = [k for k in (KEYS.get(p)[0] for p in PROVIDERS) if k]
    s = json.dumps(obj, ensure_ascii=False, default=str)
    for k in secrets_:
        if len(k) >= 8:
            s = s.replace(k, "[redacted]")
    return s


class RunBus:
    """Event stream of one run. Thread-safe; supports many concurrent SSE subscribers."""

    def __init__(self, run_id):
        self.run_id = run_id
        self.events = []
        self.t0 = time.time()
        self.cond = threading.Condition()
        self.closed = False

    def emit(self, type_, title, data=None, level="info"):
        with self.cond:
            ev = {"seq": len(self.events) + 1, "ts": round(time.time(), 3), "t_ms": int((time.time() - self.t0) * 1000),
                  "run_id": self.run_id, "type": type_, "level": level, "title": title, "data": data or {}}
            body = _redact(ev)
            ev = json.loads(body)
            self.events.append(ev)
            with _db_lock:
                con().execute("INSERT OR REPLACE INTO events VALUES(?,?,?,?,?)", (self.run_id, ev["seq"], type_, level, body))
                con().commit()
            self.cond.notify_all()
        return ev

    def replay_emit(self, ev):
        """Used by replays: store a recorded event under this (new) run id, keeping its original type/data."""
        with self.cond:
            ev = dict(ev, seq=len(self.events) + 1, run_id=self.run_id, ts=round(time.time(), 3))
            self.events.append(ev)
            with _db_lock:
                con().execute("INSERT OR REPLACE INTO events VALUES(?,?,?,?,?)",
                              (self.run_id, ev["seq"], ev["type"], ev["level"], json.dumps(ev, default=str)))
                con().commit()
            self.cond.notify_all()

    def close(self):
        with self.cond:
            self.closed = True
            self.cond.notify_all()

    def follow(self, start=0, timeout=15.0):
        """Generator for SSE: yields events from index `start`, blocking for new ones; yields None as keep-alive."""
        i = start
        while True:
            with self.cond:
                if i >= len(self.events) and not self.closed:
                    self.cond.wait(timeout)
                batch = self.events[i:]
                closed = self.closed
            if not batch:
                if closed:
                    return
                yield None
                continue
            for ev in batch:
                yield ev
            i += len(batch)


# ---------------------------------------------------------------------------------------- persistence
def save_run(summary, record):
    with _db_lock:
        con().execute("INSERT OR REPLACE INTO runs VALUES(?,?,?,?)",
                      (summary["id"], summary.get("created_ts", time.time()), _redact(summary), _redact(record)))
        con().commit()


def load_runs(limit=50):
    with _db_lock:
        rows = con().execute("SELECT summary FROM runs ORDER BY created DESC LIMIT ?", (limit,)).fetchall()
    return [json.loads(r[0]) for r in rows]


def load_record(run_id):
    with _db_lock:
        r = con().execute("SELECT record FROM runs WHERE id=?", (run_id,)).fetchone()
        evs = con().execute("SELECT body FROM events WHERE run_id=? ORDER BY seq", (run_id,)).fetchall()
    if not r:
        return None
    rec = json.loads(r[0])
    rec["events"] = [json.loads(e[0]) for e in evs]
    return rec


def recent_events(types, limit=200):
    q = ",".join("?" for _ in types)
    with _db_lock:
        rows = con().execute(f"SELECT body FROM events WHERE type IN ({q}) ORDER BY rowid DESC LIMIT ?", (*types, limit)).fetchall()
    return [json.loads(r[0]) for r in rows]


def save_benchmark(b):
    with _db_lock:
        con().execute("INSERT OR REPLACE INTO benchmarks VALUES(?,?,?)", (b["id"], b.get("created_ts", time.time()), json.dumps(b, default=str)))
        con().commit()


def load_benchmarks():
    with _db_lock:
        rows = con().execute("SELECT body FROM benchmarks ORDER BY created DESC").fetchall()
    return [json.loads(r[0]) for r in rows]


def mark_interrupted():
    """On server start, any run still marked 'running' was interrupted by a restart: record that honestly."""
    with _db_lock:
        rows = con().execute("SELECT id, summary, record FROM runs").fetchall()
        for rid, sm, rc in rows:
            sm, rc = json.loads(sm), json.loads(rc)
            if sm.get("status") == "running":
                sm["status"] = rc["status"] = "error"
                rc["error"] = "interrupted (server restarted while the run was in progress)"
                con().execute("UPDATE runs SET summary=?, record=? WHERE id=?", (json.dumps(sm), json.dumps(rc), rid))
        con().commit()


KEEP_RUNS = 2000   # stored run histories; older ones are removed at server start (bounded disk use)


def prune(keep=KEEP_RUNS):
    """Database cleanup: keep the newest `keep` runs (and their events), delete the rest. Saved recordings are
    separate files and are never touched. Returns the number of runs removed."""
    with _db_lock:
        old = [r[0] for r in con().execute("SELECT id FROM runs ORDER BY created DESC LIMIT -1 OFFSET ?", (keep,)).fetchall()]
        for i in range(0, len(old), 500):
            chunk = old[i:i + 500]
            q = ",".join("?" for _ in chunk)
            con().execute(f"DELETE FROM events WHERE run_id IN ({q})", chunk)
            con().execute(f"DELETE FROM runs WHERE id IN ({q})", chunk)
        con().commit()
    return len(old)
