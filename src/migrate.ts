import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

import { validateProjectsDoc, validateSettingsDoc, type Source } from "../shared/schemas.ts";
import { ConfigError, stateDirOf } from "./config/load.ts";
import { pathsOf } from "./config/paths.ts";
import { initSecrets } from "./config/secrets.ts";
import { atomicWrite } from "./config/store.ts";

interface OldClient {
  type: "ssh" | "s3";
  host?: string;
  port?: number;
  user?: string;
  ssh_key?: string;
  endpoint?: string;
  region?: string;
  provider?: string;
}

interface OldS3Source {
  bucket: string;
  access_key_env: string;
  secret_key_env: string;
}

interface OldTask {
  name: string;
  type: "files" | "mysql" | "postgres" | "s3";
  client: string;
  enabled?: boolean;
  path?: string;
  exclude?: string[];
  mysql?: Record<string, unknown>;
  postgres?: Record<string, unknown>;
  source?: OldS3Source;
  local?: unknown;
  s3?: unknown;
}

interface ProjectDraft {
  sources: Record<string, Source>;
  tasks: Array<Record<string, unknown>>;
}

export interface MovePlan {
  from: string;
  to: string;
  stateKeys: Array<{ from: string; to: string }>;
}

export interface MigrationPlan {
  projects: Record<string, ProjectDraft>;
  moves: MovePlan[];
  skipped: string[];
}

const SUFFIX_RE = /[-_](files|db|s3)$/;

function projectOf(taskName: string): { project: string; name: string } {
  const match = SUFFIX_RE.exec(taskName);
  if (!match) {
    return { project: taskName, name: "files" };
  }
  return {
    project: taskName.slice(0, match.index),
    name: match[1],
  };
}

function readYaml(file: string): unknown {
  if (!fs.existsSync(file)) {
    throw new ConfigError(`нет файла ${path.basename(file)}`);
  }
  return YAML.parse(fs.readFileSync(file, "utf8")) ?? {};
}

function uniqueName(
  wanted: string,
  taken: Record<string, unknown>,
): string {
  if (!taken[wanted]) return wanted;
  let index = 2;
  while (taken[`${wanted}-${index}`]) index += 1;
  return `${wanted}-${index}`;
}

function sshSource(client: OldClient): Source {
  return {
    type: "ssh",
    host: client.host ?? "",
    port: client.port ?? 22,
    user: client.user ?? "",
    ssh_key: client.ssh_key ?? "",
  };
}

export function buildPlan(
  clients: Record<string, OldClient>,
  tasks: OldTask[],
): MigrationPlan {
  const projects: Record<string, ProjectDraft> = {};
  const moves: MovePlan[] = [];
  const skipped: string[] = [];
  const clientSources = new Map<string, Map<string, string>>();

  for (const task of tasks) {
    const { project: projectName, name } = projectOf(task.name);
    const project = (projects[projectName] ??= { sources: {}, tasks: [] });
    let byClient = clientSources.get(projectName);
    if (!byClient) {
      byClient = new Map();
      clientSources.set(projectName, byClient);
    }

    let sourceName = byClient.get(task.client);
    if (!sourceName) {
      const client = clients[task.client];
      if (!client) {
        skipped.push(`${task.name}: клиент ${task.client} не описан`);
        continue;
      }
      if (client.type === "s3") {
        if (!task.source) {
          skipped.push(`${task.name}: у S3-задачи нет блока source`);
          continue;
        }
        sourceName = uniqueName("s3", project.sources);
        project.sources[sourceName] = {
          type: "s3",
          endpoint: client.endpoint ?? "",
          ...(client.region ? { region: client.region } : {}),
          ...(client.provider ? { provider: client.provider } : {}),
          bucket: task.source.bucket,
          access_key_env: task.source.access_key_env,
          secret_key_env: task.source.secret_key_env,
        };
      } else {
        sourceName = uniqueName("vps", project.sources);
        project.sources[sourceName] = sshSource(client);
      }
      byClient.set(task.client, sourceName);
    }

    const doc: Record<string, unknown> = {
      name,
      type: task.type,
      source: sourceName,
      enabled: task.enabled ?? true,
    };
    if (task.path !== undefined) doc.path = task.path;
    if (task.exclude?.length) doc.exclude = task.exclude;
    if (task.mysql) doc.mysql = task.mysql;
    if (task.postgres) doc.postgres = task.postgres;
    doc.local = task.local ?? null;
    doc.s3 = task.s3 ?? null;

    project.tasks.push(doc);

    moves.push({
      from: path.join(task.client, task.name),
      to: path.join(projectName, name),
      stateKeys: ["local", "s3"].map((side) => ({
        from: `${task.name}/${side}`,
        to: `${projectName}/${name}/${side}`,
      })),
    });
  }

  return { projects, moves, skipped };
}

