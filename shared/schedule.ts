export const FREQS = ["daily", "weekly", "monthly", "quarterly"] as const;
export type Freq = (typeof FREQS)[number];

export const LEGACY_EVERY: Record<Freq, string> = {
  daily: "1d",
  weekly: "1w",
  monthly: "1mo",
  quarterly: "1q",
};

export const LEGACY_AT: Record<Freq, string> = {
  daily: "03:00",
  weekly: "sun 03:00",
  monthly: "1 03:00",
  quarterly: "1 03:00",
};

export const WEEKDAYS: Record<string, number> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

export type Unit = "m" | "h" | "d" | "w" | "mo" | "q";

export const UNITS: readonly Unit[] = ["m", "h", "d", "w", "mo", "q"];

/** Пресеты частоты для интерфейса. */
export const EVERY_PRESETS = [
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
  "1w",
  "1mo",
  "1q",
] as const;

export interface Every {
  every: string;
  unit: Unit;
  amount: number;
}

export interface Cadence extends Every {
  hour: number;
  minute: number;
  weekday?: number;
  day?: number;
}

export interface Retention {
  last: number;
  hours: number;
  days: number;
  weeks: number;
  months: number;
  quarters: number;
}

export const RETENTION_KEYS = [
  "last",
  "hours",
  "days",
  "weeks",
  "months",
  "quarters",
] as const;

export type RetentionKey = (typeof RETENTION_KEYS)[number];

export const DEFAULT_RETENTION: Retention = {
  last: 0,
  hours: 0,
  days: 7,
  weeks: 4,
  months: 12,
  quarters: 8,
};

export const DEFAULT_AT: Record<Unit, string> = {
  m: "00:00",
  h: "00:00",
  d: "03:00",
  w: "sun 03:00",
  mo: "1 03:00",
  q: "1 03:00",
};

export class ScheduleError extends Error {}

const TIME_RE = /^(\d{1,2}):(\d{2})$/;
const EVERY_RE = /^(\d+)(mo|m|h|d|w|q)$/;

export function parseEvery(value: unknown): Every {
  if (typeof value !== "string") {
    throw new ScheduleError(
      `частота задаётся строкой, например "1d" или "6h"`,
    );
  }
  const match = EVERY_RE.exec(value.trim().toLowerCase());
  if (!match) {
    throw new ScheduleError(
      `неверная частота ${value}, ожидается 15m, 6h, 1d, 1w, 1mo или 1q`,
    );
  }
  const amount = Number(match[1]);
  const unit = match[2] as Unit;
  const max = unit === "m" ? 1440 : unit === "h" ? 168 : 1;
  if (amount < 1 || amount > max) {
    const hint =
      max === 1
        ? "только 1 с единицей измерения"
        : `от 1 до ${max} для единицы ${unit}`;
    throw new ScheduleError(`недопустимая частота ${value}: ${hint}`);
  }
  return { every: `${amount}${unit}`, unit, amount };
}

export function parseCadence(every: unknown, at?: unknown): Cadence {
  const parsed = parseEvery(every);
  const raw =
    at === undefined || at === null || at === ""
      ? DEFAULT_AT[parsed.unit]
      : at;
  if (typeof raw !== "string") {
    throw new ScheduleError(`время нужно указать строкой в кавычках`);
  }
  const parts = raw.trim().split(/\s+/);
  let timeText: string;
  let weekday: number | undefined;
  let day: number | undefined;

  if (parsed.unit === "w") {
    if (parts.length !== 2 || !Object.hasOwn(WEEKDAYS, parts[0].toLowerCase())) {
      throw new ScheduleError(
        `неверный формат для частоты ${parsed.every}, ожидается "sun 04:00"`,
      );
    }
    weekday = WEEKDAYS[parts[0].toLowerCase()];
    timeText = parts[1];
  } else if (parsed.unit === "mo" || parsed.unit === "q") {
    if (
      parts.length !== 2 ||
      !/^\d+$/.test(parts[0]) ||
      Number(parts[0]) < 1 ||
      Number(parts[0]) > 28
    ) {
      throw new ScheduleError(
        `неверный формат для частоты ${parsed.every}, ожидается "1 05:00"`,
      );
    }
    day = Number(parts[0]);
    timeText = parts[1];
  } else {
    if (parts.length !== 1) {
      throw new ScheduleError(
        `неверный формат для частоты ${parsed.every}, ожидается "03:30"`,
      );
    }
    timeText = parts[0];
  }

  const match = TIME_RE.exec(timeText);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new ScheduleError(`неверное время ${timeText}, ожидается ЧЧ:ММ`);
  }
  return {
    ...parsed,
    hour: Number(match[1]),
    minute: Number(match[2]),
    weekday,
    day,
  };
}

