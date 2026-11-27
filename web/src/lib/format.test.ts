import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatDate,
  formatDay,
  formatDuration,
  formatNextRun,
  formatRelative,
  nextRun,
  plural,
  statusMeta,
} from "./format";

afterEach(() => {
  vi.useRealTimers();
});

describe("formatDate", () => {
  it("пустая или битая дата — прочерк", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate("не дата")).toBe("—");
  });

  it("дата с временем и без", () => {
    const iso = "2026-11-19T10:30:00Z";
    expect(formatDate(iso)).toMatch(/2026/);
    expect(formatDate(iso, false)).toMatch(/2026/);
    expect(formatDate(iso, false).length).toBeLessThan(formatDate(iso).length);
  });
});

describe("formatRelative", () => {
  it("без значения или с битой датой — «никогда»", () => {
    expect(formatRelative(null)).toBe("никогда");
    expect(formatRelative("мусор")).toBe("никогда");
  });

  it("подбирает единицу времени", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-19T12:00:00Z"));
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatRelative(ago(10_000))).toBe("только что");
    expect(formatRelative(ago(5 * 60_000))).toBe("5 мин назад");
    expect(formatRelative(ago(3 * 3600_000))).toBe("3 ч назад");
    expect(formatRelative(ago(2 * 86400_000))).toBe("2 дн назад");
    expect(formatRelative(ago(40 * 86400_000))).toMatch(/2026|2025/);
  });
});

describe("formatDuration", () => {
  it("миллисекунды, секунды и минуты", () => {
    expect(formatDuration(500)).toBe("500 мс");
    expect(formatDuration(42_000)).toBe("42 с");
    expect(formatDuration(125_000)).toBe("2 мин 5 с");
  });
});

describe("statusMeta", () => {
  it("известный статус и запасной вариант", () => {
    expect(statusMeta("done").label).toBe("Готово");
    expect(statusMeta("что-то").label).toBe("Запланировано");
  });
});

describe("plural", () => {
  it("склоняет по русским правилам", () => {
    const forms = (n: number) => plural(n, "файл", "файла", "файлов");
    expect(forms(1)).toBe("файл");
    expect(forms(2)).toBe("файла");
    expect(forms(4)).toBe("файла");
    expect(forms(5)).toBe("файлов");
    expect(forms(11)).toBe("файлов");
    expect(forms(12)).toBe("файлов");
    expect(forms(21)).toBe("файл");
    expect(forms(112)).toBe("файлов");
    expect(forms(122)).toBe("файла");
  });
});

describe("formatDay", () => {
  it("возвращает короткую дату", () => {
    expect(formatDay("2026-11-19")).toMatch(/19/);
  });
});

describe("nextRun", () => {
  const now = new Date(2026, 10, 19, 12, 0);

  it("ежедневный запуск — на следующий день в указанное время", () => {
    const next = nextRun("1d", "03:30", now);
    expect(next.getDate()).toBe(20);
    expect(next.getHours()).toBe(3);
    expect(next.getMinutes()).toBe(30);
  });

  it("еженедельный — в пределах следующих семи дней", () => {
    const next = nextRun("1w", "sun 04:00", now);
    const days = (next.getTime() - now.getTime()) / 86400_000;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThanOrEqual(7);
  });

  it("ежемесячный — в следующем месяце", () => {
    const next = nextRun("1mo", "1 05:00", now);
    expect(next.getMonth()).toBe(11);
  });

  it("ежеквартальный — в следующем квартале", () => {
    const next = nextRun("1q", "1 05:00", now);
    expect(next.getMonth()).toBe(0);
    expect(next.getFullYear()).toBe(2027);
    expect(next.getDate()).toBe(1);
  });

  it("часовой интервал — ближайший слот", () => {
    const next = nextRun("6h", "00:00", now);
    expect(next.getHours()).toBe(18);
    expect(next.getDate()).toBe(19);
  });
});

describe("formatNextRun", () => {
  const now = new Date(2026, 10, 19, 12, 0);

  it("сегодня, завтра и дальше", () => {
    expect(formatNextRun(new Date(2026, 10, 19, 18, 5), now)).toMatch(/^Сегодня 18:05$/);
    expect(formatNextRun(new Date(2026, 10, 20, 3, 30), now)).toMatch(/^Завтра 03:30$/);
    expect(formatNextRun(new Date(2026, 10, 25, 3, 30), now)).toMatch(/^\S+, 25\.11 03:30$/);
  });
});
