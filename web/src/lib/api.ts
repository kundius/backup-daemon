import type { Client, Issue, Task } from "@shared/schemas";
import type { Freq } from "@shared/schedule";

export interface JobRow {
  key: string;
  task: string;
  client: string;
  type: Task["type"];
  side: "local" | "s3";
  freq: Freq;
  at: string;
  keep?: number;
  status: "done" | "due" | "waiting" | "given_up" | "running";
  lastSuccess: string | null;
  lastSuccessAt: string | null;
  nextAttempt: string | null;
  attempts: number;
  lastError: string | null;
  runningSince: string | null;
  step: string | null;
}

export interface RunRecord {
  key: string;
  startedAt: string;
  finishedAt: string;
  result: "ok" | "error";
  durationMs: number;
  error?: string;
}

export interface StatusResponse {
  jobs: JobRow[];
  counts: Record<string, number>;
  recentRuns: RunRecord[];
  history: Array<{ day: string; ok: number; error: number }>;
  lastBackup: string | null;
  revisions: { settings: string; clients: string; tasks: string } | null;
  tasks: Task[];
  clients: string[];
  configError: { message: string; issues: Issue[] } | null;
  daemon: {
    startedAt: string;
    version: string;
    port: number;
    paths: { localRoot: string; tmpDir: string; stateDir: string } | null;
  };
}

export interface SnapshotInfo {
  freq: Freq;
  stamp: string;
  createdAt: string;
  kind: string;
  source: string | null;
  database: string | null;
  base: string | null;
}

export interface SecretItem {
  name: string;
  set: boolean;
  managed: boolean;
  usedBy: string[];
}

export interface SecretsResponse {
  revision: string;
  items: SecretItem[];
  unused: string[];
}

export interface SshKeyInfo {
  name: string;
  path: string;
  absPath: string;
  publicKey: string | null;
  fingerprint: string | null;
  modifiedAt: string | null;
}

export interface SshKeysResponse {
  dir: string;
  absDir: string;
  rootDir: string;
  sshKeygen: boolean;
  keys: SshKeyInfo[];
  other: SshKeyInfo[];
}

export interface CreatedSshKey {
  name: string;
  path: string;
  absPath: string;
  publicKey: string;
  fingerprint: string | null;
  authorizedKeysLine: string;
}

export interface SafeSettings {
  bandwidth_limit_mbit: number | null;
  max_parallel: number;
  max_delete: number;
  retry_minutes: number;
  max_attempts: number;
  stale_grace_hours: number;
  keep_defaults: Record<Freq, number>;
  s3_target: {
    endpoint: string | null;
    bucket: string | null;
    region: string | null;
    access_key_env: string;
    secret_key_env: string;
  } | null;
  telegram: { token_env: string; chat_id: string } | null;
  web: { enabled: boolean; host: string; port: number };
  paths: { localRoot: string; tmpDir: string; stateDir: string } | null;
  counts: { tasks: number; clients: number };
}

export interface SaveResult {
  ok: boolean;
  conflict?: boolean;
  issues?: Issue[];
  revisions?: { settings: string; clients: string; tasks: string };
}

export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(status: number, payload: unknown) {
    super(`HTTP ${status}`);
    this.status = status;
    this.payload = payload;
  }
}

let token: string | null = null;

async function ensureToken(): Promise<string> {
  if (token) return token;
  const response = await fetch("/api/session");
  if (!response.ok) throw new ApiError(response.status, await response.text());
  const data = (await response.json()) as { token: string };
  token = data.token;
  return token;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = await ensureToken();
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") ?? "";
  const payload = type.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload as T;
}

export const api = {
  status: () => request<StatusResponse>("GET", "/api/status"),
  tasks: () =>
    request<{
      tasks: Task[];
      clients: string[];
      revisions: { tasks: string; clients: string };
    }>("GET", "/api/tasks"),
  clients: () =>
    request<{
      clients: Record<string, Client>;
      tasks: Array<Pick<Task, "name" | "type" | "client" | "enabled">>;
      revisions: { clients: string };
    }>("GET", "/api/clients"),
  settings: () => request<SafeSettings>("GET", "/api/settings"),
  task: (name: string) =>
    request<{ task: Task; snapshots: SnapshotInfo[] }>(
      "GET",
      `/api/tasks/${encodeURIComponent(name)}`,
    ),
  logs: (params: { lines?: number; task?: string; level?: string }) => {
    const query = new URLSearchParams();
    if (params.lines) query.set("lines", String(params.lines));
    if (params.task) query.set("task", params.task);
    if (params.level) query.set("level", params.level);
    return request<{ entries: Array<{ line: string; level: string }> }>(
      "GET",
      `/api/logs?${query.toString()}`,
    );
  },
  docs: () => request<{ docs: Array<{ name: string; title: string }> }>("GET", "/api/docs"),
  doc: (name: string) => request<string>("GET", `/api/docs/${encodeURIComponent(name)}`),
  run: (filters: {
    task?: string;
    side?: "local" | "s3";
    freq?: Freq;
    keys?: string[];
  }) => request<{ queued: string[] }>("POST", "/api/run", filters),
  reload: () =>
    request<{
      ok: boolean;
      error: { message: string; issues: Issue[] } | null;
      revisions: { settings: string; clients: string; tasks: string } | null;
    }>("POST", "/api/reload"),
  validate: (file: "clients" | "tasks", data: unknown) =>
    request<{ issues: Issue[] }>("POST", "/api/validate", { file, data }),
  saveTasks: (
    tasks: Task[],
    revision: string,
    secrets?: Record<string, string>,
    secretsRevision?: string,
  ) =>
    request<SaveResult>("PUT", "/api/tasks", {
      tasks,
      revision,
      secrets,
      secretsRevision,
    }),
  saveClients: (
    clients: Record<string, Client>,
    revision: string,
    secrets?: Record<string, string>,
    secretsRevision?: string,
  ) =>
    request<SaveResult>("PUT", "/api/clients", {
      clients,
      revision,
      secrets,
      secretsRevision,
    }),
  secrets: () => request<SecretsResponse>("GET", "/api/secrets"),
  keys: () => request<SshKeysResponse>("GET", "/api/keys"),
  createKey: (input: { name?: string; client?: string }) =>
    request<CreatedSshKey>("POST", "/api/keys", input),
  setSecret: (name: string, value: string, revision?: string) =>
    request<{ ok: boolean; revision: string }>(
      "PUT",
      `/api/secrets/${encodeURIComponent(name)}`,
      { value, revision },
    ),
  deleteSecret: (name: string) =>
    request<{ removed: string[]; revision: string }>(
      "DELETE",
      `/api/secrets/${encodeURIComponent(name)}`,
    ),
  cleanupSecrets: () =>
    request<{ removed: string[]; revision: string }>(
      "POST",
      "/api/secrets/cleanup",
    ),
  checkClient: (name: string) =>
    request<{ items: Array<{ label: string; ok: boolean; detail: string }> }>(
      "POST",
      `/api/clients/${encodeURIComponent(name)}/check`,
    ),
};
