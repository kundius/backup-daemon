import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import { createGzip } from "node:zlib";

import {
  STAMP_PATTERNS,
  slotStamp,
  type Freq,
  type Schedule,
} from "../../shared/schedule.ts";
import type {
  MysqlConfig,
  S3Client,
  S3Target,
  SshClient,
  Task,
} from "../../shared/schemas.ts";
import { pathsOf, type LoadedConfig } from "../config/load.ts";
import { secret } from "../config/secrets.ts";
import { mirrorRoot, taskRoot } from "./paths.ts";
import { cleanPartials, latestSnapshot, prune, publish } from "./snapshots.ts";
import {
  JobError,
  Throttle,
  bytesPerSec,
  kibPerSec,
  rsyncSsh,
  runAsync,
  shellQuote,
  sshArgv,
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

export const DUMP_FILE = "dump.sql.gz";
const DUMP_MARKER = Buffer.from("Dump completed");
export const RCLONE_NET = [
  "--retries",
  "2",
  "--low-level-retries",
  "2",
  "--contimeout",
  "15s",
];

export interface Target {
  freq: Freq;
  schedule: Schedule;
  at: string;
  keep?: number;
}

/** Имя объекта в S3: метка частоты плюс расширение архива. */
export function archivePattern(freq: Freq): RegExp {
  const base = STAMP_PATTERNS[freq].source.replace(/^\^/, "").replace(/\$$/, "");
  return new RegExp(`^${base}\\.(tar\\.gz|sql\\.gz)$`);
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

export function rcloneEnv(target: S3Client | S3Target): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RCLONE_S3_PROVIDER: target.provider || "Other",
    RCLONE_S3_ENDPOINT: target.endpoint,
    RCLONE_S3_ACCESS_KEY_ID: secret(target.access_key_env),
    RCLONE_S3_SECRET_ACCESS_KEY: secret(target.secret_key_env),
  };
  if (target.region) env.RCLONE_S3_REGION = target.region;
  return env;
}

export function sourceRemote(target: S3Client): string {
  const prefix = (target.prefix ?? "").replace(/^\/+|\/+$/g, "");
  return `:s3:${target.bucket}${prefix ? `/${prefix}` : ""}`;
}

export function targetRemote(config: LoadedConfig, ...parts: string[]): string {
  const target = config.settings.s3_target;
  if (!target) throw new JobError("в settings.yaml нет s3_target");
  const prefix = (target.prefix ?? "").replace(/^\/+|\/+$/g, "");
  const suffix = parts.filter(Boolean).join("/");
  return `:s3:${target.bucket}/${[prefix, suffix].filter(Boolean).join("/")}`;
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
  const freqDir = path.join(root, target.freq);
  fs.mkdirSync(freqDir, { recursive: true });
  cleanPartials(freqDir);
  const stamp = slotStamp(target.freq, slot);
  return {
    root,
    stamp,
    final: path.join(freqDir, stamp),
    partial: path.join(freqDir, `.${stamp}.partial`),
  };
}

async function localFiles(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = config.clients[task.client] as SshClient;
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
  await runAsync(args, { okCodes: [0, 24] });
  publish(partial, final, {
    kind: "files",
    source: task.path,
    base: previous?.stamp,
  });
  prune(root, target.freq, target.keep ?? 1);
  return `${target.freq}/${stamp}`;
}

function lastBytes(current: Buffer, chunk: Buffer, limit = 512): Buffer {

  const combined = Buffer.concat([current, chunk]);
  return combined.length > limit ? combined.subarray(combined.length - limit) : combined;
}

async function localMysql(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = config.clients[task.client] as SshClient;
  const mysql = task.mysql;
  if (!mysql) throw new JobError("не задан блок mysql");
  const { root, final, partial, stamp } = prepare(config, task, target, slot);
  fs.mkdirSync(partial, { recursive: true });

  const remote = shellQuote([...MYSQL_DUMP, mysql.database]);
  const argv = sshArgv(client, remote);
  const child = spawn(argv[0], argv.slice(1), {
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(mysqlDefaultsFile(mysql));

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

  const outFile = path.join(partial, DUMP_FILE);
  const gzip = createGzip({ level: 6 });
  const out = fs.createWriteStream(outFile);
  gzip.pipe(out);

  const throttle = new Throttle(bytesPerSec(config.settings.bandwidth_limit_mbit));
  let tail: Buffer = Buffer.alloc(0);
  hooks.progress?.("dump");

  for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
    gzip.write(chunk);
    tail = lastBytes(tail, chunk);
    await throttle.consume(chunk.length);
  }
  gzip.end();
  await finished(out);

  const code = await exit;
  if (code !== 0) {
    const message = Buffer.concat(stderrChunks).toString("utf8").trim().slice(-800);
    throw new JobError(`mysqldump завершился с кодом ${code}: ${message}`);
  }
  if (!tail.includes(DUMP_MARKER)) {
    throw new JobError("дамп неполный: нет маркера 'Dump completed' в конце");
  }

  publish(partial, final, { kind: "mysql", database: mysql.database });
  prune(root, target.freq, target.keep ?? 1);
  return `${target.freq}/${stamp}`;
}

async function mirrorPull(
  config: LoadedConfig,
  task: Task,
  _target: Target,
  _slot: Date,
  hooks: Hooks,
): Promise<string> {
  const client = config.clients[task.client] as S3Client;
  const dest = mirrorRoot(pathsOf(config.settings).localRoot, task);
  fs.mkdirSync(dest, { recursive: true });
  hooks.progress?.("sync");
  await runAsync(
    ["rclone", "sync", sourceRemote(client), dest, ...rcloneSyncOptions(config)],
    { env: rcloneEnv(client) },
  );
  return "локальное зеркало обновлено";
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
    { env: rcloneEnv(target) },
  );
}

