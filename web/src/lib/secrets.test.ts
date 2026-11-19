import { describe, expect, it } from "vitest";

import type { SecretsResponse } from "./api";
import { clientSecretName, secretIsSet, taskPasswordName } from "./secrets";

describe("имена переменных", () => {
  it("пароль MySQL из имени задачи", () => {
    expect(taskPasswordName("site1-db")).toBe("SITE1_DB_PWD");
    expect(taskPasswordName("  Магазин 2 ")).toBe("2_PWD");
  });

  it("пустое имя задачи не даёт пустую переменную", () => {
    expect(taskPasswordName("---")).toBe("TASK_PWD");
  });

  it("ключи S3-клиента", () => {
    expect(clientSecretName("legacy-cloud", "key")).toBe("LEGACY_CLOUD_S3_KEY");
    expect(clientSecretName("legacy-cloud", "secret")).toBe("LEGACY_CLOUD_S3_SECRET");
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
