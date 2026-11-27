import path from "node:path";
import { parseArgs } from "node:util";

import { pathsOf } from "./config/paths.ts";
import { ConfigError, PROJECT_DIR, loadContext, stateDirOf } from "./config/load.ts";
import { initSecrets } from "./config/secrets.ts";
import { ConfigStore } from "./config/store.ts";
import { checkAll } from "./engine/check.ts";
import { migrateProjects } from "./migrate.ts";
import { assertLocalRoot } from "./engine/paths.ts";
import { Scheduler, type Side } from "./engine/scheduler.ts";
import { State } from "./engine/state.ts";
import { acquireLock } from "./lock.ts";
import { initLog, log, logPath } from "./log.ts";
import { startWebServer, type WebServer } from "./server.ts";

export const VERSION = "0.2.0";

const HELP = `Использование: node src/main.ts <команда> [опции]

Команды:
  check              проверить конфиги, переменные, SSH, базы и S3
  status             состояние всех задач
  run                выполнить задачи сейчас
  daemon             работать по расписанию и отдавать веб-интерфейс
  migrate-projects   перенести clients.yaml и tasks.yaml в projects.yaml

Опции:
  --config-dir <путь>   каталог конфигов (по умолчанию config)
  --task <имя>          только одна задача (или проект/задача)
  --project <имя>       только один проект
  --side local|s3       только одна сторона
  --dry-run             для migrate-projects: только показать план
  -h, --help
`;

function printIssues(error: ConfigError): void {
  console.error(`Ошибка конфига: ${error.message}`);
  for (const issue of error.issues.slice(1)) {
    console.error(`  ${issue.path ? `${issue.path}: ` : ""}${issue.message}`);
  }
}

function printRows(rows: ReturnType<Scheduler["rows"]>): void {
  const header = ["ЗАДАЧА", "СТОРОНА", "РАСПИСАНИЕ", "СОСТОЯНИЕ", "ПОСЛЕДНИЙ УСПЕХ", "ОШИБКА"];
  const widths = [36, 7, 18, 10, 19, 40];
  const line = (cells: string[]) =>
    cells.map((cell, index) => cell.padEnd(widths[index]).slice(0, widths[index])).join(" ");
  console.log(line(header));
  for (const row of rows) {
    console.log(
      line([
        `${row.project}/${row.task}`,
        row.side,
        `${row.every} ${row.at}`,
        row.status,
        row.lastSuccessAt ? row.lastSuccessAt.slice(0, 19).replace("T", " ") : "-",
        row.lastError ?? "",
      ]),
    );
  }
}

function ensureLocalRoot(localRoot: string): boolean {
  try {
    assertLocalRoot(localRoot);
    return true;
  } catch (error) {
    console.error((error as Error).message);
    return false;
  }
}

export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "config-dir": { type: "string" },
        task: { type: "string" },
        project: { type: "string" },
        side: { type: "string" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }

  const command = parsed.positionals[0] ?? "status";
  if (parsed.values.help || command === "help") {
    console.log(HELP);
    return 0;
  }
  if (!["check", "status", "run", "daemon", "migrate-projects"].includes(command)) {
    console.error(`Неизвестная команда: ${command}\n`);
    console.log(HELP);
    return 2;
  }

  const configDir = path.resolve(
    parsed.values["config-dir"] ?? path.join(PROJECT_DIR, "config"),
  );

  if (command === "migrate-projects") {
    try {
      const lines = migrateProjects({
        configDir,
        dryRun: Boolean(parsed.values["dry-run"]),
      });
      for (const line of lines) console.log(line);
      if (parsed.values["dry-run"]) console.log("\nЭто план. Повторите без --dry-run.");
      return 0;
    } catch (error) {
      if (error instanceof ConfigError) printIssues(error);
      else console.error((error as Error).message);
      return 2;
    }
  }

  let config;
  try {
    config = loadContext(configDir);
  } catch (error) {
    if (error instanceof ConfigError) {
      printIssues(error);
      return 2;
    }
    console.error((error as Error).message);
    return 2;
  }

  const stateDir = stateDirOf(config.settings);
  initSecrets(stateDir);
  initLog(stateDir);
  const paths = pathsOf(config.settings);
  const state = new State(path.join(paths.stateDir, "state.json"));
  const scheduler = new Scheduler(config, state);

  if (command === "check") {
    const items = await checkAll(config);
    for (const item of items) {
      console.log(`  ${item.ok ? "OK  " : "FAIL"} ${item.label}: ${item.detail}`);
    }
    const failed = items.filter((item) => !item.ok).length;
    console.log(`\nИтог: ${failed ? `проблем: ${failed}` : "всё в порядке"}`);
    return failed ? 1 : 0;
  }

  if (command === "status") {
    printRows(scheduler.rows());
    return 0;
  }

  if (command === "run") {
    const side = parsed.values.side as Side | undefined;
    if (side && side !== "local" && side !== "s3") {
      console.error("--side должен быть local или s3");
      return 2;
    }
    const task = parsed.values.task;
    const taskProject = task?.includes("/") ? task.slice(0, task.indexOf("/")) : undefined;
    const taskName = task?.includes("/") ? task.slice(task.indexOf("/") + 1) : task;
    const selected = scheduler.jobs.filter(
      (job) =>
        (!taskProject || job.task.project === taskProject) &&
        (!taskName || job.task.name === taskName) &&
        (!parsed.values.project || job.task.project === parsed.values.project) &&
        (!side || job.side === side),
    );
    if (!selected.length) {
      console.error("Нет задач, подходящих под фильтры.");
      return 2;
    }
    if (!ensureLocalRoot(paths.localRoot)) return 1;
    const release = acquireLock(path.join(paths.stateDir, "backup.lock"));
    try {
      const ok = await scheduler.runManual(selected);
      return ok ? 0 : 1;
    } finally {
      release();
    }
  }

  if (!ensureLocalRoot(paths.localRoot)) return 1;
  const release = acquireLock(path.join(paths.stateDir, "backup.lock"));
  const store = new ConfigStore(configDir);
  store.start();
  store.subscribe((next) => scheduler.reload(next));
  store.startWatching();

  let server: WebServer | null = null;
  if (config.settings.web.enabled) {
    server = startWebServer({
      store,
      scheduler,
      port: config.settings.web.port,
      version: VERSION,
    });
    log.info(`логи: ${logPath()}`);
  }

  scheduler.start();

  await new Promise<void>((resolve) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      log.info("получен сигнал остановки, жду текущие задачи");
      scheduler.stop();
      void scheduler.waitIdle(30000).then(() => {
        server?.close();
        release();
        resolve();
      });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });

  return 0;
}
