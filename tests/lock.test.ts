import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireLock } from "../src/lock.ts";
import { makeFixture, type Fixture } from "./support.ts";

let fixture: Fixture;
let file: string;

beforeEach(() => {
  fixture = makeFixture();
  file = path.join(fixture.stateDir, "backup.lock");
});

afterEach(() => fixture.cleanup());

describe("acquireLock", () => {
  it("пишет pid и снимает блокировку", () => {
    const release = acquireLock(file);
    expect(fs.readFileSync(file, "utf8")).toBe(String(process.pid));
    release();
    expect(fs.existsSync(file)).toBe(false);
  });

  it("не пускает второй экземпляр, пока первый жив", () => {
    const release = acquireLock(file);
    expect(() => acquireLock(file)).toThrow(/уже запущен другой экземпляр/);
    release();
  });

  it("перехватывает блокировку мёртвого процесса", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "2147483646");
    const release = acquireLock(file);
    expect(fs.readFileSync(file, "utf8")).toBe(String(process.pid));
    release();
  });

  it("перехватывает повреждённый файл блокировки", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "мусор");
    const release = acquireLock(file);
    expect(fs.readFileSync(file, "utf8")).toBe(String(process.pid));
    release();
  });
});
