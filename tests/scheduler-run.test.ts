import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadContext, type LoadedConfig } from "../src/config/load.ts";
import { execute } from "../src/engine/jobs.ts";
import { notify } from "../src/engine/notify.ts";
import { Scheduler } from "../src/engine/scheduler.ts";
import { lastSlot } from "../shared/schedule.ts";
import { State } from "../src/engine/state.ts";
import { makeFixture, type Fixture } from "./support.ts";

vi.mock("../src/engine/jobs.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/engine/jobs.ts")>()),
  execute: vi.fn(),
}));

vi.mock("../src/engine/notify.ts", () => ({
  notify: vi.fn(async () => undefined),
}));

const PROJECTS = `
projects:
  site1:
    sources:
      vps:
        type: ssh
        host: site1.example.com
        user: u1
        ssh_key: ~/.ssh/key
    tasks:
      - name: files
        type: files
        source: vps
        path: /home/u1/site1
        local:
          every: 1d
          at: "03:30"
        s3:
          every: 1w
          at: "sun 03:30"
          retention: {last: 0, hours: 0, days: 0, weeks: 2, months: 0, quarters: 0}
`;

const executeMock = vi.mocked(execute);
const notifyMock = vi.mocked(notify);

let fixture: Fixture;
let config: LoadedConfig;
let state: State;
let scheduler: Scheduler | undefined;

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  executeMock.mockReset();
  notifyMock.mockClear();
  fixture = makeFixture({ projects: PROJECTS });
  config = loadContext(fixture.configDir);
  state = new State(`${fixture.stateDir}/state.json`);
});

afterEach(() => {
  scheduler?.stop();
  scheduler = undefined;
  vi.restoreAllMocks();
  fixture.cleanup();
});

function make(): Scheduler {
  scheduler = new Scheduler(config, state);
  return scheduler;
}

const LOCAL = "site1/files/local";
const S3 = "site1/files/s3";

describe("Scheduler: статусы", () => {
  it("строки для каждой стороны и частоты, новые задачи — due", () => {
    const rows = make().rows();
    expect(rows.map((row) => row.key).sort()).toEqual([LOCAL, S3].sort());
    expect(rows.every((row) => row.status === "due")).toBe(true);
    expect(rows[0].lastSuccessAt).toBeNull();
  });

  it("успешная копия за текущий слот — done", () => {
    state.update(LOCAL, {
      last_success: new Date().toISOString(),
      last_success_at: new Date().toISOString(),
    });
    const row = make().rows().find((item) => item.key === LOCAL);
    expect(row?.status).toBe("done");
    expect(row?.lastSuccessAt).not.toBeNull();
  });

  it("счётчики учитывают статусы и ошибки", () => {
    state.update(LOCAL, { last_error: "сбой", pending_slot: null });
    const counts = make().counts();
    expect(counts.total).toBe(2);
    expect(counts.due).toBe(2);
    expect(counts.error).toBe(1);
  });

  it("после max_attempts задача — given_up", () => {
    const s = make();
    const job = s.jobs.find((item) => item.key === LOCAL)!;
    const slot = lastSlot(job.target.cadence, new Date());
    state.update(LOCAL, {
      pending_slot: slot.toISOString(),
      attempts: 3,
      next_attempt: new Date(Date.now() + 3600_000).toISOString(),
      last_error: "сбой",
    });
    const row = make().rows().find((item) => item.key === LOCAL);
    expect(row?.status).toBe("given_up");
  });

  it("history раскладывает запуски по дням", () => {
    const today = new Date().toISOString();
    state.addRun(LOCAL, { startedAt: today, finishedAt: today, result: "ok", durationMs: 1 });
    state.addRun(S3, { startedAt: today, finishedAt: today, result: "error", durationMs: 1, error: "x" });
    const days = make().history(3);
    expect(days).toHaveLength(3);
    expect(days.at(-1)).toMatchObject({ ok: 1, error: 1 });
  });
});

