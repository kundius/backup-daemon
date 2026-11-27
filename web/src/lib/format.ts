import {
  DEFAULT_AT,
  lastSlot,
  nextSlot,
  parseCadence,
  parseEvery,
  retentionSpanDays,
  type Retention,
  type Unit,
} from "@shared/schedule";

export function formatDate(iso: string | null, withTime = true): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

export function formatRelative(iso: string | null): string {
  if (!iso) return "никогда";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "никогда";
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} дн назад`;
  return formatDate(iso, false);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} мс`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} мин ${seconds % 60} с`;
}

export const STATUS_META: Record<
  string,
  { label: string; color: string; dot: string }
> = {
  done: { label: "Готово", color: "text-success", dot: "bg-success" },
  due: { label: "Запланировано", color: "text-muted", dot: "bg-muted" },
  waiting: { label: "Повтор", color: "text-warning", dot: "bg-warning" },
  given_up: { label: "Ошибка", color: "text-danger", dot: "bg-danger" },
  running: { label: "Выполняется", color: "text-accent", dot: "bg-accent" },
  error: { label: "Ошибка", color: "text-danger", dot: "bg-danger" },
};

export function statusMeta(status: string) {
  return STATUS_META[status] ?? STATUS_META.due;
}

export const EVERY_LABEL: Record<string, string> = {
  "15m": "каждые 15 минут",
  "30m": "каждые 30 минут",
  "1h": "каждый час",
  "2h": "каждые 2 часа",
  "4h": "каждые 4 часа",
  "6h": "каждые 6 часов",
  "12h": "каждые 12 часов",
  "1d": "ежедневно",
  "1w": "еженедельно",
  "1mo": "ежемесячно",
  "1q": "ежеквартально",
};

const UNIT_LABEL: Record<Unit, [string, string, string]> = {
  m: ["минуту", "минуты", "минут"],
  h: ["час", "часа", "часов"],
  d: ["день", "дня", "дней"],
  w: ["неделю", "недели", "недель"],
  mo: ["месяц", "месяца", "месяцев"],
  q: ["квартал", "квартала", "кварталов"],
};

export function everyLabel(every: string): string {
  if (EVERY_LABEL[every]) return EVERY_LABEL[every];
  try {
    const parsed = parseEvery(every);
    const [one, few, many] = UNIT_LABEL[parsed.unit];
    return `каждые ${parsed.amount} ${plural(parsed.amount, one, few, many)}`;
  } catch {
    return every;
  }
}

export function atHint(every: string): string {
  try {
    const parsed = parseEvery(every);
    if (parsed.unit === "w") return '"sun 04:00"';
    if (parsed.unit === "mo" || parsed.unit === "q") return '"1 05:00"';
    return '"03:30"';
  } catch {
    return '"03:30"';
  }
}

export function defaultAt(every: string): string {
  try {
    return DEFAULT_AT[parseEvery(every).unit];
  } catch {
    return DEFAULT_AT.d;
  }
}

export function formatRetention(retention: Retention): string {
  const parts: string[] = [];
  if (retention.last) parts.push(`последние ${retention.last}`);
  if (retention.hours) parts.push(`${retention.hours} ч`);
  if (retention.days) parts.push(`${retention.days} дн`);
  if (retention.weeks) parts.push(`${retention.weeks} нед`);
  if (retention.months) parts.push(`${retention.months} мес`);
  if (retention.quarters) parts.push(`${retention.quarters} кв`);
  return parts.length ? parts.join(" · ") : "только последняя";
}

export function retentionSpan(retention: Retention): string {
  const days = retentionSpanDays(retention);
  if (!days) return "—";
  if (days < 1) return `${Math.round(days * 24)} ч`;
  if (days < 30) return `${Math.round(days)} дн`;
  if (days < 365) return `${Math.round(days / 30)} мес`;
  return `${(days / 365).toFixed(1).replace(/\.0$/, "")} г`;
}

export const SIDE_LABEL: Record<"local" | "s3", string> = {
  local: "HDD",
  s3: "S3",
};

export const TYPE_LABEL: Record<string, string> = {
  files: "файлы",
  mysql: "MySQL",
  postgres: "PostgreSQL",
  s3: "облако",
};

export function formatDay(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  return date.toLocaleDateString("ru-RU", { day: "2-digit", month: "short" });
}

/** Ближайший следующий запуск по расписанию. */
export function nextRun(every: string, at: string | undefined, now = new Date()): Date {
  const cadence = parseCadence(every, at);
  return nextSlot(cadence, lastSlot(cadence, now));
}

export function formatNextRun(date: Date, now = new Date()): string {
  const time = date.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const sameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();
  if (sameDay) return `Сегодня ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    date.getDate() === tomorrow.getDate() &&
    date.getMonth() === tomorrow.getMonth() &&
    date.getFullYear() === tomorrow.getFullYear();
  if (isTomorrow) return `Завтра ${time}`;
  const weekday = date.toLocaleDateString("ru-RU", { weekday: "short" });
  return `${weekday}, ${date.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${time}`;
}

export function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}
