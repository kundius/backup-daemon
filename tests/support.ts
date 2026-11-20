import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Fixture {
  root: string;
  configDir: string;
  stateDir: string;
  localRoot: string;
  write: (file: "settings" | "clients" | "tasks", content: string) => void;
  cleanup: () => void;
}

export const LOCAL_ROOT_ENV = "TARGET_LOCAL_ROOT";

export const SETTINGS = `
local_target:
  root: ${LOCAL_ROOT_ENV}
state_dir: __STATE__
keep_defaults: {daily: 7, weekly: 4, monthly: 12}
s3_target:
  endpoint_env: TARGET_ENDPOINT
  bucket_env: TARGET_BUCKET
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
`;

export const CLIENTS = `
clients:
  site1:
    type: ssh
    host: site1.example.com
    user: u1
    ssh_key: ~/.ssh/key
`;

export const TASKS = `
tasks:
  - name: site1-files
    type: files
    client: site1
    path: /home/u1/site1
    local:
      daily: {at: "03:30"}
`;

export function makeFixture(
  overrides: Partial<Record<"settings" | "clients" | "tasks", string>> = {},
): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
  const configDir = path.join(root, "config");
  const stateDir = path.join(root, "state");
  const localRoot = path.join(root, "hdd");
  fs.mkdirSync(configDir, { recursive: true });

  const files = {
    settings: (overrides.settings ?? SETTINGS)
      .replace("__LOCAL__", localRoot)
      .replace("__STATE__", stateDir),
    clients: overrides.clients ?? CLIENTS,
    tasks: overrides.tasks ?? TASKS,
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