async function pruneRemote(
  config: LoadedConfig,
  task: Task,
  freq: Freq,
  keep: number | undefined,
): Promise<void> {
  if (!keep) return;
  const target = config.settings.s3_target;
  if (!target) return;
  const folder = targetRemote(config, task.client, task.name, freq);
  const env = rcloneEnv(target);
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
  const pattern = archivePattern(freq);
  const names = items
    .map((item) => item.Name)
    .filter((name) => pattern.test(name))
    .sort();
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    await runAsync(["rclone", "deletefile", `${folder}/${name}`, ...RCLONE_NET], {
      env,
    });
  }
}

async function uploadFiles(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const { localRoot, tmpDir } = pathsOf(config.settings);
  const snapshot = latestSnapshot(taskRoot(localRoot, task));
  if (!snapshot) throw new JobError("нет локальных снимков для загрузки");

  const stamp = slotStamp(target.freq, slot);
  fs.mkdirSync(tmpDir, { recursive: true });
  for (const entry of fs.readdirSync(tmpDir)) {
    if (entry.startsWith(`${task.name}-`) && entry.endsWith(".tar.gz")) {
      fs.rmSync(path.join(tmpDir, entry), { force: true });
    }
  }
  const archive = path.join(tmpDir, `${task.name}-${stamp}.tar.gz`);
  try {
    hooks.progress?.("tar");
    await runAsync(["tar", "-czf", archive, "-C", snapshot.path, "."]);
    hooks.progress?.("upload");
    await uploadFile(
      config,
      archive,
      targetRemote(
        config,
        task.client,
        task.name,
        target.freq,
        `${stamp}.tar.gz`,
      ),
    );
  } finally {
    fs.rmSync(archive, { force: true });
  }
  hooks.progress?.("prune");
  await pruneRemote(config, task, target.freq, target.keep);
  return `${stamp}.tar.gz из снимка ${snapshot.freq}/${snapshot.stamp}`;
}

async function uploadMysql(
  config: LoadedConfig,
  task: Task,
  target: Target,
  slot: Date,
  hooks: Hooks,
): Promise<string> {
  const { localRoot } = pathsOf(config.settings);
  const snapshot = latestSnapshot(taskRoot(localRoot, task));
  if (!snapshot) throw new JobError("нет локальных снимков для загрузки");
  const stamp = slotStamp(target.freq, slot);
  hooks.progress?.("upload");
  await uploadFile(
    config,
    path.join(snapshot.path, DUMP_FILE),
    targetRemote(
      config,
      task.client,
      task.name,
      target.freq,
      `${stamp}.sql.gz`,
    ),
  );
  hooks.progress?.("prune");
  await pruneRemote(config, task, target.freq, target.keep);
  return `${stamp}.sql.gz из снимка ${snapshot.freq}/${snapshot.stamp}`;
}

async function mirrorPush(
  config: LoadedConfig,
  task: Task,
  _target: Target,
  _slot: Date,
  hooks: Hooks,
): Promise<string> {
  const source = mirrorRoot(pathsOf(config.settings).localRoot, task);
  if (!fs.existsSync(source)) {
    throw new JobError("нет локального зеркала, сначала выполните local-задачу");
  }
  const target = config.settings.s3_target;
  if (!target) throw new JobError("в settings.yaml нет s3_target");
  hooks.progress?.("sync");
  await runAsync(
    [
      "rclone",
      "sync",
      source,
      targetRemote(config, task.client, task.name, "mirror"),
      ...rcloneSyncOptions(config),
    ],
    { env: rcloneEnv(target) },
  );
  return "зеркало загружено в S3";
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
  "local/s3": mirrorPull,
  "s3/files": uploadFiles,
  "s3/mysql": uploadMysql,
  "s3/s3": mirrorPush,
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
