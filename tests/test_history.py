import unittest
from datetime import datetime, timedelta
from unittest import mock

from collector import util

from collector.history import _records, aggregate, flag, sf_key, pot_key
from collector.nexon import NexonError, NexonQuotaError


def sf(before, result, catch="스타캐치 성공", guard="파괴 방지 미적용", event=None, chance=False, superior=False):
    return {"before_starforce_count": before, "item_upgrade_result": result, "starcatch_result": catch,
            "destroy_defence": guard, "starforce_event_list": event or [], "chance_time": chance,
            "superior_item_flag": superior, "target_item": "비밀 아이템", "character_name": "x"}


class HistoryTest(unittest.TestCase):
    def test_records_rejects_malformed_responses(self):
        for response in ({}, {"next_cursor": None}, {"starforce_history": None},
                         None, "invalid", []):
            with self.subTest(response=response):
                with self.assertRaises(NexonError):
                    _records(response, "starforce")

    def test_records_accepts_empty_lists(self):
        for key in ("starforce_history", "history", "other_history"):
            with self.subTest(key=key):
                self.assertEqual(_records({key: [], "next_cursor": None}, "starforce"), [])

    def test_flag(self):
        for v in (True, 1, "1", "적용", "파괴 방지 적용", "이벤트 적용중"):
            self.assertTrue(flag(v), v)
        for v in (False, 0, "0", "", None, "미적용", "파괴 방지 미적용", "해당 없음",
                  "슈페리얼 장비 미해당", "찬스타임 미적용", "이벤트 적용되지 않음", "파괴 방지 이벤트맵 미적용",
                  "프로텍트 실드 미적용/소멸되지 않음"):
            self.assertFalse(flag(v), v)

    def test_starforce_keys_and_outcomes(self):
        agg = aggregate({"starforce": [
            sf(17, "성공"), sf(17, "실패(유지)"), sf(17, "파괴"),
            sf(17, "실패(유지)", catch="해당 없음"),
            sf(16, "실패(하락)", guard="파괴 방지 적용"),
            sf(15, "성공", event=[{"success_rate": "100"}]),
            sf(10, "성공", chance=True),
            sf(12, "성공", superior=True),
        ]})["starforce"]
        self.assertEqual(agg["17|success|noguard|none"], {"success": 1, "keep": 1, "down": 0, "destroy": 1})
        self.assertEqual(agg["17|none|noguard|none"]["keep"], 1)
        self.assertEqual(agg["16|success|guard|none"]["down"], 1)
        self.assertIn("15|success|noguard|event", agg)
        self.assertIn("10|success|noguard|chance", agg)
        self.assertIn("12|success|noguard|superior", agg)

    def test_real_response_values(self):
        # 2026-11 실제 응답에서 확인한 값 형식
        rec = {"before_starforce_count": 17, "item_upgrade_result": "성공", "starcatch_result": None,
               "superior_item_flag": "슈페리얼 장비 미해당", "destroy_defence": "파괴 방지 미적용",
               "chance_time": "찬스타임 미적용", "event_field_flag": "파괴 방지 이벤트맵 미적용",
               "upgrade_item": "", "starforce_event_list": None}
        self.assertEqual(sf_key(rec), "17|none|noguard|none")
        self.assertEqual(sf_key({**rec, "upgrade_item": "카르마 스타포스 17성 강화권"}), "17|none|noguard|item")
        k, _ = pot_key({"cube_type": "카르마 블랙 큐브", "miracle_time_flag": "이벤트 적용되지 않음",
                        "before_potential_option": [{"grade": "유니크"}]}, "cube")
        self.assertEqual(k, "main|카르마 블랙 큐브|unique|normal")
        k, _ = pot_key({"cube_type": "카르마 블랙 큐브", "miracle_time_flag": "이벤트 적용중",
                        "before_potential_option": [{"grade": "유니크"}]}, "cube")
        self.assertTrue(k.endswith("|miracle"))

    def test_potential(self):
        rec = lambda **kw: {"item_upgrade_result": "실패", "item_level": 200, **kw}
        agg = aggregate({
            "cube": [rec(cube_type="블랙 큐브", before_potential_option=[{"value": "INT +9%", "grade": "유니크"}], item_upgrade_result="성공"),
                     rec(cube_type="화이트 에디셔널 큐브", before_additional_potential_option=[{"value": "x", "grade": "에픽"}])],
            "potential": [rec(potential_type="잠재능력 재설정", before_potential_option=[{"grade": "유니크"}]),
                          rec(potential_type="잠재능력 재설정", before_potential_option=[{"grade": "유니크"}],
                              item_upgrade_result="성공", upgrade_guarantee=True),
                          rec(potential_type="잠재능력 재설정", before_potential_option=[{"grade": "유니크"}], miracle_time_flag="미라클 타임 적용")],
        })["potential"]
        self.assertEqual(agg["main|블랙 큐브|unique|normal"]["up"], 1)
        self.assertEqual(agg["additional|화이트 에디셔널 큐브|epic|normal"]["n"], 1)
        p = agg["main|잠재능력 재설정|unique|normal"]
        self.assertEqual((p["n"], p["up"], p["guaranteed"], p["levels"]), (2, 0, 1, {"200": 2}))
        self.assertEqual(agg["main|잠재능력 재설정|unique|miracle"]["n"], 1)

    def test_no_raw_fields_saved(self):
        agg = aggregate({"starforce": [sf(17, "성공")]})
        text = repr(agg)
        self.assertNotIn("비밀 아이템", text)
        self.assertNotIn("character_name", text)

    def test_unknown_records_skipped(self):
        self.assertIsNone(sf_key({"item_upgrade_result": "성공"}))
        self.assertIsNone(pot_key({"cube_type": "블랙 큐브"}, "cube"))


