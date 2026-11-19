import path from "node:path";

import type { Task } from "../../shared/schemas.ts";

type TaskRef = Pick<Task, "client" | "name">;

/** Корень снимков задачи: <local_root>/<клиент>/<задача>. */
export function taskRoot(localRoot: string, task: TaskRef): string {
  return path.join(localRoot, task.client, task.name);
}

/** Зеркало облачного клиента: <local_root>/<клиент>/<задача>/mirror. */
export function mirrorRoot(localRoot: string, task: TaskRef): string {
  return path.join(taskRoot(localRoot, task), "mirror");
}
