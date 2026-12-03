"""보스 세팅 전투력 추정(collector.bosspower)과 --boss-check 테스트. 네트워크·실제 data/·config.toml을 쓰지 않습니다."""
import copy
import io
import unittest
from pathlib import Path
from unittest import mock

from collector import bosspower, main as cmain
from collector.bosspower import (BossPowerModel, CannotCompute, build_sums, estimate_boss_power, parse_option,
                                 reconstruct, resolve_levels)
from collector.nexon import NexonError, NexonQuotaError

OCID = "secret-ocid-0123"
CHAR = "loss기억"
REF, A_HUNT, B_HUNT, B_BOSS = "2026-12-03", "2026-12-02", "2026-11-30", "2026-12-01"
BOSS = {"item": 1, "ability": 1, "hyper_stat": 1}
HUNT = {"item": 2, "ability": 2, "hyper_stat": 2}


# ------------------------------------------------------------------ 합성 응답

def item(slot, name, total=None, **extra):
    return {"item_equipment_slot": slot, "item_equipment_part": slot, "item_name": name, "starforce": "0",
            "item_total_option": {"str": "0", "int": "0", "magic_power": "0", **(total or {})},
            "item_add_option": {"int": "999"},  # 합계에 이미 들어 있어 더하면 안 되는 값
            "potential_option_1": None, "potential_option_2": None, "potential_option_3": None,
            "additional_potential_option_1": None, "additional_potential_option_2": None,
            "additional_potential_option_3": None, "soul_option": None, **extra}


WEAPON = item("무기", "제네시스 카르타", {"magic_power": "1000", "int": "500"})
HAT = item("모자", "에테르넬 메이지햇", {"int": "1000", "all_stat": "6"},
           potential_option_1="INT +9%", potential_option_2="보스 몬스터 데미지 +40%",
           potential_option_3="마력 +3%", additional_potential_option_1="방어력 +5%",
           additional_potential_option_2="최대 MP +125")
BELT = item("벨트", "골든 클로버 벨트")
BOSS_ITEMS = [WEAPON, HAT, BELT, item("펜던트", "도미네이터 펜던트", {"int": "100"}), item("훈장", "보스 훈장")]
HUNT_ITEMS = [WEAPON, HAT, BELT, item("펜던트", "정령의 펜던트", {"int": "50"}), item("훈장", "사냥 훈장")]
TIERS = [{"set_count": 2, "set_option": "올스탯 : +10, 공격력 : +5, 마력 : +5"},
         {"set_count": 3, "set_option": "보스 몬스터 공격 시 데미지 : +10%"}]
ABILITY = {1: ["INT 39 증가", "모든 능력치 15 증가", "메소 획득량 15% 증가"], 2: ["LUK 9 증가, DEX 5 증가"], 3: []}
HYPER = {
    1: [("INT", 4, "지력 120 증가"), ("공격력/마력", 3, "공격력과 마력 24 증가"), ("데미지", 9, "데미지 39% 증가"),
        ("크리티컬 데미지", 5, "크리티컬 데미지 13% 증가"), ("크리티컬 확률", 5, "크리티컬 확률 13% 증가"),
        ("HP", 0, None)],
    2: [("INT", 2, "지력 60 증가"), ("공격력/마력", 2, "공격력과 마력 15 증가"), ("데미지", 3, "데미지 9% 증가")],
    3: [],
}
# 기준일(보스 세팅) 상태창. A=20000(INT)·3000(LUK)·5000(마력)에서 손으로 만든 값
REF_STAT = {"INT": 23174, "LUK": 3195, "마력": 5174, "데미지": 100, "보스 몬스터 데미지": 200, "크리티컬 데미지": 60}
# 손으로 계산한 재구성 결과 (스탯 = (A + 세팅 차이) × (1+p) + B)
HAND_BOSS = {"main": 23174, "sub": 3195, "atk": 5174, "dmg": 100, "boss": 200, "crit": 60}
HAND_HUNT = {"main": 19940 * 1.15 + 60, "sub": 2990 * 1.06 + 9, "atk": 4995 * 1.03 + 15,
             "dmg": 70, "boss": 200, "crit": 47}


