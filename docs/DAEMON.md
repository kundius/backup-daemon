# Запуск демона

Демон работает по расписанию, выполняет задачи и отдаёт веб-панель. Полный справочник по `config/*.yaml` и `.env` — в [CONFIG.md](CONFIG.md).

## Быстрый старт

```bash
npm ci
npm run build
cp .env.example .env
chmod 600 .env
npm run backup -- check
npm run backup -- daemon
```

`check` должен показать `OK` по всем строкам. Панель откроется на `http://127.0.0.1:8787` (адрес из `settings.yaml`).

## Команды

| Команда | Что делает |
|---|---|
| `check` | Проверяет конфиги, переменные, SSH, базы (MySQL и PostgreSQL) и S3. Не берёт блокировку |
| `status` | Показывает состояние задач в терминале. Команда по умолчанию |
| `run` | Выполняет подходящие задачи сейчас, без расписания |
| `daemon` | Работает по расписанию и отдаёт веб-панель |

Опции:

| Опция | Действует | Описание |
|---|---|---|
| `--config-dir <путь>` | все команды | Каталог с `settings.yaml`, `clients.yaml`, `tasks.yaml`. По умолчанию `config/` в проекте |
| `--task <имя>` | только `run` | Одна задача |
| `--side local\|s3` | только `run` | Одна сторона |
| `--freq daily\|weekly\|monthly\|quarterly` | только `run` | Одна частота |
| `-h`, `--help` | все | Справка |

Демон принимает `--config-dir`, но игнорирует `--task`, `--side` и `--freq`: это фильтры разового `run`.

```bash
npm run backup -- run
npm run backup -- run --task site1-files --side local
npm run backup -- run --freq weekly
npm run backup -- status
npm run backup -- check
```

`run` берёт ту же блокировку, что и демон: пока демон запущен, разовый запуск завершится ошибкой «уже запущен другой экземпляр».

## Способы запуска

```bash
npm run backup -- daemon
```

Через npm, на переднем плане. Для systemd лучше прямой вызов Node без npm:

```bash
node src/main.ts daemon
```

С другим каталогом конфигов:

```bash
npm run backup -- daemon --config-dir /etc/backups/prod
```

Режим разработки с перезапуском при изменении файлов:

```bash
npm run dev          # node --watch src/main.ts daemon
npm run dev:web      # Vite на :5173, /api проксируется на :8787
```

`.env` всегда читается из корня проекта, даже если указан другой `--config-dir`.

## Параметры settings.yaml

| Поле | Влияние на демон |
|---|---|
| `local_target.root` | Имя переменной из `.env` с корнем снимков |
| `tmp_dir` | Имя переменной из `.env` с каталогом временных архивов перед отправкой в S3. По умолчанию `<root>/.tmp` |
| `state_dir` | `state.json`, `backup.log`, история конфигов и `backup.lock`. По умолчанию `state/` |
| `max_parallel` | Сколько задач выполнять одновременно |
| `bandwidth_limit_mbit` | Общий лимит сети для `rsync`, `rclone` и дампа |
| `max_delete` | Предел удалений `rclone` за один запуск |
| `retry_minutes` | Пауза перед повтором после ошибки |
| `max_attempts` | Попыток до уведомления и статуса `given_up` |
| `stale_grace_hours` | Запас к периоду расписания перед тревогой о пропуске |
| `keep_defaults` | Сколько копий хранить, если в задаче нет `keep` |
| `web.enabled` | Включает веб-панель и API |
| `web.host`, `web.port` | Адрес панели. По умолчанию `127.0.0.1:8787` |
| `telegram` | Уведомления об ошибках и пропусках |
| `s3_target` | Холодное S3. Без него задачи со стороной `s3` не проходят проверку |

Подробные значения и форматы — в [CONFIG.md](CONFIG.md).

## Веб-панель

- `web.enabled: false` отключает и панель, и API. Демон продолжает выполнять задачи.
- Панель рассчитана на локальный доступ: API принимает только `Host` с `127.0.0.1`, `localhost` или `::1`.
- Интерфейс берётся из `web/dist`. Если сборки нет, отдаётся заглушка «Интерфейс не собран».
- Занятый порт не даст демону стартовать. Порт меняется в `settings.yaml`. Vite в dev-режиме проксирует `/api` на `127.0.0.1:8787`, поэтому для `npm run dev:web` оставьте порт демона `8787`.
- Правки из панели сохраняются в `config/*.yaml` и `.env` и подхватываются без перезапуска.

