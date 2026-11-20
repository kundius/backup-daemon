import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { csrfToken } from "../src/api/security.ts";
import { createApi } from "../src/api/routes.ts";
import { ConfigStore } from "../src/config/store.ts";
import { KeyError, createKey, listKeys } from "../src/engine/keys.ts";
import { checkClient } from "../src/engine/check.ts";
import { Scheduler } from "../src/engine/scheduler.ts";
import { State } from "../src/engine/state.ts";
import { initLog, log } from "../src/log.ts";
import { makeFixture, TASKS, type Fixture } from "./support.ts";

const holder = vi.hoisted(() => ({ store: null as unknown }));

vi.mock("../src/config/secrets.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/config/secrets.ts")>();
  return {
    ...actual,
    secrets: () => holder.store,
    secret: (name: string) => {
      const store = holder.store as { resolve(key: string): string | undefined };
      const value = store.resolve(name);
      if (!value) throw new Error(`не задана переменная ${name}`);
      return value;
    },
  };
});

vi.mock("../src/engine/keys.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/engine/keys.ts")>();
  return {
    ...actual,
    listKeys: vi.fn(async () => []),
    createKey: vi.fn(),
    sshKeygenAvailable: () => true,
  };
});

vi.mock("../src/engine/check.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/engine/check.ts")>();
  return { ...actual, checkClient: vi.fn(async () => [{ label: "SSH", ok: true, detail: "ок" }]) };
});

const { SecretsStore } = await import("../src/config/secrets.ts");

