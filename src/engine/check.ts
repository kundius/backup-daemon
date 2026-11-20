import type { LoadedConfig } from "../config/load.ts";
import { requiredEnv } from "../config/load.ts";
import { hasSecret } from "../config/secrets.ts";
import { resolveS3Target } from "../config/target.ts";
import {
  MYSQL_CHECK,
  PG_CHECK,
  RCLONE_NET,
  mysqlDefaultsFile,
  postgresConnection,
  postgresRemote,
  postgresStdin,
  rcloneEnv,
  sourceConnection,
  sourceRemote,
  targetRemote,
} from "./jobs.ts";
import { JobError, runAsync, shellQuote, sshArgv } from "./transport.ts";

export interface CheckItem {
  label: string;
  ok: boolean;
  detail: string;
}

const TOOLS_BY_TYPE: Record<string, string[]> = {
  files: ["rsync"],
  mysql: ["mysqldump", "mysql"],
  postgres: ["pg_dump", "psql"],
};

const TOOL_ORDER = ["rsync", "mysqldump", "mysql", "pg_dump", "psql"];

function clientTools(config: LoadedConfig, clientName: string): string[] {
  const needed = new Set<string>();
  for (const task of config.tasks) {
    if (task.client !== clientName) continue;
    for (const tool of TOOLS_BY_TYPE[task.type] ?? []) needed.add(tool);
  }
  if (needed.size === 0) needed.add("rsync");
  return TOOL_ORDER.filter((tool) => needed.has(tool));
}

export function checkEnv(config: LoadedConfig): CheckItem[] {
  return requiredEnv(config).map((name) => ({
    label: name,
    ok: hasSecret(name),
    detail: hasSecret(name) ? "задана" : "не задана в .env",
  }));
}

export async function checkClient(
  config: LoadedConfig,
  clientName: string,
): Promise<CheckItem[]> {
  const client = config.clients[clientName];
  if (!client) {
    return [
      { label: clientName, ok: false, detail: "клиент не найден в clients.yaml" },
    ];
  }
  const items: CheckItem[] = [];

  if (client.type === "s3") {
    const sources = config.tasks.flatMap((task) =>
      task.client === clientName && task.source ? [{ name: task.name, source: task.source }] : [],
    );
    if (sources.length === 0) {
      return [{ label: clientName, ok: true, detail: "задач с этим клиентом нет" }];
    }
    for (const { name, source } of sources) {
      try {
        await runAsync(
          ["rclone", "lsf", sourceRemote(source), "--max-depth", "1", ...RCLONE_NET],
          { env: rcloneEnv(sourceConnection(client, source)) },
        );
        items.push({
          label: `${name}: S3`,
          ok: true,
          detail: `доступ к bucket ${source.bucket} есть`,
        });
      } catch (error) {
        items.push({
          label: `${name}: S3`,
          ok: false,
          detail: (error as Error).message,
        });
      }
    }
    return items;
  }

  try {
    await runAsync(sshArgv(client, "true"));
    items.push({
      label: `${clientName}: SSH`,
      ok: true,
      detail: `подключение к ${client.user}@${client.host} работает`,
    });
  } catch (error) {
    items.push({
      label: `${clientName}: SSH`,
      ok: false,
      detail: (error as Error).message,
    });
    return items;
  }

  const tools = clientTools(config, clientName);
  try {
    const script = `for t in ${tools.join(" ")}; do command -v $t >/dev/null 2>&1 || echo missing:$t; done`;
    const result = await runAsync(sshArgv(client, script));
    const missing = result.stdout
      .toString("utf8")
      .split("\n")
      .filter((line) => line.startsWith("missing:"))
      .map((line) => line.slice("missing:".length));
    items.push({
      label: `${clientName}: инструменты`,
      ok: missing.length === 0,
      detail: missing.length
        ? `нет на сервере: ${missing.join(", ")}`
        : `есть ${tools.join(", ")}`,
    });
  } catch (error) {
    items.push({
      label: `${clientName}: инструменты`,
      ok: false,
      detail: (error as Error).message,
    });
  }

  for (const task of config.tasks) {
    if (task.client !== clientName || task.type !== "mysql" || !task.mysql) {
      continue;
    }
    try {
      const remote = shellQuote([...MYSQL_CHECK, task.mysql.database]);
      const result = await runAsync(sshArgv(client, remote), {
        input: mysqlDefaultsFile(task.mysql),
      });
      const ok = result.stdout.toString("utf8").trim() === "1";
      items.push({
        label: `${task.name}: MySQL`,
        ok,
        detail: ok
          ? `подключение к базе ${task.mysql.database} работает`
          : "неожиданный ответ сервера",
      });
    } catch (error) {
      items.push({
        label: `${task.name}: MySQL`,
        ok: false,
        detail: (error as Error).message,
      });
    }
  }

  for (const task of config.tasks) {
    if (task.client !== clientName || task.type !== "postgres" || !task.postgres) {
      continue;
    }
    try {
      const remote = postgresRemote([...PG_CHECK, ...postgresConnection(task.postgres)]);
      const result = await runAsync(sshArgv(client, remote), {
        input: postgresStdin(task.postgres),
      });
      const ok = result.stdout.toString("utf8").trim() === "1";
      items.push({
        label: `${task.name}: PostgreSQL`,
        ok,
        detail: ok
          ? `подключение к базе ${task.postgres.database} работает`
          : "неожиданный ответ сервера",
      });
    } catch (error) {
      items.push({
        label: `${task.name}: PostgreSQL`,
        ok: false,
        detail: (error as Error).message,
      });
    }
  }

  return items;
}

export async function checkTarget(config: LoadedConfig): Promise<CheckItem[]> {
  const target = config.settings.s3_target;
  if (!target) return [];
  try {
    const values = resolveS3Target(target);
    await runAsync(
      ["rclone", "lsf", targetRemote(config), "--max-depth", "1", ...RCLONE_NET],
      { env: rcloneEnv(values) },
    );
    return [
      {
        label: "s3_target",
        ok: true,
        detail: `доступ к bucket ${values.bucket} есть`,
      },
    ];
  } catch (error) {
    return [
      { label: "s3_target", ok: false, detail: (error as Error).message },
    ];
  }
}

export async function checkAll(config: LoadedConfig): Promise<CheckItem[]> {
  const items: CheckItem[] = [...checkEnv(config)];
  const clients = new Set(config.tasks.map((task) => task.client));
  for (const name of clients) items.push(...(await checkClient(config, name)));
  items.push(...(await checkTarget(config)));
  return items;
}

export { JobError };
