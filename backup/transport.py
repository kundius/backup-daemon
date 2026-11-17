import shlex
import subprocess
import time
from pathlib import Path


class JobError(RuntimeError):
    pass


def ssh_options(client):
    return [
        "-p", str(client.get("port", 22)),
        "-i", str(Path(client["ssh_key"]).expanduser()),
        "-o", "BatchMode=yes",
        "-o", "IdentitiesOnly=yes",
        "-o", "ConnectTimeout=20",
        "-o", "ServerAliveInterval=30",
        "-o", "ServerAliveCountMax=6",
    ]


def ssh_argv(client, remote_cmd):
    return ["ssh", *ssh_options(client), f"{client['user']}@{client['host']}", remote_cmd]


def rsync_ssh(client):
    return shlex.join(["ssh", *ssh_options(client)])


def kib_per_sec(mbit):
    """Мбит/с -> КиБ/с (для rsync и rclone)."""
    return int(mbit * 122) if mbit else None


def bytes_per_sec(mbit):
    return int(mbit * 125_000) if mbit else 0


def run(argv, env=None, ok_codes=(0,), stdin=None):
    proc = subprocess.run(argv, env=env, capture_output=True, input=stdin if stdin is not None else b"")
    if proc.returncode not in ok_codes:
        err = proc.stderr.decode(errors="replace").strip()[-800:]
        raise JobError(f"{argv[0]} завершился с кодом {proc.returncode}: {err}")
    return proc


class Throttle:
    """Ограничивает скорость потока, когда данные читаются напрямую (дамп MySQL)."""

    def __init__(self, rate):
        self.rate = rate
        self.sent = 0
        self.started = time.monotonic()

    def consume(self, size):
        if not self.rate:
            return
        self.sent += size
        ahead = self.sent / self.rate - (time.monotonic() - self.started)
        if ahead > 0:
            time.sleep(ahead)
