import contextlib
import copy
import io
import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

from collector import growth, main as cmain
from collector.growth import analyze_character, build_guide, eligible, extract_event, load_rules, reasons_for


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

    def test_account_of_other_world_is_ignored(self):
        account = {**unfinished_account(), "world_name": "스카니아"}
        before = copy.deepcopy(account)
        challengers = character(propensity={"charisma": 80})
        challengers["basic"]["world_name"] = "챌린저스1"
        a = analyze_character(challengers, account)
        self.assertEqual(a["inner_todo"], ["성향 미완성: 카리스마 80/100"])  # 계정 정보에서 온 항목은 없음
        self.assertIsNone(a["artifact_ap"])
        self.assertEqual((a["artifact_crystals_low"], a["champions_low"]), (0, []))
        self.assertEqual(a["union_level"], 8000)  # 캐릭터 자신의 유니온 값은 그대로
        self.assertEqual(a, analyze_character(challengers, {"world_name": "스카니아"}))
        del challengers["union"]
        self.assertIsNone(analyze_character(challengers, account)["union_level"])
        self.assertEqual(account, before)
        # build_guide도 같은 결과를 씁니다 (월드가 없는 캐릭터도 account 월드가 문자열이면 다른 월드로 봄)
        no_world = character()
        for c in (challengers, no_world):
            guide = build_guide([], [c], [], account)["테스트"]
            self.assertIsNone(guide["analysis"]["artifact_ap"])
            self.assertEqual(guide["analysis"]["inner_todo"], ["성향 미완성: 카리스마 80/100"] if c is challengers else [])

    def test_account_of_same_world_or_unknown_world_is_used(self):
        same = character()
        same["basic"]["world_name"] = "스카니아"
        plain = analyze_character(character(), unfinished_account())
        self.assertEqual(plain["union_level"], 8551)
        self.assertEqual(plain["artifact_ap"], 2)
        self.assertEqual(len(plain["inner_todo"]), 3)
        for world_name in ("스카니아", "missing", None, 7):
            with self.subTest(account_world=world_name):
                account = unfinished_account()
                if world_name != "missing":
                    account["world_name"] = world_name
                self.assertEqual(analyze_character(same, account), plain)
                if world_name != "스카니아":  # 월드를 모르는(문자열이 아닌) 계정 정보는 월드 없는 캐릭터에도 씀
                    self.assertEqual(analyze_character(character(), account), plain)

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


RULES = load_rules()


def extract(title, text, rules=RULES):
    return extract_event({"title": title, "text": text}, rules)


def rewards_by_key(info):
    return {r["key"]: r for r in info["rewards"]}


def char(name="캐릭", level=287, world="스카니아", **fields):
    return {"basic": {"character_name": name, "character_level": level, "character_exp_rate": "10",
                      "world_name": world}, "union": {"union_level": 8000}, **fields}


def event(nid, title, text="", **fields):
    return {"notice_id": nid, "title": title, "url": f"https://example.com/{nid}", "text": text,
            "date_event_start": "2000-01-01T00:00+09:00", "date_event_end": None, **fields}


