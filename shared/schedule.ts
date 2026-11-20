export const FREQS = ["daily", "weekly", "monthly", "quarterly"] as const;
export type Freq = (typeof FREQS)[number];

export const WEEKDAYS: Record<string, number> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

export const DEFAULT_AT: Record<Freq, string> = {
  daily: "03:00",
  weekly: "sun 03:00",
  monthly: "1 03:00",
  quarterly: "1 03:00",
};

export const PERIOD_DAYS: Record<Freq, number> = {
  daily: 1,
  weekly: 7,
  monthly: 31,
  quarterly: 92,
};

export const STAMP_PATTERNS: Record<Freq, RegExp> = {
  daily: /^\d{4}-\d{2}-\d{2}$/,
  weekly: /^\d{4}-W\d{2}$/,
  monthly: /^\d{4}-\d{2}$/,
  quarterly: /^\d{4}-Q[1-4]$/,
};

const TIME_RE = /^(\d{1,2}):(\d{2})$/;

export class ScheduleError extends Error {}

export interface Schedule {
  freq: Freq;
  hour: number;
  minute: number;
  weekday?: number;
  day?: number;
}

const FREQ_LABELS: Record<Freq, string> = {
  daily: "daily",
  weekly: "weekly",
  monthly: "monthly",
  quarterly: "quarterly",
};

export function parseAt(freq: Freq, at: unknown): Schedule {
  if (typeof at !== "string") {
    throw new ScheduleError(
      `время нужно указать строкой в кавычках, например "03:30"`,
    );
  }
  const parts = at.trim().split(/\s+/);
  let timeText: string;
  let weekday: number | undefined;
  let day: number | undefined;

  if (freq === "daily" && parts.length === 1) {
    timeText = parts[0];
  } else if (
    freq === "weekly" &&
    parts.length === 2 &&
    Object.hasOwn(WEEKDAYS, parts[0].toLowerCase())
  ) {
    weekday = WEEKDAYS[parts[0].toLowerCase()];
    timeText = parts[1];
  } else if (
    (freq === "monthly" || freq === "quarterly") &&
    parts.length === 2 &&
    /^\d+$/.test(parts[0]) &&
    Number(parts[0]) >= 1 &&
    Number(parts[0]) <= 28
  ) {
    day = Number(parts[0]);
    timeText = parts[1];
  } else {
    const hint =
      freq === "daily"
        ? '"03:30"'
        : freq === "weekly"
          ? '"sun 04:00"'
          : '"1 05:00"';
    throw new ScheduleError(
      `неверный формат для частоты ${FREQ_LABELS[freq]}, ожидается ${hint}`,
    );
  }

  const match = TIME_RE.exec(timeText);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new ScheduleError(`неверное время ${timeText}, ожидается ЧЧ:ММ`);
  }
  return {
    freq,
    hour: Number(match[1]),
    minute: Number(match[2]),
    weekday,
    day,
  };
}

export function lastSlot(schedule: Schedule, now: Date): Date {
  const base = new Date(now);
  base.setHours(schedule.hour, schedule.minute, 0, 0);

  if (schedule.freq === "daily") {
    if (base > now) base.setDate(base.getDate() - 1);
    return base;
  }

  if (schedule.freq === "weekly") {
    const current = (now.getDay() + 6) % 7;
    const diff = (current - (schedule.weekday ?? 6) + 7) % 7;
    base.setDate(base.getDate() - diff);
    if (base > now) base.setDate(base.getDate() - 7);
    return base;
  }

  if (schedule.freq === "quarterly") {
    const month = Math.floor(now.getMonth() / 3) * 3;
    const day = schedule.day ?? 1;
    let slot = new Date(
      now.getFullYear(),
      month,
      day,
      schedule.hour,
      schedule.minute,
      0,
      0,
    );
    if (slot > now) {
      slot = new Date(
        now.getFullYear(),
        month - 3,
        day,
        schedule.hour,
        schedule.minute,
        0,
        0,
      );
    }
    return slot;
  }

  base.setDate(schedule.day ?? 1);
  if (base > now) {
    const prevMonthLastDay = new Date(now.getFullYear(), now.getMonth(), 0);
    base.setFullYear(prevMonthLastDay.getFullYear(), prevMonthLastDay.getMonth(), schedule.day ?? 1);
    base.setHours(schedule.hour, schedule.minute, 0, 0);
  }
  return base;
}

function isoWeek(date: Date): { year: number; week: number } {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: d.getUTCFullYear(), week };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function slotStamp(freq: Freq, slot: Date): string {
  if (freq === "daily") {
    return `${slot.getFullYear()}-${pad(slot.getMonth() + 1)}-${pad(slot.getDate())}`;
  }
  if (freq === "weekly") {
    const { year, week } = isoWeek(slot);
    return `${year}-W${pad(week)}`;
  }
  if (freq === "quarterly") {
    return `${slot.getFullYear()}-Q${Math.floor(slot.getMonth() / 3) + 1}`;
  }
  return `${slot.getFullYear()}-${pad(slot.getMonth() + 1)}`;
}

export function describeSchedule(freq: Freq, at: string): string {
  if (freq === "daily") return `каждый день в ${at}`;
  if (freq === "weekly") {
    const [day, time] = at.split(/\s+/);
    const names: Record<string, string> = {
      mon: "по понедельникам",
      tue: "по вторникам",
      wed: "по средам",
      thu: "по четвергам",
      fri: "по пятницам",
      sat: "по субботам",
      sun: "по воскресеньям",
    };
    return `${names[day] ?? day} в ${time}`;
  }
  const [day, time] = at.split(/\s+/);
  if (freq === "quarterly") {
    return `${day}-го числа первого месяца квартала в ${time}`;
  }
  return `${day}-го числа в ${time}`;
}
