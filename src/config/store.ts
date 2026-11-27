import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

import {
  validateProjectsDoc,
  validateSettingsDoc,
  type Issue,
  type Project,
  type Task,
} from "../../shared/schemas.ts";
import {
  ConfigError,
  buildContext,
  readDocs,
  stateDirOf,
  type ConfigFile,
  type Docs,
  type LoadedConfig,
} from "./load.ts";

export interface SaveResult {
  ok: boolean;
  conflict?: boolean;
  issues?: Issue[];
  revisions?: Record<ConfigFile, string>;
}

const HISTORY_LIMIT = 50;

/** Убирает вычисляемое поле `project` из задач перед валидацией и записью. */
function stripProjectsDoc(doc: unknown): unknown {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return doc;
  const projects = (doc as { projects?: unknown }).projects;
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) {
    return doc;
  }
  const result: Record<string, unknown> = {};
  for (const [name, project] of Object.entries(projects as Record<string, unknown>)) {
    if (!project || typeof project !== "object" || Array.isArray(project)) {
      result[name] = project;
      continue;
    }
    const source = project as { sources?: unknown; tasks?: unknown };
    const tasks = Array.isArray(source.tasks)
      ? source.tasks.map((task) => {
          if (!task || typeof task !== "object") return task;
          const rest = { ...(task as Record<string, unknown>) };
          delete rest.project;
          return rest;
        })
      : source.tasks;
    result[name] = { ...source, tasks };
  }
  return { ...doc, projects: result };
}

export function atomicWrite(file: string, content: string): void {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export class ConfigStore {
  readonly configDir: string;
  current: LoadedConfig | null = null;
  lastError: ConfigError | null = null;
  private seen: Partial<Record<ConfigFile, string>> = {};
  private timer: NodeJS.Timeout | null = null;
  private onChange: ((config: LoadedConfig) => void) | null = null;

  constructor(configDir: string) {
    this.configDir = configDir;
  }

  start(): LoadedConfig {
    const docs = readDocs(this.configDir);
    const config = buildContext(docs);
    this.current = config;
    this.lastError = null;
    this.seen = { ...config.revisions };
    return config;
  }

  subscribe(callback: (config: LoadedConfig) => void): void {
    this.onChange = callback;
  }

  /** Перечитывает файлы, если они изменились. Возвращает true, если была попытка. */
  ensureFresh(): boolean {
    let docs: Docs;
    try {
      docs = readDocs(this.configDir);
    } catch (error) {
      this.lastError =
        error instanceof ConfigError
          ? error
          : new ConfigError((error as Error).message);
      return true;
    }
    const changed = (["settings", "projects"] as ConfigFile[]).some(
      (file) => this.seen[file] !== docs[file].revision,
    );
    if (!changed) return false;
    this.seen = {
      settings: docs.settings.revision,
      projects: docs.projects.revision,
    };
    try {
      const config = buildContext(docs);
      this.current = config;
      this.lastError = null;
      this.onChange?.(config);
    } catch (error) {
      this.lastError =
        error instanceof ConfigError
          ? error
          : new ConfigError((error as Error).message);
    }
    return true;
  }

  startWatching(intervalMs = 1500): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.ensureFresh(), intervalMs);
    this.timer.unref();
  }

  stopWatching(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get(): LoadedConfig {
    if (!this.current) {
      if (this.lastError) throw this.lastError;
      return this.start();
    }
    return this.current;
  }

  save(file: "projects", doc: unknown, revision: string): SaveResult {
    this.ensureFresh();
    const base = this.current;
    if (!base) {
      return {
        ok: false,
        issues: this.lastError?.issues ?? [
          { path: "", message: this.lastError?.message ?? "конфиг не загружен" },
        ],
      };
    }
    if (base.revisions[file] !== revision) {
      return { ok: false, conflict: true };
    }

    const candidateDocs: Docs = {
      settings: {
        raw: base.raw.settings,
        revision: base.revisions.settings,
      },
      projects: {
        raw: file === "projects" ? stripProjectsDoc(doc) : base.raw.projects,
        revision: base.revisions.projects,
      },
    };

    const issues = this.validateDocs(candidateDocs);
    if (issues.length) return { ok: false, issues };

    let serialized: string;
    try {
      serialized = YAML.stringify(stripProjectsDoc(doc), { lineWidth: 0 });
    } catch (error) {
      return {
        ok: false,
        issues: [{ path: "", message: (error as Error).message }],
      };
    }

    const target = path.join(this.configDir, `${file}.yaml`);
    this.backup(target);
    atomicWrite(target, serialized);

    const docs = readDocs(this.configDir);
    const config = buildContext(docs);
    this.current = config;
    this.lastError = null;
    this.seen = { ...config.revisions };
    this.onChange?.(config);
    return { ok: true, revisions: config.revisions };
  }

  validateOnly(file: "projects", doc: unknown): Issue[] {
    const base = this.current;
    if (!base) {
      return [
        { path: "", message: this.lastError?.message ?? "конфиг не загружен" },
      ];
    }
    const candidateDocs: Docs = {
      settings: { raw: base.raw.settings, revision: base.revisions.settings },
      projects: {
        raw: file === "projects" ? stripProjectsDoc(doc) : base.raw.projects,
        revision: base.revisions.projects,
      },
    };
    return this.validateDocs(candidateDocs);
  }

  private validateDocs(docs: Docs): Issue[] {
    const settings = validateSettingsDoc(docs.settings.raw);
    if (!settings.value) return settings.issues;

    const projects = validateProjectsDoc(docs.projects.raw, settings.value);
    return projects.issues;
  }

  private backup(file: string): void {
    const stateDir = stateDirOf(this.get().settings);
    const historyDir = path.join(stateDir, "config-history");
    fs.mkdirSync(historyDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const name = `${path.basename(file, ".yaml")}-${stamp}.yaml`;
    fs.copyFileSync(file, path.join(historyDir, name));

    const files = fs
      .readdirSync(historyDir)
      .filter((entry) => entry.startsWith(`${path.basename(file, ".yaml")}-`))
      .sort();
    for (const old of files.slice(0, Math.max(0, files.length - HISTORY_LIMIT))) {
      fs.rmSync(path.join(historyDir, old), { force: true });
    }
  }
}

export type { Project, Task };
