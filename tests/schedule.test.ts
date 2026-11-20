import { describe, expect, it } from "vitest";

import {
  ScheduleError,
  lastSlot,
  parseAt,
  slotStamp,
} from "../shared/schedule.ts";

describe("расписания", () => {
  it("ежедневно: до времени берёт вчера", () => {
    const schedule = parseAt("daily", "03:30");
    expect(lastSlot(schedule, new Date("2026-11-12T02:00:00")).toISOString()).toBe(
      new Date("2026-11-11T03:30:00").toISOString(),
    );
  });

  it("ежедневно: после времени берёт сегодня", () => {
    const schedule = parseAt("daily", "03:30");
    expect(lastSlot(schedule, new Date("2026-11-12T04:00:00")).toISOString()).toBe(
      new Date("2026-11-12T03:30:00").toISOString(),
    );
  });

  it("еженедельно: последнее воскресенье", () => {
    const schedule = parseAt("weekly", "sun 04:00");
    expect(lastSlot(schedule, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-11-08T04:00:00").toISOString(),
    );
  });

  it("еженедельно: в тот же день до времени — прошлая неделя", () => {
    const schedule = parseAt("weekly", "thu 09:00");
    expect(lastSlot(schedule, new Date("2026-11-12T08:00:00")).toISOString()).toBe(
      new Date("2026-11-05T09:00:00").toISOString(),
    );
  });

  it("ежемесячно", () => {
    const schedule = parseAt("monthly", "1 05:00");
    expect(lastSlot(schedule, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-11-01T05:00:00").toISOString(),
    );
    expect(lastSlot(schedule, new Date("2026-11-01T04:00:00")).toISOString()).toBe(
      new Date("2026-10-01T05:00:00").toISOString(),
    );
  });

  it("ежеквартально", () => {
    const schedule = parseAt("quarterly", "1 05:00");
    expect(lastSlot(schedule, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-10-01T05:00:00").toISOString(),
    );
    expect(lastSlot(schedule, new Date("2026-10-01T04:00:00")).toISOString()).toBe(
      new Date("2026-07-01T05:00:00").toISOString(),
    );
    expect(lastSlot(schedule, new Date("2026-01-01T04:00:00")).toISOString()).toBe(
      new Date("2025-10-01T05:00:00").toISOString(),
    );
  });

  it("ежеквартально: свой день в первом месяце квартала", () => {
    const schedule = parseAt("quarterly", "15 05:00");
    expect(lastSlot(schedule, new Date("2026-12-20T10:00:00")).toISOString()).toBe(
      new Date("2026-10-15T05:00:00").toISOString(),
    );
  });

  it("неверные значения", () => {
    expect(() => parseAt("daily", 930 as unknown as string)).toThrow(ScheduleError);
    expect(() => parseAt("weekly", "funday 04:00")).toThrow(ScheduleError);
    expect(() => parseAt("monthly", "31 04:00")).toThrow(ScheduleError);
    expect(() => parseAt("quarterly", "29 04:00")).toThrow(ScheduleError);
    expect(() => parseAt("daily", "25:00")).toThrow(ScheduleError);
  });

  it("метки снимков", () => {
    expect(slotStamp("daily", new Date("2026-11-12T03:00:00"))).toBe("2026-11-12");
    expect(slotStamp("weekly", new Date("2026-11-08T04:00:00"))).toBe("2026-W45");
    expect(slotStamp("monthly", new Date("2026-11-01T05:00:00"))).toBe("2026-11");
    expect(slotStamp("quarterly", new Date("2026-11-01T05:00:00"))).toBe("2026-Q4");
  });
});
