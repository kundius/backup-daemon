import { z } from "zod";
import {
  DEFAULT_RETENTION,
  FREQS,
  LEGACY_AT,
  LEGACY_EVERY,
  ScheduleError,
  parseCadence,
  parseEvery,
  type Freq,
  type Retention,
} from "./schedule.ts";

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

export interface SshSource {
  type: "ssh";
  host: string;
  port: number;
  user: string;
  ssh_key?: string;
  password_env?: string;
}

/** Вход по паролю, если задан `password_env`, иначе — по ключу. */
export function sshUsesPassword(source: SshSource): boolean {
  return Boolean(source.password_env);
}

export interface S3Source {
  type: "s3";
  endpoint: string;
  region?: string;
  provider?: string;
  bucket: string;
  access_key_env: string;
  secret_key_env: string;
}

export type S3Connection = Omit<S3Source, "type" | "bucket">;

export type Source = SshSource | S3Source;

export interface Project {
  name: string;
  sources: Record<string, Source>;
  tasks: Task[];
}

export interface MysqlConfig {
  host: string;
  port?: number;
  user: string;
  database: string;
  password_env: string;
}

export type PostgresConfig = MysqlConfig;

export interface SideValue {
  every: string;
  at?: string;
  retention: Retention;
}

export interface Task {
  project: string;
  name: string;
  type: "files" | "mysql" | "postgres" | "s3";
  source: string;
  enabled: boolean;
  path?: string;
  exclude: string[];
  mysql?: MysqlConfig;
  postgres?: PostgresConfig;
  local: SideValue | null;
  s3: SideValue | null;
}

/** Полный идентификатор задачи: `проект/задача`. */
export function taskId(task: Pick<Task, "project" | "name">): string {
  return `${task.project}/${task.name}`;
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
  retention_defaults: Retention;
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

const sshSourceSchema = z
  .object({
    type: z.literal("ssh"),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1),
    ssh_key: z.string().min(1).optional(),
    password_env: z.string().min(1).optional(),
  })
  .strict();

const s3SourceSchema = z
  .object({
    type: z.literal("s3"),
    endpoint: z.string().min(1),
    region: z.string().optional(),
    provider: z.string().optional(),
    bucket: z.string().min(1),
    access_key_env: z.string().min(1),
    secret_key_env: z.string().min(1),
  })
  .strict();

export const sourceSchema = z.discriminatedUnion("type", [
  sshSourceSchema,
  s3SourceSchema,
]);

const retentionSchema = z
  .object({
    last: z.number().int().min(0).optional(),
    hours: z.number().int().min(0).optional(),
    days: z.number().int().min(0).optional(),
    weeks: z.number().int().min(0).optional(),
    months: z.number().int().min(0).optional(),
    quarters: z.number().int().min(0).optional(),
  })
  .strict();

const sideRetentionSchema = z
  .object({
    last: z.number().int().min(0).default(0),
    hours: z.number().int().min(0).default(0),
    days: z.number().int().min(0).default(0),
    weeks: z.number().int().min(0).default(0),
    months: z.number().int().min(0).default(0),
    quarters: z.number().int().min(0).default(0),
  })
  .strict();

const keepDefaultsSchema = z
  .object({
    daily: z.number().int().min(1).default(7),
    weekly: z.number().int().min(1).default(4),
    monthly: z.number().int().min(1).default(12),
    quarterly: z.number().int().min(1).default(8),
  })
  .strict()
  .default({ daily: 7, weekly: 4, monthly: 12, quarterly: 8 });

function legacyRetention(
  keep: z.infer<typeof keepDefaultsSchema>,
): Retention {
  return {
    last: 0,
    hours: 0,
    days: keep.daily,
    weeks: keep.weekly,
    months: keep.monthly,
    quarters: keep.quarterly,
  };
}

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
    retention_defaults: retentionSchema.optional(),
    keep_defaults: keepDefaultsSchema.optional(),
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
    every: z.string().min(1),
    at: z.string().optional(),
    retention: sideRetentionSchema.optional(),
  })
  .strict();

const legacySideSchema = z.partialRecord(
  z.enum(FREQS),
  z
    .object({
      at: z.string().optional(),
      keep: z.number().int().min(1).optional(),
    })
    .strict(),
);

const sideSchema = z
  .union([sideValueSchema, legacySideSchema])
  .nullable()
  .default(null);

const databaseSchema = z
  .object({
    host: z.string().min(1).default("localhost"),
    port: z.number().int().min(1).max(65535).optional(),
    user: z.string().min(1),
    database: z.string().min(1),
    password_env: z.string().min(1),
  })
  .strict();

const NAME_RE = /^[A-Za-z0-9_-]+$/;
const TABLE_RE = /^(?:[^./\s]+\.)?[^./\s]+$/;

export const taskSchema = z
  .object({
    name: z.string().min(1).regex(NAME_RE, "только латиница, цифры, - и _"),
    type: z.enum(["files", "mysql", "postgres", "s3"]),
    source: z.string().min(1),
    enabled: z.boolean().default(true),
    path: z.string().optional(),
    exclude: z.array(z.string()).default([]),
    mysql: databaseSchema.optional(),
    postgres: databaseSchema.optional(),
    local: sideSchema,
    s3: sideSchema,
  })
  .strict();

export const projectSchema = z
  .object({
    sources: z.record(z.string(), sourceSchema).default({}),
    tasks: z.array(taskSchema).default([]),
  })
  .strict();

const projectsDocSchema = z
  .object({ projects: z.record(z.string(), projectSchema).default({}) })
  .strict();

interface LegacySideEntry {
  at?: string;
  keep?: number;
}

