import os
import re
from dataclasses import dataclass
from pathlib import Path

import yaml

from .schedule import DEFAULT_AT, FREQS, Schedule, ScheduleError, parse_schedule

PROJECT_DIR = Path(__file__).resolve().parent.parent
TASK_TYPES = ("files", "mysql", "s3")
DEFAULT_KEEP = {"daily": 7, "weekly": 4, "monthly": 12}
NAME_RE = re.compile(r"^[A-Za-z0-9_-]+$")

SETTINGS_KEYS = {
    "local_root", "tmp_dir", "state_dir", "bandwidth_limit_mbit", "max_parallel", "max_delete",
    "retry_minutes", "max_attempts", "stale_grace_hours", "keep_defaults", "s3_target", "telegram",
}
S3_KEYS = {"endpoint", "bucket", "prefix", "region", "provider", "access_key_env", "secret_key_env"}
SSH_KEYS = {"type", "host", "port", "user", "ssh_key"}
TASK_KEYS = {"name", "type", "client", "path", "exclude", "mysql", "local", "s3"}
MYSQL_KEYS = {"host", "port", "user", "database", "password_env"}
SIDE_KEYS = {"at", "keep"}


class ConfigError(Exception):
    pass


@dataclass
class Settings:
    local_root: Path
    tmp_dir: Path
    state_dir: Path
    bandwidth_limit_mbit: float | None
    max_parallel: int
    max_delete: int
    retry_minutes: int
    max_attempts: int
    stale_grace_hours: int
    keep_defaults: dict
    s3_target: dict | None
    telegram: dict | None


@dataclass
class Target:
    freq: str
    schedule: Schedule
    keep: int | None


@dataclass
class Task:
    name: str
    type: str
    client: str
    path: str | None
    exclude: list
    mysql: dict | None
    local: list
    s3: list


@dataclass
class Context:
    settings: Settings
    clients: dict
    tasks: list


def load_env_file(path):
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def secret(env_name):
    value = os.environ.get(env_name)
    if not value:
        raise ConfigError(f"не задана переменная окружения {env_name} (см. .env)")
    return value


def _read_yaml(path):
    if not path.exists():
        raise ConfigError(f"нет файла {path}")
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise ConfigError(f"{path.name}: ошибка YAML: {exc}") from exc
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ConfigError(f"{path.name}: ожидается словарь верхнего уровня")
    return data


def _check_keys(where, data, allowed, required=()):
    if not isinstance(data, dict):
        raise ConfigError(f"{where}: ожидается словарь")
    unknown = set(data) - set(allowed)
    if unknown:
        raise ConfigError(f"{where}: неизвестные поля {sorted(unknown)}")
    missing = [key for key in required if key not in data]
    if missing:
        raise ConfigError(f"{where}: не указаны обязательные поля {missing}")


def load_settings(config_dir):
    raw = _read_yaml(config_dir / "settings.yaml")
    _check_keys("settings.yaml", raw, SETTINGS_KEYS, required=("local_root",))
    local_root = Path(raw["local_root"]).expanduser().resolve()

    keep_defaults = {**DEFAULT_KEEP, **(raw.get("keep_defaults") or {})}
    for freq in FREQS:
        if not isinstance(keep_defaults[freq], int) or keep_defaults[freq] < 1:
            raise ConfigError(f"settings.yaml: keep_defaults.{freq} должно быть целым числом от 1")

    s3_target = raw.get("s3_target") or None
    if s3_target:
        _check_keys("s3_target", s3_target, S3_KEYS,
                    required=("endpoint", "bucket", "access_key_env", "secret_key_env"))

    telegram = raw.get("telegram") or None
    if telegram:
        _check_keys("telegram", telegram, {"token_env", "chat_id"}, required=("token_env", "chat_id"))

    return Settings(
        local_root=local_root,
        tmp_dir=Path(raw.get("tmp_dir") or local_root / ".tmp").expanduser().resolve(),
        state_dir=Path(raw.get("state_dir") or PROJECT_DIR / "state").expanduser().resolve(),
        bandwidth_limit_mbit=raw.get("bandwidth_limit_mbit"),
        max_parallel=max(1, int(raw.get("max_parallel", 1))),
        max_delete=int(raw.get("max_delete", 200)),
        retry_minutes=int(raw.get("retry_minutes", 60)),
        max_attempts=max(1, int(raw.get("max_attempts", 3))),
        stale_grace_hours=int(raw.get("stale_grace_hours", 12)),
        keep_defaults=keep_defaults,
        s3_target=s3_target,
        telegram=telegram,
    )


