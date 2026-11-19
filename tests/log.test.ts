import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initLog, log, logPath, readLogTail } from "../src/log.ts";
import { makeFixture, type Fixture } from "./support.ts";

let fixture: Fixture;
let stdout: ReturnType<typeof vi.spyOn>;
let stderr: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fixture = makeFixture();
  stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  fixture.cleanup();
});

describe("log до инициализации", () => {
  it("logPath указывает на backup.log в текущем каталоге", () => {
    expect(logPath()).toBe(path.join(process.cwd(), "backup.log"));
  });

  it("readLogTail без файла пуст", () => {
    expect(readLogTail(10)).toEqual([]);
  });
});

describe("log после инициализации", () => {
  it("initLog создаёт каталог и backup.log", () => {
    const file = initLog(fixture.stateDir);
    expect(file).toBe(path.join(fixture.stateDir, "backup.log"));
    expect(logPath()).toBe(file);
    expect(fs.existsSync(fixture.stateDir)).toBe(true);
  });

  it("пишет строку с уровнем в файл и в консоль", () => {
    const file = initLog(fixture.stateDir);
    log.info("привет");
    log.warn("осторожно");
    log.error("беда");
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    expect(lines[0]).toMatch(/^\S+ INFO привет$/);
    expect(lines[1]).toMatch(/^\S+ WARN осторожно$/);
    expect(lines[2]).toMatch(/^\S+ ERROR беда$/);
    expect(stdout).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledTimes(1);
  });

  it("readLogTail фильтрует по уровню и задаче, отдаёт последние строки", () => {
    initLog(fixture.stateDir);
    log.info("запуск site1-files");
    log.error("ошибка site1-files");
    log.info("запуск other");
    log.warn("предупреждение other");

    expect(readLogTail(10, { level: "error" }).map((e) => e.level)).toEqual(["error"]);
    expect(readLogTail(10, { task: "other" })).toHaveLength(2);
    expect(readLogTail(2).map((e) => e.line)).toEqual([
      expect.stringContaining("запуск other"),
      expect.stringContaining("предупреждение other"),
    ]);
  });

  it("readLogTail разбирает уровни warn и error", () => {
    initLog(fixture.stateDir);
    log.warn("w");
    log.error("e");
    expect(readLogTail(10).map((entry) => entry.level)).toEqual(["warn", "error"]);
  });

  it("строка без уровня читается как info", () => {
    const file = initLog(fixture.stateDir);
    fs.appendFileSync(file, "сырая строка\n");
    expect(readLogTail(10)).toEqual([{ line: "сырая строка", level: "info" }]);
  });

  it("ротирует файл при превышении 5 МБ", () => {
    const file = initLog(fixture.stateDir);
    fs.writeFileSync(file, "x".repeat(5_000_001));
    log.info("после ротации");
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toMatch(/после ротации/);
    expect(fs.statSync(file).size).toBeLessThan(1000);
  });
});
