import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LOCAL_ROOT_MARKER } from "../src/engine/paths.ts";

export interface Fixture {
  root: string;
  configDir: string;
  stateDir: string;
  localRoot: string;
  write: (file: "settings" | "projects", content: string) => void;
  cleanup: () => void;
}

export const LOCAL_ROOT_ENV = "TARGET_LOCAL_ROOT";

export const SETTINGS = `
local_target:
  root: ${LOCAL_ROOT_ENV}
state_dir: __STATE__
retention_defaults: {last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8}
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
`;

export const PROJECTS = `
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
          every: 1d
          at: "03:30"
`;

/** Старый формат для проверки миграции. */
export const OLD_CLIENTS = `
clients:
  site1:
    type: ssh
    host: site1.example.com
    user: u1
    ssh_key: ~/.ssh/key
`;

export const OLD_TASKS = `
tasks:
  - name: site1-files
    type: files
    client: site1
    path: /home/u1/site1
    local:
      every: 1d
      at: "03:30"
`;

/** Каталог для временных файлов тестов, заведомо лежащий на корневом томе. */
export function rootFsBase(): string {
  const rootDev = fs.statSync("/").dev;
  const candidates = [os.tmpdir(), os.homedir(), path.resolve(import.meta.dirname, "..")];
  const base = candidates.find((dir) => {
    try {
      return fs.statSync(dir).dev === rootDev;
    } catch {
      return false;
    }
  });
  return base ?? "/";
}

export function makeFixture(
  overrides: Partial<Record<"settings" | "projects", string>> = {},
): Fixture {
  const root = fs.mkdtempSync(path.join(rootFsBase(), "backup-test-"));
  const configDir = path.join(root, "config");
  const stateDir = path.join(root, "state");
  const localRoot = path.join(root, "hdd");
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(localRoot, { recursive: true });
  fs.writeFileSync(path.join(localRoot, LOCAL_ROOT_MARKER), "");

  const files = {
    settings: (overrides.settings ?? SETTINGS)
      .replace("__LOCAL__", localRoot)
      .replace("__STATE__", stateDir),
    projects: overrides.projects ?? PROJECTS,
  };
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(configDir, `${name}.yaml`), content);
  }
  process.env[LOCAL_ROOT_ENV] = localRoot;

  return {
    root,
    configDir,
    stateDir,
    localRoot,
    write: (file, content) => {
      fs.writeFileSync(path.join(configDir, `${file}.yaml`), content);
    },
    cleanup: () => {
      fs.rmSync(root, { recursive: true, force: true });
      delete process.env[LOCAL_ROOT_ENV];
    },
  };
}
