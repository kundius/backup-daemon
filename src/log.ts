import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 5_000_000;
const KEEP = 5;
const LEVELS = { info: "INFO", warn: "WARN", error: "ERROR" } as const;
export type Level = keyof typeof LEVELS;

let logFile: string | null = null;

export function initLog(stateDir: string): string {
  fs.mkdirSync(stateDir, { recursive: true });
  logFile = path.join(stateDir, "backup.log");
  return logFile;
}

export function logPath(): string {
  return logFile ?? path.join(process.cwd(), "backup.log");
}

function rotate(file: string): void {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < MAX_BYTES) return;
    for (let index = KEEP - 1; index >= 1; index -= 1) {
      const from = `${file}.${index}`;
      const to = `${file}.${index + 1}`;
      if (fs.existsSync(from)) fs.renameSync(from, to);
    }
    fs.renameSync(file, `${file}.1`);
  } catch {
    // ротация не должна ломать запись
  }
}

function write(level: Level, message: string): void {
  const line = `${new Date().toISOString()} ${LEVELS[level]} ${message}`;
  const target = logFile;
  if (target) {
    try {
      rotate(target);
      fs.appendFileSync(target, `${line}\n`, "utf8");
    } catch {
      // не теряем работу из-за лога
    }
  }
  const stream = level === "error" ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

export const log = {
  info: (message: string) => write("info", message),
  warn: (message: string) => write("warn", message),
  error: (message: string) => write("error", message),
};

export interface LogEntry {
  line: string;
  level: Level;
}

export function readLogTail(
  lines: number,
  filter: { task?: string; level?: Level } = {},
): LogEntry[] {
  const file = logFile;
  if (!file || !fs.existsSync(file)) return [];
  const content = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  const result: LogEntry[] = [];
  for (const line of content) {
    const match = /^\S+ (INFO|WARN|ERROR) (.*)$/.exec(line);
    const level = match
      ? match[1] === "ERROR"
        ? "error"
        : match[1] === "WARN"
          ? "warn"
          : "info"
      : "info";
    if (filter.level && level !== filter.level) continue;
    if (filter.task && !line.includes(filter.task)) continue;
    result.push({ line, level });
  }
  return result.slice(-lines);
}
