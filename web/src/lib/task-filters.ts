import type { Task } from "@shared/schemas";

import { TYPE_LABEL } from "./format";

export type TaskFilters = {
  query: string;
  types: string[];
  project: string;
};

export type FilterOption = {
  label: string;
  value: string;
};

export const TYPE_OPTIONS: FilterOption[] = (["files", "mysql", "postgres", "s3"] as const).map(
  (value) => ({ value, label: TYPE_LABEL[value] }),
);

/** Уникальные проекты из задач — для селекта фильтра. */
export function projectOptions(tasks: Task[]): FilterOption[] {
  return Array.from(new Set(tasks.map((task) => task.project)))
    .sort((a, b) => a.localeCompare(b, "ru"))
    .map((value) => ({ value, label: value }));
}

/** Поиск по проекту и названию; тип и проект — точное совпадение. */
export function filterTasks(tasks: Task[], filters: TaskFilters): Task[] {
  const query = filters.query.trim().toLowerCase();
  return tasks.filter((task) => {
    if (
      query &&
      !task.name.toLowerCase().includes(query) &&
      !task.project.toLowerCase().includes(query)
    ) {
      return false;
    }
    if (filters.types.length > 0 && !filters.types.includes(task.type)) return false;
    if (filters.project && task.project !== filters.project) return false;
    return true;
  });
}

export function hasActiveFilters(filters: TaskFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.types.length > 0 ||
    filters.project.length > 0
  );
}
