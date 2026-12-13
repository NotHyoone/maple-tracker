import io
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

from collector import characters, util
from collector.nexon import NexonError, NexonQuotaError

TODAY = "2026-11-29"
PRESET_PATHS = ("character/hyper-stat", "character/ability", "character/item-equipment")
BOSS = {"hyper_stat": [2], "ability": [2], "item": [1, 3]}


def days(first, count):
    start = datetime.fromisoformat(first)
    return [(start - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(count)]


class BossPowerBase(unittest.TestCase):
    """캐릭터0: 보스 세팅 구분 대상, 캐릭터1: 설정 없음"""
    fill_days = 0

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.now = datetime(2026, 11, 29, 12, tzinfo=util.KST)
        for patch in (mock.patch.object(characters, "CHAR_DIR", self.root / "characters"),
                      mock.patch.object(characters, "OBSERVED_EXP", self.root / "observed.json"),
                      mock.patch.object(characters, "now_kst", return_value=self.now),
                      mock.patch.object(characters, "HISTORY_FILL_DAYS", self.fill_days)):
            patch.start()
            self.addCleanup(patch.stop)
        # 보스 전투력 계산(bossestimate)은 tests/test_bossestimate.py에서 따로 확인하므로 여기서는 호출 수에서 뺀다
        patch = mock.patch.object(characters, "estimate_boss_history")
        self.estimate = patch.start()
        self.addCleanup(patch.stop)
        self.client = mock.Mock()
        self.client.get.side_effect = self.response
        self.client.remaining.return_value = 10**9
        self.targets = [{"ocid": f"secret-{i}", "character_name": f"캐릭터{i}", "world_name": "세계",
                         "character_class": "직업", "character_level": 280} for i in range(2)]
        self.cfg = {"boss_presets": {"캐릭터0": BOSS}}
        self.live = {"hyper_stat": "2", "ability": 2, "item": 1}  # 지금 적용 중인 프리셋
        self.live_power = 45_410_000
        self.past = {}        # 날짜 -> {항목: 번호 또는 응답 dict}
        self.past_power = {}  # 날짜 -> 전투력 또는 stat 응답
        self.failures = {}    # (경로, 날짜 또는 None) -> 예외
        self.scripted = {}    # (경로, ocid) -> 날짜 없는 호출 순서대로 낼 예외 목록 (None이면 정상 응답)
        self.log = ""

    def response(self, path, **params):
        date = params.get("date")
        if (path, date) in self.failures:
            raise self.failures[(path, date)]
        if date is None and self.scripted.get((path, params.get("ocid"))):
            error = self.scripted[(path, params.get("ocid"))].pop(0)
            if error is not None:
                raise error
        if path == "character/list":
            return {"account_list": [{"character_list": self.targets}]}
        if date is None:
            return self.live_response(path)
        if path == "character/basic":
            return {"character_level": 270, "character_exp": 5000, "character_exp_rate": "12.5"}
        if path == "character/stat":
            power = self.past_power.get(date, 11_111_111)
            return power if isinstance(power, dict) else self.stat(power)
        for key, endpoint in (("hyper_stat", "character/hyper-stat"), ("ability", "character/ability"),
                              ("item", "character/item-equipment")):
            if path == endpoint:
                value = self.past.get(date, {}).get(key, BOSS[key][0])
                return value if isinstance(value, dict) else self.preset(key, value)
        return {}

    def live_response(self, path):
        if path == "character/basic":
            return {"character_name": "캐릭터", "character_level": 280, "character_exp": 9000,
                    "character_exp_rate": "50.0"}
        if path == "character/stat":
            return self.stat(self.live_power)
        for key, endpoint in (("hyper_stat", "character/hyper-stat"), ("ability", "character/ability"),
                              ("item", "character/item-equipment")):
            if path == endpoint:
                return self.preset(key, self.live[key])
        return {}

    @staticmethod
    def stat(power):
        return {"final_stat": [{"stat_name": "전투력", "stat_value": f"{power:,}"}]}

    @staticmethod
    def preset(key, number):
        return {"use_preset_no" if key == "hyper_stat" else "preset_no": number}

    def folder(self, index=0):
        return characters.CHAR_DIR / util.safe_name(self.targets[index]["character_name"])

    def script(self, path, *errors, ocid="secret-0"):
        """그 캐릭터의 날짜 없는 path 호출을 순서대로 errors(None이면 정상)만큼 실패시킴. 프리셋 3종은 매 실행 받으므로
        첫 호출(실행마다 받는 조회)을 실패시켜야 보스 세팅 확인의 추가 조회가 생김"""
        self.scripted[(path, ocid)] = list(errors)

    def fail_regular_presets(self, ocid="secret-0"):
        """실행마다 받는 프리셋 3종을 한 번씩 실패시킴 (이후 추가 조회는 정상 응답)"""
        for path in PRESET_PATHS:
            self.script(path, NexonError("failed"), ocid=ocid)

    def seed_today_cached(self):
        """오늘 이미 하루 1회 항목을 받은 상태 (이후 실행은 프리셋을 다시 받지 않음). 캐시된 프리셋은 보스 세팅"""
        for target in self.targets:
            util.write_json(characters.CHAR_DIR / util.safe_name(target["character_name"]) / "latest.json", {
                "collected_at": self.now.isoformat(), "errors": [], "daily_collected_at": self.now.isoformat(),
                "hyper_stat": {"preset_no": 2, "presets": []}, "ability": {"preset_no": 2, "presets": []},
                "item_preset_no": 1})

    def seed_history(self, index, rows):
        util.write_json(self.folder(index) / "history.json", [
            {"date": d, "level": 1, "exp": 1, "exp_rate": 0.0, "combat_power": 1, "arcane_force": 0,
             "authentic_force": 0, "union_level": None, "dojang_floor": None, **extra}
            for d, extra in sorted(rows.items())])

    def saved(self, index=0):
        return {h["date"]: h for h in util.read_json(self.folder(index) / "history.json")}

    def calls(self, *paths, ocid=None, dated=None):
        return [c for c in self.client.get.call_args_list
                if (not paths or c.args[0] in paths) and (ocid is None or c.kwargs.get("ocid") == ocid)
                and (dated is None or ("date" in c.kwargs) == dated)]

    def collect(self, **kwargs):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            try:
                result = characters.collect(self.client, self.cfg, **kwargs)
            finally:
                self.log = out.getvalue()
        return result

    def boss_calls(self):
        """보스 세팅 확인이 쓴 호출 수: 프리셋 조회와 날짜 지정 stat에서 실행마다 받는 프리셋(캐릭터당 3회)은 뺀다"""
        return len(self.calls(*PRESET_PATHS)) - 3 * len(self.targets) + len(self.calls("character/stat", dated=True))


class TodayMeasureTest(BossPowerBase):
    def test_first_run_uses_fresh_presets_without_extra_calls(self):
        result = self.collect()
        today = self.saved()[TODAY]
        self.assertEqual(today["boss_combat_power"], 45_410_000)
        self.assertEqual(today["combat_power"], 45_410_000)
        for path in PRESET_PATHS:
            self.assertEqual(len(self.calls(path, ocid="secret-0")), 1)  # 실행마다 받는 조회뿐 (추가 조회 없음)
        self.assertEqual(result["characters"][0]["history"], util.read_json(self.folder() / "history.json"))
        self.assertEqual(result["characters"][0]["history"][-1]["boss_combat_power"], 45_410_000)

    def test_any_mismatch_leaves_key_absent(self):
        for key, value in (("hyper_stat", "1"), ("ability", 1), ("item", 2)):
            with self.subTest(key=key):
                self.setUp()
                self.live[key] = value
                self.collect()
                self.assertNotIn("boss_combat_power", self.saved()[TODAY])

    def test_item_list_accepts_any_listed_number(self):
        for item in (1, 3):
            with self.subTest(item=item):
                self.setUp()
                self.live["item"] = item
                self.collect()
                self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 45_410_000)

    def test_string_numbers_are_accepted(self):
        self.live.update({"hyper_stat": "2", "ability": "2", "item": "3"})
        self.collect()
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 45_410_000)

    def test_missing_preset_number_is_not_a_match_and_does_not_crash(self):
        for bad in ({}, {"use_preset_no": None, "preset_no": None}, {"use_preset_no": "abc", "preset_no": "x"}):
            with self.subTest(bad=bad):
                self.setUp()
                self.live_response = lambda path, bad=bad: (
                    self.stat(self.live_power) if path == "character/stat" else
                    {"character_level": 280, "character_exp": 1, "character_exp_rate": "1"} if path == "character/basic"
                    else bad)
                self.collect()
                self.assertNotIn("boss_combat_power", self.saved()[TODAY])

    def test_every_run_presets_are_fresh_so_mismatch_needs_no_extra_calls(self):
        self.seed_today_cached()  # 캐시에는 보스 프리셋(2/2/1)이 들어 있지만 쓰지 않는다
        self.live.update({"hyper_stat": "1"})  # 지금은 사냥 세팅
        self.collect()
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-0")), 3)  # 실행마다 받는 3회뿐
        self.assertEqual(self.boss_calls(), 0)

    def test_failed_preset_is_not_replaced_by_cached_value_for_pairing(self):
        self.seed_today_cached()  # 캐시된 하이퍼스탯은 보스 번호(2)
        self.live.update({"hyper_stat": "1"})
        self.script("character/hyper-stat", NexonError("failed"))  # 이번 실행의 조회 실패
        self.collect()
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])  # 캐시(2)와 짝짓지 않고 지금 값(1)을 다시 조회함
        self.assertEqual([c.args[0] for c in self.calls("character/hyper-stat", ocid="secret-0")],
                         ["character/hyper-stat"] * 2)

    def test_stops_early_to_save_calls(self):
        # 실행마다 받는 조회가 실패한 항목만 추가로 조회하며 hyper_stat -> ability -> item 순서로 하나라도 다르면 멈춘다
        for live, expected in (({"hyper_stat": "1"}, ["character/hyper-stat"]),
                               ({"ability": 1}, ["character/hyper-stat", "character/ability"]),
                               ({"item": 2}, list(PRESET_PATHS)), ({}, list(PRESET_PATHS))):
            with self.subTest(live=live):
                self.setUp()
                self.seed_today_cached()
                self.live.update(live)
                self.fail_regular_presets()
                self.collect()
                made = self.calls(*PRESET_PATHS, ocid="secret-0")
                self.assertEqual(len(made), 3 + len(expected))
                self.assertEqual([c.args[0] for c in made[3:]], expected)
                self.assertTrue(all("date" not in c.kwargs for c in made))
                self.assertEqual(("boss_combat_power" in self.saved()[TODAY]), live == {})

    def test_extra_lookup_is_after_today_data_is_saved(self):
        self.seed_today_cached()
        self.script("character/hyper-stat", NexonError("failed"))  # 실행마다 받는 조회가 실패해야 추가 조회가 생김
        order = []
        real_write = characters.write_json

        def write(path, value):
            order.append(("write", path.name))
            return real_write(path, value)

        def get(path, **params):
            if path == "character/hyper-stat" and params.get("ocid") == "secret-0":
                order.append(("get", path))
            return self.response(path, **params)

        self.client.get.side_effect = get
        with mock.patch.object(characters, "write_json", side_effect=write):
            self.collect()
        first_get = order.index(("get", "character/hyper-stat"), order.index(("get", "character/hyper-stat")) + 1)  # 추가 조회(두 번째)
        for name in ("latest.json", "history.json", "roster.json", "observed.json"):
            self.assertIn(("write", name), order[:first_get])

    def test_fresh_items_are_compared_first_and_only_missing_are_fetched(self):
        # hyper_stat만 이번 실행에서 못 받은 경우: 받은 값이 보스 세팅이면 hyper_stat만 추가 조회
        self.seed_today_cached()
        self.script("character/hyper-stat", NexonError("failed"))
        self.collect()
        self.assertEqual([c.args[0] for c in self.calls(*PRESET_PATHS, ocid="secret-0")],
                         ["character/item-equipment", "character/ability", "character/hyper-stat", "character/hyper-stat"])
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 45_410_000)
        # 받은 값이 이미 다르면 못 받은 것도 조회하지 않음
        self.setUp()
        self.live["item"] = 2
        self.script("character/hyper-stat", NexonError("failed"))
        self.collect()
        self.assertEqual(len(self.calls("character/hyper-stat", ocid="secret-0")), 1)
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])

    def test_stat_not_received_means_no_measurement(self):
        self.seed_today_cached()
        self.failures[("character/stat", None)] = NexonError("failed")
        self.collect()
        self.assertEqual(self.boss_calls(), 0)
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])

    def test_zero_combat_power_is_not_saved(self):
        self.seed_today_cached()
        self.live_power = 0
        self.collect()
        self.assertEqual(self.boss_calls(), 0)
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])

    def test_earlier_value_of_the_day_is_kept_and_updated(self):
        self.seed_today_cached()
        self.seed_history(0, {TODAY: {"boss_combat_power": 40_000_000}})
        self.live["hyper_stat"] = "1"  # 사냥 세팅으로 바꾼 뒤의 실행
        self.collect()
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 40_000_000)
        self.assertEqual(self.saved()[TODAY]["combat_power"], 45_410_000)  # 기존 필드는 이번 측정값
        self.live["hyper_stat"] = "2"  # 다시 보스 세팅
        self.live_power = 46_000_000
        self.collect()
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 46_000_000)

    def test_earlier_value_is_kept_when_stat_fails(self):
        self.seed_today_cached()
        self.seed_history(0, {TODAY: {"boss_combat_power": 40_000_000}})
        self.failures[("character/stat", None)] = NexonError("failed")
        self.collect()
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 40_000_000)

    def test_history_is_written_once_when_nothing_changes_and_twice_when_updated(self):
        real_write = characters.write_json
        for live, expected_writes in (({"hyper_stat": "1"}, 1), ({}, 2)):
            with self.subTest(live=live):
                self.setUp()
                self.seed_today_cached()
                self.live.update(live)
                writes = []
                with mock.patch.object(characters, "write_json",
                                       side_effect=lambda p, v: (writes.append(p), real_write(p, v))[1]):
                    self.collect()
                self.assertEqual(len([p for p in writes if p == self.folder() / "history.json"]), expected_writes)
                self.assertEqual(len([p for p in writes if p == self.folder(1) / "history.json"]), 1)

    def test_unconfigured_character_has_no_calls_and_no_field(self):
        self.seed_today_cached()
        self.collect()
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-1")), 3)  # 실행마다 받는 조회뿐
        self.assertNotIn("boss_combat_power", self.saved(1)[TODAY])
        self.assertEqual(self.calls(ocid="secret-1", dated=True), [])

    def test_empty_config_makes_no_boss_calls_and_never_asks_budget(self):
        self.cfg = {}
        self.seed_today_cached()
        self.collect()
        self.assertEqual(self.boss_calls(), 0)
        self.assertEqual(len(self.calls(*PRESET_PATHS)), 6)  # 설정이 없어도 프리셋 3종은 캐릭터마다 받는다
        self.client.remaining.assert_not_called()
        for index in (0, 1):
            self.assertNotIn("boss_combat_power", self.saved(index)[TODAY])

    def test_quota_during_extra_lookup_does_not_raise_and_keeps_today(self):
        self.seed_today_cached()
        self.script("character/hyper-stat", NexonError("failed"), NexonQuotaError("limit"))
        result = self.collect()
        self.assertEqual(len(result["characters"]), 2)
        for index in (0, 1):
            self.assertIn(TODAY, self.saved(index))
            self.assertTrue((self.folder(index) / "latest.json").exists())
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])
        self.assertIn("호출 한도 초과로 보스 세팅 확인 중단", self.log)
        self.assertTrue((characters.CHAR_DIR / "roster.json").exists())

    def test_quota_during_every_run_presets_stops_everything_and_writes_nothing(self):
        for path in PRESET_PATHS:
            with self.subTest(path=path):
                self.setUp()
                self.seed_today_cached()
                util.write_json(characters.CHAR_DIR / "account.json", {"union": {"level": 8000}})
                before = {p: p.read_bytes() for p in self.root.rglob("*.json")}
                self.failures[(path, None)] = NexonQuotaError("limit")
                with self.assertRaises(NexonQuotaError):
                    self.collect()
                self.assertEqual({p: p.read_bytes() for p in self.root.rglob("*.json")}, before)

    def test_quota_stops_all_characters(self):
        self.cfg = {"boss_presets": {"캐릭터0": BOSS, "캐릭터1": BOSS}}
        self.seed_today_cached()
        self.script("character/hyper-stat", NexonError("failed"), NexonQuotaError("limit"))
        self.script("character/hyper-stat", NexonError("failed"), ocid="secret-1")
        self.collect()
        self.assertEqual(len(self.calls("character/hyper-stat", ocid="secret-0")), 2)
        self.assertEqual(len(self.calls("character/hyper-stat", ocid="secret-1")), 1)  # 첫 캐릭터에서 멈춰 추가 조회 없음

    def test_error_stops_only_that_character(self):
        self.cfg = {"boss_presets": {"캐릭터0": BOSS, "캐릭터1": BOSS}}
        self.seed_today_cached()
        real = self.response

        def get(path, **params):
            if path == "character/ability" and params.get("ocid") == "secret-0" and "date" not in params:
                raise NexonError(f"HTTP 500 {path} for secret-0")
            return real(path, **params)

        self.client.get.side_effect = get
        self.collect()
        self.assertNotIn("boss_combat_power", self.saved(0)[TODAY])
        self.assertEqual(self.saved(1)[TODAY]["boss_combat_power"], 45_410_000)
        self.assertNotIn("secret-", self.log)
        self.assertIn("캐릭터0 보스 세팅 확인 실패", self.log)

    def test_connection_errors_and_bad_values_stop_that_character_only(self):
        for error in (OSError("reset"), ValueError("not json")):
            with self.subTest(error=error):
                self.setUp()
                self.cfg = {"boss_presets": {"캐릭터0": BOSS, "캐릭터1": BOSS}}
                self.seed_today_cached()
                self.script("character/hyper-stat", NexonError("failed"), error)  # 추가 조회에서 연결 오류·해석 오류
                self.collect()
                self.assertNotIn("boss_combat_power", self.saved(0)[TODAY])
                self.assertEqual(self.saved(1)[TODAY]["boss_combat_power"], 45_410_000)

    def test_reserve_boundary(self):
        # 호출 한 번에 remaining - reserve >= 1 이 필요하다. 전부 맞아야 하므로 3회 모두 가능해야 값을 쓴다
        for extra, expected_calls, saved in ((0, 0, False), (1, 1, False), (2, 2, False), (3, 3, True), (4, 3, True)):
            with self.subTest(extra=extra):
                self.setUp()
                self.seed_today_cached()
                self.fail_regular_presets()  # 실행마다 받는 3종이 모두 실패해야 보스 세팅 확인이 3회를 조회함
                self.client.remaining.side_effect = lambda extra=extra: 100 + extra - self.boss_calls()
                self.collect(reserve=100)
                self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-0")), 3 + expected_calls)
                self.assertEqual("boss_combat_power" in self.saved()[TODAY], saved)
                self.assertIn(TODAY, self.saved(1))

    def test_budget_shortage_is_not_an_exception_and_keeps_today(self):
        self.seed_today_cached()
        self.fail_regular_presets()  # 실행마다 받는 조회가 실패해야 추가 조회(예산 확인)가 생김
        self.client.remaining.return_value = 0
        result = self.collect(reserve=10)
        self.assertEqual(len(result["characters"]), 2)
        self.assertIn("하루 예산 부족으로 보스 세팅 확인 중단", self.log)
        self.assertEqual(self.boss_calls(), 0)

    def test_history_write_error_is_not_swallowed(self):
        self.seed_today_cached()
        real_write = characters.write_json
        writes = []

        def write(path, value):
            if path == self.folder() / "history.json" and path in writes:
                raise OSError("disk full")
            writes.append(path)
            return real_write(path, value)

        with mock.patch.object(characters, "write_json", side_effect=write):
            with self.assertRaises(OSError):
                self.collect()
        self.assertIn(TODAY, self.saved())
        self.assertNotIn("boss_combat_power", self.saved()[TODAY])  # 오늘 데이터는 이미 저장됨

    def test_saved_files_and_log_do_not_contain_ocid(self):
        self.seed_today_cached()
        self.script("character/ability", NexonError("HTTP 500"), NexonError("bad secret-0"))  # 추가 조회의 오류 문구에 ocid가 섞임
        self.collect()
        self.assertIn("캐릭터0 보스 세팅 확인 실패", self.log)
        texts = [p.read_text(encoding="utf-8") for p in self.root.rglob("*.json")]
        for text in texts + [self.log]:
            self.assertNotIn("secret-", text)


