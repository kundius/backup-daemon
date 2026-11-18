import type { SecretsResponse } from "./api";

function upperName(value: string): string {
  return (
    value
      .trim()
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase() || "TASK"
  );
}

/** Имя переменной для пароля MySQL, например site1-db → SITE1_DB_PWD. */
export function taskPasswordName(taskName: string): string {
  return `${upperName(taskName)}_PWD`;
}

/** Имя переменной для ключей S3-клиента, например legacy-cloud → LEGACY_CLOUD_S3_KEY. */
export function clientSecretName(
  clientName: string,
  kind: "key" | "secret",
): string {
  const suffix = kind === "key" ? "KEY" : "SECRET";
  return `${upperName(clientName)}_S3_${suffix}`;
}

export function secretIsSet(
  secrets: SecretsResponse | undefined,
  name: string,
): boolean {
  return Boolean(secrets?.items.find((item) => item.name === name)?.set);
}
