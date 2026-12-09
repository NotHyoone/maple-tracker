"""보스 전투력 자동 계산(collector.bossestimate) 테스트. 가짜 클라이언트와 합성 응답만 쓰고 실제 data/·config.toml·네트워크를 쓰지 않습니다."""
import copy
import io
import json
import math
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

from collector import bossestimate, bosspower, characters, util
from collector.bosspower import BossPowerModel, estimate_boss_power
from collector.nexon import NexonError, NexonQuotaError
from test_bosspower import day, item, stat_response, HUNT_ITEMS

CLS = "아크메이지(불,독)"
TODAY = date(2026, 12, 9)
WANTED = {"hyper_stat": [1], "ability": [1], "item": [1, 3], "union": [1]}
HIGH, LOW = 0.62, 0.44  # 버프 없는 날 / 버프 있는 날의 식 비율


def far_ratios():
    """대상일에서 멀리 떨어진 저장 비율: 버프 날 둘, 버프 없는 날 하나(가까운 이웃의 HIGH와 묶임). 기준 비율이 확정되게 함"""
    return [(d(60), LOW), (d(61), LOW - 0.01), (d(62), HIGH - 0.01)]


def d(back: int) -> str:
    """오늘(2026-12-09)에서 back일 전 날짜"""
    return (TODAY - timedelta(days=back)).isoformat()


def make(ratio, shift=0, **kw):
    """식 비율이 ratio인 하루치 응답 8종. shift는 상태창 주스탯을 달리해 기준일마다 계산값이 다르게 만듭니다."""
    final = {"INT": 23474 + shift, **kw.pop("final", {})}
    one = day(kw.pop("applied", (2, 2, 2)), final=final, link_no=kw.pop("link_no", 2), union_no=kw.pop("union_no", 2),
              **kw)
    base = BossPowerModel(CLS, 280, {"x": one}, "x").observed_ratio("x")
    one["stat"] = stat_response(round(30_000_000 / base * ratio), final=final)
    return one


def oracle(days, ref, target, wanted=WANTED, applied_union=None):
    """같은 응답으로 bosspower를 직접 부른 기대값 (config 첫 번호, 없으면 그 날 적용 번호)"""
    model = BossPowerModel(CLS, 280, days, ref)
    applied = model.applied(target)
    setting = {"item": wanted["item"][0], "ability": wanted["ability"][0], "hyper_stat": wanted["hyper_stat"][0],
               "link": applied["link"], "union": wanted["union"][0] if "union" in wanted else applied["union"]}
    return model.estimate(target, setting)["value"]


class FakeApi:
    """character/* 날짜 조회를 합성 응답으로 돌려주는 가짜 클라이언트 (호출 기록, 하루 예산 흉내)"""

    def __init__(self, worlds: dict, budget=10**9, failures=None):
        self.worlds, self.budget, self.failures = worlds, budget, failures or {}
        self.log = []
        self.reverse = {path: key for key, path in bosspower.DAY_ENDPOINTS.items()}

    def remaining(self):
        return self.budget - len(self.log)

    def get(self, path, **params):
        self.log.append((path, dict(params)))
        key, date_, ocid = self.reverse[path], params["date"], params["ocid"]
        failure = self.failures.get((ocid, date_, key)) or self.failures.get((ocid, date_, None))
        if failure:
            raise failure
        world = self.worlds[ocid] if ocid in self.worlds else self.worlds["*"]
        if date_ not in world:
            raise NexonError(f"HTTP 400 {path}: 없음")
        return copy.deepcopy(world[date_][key])

    def dates(self, ocid=None):
        return [p["date"] for _, p in self.log if ocid is None or p["ocid"] == ocid]


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        patch = mock.patch.object(characters, "HISTORY_FILL_DAYS", 30)
        patch.start()
        self.addCleanup(patch.stop)
        self.log = ""

    def entry(self, rows, name="캐릭터0", ocid="secret-0", wanted=None, cls=CLS, level=280, folder=None):
        """rows = {날짜: 추가 필드}. history.json은 임시 폴더에 쓴다"""
        history = [{"date": dt, "level": 280, "combat_power": 1, **extra} for dt, extra in sorted(rows.items())]
        path = (folder or self.root / util.safe_name(name)) / "history.json"
        util.write_json(path, history)
        return {"ocid": ocid, "name": name, "wanted": WANTED if wanted is None else wanted, "history": history,
                "path": path, "today": history[-1], "day_cache": {}, "class": cls, "level": level}

    def entry_from_disk(self):
        history = util.read_json(self.root / "캐릭터0" / "history.json")
        return {"ocid": "secret-0", "name": "캐릭터0", "wanted": WANTED, "history": history,
                "path": self.root / "캐릭터0" / "history.json", "today": history[-1], "day_cache": {},
                "class": CLS, "level": 280}

    def run_estimate(self, api, entries, reserve=0):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            try:
                bossestimate.estimate_boss_history(api, entries, TODAY, reserve)
            finally:
                self.log = out.getvalue()

    def saved(self, name="캐릭터0"):
        return {h["date"]: h for h in util.read_json(self.root / util.safe_name(name) / "history.json")}

    def ratio_file(self, name="캐릭터0"):
        return self.root / util.safe_name(name) / bossestimate.RATIO_FILE

    def write_ratios(self, ratios, name="캐릭터0"):
        util.write_json(self.ratio_file(name), {"ratios": [{"date": dt, "ratio": r} for dt, r in ratios]})

    def seed_baseline(self, name="캐릭터0", ratio=HIGH):
        """버프 날 둘과 버프 없는 날 둘의 비율이 저장된 상태 (각각 5% 안에 묶이고 서로 퍼져 있어 기준 비율이 확정됨)"""
        self.write_ratios([(d(40), LOW), (d(41), LOW - 0.01), (d(42), ratio), (d(43), ratio - 0.01)], name)

    @staticmethod
    def nulls(*backs, **extra):
        return {d(b): {"boss_combat_power": None, **extra} for b in backs}


