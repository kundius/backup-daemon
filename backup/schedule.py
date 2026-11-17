import re
from dataclasses import dataclass
from datetime import datetime, timedelta

FREQS = ("daily", "weekly", "monthly")
WEEKDAYS = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
DEFAULT_AT = {"daily": "03:00", "weekly": "sun 03:00", "monthly": "1 03:00"}
PERIODS = {"daily": timedelta(days=1), "weekly": timedelta(days=7), "monthly": timedelta(days=31)}
STAMP_PATTERNS = {
    "daily": r"\d{4}-\d{2}-\d{2}",
    "weekly": r"\d{4}-W\d{2}",
    "monthly": r"\d{4}-\d{2}",
}
_TIME = re.compile(r"^(\d{1,2}):(\d{2})$")


class ScheduleError(ValueError):
    pass


@dataclass(frozen=True)
class Schedule:
    freq: str
    hour: int
    minute: int
    weekday: int | None = None
    day: int | None = None


def parse_schedule(freq, at):
    if not isinstance(at, str):
        raise ScheduleError(f"время {at!r} нужно указать строкой в кавычках, например \"03:30\"")
    parts = at.split()
    weekday = day = None
    if freq == "daily" and len(parts) == 1:
        time_text = parts[0]
    elif freq == "weekly" and len(parts) == 2 and parts[0].lower() in WEEKDAYS:
        weekday = WEEKDAYS[parts[0].lower()]
        time_text = parts[1]
    elif freq == "monthly" and len(parts) == 2 and parts[0].isdigit() and 1 <= int(parts[0]) <= 28:
        day = int(parts[0])
        time_text = parts[1]
    else:
        raise ScheduleError(f"неверный формат {at!r} для частоты {freq}")
    match = _TIME.match(time_text)
    if not match or int(match[1]) > 23 or int(match[2]) > 59:
        raise ScheduleError(f"неверное время {time_text!r}, ожидается ЧЧ:ММ")
    return Schedule(freq, int(match[1]), int(match[2]), weekday, day)


def last_slot(schedule, now):
    """Самый свежий момент по расписанию, который уже наступил."""
    base = now.replace(hour=schedule.hour, minute=schedule.minute, second=0, microsecond=0)
    if schedule.freq == "daily":
        slot = base if base <= now else base - timedelta(days=1)
    elif schedule.freq == "weekly":
        slot = base - timedelta(days=(now.weekday() - schedule.weekday) % 7)
        if slot > now:
            slot -= timedelta(days=7)
    else:
        slot = base.replace(day=schedule.day)
        if slot > now:
            prev_last = base.replace(day=1) - timedelta(days=1)
            slot = prev_last.replace(day=schedule.day, hour=schedule.hour, minute=schedule.minute,
                                     second=0, microsecond=0)
    return slot


def slot_stamp(freq, slot):
    if freq == "daily":
        return slot.strftime("%Y-%m-%d")
    if freq == "weekly":
        year, week, _ = slot.isocalendar()
        return f"{year}-W{week:02d}"
    return slot.strftime("%Y-%m")
