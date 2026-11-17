import argparse
import fcntl
import logging
import os
import shlex
import signal
import sys
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

from .config import PROJECT_DIR, ConfigError, load_context, load_env_file, required_env
from .jobs import MYSQL_CHECK, RCLONE_NET, mysql_defaults_file, rclone_env, source_remote, target_remote
from .schedule import FREQS
from .scheduler import Scheduler
from .state import State
from .transport import run, ssh_argv

TOOLS = {"files": ["rsync"], "mysql": ["mysqldump", "mysql"]}


def setup_logging(state_dir):
    state_dir.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("backup")
    logger.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    file_handler = RotatingFileHandler(state_dir / "backup.log", maxBytes=5_000_000, backupCount=5, encoding="utf-8")
    file_handler.setFormatter(fmt)
    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(fmt)
    logger.addHandler(file_handler)
    logger.addHandler(stream_handler)


def _acquire_lock(state_dir):
    state_dir.mkdir(parents=True, exist_ok=True)
    handle = open(state_dir / "backup.lock", "w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("Уже запущен другой экземпляр (daemon или run).", file=sys.stderr)
        handle.close()
        raise SystemExit(3)
    return handle


def cmd_check(ctx):
    problems = []

    def report(ok, text):
        print(f"  {'OK  ' if ok else 'FAIL'} {text}")
        if not ok:
            problems.append(text)

    print("Переменные окружения:")
    for name in required_env(ctx):
        report(bool(os.environ.get(name)), name)

    print("SSH-клиенты:")
    for name, client in ctx.clients.items():
        tasks = [t for t in ctx.tasks if t.client == name]
        if client["type"] != "ssh" or not tasks:
            continue
        try:
            run(ssh_argv(client, "true"))
            tools = sorted({tool for t in tasks for tool in TOOLS[t.type]})
            script = "for t in " + " ".join(tools) + "; do command -v $t >/dev/null 2>&1 || echo missing:$t; done"
            missing = [line for line in run(ssh_argv(client, script)).stdout.decode().splitlines()
                       if line.startswith("missing:")]
            report(not missing, f"{name}: ssh работает" + (f", нет на сервере: {missing}" if missing
                                                          else f", есть {', '.join(tools)}"))
        except Exception as exc:
            report(False, f"{name}: {exc}")
        for task in tasks:
            if task.type != "mysql":
                continue
            try:
                remote = shlex.join([*MYSQL_CHECK, task.mysql["database"]])
                out = run(ssh_argv(client, remote), stdin=mysql_defaults_file(task.mysql)).stdout.decode().strip()
                report(out == "1", f"{task.name}: подключение к MySQL")
            except Exception as exc:
                report(False, f"{task.name}: MySQL, {exc}")

    print("S3:")
    targets = [(name, c, source_remote(c)) for name, c in ctx.clients.items() if c["type"] == "s3"]
    if ctx.settings.s3_target:
        targets.append(("s3_target", ctx.settings.s3_target, target_remote(ctx)))
    for name, s3, remote in targets:
        try:
            run(["rclone", "lsf", remote, "--max-depth", "1", *RCLONE_NET], env=rclone_env(s3))
            report(True, f"{name}: доступ к bucket есть")
        except Exception as exc:
            report(False, f"{name}: {exc}")

    print("\nИтог: " + ("всё в порядке" if not problems else f"проблем: {len(problems)}"))
    return 1 if problems else 0


def cmd_status(sched, state):
    now = datetime.now()
    print(f"{'ЗАДАЧА':<20} {'СТОРОНА':<8} {'ЧАСТОТА':<8} {'СОСТОЯНИЕ':<10} {'ПОСЛЕДНИЙ УСПЕХ':<19} ОШИБКА")
    for job in sched.jobs:
        _, st = sched.status(job, now)
        rec = state.get(job.key)
        last_ok = rec.get("last_success_at", "-")
        error = (rec.get("last_error") or "")[:80]
        print(f"{job.task.name:<20} {job.side:<8} {job.target.freq:<8} {st:<10} {last_ok:<19} {error}")
    return 0


def cmd_run(sched, args):
    selected = [
        job for job in sched.jobs
        if (not args.task or job.task.name == args.task)
        and (not args.side or job.side == args.side)
        and (not args.freq or job.target.freq == args.freq)
    ]
    if not selected:
        print("Нет задач, подходящих под фильтры.", file=sys.stderr)
        return 2
    return 0 if sched.run_manual(selected) else 1


def cmd_daemon(sched):
    def request_stop(signum, frame):
        logging.getLogger("backup").info("получен сигнал остановки, дождусь текущих задач")
        sched.stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    sched.run_forever()
    return 0


def build_parser():
    parser = argparse.ArgumentParser(prog="backup", description="Система бекапов")
    parser.add_argument("--config-dir", type=Path, default=PROJECT_DIR / "config")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check", help="проверить конфиги, ключи и доступы")
    sub.add_parser("status", help="состояние задач")
    sub.add_parser("daemon", help="работать в фоне по расписанию")
    run_parser = sub.add_parser("run", help="выполнить задачи сейчас")
    run_parser.add_argument("--task")
    run_parser.add_argument("--side", choices=["local", "s3"])
    run_parser.add_argument("--freq", choices=FREQS)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    load_env_file(PROJECT_DIR / ".env")
    try:
        ctx = load_context(args.config_dir)
    except ConfigError as exc:
        print(f"Ошибка конфига: {exc}", file=sys.stderr)
        return 2

    setup_logging(ctx.settings.state_dir)
    state = State(ctx.settings.state_dir / "state.json")
    sched = Scheduler(ctx, state)

    if args.command == "check":
        return cmd_check(ctx)
    if args.command == "status":
        return cmd_status(sched, state)

    _lock = _acquire_lock(ctx.settings.state_dir)
    if args.command == "run":
        return cmd_run(sched, args)
    return cmd_daemon(sched)