class PastCheckTest(BossPowerBase):
    fill_days = 30

    def setUp(self):
        super().setUp()
        self.seed_today_cached()
        self.seed_history(0, {d: {} for d in days("2026-11-28", 30)})
        self.seed_history(1, {d: {} for d in days("2026-11-28", 30)})

    def dated(self, *paths, ocid="secret-0"):
        return [c for c in self.calls(*paths, ocid=ocid, dated=True)]

    def test_value_null_and_existing_fields_untouched(self):
        self.seed_history(0, {**{d: {} for d in days("2026-11-28", 30)},
                              "2026-11-28": {"boss_combat_power": 41_000_000}, "2026-11-27": {"boss_combat_power": None}})
        before = self.saved()
        self.past["2026-11-26"] = {"item": 2}  # 사냥 세팅
        self.past_power["2026-11-25"] = 44_000_000
        self.collect()
        saved = self.saved()
        self.assertEqual(saved["2026-11-28"]["boss_combat_power"], 41_000_000)  # 숫자는 다시 확인하지 않음
        self.assertIsNone(saved["2026-11-27"]["boss_combat_power"])
        self.assertIn("boss_combat_power", saved["2026-11-27"])
        self.assertIsNone(saved["2026-11-26"]["boss_combat_power"])
        self.assertEqual(saved["2026-11-25"]["boss_combat_power"], 44_000_000)  # 그 날짜 stat을 다시 조회한 값
        self.assertEqual(saved["2026-11-24"]["boss_combat_power"], 11_111_111)
        for date, row in saved.items():
            if date in before:  # combat_power를 포함한 기존 필드는 그대로
                self.assertEqual({k: v for k, v in row.items() if k != "boss_combat_power"},
                                 {k: v for k, v in before[date].items() if k != "boss_combat_power"})
                self.assertEqual(row["combat_power"], 1)
        self.assertEqual(saved[TODAY]["boss_combat_power"], 45_410_000)

    def test_latest_first_max_10_days_per_character_and_resumes(self):
        self.collect()
        checked = [c.kwargs["date"] for c in self.dated("character/hyper-stat")]
        self.assertEqual(checked, days("2026-11-28", 10))
        self.assertEqual(sorted(d for d, h in self.saved().items() if "boss_combat_power" in h and d != TODAY),
                         sorted(days("2026-11-28", 10)))
        self.client.reset_mock()
        self.client.get.side_effect = self.response
        self.collect()
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/hyper-stat")], days("2026-11-18", 10))
        self.assertEqual(len([h for d, h in self.saved().items() if "boss_combat_power" in h and d != TODAY]), 20)

    def test_window_is_from_yesterday_over_fill_days(self):
        self.seed_history(0, {d: {} for d in days("2026-11-28", 30)})
        with mock.patch.object(characters, "HISTORY_FILL_DAYS", 3):
            self.collect()
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/hyper-stat")], days("2026-11-28", 3))

    def test_missing_days_are_not_created(self):
        self.seed_history(0, {"2026-11-28": {}, "2026-11-20": {}})
        with mock.patch.object(characters, "fill_history"):
            self.collect()
        saved = self.saved()
        self.assertEqual(sorted(d for d in saved if "boss_combat_power" in saved[d] and d != TODAY),
                         ["2026-11-20", "2026-11-28"])
        self.assertNotIn("2026-11-27", saved)

    def test_early_stop_and_stat_call_counts(self):
        self.past["2026-11-28"] = {"hyper_stat": 1}            # 하이퍼스탯에서 멈춤 -> 1회
        self.past["2026-11-27"] = {"ability": 3}               # 어빌리티에서 멈춤 -> 2회
        self.past["2026-11-26"] = {"item": 2}                  # 장비에서 멈춤 -> 3회
        with mock.patch.object(characters, "BOSS_CHECK_PER_RUN", 4):
            self.collect()
        per_day = {}
        for c in self.dated():
            per_day.setdefault(c.kwargs["date"], []).append(c.args[0])
        self.assertEqual(per_day["2026-11-28"], ["character/hyper-stat"])
        self.assertEqual(per_day["2026-11-27"], ["character/hyper-stat", "character/ability"])
        self.assertEqual(per_day["2026-11-26"], list(PRESET_PATHS))
        self.assertEqual(per_day["2026-11-25"], [*PRESET_PATHS, "character/stat"])  # 전부 일치: stat까지 4회
        saved = self.saved()
        self.assertTrue(all(saved[d]["boss_combat_power"] is None for d in ("2026-11-28", "2026-11-27", "2026-11-26")))
        self.assertEqual(saved["2026-11-25"]["boss_combat_power"], 11_111_111)

    def test_past_presets_are_asked_for_that_date_only(self):
        with mock.patch.object(characters, "BOSS_CHECK_PER_RUN", 1):
            self.collect()
        for c in self.dated(*PRESET_PATHS, "character/stat"):
            self.assertEqual(c.kwargs["date"], "2026-11-28")
        self.assertEqual(self.dated("character/basic"), [])

    def test_missing_preset_or_error_saves_nothing_and_stops_only_that_character(self):
        cases = {
            "no preset number": {"hyper_stat": {}},
            "bad preset number": {"hyper_stat": {"use_preset_no": "x"}},
            "error": None,
        }
        for label, override in cases.items():
            with self.subTest(label):
                self.setUp()
                self.cfg = {"boss_presets": {"캐릭터0": BOSS, "캐릭터1": BOSS}}
                if override is None:
                    self.failures[("character/ability", "2026-11-27")] = NexonError("HTTP 500 for secret-0")
                else:
                    self.past["2026-11-27"] = override
                real = self.response

                def get(path, real=real, **params):
                    if params.get("ocid") == "secret-1" and params.get("date") == "2026-11-27":
                        return real(path, **{**params, "date": "2026-11-28"})
                    return real(path, **params)

                self.client.get.side_effect = get
                self.collect()
                saved = self.saved(0)
                self.assertIn("boss_combat_power", saved["2026-11-28"])
                self.assertNotIn("boss_combat_power", saved["2026-11-27"])
                self.assertNotIn("boss_combat_power", saved["2026-11-26"])
                self.assertEqual(self.dated("character/hyper-stat")[-1].kwargs["date"], "2026-11-27")
                self.assertEqual(len([h for h in self.saved(1).values() if "boss_combat_power" in h]), 10 + 1)
                self.assertNotIn("secret-", self.log)

    def test_incomplete_dated_stat_is_not_saved(self):
        for label, stat in {"empty": {}, "zero": self.stat(0), "no power": {"final_stat": []},
                            "bad shape": {"final_stat": [{"stat_value": "1"}]}}.items():
            with self.subTest(label):
                self.setUp()
                self.past_power["2026-11-27"] = stat
                self.collect()
                saved = self.saved()
                self.assertIn("boss_combat_power", saved["2026-11-28"])
                self.assertNotIn("boss_combat_power", saved["2026-11-27"])
                self.assertNotIn("boss_combat_power", saved["2026-11-26"])

    def test_quota_stops_everything_but_keeps_checked_days_and_today(self):
        self.cfg = {"boss_presets": {"캐릭터0": BOSS, "캐릭터1": BOSS}}
        self.failures[("character/hyper-stat", "2026-11-26")] = NexonQuotaError("limit")
        result = self.collect()
        self.assertEqual(len(result["characters"]), 2)
        saved = self.saved(0)
        self.assertIn("boss_combat_power", saved["2026-11-28"])
        self.assertIn("boss_combat_power", saved["2026-11-27"])
        self.assertNotIn("boss_combat_power", saved["2026-11-26"])
        self.assertEqual(self.dated("character/hyper-stat", ocid="secret-1"), [])
        self.assertEqual(self.saved(0)[TODAY]["boss_combat_power"], 45_410_000)
        self.assertTrue((self.folder() / "latest.json").exists())
        self.assertEqual(result["characters"][0]["history"], util.read_json(self.folder() / "history.json"))

    def test_reserve_boundary_for_past_days(self):
        # 일치하는 날은 프리셋 3회 + stat 1회 = 4회가 필요하고, 호출마다 remaining - reserve >= 1 이어야 한다
        for extra, calls, saved_days in ((0, 0, 0), (3, 3, 0), (4, 4, 1), (5, 5, 1), (8, 8, 2)):
            with self.subTest(extra=extra):
                self.setUp()
                self.failures[("character/stat", None)] = NexonError("failed")  # 오늘 측정은 건너뜀
                self.client.remaining.side_effect = lambda extra=extra: 100 + extra - self.boss_calls()
                self.collect(reserve=100)
                self.assertEqual(self.boss_calls(), calls)
                saved = self.saved()
                self.assertEqual(len([d for d, h in saved.items() if d != TODAY and "boss_combat_power" in h]),
                                 saved_days)

    def test_budget_stop_is_not_an_exception(self):
        self.client.remaining.return_value = 0
        result = self.collect(reserve=1)
        self.assertEqual(len(result["characters"]), 2)
        self.assertIn("하루 예산 부족으로 보스 세팅 확인 중단", self.log)

    def test_history_write_error_is_not_swallowed(self):
        real_write = characters.write_json
        writes = []

        def write(path, value):
            if path == self.folder() / "history.json" and writes.count(path) >= 2:  # 오늘 측정 뒤 세 번째 쓰기
                raise OSError("disk full")
            writes.append(path)
            return real_write(path, value)

        with mock.patch.object(characters, "write_json", side_effect=write):
            with self.assertRaises(OSError):
                self.collect()
        self.assertTrue((self.folder() / "latest.json").exists())

    def test_unconfigured_character_is_untouched_by_boss_checks(self):
        before = self.saved(1)
        self.collect()
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-1")), 3)  # 실행마다 받는 조회뿐
        self.assertEqual(self.calls(ocid="secret-1", dated=True), [])
        self.assertEqual({d: h for d, h in self.saved(1).items() if d != TODAY},
                         {d: h for d, h in before.items() if d != TODAY})
        self.assertNotIn("boss_combat_power", self.saved(1)[TODAY])

    def test_runs_after_fill_history_and_checks_filled_days(self):
        self.seed_history(0, {"2026-11-28": {}})
        self.collect()
        saved = self.saved(0)
        # fill_history가 채운 날(기존 필드는 채우기 값)도 보스 세팅 확인 대상이다
        self.assertEqual(saved["2026-11-27"]["combat_power"], 11_111_111)
        self.assertIn("boss_combat_power", saved["2026-11-27"])
        self.assertEqual(saved["2026-11-27"]["level"], 270)

    def test_estimate_runs_last_with_entries_and_shares_the_day_cache(self):
        order = []
        real = characters.check_boss_history
        with mock.patch.object(characters, "check_boss_history",
                               side_effect=lambda *a, **k: (order.append("check"), real(*a, **k))[1]):
            self.estimate.side_effect = lambda *a, **k: order.append("estimate")
            self.collect()
        self.assertEqual(order, ["check", "estimate"])
        client, entries, today, reserve = self.estimate.call_args.args
        self.assertIs(client, self.client)
        self.assertEqual([e["name"] for e in entries], ["캐릭터0"])
        self.assertEqual((entries[0]["class"], entries[0]["level"], today), ("직업", 280, self.now.date()))
        self.assertEqual(entries[0]["stat"], self.stat(self.live_power))  # 직업·주스탯 판정에 쓰는 오늘 상태창 원본
        # 확인한 날의 프리셋·전투력 응답은 계산이 다시 받지 않도록 캐시에 들어 있음
        cache = entries[0]["day_cache"]
        self.assertEqual(sorted(cache), sorted(days("2026-11-28", 10)))
        self.assertEqual(sorted(cache["2026-11-28"]), ["ability", "hyper_stat", "item", "stat"])

    def test_estimate_is_not_called_for_unconfigured_characters_only(self):
        self.cfg = {}
        self.collect()
        self.assertEqual(self.estimate.call_args.args[1], [])

    def test_dated_cache_avoids_repeated_calls_and_is_optional(self):
        cache = {}
        args = (self.client, 0, "secret-0", {"hyper_stat": [2], "ability": [2], "item": [1, 3]})
        self.assertTrue(characters.boss_setting_matches(*args, date="2026-11-28", cache=cache))
        first = len(self.client.get.call_args_list)
        self.assertEqual(sorted(cache["2026-11-28"]), ["ability", "hyper_stat", "item"])
        self.assertTrue(characters.boss_setting_matches(*args, date="2026-11-28", cache=cache))
        self.assertEqual(len(self.client.get.call_args_list), first)  # 두 번째는 호출 없음
        self.assertTrue(characters.boss_setting_matches(*args, date="2026-11-28"))  # cache를 안 주면 기존대로 조회
        self.assertEqual(len(self.client.get.call_args_list), first + 3)

    def test_saved_files_and_log_do_not_contain_ocid(self):
        self.failures[("character/ability", "2026-11-26")] = NexonError("bad secret-0")
        self.collect()
        for text in [p.read_text(encoding="utf-8") for p in self.root.rglob("*.json")] + [self.log]:
            self.assertNotIn("secret-", text)


