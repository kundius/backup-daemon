import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

import {
  validateClientsDoc,
  validateSettingsDoc,
  validateTasksDoc,
  type Client,
  type Issue,
  type Settings,
  type Task,
} from "../../shared/schemas.ts";

export const PROJECT_DIR = path.resolve(import.meta.dirname, "../..");

export type ConfigFile = "settings" | "clients" | "tasks";

export class ConfigError extends Error {
  issues: Issue[];

  constructor(message: string, issues: Issue[] = []) {
    super(message);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export interface FileDoc {
  raw: unknown;
  revision: string;
}

export interface Docs {
  settings: FileDoc;
  clients: FileDoc;
  tasks: FileDoc;
}

export interface LoadedConfig {
  settings: Settings;
  clients: Record<string, Client>;
  tasks: Task[];
  revisions: Record<ConfigFile, string>;
  raw: {
    settings: unknown;
    clients: unknown;
    tasks: unknown;
  };
}

export function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

export function resolvePath(value: string): string {
  const expanded = expandHome(value);
  return path.isAbsolute(expanded) ? expanded : path.resolve(PROJECT_DIR, expanded);
}

export function stateDirOf(settings: Settings): string {
  return settings.state_dir
    ? resolvePath(settings.state_dir)
    : path.join(PROJECT_DIR, "state");
}


function readFileDoc(file: string): FileDoc {
  if (!fs.existsSync(file)) {
    throw new ConfigError(`нет файла ${path.relative(PROJECT_DIR, file)}`);
  }
  const buffer = fs.readFileSync(file);
  const revision = createHash("sha256").update(buffer).digest("hex").slice(0, 16);
  let raw: unknown;
  try {
    raw = YAML.parse(buffer.toString("utf8")) ?? {};
  } catch (error) {
    throw new ConfigError(
      `${path.basename(file)}: ошибка YAML: ${(error as Error).message}`,
    );
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(
      `${path.basename(file)}: ожидается словарь верхнего уровня`,
    );
  }
  return { raw, revision };
}

export function readDocs(configDir: string): Docs {
  return {
    settings: readFileDoc(path.join(configDir, "settings.yaml")),
    clients: readFileDoc(path.join(configDir, "clients.yaml")),
    tasks: readFileDoc(path.join(configDir, "tasks.yaml")),
  };
}

function fail(label: string, issues: Issue[]): never {
  const first = issues[0];
  const extra = issues.length > 1 ? ` (и ещё ${issues.length - 1})` : "";
  throw new ConfigError(
    `${label}: ${first.path ? `${first.path}: ` : ""}${first.message}${extra}`,
    issues,
  );
}

export function buildContext(docs: Docs): LoadedConfig {
  const settingsResult = validateSettingsDoc(docs.settings.raw);
  if (!settingsResult.value) fail("settings.yaml", settingsResult.issues);
  const settings = settingsResult.value;

  const clientsResult = validateClientsDoc(docs.clients.raw);
  if (!clientsResult.value) fail("clients.yaml", clientsResult.issues);
  const clients = clientsResult.value;

  const tasksResult = validateTasksDoc(docs.tasks.raw, settings, clients);
  if (!tasksResult.value) fail("tasks.yaml", tasksResult.issues);

  return {
    settings,
    clients,
    tasks: tasksResult.value,
    revisions: {
      settings: docs.settings.revision,
      clients: docs.clients.revision,
      tasks: docs.tasks.revision,
    },
    raw: {
      settings: docs.settings.raw,
      clients: docs.clients.raw,
      tasks: docs.tasks.raw,
    },
  };
}

export function loadContext(configDir: string): LoadedConfig {
  return buildContext(readDocs(configDir));
}

export function requiredEnv(config: LoadedConfig): string[] {
  const names = new Set<string>();
  names.add(config.settings.local_target.root);
  if (config.settings.tmp_dir) names.add(config.settings.tmp_dir);
  for (const client of Object.values(config.clients)) {
    if (client.type === "s3") {
      names.add(client.access_key_env);
      names.add(client.secret_key_env);
    }
  }
  for (const task of config.tasks) {
    if (task.mysql) names.add(task.mysql.password_env);
    if (task.postgres) names.add(task.postgres.password_env);
  }
  if (config.settings.s3_target) {
    const target = config.settings.s3_target;
    names.add(target.endpoint_env);
    names.add(target.bucket_env);
    names.add(target.access_key_env);
    names.add(target.secret_key_env);
  }
  if (config.settings.telegram) names.add(config.settings.telegram.token_env);
  return [...names].sort();
}
