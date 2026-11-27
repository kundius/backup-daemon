import { describe, expect, it, vi } from "vitest";

import { targetRemote } from "../src/engine/jobs.ts";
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
      retention_defaults: { last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8 },
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
      s3_target: {
        endpoint_env: "TARGET_ENDPOINT",
        bucket_env: "TARGET_BUCKET",
        access_key_env: "K",
        secret_key_env: "S",
      },
    },
    projects: {},
    tasks: [],
    revisions: { settings: "a", projects: "b" },
    raw: { settings: {}, projects: {} },
  };
}

describe("пути в S3", () => {
  it("собирает путь проект/задача", () => {
    expect(targetRemote(config(), "site", "weekly")).toBe(":s3:b/site/weekly");
  });

  it("группирует объекты по проекту и задаче", () => {
    expect(
      targetRemote(config(), "u12345", "site1-ru-files", "2026-11-01T03-00-00.tar.gz"),
    ).toBe(":s3:b/u12345/site1-ru-files/2026-11-01T03-00-00.tar.gz");
  });
});
