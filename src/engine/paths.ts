import fs from "node:fs";
import path from "node:path";

import type { Task } from "../../shared/schemas.ts";

type TaskRef = Pick<Task, "project" | "name">;

/** Маркер съёмного тома: снимает проверку device id у local_target. */
export const LOCAL_ROOT_MARKER = ".backup-root";

/** Корень снимков задачи: <local_root>/<проект>/<задача>. */
export function taskRoot(localRoot: string, task: TaskRef): string {
  return path.join(localRoot, task.project, task.name);
}

/** Зеркало облачного источника: <local_root>/<проект>/<задача>/mirror. */
export function mirrorRoot(localRoot: string, task: TaskRef): string {
  return path.join(taskRoot(localRoot, task), "mirror");
}

/** Причина, по которой в local_root нельзя писать снимки, или null. */
export function localRootProblem(localRoot: string): string | null {
  let real: string;
  try {
    real = fs.realpathSync(localRoot);
  } catch {
    return `каталог ${localRoot} не найден`;
  }
  const stats = fs.statSync(real);
  if (!stats.isDirectory()) return `${real} — не каталог`;
  const root = path.parse(real).root;
  if (real !== root && !isMarked(real)) {
    const rootDev = fs.statSync(root).dev;
    if (stats.dev === rootDev) {
      return `${real} лежит на корневом томе, а не на отдельном`;
    }
  }
  try {
    fs.accessSync(real, fs.constants.W_OK);
  } catch {
    return `нет прав на запись в ${real}`;
  }
  return null;
}

function isMarked(real: string): boolean {
  if (fs.existsSync(path.join(real, LOCAL_ROOT_MARKER))) return true;
  const mountPoint = mountPointOf(real);
  return mountPoint !== null && fs.existsSync(path.join(mountPoint, LOCAL_ROOT_MARKER));
}

/** Точка монтирования, на которой лежит путь: самая длинная из mountinfo. */
function mountPointOf(real: string): string | null {
  let info: string;
  try {
    info = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return null;
  }
  let best: string | null = null;
  for (const line of info.split("\n")) {
    const field = line.split(" ")[4];
    if (!field) continue;
    const mountPoint = field.replace(/\\([0-7]{3})/g, (_, oct: string) =>
      String.fromCharCode(Number.parseInt(oct, 8)),
    );
    const inside =
      real === mountPoint ||
      real.startsWith(mountPoint === "/" ? "/" : `${mountPoint}/`);
    if (inside && (best === null || mountPoint.length > best.length)) best = mountPoint;
  }
  return best;
}


export function assertLocalRoot(localRoot: string): void {
  const problem = localRootProblem(localRoot);
  if (problem) throw new Error(`${problem}. Смонтируйте том и повторите`);
}

export function freeSpace(localRoot: string): { free: number; total: number } {
  const stats = fs.statfsSync(localRoot);
  const block = Number(stats.bsize);
  return { free: Number(stats.bavail) * block, total: Number(stats.blocks) * block };
}
