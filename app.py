#!/usr/bin/env python3
"""CrawlForge — AI driven, configurable crawler platform. Standard library only."""

import csv
import io
import json
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from core import ai
from core.runner import Runner
from core.store import Store

VERSION = "1.0.0"
DATA_DIR = os.environ.get("CRAWLFORGE_DATA", os.path.join(ROOT, "data"))
WEB_DIR = os.path.join(ROOT, "web")
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}

store = Store(DATA_DIR)
runner = Runner(
    store,
    DATA_DIR,
    timeout=int(os.environ.get("CRAWLFORGE_RUN_TIMEOUT", "600")),
    max_items=int(os.environ.get("CRAWLFORGE_MAX_ITEMS", "50")),
)


def mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return "••••" + key[-4:]


def public_config(row: dict) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "base_url": row["base_url"],
        "model": row["model"],
        "temperature": row["temperature"],
        "max_tokens": row["max_tokens"],
        "is_default": bool(row["is_default"]),
        "has_key": bool(row["api_key"]),
        "api_key_masked": mask_key(row["api_key"]),
        "created_at": row["created_at"],
    }


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        """浏览器切换页面时的连接重置属于正常现象，无需打印堆栈。"""
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    server_version = "CrawlForge/" + VERSION
    protocol_version = "HTTP/1.1"

    # -- helpers ---------------------------------------------------------
    def send_json(self, payload, status: int = 200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message: str, status: int = 400):
        self.send_json({"error": message}, status)

    def read_json(self) -> dict:
        raw = getattr(self, "_raw_body", b"")
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ValueError(f"请求体不是合法 JSON：{exc}") from exc

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # -- routing ---------------------------------------------------------
    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method: str):
        split = urlsplit(self.path)
        path = split.path
        self._raw_body = b""
        if method in ("POST", "PUT", "PATCH"):
            length = int(self.headers.get("Content-Length") or 0)
            if length > 0:
                self._raw_body = self.rfile.read(length)
        try:
            if path.startswith("/api/"):
                self.handle_api(method, path, parse_qs(split.query))
            elif method == "GET":
                self.serve_static(path)
            else:
                self.send_error_json("不支持的请求", 405)
        except ValueError as exc:
            self.send_error_json(str(exc), 400)
        except ai.AIError as exc:
            self.send_error_json(str(exc), 502)
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self.send_error_json(f"服务器异常：{exc}", 500)

    # -- api -------------------------------------------------------------
    def handle_api(self, method: str, path: str, query: dict):
        if path == "/api/health" and method == "GET":
            return self.send_json({
                "ok": True,
                "version": VERSION,
                "busy": runner.busy(),
                "queue": runner.queue_size(),
                "data_dir": DATA_DIR,
            })

        # model configs
        if path == "/api/configs" and method == "GET":
            return self.send_json({
                "items": [public_config(c) for c in store.list_configs()]
            })
        if path == "/api/configs" and method == "POST":
            return self.create_config()
        m = re.fullmatch(r"/api/configs/(\d+)", path)
        if m:
            cid = int(m.group(1))
            if method in ("PUT", "PATCH"):
                return self.update_config(cid)
            if method == "DELETE":
                store.delete_config(cid)
                return self.send_json({"ok": True})
        m = re.fullmatch(r"/api/configs/(\d+)/test", path)
        if m and method == "POST":
            return self.test_config(int(m.group(1)))

        # tasks
        if path == "/api/tasks" and method == "GET":
            return self.send_json({"items": store.list_tasks()})
        if path == "/api/tasks" and method == "POST":
            return self.create_task()
        m = re.fullmatch(r"/api/tasks/(\d+)", path)
        if m:
            tid = int(m.group(1))
            if method == "GET":
                task = store.get_task(tid)
                if not task:
                    return self.send_error_json("任务不存在", 404)
                task["runs"] = store.list_runs(tid, 20)
                return self.send_json(task)
            if method in ("PATCH", "PUT"):
                return self.update_task(tid)
            if method == "DELETE":
                store.delete_task(tid)
                return self.send_json({"ok": True})
        m = re.fullmatch(r"/api/tasks/(\d+)/generate", path)
        if m and method == "POST":
            return self.generate(int(m.group(1)))
        m = re.fullmatch(r"/api/tasks/(\d+)/run", path)
        if m and method == "POST":
            return self.run_task(int(m.group(1)))

        # runs
        if path == "/api/runs" and method == "GET":
            tid = query.get("task_id", [None])[0]
            runs = store.list_runs(int(tid) if tid else None)
            return self.send_json({"items": runs})
        m = re.fullmatch(r"/api/runs/(\d+)", path)
        if m and method == "GET":
            run = store.get_run(int(m.group(1)))
            if not run:
                return self.send_error_json("运行记录不存在", 404)
            return self.send_json(run)
        m = re.fullmatch(r"/api/runs/(\d+)/pause", path)
        if m and method == "POST":
            ok = runner.cancel(int(m.group(1)), "paused")
            if not ok:
                return self.send_error_json("该运行已结束，无法暂停", 409)
            return self.send_json({"ok": True})
        m = re.fullmatch(r"/api/runs/(\d+)/logs", path)
        if m and method == "GET":
            return self.read_logs(int(m.group(1)), query)
        m = re.fullmatch(r"/api/runs/(\d+)/results", path)
        if m and method == "GET":
            return self.read_results(int(m.group(1)), query)
        m = re.fullmatch(r"/api/runs/(\d+)/export", path)
        if m and method == "GET":
            return self.export_csv(int(m.group(1)))

        return self.send_error_json("接口不存在", 404)

    # -- config handlers -------------------------------------------------
    def create_config(self):
        body = self.read_json()
        name = (body.get("name") or "").strip()
        base_url = (body.get("base_url") or "").strip()
        model = (body.get("model") or "").strip()
        if not name or not base_url or not model:
            return self.send_error_json("名称、API 地址、模型名称均为必填")
        cid = store.create_config(
            name, base_url, (body.get("api_key") or "").strip(), model,
            body.get("temperature", 0.2), body.get("max_tokens", 4096),
            body.get("is_default", 0),
        )
        return self.send_json(public_config(store.get_config(cid)), 201)

    def update_config(self, cid: int):
        if not store.get_config(cid):
            return self.send_error_json("配置不存在", 404)
        body = self.read_json()
        if not body.get("api_key"):
            body.pop("api_key", None)  # 留空表示不修改
        if "is_default" in body:
            body["is_default"] = int(bool(body["is_default"]))
        if "temperature" in body:
            body["temperature"] = float(body["temperature"])
        if "max_tokens" in body:
            body["max_tokens"] = int(body["max_tokens"])
        store.update_config(cid, body)
        return self.send_json(public_config(store.get_config(cid)))

    def test_config(self, cid: int):
        config = store.get_config(cid)
        if not config:
            return self.send_error_json("配置不存在", 404)
        try:
            reply = ai.chat(
                config,
                [{"role": "user", "content": "只回复两个字：可用"}],
                timeout=60,
            )
        except ai.AIError as exc:
            return self.send_error_json(f"连接失败：{exc}", 502)
        return self.send_json({"ok": True, "reply": reply.strip()[:120]})

    # -- task handlers ---------------------------------------------------
    def create_task(self):
        body = self.read_json()
        brief = (body.get("brief") or "").strip()
        if not brief:
            return self.send_error_json("请描述需要采集的数据")
        title = (body.get("title") or "").strip() or brief[:22]
        fields = body.get("fields") or ""
        if isinstance(fields, list):
            fields = "、".join(str(f) for f in fields)
        config_id = body.get("config_id")
        if not config_id:
            default = store.default_config()
            config_id = default["id"] if default else None
        tid = store.create_task(
            title, brief,
            (body.get("market") or "").strip(),
            (body.get("keywords") or "").strip(),
            fields,
            max(1, min(int(body.get("max_items") or 20), 500)),
            config_id,
        )
        return self.send_json(store.get_task(tid), 201)

    def update_task(self, tid: int):
        task = store.get_task(tid)
        if not task:
            return self.send_error_json("任务不存在", 404)
        body = self.read_json()
        fields = {}
        for key in ("title", "brief", "market", "keywords", "fields", "max_items", "script"):
            if key in body and body[key] is not None:
                fields[key] = body[key]
        if "max_items" in fields:
            fields["max_items"] = max(1, min(int(fields["max_items"]), 500))
        if "script" in fields:
            problem = ai.validate_script(fields["script"])
            if problem:
                return self.send_error_json(f"脚本未通过校验：{problem}")
            fields["status"] = "ready"
            fields["error"] = ""
        store.update_task(tid, **fields)
        return self.send_json(store.get_task(tid))

    def generate(self, tid: int):
        task = store.get_task(tid)
        if not task:
            return self.send_error_json("任务不存在", 404)
        config = store.get_config(task["config_id"]) or store.default_config()
        if not config:
            return self.send_error_json("请先在「模型 API」中配置大语言模型", 409)
        store.update_task(tid, status="generating", error="")
        try:
            result = ai.generate_script(config, task)
        except Exception as exc:
            store.update_task(tid, status="failed", error=str(exc))
            raise
        store.update_task(
            tid, status="ready", plan=result["plan"],
            script=result["script"], error="",
            config_id=config["id"],
        )
        return self.send_json(store.get_task(tid))

    def run_task(self, tid: int):
        task = store.get_task(tid)
        if not task:
            return self.send_error_json("任务不存在", 404)
        if not (task.get("script") or "").strip():
            return self.send_error_json("请先生成爬虫脚本")
        active = store.active_run()
        if active and active["task_id"] == tid:
            return self.send_error_json("该任务已在执行中", 409)
        run_id = runner.enqueue(task)
        return self.send_json({"ok": True, "run_id": run_id}, 202)

    # -- run data --------------------------------------------------------
    def read_logs(self, run_id: int, query: dict):
        run = store.get_run(run_id)
        if not run:
            return self.send_error_json("运行记录不存在", 404)
        offset = max(0, int(query.get("offset", ["0"])[0] or 0))
        text = _read_text(run["log_path"])
        if offset > len(text):
            offset = 0
        return self.send_json({
            "lines": text[offset:].splitlines(),
            "offset": len(text),
            "status": run["status"],
        })

    def read_results(self, run_id: int, query: dict):
        run = store.get_run(run_id)
        if not run:
            return self.send_error_json("运行记录不存在", 404)
        offset = max(0, int(query.get("offset", ["0"])[0] or 0))
        limit = max(1, min(int(query.get("limit", ["50"])[0] or 50), 500))
        rows, total, keys = _load_results(run["result_path"])
        return self.send_json({
            "items": rows[offset:offset + limit],
            "total": total,
            "offset": offset,
            "limit": limit,
            "keys": keys,
            "status": run["status"],
        })

    def export_csv(self, run_id: int):
        run = store.get_run(run_id)
        if not run:
            return self.send_error_json("运行记录不存在", 404)
        rows, _total, keys = _load_results(run["result_path"])
        buffer = io.StringIO()
        writer = csv.DictWriter(buffer, fieldnames=keys or ["source_url"], extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({k: _cell(row.get(k)) for k in writer.fieldnames})
        body = buffer.getvalue().encode("utf-8-sig")
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header(
            "Content-Disposition",
            f'attachment; filename="crawlforge-run{run_id}.csv"',
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # -- static ----------------------------------------------------------
    def serve_static(self, path: str):
        if path in ("/", ""):
            path = "/index.html"
        target = os.path.normpath(os.path.join(WEB_DIR, path.lstrip("/")))
        if not target.startswith(WEB_DIR):
            return self.send_error_json("非法路径", 403)
        if not os.path.isfile(target):
            # 前端为单页应用，未知路径回落到首页
            target = os.path.join(WEB_DIR, "index.html")
        try:
            with open(target, "rb") as fh:
                body = fh.read()
        except OSError:
            return self.send_error_json("页面不存在", 404)
        ext = os.path.splitext(target)[1].lower()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def _read_text(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read()
    except OSError:
        return ""


def _load_results(path: str):
    rows: list[dict] = []
    keys: list[str] = []
    text = _read_text(path)
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(row, dict):
            row = {"value": row}
        rows.append(row)
        for key in row:
            if key not in keys:
                keys.append(key)
    return rows, len(rows), keys


def _cell(value):
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


def main():
    host = os.environ.get("CRAWLFORGE_HOST", "0.0.0.0")
    port = int(os.environ.get("CRAWLFORGE_PORT", "8080"))
    runner.start()
    httpd = Server((host, port), Handler)
    print(f"CrawlForge {VERSION} 已启动: http://{'localhost' if host == '0.0.0.0' else host}:{port}")
    print(f"数据目录: {DATA_DIR}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭…")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
