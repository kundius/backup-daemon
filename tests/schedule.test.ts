import { describe, expect, it } from "vitest";

import {
  ScheduleError,
  formatAt,
  keepByRetention,
  lastSlot,
  nextSlot,
  parseCadence,
  parseEvery,
  parseStamp,
  retentionCutoff,
  stampOf,
  type Retention,
} from "../shared/schedule.ts";

function retention(overrides: Partial<Retention> = {}): Retention {
  return {
    last: 0,
    hours: 0,
    days: 0,
    weeks: 0,
    months: 0,
    quarters: 0,
    ...overrides,
  };
}

describe("частота", () => {
  it("разбирает интервалы и нормализует запись", () => {
    expect(parseEvery("15m")).toMatchObject({ every: "15m", unit: "m", amount: 15 });
    expect(parseEvery(" 6h ")).toMatchObject({ every: "6h", unit: "h", amount: 6 });
    expect(parseEvery("1mo")).toMatchObject({ every: "1mo", unit: "mo" });
    expect(parseEvery("1q")).toMatchObject({ every: "1q", unit: "q" });
  });

  it("отклоняет неверные интервалы", () => {
    expect(() => parseEvery("0h")).toThrow(ScheduleError);
    expect(() => parseEvery("2d")).toThrow(ScheduleError);
    expect(() => parseEvery("каждый час")).toThrow(ScheduleError);
    expect(() => parseEvery(930 as unknown as string)).toThrow(ScheduleError);
  });
});

describe("время и слоты", () => {
  it("ежедневно: до времени берёт вчера", () => {
    const cadence = parseCadence("1d", "03:30");
    expect(lastSlot(cadence, new Date("2026-11-12T02:00:00")).toISOString()).toBe(
      new Date("2026-11-11T03:30:00").toISOString(),
    );
  });

  it("ежедневно: после времени берёт сегодня", () => {
    const cadence = parseCadence("1d", "03:30");
    expect(lastSlot(cadence, new Date("2026-11-12T04:00:00")).toISOString()).toBe(
      new Date("2026-11-12T03:30:00").toISOString(),
    );
  });

  it("еженедельно: последнее воскресенье", () => {
    const cadence = parseCadence("1w", "sun 04:00");
    expect(lastSlot(cadence, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-11-08T04:00:00").toISOString(),
    );
  });

  it("еженедельно: в тот же день до времени — прошлая неделя", () => {
    const cadence = parseCadence("1w", "thu 09:00");
    expect(lastSlot(cadence, new Date("2026-11-12T08:00:00")).toISOString()).toBe(
      new Date("2026-11-05T09:00:00").toISOString(),
    );
  });

  it("ежемесячно", () => {
    const cadence = parseCadence("1mo", "1 05:00");
    expect(lastSlot(cadence, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-11-01T05:00:00").toISOString(),
    );
    expect(lastSlot(cadence, new Date("2026-11-01T04:00:00")).toISOString()).toBe(
      new Date("2026-10-01T05:00:00").toISOString(),
    );
  });

  it("ежеквартально", () => {
    const cadence = parseCadence("1q", "1 05:00");
    expect(lastSlot(cadence, new Date("2026-11-12T10:00:00")).toISOString()).toBe(
      new Date("2026-10-01T05:00:00").toISOString(),
    );
    expect(lastSlot(cadence, new Date("2026-10-01T04:00:00")).toISOString()).toBe(
      new Date("2026-07-01T05:00:00").toISOString(),
    );
  });

  it("часовой интервал", () => {
    const cadence = parseCadence("6h", "00:00");
    expect(lastSlot(cadence, new Date("2026-11-12T13:10:00")).toISOString()).toBe(
      new Date("2026-11-12T12:00:00").toISOString(),
    );
    expect(lastSlot(cadence, new Date("2026-11-12T02:10:00")).toISOString()).toBe(
      new Date("2026-11-12T00:00:00").toISOString(),
    );
  });

  it("минутный интервал", () => {
    const cadence = parseCadence("15m", "00:00");
    expect(lastSlot(cadence, new Date("2026-11-12T03:31:00")).toISOString()).toBe(
      new Date("2026-11-12T03:30:00").toISOString(),
    );
  });

  it("следующий слот", () => {
    expect(
      nextSlot(parseCadence("1d", "03:30"), new Date("2026-11-12T03:30:00")).toISOString(),
    ).toBe(new Date("2026-11-13T03:30:00").toISOString());
    expect(
      nextSlot(parseCadence("1mo", "1 05:00"), new Date("2026-11-01T05:00:00")).toISOString(),
    ).toBe(new Date("2026-12-01T05:00:00").toISOString());
  });

  it("неверные значения", () => {
    expect(() => parseCadence("1w", "funday 04:00")).toThrow(ScheduleError);
    expect(() => parseCadence("1mo", "31 04:00")).toThrow(ScheduleError);
    expect(() => parseCadence("1q", "29 04:00")).toThrow(ScheduleError);
    expect(() => parseCadence("1d", "25:00")).toThrow(ScheduleError);
    expect(() => parseCadence("1d", "03:00 04:00")).toThrow(ScheduleError);
  });

  it("formatAt восстанавливает якорь", () => {
    expect(formatAt(parseCadence("1d", "03:30"))).toBe("03:30");
    expect(formatAt(parseCadence("1w", "sun 04:00"))).toBe("sun 04:00");
    expect(formatAt(parseCadence("1mo", "5 05:00"))).toBe("5 05:00");
  });
});

describe("метки снимков", () => {
  it("новая метка с временем", () => {
    expect(stampOf(new Date("2026-11-12T03:30:15"))).toBe("2026-11-12T03-30-15");
    expect(parseStamp("2026-11-12T03-30-15")?.getTime()).toBe(
      new Date("2026-11-12T03:30:15").getTime(),
    );
  });

  it("старые периодические метки", () => {
    expect(parseStamp("2026-11-12")?.getTime()).toBe(new Date(2026, 10, 12).getTime());
    expect(parseStamp("2026-11")?.getTime()).toBe(new Date(2026, 10, 1).getTime());
    expect(parseStamp("2026-Q4")?.getTime()).toBe(new Date(2026, 9, 1).getTime());
    expect(parseStamp("2026-W45")?.getTime()).toBe(new Date(2026, 10, 2).getTime());
    expect(parseStamp("не дата")).toBeNull();
  });
});

describe("retention", () => {
  const now = new Date("2026-11-21T12:00:00");
  const items = [
    21, 20, 19, 14, 7, 1, 0,
  ].map((day) => ({
    createdAt: new Date(2026, 10, day, 3, 0, 0),
    day,
  }));

  it("last оставляет самые новые", () => {
    const keep = keepByRetention(items, retention({ last: 2 }), now);
    expect([...keep].map((item) => item.day).sort((a, b) => b - a)).toEqual([21, 20]);
  });

  it("дни берут по одному снимку на день", () => {
    const keep = keepByRetention(items, retention({ days: 3 }), now);
    expect([...keep].map((item) => item.day).sort((a, b) => b - a)).toEqual([21, 20, 19]);
  });

  it("недели и месяцы добавляют старые снимки", () => {
    const keep = keepByRetention(items, retention({ days: 1, weeks: 2, months: 1 }), now);
    expect([...keep].map((item) => item.day).sort((a, b) => b - a)).toEqual([21, 14]);
  });

  it("retentionCutoff берёт самую длинную границу", () => {
    expect(retentionCutoff(retention({ days: 7, quarters: 1 }), now).getTime()).toBe(
      new Date(2026, 7, 1).getTime(),
    );
  });
});
