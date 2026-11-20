import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigError, loadContext } from "../src/config/load.ts";

const settings = `
local_target:
  root: TARGET_LOCAL_ROOT
keep_defaults:
  daily: 7
  weekly: 4
  monthly: 12
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
`;

const clients = `
clients:
  site1:
    type: ssh
    host: site1.example.com
    user: u1
    ssh_key: ~/.ssh/key
  cloud:
    type: s3
    endpoint: https://s3.legacy.example.com
`;

const tasks = `
tasks:
  - name: site1-files
    type: files
    client: site1
    path: /home/u1/site1
    local:
      daily: {at: "03:30"}
    s3:
      weekly: {at: "sun 06:00", keep: 2}
  - name: legacy
    type: s3
    client: cloud
    source: {bucket: legacy, access_key_env: LEGACY_KEY, secret_key_env: LEGACY_SECRET}
    local:
      weekly: {at: "sat 01:00"}
    s3:
      weekly: {at: "sat 03:00"}
`;

let dir: string;

function write(options: { settings?: string; clients?: string; tasks?: string } = {}) {
  fs.writeFileSync(path.join(dir, "settings.yaml"), options.settings ?? settings);
  fs.writeFileSync(path.join(dir, "clients.yaml"), options.clients ?? clients);
  fs.writeFileSync(path.join(dir, "tasks.yaml"), options.tasks ?? tasks);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-config-"));
  write();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("конфиг", () => {
  it("загружает валидный набор", () => {
    const ctx = loadContext(dir);
    expect(ctx.tasks.map((task) => task.name)).toEqual(["site1-files", "legacy"]);
    expect(ctx.settings.keep_defaults.daily).toBe(7);
    expect(ctx.settings.keep_defaults.quarterly).toBe(8);
    expect(ctx.tasks[0].local.daily?.keep).toBeUndefined();
    expect(ctx.tasks[0].s3.weekly?.keep).toBe(2);
  });

  it("облачное хранилище принимает keep", () => {
    write({
      tasks: tasks.replace(
        'weekly: {at: "sat 01:00"}',
        'weekly: {at: "sat 01:00", keep: 3}',
      ),
    });
    const ctx = loadContext(dir);
    expect(ctx.tasks[1].local.weekly?.keep).toBe(3);
  });

  it("s3 без local запрещён", () => {
    write({
      tasks: tasks.replace(
        '    local:\n      weekly: {at: "sat 01:00"}\n',
        "",
      ),
    });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });

  it("несовпадение типа клиента", () => {
    write({ tasks: tasks.replace("client: site1", "client: cloud") });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });

  it("имя клиента используется как каталог", () => {
    write({
      clients: clients.replace("  site1:", "  site/1:"),
      tasks: tasks.replace("client: site1", "client: site/1"),
    });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });

  it("время должно быть строкой", () => {
    write({ tasks: tasks.replace('{at: "03:30"}', "{at: 930}") });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });

  it("неизвестное поле", () => {
    write({
      tasks: tasks.replace("path: /home/u1/site1", "path: /home/u1/site1\n    pth: x"),
    });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });

  it("повторяющиеся имена", () => {
    write({
      tasks: tasks.replace("name: legacy", "name: site1-files"),
    });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });
});
