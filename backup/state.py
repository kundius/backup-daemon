import json
import os
import threading
from datetime import datetime


def parse_dt(value):
    return datetime.fromisoformat(value) if value else None


class State:
    """Состояние задач в state.json. Значение None в update удаляет поле."""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.jobs = {}
        if path.exists():
            self.jobs = json.loads(path.read_text(encoding="utf-8")).get("jobs", {})

    def get(self, key):
        with self.lock:
            return dict(self.jobs.get(key, {}))

    def update(self, key, **fields):
        with self.lock:
            rec = self.jobs.setdefault(key, {})
            for name, value in fields.items():
                if value is None:
                    rec.pop(name, None)
                else:
                    rec[name] = value
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"jobs": self.jobs}, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.path)