function stepMs(cadence: Pick<Cadence, "unit" | "amount">): number {
  switch (cadence.unit) {
    case "m":
      return cadence.amount * 60_000;
    case "h":
      return cadence.amount * 3_600_000;
    case "d":
      return 86_400_000;
    case "w":
      return 7 * 86_400_000;
    case "mo":
      return 31 * 86_400_000;
    default:
      return 92 * 86_400_000;
  }
}

export function cadenceMs(cadence: Pick<Cadence, "unit" | "amount">): number {
  return stepMs(cadence);
}

const WEEKDAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export function formatAt(cadence: Cadence): string {
  const time = `${String(cadence.hour).padStart(2, "0")}:${String(
    cadence.minute,
  ).padStart(2, "0")}`;
  if (cadence.unit === "w") {
    return `${WEEKDAY_NAMES[cadence.weekday ?? 6]} ${time}`;
  }
  if (cadence.unit === "mo" || cadence.unit === "q") {
    return `${cadence.day ?? 1} ${time}`;
  }
  return time;
}

export function lastSlot(cadence: Cadence, now: Date): Date {
  if (cadence.unit === "m" || cadence.unit === "h") {
    const step = stepMs(cadence);
    let best = Number.NEGATIVE_INFINITY;
    for (let offset = 0; offset >= -2; offset -= 1) {
      const anchor = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + offset,
        cadence.hour,
        cadence.minute,
        0,
        0,
      );
      if (anchor.getTime() > now.getTime()) continue;
      const index = Math.floor((now.getTime() - anchor.getTime()) / step);
      const candidate = anchor.getTime() + index * step;
      if (candidate <= now.getTime() && candidate > best) best = candidate;
    }
    return new Date(best);
  }

  const base = new Date(now);
  base.setHours(cadence.hour, cadence.minute, 0, 0);

  if (cadence.unit === "d") {
    if (base > now) base.setDate(base.getDate() - 1);
    return base;
  }

  if (cadence.unit === "w") {
    const current = (now.getDay() + 6) % 7;
    const diff = (current - (cadence.weekday ?? 6) + 7) % 7;
    base.setDate(base.getDate() - diff);
    if (base > now) base.setDate(base.getDate() - 7);
    return base;
  }

  if (cadence.unit === "q") {
    const month = Math.floor(now.getMonth() / 3) * 3;
    const day = cadence.day ?? 1;
    let slot = new Date(
      now.getFullYear(),
      month,
      day,
      cadence.hour,
      cadence.minute,
      0,
      0,
    );
    if (slot > now) {
      slot = new Date(
        now.getFullYear(),
        month - 3,
        day,
        cadence.hour,
        cadence.minute,
        0,
        0,
      );
    }
    return slot;
  }

  base.setDate(cadence.day ?? 1);
  if (base > now) {
    const prevMonthLastDay = new Date(now.getFullYear(), now.getMonth(), 0);
    base.setFullYear(
      prevMonthLastDay.getFullYear(),
      prevMonthLastDay.getMonth(),
      cadence.day ?? 1,
    );
    base.setHours(cadence.hour, cadence.minute, 0, 0);
  }
  return base;
}

export function nextSlot(cadence: Cadence, slot: Date): Date {
  const next = new Date(slot);
  if (cadence.unit === "m" || cadence.unit === "h") {
    return new Date(next.getTime() + stepMs(cadence));
  }
  if (cadence.unit === "d") next.setDate(next.getDate() + 1);
  else if (cadence.unit === "w") next.setDate(next.getDate() + 7);
  else if (cadence.unit === "q") next.setMonth(next.getMonth() + 3);
  else next.setMonth(next.getMonth() + 1);
  return next;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Метка снимка: локальное время, сортируется лексикографически. */
export function stampOf(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  );
}

function isoWeek(date: Date): { year: number; week: number } {
  const d = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
  );
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return { year: d.getUTCFullYear(), week };
}

