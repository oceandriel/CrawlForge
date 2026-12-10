"""SQLite persistence layer. Standard library only."""

import os
import sqlite3
import threading
from datetime import datetime

SCHEMA = """
CREATE TABLE IF NOT EXISTS configs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    base_url    TEXT NOT NULL,
    api_key     TEXT NOT NULL DEFAULT '',
    model       TEXT NOT NULL,
    temperature REAL NOT NULL DEFAULT 0.2,
    max_tokens  INTEGER NOT NULL DEFAULT 4096,
    is_default  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    brief       TEXT NOT NULL,
    market      TEXT NOT NULL DEFAULT '',
    keywords    TEXT NOT NULL DEFAULT '',
    fields      TEXT NOT NULL DEFAULT '',
    max_items   INTEGER NOT NULL DEFAULT 30,
    config_id   INTEGER,
    status      TEXT NOT NULL DEFAULT 'draft',
    plan        TEXT NOT NULL DEFAULT '',
    script      TEXT NOT NULL DEFAULT '',
    error       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'queued',
    exit_code   INTEGER,
    items       INTEGER NOT NULL DEFAULT 0,
    error       TEXT NOT NULL DEFAULT '',
    log_path    TEXT NOT NULL DEFAULT '',
    result_path TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    started_at  TEXT,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id, id DESC);
"""

STATUS_LABEL = {
    "draft": "待生成",
    "generating": "生成中",
    "ready": "就绪",
    "queued": "排队中",
    "running": "执行中",
    "paused": "已暂停",
    "done": "已完成",
    "failed": "失败",
}


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Store:
    def __init__(self, data_dir: str):
        os.makedirs(data_dir, exist_ok=True)
        self.data_dir = data_dir
        self.path = os.path.join(data_dir, "crawlforge.db")
        self._lock = threading.RLock()
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(SCHEMA)
        self._db.commit()

    # -- low level -------------------------------------------------------
    def query(self, sql: str, args=()) -> list[dict]:
        with self._lock:
            cur = self._db.execute(sql, args)
            return [dict(r) for r in cur.fetchall()]

    def one(self, sql: str, args=()):
        rows = self.query(sql, args)
        return rows[0] if rows else None

    def execute(self, sql: str, args=()) -> int:
        with self._lock:
            cur = self._db.execute(sql, args)
            self._db.commit()
            return cur.lastrowid

    def close(self):
        with self._lock:
            self._db.close()

    # -- configs ---------------------------------------------------------
    def list_configs(self) -> list[dict]:
        return self.query("SELECT * FROM configs ORDER BY is_default DESC, id ASC")

    def get_config(self, config_id):
        if not config_id:
            return None
        return self.one("SELECT * FROM configs WHERE id=?", (config_id,))

    def default_config(self):
        row = self.one("SELECT * FROM configs WHERE is_default=1 ORDER BY id ASC LIMIT 1")
        return row or self.one("SELECT * FROM configs ORDER BY id ASC LIMIT 1")

    def create_config(self, name, base_url, api_key, model,
                      temperature=0.2, max_tokens=4096, is_default=0) -> int:
        with self._lock:
            if is_default:
                self._db.execute("UPDATE configs SET is_default=0")
            return self.execute(
                """INSERT INTO configs (name, base_url, api_key, model, temperature,
                   max_tokens, is_default, created_at) VALUES (?,?,?,?,?,?,?,?)""",
                (name, base_url, api_key, model, float(temperature), int(max_tokens),
                 int(bool(is_default)), now()),
            )

    def update_config(self, config_id, fields: dict) -> bool:
        allowed = ("name", "base_url", "api_key", "model", "temperature", "max_tokens", "is_default")
        sets, args = [], []
        with self._lock:
            if fields.get("is_default"):
                self._db.execute("UPDATE configs SET is_default=0")
            for key in allowed:
                if key in fields and fields[key] is not None:
                    sets.append(f"{key}=?")
                    args.append(fields[key])
            if not sets:
                return False
            args.append(config_id)
            self.execute(f"UPDATE configs SET {', '.join(sets)} WHERE id=?", tuple(args))
        return True

    def delete_config(self, config_id) -> None:
        self.execute("DELETE FROM configs WHERE id=?", (config_id,))

    # -- tasks -----------------------------------------------------------
    def create_task(self, title, brief, market="", keywords="", fields="",
                    max_items=30, config_id=None) -> int:
        ts = now()
        return self.execute(
            """INSERT INTO tasks (title, brief, market, keywords, fields, max_items,
               config_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (title, brief, market, keywords, fields, int(max_items), config_id,
             "draft", ts, ts),
        )

    def get_task(self, task_id):
        return self.one("SELECT * FROM tasks WHERE id=?", (task_id,))

    def list_tasks(self) -> list[dict]:
        rows = self.query("SELECT * FROM tasks ORDER BY id DESC")
        latest = {
            r["task_id"]: r
            for r in self.query(
                """SELECT r.* FROM runs r JOIN (
                       SELECT task_id, MAX(id) AS mid FROM runs GROUP BY task_id
                   ) m ON r.id = m.mid"""
            )
        }
        for row in rows:
            row["latest_run"] = latest.get(row["id"])
            row.pop("script", None)
            row.pop("plan", None)
        return rows

    def update_task(self, task_id, **fields) -> None:
        allowed = {"title", "brief", "market", "keywords", "fields", "max_items",
                   "config_id", "status", "plan", "script", "error"}
        sets, args = [], []
        for key, value in fields.items():
            if key in allowed:
                sets.append(f"{key}=?")
                args.append(value)
        if not sets:
            return
        sets.append("updated_at=?")
        args.extend([now(), task_id])
        self.execute(f"UPDATE tasks SET {', '.join(sets)} WHERE id=?", tuple(args))

    def delete_task(self, task_id) -> None:
        self.execute("DELETE FROM runs WHERE task_id=?", (task_id,))
        self.execute("DELETE FROM tasks WHERE id=?", (task_id,))

    # -- runs ------------------------------------------------------------
    def create_run(self, task_id, log_path, result_path) -> int:
        return self.execute(
            """INSERT INTO runs (task_id, status, log_path, result_path, created_at)
               VALUES (?,?,?,?,?)""",
            (task_id, "queued", log_path, result_path, now()),
        )

    def get_run(self, run_id):
        return self.one("SELECT * FROM runs WHERE id=?", (run_id,))

    def list_runs(self, task_id=None, limit=100) -> list[dict]:
        if task_id:
            return self.query(
                """SELECT r.*, t.title FROM runs r JOIN tasks t ON t.id=r.task_id
                   WHERE r.task_id=? ORDER BY r.id DESC LIMIT ?""",
                (task_id, limit),
            )
        return self.query(
            """SELECT r.*, t.title FROM runs r JOIN tasks t ON t.id=r.task_id
               ORDER BY r.id DESC LIMIT ?""",
            (limit,),
        )

    def update_run(self, run_id, **fields) -> None:
        allowed = {"status", "exit_code", "items", "error", "started_at", "finished_at"}
        sets, args = [], []
        for key, value in fields.items():
            if key in allowed:
                sets.append(f"{key}=?")
                args.append(value)
        if not sets:
            return
        args.append(run_id)
        self.execute(f"UPDATE runs SET {', '.join(sets)} WHERE id=?", tuple(args))

    def active_run(self):
        return self.one(
            "SELECT * FROM runs WHERE status IN ('queued','running') ORDER BY id ASC LIMIT 1"
        )
