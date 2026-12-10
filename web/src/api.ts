import type {
  ConfigPayload,
  Health,
  LogPage,
  ModelConfig,
  ResultPage,
  Run,
  Task,
} from "./types.js";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const options: RequestInit = { ...init };
  if (init?.body) {
    options.headers = {
      "Content-Type": "application/json",
      ...(init.headers || {}),
    };
  }
  const res = await fetch(path, options);
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text.slice(0, 300) };
  }
  if (!res.ok) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  }
  return data as T;
}

export const api = {
  health: () => request<Health>("/api/health"),

  listConfigs: () =>
    request<{ items: ModelConfig[] }>("/api/configs").then((r) => r.items),
  createConfig: (payload: ConfigPayload) =>
    request<ModelConfig>("/api/configs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateConfig: (id: number, payload: Partial<ConfigPayload>) =>
    request<ModelConfig>(`/api/configs/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteConfig: (id: number) =>
    request<{ ok: boolean }>(`/api/configs/${id}`, { method: "DELETE" }),
  testConfig: (id: number) =>
    request<{ ok: boolean; reply: string }>(`/api/configs/${id}/test`, {
      method: "POST",
    }),

  listTasks: () =>
    request<{ items: Task[] }>("/api/tasks").then((r) => r.items),
  getTask: (id: number) => request<Task>(`/api/tasks/${id}`),
  createTask: (payload: Record<string, unknown>) =>
    request<Task>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTask: (id: number, payload: Record<string, unknown>) =>
    request<Task>(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteTask: (id: number) =>
    request<{ ok: boolean }>(`/api/tasks/${id}`, { method: "DELETE" }),
  generate: (id: number) =>
    request<Task>(`/api/tasks/${id}/generate`, { method: "POST" }),
  runTask: (id: number) =>
    request<{ ok: boolean; run_id: number }>(`/api/tasks/${id}/run`, {
      method: "POST",
    }),

  listRuns: (taskId?: number) =>
    request<{ items: Run[] }>(
      "/api/runs" + (taskId ? `?task_id=${taskId}` : ""),
    ).then((r) => r.items),
  getRun: (id: number) => request<Run>(`/api/runs/${id}`),
  pauseRun: (id: number) =>
    request<{ ok: boolean }>(`/api/runs/${id}/pause`, { method: "POST" }),
  getLogs: (id: number, offset: number) =>
    request<LogPage>(`/api/runs/${id}/logs?offset=${offset}`),
  getResults: (id: number, offset = 0, limit = 100) =>
    request<ResultPage>(
      `/api/runs/${id}/results?offset=${offset}&limit=${limit}`,
    ),
};
