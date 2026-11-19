import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { notify } from "../src/engine/notify.ts";
import type { Settings } from "../shared/schemas.ts";

vi.mock("../src/config/secrets.ts", () => ({
  secret: vi.fn(() => "TOKEN"),
}));

const withTelegram = {
  telegram: { token_env: "TG_BOT_TOKEN", chat_id: "42" },
} as unknown as Settings;

const withoutTelegram = {} as Settings;

let stdout: ReturnType<typeof vi.spyOn>;
let stderr: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("notify", () => {
  it("без telegram только пишет предупреждение в лог", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await notify(withoutTelegram, "тест");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stdout.mock.calls.join("")).toMatch(/telegram не настроен\): тест/);
  });

  it("отправляет сообщение в Telegram Bot API", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await notify(withTelegram, "бекап готов");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.telegram.org/botTOKEN/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ chat_id: "42", text: "бекап готов" }),
      }),
    );
  });

  it("ошибка HTTP логируется и не пробрасывается", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    await expect(notify(withTelegram, "x")).resolves.toBeUndefined();
    expect(stderr.mock.calls.join("")).toMatch(/не удалось отправить уведомление: HTTP 500/);
  });

  it("сетевой сбой логируется и не пробрасывается", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("нет сети");
    }));
    await expect(notify(withTelegram, "x")).resolves.toBeUndefined();
    expect(stderr.mock.calls.join("")).toMatch(/нет сети/);
  });
});
