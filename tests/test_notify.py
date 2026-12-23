import io
import json
import os
import tempfile
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from collector import notify, util

KST = timezone(timedelta(hours=9))
NOW = datetime(2026, 12, 10, 12, 0, tzinfo=KST)


def ev(nid, start_days, end_days, title="이벤트"):
    f = lambda d: (NOW + timedelta(days=d)).isoformat(timespec="minutes")
    return {"notice_id": nid, "title": f"{title}{nid}", "url": f"https://x/{nid}", "date_event_start": f(start_days),
            "date_event_end": f(end_days), "highlights": ["경험치 4배 쿠폰"], "thumbnail_url": None}


CFG = {"ending_days": [3, 1], "new_events": True}


def char(name, *history):
    return {"basic": {"character_name": name}, "history": list(history)}


WEEKLY_CHARS = [char("메이플", {"date": "2026-12-03", "level": 286}, {"date": "2026-12-10", "level": 287})]


class PlanTest(unittest.TestCase):
    def test_first_run_marks_existing_as_seen_but_alerts_ending(self):
        events = [ev(1, -10, 20), ev(2, -10, 2.5), ev(3, -10, 0.5)]
        todo, state = notify.plan(events, {}, CFG, NOW)
        kinds = sorted((e["notice_id"], k, key) for e, k, _, key in todo)
        # 새 이벤트 알림 없음, 2는 3일 기준, 3은 1일 기준 하나만 (3일 기준도 보낸 것으로 기록)
        self.assertEqual(kinds, [(2, "ending", "d3"), (3, "ending", "d1")])
        self.assertEqual(state["sent"]["3"], ["d1", "d3", "new"])

    def test_no_duplicates_and_next_threshold(self):
        events = [ev(2, -10, 2.5)]
        _, state = notify.plan(events, {}, CFG, NOW)
        todo, state = notify.plan(events, state, CFG, NOW + timedelta(hours=8))
        self.assertEqual(todo, [])
        todo, _ = notify.plan(events, state, CFG, NOW + timedelta(days=1.6))  # 0.9일 남음
        self.assertEqual([(k, key) for _, k, _, key in todo], [("ending", "d1")])

    def test_new_event_after_first_run(self):
        _, state = notify.plan([ev(1, -10, 20)], {}, CFG, NOW)
        todo, state = notify.plan([ev(1, -10, 20), ev(9, -0.1, 30)], state, CFG, NOW)
        self.assertEqual([(e["notice_id"], k) for e, k, _, _ in todo], [(9, "new")])
        # 아직 시작 안 한 이벤트는 새 이벤트로 알리지 않음
        todo, _ = notify.plan([ev(1, -10, 20), ev(9, -0.1, 30), ev(10, 2, 30)], state, CFG, NOW)
        self.assertEqual(todo, [])

    def test_ended_events_pruned(self):
        _, state = notify.plan([ev(1, -10, 20), ev(2, -10, 2)], {}, CFG, NOW)
        _, state = notify.plan([ev(1, -10, 20)], state, CFG, NOW)
        self.assertEqual(set(state["sent"]), {"1"})


