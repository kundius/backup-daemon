import { describe, expect, it } from "vitest";

import type { LoadedConfig } from "../src/config/load.ts";
import { buildJobs } from "../src/engine/scheduler.ts";
import { DEFAULT_RETENTION } from "../shared/schedule.ts";

function config(overrides: Partial<LoadedConfig["settings"]> = {}): LoadedConfig {
  return {
    settings: {
      local_target: { root: "TARGET_LOCAL_ROOT" },
      max_parallel: 1,
      max_delete: 200,
      retry_minutes: 60,
      max_attempts: 3,
      stale_grace_hours: 12,
      retention_defaults: DEFAULT_RETENTION,
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
      ...overrides,
    },
    projects: {},
    tasks: [
      {
        project: "p",
        source: "vps",
        name: "site",
        type: "files",
        enabled: true,
        path: "/srv/site",
        exclude: [],
        local: { every: "1d", at: "03:00", retention: DEFAULT_RETENTION },
        s3: {
          every: "1w",
          at: "sun 03:00",
          retention: DEFAULT_RETENTION,
        },
      },
      {
        project: "p",
        source: "vps",
        name: "off",
        type: "files",
        enabled: false,
        path: "/srv/off",
        exclude: [],
        local: { every: "1d", at: "03:00", retention: DEFAULT_RETENTION },
        s3: null,
      },
    ],
    revisions: { settings: "a", projects: "b" },
    raw: { settings: {}, projects: {} },
  };
}

describe("построение задач", () => {
  it("одна задача на сторону, выключенные пропускаются", () => {
    const jobs = buildJobs(config());
    expect(jobs.map((job) => job.key)).toEqual(["p/site/local", "p/site/s3"]);
    expect(jobs[0].target.retention.days).toBe(7);
    expect(jobs[1].target.at).toBe("sun 03:00");
  });

  it("частота и якорь попадают в target", () => {
    const base = config();
    base.tasks = [
      {
        project: "p",
        source: "vps",
        name: "db",
        type: "mysql",
        enabled: true,
        exclude: [],
        local: { every: "6h", at: "00:00", retention: DEFAULT_RETENTION },
        s3: null,
      },
    ];
    const [job] = buildJobs(base);
    expect(job.target.every).toBe("6h");
    expect(job.target.cadence.unit).toBe("h");
    expect(job.target.cadence.amount).toBe(6);
    expect(job.key).toBe("p/db/local");
  });
});
