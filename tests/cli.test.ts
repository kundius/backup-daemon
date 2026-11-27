import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main, VERSION } from "../src/cli.ts";
import { checkAll } from "../src/engine/check.ts";
import { execute } from "../src/engine/jobs.ts";
import { LOCAL_ROOT_MARKER } from "../src/engine/paths.ts";
import { startWebServer } from "../src/server.ts";
import { makeFixture, PROJECTS, type Fixture } from "./support.ts";

vi.mock("../src/config/secrets.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/secrets.ts")>()),
  initSecrets: vi.fn(),
  secret: (name: string) => process.env[name] ?? "/tmp/backup-test-root",
}));

vi.mock("../src/engine/check.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/engine/check.ts")>()),
  checkAll: vi.fn(async () => []),
}));

vi.mock("../src/engine/jobs.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/engine/jobs.ts")>()),
  execute: vi.fn(async () => "ок"),
}));

vi.mock("../src/server.ts", () => ({
  startWebServer: vi.fn(() => ({ close: vi.fn() })),
}));

let fixture: Fixture;
let out: string[];
let err: string[];

function dirArgs(...rest: string[]): string[] {
  return ["--config-dir", fixture.configDir, ...rest];
}

beforeEach(() => {
  fixture = makeFixture({
    projects: PROJECTS.replace(
      "        local:",
      '        s3:\n          every: 1w\n          at: "sun 03:00"\n        local:',
    ),
  });
  out = [];
  err = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out.push(args.join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err.push(args.join(" "));
  });
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(execute).mockReset().mockResolvedValue("ок");
  vi.mocked(checkAll).mockReset().mockResolvedValue([]);
  fixture.cleanup();
});

describe("разбор команд", () => {
  it("--help печатает справку", async () => {
    expect(await main(["--help"])).toBe(0);
    expect(out.join("\n")).toMatch(/Использование/);
  });

  it("команда help эквивалентна --help", async () => {
    expect(await main(["help"])).toBe(0);
  });

  it("неизвестная команда — код 2 и справка", async () => {
    expect(await main(["взлом"])).toBe(2);
    expect(err.join("\n")).toMatch(/Неизвестная команда/);
  });

  it("неизвестная опция — код 2", async () => {
    expect(await main(["status", "--нет"])).toBe(2);
  });

  it("отсутствующий каталог конфигов — код 2", async () => {
    expect(await main(["status", "--config-dir", "/нет/такого/каталога"])).toBe(2);
    expect(err.length).toBeGreaterThan(0);
  });

  it("битый конфиг печатает ошибки по полям — код 2", async () => {
    fixture.write("projects", "projects:\n  p:\n    sources: {}\n    tasks:\n      - name: \"\"\n        type: ftp\n        source: x\n");
    expect(await main(["status", ...dirArgs()])).toBe(2);
    expect(err.join("\n")).toMatch(/Ошибка конфига/);
  });

  it("битый YAML без issues тоже даёт код 2", async () => {
    fixture.write("projects", "projects: [сломано");
    expect(await main(["status", ...dirArgs()])).toBe(2);
    expect(err.length).toBeGreaterThan(0);
  });
});

describe("status", () => {
  it("печатает таблицу задач", async () => {
    expect(await main(["status", ...dirArgs()])).toBe(0);
    const table = out.join("\n");
    expect(table).toMatch(/ЗАДАЧА/);
    expect(table).toMatch(/site1\/files/);
    expect(table).toMatch(/local/);
    expect(table).toMatch(/s3/);
  });

  it("status — команда по умолчанию", async () => {
    expect(await main(dirArgs())).toBe(0);
    expect(out.join("\n")).toMatch(/ЗАДАЧА/);
  });
});

describe("check", () => {
  it("всё в порядке — код 0", async () => {
    vi.mocked(checkAll).mockResolvedValueOnce([{ label: "SSH", ok: true, detail: "ок" }] as never);
    expect(await main(["check", ...dirArgs()])).toBe(0);
    expect(out.join("\n")).toMatch(/OK[\s\S]*SSH[\s\S]*всё в порядке/);
  });

  it("есть проблемы — код 1", async () => {
    vi.mocked(checkAll).mockResolvedValueOnce([
      { label: "SSH", ok: false, detail: "нет доступа" },
      { label: "S3", ok: true, detail: "ок" },
    ] as never);
    expect(await main(["check", ...dirArgs()])).toBe(1);
    expect(out.join("\n")).toMatch(/FAIL[\s\S]*SSH[\s\S]*проблем: 1/);
  });
});

describe("run", () => {
  it("неверная сторона — код 2", async () => {
    expect(await main(["run", "--side", "ftp", ...dirArgs()])).toBe(2);
    expect(err.join("\n")).toMatch(/--side/);
  });

  it("фильтры без совпадений — код 2", async () => {
    expect(await main(["run", "--task", "нет", ...dirArgs()])).toBe(2);
    expect(err.join("\n")).toMatch(/Нет задач/);
  });

  it("запускает выбранные задачи и возвращает 0", async () => {
    expect(await main(["run", "--task", "site1/files", "--side", "local", ...dirArgs()])).toBe(0);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(vi.mocked(execute).mock.calls[0][2]).toBe("local");
  });

  it("неудачный запуск — код 1", async () => {
    vi.mocked(execute).mockRejectedValue(new Error("сбой"));
    expect(await main(["run", "--task", "site1/files", ...dirArgs()])).toBe(1);
  });

  it("без смонтированного тома — код 1 и ничего не запускает", async () => {
    (await import("node:fs")).rmSync(
      `${fixture.localRoot}/${LOCAL_ROOT_MARKER}`,
    );
    expect(await main(["run", ...dirArgs()])).toBe(1);
    expect(err.join("\n")).toMatch(/Смонтируйте том/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("параллельный запуск заблокирован lock-файлом", async () => {
    const lock = `${fixture.stateDir}/backup.lock`;
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(fixture.stateDir, { recursive: true });
    writeFileSync(lock, String(process.pid));
    await expect(main(["run", ...dirArgs()])).rejects.toThrow(/уже запущен/);
  });
});

describe("daemon", () => {
  it("без смонтированного тома — код 1 и панель не поднимается", async () => {
    (await import("node:fs")).rmSync(
      `${fixture.localRoot}/${LOCAL_ROOT_MARKER}`,
    );
    expect(await main(["daemon", ...dirArgs()])).toBe(1);
    expect(err.join("\n")).toMatch(/Смонтируйте том/);
    expect(startWebServer).not.toHaveBeenCalled();
  });

  it("запускает расписание и веб-сервер, по SIGTERM останавливается", async () => {
    const pending = main(["daemon", ...dirArgs()]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(startWebServer).toHaveBeenCalledWith(
      expect.objectContaining({ port: 8787, version: VERSION }),
    );
    process.emit("SIGTERM");
    await expect(pending).resolves.toBe(0);
  });

  it("веб-сервер не запускается, если он выключен в settings", async () => {
    fixture.write(
      "settings",
      (await import("node:fs")).readFileSync(`${fixture.configDir}/settings.yaml`, "utf8") +
        "web:\n  enabled: false\n",
    );
    vi.mocked(startWebServer).mockClear();
    const pending = main(["daemon", ...dirArgs()]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(startWebServer).not.toHaveBeenCalled();
    process.emit("SIGINT");
    await expect(pending).resolves.toBe(0);
  });
});
