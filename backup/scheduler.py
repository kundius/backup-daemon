import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta

from .config import Target, Task
from .jobs import execute
from .notify import notify
from .schedule import PERIODS, last_slot
from .state import parse_dt

log = logging.getLogger("backup")
TICK_SECONDS = 30
RENOTIFY_AFTER = timedelta(hours=12)


@dataclass(frozen=True)
class Job:
    task: Task
    side: str
    target: Target

    @property
    def key(self):
        return f"{self.task.name}/{self.side}/{self.target.freq}"


def build_jobs(tasks):
    jobs = []
    for task in tasks:
        jobs += [Job(task, "local", t) for t in task.local]
        jobs += [Job(task, "s3", t) for t in task.s3]
    return jobs


class Scheduler:
    def __init__(self, ctx, state):
        self.ctx = ctx
        self.state = state
        self.jobs = build_jobs(ctx.tasks)
        self.running = {}
        self.lock = threading.Lock()
        self.started_at = datetime.now()
        self.stop = threading.Event()

    def status(self, job, now):
        """Возвращает (слот, состояние): done, due, waiting, given_up."""
        slot = last_slot(job.target.schedule, now)
        rec = self.state.get(job.key)
        last_ok = parse_dt(rec.get("last_success"))
        if last_ok and last_ok >= slot:
            return slot, "done"
        if parse_dt(rec.get("pending_slot")) == slot:
            if rec.get("attempts", 0) >= self.ctx.settings.max_attempts:
                return slot, "given_up"
            retry_at = parse_dt(rec.get("next_attempt"))
            if retry_at and retry_at > now:
                return slot, "waiting"
        return slot, "due"

    def _blocked(self, job, now):
        if any(running.task.name == job.task.name for running in self.running.values()):
            return True
        if job.side == "s3":
            # облачная копия ждёт, пока локальная копия этой же задачи не будет готова
            for other in self.jobs:
                if other.task.name == job.task.name and other.side == "local":
                    if self.status(other, now)[1] in ("due", "waiting"):
                        return True
        return False

    def _due(self, now):
        items = []
        for job in self.jobs:
            slot, state = self.status(job, now)
            if state == "due":
                items.append((slot, job.side != "local", job))
        items.sort(key=lambda item: (item[0], item[1]))
        return [(job, slot) for slot, _, job in items]

    def _check_stale(self, now):
        grace = timedelta(hours=self.ctx.settings.stale_grace_hours)
        for job in self.jobs:
            rec = self.state.get(job.key)
            since = parse_dt(rec.get("last_success_at")) or self.started_at
            if now - since <= PERIODS[job.target.freq] + grace:
                continue
            last_alert = parse_dt(rec.get("last_alert"))
            if last_alert and now - last_alert < RENOTIFY_AFTER:
                continue
            notify(self.ctx.settings, f"Бекап {job.key}: нет успешной копии с {since:%Y-%m-%d %H:%M}")
            self.state.update(job.key, last_alert=now.isoformat(timespec="seconds"))

    def _execute(self, job, slot):
        key = job.key
        attempts = 0
        try:
            prev = self.state.get(key)
            if parse_dt(prev.get("pending_slot")) == slot:
                attempts = prev.get("attempts", 0)
            attempts += 1
            self.state.update(key, pending_slot=slot.isoformat(), attempts=attempts)
            log.info("запуск %s, слот %s", key, slot.isoformat(timespec="minutes"))
            result = execute(self.ctx, job.task, job.side, job.target, slot)
            self.state.update(
                key,
                last_success=slot.isoformat(),
                last_success_at=datetime.now().isoformat(timespec="seconds"),
                pending_slot=None, attempts=None, next_attempt=None, last_error=None,
            )
            log.info("готово %s: %s", key, result)
            return True
        except Exception as exc:
            log.error("ошибка %s (попытка %s): %s", key, attempts, exc)
            retry_at = datetime.now() + timedelta(minutes=self.ctx.settings.retry_minutes)
            self.state.update(key, attempts=attempts, next_attempt=retry_at.isoformat(timespec="seconds"),
                              last_error=str(exc))
            if attempts >= self.ctx.settings.max_attempts:
                notify(self.ctx.settings, f"Бекап {key} не выполнен после {attempts} попыток:\n{exc}")
            return False
        finally:
            with self.lock:
                self.running.pop(key, None)

    def run_manual(self, selected):
        ok = True
        for job in sorted(selected, key=lambda j: j.side != "local"):
            ok = self._execute(job, datetime.now()) and ok
        return ok

    def run_forever(self):
        log.info("демон запущен, задач: %s", len(self.jobs))
        max_parallel = self.ctx.settings.max_parallel
        with ThreadPoolExecutor(max_workers=max_parallel, thread_name_prefix="backup") as pool:
            while not self.stop.is_set():
                now = datetime.now()
                self._check_stale(now)
                for job, slot in self._due(now):
                    with self.lock:
                        if len(self.running) >= max_parallel:
                            break
                        if job.key in self.running or self._blocked(job, now):
                            continue
                        self.running[job.key] = job
                    pool.submit(self._execute, job, slot)
                self.stop.wait(TICK_SECONDS)
        log.info("демон остановлен")
