import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  LOCAL_ROOT_MARKER,
  assertLocalRoot,
  freeSpace,
  localRootProblem,
  mirrorRoot,
  taskRoot,
} from "../src/engine/paths.ts";
import { rootFsBase } from "./support.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(rootFsBase(), "local-root-"));
}

describe("раскладка снимков по проектам", () => {
  it("кладёт задачу в каталог проекта", () => {
    expect(
      taskRoot("/mnt/hdd", {
        project: "site1-ru",
        name: "db",
      }),
    ).toBe("/mnt/hdd/site1-ru/db");
  });

  it("разделяет одинаковые имена задач разных проектов", () => {
    const one = taskRoot("/mnt/hdd", { project: "alpha", name: "files" });
    const two = taskRoot("/mnt/hdd", { project: "beta", name: "files" });
    expect(one).not.toBe(two);
  });

  it("кладёт зеркало внутрь каталога задачи", () => {
    expect(
      mirrorRoot("/mnt/hdd", { project: "legacy", name: "media" }),
    ).toBe("/mnt/hdd/legacy/media/mirror");
  });
});

describe("проверка local_root", () => {
  const otherMount = "/dev/shm";
  const hasOtherVolume = (() => {
    try {
      return fs.statSync(otherMount).dev !== fs.statSync("/").dev;
    } catch {
      return false;
    }
  })();

  it("каталог на корневой ФС считается ненастроенным томом", () => {
    const dir = tempDir();
    expect(localRootProblem(dir)).toMatch(/на корневом томе/);
    expect(() => assertLocalRoot(dir)).toThrow(/Смонтируйте том/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("подкаталог на корневой ФС тоже отсекается", () => {
    const dir = tempDir();
    const nested = path.join(dir, "backup-daemon");
    fs.mkdirSync(nested);
    expect(localRootProblem(nested)).toMatch(/на корневом томе/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(!hasOtherVolume)("подкаталог на отдельном томе проходит", () => {
    const dir = fs.mkdtempSync(path.join(otherMount, "local-root-"));
    const nested = path.join(dir, "backup-daemon");
    fs.mkdirSync(nested);
    expect(localRootProblem(nested)).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("маркер снимает проверку монтирования", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, LOCAL_ROOT_MARKER), "");
    expect(localRootProblem(dir)).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("отсутствующий каталог", () => {
    expect(localRootProblem("/нет/такого/каталога")).toMatch(/не найден/);
  });

  it("файл вместо каталога", () => {
    const dir = tempDir();
    const file = path.join(dir, "файл");
    fs.writeFileSync(file, "");
    expect(localRootProblem(file)).toMatch(/не каталог/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("отдаёт свободное место тома", () => {
    const dir = tempDir();
    const { free, total } = freeSpace(dir);
    expect(free).toBeGreaterThan(0);
    expect(total).toBeGreaterThanOrEqual(free);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