## Поведение демона

- Проверка расписания — раз в 5 секунд.
- После включения выполняется только последний пропущенный слот, а не все подряд.
- Одновременно работает не больше `max_parallel` задач. Стороны одной задачи не пересекаются.
- Сторона `s3` ждёт завершения локальной задачи того же имени.
- Ошибка повторяется через `retry_minutes`, до `max_attempts` раз. После этого задача получает `given_up`, уходит уведомление.
- Если успешной копии нет дольше периода расписания плюс `stale_grace_hours`, приходит тревога. Повтор тревоги — не чаще раза в 12 часов.
- `config/*.yaml` перечитываются на лету. Невалидный конфиг не применяется, продолжает работать предыдущий.
- Состояние и история запусков хранятся в `<state_dir>/state.json`.

## Остановка

`Ctrl+C`, `SIGINT` или `SIGTERM`:

1. Демон перестаёт ставить новые задачи.
2. Ждёт текущие до 30 секунд.
3. Закрывает панель и снимает `<state_dir>/backup.lock`.

Если процесс убит через `SIGKILL`, блокировка останется. При следующем запуске демон проверит PID и снимет устаревший файл сам.

## Несколько экземпляров

Чтобы второй экземпляр не конфликтовал с первым, задайте ему отдельные:

- `--config-dir`;
- `state_dir` (иначе общий `backup.lock`);
- `web.port` (если панель включена);
- `local_target.root` — своя переменная из `.env` с корнем снимков (например, `BACKUP2_LOCAL_ROOT`).

`.env` у экземпляров общий — он лежит в корне проекта.

## Логи

- `<state_dir>/backup.log` — основной журнал.
- Ротация: файл до 5 МБ, хранится 5 архивов (`backup.log.1`…`backup.log.5`).
- Те же строки идут в stdout и stderr.
- В панели журнал доступен на странице логов, с фильтрами по задаче и уровню.

## Автозапуск через systemd

Файл `/etc/systemd/system/backup.service`:

```ini
[Unit]
Description=Backup daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=backup
Group=backup
WorkingDirectory=/home/backup/backups
ExecStart=/usr/bin/node src/main.ts daemon
Restart=on-failure
RestartSec=10
KillSignal=SIGTERM
TimeoutStopSec=35

[Install]
WantedBy=multi-user.target
```

Проверьте путь к Node (`which node`). Если Node установлен через nvm, укажите абсолютный путь к бинарю версии 24. Пользователь `backup` должен иметь доступ к проекту, каталогу из `TARGET_LOCAL_ROOT`, `state_dir` и SSH-ключам.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now backup
systemctl status backup
journalctl -u backup -f
```

`EnvironmentFile` не нужен: `.env` демон читает сам. Переменные, заданные в systemd, имеют приоритет над `.env`. Если `rclone` или `rsync` установлены вне системного `PATH`, добавьте `Environment=PATH=...` в unit.

## Диагностика

| Симптом | Причина и действие |
|---|---|
| `Ошибка конфига: ...` | Невалидный YAML или поле. Номер и путь указаны в сообщении |
| `уже запущен другой экземпляр (pid ...)` | Работает демон или завис `<state_dir>/backup.lock`. Остановите процесс или удалите lock |
| `EADDRINUSE` | Порт панели занят. Смените `web.port` или остановите другой процесс |
| `Интерфейс не собран` | Выполните `npm run build` |
| `Нет задач, подходящих под фильтры` | Фильтры `run` не совпали или все задачи выключены (`enabled: false`) |
| Задачи не запускаются | Проверьте `npm run backup -- status`, `<state_dir>/backup.log` и `stale_grace_hours` |
| `check` показывает `FAIL` | Нет доступа по SSH, инструмента на сервере, пароля в `.env` или прав в базе |

После запуска проверьте `npm run backup -- status`, панель и последние строки `<state_dir>/backup.log`.
