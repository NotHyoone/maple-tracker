import copy
import unittest

from collector.growth import analyze_character, build_guide, reasons_for


def character(**fields):
    return {"basic": {"character_name": "테스트", "character_level": 280,
                      "character_exp_rate": "25"}, "union": {"union_level": 8000}, **fields}


def unfinished_account():
    return {
        "union": {"level": 8551},
        "union_artifact": {"remain_ap": 2, "crystals": [{"level": 4}] * 3 + [{"level": 5}]},
        "union_champion": {"champions": [
            {"name": "실피드군주", "grade": "C"}, {"name": "용사", "grade": "A"},
            {"name": "완료", "grade": "SSS"},
        ]},
    }


class GrowthTest(unittest.TestCase):
    def test_no_account_preserves_existing_analysis_and_reasons(self):
        c = character()
        a = analyze_character(c, None)
        self.assertEqual(a, analyze_character(c))
        self.assertEqual({key: a[key] for key in (
            "level", "exp_rate", "exp_per_day", "days_to_next", "symbol_todo", "hexa_avg",
            "hexa_count", "low_cores", "starforce_avg", "union_level",
        )}, {"level": 280, "exp_rate": 25.0, "exp_per_day": None, "days_to_next": None,
             "symbol_todo": [], "hexa_avg": 0, "hexa_count": 0, "low_cores": [],
             "starforce_avg": 0, "union_level": 8000})
        self.assertIsNone(a["artifact_ap"])
        self.assertEqual(a["artifact_crystals_low"], 0)
        for key in ("champions_low", "propensity_low", "inner_todo"):
            self.assertEqual(a[key], [])
        self.assertEqual(reasons_for("union", a, []), (2, "유니온 Lv.8000."))
        self.assertEqual(reasons_for("daily", a, []),
                         (2, "접속·출석만으로 받는 보상 — 손이 적게 가니 놓치지 마세요."))

    def test_account_todos_raise_union_priority_and_build_guide_passes_account(self):
        account = unfinished_account()
        before = copy.deepcopy(account)
        events = [{"notice_id": 1, "title": "유니온 이벤트", "text": "", "url": "https://example.com"}]
        guide = build_guide(events, [character()], [], account)["테스트"]
        a = guide["analysis"]
        self.assertEqual(a["union_level"], 8551)
        self.assertEqual(a["artifact_ap"], 2)
        self.assertEqual(a["artifact_crystals_low"], 3)
        self.assertEqual(a["champions_low"], account["union_champion"]["champions"][:2])
        self.assertEqual(reasons_for("union", a, []),
                         (3, "유니온 Lv.8551. 아티팩트 남은 AP 2, 크리스탈 5레벨 미만 3개, 챔피언 SSS 미만 2명"))
        self.assertEqual(guide["recommendations"][0]["score"], 3)
        self.assertEqual(account, before)

    def test_each_union_task_independently_raises_priority(self):
        for account in (
            {"union_artifact": {"remain_ap": 1}},
            {"union_artifact": {"crystals": [{"level": 0}]}},
            {"union_champion": {"champions": [{"name": "용사", "grade": "SS"}]}},
        ):
            with self.subTest(account=account):
                self.assertEqual(reasons_for("union", analyze_character(character(), account), [])[0], 3)

    def test_completed_account_keeps_union_priority(self):
        account = {"union": {"level": 9000},
                   "union_artifact": {"remain_ap": 0, "crystals": [{"level": 5}]},
                   "union_champion": {"champions": [{"name": "완료", "grade": "SSS"}]}}
        a = analyze_character(character(propensity={key: 100 for key in (
            "charisma", "sensibility", "insight", "willingness", "handicraft", "charm")}), account)
        self.assertEqual(a["inner_todo"], [])
        self.assertEqual(reasons_for("union", a, []), (2, "유니온 Lv.9000."))

    def test_propensity_daily_summary_is_limited_to_three(self):
        c = character(propensity={"charisma": 80, "sensibility": 0, "insight": 99.5,
                                  "willingness": 10, "handicraft": 100, "charm": "20"})
        a = analyze_character(c)
        self.assertEqual(a["propensity_low"], [{"name": "카리스마", "level": 80},
                         {"name": "감성", "level": 0}, {"name": "통찰력", "level": 99.5},
                         {"name": "의지", "level": 10}])
        score, msg = reasons_for("daily", a, [])
        self.assertEqual(score, 2)
        self.assertTrue(msg.endswith(" 성향 미완성: 카리스마 80/100, 감성 0/100, 통찰력 99.5/100"))
        self.assertNotIn("의지", msg)

    def test_inner_todo_order_and_champion_limit(self):
        account = unfinished_account()
        account["union_champion"]["champions"] += [{"name": f"부캐{i}", "grade": "A"} for i in range(10)]
        a = analyze_character(character(propensity={"charisma": 80}), account)
        self.assertLessEqual(len(a["inner_todo"]), 5)
        self.assertEqual(a["inner_todo"], [
            "유니온 아티팩트 남은 AP 2 — 효과에 배분하세요",
            "아티팩트 크리스탈 3개가 5레벨 미만",
            "챔피언 SSS 미만: 실피드군주 C, 용사 A, 부캐0 A 외 9명",
            "성향 미완성: 카리스마 80/100",
        ])

    def test_malformed_account_and_propensity_are_omitted(self):
        accounts = [None, "broken", [], {"union": None, "union_artifact": None, "union_champion": None},
                    {"union": "broken", "union_artifact": [], "union_champion": "broken"},
                    {"union": {"level": []}, "union_artifact": {"remain_ap": "2", "crystals": {}},
                     "union_champion": {"champions": {}}},
                    {"union_artifact": {"remain_ap": True, "crystals": [None, "x", {}, {"level": "4"}, {"level": False}]},
                     "union_champion": {"champions": [None, "x", {}, {"name": "x", "grade": None},
                                                         {"name": "x", "grade": []}, {"grade": "A"}]}}]
        for account in accounts:
            for propensity in (None, "broken", [], {"charisma": None, "sensibility": "80", "insight": True,
                                                    "willingness": {}, "handicraft": float("nan"), "charm": float("inf")}):
                with self.subTest(account=account, propensity=propensity):
                    a = analyze_character(character(propensity=propensity), account)
                    self.assertEqual(a["inner_todo"], [])
                    self.assertIsNone(a["artifact_ap"])
                    self.assertEqual(a["union_level"], 8000)
                    self.assertEqual(reasons_for("union", a, [])[0], 2)


if __name__ == "__main__":
    unittest.main()
