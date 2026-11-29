import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigError, loadContext } from "../src/config/load.ts";

const settings = `
local_target:
  root: TARGET_LOCAL_ROOT
retention_defaults:
  last: 0
  hours: 0
  days: 7
  weeks: 4
  months: 12
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
`;

const projects = `
projects:
  site1:
    sources:
      vps:
        type: ssh
        host: site1.example.com
        user: u1
        ssh_key: ~/.ssh/key
      cloud:
        type: s3
        endpoint: https://s3.legacy.example.com
        bucket: legacy
        access_key_env: LEGACY_KEY
        secret_key_env: LEGACY_SECRET
    tasks:
      - name: files
        type: files
        source: vps
        path: /home/u1/site1
        local:
          every: 1d
          at: "03:30"
        s3:
          every: 1w
          at: "sun 06:00"
          retention: {last: 0, hours: 0, days: 0, weeks: 2, months: 0, quarters: 0}
      - name: legacy
        type: s3
        source: cloud
        local:
          every: 1w
          at: "sat 01:00"
        s3:
          every: 1w
          at: "sat 03:00"
`;

let dir: string;

function write(options: { settings?: string; projects?: string } = {}) {
  fs.writeFileSync(path.join(dir, "settings.yaml"), options.settings ?? settings);
  fs.writeFileSync(path.join(dir, "projects.yaml"), options.projects ?? projects);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-config-"));
  write();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("конфиг", () => {
  it("загружает валидный набор и подставляет retention по умолчанию", () => {
    const ctx = loadContext(dir);
    expect(ctx.projects.site1.name).toBe("site1");
    expect(ctx.tasks.map((task) => task.name)).toEqual(["files", "legacy"]);
    expect(ctx.tasks[0].project).toBe("site1");
    expect(ctx.settings.retention_defaults.days).toBe(7);
    expect(ctx.settings.retention_defaults.quarters).toBe(8);
    expect(ctx.tasks[0].local?.every).toBe("1d");
    expect(ctx.tasks[0].local?.retention.days).toBe(7);
    expect(ctx.tasks[0].s3?.retention.weeks).toBe(2);
  });

  it("подсказывает образец, если рабочего файла нет", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "backup-config-empty-"));
    fs.writeFileSync(path.join(empty, "settings.example.yaml"), settings);
    try {
      expect(() => loadContext(empty)).toThrow(
        /нет файла .*settings\.yaml \(скопируйте .*settings\.example\.yaml\)/,
      );
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it("принимает старый формат частот и превращает его в одну ленту", () => {
    write({
      projects: `
projects:
  site1:
    sources:
      vps:
        type: ssh
        host: site1.example.com
        user: u1
        ssh_key: ~/.ssh/key
    tasks:
      - name: files
        type: files
        source: vps
        path: /home/u1/site1
        local:
          daily: {at: "03:30", keep: 5}
          monthly: {at: "1 04:00", keep: 3}
`,
    });
    const ctx = loadContext(dir);
    expect(ctx.tasks[0].local).toMatchObject({
      every: "1d",
      at: "03:30",
      retention: { days: 5, months: 3, quarters: 0 },
    });
  });

  it("обновление retention в облаке", () => {
    write({
      projects: projects.replace(
        "retention: {last: 0, hours: 0, days: 0, weeks: 2, months: 0, quarters: 0}",
        "retention: {last: 0, hours: 0, days: 0, weeks: 0, months: 6, quarters: 2}",
      ),
    });
    const ctx = loadContext(dir);
    expect(ctx.tasks[0].s3?.retention.months).toBe(6);
    expect(ctx.tasks[0].s3?.retention.quarters).toBe(2);
  });

  it("сообщает о неизвестном источнике", () => {
    write({
      projects: projects.replace("source: vps", "source: missing"),
    });
    expect(() => loadContext(dir)).toThrow(ConfigError);
  });
});
