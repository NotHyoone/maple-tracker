import io
import tempfile
import unittest
import urllib.error
from datetime import datetime
from pathlib import Path
from unittest import mock

from collector import nexon
from collector import util


def http_error(code, body):
    return urllib.error.HTTPError("https://x", code, "err", {}, io.BytesIO(body.encode()))


class QuotaTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        data = mock.patch.object(util, "DATA", Path(tmp.name))
        data.start()
        self.addCleanup(data.stop)
        self.sleep = mock.patch.object(nexon.time, "sleep", lambda s: None)
        self.sleep.start()

    def tearDown(self):
        self.sleep.stop()

    def test_quota_error_stops_quickly(self):
        calls = []

        def urlopen(req, timeout):
            calls.append(req.full_url)
            raise http_error(429, '{"error":{"name":"OPENAPI00007","message":"Please try again later"}}')
        c = nexon.Client(api_key="k")
        with mock.patch.object(nexon.urllib.request, "urlopen", urlopen):
            with self.assertRaises(nexon.NexonQuotaError):
                c.get("notice-event")
            self.assertEqual(len(calls), 2)  # 한 번만 다시 시도
            self.assertTrue(c.quota_exceeded)
            with self.assertRaises(nexon.NexonQuotaError):
                c.get("character/list")
            self.assertEqual(len(calls), 2)  # 한도 초과 후에는 호출 자체를 안 함

    def test_other_errors_are_not_quota(self):
        def urlopen(req, timeout):
            raise http_error(400, '{"error":{"name":"OPENAPI00003","message":"Please input valid id"}}')
        c = nexon.Client(api_key="k")
        with mock.patch.object(nexon.urllib.request, "urlopen", urlopen):
            with self.assertRaises(nexon.NexonError) as cm:
                c.get("character/basic", ocid="x")
            self.assertNotIsInstance(cm.exception, nexon.NexonQuotaError)
            self.assertFalse(c.quota_exceeded)


class UsageTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.usage_file = Path(tmp.name) / "api_usage.json"
        clock = mock.patch.object(util, "now_kst", return_value=datetime(2026, 11, 29, 12, tzinfo=util.KST))
        self.clock = clock.start()
        self.addCleanup(clock.stop)

    def client(self, **kwargs):
        return nexon.Client(api_key="k", usage_file=self.usage_file, **kwargs)

    def test_same_date_loads_usage(self):
        util.write_json(self.usage_file, {"date": "2026-11-29", "calls": 210})
        self.assertEqual(self.client().used_before, 210)

    def test_other_date_resets_usage(self):
        util.write_json(self.usage_file, {"date": "2026-11-28", "calls": 900})
        self.assertEqual(self.client().used_before, 0)

    def test_remaining_includes_previous_and_current_calls(self):
        util.write_json(self.usage_file, {"date": "2026-11-29", "calls": 210})
        client = self.client(daily_budget=900)
        client.calls = 40
        self.assertEqual(client.used_today(), 250)
        self.assertEqual(client.remaining(), 650)
        client.calls = 700
        self.assertEqual(client.remaining(), -10)
        self.assertEqual(self.client().remaining(), 10**9)

    def test_save_usage(self):
        util.write_json(self.usage_file, {"date": "2026-11-29", "calls": 210})
        client = self.client()
        client.calls = 40
        client.save_usage()
        self.assertEqual(util.read_json(self.usage_file), {"date": "2026-11-29", "calls": 250})

    def test_save_usage_after_midnight(self):
        util.write_json(self.usage_file, {"date": "2026-11-29", "calls": 210})
        client = self.client()
        client.calls = 40
        self.clock.return_value = datetime(2026, 11, 30, 0, 1, tzinfo=util.KST)
        client.save_usage()
        self.assertEqual(util.read_json(self.usage_file), {"date": "2026-11-30", "calls": 40})

    def test_quota_exceeded_saves_at_least_budget(self):
        for calls, budget, expected in ((2, 900, 900), (950, 900, 950), (2, None, 2)):
            with self.subTest(calls=calls, budget=budget):
                self.usage_file.unlink(missing_ok=True)
                client = self.client(daily_budget=budget)
                client.calls = calls
                client.quota_exceeded = True
                client.save_usage()
                self.assertEqual(util.read_json(self.usage_file)["calls"], expected)
                if budget is not None:
                    self.assertLessEqual(self.client(daily_budget=budget).remaining(), 0)

    def test_missing_file_starts_at_zero(self):
        self.assertEqual(self.client().used_before, 0)

    def test_corrupt_file_starts_at_zero(self):
        for content in ('{', '[]', '{"date":"2026-11-29","calls":"bad"}',
                        '{"date":"2026-11-29","calls":-1}'):
            with self.subTest(content=content):
                self.usage_file.write_text(content, encoding="utf-8")
                self.assertEqual(self.client().used_before, 0)

    def test_default_usage_file(self):
        with mock.patch.object(util, "DATA", self.usage_file.parent):
            self.assertEqual(nexon.Client(api_key="k").usage_file, self.usage_file)


