import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SecretsStore } from "../src/config/secrets.ts";

let dir: string;
let envFile: string;
let store: SecretsStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-secrets-"));
  envFile = path.join(dir, ".env");
  fs.writeFileSync(
    envFile,
    "# комментарий\nEXISTING=old\nEMPTY=\n",
    { mode: 0o600 },
  );
  store = new SecretsStore(envFile, path.join(dir, "state"));
});

afterEach(() => {
  delete process.env.SHELL_ONLY;
  delete process.env.EXISTING;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("хранилище секретов", () => {
  it("читает существующие значения и комментарии", () => {
    expect(store.resolve("EXISTING")).toBe("old");
    expect(store.resolve("UNKNOWN")).toBeUndefined();
    expect(fs.readFileSync(envFile, "utf8")).toContain("# комментарий");
  });

  it("записывает и перезаписывает, сохраняя комментарии", () => {
    const before = store.revision();
    store.set("EXISTING", "new");
    store.set("ADDED", "value with space");
    const text = fs.readFileSync(envFile, "utf8");
    expect(text).toContain("# комментарий");
    expect(text.match(/EXISTING=/g)).toHaveLength(1);
    expect(store.resolve("EXISTING")).toBe("new");
    expect(store.resolve("ADDED")).toBe("value with space");
    expect(store.revision()).not.toBe(before);
    expect(fs.statSync(envFile).mode & 0o777).toBe(0o600);
  });

  it("подхватывает ручные правки файла", () => {
    fs.writeFileSync(envFile, "EXISTING=changed\n", { mode: 0o600 });
    expect(store.resolve("EXISTING")).toBe("changed");
  });

  it("окружение оболочки имеет приоритет", () => {
    process.env.EXISTING = "from-shell";
    expect(store.resolve("EXISTING")).toBe("from-shell");
  });

  it("удаляет значения и метаданные", () => {
    store.setMany({ A: "1", B: "2" });
    expect(store.managedNames()).toEqual(["A", "B"]);
    expect(store.removeMany(["A"])).toEqual(["A"]);
    expect(store.resolve("A")).toBeUndefined();
    expect(store.managedNames()).toEqual(["B"]);
    expect(fs.readFileSync(envFile, "utf8")).not.toContain("A=");
  });

  it("чистит неиспользуемые управляемые секреты", () => {
    store.setMany({ USED: "1", ORPHAN: "2" });
    const removed = store.cleanup(new Set(["USED"]));
    expect(removed).toEqual(["ORPHAN"]);
    expect(store.resolve("ORPHAN")).toBeUndefined();
    expect(store.resolve("USED")).toBe("1");
  });

  it("не трогает неуправляемые переменные при очистке", () => {
    const removed = store.cleanup(new Set());
    expect(removed).toEqual([]);
    expect(store.resolve("EXISTING")).toBe("old");
  });

  it("делает бэкап перед записью", () => {
    store.set("NEW", "value");
    const history = path.join(dir, "state", "config-history");
    expect(
      fs.readdirSync(history).some((file) => file.startsWith("secrets-")),
    ).toBe(true);
  });

  it("откатывает изменения по снимку", () => {
    store.set("EXISTING", "new");
    const snapshot = store.snapshot();
    store.set("EXISTING", "another");
    expect(store.resolve("EXISTING")).toBe("another");
    store.restore(snapshot);
    expect(store.resolve("EXISTING")).toBe("new");
  });

  it("запрещает недопустимые имена и пустые значения", () => {
    expect(() => store.set("BAD NAME", "x")).toThrow();
    expect(() => store.set("OK_NAME", "")).toThrow();
    expect(() => store.set("OK_NAME", "a\nb")).toThrow();
  });
});
