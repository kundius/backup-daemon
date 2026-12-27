import { describe, expect, it } from "vitest";

import type { SecretsResponse } from "./api";
import { secretIsSet, sourceS3SecretName, sourceSshPasswordName, taskPasswordName } from "./secrets";

describe("имена переменных", () => {
  it("пароль базы из проекта и задачи", () => {
    expect(taskPasswordName("site1", "db")).toBe("SITE1_DB_PWD");
    expect(taskPasswordName("  Магазин 2 ", "db")).toBe("2_DB_PWD");
  });

  it("пустое имя не даёт пустую переменную", () => {
    expect(taskPasswordName("---", "---")).toBe("TASK_PWD");
  });

  it("ключи S3-источника", () => {
    expect(sourceS3SecretName("site1", "s3", "key")).toBe("SITE1_S3_KEY");
    expect(sourceS3SecretName("site1", "s3", "secret")).toBe("SITE1_S3_SECRET");
  });

  it("пароль SSH-источника", () => {
    expect(sourceSshPasswordName("site1", "vps")).toBe("SITE1_VPS_SSH_PWD");
    expect(sourceSshPasswordName("", "vps")).toBe("VPS_SSH_PWD");
  });
});

describe("secretIsSet", () => {
  const data: SecretsResponse = {
    revision: "r",
    unused: [],
    items: [
      { name: "A", set: true, managed: true, usedBy: [] },
      { name: "B", set: false, managed: false, usedBy: [] },
    ],
  } as SecretsResponse;

  it("учитывает флаг set", () => {
    expect(secretIsSet(data, "A")).toBe(true);
    expect(secretIsSet(data, "B")).toBe(false);
    expect(secretIsSet(data, "нет")).toBe(false);
  });

  it("без данных — false", () => {
    expect(secretIsSet(undefined, "A")).toBe(false);
  });
});
