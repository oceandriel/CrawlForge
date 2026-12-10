import type { TaskStatus } from "./types.js";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  draft: "待生成",
  generating: "生成中",
  ready: "就绪",
  queued: "排队中",
  running: "执行中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
};

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function chip(status: TaskStatus): string {
  return `<span class="chip" data-status="${status}">${STATUS_LABEL[status] ?? status}</span>`;
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function fmtDuration(start?: string | null, end?: string | null): string {
  if (!start) return "—";
  const begin = new Date(start).getTime();
  const stop = end ? new Date(end).getTime() : Date.now();
  if (Number.isNaN(begin) || Number.isNaN(stop) || stop < begin) return "—";
  const seconds = Math.round((stop - begin) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}

export function toast(message: string, isError = false): void {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const node = document.createElement("div");
  node.className = "toast" + (isError ? " err" : "");
  node.textContent = message;
  stack.appendChild(node);
  window.setTimeout(() => {
    node.style.opacity = "0";
    node.style.transition = "opacity .25s ease";
    window.setTimeout(() => node.remove(), 260);
  }, isError ? 6500 : 3800);
}

export function truncate(value: unknown, max = 140): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "";
  return text.length > max ? text.slice(0, max) + "…" : text;
}

export function isHttpUrl(value: unknown): boolean {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}
