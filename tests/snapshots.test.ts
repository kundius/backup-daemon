import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  SNAPSHOT_DIR,
  cleanPartials,
  latestSnapshot,
  listSnapshots,
  markShipped,
  prune,
  publish,
} from "../src/engine/snapshots.ts";
import type { Retention } from "../shared/schedule.ts";

let tmp: string;
let root: string;

function retention(overrides: Partial<Retention> = {}): Retention {
  return {
    last: 0,
    hours: 0,
    days: 0,
    weeks: 0,
    months: 0,
    quarters: 0,
    ...overrides,
  };
}

function make(dir: string, stamp: string, createdAt: Date): string {
  const target = path.join(root, dir);
  fs.mkdirSync(target, { recursive: true });
  const partial = path.join(target, `.${stamp}.partial`);
  fs.mkdirSync(partial, { recursive: true });
  fs.writeFileSync(path.join(partial, "data.txt"), stamp);
  const final = path.join(target, stamp);
  publish(partial, final, {
    kind: "files",
    createdAt: createdAt.toISOString(),
  });
  return final;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backup-snap-"));
  root = path.join(tmp, "task");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("снимки", () => {
  it("видит новые и старые снимки, последний — по createdAt", () => {
    make("daily", "2026-11-10", new Date("2026-11-10T03:30:00"));
    const newest = make(SNAPSHOT_DIR, "2026-11-11T03-30-00", new Date("2026-11-11T03:30:00"));
    expect(latestSnapshot(root)?.path).toBe(newest);
    expect(latestSnapshot(root, newest)?.stamp).toBe("2026-11-10");
    expect(listSnapshots(root)).toHaveLength(2);
  });

  it("незавершённый снимок не виден", () => {
    make(SNAPSHOT_DIR, "2026-11-10T03-30-00", new Date("2026-11-10T03:30:00"));
    fs.mkdirSync(path.join(root, SNAPSHOT_DIR, ".2026-11-11T03-30-00.partial"));
    expect(listSnapshots(root).map((snap) => snap.stamp)).toEqual([
      "2026-11-10T03-30-00",
    ]);
  });

  it("prune оставляет окно последних дней", () => {
    for (const day of [10, 11, 12]) {
      make(SNAPSHOT_DIR, `2026-11-${day}T03-30-00`, new Date(`2026-11-${day}T03:30:00`));
    }
    prune(root, retention({ days: 2 }), { now: new Date("2026-11-12T12:00:00") });
    expect(
      listSnapshots(root)
        .map((snap) => snap.stamp)
        .sort(),
    ).toEqual(["2026-11-11T03-30-00", "2026-11-12T03-30-00"]);
  });

  it("prune не трогает защищённые и самый новый", () => {
    const old = make(SNAPSHOT_DIR, "2025-01-01T03-30-00", new Date("2025-01-01T03:30:00"));
    make(SNAPSHOT_DIR, "2025-01-02T03-30-00", new Date("2025-01-02T03:30:00"));
    const newest = make(SNAPSHOT_DIR, "2025-01-03T03-30-00", new Date("2025-01-03T03:30:00"));
    prune(root, retention(), {
      now: new Date("2026-11-12T12:00:00"),
      protect: (snap) => snap.path === old,
    });
    expect(fs.existsSync(old)).toBe(true);
    expect(fs.existsSync(newest)).toBe(true);
    expect(listSnapshots(root)).toHaveLength(2);
  });

  it("markShipped отмечает снимок", () => {
    const dir = make(SNAPSHOT_DIR, "2026-11-12T03-30-00", new Date("2026-11-12T03:30:00"));
    markShipped(dir, new Date("2026-11-12T05:00:00"));
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    expect(meta.shipped).toBe(new Date("2026-11-12T05:00:00").toISOString());
  });

  it("при одинаковом createdAt выигрывает более свежая метка", () => {
    const same = new Date("2026-11-19T03:30:00");
    make(SNAPSHOT_DIR, "2026-11-18T03-30-00", same);
    make(SNAPSHOT_DIR, "2026-11-19T03-30-00", same);
    expect(listSnapshots(root).map((snap) => snap.stamp)).toEqual([
      "2026-11-19T03-30-00",
      "2026-11-18T03-30-00",
    ]);
  });

  it("чистит незавершённые", () => {
    const dir = path.join(root, SNAPSHOT_DIR);
    fs.mkdirSync(path.join(dir, ".2026-11-12.partial"), { recursive: true });
    cleanPartials(dir);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
