import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigStore } from "../src/config/store.ts";

const settings = (root: string) => `
local_target:
  root: TARGET_LOCAL_ROOT
state_dir: ${root}/state
retention_defaults: {last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8}
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
`;

const projects = `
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
  write("projects.yaml", projects);
  store = new ConfigStore(dir);
  store.start();
});

afterEach(() => {
  store.stopWatching();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("горячая перезагрузка", () => {
  it("подхватывает изменение файла", () => {
    write("projects.yaml", projects.replace("path: /home/u1/site1", "path: /srv/site1"));
    expect(store.ensureFresh()).toBe(true);
    expect(store.get().tasks[0].path).toBe("/srv/site1");
    expect(store.lastError).toBeNull();
  });

  it("невалидное изменение не ломает текущий конфиг", () => {
    const revision = store.get().revisions.projects;
    write("projects.yaml", projects.replace("source: vps", "source: missing"));
    expect(store.ensureFresh()).toBe(true);
    expect(store.get().revisions.projects).toBe(revision);
    expect(store.lastError).not.toBeNull();
  });

  it("повторная проверка без изменений ничего не делает", () => {
    expect(store.ensureFresh()).toBe(false);
  });
});

describe("сохранение из интерфейса", () => {
  it("сохраняет валидные проекты и обновляет ревизию", () => {
    const before = store.get();
    const project = before.projects.site1;
    const doc = {
      projects: {
        site1: {
          sources: project.sources,
          tasks: project.tasks.map((task) => ({
            ...task,
            project: undefined,
            path: "/var/www/new",
          })),
        },
      },
    };
    const result = store.save("projects", doc, before.revisions.projects);
    expect(result.ok).toBe(true);
    expect(result.revisions?.projects).not.toBe(before.revisions.projects);
    expect(store.get().tasks[0].path).toBe("/var/www/new");
    expect(fs.readFileSync(path.join(dir, "projects.yaml"), "utf8")).toContain("/var/www/new");
  });

  it("возвращает 409 при устаревшей ревизии", () => {
    const result = store.save("projects", { projects: {} }, "stale-revision");
    expect(result.conflict).toBe(true);
    expect(store.get().tasks).toHaveLength(1);
  });

  it("не пишет невалидные данные", () => {
    const before = store.get();
    const project = before.projects.site1;
    const result = store.save(
      "projects",
      {
        projects: {
          site1: {
            sources: project.sources,
            tasks: project.tasks.map((task) => ({ ...task, source: "missing" })),
          },
        },
      },
      before.revisions.projects,
    );
    expect(result.ok).toBe(false);
    expect(result.issues?.length).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(dir, "projects.yaml"), "utf8")).toContain("source: vps");
  });

  it("сохраняет историю версий", () => {
    const before = store.get();
    const project = before.projects.site1;
    const result = store.save(
      "projects",
      {
        projects: {
          site1: {
            sources: project.sources,
            tasks: project.tasks.map((task) => ({ ...task, path: "/srv/other" })),
          },
        },
      },
      before.revisions.projects,
    );
    expect(result.ok).toBe(true);
    const history = path.join(dir, "state", "config-history");
    expect(fs.readdirSync(history).some((file) => file.startsWith("projects-"))).toBe(true);
  });

  it("валидирует черновик без записи", () => {
    const issues = store.validateOnly("projects", {
      projects: {
        site1: {
          sources: {},
          tasks: [{ name: "x", type: "files", source: "vps", path: "" }],
        },
      },
    });
    expect(issues.length).toBeGreaterThan(0);
  });
});
