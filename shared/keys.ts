export const KEY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Возвращает текст ошибки или null, если имя годится для файла в ~/.ssh/backups. */
export function validateKeyName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "укажите имя ключа";
  if (!KEY_NAME_RE.test(trimmed)) {
    return "только латиница, цифры, точка, - и _, до 64 символов";
  }
  if (trimmed.includes("..")) return "недопустимое имя";
  if (trimmed.endsWith(".pub")) return "имя без .pub";
  return null;
}

export function slugifyKeyName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
}

/**
 * Имя по умолчанию: <клиент> или случайное, если имени нет.
 * Каталог ~/.ssh/backups уже говорит, что это ключ бекапов, префикс не нужен.
 * `random` передаётся снаружи, чтобы файл оставался независимым от node:crypto.
 */
export function suggestKeyName(clientName: string, random: string): string {
  const slug = slugifyKeyName(clientName ?? "");
  return slug || random;
}
