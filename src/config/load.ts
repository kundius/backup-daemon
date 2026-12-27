import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

import {
  validateProjectsDoc,
  validateSettingsDoc,
  type Issue,
  type Project,
  type Settings,
  type Task,
} from "../../shared/schemas.ts";

export const PROJECT_DIR = path.resolve(import.meta.dirname, "../..");

export type ConfigFile = "settings" | "projects";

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
  projects: FileDoc;
}

export interface LoadedConfig {
  settings: Settings;
  projects: Record<string, Project>;
  /** Все задачи из всех проектов, с заполненным `project`. */
  tasks: Task[];
  revisions: Record<ConfigFile, string>;
  raw: {
    settings: unknown;
    projects: unknown;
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
    const example = file.replace(/\.yaml$/, ".example.yaml");
    const hint = fs.existsSync(example)
      ? ` (скопируйте ${path.relative(PROJECT_DIR, example)})`
      : "";
    throw new ConfigError(`нет файла ${path.relative(PROJECT_DIR, file)}${hint}`);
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
    projects: readFileDoc(path.join(configDir, "projects.yaml")),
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

  const projectsResult = validateProjectsDoc(docs.projects.raw, settings);
  if (!projectsResult.value) fail("projects.yaml", projectsResult.issues);
  const projects = projectsResult.value;

  return {
    settings,
    projects,
    tasks: Object.values(projects).flatMap((project) => project.tasks),
    revisions: {
      settings: docs.settings.revision,
      projects: docs.projects.revision,
    },
    raw: {
      settings: docs.settings.raw,
      projects: docs.projects.raw,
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
  for (const project of Object.values(config.projects)) {
    for (const source of Object.values(project.sources)) {
      if (source.type === "s3") {
        names.add(source.access_key_env);
        names.add(source.secret_key_env);
      } else if (source.password_env) {
        names.add(source.password_env);
      }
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