class BuffJudgementTest(Base):
    def test_threshold_boundary_is_inclusive(self):
        baseline = 0.62
        edge = bossestimate.BUFF_FACTOR * baseline
        self.assertTrue(bossestimate.is_buff_free(edge, baseline))
        self.assertFalse(bossestimate.is_buff_free(math.nextafter(edge, 0), baseline))
        self.assertTrue(bossestimate.is_buff_free(0.62, baseline))
        self.assertFalse(bossestimate.is_buff_free(0.44, baseline))

    def test_buff_day_is_not_a_reference_and_buff_free_day_is_itself(self):
        self.seed_baseline()
        worlds = {"*": {d(1): make(LOW), d(2): make(HIGH, 10)}}
        days = {k: {**v} for k, v in worlds["*"].items()}
        api = FakeApi(worlds)
        entry = self.entry(self.nulls(1, 2))
        self.run_estimate(api, [entry])
        saved = self.saved()
        self.assertEqual(saved[d(2)]["boss_power_estimate"], oracle(days, d(2), d(2)))
        self.assertIn("그 날 자신", self.log)
        self.assertEqual(saved[d(1)]["boss_power_estimate"], oracle(days, d(2), d(1)))  # 버프 날은 d(2)가 기준일

    def test_baseline_is_the_maximum_of_known_ratios(self):
        self.write_ratios([(d(20), 0.30), (d(21), 0.31), (d(22), 0.62), (d(23), 0.64)])  # 기준 0.64, 0.64 x 0.85 = 0.544
        api = FakeApi({"*": {d(1): make(0.50), d(2): make(0.60, 10)}})
        self.run_estimate(api, [self.entry(self.nulls(1, 2))])
        # 0.50은 0.544보다 낮아 버프 날, 0.60은 버프 없는 날
        self.assertIn(f"{d(1)} 보스 전투력 계산", self.log)
        self.assertIn(f"기준일 {d(2)})", self.log.split(f"{d(1)} 보스 전투력 계산")[1])

    def test_a_second_buff_free_day_fixes_a_baseline_that_was_set_too_low(self):
        def status(*values):
            return bossestimate.baseline_status({f"d{i}": v for i, v in enumerate(values)})
        self.assertEqual(status(LOW, LOW - 0.01, LOW + 0.01), (LOW + 0.01, None))  # 버프 날만 저장된 오염 상태는 미확정
        self.assertEqual(status(LOW, LOW - 0.01, HIGH), (LOW, None))  # 버프 없는 날 하루는 아직 이상치라 확정이 늦어짐
        self.assertEqual(status(LOW, LOW - 0.01, HIGH, HIGH - 0.01), (HIGH, "spread"))  # 둘이 되면 기준이 고쳐짐

    def test_one_buff_free_day_delays_confirmation_until_a_second_one_arrives(self):
        saved = [(d(40), LOW), (d(41), LOW - 0.01), (d(42), HIGH)]  # 버프 없는 날이 하루뿐
        self.write_ratios(saved)
        api = FakeApi({"*": {d(1): make(LOW, 5)}})
        self.run_estimate(api, [self.entry(self.nulls(1))])  # 이번 표본도 버프 날 -> 버프 없는 날은 여전히 하나라 미룸
        self.assertNotIn("boss_power_estimate", self.saved()[d(1)])
        self.assertIn("이상치로 보고 기준 비율에서 제외", self.log)
        self.write_ratios(saved)
        api = FakeApi({"*": {d(1): make(HIGH - 0.01, 5)}})
        self.run_estimate(api, [self.entry_from_disk()])  # 둘째 버프 없는 날이 들어오자 확정되고 계산됨
        self.assertIsInstance(self.saved()[d(1)]["boss_power_estimate"], int)
    def test_lone_high_outlier_does_not_become_the_baseline(self):
        self.seed_baseline()
        self.write_ratios([(d(40), LOW), (d(41), LOW - 0.01), (d(42), HIGH), (d(43), HIGH - 0.01), (d(44), 0.73)])
        api = FakeApi({"*": {d(1): make(HIGH, 5)}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIn(f"이상치로 보고 기준 비율에서 제외: {d(44)}", self.log)
        out = self.saved()[d(1)]["boss_power_estimate"]
        self.assertIsInstance(out, int)  # 0.62가 0.73 때문에 버프 날로 오판되지 않고 자기 자신이 기준일
        self.assertIn("그 날 자신", self.log)
        ratios = {r["date"] for r in util.read_json(self.ratio_file())["ratios"]}
        self.assertIn(d(44), ratios)  # 이상치도 저장은 유지

    def test_saved_real_loss_file_values_confirm_the_baseline_at_the_buff_free_cluster(self):
        saved = [{"date": "2026-11-30", "ratio": 0.4294}, {"date": "2026-12-01", "ratio": 0.6143},
                 {"date": "2026-12-02", "ratio": 0.4434}, {"date": "2026-12-03", "ratio": 0.6234}]
        est = bossestimate.Estimator(CLS, {}, lambda date: 280, saved=saved)
        self.assertEqual(est.baseline, 0.6234)
        self.assertEqual(est.confirmed, "spread")
        self.assertEqual(est.outliers(), [])
        self.assertTrue(est.buff_free("2026-12-01"))
        self.assertFalse(est.buff_free("2026-12-02"))
    def test_baseline_status_rules(self):
        def status(*values):
            return bossestimate.baseline_status({f"2026-11-{i + 1:02d}": v for i, v in enumerate(values)})
        self.assertEqual(status(), (None, None))
        self.assertEqual(status(0.6), (None, None))  # 혼자뿐이면 묶인 값이 없음
        self.assertEqual(status(0.62, 0.61, 0.60), (0.62, None))  # 퍼짐이 없고 7일 미만
        self.assertEqual(status(0.62, 0.44), (None, None))  # 서로 5% 밖이면 둘 다 이상치
        self.assertEqual(status(0.62, 0.62 * 0.95), (0.62, None))  # 5% 경계는 묶임
        self.assertEqual(status(0.62, math.nextafter(0.62 * 0.95, 0)), (None, None))
        self.assertEqual(status(0.62, 0.61, 0.44, 0.43), (0.62, "spread"))
        edge = 0.62 * bossestimate.BUFF_FACTOR  # 묶인 값끼리의 퍼짐 경계 (최솟값이 정확히 0.85배면 퍼짐이 아님)
        self.assertEqual(status(0.62, 0.61, edge, edge * 1.01), (0.62, None))
        self.assertEqual(status(0.62, 0.61, math.nextafter(edge, 0), math.nextafter(edge, 0) * 1.01), (0.62, "spread"))
        self.assertEqual(status(*[0.62] * 6), (0.62, None))
        self.assertEqual(status(*[0.62 - i * 0.001 for i in range(7)])[1], "samples")  # 퍼짐 없이 7일
        self.assertEqual(status(*[0.62 - i * 0.001 for i in range(7)], 0.73)[0], 0.62)  # 높은 이상치는 기준에서 빠짐

    def test_clustering_drops_lone_values_on_both_sides(self):
        ratios = {"a": 0.62, "b": 0.61, "c": 0.44, "d": 0.43, "e": 0.73, "f": 0.20}
        self.assertEqual(sorted(bossestimate.clustered(ratios)), ["a", "b", "c", "d"])
    def test_no_spread_and_few_samples_defers_and_saves_only_the_ratios(self):
        api = FakeApi({"*": {d(1): make(HIGH), d(2): make(HIGH, 10)}})
        self.run_estimate(api, [self.entry(self.nulls(1, 2))])
        self.assertIn("확정하지 못해", self.log)
        self.assertEqual(len(api.log), 16)  # 2일 x 8
        self.assertNotIn("boss_power_estimate", self.saved()[d(1)])
        self.assertEqual([r["date"] for r in util.read_json(self.ratio_file())["ratios"]], [d(2), d(1)])

    def test_all_buff_days_do_not_lock_the_baseline_and_known_days_are_not_fetched_again(self):
        world = {d(1): make(LOW), d(2): make(LOW, 5), d(3): make(LOW, 10), d(4): make(HIGH, 15),
                 d(5): make(LOW, 20), d(6): make(HIGH, 25)}
        rows = self.nulls(1, 2, 3, 4, 5, 6)
        api = FakeApi({"*": world})
        self.run_estimate(api, [self.entry(rows)])  # 1차: 버프 날만 조회됨 -> 확정 못 하고 미룸
        self.assertEqual(set(api.dates()), {d(1), d(2), d(3)})
        self.assertTrue(all("boss_power_estimate" not in h for h in self.saved().values()))
        api = FakeApi({"*": world})
        self.run_estimate(api, [self.entry_from_disk()])  # 2차: 비율을 아는 날은 건너뛰고 더 오래된 날을 조회
        self.assertEqual(set(api.dates()), {d(4), d(5), d(6)})
        self.assertEqual(len(api.log), 24)
        self.assertIn("기준 비율", self.log)
        saved = self.saved()
        self.assertTrue(all(isinstance(saved[d(i)]["boss_power_estimate"], int) for i in (4, 5, 6)))
        self.assertTrue(all("boss_power_estimate" not in saved[d(i)] for i in (1, 2, 3)))
        ratios = {r["date"]: r["ratio"] for r in util.read_json(self.ratio_file())["ratios"]}
        self.assertEqual(sorted(ratios), [d(i) for i in range(6, 0, -1)])  # 버프 여부와 무관하게 모두 저장

    def test_seven_days_without_spread_confirm_the_baseline(self):
        self.write_ratios([(d(20 + i), HIGH - i * 0.001) for i in range(6)])  # 퍼짐 없는 6일
        api = FakeApi({"*": {d(1): make(HIGH)}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIn("퍼짐 없이 7일 이상", self.log)
        self.assertIsInstance(self.saved()[d(1)]["boss_power_estimate"], int)

    def test_first_run_confirms_after_enough_samples_and_saves_all_ratios(self):
        world = {d(1): make(HIGH), d(2): make(HIGH - 0.01, 10), d(3): make(LOW, 20), d(4): make(LOW - 0.01, 30)}
        api = FakeApi({"*": world})
        self.run_estimate(api, [self.entry(self.nulls(1, 2, 3, 4))])  # 1차: 버프 날이 하나뿐이라 확정 전
        self.assertIn("확정하지 못해", self.log)
        self.assertIn("이상치로 보고 기준 비율에서 제외", self.log)
        self.assertTrue(all("boss_power_estimate" not in h for h in self.saved().values()))
        api = FakeApi({"*": world})
        self.run_estimate(api, [self.entry_from_disk()])  # 2차: 비율을 모르는 d(4)만 조회, 버프 날이 둘이 되어 확정
        self.assertEqual(set(api.dates()), {d(4), d(2)})  # 비율을 모르는 d(4)와, 기준일로 고른 가까운 d(2)만
        self.assertIn("기준 비율 0.6200 확정", self.log)
        saved = self.saved()
        self.assertIsInstance(saved[d(4)]["boss_power_estimate"], int)
        ratios = util.read_json(self.ratio_file())["ratios"]
        self.assertEqual([r["date"] for r in ratios], [d(4), d(3), d(2), d(1)])  # 버프 날도 포함, 날짜순
        self.assertTrue(all(set(r) == {"date", "ratio"} for r in ratios))
    def test_ratio_file_keeps_latest_thirty_ratios(self):
        self.write_ratios([(d(40 + i), 0.60 - (0.3 if i == 0 else 0)) for i in range(30)])
        api = FakeApi({"*": {d(1): make(HIGH)}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        ratios = util.read_json(self.ratio_file())["ratios"]
        self.assertEqual(len(ratios), 30)
        self.assertEqual(ratios[-1]["date"], d(1))
        self.assertNotIn(d(69), [r["date"] for r in ratios])  # 가장 오래된 날이 빠짐
        self.assertEqual(ratios, sorted(ratios, key=lambda r: r["date"]))
    def test_bad_ratio_file_is_treated_as_missing(self):
        for text in ("[", '"x"', '{"ratios": 3}', '{"ratios": [{"date": "2026-12-01", "ratio": true}]}',
                     '{"ratios": [{"date": "x", "ratio": 0.6}, {"date": "2026-12-01", "ratio": -1}]}',
                     '{"ratios": [{"date": "2026-12-01", "ratio": NaN}]}', "￾"):
            with self.subTest(text=text):
                path = self.root / "r.json"
                path.write_text(text, encoding="utf-8")
                self.assertEqual(bossestimate.load_ratios(path), [])
        self.assertEqual(bossestimate.load_ratios(self.root / "없음.json"), [])


class ReferenceDayTest(Base):
    def setUp(self):
        super().setUp()
        self.seed_baseline()

    def test_nearest_buff_free_day_among_fetched(self):
        days = {d(1): make(LOW), d(2): make(LOW, 5), d(3): make(HIGH, 10), d(5): make(HIGH, 20)}
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(1, 2, 3))])
        saved = self.saved()
        self.assertEqual(saved[d(1)]["boss_power_estimate"], oracle(days, d(3), d(1)))
        self.assertEqual(saved[d(2)]["boss_power_estimate"], oracle(days, d(3), d(2)))
        self.assertEqual(len(api.log), 24)  # 추가 조회 없음

    def test_tie_prefers_the_earlier_date(self):
        days = {d(2): make(LOW), d(1): make(HIGH, 10), d(3): make(HIGH, 20)}  # d(2)에서 d(1)·d(3)이 같은 거리
        self.write_ratios([(d(1), HIGH), (d(3), HIGH), *far_ratios()])
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(1, 2, 3))])
        saved = self.saved()
        self.assertEqual(saved[d(2)]["boss_power_estimate"], oracle(days, d(3), d(2)))
        self.assertNotEqual(saved[d(2)]["boss_power_estimate"], oracle(days, d(1), d(2)))
        self.assertEqual(len(api.log), 24)  # d(3)은 기준일로 한 번 조회하고 대상일로는 다시 조회하지 않음
    def test_extra_lookup_goes_before_then_after_and_stops_when_found(self):
        days = {d(5): make(LOW), d(6): make(LOW, 5), d(4): make(HIGH, 10), d(7): make(HIGH, 20)}
        api = FakeApi({"*": days})
        entry = self.entry({**self.nulls(5), d(4): {}, d(6): {}, d(7): {}})
        self.run_estimate(api, [entry])
        self.assertEqual(api.dates(), [d(5)] * 8 + [d(6)] * 8 + [d(4)] * 8)  # 앞(d(6)) -> 뒤(d(4)) 순서, 찾으면 멈춤
        self.assertEqual(self.saved()[d(5)]["boss_power_estimate"], oracle(days, d(4), d(5)))
        self.assertIn(f"기준일 {d(4)}", self.log)

    def test_extra_lookup_never_touches_today_and_defers_while_a_neighbor_is_today(self):
        days = {d(i): make(LOW, i) for i in range(1, 8)}
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        # 앞 3일(d(2)~d(4))만 조회하고 오늘(d(0))은 건너뜀. 뒤 이웃이 오늘이라 없다고 확정하지 못해 미룸
        self.assertEqual(api.dates(), [d(1)] * 8 + [d(2)] * 8 + [d(3)] * 8 + [d(4)] * 8)
        self.assertNotIn("boss_power_estimate", self.saved()[d(1)])
        self.assertIn("아직 조회할 수 없음", self.log)
        self.assertFalse(any(p["date"] >= TODAY.isoformat() for _, p in api.log))

    def test_repeated_runs_with_the_same_information_make_no_calls(self):
        days = {d(i): make(LOW, i) for i in range(1, 8)}
        first = FakeApi({"*": days})
        self.run_estimate(first, [self.entry(self.nulls(1))])
        self.assertEqual(len(first.log), 32)
        second = FakeApi({"*": days})
        self.run_estimate(second, [self.entry_from_disk()])  # 대상일과 앞 이웃의 비율을 이미 알고 오늘만 모름
        self.assertEqual(second.log, [])
        self.assertNotIn("boss_power_estimate", self.saved()[d(1)])
        third = FakeApi({"*": days})
        self.run_estimate(third, [self.entry_from_disk()])
        self.assertEqual(third.log, [])

    def test_no_buff_free_day_within_three_days_stores_null_after_learning_all_neighbors(self):
        days = {d(i): make(LOW, i) for i in range(2, 9)}  # d(5) 앞뒤 3일(d(2)~d(8))이 모두 버프 날
        first = FakeApi({"*": days})
        self.run_estimate(first, [self.entry(self.nulls(5))])
        self.assertEqual(set(first.dates()), {d(4), d(5), d(6), d(7)})  # 대상 + 추가 3일, 아직 미확정
        self.assertNotIn("boss_power_estimate", self.saved()[d(5)])
        second = FakeApi({"*": days})
        self.run_estimate(second, [self.entry_from_disk()])  # 대상일은 이미 알아 조회 없이, 남은 이웃 3일만 조회
        self.assertEqual(set(second.dates()), {d(2), d(3), d(8)})
        self.assertEqual(len(second.log), 24)
        self.assertIn("boss_power_estimate", self.saved()[d(5)])
        self.assertIsNone(self.saved()[d(5)]["boss_power_estimate"])
        self.assertIn("기준일 없음", self.log)
        third = FakeApi({"*": days})
        self.run_estimate(third, [self.entry_from_disk()])
        self.assertEqual(third.log, [])

    def test_all_neighbors_known_stores_null_without_any_call(self):
        self.write_ratios([(d(i), LOW + i * 0.0001) for i in (2, 3, 4, 5, 6, 7, 8)] + [(d(40), HIGH), (d(41), HIGH - 0.01)])
        api = FakeApi({"*": {}})
        self.run_estimate(api, [self.entry(self.nulls(5))])
        self.assertEqual(api.log, [])
        self.assertIsNone(self.saved()[d(5)]["boss_power_estimate"])
        self.assertIn("기준일 없음", self.log)

    def test_known_buff_free_neighbor_is_the_only_day_fetched_besides_the_target(self):
        self.write_ratios([(d(40), LOW), (d(4), HIGH), (d(3), LOW), (d(41), HIGH)])
        days = {d(5): make(LOW), d(4): make(HIGH, 10)}
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(5))])
        self.assertEqual(api.dates(), [d(5)] * 8 + [d(4)] * 8)
        self.assertEqual(self.saved()[d(5)]["boss_power_estimate"], oracle(days, d(4), d(5)))

    def test_reference_that_cannot_be_computed_moves_on_to_the_next_candidate(self):
        bad_items = [*HUNT_ITEMS[:-1], item("훈장", "사냥 훈장", potential_option_1="처음 보는 문구 +77")]
        days = {d(2): make(LOW), d(3): make(HIGH, 10, hunt_items=bad_items), d(1): make(HIGH, 20)}
        self.write_ratios([(d(3), HIGH), (d(1), HIGH), *far_ratios()])
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(2))])
        # 같은 거리에서 이른 날짜(d(3))를 먼저 시도하지만 그 날의 모르는 문구 때문에 못 해, d(1)로 넘어감
        self.assertEqual(api.dates(), [d(2)] * 8 + [d(3)] * 8 + [d(1)] * 8)
        self.assertEqual(self.saved()[d(2)]["boss_power_estimate"], oracle(days, d(1), d(2)))

    def test_all_references_failing_for_their_own_reasons_defers(self):
        bad_items = [*HUNT_ITEMS[:-1], item("훈장", "사냥 훈장", potential_option_1="처음 보는 문구 +77")]
        days = {d(2): make(LOW), d(3): make(HIGH, 10, hunt_items=bad_items), d(1): make(LOW, 1),
                d(4): make(LOW, 4), d(5): make(LOW, 5)}
        self.write_ratios([(d(3), HIGH), *far_ratios()])
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(2))])
        self.assertNotIn("boss_power_estimate", self.saved()[d(2)])  # 저장하지 않고 미룸
        self.assertIn("기준일", self.log)

    def test_target_own_problem_is_null_even_though_references_exist(self):
        bad_items = [*HUNT_ITEMS[:-1], item("훈장", "사냥 훈장", potential_option_1="처음 보는 문구 +77")]
        days = {d(2): make(LOW, hunt_items=bad_items), d(1): make(HIGH, 10)}
        self.write_ratios([(d(1), HIGH), *far_ratios()])
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(2))])
        self.assertIsNone(self.saved()[d(2)]["boss_power_estimate"])
        self.assertIn("모르는 문구", self.log)
        self.assertIn("계산 불가(", self.log)
    def test_extra_days_are_shared_across_targets_and_capped_per_run(self):
        days = {d(i): make(LOW, i) for i in range(1, 12)}
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(1, 6))])
        extra = {p["date"] for _, p in api.log} - {d(1), d(6)}
        self.assertEqual(len(extra), 3)  # 대상일 2개의 추가 조회를 합쳐 3일

    def test_neighbor_lookup_errors_skip_that_day_only_and_the_target_loop_goes_on(self):
        days = {d(1): make(LOW), d(2): make(LOW, 5), d(8): make(HIGH, 9)}
        api = FakeApi({"*": days}, failures={("secret-0", d(3), "stat"): NexonError("HTTP 400 ocid=secret-0")})
        self.run_estimate(api, [self.entry(self.nulls(1, 8))])
        saved = self.saved()
        self.assertNotIn("boss_power_estimate", saved[d(1)])  # 이웃을 모르는 채라 미룸 (오늘도 이웃)
        self.assertIsInstance(saved[d(8)]["boss_power_estimate"], int)  # 뒤 대상은 계속 처리
        self.assertNotIn("조회 실패", self.log)
        self.assertNotIn("secret-0", self.log)
        self.assertEqual(sum(1 for _, p in api.log if p["date"] == d(3)), 1)  # 실패한 이웃은 첫 호출만

    def test_target_lookup_error_still_stops_the_character(self):
        api = FakeApi({"*": {d(1): make(LOW)}}, failures={("secret-0", d(1), "stat"): NexonError("HTTP 500")})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIn("조회 실패", self.log)
        self.assertNotIn("boss_power_estimate", self.saved()[d(1)])

    def test_failed_neighbor_lookups_defer_and_cost_one_call_each(self):
        # d(5)의 이웃은 d(4) d(6) d(3) ... 순으로 조회하는데 모두 HTTP 400. 한도(3일)가 있어 실행을 거듭하며 같은 날만 시도함
        api = FakeApi({"*": {d(5): make(LOW)}})
        self.run_estimate(api, [self.entry(self.nulls(5))])
        self.assertEqual(len(api.log), 8 + 3)  # 대상 8회 + 실패한 이웃 3일 x 1회
        self.assertNotIn("boss_power_estimate", self.saved()[d(5)])
        self.assertIn("아직 조회할 수 없음", self.log)

    def test_transient_error_on_the_last_unknown_neighbor_does_not_freeze_null(self):
        # d(5) 앞뒤 3일 중 d(6)만 비율을 모르고 나머지는 모두 버프 날. d(6) 조회가 일시 오류(HTTP 503)면 미루고,
        # 다음 실행에서 정상 응답이 오면 d(6)을 기준일로 계산함
        self.write_ratios([(d(i), LOW + i * 0.0001) for i in (2, 3, 4, 7, 8)] + [(d(61), HIGH), (d(62), HIGH - 0.01)])
        days = {d(5): make(LOW), d(6): make(HIGH, 10)}
        first = FakeApi({"*": days}, failures={("secret-0", d(6), "stat"): NexonError("HTTP 503 character/stat")})
        self.run_estimate(first, [self.entry(self.nulls(5))])
        self.assertNotIn("boss_power_estimate", self.saved()[d(5)])
        self.assertNotIn("기준일 없음", self.log)
        second = FakeApi({"*": days})
        self.run_estimate(second, [self.entry_from_disk()])
        self.assertEqual(self.saved()[d(5)]["boss_power_estimate"], oracle(days, d(6), d(5)))

    def test_known_buff_free_neighbor_that_cannot_be_fetched_is_retried_not_nulled(self):
        self.write_ratios([(d(4), HIGH), *far_ratios()])
        api = FakeApi({"*": {d(5): make(LOW)}})  # d(4)는 비율을 알지만 조회가 안 됨
        self.run_estimate(api, [self.entry(self.nulls(5))])
        self.assertNotIn("boss_power_estimate", self.saved()[d(5)])  # 일시 오류일 수 있어 null로 굳히지 않음


