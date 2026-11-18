import { log } from "../log.ts";
import { secret } from "../config/secrets.ts";
import type { Settings } from "../../shared/schemas.ts";

export async function notify(settings: Settings, text: string): Promise<void> {
  const telegram = settings.telegram;
  if (!telegram) {
    log.warn(`уведомление (telegram не настроен): ${text}`);
    return;
  }
  try {
    const token = secret(telegram.token_env);
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: telegram.chat_id, text }),
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    log.error(`не удалось отправить уведомление: ${(error as Error).message}`);
  }
}
