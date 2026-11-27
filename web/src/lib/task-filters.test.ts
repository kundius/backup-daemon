import { describe, expect, it } from "vitest";

import type { Task } from "@shared/schemas";

import {
  filterTasks,
  projectOptions,
  hasActiveFilters,
  TYPE_OPTIONS,
  type TaskFilters,
} from "./task-filters";

const tasks = [
  { project: "site1", name: "files", type: "files" },
  { project: "site1", name: "shop-db", type: "mysql" },
  { project: "Cloud", name: "mirror", type: "s3" },
  { project: "anna", name: "blog", type: "files" },
] as unknown as Task[];

const EMPTY: TaskFilters = { query: "", types: [], project: "" };

describe("TYPE_OPTIONS", () => {
  it("подписывает типы задач", () => {
    expect(TYPE_OPTIONS).toEqual([
      { value: "files", label: "файлы" },
      { value: "mysql", label: "MySQL" },
      { value: "postgres", label: "PostgreSQL" },
      { value: "s3", label: "облако" },
    ]);
  });
});

describe("projectOptions", () => {
  it("уникальные проекты, отсортированные по-русски", () => {
    expect(projectOptions(tasks).map((option) => option.value)).toEqual([
      "anna",
      "Cloud",
      "site1",
    ]);
  });
});

describe("filterTasks", () => {
  it("без фильтров возвращает всё", () => {
    expect(filterTasks(tasks, EMPTY)).toHaveLength(4);
  });

  it("поиск по проекту и имени без учёта регистра и пробелов", () => {
    expect(filterTasks(tasks, { ...EMPTY, query: "  SITE " }).map((t) => t.name)).toEqual([
      "files",
      "shop-db",
    ]);
    expect(filterTasks(tasks, { ...EMPTY, query: "  FILES " }).map((t) => t.name)).toEqual([
      "files",
    ]);
  });

  it("фильтр по типам — любой из выбранных", () => {
    expect(filterTasks(tasks, { ...EMPTY, types: ["files", "s3"] })).toHaveLength(3);
  });

  it("фильтр по проекту — точное совпадение", () => {
    expect(filterTasks(tasks, { ...EMPTY, project: "site1" })).toHaveLength(2);
    expect(filterTasks(tasks, { ...EMPTY, project: "site" })).toHaveLength(0);
  });

  it("комбинация фильтров", () => {
    expect(
      filterTasks(tasks, { query: "shop", types: ["mysql"], project: "site1" }).map((t) => t.name),
    ).toEqual(["shop-db"]);
  });
});

describe("hasActiveFilters", () => {
  it("срабатывает на любой заполненный фильтр", () => {
    expect(hasActiveFilters(EMPTY)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY, query: "   " })).toBe(false);
    expect(hasActiveFilters({ ...EMPTY, query: "a" })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY, types: ["s3"] })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY, project: "x" })).toBe(true);
  });
});
