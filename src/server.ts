import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { PROJECT_DIR } from "./config/load.ts";
import { createApi, type ApiDeps } from "./api/routes.ts";
import { csrfToken } from "./api/security.ts";
import { log } from "./log.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

const PLACEHOLDER = `<!doctype html>
<html lang="ru">
<head><meta charset="utf-8"><title>Бекапы</title>
<style>body{font-family:system-ui,sans-serif;background:#141211;color:#f1ebe3;display:grid;place-items:center;height:100vh;margin:0}main{max-width:36rem;padding:2rem;background:rgba(38,34,31,.72);border:1px solid rgba(255,255,255,.09);border-radius:18px}code{background:rgba(255,255,255,.08);padding:.15rem .4rem;border-radius:6px}</style>
</head><body><main><h1>Интерфейс не собран</h1>
<p>Соберите веб-приложение командой <code>npm run build -w web</code> и обновите страницу.</p>
<p>API уже работает: <code>/api/status</code>.</p></main></body></html>`;

export interface WebServer {
  close: () => void;
}

export function startWebServer(deps: ApiDeps): WebServer {
  const app = new Hono();
  app.route("/", createApi(deps));

  const dist = path.join(PROJECT_DIR, "web", "dist");
  const indexFile = path.join(dist, "index.html");

  app.get("*", (c) => {
    const pathname = decodeURIComponent(new URL(c.req.url).pathname);
    if (pathname.startsWith("/api/")) {
      return c.json({ error: "не найдено" }, 404);
    }
    if (!fs.existsSync(indexFile)) {
      return new Response(PLACEHOLDER, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    const candidate = path.normalize(path.join(dist, pathname));
    if (
      candidate.startsWith(dist) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const extension = path.extname(candidate);
      return new Response(new Uint8Array(fs.readFileSync(candidate)), {
        headers: {
          "content-type": MIME[extension] ?? "application/octet-stream",
          "cache-control": pathname.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        },
      });
    }
    return new Response(new Uint8Array(fs.readFileSync(indexFile)), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  });

  const config = deps.store.get();
  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.settings.web.host,
      port: deps.port,
    },
    (info) => {
      log.info(
        `интерфейс: http://${config.settings.web.host}:${info.port} (токен ${csrfToken.slice(0, 8)}…)`,
      );
    },
  );

  return {
    close: () => {
      server.close();
    },
  };
}
