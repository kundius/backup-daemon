# AGENTS.md

## Стиль ответов
- Кратко, по делу, без вступлений и заключений.
- Пояснения не длиннее 3 предложений, только «почему».
- При правке файлов показывать только изменённые блоки или diff, не весь файл.

## Проект
Локальный демон на Node.js 24+ и TypeScript: по расписанию забирает файлы и дампы MySQL (rsync/ssh/mysqldump), зеркалирует S3 (rclone), складывает копии на HDD и в холодное S3. Веб-панель на `127.0.0.1:8787`: Hono на сервере, React 19 + Vite 8 + Tailwind 4 в `web/`.

## Команды (на хосте, без контейнеров)
- `npm run check` — typecheck сервера и web, eslint, тесты. Перед коммитом обязательно.
- `npm test` — vitest: `tests/**/*.test.ts` и `web/src/**/*.test.ts`
- `npm run test:coverage` — покрытие, пороги в `vitest.config.ts`
- `npm run typecheck` / `npm run typecheck:web` / `npm run lint`
- `npm run build` — check + сборка `web/dist`
- `npm run dev` — демон с `--watch`; `npm run dev:web` — Vite на :5173, `/api` проксируется на :8787
- CLI: `npm run backup -- check|status|run|daemon`

## Структура
- `src/main.ts` → `src/cli.ts` — вход и команды.
- `src/engine/` — ядро: `jobs` (выполнение задач), `scheduler`, `snapshots`, `transport` (процессы, ssh-аргументы, лимиты), `state`, `check`, `paths`, `keys`, `notify`.
- `src/config/` — загрузка и сохранение `config/*.yaml`, `ConfigStore`, секреты (`.env`).
- `src/api/` — маршруты Hono и защита (`security.ts`: host, origin, CSRF).
- `src/server.ts` — статика интерфейса и API на одном порту. `src/lock.ts`, `src/log.ts`.
- `shared/` — zod-схемы, ключи, расписание; общие для сервера и `web/` (алиас `@shared`).
- `web/src/` — `pages/`, `components/` (shadcn на `@base-ui/react`), `lib/` (api, queries, format, фильтры).
- `config/` — пользовательские конфиги. В git только `*.example.yaml`, рабочие `*.yaml` — локально. `state/`, `web/dist/`, `coverage/` — генерируемые, не править руками.
- `docs/` — `CONFIG.md`, `DAEMON.md`. Индекса нет намеренно: `/api/docs` показывает в панели все `.md` из этого каталога.

## Тесты
- Сервер: `tests/`. Общая фикстура — `tests/support.ts` (`makeFixture`): временные `config/` и `state/`.
- Web: тесты рядом с модулем, `web/src/**/*.test.ts`. Компоненты пока не покрыты.
- Внешние процессы не запускать: rsync, ssh, rclone, mysqldump мокаются через `runAsync` (`transport.ts`) или `spawn`. Telegram — через мок `fetch`.
- Модуль `secrets` в тестах подменяется или получает `SecretsStore` с временным `.env`. Реальный `.env` не читать и не писать.
- Новая логика в `src/` и `shared/` и новые API-маршруты сопровождаются тестом.

## Правила
- Секреты: не выводить значения из `.env` и `state/secrets-meta.json`, не коммитить `.env`. В YAML хранятся только имена переменных (`*_env`).
- Рабочие `config/*.yaml` не коммитить: там хосты, пользователи, базы и бакеты клиентов. В git только `*.example.yaml`.
- Конфиги валидируются схемами из `shared/schemas.ts` (zod 4). Невалидный конфиг не применяется.
- Не запускать реальные `run`, rsync, mysqldump или выгрузки в S3 без явной просьбы: они пишут на HDD и в облако. Перед этим проверить `state/backup.lock`.
- Запись файлов через `atomicWrite`, права секретов 0600.
- Меняешь поведение конфигов, задач или запуска демона, обнови `docs/CONFIG.md`, `docs/DAEMON.md` или `README.md` в том же коммите.
- Комментарии только там, где причина неочевидна. Код почти без комментариев, держать так же.
- Документация и общение на русском.

## Версии и закрепления
- Node: `engines >=24`, `.nvmrc` = 24. `@types/node` — 24.x, под рантайм.
- TypeScript: `^6.0.3`. TS 7 не ставить: `typescript-eslint` поддерживает `typescript <6.1.0`.
- `overrides` в корневом `package.json` закрепляют `@types/react` и `@types/react-dom` на 19.x: часть зависимостей (`@base-ui/react`, `recharts`) тянет свой `@types/react` 18.
- ESLint 10 flat config в `eslint.config.mjs`. Правило `react-hooks/set-state-in-effect` понижено до warn: это техдолг инициализации форм из пропсов (`Clients.tsx`, `TaskEditor.tsx`, `CommandPalette.tsx`).