class RulesFileTest(unittest.TestCase):
    def test_shipped_rules_are_valid(self):
        raw = json.loads((Path(growth.RULES_PATH)).read_text(encoding="utf-8"))
        self.assertIsInstance(raw["_doc"], str)
        self.assertEqual(len(RULES["types"]), len(raw["types"]))
        self.assertEqual(len(RULES["rewards"]), len(raw["rewards"]))  # 버려진 항목 없음
        self.assertEqual([t["id"] for t in RULES["types"]],
                         ["pcroom", "challengers", "sunday", "burning", "sauna", "preregister"])
        keys = [r["key"] for r in raw["rewards"]]
        self.assertEqual(len(keys), len(set(keys)))
        for r in raw["rewards"]:
            self.assertIn(r["area"], growth.AREAS, r["key"])
            self.assertTrue(r["use"], r["key"])
        for key in ("karma_black_cube", "karma_white_additional_cube", "sol_erda", "sol_erda_fragment",
                    "sol_erda_choice", "growth_potion_249", "growth_potion_259", "growth_potion_269",
                    "level200_potion", "exp_coupon", "vip_booster", "vip_sauna_pass", "exp_exchange", "chaos_scroll"):
            self.assertIn(key, keys)

    def test_missing_or_broken_file_means_no_rules(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            tmp = Path(tmp)
            empty = {"types": [], "rewards": []}
            self.assertEqual(load_rules(tmp / "none.json"), empty)
            (tmp / "broken.json").write_text("{not json", encoding="utf-8")
            self.assertEqual(load_rules(tmp / "broken.json"), empty)
            (tmp / "binary.json").write_bytes(b"\xff\xfe\x00\x80")
            self.assertEqual(load_rules(tmp / "binary.json"), empty)
            (tmp / "list.json").write_text("[1, 2]", encoding="utf-8")
            self.assertEqual(load_rules(tmp / "list.json"), empty)
            with mock.patch.object(growth, "RULES_PATH", tmp / "none.json"):
                self.assertEqual(load_rules(), empty)

    def test_broken_entries_are_skipped_not_fatal(self):
        raw = {"types": [None, {"id": "x"}, {"id": "ok", "name": "OK", "title_patterns": ["ok"]}],
               "rewards": ["x", {"key": "k"}, {"key": "bad_range", "name": "A", "patterns": ["a"], "area": "nope",
                                              "level_range": [5, 1]},
                           {"key": "good", "name": "B", "patterns": ["b"], "area": "exp", "level_range": [1, 9]}]}
        rules = growth.clean_rules(raw)
        self.assertEqual([t["id"] for t in rules["types"]], ["ok"])
        self.assertEqual([(r["key"], r["area"], r["level_range"]) for r in rules["rewards"]],
                         [("bad_range", "etc", None), ("good", "exp", [1, 9])])
        self.assertEqual(growth.clean_rules(rules), rules)  # 다시 정리해도 같음


class ExtractEventTest(unittest.TestCase):
    def test_dictionary_matches_spacing_and_slash_variants(self):
        for line in ("솔 에르다 / 솔 에르다 조각 선택권", "솔 에르다/솔 에르다 조각 선택권", "솔에르다/솔에르다조각선택권",
                     "솔 에르다 ／ 솔 에르다 조각 선택권"):
            with self.subTest(line=line):
                self.assertEqual([r["key"] for r in extract("x", line)["rewards"]], ["sol_erda_choice"])
        # 줄이 둘로 쪼개진 경우(선택권만 다음 줄)도 첫 줄로 맞는다
        self.assertEqual([r["key"] for r in extract("x", "솔 에르다 / 솔 에르다 조각\n선택권")["rewards"]], ["sol_erda_choice"])
        # 길게 맞은 쪽이 이긴다
        self.assertEqual([r["key"] for r in extract("x", "솔 에르다 조각 교환권")["rewards"]], ["sol_erda_fragment_voucher"])
        self.assertEqual([r["key"] for r in extract("x", "솔 에르다 조각")["rewards"]], ["sol_erda_fragment"])
        self.assertEqual([r["key"] for r in extract("x", "솔 에르다")["rewards"]], ["sol_erda"])
        self.assertEqual([r["key"] for r in extract("x", "사냥을 통해 획득할 수 있는 솔 에르다 2배 증가")["rewards"]], ["sol_erda_boost"])
        self.assertEqual([r["key"] for r in extract("x", "카르마블랙 큐브 30개")["rewards"]], ["karma_black_cube"])
        self.assertEqual([r["key"] for r in extract("x", "카르마 화이트에디셔널 큐브")["rewards"]], ["karma_white_additional_cube"])
        self.assertEqual([r["key"] for r in extract("x", "카르마 스타포스 17성 강화권 (160제)")["rewards"]], ["karma_starforce_17"])
        self.assertEqual([r["key"] for r in extract("x", "경험치 2배 쿠폰")["rewards"]], ["exp_coupon"])
        self.assertEqual([r["key"] for r in extract("x", "경험치 4배 쿠폰 (30분)")["rewards"]], ["exp_coupon_4"])
        self.assertEqual(extract("x", "아무 관계 없는 줄")["rewards"], [])

    def test_reward_fields(self):
        r = extract("x", "성장의 비약(200~269)")["rewards"][0]
        self.assertEqual((r["key"], r["name"], r["area"], r["level_range"], r["count"]),
                         ("growth_potion_269", "성장의 비약 (200~269)", "exp", [200, 269], None))
        self.assertTrue(r["use"])
        # 괄호 앞 공백·물결표 변형
        for line in ("성장의 비약 (200~249)", "성장의비약(200∼249)", "성장의 비약（200～249）"):
            self.assertEqual(extract("x", line)["rewards"][0]["key"], "growth_potion_249", line)
        self.assertEqual(extract("x", "성장의 비약")["rewards"][0]["level_range"], None)
        self.assertEqual(extract("x", "200레벨 달성의 비약")["rewards"][0]["level_range"], [1, 199])

    def test_count_same_line_next_line_and_missing(self):
        text = "VIP 부스터 3개\n카르마 블랙 큐브\n30개\n경험치 4배 쿠폰 (30분) 2개\n상급 EXP 교환권 1,000개\n솔 에르다\n×5\nVIP 사우나 이용권"
        got = {k: r["count"] for k, r in rewards_by_key(extract("x", text)).items()}
        self.assertEqual(got, {"vip_booster": 3, "karma_black_cube": 30, "exp_coupon_4": 2, "exp_exchange": 1000,
                               "sol_erda": 5, "vip_sauna_pass": None})

    def test_next_line_count_must_be_a_bare_quantity(self):
        got = rewards_by_key(extract("x", "경험치 4배 쿠폰 (30분)\nVIP 부스터 3개\n상급 EXP 교환권\n2배"))
        self.assertIsNone(got["exp_coupon_4"]["count"])
        self.assertEqual(got["vip_booster"]["count"], 3)
        self.assertIsNone(got["exp_exchange"]["count"])

    def test_same_key_is_merged_and_different_counts_are_not_added(self):
        got = extract("x", "VIP 부스터 3개\n주말\nVIP 부스터 2개\nVIP 부스터\n솔 에르다/솔 에르다 조각 선택권\n솔 에르다 / 솔 에르다 조각 선택권")
        by_key = rewards_by_key(got)
        self.assertEqual([r["key"] for r in got["rewards"]], ["vip_booster", "sol_erda_choice"])
        # 단계별 수량은 더하지 않고 줄 순서대로 둠
        self.assertEqual((by_key["vip_booster"]["count"], by_key["vip_booster"]["counts"]), (None, [3, 2]))
        self.assertEqual((by_key["sol_erda_choice"]["count"], by_key["sol_erda_choice"]["counts"]), (None, []))
        # 같은 값이 다른 줄에 반복돼도 줄 단위로 기록하고 확정하지 않음
        r = rewards_by_key(extract("x", "VIP 부스터 3개\n주말 VIP 부스터 3개"))["vip_booster"]
        self.assertEqual((r["count"], r["counts"]), (None, [3, 3]))
        # 한 줄에서만 확인되면 count (다른 줄은 수량 없음)
        r = rewards_by_key(extract("x", "VIP 부스터 3개\nVIP 부스터"))["vip_booster"]
        self.assertEqual((r["count"], r["counts"]), (3, [3]))
        # 띄어쓰기만 다른 같은 줄은 한 번만 센다
        r = rewards_by_key(extract("x", "VIP 부스터 3개\nVIP부스터3개"))["vip_booster"]
        self.assertEqual((r["count"], r["counts"]), (3, [3]))
        self.assertEqual(growth.reward_label({"name": "VIP 부스터", "count": None, "counts": [3, 2]}), "VIP 부스터 3·2개(단계별)")
        self.assertEqual(growth.reward_label({"name": "A", "count": 1500, "counts": [1500]}), "A ×1,500")
        self.assertEqual(growth.reward_label({"name": "A", "count": None, "counts": [1000, 2000]}), "A 1,000·2,000개(단계별)")
        self.assertEqual(growth.reward_label({"name": "A", "count": None, "counts": []}), "A")

    def test_staged_counts_count_as_confirmed_in_area_tie_break(self):
        rules = {"rewards": [
            {"key": "hx", "name": "조각", "patterns": ["조각"], "area": "hexa", "use": "HEXA"},
            {"key": "ex", "name": "쿠폰", "patterns": ["쿠폰"], "area": "exp", "use": "경험치"}]}
        # hexa·exp 모두 5점. exp에만 단계별 수량이 있으면 exp(GROWTH_AREAS에서는 hexa가 앞서지만 수량 확인이 먼저)
        ev = event(1, "t", "조각\n쿠폰 3개\n쿠폰 2개\n설명 줄")
        rec = build_guide([ev], [char("A", 287)], [], rules=rules)["A"]["recommendations"][0]
        self.assertEqual(rec["category"], "경험치/레벨업")
        self.assertEqual(rec["score"], 5)  # 점수 보너스는 확정된 count에만
        # 둘 다 없으면 hexa
        rec = build_guide([event(1, "t", "조각\n쿠폰\n설명 줄")], [char("A", 287)], [], rules=rules)["A"]["recommendations"][0]
        self.assertEqual(rec["category"], "헥사/6차 전직")

    def test_staged_counts_do_not_earn_the_count_bonus(self):
        rules = {"rewards": [{"key": "ex", "name": "쿠폰", "patterns": ["쿠폰"], "area": "exp", "use": "경험치"}]}
        one = build_guide([event(1, "t", "쿠폰 3개\n설명 줄 하나\n설명 줄 둘")], [char("A", 287)], [], rules=rules)["A"]["recommendations"][0]
        two = build_guide([event(1, "t", "쿠폰 3개\n쿠폰 2개\n설명 줄 하나")], [char("A", 287)], [], rules=rules)["A"]["recommendations"][0]
        self.assertEqual((one["score"], two["score"]), (6, 5))
        self.assertEqual(two["rewards"], ["쿠폰 3·2개(단계별)"])
        self.assertTrue(two["reason"].startswith("쿠폰 3·2개(단계별) → 경험치."))

    def test_type_detection(self):
        types = {"프리미엄PC방 접속보상 이벤트": "pcroom", "[사전예약 이벤트] - 윈터 카운트다운": "preregister",
                 "썬데이 메이플": "sunday", "하이퍼 버닝 부스터를 드려요!": "burning", "VIP 사우나": "sauna",
                 "챌린저스 월드 이벤트": "challengers", "VIP사우나 시즌2": "sauna", "총력전": None, "": None}
        for title, expected in types.items():
            with self.subTest(title=title):
                t = extract(title, "")["type"]
                self.assertEqual(t["id"] if t else None, expected)
        self.assertEqual(extract("썬데이 메이플", "")["type"], {"id": "sunday", "name": "썬데이 메이플"})

    def test_conditions_from_type_and_text(self):
        self.assertEqual(extract("프리미엄PC방 접속보상 이벤트", "")["conditions"],
                         {"pcroom": True, "worlds": [], "level_min": None, "level_max": None})
        self.assertEqual(extract("챌린저스 보상", "")["conditions"]["worlds"], ["챌린저스"])
        self.assertFalse(extract("총력전", "VIP 부스터 3개")["conditions"]["pcroom"])
        cases = {"Lv.200 이상 캐릭터": (200, None), "200레벨 이상": (200, None), "레벨 200 이상": (200, None),
                 "Lv.200~259 캐릭터": (200, 259), "200~259레벨": (200, 259), "Lv.259 이하": (None, 259),
                 "260레벨 미만": (None, 259), "Lv.199 초과": (200, None), "레벨 이상 아무나": (None, None)}
        for text, (lo, hi) in cases.items():
            with self.subTest(text=text):
                c = extract("총력전", "이벤트 참여 대상\n" + text)["conditions"]
                self.assertEqual((c["level_min"], c["level_max"]), (lo, hi))
        # 구간 밖에서는 같은 줄에 "참여 대상·조건·가능"이 있을 때만 읽는다. 그냥 "참여"만 있는 문장은 읽지 않음(놓치는 쪽이 안전)
        self.assertEqual(extract("총력전", "참여 대상: Lv.200 이상")["conditions"]["level_min"], 200)
        self.assertIsNone(extract("총력전", "Lv.200 이상 참여 가능")["conditions"]["level_min"])  # "참여 가능"은 근거가 아님
        self.assertEqual(extract("총력전", "참여 조건: Lv.200 이상")["conditions"]["level_min"], 200)
        c = extract("총력전", "Lv.200 이상 캐릭터만 참여할 수 있습니다.")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (None, None))
        # 보상 줄의 구간은 이벤트 참여 레벨이 아님
        c = extract("총력전", "이벤트 참여 대상\n성장의 비약 (200~249)\n200레벨 달성의 비약")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (None, None))
        # 참여 대상 구간의 월드·PC방 전용 문구
        c = extract("총력전", "이벤트 참여 대상\n챌린저스 월드 전용\n프리미엄 PC방 이용자만")["conditions"]
        self.assertEqual((c["worlds"], c["pcroom"]), (["챌린저스"], True))
        # 리부트 같은 월드명은 근거가 없어 읽지 않음
        self.assertEqual(extract("총력전", "이벤트 참여 대상\n리부트 월드 전용")["conditions"]["worlds"], [])

    def test_conditions_ignore_reward_and_notice_lines(self):
        """보상·안내 문구의 레벨·월드·PC방은 이벤트 전체 조건이 아니다 (리뷰에서 나온 실제 문구들)"""
        lines = ["Lv.250 이상 달성 시 보상", "※ 260레벨 이상 캐릭터는 버닝 효과가 적용되지 않습니다.",
                 "Lv.10~Lv.260 달성 시까지", "1단계 : Lv.220 이상", "챌린저스 월드 전용 추가 보상",
                 "프리미엄 PC방 접속 시 추가로 경험치 2배", "Lv.200 이상 보상"]
        for line in lines:
            for text in (line, "이벤트 참여 대상\n" + line, "이벤트 참여 방법\n" + line, "참여 " + line):
                with self.subTest(text=text):
                    c = extract("총력전", text)["conditions"]
                    self.assertEqual(c, {"pcroom": False, "worlds": [], "level_min": None, "level_max": None})
        # 조건 구간은 다음 제목성 줄에서 끝난다
        c = extract("총력전", "이벤트 참여 대상\nLv.200 이상 캐릭터\n이벤트 참여 방법\nLv.250 이상 아이템 사용")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (200, None))
        c = extract("총력전", "이벤트 보상\nLv.250 이상 아이템\n이벤트 참여 대상\nLv.200 이상 캐릭터\n참여 방법")["conditions"]
        self.assertEqual(c["level_min"], 200)
        # 유형에서 오는 조건은 그대로
        c = extract("프리미엄PC방 접속보상 이벤트", "※ 안내")["conditions"]
        self.assertTrue(c["pcroom"])

    def test_conditions_are_read_narrowly(self):
        none = {"pcroom": False, "worlds": [], "level_min": None, "level_max": None}
        for text in ("이벤트 보상\nLv.260 이상 캐릭터로 참여 시 보너스 지급",
                     "이벤트 참여 시 260레벨 미만 캐릭터에게 버닝 효과 적용",
                     "이벤트 참여 방법\nLv.200 이상 캐릭터만 참여할 수 있습니다.",
                     "Lv.200 이상 경험치 참여 가능"):
            with self.subTest(text=text):
                self.assertEqual(extract("총력전", text)["conditions"], none)
        text = "이벤트 참여 대상\nLv.200 이상 캐릭터\n월드 랭킹 보너스\nLv.259 이하 캐릭터 경험치 2배"
        c = extract("총력전", text)["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (200, None))
        # 제목 바로 다음 3줄까지만 조건 구간
        text = "이벤트 참여 대상\n설명 하나\n설명 둘\n설명 셋\nLv.200 이상 캐릭터"
        self.assertIsNone(extract("총력전", text)["conditions"]["level_min"])
        text = "이벤트 참여 대상\n설명 하나\n설명 둘\nLv.200 이상 캐릭터"
        self.assertEqual(extract("총력전", text)["conditions"]["level_min"], 200)
        # 구간 안의 레벨·챌린저스 줄은 제목성 어미("대상", "이벤트")로 끝나도 제목이 아니라 조건이고 구간도 끝나지 않음
        c = extract("총력전", "이벤트 참여 대상\nLv.200 이상 캐릭터 대상\nLv.259 이하")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (200, 259))
        c = extract("총력전", "이벤트 참여 대상\n챌린저스 월드 전용 이벤트\nLv.200 이상")["conditions"]
        self.assertEqual((c["worlds"], c["level_min"]), (["챌린저스"], 200))
        # 구간 밖(참여 대상 제목 없음)의 같은 줄은 제목성 줄이라 읽지 않음
        self.assertEqual(extract("총력전", "Lv.200 이상 캐릭터 대상")["conditions"], none)

    def test_both_level_bounds_on_one_line_are_read(self):
        cases = {"200레벨 이상 260레벨 미만": (200, 259), "Lv.200 이상 Lv.259 이하": (200, 259),
                 "Lv.260 미만 200레벨 이상": (200, 259), "Lv.199 초과 260레벨 미만": (200, 259),
                 "Lv.200 이상 Lv.250 이상": (200, None),  # 같은 쪽이 여럿이면 느슨한 쪽
                 "Lv.260 이상 Lv.200 이하": (None, None)}  # 앞뒤가 맞지 않으면 읽지 않음
        for text, (lo, hi) in cases.items():
            with self.subTest(text=text):
                c = extract("총력전", "이벤트 참여 대상\n" + text)["conditions"]
                self.assertEqual((c["level_min"], c["level_max"]), (lo, hi))
        # 줄마다 따로 읽은 경계가 서로 맞지 않아도 어느 쪽도 쓰지 않음
        c = extract("총력전", "이벤트 참여 대상\nLv.260 이상\nLv.200 이하")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (None, None))
        self.assertEqual(growth._level_bounds(growth._norm("200레벨 이상 260레벨 미만")), (200, 259))

    def test_partial_content_conditions_are_not_event_conditions(self):
        none = {"pcroom": False, "worlds": [], "level_min": None, "level_max": None}
        for text in ("이벤트 보상\n하드 모드: Lv.260 이상 참여 가능", "주간 미션\n보스 미션 참여 조건 : Lv.260 이상",
                     "이벤트 참여 대상\n모든 월드\n하드 보스 Lv.260 이상 입장",
                     "이벤트 참여 대상\n난이도 노말 Lv.200 이상", "참여 조건: 미션 Lv.200 이상"):
            with self.subTest(text=text):
                self.assertEqual(extract("총력전", text)["conditions"], none)
        # 같은 줄의 "참여 대상·참여 조건"이면 읽음
        self.assertEqual(extract("총력전", "참여 조건 : Lv.260 이상")["conditions"]["level_min"], 260)

    def test_si_exclusion_is_limited_to_phrases(self):
        c = extract("총력전", "이벤트 참여 대상\nLv.200 이상 캐릭터 (이벤트 기간 중 접속 시)")["conditions"]
        self.assertEqual(c["level_min"], 200)
        c = extract("총력전", "이벤트 참여 대상\n시즌 2 Lv.200 이상")["conditions"]
        self.assertEqual(c["level_min"], 200)
        none = {"pcroom": False, "worlds": [], "level_min": None, "level_max": None}
        for line in ("Lv.260 이상 캐릭터로 참여 시 보너스 지급", "이벤트 참여 시 260레벨 미만 캐릭터에게 버닝 효과 적용",
                     "Lv.260 이상 캐릭터가 참여 시 지급", "Lv.260 이상 아이템 사용 시", "Lv.260 이상 아이템 획득 시"):
            for text in (line, "이벤트 참여 대상\n" + line):
                with self.subTest(text=text):
                    self.assertEqual(extract("총력전", text)["conditions"], none)

    def test_si_phrases_are_excluded_by_pattern(self):
        none = {"pcroom": False, "worlds": [], "level_min": None, "level_max": None}
        for line in ("Lv.260 이상 캐릭터 레벨업 시 지급", "Lv.200 이상 캐릭터로 몬스터 처치 시 코인 획득", "Lv.200 이상 캐릭터 출석 시",
                     "Lv.200 이상 캐릭터 사냥 시", "Lv.200 이상 캐릭터 출석시 지급", "Lv.200 이상 캐릭터 (출석 시)",
                     "Lv.200 이상 캐릭터 접속 시 처치 시"):
            with self.subTest(line=line):
                self.assertEqual(extract("총력전", "이벤트 참여 대상\n" + line)["conditions"], none)
        # "접속 시"와 "시즌"·"시간" 같은 낱말은 해당 없음
        for line in ("Lv.200 이상 캐릭터 (이벤트 기간 중 접속 시)", "Lv.200 이상 캐릭터 접속 시", "시즌 Lv.200 이상 캐릭터",
                     "Lv.200 이상 캐릭터 시간 제한 없음"):
            with self.subTest(line=line):
                self.assertEqual(extract("총력전", "이벤트 참여 대상\n" + line)["conditions"]["level_min"], 200)
        self.assertTrue(growth._has_si_phrase("몬스터 처치 시"))
        self.assertFalse(growth._has_si_phrase("접속 시 시즌 시간"))

    def test_si_phrases_with_particles_are_excluded(self):
        none = {"pcroom": False, "worlds": [], "level_min": None, "level_max": None}
        for line in ("Lv.260 이상 캐릭터 참여 시에는 지급", "Lv.260 이상 캐릭터 사용 시엔 지급", "Lv.260 이상 캐릭터 사냥 시에 지급",
                     "Lv.260 이상 캐릭터 레벨업 시마다 지급", "Lv.260 이상 캐릭터 레벨업시마다"):
            with self.subTest(line=line):
                self.assertEqual(extract("총력전", "이벤트 참여 대상\n" + line)["conditions"], none)
        for word in ("시즌", "시간", "시작", "시스템"):
            with self.subTest(word=word):
                c = extract("총력전", f"이벤트 참여 대상\nLv.260 이상 캐릭터 {word} 안내")["conditions"]
                self.assertEqual(c["level_min"], 260)
                self.assertFalse(growth._has_si_phrase(f"캐릭터 {word} 안내"))

    def test_pcroom_is_read_only_from_exclusive_phrases(self):
        for text in ("이벤트 참여 대상\n모든 캐릭터\n프리미엄 PC방 접속 시 접속 보상 2배",
                     "참여 대상: 모든 캐릭터 (프리미엄 PC방 접속 시 하루 1회 지급)",
                     "이벤트 참여 대상\n프리미엄 PC방 접속 시 이용 가능"):
            with self.subTest(text=text):
                self.assertFalse(extract("총력전", text)["conditions"]["pcroom"])
        self.assertTrue(extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 전용")["conditions"]["pcroom"])
        self.assertTrue(extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 이용자")["conditions"]["pcroom"])
        # 유형(제목)에서 오는 PC방 조건은 그대로
        self.assertTrue(extract("프리미엄PC방 접속보상 이벤트", "프리미엄 PC방 접속 시 2배")["conditions"]["pcroom"])

    def test_level_bounds_ignore_parentheses(self):
        c = extract("총력전", "이벤트 참여 대상\nLv.200 이상 (Lv.260 미만")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (200, None))
        self.assertEqual(growth._level_bounds(growth._norm("Lv.200 이상 (260레벨 미만 (버닝)")), (200, None))
        c = extract("총력전", "이벤트 참여 대상\nLv.200 이상 캐릭터 (Lv.260 미만 캐릭터는 버닝 혜택)")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (200, None))
        c = extract("총력전", "이벤트 참여 대상\n(Lv.200 이상)")["conditions"]
        self.assertEqual((c["level_min"], c["level_max"]), (None, None))
        self.assertEqual(growth._level_bounds(growth._norm("Lv.200 이상 (260레벨 미만)")), (200, None))

    def test_condition_section_heading_release_is_narrow(self):
        c = extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 접속 시 지급 보상\n신기한 아이템 하나\nLv.260 이상")["conditions"]
        self.assertEqual(c, {"pcroom": False, "worlds": [], "level_min": None, "level_max": None})
        for line in ("Lv.260 이상 보상", "챌린저스 월드 전용 보상", "프리미엄 PC방 전용 보상"):
            c = extract("총력전", f"이벤트 참여 대상\n{line}\n신기한 아이템 하나\nLv.200 이상")["conditions"]
            self.assertEqual((c["pcroom"], c["worlds"], c["level_min"]), (False, [], None), line)
        # 접속 시 제목은 풀지 않고, 전용·이용자만 푼다
        self.assertFalse(extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 접속 시 이벤트")["conditions"]["pcroom"])
        self.assertTrue(extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 이용자 대상")["conditions"]["pcroom"])

    def test_pcroom_line_inside_condition_section_is_a_condition(self):
        c = extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 전용 이벤트\nLv.200 이상")["conditions"]
        self.assertEqual((c["pcroom"], c["level_min"]), (True, 200))
        # 구간 밖의 같은 줄은 제목성 줄
        self.assertFalse(extract("총력전", "프리미엄 PC방 전용 이벤트")["conditions"]["pcroom"])
        # 접속 보상 제목은 구간 안에서도 제목
        c = extract("총력전", "이벤트 참여 대상\n프리미엄 PC방 접속 보상 이벤트")["conditions"]
        self.assertFalse(c["pcroom"])

    def test_conditions_of_all_matching_types_are_merged(self):
        info = extract("프리미엄 PC방 챌린저스 이벤트", "")
        self.assertEqual(info["type"]["id"], "pcroom")  # 표시는 첫 유형
        self.assertEqual((info["conditions"]["pcroom"], info["conditions"]["worlds"]), (True, ["챌린저스"]))
        info = extract("챌린저스 버닝 PC방", "")
        self.assertEqual(info["type"]["id"], "pcroom")
        self.assertEqual((info["conditions"]["pcroom"], info["conditions"]["worlds"]), (True, ["챌린저스"]))
        rules = {"types": [{"id": "a", "name": "A", "title_patterns": ["가"], "condition": {"worlds": ["x", "y"]}},
                           {"id": "b", "name": "B", "title_patterns": ["나"], "condition": {"worlds": ["y", "z"]}},
                           {"id": "c", "name": "C", "title_patterns": ["다"], "condition": {"pcroom": True}}]}
        info = extract("가나", "", rules)
        self.assertEqual((info["type"]["id"], info["conditions"]["worlds"], info["conditions"]["pcroom"]), ("a", ["x", "y", "z"], False))
        self.assertEqual(extract("가다", "", rules)["conditions"]["pcroom"], True)
        self.assertEqual(extract("총력전", "", rules)["conditions"]["worlds"], [])

    def test_exchange_unit_is_not_a_count(self):
        cases = {"탐험 코인 100개교환권 1개": 1, "탐험 코인 100개 교환권 1개": 1, "탐험 코인 500개 선택권 2개": 2,
                 "탐험 코인 100개교환권": None, "탐험 코인 100개 교환권으로 교환": None, "탐험 코인 100개": 100,
                 "탐험 코인 (이벤트) 100개교환권 3개": 3, "탐험 코인 3개월": None}
        for line, count in cases.items():
            with self.subTest(line=line):
                got = extract("총력전", line)["rewards"]
                self.assertEqual([(r["key"], r["count"]) for r in got], [("event_currency", count)])
        info = extract("총력전", "탐험 코인 100개교환권 1개\n탐험 코인 500개교환권 1개\nVIP 부스터 3개")
        self.assertEqual(rewards_by_key(info)["event_currency"]["counts"], [1, 1])
        # 교환 단위 뒤 수량은 안내 문장 예외에서도 같음
        got = extract("총력전", "탐험 코인 100개교환권 1개를 드려요")["rewards"]
        self.assertEqual([(r["key"], r["count"]) for r in got], [("event_currency", 1)])
        self.assertEqual(extract("총력전", "탐험 코인 100개교환권을 드려요")["rewards"], [])

    def test_sentence_lines_are_not_rewards(self):
        for line in ("※ 성장의 비약은 교환 불가합니다.", "※ 솔 에르다는 6차 전직 이후 사용할 수 있습니다", "성장의 비약은 교환할 수 없어요.",
                     "솔 에르다를 얻을 수 있습니다."):
            with self.subTest(line=line):
                self.assertEqual(extract("총력전", line)["rewards"], [])
        # 아이템 이름이 "다"로 끝나도 문장이 아님
        self.assertEqual([r["key"] for r in extract("총력전", "솔 에르다")["rewards"]], ["sol_erda"])
        info = extract("총력전", "이벤트 보상\n※ 성장의 비약은 교환 불가합니다.\n성장의 비약")
        self.assertEqual([r["key"] for r in info["rewards"]], ["growth_potion"])
        # 안내 문장이 구간 없는 성장의 비약 보상이 되어 Lv.287에게 보상 기반으로 추천되지 않음
        ev = event(1, "t", "※ 성장의 비약은 교환 불가합니다.\n설명 줄 하나\n설명 줄 둘")
        recs = build_guide([ev], [char("A", 287)], [])["A"]["recommendations"]
        self.assertEqual(ev["rewards"], [])
        self.assertEqual(ev["highlights"], [])
        self.assertTrue(recs)
        self.assertTrue(all(" → " not in r["reason"] and r["rewards"] == [] for r in recs))

    def test_sentence_with_quantity_is_still_a_reward(self):
        cases = {"카르마 블랙 큐브 10개 지급합니다": ("karma_black_cube", 10),
                 "매일 접속하면 VIP 부스터 3개를 드려요": ("vip_booster", 3),
                 "※ 카르마 블랙 큐브 30개 (교환 불가)": ("karma_black_cube", 30),
                 "※ 경험치 4배 쿠폰 2개 지급합니다.": ("exp_coupon_4", 2)}
        for line, (key, count) in cases.items():
            with self.subTest(line=line):
                got = extract("총력전", line)["rewards"]
                self.assertEqual([(r["key"], r["count"]) for r in got], [(key, count)])
        for line in ("※ 성장의 비약은 교환 불가합니다.", "※ 솔 에르다는 6차 전직 이후 사용 가능합니다.",
                     "※ 성장의 비약은 3개월 뒤 교환 불가합니다.",
                     "※ 성장의 비약은 하루 최대 3개까지 사용할 수 있습니다.", "※ 경험치 4배 쿠폰은 교환할 수 없습니다.",
                     "경험치 4배 쿠폰은 교환할 수 없습니다.", "성장의 비약을 3개까지 쓸 수 있어요", "VIP 부스터는 2개월 동안 쓸 수 있습니다."):
            self.assertEqual(extract("총력전", line)["rewards"], [], line)

    def test_sentence_quantity_must_follow_the_reward_name(self):
        # 보상 이름 자체에 든 숫자(4배)는 근거가 아님. 이름 바로 뒤에 수량이 읽혀야 함
        self.assertEqual(extract("총력전", "※ 경험치 4배 쿠폰은 교환할 수 없습니다.")["rewards"], [])
        got = extract("총력전", "경험치 4배 쿠폰 (30분) 2개를 지급합니다.")["rewards"]
        self.assertEqual([(r["key"], r["count"]) for r in got], [("exp_coupon_4", 2)])
        got = extract("총력전", "성장의 비약 x3 지급합니다.")["rewards"]
        self.assertEqual([(r["key"], r["count"]) for r in got], [("growth_potion", 3)])
        # 다음 줄의 수량은 문장 줄의 근거가 아님
        self.assertEqual(extract("총력전", "성장의 비약을 드립니다.\n3개")["rewards"], [])

    def test_short_generic_patterns_do_not_match_inside_words(self):
        self.assertEqual(extract("총력전", "승리자의 자격 증표")["rewards"], [])
        self.assertEqual([r["key"] for r in extract("총력전", "아로나 카드 의자")["rewards"]], ["chair"])
        self.assertEqual([r["key"] for r in extract("총력전", "대형 페로로 인형 가구 교환권")["rewards"]], ["furniture"])
        self.assertEqual(extract("총력전", "가구원")["rewards"], [])
        for line, key in (("의자 교환권", "chair"), ("의자 선택권", "chair"), ("아로나 의자 (영구)", "chair"),
                          ("카페 의자(30일)", "chair"), ("가구 세트", "furniture"), ("현룡문 옥좌 가구 선택권", "furniture"),
                          ("티파티 가구 (영구)", "furniture")):
            self.assertEqual([r["key"] for r in extract("총력전", line)["rewards"]], [key], line)
        for line in ("승리자의 자격 증표", "승리자의 자격 증표 교환권", "승리자의 자격 증표 (영구)"):
            self.assertEqual(extract("총력전", line)["rewards"], [], line)
        # 앵커 문법
        rules = {"rewards": [{"key": "a", "name": "A", "patterns": ["^시작", "끝$", "x{n}$"], "area": "etc"}]}
        for line, expect in (("시작이다", ["a"]), ("앞시작", []), ("이것은끝", ["a"]), ("끝없다", []), ("x12", ["a"]), ("x12y", [])):
            self.assertEqual([r["key"] for r in extract("t", line, rules)["rewards"]], expect, line)

    def test_empty_patterns_are_dropped(self):
        raw = {"rewards": [{"key": "a", "name": "A", "patterns": ["", "$", "^", "^$", "  ", "실제"], "area": "etc"},
                           {"key": "b", "name": "B", "patterns": ["$", "^$"], "area": "etc"}]}
        rules = growth.clean_rules(raw)
        self.assertEqual([(r["key"], r["patterns"]) for r in rules["rewards"]], [("a", ["실제"])])
        # 빈 패턴만 있던 항목은 어떤 줄도 잡지 못함
        self.assertEqual(extract("t", "아무 줄\n$\n", raw)["rewards"], [])
        self.assertEqual([r["key"] for r in extract("t", "실제 아이템", raw)["rewards"]], ["a"])

    def test_effect_rewards_keep_the_original_line(self):
        info = extract("썬데이 메이플", "썬데이 메이플\n이벤트 기간\n주문의 흔적 강화 비용 50% 할인\n사냥을 통해 획득할 수 있는 솔 에르다 2배 증가")
        by_key = rewards_by_key(info)
        self.assertEqual(by_key["scroll_trace_discount"]["name"], "주문의 흔적 강화 비용 50% 할인")
        self.assertEqual(by_key["sol_erda_boost"]["name"], "사냥을 통해 획득할 수 있는 솔 에르다 2배 증가")
        # 같은 key가 또 나와도 첫 줄을 유지
        info = extract("t", "주문의 흔적 강화 비용 50% 할인\n주문의 흔적 강화 비용 30% 할인")
        self.assertEqual(info["rewards"][0]["name"], "주문의 흔적 강화 비용 50% 할인")
        # 일반 항목은 사전 이름
        self.assertEqual(extract("t", "카르마블랙 큐브 30개")["rewards"][0]["name"], "카르마 블랙 큐브")
        ev = event(1, "썬데이 메이플", "주문의 흔적 강화 비용 50% 할인\n사냥을 통해 획득할 수 있는 솔 에르다 2배 증가")
        guide = build_guide([ev], [char("A", 287)], [])["A"]
        self.assertEqual(ev["highlights"], ["사냥을 통해 획득할 수 있는 솔 에르다 2배 증가", "주문의 흔적 강화 비용 50% 할인"])
        self.assertEqual(guide["recommendations"][0]["rewards"], ["사냥을 통해 획득할 수 있는 솔 에르다 2배 증가"])

    def test_other_rewards_skip_headings_titles_and_known_lines(self):
        text = "\n".join(["총력전", "이벤트 기간", "이벤트 참여 대상", "참여 방법", "일일 누적 접속 시간 보상", "이벤트 보상",
                          "VIP 부스터 3개", "탐험 코인 100개", "달콤한 정령 상자", "숙련자용 자동 표적판", "알 수 없는 신기한 아이템",
                          "탐험 코인 100개", "이벤트 기간이 종료되면 사용할 수 없습니다.", "꼭 확인해 주세요"])
        info = extract("총력전", text)
        self.assertEqual([r["key"] for r in info["rewards"]], ["vip_booster", "event_currency", "spirit_box", "cosmetic_misc"])
        self.assertEqual(info["other_rewards"], 1)  # 알 수 없는 신기한 아이템
        # 보상 구간(제목이 "보상"으로 끝나는 줄 다음) 안의 줄만 센다
        text = "전투 시스템\n보스 패턴\n이벤트 보상\n신기한 아이템\n희귀한 물건\n이벤트 참여 방법\n설명용 문구입니다만\n또 다른 아이템"
        self.assertEqual(extract("t", text)["other_rewards"], 2)
        self.assertEqual(extract("t", "전투 시스템\n보스 패턴\n신기한 아이템")["other_rewards"], 0)

    def test_reward_heading_variants(self):
        for header in ("보상 안내", "이벤트 보상 안내", "지급 보상 안내", "이벤트 보상", "누적 접속 보상"):
            with self.subTest(header=header):
                text = "전투 시스템\n" + header + "\n신기한 아이템\n희귀한 물건"
                self.assertEqual(extract("t", text)["other_rewards"], 2)
        text = "이벤트 기간\n소라의 24시간 편의점 판매 물품\n세렌 교복\n카르마 블랙 큐브\n이벤트 보상 안내\n솔 에르다\n신기한 아이템"
        info = extract("편의점", text)
        self.assertEqual([r["key"] for r in info["rewards"]], ["sol_erda"])
        self.assertEqual(info["other_rewards"], 1)
        for header in ("지급 보상 안내", "보상 안내"):
            info = extract("편의점", f"판매 물품\n세렌 교복\nVIP 부스터 3개\n{header}\nVIP 사우나 이용권")
            self.assertEqual([r["key"] for r in info["rewards"]], ["vip_sauna_pass"], header)
        # 판매 물품 구간은 보상 제목이 없으면 계속됨
        info = extract("편의점", "판매 물품\n세렌 교복\n카르마 블랙 큐브\n이벤트 참여 방법\n솔 에르다")
        self.assertEqual(info["rewards"], [])

    def test_shop_section_ends_only_at_reward_headings(self):
        shop = "이벤트 기간\n소라의 편의점 판매 물품\n세렌 교복\n"
        for header in ("보상", "이벤트 보상", "지급 보상", "보상 안내", "이벤트 보상 안내", "지급 보상 안내", "누적 보상", "참여 이벤트 보상"):
            with self.subTest(header=header):
                info = extract("편의점", shop + header + "\n솔 에르다")
                self.assertEqual([r["key"] for r in info["rewards"]], ["sol_erda"])
        for line in ("구매 시 추가 보상", "일일 접속 보상", "교환 가능한 보상"):
            with self.subTest(line=line):
                info = extract("편의점", shop + line + "\n솔 에르다\nVIP 부스터 3개")
                self.assertEqual(info["rewards"], [])

    def test_other_rewards_skip_notice_lines(self):
        text = "이벤트 보상 안내\n- 보상 수령 기간 2026년 12월 31일까지\n캐릭터 단위 지급"
        self.assertEqual(extract("t", text)["other_rewards"], 0)
        for line in ("보상 수령 안내문", "신청 방법 확인", "하루 단위 갱신", "12월 31일까지 확인", "기간 한정 보상물"):
            self.assertEqual(extract("t", f"이벤트 보상\n{line}")["other_rewards"], 0, line)
        self.assertEqual(extract("t", "이벤트 보상 안내\n신기한 아이템")["other_rewards"], 1)

    def test_effect_rewards_in_sentences_are_kept(self):
        for line, key in (("위대한 소울 획득 확률이 2배 증가합니다.", "great_soul_chance"),
                          ("솔 에르다 2배 이벤트가 진행됩니다.", "sol_erda_boost"),
                          ("주문의 흔적 강화 비용이 50% 할인됩니다.", "scroll_trace_discount")):
            with self.subTest(line=line):
                got = extract("썬데이 메이플", line)["rewards"]
                self.assertEqual([(r["key"], r["name"]) for r in got], [(key, line[:80])])
        # 수치가 없는 효과 문장, 일반 보상 문장은 그대로 인정하지 않음(한계: 이름과 수량 사이에 조사가 있으면 놓침)
        for line in ("위대한 소울 획득 확률은 변하지 않습니다.", "경험치 4배 쿠폰은 교환할 수 없습니다.",
                     "카르마 블랙 큐브를 30개 지급합니다."):
            with self.subTest(line=line):
                self.assertEqual(extract("썬데이 메이플", line)["rewards"], [])
        self.assertEqual(extract("총력전", "카르마 블랙 큐브를 30개 지급합니다.")["rewards"], [])
        # ※ 줄은 효과형 예외에서도 제외: 이름은 두 번째 줄의 원문
        got = extract("썬데이 메이플", "※ 주문의 흔적 강화 비용 50% 할인은 일부 아이템에 적용되지 않습니다.\n주문의 흔적 강화 비용 50% 할인")["rewards"]
        self.assertEqual([(r["key"], r["name"]) for r in got], [("scroll_trace_discount", "주문의 흔적 강화 비용 50% 할인")])
        self.assertEqual(extract("썬데이 메이플", "※ 위대한 소울 획득 확률이 2배 증가합니다.")["rewards"], [])
        self.assertEqual(extract("총력전", "위대한 소울 획득 확률은 변하지 않습니다.")["rewards"], [])

    def test_shop_section_is_not_a_reward(self):
        text = "이벤트 기간\nVIP 부스터 3개\n소라의 24시간 편의점 판매 물품\n세렌 교복\n카르마 블랙 큐브\n이벤트 보상\n솔 에르다"
        info = extract("편의점", text)
        self.assertEqual([r["key"] for r in info["rewards"]], ["vip_booster", "sol_erda"])

    def test_text_poor(self):
        self.assertTrue(extract("썬데이 메이플", "썬데이 메이플 SELECTION\n이벤트 기간")["text_poor"])
        self.assertTrue(extract("총력전", "")["text_poor"])
        self.assertTrue(extract("총력전", "이벤트 기간\n참여 대상\nVIP 부스터\n카르마 블랙 큐브")["text_poor"])
        self.assertFalse(extract("총력전", "VIP 부스터\n카르마 블랙 큐브\n솔 에르다")["text_poor"])
        # 본문이 이미지뿐인 유형(text_poor_note)은 줄이 많아도 안내를 붙인다
        self.assertTrue(extract("VIP 사우나", "VIP 부스터\n카르마 블랙 큐브\n솔 에르다")["text_poor"])

    def test_without_rules_nothing_is_extracted(self):
        for rules in (None, {}, {"types": "x", "rewards": 3}, growth.clean_rules(None)):
            info = extract("프리미엄PC방 접속보상 이벤트", "VIP 부스터 3개\n이벤트 참여 대상\nLv.200 이상", rules)
            self.assertEqual((info["type"], info["rewards"]), (None, []))
            self.assertEqual(info["conditions"]["level_min"], 200)  # 레벨 조건은 규칙 없이도 읽음
            self.assertFalse(info["conditions"]["pcroom"])


class ChallengersRewardsTest(unittest.TestCase):
    def keys(self, line):
        return [r["key"] for r in extract("x", line)["rewards"]]

    def test_new_challengers_rewards_match_with_their_area(self):
        cases = (
            ("메멘토 방어구 스타포스 18성 강화권(200제)", "memento_starforce_18", "starforce"),
            ("솔 야누스 스킬 강화권(20레벨)", "sol_janus_skill", "hexa"),
            ("HEXA 스탯 메인 스탯 8레벨 강화권", "hexa_stat_main", "hexa"),
            ("메멘토 골드 큐브", "memento_cube", "potential"),
            ("메멘토 실버 큐브(200제)", "memento_cube", "potential"),
            ("메멘토 골드/실버 큐브(200제)", "memento_cube", "potential"),
            ("카르마 에디셔널 유니크 잠재능력 부여 스크롤 100%(200제)", "karma_additional_unique_scroll", "potential"),
            ("카르마 레전드리 잠재능력 부여 스크롤 100%(200제)", "karma_legendary_potential_scroll", "potential"),
            ("심볼 페인팅", "symbol_painting", "cash"),
            ("아케인심볼 페인팅", "symbol_painting", "cash"),
            ("특수 스킬 반지 선택권", "special_skill_ring", "etc"),
            ("3레벨 특수 스킬 반지 선택권", "special_skill_ring", "etc"),
            ("하트 업그레이드 모듈: 플라즈마", "heart_upgrade_module", "etc"),
            ("250레벨 달성의 비약", "level250_potion", "exp"),
        )
        for line, key, area in cases:
            with self.subTest(line=line):
                rewards = extract("x", line)["rewards"]
                self.assertEqual([(r["key"], r["area"]) for r in rewards], [(key, area)])
                self.assertTrue(rewards[0]["use"])

    def test_potion_level_range(self):
        self.assertEqual(extract("x", "250레벨 달성의 비약")["rewards"][0]["level_range"], [1, 249])
        self.assertEqual(extract("x", "200레벨 달성의 비약")["rewards"][0]["level_range"], [1, 199])

    def test_existing_matches_are_unchanged(self):
        cases = (
            ("솔 에르다·솔 에르다 조각", "sol_erda_fragment"), ("솔 에르다", "sol_erda"), ("솔 에르다 조각", "sol_erda_fragment"),
            ("카르마 스타포스 17성 강화권(160제)", "karma_starforce_17"), ("카르마 블랙 큐브", "karma_black_cube"),
            ("카르마 화이트 에디셔널 큐브", "karma_white_additional_cube"), ("카르마 검은 환생의 불꽃", "karma_flame"),
            ("챌린저스 휘장로이드 교환권", "costume_part"), ("선택 어센틱심볼 교환권", "symbol_choice"),
            ("선택 심볼 교환권", "symbol_choice"), ("아케인심볼 10레벨", "arcane_symbol"),
            ("경험치 3배 쿠폰(30분)", "exp_coupon"), ("200레벨 달성의 비약", "level200_potion"),
            ("성장의 비약 (200~249)", "growth_potion_249"),
        )
        for line, key in cases:
            with self.subTest(line=line):
                self.assertEqual(self.keys(line), [key])
        for line in ("페어리 하트", "세르니움 5레벨", "이벤트 링 선택권"):
            self.assertEqual(self.keys(line), [], line)

    def test_other_starforce_vouchers_are_not_memento_armor_voucher(self):
        for line in ("카르마 스타포스 18성 강화권", "스타포스 18성 강화권(200제)"):
            with self.subTest(line=line):
                keys = self.keys(line)
                self.assertNotIn("memento_starforce_18", keys)
                self.assertNotIn("karma_starforce_17", keys)
        self.assertEqual(self.keys("카르마 스타포스 17성 강화권(160제)"), ["karma_starforce_17"])

    def test_symbol_painting_is_not_confused_with_symbol_growth(self):
        text = "선택 심볼 교환권\n심볼 페인팅\n아케인심볼 10레벨\n아케인심볼 페인팅"
        self.assertEqual(self.keys(text), ["symbol_choice", "symbol_painting", "arcane_symbol"])

    def test_tier_text_gets_every_reward(self):
        text = "메멘토 방어구 스타포스 18성 강화권(200제)\n카르마 블랙 큐브\n250레벨 달성의 비약\n솔 야누스 스킬 강화권(20레벨)\nHEXA 스탯 메인 스탯 8레벨 강화권"
        self.assertEqual(self.keys(text), ["memento_starforce_18", "karma_black_cube", "level250_potion",
                                           "sol_janus_skill", "hexa_stat_main"])


class EligibleTest(unittest.TestCase):
    def test_world_prefix(self):
        ev = {"conditions": {"worlds": ["챌린저스"]}}
        self.assertEqual(eligible(ev, char(world="스카니아")), (False, "챌린저스 월드 전용"))
        self.assertEqual(eligible(ev, char(world="챌린저스3")), (True, ""))
        self.assertTrue(eligible(ev, char(world=""))[0])  # 월드를 모르면 따지지 않음
        self.assertTrue(eligible({"conditions": {"worlds": []}}, char(world="스카니아"))[0])

    def test_event_level_bounds(self):
        ev = {"conditions": {"level_min": 200, "level_max": 259}}
        self.assertEqual(eligible(ev, char(level=260)), (False, "Lv.200~259만 참여 가능"))
        self.assertEqual(eligible(ev, char(level=199)), (False, "Lv.200~259만 참여 가능"))
        self.assertTrue(eligible(ev, char(level=200))[0])
        self.assertTrue(eligible(ev, char(level=259))[0])
        self.assertEqual(eligible({"conditions": {"level_min": 260}}, char(level=250)), (False, "Lv.260 이상만 참여 가능"))
        self.assertEqual(eligible({"conditions": {"level_max": 259}}, char(level=260)), (False, "Lv.259 이하만 참여 가능"))
        self.assertTrue(eligible({"conditions": {"level_min": 260}}, char(level=0))[0])  # 레벨을 모르면 따지지 않음

    def test_pcroom_setting_must_be_exactly_false(self):
        ev = {"conditions": {"pcroom": True}}
        for value in ("false", "False", "no", "", 0, None, [], "아니오"):
            with self.subTest(value=value):
                self.assertTrue(eligible(ev, char(), {"pcroom": value})[0])
        self.assertFalse(eligible(ev, char(), {"pcroom": False})[0])

    def test_guide_settings_accepts_only_toml_booleans(self):
        for cfg, expect in (({"pcroom": False}, False), ({"pcroom": True}, True), ({}, True), (None, True), ("x", True)):
            with self.subTest(cfg=cfg), contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cmain.guide_settings(cfg), {"pcroom": expect})
                self.assertEqual(out.getvalue(), "")
        for value in ("false", "true", "no", 0, 1, None, []):
            with self.subTest(value=value), contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cmain.guide_settings({"pcroom": value}), {"pcroom": True})
                self.assertEqual(len(out.getvalue().strip().splitlines()), 1)
                self.assertIn("pcroom", out.getvalue())

    def test_pcroom_setting(self):
        ev = {"conditions": {"pcroom": True}}
        self.assertEqual(eligible(ev, char(), {"pcroom": False}), (False, "프리미엄 PC방 전용"))
        self.assertTrue(eligible(ev, char(), {"pcroom": True})[0])
        self.assertTrue(eligible(ev, char(), None)[0])  # 기본은 이용함
        self.assertTrue(eligible(ev, char(), {})[0])
        self.assertTrue(eligible({"conditions": {"pcroom": False}}, char(), {"pcroom": False})[0])

    def test_old_event_without_conditions_and_priority(self):
        self.assertEqual(eligible({}, char(), {"pcroom": False}), (True, ""))
        self.assertEqual(eligible({"conditions": "x"}, {"basic": None}), (True, ""))
        both = {"conditions": {"worlds": ["챌린저스"], "pcroom": True, "level_min": 300}}
        self.assertEqual(eligible(both, char(), {"pcroom": False})[1], "챌린저스 월드 전용")

    def test_reward_level_range_is_a_reward_filter_not_eligibility(self):
        ev = extract_event(event(1, "사전예약", "성장의 비약 (200~249)\n성장의 비약 (200~269)"), RULES)
        self.assertEqual(ev["conditions"]["level_min"], None)
        self.assertTrue(eligible({"conditions": ev["conditions"]}, char(level=287))[0])
        usable = [growth.reward_usable(r, 250) for r in ev["rewards"]]
        self.assertEqual(usable, [False, True])
        self.assertEqual([growth.reward_usable(r, 287) for r in ev["rewards"]], [False, False])
        self.assertEqual([growth.reward_usable(r, 0) for r in ev["rewards"]], [True, True])  # 레벨 모름


