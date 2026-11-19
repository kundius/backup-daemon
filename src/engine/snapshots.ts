import fs from "node:fs";
import path from "node:path";

import { FREQS, type Freq } from "../../shared/schedule.ts";

export const META_FILE = "meta.json";

export interface SnapshotMeta {
  createdAt?: string;
  kind?: string;
  source?: string;
  database?: string;
  base?: string;
  [key: string]: unknown;
}

export interface Snapshot {
  path: string;
  freq: Freq;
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

export function listSnapshots(taskRoot: string, freq?: Freq): Snapshot[] {
  const found: Snapshot[] = [];
  if (!fs.existsSync(taskRoot)) return found;
  for (const entry of fs.readdirSync(taskRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!(FREQS as readonly string[]).includes(entry.name)) continue;
    if (freq && entry.name !== freq) continue;
    const freqDir = path.join(taskRoot, entry.name);
    for (const snap of fs.readdirSync(freqDir, { withFileTypes: true })) {
      if (!snap.isDirectory() || snap.name.startsWith(".")) continue;
      const snapPath = path.join(freqDir, snap.name);
      const meta = readMeta(snapPath);
      if (!meta?.createdAt) continue;
      found.push({
        path: snapPath,
        freq: entry.name as Freq,
        stamp: snap.name,
        createdAt: new Date(meta.createdAt),
        meta,
      });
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

export function prune(taskRoot: string, freq: Freq, keep: number): void {
  for (const snap of listSnapshots(taskRoot, freq).slice(keep)) {
    fs.rmSync(snap.path, { recursive: true, force: true });
  }
}

export function cleanPartials(freqDir: string): void {
  if (!fs.existsSync(freqDir)) return;
  for (const entry of fs.readdirSync(freqDir)) {
    if (entry.startsWith(".") && entry.endsWith(".partial")) {
      fs.rmSync(path.join(freqDir, entry), { recursive: true, force: true });
    }
  }
}
