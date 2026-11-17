import logging
import urllib.parse
import urllib.request

from .config import secret

log = logging.getLogger("backup")


def notify(settings, text):
    tg = settings.telegram
    if not tg:
        log.warning("уведомление (telegram не настроен): %s", text)
        return
    try:
        token = secret(tg["token_env"])
        data = urllib.parse.urlencode({"chat_id": tg["chat_id"], "text": text}).encode()
        with urllib.request.urlopen(f"https://api.telegram.org/bot{token}/sendMessage", data=data, timeout=20):
            pass
    except Exception as exc:
        log.error("не удалось отправить уведомление: %s", type(exc).__name__)
