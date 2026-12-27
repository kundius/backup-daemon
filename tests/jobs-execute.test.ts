import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadContext, type LoadedConfig } from "../src/config/load.ts";
import {
  execute,
  mysqlDefaultsFile,
  rcloneEnv,
  sourceConnection,
  sourceRemote,
  targetRemote,
  type Target,
} from "../src/engine/jobs.ts";
import { runAsync, JobError } from "../src/engine/transport.ts";
import { taskRoot, mirrorRoot } from "../src/engine/paths.ts";
import { parseCadence, type Retention } from "../shared/schedule.ts";
import type { MysqlConfig, S3Source, Task } from "../shared/schemas.ts";
import { makeFixture, type Fixture } from "./support.ts";

vi.mock("../src/config/secrets.ts", () => ({
  hasSecret: () => true,
  secret: (name: string) =>
    process.env[name] ??
    ({
      TARGET_ENDPOINT: "https://s3.example.com",
      TARGET_BUCKET: "my-backups",
      TARGET_KEY: "ключ",
      TARGET_SECRET: "секрет",
    })[name] ??
    `значение-${name}`,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

vi.mock("../src/engine/transport.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/engine/transport.ts")>();
  return { ...actual, runAsync: vi.fn(), ensureSshTooling: vi.fn() };
});

const { spawn } = await import("node:child_process");

const PROJECTS = `
projects:
  acme:
    sources:
      vps:
        type: ssh
        host: site1.example.com
        user: u1
        ssh_key: ~/.ssh/key
      cloud:
        type: s3
        endpoint: https://s3.cloud.example
        region: ru-1
        bucket: cloud-bucket
        access_key_env: CLOUD_KEY
        secret_key_env: CLOUD_SECRET
    tasks:
      - name: site1-files
        type: files
        source: vps
        path: /home/u1/site1/
        exclude: ["*.log"]
        local: {every: 1d, at: "03:30", retention: {days: 2}}
        s3: {every: 1d, at: "03:30", retention: {days: 1}}
      - name: shop-db
        type: mysql
        source: vps
        mysql: {user: root, database: shop, password_env: DB_PASS, port: 3307}
        local: {every: 1d, at: "03:30", retention: {days: 1}}
        s3: {every: 1d, at: "03:30", retention: {days: 1}}
      - name: blog-db
        type: postgres
        source: vps
        postgres: {user: blog, database: blog, password_env: BLOG_PWD}
        local: {every: 1d, at: "03:30", retention: {days: 1}}
        s3: {every: 1d, at: "03:30", retention: {days: 1}}
      - name: site1-mirror
        type: s3
        source: cloud
        local: {every: 1d, at: "03:30"}
        s3: {every: 1d, at: "03:30"}
`;

let fixture: Fixture;
let config: LoadedConfig;
const runMock = vi.mocked(runAsync);
const spawnMock = vi.mocked(spawn);

const OK = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };

function fakeTransport(argv: string[]) {
  if (argv[0] === "rsync") {
    const dest = argv.at(-1)!.replace(/\/$/, "");
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, "file.txt"), "данные");
  }
  if (argv[0] === "tar") {
    fs.mkdirSync(path.dirname(argv[2]), { recursive: true });
    fs.writeFileSync(argv[2], "архив");
  }
  return Promise.resolve(OK);
}

function target(retention: Partial<Retention> = {}): Target {
  const cadence = parseCadence("1d", "03:30");
  return {
    every: "1d",
    at: "03:30",
    cadence,
    retention: {
      last: 0,
      hours: 0,
      days: 0,
      weeks: 0,
      months: 0,
      quarters: 0,
      ...retention,
    },
  };
}

function task(name: string): Task {
  return config.tasks.find((item) => item.name === name)!;
}

function fakeChild(stdout: string, code: number, stderr = ""): unknown {
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  child.stdin = new PassThrough();
  child.stdout = Readable.from([Buffer.from(stdout)]);
  child.stderr = Readable.from([Buffer.from(stderr)]);
  setImmediate(() => child.emit("close", code));
  return child;
}

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  fixture = makeFixture({ projects: PROJECTS });
  config = loadContext(fixture.configDir);
  runMock.mockReset();
  runMock.mockImplementation(fakeTransport);
  spawnMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  fixture.cleanup();
});

