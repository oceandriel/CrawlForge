import { api } from "../api.js";
import {
  chip,
  esc,
  fmtDuration,
  fmtTime,
  isHttpUrl,
  STATUS_LABEL,
  toast,
  truncate,
} from "../dom.js";
import type { ModelConfig, ResultPage, Run, Task } from "../types.js";

const SAMPLES = [
  "采集德国市场 25 家工业机器人经销商的官网、联系邮箱与主营产品，整理成表格。",
  "收集东南亚跨境电商平台上售价低于 50 美元的便携榨汁机，提取商品标题、价格、评分与链接。",
  "找到最近 30 天发布 AI 编程工具评测的英文科技博客，提取标题、作者、发布时间与核心观点。",
];

let pendingAutoId: number | null = null;

/** 新建任务后，标记需要自动完成「生成脚本 + 执行」。 */
export function requestAutoPipeline(id: number): void {
  pendingAutoId = id;
}

interface State {
  tasks: Task[];
  configs: ModelConfig[];
  current: Task | null;
  runs: Run[];
  run: Run | null;
  logs: string;
  logOffset: number;
  results: ResultPage | null;
  polling: number | null;
  busy: boolean;
  editingScript: boolean;
}

export function workbench(root: HTMLElement, initialId: number | null): () => void {
  const state: State = {
    tasks: [],
    configs: [],
    current: null,
    runs: [],
    run: null,
    logs: "",
    logOffset: 0,
    results: null,
    polling: null,
    busy: false,
    editingScript: false,
  };

  let loadToken = 0;
  let disposed = false;

  root.innerHTML = `
    <section class="composer">
      <div class="composer-head">
        <div>
          <div class="eyebrow"><b>01</b><span>NEW ASSIGNMENT / 新建采集任务</span></div>
          <h2>描述你想采集的数据</h2>
          <p class="composer-sub">大模型会拆解需求、生成 Python 爬虫，并自动执行与整理结果。</p>
        </div>
        <span class="hint">自然语言 · 无需写代码</span>
      </div>
      <form id="composer-form">
        <div class="composer-body">
          <textarea id="f-brief" class="demand" rows="3"
            placeholder="例如：采集德国市场 25 家工业机器人经销商的官网、联系邮箱与主营产品，整理成表格。"></textarea>
          <div class="composer-fields">
            <div class="field">
              <label>目标市场</label>
              <input id="f-market" placeholder="如：德国 / 东南亚" autocomplete="off" />
            </div>
            <div class="field">
              <label>产品关键词</label>
              <input id="f-keywords" placeholder="如：工业机器人, 经销商" autocomplete="off" />
            </div>
            <div class="field">
              <label>采集字段</label>
              <input id="f-fields" placeholder="公司名、邮箱、官网" autocomplete="off" />
            </div>
            <div class="field">
              <label>条数上限</label>
              <input id="f-max" type="number" min="1" max="500" value="20" />
            </div>
          </div>
        </div>
        <div class="composer-foot">
          <div class="hint">
            范例：
            ${SAMPLES.map(
              (sample, index) =>
                `<button type="button" class="link-btn" data-sample="${index}">${["德国经销商", "跨境选品", "行业博客"][index]}</button>`,
            ).join(" <span class='sep'>·</span> ")}
          </div>
          <div class="composer-foot-right">
            <div class="field" id="config-field">
              <label>使用模型</label>
              <select id="f-config"></select>
            </div>
            <button class="btn btn-primary" id="btn-create" type="submit">生成脚本并执行</button>
          </div>
        </div>
      </form>
    </section>

    <section class="workbench">
      <aside class="index-panel">
        <div class="index-head">
          <span>任务索引</span>
          <span id="task-count">00</span>
        </div>
        <div class="task-list" id="task-list"></div>
      </aside>
      <section class="detail" id="detail"></section>
    </section>
  `;

  const detail = root.querySelector<HTMLElement>("#detail")!;
  const taskList = root.querySelector<HTMLElement>("#task-list")!;
  const form = root.querySelector<HTMLFormElement>("#composer-form")!;
  const briefInput = root.querySelector<HTMLTextAreaElement>("#f-brief")!;
  const configSelect = root.querySelector<HTMLSelectElement>("#f-config")!;
  const createBtn = root.querySelector<HTMLButtonElement>("#btn-create")!;

  // ---------------- data loading ----------------
  async function loadAll(): Promise<void> {
    const [tasks, configs] = await Promise.all([api.listTasks(), api.listConfigs()]);
    if (disposed) return;
    state.tasks = tasks;
    state.configs = configs;
    renderIndex();
    renderConfigSelect();
  }

  async function loadTask(id: number, updateHash = false): Promise<void> {
    const token = ++loadToken;
    const task = await api.getTask(id);
    if (token !== loadToken || disposed) return;
    state.current = task;
    state.runs = task.runs || [];
    state.editingScript = false;
    const active = state.runs.find(
      (run) => run.status === "queued" || run.status === "running",
    );
    state.run = active || state.runs[0] || null;
    state.logs = "";
    state.logOffset = 0;
    state.results = null;
    const index = state.tasks.findIndex((item) => item.id === task.id);
    if (index >= 0) {
      state.tasks[index] = { ...state.tasks[index], ...task, latest_run: state.runs[0] || null };
    } else {
      state.tasks.unshift(task);
    }

    if (state.run) {
      try {
        const [logs, results] = await Promise.all([
          api.getLogs(state.run.id, 0),
          state.run.items > 0
            ? api.getResults(state.run.id, 0, 100)
            : Promise.resolve(null),
        ]);
        if (token !== loadToken || disposed) return;
        state.logs = logs.lines.length ? logs.lines.join("\n") + "\n" : "";
        state.logOffset = logs.offset;
        state.results = results;
      } catch {
        /* 日志读取失败不阻塞界面 */
      }
    }

    renderDetail();
    if (updateHash) {
      const target = `#/task/${id}`;
      if (location.hash !== target) location.hash = target;
    }
    if (state.run && (state.run.status === "queued" || state.run.status === "running")) {
      startPolling();
    } else {
      stopPolling();
    }
  }

  // ---------------- polling ----------------
  function stopPolling(): void {
    if (state.polling !== null) {
      window.clearTimeout(state.polling);
      state.polling = null;
    }
  }

  function startPolling(): void {
    stopPolling();
    const tick = async () => {
      const task = state.current;
      const run = state.run;
      if (!task || !run || disposed) return;
      try {
        const [fresh, logs] = await Promise.all([
          api.getRun(run.id),
          api.getLogs(run.id, state.logOffset),
        ]);
        if (disposed || !state.current || state.current.id !== task.id) return;
        state.logOffset = logs.offset;
        if (logs.lines.length) {
          state.logs += logs.lines.join("\n") + "\n";
          updateLogBody();
        }
        const prevItems = state.run?.items ?? 0;
        state.run = fresh;
        if (fresh.items !== prevItems) {
          await refreshResults();
        }
        const finished =
          fresh.status !== "queued" && fresh.status !== "running";
        if (finished) {
          stopPolling();
          await loadTask(task.id);
          toast(
            fresh.status === "done"
              ? `采集完成，共 ${fresh.items} 条记录`
              : `任务${STATUS_LABEL[fresh.status] ?? fresh.status}`,
            fresh.status === "failed",
          );
          return;
        }
      } catch {
        /* 网络抖动时继续轮询 */
      }
      if (!disposed) {
        state.polling = window.setTimeout(tick, 1400);
      }
    };
    state.polling = window.setTimeout(tick, 1000);
  }

  // ---------------- rendering ----------------
  function renderConfigSelect(): void {
    if (!state.configs.length) {
      configSelect.innerHTML = `<option value="">未配置模型</option>`;
      createBtn.disabled = true;
      createBtn.title = "请先在「模型 API」中配置大语言模型";
      return;
    }
    configSelect.innerHTML = state.configs
      .map(
        (config) =>
          `<option value="${config.id}"${config.is_default ? " selected" : ""}>${esc(
            config.name,
          )} · ${esc(config.model)}</option>`,
      )
      .join("");
    createBtn.disabled = false;
    createBtn.title = "";
  }

  function renderIndex(): void {
    const count = root.querySelector("#task-count");
    if (count) count.textContent = String(state.tasks.length).padStart(2, "0");
    taskList.innerHTML = state.tasks.length
      ? state.tasks
          .map((task) => {
            const status = task.status;
            return `
              <button class="task-item${state.current?.id === task.id ? " active" : ""}" data-task-id="${task.id}">
                <span class="task-no">${String(task.id).padStart(2, "0")}</span>
                <span>
                  <span class="task-name">${esc(task.title)}</span>
                  <span class="task-meta">
                    ${chip(status)}
                    <span>${task.latest_run ? `${task.latest_run.items} 条` : "未执行"}</span>
                    <span>${fmtTime(task.created_at)}</span>
                  </span>
                </span>
              </button>`;
          })
          .join("")
      : `<p class="empty-index">还没有任务。在上方写下一句需求，开始第一期采集。</p>`;
  }

  function pipeline(): string {
    const task = state.current!;
    const run = state.run;
    const items = run?.items ?? 0;
    const stepFor = (no: string, name: string, cls: string, text: string) => `
      <div class="step ${cls}">
        <div class="step-no">${no}</div>
        <div class="step-name">${name}</div>
        <div class="step-state">${text}</div>
      </div>`;

    let genCls = "";
    let genText = "待生成";
    if (task.script) {
      genCls = "done";
      genText = "已生成";
    }
    if (task.status === "generating") {
      genCls = "active";
      genText = "生成中…";
    } else if (task.status === "failed" && !task.script) {
      genText = "失败";
    }

    let runCls = "";
    let runText = "待执行";
    if (run) {
      if (run.status === "running" || run.status === "queued") {
        runCls = "active";
        runText = run.status === "queued" ? "排队中" : "执行中";
      } else if (run.status === "done") {
        runCls = "done";
        runText = "已完成";
      } else if (run.status === "paused") {
        runText = "已暂停";
      } else if (run.status === "failed") {
        runText = "失败";
      }
    }

    return `
      <div class="pipeline">
        ${stepFor("01", "需求解析", "done", "已接收")}
        ${stepFor("02", "脚本生成", genCls, genText)}
        ${stepFor("03", "采集执行", runCls, runText)}
        ${stepFor("04", "结构化数据", items > 0 ? "done" : "", items > 0 ? `${items} 条` : "等待数据")}
      </div>`;
  }

  function renderDetail(): void {
    const task = state.current;
    if (!task) {
      detail.innerHTML = `
        <div class="detail-rule"></div>
        <div class="empty-box">
          左侧还没有任务。<br />在上方描述你想采集的数据，AI 会生成脚本并执行第一期采集。
        </div>`;
      return;
    }
    const run = state.run;
    const active = run && (run.status === "queued" || run.status === "running");
    const config = state.configs.find((item) => item.id === task.config_id);
    const generating = state.busy || task.status === "generating";

    detail.innerHTML = `
      <div class="detail-rule"></div>
      <div class="detail-head">
        <div>
          <div class="detail-kicker">No. ${String(task.id).padStart(2, "0")} — 采集任务</div>
          <h1>${esc(task.title)}</h1>
          <div class="detail-meta">
            ${chip(task.status)}
            <span>市场 <b>${esc(task.market || "不限")}</b></span>
            <span class="sep">/</span>
            <span>条数上限 <b>${task.max_items}</b></span>
            <span class="sep">/</span>
            <span>模型 <b>${esc(config ? config.name : "未指定")}</b></span>
            <span class="sep">/</span>
            <span>更新于 <b>${fmtTime(task.updated_at)}</b></span>
          </div>
        </div>
        <div class="detail-actions">
          <button class="btn" id="btn-generate" ${generating ? "disabled" : ""}>
            ${task.script ? "重新生成脚本" : "生成脚本"}
          </button>
          <button class="btn btn-primary" id="btn-run" ${
            generating || active || !task.script ? "disabled" : ""
          }>${run && run.status === "paused" ? "继续执行" : "开始执行"}</button>
          ${
            active
              ? `<button class="btn" id="btn-pause">暂停</button>`
              : ""
          }
          <button class="btn btn-danger btn-sm" id="btn-delete">删除</button>
        </div>
      </div>

      <p class="brief">${esc(task.brief)}</p>
      ${task.keywords || task.fields ? `
        <div class="detail-meta" style="margin-top:-12px">
          ${task.keywords ? `<span>关键词 <b>${esc(task.keywords)}</b></span>` : ""}
          ${task.fields ? `<span>字段 <b>${esc(task.fields)}</b></span>` : ""}
        </div>` : ""}
      ${task.error && task.status !== "paused" ? `<div class="error-strip">${esc(task.error)}</div>` : ""}

      ${generating
        ? `<div class="loading-line"><span class="spinner"></span>模型正在阅读需求、编写爬虫脚本，请稍候…</div>`
        : ""}

      ${pipeline()}

      <section class="section">
        <div class="section-head">
          <h3>采集思路</h3>
          <span class="hint">AI ANALYSIS</span>
        </div>
        ${
          task.plan
            ? `<div class="plan-text">${esc(task.plan)}</div>`
            : `<p class="placeholder">生成脚本后，这里会显示模型对入口页面、检索方式与字段抽取策略的说明。</p>`
        }
      </section>

      <section class="section" id="section-script"></section>
      <section class="section" id="section-log"></section>
      <section class="section" id="section-results"></section>
    `;

    renderScript();
    renderLogSection();
    renderResults();

    detail.querySelector("#btn-generate")?.addEventListener("click", () => void generate(false));
    detail.querySelector("#btn-run")?.addEventListener("click", () => void startRun());
    detail.querySelector("#btn-pause")?.addEventListener("click", () => void pauseRun());
    detail.querySelector("#btn-delete")?.addEventListener("click", () => void removeTask());
  }

  function renderScript(): void {
    const host = detail.querySelector<HTMLElement>("#section-script");
    const task = state.current;
    if (!host || !task) return;
    if (!task.script) {
      host.innerHTML = `
        <div class="section-head"><h3>生成的爬虫脚本</h3><span class="hint">PYTHON</span></div>
        <p class="placeholder">暂无脚本。点击「生成脚本」，模型会根据需求写出一份可直接运行的采集程序。</p>`;
      return;
    }
    if (state.editingScript) {
      host.innerHTML = `
        <div class="section-head">
          <h3>生成的爬虫脚本</h3>
          <span class="hint">编辑模式</span>
        </div>
        <div class="dark-panel">
          <div class="dark-head">
            <span class="label">SCRIPT · PYTHON</span>
            <div class="tools">
              <button id="btn-script-save">保存并校验</button>
              <button id="btn-script-cancel">取消</button>
            </div>
          </div>
          <textarea class="script-editor" id="script-editor" spellcheck="false">${esc(task.script)}</textarea>
        </div>`;
      host.querySelector("#btn-script-cancel")?.addEventListener("click", () => {
        state.editingScript = false;
        renderScript();
      });
      host.querySelector("#btn-script-save")?.addEventListener("click", () => {
        const editor = host.querySelector<HTMLTextAreaElement>("#script-editor");
        void saveScript(editor ? editor.value : "");
      });
      return;
    }
    host.innerHTML = `
      <div class="section-head">
        <h3>生成的爬虫脚本</h3>
        <div class="tools">
          <button class="btn btn-sm" id="btn-script-edit">编辑</button>
          <button class="btn btn-sm" id="btn-script-copy">复制</button>
        </div>
      </div>
      <div class="dark-panel">
        <div class="dark-head">
          <span class="label">SCRIPT · PYTHON · STD LIB ONLY</span>
          <div class="tools"><button id="btn-script-edit-2">修改</button></div>
        </div>
        <pre class="dark-body">${esc(task.script)}</pre>
      </div>`;
    const edit = () => {
      state.editingScript = true;
      renderScript();
    };
    host.querySelector("#btn-script-edit")?.addEventListener("click", edit);
    host.querySelector("#btn-script-edit-2")?.addEventListener("click", edit);
    host.querySelector("#btn-script-copy")?.addEventListener("click", () => {
      void navigator.clipboard
        .writeText(task.script)
        .then(() => toast("脚本已复制到剪贴板"))
        .catch(() => toast("浏览器拒绝了剪贴板访问", true));
    });
  }

  function renderLogSection(): void {
    const host = detail.querySelector<HTMLElement>("#section-log");
    if (!host) return;
    const run = state.run;
    const active = run && (run.status === "queued" || run.status === "running");
    host.innerHTML = `
      <div class="section-head">
        <h3>执行日志</h3>
        <div class="tools">
          ${run ? `<span class="hint">RUN #${run.id} · ${fmtDuration(run.started_at, run.finished_at)}</span>` : ""}
          <span class="live-dot ${active ? "" : "off"}"></span>
        </div>
      </div>
      ${
        run
          ? `<div class="dark-panel">
               <div class="dark-head">
                 <span class="label">LIVE LOG · ${esc(STATUS_LABEL[run.status] ?? run.status)}</span>
                 <div class="tools"><button id="btn-log-refresh">刷新</button></div>
               </div>
               <pre class="dark-body log" id="log-body"></pre>
             </div>`
          : `<p class="placeholder">尚未执行。点击「开始执行」后，脚本输出会实时显示在这里。</p>`
      }`;
    updateLogBody(true);
    host.querySelector("#btn-log-refresh")?.addEventListener("click", () => {
      if (state.run) void refreshLogs();
    });
  }

  function updateLogBody(forceBottom = false): void {
    const body = detail.querySelector<HTMLElement>("#log-body");
    if (!body) return;
    const nearBottom =
      body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    body.textContent = state.logs || "等待脚本输出…";
    body.classList.toggle("empty", !state.logs);
    if (nearBottom || forceBottom) body.scrollTop = body.scrollHeight;
  }

  async function refreshLogs(): Promise<void> {
    const run = state.run;
    if (!run) return;
    try {
      const page = await api.getLogs(run.id, 0);
      state.logs = page.lines.length ? page.lines.join("\n") + "\n" : "";
      state.logOffset = page.offset;
      updateLogBody(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function refreshResults(): Promise<void> {
    const run = state.run;
    if (!run) return;
    try {
      state.results = await api.getResults(run.id, 0, 100);
    } catch {
      return;
    }
    renderResults();
  }

  function resultCell(value: unknown): string {
    if (value === null || value === undefined || value === "") {
      return `<span class="muted">—</span>`;
    }
    if (isHttpUrl(value)) {
      const url = String(value);
      return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(
        truncate(url, 56),
      )}</a>`;
    }
    if (typeof value === "object") {
      return esc(truncate(JSON.stringify(value), 150));
    }
    return esc(truncate(value, 150));
  }

  function renderResults(): void {
    const host = detail.querySelector<HTMLElement>("#section-results");
    if (!host) return;
    const run = state.run;
    const page = state.results;
    const total = page?.total ?? run?.items ?? 0;

    if (!run || total === 0) {
      host.innerHTML = `
        <div class="section-head">
          <h3>采集结果</h3>
          <span class="hint">${run ? "0 条" : "等待执行"}</span>
        </div>
        <div class="empty-box">${
          run
            ? "本期还没有采集到记录。可查看日志排查入口页面或字段选择。"
            : "执行完成后，结构化数据会以表格形式出现在这里，并支持导出 CSV。"
        }</div>`;
      return;
    }

    const trailing = ["source_url", "collected_at"];
    const keys = [
      ...(page?.keys ?? []).filter((key) => !trailing.includes(key)),
      ...trailing.filter((key) => (page?.keys ?? []).includes(key)),
    ];
    const head = `<tr><th>#</th>${keys.map((key) => `<th>${esc(key)}</th>`).join("")}</tr>`;
    const rows = (page?.items ?? [])
      .map(
        (row, index) => `<tr>
          <td class="num">${String(index + 1).padStart(2, "0")}</td>
          ${keys.map((key) => `<td>${resultCell(row[key])}</td>`).join("")}
        </tr>`,
      )
      .join("");

    host.innerHTML = `
      <div class="section-head">
        <h3>采集结果</h3>
        <div class="tools">
          <span class="hint">共 ${total} 条${total > 100 ? " · 展示前 100 条" : ""}</span>
          <a class="btn btn-sm" href="/api/runs/${run.id}/export">导出 CSV</a>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data">
          <thead>${head}</thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // ---------------- actions ----------------
  async function generate(autoRun: boolean): Promise<void> {
    const task = state.current;
    if (!task || state.busy) return;
    if (!state.configs.length) {
      toast("请先在「模型 API」中配置大语言模型", true);
      return;
    }
    state.busy = true;
    renderDetail();
    try {
      await api.generate(task.id);
      state.busy = false;
      await loadTask(task.id);
      toast("脚本已生成");
      if (autoRun) await startRun();
    } catch (err) {
      state.busy = false;
      toast(err instanceof Error ? err.message : String(err), true);
      await loadTask(task.id);
    }
  }

  async function startRun(): Promise<void> {
    const task = state.current;
    if (!task) return;
    if (!task.script) {
      toast("请先生成脚本", true);
      return;
    }
    try {
      await api.runTask(task.id);
      await loadTask(task.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function pauseRun(): Promise<void> {
    if (!state.run) return;
    try {
      await api.pauseRun(state.run.id);
      await loadTask(state.current!.id);
      toast("已暂停，可再次点击「开始执行」继续");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function removeTask(): Promise<void> {
    const task = state.current;
    if (!task) return;
    if (!window.confirm(`删除任务「${task.title}」？该任务的运行记录也会一并移除。`)) {
      return;
    }
    try {
      stopPolling();
      await api.deleteTask(task.id);
      state.current = null;
      state.run = null;
      await loadAll();
      const next = state.tasks[0];
      if (next) {
        await loadTask(next.id, true);
      } else {
        detail.innerHTML = `<div class="detail-rule"></div><div class="empty-box">任务已删除。描述新的需求，继续下一期采集。</div>`;
        history.replaceState(null, "", "#/workbench");
      }
      toast("任务已删除");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function saveScript(script: string): Promise<void> {
    const task = state.current;
    if (!task) return;
    try {
      await api.updateTask(task.id, { script });
      state.editingScript = false;
      await loadTask(task.id);
      toast("脚本已保存");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  // ---------------- composer ----------------
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const brief = briefInput.value.trim();
    if (!brief) {
      toast("先用一句话描述你想采集什么", true);
      briefInput.focus();
      return;
    }
    if (!state.configs.length) {
      toast("请先在「模型 API」中配置大语言模型", true);
      return;
    }
    const configId = Number(configSelect.value) || null;
    const maxItems = Number(root.querySelector<HTMLInputElement>("#f-max")!.value) || 20;
    const payload = {
      brief,
      market: root.querySelector<HTMLInputElement>("#f-market")!.value.trim(),
      keywords: root.querySelector<HTMLInputElement>("#f-keywords")!.value.trim(),
      fields: root.querySelector<HTMLInputElement>("#f-fields")!.value.trim(),
      max_items: maxItems,
      config_id: configId,
    };
    createBtn.disabled = true;
    const original = createBtn.textContent;
    createBtn.textContent = "正在创建…";
    try {
      const task = await api.createTask(payload);
      requestAutoPipeline(task.id);
      briefInput.value = "";
      await loadAll();
      if (location.hash === `#/task/${task.id}`) {
        await loadTask(task.id);
      } else {
        location.hash = `#/task/${task.id}`;
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      createBtn.disabled = false;
      createBtn.textContent = original;
      renderConfigSelect();
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-sample]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.sample);
      if (!Number.isNaN(index) && SAMPLES[index]) {
        briefInput.value = SAMPLES[index];
        briefInput.focus();
      }
    });
  });

  taskList.addEventListener("click", (event) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-task-id]");
    if (!item) return;
    const id = Number(item.dataset.taskId);
    if (!id) return;
    stopPolling();
    void loadTask(id, true).then(() => {
      if (window.innerWidth < 860) {
        detail.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });

  // ---------------- boot ----------------
  void (async () => {
    try {
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
    if (disposed) return;

    const autoId = pendingAutoId;
    pendingAutoId = null;
    const targetId = initialId ?? autoId ?? state.tasks[0]?.id ?? null;
    if (targetId === null) {
      renderDetail();
      return;
    }
    if (targetId !== initialId && autoId === null && history.replaceState) {
      history.replaceState(null, "", `#/task/${targetId}`);
    }
    try {
      await loadTask(targetId);
      if (autoId === targetId) {
        await generate(true);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
      const fallback = state.tasks.find((task) => task.id !== targetId);
      if (fallback) {
        await loadTask(fallback.id, true).catch(() => undefined);
      } else {
        history.replaceState(null, "", "#/workbench");
        state.current = null;
        renderDetail();
      }
    }
  })();

  return () => {
    disposed = true;
    loadToken += 1;
    stopPolling();
  };
}