if __name__ == "__main__":
    unittest.main()


class CollectFlowTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        from collector import history
        self.h = history
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (history.HIST_DIR, history.STATE)
        history.HIST_DIR = Path(self.tmp.name)
        history.STATE = history.HIST_DIR / "state.json"

    def tearDown(self):
        self.h.HIST_DIR, self.h.STATE = self.saved
        self.tmp.cleanup()

    def test_paging_backfill_and_state(self):
        from collector.nexon import NexonError
        calls = []

        class Fake:
            def remaining(self):
                return 10**9

            def get(self, path, **p):
                calls.append((path, p))
                if "cursor" in p:
                    return {"starforce_history": [sf(20, "성공")], "next_cursor": None}
                if path == "history/starforce" and p["date"].endswith("-01"):
                    raise NexonError("HTTP 400")
                if path == "history/starforce":
                    return {"starforce_history": [sf(20, "파괴")], "next_cursor": "abc"}
                return {"cube_history": [], "potential_history": [], "next_cursor": None}

        state = self.h.collect(Fake(), {"backfill_days_per_run": 5})
        self.assertIn("oldest", state)
        months = list(self.h.HIST_DIR.glob("20*.json"))
        self.assertTrue(months)
        data = self.h.load_all()
        some_day = next(iter(data.values()))
        self.assertEqual(some_day["starforce"]["20|success|noguard|none"], {"success": 1, "keep": 0, "down": 0, "destroy": 1})
        # 커서 페이지 요청이 있었고, 날짜 요청은 count=1000
        self.assertTrue(any("cursor" in p for _, p in calls))
        self.assertTrue(all(p.get("count") == 1000 for _, p in calls if "date" in p))
        # 두 번째 실행은 oldest 이전부터 이어서 채움
        first_oldest = state["oldest"]
        state2 = self.h.collect(Fake(), {"backfill_days_per_run": 5})
        self.assertLess(state2["oldest"], first_oldest)

    def test_disabled(self):
        self.assertEqual(self.h.collect(object(), {"enabled": False}), {})


class BudgetClient:
    def __init__(self, budget):
        self.budget = budget
        self.calls = 0
        self.dates = []

    def get(self, path, **params):
        self.calls += 1
        self.dates.append(params["date"])
        return {"history": [], "next_cursor": None}

    def remaining(self):
        return self.budget - self.calls


class BudgetCollectTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        from collector import history

        self.h = history
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.today = datetime(2026, 11, 29, 12, tzinfo=util.KST)
        for patch in (mock.patch.object(history, "HIST_DIR", Path(tmp.name)),
                      mock.patch.object(history, "STATE", Path(tmp.name) / "state.json"),
                      mock.patch.object(history, "now_kst", return_value=self.today),
                      mock.patch.object(history, "print_vocab")):
            patch.start()
            self.addCleanup(patch.stop)

    def test_sufficient_budget_fills_to_per_run_limit(self):
        client = BudgetClient(900)
        state = self.h.collect(client, {"backfill_days_per_run": 5}, reserve=150)
        self.assertEqual(client.calls, (3 + 5) * 3)
        self.assertEqual(len(set(client.dates)), 8)
        self.assertEqual(state["oldest"], "2026-11-21")

    def test_recent_days_ignore_budget_and_backfill_stops_at_threshold(self):
        for budget in (0, 10, 165):  # 최근 9회 이후 reserve + 6인 경계에서도 중단
            with self.subTest(budget=budget):
                self.h.STATE.unlink(missing_ok=True)
                client = BudgetClient(budget)
                with mock.patch("builtins.print") as log:
                    state = self.h.collect(client, {"backfill_days_per_run": 5}, reserve=150)
                self.assertEqual(client.calls, 9)
                self.assertEqual(set(client.dates), {"2026-11-28", "2026-11-27", "2026-11-26"})
                self.assertEqual(state["oldest"], "2026-11-26")
                log.assert_any_call(f"[history] 하루 예산 소진으로 과거 기록 채우기 중단 (남은 예산 {budget - 9})")

    def test_oldest_tracks_only_completed_days_and_resumes(self):
        # 최근 9회 + 과거 이틀 6회 후 reserve + 6만 남음
        client = BudgetClient(171)
        self.h.collect(client, {"backfill_days_per_run": 5}, reserve=150)
        state = util.read_json(self.h.STATE)
        self.assertEqual(client.calls, 15)
        self.assertEqual(state["oldest"], "2026-11-24")
        self.assertFalse(state["complete"])
        blocked = BudgetClient(156)  # 최근 날짜 생략 시 첫 backfill부터 reserve + 6 경계 적용
        self.h.collect(blocked, {"backfill_days_per_run": 5}, reserve=150)
        self.assertEqual(blocked.calls, 0)
        self.assertEqual(util.read_json(self.h.STATE)["oldest"], "2026-11-24")
        resumed = BudgetClient(900)
        self.h.collect(resumed, {"backfill_days_per_run": 1}, reserve=150)
        self.assertEqual(resumed.dates[-3:], ["2026-11-23"] * 3)
        self.assertEqual(util.read_json(self.h.STATE)["oldest"], "2026-11-23")

    def test_default_backfill_limit(self):
        client = BudgetClient(10**9)
        state = self.h.collect(client, {})
        self.assertEqual(client.calls, (3 + 300) * 3)
        self.assertEqual(state["oldest"], (self.today.date() - timedelta(days=303)).isoformat())

    def test_today_recent_refresh_skips_to_backfill(self):
        today = self.today.date().isoformat()
        util.write_json(self.h.STATE, {"recent_refreshed": today})
        client = BudgetClient(900)
        state = self.h.collect(client, {"backfill_days_per_run": 1})
        self.assertEqual(client.dates, ["2026-11-25"] * 3)
        self.assertEqual(state["recent_refreshed"], today)

    def test_old_recent_refresh_is_updated_after_success(self):
        util.write_json(self.h.STATE, {"recent_refreshed": "2026-11-28"})
        client = BudgetClient(0)  # 최근 날짜는 예산과 무관하게 조회
        get = client.get

        def response(path, **params):
            result = get(path, **params)
            if path == "history/starforce":
                result["history"] = [sf(17, "성공")]
            return result

        with mock.patch.object(client, "get", side_effect=response):
            state = self.h.collect(client, {"backfill_days_per_run": 0})
        self.assertEqual(client.dates, [day for day in
                         ("2026-11-28", "2026-11-27", "2026-11-26") for _ in range(3)])
        self.assertEqual(state["recent_refreshed"], self.today.date().isoformat())
        self.assertEqual(util.read_json(self.h.STATE)["recent_refreshed"], state["recent_refreshed"])
        month = util.read_json(self.h.HIST_DIR / "2026-11.json")
        expected = {"starforce": {"17|success|noguard|none": {
            "success": 1, "keep": 0, "down": 0, "destroy": 0}}, "potential": {}}
        for day in ("2026-11-28", "2026-11-27", "2026-11-26"):
            self.assertEqual(month[day], expected)

    def test_recent_failure_does_not_update_refresh_date(self):
        from collector.nexon import NexonError, NexonQuotaError

        for error in (NexonError, NexonQuotaError):
            for previous in (None, "2026-11-28"):
                with self.subTest(error=error, previous=previous):
                    util.write_json(self.h.STATE, {"recent_refreshed": previous} if previous else {})
                    client = BudgetClient(900)
                    get = client.get

                    def response(path, **params):
                        if params["date"] == "2026-11-27":
                            raise error("failed")
                        return get(path, **params)

                    with mock.patch.object(client, "get", side_effect=response) as mocked_get:
                        state = self.h.collect(client, {"backfill_days_per_run": 1})
                    mocked_get.assert_any_call("history/starforce", count=1000, date="2026-11-27")
                    self.assertEqual(state.get("recent_refreshed"), previous)
                    self.assertEqual(util.read_json(self.h.STATE).get("recent_refreshed"), previous)
                    if error is NexonError:
                        self.assertIn("2026-11-25", client.dates)

    def test_malformed_response_preserves_saved_day_and_refresh_date(self):
        previous = "2026-11-28"
        util.write_json(self.h.STATE, {"recent_refreshed": previous})
        saved_day = aggregate({"starforce": [sf(17, "성공")]})
        month_file = self.h.HIST_DIR / "2026-11.json"
        util.write_json(month_file, {"2026-11-27": saved_day})
        client = BudgetClient(900)
        get = client.get

        def response(path, **params):
            if params["date"] == "2026-11-27":
                return {"starforce_history": None, "next_cursor": None}
            return get(path, **params)

        with mock.patch.object(client, "get", side_effect=response) as mocked_get:
            state = self.h.collect(client, {"backfill_days_per_run": 0})
        mocked_get.assert_any_call("history/starforce", count=1000, date="2026-11-27")
        self.assertEqual(util.read_json(month_file)["2026-11-27"], saved_day)
        self.assertEqual(state["recent_refreshed"], previous)
        self.assertEqual(util.read_json(self.h.STATE)["recent_refreshed"], previous)
        self.assertIn("2026-11-26", client.dates)

    def test_full_recent_failure_clears_today_refresh_date(self):
        for error in (NexonError, NexonQuotaError):
            with self.subTest(error=error):
                util.write_json(self.h.STATE, {"recent_refreshed": self.today.date().isoformat()})
                client = BudgetClient(900)
                get = client.get

                def response(path, **params):
                    if params["date"] == "2026-11-27":
                        raise error("failed")
                    return get(path, **params)

                with mock.patch.object(client, "get", side_effect=response) as mocked_get:
                    state = self.h.collect(client, {"backfill_days_per_run": 0}, full=True)
                mocked_get.assert_any_call("history/starforce", count=1000, date="2026-11-27")
                self.assertNotIn("recent_refreshed", state)
                self.assertNotIn("recent_refreshed", util.read_json(self.h.STATE))
                retry = BudgetClient(900)
                self.h.collect(retry, {"backfill_days_per_run": 0})
                self.assertIn("2026-11-27", retry.dates)

    def test_full_refreshes_recent_days_even_today(self):
        today = self.today.date().isoformat()
        util.write_json(self.h.STATE, {"recent_refreshed": today})
        client = BudgetClient(900)
        state = self.h.collect(client, {"backfill_days_per_run": 0}, full=True)
        self.assertEqual(client.dates, [day for day in
                         ("2026-11-28", "2026-11-27", "2026-11-26") for _ in range(3)])
        self.assertEqual(state["recent_refreshed"], today)