def hand_factor(s):
    return (4 * s["main"] + s["sub"]) / 100 * s["atk"] * (100 + s["dmg"] + s["boss"]) / 100 \
        * (135 + s["crit"]) / 100 * 1.1


HAND_MULTIPLIER = hand_factor(HAND_BOSS) / hand_factor(HAND_HUNT)


def stat_response(power, final=None, ap_int=1453):
    values = {**REF_STAT, "전투력": power, "AP 배분 STR": 4, "AP 배분 DEX": 4, "AP 배분 INT": ap_int,
              "AP 배분 LUK": 4, **(final or {})}
    return {"date": None, "character_class": "아크메이지(불,독)",
            "final_stat": [{"stat_name": k, "stat_value": str(v)} for k, v in values.items()]}


def day(applied=(1, 1, 1), power=30_000_000, final=None, tiers_in_response=True, boss_items=None,
        hunt_items=None, ap_int=1453):
    """한 날짜의 다섯 응답. applied = (장비, 어빌리티, 하이퍼스탯) 적용 중 프리셋"""
    boss_items, hunt_items = boss_items or BOSS_ITEMS, hunt_items or HUNT_ITEMS
    sets = {1: boss_items, 2: hunt_items, 3: boss_items}
    count = 2 if sets[applied[0]] is boss_items else 1
    entry = {"set_name": "보스 장신구 세트", "total_set_count": count,
             "set_effect_info": [t for t in TIERS if t["set_count"] <= count]}
    if tiers_in_response:
        entry["set_option_full"] = TIERS
    return {
        "stat": stat_response(power, final, ap_int),
        "item": {"preset_no": applied[0], "item_equipment": copy.deepcopy(sets[applied[0]]),
                 **{f"item_equipment_preset_{n}": copy.deepcopy(v) for n, v in sets.items()}},
        "ability": {"preset_no": applied[1],
                    "ability_info": [{"ability_value": v} for v in ABILITY[applied[1]]],
                    **{f"ability_preset_{n}": {"ability_info": [{"ability_value": v} for v in lines]}
                       for n, lines in ABILITY.items()}},
        "hyper_stat": {"use_preset_no": str(applied[2]),
                       **{f"hyper_stat_preset_{n}": [{"stat_type": t, "stat_level": lv, "stat_increase": inc}
                                                     for t, lv, inc in rows] for n, rows in HYPER.items()}},
        "set_effect": {"date": None, "set_effect": [entry]},
    }


def scenario():
    """기준일은 보스 세팅, 나머지 사냥 날은 사냥 세팅이 적용 중 (하루는 버프로 상태창이 달라짐)"""
    return {
        REF: day((1, 1, 1)),
        A_HUNT: day((2, 2, 2), power=round(30_000_000 / HAND_MULTIPLIER), tiers_in_response=False,
                    final={"INT": 99999, "마력": 7777, "데미지": 555}),  # 버프가 섞인 상태창
        B_HUNT: day((2, 2, 2), power=round(30_000_000 / HAND_MULTIPLIER), tiers_in_response=False),
        B_BOSS: day((1, 1, 1)),
    }


def model(days=None, cls="아크메이지(불,독)", level=280):
    return BossPowerModel(cls, level, days or scenario(), REF)


# ------------------------------------------------------------------ 문구 해석

