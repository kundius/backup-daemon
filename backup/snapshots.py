import json
import shutil
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from .schedule import FREQS

META_FILE = "meta.json"


@dataclass(frozen=True)
class Snapshot:
    path: Path
    freq: str
    stamp: str
    created_at: datetime


def read_meta(path):
    try:
        return json.loads((path / META_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def list_snapshots(task_root, freq=None):
    """Готовые снимки задачи, самые новые первыми. Незавершённые (с точкой в имени) пропускаются."""
    found = []
    if not task_root.is_dir():
        return found
    for freq_dir in task_root.iterdir():
        if freq_dir.name not in FREQS or not freq_dir.is_dir():
            continue
        if freq and freq_dir.name != freq:
            continue
        for snap in freq_dir.iterdir():
            if snap.name.startswith(".") or not snap.is_dir():
                continue
            meta = read_meta(snap)
            if meta is None:
                continue
            created = datetime.fromisoformat(meta["created_at"])
            found.append(Snapshot(snap, freq_dir.name, snap.name, created))
    return sorted(found, key=lambda s: s.created_at, reverse=True)


def latest_snapshot(task_root, exclude=None):
    for snap in list_snapshots(task_root):
        if snap.path != exclude:
            return snap
    return None


def publish(partial, final, **meta):
    """Помечает незавершённый снимок готовым: пишет meta и переименовывает каталог."""
    meta = {"created_at": datetime.now().isoformat(timespec="seconds"), **meta}
    (partial / META_FILE).write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    if final.exists():
        shutil.rmtree(final)
    partial.rename(final)


def prune(task_root, freq, keep):
    for snap in list_snapshots(task_root, freq)[keep:]:
        shutil.rmtree(snap.path)


def clean_partials(freq_dir):
    for partial in freq_dir.glob(".*.partial"):
        shutil.rmtree(partial, ignore_errors=True)
