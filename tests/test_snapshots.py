import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from backup.snapshots import clean_partials, latest_snapshot, list_snapshots, prune, publish


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "task"

    def tearDown(self):
        self.tmp.cleanup()

    def make(self, freq, stamp, created):
        freq_dir = self.root / freq
        freq_dir.mkdir(parents=True, exist_ok=True)
        partial = freq_dir / f".{stamp}.partial"
        partial.mkdir()
        (partial / "data.txt").write_text(stamp)
        final = freq_dir / stamp
        publish(partial, final, kind="files", created_at=created.isoformat(timespec="seconds"))
        return final

    def test_latest_excludes_given_snapshot(self):
        self.make("daily", "2026-11-10", datetime(2026, 11, 10, 3, 30))
        newest = self.make("daily", "2026-11-11", datetime(2026, 11, 11, 3, 30))
        self.assertEqual(latest_snapshot(self.root).path, newest)
        self.assertNotEqual(latest_snapshot(self.root, exclude=newest).path, newest)

    def test_partial_is_not_listed(self):
        self.make("daily", "2026-11-10", datetime(2026, 11, 10, 3, 30))
        (self.root / "daily" / ".2026-11-11.partial").mkdir()
        self.assertEqual([s.stamp for s in list_snapshots(self.root)], ["2026-11-10"])

    def test_prune_keeps_newest(self):
        for day in (10, 11, 12):
            self.make("daily", f"2026-11-{day}", datetime(2026, 11, day, 3, 30))
        prune(self.root, "daily", keep=2)
        self.assertEqual(sorted(s.stamp for s in list_snapshots(self.root, "daily")),
                         ["2026-11-11", "2026-11-12"])

    def test_prune_is_per_frequency(self):
        self.make("daily", "2026-11-12", datetime(2026, 11, 12, 3, 30))
        self.make("weekly", "2026-W45", datetime(2026, 11, 8, 4, 0))
        prune(self.root, "daily", keep=1)
        self.assertEqual(len(list_snapshots(self.root, "weekly")), 1)

    def test_clean_partials(self):
        freq_dir = self.root / "daily"
        freq_dir.mkdir(parents=True)
        (freq_dir / ".2026-11-12.partial").mkdir()
        clean_partials(freq_dir)
        self.assertEqual(list(freq_dir.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