class ParseOptionTest(unittest.TestCase):
    def test_understood_phrases(self):
        cases = {
            "INT +9%": {"INT_PCT": 9}, "INT +14": {"INT": 14}, "올스탯 +6%": {"ALL_PCT": 6},
            "올스탯 +3": {"ALL": 3}, "마력 +10": {"MAG": 10}, "마력 +3%": {"MAG_PCT": 3},
            "공격력 +6%": {"ATT_PCT": 6}, "데미지 +12%": {"DMG": 12},
            "보스 몬스터 데미지 +40%": {"BOSS": 40}, "보스 몬스터 공격 시 데미지 +40%": {"BOSS": 40},
            "크리티컬 데미지 +8%": {"CRIT": 8}, "캐릭터 기준 9레벨 당 INT +1": {"LV:9:INT": 1},
            "INT 39 증가": {"INT": 39}, "STR 20 증가, LUK 10 증가": {"STR": 20, "LUK": 10},
            "모든 능력치 15 증가": {"ALL": 15}, "지력 150 증가": {"INT": 150}, "힘 90 증가": {"STR": 90},
            "민첩성 60 증가": {"DEX": 60}, "운 30 증가": {"LUK": 30},
            "공격력과 마력 24 증가": {"ATT": 24, "MAG": 24},
            "보스 몬스터 공격 시 데미지 10% 증가": {"BOSS": 10}, "크리티컬 데미지 13% 증가": {"CRIT": 13},
            "데미지 39% 증가": {"DMG": 39}, "올스탯 : +10, 공격력 : +5, 마력 : +5": {"ALL": 10, "ATT": 5, "MAG": 5},
            "STR : +7": {"STR": 7}, "": {}, None: {},
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                eff, unknown = parse_option(text)
                self.assertEqual(eff, {k: float(v) for k, v in expected.items()})
                self.assertEqual(unknown, [])

    def test_percent_and_flat_are_distinct_keys(self):
        self.assertEqual(parse_option("INT +9%")[0], {"INT_PCT": 9.0})
        self.assertEqual(parse_option("INT +9")[0], {"INT": 9.0})
        self.assertEqual(parse_option("마력 +3")[0], {"MAG": 3.0})
        self.assertEqual(parse_option("마력 +3%")[0], {"MAG_PCT": 3.0})

    def test_irrelevant_phrases_are_ignored_explicitly(self):
        ignored = [
            "몬스터 방어율 무시 +35%", "방어율 무시 27% 증가", "크리티컬 확률 +6%", "크리티컬 확률 13% 증가",
            "최대 HP +6%", "최대 MP +125", "HP 회복 아이템 및 회복 스킬 효율 +30%", "아이템 드롭률 20% 증가",
            "메소 획득량 +20%", "스킬 재사용 대기시간 -2초", "방어력 +100", "이동속도 +4", "점프력 +6",
            "일반 몬스터 데미지 +10%", "일반 몬스터 공격 시 데미지 15% 증가", "획득 경험치 10.0% 증가",
            "추가 스킬 사용 가능", "피격 후 무적시간 +1초", "공격 시 3% 확률로 47의 HP 회복",
            "피격 시 30% 확률로 51의 데미지 무시", "피격 시 5% 확률로 데미지의 20% 무시", "최대 HP 105 증가",
            "메소 획득량 15% 증가",
        ]
        for text in ignored:
            with self.subTest(text=text):
                self.assertEqual(parse_option(text), ({}, []))

    def test_unknown_phrases_are_collected_not_zeroed(self):
        for text in ("알 수 없는 옵션 +5", "데미지 +12", "AP를 직접 투자한 INT의 2% 만큼 LUK 증가"):
            with self.subTest(text=text):
                self.assertEqual(parse_option(text), ({}, [text]))
        eff, unknown = parse_option("INT +9%, 이상한 효과 3")
        self.assertEqual((eff, unknown), ({"INT_PCT": 9.0}, ["이상한 효과 3"]))

    def test_comma_inside_number_is_not_a_separator(self):
        self.assertEqual(parse_option("최대 HP +1,250"), ({}, []))

    def test_resolve_levels(self):
        self.assertEqual(resolve_levels({"LV:9:INT": 1, "INT": 5}, 285), {"INT": 5 + 31})
        self.assertEqual(resolve_levels({"LV:9:INT": 1}, 8), {"INT": 0})


class ItemEffectsTest(unittest.TestCase):
    def test_total_option_strings_potentials_and_soul(self):
        it = item("무기", "무기", {"int": "100", "all_stat": "6", "magic_power": "20", "damage": "3",
                                "boss_damage": "10", "max_hp": "500"},
                  potential_option_1="INT +9%", potential_option_2="마력 +11", soul_option="공격력 +7",
                  additional_potential_option_1="캐릭터 기준 9레벨 당 INT +1")
        eff, unknown = bosspower.item_effects(it)
        self.assertEqual(unknown, [])
        self.assertEqual(eff, {"STR": 0.0, "INT": 100.0, "ALL_PCT": 6.0, "MAG": 31.0, "DMG": 3.0, "BOSS": 10.0, "INT_PCT": 9.0,
                               "ATT": 7.0, "LV:9:INT": 1.0})  # item_add_option의 int 999는 더하지 않음

    def test_unknown_total_option_key_and_potential_are_reported(self):
        eff, unknown = bosspower.item_effects(item("모자", "모자", {"new_key": "5"}, potential_option_1="수상한 옵션"))
        self.assertEqual(unknown, ["item_total_option.new_key=5", "수상한 옵션"])


# ------------------------------------------------------------------ 재구성 계산

class ReconstructTest(unittest.TestCase):
    JOB = bosspower.Job("INT", "LUK", "마력", "MAG")

    def test_hand_computed_example_and_percent_vs_flat(self):
        # 기준: 주스탯 A=1000 (스탯% 50, %미적용 B=100) -> 총합 1600. 대상: A +200, 스탯% 60, B +50
        ref_sums = {"main": {"a": 400, "p": 50, "b": 100}, "sub": {"a": 0, "p": 0, "b": 0},
                    "atk": {"a": 0, "p": 0, "b": 0}, "dmg": 10, "boss": 0, "crit": 0}
        target = copy.deepcopy(ref_sums)
        target["main"] = {"a": 600, "p": 60, "b": 150}
        ref_status = {"main": 1600, "sub": 100, "atk": 100, "dmg": 50, "boss": 0, "crit": 0}
        out = reconstruct(ref_status, ref_sums, target)
        self.assertAlmostEqual(out["main"], (1000 + 200) * 1.6 + 150)  # (1600-100)/1.5=1000
        target["main"] = {"a": 400, "p": 50, "b": 150}  # B만 늘면 %를 곱하지 않고 +50
        self.assertAlmostEqual(reconstruct(ref_status, ref_sums, target)["main"], 1650)
        target["main"] = {"a": 600, "p": 50, "b": 100}  # A가 200 늘면 ×1.5
        self.assertAlmostEqual(reconstruct(ref_status, ref_sums, target)["main"], 1900)
        self.assertEqual(out["dmg"], 50)

    def test_same_sums_return_reference_status(self):
        sums, _ = build_sums({"INT": 100, "INT_PCT": 20}, {"INT": 50}, self.JOB, 280)
        ref = {"main": 5000.0, "sub": 300.0, "atk": 1000.0, "dmg": 30.0, "boss": 100.0, "crit": 40.0}
        out = reconstruct(ref, sums, sums)
        for k, v in ref.items():
            self.assertAlmostEqual(out[k], v)

    def test_non_positive_inverse_is_rejected(self):
        sums, _ = build_sums({}, {"INT": 9999}, self.JOB, 280)
        with self.assertRaises(CannotCompute):
            reconstruct({"main": 100.0, "sub": 1.0, "atk": 1.0, "dmg": 0, "boss": 0, "crit": 0}, sums, sums)

    def test_build_sums_applies_all_stat_to_main_and_sub(self):
        sums, unknown = build_sums({"ALL": 10, "ALL_PCT": 6, "INT_PCT": 9, "LV:9:LUK": 1}, {"ALL": 15, "LUK": 9},
                                   self.JOB, 280)
        self.assertEqual(sums["main"], {"a": 10, "p": 15, "b": 15})
        self.assertEqual(sums["sub"], {"a": 10 + 31, "p": 6, "b": 24})
        self.assertEqual(unknown, [])
        _, unknown = build_sums({}, {"INT_PCT": 3}, self.JOB, 280)
        self.assertEqual(len(unknown), 1)  # %미적용 항목에 % 옵션이 오면 알림


class ModelTest(unittest.TestCase):
    def assertStatus(self, actual, expected):
        for key, value in expected.items():
            self.assertAlmostEqual(actual[key], value, places=6, msg=key)

    def test_hand_computed_boss_and_hunt_status_and_value(self):
        result = model().estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertEqual(result["hunt_setting"], HUNT)
        self.assertStatus(result["boss_status"], HAND_BOSS)
        self.assertStatus(result["hunt_status"], HAND_HUNT)
        self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)
        self.assertEqual(result["value"], round(result["base_power"] * HAND_MULTIPLIER))
        self.assertEqual(result["unknown"], [])

    def test_buff_on_that_days_status_does_not_change_the_result(self):
        days = scenario()  # A_HUNT 상태창에는 INT·마력·데미지 버프가 섞여 있음
        clean = copy.deepcopy(days)
        clean[A_HUNT]["stat"] = stat_response(round(30_000_000 / HAND_MULTIPLIER))  # 같은 전투력, 버프 없는 상태창
        self.assertNotEqual(days[A_HUNT]["stat"], clean[A_HUNT]["stat"])
        buffed = model(days).estimate(A_HUNT, BOSS)
        plain = model(clean).estimate(A_HUNT, BOSS)
        self.assertEqual(buffed["value"], plain["value"])
        self.assertEqual(buffed["hunt_status"], plain["hunt_status"])

    def test_same_setting_gives_multiplier_one(self):
        result = model().estimate(REF, BOSS)  # 기준일은 이미 보스 세팅
        self.assertEqual(result["multiplier"], 1.0)
        self.assertEqual(result["value"], result["base_power"])
        result = model().estimate(B_BOSS, BOSS)
        self.assertEqual(result["multiplier"], 1.0)
        self.assertEqual(result["value"], 30_000_000)

    def test_equipment_preset_with_same_content_is_same_setting_for_sets(self):
        # 장비 프리셋 3은 1과 같은 내용: 세트 변화 없음
        counts, base, changed = model().set_counts(REF, {**BOSS, "item": 3})
        self.assertEqual((counts, changed), ({"보스 장신구 세트": 2}, set()))

    def test_set_change_counts_and_options(self):
        m = model()
        counts, base, changed = m.set_counts(A_HUNT, BOSS)  # 사냥 날(응답 개수 1)에서 도미네이터 펜던트가 추가
        self.assertEqual((counts, base, changed), ({"보스 장신구 세트": 2}, {"보스 장신구 세트": 1},
                                                   {"보스 장신구 세트"}))
        result = m.estimate(A_HUNT, BOSS)
        self.assertTrue(any("보스 장신구 세트 1→2세트" in n and "올스탯 : +10" in n for n in result["set_notes"]))
        # 3세트 옵션(보공 +10%)은 2개일 때 적용되지 않아 보스 재구성의 보공이 기준과 같음
        self.assertAlmostEqual(result["boss_status"]["boss"], 200)
        # 사냥 날 응답에는 효과 표가 없어도 기준일 응답의 표를 씀 -> 올스탯·마력 세트 효과가 반영됨
        self.assertAlmostEqual(result["boss_status"]["atk"], 5174)

    def test_same_named_item_in_both_presets_is_no_set_change(self):
        days = scenario()
        for d in days.values():
            for key in ("item_equipment", "item_equipment_preset_2"):
                d["item"][key] = [i for i in d["item"][key] if i["item_equipment_slot"] != "펜던트"]
                d["item"][key].append(item("펜던트", "도미네이터 펜던트", {"int": "100"}))
        for d in (days[A_HUNT], days[B_HUNT]):
            d["set_effect"]["set_effect"][0]["total_set_count"] = 2
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertEqual(result["set_notes"], [])
        self.assertIsNone(result["reason"])

    def test_unknown_changed_item_means_no_calculation(self):
        days = scenario()
        for d in days.values():
            for key in ("item_equipment", "item_equipment_preset_2"):
                for it in d["item"][key]:
                    if it["item_name"] == "정령의 펜던트":
                        it["item_name"] = "처음 보는 펜던트"
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("처음 보는 펜던트", result["reason"])

    def test_medal_change_uses_total_option_only(self):
        days = scenario()
        for d in days.values():
            for key in ("item_equipment", "item_equipment_preset_2"):
                for it in d["item"][key]:
                    if it["item_equipment_slot"] == "훈장" and it["item_name"] == "사냥 훈장":
                        it["item_total_option"]["int"] = "30"
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        # 훈장 INT 30 만큼 사냥 재구성 주스탯이 커진다: (19940+30)*1.15+60
        self.assertAlmostEqual(result["hunt_status"]["main"], 19970 * 1.15 + 60)

    def test_changed_set_without_effect_table_cannot_be_computed(self):
        days = scenario()
        for d in days.values():
            d["set_effect"]["set_effect"][0].pop("set_option_full", None)
            d["set_effect"]["set_effect"][0]["set_effect_info"] = []
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("보스 장신구 세트", result["reason"])

    def test_unknown_phrases_are_reported_in_result(self):
        days = scenario()
        days[REF]["item"]["item_equipment"][1]["potential_option_3"] = "처음 보는 옵션 +7"
        days[A_HUNT]["ability"]["ability_info"].append({"ability_value": "이상한 어빌리티 5"})
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIn("장비 모자: 처음 보는 옵션 +7", result["unknown"])
        self.assertIn("어빌리티: 이상한 어빌리티 5", result["unknown"])

    def test_set_count_table_warning(self):
        days = scenario()
        days[REF]["set_effect"]["set_effect"][0]["total_set_count"] = 3  # 대응표로 센 개수(2)와 다름
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertTrue(any(REF in w and "보스 장신구 세트" in w for w in result["set_warnings"]))

    def test_missing_day_data_gives_reason(self):
        days = scenario()
        del days[A_HUNT]["hyper_stat"]
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("hyper_stat", result["reason"])
        result = model().estimate("2026-01-01", BOSS)
        self.assertIsNone(result["value"])

    def test_observed_ratio_shows_buff(self):
        m = model()
        base = m.observed_ratio(REF)
        self.assertAlmostEqual(m.observed_ratio(B_BOSS), base)  # 버프 없는 날은 같은 비율
        self.assertGreater(abs(m.observed_ratio(A_HUNT) - base) / base, 0.01)  # 버프가 섞인 날은 다름


