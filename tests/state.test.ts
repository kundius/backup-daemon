import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseDate, State, type RunRecord } from "../src/engine/state.ts";
import { makeFixture, type Fixture } from "./support.ts";

let fixture: Fixture;
let file: string;

beforeEach(() => {
  fixture = makeFixture();
  file = path.join(fixture.stateDir, "state.json");
  fs.mkdirSync(fixture.stateDir, { recursive: true });
});

afterEach(() => fixture.cleanup());

function run(finishedAt: string, result: "ok" | "error" = "ok"): RunRecord {
  return {
    startedAt: finishedAt,
    finishedAt,
    result,
    durationMs: 1000,
    error: result === "error" ? "сбой" : undefined,
  };
}

describe("parseDate", () => {
  it("возвращает Date или null", () => {
    expect(parseDate("2026-11-01T03:00:00.000Z")?.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(parseDate(undefined)).toBeNull();
    expect(parseDate("")).toBeNull();
  });
});

describe("State", () => {
  it("пустой файл даёт пустое состояние", () => {
    const state = new State(file);
    expect(state.get("a")).toEqual({});
    expect(state.all()).toEqual({});
  });

  it("сохраняет поля и переживает перезапуск", () => {
    const state = new State(file);
    state.update("site/daily", { last_success: "2026-11-01", attempts: 2 });
    const again = new State(file);
    expect(again.get("site/daily")).toEqual({ last_success: "2026-11-01", attempts: 2 });
  });

  it("мигрирует старые ключи с частотой", () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        jobs: {
          "site/local/daily": {
            last_success: "2026-11-18T03:00:00.000Z",
            last_success_at: "2026-11-18T03:05:00.000Z",
            runs: [run("2026-11-18T03:05:00.000Z")],
          },
          "site/local/weekly": {
            last_success: "2026-11-17T03:00:00.000Z",
            last_success_at: "2026-11-17T03:05:00.000Z",
            runs: [run("2026-11-17T03:05:00.000Z")],
          },
          "other/s3/monthly": {
            last_success: "2026-11-01T03:00:00.000Z",
          },
        },
      }),
    );
    const state = new State(file);
    expect(state.get("site/local").last_success).toBe("2026-11-18T03:00:00.000Z");
    expect(state.get("site/local").runs).toHaveLength(2);
    expect(state.get("other/s3").last_success).toBe("2026-11-01T03:00:00.000Z");
    expect(state.all()).not.toHaveProperty("site/local/daily");
  });

  it("null и undefined удаляют поле", () => {
    const state = new State(file);
    state.update("k", { attempts: 2, last_error: "x" });
    state.update("k", { attempts: null, last_error: undefined });
    expect(state.get("k")).toEqual({});
  });

  it("возвращает копии, а не внутренние объекты", () => {
    const state = new State(file);
    state.update("k", { attempts: 1 });
    state.get("k").attempts = 99;
    expect(state.get("k").attempts).toBe(1);
  });

  it("повреждённый JSON читается как пустое состояние", () => {
    fs.writeFileSync(file, "{не json");
    expect(new State(file).all()).toEqual({});
  });

  it("файл без поля jobs читается как пустое состояние", () => {
    fs.writeFileSync(file, JSON.stringify({ other: 1 }));
    expect(new State(file).all()).toEqual({});
  });

  it("хранит не больше 50 запусков на задачу", () => {
    const state = new State(file);
    for (let i = 0; i < 55; i += 1) {
      state.addRun("k", run(new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()));
    }
    expect(state.get("k").runs).toHaveLength(50);
  });

  it("recentRuns отдаёт свежие запуски всех задач по убыванию", () => {
    const state = new State(file);
    state.addRun("a", run("2026-01-01T00:00:00.000Z"));
    state.addRun("b", run("2026-01-03T00:00:00.000Z", "error"));
    state.addRun("a", run("2026-01-02T00:00:00.000Z"));
    const recent = state.recentRuns(2);
    expect(recent.map((item) => item.key)).toEqual(["b", "a"]);
    expect(recent[0].result).toBe("error");
  });

  it("записывает файл атомарно через tmp-файл", () => {
    const state = new State(file);
    state.update("k", { attempts: 1 });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).jobs.k.attempts).toBe(1);
  });
});