class StartDayTest(unittest.TestCase):
    def test_two_year_window_boundary(self):
        from datetime import date
        from collector.history import start_day
        self.assertEqual(start_day(date(2026, 12, 3)), date(2024, 12, 4))  # 관찰: 12-04 성공, 12-03 HTTP 400
        self.assertEqual(start_day(date(2026, 12, 4)), date(2024, 12, 5))
        self.assertEqual(start_day(date(2026, 1, 1)), date(2024, 1, 2))

    def test_feb_29_uses_feb_28_two_years_ago(self):
        from datetime import date
        from collector.history import start_day
        self.assertEqual(start_day(date(2032, 2, 29)), date(2030, 3, 1))
        self.assertEqual(start_day(date(2032, 2, 28)), date(2030, 3, 1))
        self.assertEqual(start_day(date(2032, 3, 1)), date(2030, 3, 2))
        self.assertEqual(start_day(date(2033, 2, 28)), date(2031, 3, 1))  # 2년 전이 윤년이 아니어도 동일

    def test_first_day_wins_when_later(self):
        from datetime import date
        from collector import history
        self.assertEqual(history.start_day(date(2025, 6, 1)), history.FIRST_DAY)
        with mock.patch.object(history, "FIRST_DAY", date(2026, 11, 1)):
            self.assertEqual(history.start_day(date(2026, 11, 29)), date(2026, 11, 1))


class WindowCollectTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        from collector import history

        self.h = history
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = mock.Mock()
        for patch in (mock.patch.object(history, "HIST_DIR", Path(tmp.name)),
                      mock.patch.object(history, "STATE", Path(tmp.name) / "state.json"),
                      mock.patch.object(history, "now_kst", self.now),
                      mock.patch.object(history, "print_vocab")):
            patch.start()
            self.addCleanup(patch.stop)

    def run_collect(self, today, state, per_run=10):
        self.now.return_value = datetime(today.year, today.month, today.day, 12, tzinfo=util.KST)
        util.write_json(self.h.STATE, {"recent_refreshed": today.isoformat(), **state})
        client = BudgetClient(10**9)
        return client, self.h.collect(client, {"backfill_days_per_run": per_run})

    def test_backfill_stops_at_two_year_limit_and_becomes_complete(self):
        from datetime import date
        client, state = self.run_collect(date(2026, 12, 3), {"oldest": "2024-12-07"})
        self.assertEqual(sorted(set(client.dates)), ["2024-12-04", "2024-12-05", "2024-12-06"])
        self.assertEqual(client.calls, 9)
        self.assertEqual(state["oldest"], "2024-12-04")
        self.assertTrue(state["complete"])

    def test_complete_without_calls_when_window_moved_past_oldest(self):
        from datetime import date
        client, state = self.run_collect(date(2026, 12, 4), {"oldest": "2024-12-04", "complete": False})
        self.assertEqual(client.calls, 0)
        self.assertTrue(state["complete"])
        self.assertTrue(util.read_json(self.h.STATE)["complete"])
        self.assertEqual(state["oldest"], "2024-12-04")  # 저장된 기록의 기준은 그대로

    def test_saved_records_outside_window_are_kept(self):
        from datetime import date
        old = {"starforce": {"17|none|noguard|none": {"success": 1, "keep": 0, "down": 0, "destroy": 0}},
               "potential": {}}
        util.write_json(self.h.HIST_DIR / "2024-12.json", {"2024-12-04": old})
        self.run_collect(date(2026, 12, 10), {"oldest": "2024-12-04"})
        self.assertEqual(util.read_json(self.h.HIST_DIR / "2024-12.json"), {"2024-12-04": old})

    def test_first_day_later_than_two_years_ago(self):
        from datetime import date
        with mock.patch.object(self.h, "FIRST_DAY", date(2026, 11, 1)):
            client, state = self.run_collect(date(2026, 11, 29), {"oldest": "2026-11-03"})
        self.assertEqual(sorted(set(client.dates)), ["2026-11-01", "2026-11-02"])
        self.assertEqual(state["oldest"], "2026-11-01")
        self.assertTrue(state["complete"])

    def test_leap_day_window(self):
        from datetime import date
        client, state = self.run_collect(date(2032, 2, 29), {"oldest": "2030-03-03"}, per_run=10)
        self.assertEqual(sorted(set(client.dates)), ["2030-03-01", "2030-03-02"])
        self.assertTrue(state["complete"])
