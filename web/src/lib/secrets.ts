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

/** Имя переменной для пароля базы, например site1 + db → SITE1_DB_PWD. */
export function taskPasswordName(project: string, task: string): string {
  return `${upperName(`${project}_${task}`)}_PWD`;
}

/** Имя переменной для SSH-пароля источника, например site1 + vps → SITE1_VPS_SSH_PWD. */
export function sourceSshPasswordName(project: string, source: string): string {
  return `${upperName(`${project}_${source}`)}_SSH_PWD`;
}

/** Имя переменной для ключей S3-источника, например site1 + s3 → SITE1_S3_KEY. */
export function sourceS3SecretName(
  project: string,
  source: string,
  kind: "key" | "secret",
): string {
  const suffix = kind === "key" ? "KEY" : "SECRET";
  return `${upperName(`${project}_${source}`)}_${suffix}`;
}

export function secretIsSet(
  secrets: SecretsResponse | undefined,
  name: string,
): boolean {
  return Boolean(secrets?.items.find((item) => item.name === name)?.set);
}
