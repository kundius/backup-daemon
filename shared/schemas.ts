import { z } from "zod";
import { DEFAULT_AT, FREQS, ScheduleError, parseAt, type Freq } from "./schedule.ts";

z.config({
  customError: (issue) => {
    switch (issue.code) {
      case "invalid_type":
        if (issue.input === undefined || issue.input === null) return "обязательное поле";
        return `ожидается ${issue.expected}`;
      case "too_small":
        if (issue.origin === "string") return "не может быть пустым";
        if (issue.origin === "array") return `минимум ${issue.minimum} элементов`;
        return `минимум ${issue.minimum}`;
      case "invalid_value":
        return `допустимые значения: ${issue.values.join(", ")}`;
      case "unrecognized_keys":
        return `неизвестные поля: ${issue.keys.join(", ")}`;
      case "too_big":
        return `максимум ${issue.maximum}`;
      default:
        return undefined;
    }
  },
});

export interface Issue {
  path: string;
  message: string;
}

export interface S3Target {
  endpoint_env: string;
  bucket_env: string;
  region_env?: string;
  provider?: string;
  access_key_env: string;
  secret_key_env: string;
}

export interface SshClient {
  type: "ssh";
  host: string;
  port: number;
  user: string;
  ssh_key: string;
}

export interface S3Client {
  type: "s3";
  endpoint: string;
  region?: string;
  provider?: string;
}

export interface S3Source {
  bucket: string;
  access_key_env: string;
  secret_key_env: string;
}

export type S3Connection = Omit<S3Client, "type"> & Omit<S3Source, "bucket">;

export type Client = SshClient | S3Client;

export interface MysqlConfig {
  host: string;
  port?: number;
  user: string;
  database: string;
  password_env: string;
}

export type PostgresConfig = MysqlConfig;

export interface SideValue {
  at?: string;
  keep?: number;
}

export interface Task {
  name: string;
  type: "files" | "mysql" | "postgres" | "s3";
  client: string;
  enabled: boolean;
  path?: string;
  exclude: string[];
  mysql?: MysqlConfig;
  postgres?: PostgresConfig;
  source?: S3Source;
  local: Partial<Record<Freq, SideValue>>;
  s3: Partial<Record<Freq, SideValue>>;
}

export interface WebConfig {
  enabled: boolean;
  host: string;
  port: number;
}

export interface LocalTarget {
  root: string;
}

export interface Settings {
  local_target: LocalTarget;
  tmp_dir?: string;
  state_dir?: string;
  bandwidth_limit_mbit?: number;
  max_parallel: number;
  max_delete: number;
  retry_minutes: number;
  max_attempts: number;
  stale_grace_hours: number;
  keep_defaults: Record<Freq, number>;
  s3_target?: S3Target;
  telegram?: { token_env: string; chat_id: string };
  web: WebConfig;
}

export const s3TargetSchema = z
  .object({
    endpoint_env: z.string().min(1),
    bucket_env: z.string().min(1),
    region_env: z.string().optional(),
    provider: z.string().optional(),
    access_key_env: z.string().min(1),
    secret_key_env: z.string().min(1),
  })
  .strict();

const sshClientSchema = z
  .object({
    type: z.literal("ssh"),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1),
    ssh_key: z.string().min(1),
  })
  .strict();

const s3ClientSchema = z
  .object({
    type: z.literal("s3"),
    endpoint: z.string().min(1),
    region: z.string().optional(),
    provider: z.string().optional(),
  })
  .strict();

const s3SourceSchema = z
  .object({
    bucket: z.string().min(1),
    access_key_env: z.string().min(1),
    secret_key_env: z.string().min(1),
  })
  .strict();

export const clientSchema = z.discriminatedUnion("type", [
  sshClientSchema,
  s3ClientSchema,
]);

const keepDefaultsSchema = z
  .object({
    daily: z.number().int().min(1).default(7),
    weekly: z.number().int().min(1).default(4),
    monthly: z.number().int().min(1).default(12),
    quarterly: z.number().int().min(1).default(8),
  })
  .strict()
  .default({ daily: 7, weekly: 4, monthly: 12, quarterly: 8 });

export const settingsSchema = z
  .object({
    local_target: z
      .object({
        root: z.string().min(1),
      })
      .strict(),
    tmp_dir: z.string().min(1).optional(),
    state_dir: z.string().optional(),
    bandwidth_limit_mbit: z.number().positive().optional(),
    max_parallel: z.number().int().min(1).default(1),
    max_delete: z.number().int().min(0).default(200),
    retry_minutes: z.number().int().min(1).default(60),
    max_attempts: z.number().int().min(1).default(3),
    stale_grace_hours: z.number().int().min(0).default(12),
    keep_defaults: keepDefaultsSchema,
    s3_target: s3TargetSchema.optional(),
    telegram: z
      .object({
        token_env: z.string().min(1),
        chat_id: z.union([z.string(), z.number()]).transform(String),
      })
      .strict()
      .optional(),
    web: z
      .object({
        enabled: z.boolean().default(true),
        host: z.string().min(1).default("127.0.0.1"),
        port: z.number().int().min(1).max(65535).default(8787),
      })
      .strict()
      .default({ enabled: true, host: "127.0.0.1", port: 8787 }),
  })
  .strict();

const sideValueSchema = z
  .object({
    at: z.string().optional(),
    keep: z.number().int().min(1).optional(),
  })
  .strict();

const sideSchema = z
  .partialRecord(z.enum(FREQS), sideValueSchema)
  .default({});

