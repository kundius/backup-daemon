import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LoadedConfig } from "../src/config/load.ts";
import type { Task } from "../shared/schemas.ts";

vi.mock("../src/config/secrets.ts", () => ({
  hasSecret: () => true,
  secret: () => "s3cret",
}));

const state = vi.hoisted(() => ({
  calls: [] as string[][],
  stdout: [] as string[],
}));

vi.mock("node:child_process", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    spawn: (command: string, args: string[]) => {
      const index = state.calls.length;
      state.calls.push([command, ...args]);
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), {
          end: () => {
            const out = state.stdout[index] ?? "";
            queueMicrotask(() => {
              if (out) child.stdout.emit("data", Buffer.from(out));
              child.emit("close", 0);
            });
          },
        }),
      });
      return child;
    },
  };
});

import { checkSource } from "../src/engine/check.ts";

const PROBE =
  "for t in rsync mysqldump mysql pg_dump psql; do command -v $t >/dev/null 2>&1 || echo missing:$t; done";

const TASKS = [
  { project: "site1", source: "vps", name: "files", type: "files", path: "/var/www/" },
  {
    project: "site1",
    source: "vps",
    name: "shop-db",
    type: "mysql",
    mysql: { host: "localhost", user: "root", database: "shop", password_env: "SHOP_PWD" },
  },
  {
    project: "site1",
    source: "vps",
    name: "blog-db",
    type: "postgres",
    postgres: { host: "localhost", user: "blog", database: "blog", password_env: "BLOG_PWD" },
  },
] as unknown as Task[];

function config(tasks: Task[] = TASKS): LoadedConfig {
  return {
    settings: {
      local_target: { root: "TARGET_LOCAL_ROOT" },
      max_parallel: 1,
      max_delete: 200,
      retry_minutes: 60,
      max_attempts: 3,
      stale_grace_hours: 12,
      retention_defaults: { last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8 },
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
    },
    projects: {
      site1: {
        name: "site1",
        sources: {
          vps: {
            type: "ssh",
            host: "example.com",
            port: 22,
            user: "backup",
            ssh_key: "~/.ssh/id_backup",
          },
        },
        tasks,
      },
    },
    tasks,
    revisions: { settings: "a", projects: "b" },
    raw: { settings: {}, projects: {} },
  };
}

describe("проверка инструментов на сервере", () => {
  beforeEach(() => {
    state.calls.length = 0;
    state.stdout.length = 0;
  });

  it("отправляет скрипт как есть, без лишних кавычек", async () => {
    await checkSource(config(), "site1", "vps");

    const remote = state.calls[1].at(-1);
    expect(remote).toBe(PROBE);
    expect(remote?.startsWith("'")).toBe(false);
  });

  it("перечисляет отсутствующие инструменты", async () => {
    state.stdout[1] = "missing:mysql\n";

    const items = await checkSource(config(), "site1", "vps");
    const tools = items.find((item) => item.label === "site1/vps: инструменты");

    expect(tools).toEqual({
      label: "site1/vps: инструменты",
      ok: false,
      detail: "нет на сервере: mysql",
    });
  });

  it("на сервере только с Postgres проверяет только pg_dump и psql", async () => {
    const pgOnly = TASKS.filter((task) => task.type === "postgres");
    await checkSource(config(pgOnly), "site1", "vps");

    expect(state.calls[1].at(-1)).toBe(
      "for t in pg_dump psql; do command -v $t >/dev/null 2>&1 || echo missing:$t; done",
    );
  });

  it("проверяет подключение к Postgres, пароль не попадает в аргументы", async () => {
    state.stdout[3] = "1\n";
    const items = await checkSource(config(), "site1", "vps");

    expect(items.find((entry) => entry.label === "blog-db: PostgreSQL")).toEqual({
      label: "blog-db: PostgreSQL",
      ok: true,
      detail: "подключение к базе blog работает",
    });
    expect(state.calls[3].join(" ")).toContain("SELECT 1");
    expect(state.calls[3].join(" ")).not.toContain("s3cret");
  });
});