def load_clients(config_dir):
    raw = _read_yaml(config_dir / "clients.yaml").get("clients") or {}
    clients = {}
    for name, client in raw.items():
        where = f"клиент {name}"
        if not isinstance(client, dict):
            raise ConfigError(f"{where}: ожидается словарь")
        ctype = client.get("type")
        if ctype == "ssh":
            _check_keys(where, client, SSH_KEYS, required=("host", "user", "ssh_key"))
        elif ctype == "s3":
            _check_keys(where, client, S3_KEYS | {"type"},
                        required=("endpoint", "bucket", "access_key_env", "secret_key_env"))
        else:
            raise ConfigError(f"{where}: type должен быть ssh или s3")
        clients[name] = dict(client)
    return clients


def _load_side(where, side, raw, settings, mirror):
    if raw is None:
        return []
    if not isinstance(raw, dict):
        raise ConfigError(f"{where}: {side} должен быть словарём частот")
    targets = []
    for freq, opts in raw.items():
        label = f"{where}: {side}.{freq}"
        if freq not in FREQS:
            raise ConfigError(f"{label}: частота должна быть одной из {', '.join(FREQS)}")
        opts = opts or {}
        _check_keys(label, opts, SIDE_KEYS)
        try:
            schedule = parse_schedule(freq, opts.get("at", DEFAULT_AT[freq]))
        except ScheduleError as exc:
            raise ConfigError(f"{label}: {exc}") from exc
        if mirror:
            if "keep" in opts:
                raise ConfigError(f"{label}: для облачного хранилища keep не применяется, версий нет")
            keep = None
        else:
            keep = int(opts.get("keep", settings.keep_defaults[freq]))
            if keep < 1:
                raise ConfigError(f"{label}: keep должно быть не меньше 1")
        targets.append(Target(freq, schedule, keep))
    return targets


def load_tasks(config_dir, settings, clients):
    raw = _read_yaml(config_dir / "tasks.yaml").get("tasks") or []
    if not isinstance(raw, list):
        raise ConfigError("tasks.yaml: tasks должен быть списком")
    tasks, names = [], set()
    for item in raw:
        if not isinstance(item, dict):
            raise ConfigError("tasks.yaml: каждая задача должна быть словарём")
        name = str(item.get("name", ""))
        where = f"задача {name or '?'}"
        _check_keys(where, item, TASK_KEYS, required=("name", "type", "client"))
        if not NAME_RE.match(name):
            raise ConfigError(f"{where}: имя может содержать только латиницу, цифры, '-' и '_'")
        if name in names:
            raise ConfigError(f"{where}: имя повторяется")
        names.add(name)

        ttype = item["type"]
        if ttype not in TASK_TYPES:
            raise ConfigError(f"{where}: type должен быть одним из {', '.join(TASK_TYPES)}")
        client_name = item["client"]
        if client_name not in clients:
            raise ConfigError(f"{where}: клиент {client_name!r} не описан в clients.yaml")
        expected = "s3" if ttype == "s3" else "ssh"
        if clients[client_name]["type"] != expected:
            raise ConfigError(f"{where}: для type={ttype} нужен клиент типа {expected}")

        path, exclude, mysql = None, [], None
        if ttype == "files":
            if not item.get("path"):
                raise ConfigError(f"{where}: для files нужен path")
            path = str(item["path"])
            exclude = list(item.get("exclude") or [])
        if ttype == "mysql":
            mysql = item.get("mysql")
            _check_keys(f"{where}: mysql", mysql, MYSQL_KEYS, required=("user", "database", "password_env"))
            mysql = {"host": "localhost", **mysql}

        mirror = ttype == "s3"
        local = _load_side(where, "local", item.get("local"), settings, mirror)
        s3 = _load_side(where, "s3", item.get("s3"), settings, mirror)
        if not local and not s3:
            raise ConfigError(f"{where}: укажите local и/или s3")
        if s3 and not settings.s3_target:
            raise ConfigError(f"{where}: задан s3, но в settings.yaml нет s3_target")
        if s3 and not local:
            raise ConfigError(
                f"{where}: сторона s3 требует local — копия в S3 загружается из локального снимка"
            )

        tasks.append(Task(name, ttype, client_name, path, exclude, mysql, local, s3))
    return tasks


def load_context(config_dir):
    settings = load_settings(config_dir)
    clients = load_clients(config_dir)
    tasks = load_tasks(config_dir, settings, clients)
    return Context(settings, clients, tasks)


def required_env(ctx):
    names = set()
    for client in ctx.clients.values():
        for key in ("access_key_env", "secret_key_env"):
            if key in client:
                names.add(client[key])
    for task in ctx.tasks:
        if task.mysql:
            names.add(task.mysql["password_env"])
    target = ctx.settings.s3_target
    if target:
        names |= {target["access_key_env"], target["secret_key_env"]}
    if ctx.settings.telegram:
        names.add(ctx.settings.telegram["token_env"])
    return sorted(names)
