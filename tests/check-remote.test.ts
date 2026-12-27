import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadContext, type LoadedConfig } from "../src/config/load.ts";
import { checkAll, checkSource, checkEnv, checkTarget } from "../src/engine/check.ts";
import { runAsync, JobError } from "../src/engine/transport.ts";
import { makeFixture, type Fixture } from "./support.ts";

const env = vi.hoisted(() => ({ present: new Set<string>() }));

vi.mock("../src/config/secrets.ts", () => ({
  hasSecret: (name: string) => env.present.has(name),
  secret: (name: string) => `значение-${name}`,
}));

vi.mock("../src/engine/transport.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/engine/transport.ts")>();
  return { ...actual, runAsync: vi.fn(), ensureSshTooling: vi.fn() };
});

const PROJECTS = `
projects:
  site1:
    sources:
      vps:
        type: ssh
        host: site1.example.com
        user: u1
        ssh_key: ~/.ssh/key
    tasks:
      - name: shop-db
        type: mysql
        source: vps
        mysql: {user: root, database: shop, password_env: DB_PASS}
        local: {daily: {}}
  cloud:
    sources:
      s3:
        type: s3
        endpoint: https://s3.cloud.example
        bucket: cloud-bucket
        access_key_env: CLOUD_KEY
        secret_key_env: CLOUD_SECRET
    tasks:
      - name: files
        type: s3
        source: s3
        local: {daily: {}}
        s3: {daily: {}}
`;

const SETTINGS_TARGET = `
local_target:
  root: TARGET_LOCAL_ROOT
state_dir: __STATE__
retention_defaults: {last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8}
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
telegram:
  token_env: TG_BOT_TOKEN
  chat_id: "1"
`;

const runMock = vi.mocked(runAsync);
const OK = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };

let fixture: Fixture;
let config: LoadedConfig;

beforeEach(() => {
  env.present = new Set(["TARGET_KEY", "TARGET_LOCAL_ROOT"]);
  fixture = makeFixture({ settings: SETTINGS_TARGET, projects: PROJECTS });
  config = loadContext(fixture.configDir);
  runMock.mockReset();
  runMock.mockResolvedValue(OK);
});

afterEach(() => {
  fixture.cleanup();
  vi.restoreAllMocks();
});

describe("checkEnv", () => {
  it("перечисляет все переменные из конфигов и отмечает наличие", () => {
    const items = checkEnv(config);
    const byLabel = Object.fromEntries(items.map((item) => [item.label, item]));
    expect(Object.keys(byLabel).sort()).toEqual(
      [
        "CLOUD_KEY",
        "CLOUD_SECRET",
        "DB_PASS",
        "TARGET_BUCKET",
        "TARGET_ENDPOINT",
        "TARGET_LOCAL_ROOT",
        "TARGET_KEY",
        "TARGET_SECRET",
        "TG_BOT_TOKEN",
      ].sort(),
    );
    expect(byLabel.TARGET_KEY).toEqual({ label: "TARGET_KEY", ok: true, detail: "задана" });
    expect(byLabel.TARGET_SECRET).toEqual({
      label: "TARGET_SECRET",
      ok: false,
      detail: "не задана в .env",
    });
  });
});

describe("checkTarget", () => {
  it("без s3_target проверка пуста", async () => {
    const bare = { ...config, settings: { ...config.settings, s3_target: undefined } } as LoadedConfig;
    await expect(checkTarget(bare)).resolves.toEqual([]);
  });

  it("доступ к bucket есть", async () => {
    const items = await checkTarget(config);
    expect(items).toEqual([
      { label: "s3_target", ok: true, detail: "доступ к bucket значение-TARGET_BUCKET есть" },
    ]);
  });

  it("ошибка rclone попадает в отчёт", async () => {
    runMock.mockRejectedValueOnce(new JobError("403 Forbidden"));
    const items = await checkTarget(config);
    expect(items[0]).toEqual({ label: "s3_target", ok: false, detail: "403 Forbidden" });
  });
});

