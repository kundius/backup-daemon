import type { Freq } from "@shared/schedule";
import { DEFAULT_AT, parseAt, lastSlot } from "@shared/schedule";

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

export const FREQ_LABEL: Record<Freq, string> = {
  daily: "ежедневно",
  weekly: "еженедельно",
  monthly: "ежемесячно",
  quarterly: "ежеквартально",
};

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
export function nextRun(freq: Freq, at: string, now = new Date()): Date {
  const schedule = parseAt(freq, at || DEFAULT_AT[freq]);
  const slot = lastSlot(schedule, now);
  const next = new Date(slot);
  if (freq === "daily") next.setDate(next.getDate() + 1);
  else if (freq === "weekly") next.setDate(next.getDate() + 7);
  else if (freq === "quarterly") next.setMonth(next.getMonth() + 3);
  else next.setMonth(next.getMonth() + 1);
  return next;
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