class ReferenceFailureTest(Base):
    def setUp(self):
        super().setUp()
        self.bad_items = [*HUNT_ITEMS[:-1], item("훈장", "사냥 훈장", potential_option_1="처음 보는 문구 +77")]

    def test_only_buff_free_neighbor_failing_for_its_own_reasons_stores_null_and_then_stops_calling(self):
        # d(5) 앞뒤 3일(d(2)~d(8))의 비율을 모두 알고 버프 없는 날은 d(6) 하나인데 그 날은 기준일로 계산할 수 없음
        self.write_ratios([(d(i), LOW + i * 0.0001) for i in (2, 3, 4, 7, 8)] + [(d(6), HIGH), (d(61), HIGH - 0.01),
                                                                                  (d(62), LOW), (d(63), LOW - 0.01)])
        days = {d(5): make(LOW), d(6): make(HIGH, 10, hunt_items=self.bad_items)}
        first = FakeApi({"*": days})
        self.run_estimate(first, [self.entry(self.nulls(5))])
        self.assertEqual(first.dates(), [d(5)] * 8 + [d(6)] * 8)
        self.assertIn("boss_power_estimate", self.saved()[d(5)])
        self.assertIsNone(self.saved()[d(5)]["boss_power_estimate"])
        self.assertIn("기준일 없음", self.log)
        second = FakeApi({"*": days})
        self.run_estimate(second, [self.entry_from_disk()])
        self.assertEqual(second.log, [])  # 연속 실행에서 호출 0

    def test_candidates_are_never_farther_than_three_days_even_without_extra_budget(self):
        known = [{"date": d(60), "ratio": LOW}, {"date": d(61), "ratio": LOW - 0.01},
                 {"date": d(62), "ratio": HIGH}, {"date": d(63), "ratio": HIGH - 0.01}]

        def estimator(days):
            est = bossestimate.Estimator(CLS, days, lambda date: 280, fetch=lambda date: None,
                                         today=TODAY.isoformat(), saved=known, max_extra=0)
            for date in days:
                est.learn(date)
            return est
        far = estimator({d(10): make(LOW), d(4): make(HIGH, 10)})  # 6일 떨어진 d(4)는 응답이 있고 버프 없는 날
        self.assertTrue(far.buff_free(d(4)))
        self.assertEqual(far._next_reference(d(10), set(), set()), (None, False))
        self.assertEqual(far.compute(d(10), wanted=WANTED)["state"], "defer")
        near = estimator({d(10): make(LOW), d(8): make(HIGH, 10)})  # 3일 안이면 추가 조회 한도가 없어도 응답이 있는 날은 씀
        self.assertEqual(near._next_reference(d(10), set(), set()), (d(8) if near.buff_free(d(8)) else None, False))
        self.assertTrue(near.buff_free(d(8)))


