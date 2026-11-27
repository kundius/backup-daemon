import fs from "node:fs";
import path from "node:path";

import {
  FREQS,
  keepByRetention,
  parseStamp,
  type Freq,
  type Retention,
} from "../../shared/schedule.ts";

export const META_FILE = "meta.json";
export const SNAPSHOT_DIR = "snapshots";

export interface SnapshotMeta {
  createdAt?: string;
  kind?: string;
  source?: string;
  database?: string;
  base?: string;
  shipped?: string;
  [key: string]: unknown;
}

export interface Snapshot {
  path: string;
  freq?: Freq;
  stamp: string;
  createdAt: Date;
  meta: SnapshotMeta;
}

export function readMeta(dir: string): SnapshotMeta | null {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(dir, META_FILE), "utf8"),
    ) as SnapshotMeta;
  } catch {
    return null;
  }
}

function readSnapshot(dir: string, name: string, freq?: Freq): Snapshot | null {
  if (name.startsWith(".")) return null;
  const snapPath = path.join(dir, name);
  if (!fs.statSync(snapPath).isDirectory()) return null;
  const meta = readMeta(snapPath);
  const createdAt =
    (meta?.createdAt ? new Date(meta.createdAt) : null) ?? parseStamp(name);
  if (!createdAt || Number.isNaN(createdAt.getTime())) return null;
  return { path: snapPath, freq, stamp: name, createdAt, meta: meta ?? {} };
}

export function listSnapshots(taskRoot: string, freq?: Freq): Snapshot[] {
  const found: Snapshot[] = [];
  if (!fs.existsSync(taskRoot)) return found;

  const dirs: Array<{ dir: string; freq?: Freq }> = [];
  for (const name of FREQS) {
    if (freq && name !== freq) continue;
    const dir = path.join(taskRoot, name);
    if (fs.existsSync(dir)) dirs.push({ dir, freq: name });
  }
  if (!freq) {
    const dir = path.join(taskRoot, SNAPSHOT_DIR);
    if (fs.existsSync(dir)) dirs.push({ dir, freq: undefined });
  }

  for (const { dir, freq: legacyFreq } of dirs) {
    for (const entry of fs.readdirSync(dir)) {
      const snapshot = readSnapshot(dir, entry, legacyFreq);
      if (snapshot) found.push(snapshot);
    }
  }

  return found.sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() ||
      b.stamp.localeCompare(a.stamp),
  );
}

export function latestSnapshot(
  taskRoot: string,
  excludePath?: string,
): Snapshot | null {
  return (
    listSnapshots(taskRoot).find((snap) => snap.path !== excludePath) ?? null
  );
}

export function newestUnshipped(taskRoot: string): Snapshot | null {
  return listSnapshots(taskRoot).find((snap) => !snap.meta.shipped) ?? null;
}

export function publish(
  partial: string,
  final: string,
  meta: SnapshotMeta,
): void {
  const record: SnapshotMeta = {
    createdAt: new Date().toISOString(),
    ...meta,
  };
  fs.writeFileSync(
    path.join(partial, META_FILE),
    JSON.stringify(record, null, 2),
    "utf8",
  );
  fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(partial, final);
}

export function markShipped(snapshotPath: string, at = new Date()): void {
  const meta = readMeta(snapshotPath) ?? {};
  const record: SnapshotMeta = { ...meta, shipped: at.toISOString() };
  fs.writeFileSync(
    path.join(snapshotPath, META_FILE),
    JSON.stringify(record, null, 2),
    "utf8",
  );
}

export interface PruneOptions {
  now?: Date;
  /** Не удалять снимок, даже если он не попал в retention. */
  protect?: (snapshot: Snapshot) => boolean;
}

/** Удаляет снимки вне политики; самый новый не удаляется никогда. */
export function prune(
  taskRoot: string,
  retention: Retention,
  options: PruneOptions = {},
): void {
  const now = options.now ?? new Date();
  const snapshots = listSnapshots(taskRoot);
  if (!snapshots.length) return;
  const keep = keepByRetention(snapshots, retention, now);
  const newest = snapshots[0];
  for (const snapshot of snapshots) {
    if (snapshot === newest || keep.has(snapshot)) continue;
    if (options.protect?.(snapshot)) continue;
    fs.rmSync(snapshot.path, { recursive: true, force: true });
  }
}

export function cleanPartials(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (entry.startsWith(".") && entry.endsWith(".partial")) {
      fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    }
  }
}
