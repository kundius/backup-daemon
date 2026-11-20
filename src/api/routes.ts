import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";

import { FREQS, type Freq } from "../../shared/schedule.ts";
import type { Task } from "../../shared/schemas.ts";
import { PROJECT_DIR, type LoadedConfig } from "../config/load.ts";
import { pathsOf } from "../config/paths.ts";
import { secrets } from "../config/secrets.ts";
import type { ConfigStore } from "../config/store.ts";
import { checkClient } from "../engine/check.ts";
import {
  createKey,
  KeyError,
  keysDir,
  listKeys,
  prettyPath,
  sshDir,
  sshKeygenAvailable,
} from "../engine/keys.ts";
import { taskRoot } from "../engine/paths.ts";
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

function addUsage(
  map: Map<string, string[]>,
  name: string | undefined,
  who: string,
): void {
  if (!name) return;
  const list = map.get(name) ?? [];
  if (!list.includes(who)) list.push(who);
  map.set(name, list);
}

export function secretUsage(config: LoadedConfig): Map<string, string[]> {
  const map = new Map<string, string[]>();
  addUsage(map, config.settings.local_target.root, "HDD");
  addUsage(map, config.settings.tmp_dir, "Временные архивы");
  const target = config.settings.s3_target;
  if (target) {
    addUsage(map, target.endpoint_env, "S3-хранилище");
    addUsage(map, target.bucket_env, "S3-хранилище");
    addUsage(map, target.region_env, "S3-хранилище");
    addUsage(map, target.access_key_env, "S3-хранилище");
    addUsage(map, target.secret_key_env, "S3-хранилище");
  }
  if (config.settings.telegram) {
    addUsage(map, config.settings.telegram.token_env, "Telegram");
  }
  for (const [name, client] of Object.entries(config.clients)) {
    if (client.type !== "s3") continue;
    addUsage(map, client.access_key_env, `клиент ${name}`);
    addUsage(map, client.secret_key_env, `клиент ${name}`);
  }
  for (const task of config.tasks) {
    if (task.mysql) addUsage(map, task.mysql.password_env, `задача ${task.name}`);
    if (task.postgres) addUsage(map, task.postgres.password_env, `задача ${task.name}`);
  }
  return map;
}

function readEnv(name: string | undefined): string | null {
  if (!name) return null;
  return secrets().resolve(name) ?? null;
}

function safePaths(config: LoadedConfig) {
  try {
    return pathsOf(config.settings);
  } catch {
    return null;
  }
}

