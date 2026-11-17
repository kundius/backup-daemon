import gzip
import json
import os
import re
import shlex
import subprocess
import tempfile

from .config import secret
from .schedule import STAMP_PATTERNS, slot_stamp
from .snapshots import clean_partials, latest_snapshot, prune, publish
from .transport import JobError, Throttle, bytes_per_sec, kib_per_sec, rsync_ssh, run, ssh_argv

MYSQL_DUMP = [
    "mysqldump", "--defaults-extra-file=/dev/stdin", "--single-transaction", "--no-tablespaces",
    "--routines", "--triggers", "--events", "--default-character-set=utf8mb4",
]
MYSQL_CHECK = ["mysql", "--defaults-extra-file=/dev/stdin", "-N", "-e", "SELECT 1"]
DUMP_FILE = "dump.sql.gz"
DUMP_MARKER = b"Dump completed"
RCLONE_NET = ["--retries", "2", "--low-level-retries", "2", "--contimeout", "15s"]


def mysql_defaults_file(cfg):
    def quote(value):
        return '"' + str(value).replace("\\", "\\\\").replace('"', '\\"') + '"'

    lines = [
        "[client]",
        f"host={quote(cfg.get('host', 'localhost'))}",
        f"user={quote(cfg['user'])}",
        f"password={quote(secret(cfg['password_env']))}",
    ]
    if cfg.get("port"):
        lines.append(f"port={int(cfg['port'])}")
    return ("\n".join(lines) + "\n").encode()


def rclone_env(s3):
    env = dict(os.environ)
    env["RCLONE_S3_PROVIDER"] = s3.get("provider", "Other")
    env["RCLONE_S3_ENDPOINT"] = s3["endpoint"]
    env["RCLONE_S3_ACCESS_KEY_ID"] = secret(s3["access_key_env"])
    env["RCLONE_S3_SECRET_ACCESS_KEY"] = secret(s3["secret_key_env"])
    if s3.get("region"):
        env["RCLONE_S3_REGION"] = s3["region"]
    return env


def source_remote(s3):
    prefix = (s3.get("prefix") or "").strip("/")
    return f":s3:{s3['bucket']}" + (f"/{prefix}" if prefix else "")


def target_remote(ctx, *parts):
    target = ctx.settings.s3_target
    prefix = (target.get("prefix") or "").strip("/")
    path = "/".join(p for p in [prefix, *parts] if p)
    return f":s3:{target['bucket']}" + (f"/{path}" if path else "")


def _bw_rsync(ctx):
    kib = kib_per_sec(ctx.settings.bandwidth_limit_mbit)
    return [f"--bwlimit={kib}"] if kib else []


def _bw_rclone(ctx):
    kib = kib_per_sec(ctx.settings.bandwidth_limit_mbit)
    return ["--bwlimit", f"{kib}k"] if kib else []


def _rclone_sync_opts(ctx):
    return [*RCLONE_NET, *_bw_rclone(ctx), "--transfers", "4", "--max-delete", str(ctx.settings.max_delete)]


def _prepare(ctx, task, target, slot):
    root = ctx.settings.local_root / task.name
    freq_dir = root / target.freq
    freq_dir.mkdir(parents=True, exist_ok=True)
    clean_partials(freq_dir)
    stamp = slot_stamp(target.freq, slot)
    return root, freq_dir / stamp, freq_dir / f".{stamp}.partial", stamp


def _local_files(ctx, task, target, slot):
    client = ctx.clients[task.client]
    root, final, partial, stamp = _prepare(ctx, task, target, slot)
    previous = latest_snapshot(root, exclude=final)

    cmd = ["rsync", "-a", "--numeric-ids", *_bw_rsync(ctx)]
    for pattern in task.exclude:
        cmd += ["--exclude", pattern]
    if previous:
        cmd.append(f"--link-dest={previous.path}")
    cmd += ["-e", rsync_ssh(client), f"{client['user']}@{client['host']}:{task.path.rstrip('/')}/", f"{partial}/"]
    run(cmd, ok_codes=(0, 24))

    publish(partial, final, kind="files", source=task.path, base=previous.stamp if previous else None)
    prune(root, target.freq, target.keep)
    return f"{target.freq}/{stamp}"


