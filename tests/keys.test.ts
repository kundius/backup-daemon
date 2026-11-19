import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { suggestKeyName, validateKeyName } from "../shared/keys.ts";
import {
  createKey,
  keysDir,
  listKeys,
  prettyPath,
  sshKeygenAvailable,
} from "../src/engine/keys.ts";

const keygen = sshKeygenAvailable();

describe("имена ключей", () => {
  it("делает имя из имени клиента", () => {
    expect(suggestKeyName("u12345", "abcd1234")).toBe("u12345");
    expect(suggestKeyName("Site 2 Host", "abcd1234")).toBe("site-2-host");
  });

  it("падает на случайное имя без клиента", () => {
    expect(suggestKeyName("", "abcd1234")).toBe("abcd1234");
    expect(suggestKeyName("   ", "abcd1234")).toBe("abcd1234");
  });

  it("проверяет допустимые имена", () => {
    expect(validateKeyName("backup-site1")).toBeNull();
    expect(validateKeyName("a.b_c-1")).toBeNull();
    expect(validateKeyName("")).not.toBeNull();
    expect(validateKeyName("../evil")).not.toBeNull();
    expect(validateKeyName("a/b")).not.toBeNull();
    expect(validateKeyName(".hidden")).not.toBeNull();
    expect(validateKeyName("ключ")).not.toBeNull();
    expect(validateKeyName("x".repeat(65))).not.toBeNull();
  });
});

describe("файлы ключей", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-keys-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(!keygen)("создаёт ключ и возвращает строку для сервера", async () => {
    const created = await createKey({ name: "backup-test", dir });

    expect(created.name).toBe("backup-test");
    expect(created.absPath).toBe(path.join(dir, "backup-test"));
    expect(created.publicKey.startsWith("ssh-ed25519 ")).toBe(true);
    expect(created.authorizedKeysLine).toBe(`restrict ${created.publicKey}`);
    expect(created.fingerprint).toContain("SHA256:");

    const mode = fs.statSync(created.absPath).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(fs.existsSync(`${created.absPath}.pub`)).toBe(true);

    const listed = await listKeys(dir);
    expect(listed.map((key) => key.name)).toContain("backup-test");
    expect(listed[0].path).toBe(created.absPath);
  });

  it.skipIf(!keygen)("не перезаписывает существующий ключ", async () => {
    await createKey({ name: "backup-test", dir });
    await expect(createKey({ name: "backup-test", dir })).rejects.toThrow(/уже есть/);
  });

  it.skipIf(!keygen)("отказывает на путь вне каталога", async () => {
    await expect(createKey({ name: "../evil", dir })).rejects.toThrow();
    await expect(createKey({ name: "a/b", dir })).rejects.toThrow();
  });

  it.skipIf(!keygen)("подставляет имя из клиента", async () => {
    const created = await createKey({ client: "Site 2", dir });
    expect(created.name).toBe("site-2");
  });

  it("строит путь внутри домашнего каталога", () => {
    const file = path.join(os.homedir(), ".ssh", "backups", "site1");
    expect(prettyPath(file)).toBe("~/.ssh/backups/site1");
    expect(prettyPath("/opt/elsewhere/key")).toBe("/opt/elsewhere/key");
    expect(keysDir()).toBe(path.join(os.homedir(), ".ssh", "backups"));
  });

  it("не показывает служебные файлы в списке", async () => {
    fs.writeFileSync(path.join(dir, "known_hosts"), "host ssh-ed25519 AAAA");
    fs.writeFileSync(path.join(dir, "authorized_keys"), "ssh-ed25519 AAAA");
    fs.writeFileSync(path.join(dir, "notes.txt"), "просто текст");

    const listed = await listKeys(dir);
    expect(listed).toHaveLength(0);
  });

  it("возвращает пустой список для несуществующего каталога", async () => {
    expect(await listKeys(path.join(dir, "missing"))).toEqual([]);
  });

  it("знает, есть ли ssh-keygen", () => {
    expect(typeof sshKeygenAvailable()).toBe("boolean");
  });
});