class StorageRuleTest(Base):
    def setUp(self):
        super().setUp()
        self.seed_baseline()

    def test_value_is_an_int_and_existing_fields_are_untouched(self):
        api = FakeApi({"*": {d(1): make(HIGH)}})
        entry = self.entry({**self.nulls(1, extra_field="그대로"), d(0): {"boss_combat_power": None}})
        before = copy.deepcopy(entry["history"])
        self.run_estimate(api, [entry])
        saved = self.saved()
        self.assertIsInstance(saved[d(1)]["boss_power_estimate"], int)
        self.assertNotIsInstance(saved[d(1)]["boss_power_estimate"], bool)
        for old in before:
            self.assertEqual({k: v for k, v in saved[old["date"]].items() if k != "boss_power_estimate"}, old)

    def test_measured_days_today_and_already_estimated_days_are_skipped(self):
        api = FakeApi({"*": {d(1): make(HIGH)}})
        entry = self.entry({d(0): {"boss_combat_power": None}, d(1): {"boss_combat_power": 45_000_000},
                            d(2): {}, d(3): {"boss_combat_power": None, "boss_power_estimate": 40_000_000},
                            d(4): {"boss_combat_power": None, "boss_power_estimate": None}})
        self.run_estimate(api, [entry])
        self.assertEqual(api.log, [])
        saved = self.saved()
        self.assertEqual(saved[d(1)]["boss_combat_power"], 45_000_000)
        self.assertNotIn("boss_power_estimate", saved[d(1)])
        self.assertNotIn("boss_power_estimate", saved[d(0)])
        self.assertEqual(saved[d(3)]["boss_power_estimate"], 40_000_000)
        self.assertIsNone(saved[d(4)]["boss_power_estimate"])

    def test_at_most_three_target_days_latest_first(self):
        api = FakeApi({"*": {d(i): make(HIGH, i) for i in range(1, 7)}})
        self.run_estimate(api, [self.entry(self.nulls(1, 2, 3, 4, 5))])
        saved = self.saved()
        self.assertEqual([i for i in range(1, 6) if "boss_power_estimate" in saved[d(i)]], [1, 2, 3])
        self.assertEqual(len(api.log), 24)

    def test_window_is_thirty_days_from_yesterday(self):
        api = FakeApi({"*": {d(i): make(HIGH, i) for i in range(1, 40)}})
        self.run_estimate(api, [self.entry(self.nulls(30, 31))])
        saved = self.saved()
        self.assertIn("boss_power_estimate", saved[d(30)])
        self.assertNotIn("boss_power_estimate", saved[d(31)])

    def test_unsupported_class_stores_null_without_any_call(self):
        api = FakeApi({"*": {}})
        self.run_estimate(api, [self.entry(self.nulls(1, 2), cls="제논")])
        self.assertEqual(api.log, [])
        saved = self.saved()
        self.assertTrue(all("boss_power_estimate" in saved[d(i)] and saved[d(i)]["boss_power_estimate"] is None
                            for i in (1, 2)))
        self.assertIn("제논", self.log)

    def test_unknown_phrase_stores_null_and_logs_reason(self):
        bad = [*HUNT_ITEMS[:-1], item("훈장", "사냥 훈장", potential_option_1="처음 보는 문구 +77")]
        api = FakeApi({"*": {d(1): make(HIGH, hunt_items=bad)}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        saved = self.saved()
        self.assertIn("boss_power_estimate", saved[d(1)])
        self.assertIsNone(saved[d(1)]["boss_power_estimate"])
        self.assertIn("계산 불가(", self.log)
        self.assertIn("모르는 문구", self.log)
        self.run_estimate(FakeApi({"*": {}}), [self.entry_from_disk()])  # 다시 시도하지 않음
        self.assertEqual(self.log, "")

    def test_unsupported_main_stat_from_todays_stat_stores_null_for_every_pending_day_without_calls(self):
        api = FakeApi({"*": {}})
        entry = self.entry(self.nulls(1, 2, 3, 4, 5))
        entry["stat"] = stat_response(1, final={"AP 배분 STR": 1453}, ap_int=4)  # 주스탯 STR
        self.run_estimate(api, [entry])
        self.assertEqual(api.log, [])
        saved = self.saved()
        self.assertTrue(all("boss_power_estimate" in saved[d(i)] and saved[d(i)]["boss_power_estimate"] is None
                            for i in range(1, 6)))
        self.assertIn("주스탯 STR", self.log)

    def test_unreadable_todays_stat_does_not_decide_anything(self):
        self.seed_baseline()
        cases = {"빈 final_stat": {"final_stat": []}, "AP 동률": stat_response(30_000_000, ap_int=4),
                 "전투력 0": stat_response(0, final={"AP 배분 STR": 1453}, ap_int=4), "목록 아님": [],
                 "문자열": "x", "stat 없음": None}
        for label, stat in cases.items():
            with self.subTest(label):
                api = FakeApi({"*": {d(1): make(HIGH)}})
                entry = self.entry(self.nulls(1))
                entry["stat"] = stat
                self.run_estimate(api, [entry])
                self.assertIsInstance(self.saved()[d(1)]["boss_power_estimate"], int)  # 날짜별 경로가 계산함
                self.assertEqual(len(api.log), 8)

    def test_job_problem_decides_only_two_things(self):
        problem = bossestimate.job_problem
        self.assertIn("제논", problem("제논", None))
        self.assertIn("주스탯 LUK", problem("나이트로드", stat_response(1, final={"AP 배분 LUK": 1500}, ap_int=4)))
        self.assertIsNone(problem("아크메이지(불,독)", stat_response(30_000_000)))  # INT 주스탯
        self.assertIsNone(problem("보우마스터", stat_response(1, final={"AP 배분 DEX": 1500}, ap_int=4)))
        for stat in (None, {}, {"final_stat": []}, stat_response(30_000_000, ap_int=4), "x"):
            self.assertIsNone(problem("직업", stat))
    def test_target_ratio_that_cannot_be_computed_is_null_even_when_baseline_is_unconfirmed(self):
        ambiguous = make(HIGH)
        ambiguous["stat"] = stat_response(30_000_000, ap_int=4)  # 그 날 상태창은 주스탯을 정할 수 없음 (오늘 상태창은 모름)
        api = FakeApi({"*": {d(1): ambiguous}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIsNone(self.saved()[d(1)]["boss_power_estimate"])
        self.assertIn("계산 불가(", self.log)
        self.assertEqual(len(api.log), 8)
    def test_unexpected_data_error_stores_null_and_logs_it_as_a_format_error(self):
        api = FakeApi({"*": {d(1): make(HIGH)}})
        with mock.patch.object(BossPowerModel, "estimate", side_effect=KeyError("final_stat")):
            self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIsNone(self.saved()[d(1)]["boss_power_estimate"])
        self.assertIn("응답 형식 오류(KeyError", self.log)
        self.assertNotIn("계산 불가(", self.log)

    def test_known_problem_in_a_response_is_logged_as_cannot_compute(self):
        broken = make(HIGH)
        broken["item"] = {"preset_no": 2, "item_equipment": [None, 5]}
        api = FakeApi({"*": {d(1): broken}})
        self.run_estimate(api, [self.entry(self.nulls(1))])
        self.assertIsNone(self.saved()[d(1)]["boss_power_estimate"])
        self.assertIn("계산 불가(", self.log)

    def test_setting_uses_first_listed_numbers_and_falls_back_to_applied(self):
        applied = {"item": 3, "ability": 2, "hyper_stat": 2, "link": 2, "union": 2}
        self.assertEqual(bossestimate.Estimator.boss_setting(WANTED, applied),
                         {"item": 1, "ability": 1, "hyper_stat": 1, "link": 2, "union": 1})
        self.assertEqual(bossestimate.Estimator.boss_setting({"hyper_stat": [5, 6]}, applied),
                         {"item": 3, "ability": 2, "hyper_stat": 5, "link": 2, "union": 2})

    def test_union_in_config_changes_the_value(self):
        days = {d(1): make(HIGH)}
        without = {k: v for k, v in WANTED.items() if k != "union"}
        self.run_estimate(FakeApi({"*": days}), [self.entry(self.nulls(1), wanted=WANTED)])
        with_union = self.saved()[d(1)]["boss_power_estimate"]
        self.assertEqual(with_union, oracle(days, d(1), d(1), WANTED))
        self.run_estimate(FakeApi({"*": days}), [self.entry(self.nulls(1), wanted=without)])
        self.assertEqual(self.saved()[d(1)]["boss_power_estimate"], oracle(days, d(1), d(1), without))
        self.assertNotEqual(with_union, oracle(days, d(1), d(1), without))

    def test_history_write_error_is_not_swallowed(self):
        api = FakeApi({"*": {d(1): make(HIGH)}})
        entry = self.entry(self.nulls(1))
        with mock.patch.object(bossestimate, "write_json", side_effect=OSError("디스크 오류")):
            with self.assertRaises(OSError):
                self.run_estimate(api, [entry])


class FailureTest(Base):
    def setUp(self):
        super().setUp()
        self.seed_baseline()
        self.seed_baseline("캐릭터1")

    def two(self, **kwargs):
        worlds = {"secret-0": {d(1): make(HIGH)}, "secret-1": {d(1): make(HIGH, 5)}}
        return FakeApi(worlds, **kwargs), [self.entry(self.nulls(1), "캐릭터0", "secret-0"),
                                           self.entry(self.nulls(1), "캐릭터1", "secret-1")]

    def test_quota_stops_everything_but_keeps_what_was_computed(self):
        api, entries = self.two(failures={("secret-1", d(1), "item"): NexonQuotaError("HTTP 429")})
        self.run_estimate(api, entries)
        self.assertIsInstance(self.saved("캐릭터0")[d(1)]["boss_power_estimate"], int)
        self.assertNotIn("boss_power_estimate", self.saved("캐릭터1")[d(1)])
        self.assertIn("호출 한도 초과", self.log)

    def test_quota_on_first_character_skips_the_second(self):
        api, entries = self.two(failures={("secret-0", d(1), "stat"): NexonQuotaError("HTTP 429")})
        self.run_estimate(api, entries)
        self.assertEqual(api.dates("secret-1"), [])
        self.assertNotIn("boss_power_estimate", self.saved("캐릭터0")[d(1)])

    def test_connection_error_stops_only_that_character(self):
        api, entries = self.two(failures={("secret-0", d(1), "symbol"): OSError("연결 끊김 secret-0")})
        self.run_estimate(api, entries)
        self.assertNotIn("boss_power_estimate", self.saved("캐릭터0")[d(1)])
        self.assertIsInstance(self.saved("캐릭터1")[d(1)]["boss_power_estimate"], int)
        self.assertNotIn("secret-0", self.log)
        self.assertIn("***", self.log)

    def test_bad_json_error_stops_only_that_character(self):
        api, entries = self.two(failures={("secret-0", d(1), None): ValueError("빈 본문")})
        self.run_estimate(api, entries)
        self.assertNotIn("boss_power_estimate", self.saved("캐릭터0")[d(1)])
        self.assertIsInstance(self.saved("캐릭터1")[d(1)]["boss_power_estimate"], int)

    def test_budget_shortage_is_not_an_exception_and_keeps_data(self):
        api, entries = self.two(budget=12)  # 첫 캐릭터 8회 후 남은 4회 < 8
        self.run_estimate(api, entries)
        self.assertIsInstance(self.saved("캐릭터0")[d(1)]["boss_power_estimate"], int)
        self.assertNotIn("boss_power_estimate", self.saved("캐릭터1")[d(1)])
        self.assertEqual(len(api.log), 8)  # 모자라면 하나도 부르지 않음
        self.assertIn("예산 부족", self.log)

    def test_reserve_is_respected(self):
        api, entries = self.two(budget=20)
        self.run_estimate(api, entries, reserve=13)  # 20 - 13 = 7 < 8
        self.assertEqual(api.log, [])
        self.run_estimate(api, entries, reserve=12)  # 8회 가능 (첫 캐릭터만)
        self.assertEqual(len(api.log), 8)

    def test_today_data_is_preserved_when_stopped(self):
        api, entries = self.two(failures={("secret-1", d(1), "stat"): NexonQuotaError("HTTP 429")})
        entries[1]["history"].append({"date": TODAY.isoformat(), "level": 280, "combat_power": 5,
                                      "boss_combat_power": 44_000_000})
        util.write_json(entries[1]["path"], entries[1]["history"])
        self.run_estimate(api, entries)
        self.assertEqual(self.saved("캐릭터1")[TODAY.isoformat()]["boss_combat_power"], 44_000_000)


class CacheAndPrivacyTest(Base):
    def setUp(self):
        super().setUp()
        self.seed_baseline()

    def test_cached_responses_are_not_fetched_again(self):
        world = {d(1): make(HIGH)}
        api = FakeApi({"*": world})
        entry = self.entry(self.nulls(1))
        entry["day_cache"] = {d(1): {k: copy.deepcopy(world[d(1)][k]) for k in ("hyper_stat", "ability", "item")}}
        self.run_estimate(api, [entry])
        self.assertEqual(len(api.log), 5)
        self.assertEqual({path for path, _ in api.log},
                         {bosspower.DAY_ENDPOINTS[k] for k in bosspower.DAY_KEYS} - {
                             bosspower.DAY_ENDPOINTS[k] for k in ("hyper_stat", "ability", "item")})
        self.assertIsInstance(self.saved()[d(1)]["boss_power_estimate"], int)

    def test_cache_is_reused_between_targets_and_candidates(self):
        days = {d(1): make(LOW), d(2): make(HIGH, 5)}
        api = FakeApi({"*": days})
        self.run_estimate(api, [self.entry(self.nulls(1, 2))])
        self.assertEqual(len(api.log), 16)  # 대상 두 날만, 기준일은 이미 받은 응답을 재사용

    def test_raw_responses_are_not_written_and_ocid_never_appears(self):
        api = FakeApi({"*": {d(1): make(LOW), d(2): make(HIGH, 5)}},
                      failures={("secret-0", d(9), "stat"): NexonError("HTTP 500 character/stat?ocid=secret-0")})
        entry = self.entry({**self.nulls(1, 2), d(9): {"boss_combat_power": None}})
        self.run_estimate(api, [entry])
        self.assertNotIn("secret-0", self.log)
        for path in self.root.rglob("*"):
            if path.is_file():
                text = path.read_text(encoding="utf-8")
                self.assertNotIn("secret-0", text, path)
                self.assertNotIn("final_stat", text, path)
        names = sorted(p.name for p in (self.root / "캐릭터0").iterdir())
        self.assertEqual(names, [bossestimate.RATIO_FILE, "history.json"])
        self.assertEqual(set(json.loads(self.ratio_file().read_text(encoding="utf-8"))), {"ratios"})

    def test_characters_wrapper_delegates_lazily(self):
        with mock.patch.object(bossestimate, "estimate_boss_history") as inner:
            characters.estimate_boss_history("client", ["entries"], TODAY, 150)
        inner.assert_called_once_with("client", ["entries"], TODAY, 150)


class ContinuityTest(Base):
    def test_log_shows_difference_with_adjacent_measured_day(self):
        self.seed_baseline()
        api = FakeApi({"*": {d(2): make(HIGH)}})
        entry = self.entry({d(2): {"boss_combat_power": None}, d(1): {"boss_combat_power": 40_000_000}})
        self.run_estimate(api, [entry])
        value = self.saved()[d(2)]["boss_power_estimate"]
        self.assertIn(f"지속 확인: 계산 {d(2)} {value:,} / 측정 {d(1)} 40,000,000 "
                      f"({(value - 40_000_000) / 40_000_000 * 100:+.2f}%)", self.log)

    def test_no_line_without_adjacent_measurement(self):
        self.seed_baseline()
        api = FakeApi({"*": {d(3): make(HIGH)}})
        entry = self.entry({d(3): {"boss_combat_power": None}, d(1): {"boss_combat_power": 40_000_000}})
        self.run_estimate(api, [entry])
        self.assertNotIn("지속 확인", self.log)


class AutoReferenceDirectTest(unittest.TestCase):
    """--boss-check가 쓰는 방식: 이미 받은 응답만으로 조회 없이 기준일을 고름"""

    def test_without_fetch_function_never_looks_further_and_honors_exclude(self):
        days = {d(1): make(LOW), d(2): make(LOW, 5), d(3): make(HIGH, 10), d(4): make(HIGH, 20)}
        est = bossestimate.Estimator(CLS, days, lambda date: 280, saved=[])
        for date in days:
            est.learn(date)
        self.assertEqual(est.confirmed, "spread")
        self.assertEqual(est._next_reference(d(1), set(), set()), (d(3), False))
        self.assertEqual(est._next_reference(d(1), set(), {d(3)}), (d(4), False))  # 제외한 날은 후보가 아님
        self.assertEqual(est._next_reference(d(1), set(), {d(3), d(4)}), (None, False))  # 조회할 수 없으니 확정하지 않음
        only_low = bossestimate.Estimator(CLS, {d(1): make(LOW)}, lambda date: 280,
                                          saved=[{"date": d(9), "ratio": HIGH}])
        only_low.learn(d(1))
        self.assertEqual(only_low.compute(d(1), wanted=WANTED)["state"], "defer")


if __name__ == "__main__":
    unittest.main()
