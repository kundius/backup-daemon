import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import { createGzip } from "node:zlib";

import {
  FREQS,
  keepByRetention,
  parseStamp,
  stampOf,
  type Cadence,
  type Retention,
} from "../../shared/schedule.ts";
import type {
  MysqlConfig,
  PostgresConfig,
  S3Connection,
  S3Source,
  SshSource,
  Task,
} from "../../shared/schemas.ts";
import { pathsOf } from "../config/paths.ts";
import type { LoadedConfig } from "../config/load.ts";
import { secret } from "../config/secrets.ts";
import { resolveS3Target } from "../config/target.ts";
import { mirrorRoot, taskRoot } from "./paths.ts";
import {
  SNAPSHOT_DIR,
  cleanPartials,
  latestSnapshot,
  markShipped,
  newestUnshipped,
  prune,
  publish,
} from "./snapshots.ts";
import {
  JobError,
  Throttle,
  bytesPerSec,
  ensureSshTooling,
  kibPerSec,
  rsyncSsh,
  runAsync,
  shellQuote,
  sshArgv,
  sshEnv,
} from "./transport.ts";

export const MYSQL_DUMP = [
  "mysqldump",
  "--defaults-extra-file=/dev/stdin",
  "--single-transaction",
  "--no-tablespaces",
  "--routines",
  "--triggers",
  "--events",
  "--default-character-set=utf8mb4",
];

export const MYSQL_CHECK = [
  "mysql",
  "--defaults-extra-file=/dev/stdin",
  "-N",
  "-e",
  "SELECT 1",
];

export const PG_DUMP = ["pg_dump", "-Fc", "--no-owner", "--no-acl"];

export const PG_CHECK = ["psql", "-X", "-At", "-c", "SELECT 1"];

const PG_PASSWORD_SHELL = 'IFS= read -r PGPASSWORD && export PGPASSWORD && exec "$@"';

export const DUMP_FILE = "dump.sql.gz";
export const DUMP_PG_FILE = "dump.pgdump";
const DUMP_MARKER = Buffer.from("Dump completed");
const PG_MAGIC = Buffer.from("PGDMP");
export const RCLONE_NET = [
  "--retries",
  "2",
  "--low-level-retries",
  "2",
  "--contimeout",
  "15s",
];

export interface Target {
  every: string;
  at: string;
  cadence: Cadence;
  retention: Retention;
}

export type Side = "local" | "s3";

export interface Hooks {
  progress?: (step: string) => void;
}

function quoteDefaults(value: string | number): string {
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function mysqlDefaultsFile(config: MysqlConfig): Buffer {
  const lines = [
    "[client]",
    `host=${quoteDefaults(config.host || "localhost")}`,
    `user=${quoteDefaults(config.user)}`,
    `password=${quoteDefaults(secret(config.password_env))}`,
  ];
  if (config.port) lines.push(`port=${config.port}`);
  return Buffer.from(`${lines.join("\n")}\n`);
}

export function postgresRemote(argv: string[]): string {
  return shellQuote(["sh", "-c", PG_PASSWORD_SHELL, "sh", ...argv]);
}

export function postgresStdin(config: PostgresConfig): Buffer {
  return Buffer.from(`${secret(config.password_env)}\n`);
}

export function postgresConnection(config: PostgresConfig): string[] {
  return [
    "-h",
    config.host || "localhost",
    ...(config.port ? ["-p", String(config.port)] : []),
    "-U",
    config.user,
    config.database,
  ];
}

export function rcloneEnv(connection: S3Connection): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RCLONE_S3_PROVIDER: connection.provider || "Other",
    RCLONE_S3_ENDPOINT: connection.endpoint,
    RCLONE_S3_ACCESS_KEY_ID: secret(connection.access_key_env),
    RCLONE_S3_SECRET_ACCESS_KEY: secret(connection.secret_key_env),
  };
  if (connection.region) env.RCLONE_S3_REGION = connection.region;
  return env;
}

export function sourceConnection(source: S3Source): S3Connection {
  return {
    endpoint: source.endpoint,
    region: source.region,
    provider: source.provider,
    access_key_env: source.access_key_env,
    secret_key_env: source.secret_key_env,
  };
}

export function sshSource(config: LoadedConfig, task: Task): SshSource {
  const source = config.projects[task.project]?.sources[task.source];
  if (!source || source.type !== "ssh") {
    throw new JobError(`у задачи ${task.project}/${task.name} нет SSH-источника`);
  }
  return source;
}

export function s3Source(config: LoadedConfig, task: Task): S3Source {
  const source = config.projects[task.project]?.sources[task.source];
  if (!source || source.type !== "s3") {
    throw new JobError(`у задачи ${task.project}/${task.name} нет S3-источника`);
  }
  return source;
}