/** Старый формат `local: {daily: {...}, weekly: {...}}` → одна лента. */
function legacySide(
  side: Partial<Record<Freq, LegacySideEntry>>,
  defaults: Retention,
): SideValue | null {
  const enabled = FREQS.filter((freq) => side[freq]);
  if (!enabled.length) return null;
  const finest = enabled[0];
  return {
    every: LEGACY_EVERY[finest],
    at: side[finest]?.at ?? LEGACY_AT[finest],
    retention: {
      last: 0,
      hours: 0,
      days: side.daily ? (side.daily.keep ?? defaults.days) : 0,
      weeks: side.weekly ? (side.weekly.keep ?? defaults.weeks) : 0,
      months: side.monthly ? (side.monthly.keep ?? defaults.months) : 0,
      quarters: side.quarterly ? (side.quarterly.keep ?? defaults.quarters) : 0,
    },
  };
}

function normalizeSide(
  side: z.infer<typeof sideSchema>,
  defaults: Retention,
): SideValue | null {
  if (!side) return null;
  if ("every" in side) {
    return {
      every: side.every,
      at: side.at,
      retention: side.retention ?? { ...defaults },
    };
  }
  return legacySide(side, defaults);
}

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
  const { keep_defaults, retention_defaults, ...rest } = parsed.data;
  const defaults = {
    ...DEFAULT_RETENTION,
    ...(retention_defaults ?? (keep_defaults ? legacyRetention(keep_defaults) : {})),
  };
  return { value: { ...rest, retention_defaults: defaults }, issues: [] };
}

export function validateProjectsDoc(
  raw: unknown,
  settings: Settings,
): Validated<Record<string, Project>> {
  const parsed = projectsDocSchema.safeParse(raw ?? {});
  if (!parsed.success) return { issues: zodIssues(parsed.error) };

  const issues: Issue[] = [];
  const projects: Record<string, Project> = {};

  for (const [projectName, doc] of Object.entries(parsed.data.projects)) {
    const base = `projects.${projectName}`;
    const push = (field: string, message: string) =>
      issues.push({ path: field ? `${base}.${field}` : base, message });

    if (!projectName.trim()) {
      push("", "пустое имя проекта");
    } else if (!NAME_RE.test(projectName)) {
      push("", "только латиница, цифры, - и _");
    }

    for (const [sourceName, source] of Object.entries(doc.sources)) {
      const sourceBase = `sources.${sourceName}`;
      if (!NAME_RE.test(sourceName)) {
        push(sourceBase, "имя источника: только латиница, цифры, - и _");
      }
      if (source.type === "ssh") {
        if (!source.ssh_key && !source.password_env) {
          push(
            `${sourceBase}.${source.password_env !== undefined ? "password_env" : "ssh_key"}`,
            "укажите ssh_key или password_env",
          );
        } else if (source.ssh_key && source.password_env) {
          push(
            `${sourceBase}.password_env`,
            "укажите что-то одно: ssh_key или password_env",
          );
        }
      }
    }

    const names = new Set<string>();
    const tasks: Task[] = [];

    doc.tasks.forEach((task, index) => {
      const taskBase = `tasks.${index}`;
      const taskPush = (field: string, message: string) =>
        issues.push({
          path: field ? `${base}.${taskBase}.${field}` : `${base}.${taskBase}`,
          message,
        });

      if (names.has(task.name)) taskPush("name", "имя повторяется");
      names.add(task.name);

      const source = doc.sources[task.source];
      if (!source) {
        taskPush("source", `источник "${task.source}" не описан в проекте`);
      } else if (task.type === "s3" && source.type !== "s3") {
        taskPush("source", "для type=s3 нужен источник типа s3");
      } else if (task.type !== "s3" && source.type !== "ssh") {
        taskPush("source", `для type=${task.type} нужен источник типа ssh`);
      }

      if (task.type === "files" && !task.path?.trim()) {
        taskPush("path", "для type=files нужен путь");
      }
      if (task.type === "mysql" && !task.mysql) {
        taskPush("mysql", "для type=mysql нужен блок mysql");
      }
      if (task.type === "postgres" && !task.postgres) {
        taskPush("postgres", "для type=postgres нужен блок postgres");
      }
      if (task.type === "mysql" || task.type === "postgres") {
        task.exclude.forEach((table, i) => {
          if (!TABLE_RE.test(table)) {
            taskPush(`exclude.${i}`, "таблица: имя или база.таблица");
          }
        });
      }

      const local = normalizeSide(task.local, settings.retention_defaults);
      const s3 = normalizeSide(task.s3, settings.retention_defaults);
      if (!local && !s3) taskPush("local", "включите HDD и/или S3");
      if (s3 && !local) {
        taskPush(
          "s3",
          "сторона s3 требует local — копия в S3 загружается из локального снимка",
        );
      }
      if (s3 && !settings.s3_target) {
        taskPush("s3", "задан s3, но в settings.yaml нет s3_target");
      }

      for (const [side, value] of [
        ["local", local],
        ["s3", s3],
      ] as const) {
        if (!value) continue;
        let valid = true;
        try {
          parseEvery(value.every);
        } catch (error) {
          if (error instanceof ScheduleError) {
            taskPush(`${side}.every`, error.message);
            valid = false;
          } else throw error;
        }
        if (!valid) continue;
        try {
          parseCadence(value.every, value.at);
        } catch (error) {
          if (error instanceof ScheduleError) taskPush(`${side}.at`, error.message);
          else throw error;
        }
      }

      tasks.push({ ...task, project: projectName, local, s3 });
    });

    projects[projectName] = {
      name: projectName,
      sources: doc.sources,
      tasks,
    };
  }

  return issues.length ? { issues } : { value: projects, issues: [] };
}