class WeeklyTest(unittest.TestCase):
    def test_compares_latest_to_closest_record_at_least_seven_days_older(self):
        chars = [
            char("레벨 유지",
                 {"date": "2026-12-10", "level": 287, "exp_rate": 3.125, "combat_power": 140_000_000},
                 {"date": "2026-11-29", "level": 286},
                 {"date": "2026-12-05", "level": 287, "exp_rate": 2.5},
                 {"date": "2026-12-02", "level": 287, "exp_rate": 1.0, "combat_power": 37_000_000},
                 {"level": 300}),
            char("레벨 상승",
                 {"date": "2026-12-06", "level": 286, "exp_rate": 95.0, "combat_power": 40_000_000},
                 {"date": "2026-12-08", "level": 287},
                 {"date": "2026-12-10", "level": 287, "exp_rate": 2.0, "combat_power": 39_000_000}),
            char("기록 하나", {"date": "2026-12-10", "level": 200}),
            char("통계 없음", {"date": "2026-12-03"}, {"date": "2026-12-10"}),
        ]
        payload = notify.build_weekly(chars, {}, [], NOW)
        values = {e["title"]: e["fields"][0]["value"] for e in payload["embeds"]}
        self.assertEqual(values, {
            "레벨 유지": "12.02 → 12.10\n레벨 287\n경험치 +2.125%p\n전투력 +1.03억",
            "레벨 상승": "12.06 → 12.10\n레벨 286 → 287\n전투력 -100만",
            "통계 없음": "12.03 → 12.10\n변화 없음",
        })

    def test_omits_unchanged_and_rounded_zero_stats(self):
        for rate in (1.0, 1.0004, 0.9996):
            with self.subTest(rate=rate):
                chars = [char("메이플",
                              {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 12_000_000},
                              {"date": "2026-12-10", "level": 260, "exp_rate": rate, "combat_power": 12_000_000})]
                payload = notify.build_weekly(chars, {}, [], NOW)
                self.assertEqual(payload["embeds"][0]["fields"][0]["value"], "12.02 → 12.10\n변화 없음")

    def test_shows_unchanged_level_when_combat_power_changes(self):
        chars = [char("메이플",
                      {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 12_000_000},
                      {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 23_237_000})]
        payload = notify.build_weekly(chars, {}, [], NOW)
        self.assertEqual(payload["embeds"][0]["fields"][0]["value"], "12.02 → 12.10\n레벨 260\n전투력 +1,120만")

    def boss_summary(self, *history):
        payload = notify.build_weekly([char("메이플", *history)], {}, [], NOW)
        return payload["embeds"][0]["fields"][0]["value"]

    def test_boss_power_compares_boss_records_with_measured_dates(self):
        # 사냥 세팅 값(combat_power)은 무시하고 보스 세팅 기록끼리만 비교, 시작일(12.03) 이전 마지막 보스 기록이 기준
        value = self.boss_summary(
            {"date": "2026-11-25", "level": 260, "exp_rate": 1.0, "combat_power": 30_000_000, "boss_combat_power": 30_000_000},
            {"date": "2026-11-26", "level": 260, "exp_rate": 1.0, "combat_power": 31_000_000, "boss_combat_power": 34_210_000},
            {"date": "2026-11-30", "level": 260, "exp_rate": 1.0, "combat_power": 20_000_000, "boss_combat_power": None},
            {"date": "2026-12-03", "level": 260, "exp_rate": 1.0, "combat_power": 31_230_000},
            {"date": "2026-12-08", "level": 260, "exp_rate": 1.0, "combat_power": 20_000_000, "boss_combat_power": 45_410_000},
            {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 1_000_000},
        )
        self.assertEqual(value, "12.03 → 12.10\n레벨 260\n전투력(보스 세팅) +1,120만 (11.26 → 12.08)")

    def test_boss_power_includes_estimates_and_marks_them(self):
        base = {"level": 260, "exp_rate": 1.0, "combat_power": 1}
        cases = {
            "끝이 계산값": ([{"date": "2026-12-02", **base, "boss_combat_power": 40_000_000},
                          {"date": "2026-12-09", **base, "boss_combat_power": None, "boss_power_estimate": 41_000_000},
                          {"date": "2026-12-10", **base}], "전투력(보스 세팅) +100만 (12.02 → 12.09) (계산값 포함)"),
            "시작이 계산값": ([{"date": "2026-12-02", **base, "boss_combat_power": None, "boss_power_estimate": 40_000_000},
                           {"date": "2026-12-09", **base, "boss_combat_power": 41_000_000},
                           {"date": "2026-12-10", **base}], "전투력(보스 세팅) +100만 (12.02 → 12.09) (계산값 포함)"),
            "둘 다 측정값": ([{"date": "2026-12-02", **base, "boss_combat_power": 40_000_000},
                           {"date": "2026-12-09", **base, "boss_combat_power": 41_000_000, "boss_power_estimate": 99},
                           {"date": "2026-12-10", **base}], "전투력(보스 세팅) +100만 (12.02 → 12.09)"),  # 측정값 우선
            "가운데만 계산값": ([{"date": "2026-12-02", **base, "boss_combat_power": 40_000_000},
                            {"date": "2026-12-05", **base, "boss_combat_power": None, "boss_power_estimate": 70_000_000},
                            {"date": "2026-12-09", **base, "boss_combat_power": 41_000_000},
                            {"date": "2026-12-10", **base}], "전투력(보스 세팅) +100만 (12.02 → 12.09)"),
            "계산값만": ([{"date": "2026-12-02", **base, "boss_combat_power": None, "boss_power_estimate": 40_000_000},
                       {"date": "2026-12-09", **base, "boss_combat_power": None, "boss_power_estimate": 38_000_000},
                       {"date": "2026-12-10", **base}], "전투력(보스 세팅) -200만 (12.02 → 12.09) (계산값 포함)"),
        }
        for label, (history, expected) in cases.items():
            with self.subTest(label):
                self.assertEqual(self.boss_summary(*history), f"12.02 → 12.10\n레벨 260\n{expected}")

    def test_boss_power_ignores_null_and_non_number_estimates(self):
        value = self.boss_summary(
            {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 10_000_000,
             "boss_combat_power": None, "boss_power_estimate": None},
            {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 11_000_000,
             "boss_combat_power": None, "boss_power_estimate": True},
        )
        self.assertEqual(value, "12.02 → 12.10\n레벨 260\n전투력 +100만")  # 계산값이 없으면 기존 전체 기록 비교

    def test_boss_power_uses_first_boss_record_after_start_when_none_before(self):
        value = self.boss_summary(
            {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 1},
            {"date": "2026-12-05", "level": 260, "exp_rate": 1.0, "boss_combat_power": 40_000_000},
            {"date": "2026-12-09", "level": 260, "exp_rate": 1.0, "boss_combat_power": 39_000_000},
            {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 5},
        )
        self.assertEqual(value, "12.02 → 12.10\n레벨 260\n전투력(보스 세팅) -100만 (12.05 → 12.09)")

    def test_boss_power_omits_line_for_single_record_or_equal_values(self):
        base = {"level": 260, "exp_rate": 1.0}
        cases = {
            "one record": [{"date": "2026-12-02", **base, "combat_power": 1},
                           {"date": "2026-12-10", **base, "combat_power": 99, "boss_combat_power": 40_000_000}],
            "same value": [{"date": "2026-12-02", **base, "boss_combat_power": 40_000_000},
                           {"date": "2026-12-10", **base, "boss_combat_power": 40_000_000}],
            "old record only": [{"date": "2026-12-02", **base, "boss_combat_power": 40_000_000},
                                {"date": "2026-12-10", **base, "combat_power": 99}],
        }
        for label, history in cases.items():
            with self.subTest(label):
                self.assertEqual(self.boss_summary(*history), "12.02 → 12.10\n변화 없음")

    def test_boss_power_null_only_field_keeps_combat_power_comparison(self):
        value = self.boss_summary(
            {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 12_000_000, "boss_combat_power": None},
            {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 23_237_000, "boss_combat_power": None},
        )
        self.assertEqual(value, "12.02 → 12.10\n레벨 260\n전투력 +1,120만")

    def test_boss_power_ignores_non_numbers(self):
        value = self.boss_summary(
            {"date": "2026-12-02", "level": 260, "exp_rate": 1.0, "combat_power": 10_000_000, "boss_combat_power": True},
            {"date": "2026-12-10", "level": 260, "exp_rate": 1.0, "combat_power": 11_000_000, "boss_combat_power": "4000"},
        )
        self.assertEqual(value, "12.02 → 12.10\n레벨 260\n전투력 +100만")

    def test_formats_combat_power_delta(self):
        for delta, expected in [
            (0, "+0"), (9_999, "+9,999"), (10_000, "+1.00만"), (15_900, "+1.59만"), (15_950, "+1.60만"),
            (99_999, "+10.0만"), (9_995_000, "+1,000만"), (12_345_678, "+1,230만"), (99_995_000, "+1.00억"),
            (103_000_000, "+1.03억"), (-15_900, "-1.59만"),
        ]:
            with self.subTest(delta=delta):
                self.assertEqual(notify._format_power_delta(delta), expected)

    def test_includes_top_two_recommendations_and_first_two_todos(self):
        guides = {"메이플": {
            "recommendations": [
                {"score": 2, "category": "심볼", "title": "낮은 점수"},
                {"score": 4, "category": "경험치", "title": "두 번째 추천"},
                {"score": 5, "category": "헥사", "title": "첫 번째 추천"},
            ],
            "analysis": {"inner_todo": ["첫 할 일", "둘째 할 일", "셋째 할 일"]},
        }}
        payload = notify.build_weekly(WEEKLY_CHARS, guides, [], NOW)
        value = payload["embeds"][0]["fields"][0]["value"]
        self.assertEqual(value.splitlines()[3:], [
            "추천", "• 헥사 ★5 첫 번째 추천", "• 경험치 ★4 두 번째 추천", "", "할 일", "• 첫 할 일", "• 둘째 할 일",
        ])

    def test_deduplicates_only_todos_shown_for_earlier_characters(self):
        history = WEEKLY_CHARS[0]["history"]
        chars = [char("기록 하나", history[-1])]
        chars.extend(char(name, *history) for name in ("첫째", "둘째", "셋째", "넷째"))
        common = ["유니온 아티팩트 AP 배분", "챔피언 레벨 올리기"]
        guides = {
            "기록 하나": {"analysis": {"inner_todo": common}},
            "첫째": {"analysis": {"inner_todo": [*common, "첫째 할 일"]}},
            "둘째": {"analysis": {"inner_todo": [*common, "둘째 할 일"]}},
            "셋째": {"analysis": {"inner_todo": common}},
            "넷째": {"analysis": {"inner_todo": ["첫째 할 일"]}},
        }
        payload = notify.build_weekly(chars, guides, [], NOW)
        values = {e["title"]: e["fields"][0]["value"] for e in payload["embeds"]}
        summary = "12.03 → 12.10\n레벨 286 → 287"
        self.assertEqual(values, {
            "첫째": f"{summary}\n\n할 일\n• {common[0]}\n• {common[1]}",
            "둘째": f"{summary}\n\n할 일\n• 둘째 할 일",
            "셋째": summary,
            "넷째": f"{summary}\n\n할 일\n• 첫째 할 일",
        })

    def test_todo_cut_by_total_length_limit_can_appear_later(self):
        history = WEEKLY_CHARS[0]["history"]
        chars = [char(f"메이플{i}", *history) for i in range(8)]
        todo = "유니온 아티팩트 AP 배분"
        recommendation = {"score": 5, "category": "심볼", "title": "추" * 900}
        guides = {f"메이플{i}": {"recommendations": [recommendation]} for i in range(8) if i != 1}
        guides["메이플0"]["analysis"] = {"inner_todo": [todo]}
        guides["메이플1"] = {"analysis": {"inner_todo": [todo]}}

        first, second, *_ = notify.build_weekly(chars, guides, [], NOW)["embeds"]
        self.assertNotIn(todo, first["fields"][0]["value"])
        self.assertTrue(second["fields"][0]["value"].endswith(f"\n\n할 일\n• {todo}"))

    def test_includes_only_ongoing_events_ending_within_seven_days_in_order(self):
        events = [ev(7, -1, 7), ev(5, -1, 5), ev(2, -1, 2), ev(3, -1, 3), ev(1, -1, 0.5),
                  ev(8, -1, 7.01), ev(9, -1, -0.1), ev(10, 1, 2)]
        payload = notify.build_weekly([], {}, events, NOW)
        value = payload["embeds"][0]["fields"][0]["value"]
        self.assertEqual(value.splitlines(), ["D-0 이벤트1", "D-2 이벤트2", "D-3 이벤트3", "D-5 이벤트5", "D-7 이벤트7"])

        payload = notify.build_weekly([], {}, events + [ev(4, -1, 4)], NOW)
        value = payload["embeds"][0]["fields"][0]["value"]
        self.assertEqual(value.splitlines(), ["D-0 이벤트1", "D-2 이벤트2", "D-3 이벤트3", "D-4 이벤트4", "D-5 이벤트5"])

    def test_limits_embeds_and_field_lengths(self):
        chars = [char(f"메이플{i}", *WEEKLY_CHARS[0]["history"]) for i in range(notify.MAX_EMBEDS + 1)]
        guides = {c["basic"]["character_name"]: {"analysis": {"inner_todo": ["할" * 1200]}} for c in chars}
        payload = notify.build_weekly(chars[:1], guides, [], NOW)
        self.assertEqual(len(payload["embeds"][0]["fields"][0]["value"]), 1000)

        embeds = notify.build_weekly(chars, guides, [ev(1, -1, 1)], NOW)["embeds"]
        self.assertEqual(len(embeds), notify.MAX_EMBEDS)
        self.assertEqual(embeds[-1]["fields"][0]["value"], "D-1 이벤트1")
        self.assertLessEqual(sum(len(e["title"]) + len(f["name"]) + len(f["value"])
                                 for e in embeds for f in e["fields"]), 6000)

    def test_no_content_returns_none(self):
        self.assertIsNone(notify.build_weekly([char("기록 하나", {"date": "2026-12-10"})], {}, [ev(8, -1, 8)], NOW))