function rewriteState(
  file: string,
  moves: MovePlan[],
): { changed: number; missing: boolean } {
  if (!fs.existsSync(file)) return { changed: 0, missing: true };
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as {
    jobs?: Record<string, unknown>;
  };
  if (!data.jobs) return { changed: 0, missing: false };
  let changed = 0;
  for (const move of moves) {
    for (const { from, to } of move.stateKeys) {
      if (!(from in data.jobs)) continue;
      if (!(to in data.jobs)) data.jobs[to] = data.jobs[from];
      delete data.jobs[from];
      changed += 1;
    }
  }
  if (changed) {
    atomicWrite(file, JSON.stringify({ jobs: data.jobs }, null, 2));
  }
  return { changed, missing: false };
}

function moveSnapshots(
  localRoot: string,
  moves: MovePlan[],
  skipped: string[],
): number {
  let moved = 0;
  for (const move of moves) {
    const from = path.join(localRoot, move.from);
    const to = path.join(localRoot, move.to);
    if (!fs.existsSync(from)) continue;
    if (fs.existsSync(to) && fs.readdirSync(to).length > 0) {
      skipped.push(`снимки ${move.from} → ${move.to}: целевой каталог не пуст`);
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.renameSync(from, to);
      moved += 1;
    } catch (error) {
      skipped.push(
        `снимки ${move.from} → ${move.to}: ${(error as Error).message}`,
      );
    }
  }
  return moved;
}

export interface MigrateOptions {
  configDir: string;
  dryRun: boolean;
}

export function migrateProjects(options: MigrateOptions): string[] {
  const clientsDoc = readYaml(path.join(options.configDir, "clients.yaml")) as {
    clients?: Record<string, OldClient>;
  };
  const tasksDoc = readYaml(path.join(options.configDir, "tasks.yaml")) as {
    tasks?: OldTask[];
  };
  const settingsResult = validateSettingsDoc(
    readYaml(path.join(options.configDir, "settings.yaml")),
  );
  if (!settingsResult.value) {
    const first = settingsResult.issues[0];
    throw new ConfigError(
      `settings.yaml: ${first.path}: ${first.message}`,
      settingsResult.issues,
    );
  }
  const settings = settingsResult.value;
  initSecrets(stateDirOf(settings));

  const plan = buildPlan(clientsDoc.clients ?? {}, tasksDoc.tasks ?? []);
  const checked = validateProjectsDoc(
    { projects: plan.projects },
    settings,
  );
  if (!checked.value) {
    const first = checked.issues[0];
    throw new ConfigError(
      `projects.yaml: ${first.path}: ${first.message}`,
      checked.issues,
    );
  }

  const paths = pathsOf(settings);
  const stateFile = path.join(stateDirOf(settings), "state.json");
  const lines: string[] = [];
  for (const [name, project] of Object.entries(plan.projects)) {
    lines.push(
      `проект ${name}: источники ${Object.keys(project.sources).join(", ") || "нет"}, задачи ${project.tasks.map((task) => String(task.name)).join(", ") || "нет"}`,
    );
  }
  for (const move of plan.moves) {
    const from = path.join(paths.localRoot, move.from);
    if (fs.existsSync(from)) {
      lines.push(`снимки ${move.from} → ${move.to}`);
    }
    lines.push(
      `состояние ${move.stateKeys.map((key) => `${key.from} → ${key.to}`).join(", ")}`,
    );
  }
  for (const message of plan.skipped) lines.push(`пропуск: ${message}`);

  if (options.dryRun) {
    return lines;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(stateDirOf(settings), `migration-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const file of ["clients.yaml", "tasks.yaml"]) {
    const source = path.join(options.configDir, file);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(backupDir, file));
  }

  atomicWrite(
    path.join(options.configDir, "projects.yaml"),
    YAML.stringify({ projects: plan.projects }, { lineWidth: 0 }),
  );

  const skippedBefore = plan.skipped.length;
  const moved = moveSnapshots(paths.localRoot, plan.moves, plan.skipped);
  const state = rewriteState(stateFile, plan.moves);
  for (const message of plan.skipped.slice(skippedBefore)) {
    lines.push(`пропуск: ${message}`);
  }

  for (const file of ["clients.yaml", "tasks.yaml"]) {
    fs.rmSync(path.join(options.configDir, file), { force: true });
  }

  lines.push(`перенесено каталогов снимков: ${moved}`);
  if (state.missing) lines.push("state.json не найден — состояние не менялось");
  else lines.push(`переписано ключей состояния: ${state.changed}`);
  lines.push(`резервная копия старых конфигов: ${backupDir}`);
  return lines;
}
