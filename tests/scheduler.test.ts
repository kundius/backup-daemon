import { describe, expect, it } from "vitest";

import type { LoadedConfig } from "../src/config/load.ts";
import { buildJobs } from "../src/engine/scheduler.ts";

function config(overrides: Partial<LoadedConfig["settings"]> = {}): LoadedConfig {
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
      ...overrides,
    },
    clients: {},
    tasks: [
      {
        name: "site",
        type: "files",
        client: "ssh",
        enabled: true,
        path: "/srv/site",
        exclude: [],
        local: { daily: { at: "03:00" } },
        s3: { weekly: { keep: 2 } },
      },
      {
        name: "off",
        type: "files",
        client: "ssh",
        enabled: false,
        path: "/srv/off",
        exclude: [],
        local: { daily: {} },
        s3: {},
      },
    ],
    revisions: { settings: "a", clients: "b", tasks: "c" },
    raw: { settings: {}, clients: {}, tasks: {} },
  };
}

describe("построение задач", () => {
  it("пропускает выключенные и подставляет значения по умолчанию", () => {
    const jobs = buildJobs(config());
    expect(jobs.map((job) => job.key)).toEqual([
      "site/local/daily",
      "site/s3/weekly",
    ]);
    expect(jobs[0].target.keep).toBe(7);
    expect(jobs[1].target.keep).toBe(2);
    expect(jobs[1].target.at).toBe("sun 03:00");
  });

  it("keep по умолчанию применяется и к облаку", () => {
    const base = config();
    base.tasks = [
      {
        name: "cloud",
        type: "s3",
        client: "cloud",
        enabled: true,
        exclude: [],
        local: { weekly: { at: "sat 01:00" } },
        s3: { weekly: {} },
      },
    ];
    const jobs = buildJobs(base);
    expect(jobs.map((job) => job.target.keep)).toEqual([4, 4]);
  });
});