class JobTest(unittest.TestCase):
    def reason(self, cls, ap_int=1453, **final):
        days = scenario()
        days[REF]["stat"] = stat_response(30_000_000, final, ap_int=ap_int)
        result = estimate_boss_power(cls, 280, days, REF, A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        return result["reason"]

    def test_unsupported_classes(self):
        for cls in ("제논", "데몬어벤져", "섀도어", "듀얼블레이드", "카데나", "데몬 어벤져"):
            with self.subTest(cls=cls):
                self.assertIn(cls.replace(" ", ""), self.reason(cls))

    def test_main_stat_not_int_or_dex_and_ties(self):
        self.assertIn("STR", self.reason("히어로", ap_int=4, **{"AP 배분 STR": 1453}))
        self.assertIn("AP", self.reason("모험가", ap_int=4))  # 모두 같아 주스탯을 못 정함

    def test_dex_job_uses_dex_str_attack(self):
        days = scenario()
        days[REF]["stat"] = stat_response(30_000_000, {"DEX": 23174, "STR": 3195, "공격력": 5174, "INT": 100},
                                          ap_int=4)
        days[REF]["stat"]["final_stat"].append({"stat_name": "AP 배분 DEX", "stat_value": "1300"})
        m = BossPowerModel("보우마스터", 280, days, REF)
        self.assertEqual((m.job.main, m.job.sub, m.job.atk), ("DEX", "STR", "공격력"))

    def test_bad_level(self):
        for level in (None, 0, "280", True):
            with self.assertRaises(CannotCompute):
                BossPowerModel("아크메이지(불,독)", level, scenario(), REF)

    def test_estimate_wrapper_returns_reason_instead_of_raising(self):
        result = estimate_boss_power("제논", 280, scenario(), REF, A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertEqual(result["unknown"], [])


class ItemDiffTest(unittest.TestCase):
    def test_diff_lines(self):
        a = [item("모자", "모자", {"int": "10"}, potential_option_1="INT +6%"), item("벨트", "벨트")]
        b = [{**item("모자", "모자", {"int": "30"}, potential_option_1="INT +9%"), "starforce": "17"},
             item("반지1", "새 반지")]
        lines = bosspower.describe_item_diff(a, b)
        self.assertEqual(len(lines), 3)
        self.assertIn("스타포스 0 → 17", lines[1] if "모자" in lines[1] else lines[0])
        text = "\n".join(lines)
        self.assertIn("int 10→30", text)
        self.assertIn("INT +6% → INT +9%", text)
        self.assertIn("제거 벨트", text)
        self.assertIn("추가 새 반지", text)
        self.assertEqual(bosspower.describe_item_diff(a, a), [])


# ------------------------------------------------------------------ --boss-check

class FakeClient:
    """character/list와 날짜 조회를 합성 응답으로 돌려주는 가짜 클라이언트. 쓰기는 모두 실패로 만든다."""

    def __init__(self, days, failures=None, roster=None, remaining=10**9):
        self.days, self.failures, self.calls_log = days, failures or {}, []
        self.roster = roster if roster is not None else [
            {"ocid": OCID, "character_name": CHAR, "world_name": "세계", "character_class": "아크메이지(불,독)",
             "character_level": 280}]
        self.calls = 0
        self.remaining_calls = remaining
        self.quota_exceeded = False
        self.save_usage = mock.Mock(side_effect=AssertionError("save_usage 호출 금지"))

    def remaining(self):
        return self.remaining_calls - self.calls

    def get(self, path, **params):
        self.calls += 1
        self.calls_log.append((path, params))
        if path == "character/list":
            return {"account_list": [{"character_list": self.roster}]}
        key = next(k for k, p in cmain.BOSS_CHECK_ENDPOINTS.items() if p == path)
        date = params["date"]
        if (key, date) in self.failures:
            raise self.failures[(key, date)]
        if date not in self.days or key not in self.days[date]:
            raise NexonError(f"HTTP 400 {path}: 없음")
        return self.days[date][key]


CFG = {"characters": {"boss_presets": {CHAR: {"hyper_stat": [1], "ability": [1], "item": [1, 3]}}},
       "api": {"daily_budget": 800}}


class BossCheckTest(unittest.TestCase):
    def run_check(self, days=None, cfg=None, **client_kwargs):
        self.client = FakeClient(scenario() if days is None else days, **client_kwargs)
        lines = []
        with mock.patch.object(cmain, "Client", return_value=self.client), \
                mock.patch.object(Path, "write_text", side_effect=AssertionError("파일 쓰기 금지")), \
                mock.patch.object(Path, "mkdir", side_effect=AssertionError("폴더 생성 금지")), \
                mock.patch.object(cmain, "write_json", side_effect=AssertionError("write_json 금지")):
            code = cmain.boss_check(CFG if cfg is None else cfg, out=lines.append)
        self.log = "\n".join(lines)
        return code

    def test_passes_with_exact_data_and_calls_21_times_without_writing(self):
        self.assertEqual(self.run_check(), 0, self.log)
        self.assertEqual(self.client.calls, 21)
        self.client.save_usage.assert_not_called()
        self.assertEqual(sum(1 for p, _ in self.client.calls_log if p == "character/list"), 1)
        dated = [(p, q["date"]) for p, q in self.client.calls_log if p != "character/list"]
        self.assertEqual({d for _, d in dated}, {REF, A_HUNT, B_HUNT, B_BOSS})
        self.assertEqual(len(set(dated)), 20)
        self.assertNotIn(OCID, self.log)
        for needle in ("사냥 재구성", "보스 재구성", "식 비율", "오차 +0.00%", "item_total_option", "set-effect 응답 구조",
                       "보스 장신구 세트 1→2세트", "결과: 통과"):
            self.assertIn(needle, self.log)

    def test_fails_when_error_exceeds_tolerance(self):
        days = scenario()
        days[B_BOSS]["stat"] = stat_response(30_000_000 * 1.2)  # 실제 보스 전투력이 20% 높음
        self.assertEqual(self.run_check(days), 1, self.log)
        self.assertIn("허용 3.0% 초과", self.log)

    def test_failed_lookups_are_logged_masked_and_run_continues(self):
        failures = {("ability", A_HUNT): NexonError(f"HTTP 400 character/ability?ocid={OCID}: 오류"),
                    ("stat", B_BOSS): ValueError(f"빈 본문 {OCID}")}
        self.assertEqual(self.run_check(failures=failures), 1, self.log)
        self.assertNotIn(OCID, self.log)
        self.assertIn("ocid=***", self.log)
        self.assertEqual(self.client.calls, 21)
        self.assertIn("조회 실패", self.log)
        self.assertIn("B:", self.log)  # B는 끝까지 처리 (실제값 없음을 알림)
        self.assertIn("계산하지 못함", self.log)

    def test_every_lookup_fails(self):
        failures = {(k, d): NexonError("HTTP 500") for k in cmain.BOSS_CHECK_ENDPOINTS
                    for d in (REF, A_HUNT, B_HUNT, B_BOSS)}
        self.assertEqual(self.run_check(failures=failures), 1, self.log)
        self.assertIn("재구성 모델을 만들지 못함", self.log)

    def test_quota_error_stops_further_calls(self):
        failures = {("stat", REF): NexonQuotaError("HTTP 429 character/stat: 호출 한도 초과")}
        self.assertEqual(self.run_check(failures=failures), 1)
        self.assertEqual(self.client.calls, 2)  # 목록 + 한도 초과가 난 첫 조회
        self.assertIn("호출 한도 초과", self.log)

    def test_budget_exhausted_skips_lookups(self):
        self.assertEqual(self.run_check(remaining=1), 1)
        self.assertEqual(self.client.calls, 1)
        self.assertIn("예산", self.log)

    def test_roster_failure_and_missing_character(self):
        client = FakeClient(scenario())
        client.get = mock.Mock(side_effect=NexonError("HTTP 500 character/list"))
        with mock.patch.object(cmain, "Client", return_value=client):
            self.assertEqual(cmain.boss_check(CFG, out=lambda s: None), 1)
        self.assertEqual(self.run_check(roster=[]), 1)
        self.assertEqual(self.client.calls, 1)
        self.assertIn("없음", self.log)

    def test_missing_boss_presets_config_makes_no_calls(self):
        for cfg in ({}, {"characters": {"boss_presets": {CHAR: {"hyper_stat": [1]}}}}):
            with self.subTest(cfg=cfg):
                self.assertEqual(self.run_check(cfg=cfg), 1)
                self.assertEqual(self.client.calls, 0)

    def test_main_dispatches_before_loading_saved_data(self):
        with mock.patch.object(cmain, "load_config", return_value=CFG), \
                mock.patch.object(cmain, "load_saved", side_effect=AssertionError("저장 데이터 읽기 금지")), \
                mock.patch.object(cmain, "boss_check", return_value=0) as check:
            self.assertEqual(cmain.main(["--boss-check"]), 0)
        check.assert_called_once_with(CFG)

    def test_set_effect_shape_log_has_no_values(self):
        self.run_check()
        shape_line = next(line for line in self.log.splitlines() if "set-effect 응답 구조" in line)
        self.assertIn("set_option_full", shape_line)
        self.assertNotIn("올스탯", shape_line)


if __name__ == "__main__":
    unittest.main()
