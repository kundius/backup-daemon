import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";

import { FREQS, type Freq } from "../../shared/schedule.ts";
import type { Task } from "../../shared/schemas.ts";
import { PROJECT_DIR, pathsOf, type LoadedConfig } from "../config/load.ts";
import type { ConfigStore } from "../config/store.ts";
import { checkClient } from "../engine/check.ts";
import type { Scheduler, Side } from "../engine/scheduler.ts";
import { listSnapshots } from "../engine/snapshots.ts";
import { readLogTail, type Level } from "../log.ts";
import { csrfToken, hostAllowed, originAllowed } from "./security.ts";

export interface ApiDeps {
  store: ConfigStore;
  scheduler: Scheduler;
  port: number;
  version: string;
}

function safeConfig(store: ConfigStore): LoadedConfig | null {
  try {
    return store.get();
  } catch {
    return null;
  }
}

function snapshotsOf(config: LoadedConfig, name: string) {
  const task = config.tasks.find((item) => item.name === name);
  if (!task) return null;
  const root = path.join(pathsOf(config.settings).localRoot, name);
  return listSnapshots(root).map((snap) => ({
    freq: snap.freq,
    stamp: snap.stamp,
    createdAt: snap.createdAt.toISOString(),
    kind: (snap.meta.kind as string) ?? "files",
    source: (snap.meta.source as string) ?? null,
    database: (snap.meta.database as string) ?? null,
    base: (snap.meta.base as string) ?? null,
  }));
}