const databaseSchema = z
  .object({
    host: z.string().min(1).default("localhost"),
    port: z.number().int().min(1).max(65535).optional(),
    user: z.string().min(1),
    database: z.string().min(1),
    password_env: z.string().min(1),
  })
  .strict();

const TASK_NAME_RE = /^[A-Za-z0-9_-]+$/;
const TABLE_RE = /^(?:[^./\s]+\.)?[^./\s]+$/;
const CLIENT_NAME_RE = /^[A-Za-z0-9_-]+$/;

export const taskSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(TASK_NAME_RE, "только латиница, цифры, - и _"),
    type: z.enum(["files", "mysql", "postgres", "s3"]),
    client: z.string().min(1),
    enabled: z.boolean().default(true),
    path: z.string().optional(),
    exclude: z.array(z.string()).default([]),
    mysql: databaseSchema.optional(),
    postgres: databaseSchema.optional(),
    source: s3SourceSchema.optional(),
    local: sideSchema,
    s3: sideSchema,
  })
  .strict();

function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export interface Validated<T> {
  value?: T;
  issues: Issue[];
}

export function validateSettingsDoc(raw: unknown): Validated<Settings> {
  const parsed = settingsSchema.safeParse(raw ?? {});
  if (!parsed.success) return { issues: zodIssues(parsed.error) };
  return { value: parsed.data, issues: [] };
}

const clientsDocSchema = z
  .object({ clients: z.record(z.string(), clientSchema).default({}) })
  .strict();

const tasksDocSchema = z
  .object({ tasks: z.array(taskSchema).default([]) })
  .strict();

export function validateClientsDoc(
  raw: unknown,
): Validated<Record<string, Client>> {
  const parsed = clientsDocSchema.safeParse(raw ?? {});
  if (!parsed.success) return { issues: zodIssues(parsed.error) };
  const issues: Issue[] = [];
  for (const [name, client] of Object.entries(parsed.data.clients)) {
    if (!name.trim()) {
      issues.push({ path: `clients.${name}`, message: "пустое имя клиента" });
    } else if (!CLIENT_NAME_RE.test(name)) {
      issues.push({
        path: `clients.${name}`,
        message: "только латиница, цифры, - и _",
      });
    }
    if (client.type === "ssh" && !client.ssh_key.trim()) {
      issues.push({
        path: `clients.${name}.ssh_key`,
        message: "укажите путь к ключу",
      });
    }
  }
  return issues.length ? { issues } : { value: parsed.data.clients, issues: [] };
}

export function validateTasksDoc(
  raw: unknown,
  settings: Settings,
  clients: Record<string, Client>,
): Validated<Task[]> {
  const parsed = tasksDocSchema.safeParse(raw ?? {});
  if (!parsed.success) return { issues: zodIssues(parsed.error) };

  const issues: Issue[] = [];
  const names = new Set<string>();

  parsed.data.tasks.forEach((task, index) => {
    const base = `tasks.${index}`;
    const push = (field: string, message: string) =>
      issues.push({ path: field ? `${base}.${field}` : base, message });

    if (names.has(task.name)) push("name", "имя повторяется");
    names.add(task.name);

    const client = clients[task.client];
    if (!client) {
      push("client", `клиент "${task.client}" не описан в clients.yaml`);
    } else if (task.type === "s3" && client.type !== "s3") {
      push("client", "для type=s3 нужен клиент типа s3");
    } else if (task.type !== "s3" && client.type !== "ssh") {
      push("client", `для type=${task.type} нужен клиент типа ssh`);
    }

    if (task.type === "files" && !task.path?.trim()) {
      push("path", "для type=files нужен путь");
    }
    if (task.type === "mysql" && !task.mysql) {
      push("mysql", "для type=mysql нужен блок mysql");
    }
    if (task.type === "postgres" && !task.postgres) {
      push("postgres", "для type=postgres нужен блок postgres");
    }
    if (task.type === "s3" && !task.source) {
      push("source", "для type=s3 нужен блок source");
    }
    if (task.type !== "s3" && task.source) {
      push("source", "блок source только для type=s3");
    }
    if (task.type === "mysql" || task.type === "postgres") {
      task.exclude.forEach((table, i) => {
        if (!TABLE_RE.test(table)) {
          push(`exclude.${i}`, "таблица: имя или база.таблица");
        }
      });
    }

    const localFreqs = Object.keys(task.local) as Freq[];
    const s3Freqs = Object.keys(task.s3) as Freq[];
    if (localFreqs.length === 0 && s3Freqs.length === 0) {
      push("local", "укажите local и/или s3");
    }
    if (s3Freqs.length > 0 && localFreqs.length === 0) {
      push(
        "s3",
        "сторона s3 требует local — копия в S3 загружается из локального снимка",
      );
    }
    if (s3Freqs.length > 0 && !settings.s3_target) {
      push("s3", "задан s3, но в settings.yaml нет s3_target");
    }

    for (const side of ["local", "s3"] as const) {
      for (const [freq, opts] of Object.entries(task[side])) {
        const field = `${side}.${freq}`;
        if (!(FREQS as readonly string[]).includes(freq)) continue;
        const typedFreq = freq as Freq;
        try {
          parseAt(typedFreq, opts.at ?? DEFAULT_AT[typedFreq]);
        } catch (error) {
          if (error instanceof ScheduleError) push(`${field}.at`, error.message);
          else throw error;
        }
      }
    }
  });

  return issues.length ? { issues } : { value: parsed.data.tasks, issues: [] };
}
