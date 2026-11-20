import { describe, expect, it } from "vitest";

import type { Task } from "@shared/schemas";

import {
  clientOptions,
  filterTasks,
  hasActiveFilters,
  TYPE_OPTIONS,
  type TaskFilters,
} from "./task-filters";

const tasks = [
  { name: "Site-Files", type: "files", client: "site1" },
  { name: "shop-db", type: "mysql", client: "site1" },
  { name: "cloud-mirror", type: "s3", client: "Cloud" },
  { name: "blog", type: "files", client: "anna" },
] as unknown as Task[];

const EMPTY: TaskFilters = { query: "", types: [], client: "" };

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

describe("clientOptions", () => {
  it("уникальные клиенты, отсортированные по-русски", () => {
    expect(clientOptions(tasks).map((option) => option.value)).toEqual([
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

  it("поиск по имени без учёта регистра и пробелов", () => {
    expect(filterTasks(tasks, { ...EMPTY, query: "  SITE " }).map((t) => t.name)).toEqual([
      "Site-Files",
    ]);
  });

  it("фильтр по типам — любой из выбранных", () => {
    expect(filterTasks(tasks, { ...EMPTY, types: ["files", "s3"] })).toHaveLength(3);
  });

  it("фильтр по клиенту — точное совпадение", () => {
    expect(filterTasks(tasks, { ...EMPTY, client: "site1" })).toHaveLength(2);
    expect(filterTasks(tasks, { ...EMPTY, client: "site" })).toHaveLength(0);
  });

  it("комбинация фильтров", () => {
    expect(
      filterTasks(tasks, { query: "shop", types: ["mysql"], client: "site1" }).map((t) => t.name),
    ).toEqual(["shop-db"]);
  });
});

describe("hasActiveFilters", () => {
  it("срабатывает на любой заполненный фильтр", () => {
    expect(hasActiveFilters(EMPTY)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY, query: "   " })).toBe(false);
    expect(hasActiveFilters({ ...EMPTY, query: "a" })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY, types: ["s3"] })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY, client: "x" })).toBe(true);
  });
});
