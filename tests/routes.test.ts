import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { csrfToken } from "../src/api/security.ts";
import { createApi } from "../src/api/routes.ts";
import { ConfigStore } from "../src/config/store.ts";
import { KeyError, createKey, listKeys } from "../src/engine/keys.ts";
import { checkSource } from "../src/engine/check.ts";
import { Scheduler } from "../src/engine/scheduler.ts";
import { State } from "../src/engine/state.ts";
import { initLog, log } from "../src/log.ts";
import { makeFixture, PROJECTS, type Fixture } from "./support.ts";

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
  return { ...actual, checkSource: vi.fn(async () => [{ label: "SSH", ok: true, detail: "ок" }]) };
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
  fixture = makeFixture({ projects: PROJECTS });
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
    const res = await app.request("/api/cadences", { headers: HOST });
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
    expect(body.projects).toEqual(["site1"]);
  });

  it("status без загруженного конфига отдаёт пустые списки", async () => {
    setup();
    fixture.write("projects", "projects: [сломано");
    store = new ConfigStore(fixture.configDir);
    const broken = createApi({ store, scheduler, port: 8787, version: "test" });
    const body = await json(await call(broken, "GET", "/api/status"));
    expect(body.jobs).toEqual([]);
    expect(body.revisions).toBeNull();
  });

  it("projects отдаёт проекты, источники и задачи", async () => {
    const app = setup();
    const body = await json(await call(app, "GET", "/api/projects"));
    expect(body.projects[0].name).toBe("site1");
    expect(body.projects[0].sources.vps).toMatchObject({ type: "ssh" });
    expect(body.projects[0].tasks[0]).toMatchObject({ name: "files", project: "site1" });
    expect(body.revisions.projects).toBeDefined();
  });

  it("задача по проекту и имени и её снимки", async () => {
    const app = setup();
    const found = await json(
      await call(app, "GET", "/api/projects/site1/tasks/files"),
    );
    expect(found.task.name).toBe("files");
    expect(found.task.project).toBe("site1");
    expect(found.snapshots).toEqual([]);

    const missing = await call(app, "GET", "/api/projects/site1/tasks/нет");
    expect(missing.status).toBe(404);
  });

  it("settings отдаёт пути и счётчики без секретов", async () => {
    const app = setup();
    const body = await json(await call(app, "GET", "/api/settings"));
    expect(body.counts).toEqual({ tasks: 1, projects: 1 });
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

  it("cadences и keys", async () => {
    const app = setup();
    expect((await json(await call(app, "GET", "/api/cadences"))).intervals).toContain("1d");
    expect((await json(await call(app, "GET", "/api/cadences"))).intervals).toContain("1q");
    const keys = await json(await call(app, "GET", "/api/keys"));
    expect(keys).toMatchObject({ sshKeygen: true, keys: [], other: [] });
    expect(listKeys).toHaveBeenCalledTimes(2);
  });
});

describe("действия", () => {
  it("reload сообщает об ошибке конфига после её появления", async () => {
    const app = setup();
    fixture.write("projects", "projects: [сломано");
    const res = await json(await call(app, "POST", "/api/reload"));
    expect(res.ok).toBe(false);
    expect(res.error.message).toMatch(/projects\.yaml/);
  });

  it("run ставит в очередь задачи по ключам", async () => {
    const app = setup();
    const trigger = vi.spyOn(scheduler, "trigger").mockReturnValue(["site1/files/local"]);
    const res = await call(app, "POST", "/api/run", { keys: ["site1/files/local"] });
    expect(await json(res)).toEqual({ queued: ["site1/files/local"] });
    expect(trigger).toHaveBeenCalledWith(["site1/files/local"]);
  });

  it("run по фильтрам выбирает задачи", async () => {
    const app = setup();
    vi.spyOn(scheduler, "trigger").mockImplementation((keys) => keys);
    const ok = await json(
      await call(app, "POST", "/api/run", { project: "site1", task: "files", side: "local" }),
    );
    expect(ok.queued).toEqual(["site1/files/local"]);

    const none = await call(app, "POST", "/api/run", { task: "нет" });
    expect(none.status).toBe(404);
  });

  it("validate проверяет произвольные данные", async () => {
    const app = setup();
    const bad = await json(
      await call(app, "POST", "/api/validate", {
        file: "projects",
        data: { projects: { "site 1": { sources: {}, tasks: [] } } },
      })
    );
    expect(bad.issues.length).toBeGreaterThan(0);

    const wrong = await call(app, "POST", "/api/validate", { file: "settings", data: {} });
    expect(wrong.status).toBe(400);
  });

  it("источник проверяется через checkSource", async () => {
    const app = setup();
    const body = await json(
      await call(app, "POST", "/api/projects/site1/sources/vps/check"),
    );
    expect(body.items).toEqual([{ label: "SSH", ok: true, detail: "ок" }]);
    expect(checkSource).toHaveBeenCalledWith(expect.anything(), "site1", "vps");
  });
});