/** Разбор метки: новая временная и старые периодические. */
export function parseStamp(name: string): Date | null {
  let match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})(?:-(\d{2}))?$/.exec(
    name,
  );
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6] ?? 0),
      0,
    );
  }
  match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  match = /^(\d{4})-W(\d{2})$/.exec(name);
  if (match) {
    const year = Number(match[1]);
    const week = Number(match[2]);
    const jan4 = new Date(year, 0, 4);
    const dayNum = (jan4.getDay() + 6) % 7;
    const monday = new Date(year, 0, 4 - dayNum + (week - 1) * 7);
    return monday;
  }
  match = /^(\d{4})-(\d{2})$/.exec(name);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, 1);
  }
  match = /^(\d{4})-Q([1-4])$/.exec(name);
  if (match) {
    return new Date(Number(match[1]), (Number(match[2]) - 1) * 3, 1);
  }
  return null;
}

export type BucketUnit = "hours" | "days" | "weeks" | "months" | "quarters";

export function bucketKey(unit: BucketUnit, date: Date): string {
  if (unit === "hours") {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}`;
  }
  if (unit === "days") {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  if (unit === "weeks") {
    const { year, week } = isoWeek(date);
    return `${year}-W${pad(week)}`;
  }
  if (unit === "months") {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  }
  return `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;
}

function bucketKeys(
  unit: BucketUnit,
  count: number,
  now: Date,
): Set<string> {
  const keys = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    let date: Date;
    if (unit === "hours") {
      date = new Date(now.getTime() - index * 3_600_000);
    } else if (unit === "days") {
      date = new Date(now);
      date.setDate(date.getDate() - index);
    } else if (unit === "weeks") {
      date = new Date(now);
      date.setDate(date.getDate() - index * 7);
    } else if (unit === "months") {
      date = new Date(now.getFullYear(), now.getMonth() - index, 1);
    } else {
      date = new Date(now.getFullYear(), now.getMonth() - index * 3, 1);
    }
    keys.add(bucketKey(unit, date));
  }
  return keys;
}

export interface RetentionItem {
  createdAt: Date;
}

/**
 * Что оставить: `last` самых новых плюс по одному новейшему снимку
 * в каждом бакете за последние N часов/дней/недель/месяцев/кварталов.
 */
export function keepByRetention<T extends RetentionItem>(
  items: readonly T[],
  retention: Retention,
  now: Date,
): Set<T> {
  const sorted = [...items].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const keep = new Set<T>();
  for (const item of sorted.slice(0, Math.max(0, retention.last))) {
    keep.add(item);
  }
  for (const unit of ["hours", "days", "weeks", "months", "quarters"] as const) {
    const count = retention[unit];
    if (!count) continue;
    const wanted = bucketKeys(unit, count, now);
    const seen = new Set<string>();
    for (const item of sorted) {
      const key = bucketKey(unit, item.createdAt);
      if (!wanted.has(key) || seen.has(key)) continue;
      seen.add(key);
      keep.add(item);
    }
  }
  return keep;
}

/** Самый старый момент, который ещё может попасть под retention. */
export function retentionCutoff(retention: Retention, now: Date): Date {
  let oldest = now.getTime();
  if (retention.hours) {
    oldest = Math.min(oldest, now.getTime() - retention.hours * 3_600_000);
  }
  if (retention.days) {
    oldest = Math.min(oldest, now.getTime() - retention.days * 86_400_000);
  }
  if (retention.weeks) {
    oldest = Math.min(oldest, now.getTime() - retention.weeks * 7 * 86_400_000);
  }
  if (retention.months) {
    const date = new Date(now.getFullYear(), now.getMonth() - retention.months, 1);
    oldest = Math.min(oldest, date.getTime());
  }
  if (retention.quarters) {
    const date = new Date(
      now.getFullYear(),
      now.getMonth() - retention.quarters * 3,
      1,
    );
    oldest = Math.min(oldest, date.getTime());
  }
  return new Date(oldest);
}

/** Человеческое описание охвата: примерно сколько времени хранится история. */
export function retentionSpanDays(retention: Retention): number {
  return Math.max(
    retention.days,
    retention.hours / 24,
    retention.weeks * 7,
    retention.months * 30,
    retention.quarters * 91,
  );
}
