# Конфигурация

Три файла в каталоге `config/` и секреты в `.env` в корне проекта. Демон следит за файлами и применяет изменения автоматически: править можно и в веб-интерфейсе, и вручную в редакторе.

## settings.yaml

```yaml
local_target:
  root: TARGET_LOCAL_ROOT
tmp_dir: TARGET_LOCAL_TMP
state_dir: /home/user/backups/state

bandwidth_limit_mbit: 15
max_parallel: 1
max_delete: 200

retry_minutes: 60
max_attempts: 3
stale_grace_hours: 12

keep_defaults:
  daily: 7
  weekly: 4
  monthly: 12
  quarterly: 8

s3_target:
  endpoint_env: TARGET_S3_ENDPOINT
  bucket_env: TARGET_S3_BUCKET
  region_env: TARGET_S3_REGION
  access_key_env: TARGET_S3_KEY
  secret_key_env: TARGET_S3_SECRET

web:
  enabled: true
  host: 127.0.0.1
  port: 8787

telegram:
  token_env: TG_BOT_TOKEN
  chat_id: "123456789"
```

| Поле | Значение |
|---|---|
| `local_target.root` | Имя переменной из `.env` с корнем локальных снимков на HDD. Внутри — каталоги клиентов и их задач. Обязательное |
| `tmp_dir` | Имя переменной из `.env` с каталогом временных архивов перед загрузкой в S3. По умолчанию `<local_target.root>/.tmp` |
| `state_dir` | Состояние, логи и история конфигов. По умолчанию `state/` в проекте |
| `bandwidth_limit_mbit` | Общий лимит сети в Мбит/с. Применяется к rsync, rclone и потоку дампа |
| `max_parallel` | Сколько задач выполнять одновременно. Для одного канала — 1 |
| `max_delete` | Защита от пустого источника: сколько файлов rclone может удалить за раз |
| `retry_minutes` | Пауза перед повтором после ошибки |
| `max_attempts` | Сколько попыток до уведомления |
| `stale_grace_hours` | Запас к периоду расписания перед тревогой о пропуске |
| `keep_defaults` | Сколько копий хранить, если в задаче не указан `keep` |
| `s3_target` | Ваше холодное S3-хранилище. Без него сторона `s3` у задач запрещена |
| `web` | Адрес панели. Слушает только localhost |
| `telegram` | Необязательные уведомления |

У `s3_target` в YAML только имена переменных: `endpoint_env`, `bucket_env`, `region_env`, `access_key_env`, `secret_key_env`. Значения — в `.env`.

Копии ложатся сразу в bucket: `<bucket>/<клиент>/<задача>/<частота>/`. `region_env` нужен только провайдерам, которые требуют регион (например, AWS); rclone получает его как `RCLONE_S3_REGION`.

Пути можно писать с `~` или относительно каталога проекта.

## clients.yaml

```yaml
clients:
  site1-host:
    type: ssh
    host: site1.example.com
    port: 22
    user: u12345
    ssh_key: ~/.ssh/backups/site1

  legacy-cloud:
    type: s3
    endpoint: https://s3.legacy.example.com
    region: ru-central-1
    provider: Other
```

Клиент SSH используется задачами `files`, `mysql` и `postgres`. Клиент S3 — задачей `s3`.

Клиент S3 описывает аккаунт у провайдера: `endpoint`, `region`, `provider`. Бакеты и ключи задаются в задачах, поэтому на один аккаунт можно создать сколько угодно задач.

Имя клиента становится каталогом в локальном хранилище и сегментом пути в S3, поэтому допускает только латиницу, цифры, `-` и `_`.

Поле `ssh_key` — путь к приватному ключу без парольной фразы. В форме клиента его можно не вписывать вручную: кнопки «Выбрать» и «Создать» рядом с полем показывают ключи из `~/.ssh/backups` и создают новый `ed25519`.

Ключи доступа и пароли не пишутся в YAML: только имена переменных окружения из `.env`.

## tasks.yaml

```yaml
tasks:
  - name: site1-files
    type: files
    client: site1-host
    enabled: true
    path: /home/u12345/site1
    exclude:
      - node_modules/
      - cache/
    local:
      daily: {at: "03:30", keep: 7}
    s3:
      weekly: {at: "sun 06:00", keep: 4}

  - name: site1-db
    type: mysql
    client: site1-host
    mysql:
      host: localhost
      user: u12345_bkp
      database: u12345_site1
      password_env: SITE1_DB_PWD
    local:
      daily: {at: "03:00"}
    s3:
      weekly: {at: "sun 05:00", keep: 4}

  - name: legacy-media
    type: s3
    client: legacy-cloud
    source:
      bucket: legacy-media
      access_key_env: LEGACY_MEDIA_KEY
      secret_key_env: LEGACY_MEDIA_SECRET
    local:
      weekly: {at: "sat 01:00"}
    s3:
      weekly: {at: "sat 03:00"}
```