class MainFallbackTest(unittest.TestCase):
    def setUp(self):
        from collector import main as m

        self.m = m
        self.cfg = {"api": {"daily_budget": 900, "reserve": 150}}
        self.saved = ([{"title": "saved"}], [], [{"basic": {"character_name": "saved"}}], [], {})
        for patch in (mock.patch.object(m, "load_config", return_value=self.cfg),
                      mock.patch.object(m, "load_saved", return_value=self.saved),
                      mock.patch.object(m.growth, "build_guide", return_value={}),
                      mock.patch.object(m, "read_json", return_value={})):
            patch.start()
            self.addCleanup(patch.stop)

    def test_quota_falls_back_to_saved_data_and_builds_site(self):
        from collector import main as m

        class QuotaClient:
            calls = 0
            quota_exceeded = True

            def __init__(self, *a, **k):
                pass

            def get(self, *a, **k):
                raise nexon.NexonQuotaError("limit")

            def save_usage(self):
                pass

            def used_today(self):
                return self.calls

        built = {}
        with mock.patch.object(m, "Client", QuotaClient), \
             mock.patch.object(m.site, "build", lambda *a: built.setdefault("args", a)), \
             mock.patch.object(m.notify, "notify", lambda *a, **k: 0), \
             mock.patch.object(m, "write_json", lambda *a: None), \
             mock.patch.object(m.history, "collect", side_effect=AssertionError("한도 초과면 기록 수집 안 함")):
            self.assertEqual(m.main([]), 0)
        events, chars = built["args"][1], built["args"][3]
        self.assertTrue(events, "저장된 이벤트로 페이지를 만들어야 함")
        self.assertTrue(chars, "저장된 캐릭터로 페이지를 만들어야 함")

    def test_usage_saved_and_stage_counts_logged(self):
        m = self.m
        client = mock.Mock(calls=0, quota_exceeded=False)
        client.used_today.side_effect = lambda: 210 + client.calls

        def events_collect(c):
            c.calls += 2
            raise nexon.NexonError("events failed")

        def characters_collect(c, *args, **kwargs):
            c.calls += 5
            return {"characters": [], "roster": [], "account": {}}

        def history_collect(c, *args, **kwargs):
            c.calls += 9
            raise RuntimeError("history failed")

        with mock.patch.object(m, "Client", return_value=client) as factory, \
             mock.patch.object(m.events, "collect", side_effect=events_collect), \
             mock.patch.object(m.characters, "collect", side_effect=characters_collect), \
             mock.patch.object(m.history, "collect", side_effect=history_collect) as hist, \
             mock.patch.object(m.site, "build"), \
             mock.patch.object(m.notify, "notify"), \
             mock.patch.object(m, "write_json"), \
             mock.patch("builtins.print") as log:
            self.assertEqual(m.main([]), 0)
        factory.assert_called_once_with(daily_budget=900)
        hist.assert_called_once_with(client, {}, reserve=150, full=False)
        client.save_usage.assert_called_once_with()
        log.assert_any_call("[main] API 호출 16회 (이벤트 2 · 캐릭터 5 · 기록 9), 오늘 누적 226 / 예산 900")

    def test_usage_saved_when_unexpected_error_escapes(self):
        m = self.m
        client = mock.Mock(calls=0, quota_exceeded=False)
        client.used_today.return_value = 0
        with mock.patch.object(m, "Client", return_value=client), \
             mock.patch.object(m.events, "collect", side_effect=RuntimeError("unexpected")), \
             mock.patch.object(m.characters, "collect") as chars, \
             mock.patch("builtins.print"):
            with self.assertRaisesRegex(RuntimeError, "unexpected"):
                m.main([])
        client.save_usage.assert_called_once_with()
        chars.assert_not_called()

    def test_site_only_does_not_create_client(self):
        m = self.m
        with mock.patch.object(m, "Client") as factory, \
             mock.patch.object(m.site, "build"), \
             mock.patch.object(m, "write_json"):
            self.assertEqual(m.main(["--site-only"]), 0)
        factory.assert_not_called()

    def test_full_flag_is_passed_to_character_collection(self):
        m = self.m
        for argv, full in (([], False), (["--full"], True)):
            with self.subTest(argv=argv), \
                 mock.patch.object(m, "Client") as factory, \
                 mock.patch.object(m.events, "collect", return_value={"events": [], "updates": []}), \
                 mock.patch.object(m.characters, "collect", return_value={"characters": [], "roster": [], "account": {}}) as chars, \
                 mock.patch.object(m.site, "build"), \
                 mock.patch.object(m.notify, "notify"), \
                 mock.patch.object(m, "write_json"), \
                 mock.patch("builtins.print"):
                self.assertEqual(m.main(argv), 0)
                chars.assert_called_once_with(factory.return_value, {}, True, full=full, reserve=150)


if __name__ == "__main__":
    unittest.main()