describe("рабочие конфиги для S3", () => {
  it("sourceRemote берёт весь бакет задачи", () => {
    expect(
      sourceRemote({
        type: "s3",
        endpoint: "https://e",
        bucket: "b",
        access_key_env: "A",
        secret_key_env: "S",
      }),
    ).toBe(":s3:b");
  });

  it("targetRemote собирает путь из частей", () => {
    expect(targetRemote(config, "site1", "")).toBe(":s3:my-backups/site1");
  });

  it("targetRemote без s3_target — ошибка", () => {
    const bare = { ...config, settings: { ...config.settings, s3_target: undefined } };
    expect(() => targetRemote(bare as LoadedConfig, "x")).toThrow(JobError);
  });

  it("rcloneEnv подставляет endpoint и регион клиента, ключи задачи", () => {
    const env = rcloneEnv(
      sourceConnection(config.projects.acme.sources.cloud as S3Source),
    );
    expect(env).toMatchObject({
      RCLONE_S3_PROVIDER: "Other",
      RCLONE_S3_ENDPOINT: "https://s3.cloud.example",
      RCLONE_S3_ACCESS_KEY_ID: "значение-CLOUD_KEY",
      RCLONE_S3_SECRET_ACCESS_KEY: "значение-CLOUD_SECRET",
      RCLONE_S3_REGION: "ru-1",
    });
  });

  it("rcloneEnv без региона и провайдера использует значения по умолчанию", () => {
    const env = rcloneEnv({
      endpoint: "https://e",
      access_key_env: "A",
      secret_key_env: "S",
    });
    expect(env.RCLONE_S3_PROVIDER).toBe("Other");
    expect(env.RCLONE_S3_REGION).toBeUndefined();
  });

  it("mysqlDefaultsFile экранирует кавычки и добавляет порт", () => {
    const text = mysqlDefaultsFile({
      host: 'db"host',
      user: "root",
      database: "shop",
      password_env: "DB_PASS",
      port: 3307,
    } as MysqlConfig).toString("utf8");
    expect(text).toContain('host="db\\"host"');
    expect(text).toContain('password="значение-DB_PASS"');
    expect(text).toContain("port=3307");
  });

  it("mysqlDefaultsFile по умолчанию использует localhost и без порта", () => {
    const text = mysqlDefaultsFile({
      user: "root",
      database: "shop",
      password_env: "DB_PASS",
    } as MysqlConfig).toString("utf8");
    expect(text).toContain('host="localhost"');
    expect(text).not.toContain("port=");
  });
});