def _local_mysql(ctx, task, target, slot):
    client = ctx.clients[task.client]
    root, final, partial, stamp = _prepare(ctx, task, target, slot)
    partial.mkdir()

    remote = shlex.join([*MYSQL_DUMP, task.mysql["database"]])
    creds = mysql_defaults_file(task.mysql)
    throttle = Throttle(bytes_per_sec(ctx.settings.bandwidth_limit_mbit))
    tail = b""
    with tempfile.TemporaryFile() as errors:
        proc = subprocess.Popen(ssh_argv(client, remote), stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=errors)
        try:
            proc.stdin.write(creds)
        finally:
            proc.stdin.close()
        with proc.stdout, gzip.open(partial / DUMP_FILE, "wb", compresslevel=6) as out:
            for chunk in iter(lambda: proc.stdout.read(65536), b""):
                out.write(chunk)
                throttle.consume(len(chunk))
                tail = (tail + chunk)[-512:]
        code = proc.wait()
        if code != 0:
            errors.seek(0)
            message = errors.read().decode(errors="replace").strip()[-800:]
            raise JobError(f"mysqldump завершился с кодом {code}: {message}")
    if DUMP_MARKER not in tail:
        raise JobError("дамп неполный: нет маркера 'Dump completed' в конце")

    publish(partial, final, kind="mysql", database=task.mysql["database"])
    prune(root, target.freq, target.keep)
    return f"{target.freq}/{stamp}"


def _mirror_pull(ctx, task, target, slot):
    s3 = ctx.clients[task.client]
    dest = ctx.settings.local_root / task.name / "mirror"
    dest.mkdir(parents=True, exist_ok=True)
    run(["rclone", "sync", source_remote(s3), str(dest), *_rclone_sync_opts(ctx)], env=rclone_env(s3))
    return "локальное зеркало обновлено"


def _upload(ctx, local_file, remote):
    run(["rclone", "copyto", str(local_file), remote, *RCLONE_NET, *_bw_rclone(ctx)],
        env=rclone_env(ctx.settings.s3_target))


def _prune_remote(ctx, task_name, freq, keep):
    folder = target_remote(ctx, task_name, freq)
    env = rclone_env(ctx.settings.s3_target)
    listing = run(["rclone", "lsjson", folder, "--files-only", *RCLONE_NET], env=env, ok_codes=(0, 3))
    items = json.loads(listing.stdout or b"[]")
    pattern = re.compile(rf"{STAMP_PATTERNS[freq]}\.(tar\.gz|sql\.gz)")
    names = sorted(item["Name"] for item in items if pattern.fullmatch(item["Name"]))
    for name in names[:-keep]:
        run(["rclone", "deletefile", f"{folder}/{name}", *RCLONE_NET], env=env)


def _upload_files(ctx, task, target, slot):
    snapshot = latest_snapshot(ctx.settings.local_root / task.name)
    if snapshot is None:
        raise JobError("нет локальных снимков для загрузки")
    stamp = slot_stamp(target.freq, slot)
    ctx.settings.tmp_dir.mkdir(parents=True, exist_ok=True)
    for stale in ctx.settings.tmp_dir.glob(f"{task.name}-*.tar.gz"):
        stale.unlink()
    archive = ctx.settings.tmp_dir / f"{task.name}-{stamp}.tar.gz"
    try:
        run(["tar", "-czf", str(archive), "-C", str(snapshot.path), "."])
        _upload(ctx, archive, target_remote(ctx, task.name, target.freq, f"{stamp}.tar.gz"))
    finally:
        archive.unlink(missing_ok=True)
    _prune_remote(ctx, task.name, target.freq, target.keep)
    return f"{stamp}.tar.gz из снимка {snapshot.freq}/{snapshot.stamp}"


def _upload_mysql(ctx, task, target, slot):
    snapshot = latest_snapshot(ctx.settings.local_root / task.name)
    if snapshot is None:
        raise JobError("нет локальных снимков для загрузки")
    stamp = slot_stamp(target.freq, slot)
    _upload(ctx, snapshot.path / DUMP_FILE, target_remote(ctx, task.name, target.freq, f"{stamp}.sql.gz"))
    _prune_remote(ctx, task.name, target.freq, target.keep)
    return f"{stamp}.sql.gz из снимка {snapshot.freq}/{snapshot.stamp}"


def _mirror_push(ctx, task, target, slot):
    src = ctx.settings.local_root / task.name / "mirror"
    if not src.is_dir():
        raise JobError("нет локального зеркала, сначала выполните local-задачу")
    run(["rclone", "sync", str(src), target_remote(ctx, task.name, "mirror"), *_rclone_sync_opts(ctx)],
        env=rclone_env(ctx.settings.s3_target))
    return "зеркало загружено в S3"


HANDLERS = {
    ("local", "files"): _local_files,
    ("local", "mysql"): _local_mysql,
    ("local", "s3"): _mirror_pull,
    ("s3", "files"): _upload_files,
    ("s3", "mysql"): _upload_mysql,
    ("s3", "s3"): _mirror_push,
}


def execute(ctx, task, side, target, slot):
    return HANDLERS[(side, task.type)](ctx, task, target, slot)