### Общие поля

| Поле | Описание |
|---|---|
| `name` | Уникальное имя: латиница, цифры, `-` и `_`. Не меняется после создания |
| `type` | `files`, `mysql`, `postgres` или `s3` |
| `client` | Имя клиента из `clients.yaml` |
| `enabled` | `false` отключает задачу, не удаляя её. По умолчанию `true` |
| `source` | Только для `s3`: бакет и ключи облачного хранилища |
| `local` | Расписания копий на HDD |
| `s3` | Расписания загрузок в ваше S3 |

### Расписания

Внутри `local` и `s3` ключи — частоты: `daily`, `weekly`, `monthly`, `quarterly`. Можно включить несколько.

```yaml
local:
  daily: {at: "03:30", keep: 7}
  weekly: {at: "sun 04:00", keep: 4}
  monthly: {at: "1 05:00", keep: 12}
  quarterly: {at: "1 05:00", keep: 8}
```

| Поле | Описание |
|---|---|
| `at` | Время запуска. Всегда в кавычках |
| `keep` | Сколько копий этой частоты хранить. По умолчанию из `keep_defaults` |

Формат `at`:

| Частота | Пример | Смысл |
|---|---|---|
| `daily` | `"03:30"` | каждый день |
| `weekly` | `"sun 04:00"` | по воскресеньям (`mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`) |
| `monthly` | `"1 05:00"` | 1-го числа, дни 1–28 |
| `quarterly` | `"1 05:00"` | 1-го числа первого месяца квартала (январь, апрель, июль, октябрь), дни 1–28 |

### Типы задач

**files** — каталог на сервере через `rsync` по SSH. `path` обязателен, `exclude` — список шаблонов.

Забирается только изменённое. Новый снимок использует hardlink на неизменённые файлы предыдущего, поэтому место занимают только изменения.

**mysql** — дамп одной базы через `mysqldump` по SSH.

| Поле | Описание |
|---|---|
| `user` | Отдельный пользователь только на чтение |
| `database` | Имя базы |
| `password_env` | Имя переменной из `.env`. В интерфейсе заполняется паролем, имя создаётся автоматически |
| `host` | По умолчанию `localhost`; база должна быть доступна на самом сервере |
| `port` | Необязательный порт MySQL |
| `exclude` (в задаче) | Таблицы, которые не попадут в дамп: `sessions` (из базы задачи) или `shop.sessions`. Структура таблицы тоже не сохраняется |

Пароль передаётся на сервер через stdin и не попадает в аргументы команды, `ps` или файлы на сервере. Дамп сжимается на вашей машине, проверяется по маркеру `Dump completed`.

**postgres** — дамп одной базы через `pg_dump` по SSH. Блок `postgres` такой же, как у `mysql`, но `port` по умолчанию 5432 (libpq), а `exclude` превращается в `--exclude-table`.

```yaml
  - name: blog-db
    type: postgres
    client: site1-host
    postgres:
      host: localhost
      user: blog_gk_user
      database: blog_gk
      password_env: SITE1_DB_PWD
    local:
      daily: {at: "03:00"}
    s3:
      weekly: {at: "sun 05:00", keep: 4}
```

Дамп — формат custom (`pg_dump -Fc`), файл `dump.pgdump`, уже сжат. Флаги `--no-owner --no-acl` убирают привязку к владельцу, поэтому заливка на другой сервер проходит без подгонки ролей:

```sh
pg_restore --no-owner --no-acl -d <база> <файл>.pgdump
```

Пароль передаётся через `PGPASSWORD` из stdin, как у MySQL. Корректность дампа проверяется заголовком `PGDMP`. На сервере нужны `pg_dump` и `psql` из клиента той же или более новой версии, что и сервер PostgreSQL.

**s3** — облачное хранилище клиента. `local` синхронизирует облако в `mirror/` и снимает с него hardlink-снимок, `s3` упаковывает последний снимок в `.tar.gz` и загружает в ваше хранилище. Версии и `keep` работают как у остальных типов.

| Поле | Описание |
|---|---|
| `source.bucket` | Бакет облачного хранилища, который копируется целиком |
| `source.access_key_env` | Имя переменной из `.env` с ключом доступа к этому бакету |
| `source.secret_key_env` | Имя переменной из `.env` с секретом этого бакета |

У каждого бакета свои ключи, поэтому каждая задача S3 имеет свой блок `source`. `source` запрещён для `files`, `mysql` и `postgres`.

### Ограничения

