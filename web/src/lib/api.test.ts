import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ApiModule = typeof import("./api");

let api: ApiModule["api"];
let ApiError: ApiModule["ApiError"];
type ApiErr = InstanceType<ApiModule["ApiError"]>;

type Reply = { status?: number; json?: unknown; text?: string };

function reply({ status = 200, json, text }: Reply): Response {
  if (json !== undefined) {
    return new Response(JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(text ?? "", { status, headers: { "content-type": "text/plain" } });
}

let calls: Array<{ url: string; init?: RequestInit }>;

function route(handler: (url: string, init?: RequestInit) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
}

beforeEach(async () => {
  calls = [];
  vi.resetModules();
  ({ api, ApiError } = await import("./api"));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api: чтение", () => {
  it("GET без токена не запрашивает сессию", async () => {
    route(() => reply({ json: { jobs: [] } }));
    await api.status();
    expect(calls.map((call) => call.url)).toEqual(["/api/status"]);
    expect(calls[0].init?.method).toBe("GET");
  });

  it("логи собирают query-строку", async () => {
    route(() => reply({ json: { entries: [] } }));
    await api.logs({ lines: 50, task: "site1", level: "error" });
    expect(calls[0].url).toBe("/api/logs?lines=50&task=site1&level=error");
  });

  it("логи без параметров — пустая строка запроса", async () => {
    route(() => reply({ json: { entries: [] } }));
    await api.logs({});
    expect(calls[0].url).toBe("/api/logs?");
  });

  it("задача кодирует имя в пути", async () => {
    route(() => reply({ json: { task: {}, snapshots: [] } }));
    await api.task("site 1", "x/y");
    expect(calls[0].url).toBe("/api/projects/site%201/tasks/x%2Fy");
  });

  it("текстовый ответ возвращается строкой", async () => {
    route(() => reply({ text: "# Документ" }));
    await expect(api.doc("CONFIG")).resolves.toBe("# Документ");
  });

  it("ошибка HTTP превращается в ApiError с полезной нагрузкой", async () => {
    route((url) => {
      if (url === "/api/session") return reply({ json: { token: "t" } });
      return reply({ status: 422, json: { issues: [{ path: "a", message: "b" }] } });
    });
    const error = await api.validate("projects", []).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiErr).status).toBe(422);
    expect((error as ApiErr).payload).toEqual({ issues: [{ path: "a", message: "b" }] });
  });
});

describe("api: изменение", () => {
  it("POST сначала берёт CSRF-токен и кеширует его", async () => {
    route((url) => {
      if (url === "/api/session") return reply({ json: { token: "секрет-токен" } });
      return reply({ json: { queued: [] } });
    });

    await api.run({ task: "site1" });
    await api.run({ task: "site2" });

    const sessions = calls.filter((call) => call.url === "/api/session");
    expect(sessions).toHaveLength(1);
    const posts = calls.filter((call) => call.url === "/api/run");
    expect(posts).toHaveLength(2);
    expect(posts[0].init?.headers).toMatchObject({
      "x-csrf-token": "секрет-токен",
      "content-type": "application/json",
    });
    expect(posts[1].init?.body).toBe(JSON.stringify({ task: "site2" }));
  });

  it("ошибка получения токена — ApiError", async () => {
    route((url) => {
      if (url === "/api/session") return reply({ status: 403, text: "нет" });
      return reply({ json: {} });
    });
    await expect(api.run({})).rejects.toBeInstanceOf(ApiError);
  });
});