describe("Scheduler: выполнение", () => {
  it("успешный запуск фиксирует слот и пишет запись в историю", async () => {
    executeMock.mockResolvedValueOnce("готово");
    const s = make();
    const job = s.jobs.find((item) => item.key === LOCAL)!;
    const slot = new Date("2026-11-18T03:30:00.000Z");

    await expect(s.execute(job, slot)).resolves.toBe(true);

    const record = state.get(LOCAL);
    expect(record.last_success).toBe(slot.toISOString());
    expect(record.pending_slot).toBeUndefined();
    expect(record.attempts).toBeUndefined();
    expect(record.last_error).toBeUndefined();
    expect(state.get(LOCAL).runs?.at(-1)?.result).toBe("ok");
  });

  it("ошибка ставит повтор и сохраняет текст ошибки", async () => {
    executeMock.mockRejectedValueOnce(new Error("сбой rsync"));
    const s = make();
    const job = s.jobs.find((item) => item.key === LOCAL)!;

    await expect(s.execute(job, new Date("2026-11-18T03:30:00.000Z"))).resolves.toBe(false);

    const record = state.get(LOCAL);
    expect(record.attempts).toBe(1);
    expect(record.last_error).toBe("сбой rsync");
    expect(record.next_attempt).toBeDefined();
    expect(state.get(LOCAL).runs?.at(-1)).toMatchObject({ result: "error", error: "сбой rsync" });
  });

  it("повторы одного слота увеличивают счётчик попыток", async () => {
    executeMock.mockRejectedValue(new Error("сбой"));
    const s = make();
    const job = s.jobs.find((item) => item.key === LOCAL)!;
    const slot = new Date("2026-11-18T03:30:00.000Z");
    await s.execute(job, slot);
    await s.execute(job, slot);
    expect(state.get(LOCAL).attempts).toBe(2);
  });

  it("runManual выполняет выбранные задачи, s3 — после локальных", async () => {
    executeMock.mockResolvedValue("ок");
    const s = make();
    const order: string[] = [];
    executeMock.mockImplementation(async (_c, _t, side) => {
      order.push(side);
      return "ок";
    });
    const ok = await s.runManual([...s.jobs].reverse());
    expect(ok).toBe(true);
    expect(order).toEqual(["local", "s3"]);
  });

  it("runManual возвращает false, если хоть одна задача упала", async () => {
    executeMock.mockImplementation(async (_c, _t, side) => {
      if (side === "s3") throw new Error("S3 недоступен");
      return "ок";
    });
    const s = make();
    await expect(s.runManual(s.jobs)).resolves.toBe(false);
  });

  it("trigger ставит в очередь только существующие задачи", () => {
    const s = make();
    expect(s.trigger([LOCAL, "нет/такой/задачи"])).toEqual([LOCAL]);
  });

  it("start запускает due-задачи, s3 ждёт локальные", async () => {
    executeMock.mockResolvedValue("ок");
    const s = make();
    s.start();
    await s.waitIdle(5000);
    const sides = executeMock.mock.calls.map((call) => call[2]);
    expect(sides).toEqual(["local"]);
  });

  it("start повторно не запускает таймер, stop останавливает тики", () => {
    const s = make();
    s.start();
    s.start();
    s.stop();
    expect(() => s.stop()).not.toThrow();
  });

  it("принудительная задача запускается даже вне расписания", async () => {
    executeMock.mockResolvedValue("ок");
    state.update(LOCAL, { last_success: new Date().toISOString(), last_success_at: new Date().toISOString() });
    state.update(S3, { last_success: new Date().toISOString(), last_success_at: new Date().toISOString() });
    const s = make();
    s.trigger([LOCAL]);
    s.start();
    await s.waitIdle(5000);
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(executeMock.mock.calls[0][2]).toBe("local");
  });

  it("долго без копии — уведомление один раз за окно", async () => {
    executeMock.mockResolvedValue("ок");
    const old = new Date(Date.now() - 60 * 24 * 3600_000).toISOString();
    state.update(LOCAL, { last_success_at: old });
    state.update(S3, { last_success_at: new Date().toISOString() });
    const s = make();
    s.start();
    await s.waitIdle(5000);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0][1]).toMatch(/нет успешной копии/);
    expect(state.get(LOCAL).last_alert).toBeDefined();
  });

  it("reload пересобирает задачи и сбрасывает пропавшие принудительные", () => {
    const s = make();
    s.trigger([LOCAL]);
    const disabled = { ...config, tasks: [] };
    s.reload(disabled);
    expect(s.jobs).toEqual([]);
    expect(s.rows()).toEqual([]);
  });
});
