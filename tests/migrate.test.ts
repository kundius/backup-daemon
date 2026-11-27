import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfigError } from "../src/config/load.ts";
import { buildPlan, migrateProjects } from "../src/migrate.ts";
import { OLD_CLIENTS, OLD_TASKS, SETTINGS, makeFixture, type Fixture } from "./support.ts";

vi.mock("../src/config/secrets.ts", () => ({
  secret: (name: string) => process.env[name] ?? name,
  hasSecret: () => true,
  initSecrets: () => undefined,
}));

const CLIENTS = `
clients:
  vps1:
    type: ssh
    host: h1
    user: u1
    ssh_key: ~/.ssh/key
  cloud:
    type: s3
    endpoint: https://s3
    region: ru-1
`;

const TASKS = `
tasks:
  - name: site1-ru-files
    type: files
    client: vps1
    path: /srv/app
    local: {every: 1d, at: "03:00"}
  - name: site1-ru-db
    type: postgres
    client: vps1
    postgres: {user: app, database: app, password_env: APP_PWD}
    local: {every: 1d, at: "03:00"}
  - name: site1-ru-s3
    type: s3
    client: cloud
    source: {bucket: gecko, access_key_env: GECKO_KEY, secret_key_env: GECKO_SECRET}
    local: {every: 1w, at: "sun 04:00"}
`;

let fixture: Fixture;

beforeEach(() => {
  fixture = makeFixture();
  fs.rmSync(path.join(fixture.configDir, "projects.yaml"), { force: true });
  fs.writeFileSync(path.join(fixture.configDir, "clients.yaml"), CLIENTS);
  fs.writeFileSync(path.join(fixture.configDir, "tasks.yaml"), TASKS);
});

afterEach(() => {
  fixture.cleanup();
});

function writeOld() {
  fs.writeFileSync(path.join(fixture.configDir, "clients.yaml"), OLD_CLIENTS);
  fs.writeFileSync(path.join(fixture.configDir, "tasks.yaml"), OLD_TASKS);
}

describe("buildPlan", () => {
  it("группирует задачи по проекту и переименовывает их", () => {
    const clients = {
      vps1: { type: "ssh" as const, host: "h", port: 22, user: "u", ssh_key: "~/.ssh/k" },
      cloud: { type: "s3" as const, endpoint: "https://s3" },
    };
    const plan = buildPlan(clients, [
      {
        name: "site1-ru-files",
        type: "files",
        client: "vps1",
        path: "/srv",
      },
      {
        name: "site1-ru-db",
        type: "postgres",
        client: "vps1",
        postgres: {},
      },
      {
        name: "site1-ru-s3",
        type: "s3",
        client: "cloud",
        source: {
          bucket: "gecko",
          access_key_env: "K",
          secret_key_env: "S",
        },
      },
    ]);

    expect(Object.keys(plan.projects)).toEqual(["site1-ru"]);
    const project = plan.projects["site1-ru"];
    expect(project.tasks.map((task) => task.name)).toEqual(["files", "db", "s3"]);
    expect(project.sources.vps).toMatchObject({ type: "ssh", host: "h" });
    expect(project.sources.s3).toMatchObject({ type: "s3", bucket: "gecko" });
    expect(plan.moves.map((move) => move.to)).toEqual([
      "site1-ru/files",
      "site1-ru/db",
      "site1-ru/s3",
    ]);
  });

  it("пропускает задачи с неизвестным клиентом", () => {
    const plan = buildPlan({}, [
      { name: "x-files", type: "files", client: "ghost" },
    ]);
    expect(plan.skipped[0]).toMatch(/ghost/);
  });
});

describe("migrateProjects", () => {
  it("dry-run показывает план и ничего не пишет", () => {
    const lines = migrateProjects({ configDir: fixture.configDir, dryRun: true });
    expect(lines.join("\n")).toMatch(/проект site1-ru/);
    expect(fs.existsSync(path.join(fixture.configDir, "projects.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.configDir, "tasks.yaml"))).toBe(true);
  });

  it("переносит конфиг, снимки и ключи состояния", () => {
    const oldDir = path.join(fixture.localRoot, "vps1", "site1-ru-files");
    fs.mkdirSync(path.join(oldDir, "snapshots", "2026-11-01T03-00-00"), {
      recursive: true,
    });
    fs.mkdirSync(fixture.stateDir, { recursive: true });
    const stateFile = path.join(fixture.stateDir, "state.json");
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        jobs: {
          "site1-ru-files/local": { last_success: "2026-11-01T03:00:00.000Z" },
          "site1-ru-s3/local": { last_error: "старое" },
        },
      }),
    );

    const lines = migrateProjects({ configDir: fixture.configDir, dryRun: false });
    expect(lines.join("\n")).toMatch(/перенесено каталогов снимков: 1/);

    const projects = fs.readFileSync(
      path.join(fixture.configDir, "projects.yaml"),
      "utf8",
    );
    expect(projects).toMatch(/site1-ru:/);
    expect(projects).toMatch(/name: files/);
    expect(fs.existsSync(path.join(fixture.configDir, "clients.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.configDir, "tasks.yaml"))).toBe(false);

    expect(
      fs.existsSync(
        path.join(fixture.localRoot, "site1-ru", "files", "snapshots", "2026-11-01T03-00-00"),
      ),
    ).toBe(true);

    const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
      jobs: Record<string, unknown>;
    };
    expect(state.jobs["site1-ru/files/local"]).toEqual({
      last_success: "2026-11-01T03:00:00.000Z",
    });
    expect(state.jobs["site1-ru/s3/local"]).toEqual({ last_error: "старое" });

    const backups = fs
      .readdirSync(fixture.stateDir)
      .filter((name) => name.startsWith("migration-"));
    expect(backups).toHaveLength(1);
    expect(
      fs.existsSync(path.join(fixture.stateDir, backups[0], "tasks.yaml")),
    ).toBe(true);
  });

  it("не перезаписывает непустой целевой каталог снимков", () => {
    const target = path.join(fixture.localRoot, "site1-ru", "files");
    fs.mkdirSync(path.join(target, "snapshots", "x"), { recursive: true });
    fs.mkdirSync(path.join(fixture.localRoot, "vps1", "site1-ru-files"), {
      recursive: true,
    });

    const lines = migrateProjects({ configDir: fixture.configDir, dryRun: false });
    expect(lines.join("\n")).toMatch(/целевой каталог не пуст/);
    expect(
      fs.existsSync(path.join(fixture.localRoot, "vps1", "site1-ru-files")),
    ).toBe(true);
  });

  it("невалидный старый конфиг не применяется", () => {
    fs.writeFileSync(
      path.join(fixture.configDir, "clients.yaml"),
      "clients:\n  vps1:\n    type: ssh\n    host: ''\n    user: u\n    ssh_key: k\n",
    );
    expect(() =>
      migrateProjects({ configDir: fixture.configDir, dryRun: false }),
    ).toThrow(ConfigError);
    expect(fs.existsSync(path.join(fixture.configDir, "tasks.yaml"))).toBe(true);
  });

  it("старый конфиг без клиентов даёт понятную ошибку", () => {
    writeOld();
    fs.rmSync(path.join(fixture.configDir, "tasks.yaml"));
    expect(() =>
      migrateProjects({ configDir: fixture.configDir, dryRun: false }),
    ).toThrow(/tasks\.yaml/);
  });
});

describe("фикстура миграции", () => {
  it("содержит старый формат", () => {
    expect(SETTINGS).toMatch(/local_target/);
    expect(OLD_TASKS).toMatch(/site1-files/);
  });
});
