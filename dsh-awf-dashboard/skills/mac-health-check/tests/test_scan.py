import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

SKILL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_DIR / "scripts"))

import scan  # noqa: E402


class ScanTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self._make_tree()

    def tearDown(self):
        self.tmp.cleanup()

    def _make_tree(self):
        home = self.home
        # green dev cache
        brew = home / "Library/Caches/Homebrew"
        brew.mkdir(parents=True)
        (brew / "a.bin").write_bytes(b"a" * 10)
        # browser + unknown app cache (yellow)
        safari = home / "Library/Caches/com.apple.Safari"
        safari.mkdir(parents=True)
        (safari / "Cache.db").write_bytes(b"s" * 20)
        unknown = home / "Library/Caches/com.example.app"
        unknown.mkdir(parents=True)
        (unknown / "cache.bin").write_bytes(b"u" * 30)
        # logs: one old, one recent
        logs = home / "Library/Logs"
        logs.mkdir(parents=True)
        old = logs / "old.log"
        old.write_bytes(b"o" * 40)
        os.utime(old, (time.time() - 40 * 86400,) * 2)
        (logs / "new.log").write_bytes(b"n" * 50)
        # trash
        trash = home / ".Trash"
        trash.mkdir(parents=True)
        (trash / "trash.bin").write_bytes(b"t" * 60)
        # red-ish app data; must never appear as a cache candidate
        app_support = home / "Library/Application Support/secret"
        app_support.mkdir(parents=True)
        (app_support / "secret.bin").write_bytes(b"x" * 70)

    def _snapshot(self):
        result = {}
        for p in self.home.rglob("*"):
            try:
                st = p.lstat()
            except OSError:
                continue
            result[str(p)] = (st.st_size, st.st_mtime_ns)
        return result

    def test_classification_and_old_logs(self):
        items, truncated = scan.collect_caches(
            self.home, time.monotonic() + 10, []
        )
        self.assertFalse(truncated)
        by_name = {Path(i.path).name: i for i in items}
        self.assertEqual(by_name["Homebrew"].category, "green")
        self.assertEqual(by_name["com.apple.Safari"].category, "yellow")
        self.assertEqual(by_name["com.example.app"].category, "yellow")
        self.assertEqual(by_name[".Trash"].category, "yellow")

        logs = next(i for i in items if i.label == "30 天前的日志")
        self.assertEqual(logs.old_log_files, 1)
        self.assertEqual(logs.old_log_bytes, 40)

    def test_symlink_is_not_followed(self):
        outside = self.home / "outside"
        outside.mkdir()
        secret = outside / "secret.bin"
        secret.write_bytes(b"z" * 100000)
        (self.home / "Library/Caches/Homebrew/escape").symlink_to(secret)

        info = scan.measure(
            self.home / "Library/Caches/Homebrew",
            time.monotonic() + 5,
        )
        self.assertEqual(info.size, 10)
        self.assertFalse(info.truncated)

    def test_deadline_marks_truncated(self):
        info = scan.measure(
            self.home / "Library/Caches/Homebrew",
            time.monotonic() - 1,
        )
        self.assertTrue(info.truncated)

    def test_collect_is_read_only_and_skips_red_paths(self):
        before = self._snapshot()
        with mock.patch.object(scan, "memory_info", return_value={
            "total": 16 * 1024 ** 3,
            "free_percent": 50,
            "swap": {"total": 0, "used": 0, "free": 0, "used_percent": None},
        }), mock.patch.object(scan, "top_memory_processes", return_value=[]):
            data = scan.collect(home=self.home, budget=5, top=3)
        after = self._snapshot()

        self.assertEqual(before, after, "scan must not modify files")
        paths = [c["path"] for c in data["caches"]]
        self.assertFalse(any("Application Support" in p for p in paths))
        self.assertFalse(any("Containers" in p for p in paths))
        self.assertTrue(any(p.endswith("Homebrew") for p in paths))


if __name__ == "__main__":
    unittest.main()
