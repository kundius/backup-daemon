import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

import {
  validateClientsDoc,
  validateSettingsDoc,
  validateTasksDoc,
  type Client,
  type Issue,
  type Task,
} from "../../shared/schemas.ts";
import {
  ConfigError,
  buildContext,
  pathsOf,
  readDocs,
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

function atomicWrite(file: string, content: string): void {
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
    const changed = (["settings", "clients", "tasks"] as ConfigFile[]).some(
      (file) => this.seen[file] !== docs[file].revision,
    );
    if (!changed) return false;
    this.seen = {
      settings: docs.settings.revision,
      clients: docs.clients.revision,
      tasks: docs.tasks.revision,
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

  save(file: "clients" | "tasks", doc: unknown, revision: string): SaveResult {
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
      clients: {
        raw: file === "clients" ? doc : base.raw.clients,
        revision: base.revisions.clients,
      },
      tasks: {
        raw: file === "tasks" ? doc : base.raw.tasks,
        revision: base.revisions.tasks,
      },
    };

    const issues = this.validateDocs(candidateDocs);
    if (issues.length) return { ok: false, issues };

    let serialized: string;
    try {
      serialized = YAML.stringify(doc, { lineWidth: 0 });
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

  validateOnly(file: "clients" | "tasks", doc: unknown): Issue[] {
    const base = this.current;
    if (!base) {
      return [
        { path: "", message: this.lastError?.message ?? "конфиг не загружен" },
      ];
    }
    const candidateDocs: Docs = {
      settings: { raw: base.raw.settings, revision: base.revisions.settings },
      clients: {
        raw: file === "clients" ? doc : base.raw.clients,
        revision: base.revisions.clients,
      },
      tasks: {
        raw: file === "tasks" ? doc : base.raw.tasks,
        revision: base.revisions.tasks,
      },
    };
    return this.validateDocs(candidateDocs);
  }

  private validateDocs(docs: Docs): Issue[] {
    const settings = validateSettingsDoc(docs.settings.raw);
    if (!settings.value) return settings.issues;

    const clients = validateClientsDoc(docs.clients.raw);
    if (!clients.value) return clients.issues;

    const tasks = validateTasksDoc(docs.tasks.raw, settings.value, clients.value);
    return tasks.issues;
  }

  private backup(file: string): void {
    const stateDir = pathsOf(this.get().settings).stateDir;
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

export type { Client, Task };
