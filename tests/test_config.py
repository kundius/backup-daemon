import tempfile
import textwrap
import unittest
from pathlib import Path

from backup.config import ConfigError, load_context

SETTINGS = """
local_root: {root}/hdd
keep_defaults:
  daily: 7
  weekly: 4
  monthly: 12
s3_target:
  endpoint: https://s3.example.com
  bucket: my-backups
  access_key_env: TARGET_KEY
  secret_key_env: TARGET_SECRET
"""

CLIENTS = """
clients:
  site1:
    type: ssh
    host: site1.example.com
    user: u1
    ssh_key: ~/.ssh/key
  cloud:
    type: s3
    endpoint: https://s3.legacy.example.com
    bucket: legacy
    access_key_env: LEGACY_KEY
    secret_key_env: LEGACY_SECRET
"""

TASKS = """
tasks:
  - name: site1-files
    type: files
    client: site1
    path: /home/u1/site1
    local:
      daily: {at: "03:30"}
    s3:
      weekly: {at: "sun 06:00", keep: 2}
  - name: legacy
    type: s3
    client: cloud
    local:
      weekly: {at: "sat 01:00"}
    s3:
      weekly: {at: "sat 03:00"}
"""


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.root = self.dir

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, settings=SETTINGS, clients=CLIENTS, tasks=TASKS):
        (self.dir / "settings.yaml").write_text(textwrap.dedent(settings.format(root=self.root)))
        (self.dir / "clients.yaml").write_text(textwrap.dedent(clients))
        (self.dir / "tasks.yaml").write_text(textwrap.dedent(tasks))

    def test_valid_config(self):
        self.write()
        ctx = load_context(self.dir)
        self.assertEqual([t.name for t in ctx.tasks], ["site1-files", "legacy"])
        files = ctx.tasks[0]
        self.assertEqual(files.local[0].keep, 7)
        self.assertEqual(files.s3[0].keep, 2)
        self.assertIsNone(ctx.tasks[1].local[0].keep)

    def test_mirror_rejects_keep(self):
        self.write(tasks=TASKS.replace('weekly: {at: "sat 01:00"}', 'weekly: {at: "sat 01:00", keep: 3}'))
        with self.assertRaises(ConfigError):
            load_context(self.dir)

    def test_s3_without_local_is_error(self):
        self.write(tasks=textwrap.dedent("""
        tasks:
          - name: legacy
            type: s3
            client: cloud
            s3:
              weekly: {at: "sat 03:00"}
        """))
        with self.assertRaises(ConfigError):
            load_context(self.dir)

    def test_wrong_client_type(self):
        self.write(tasks=TASKS.replace("client: site1", "client: cloud"))
        with self.assertRaises(ConfigError):
            load_context(self.dir)

    def test_unquoted_time_is_error(self):
        self.write(tasks=TASKS.replace('{at: "03:30"}', "{at: 12:30}"))
        with self.assertRaises(ConfigError):
            load_context(self.dir)

    def test_unknown_field_is_error(self):
        self.write(tasks=TASKS.replace("path: /home/u1/site1", "path: /home/u1/site1\n    pth: x"))
        with self.assertRaises(ConfigError):
            load_context(self.dir)


if __name__ == "__main__":
    unittest.main()
