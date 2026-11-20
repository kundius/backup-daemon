import { describe, expect, it, vi } from "vitest";

import { archivePattern, targetRemote } from "../src/engine/jobs.ts";
import type { LoadedConfig } from "../src/config/load.ts";

vi.mock("../src/config/secrets.ts", () => ({
  hasSecret: () => true,
  secret: (name: string) => ({ TARGET_BUCKET: "b" })[name] ?? `значение-${name}`,
}));

function config(): LoadedConfig {
  return {
    settings: {
      local_target: { root: "TARGET_LOCAL_ROOT" },
      max_parallel: 1,
      max_delete: 200,
      retry_minutes: 60,
      max_attempts: 3,
      stale_grace_hours: 12,
      keep_defaults: { daily: 7, weekly: 4, monthly: 12, quarterly: 8 },
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
      s3_target: {
        endpoint_env: "TARGET_ENDPOINT",
        bucket_env: "TARGET_BUCKET",
        access_key_env: "K",
        secret_key_env: "S",
      },
    },
    clients: {},
    tasks: [],
    revisions: { settings: "a", clients: "b", tasks: "c" },
    raw: { settings: {}, clients: {}, tasks: {} },
  };
}

describe("имена объектов в S3", () => {
  it("распознаёт архивы нужной частоты", () => {
    expect(archivePattern("weekly").test("2026-W45.tar.gz")).toBe(true);
    expect(archivePattern("weekly").test("2026-W45.sql.gz")).toBe(true);
    expect(archivePattern("daily").test("2026-11-17.tar.gz")).toBe(true);
    expect(archivePattern("monthly").test("2026-11.sql.gz")).toBe(true);
    expect(archivePattern("quarterly").test("2026-Q4.tar.gz")).toBe(true);
    expect(archivePattern("quarterly").test("2026-Q4.sql.gz")).toBe(true);
    expect(archivePattern("daily").test("2026-11-17.pgdump")).toBe(true);
  });

  it("не трогает посторонние файлы", () => {
    expect(archivePattern("daily").test("2026-11-17-extra.tar.gz")).toBe(false);
    expect(archivePattern("weekly").test("2026-W45.zip")).toBe(false);
    expect(archivePattern("daily").test("2026-11-17")).toBe(false);
    expect(archivePattern("quarterly").test("2026-Q5.tar.gz")).toBe(false);
  });

  it("собирает путь клиент/задача/частота", () => {
    expect(targetRemote(config(), "site", "weekly")).toBe(
      ":s3:b/site/weekly",
    );
  });

  it("группирует объекты по клиенту", () => {
    expect(
      targetRemote(config(), "u12345", "site1-ru-files", "monthly"),
    ).toBe(":s3:b/u12345/site1-ru-files/monthly");
  });
});
