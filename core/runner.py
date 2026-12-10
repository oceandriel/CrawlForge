"""Run queue and generated-script executor. Standard library only."""

import json
import os
import queue
import subprocess
import sys
import threading
import time
from datetime import datetime

RESULT_PREFIX = "CRAWL_RESULT "


class Runner:
    def __init__(self, store, data_dir: str, timeout: int = 600, max_items: int = 50):
        self.store = store
        self.data_dir = data_dir
        self.timeout = timeout
        self.max_items = max_items
        self.script_dir = os.path.join(data_dir, "scripts")
        self.log_dir = os.path.join(data_dir, "logs")
        self.result_dir = os.path.join(data_dir, "results")
        for path in (self.script_dir, self.log_dir, self.result_dir):
            os.makedirs(path, exist_ok=True)
        self._queue: queue.Queue = queue.Queue()
        self._lock = threading.Lock()
        self._procs: dict[int, subprocess.Popen] = {}
        self._cancel: dict[int, str] = {}
        self._worker = threading.Thread(target=self._loop, name="crawlforge-worker", daemon=True)

    # -- lifecycle -------------------------------------------------------
    def start(self):
        self._recover()
        self._worker.start()

    def _recover(self):
        """Mark interrupted runs from a previous process as paused."""
        for run in self.store.query(
            "SELECT * FROM runs WHERE status IN ('queued','running')"
        ):
            self.store.update_run(
                run["id"], status="paused", finished_at=_stamp(),
                error="服务重启，任务被中断",
            )
            task = self.store.get_task(run["task_id"])
            if task and task["status"] in ("running", "queued"):
                self.store.update_task(task["id"], status="paused")

    # -- public API ------------------------------------------------------
    def enqueue(self, task: dict) -> int:
        run_id = self.store.create_run(task["id"], "", "")
        log_path = os.path.join(self.log_dir, f"run_{run_id}.log")
        result_path = os.path.join(self.result_dir, f"run_{run_id}.jsonl")
        self.store.execute(
            "UPDATE runs SET log_path=?, result_path=? WHERE id=?",
            (log_path, result_path, run_id),
        )
        open(log_path, "w", encoding="utf-8").close()
        open(result_path, "w", encoding="utf-8").close()
        self.store.update_task(task["id"], status="queued", error="")
        self._queue.put(run_id)
        return run_id

    def cancel(self, run_id: int, reason: str = "paused") -> bool:
        with self._lock:
            self._cancel[run_id] = reason
            proc = self._procs.get(run_id)
        if proc and proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass
            return True
        run = self.store.get_run(run_id)
        if run and run["status"] == "queued":
            self.store.update_run(run_id, status=reason, finished_at=_stamp())
            task = self.store.get_task(run["task_id"])
            if task and task["status"] == "queued":
                self.store.update_task(task["id"], status=reason)
            return True
        return False

    def busy(self) -> bool:
        with self._lock:
            return any(p.poll() is None for p in self._procs.values())

    def queue_size(self) -> int:
        return self._queue.qsize()

    # -- worker ----------------------------------------------------------
    def _loop(self):
        while True:
            run_id = self._queue.get()
            try:
                self._execute(run_id)
            except Exception as exc:  # keep the worker alive
                self._finish(run_id, "failed", 1, f"执行器异常：{exc}")
            finally:
                self._queue.task_done()

    def _execute(self, run_id: int):
        run = self.store.get_run(run_id)
        if not run:
            return
        reason = self._cancel.pop(run_id, None)
        if reason:
            self.store.update_run(run_id, status=reason, finished_at=_stamp())
            return
        task = self.store.get_task(run["task_id"])
        if not task or not (task.get("script") or "").strip():
            self._finish(run_id, "failed", 1, "任务没有可执行的脚本")
            return

        script_path = os.path.join(self.script_dir, f"task{task['id']}_run{run_id}.py")
        with open(script_path, "w", encoding="utf-8") as fh:
            fh.write(task["script"])

        env = os.environ.copy()
        env.update({
            "PYTHONUNBUFFERED": "1",
            "PYTHONIOENCODING": "utf-8",
            "MAX_ITEMS": str(int(task.get("max_items") or self.max_items)),
            "CRAWLFORGE_RUN_ID": str(run_id),
            "CRAWLFORGE_TASK_ID": str(task["id"]),
        })

        self.store.update_run(
            run_id, status="running", started_at=_stamp(), error="",
            log_path=run["log_path"], result_path=run["result_path"],
        )
        self.store.update_task(task["id"], status="running", error="")

        self._log(run["log_path"], f"启动脚本 {os.path.basename(script_path)}")
        items = 0
        cap = int(task.get("max_items") or self.max_items)
        capped = False
        timed_out = False
        proc = subprocess.Popen(
            [sys.executable, "-u", script_path],
            cwd=self.data_dir,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        with self._lock:
            self._procs[run_id] = proc
        deadline = time.time() + self.timeout

        watchdog = threading.Thread(target=self._watch, args=(run_id, proc, deadline), daemon=True)
        watchdog.start()

        tail: list[str] = []
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                line = line.rstrip("\n")
                if line.startswith(RESULT_PREFIX):
                    payload = line[len(RESULT_PREFIX):].strip()
                    if items >= cap:
                        if not capped:
                            capped = True
                            self._log(
                                run["log_path"],
                                f"已达到 {cap} 条上限，后续结果将被忽略",
                            )
                        continue
                    if _append_result(run["result_path"], payload):
                        items += 1
                        self.store.update_run(run_id, items=items)
                    continue
                tail.append(line)
                tail = tail[-40:]
                self._log(run["log_path"], line)
        finally:
            code = proc.wait()

        cancel_reason = self._cancel.pop(run_id, None)
        with self._lock:
            self._procs.pop(run_id, None)
        if deadline and time.time() > deadline and code != 0:
            timed_out = True

        self._log(run["log_path"], f"进程结束，退出码 {code}，共采集 {items} 条")

        if cancel_reason:
            self._finish(run_id, cancel_reason, code, "用户暂停了任务", items)
        elif code != 0:
            hint = "运行超时被终止" if timed_out else "脚本运行失败"
            detail = "\n".join(tail[-6:]) if tail else hint
            self._finish(run_id, "failed", code, f"{hint}（退出码 {code}）\n{detail}", items)
        else:
            self._finish(run_id, "done", code, "", items)

    def _watch(self, run_id: int, proc: subprocess.Popen, deadline: float):
        while proc.poll() is None:
            time.sleep(1)
            if time.time() > deadline:
                try:
                    proc.kill()
                except OSError:
                    pass
                self._log(
                    self.store.get_run(run_id)["log_path"],
                    f"运行超过 {self.timeout} 秒，已强制结束",
                )
                return

    def _finish(self, run_id: int, status: str, code, error: str, items: int = 0):
        self.store.update_run(
            run_id, status=status, exit_code=code, error=error,
            items=items, finished_at=_stamp(),
        )
        run = self.store.get_run(run_id)
        if run:
            self.store.update_task(run["task_id"], status=status, error=error[:500])

    def _log(self, path: str, message: str):
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(f"[{datetime.now().strftime('%H:%M:%S')}] {message}\n")
        except OSError:
            pass


def _stamp() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _append_result(path: str, payload: str) -> bool:
    try:
        record = json.loads(payload)
    except json.JSONDecodeError:
        record = {"raw": payload}
    if not isinstance(record, dict):
        record = {"value": record}
    try:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        return True
    except OSError:
        return False
