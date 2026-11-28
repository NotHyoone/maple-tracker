import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from collector import util


class SiteOnlyTest(unittest.TestCase):
    def test_cli_without_key_refreshes_guide_and_includes_saved_account(self):
        for account in (None, {"collected_at": "2026-11-29T12:00:00+09:00", "union": {"level": 9000}}):
            with self.subTest(account=account), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                for folder in ("collector", "web"):
                    shutil.copytree(util.ROOT / folder, root / folder,
                                    ignore=shutil.ignore_patterns("__pycache__"))
                (root / "config.toml").write_text('[site]\ntitle = "Test"\n', encoding="utf-8")
                env = {k: v for k, v in os.environ.items() if k not in ("NEXON_API_KEY", "PYTHONPATH")}
                if account is not None:
                    util.write_json(root / "data" / "characters" / "account.json", account)
                guide = root / "data" / "guide.json"
                util.write_json(guide, {"outdated": True})
                before = {p: p.read_bytes() for p in (root / "data").rglob("*") if p.is_file() and p != guide}
                result = subprocess.run([sys.executable, "-m", "collector.main", "--site-only"],
                                        cwd=root, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                payload = json.loads((root / "site" / "data" / "app.json").read_text(encoding="utf-8"))
                self.assertEqual(payload["account"], account or {})
                self.assertEqual(util.read_json(guide), {})
                self.assertEqual({p: p.read_bytes() for p in (root / "data").rglob("*") if p.is_file() and p != guide}, before)


if __name__ == "__main__":
    unittest.main()
