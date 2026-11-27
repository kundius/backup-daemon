import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/config/secrets.ts", () => ({
  hasSecret: () => true,
  secret: (name: string) => process.env[name] ?? "",
}));

import { loadContext } from "../src/config/load.ts";
import { checkLocalRoot } from "../src/engine/check.ts";
import { LOCAL_ROOT_MARKER } from "../src/engine/paths.ts";
import { makeFixture, type Fixture } from "./support.ts";

let fixture: Fixture;

beforeEach(() => {
  fixture = makeFixture();
});

afterEach(() => {
  fixture.cleanup();
});

describe("проверка local_target", () => {
  it("смонтированный том отдаёт свободное место", () => {
    const [item] = checkLocalRoot(loadContext(fixture.configDir));
    expect(item.ok).toBe(true);
    expect(item.detail).toMatch(/свободно .* из /);
  });

  it("каталог без маркера и без монтирования — FAIL", () => {
    fs.rmSync(path.join(fixture.localRoot, LOCAL_ROOT_MARKER));
    const [item] = checkLocalRoot(loadContext(fixture.configDir));
    expect(item.ok).toBe(false);
    expect(item.detail).toMatch(/на корневом томе/);
  });

  it("пропавший каталог — FAIL", () => {
    fs.rmSync(fixture.localRoot, { recursive: true, force: true });
    const [item] = checkLocalRoot(loadContext(fixture.configDir));
    expect(item.ok).toBe(false);
    expect(item.detail).toMatch(/не найден/);
  });
});
