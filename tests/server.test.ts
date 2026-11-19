import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROJECT_DIR } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Scheduler } from "../src/engine/scheduler.ts";
import { State } from "../src/engine/state.ts";
import { startWebServer, type WebServer } from "../src/server.ts";
import { makeFixture, type Fixture } from "./support.ts";

const DIST = path.join(PROJECT_DIR, "web", "dist");

let fixture: Fixture;
let server: WebServer | null = null;
let base: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function start(): Promise<void> {
  fixture = makeFixture();
  const store = new ConfigStore(fixture.configDir);
  store.start();
  const scheduler = new Scheduler(store.get(), new State(path.join(fixture.stateDir, "state.json")));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = startWebServer({ store, scheduler, port, version: "test" });
  await new Promise((resolve) => setTimeout(resolve, 50));
}

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  server?.close();
  server = null;
  vi.restoreAllMocks();
  fixture?.cleanup();
});

describe("startWebServer", () => {
  it("отдаёт API", async () => {
    await start();
    const res = await fetch(`${base}/api/frequencies`);
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("frequencies");
  });

  it("неизвестный путь под /api — 404 в JSON", async () => {
    await start();
    const res = await fetch(`${base}/api/нет-такого`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/json/);
  });

  it("корень отдаёт HTML (сборку или заглушку)", async () => {
    await start();
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toMatch(/<html/i);
  });

  it("неизвестный маршрут интерфейса получает index.html (SPA)", async () => {
    await start();
    const res = await fetch(`${base}/задачи/site1`);
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/<html/i);
  });

  it("не отдаёт файлы за пределами сборки", async () => {
    await start();
    const res = await fetch(`${base}/%2e%2e/%2e%2e/package.json`);
    const text = await res.text();
    expect(text).not.toMatch(/"workspaces"/);
  });

  it("без собранного интерфейса отдаёт заглушку", async () => {
    const real = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation((file) => {
      if (String(file) === path.join(DIST, "index.html")) return false;
      return real(file);
    });
    await start();
    const res = await fetch(`${base}/`);
    expect(await res.text()).toMatch(/Интерфейс не собран/);
  });

  it("ассеты из /assets кешируются навсегда", async () => {
    const assetsDir = path.join(DIST, "assets");
    const asset = fs.existsSync(assetsDir)
      ? fs.readdirSync(assetsDir).find((file) => file.endsWith(".css") || file.endsWith(".js"))
      : undefined;
    if (!asset) return;
    await start();
    const res = await fetch(`${base}/assets/${asset}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("close останавливает сервер", async () => {
    await start();
    server?.close();
    server = null;
    await expect(fetch(`${base}/api/frequencies`)).rejects.toThrow();
  });
});
