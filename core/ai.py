"""LLM client + crawler script generation. Standard library only."""

import ast
import json
import re
import sys
import urllib.error
import urllib.request


class AIError(Exception):
    pass


SYSTEM_PROMPT = """你是一名资深 Python 爬虫工程师。根据用户的数据采集需求，先规划，再生成一个可直接运行的 Python 采集脚本。

硬性约束：
1. 仅使用 Python 3.10+ 标准库（urllib.request、json、re、html.parser、time、random、datetime、concurrent.futures 等）。禁止 requests、bs4、lxml、selenium、pandas 等任何第三方库。
2. 禁止使用 subprocess、ctypes、os.system、eval、exec、__import__。
3. 每次网络请求必须带 User-Agent 与 timeout；捕获异常，单条失败不得中断整体流程。
4. 每采集到一条记录，必须输出一行：
   print("CRAWL_RESULT " + json.dumps(record, ensure_ascii=False))
   record 必须是一行 JSON，必须包含 source_url（来源链接）与 collected_at（ISO 时间）字段，以及用户要求的字段（缺失填 null）。
5. 通过环境变量 MAX_ITEMS 控制最多采集条数（默认 30），必须严格遵守上限，不得无限循环。
6. 进度信息用 print 输出中文，简洁可读；禁止 input()。
7. 脚本必须能独立运行并自动结束。
8. 只采集公开页面，遵守 robots 精神，不登录、不绕过验证码、不抓取个人隐私数据。

输出格式：先用 100 字以内的中文给出「采集思路」（入口、检索方式、字段抽取策略），然后输出一个 ```python 代码块，代码块内是完整脚本（含 main 入口），不得省略、不得用注释占位。"""

REPAIR_PROMPT = """上面的脚本未通过自动校验：{problem}

请修正并输出完整脚本。要求：
- 仅输出一个 ```python 代码块，不要任何解释；
- 必须保留每一行 "CRAWL_RESULT " 开头的 JSON 输出；
- 仅使用标准库，不使用 subprocess / ctypes / os.system / eval / exec。"""

DENY_MODULES = {"subprocess", "ctypes", "multiprocessing", "pty"}
DENY_CALLS = {"eval", "exec", "__import__"}


def normalize_endpoint(base_url: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    if not base:
        raise AIError("API 地址为空")
    if base.endswith("/chat/completions"):
        return base
    return base + "/chat/completions"


def _extract_content(payload: dict) -> str:
    choices = payload.get("choices") or []
    if not choices:
        raise AIError("模型返回内容为空")
    choice = choices[0]
    message = choice.get("message") or {}
    content = message.get("content")
    if isinstance(content, list):  # 兼容分段内容格式
        content = "".join(
            part.get("text", "") for part in content if isinstance(part, dict)
        )
    if not content:
        content = choice.get("text") or ""
    if not isinstance(content, str) or not content.strip():
        raise AIError("模型返回内容为空")
    return content


def chat(config: dict, messages: list, timeout: int = 180) -> str:
    url = normalize_endpoint(config.get("base_url", ""))
    body = {
        "model": config.get("model", ""),
        "messages": messages,
        "temperature": float(config.get("temperature") or 0.2),
        "max_tokens": int(config.get("max_tokens") or 4096),
        "stream": False,
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + (config.get("api_key") or ""),
            "User-Agent": "CrawlForge/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:500]
        raise AIError(f"模型接口返回 HTTP {exc.code}：{detail}") from exc
    except urllib.error.URLError as exc:
        raise AIError(f"无法连接模型接口：{exc.reason}") from exc
    except TimeoutError as exc:
        raise AIError("模型接口请求超时") from exc
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise AIError(f"模型返回不是合法 JSON：{raw[:200]}") from exc
    return _extract_content(payload)


def _strip_fences(text: str) -> tuple[str, str]:
    """Return (plan, code)."""
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.S)
    if not blocks:
        return text.strip(), ""
    code = max(blocks, key=len).strip()
    plan = text.split("```", 1)[0].strip()
    return plan, code


def validate_script(script: str) -> str | None:
    """Return a problem description, or None when the script is acceptable."""
    if not script.strip():
        return "没有找到 Python 代码块"
    if "CRAWL_RESULT" not in script:
        return '缺少 print("CRAWL_RESULT " + json.dumps(...)) 形式的结果输出'
    try:
        tree = ast.parse(script)
    except SyntaxError as exc:
        return f"语法错误：第 {exc.lineno} 行 {exc.msg}"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in DENY_MODULES:
                    return f"禁止导入模块 {root}"
                if root not in sys.stdlib_module_names:
                    return f"禁止使用第三方库 {root}"
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root in DENY_MODULES:
                return f"禁止导入模块 {root}"
            if root and root not in sys.stdlib_module_names:
                return f"禁止使用第三方库 {root}"
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in DENY_CALLS:
                return f"禁止调用 {node.func.id}()"
        elif isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
            if node.value.id == "os" and node.attr in {"system", "popen", "execv"}:
                return f"禁止调用 os.{node.attr}()"
    return None


def build_messages(task: dict) -> list:
    brief = (task.get("brief") or "").strip()
    details = [
        f"采集需求：{brief}",
        f"目标市场：{task.get('market') or '不限'}",
        f"产品/业务关键词：{task.get('keywords') or '未提供'}",
        f"需要采集的字段：{task.get('fields') or '由你根据需求合理设计'}",
        f"单次采集上限：{int(task.get('max_items') or 30)} 条",
    ]
    user = "\n".join(details)
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user},
    ]


def generate_script(config: dict, task: dict) -> dict:
    messages = build_messages(task)
    content = chat(config, messages)
    plan, script = _strip_fences(content)
    problem = validate_script(script)
    attempts = 0
    while problem and attempts < 2:
        attempts += 1
        retry_messages = messages + [
            {"role": "assistant", "content": content},
            {"role": "user", "content": REPAIR_PROMPT.format(problem=problem)},
        ]
        content = chat(config, retry_messages)
        new_plan, script = _strip_fences(content)
        plan = new_plan or plan
        problem = validate_script(script)
    if problem:
        raise AIError(f"生成的脚本未通过校验：{problem}")
    return {"plan": plan, "script": script}