export function createApi(deps: ApiDeps): Hono {
  const app = new Hono();

  app.use("/api/*", async (c, next) => {
    if (!hostAllowed(c.req.header("host"))) {
      return c.json({ error: "доступ разрешён только с localhost" }, 403);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (c.req.header("x-csrf-token") !== csrfToken) {
        return c.json({ error: "неверный CSRF-токен" }, 403);
      }
      const origin = c.req.header("origin");
      if (origin && !originAllowed(origin, deps.port)) {
        return c.json({ error: "запрос с недопустимого origin" }, 403);
      }
    }
    await next();
  });

  app.get("/api/session", (c) => c.json({ token: csrfToken }));

  app.get("/api/status", (c) => {
    const config = safeConfig(deps.store);
    const rows = config ? deps.scheduler.rows() : [];
    const counts = config ? deps.scheduler.counts() : {};
    const recentRuns = config ? deps.scheduler.state.recentRuns(12) : [];
    const history = config ? deps.scheduler.history(14) : [];
    const lastBackup = rows
      .map((row) => row.lastSuccessAt)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
    return c.json({
      jobs: rows,
      counts,
      recentRuns,
      history,
      lastBackup,
      revisions: config?.revisions ?? null,
      tasks: config?.tasks ?? [],
      clients: config ? Object.keys(config.clients) : [],
      configError: deps.store.lastError
        ? {
            message: deps.store.lastError.message,
            issues: deps.store.lastError.issues,
          }
        : null,
      daemon: {
        startedAt: deps.scheduler.startedAt.toISOString(),
        version: deps.version,
        port: deps.port,
        paths: config ? pathsOf(config.settings) : null,
      },
    });
  });

  app.get("/api/tasks", (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    return c.json({
      tasks: config.tasks,
      clients: Object.keys(config.clients),
      revisions: { tasks: config.revisions.tasks, clients: config.revisions.clients },
    });
  });

  app.get("/api/clients", (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    return c.json({
      clients: config.clients,
      tasks: config.tasks.map((task) => ({
        name: task.name,
        type: task.type,
        client: task.client,
        enabled: task.enabled,
      })),
      revisions: { clients: config.revisions.clients },
    });
  });

  app.get("/api/settings", (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    const settings = config.settings;
    return c.json({
      bandwidth_limit_mbit: settings.bandwidth_limit_mbit ?? null,
      max_parallel: settings.max_parallel,
      max_delete: settings.max_delete,
      retry_minutes: settings.retry_minutes,
      max_attempts: settings.max_attempts,
      stale_grace_hours: settings.stale_grace_hours,
      keep_defaults: settings.keep_defaults,
      s3_target: settings.s3_target
        ? {
            endpoint: settings.s3_target.endpoint,
            bucket: settings.s3_target.bucket,
            prefix: settings.s3_target.prefix ?? "",
          }
        : null,
      web: settings.web,
      paths: pathsOf(settings),
      counts: {
        tasks: config.tasks.length,
        clients: Object.keys(config.clients).length,
      },
    });
  });

  app.get("/api/tasks/:name", (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    const name = c.req.param("name");
    const task = config.tasks.find((item) => item.name === name);
    if (!task) return c.json({ error: "задача не найдена" }, 404);
    return c.json({ task, snapshots: snapshotsOf(config, name) ?? [] });
  });

  app.get("/api/logs", (c) => {
    const lines = Math.min(
      Math.max(Number(c.req.query("lines") ?? 200), 1),
      2000,
    );
    const task = c.req.query("task") || undefined;
    const levelRaw = c.req.query("level");
    const level =
      levelRaw === "info" || levelRaw === "warn" || levelRaw === "error"
        ? (levelRaw as Level)
        : undefined;
    return c.json({ entries: readLogTail(lines, { task, level }) });
  });

  app.get("/api/docs", (c) => {
    const docsDir = path.join(PROJECT_DIR, "docs");
    if (!fs.existsSync(docsDir)) return c.json({ docs: [] });
    const titles: Record<string, string> = {
      CONFIG: "Конфигурация",
      SERVERS: "Настройка серверов",
    };
    const docs = fs
      .readdirSync(docsDir)
      .filter((file) => file.endsWith(".md"))
      .map((file) => ({
        name: path.basename(file, ".md"),
        title: titles[path.basename(file, ".md")] ?? path.basename(file, ".md"),
      }));
    return c.json({ docs });
  });

  app.get("/api/docs/:name", (c) => {
    const name = c.req.param("name");
    if (!/^[A-Za-z0-9_-]+$/.test(name)) return c.json({ error: "неверное имя" }, 400);
    const file = path.join(PROJECT_DIR, "docs", `${name}.md`);
    if (!fs.existsSync(file)) return c.json({ error: "документ не найден" }, 404);
    return c.text(fs.readFileSync(file, "utf8"));
  });

  app.post("/api/reload", (c) => {
    deps.store.ensureFresh();
    return c.json({
      ok: !deps.store.lastError,
      error: deps.store.lastError
        ? {
            message: deps.store.lastError.message,
            issues: deps.store.lastError.issues,
          }
        : null,
      revisions: safeConfig(deps.store)?.revisions ?? null,
    });
  });

  app.post("/api/run", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      task?: string;
      side?: Side;
      freq?: Freq;
      keys?: string[];
    };
    if (Array.isArray(body.keys)) {
      return c.json({ queued: deps.scheduler.trigger(body.keys) });
    }
    const selected = deps.scheduler.jobs.filter(
      (job) =>
        (!body.task || job.task.name === body.task) &&
        (!body.side || job.side === body.side) &&
        (!body.freq || job.target.freq === body.freq),
    );
    if (!selected.length) {
      return c.json({ error: "нет задач, подходящих под фильтры" }, 404);
    }
    const queued = deps.scheduler.trigger(selected.map((job) => job.key));
    return c.json({ queued });
  });

  app.post("/api/validate", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      file?: "clients" | "tasks";
      data?: unknown;
    };
    if (body.file !== "clients" && body.file !== "tasks") {
      return c.json({ error: "file должен быть clients или tasks" }, 400);
    }
    return c.json({ issues: deps.store.validateOnly(body.file, body.data) });
  });

  app.put("/api/tasks", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      tasks?: unknown;
      revision?: string;
    };
    if (!Array.isArray(body.tasks) || typeof body.revision !== "string") {
      return c.json({ error: "нужны tasks и revision" }, 400);
    }
    const result = deps.store.save("tasks", { tasks: body.tasks }, body.revision);
    if (result.ok) deps.scheduler.reload(deps.store.get());
    return c.json(result, result.conflict ? 409 : result.ok ? 200 : 422);
  });

  app.put("/api/clients", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      clients?: unknown;
      revision?: string;
    };
    if (
      !body.clients ||
      typeof body.clients !== "object" ||
      typeof body.revision !== "string"
    ) {
      return c.json({ error: "нужны clients и revision" }, 400);
    }
    const result = deps.store.save(
      "clients",
      { clients: body.clients },
      body.revision,
    );
    if (result.ok) deps.scheduler.reload(deps.store.get());
    return c.json(result, result.conflict ? 409 : result.ok ? 200 : 422);
  });

  app.post("/api/clients/:name/check", async (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    return c.json({ items: await checkClient(config, c.req.param("name")) });
  });

  app.get("/api/frequencies", (c) => c.json({ frequencies: FREQS }));

  return app;
}

export type { Task };
