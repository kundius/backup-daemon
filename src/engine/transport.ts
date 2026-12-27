import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { sshUsesPassword, type SshSource } from "../../shared/schemas.ts";
import { expandHome } from "../config/load.ts";
import { secret } from "../config/secrets.ts";

export class JobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobError";
  }
}

const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;

export function shellQuote(args: string[]): string {
  return args
    .map((arg) =>
      SAFE_ARG.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`,
    )
    .join(" ");
}

export function sshOptions(client: SshSource): string[] {
  const options = ["-p", String(client.port ?? 22)];
  if (sshUsesPassword(client)) {
    options.push(
      "-o",
      "PubkeyAuthentication=no",
      "-o",
      "PreferredAuthentications=password,keyboard-interactive",
      "-o",
      "NumberOfPasswordPrompts=1",
    );
  } else {
    options.push(
      "-i",
      expandHome(client.ssh_key ?? ""),
      "-o",
      "BatchMode=yes",
      "-o",
      "IdentitiesOnly=yes",
    );
  }
  options.push(
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=20",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=6",
  );
  return options;
}

export function sshCommand(client: SshSource): string[] {
  return sshUsesPassword(client) ? ["sshpass", "-e", "ssh"] : ["ssh"];
}

/** Пароль для sshpass: env, а не аргументы, чтобы не светить в `ps`. */
export function sshEnv(client: SshSource): NodeJS.ProcessEnv | undefined {
  if (!sshUsesPassword(client)) return undefined;
  return { ...process.env, SSHPASS: secret(client.password_env ?? "") };
}

export function ensureSshTooling(client: SshSource): void {
  if (sshUsesPassword(client) && !which("sshpass")) {
    throw new JobError(
      "для входа по паролю нужен sshpass (установите пакет sshpass)",
    );
  }
}

export function sshArgv(client: SshSource, remoteCommand: string): string[] {
  return [
    ...sshCommand(client),
    ...sshOptions(client),
    `${client.user}@${client.host}`,
    remoteCommand,
  ];
}

export function rsyncSsh(client: SshSource): string {
  return shellQuote([...sshCommand(client), ...sshOptions(client)]);
}

export function kibPerSec(mbit: number | undefined): number | null {
  return mbit ? Math.round(mbit * 122) : null;
}

export function bytesPerSec(mbit: number | undefined): number {
  return mbit ? Math.round(mbit * 125000) : 0;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  input?: Buffer | string;
  okCodes?: number[];
  cwd?: string;
}

export interface RunResult {
  stdout: Buffer;
  stderr: Buffer;
}

function tail(buffer: Buffer): string {
  return buffer.toString("utf8").trim().slice(-800);
}

export function runAsync(
  argv: string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const [command, ...args] = argv;
  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env ?? process.env,
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stderrSize = 0;

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
      stderrSize += chunk.length;
      while (stderrSize > 64 * 1024 && stderr.length > 1) {
        stderrSize -= stderr.shift()!.length;
      }
    });
    child.on("error", (error) => {
      reject(new JobError(`${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      const errorBuffer = Buffer.concat(stderr);
      const okCodes = options.okCodes ?? [0];
      if (code === null || !okCodes.includes(code)) {
        reject(
          new JobError(
            `${command} завершился с кодом ${code}: ${tail(errorBuffer)}`,
          ),
        );
        return;
      }
      resolve({ stdout: Buffer.concat(stdout), stderr: errorBuffer });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input);
  });
}

export function which(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // ищем дальше
    }
  }
  return null;
}

export class Throttle {
  private readonly rate: number;
  private sent = 0;
  private readonly started = Date.now();

  constructor(rate: number) {
    this.rate = rate;
  }

  async consume(size: number): Promise<void> {
    if (!this.rate) return;
    this.sent += size;
    const shouldTake = (this.sent / this.rate) * 1000;
    const elapsed = Date.now() - this.started;
    if (shouldTake > elapsed) {
      await new Promise((resolve) => setTimeout(resolve, shouldTake - elapsed));
    }
  }
}