export function sourceRemote(source: S3Source): string {
  return `:s3:${source.bucket}`;
}

export function targetRemote(config: LoadedConfig, ...parts: string[]): string {
  const target = config.settings.s3_target;
  if (!target) throw new JobError("в settings.yaml нет s3_target");
  const { bucket } = resolveS3Target(target);
  const suffix = parts.filter(Boolean).join("/");
  return `:s3:${bucket}${suffix ? `/${suffix}` : ""}`;
}

function bwRsync(config: LoadedConfig): string[] {
  const kib = kibPerSec(config.settings.bandwidth_limit_mbit);
  return kib ? [`--bwlimit=${kib}`] : [];
}

function bwRclone(config: LoadedConfig): string[] {
  const kib = kibPerSec(config.settings.bandwidth_limit_mbit);
  return kib ? ["--bwlimit", `${kib}k`] : [];
}

function rcloneSyncOptions(config: LoadedConfig): string[] {
  return [
    ...RCLONE_NET,
    ...bwRclone(config),
    "--transfers",
    "4",
    "--max-delete",
    String(config.settings.max_delete),
  ];
}

function prepare(config: LoadedConfig, task: Task, target: Target, slot: Date) {
  const { localRoot } = pathsOf(config.settings);
  const root = taskRoot(localRoot, task);
  const freqDir = path.join(root, SNAPSHOT_DIR);
  fs.mkdirSync(freqDir, { recursive: true });
  for (const dir of [SNAPSHOT_DIR, ...FREQS]) cleanPartials(path.join(root, dir));
  const stamp = stampOf(slot);
  return {
    root,
    stamp,
    final: path.join(freqDir, stamp),
    partial: path.join(freqDir, `.${stamp}.partial`),
  };
}

/** Локальный retention; неотгруженный в S3 снимок не удаляем. */
function pruneLocal(
  task: Task,
  target: Target,
  root: string,
): void {
  const protect = task.s3 ? newestUnshipped(root)?.path : undefined;
  prune(root, target.retention, {
    protect: protect ? (snapshot) => snapshot.path === protect : undefined,
  });
}

async function localFiles(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = sshSource(config, task);
  const { root, final, partial, stamp } = prepare(config, task, target, slot);
  const previous = latestSnapshot(root, final);

  const args = ["rsync", "-a", "--numeric-ids", ...bwRsync(config)];
  for (const pattern of task.exclude) args.push("--exclude", pattern);
  if (previous) args.push(`--link-dest=${previous.path}`);
  args.push(
    "-e",
    rsyncSsh(client),
    `${client.user}@${client.host}:${(task.path ?? "").replace(/\/+$/, "")}/`,
    `${partial}/`,
  );

  hooks.progress?.("rsync");
  ensureSshTooling(client);
  await runAsync(args, { okCodes: [0, 24], env: sshEnv(client) });
  publish(partial, final, {
    kind: "files",
    source: task.path,
    base: previous?.stamp,
    createdAt: slot.toISOString(),
  });
  pruneLocal(task, target, root);
  return `${SNAPSHOT_DIR}/${stamp}`;
}

function lastBytes(current: Buffer, chunk: Buffer, limit = 512): Buffer {

  const combined = Buffer.concat([current, chunk]);
  return combined.length > limit ? combined.subarray(combined.length - limit) : combined;
}

async function streamDump(
  config: LoadedConfig,
  client: SshSource,
  tool: string,
  remote: string,
  input: Buffer,
  outFile: string,
  compress: boolean,
  hooks: Hooks,
): Promise<{ head: Buffer; tail: Buffer }> {
  const argv = sshArgv(client, remote);
  ensureSshTooling(client);
  const child = spawn(argv[0], argv.slice(1), {
    stdio: ["pipe", "pipe", "pipe"],
    env: sshEnv(client),
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(input);

  const stderrChunks: Buffer[] = [];
  let stderrSize = 0;
  child.stderr.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk);
    stderrSize += chunk.length;
    while (stderrSize > 8192 && stderrChunks.length > 1) {
      stderrSize -= stderrChunks.shift()!.length;
    }
  });

  const exit = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });

  const out = fs.createWriteStream(outFile);
  const gzip = compress ? createGzip({ level: 6 }) : null;
  gzip?.pipe(out);
  const sink = gzip ?? out;

  const throttle = new Throttle(bytesPerSec(config.settings.bandwidth_limit_mbit));
  let head: Buffer = Buffer.alloc(0);
  let tail: Buffer = Buffer.alloc(0);
  hooks.progress?.("dump");

  for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
    if (head.length < PG_MAGIC.length) head = Buffer.concat([head, chunk]);
    sink.write(chunk);
    tail = lastBytes(tail, chunk);
    await throttle.consume(chunk.length);
  }
  sink.end();
  await finished(out);

  const code = await exit;
  if (code !== 0) {
    const message = Buffer.concat(stderrChunks).toString("utf8").trim().slice(-800);
    throw new JobError(`${tool} завершился с кодом ${code}: ${message}`);
  }
  return { head, tail };
}