class BossConfigTest(BossPowerBase):
    def parse(self, value):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            result = characters.parse_boss_presets(value)
        return result, out.getvalue()

    def test_valid_config(self):
        result, log = self.parse({"loss기억": {"hyper_stat": [2], "ability": [2], "item": [1, 3]},
                                  "실피드군주": {"hyper_stat": [2]}})
        self.assertEqual(result, {"loss기억": {"hyper_stat": [2], "ability": [2], "item": [1, 3]},
                                  "실피드군주": {"hyper_stat": [2]}})
        self.assertEqual(log, "")
        self.assertEqual(self.parse(None), ({}, ""))
        self.assertEqual(self.parse({}), ({}, ""))

    def test_invalid_entries_disable_only_that_character(self):
        bad_settings = {
            "unknown key": {"hyper_stat": [2], "skill": [1]},
            "not a list": {"hyper_stat": 2},
            "string": {"item": "1"},
            "empty list": {"ability": []},
            "non-int": {"item": [1, "3"]},
            "float": {"item": [1.0]},
            "bool": {"item": [True]},
            "no keys": {},
            "not a table": [1, 2],
            "null": None,
        }
        for label, bad in bad_settings.items():
            with self.subTest(label):
                result, log = self.parse({"나쁨": bad, "좋음": {"hyper_stat": [2]}})
                self.assertEqual(result, {"좋음": {"hyper_stat": [2]}})
                self.assertIn("나쁨 보스 프리셋 설정 오류", log)

    def test_union_is_accepted_for_calculation_only(self):
        result, log = self.parse({"loss기억": {"hyper_stat": [2], "ability": [2], "item": [1, 3], "union": [1]},
                                  "다른": {"item": [1], "union": [2, 3]}})
        self.assertEqual(log, "")
        self.assertEqual(result["loss기억"], {"hyper_stat": [2], "ability": [2], "item": [1, 3], "union": [1]})
        self.assertEqual(result["다른"], {"item": [1], "union": [2, 3]})
        self.assertEqual(characters.BOSS_KEYS, ("hyper_stat", "ability", "item"))  # 세팅 확인 항목은 그대로

    def test_invalid_union_or_union_alone_disables_that_character(self):
        for label, bad in {"빈 목록": {"hyper_stat": [2], "union": []}, "숫자 아님": {"hyper_stat": [2], "union": "1"},
                           "문자열 번호": {"hyper_stat": [2], "union": ["1"]},
                           "union만 있음": {"union": [1]}}.items():
            with self.subTest(label):
                result, log = self.parse({"나쁨": bad, "좋음": {"item": [1]}})
                self.assertEqual(result, {"좋음": {"item": [1]}})
                self.assertIn("나쁨 보스 프리셋 설정 오류", log)

    def test_union_does_not_add_boss_setting_checks_or_calls(self):
        self.cfg = {"boss_presets": {"캐릭터0": {"hyper_stat": [2], "union": [1]}}}
        self.seed_today_cached()
        self.live.update({"ability": 1, "item": 2})
        self.collect()
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-0")), 3)  # 실행마다 받는 조회뿐, 확인용 추가 조회 없음
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 45_410_000)

    def test_non_table_config_disables_everything_without_crashing(self):
        for value in ([1], "text", 3):
            with self.subTest(value=value):
                result, log = self.parse(value)
                self.assertEqual(result, {})
                self.assertIn("boss_presets", log)

    def test_bad_config_does_not_kill_collection_and_turns_off_distinction(self):
        self.cfg = {"boss_presets": {"캐릭터0": {"hyper_stat": 2}, "캐릭터1": {"hyper_stat": [2]}}}
        self.seed_today_cached()
        self.collect()
        self.assertIn("캐릭터0 보스 프리셋 설정 오류", self.log)
        self.assertNotIn("boss_combat_power", self.saved(0)[TODAY])
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-0")), 3)  # 구분은 꺼도 프리셋 3종은 받는다
        self.assertEqual(self.boss_calls(), 0)
        self.assertEqual(self.saved(1)[TODAY]["boss_combat_power"], 45_410_000)

    def test_only_listed_items_are_checked(self):
        self.cfg = {"boss_presets": {"캐릭터0": {"hyper_stat": [2]}}}
        self.seed_today_cached()
        self.live.update({"ability": 1, "item": 2})  # 적지 않은 항목은 다르더라도 무시
        self.collect()
        self.assertEqual(len(self.calls(*PRESET_PATHS, ocid="secret-0")), 3)  # 실행마다 받는 조회뿐, 확인용 추가 조회 없음
        self.assertEqual(self.saved()[TODAY]["boss_combat_power"], 45_410_000)

    def test_quoted_korean_toml_tables_reach_the_parser(self):
        # 실제 config.toml 값에는 의존하지 않고, 같은 모양의 TOML 문자열이 파서까지 전달되는지만 확인한다
        import tomllib
        cfg = tomllib.loads('''
[characters]
names = ["가나", "다라"]
auto_top = 3

[characters.boss_presets."가나"]
hyper_stat = [2]
ability = [2]
item = [1, 3]

[characters.boss_presets."다라"]
hyper_stat = [2]

[roster]
enabled = true
''')["characters"]
        result, log = self.parse(cfg.get("boss_presets"))
        self.assertEqual(log, "")
        self.assertEqual(result, {"가나": {"hyper_stat": [2], "ability": [2], "item": [1, 3]},
                                  "다라": {"hyper_stat": [2]}})
        self.assertEqual(cfg["names"], ["가나", "다라"])  # 기존 characters 설정과 함께 있어도 영향 없음


if __name__ == "__main__":
    unittest.main()