SEASON_NOW = datetime(2026, 12, 20, 12, 0, tzinfo=KST)
SEASON_RULES = {
    "season": {"world_prefix": "챌린저스", "start": "2026-12-17T09:00:00+09:00",
               "mission_end": "2027-03-17T23:59:00+09:00"},
    "boss": {"name": "힐데", "levels": [{"difficulty": "노멀", "level": 270}, {"difficulty": "하드", "level": 280},
                                      {"difficulty": "익스트림", "level": 285}]},
    "phases": [
        {"name": "1단계", "from": "2026-12-17", "to": "2026-12-31",
         "todos": ["첫째 할 일", "둘째 할 일", "셋째 할 일", "넷째 할 일"]},
        {"name": "2단계", "from": "2027-01-01", "to": "2027-01-31", "todos": ["다음 단계 할 일"]},
    ],
}


def season_char(world="챌린저스1", level=275):
    c = char("챌린저스캐", {"date": "2026-12-13", "level": level - 1}, {"date": "2026-12-20", "level": level})
    c["basic"]["world_name"] = world
    c["basic"]["character_level"] = level
    return c


class ChallengersWeeklyTest(unittest.TestCase):
    PLAIN = "12.13 → 12.20\n레벨 274 → 275"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def rules_file(self, rules=SEASON_RULES, text=None):
        path = self.dir / "challengers.json"
        path.write_text(text if text is not None else json.dumps(rules, ensure_ascii=False), encoding="utf-8")
        return path

    def summary(self, c, path, now=SEASON_NOW):
        return notify.build_weekly([c], {}, [], now, challengers_path=path)["embeds"][0]["fields"][0]["value"]

    def test_season_line_and_first_three_todos_for_challengers_character(self):
        value = self.summary(season_char(), self.rules_file())
        self.assertEqual(value, self.PLAIN + "\n\n챌린저스 시즌 D-87 · 1단계 · 힐데 다음 목표 하드 Lv.280"
                         "\n• 첫째 할 일\n• 둘째 할 일\n• 셋째 할 일")

    def test_phase_follows_today_and_season_boundaries_are_inclusive(self):
        path = self.rules_file()
        value = self.summary(season_char(), path, datetime(2027, 1, 1, 0, 30, tzinfo=KST))
        self.assertIn("챌린저스 시즌 D-75 · 2단계 · ", value)
        self.assertTrue(value.endswith("• 다음 단계 할 일"))
        self.assertIn("챌린저스 시즌 D-0", self.summary(season_char(), path, datetime(2027, 3, 17, 23, 0, tzinfo=KST)))
        self.assertIn("챌린저스 시즌 D-", self.summary(season_char(), path, datetime(2026, 12, 17, 9, 0, tzinfo=KST)))

    def test_no_phase_today_keeps_only_days_and_boss_target(self):
        rules = {**SEASON_RULES, "phases": [SEASON_RULES["phases"][1]]}
        value = self.summary(season_char(), self.rules_file(rules))
        self.assertEqual(value, self.PLAIN + "\n\n챌린저스 시즌 D-87 · 힐데 다음 목표 하드 Lv.280")

    def test_boss_target_is_first_level_above_character_or_omitted(self):
        path = self.rules_file()
        for level, expected in ((269, "노멀 Lv.270"), (270, "하드 Lv.280"), (279, "하드 Lv.280"), (280, "익스트림 Lv.285")):
            with self.subTest(level=level):
                self.assertIn(f"힐데 다음 목표 {expected}\n", self.summary(season_char(level=level), path) + "\n")
        for level in (285, 300):
            with self.subTest(level=level):
                self.assertNotIn("힐데", self.summary(season_char(level=level), path))
                self.assertIn("챌린저스 시즌 D-87 · 1단계\n• 첫째 할 일", self.summary(season_char(level=level), path))
        no_level = season_char()
        del no_level["basic"]["character_level"]
        self.assertNotIn("힐데", self.summary(no_level, path))

    def test_long_todos_are_shortened(self):
        rules = {**SEASON_RULES, "phases": [{"name": "1단계", "from": "2026-12-17", "to": "2026-12-31",
                                             "todos": ["가" * 40, "나" * 41, "다"]}]}
        lines = self.summary(season_char(), self.rules_file(rules)).splitlines()
        self.assertEqual(lines[-3:], ["• " + "가" * 40, "• " + "나" * 39 + "…", "• 다"])

    def phase_rules(self, todos):
        return {**SEASON_RULES, "phases": [{"name": "1단계", "from": "2026-12-17", "to": "2026-12-31", "todos": todos}]}

    def todo_lines(self, todos, c=None):
        value = self.summary(c or season_char(), self.rules_file(self.phase_rules(todos)))
        return [line[2:] for line in value.splitlines() if line.startswith("• ")]

    def test_done_level_todos_are_removed_before_picking_three(self):
        todos = [{"id": "a", "text": "Lv.270 달성", "level": 270}, "문자열 할 일", {"id": "b", "text": "객체 할 일"},
                 {"id": "c", "text": "Lv.275 달성", "level": 275}, {"id": "d", "text": "Lv.276 달성", "level": 276},
                 {"id": "e", "text": "넷째"}]
        self.assertEqual(self.todo_lines(todos), ["문자열 할 일", "객체 할 일", "Lv.276 달성"])
        self.assertEqual(self.todo_lines(todos, season_char(level=269)), ["Lv.270 달성", "문자열 할 일", "객체 할 일"])

    def test_unknown_level_keeps_level_todos(self):
        todos = [{"id": "a", "text": "Lv.270 달성", "level": 270}]
        for level in (None, "278", True):
            with self.subTest(level=level):
                c = season_char()
                c["basic"]["character_level"] = level
                self.assertEqual(self.todo_lines(todos, c), ["Lv.270 달성"])

    def test_non_integer_todo_level_is_ignored(self):
        todos = [{"text": "참", "level": True}, {"text": "문자", "level": "270"}, {"text": "없음", "level": None}]
        self.assertEqual(self.todo_lines(todos), ["참", "문자", "없음"])

    def test_broken_todo_items_are_skipped(self):
        todos = [None, 3, True, [], {}, "", {"id": "a"}, {"text": 5}, {"text": ""}, {"text": "정상"}]
        self.assertEqual(self.todo_lines(todos), ["정상"])
        for broken in ("x", {"text": "y"}, None):
            with self.subTest(todos=broken):
                self.assertEqual(self.todo_lines(broken), [])

    def test_field_stays_within_limit_with_season_text(self):
        rules = {**SEASON_RULES, "phases": [{"name": "1단계", "from": "2026-12-17", "to": "2026-12-31",
                                             "todos": ["할" * 500] * 3}]}
        c = season_char()
        guides = {"챌린저스캐": {"analysis": {"inner_todo": ["내실" * 300]},
                                "recommendations": [{"score": 5, "category": "심볼", "title": "추" * 900}]}}
        payload = notify.build_weekly([c], guides, [], SEASON_NOW, challengers_path=self.rules_file(rules))
        self.assertLessEqual(len(payload["embeds"][0]["fields"][0]["value"]), 1000)

    def test_other_characters_and_outside_season_are_unchanged(self):
        path = self.rules_file()
        no_world = season_char()
        del no_world["basic"]["world_name"]
        for label, c, now in (("스카니아", season_char("스카니아"), SEASON_NOW), ("월드 없음", no_world, SEASON_NOW),
                              ("접두만 비슷", season_char("루나챌린저스"), SEASON_NOW),
                              ("시즌 전", season_char(), datetime(2026, 12, 17, 8, 59, tzinfo=KST)),
                              ("시즌 후", season_char(), datetime(2027, 3, 18, 0, 0, tzinfo=KST))):
            with self.subTest(label):
                self.assertEqual(self.summary(c, path, now), self.PLAIN)

    def test_missing_or_broken_rules_skip_season_line_and_keep_report(self):
        broken = {
            "없음": self.dir / "없는파일.json",
            "JSON 오류": self.rules_file(text="{not json"),
            "목록": self.rules_file(["season"]),
            "season 없음": self.rules_file({"boss": SEASON_RULES["boss"]}),
            "season 형식 이상": self.rules_file({**SEASON_RULES, "season": {"world_prefix": "챌린저스", "start": "x"}}),
            "접두 없음": self.rules_file({**SEASON_RULES, "season": {**SEASON_RULES["season"], "world_prefix": ""}}),
        }
        for label, path in broken.items():
            with self.subTest(label), mock.patch("sys.stdout", new_callable=io.StringIO):
                self.assertIsNone(notify.load_challengers(path))
                self.assertEqual(self.summary(season_char(), path), self.PLAIN)

    def test_malformed_optional_parts_are_skipped(self):
        rules = {"season": SEASON_RULES["season"], "boss": "힐데", "phases": [None, {"from": "x"}, "1단계"]}
        value = self.summary(season_char(), self.rules_file(rules))
        self.assertEqual(value, self.PLAIN + "\n\n챌린저스 시즌 D-87")

    def test_naive_now_is_read_as_kst(self):
        value = self.summary(season_char(), self.rules_file(), datetime(2026, 12, 20, 12, 0))
        self.assertIn("챌린저스 시즌 D-87 · 1단계", value)

    def test_repo_rules_file_loads(self):
        rules = notify.load_challengers()
        self.assertIsNotNone(rules)
        self.assertEqual(rules["season"]["world_prefix"], "챌린저스")

    def test_repo_rules_send_level_todo_first_until_reached(self):
        def lines(level):
            value = self.summary(season_char(level=level), notify.CHALLENGERS_PATH)
            return [line[2:] for line in value.splitlines() if line.startswith("• ")]

        before, after = lines(262), lines(278)
        self.assertEqual(before[:2], ["Lv.270 달성", "힐데 노멀 격파"])
        self.assertEqual(len(before), 3)
        self.assertNotIn("Lv.270 달성", after)
        self.assertEqual(after[0], "힐데 노멀 격파")
        self.assertEqual(len(after), 3)
        self.assertNotIn("자동 체크", "".join(before))


class SendTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = notify.STATE
        notify.STATE = Path(self.tmp.name) / "s.json"
        env = mock.patch.dict(os.environ, {"DISCORD_WEBHOOK_URL": "https://discord.invalid/hook"})
        env.start()
        self.addCleanup(env.stop)

    def tearDown(self):
        notify.STATE = self.saved
        self.tmp.cleanup()

    def test_payload_and_guide(self):
        sent = []
        guides = {"loss기억": {"recommendations": [{"notice_id": 2, "score": 5, "category": "헥사/6차 전직"}]}}
        with mock.patch.object(notify, "now_kst", return_value=NOW):
            n = notify.notify([ev(2, -10, 2.5)], guides, CFG, "https://site", sender=lambda url, p: sent.append(p))
        self.assertEqual(n, 1)
        emb = sent[0]["embeds"][0]
        self.assertTrue(emb["title"].startswith("⏰ D-2"))
        self.assertIn("loss기억: 헥사/6차 전직 ★★★★★", emb["fields"][1]["value"])
        self.assertIn("https://site", sent[0]["content"])
        self.assertEqual(sent[0]["allowed_mentions"], {"parse": []})

    def test_failure_keeps_alert_for_next_run(self):
        def boom(url, p):
            raise urllib.error.URLError("down")
        with mock.patch.object(notify, "now_kst", return_value=NOW):
            self.assertEqual(notify.notify([ev(2, -10, 2.5)], {}, CFG, sender=boom), 0)
            sent = []
            self.assertEqual(notify.notify([ev(2, -10, 2.5)], {}, CFG, sender=lambda u, p: sent.append(p)), 1)

    def test_sends_once_per_kst_iso_week(self):
        sender = mock.Mock()
        friday = datetime(2027, 1, 1, tzinfo=KST)
        monday = datetime(2027, 1, 4, tzinfo=KST)
        for now, week, count in [(friday, "2026-W53", 1), (friday + timedelta(days=1), "2026-W53", 1),
                                 (monday, "2027-W01", 2)]:
            with self.subTest(now=now), mock.patch.object(notify, "now_kst", return_value=now):
                notify.notify([], {}, CFG, sender=sender, chars=WEEKLY_CHARS)
                self.assertEqual(sender.call_count, count)
                self.assertEqual(util.read_json(notify.STATE)["weekly"], week)

    def test_weekly_failure_retries_without_resending_event(self):
        events = [ev(2, -10, 2.5)]
        webhook = os.environ["DISCORD_WEBHOOK_URL"]
        sender = mock.Mock(side_effect=[None, urllib.error.URLError(webhook), None])
        with mock.patch.object(notify, "now_kst", return_value=NOW), mock.patch("builtins.print") as log:
            self.assertEqual(notify.notify(events, {}, CFG, sender=sender, chars=WEEKLY_CHARS), 1)
            state = util.read_json(notify.STATE)
            self.assertNotIn("weekly", state)
            self.assertEqual(state["sent"], {"2": ["d3", "new"]})
            self.assertEqual(notify.notify(events, {}, CFG, sender=sender, chars=WEEKLY_CHARS), 0)
        self.assertEqual(sender.call_count, 3)
        self.assertEqual(sender.call_args_list[1], sender.call_args_list[2])
        state = util.read_json(notify.STATE)
        self.assertEqual(state["weekly"], "2026-W50")
        self.assertEqual(state["sent"], {"2": ["d3", "new"]})
        self.assertNotIn(webhook, str(log.call_args_list))
        log.assert_any_call("[notify] 주간 리포트 전송 (2026-W50)")

    def test_event_failure_does_not_stop_weekly_report(self):
        events = [ev(2, -10, 2.5)]
        webhook = os.environ["DISCORD_WEBHOOK_URL"]
        sender = mock.Mock(side_effect=[ValueError(webhook), None, None])
        with mock.patch.object(notify, "now_kst", return_value=NOW), mock.patch("builtins.print") as log:
            self.assertEqual(notify.notify(events, {}, CFG, sender=sender, chars=WEEKLY_CHARS), 0)
            state = util.read_json(notify.STATE)
            self.assertEqual(state["weekly"], "2026-W50")
            self.assertEqual(state["sent"], {"2": ["new"]})
            self.assertEqual(notify.notify(events, {}, CFG, sender=sender, chars=WEEKLY_CHARS), 1)
        self.assertEqual(sender.call_count, 3)
        self.assertEqual(sender.call_args_list[0], sender.call_args_list[2])
        state = util.read_json(notify.STATE)
        self.assertEqual(state["weekly"], "2026-W50")
        self.assertEqual(state["sent"], {"2": ["d3", "new"]})
        self.assertNotIn(webhook, str(log.call_args_list))

    def test_disabled_weekly_or_no_chars_preserves_previous_week(self):
        sender = mock.Mock()
        util.write_json(notify.STATE, {"weekly": "2026-W49", "sent": {}})
        for cfg, chars in [({**CFG, "weekly_report": False}, WEEKLY_CHARS), (CFG, None), (CFG, [])]:
            with self.subTest(cfg=cfg, chars=chars), mock.patch.object(notify, "now_kst", return_value=NOW):
                notify.notify([], {}, cfg, sender=sender, chars=chars)
                self.assertEqual(util.read_json(notify.STATE)["weekly"], "2026-W49")
        sender.assert_not_called()

    def test_empty_report_marks_current_week_without_sending(self):
        sender = mock.Mock()
        with mock.patch.object(notify, "now_kst", return_value=NOW):
            notify.notify([], {}, CFG, sender=sender, chars=[char("기록 없음")])
            self.assertEqual(util.read_json(notify.STATE)["weekly"], "2026-W50")
            notify.notify([], {}, CFG, sender=sender, chars=WEEKLY_CHARS)
        sender.assert_not_called()

    def test_send_test_message(self):
        sent = []
        self.assertTrue(notify.send_test([ev(2, -10, 2.5)], {}, "https://site", sender=lambda u, p: sent.append(p)))
        self.assertIn("테스트", sent[0]["content"])
        self.assertEqual(len(sent[0]["embeds"]), 1)
        self.assertFalse(notify.STATE.exists())  # 테스트는 알림 상태를 바꾸지 않음

    def test_no_webhook_skips_without_saving(self):
        os.environ.pop("DISCORD_WEBHOOK_URL")
        sender = mock.Mock()
        with mock.patch.object(notify, "now_kst", return_value=NOW):
            self.assertEqual(notify.notify([ev(2, -10, 2.5)], {}, CFG, sender=sender, chars=WEEKLY_CHARS), 0)
        sender.assert_not_called()
        self.assertFalse(notify.STATE.exists())


if __name__ == "__main__":
    unittest.main()