const HOST = { host: "127.0.0.1:8787" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function json(res: Response): Promise<Json> {
  return res.json();
}

function secretsOf() {
  return holder.store as InstanceType<typeof SecretsStore>;
}

let fixture: Fixture;
let store: ConfigStore;
let scheduler: Scheduler;

function setup(): ReturnType<typeof createApi> {
  fixture = makeFixture({ tasks: TASKS });
  const secretsStore = new SecretsStore(
    path.join(fixture.root, ".env"),
    fixture.stateDir,
  );
  secretsStore.setMany({
    TARGET_ENDPOINT: "https://s3.example.com",
    TARGET_BUCKET: "my-backups",
  });
  holder.store = secretsStore;
  store = new ConfigStore(fixture.configDir);
  store.start();
  scheduler = new Scheduler(store.get(), new State(path.join(fixture.stateDir, "state.json")));
  return createApi({ store, scheduler, port: 8787, version: "test" });
}

function call(
  app: ReturnType<typeof createApi>,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const mutating = method !== "GET" && method !== "HEAD";
  return app.request(url, {
    method,
    headers: {
      ...HOST,
      "content-type": "application/json",
      ...(mutating ? { "x-csrf-token": csrfToken } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(listKeys).mockReset().mockResolvedValue([]);
  vi.mocked(createKey).mockReset();
  fixture.cleanup();
});

describe("защита API", () => {
  it("отклоняет чужой host", async () => {
    const app = setup();
    const res = await app.request("/api/status", { headers: { host: "evil.com" } });
    expect(res.status).toBe(403);
  });

  it("отклоняет изменяющий запрос без CSRF-токена", async () => {
    const app = setup();
    const res = await call(app, "POST", "/api/reload", undefined, { "x-csrf-token": "wrong" });
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({ error: "неверный CSRF-токен" });
  });

  it("отклоняет изменяющий запрос с чужим origin", async () => {
    const app = setup();
    const res = await call(app, "POST", "/api/reload", undefined, { origin: "https://evil.com" });
    expect(res.status).toBe(403);
  });

  it("разрешает изменяющий запрос с родным origin", async () => {
    const app = setup();
    const res = await call(app, "POST", "/api/reload", undefined, {
      origin: "http://127.0.0.1:8787",
    });
    expect(res.status).toBe(200);
  });

  it("GET-запросы не требуют CSRF-токена", async () => {
    const app = setup();
    const res = await app.request("/api/frequencies", { headers: HOST });
    expect(res.status).toBe(200);
  });
});

describe("чтение", () => {
  it("session отдаёт токен", async () => {
    const app = setup();
    expect(await json(await call(app, "GET", "/api/session"))).toEqual({ token: csrfToken });
  });

  it("status описывает задачи и демон", async () => {
    const app = setup();
    const body = await json(await call(app, "GET", "/api/status"));
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.counts.total).toBe(body.jobs.length);
    expect(body.configError).toBeNull();
    expect(body.daemon).toMatchObject({ version: "test", port: 8787 });
    expect(body.clients).toEqual(["site1"]);
  });

  it("status без загруженного конфига отдаёт пустые списки", async () => {
    setup();
    fixture.write("clients", "clients: [сломано");
    store = new ConfigStore(fixture.configDir);
    const broken = createApi({ store, scheduler, port: 8787, version: "test" });
    const body = await json(await call(broken, "GET", "/api/status"));
    expect(body.jobs).toEqual([]);
    expect(body.revisions).toBeNull();
  });

  it("tasks и clients отдают конфиг и ревизии", async () => {
    const app = setup();
    const tasks = await json(await call(app, "GET", "/api/tasks"));
    expect(tasks.tasks[0].name).toBe("site1-files");
    expect(tasks.revisions.tasks).toBeDefined();

    const clients = await json(await call(app, "GET", "/api/clients"));
    expect(Object.keys(clients.clients)).toEqual(["site1"]);
    expect(clients.tasks[0]).toMatchObject({ name: "site1-files", client: "site1" });
  });

  it("задача по имени и её снимки", async () => {
    const app = setup();
    const found = await json(await call(app, "GET", "/api/tasks/site1-files"));
    expect(found.task.name).toBe("site1-files");
    expect(found.snapshots).toEqual([]);

    const missing = await call(app, "GET", "/api/tasks/нет");
    expect(missing.status).toBe(404);
  });

  it("settings отдаёт пути и счётчики без секретов", async () => {
    const app = setup();
    const body = await json(await call(app, "GET", "/api/settings"));
    expect(body.counts).toEqual({ tasks: 1, clients: 1 });
    expect(body.s3_target.bucket).toBe("my-backups");
    expect(body.paths.localRoot).toBe(fixture.localRoot);
    expect(JSON.stringify(body)).not.toMatch(/secret_value/);
  });

  it("logs читает хвост и фильтрует по уровню", async () => {
    const app = setup();
    initLog(fixture.stateDir);
    log.info("запуск site1-files");
    log.error("сбой site1-files");

    const all = await json(await call(app, "GET", "/api/logs?lines=10"));
    expect(all.entries.length).toBeGreaterThanOrEqual(2);

    const errors = await json(await call(app, "GET", "/api/logs?level=error"));
    expect(errors.entries.every((entry: { level: string }) => entry.level === "error")).toBe(true);

    const byTask = await json(await call(app, "GET", "/api/logs?task=сбой"));
    expect(byTask.entries).toHaveLength(1);
  });

  it("docs отдаёт список и текст документа", async () => {
    const app = setup();
    const list = await json(await call(app, "GET", "/api/docs"));
    expect(list.docs.map((doc: { name: string }) => doc.name)).toEqual(
      expect.arrayContaining(["CONFIG", "DAEMON"]),
    );

    const text = await call(app, "GET", "/api/docs/CONFIG");
    expect(text.status).toBe(200);
    expect(await text.text()).toMatch(/settings\.yaml/);

    expect((await call(app, "GET", "/api/docs/..%2Fetc")).status).toBe(400);
    expect((await call(app, "GET", "/api/docs/NOPE")).status).toBe(404);
  });

  it("frequencies и keys", async () => {
    const app = setup();
    expect((await json(await call(app, "GET", "/api/frequencies"))).frequencies).toEqual([
      "daily",
      "weekly",
      "monthly",
      "quarterly",
    ]);
    const keys = await json(await call(app, "GET", "/api/keys"));
    expect(keys).toMatchObject({ sshKeygen: true, keys: [], other: [] });
    expect(listKeys).toHaveBeenCalledTimes(2);
  });
});

describe("действия", () => {
  it("reload сообщает об ошибке конфига после её появления", async () => {
    const app = setup();
    fixture.write("tasks", "tasks: [сломано");
    const res = await json(await call(app, "POST", "/api/reload"));
    expect(res.ok).toBe(false);
    expect(res.error.message).toMatch(/tasks\.yaml/);
  });

  it("run ставит в очередь задачи по ключам", async () => {
    const app = setup();
    const trigger = vi.spyOn(scheduler, "trigger").mockReturnValue(["site1-files/local/daily"]);
    const res = await call(app, "POST", "/api/run", { keys: ["site1-files/local/daily"] });
    expect(await json(res)).toEqual({ queued: ["site1-files/local/daily"] });
    expect(trigger).toHaveBeenCalledWith(["site1-files/local/daily"]);
  });

  it("run по фильтрам выбирает задачи", async () => {
    const app = setup();
    vi.spyOn(scheduler, "trigger").mockImplementation((keys) => keys);
    const ok = await json(await call(app, "POST", "/api/run", { task: "site1-files", side: "local" }));
    expect(ok.queued).toEqual(["site1-files/local/daily"]);

    const none = await call(app, "POST", "/api/run", { task: "нет" });
    expect(none.status).toBe(404);
  });

  it("validate проверяет произвольные данные", async () => {
    const app = setup();
    const bad = await json(
      await call(app, "POST", "/api/validate", {
        file: "clients",
        data: { clients: { "site 1": { type: "ssh" } } },
      })
    );
    expect(bad.issues.length).toBeGreaterThan(0);

    const wrong = await call(app, "POST", "/api/validate", { file: "settings", data: {} });
    expect(wrong.status).toBe(400);
  });

  it("клиент проверяется через checkClient", async () => {
    const app = setup();
    const body = await json(await call(app, "POST", "/api/clients/site1/check"));
    expect(body.items).toEqual([{ label: "SSH", ok: true, detail: "ок" }]);
    expect(checkClient).toHaveBeenCalledWith(expect.anything(), "site1");
  });
});

describe("конфиги: сохранение", () => {
  it("сохраняет задачи и возвращает новые ревизии", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/tasks"));
    const tasks = current.tasks.map((task: Record<string, unknown>) => ({
      ...task,
      local: { daily: { at: "04:15" } },
    }));
    const res = await call(app, "PUT", "/api/tasks", {
      tasks,
      revision: current.revisions.tasks,
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ok).toBe(true);
    expect(body.secretsRevision).toBeDefined();
    const after = await json(await call(app, "GET", "/api/tasks/site1-files"));
    expect(after.task.local.daily.at).toBe("04:15");
  });

  it("возвращает 400 без tasks или revision", async () => {
    const app = setup();
    expect((await call(app, "PUT", "/api/tasks", { tasks: [] })).status).toBe(400);
  });

  it("возвращает 409 при устаревшей ревизии", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/tasks", { tasks: [], revision: "старая" });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ conflict: true });
  });

  it("возвращает 422 с ошибками валидации", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/tasks"));
    const res = await call(app, "PUT", "/api/tasks", {
      tasks: [{ name: "", type: "files", client: "site1" }],
      revision: current.revisions.tasks,
    });
    expect(res.status).toBe(422);
    expect((await json(res)).issues.length).toBeGreaterThan(0);
  });

  it("сохраняет клиентов", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/clients"));
    const res = await call(app, "PUT", "/api/clients", {
      clients: current.clients,
      revision: current.revisions.clients,
    });
    expect(res.status).toBe(200);
    expect((await json(res)).ok).toBe(true);
  });

  it("возвращает 400, если clients не объект", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/clients", { clients: null, revision: "x" });
    expect(res.status).toBe(400);
  });

  it("возвращает 400, если secrets не объект", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/clients"));
    const res = await call(app, "PUT", "/api/clients", {
      clients: current.clients,
      revision: current.revisions.clients,
      secrets: [1],
    });
    expect(res.status).toBe(400);
  });

  it("секреты записываются вместе с конфигом", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/clients"));
    const res = await call(app, "PUT", "/api/clients", {
      clients: current.clients,
      revision: current.revisions.clients,
      secrets: { TARGET_KEY: "AKIA", EMPTY: "" },
    });
    expect(res.status).toBe(200);
    expect(secretsOf().has("TARGET_KEY")).toBe(true);
    expect(secretsOf().has("EMPTY")).toBe(false);
  });

  it("секреты, изменённые на диске, дают 409", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/clients"));
    const res = await call(app, "PUT", "/api/clients", {
      clients: current.clients,
      revision: current.revisions.clients,
      secrets: { TARGET_KEY: "AKIA" },
      secretsRevision: "устарела",
    });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toMatch(/секреты изменены/);
  });

  it("ошибка записи секрета откатывает изменения и даёт 422", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/clients"));
    vi.spyOn(secretsOf(), "setMany").mockImplementation(() => {
      throw new Error("нельзя записать");
    });
    const res = await call(app, "PUT", "/api/clients", {
      clients: current.clients,
      revision: current.revisions.clients,
      secrets: { TARGET_KEY: "AKIA" },
    });
    expect(res.status).toBe(422);
    expect((await json(res)).issues[0].message).toBe("нельзя записать");
  });

  it("конфиг, которого нет в памяти, даёт 503", async () => {
    const app = setup();
    fixture.write("clients", "clients: [сломано");
    store = new ConfigStore(fixture.configDir);
    const broken = createApi({ store, scheduler, port: 8787, version: "test" });
    expect((await call(broken, "GET", "/api/tasks")).status).toBe(503);
    expect((await call(broken, "GET", "/api/clients")).status).toBe(503);
    expect((await call(broken, "GET", "/api/settings")).status).toBe(503);
    expect((await call(broken, "GET", "/api/tasks/x")).status).toBe(503);
    expect((await call(broken, "POST", "/api/clients/x/check")).status).toBe(503);
    expect((await call(app, "GET", "/api/tasks")).status).toBe(200);
  });
});

