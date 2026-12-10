export type TaskStatus =
  | "draft"
  | "generating"
  | "ready"
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "failed";

export interface ModelConfig {
  id: number;
  name: string;
  base_url: string;
  model: string;
  temperature: number;
  max_tokens: number;
  is_default: boolean;
  has_key: boolean;
  api_key_masked: string;
  created_at: string;
}

export interface Run {
  id: number;
  task_id: number;
  status: TaskStatus;
  exit_code: number | null;
  items: number;
  error: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  title?: string;
}

export interface Task {
  id: number;
  title: string;
  brief: string;
  market: string;
  keywords: string;
  fields: string;
  max_items: number;
  config_id: number | null;
  status: TaskStatus;
  plan: string;
  script: string;
  error: string;
  created_at: string;
  updated_at: string;
  latest_run: Run | null;
  runs?: Run[];
}

export interface ResultRow {
  [key: string]: unknown;
}

export interface ResultPage {
  items: ResultRow[];
  total: number;
  offset: number;
  limit: number;
  keys: string[];
  status: TaskStatus;
}

export interface LogPage {
  lines: string[];
  offset: number;
  status: TaskStatus;
}

export interface Health {
  ok: boolean;
  version: string;
  busy: boolean;
  queue: number;
  data_dir: string;
}

export interface ConfigPayload {
  name: string;
  base_url: string;
  api_key?: string;
  model: string;
  temperature: number;
  max_tokens: number;
  is_default: boolean;
}
