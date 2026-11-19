import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  cleanPartials,
  latestSnapshot,
  listSnapshots,
  prune,
  publish,
} from "../src/engine/snapshots.ts";

let tmp: string;
let root: string;

function make(freq: string, stamp: string, createdAt: Date): string {
  const freqDir = path.join(root, freq);
  fs.mkdirSync(freqDir, { recursive: true });
  const partial = path.join(freqDir, `.${stamp}.partial`);
  fs.mkdirSync(partial, { recursive: true });
  fs.writeFileSync(path.join(partial, "data.txt"), stamp);
  const final = path.join(freqDir, stamp);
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
  it("последний снимок и исключение", () => {
    make("daily", "2026-11-10", new Date("2026-11-10T03:30:00"));
    const newest = make("daily", "2026-11-11", new Date("2026-11-11T03:30:00"));
    expect(latestSnapshot(root)?.path).toBe(newest);
    expect(latestSnapshot(root, newest)?.path).not.toBe(newest);
  });

  it("незавершённый снимок не виден", () => {
    make("daily", "2026-11-10", new Date("2026-11-10T03:30:00"));
    fs.mkdirSync(path.join(root, "daily", ".2026-11-11.partial"));
    expect(listSnapshots(root).map((snap) => snap.stamp)).toEqual(["2026-11-10"]);
  });

  it("prune оставляет самые новые", () => {
    for (const day of [10, 11, 12]) {
      make("daily", `2026-11-${day}`, new Date(`2026-11-${day}T03:30:00`));
    }
    prune(root, "daily", 2);
    expect(
      listSnapshots(root, "daily")
        .map((snap) => snap.stamp)
        .sort(),
    ).toEqual(["2026-11-11", "2026-11-12"]);
  });

  it("при одинаковом createdAt выигрывает более свежая метка", () => {
    const same = new Date("2026-11-19T03:30:00");
    make("daily", "2026-11-18", same);
    make("daily", "2026-11-19", same);
    expect(listSnapshots(root, "daily").map((snap) => snap.stamp)).toEqual([
      "2026-11-19",
      "2026-11-18",
    ]);
  });

  it("prune не трогает другие частоты", () => {
    make("daily", "2026-11-12", new Date("2026-11-12T03:30:00"));
    make("weekly", "2026-W45", new Date("2026-11-08T04:00:00"));
    prune(root, "daily", 1);
    expect(listSnapshots(root, "weekly")).toHaveLength(1);
  });

  it("чистит незавершённые", () => {
    const freqDir = path.join(root, "daily");
    fs.mkdirSync(path.join(freqDir, ".2026-11-12.partial"), { recursive: true });
    cleanPartials(freqDir);
    expect(fs.readdirSync(freqDir)).toEqual([]);
  });
});
