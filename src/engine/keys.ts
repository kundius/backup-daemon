import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { suggestKeyName, validateKeyName } from "../../shared/keys.ts";

export interface SshKeyInfo {
  name: string;
  path: string;
  absPath: string;
  publicKey: string | null;
  fingerprint: string | null;
  modifiedAt: string | null;
}

export interface CreatedSshKey {
  name: string;
  path: string;
  absPath: string;
  publicKey: string;
  fingerprint: string | null;
  authorizedKeysLine: string;
}

export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyError";
  }
}

export function sshDir(): string {
  return path.join(os.homedir(), ".ssh");
}

/** Ключи бекапов живут отдельно, чтобы personal-ключи и known_hosts не мешали. */
export function keysDir(): string {
  return path.join(sshDir(), "backups");
}

export function prettyPath(absPath: string): string {
  const home = os.homedir();
  const rel = path.relative(home, absPath);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return `~/${rel.split(path.sep).join("/")}`;
  }
  return absPath;
}

function readPublicKey(pubPath: string): string | null {
  try {
    return fs.readFileSync(pubPath, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function modifiedAt(file: string): string | null {
  try {
    return fs.statSync(file).mtime.toISOString();
  } catch {
    return null;
  }
}

function looksLikePrivateKey(file: string): boolean {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    const fd = fs.openSync(file, "r");
    try {
      const buffer = Buffer.alloc(64);
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return buffer.subarray(0, read).toString("utf8").includes("PRIVATE KEY");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function runSshKeygen(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh-keygen", args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export function sshKeygenAvailable(): boolean {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE").split(";").filter(Boolean)
      : [""];
  return dirs.some((dir) =>
    exts.some((ext) => {
      try {
        const file = path.join(dir, `ssh-keygen${ext}`);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    }),
  );
}

async function fingerprintOf(pubPath: string): Promise<string | null> {
  try {
    const result = await runSshKeygen(["-lf", pubPath]);
    if (result.code !== 0) return null;
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function listKeys(dir = keysDir()): Promise<SshKeyInfo[]> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const keys: SshKeyInfo[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (
      name.startsWith(".") ||
      name.endsWith(".pub") ||
      name === "authorized_keys" ||
      name === "config" ||
      name === "known_hosts" ||
      name.startsWith("known_hosts.")
    ) {
      continue;
    }
    const absPath = path.join(dir, name);
    const pubPath = `${absPath}.pub`;
    const hasPub = fs.existsSync(pubPath);
    if (!hasPub && !looksLikePrivateKey(absPath)) continue;
    keys.push({
      name,
      path: prettyPath(absPath),
      absPath,
      publicKey: hasPub ? readPublicKey(pubPath) : null,
      fingerprint: hasPub ? await fingerprintOf(pubPath) : null,
      modifiedAt: modifiedAt(absPath),
    });
  }

  keys.sort(
    (a, b) =>
      (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") ||
      a.name.localeCompare(b.name),
  );
  return keys;
}

export async function createKey(input: {
  name?: string;
  client?: string;
  dir?: string;
}): Promise<CreatedSshKey> {
  const dir = input.dir ?? keysDir();
  const name =
    input.name?.trim() ||
    suggestKeyName(input.client ?? "", randomBytes(4).toString("hex"));

  const problem = validateKeyName(name);
  if (problem) throw new KeyError(problem);

  const absPath = path.join(dir, name);
  if (path.dirname(absPath) !== path.resolve(dir) || path.basename(absPath) !== name) {
    throw new KeyError("недопустимое имя");
  }

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new KeyError(
      `не удалось создать ${dir}: ${(error as Error).message}`,
    );
  }

  if (fs.existsSync(absPath) || fs.existsSync(`${absPath}.pub`)) {
    throw new KeyError("ключ с таким именем уже есть");
  }

  let result: { code: number; stdout: string; stderr: string };
  try {
    result = await runSshKeygen([
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      name,
      "-f",
      absPath,
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new KeyError("ssh-keygen не найден. Установите openssh-client.");
    }
    throw new KeyError((error as Error).message);
  }

  if (result.code !== 0) {
    fs.rmSync(absPath, { force: true });
    fs.rmSync(`${absPath}.pub`, { force: true });
    throw new KeyError(
      result.stderr.trim() || "ssh-keygen завершился с ошибкой",
    );
  }

  try {
    fs.chmodSync(absPath, 0o600);
  } catch {
    // на Windows права не применить — это нормально
  }

  const publicKey = readPublicKey(`${absPath}.pub`);
  if (!publicKey) {
    throw new KeyError("ssh-keygen не создал открытый ключ");
  }

  return {
    name,
    path: prettyPath(absPath),
    absPath,
    publicKey,
    fingerprint: await fingerprintOf(`${absPath}.pub`),
    authorizedKeysLine: `restrict ${publicKey}`,
  };
}
