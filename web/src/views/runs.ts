import { api } from "../api.js";
import { chip, esc, fmtDuration, fmtTime, toast } from "../dom.js";
import type { Run } from "../types.js";

export function runsView(root: HTMLElement): () => void {
  let disposed = false;
  let timer: number | null = null;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="eyebrow"><b>02</b><span>ARCHIVE / 运行档案</span></div>
        <h1>运行记录</h1>
        <p>每一次脚本执行的归档：状态、耗时、产出条数与错误。</p>
      </div>
      <button class="btn" id="btn-refresh">刷新</button>
    </div>
    <div id="run-list" style="margin-top:18px"></div>
  `;

  const list = root.querySelector<HTMLElement>("#run-list")!;

  function render(items: Run[]): void {
    if (!items.length) {
      list.innerHTML = `<div class="empty-box">还没有运行记录。在工作台生成脚本并执行后，每次运行都会归档在这里。</div>`;
      return;
    }
    const rows = items
      .map(
        (run) => `
        <div class="record" data-task-id="${run.task_id}" data-run-id="${run.id}">
          <span class="mono">#${String(run.id).padStart(3, "0")}</span>
          <span class="title">${esc(run.title || "任务 " + run.task_id)}</span>
          <span>${chip(run.status)}</span>
          <span class="started mono">${fmtTime(run.started_at || run.created_at)}</span>
          <span class="duration mono">${fmtDuration(run.started_at, run.finished_at)}</span>
          <span class="items mono">${run.items} 条</span>
        </div>`,
      )
      .join("");
    list.innerHTML = `
      <div class="record record-head">
        <span>RUN</span><span>任务</span><span>状态</span>
        <span>开始</span><span>用时</span><span>产出</span>
      </div>
      ${rows}`;
  }

  async function load(): Promise<void> {
    try {
      const items = await api.listRuns();
      if (disposed) return;
      render(items);
      const active = items.some(
        (run) => run.status === "queued" || run.status === "running",
      );
      if (active && timer === null) {
        timer = window.setInterval(() => void load(), 3000);
      } else if (!active && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  list.addEventListener("click", (event) => {
    const record = (event.target as HTMLElement).closest<HTMLElement>("[data-task-id]");
    if (!record) return;
    const taskId = record.dataset.taskId;
    if (taskId) location.hash = `#/task/${taskId}`;
  });

  root.querySelector("#btn-refresh")?.addEventListener("click", () => void load());
  void load();

  return () => {
    disposed = true;
    if (timer !== null) window.clearInterval(timer);
  };
}
