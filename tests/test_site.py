import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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


class BossDefaultsTest(unittest.TestCase):
    def build(self, chars, defaults):
        from collector import site
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "web").mkdir()
            (root / "web" / "index.html").write_text("", encoding="utf-8")
            with mock.patch.object(site, "WEB", root / "web"), mock.patch.object(site, "SITE", root / "site"), \
                    mock.patch.object(site, "DATA", root / "data"), mock.patch.object(site, "history_all", return_value={}):
                site.build("t", [], [], chars, [], {}, None, None, defaults)
            return json.loads((root / "site" / "data" / "app.json").read_text(encoding="utf-8"))["characters"]

    def test_defaults_are_added_per_character_as_numbers_and_inputs_are_untouched(self):
        a = {"basic": {"character_name": "가"}}
        b = {"basic": {"character_name": "나"}}
        c = {"stat": {}}
        defaults = {"가": {"item": 1, "ability": 2, "hyper_stat": 2}}
        chars = self.build([a, b, c], defaults)
        self.assertEqual(chars[0], {**a, "boss_presets": {"item": 1, "ability": 2, "hyper_stat": 2}})
        self.assertNotIn("boss_presets", chars[1])  # 설정이 없는 캐릭터는 키를 넣지 않음
        self.assertNotIn("boss_presets", chars[2])  # 이름이 없는 데이터도 깨지지 않음
        self.assertNotIn("boss_presets", a)  # 원본 사본을 바꾸지 않음
        for none in (None, {}):
            self.assertEqual(self.build([a], none), [a])


if __name__ == "__main__":
    unittest.main()
