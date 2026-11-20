import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigStore } from "../src/config/store.ts";

const settings = (root: string) => `
local_target:
  root: TARGET_LOCAL_ROOT
state_dir: ${root}/state
keep_defaults: {daily: 7, weekly: 4, monthly: 12}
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
`;

const tasks = `
tasks:
  - name: site1-files
    type: files
    client: site1
    path: /home/u1/site1
    local:
      daily: {at: "03:30"}
`;

let dir: string;
let store: ConfigStore;

function write(file: string, content: string) {
  fs.writeFileSync(path.join(dir, file), content);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-store-"));
  write("settings.yaml", settings(dir));
  write("clients.yaml", clients);
  write("tasks.yaml", tasks);
  store = new ConfigStore(dir);
  store.start();
});

afterEach(() => {
  store.stopWatching();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("горячая перезагрузка", () => {
  it("подхватывает изменение файла", () => {
    write("tasks.yaml", tasks.replace("path: /home/u1/site1", "path: /srv/site1"));
    expect(store.ensureFresh()).toBe(true);
    expect(store.get().tasks[0].path).toBe("/srv/site1");
    expect(store.lastError).toBeNull();
  });

  it("невалидное изменение не ломает текущий конфиг", () => {
    const revision = store.get().revisions.tasks;
    write("tasks.yaml", tasks.replace("client: site1", "client: missing"));
    expect(store.ensureFresh()).toBe(true);
    expect(store.get().revisions.tasks).toBe(revision);
    expect(store.lastError).not.toBeNull();
  });

  it("повторная проверка без изменений ничего не делает", () => {
    expect(store.ensureFresh()).toBe(false);
  });
});

describe("сохранение из интерфейса", () => {
  it("сохраняет валидные задачи и обновляет ревизию", () => {
    const before = store.get();
    const doc = {
      tasks: [
        { ...before.tasks[0], path: "/var/www/new" },
      ],
    };
    const result = store.save("tasks", doc, before.revisions.tasks);
    expect(result.ok).toBe(true);
    expect(result.revisions?.tasks).not.toBe(before.revisions.tasks);
    expect(store.get().tasks[0].path).toBe("/var/www/new");
    expect(fs.readFileSync(path.join(dir, "tasks.yaml"), "utf8")).toContain("/var/www/new");
  });

  it("возвращает 409 при устаревшей ревизии", () => {
    const result = store.save("tasks", { tasks: [] }, "stale-revision");
    expect(result.conflict).toBe(true);
    expect(store.get().tasks).toHaveLength(1);
  });

  it("не пишет невалидные данные", () => {
    const before = store.get();
    const result = store.save(
      "tasks",
      { tasks: [{ ...before.tasks[0], client: "missing" }] },
      before.revisions.tasks,
    );
    expect(result.ok).toBe(false);
    expect(result.issues?.length).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(dir, "tasks.yaml"), "utf8")).toContain("client: site1");
  });

  it("сохраняет историю версий", () => {
    const before = store.get();
    const result = store.save(
      "tasks",
      { tasks: [{ ...before.tasks[0], path: "/srv/other" }] },
      before.revisions.tasks,
    );
    expect(result.ok).toBe(true);
    const history = path.join(dir, "state", "config-history");
    expect(fs.readdirSync(history).some((file) => file.startsWith("tasks-"))).toBe(true);
  });

  it("валидирует черновик без записи", () => {
    const issues = store.validateOnly("tasks", {
      tasks: [{ name: "x", type: "files", client: "site1", path: "", local: {}, s3: { daily: { at: "03:00" } } }],
    });
    expect(issues.length).toBeGreaterThan(0);
  });
});
