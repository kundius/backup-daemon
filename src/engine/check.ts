import type { LoadedConfig } from "../config/load.ts";
import type { Task } from "../../shared/schemas.ts";
import { requiredEnv } from "../config/load.ts";
import { pathsOf } from "../config/paths.ts";
import { hasSecret } from "../config/secrets.ts";
import { resolveS3Target } from "../config/target.ts";
import { freeSpace, localRootProblem } from "./paths.ts";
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
import {
  JobError,
  ensureSshTooling,
  runAsync,
  shellQuote,
  sshArgv,
  sshEnv,
} from "./transport.ts";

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

function sourceTasks(
  config: LoadedConfig,
  projectName: string,
  sourceName: string,
): Task[] {
  return config.tasks.filter(
    (task) => task.project === projectName && task.source === sourceName,
  );
}

function sourceTools(tasks: Task[]): string[] {
  const needed = new Set<string>();
  for (const task of tasks) {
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

export async function checkSource(
  config: LoadedConfig,
  projectName: string,
  sourceName: string,
): Promise<CheckItem[]> {
  const label = `${projectName}/${sourceName}`;
  const source = config.projects[projectName]?.sources[sourceName];
  if (!source) {
    return [
      { label, ok: false, detail: "источник не найден в projects.yaml" },
    ];
  }
  const items: CheckItem[] = [];
  const tasks = sourceTasks(config, projectName, sourceName);

  if (source.type === "s3") {
    try {
      await runAsync(
        ["rclone", "lsf", sourceRemote(source), "--max-depth", "1", ...RCLONE_NET],
        { env: rcloneEnv(sourceConnection(source)) },
      );
      items.push({
        label: `${label}: S3`,
        ok: true,
        detail: `доступ к bucket ${source.bucket} есть`,
      });
    } catch (error) {
      items.push({
        label: `${label}: S3`,
        ok: false,
        detail: (error as Error).message,
      });
    }
    return items;
  }

  try {
    ensureSshTooling(source);
    await runAsync(sshArgv(source, "true"), { env: sshEnv(source) });
    items.push({
      label: `${label}: SSH`,
      ok: true,
      detail: `подключение к ${source.user}@${source.host} работает`,
    });
  } catch (error) {
    items.push({
      label: `${label}: SSH`,
      ok: false,
      detail: (error as Error).message,
    });
    return items;
  }

  const tools = sourceTools(tasks);
  try {
    const script = `for t in ${tools.join(" ")}; do command -v $t >/dev/null 2>&1 || echo missing:$t; done`;
    const result = await runAsync(sshArgv(source, script), {
      env: sshEnv(source),
    });
    const missing = result.stdout
      .toString("utf8")
      .split("\n")
      .filter((line) => line.startsWith("missing:"))
      .map((line) => line.slice("missing:".length));
    items.push({
      label: `${label}: инструменты`,
      ok: missing.length === 0,
      detail: missing.length
        ? `нет на сервере: ${missing.join(", ")}`
        : `есть ${tools.join(", ")}`,
    });
  } catch (error) {
    items.push({
      label: `${label}: инструменты`,
      ok: false,
      detail: (error as Error).message,
    });
  }

  for (const task of tasks) {
    if (task.type !== "mysql" || !task.mysql) continue;
    try {
      const remote = shellQuote([...MYSQL_CHECK, task.mysql.database]);
      const result = await runAsync(sshArgv(source, remote), {
        input: mysqlDefaultsFile(task.mysql),
        env: sshEnv(source),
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

  for (const task of tasks) {
    if (task.type !== "postgres" || !task.postgres) continue;
    try {
      const remote = postgresRemote([...PG_CHECK, ...postgresConnection(task.postgres)]);
      const result = await runAsync(sshArgv(source, remote), {
        input: postgresStdin(task.postgres),
        env: sshEnv(source),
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

function formatBytes(bytes: number): string {
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

export function checkLocalRoot(config: LoadedConfig): CheckItem[] {
  const root = pathsOf(config.settings).localRoot;
  const problem = localRootProblem(root);
  if (problem) return [{ label: "local_target", ok: false, detail: problem }];
  const { free, total } = freeSpace(root);
  const low = total > 0 && free / total < 0.1;
  const detail = `свободно ${formatBytes(free)} из ${formatBytes(total)}`;
  return [
    {
      label: "local_target",
      ok: !low,
      detail: low ? `${detail} — меньше 10%` : detail,
    },
  ];
}

export async function checkAll(config: LoadedConfig): Promise<CheckItem[]> {
  const items: CheckItem[] = [...checkEnv(config), ...checkLocalRoot(config)];
  for (const [projectName, project] of Object.entries(config.projects)) {
    for (const sourceName of Object.keys(project.sources)) {
      items.push(...(await checkSource(config, projectName, sourceName)));
    }
  }
  items.push(...(await checkTarget(config)));
  return items;
}

export { JobError };