async function localMysql(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = sshSource(config, task);
  const mysql = task.mysql;
  if (!mysql) throw new JobError("не задан блок mysql");
  const { root, final, partial, stamp } = prepare(config, task, target, slot);
  fs.mkdirSync(partial, { recursive: true });

  const ignored = task.exclude.map((table) =>
    `--ignore-table=${table.includes(".") ? table : `${mysql.database}.${table}`}`,
  );
  const remote = shellQuote([...MYSQL_DUMP, ...ignored, mysql.database]);
  const { tail } = await streamDump(
    config,
    client,
    "mysqldump",
    remote,
    mysqlDefaultsFile(mysql),
    path.join(partial, DUMP_FILE),
    true,
    hooks,
  );
  if (!tail.includes(DUMP_MARKER)) {
    throw new JobError("дамп неполный: нет маркера 'Dump completed' в конце");
  }

  publish(partial, final, {
    kind: "mysql",
    database: mysql.database,
    createdAt: slot.toISOString(),
  });
  pruneLocal(task, target, root);
  return `${SNAPSHOT_DIR}/${stamp}`;
}

async function localPostgres(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = sshSource(config, task);
  const pg = task.postgres;
  if (!pg) throw new JobError("не задан блок postgres");
  const { root, final, partial, stamp } = prepare(config, task, target, slot);
  fs.mkdirSync(partial, { recursive: true });

  const excluded = task.exclude.map((table) => `--exclude-table=${table}`);
  const remote = postgresRemote([...PG_DUMP, ...excluded, ...postgresConnection(pg)]);
  const { head } = await streamDump(
    config,
    client,
    "pg_dump",
    remote,
    postgresStdin(pg),
    path.join(partial, DUMP_PG_FILE),
    false,
    hooks,
  );
  if (!head.subarray(0, PG_MAGIC.length).equals(PG_MAGIC)) {
    throw new JobError("дамп неполный: нет заголовка pg_dump");
  }

  publish(partial, final, {
    kind: "postgres",
    database: pg.database,
    createdAt: slot.toISOString(),
  });
  pruneLocal(task, target, root);
  return `${SNAPSHOT_DIR}/${stamp}`;
}

async function localMirror(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const source = s3Source(config, task);
  const dest = mirrorRoot(pathsOf(config.settings).localRoot, task);
  fs.mkdirSync(dest, { recursive: true });
  hooks.progress?.("sync");
  await runAsync(
    ["rclone", "sync", sourceRemote(source), dest, ...rcloneSyncOptions(config)],
    { env: rcloneEnv(sourceConnection(source)) },
  );

  const { root, final, partial, stamp } = prepare(config, task, target, slot);
  hooks.progress?.("snapshot");
  await runAsync(
    [
      "rsync",
      "-a",
      "--numeric-ids",
      `--link-dest=${dest}`,
      `${dest}/`,
      `${partial}/`,
    ],
    { okCodes: [0, 24] },
  );
  publish(partial, final, {
    kind: "mirror",
    source: sourceRemote(source),
    base: "mirror",
    createdAt: slot.toISOString(),
  });
  pruneLocal(task, target, root);
  return `${SNAPSHOT_DIR}/${stamp}`;
}

async function uploadFile(
  config: LoadedConfig,
  localFile: string,
  remote: string,
): Promise<void> {
  const target = config.settings.s3_target;
  if (!target) throw new JobError("в settings.yaml нет s3_target");
  await runAsync(
    ["rclone", "copyto", localFile, remote, ...RCLONE_NET, ...bwRclone(config)],
    { env: rcloneEnv(resolveS3Target(target)) },
  );
}

const ARCHIVE_RE = /\.(tar\.gz|sql\.gz|pgdump)$/;