WINTER = """윈터 카운트다운
이벤트 참여 대상
이벤트 보상
경험치 4배 쿠폰 (30분)
VIP 사우나 이용권
솔 에르다/솔 에르다 조각 선택권
성장의 비약(200~249)
성장의 비약(200~269)
200레벨 달성의 비약
소멸의 여로 세트 교환권
기억의 갈래 (모자)"""
PCROOM = """프리미엄 PC방 접속 보상 이벤트
이벤트 기간
일일 누적 접속 시간 보상
탐험 코인 100개교환권 1개
VIP 부스터 3개
총 누적 접속 시간 보상
솔 에르다/솔 에르다 조각 선택권 4개
카르마블랙 큐브 30개
카르마 화이트에디셔널 큐브 30개
프리미엄 PC방 라이딩 선택권"""
BLUE = """메이플스토리 X 블루 아카이브
이벤트 보상
카르마 스타포스 17성 강화권
선택 심볼 교환권
성장의 비약 (200~269)
경험치 4배 쿠폰 (30분) 2개
경험치 4배 쿠폰 (30분) 4개
카르마 블랙 큐브 15개
아로나의 세트 선택권"""


class BuildGuideTest(unittest.TestCase):
    def guide(self, events, chars, **kw):
        return build_guide(events, chars, [], None, **kw)

    def test_existing_output_keys_are_kept_and_rewards_are_strings(self):
        evs = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM)]
        g = self.guide(evs, [char("A", 287)])["A"]
        rec = g["recommendations"][0]
        self.assertEqual(set(rec), {"notice_id", "title", "url", "score", "category", "reason", "rewards", "days_left", "upcoming"})
        self.assertTrue(rec["rewards"])
        self.assertTrue(all(isinstance(r, str) for r in rec["rewards"]))
        for key in ("categories", "category_names", "highlights", "days_left", "upcoming"):
            self.assertIn(key, evs[0])
        for key in ("type", "conditions", "rewards", "other_rewards", "text_poor", "eligible_characters", "ineligible_reason"):
            self.assertIn(key, evs[0])
        self.assertIn("potential_summary", g["analysis"])

    def test_reason_is_reward_based_and_differs_by_event(self):
        evs = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM), event(2, "블루 아카이브", BLUE),
               event(3, "[사전예약 이벤트] - 윈터 카운트다운", WINTER)]
        recs = {r["notice_id"]: r for r in self.guide(evs, [char("A", 287)])["A"]["recommendations"]}
        reasons = {nid: r["reason"] for nid, r in recs.items()}
        self.assertEqual(len(set(reasons.values())), 3)
        self.assertTrue(reasons[1].startswith("솔 에르다/솔 에르다 조각 선택권 ×4 외 "), reasons[1])
        self.assertIn(" → ", reasons[1])
        self.assertIn("HEXA 코어", reasons[1])
        for r in recs.values():
            self.assertFalse(any("접속 시간 보상" in x for x in r["rewards"]))
        self.assertIn("솔 에르다/솔 에르다 조각 선택권 ×4", recs[1]["rewards"])
        self.assertIn("카르마 블랙 큐브 ×30", recs[1]["rewards"])

    def test_area_state_text_matches_the_area(self):
        c = char("A", 287, item=[{"starforce": "17", "potential_option_grade": "레전드리",
                                   "additional_potential_option_grade": "에픽"}] * 2,
                 hexamatrix=[{"hexa_core_name": "코어", "hexa_core_level": 10}])
        a = analyze_character(c)
        self.assertEqual(a["potential_summary"], "윗잠 레전드리 2 / 에디 에픽 2")
        rules = {"rewards": [
            {"key": "cube", "name": "큐브", "patterns": ["큐브"], "area": "potential", "use": "윗잠 재설정 1회"},
            {"key": "sf", "name": "강화권", "patterns": ["강화권"], "area": "starforce", "use": "17성 강화"},
            {"key": "hx", "name": "조각", "patterns": ["조각"], "area": "hexa", "use": "HEXA 강화"},
            {"key": "ex", "name": "쿠폰", "patterns": ["쿠폰"], "area": "exp", "use": "경험치"}]}
        for text, expect in (("큐브 5개", "큐브 ×5 → 윗잠 재설정 1회. 장비 잠재능력: 윗잠 레전드리 2 / 에디 에픽 2"),
                             ("강화권", "강화권 → 17성 강화. 장착 장비 평균 스타포스 17.0성"),
                             ("조각", "조각 → HEXA 강화. HEXA 코어 평균 Lv.10.0/30. 낮은 코어: 코어 Lv.10"),
                             ("쿠폰", "쿠폰 → 경험치. Lv.287 (10.0%)")):
            with self.subTest(text=text):
                body = text + "\n설명 줄 하나\n설명 줄 둘"  # 본문이 충분해 이미지 안내가 붙지 않음
                reason = self.guide([event(1, "t", body)], [c], rules=rules)["A"]["recommendations"][0]["reason"]
                self.assertEqual(reason, expect + ".")

    def test_best_area_wins_and_count_adds_a_point(self):
        rules = {"rewards": [
            {"key": "cube", "name": "큐브", "patterns": ["큐브"], "area": "potential", "use": "윗잠"},
            {"key": "ex", "name": "쿠폰", "patterns": ["쿠폰"], "area": "exp", "use": "경험치"}]}
        g = self.guide([event(1, "t", "큐브\n쿠폰")], [char("A", 287)], rules=rules)["A"]["recommendations"][0]
        self.assertEqual((g["score"], g["category"]), (5, "경험치/레벨업"))  # exp 5, 수량 확인 없음
        g = self.guide([event(1, "t", "큐브 3개\n쿠폰")], [char("A", 287)], rules=rules)["A"]["recommendations"][0]
        self.assertEqual((g["score"], g["category"]), (6, "경험치/레벨업"))  # 수량 확인된 성장 보상 +1
        # 마감 임박 +1
        ev = event(1, "t", "큐브 3개\n쿠폰", date_event_end=(growth.now_kst() + timedelta(days=1)).isoformat())
        self.assertEqual(self.guide([ev], [char("A", 287)], rules=rules)["A"]["recommendations"][0]["score"], 7)

    def test_rewards_list_starts_with_the_reason_area_and_lead(self):
        rules = {"rewards": [
            {"key": "hx", "name": "조각", "patterns": ["조각"], "area": "hexa", "use": "HEXA"},
            {"key": "ex1", "name": "쿠폰", "patterns": ["쿠폰"], "area": "exp", "use": "경험치"},
            {"key": "ex2", "name": "교환권", "patterns": ["교환권"], "area": "exp", "use": "경험치"},
            {"key": "cb", "name": "큐브", "patterns": ["큐브"], "area": "potential", "use": "윗잠"}]}
        # hexa와 exp가 같은 점수(5)이고 exp에만 수량이 있어 exp가 이유 분야 → 대표 보상(수량 확인된 교환권)이 맨 앞
        ev = event(1, "t", "조각\n쿠폰\n교환권 2개\n큐브\n설명 줄 하나")
        rec = build_guide([ev], [char("A", 287)], [], rules=rules)["A"]["recommendations"][0]
        self.assertTrue(rec["reason"].startswith("교환권 ×2 외 3종 → 경험치."), rec["reason"])
        self.assertEqual(rec["rewards"], ["교환권 ×2", "쿠폰", "조각", "큐브"])

    def test_reward_level_range_filters_per_character(self):
        evs = [event(3, "[사전예약 이벤트] - 윈터 카운트다운", "성장의 비약 (200~249)\n성장의 비약 (200~269)\n200레벨 달성의 비약\n의상 세트 교환권")]
        guides = self.guide(evs, [char("고렙", 287), char("중간", 250), char("저렙", 150)])
        self.assertEqual(guides["고렙"]["recommendations"], [])  # 쓸 수 있는 성장 보상이 없음
        mid = guides["중간"]["recommendations"][0]
        self.assertEqual(mid["rewards"], ["성장의 비약 (200~269)"])
        self.assertTrue(mid["reason"].startswith("성장의 비약 (200~269) → "))
        low = guides["저렙"]["recommendations"][0]
        self.assertEqual(low["rewards"], ["200레벨 달성의 비약"])

    def test_ineligible_characters_are_excluded_and_event_lists_eligible(self):
        evs = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM), event(2, "챌린저스 이벤트", "VIP 부스터 3개"),
               event(3, "총력전", "VIP 부스터 3개\n이벤트 참여 대상\nLv.260 이상 캐릭터")]
        chars = [char("스카", 287, "스카니아"), char("챌린", 250, "챌린저스2")]
        guides = self.guide(evs, chars, settings={"pcroom": False})
        self.assertEqual(evs[0]["eligible_characters"], [])
        self.assertEqual(evs[0]["ineligible_reason"], "프리미엄 PC방 전용")
        self.assertEqual(evs[1]["eligible_characters"], ["챌린"])
        self.assertEqual(evs[1]["ineligible_reason"], "")
        self.assertEqual(evs[2]["eligible_characters"], ["스카"])
        self.assertEqual([r["notice_id"] for r in guides["스카"]["recommendations"]], [3])
        self.assertEqual([r["notice_id"] for r in guides["챌린"]["recommendations"]], [2])
        # PC방 이용(기본값)이면 대상
        evs2 = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM)]
        self.guide(evs2, chars)
        self.assertEqual(evs2[0]["eligible_characters"], ["스카", "챌린"])

    def test_no_characters_leaves_eligibility_unset(self):
        evs = [event(1, "총력전", "VIP 부스터")]
        self.assertEqual(self.guide(evs, []), {})
        self.assertNotIn("eligible_characters", evs[0])

    def test_text_poor_note_and_fallback_to_categories(self):
        note = growth.TEXT_POOR_NOTE
        evs = [event(1, "하이퍼 버닝 부스터를 드려요!", ""), event(2, "VIP 사우나", "VIP 사우나 이용권"),
               event(3, "총력전", "VIP 부스터\n상급 EXP 교환권\n솔 에르다")]
        recs = {r["notice_id"]: r for r in self.guide(evs, [char("A", 250)])["A"]["recommendations"]}
        self.assertEqual(recs[1]["reason"], "Lv.250로 버닝 혜택을 받을 수 있는 구간입니다." + note)  # 보상 없음: 기존 분류 방식
        self.assertEqual((recs[1]["category"], recs[1]["score"]), ("버닝/신규 육성", 5))
        self.assertTrue(recs[2]["reason"].endswith(note))
        self.assertFalse(recs[3]["reason"].endswith(note))

    def test_reward_only_cosmetic_event_falls_back_and_is_dropped(self):
        evs = [event(1, "의상 이벤트", "의상 세트 교환권\n라이딩 교환권")]
        self.assertEqual(self.guide(evs, [char("A", 287)])["A"]["recommendations"], [])

    def test_no_rules_behaves_like_category_method(self):
        evs = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM), event(2, "블루", BLUE)]
        empty = {"types": [], "rewards": []}
        g = self.guide(evs, [char("A", 287)], rules=empty)["A"]
        self.assertEqual([e["rewards"] for e in evs], [[], []])
        self.assertEqual(len(g["recommendations"]), 2)
        for rec in g["recommendations"]:
            self.assertIn(rec["category"], growth.CATEGORY_NAMES.values())
            self.assertNotIn(" → ", rec["reason"])
            self.assertFalse(any(is_h for is_h in map(growth.is_heading, rec["rewards"])))
        # 규칙 파일이 없거나 깨져도 예외 없이 같은 결과
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            (Path(tmp) / "broken.json").write_text("{", encoding="utf-8")
            for path in (Path(tmp) / "none.json", Path(tmp) / "broken.json"):
                with mock.patch.object(growth, "RULES_PATH", path):
                    evs2 = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM), event(2, "블루", BLUE)]
                    g2 = self.guide(evs2, [char("A", 287)])["A"]
                self.assertEqual(g2["recommendations"], g["recommendations"])

    def test_highlights_prefer_dictionary_rewards_and_skip_headings(self):
        ev = event(1, "프리미엄PC방 접속보상 이벤트", PCROOM)
        self.guide([ev], [char("A", 287)])
        self.assertEqual(ev["highlights"][:3], ["솔 에르다/솔 에르다 조각 선택권 ×4", "카르마 블랙 큐브 ×30", "카르마 화이트 에디셔널 큐브 ×30"])
        self.assertLessEqual(len(ev["highlights"]), growth.HIGHLIGHT_LIMIT)
        # 사전에 맞는 보상이 없으면 기존 방식, 단 제목성 줄은 제외
        ev = event(2, "미지의 이벤트", "이벤트 보상\n일일 누적 접속 시간 보상\n메소를 드립니다 매일")
        self.guide([ev], [char("A", 287)], rules={})
        self.assertEqual(ev["highlights"], ["메소를 드립니다 매일"])
        # 서술형 안내 문장 줄은 보상 자리에 올리지 않음 (VIP 사우나 공지의 실제 문구)
        text = ("VIP 사우나 이용권 아이템 툴팁 및 이벤트 페이지 내 문구가 수정되었습니다.\n"
                "(수정) VIP 사우나 이벤트 기간 종료 후 VIP 사우나 이용권을 사용할 수 없습니다.\n메소를 드립니다 매일\n경험치를 드려요")
        ev = event(3, "미지의 이벤트", text)
        self.guide([ev], [char("A", 287)], rules={})
        self.assertEqual(ev["highlights"], ["메소를 드립니다 매일"])
        self.assertEqual(growth.highlights(ev, ["exp"]), [])
        self.assertTrue(growth.is_heading("일일 누적 접속 시간 보상"))
        self.assertTrue(growth.is_heading("프리미엄 PC방 접속 보상 이벤트"))
        self.assertFalse(growth.is_heading("카르마 블랙 큐브 30개"))

    def test_real_world_sample_per_character(self):
        evs = [event(1, "프리미엄PC방 접속보상 이벤트", PCROOM), event(2, "블루 아카이브", BLUE),
               event(3, "[사전예약 이벤트] - 윈터 카운트다운", WINTER)]
        guides = self.guide(evs, [char("레테", 287), char("실피드", 260), char("Sec", 250)])
        for name, guide in guides.items():
            scores = [r["score"] for r in guide["recommendations"]]
            self.assertEqual(scores, sorted(scores, reverse=True))
            self.assertEqual(len(guide["recommendations"]), 3, name)
        sec = {r["notice_id"]: r for r in guides["Sec"]["recommendations"]}
        self.assertTrue(sec[2]["reason"].startswith("성장의 비약 (200~269)"), sec[2]["reason"])  # 250은 269까지 구간 보상
        self.assertNotIn("성장의 비약 (200~249)", sec[3]["rewards"])


if __name__ == "__main__":
    unittest.main()
