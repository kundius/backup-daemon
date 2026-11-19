import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PROJECT_DIR, ConfigError } from "./load.ts";

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HISTORY_LIMIT = 50;

interface Meta {
  managed: Record<string, { createdAt: string }>;
}

export interface SecretSnapshot {
  text: string;
  meta: Meta;
}

export interface SecretEntry {
  name: string;
  set: boolean;
  managed: boolean;
}

function parseKey(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const index = trimmed.indexOf("=");
  if (index <= 0) return null;
  return trimmed.slice(0, index).trim() || null;
}

function parseValue(line: string): string {
  const trimmed = line.trim();
  const index = trimmed.indexOf("=");
  const raw = trimmed.slice(index + 1).trim();
  if (!raw) return "";
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  return raw;
}

function renderValue(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./~!$^&*()-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function atomicWrite(file: string, content: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w", mode);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

export class SecretsStore {
  readonly file: string;
  readonly metaFile: string;
  readonly historyDir: string;
  private lines: string[] = [];
  private values = new Map<string, string>();
  private meta: Meta = { managed: {} };
  private mtimeMs = 0;
  private size = -1;

  constructor(file: string, stateDir: string) {
    this.file = file;
    this.metaFile = path.join(stateDir, "secrets-meta.json");
    this.historyDir = path.join(stateDir, "config-history");
    this.loadMeta();
    this.load();
  }

  revision(): string {
    this.ensureFresh();
    const content = fs.existsSync(this.file) ? fs.readFileSync(this.file) : Buffer.alloc(0);
    return createHash("sha256").update(content).digest("hex").slice(0, 16);
  }

  has(name: string): boolean {
    return Boolean(this.resolve(name));
  }

  resolve(name: string): string | undefined {
    this.ensureFresh();
    const fromEnv = process.env[name];
    if (fromEnv) return fromEnv;
    return this.values.get(name) || undefined;
  }

  entries(): SecretEntry[] {
    this.ensureFresh();
    return [...this.values.keys()].sort().map((name) => ({
      name,
      set: Boolean(this.resolve(name)),
      managed: Boolean(this.meta.managed[name]),
    }));
  }

  managedNames(): string[] {
    this.ensureFresh();
    return Object.keys(this.meta.managed).sort();
  }

  set(name: string, value: string): void {
    this.setMany({ [name]: value });
  }

  setMany(changes: Record<string, string>): void {
    this.ensureFresh();
    const entries = Object.entries(changes);
    if (!entries.length) return;
    for (const [name, value] of entries) {
      if (!NAME_RE.test(name)) {
        throw new ConfigError(`недопустимое имя переменной: ${name}`);
      }
      if (!value) throw new ConfigError(`пустое значение для ${name}`);
      if (/[\r\n]/.test(value)) {
        throw new ConfigError(`значение ${name} не может содержать перевод строки`);
      }
    }

    this.backup();
    const lines = [...this.lines];
    const values = new Map(this.values);
    for (const [name, value] of entries) {
      const line = `${name}=${renderValue(value)}`;
      const index = lines.findIndex((item) => parseKey(item) === name);
      if (index >= 0) lines[index] = line;
      else lines.push(line);
      values.set(name, value);
    }
    this.write(lines);
    this.values = values;
    for (const [name] of entries) {
      this.meta.managed[name] ??= { createdAt: new Date().toISOString() };
    }
    this.persistMeta();
  }

  removeMany(names: string[]): string[] {
    this.ensureFresh();
    const targets = new Set(names);
    if (!targets.size) return [];
    this.backup();
    const removed = this.lines
      .map(parseKey)
      .filter((name): name is string => Boolean(name && targets.has(name)));
    this.write(
      this.lines.filter((line) => {
        const key = parseKey(line);
        return !(key && targets.has(key));
      }),
    );
    for (const name of targets) {
      this.values.delete(name);
      delete this.meta.managed[name];
    }
    this.persistMeta();
    return [...new Set(removed)];
  }

  cleanup(referenced: Set<string>): string[] {
    const unused = this.managedNames().filter((name) => !referenced.has(name));
    return this.removeMany(unused);
  }

  snapshot(): SecretSnapshot {
    this.ensureFresh();
    return {
      text: fs.existsSync(this.file) ? fs.readFileSync(this.file, "utf8") : "",
      meta: structuredClone(this.meta),
    };
  }

  restore(snapshot: SecretSnapshot): void {
    if (snapshot.text) atomicWrite(this.file, snapshot.text);
    else fs.rmSync(this.file, { force: true });
    this.meta = structuredClone(snapshot.meta);
    this.persistMeta();
    this.mtimeMs = 0;
    this.size = -1;
    this.load();
  }

  private ensureFresh(): void {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(this.file);
    } catch {
      stat = undefined;
    }
    const mtimeMs = stat?.mtimeMs ?? 0;
    const size = stat?.size ?? -1;
    if (mtimeMs !== this.mtimeMs || size !== this.size) this.load();
  }

  private load(): void {
    let text: string;
    let stat: fs.Stats | undefined;
    try {
      text = fs.readFileSync(this.file, "utf8");
      stat = fs.statSync(this.file);
    } catch {
      text = "";
    }
    this.mtimeMs = stat?.mtimeMs ?? 0;
    this.size = stat?.size ?? -1;
    this.lines = text ? text.split(/\r?\n/) : [];
    if (this.lines.at(-1) === "") this.lines.pop();
    this.values = new Map();
    for (const line of this.lines) {
      const key = parseKey(line);
      if (key) this.values.set(key, parseValue(line));
    }
  }

  private write(lines: string[]): void {
    this.lines = lines;
    const content = lines.length ? `${lines.join("\n")}\n` : "";
    atomicWrite(this.file, content);
    const stat = fs.statSync(this.file);
    this.mtimeMs = stat.mtimeMs;
    this.size = stat.size;
  }

  private backup(): void {
    if (!fs.existsSync(this.file)) return;
    fs.mkdirSync(this.historyDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(this.file, path.join(this.historyDir, `secrets-${stamp}.env`));
    const files = fs
      .readdirSync(this.historyDir)
      .filter((entry) => entry.startsWith("secrets-"))
      .sort();
    for (const old of files.slice(0, Math.max(0, files.length - HISTORY_LIMIT))) {
      fs.rmSync(path.join(this.historyDir, old), { force: true });
    }
  }

  private loadMeta(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.metaFile, "utf8")) as Meta;
      this.meta = raw?.managed ? { managed: raw.managed } : { managed: {} };
    } catch {
      this.meta = { managed: {} };
    }
  }

  private persistMeta(): void {
    fs.mkdirSync(path.dirname(this.metaFile), { recursive: true });
    atomicWrite(this.metaFile, JSON.stringify(this.meta, null, 2), 0o600);
  }
}

let instance: SecretsStore | null = null;

export function initSecrets(stateDir: string): SecretsStore {
  instance = new SecretsStore(path.join(PROJECT_DIR, ".env"), stateDir);
  return instance;
}

export function secrets(): SecretsStore {
  if (!instance) throw new Error("хранилище секретов не инициализировано");
  return instance;
}

export function secret(name: string): string {
  const value = secrets().resolve(name);
  if (!value) {
    throw new ConfigError(`не задана переменная окружения ${name} (см. .env)`);
  }
  return value;
}

export function hasSecret(name: string): boolean {
  return secrets().has(name);
}