async function pruneRemote(
  config: LoadedConfig,
  task: Task,
  retention: Retention,
): Promise<void> {
  const target = config.settings.s3_target;
  if (!target) return;
  if (!Object.values(retention).some((value) => value > 0)) return;
  const folder = targetRemote(config, task.project, task.name);
  const env = rcloneEnv(resolveS3Target(target));
  const listing = await runAsync(
    ["rclone", "lsjson", folder, "--files-only", ...RCLONE_NET],
    { env, okCodes: [0, 3] },
  );
  let items: Array<{ Name: string }>;
  try {
    items = JSON.parse(listing.stdout.toString("utf8") || "[]") as Array<{
      Name: string;
    }>;
  } catch {
    items = [];
  }
  const entries = items
    .filter((item) => ARCHIVE_RE.test(item.Name))
    .map((item) => {
      const createdAt = parseStamp(item.Name.replace(ARCHIVE_RE, ""));
      return createdAt ? { name: item.Name, createdAt } : null;
    })
    .filter(
      (entry): entry is { name: string; createdAt: Date } => entry !== null,
    );
  const keep = keepByRetention(entries, retention, new Date());
  for (const entry of entries) {
    if (keep.has(entry)) continue;
    await runAsync(
      ["rclone", "deletefile", `${folder}/${entry.name}`, ...RCLONE_NET],
      { env },
    );
  }
}

async function uploadArchive(
  config: LoadedConfig,
  task: Task,
  _target: Target,
  _slot: Date,
  hooks: Hooks,
): Promise<string> {
  const { localRoot, tmpDir } = pathsOf(config.settings);
  const snapshot = latestSnapshot(taskRoot(localRoot, task));
  if (!snapshot) throw new JobError("нет локальных снимков для загрузки");

  const stamp = stampOf(snapshot.createdAt);
  if (snapshot.meta.shipped) {
    hooks.progress?.("prune");
    await pruneRemote(config, task, _target.retention);
    return `${stamp}.tar.gz уже в S3 (снимок ${snapshot.stamp})`;
  }
  fs.mkdirSync(tmpDir, { recursive: true });
  const prefix = `${task.project}-${task.name}-`;
  for (const entry of fs.readdirSync(tmpDir)) {
    if (entry.startsWith(prefix) && entry.endsWith(".tar.gz")) {
      fs.rmSync(path.join(tmpDir, entry), { force: true });
    }
  }
  const archive = path.join(tmpDir, `${prefix}${stamp}.tar.gz`);
  try {
    hooks.progress?.("tar");
    await runAsync(["tar", "-czf", archive, "-C", snapshot.path, "."]);
    hooks.progress?.("upload");
    await uploadFile(
      config,
      archive,
      targetRemote(config, task.project, task.name, `${stamp}.tar.gz`),
    );
  } finally {
    fs.rmSync(archive, { force: true });
  }
  markShipped(snapshot.path);
  hooks.progress?.("prune");
  await pruneRemote(config, task, _target.retention);
  return `${stamp}.tar.gz из снимка ${snapshot.stamp}`;
}

async function uploadDump(
  config: LoadedConfig,
  task: Task,
  target: Target,
  _slot: Date,
  hooks: Hooks,
  file: string,
  ext: string,
): Promise<string> {
  const { localRoot } = pathsOf(config.settings);
  const snapshot = latestSnapshot(taskRoot(localRoot, task));
  if (!snapshot) throw new JobError("нет локальных снимков для загрузки");
  const stamp = stampOf(snapshot.createdAt);
  if (snapshot.meta.shipped) {
    hooks.progress?.("prune");
    await pruneRemote(config, task, target.retention);
    return `${stamp}${ext} уже в S3 (снимок ${snapshot.stamp})`;
  }
  hooks.progress?.("upload");
  await uploadFile(
    config,
    path.join(snapshot.path, file),
    targetRemote(config, task.project, task.name, `${stamp}${ext}`),
  );
  markShipped(snapshot.path);
  hooks.progress?.("prune");
  await pruneRemote(config, task, target.retention);
  return `${stamp}${ext} из снимка ${snapshot.stamp}`;
}

function uploadMysql(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  return uploadDump(config, task, target, slot, hooks, DUMP_FILE, ".sql.gz");
}

function uploadPostgres(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  return uploadDump(config, task, target, slot, hooks, DUMP_PG_FILE, ".pgdump");
}

type Handler = (
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
) => Promise<string>;

const HANDLERS: Record<string, Handler> = {
  "local/files": localFiles,
  "local/mysql": localMysql,
  "local/postgres": localPostgres,
  "local/s3": localMirror,
  "s3/files": uploadArchive,
  "s3/mysql": uploadMysql,
  "s3/postgres": uploadPostgres,
  "s3/s3": uploadArchive,
};

export function execute(
  config: LoadedConfig,
  task: Task,
  side: Side,
  target: Target,
  slot: Date,
  hooks: Hooks = {},
): Promise<string> {
  const handler = HANDLERS[`${side}/${task.type}`];
  if (!handler) {
    return Promise.reject(
      new JobError(`нет обработчика для ${side}/${task.type}`),
    );
  }
  return handler(config, task, target, slot, hooks);
}