describe("local/files", () => {
  it("забирает файлы через rsync, публикует снимок и чистит старые", async () => {
    const t = task("site1-files");
    const slot = new Date(2026, 10, 18, 3, 30, 0);
    const result = await execute(config, t, "local", target({ days: 2 }), slot);
    expect(result).toBe("snapshots/2026-11-18T03-30-00");

    const root = taskRoot(fixture.localRoot, t);
    const final = path.join(root, "snapshots", "2026-11-18T03-30-00");
    expect(fs.existsSync(path.join(final, "file.txt"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(final, "meta.json"), "utf8"))).toMatchObject({
      kind: "files",
      source: "/home/u1/site1/",
    });

    const rsync = runMock.mock.calls[0][0];
    expect(rsync).toContain("--exclude");
    expect(rsync).toContain("*.log");
    expect(rsync.at(-2)).toBe("u1@site1.example.com:/home/u1/site1/");
    expect(rsync.some((arg) => arg.startsWith("--link-dest="))).toBe(false);
    expect(runMock.mock.calls[0][1]).toEqual({ okCodes: [0, 24] });
  });

  it("второй снимок ссылается на предыдущий через --link-dest", async () => {
    const t = task("site1-files");
    await execute(config, t, "local", target({ days: 5 }), new Date(2026, 10, 18, 3, 30, 0));
    await execute(config, t, "local", target({ days: 5 }), new Date(2026, 10, 19, 3, 30, 0));
    const second = runMock.mock.calls[1][0];
    expect(second.find((arg) => arg.startsWith("--link-dest="))).toContain("2026-11-18");
  });

  it("добавляет --bwlimit при ограничении скорости", async () => {
    const limited = {
      ...config,
      settings: { ...config.settings, bandwidth_limit_mbit: 8 },
    } as LoadedConfig;
    await execute(limited, task("site1-files"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    expect(runMock.mock.calls[0][0]).toContain("--bwlimit=976");
  });

  it("сообщает о прогрессе", async () => {
    const steps: string[] = [];
    await execute(
      config,
      task("site1-files"),
      "local",
      target(),
      new Date(2026, 10, 18, 3, 30, 0),
      { progress: (step) => steps.push(step) },
    );
    expect(steps).toEqual(["rsync"]);
  });
});

describe("вход по паролю SSH", () => {
  function passwordConfig(): LoadedConfig {
    fixture.write(
      "projects",
      PROJECTS.replace("ssh_key: ~/.ssh/key", "password_env: SSH_PWD"),
    );
    return loadContext(fixture.configDir);
  }

  it("передаёт SSHPASS в env rsync, а не в аргументы", async () => {
    const loaded = passwordConfig();
    const t = loaded.tasks.find((item) => item.name === "site1-files")!;
    await execute(loaded, t, "local", target({ days: 2 }), new Date(2026, 10, 18, 3, 30, 0));
    const [argv, options] = runMock.mock.calls[0];
    expect(argv.some((arg) => arg.startsWith("sshpass -e ssh"))).toBe(true);
    expect(argv.join(" ")).not.toContain("значение-SSH_PWD");
    expect(options?.env?.SSHPASS).toBe("значение-SSH_PWD");
  });

  it("передаёт SSHPASS в env ssh при дампе", async () => {
    const loaded = passwordConfig();
    spawnMock.mockImplementation(() => fakeChild("-- Dump completed\n", 0) as never);
    const t = loaded.tasks.find((item) => item.name === "shop-db")!;
    await execute(loaded, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));
    expect(spawnMock.mock.calls[0][0]).toBe("sshpass");
    const options = spawnMock.mock.calls[0][2] as { env?: NodeJS.ProcessEnv };
    expect(options.env?.SSHPASS).toBe("значение-SSH_PWD");
  });
});

describe("local/mysql", () => {
  it("снимает дамп по ssh и публикует снимок", async () => {
    spawnMock.mockImplementation(() =>
      fakeChild("-- MySQL dump\n-- Dump completed on 2026\n", 0) as never,
    );
    const t = task("shop-db");
    const result = await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));
    expect(result).toBe("snapshots/2026-11-18T03-30-00");

    const final = path.join(taskRoot(fixture.localRoot, t), "snapshots", "2026-11-18T03-30-00");
    expect(fs.existsSync(path.join(final, "dump.sql.gz"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(final, "meta.json"), "utf8"))).toMatchObject({
      kind: "mysql",
      database: "shop",
    });

    const argv = spawnMock.mock.calls[0][1] as string[];
    expect(argv.join(" ")).toContain("mysqldump");
  });

  it("exclude задачи mysql превращается в --ignore-table", async () => {
    spawnMock.mockImplementation(() =>
      fakeChild("-- Dump completed on 2026\n", 0) as never,
    );
    const t = { ...task("shop-db"), exclude: ["sessions", "other.logs"] };
    await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));

    const argv = spawnMock.mock.calls[0][1] as string[];
    const remote = argv[argv.length - 1];
    expect(remote).toContain("--ignore-table=shop.sessions");
    expect(remote).toContain("--ignore-table=other.logs");
  });

  it("ненулевой код mysqldump — ошибка с текстом stderr", async () => {
    spawnMock.mockImplementation(() => fakeChild("", 2, "Access denied") as never);
    await expect(
      execute(config, task("shop-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/кодом 2: Access denied/);
  });

  it("дамп без маркера окончания считается неполным", async () => {
    spawnMock.mockImplementation(() => fakeChild("обрыв посередине", 0) as never);
    await expect(
      execute(config, task("shop-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/дамп неполный/);
  });

  it("задача mysql без блока mysql — ошибка", async () => {
    const broken = { project: "acme", source: "vps", name: "x", type: "mysql", enabled: true, exclude: [], local: {}, s3: {} } as unknown as Task;
    await expect(
      execute(config, broken, "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/не задан блок mysql/);
  });

  it("ограничение скорости применяется к потоку дампа", async () => {
    const limited = {
      ...config,
      settings: { ...config.settings, bandwidth_limit_mbit: 8 },
    } as LoadedConfig;
    spawnMock.mockImplementation(() => fakeChild("Dump completed\n", 0) as never);
    await expect(
      execute(limited, task("shop-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).resolves.toBeDefined();
  });
});

describe("local/postgres", () => {
  const PGDUMP = "PGDMP\u0001 custom dump";

  it("снимает дамп pg_dump по ssh и публикует снимок", async () => {
    spawnMock.mockImplementation(() => fakeChild(PGDUMP, 0) as never);
    const t = task("blog-db");
    const result = await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));
    expect(result).toBe("snapshots/2026-11-18T03-30-00");

    const final = path.join(taskRoot(fixture.localRoot, t), "snapshots", "2026-11-18T03-30-00");
    expect(fs.readFileSync(path.join(final, "dump.pgdump"), "utf8")).toBe(PGDUMP);
    expect(JSON.parse(fs.readFileSync(path.join(final, "meta.json"), "utf8"))).toMatchObject({
      kind: "postgres",
      database: "blog",
    });

    const argv = spawnMock.mock.calls[0][1] as string[];
    const remote = argv[argv.length - 1];
    expect(remote).toContain("pg_dump");
    expect(remote).toContain("-Fc");
    expect(remote).toContain("--no-owner");
    expect(remote).toContain("--no-acl");
    expect(remote).toContain("blog");
    expect(remote).not.toContain("значение-BLOG_PWD");
  });

  it("пароль передаётся через stdin, исключения — через --exclude-table", async () => {
    let stdin = "";
    spawnMock.mockImplementation(() => {
      const child = fakeChild(PGDUMP, 0) as { stdin: PassThrough };
      child.stdin.on("data", (chunk: Buffer) => (stdin += chunk.toString("utf8")));
      return child as never;
    });
    const t = { ...task("blog-db"), exclude: ["sessions", "public.logs"] };
    await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));

    expect(stdin).toBe("значение-BLOG_PWD\n");
    const argv = spawnMock.mock.calls[0][1] as string[];
    const remote = argv[argv.length - 1];
    expect(remote).toContain("--exclude-table=sessions");
    expect(remote).toContain("--exclude-table=public.logs");
  });

  it("ненулевой код pg_dump — ошибка с текстом stderr", async () => {
    spawnMock.mockImplementation(() => fakeChild("", 1, "password authentication failed") as never);
    await expect(
      execute(config, task("blog-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/pg_dump завершился с кодом 1: password authentication failed/);
  });

  it("вывод без заголовка PGDMP считается неполным", async () => {
    spawnMock.mockImplementation(() => fakeChild("обрыв", 0) as never);
    await expect(
      execute(config, task("blog-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/дамп неполный/);
  });

  it("задача postgres без блока postgres — ошибка", async () => {
    const broken = { project: "acme", source: "vps", name: "x", type: "postgres", enabled: true, exclude: [], local: {}, s3: {} } as unknown as Task;
    await expect(
      execute(config, broken, "local", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/не задан блок postgres/);
  });
});

describe("s3/postgres", () => {
  it("загружает pgdump из последнего снимка", async () => {
    spawnMock.mockImplementation(() => fakeChild("PGDMP", 0) as never);
    await execute(config, task("blog-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockClear();
    const result = await execute(
      config,
      task("blog-db"),
      "s3",
      target({ days: 1 }),
      new Date(2026, 10, 18, 3, 30, 0),
    );
    expect(result).toMatch(/2026-11-18T03-30-00\.pgdump из снимка 2026-11-18T03-30-00/);
    const copy = runMock.mock.calls.find((call) => call[0][1] === "copyto");
    expect(copy?.[0][2]).toMatch(/dump\.pgdump$/);
    expect(copy?.[0][3]).toMatch(/2026-11-18T03-30-00\.pgdump$/);
  });
});

describe("local/s3 (зеркало)", () => {
  it("синкает облако и публикует hardlink-снимок", async () => {
    const t = task("site1-mirror");
    const result = await execute(
      config,
      t,
      "local",
      target(),
      new Date(2026, 10, 18, 3, 30, 0),
    );
    expect(result).toBe("snapshots/2026-11-18T03-30-00");

    const [syncArgv, syncOptions] = runMock.mock.calls[0];
    expect(syncArgv.slice(0, 3)).toEqual(["rclone", "sync", ":s3:cloud-bucket"]);
    expect(syncArgv[3]).toBe(mirrorRoot(fixture.localRoot, t));
    expect(syncOptions?.env?.RCLONE_S3_REGION).toBe("ru-1");

    const snapshot = runMock.mock.calls[1][0];
    expect(snapshot[0]).toBe("rsync");
    expect(snapshot).toContain(`--link-dest=${mirrorRoot(fixture.localRoot, t)}`);

    const final = path.join(taskRoot(fixture.localRoot, t), "snapshots", "2026-11-18T03-30-00");
    expect(fs.existsSync(path.join(final, "file.txt"))).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(final, "meta.json"), "utf8")),
    ).toMatchObject({ kind: "mirror", base: "mirror" });
  });

  it("чистит старые снимки по keep", async () => {
    const t = task("site1-mirror");
    await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));
    await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 19, 3, 30, 0));
    const daily = path.join(taskRoot(fixture.localRoot, t), "snapshots");
    expect(fs.readdirSync(daily)).toEqual(["2026-11-19T03-30-00"]);
  });
});

describe("s3/files", () => {
  it("без локальных снимков — ошибка", async () => {
    await expect(
      execute(config, task("site1-files"), "s3", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/нет локальных снимков/);
  });

  it("архивирует снимок, загружает и удаляет лишние копии в S3", async () => {
    await execute(config, task("site1-files"), "local", target({ days: 2 }), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockClear();
    runMock.mockImplementation(async (argv: string[]) => {
      if (argv[0] === "rclone" && argv[1] === "lsjson") {
        return {
          stdout: Buffer.from(
            JSON.stringify([
              { Name: "2026-11-10.tar.gz" },
              { Name: "2026-11-11.tar.gz" },
              { Name: "посторонний.txt" },
            ]),
          ),
          stderr: Buffer.alloc(0),
        };
      }
      return OK;
    });

    const result = await execute(
      config,
      task("site1-files"),
      "s3",
      target({ last: 1 }),
      new Date(2026, 10, 18, 3, 30, 0),
    );
    expect(result).toMatch(/2026-11-18T03-30-00\.tar\.gz из снимка 2026-11-18T03-30-00/);

    const packing = runMock.mock.calls
      .map((call) => call[0])
      .find((argv) => argv[0] === "tar");
    expect(packing?.slice(0, 2)).toEqual(["tar", "-czf"]);

    const commands = runMock.mock.calls.map((call) => call[0].slice(0, 2).join(" "));
    expect(commands).toContain("rclone copyto");
    const deletions = runMock.mock.calls
      .map((call) => call[0])
      .filter((argv) => argv[1] === "deletefile")
      .map((argv) => argv[2]);
    expect(deletions).toEqual([expect.stringMatching(/2026-11-10\.tar\.gz$/)]);
  });

  it("не грузит повторно уже отгруженный снимок", async () => {
    const t = task("site1-files");
    await execute(config, t, "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockResolvedValue(OK);
    await execute(config, t, "s3", target(), new Date(2026, 10, 18, 3, 30, 0));
    const meta = JSON.parse(
      fs.readFileSync(
        path.join(
          taskRoot(fixture.localRoot, t),
          "snapshots",
          "2026-11-18T03-30-00",
          "meta.json",
        ),
        "utf8",
      ),
    );
    expect(meta.shipped).toBeTruthy();

    runMock.mockClear();
    const second = await execute(config, t, "s3", target(), new Date(2026, 10, 18, 3, 30, 0));
    expect(second).toMatch(/уже в S3/);
    expect(runMock.mock.calls.some((call) => call[0][1] === "copyto")).toBe(false);
  });

  it("архив удаляется, даже если загрузка упала", async () => {
    await execute(config, task("site1-files"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockReset();
    runMock.mockImplementation(async (argv: string[]) => {
      if (argv[0] === "rclone" && argv[1] === "copyto") throw new JobError("сеть");
      return OK;
    });
    await expect(
      execute(config, task("site1-files"), "s3", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow("сеть");
    const tmp = path.join(fixture.root, "hdd", ".tmp");
    const leftovers = fs.existsSync(tmp) ? fs.readdirSync(tmp) : [];
    expect(leftovers.filter((name) => name.endsWith(".tar.gz"))).toEqual([]);
  });

  it("без keep не трогает удалённое хранилище", async () => {
    await execute(config, task("site1-files"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockClear();
    await execute(config, task("site1-files"), "s3", target(), new Date(2026, 10, 18, 3, 30, 0));
    expect(runMock.mock.calls.some((call) => call[0][1] === "lsjson")).toBe(false);
  });

  it("неподходящий ответ lsjson не ломает загрузку", async () => {
    await execute(config, task("site1-files"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockReset();
    runMock.mockImplementation(async (argv: string[]) => {
      if (argv[1] === "lsjson") return { stdout: Buffer.from("не json"), stderr: Buffer.alloc(0) };
      return OK;
    });
    await expect(
      execute(config, task("site1-files"), "s3", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0)),
    ).resolves.toBeDefined();
  });
});

describe("s3/mysql", () => {
  it("без снимков — ошибка", async () => {
    await expect(
      execute(config, task("shop-db"), "s3", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/нет локальных снимков/);
  });

  it("загружает дамп из последнего снимка", async () => {
    spawnMock.mockImplementation(() => fakeChild("Dump completed\n", 0) as never);
    await execute(config, task("shop-db"), "local", target(), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockClear();
    const result = await execute(
      config,
      task("shop-db"),
      "s3",
      target({ days: 1 }),
      new Date(2026, 10, 18, 3, 30, 0),
    );
    expect(result).toMatch(/2026-11-18T03-30-00\.sql\.gz/);
    const copy = runMock.mock.calls.find((call) => call[0][1] === "copyto");
    expect(copy?.[0][2]).toMatch(/dump\.sql\.gz$/);
    expect(copy?.[0][3]).toMatch(/2026-11-18T03-30-00\.sql\.gz$/);
  });
});

describe("s3/s3 (зеркало в S3)", () => {
  it("без локальных снимков — ошибка", async () => {
    await expect(
      execute(config, task("site1-mirror"), "s3", target(), new Date(2026, 10, 18, 3, 30, 0)),
    ).rejects.toThrow(/нет локальных снимков/);
  });

  it("упаковывает снимок зеркала и загружает архив", async () => {
    const t = task("site1-mirror");
    await execute(config, t, "local", target({ days: 1 }), new Date(2026, 10, 18, 3, 30, 0));
    runMock.mockReset();
    runMock.mockImplementation(async (argv: string[]) => {
      if (argv[1] === "lsjson") return { stdout: Buffer.from("[]"), stderr: Buffer.alloc(0) };
      return OK;
    });

    const result = await execute(
      config,
      t,
      "s3",
      target({ days: 1 }),
      new Date(2026, 10, 18, 3, 30, 0),
    );
    expect(result).toMatch(/2026-11-18T03-30-00\.tar\.gz из снимка 2026-11-18T03-30-00/);

    const packing = runMock.mock.calls.find((call) => call[0][0] === "tar");
    expect(packing?.[0]).toContain("tar");
    expect(packing?.[0]).toContain("-C");

    const copy = runMock.mock.calls.find((call) => call[0][1] === "copyto");
    expect(copy?.[0][3]).toMatch(/2026-11-18T03-30-00\.tar\.gz$/);
  });
});

describe("execute: маршрутизация", () => {
  it("неизвестная комбинация сторона/тип — отказ", async () => {
    const weird = { ...task("site1-files"), type: "ftp" } as unknown as Task;
    await expect(
      execute(config, weird, "local", target(), new Date()),
    ).rejects.toThrow(/нет обработчика для local\/ftp/);
  });
});