- Задача `s3` обязана иметь блок `source`, остальные типы — не должны.
- Сторона `s3` требует хотя бы одну частоту в `local`: копия в S3 собирается из последнего локального снимка.
- Если в `settings.yaml` нет `s3_target`, задачи со стороной `s3` не пройдут проверку.
- Имена задач уникальны. Клиенты, на которых ссылаются задачи, нельзя удалить.
- Копия в S3 ждёт завершения локальной задачи того же имени. Если локальная задача исчерпала попытки, в S3 уйдёт последний удачный снимок.

### Значение по умолчанию для keep

```yaml
keep_defaults:
  daily: 7
  weekly: 4
  monthly: 12
  quarterly: 8
```

`keep: 1` означает одну актуальную копию: новая перезаписывает старую после успешного завершения.

## Секреты и .env

Пароли и ключи хранятся только в `.env`. В конфигах указываются имена переменных:

| Где | Поле |
|---|---|
| Задача MySQL | `mysql.password_env` |
| Задача PostgreSQL | `postgres.password_env` |
| Задача S3 | `source.access_key_env`, `source.secret_key_env` |
| `settings.yaml` | `local_target.root`, `tmp_dir`, `s3_target.endpoint_env`, `bucket_env`, `region_env`, `access_key_env`, `secret_key_env`, `telegram.token_env` |

Задавать значения можно двумя способами.

**В веб-интерфейсе.** В форме задачи MySQL или PostgreSQL есть поле «Пароль», в форме задачи S3 — «Access key» и «Secret key». Значение сохраняется в `.env`, а в YAML остаётся только имя. Имена создаются автоматически:

| Что | Имя |
|---|---|
| Задача `site1-db` | `SITE1_DB_PWD` |
| Задача `legacy-media` (S3) | `LEGACY_MEDIA_KEY`, `LEGACY_MEDIA_SECRET` |

Пустое поле при сохранении не меняет текущее значение. Существующие значения в браузер не передаются: показывается только статус «задана / не задана».

Глобальные секреты — ключи вашего `s3_target` и токен Telegram — задаются на странице «Настройки». Параметры хранилища (`TARGET_S3_ENDPOINT`, `TARGET_S3_BUCKET`, `TARGET_S3_REGION`) вписываются в `.env` вручную.

**Вручную.** Откройте `.env`, добавьте строки и перезапустите демон:

```
SITE1_DB_PWD=пароль
TARGET_LOCAL_ROOT=/mnt/d/local-backups
TARGET_LOCAL_TMP=/mnt/d/local-backups/.tmp
TARGET_S3_ENDPOINT=https://s3.example.com
TARGET_S3_BUCKET=my-backups
TARGET_S3_REGION=ru-central-1
TARGET_S3_KEY=ключ
TARGET_S3_SECRET=секрет
LEGACY_MEDIA_KEY=ключ
LEGACY_MEDIA_SECRET=секрет
TG_BOT_TOKEN=токен
```

Правила:

- Формат `ИМЯ=значение`, по одной строке. Комментарии с `#` сохраняются.
- Значения с пробелами можно брать в кавычки.
- Переменная окружения оболочки имеет приоритет над `.env`: удобно для разовой проверки.
- Файл должен быть `chmod 600`. В истории `state/config-history/` хранятся предыдущие версии.
- Изменения из интерфейса и ручные правки подхватываются без перезапуска.
- При сохранении задачи или клиента неиспользуемые управляемые секреты удаляются автоматически. Оставшиеся можно удалить кнопкой в «Настройках».

## Что где лежит

Локально:

```
<local_root>/
  site1-host/                  # клиент
    site1-files/               # задачи клиента
      daily/2026-11-17/        # файлы
      weekly/2026-W46/
      quarterly/2026-Q4/
    site1-db/
      daily/2026-11-17/dump.sql.gz
      weekly/2026-W46/dump.sql.gz
  legacy-cloud/
    legacy-media/
      mirror/                  # актуальная копия облака
      daily/2026-11-17/        # снимки зеркала
      weekly/2026-W46/
```

В S3:

```
<bucket>/
  site1-host/site1-files/weekly/2026-W46.tar.gz
  site1-host/site1-db/weekly/2026-W46.sql.gz
  site1-host/site1-files/quarterly/2026-Q4.tar.gz
  legacy-cloud/legacy-media/weekly/2026-W46.tar.gz
```

Служебные данные: `state/state.json` (статусы и история запусков), `state/backup.log`, `state/config-history/` (последние 50 версий конфигов).

## Восстановление

- Файлы и зеркало облака: `tar -xzf 2026-W46.tar.gz` или `rsync -a <снимок>/ <каталог>/` с HDD.
- MySQL: `gunzip -c dump.sql.gz | mysql -u <user> -p <база>`.
