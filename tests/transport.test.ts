import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SshSource } from "../shared/schemas.ts";
import {
  JobError,
  Throttle,
  bytesPerSec,
  kibPerSec,
  rsyncSsh,
  runAsync,
  shellQuote,
  sshArgv,
  sshOptions,
  which,
} from "../src/engine/transport.ts";

const client: SshSource = {
  type: "ssh",
  host: "site1.example.com",
  port: 2222,
  user: "u1",
  ssh_key: "~/.ssh/key",
};

const node = process.execPath;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("shellQuote", () => {
  it("безопасные аргументы остаются как есть", () => {
    expect(shellQuote(["ssh", "-p", "22", "user@host:/path,x=y"])).toBe(
      "ssh -p 22 user@host:/path,x=y",
    );
  });

  it("опасные аргументы берутся в одинарные кавычки", () => {
    expect(shellQuote(["echo", "a b", "it's", "$HOME"])).toBe(
      "echo 'a b' 'it'\\''s' '$HOME'",
    );
  });
});

describe("ssh-аргументы", () => {
  it("sshOptions использует порт клиента и раскрывает ~ в ключе", () => {
    const options = sshOptions(client);
    expect(options.slice(0, 4)).toEqual(["-p", "2222", "-i", path.join(os.homedir(), ".ssh/key")]);
    expect(options).toContain("BatchMode=yes");
    expect(options).toContain("StrictHostKeyChecking=accept-new");
  });

  it("порт по умолчанию 22", () => {
    const noPort = { ...client, port: undefined } as unknown as SshSource;
    expect(sshOptions(noPort).slice(0, 2)).toEqual(["-p", "22"]);
  });

  it("sshArgv собирает ssh user@host команду", () => {
    const argv = sshArgv(client, "ls -la");
    expect(argv[0]).toBe("ssh");
    expect(argv.slice(-2)).toEqual(["u1@site1.example.com", "ls -la"]);
  });

  it("rsyncSsh возвращает строку для --rsh", () => {
    expect(rsyncSsh(client).startsWith("ssh -p 2222 -i ")).toBe(true);
  });
});

describe("лимиты скорости", () => {
  it("kibPerSec и bytesPerSec переводят Мбит/с", () => {
    expect(kibPerSec(8)).toBe(976);
    expect(bytesPerSec(8)).toBe(1_000_000);
  });

  it("без лимита возвращают null и 0", () => {
    expect(kibPerSec(undefined)).toBeNull();
    expect(kibPerSec(0)).toBeNull();
    expect(bytesPerSec(undefined)).toBe(0);
  });
});

describe("runAsync", () => {
  it("возвращает stdout процесса", async () => {
    const result = await runAsync([node, "-e", "process.stdout.write('привет')"]);
    expect(result.stdout.toString("utf8")).toBe("привет");
  });

  it("передаёт input в stdin", async () => {
    const result = await runAsync([node, "-e", "process.stdin.pipe(process.stdout)"], {
      input: "эхо",
    });
    expect(result.stdout.toString("utf8")).toBe("эхо");
  });

  it("отклоняет ненулевой код выхода с хвостом stderr", async () => {
    const promise = runAsync([node, "-e", "process.stderr.write('плохо'); process.exit(4)"]);
    await expect(promise).rejects.toBeInstanceOf(JobError);
    await expect(promise).rejects.toThrow(/кодом 4: плохо/);
  });

  it("принимает коды из okCodes", async () => {
    await expect(
      runAsync([node, "-e", "process.exit(3)"], { okCodes: [0, 3] }),
    ).resolves.toBeDefined();
  });

  it("ошибка запуска несуществующей команды превращается в JobError", async () => {
    await expect(runAsync(["/nonexistent/command-xyz"])).rejects.toBeInstanceOf(JobError);
  });

  it("передаёт cwd", async () => {
    const result = await runAsync([node, "-e", "process.stdout.write(process.cwd())"], {
      cwd: os.tmpdir(),
    });
    expect(result.stdout.toString("utf8")).toBe(fs.realpathSync(os.tmpdir()));
  });
});

describe("which", () => {
  it("находит исполняемый файл в PATH", () => {
    expect(which("sh")).toMatch(/\/sh$/);
  });

  it("возвращает null для отсутствующей команды", () => {
    expect(which("no-such-command-xyz")).toBeNull();
  });

  it("возвращает null, если PATH пуст", () => {
    vi.stubEnv("PATH", "");
    expect(which("sh")).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe("Throttle", () => {
  it("без лимита не ждёт", async () => {
    const throttle = new Throttle(0);
    await expect(throttle.consume(10_000_000)).resolves.toBeUndefined();
  });

  it("ждёт, пока объём не уложится в скорость", async () => {
    vi.useFakeTimers();
    const throttle = new Throttle(1000);
    let done = false;
    const promise = throttle.consume(1000).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    await promise;
    expect(done).toBe(true);
  });
});