function snapshotsOf(config: LoadedConfig, name: string) {
  const task = config.tasks.find((item) => item.name === name);
  if (!task) return null;
  const paths = safePaths(config);
  if (!paths) return [];
  const root = taskRoot(paths.localRoot, task);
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


  type Outcome = { status: number; body: unknown };
  const respond = (c: Context, outcome: Outcome) =>
    c.json(outcome.body as never, outcome.status as 200);

  const saveConfig = (
    file: "tasks" | "clients",
    doc: unknown,
    revision: string,
    changes: unknown,
    secretsRevision: unknown,
  ): Outcome => {
    deps.store.ensureFresh();
    const current = safeConfig(deps.store);
    if (!current) return { status: 503, body: { error: "конфиг не загружен" } };
    if (current.revisions[file] !== revision) {
      return { status: 409, body: { ok: false, conflict: true } };
    }
    const issues = deps.store.validateOnly(file, doc);
    if (issues.length) return { status: 422, body: { ok: false, issues } };

    let patch: Record<string, string> = {};
    if (changes !== undefined) {
      if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
        return { status: 400, body: { error: "secrets должен быть объектом" } };
      }
      patch = Object.fromEntries(
        Object.entries(changes as Record<string, unknown>).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" && entry[1].length > 0,
        ),
      );
    }
    const hasPatch = Object.keys(patch).length > 0;
    if (
      hasPatch &&
      typeof secretsRevision === "string" &&
      secretsRevision !== secrets().revision()
    ) {
      return {
        status: 409,
        body: { ok: false, conflict: true, error: "секреты изменены на диске" },
      };
    }

    const snapshot = hasPatch ? secrets().snapshot() : null;
    if (hasPatch) {
      try {
        secrets().setMany(patch);
      } catch (error) {
        return {
          status: 422,
          body: {
            ok: false,
            issues: [{ path: "secrets", message: (error as Error).message }],
          },
        };
      }
    }

    const result = deps.store.save(file, doc, revision);
    if (!result.ok) {
      if (snapshot) secrets().restore(snapshot);
      return { status: result.conflict ? 409 : 422, body: result };
    }
    secrets().cleanup(new Set(secretUsage(deps.store.get()).keys()));
    deps.scheduler.reload(deps.store.get());
    return {
      status: 200,
      body: { ...result, secretsRevision: secrets().revision() },
    };
  };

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
        paths: config ? safePaths(config) : null,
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
            endpoint: readEnv(settings.s3_target.endpoint_env),
            bucket: readEnv(settings.s3_target.bucket_env),
            region: readEnv(settings.s3_target.region_env),
            access_key_env: settings.s3_target.access_key_env,
            secret_key_env: settings.s3_target.secret_key_env,
          }
        : null,
      telegram: settings.telegram
        ? { token_env: settings.telegram.token_env, chat_id: settings.telegram.chat_id }
        : null,
      web: settings.web,
      paths: safePaths(config),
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
      DAEMON: "Запуск демона",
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

  app.get("/api/secrets", (c) => {
    const config = safeConfig(deps.store);
    const usage = config ? secretUsage(config) : new Map<string, string[]>();
    const store = secrets();
    const stored = store.entries();
    const byName = new Map(stored.map((entry) => [entry.name, entry]));
    const items = [...usage.entries()].map(([name, usedBy]) => {
      const entry = byName.get(name);
      return {
        name,
        set: entry?.set ?? false,
        managed: entry?.managed ?? false,
        usedBy,
      };
    });
    for (const entry of stored) {
      if (!usage.has(entry.name)) items.push({ ...entry, usedBy: [] });
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    return c.json({
      revision: store.revision(),
      items,
      unused: store.managedNames().filter((name) => !usage.has(name)),
    });
  });

  app.put("/api/secrets/:name", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      value?: string;
      revision?: string;
    };
    if (typeof body.value !== "string" || !body.value) {
      return c.json({ error: "нужно непустое значение" }, 400);
    }
    if (
      typeof body.revision === "string" &&
      body.revision !== secrets().revision()
    ) {
      return c.json({ error: "секреты изменены на диске", conflict: true }, 409);
    }
    try {
      secrets().set(c.req.param("name"), body.value);
    } catch (error) {
      return c.json({ error: (error as Error).message }, 422);
    }
    return c.json({ ok: true, revision: secrets().revision() });
  });

  app.delete("/api/secrets/:name", (c) => {
    const config = safeConfig(deps.store);
    const name = c.req.param("name");
    const usage = config ? secretUsage(config) : new Map<string, string[]>();
    if (usage.has(name)) {
      return c.json(
        { error: `секрет используется: ${usage.get(name)?.join(", ")}` },
        409,
      );
    }
    const removed = secrets().removeMany([name]);
    return c.json({ removed, revision: secrets().revision() });
  });

  app.post("/api/secrets/cleanup", (c) => {
    const config = safeConfig(deps.store);
    const usage = config ? secretUsage(config) : new Map<string, string[]>();
    const removed = secrets().cleanup(new Set(usage.keys()));
    return c.json({ removed, revision: secrets().revision() });
  });

  app.put("/api/tasks", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      tasks?: unknown;
      revision?: string;
      secrets?: unknown;
      secretsRevision?: string;
    };
    if (!Array.isArray(body.tasks) || typeof body.revision !== "string") {
      return c.json({ error: "нужны tasks и revision" }, 400);
    }
    return respond(
      c,
      saveConfig(
        "tasks",
        { tasks: body.tasks },
        body.revision,
        body.secrets,
        body.secretsRevision,
      ),
    );
  });

  app.put("/api/clients", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      clients?: unknown;
      revision?: string;
      secrets?: unknown;
      secretsRevision?: string;
    };
    if (
      !body.clients ||
      typeof body.clients !== "object" ||
      typeof body.revision !== "string"
    ) {
      return c.json({ error: "нужны clients и revision" }, 400);
    }
    return respond(
      c,
      saveConfig(
        "clients",
        { clients: body.clients },
        body.revision,
        body.secrets,
        body.secretsRevision,
      ),
    );
  });

  app.post("/api/clients/:name/check", async (c) => {
    const config = safeConfig(deps.store);
    if (!config) return c.json({ error: "конфиг не загружен" }, 503);
    return c.json({ items: await checkClient(config, c.req.param("name")) });
  });

  app.get("/api/frequencies", (c) => c.json({ frequencies: FREQS }));

  app.get("/api/keys", async (c) => {
    const [keys, other] = await Promise.all([
      listKeys(keysDir()),
      listKeys(sshDir()),
    ]);
    return c.json({
      dir: prettyPath(keysDir()),
      absDir: keysDir(),
      rootDir: prettyPath(sshDir()),
      sshKeygen: sshKeygenAvailable(),
      keys,
      other,
    });
  });

  app.post("/api/keys", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: unknown;
      client?: unknown;
    };
    try {
      const created = await createKey({
        name: typeof body.name === "string" ? body.name : undefined,
        client: typeof body.client === "string" ? body.client : undefined,
      });
      return c.json(created);
    } catch (error) {
      if (error instanceof KeyError) {
        return c.json({ error: error.message }, 422);
      }
      return c.json(
        { error: (error as Error).message || "не удалось создать ключ" },
        500,
      );
    }
  });

  return app;
}

export type { Task };