describe("секреты через API", () => {
  it("список показывает использование и неиспользуемые", async () => {
    const app = setup();
    await call(app, "PUT", "/api/secrets/LOOSE", { value: "x" });
    const body = await json(await call(app, "GET", "/api/secrets"));
    const names = body.items.map((item: { name: string }) => item.name);
    expect(names).toEqual(expect.arrayContaining(["TARGET_KEY", "TARGET_SECRET", "LOOSE"]));
    expect(body.unused).toContain("LOOSE");
    expect(typeof body.revision).toBe("string");
  });

  it("PUT сохраняет значение, пустое значение — 400", async () => {
    const app = setup();
    expect((await call(app, "PUT", "/api/secrets/TG", { value: "" })).status).toBe(400);
    const ok = await call(app, "PUT", "/api/secrets/TG", { value: "токен" });
    expect((await json(ok)).ok).toBe(true);
  });

  it("PUT с устаревшей ревизией даёт 409", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/secrets/TG", { value: "x", revision: "старая" });
    expect(res.status).toBe(409);
  });

  it("PUT с недопустимым именем даёт 422", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/secrets/bad%20name", { value: "x" });
    expect(res.status).toBe(422);
  });

  it("DELETE используемого секрета запрещён, неиспользуемого — удаляется", async () => {
    const app = setup();
    const busy = await call(app, "DELETE", "/api/secrets/TARGET_KEY");
    expect(busy.status).toBe(409);
    expect((await json(busy)).error).toMatch(/S3-хранилище/);

    await call(app, "PUT", "/api/secrets/LOOSE", { value: "x" });
    const removed = await json(await call(app, "DELETE", "/api/secrets/LOOSE"));
    expect(removed.removed).toEqual(["LOOSE"]);
  });

  it("cleanup удаляет секреты, на которые нет ссылок", async () => {
    const app = setup();
    await call(app, "PUT", "/api/secrets/LOOSE", { value: "x" });
    const body = await json(await call(app, "POST", "/api/secrets/cleanup"));
    expect(body.removed).toContain("LOOSE");
    expect(body.removed).not.toContain("TARGET_KEY");
  });
});

describe("ключи SSH", () => {
  it("создание ключа возвращает результат", async () => {
    const app = setup();
    vi.mocked(createKey).mockResolvedValueOnce({ name: "k1" } as never);
    const res = await call(app, "POST", "/api/keys", { name: "k1", client: "site1" });
    expect(await json(res)).toEqual({ name: "k1" });
    expect(createKey).toHaveBeenCalledWith({ name: "k1", client: "site1" });
  });

  it("ошибка KeyError — 422, прочие ошибки — 500", async () => {
    const app = setup();
    vi.mocked(createKey).mockRejectedValueOnce(new KeyError("имя занято"));
    const known = await call(app, "POST", "/api/keys", { name: "k1" });
    expect(known.status).toBe(422);
    expect(await json(known)).toEqual({ error: "имя занято" });

    vi.mocked(createKey).mockRejectedValueOnce(new Error("диск полон"));
    const unknown = await call(app, "POST", "/api/keys", {});
    expect(unknown.status).toBe(500);
    expect((await json(unknown)).error).toBe("диск полон");
  });
});