describe("конфиги: сохранение", () => {
  function projectsDocFrom(
    projects: Array<{ tasks: Array<Record<string, unknown>>; sources: unknown }>,
  ) {
    const result: Record<string, unknown> = {};
    for (const project of projects) {
      result[String(project.tasks[0]?.project ?? "")] = {
        sources: project.sources,
        tasks: project.tasks,
      };
    }
    return result;
  }

  it("сохраняет проекты и возвращает новые ревизии", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const projects = projectsDocFrom(current.projects);
    const site1 = projects.site1 as {
      sources: unknown;
      tasks: Array<Record<string, unknown>>;
    };
    site1.tasks = site1.tasks.map((task) => ({
      ...task,
      local: { ...(task.local as Record<string, unknown>), at: "04:15" },
    }));
    const res = await call(app, "PUT", "/api/projects", {
      projects,
      revision: current.revisions.projects,
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ok).toBe(true);
    expect(body.secretsRevision).toBeDefined();
    const after = await json(
      await call(app, "GET", "/api/projects/site1/tasks/files"),
    );
    expect(after.task.local.at).toBe("04:15");
  });

  it("возвращает 400 без projects или revision", async () => {
    const app = setup();
    expect((await call(app, "PUT", "/api/projects", { projects: {} })).status).toBe(400);
  });

  it("возвращает 409 при устаревшей ревизии", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/projects", {
      projects: {},
      revision: "старая",
    });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ conflict: true });
  });

  it("возвращает 422 с ошибками валидации", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const projects = projectsDocFrom(current.projects);
    const site1 = projects.site1 as {
      sources: unknown;
      tasks: Array<Record<string, unknown>>;
    };
    site1.tasks = [{ name: "", type: "files", source: "vps" }];
    const res = await call(app, "PUT", "/api/projects", {
      projects,
      revision: current.revisions.projects,
    });
    expect(res.status).toBe(422);
    expect((await json(res)).issues.length).toBeGreaterThan(0);
  });

  it("возвращает 400, если projects не объект", async () => {
    const app = setup();
    const res = await call(app, "PUT", "/api/projects", {
      projects: null,
      revision: "x",
    });
    expect(res.status).toBe(400);
  });

  it("возвращает 400, если secrets не объект", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const res = await call(app, "PUT", "/api/projects", {
      projects: projectsDocFrom(current.projects),
      revision: current.revisions.projects,
      secrets: [1],
    });
    expect(res.status).toBe(400);
  });

  it("секреты записываются вместе с конфигом", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const res = await call(app, "PUT", "/api/projects", {
      projects: projectsDocFrom(current.projects),
      revision: current.revisions.projects,
      secrets: { TARGET_KEY: "AKIA", EMPTY: "" },
    });
    expect(res.status).toBe(200);
    expect(secretsOf().has("TARGET_KEY")).toBe(true);
    expect(secretsOf().has("EMPTY")).toBe(false);
  });

  it("секреты, изменённые на диске, дают 409", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const res = await call(app, "PUT", "/api/projects", {
      projects: projectsDocFrom(current.projects),
      revision: current.revisions.projects,
      secrets: { TARGET_KEY: "AKIA" },
      secretsRevision: "устарела",
    });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toMatch(/секреты изменены/);
  });

  it("ошибка записи секрета откатывает изменения и даёт 422", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    vi.spyOn(secretsOf(), "setMany").mockImplementation(() => {
      throw new Error("нельзя записать");
    });
    const res = await call(app, "PUT", "/api/projects", {
      projects: projectsDocFrom(current.projects),
      revision: current.revisions.projects,
      secrets: { TARGET_KEY: "AKIA" },
    });
    expect(res.status).toBe(422);
    expect((await json(res)).issues[0].message).toBe("нельзя записать");
  });

  it("конфиг, которого нет в памяти, даёт 503", async () => {
    const app = setup();
    fixture.write("projects", "projects: [сломано");
    store = new ConfigStore(fixture.configDir);
    const broken = createApi({ store, scheduler, port: 8787, version: "test" });
    expect((await call(broken, "GET", "/api/projects")).status).toBe(503);
    expect((await call(broken, "GET", "/api/settings")).status).toBe(503);
    expect(
      (await call(broken, "GET", "/api/projects/site1/tasks/files")).status,
    ).toBe(503);
    expect(
      (await call(broken, "POST", "/api/projects/site1/sources/vps/check")).status,
    ).toBe(503);
    expect((await call(app, "GET", "/api/projects")).status).toBe(200);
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

  it("пароль SSH источника считается используемым", async () => {
    const app = setup();
    const current = await json(await call(app, "GET", "/api/projects"));
    const projects = Object.fromEntries(
      current.projects.map(
        (project: { name: string; sources: unknown; tasks: unknown[] }) => [
          project.name,
          { sources: project.sources, tasks: project.tasks },
        ],
      ),
    ) as Record<
      string,
      { sources: Record<string, Record<string, unknown>>; tasks: unknown[] }
    >;
    const vps = projects.site1.sources.vps;
    delete vps.ssh_key;
    vps.password_env = "VPS_SSH_PWD";

    const saved = await call(app, "PUT", "/api/projects", {
      projects,
      revision: current.revisions.projects,
      secrets: { VPS_SSH_PWD: "пароль" },
    });
    expect(saved.status).toBe(200);

    const body = await json(await call(app, "GET", "/api/secrets"));
    const item = body.items.find(
      (entry: { name: string }) => entry.name === "VPS_SSH_PWD",
    );
    expect(item).toMatchObject({ set: true });
    expect(item.usedBy).toContain("источник site1/vps");

    const busy = await call(app, "DELETE", "/api/secrets/VPS_SSH_PWD");
    expect(busy.status).toBe(409);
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