describe("checkSource: S3", () => {
  it("доступ к bucket источника", async () => {
    const items = await checkSource(config, "cloud", "s3");
    expect(items).toEqual([
      { label: "cloud/s3: S3", ok: true, detail: "доступ к bucket cloud-bucket есть" },
    ]);
    expect(runMock.mock.calls[0][0].slice(0, 2)).toEqual(["rclone", "lsf"]);
  });

  it("недоступный bucket — ошибка", async () => {
    runMock.mockRejectedValueOnce(new JobError("нет ключа"));
    const items = await checkSource(config, "cloud", "s3");
    expect(items[0]).toMatchObject({ ok: false, detail: "нет ключа" });
  });
});

describe("checkSource: SSH и MySQL", () => {
  it("неизвестный источник — один отрицательный пункт", async () => {
    await expect(checkSource(config, "site1", "нет")).resolves.toEqual([
      { label: "site1/нет", ok: false, detail: "источник не найден в projects.yaml" },
    ]);
  });

  it("ошибка SSH прерывает проверку", async () => {
    runMock.mockRejectedValueOnce(new JobError("Permission denied"));
    const items = await checkSource(config, "site1", "vps");
    expect(items).toEqual([
      { label: "site1/vps: SSH", ok: false, detail: "Permission denied" },
    ]);
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it("пароль SSH уходит в env, аргументы — через sshpass", async () => {
    fixture.write(
      "projects",
      PROJECTS.replace("ssh_key: ~/.ssh/key", "password_env: SSH_PWD"),
    );
    config = loadContext(fixture.configDir);
    runMock.mockResolvedValue(OK);
    const items = await checkSource(config, "site1", "vps");
    expect(items.find((item) => item.label === "site1/vps: SSH")?.ok).toBe(true);
    const [argv, options] = runMock.mock.calls[0];
    expect(argv.slice(0, 3)).toEqual(["sshpass", "-e", "ssh"]);
    expect(options?.env?.SSHPASS).toBe("значение-SSH_PWD");
  });

  it("проверка инструментов упала — пункт с ошибкой", async () => {
    runMock
      .mockResolvedValueOnce(OK)
      .mockRejectedValueOnce(new JobError("таймаут"));
    runMock.mockResolvedValueOnce(OK);
    const items = await checkSource(config, "site1", "vps");
    expect(items.find((item) => item.label === "site1/vps: инструменты")).toEqual({
      label: "site1/vps: инструменты",
      ok: false,
      detail: "таймаут",
    });
  });

  it("MySQL: пинг базы через ssh", async () => {
    runMock
      .mockResolvedValueOnce(OK)
      .mockResolvedValueOnce({ stdout: Buffer.from(""), stderr: Buffer.alloc(0) })
      .mockResolvedValueOnce({ stdout: Buffer.from("1\n"), stderr: Buffer.alloc(0) });
    const items = await checkSource(config, "site1", "vps");
    expect(items.find((item) => item.label === "shop-db: MySQL")).toEqual({
      label: "shop-db: MySQL",
      ok: true,
      detail: "подключение к базе shop работает",
    });
    const mysqlCall = runMock.mock.calls[2];
    expect(mysqlCall[1]?.input).toBeInstanceOf(Buffer);
  });

  it("MySQL: неожиданный ответ и ошибка подключения", async () => {
    runMock
      .mockResolvedValueOnce(OK)
      .mockResolvedValueOnce({ stdout: Buffer.from(""), stderr: Buffer.alloc(0) })
      .mockResolvedValueOnce({ stdout: Buffer.from("0"), stderr: Buffer.alloc(0) });
    const wrong = await checkSource(config, "site1", "vps");
    expect(wrong.find((item) => item.label === "shop-db: MySQL")).toMatchObject({
      ok: false,
      detail: "неожиданный ответ сервера",
    });

    runMock
      .mockResolvedValueOnce(OK)
      .mockResolvedValueOnce({ stdout: Buffer.from(""), stderr: Buffer.alloc(0) })
      .mockRejectedValueOnce(new JobError("Access denied"));
    const failed = await checkSource(config, "site1", "vps");
    expect(failed.find((item) => item.label === "shop-db: MySQL")).toMatchObject({
      ok: false,
      detail: "Access denied",
    });
  });
});

describe("checkAll", () => {
  it("собирает переменные, клиентов и цель S3", async () => {
    const items = await checkAll(config);
    const labels = items.map((item) => item.label);
    expect(labels).toEqual(expect.arrayContaining(["TARGET_KEY", "site1/vps: SSH", "cloud/s3: S3", "s3_target"]));
  });
});
