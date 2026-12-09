"""보스 세팅 전투력 추정(collector.bosspower)과 --boss-check 테스트. 네트워크·실제 data/·config.toml을 쓰지 않습니다."""
import copy
import io
import json
import shutil
import tempfile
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
BOSS = {"item": 1, "ability": 1, "hyper_stat": 1, "link": 1, "union": 1}
HUNT = {"item": 2, "ability": 2, "hyper_stat": 2, "link": 2, "union": 2}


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
# 링크 스킬 프리셋 (실제 응답 형태). 1 = 보스, 2 = 사냥, 3 = 비어 있음
def link(name, level, effect):
    return {"skill_name": name, "skill_level": level, "skill_effect": effect, "skill_icon": "x"}


DEMON = link("데몬스 퓨리", 2, "보스 몬스터 공격 시 데미지 15% 증가")
WILD = link("와일드 레이지", 2, "데미지 10% 증가")
JUDGE = link("판단", 2, "크리티컬 데미지 4% 증가")
SOUL = link("소울 컨트랙트", 1, "10초 동안 데미지 60% 증가\n재사용 대기시간 60초")
LINKS = {1: [DEMON, JUDGE, SOUL], 2: [WILD, JUDGE], 3: []}
# 유니온 상태 스탯 프리셋 (실제 응답 형태). 1 = 보스, 2 = 사냥
UNIONS = {
    1: ["크리티컬 데미지 20.00% 증가", "보스 몬스터 공격 시 데미지 40% 증가", "버프 지속시간 30% 증가",
        "방어율 무시 40% 증가"],
    2: ["크리티컬 데미지 20.00% 증가", "획득 경험치 10.0% 증가", "일반 몬스터 공격 시 데미지 40% 증가",
        "버프 지속시간 30% 증가"],
    3: [],
}


def symbol(name, **stats):
    return {"symbol_name": name, "symbol_level": 20, **{f"symbol_{k}": str(v) for k, v in
            {"str": 0, "dex": 0, "int": 0, "luk": 0, **stats}.items()}}


# 심볼 (모든 날 같음): INT 300(2개 합), LUK 100. 스탯%가 곱해지지 않는 B
SYMBOLS = [symbol("아케인심볼 : 소멸의 여로", int=200, luk=100), symbol("어센틱심볼 : 세르니움", int=100)]
# 기준일(보스 세팅) 상태창. A=20000(INT)·3000(LUK)·5000(마력)에서 손으로 만든 값
# 주스탯 20000×1.15 + B(어빌 54 + 하이퍼 120 + 심볼 300), 부스탯 3000×1.06 + B(올스탯 15 + 심볼 100), 마력 5000×1.03 + B 24
REF_STAT = {"INT": 23474, "LUK": 3295, "마력": 5174, "데미지": 100, "보스 몬스터 데미지": 200, "크리티컬 데미지": 60}
# 손으로 계산한 재구성 결과 (스탯 = (A + 세팅 차이) × (1+p) + B)
HAND_BOSS = {"main": 23474, "sub": 3295, "atk": 5174, "dmg": 100, "boss": 200, "crit": 60}
# 사냥: 데미지 100 + (하이퍼 9 + 와일드 레이지 10) - 하이퍼 39 = 80
#       보공 200 + 40(잠재) - (40 + 데몬스 퓨리 15 + 유니온 40) = 145, 크뎀 60 + (0+4+20) - (13+4+20) = 47
HAND_HUNT = {"main": 19940 * 1.15 + 60 + 300, "sub": 2990 * 1.06 + 9 + 100, "atk": 4995 * 1.03 + 15,
             "dmg": 80, "boss": 145, "crit": 47}


def hand_factor(s):
    return (4 * s["main"] + s["sub"]) / 100 * s["atk"] * (100 + s["dmg"] + s["boss"]) / 100 \
        * (135 + s["crit"]) / 100 * 1.1


# 전투력 배수는 링크 스킬을 뺀 상태창으로 계산 (전투력은 링크를 반영하지 않음): 링크 몫만 뺌
# 보스 링크 1: 보공 15·크뎀 4, 사냥 링크 2: 데미지 10·크뎀 4. 기준일 상태창에는 링크가 들어 있어 기준일 쪽은 그대로 둠
HAND_BOSS_POWER = {**HAND_BOSS, "boss": 200 - 15, "crit": 60 - 4}
HAND_HUNT_POWER = {**HAND_HUNT, "dmg": 80 - 10, "crit": 47 - 4}
HAND_MULTIPLIER = hand_factor(HAND_BOSS_POWER) / hand_factor(HAND_HUNT_POWER)


def stat_response(power, final=None, ap_int=1453):
    values = {**REF_STAT, "전투력": power, "AP 배분 STR": 4, "AP 배분 DEX": 4, "AP 배분 INT": ap_int,
              "AP 배분 LUK": 4, **(final or {})}
    return {"date": None, "character_class": "아크메이지(불,독)",
            "final_stat": [{"stat_name": k, "stat_value": str(v)} for k, v in values.items()]}


def day(applied=(1, 1, 1), power=30_000_000, final=None, tiers_in_response=True, boss_items=None,
        hunt_items=None, ap_int=1453, link_no=1, union_no=1, symbols=None):
    """한 날짜의 여덟 응답. applied = (장비, 어빌리티, 하이퍼스탯) 적용 중 프리셋, link_no·union_no = 링크·유니온 적용 중 프리셋"""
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
        "link_skill": {"date": None, "character_class": "아크메이지(불,독)",
                       "character_link_skill": copy.deepcopy(LINKS[link_no]),
                       **{f"character_link_skill_preset_{n}": copy.deepcopy(v) for n, v in LINKS.items()}},
        "union_raider": {"date": None, "use_preset_no": union_no, "union_state_stat": list(UNIONS[union_no]),
                         "union_raider_stat": ["STR 100 증가"],  # 공격대원 효과는 더하지 않음
                         "union_state_stat_preset": [{"preset_no": n, "union_state_stat": list(UNIONS.get(n, []))}
                                                     for n in range(1, 6)]},
        "symbol": {"date": None, "character_class": "아크메이지(불,독)",
                   "symbol": copy.deepcopy(SYMBOLS if symbols is None else symbols)},
    }


def scenario():
    """기준일은 보스 세팅, 나머지 사냥 날은 사냥 세팅(링크 2·유니온 2)이 적용 중 (하루는 버프로 상태창이 달라짐)"""
    return {
        REF: day((1, 1, 1)),
        A_HUNT: day((2, 2, 2), power=round(30_000_000 / HAND_MULTIPLIER), tiers_in_response=False,
                    final={"INT": 99999, "마력": 7777, "데미지": 555}, link_no=2, union_no=2),  # 버프가 섞인 상태창
        B_HUNT: day((2, 2, 2), power=round(30_000_000 / HAND_MULTIPLIER), tiers_in_response=False,
                    link_no=2, union_no=2),
        B_BOSS: day((1, 1, 1)),
    }


def model(days=None, cls="아크메이지(불,독)", level=280):
    return BossPowerModel(cls, level, days or scenario(), REF)


# 저장된 기록으로 추정한 실제 상황: 핑크빛 성배가 보스 장신구 세트라면 사냥(응답 4)·보스(응답 5) 모두 대응표 개수와 일치
R_COMMON = [WEAPON, HAT, BELT, item("눈장식", "아쿠아틱 레터 눈장식"), item("얼굴장식", "블랙빈 마크"),
            item("컵", "핑크빛 성배")]  # 대응표 세트: 골든 클로버·아쿠아틱·블랙빈 + 핑크빛 성배 = 4개
R_BOSS = [*R_COMMON, item("펜던트", "도미네이터 펜던트", {"int": "100"}), item("훈장", "보스 훈장")]  # 세트 5개
R_HUNT = [*R_COMMON, item("펜던트", "정령의 펜던트", {"int": "50"}), item("반지1", "어센던트 펄스 링"),
          item("반지2", "테네브리스 원정대 반지"), item("반지3", "그리드 펜던트"), item("훈장", "사냥 훈장")]  # 세트 4개
R_TIERS = [*TIERS, {"set_count": 4, "set_option": "마력 : +10"},
           {"set_count": 5, "set_option": "보스 몬스터 공격 시 데미지 : +20%"}]


def real_set_scenario(hunt_api=4, boss_api=5):
    """위 실제 상황의 네 날. 세트 응답 개수: 사냥 날 hunt_api, 보스 날 boss_api"""
    kw = {"boss_items": R_BOSS, "hunt_items": R_HUNT}
    power = round(30_000_000 / HAND_MULTIPLIER)
    days = {REF: day((1, 1, 1), **kw), B_BOSS: day((1, 1, 1), **kw),
            A_HUNT: day((2, 2, 2), power=power, link_no=2, union_no=2, **kw),
            B_HUNT: day((2, 2, 2), power=power, link_no=2, union_no=2, **kw)}
    for date, d in days.items():
        entry = d["set_effect"]["set_effect"][0]
        entry["total_set_count"] = boss_api if date in (REF, B_BOSS) else hunt_api
        entry["set_option_full"], entry["set_effect_info"] = copy.deepcopy(R_TIERS), []
    return days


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
            "메소 획득량 15% 증가", "상태 이상에 걸린 대상 공격 시 데미지 5% 증가",
            "상태이상에 걸린 대상 공격 시 데미지 +8%", "상태 이상 내성 +10",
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


class LinkEffectsTest(unittest.TestCase):
    def test_always_on_phrases_of_real_responses(self):
        cases = [
            (link("와일드 레이지", 2, "데미지 10% 증가"), {"DMG": 10}),
            (link("데몬스 퓨리", 2, "보스 몬스터 공격 시 데미지 15% 증가"), {"BOSS": 15}),
            (link("판단", 2, "크리티컬 데미지 4% 증가"), {"CRIT": 4}),
            # 뒤의 회복 문구와 재발동 대기시간은 더하지 않음
            (link("이네이트 기프트", 3, "데미지 5% 증가\n공격 시 100% 확률로 5초 동안 매초 최대 HP/MP의 2% 회복\n재발동 대기시간 30초"),
             {"DMG": 5}),
            (link("하이브리드 로직", 3, "모든 능력치 10% 증가"), {"ALL_PCT": 10}),
            (link("시그너스 블레스", 3, "공격력과 마력 21, 상태 이상 내성 12, 모든 속성 내성 12% 증가"),
             {"ATT": 21, "MAG": 21}),
        ]
        for skill, expected in cases:
            with self.subTest(skill=skill["skill_name"]):
                eff, unknown, unlisted = bosspower.link_effects([skill])
                self.assertEqual(eff, {k: float(v) for k, v in expected.items()})
                self.assertEqual((unknown, unlisted), ([], set()))

    def test_several_skills_are_summed(self):
        eff, unknown, unlisted = bosspower.link_effects(
            [link("와일드 레이지", 2, "데미지 10% 증가"), link("이네이트 기프트", 3, "데미지 5% 증가\n재발동 대기시간 30초"),
             link("판단", 2, "크리티컬 데미지 4% 증가")])
        self.assertEqual(eff, {"DMG": 15.0, "CRIT": 4.0})

    def test_conditional_skills_add_nothing(self):
        for skill in (link("소울 컨트랙트", 1, "10초 동안 데미지 60% 증가\n재사용 대기시간 60초"),
                      link("프라이어 프리퍼레이션", 3, "5초 동안 크리티컬 데미지 10% 증가")):
            with self.subTest(skill=skill["skill_name"]):
                self.assertEqual(bosspower.link_effects([skill]), ({}, [], set()))

    def test_changed_phrase_format_is_unknown_not_zero(self):
        eff, unknown, unlisted = bosspower.link_effects(
            [link("와일드 레이지", 2, "10초 동안 데미지 10% 증가"), link("판단", 2, "크리티컬 데미지 4% 증가")])
        self.assertEqual(eff, {"CRIT": 4.0})  # 해석한 스킬만 더함
        self.assertEqual(len(unknown), 1)
        self.assertIn("와일드 레이지", unknown[0])
        self.assertEqual(unlisted, set())

    def test_skill_not_in_table_is_unlisted(self):
        eff, unknown, unlisted = bosspower.link_effects([link("처음 보는 링크", 1, "데미지 99% 증가")])
        self.assertEqual((eff, unknown, unlisted), ({}, [], {"처음 보는 링크"}))

    def test_empty_and_malformed_entries(self):
        for skills in (None, [], [None, "x", {"skill_level": 1}]):
            with self.subTest(skills=skills):
                self.assertEqual(bosspower.link_effects(skills), ({}, [], set()))


class LinkAppliedNoTest(unittest.TestCase):
    def resp(self, applied, **presets):
        return {"character_link_skill": applied,
                **{f"character_link_skill_preset_{n}": v for n, v in presets.items()}}

    def test_matches_regardless_of_order(self):
        a, b, c = link("판단", 2, "x"), link("와일드 레이지", 2, "y"), link("소울 컨트랙트", 1, "z")
        resp = self.resp([c, a, b], **{"1": [a], "2": [b, c, a], "3": []})
        self.assertEqual(bosspower.link_applied_no(resp), 2)
        self.assertEqual(bosspower.link_applied_no(self.resp([a], **{"1": [a], "2": [b], "3": []})), 1)
        self.assertEqual(bosspower.link_applied_no(self.resp([], **{"1": [a], "2": [b], "3": []})), 3)

    def test_mismatch_is_zero(self):
        a, b = link("판단", 2, "x"), link("와일드 레이지", 2, "y")
        self.assertEqual(bosspower.link_applied_no(self.resp([a, b], **{"1": [a], "2": [b], "3": []})), 0)
        # 이름이 같아도 레벨이 다르면 다른 프리셋
        self.assertEqual(bosspower.link_applied_no(self.resp([link("판단", 3, "x")], **{"1": [a], "2": [b], "3": []})), 0)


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
        # 링크·유니온 번호가 세팅에 들어 있고, 사냥 날 응답의 적용 중 링크는 프리셋 2로 찾아짐
        self.assertEqual((result["hunt_setting"]["link"], result["hunt_setting"]["union"]), (2, 2))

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
        # 훈장 INT 30 만큼 사냥 재구성 주스탯이 커진다: (19940+30)*1.15+60+심볼 300
        self.assertAlmostEqual(result["hunt_status"]["main"], 19970 * 1.15 + 60 + 300)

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
        self.assertIsNone(result["value"])  # 계산에 쓰인 합계에 있으므로 0으로 두지 않고 계산하지 않음
        self.assertIn("모르는 문구 2개", result["reason"])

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
        for key in ("link_skill", "union_raider", "symbol"):
            with self.subTest(key=key):
                days = scenario()
                del days[A_HUNT][key]
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn(key, result["reason"])
                days = scenario()
                del days[REF][key]  # 기준일 응답이 없으면 모델 자체를 만들지 못함
                with self.assertRaises(CannotCompute):
                    model(days)

    def test_observed_ratio_shows_buff(self):
        m = model()
        base = m.observed_ratio(REF)
        self.assertAlmostEqual(m.observed_ratio(B_BOSS), base)  # 버프 없는 날은 같은 비율
        self.assertGreater(abs(m.observed_ratio(A_HUNT) - base) / base, 0.01)  # 버프가 섞인 날은 다름

    # -- 링크 스킬·유니온·심볼
    def test_link_and_union_differences_reach_damage_boss_and_crit(self):
        m = model()  # 기준일(REF)은 링크 1·유니온 1: 데몬스 퓨리(보공 15)·판단(크뎀 4), 유니온 보공 40·크뎀 20
        cases = [
            # (세팅 변경, 데미지, 보공, 크뎀) 기준일 상태창은 데미지 100·보공 200·크뎀 60
            ({}, 100, 200, 60),
            ({"link": 2}, 100 + 10, 200 - 15, 60),            # 와일드 레이지 데미지 +10, 데몬스 퓨리 -15, 판단은 같음
            ({"union": 2}, 100, 200 - 40, 60),                # 유니온 보공 40 사라짐, 크뎀 20은 같음
            ({"link": 2, "union": 2}, 100 + 10, 200 - 55, 60),
            ({"link": 3}, 100, 200 - 15, 60 - 4),             # 링크 프리셋 3은 비어 있음
            ({"union": 3}, 100, 200 - 40, 60 - 20),           # 유니온 프리셋 3은 비어 있음
        ]
        for change, dmg, boss, crit in cases:
            with self.subTest(change=change):
                status = m.status(REF, {**BOSS, **change})
                self.assertStatus(status, {"dmg": dmg, "boss": boss, "crit": crit, "main": 23474, "sub": 3295,
                                           "atk": 5174})

    def test_conditional_link_skill_and_ignored_union_lines_are_not_added(self):
        # 보스 링크 1의 소울 컨트랙트(데미지 60)·유니온의 경험치·일반 몬스터·버프 지속시간·방어율 무시는 효과에 없음
        sums = model().sums(REF, BOSS)
        self.assertEqual((sums["dmg"], sums["boss"], sums["crit"]), (39, 40 + 15 + 40, 13 + 4 + 20))
        self.assertEqual(sums["unknown"], [])

    def test_symbols_are_added_to_b_without_percent(self):
        days = scenario()
        days[A_HUNT]["symbol"]["symbol"] = [symbol("a", int=400, luk=150), symbol("b", int=100)]  # INT +200, LUK +50
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        # 스탯%(15%, 6%)가 곱해지지 않고 그대로 더해짐: 보스 재구성 = 기준일 + 200, 사냥 재구성 = 기존 + 200
        self.assertStatus(result["boss_status"], {"main": 23474 + 200, "sub": 3295 + 50, "atk": 5174})
        self.assertStatus(result["hunt_status"], {"main": 19940 * 1.15 + 60 + 500, "sub": 2990 * 1.06 + 9 + 150,
                                                  "atk": 4995 * 1.03 + 15})
        # 기준일의 심볼은 기준일 값(INT 300)으로 빠지므로 같은 날의 두 세팅끼리는 심볼이 상쇄됨
        same_day = model(days).status(A_HUNT, HUNT)
        self.assertAlmostEqual(same_day["main"], 19940 * 1.15 + 60 + 500)

    def test_symbol_text_numbers_are_read(self):
        days = scenario()
        days[REF]["symbol"]["symbol"] = [symbol("x", int=0), {**symbol("y"), "symbol_int": "1,000"}]
        self.assertEqual(model(days).sums(REF, BOSS)["main"]["b"], 174 + 1000)

    def test_broken_symbol_response_gives_reason_not_zero(self):
        good = symbol("a", int=100)
        cases = {
            "symbol이 목록이 아님": ("x", None, {}, 5),
            "항목이 dict가 아님": [good, "이상한 항목"],
            "symbol_luk 없음": [good, {k: v for k, v in good.items() if k != "symbol_luk"}],
            "숫자가 아님": [good, {**good, "symbol_int": "많음"}],
            "값이 None": [good, {**good, "symbol_str": None}],
            "값이 bool": [good, {**good, "symbol_dex": True}],
        }
        for name, bad in cases.items():
            for value in (bad if isinstance(bad, tuple) else (bad,)):
                with self.subTest(case=name, value=value):
                    days = scenario()
                    days[A_HUNT]["symbol"]["symbol"] = value
                    result = model(days).estimate(A_HUNT, BOSS)
                    self.assertIsNone(result["value"])
                    self.assertIn(A_HUNT, result["reason"])
                    self.assertIn("symbol", result["reason"])
                    days = scenario()
                    days[REF]["symbol"]["symbol"] = value  # 기준일이 깨지면 모델을 만들 수 없음
                    with self.assertRaises(CannotCompute):
                        model(days)

    def test_broken_symbol_on_unused_date_does_not_block(self):
        days = scenario()
        days[B_BOSS]["symbol"]["symbol"] = "깨짐"
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)

    def test_empty_symbols_are_allowed_only_when_both_sides_are_empty(self):
        days = scenario()
        for d in days.values():
            d["symbol"]["symbol"] = []  # 심볼이 없는 캐릭터
        m = model(days)
        self.assertEqual(m.sums(REF, BOSS)["main"]["b"], 174)
        self.assertIsNone(m.estimate(A_HUNT, BOSS)["reason"])
        for empty_date in (A_HUNT, REF):  # 대상 날짜만, 또는 기준일만 비어 있음
            with self.subTest(empty=empty_date):
                days = scenario()
                days[empty_date]["symbol"]["symbol"] = []
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn("심볼", result["reason"])
                self.assertIn("한쪽만 비어", result["reason"])

    def test_broken_set_effect_response_gives_reason(self):
        for broken in ("x", {}, None, 5):
            with self.subTest(value=broken):
                days = scenario()
                days[A_HUNT]["set_effect"]["set_effect"] = broken
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn(A_HUNT, result["reason"])
                self.assertIn("set_effect", result["reason"])
                self.assertIsNone(model(days).estimate(B_BOSS, BOSS)["reason"])  # 다른 날짜는 영향 없음
                days = scenario()
                days[REF]["set_effect"]["set_effect"] = broken
                with self.assertRaises(CannotCompute):
                    model(days)

    def test_broken_set_effect_of_other_date_does_not_break_model_creation(self):
        for broken in ("x", {"a": 1}, 5, ["x", None, {"set_name": "보스 장신구 세트", "set_option_full": "y",
                                                       "set_effect_info": [None, 3]}]):
            with self.subTest(value=broken):
                days = scenario()
                days[B_HUNT]["set_effect"]["set_effect"] = broken
                days[B_BOSS]["set_effect"] = "깨진 응답"  # 응답 자체가 dict가 아님 (모델 생성 시 건너뜀)
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["reason"])
                self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)

    def test_empty_set_effect_list_is_allowed_without_set_items(self):
        # 세트 장비가 하나도 없으면 빈 목록이 정상 (착용 중인데 빈 목록인 경우는 BrokenResponseTest)
        days = scenario()
        rename = {"골든 클로버 벨트": "그리드 펜던트", "도미네이터 펜던트": "컨티뉴어스 링"}
        for d in days.values():
            d["set_effect"]["set_effect"] = []
            for key, items in d["item"].items():
                for it in items if key.startswith("item_equipment") else []:
                    it["item_name"] = rename.get(it["item_name"], it["item_name"])
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertIsNotNone(result["value"])
        self.assertEqual(result["set_warnings"], [])

    def test_item_total_option_not_dict_gives_reason(self):
        for broken in (None, "x", ["int"]):
            for key in ("item_equipment", "item_equipment_preset_1"):  # 사냥(적용 중 2)과 보스(1) 쪽 모두
                with self.subTest(value=broken, key=key):
                    days = scenario()
                    days[A_HUNT]["item"][key][1]["item_total_option"] = broken
                    result = model(days).estimate(A_HUNT, BOSS)
                    self.assertIsNone(result["value"])
                    self.assertIn("item_total_option", result["reason"])
                    self.assertIn(A_HUNT, result["reason"])

    def test_item_total_option_missing_on_unused_preset_does_not_block(self):
        days = scenario()
        days[A_HUNT]["item"]["item_equipment_preset_3"][1]["item_total_option"] = None  # 계산에 쓰지 않는 프리셋
        self.assertIsNone(model(days).estimate(A_HUNT, BOSS)["reason"])

    def test_ability_info_not_list_gives_reason(self):
        for broken in ("x", {"ability_value": "INT 1 증가"}, 5):
            with self.subTest(applied=broken):  # 사냥 날의 적용 중(2) 어빌리티
                days = scenario()
                days[A_HUNT]["ability"]["ability_info"] = broken
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn("ability_info", result["reason"])
                self.assertIn(A_HUNT, result["reason"])
        for broken in ("x", None, {}):
            with self.subTest(preset=broken):  # 사냥 날의 보스 어빌리티 프리셋 1
                days = scenario()
                days[A_HUNT]["ability"]["ability_preset_1"]["ability_info"] = broken
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn("ability_info", result["reason"])

    def test_empty_ability_list_is_allowed_and_unused_preset_is_ignored(self):
        days = scenario()
        days[A_HUNT]["ability"]["ability_preset_3"]["ability_info"] = "깨짐"  # 쓰지 않는 프리셋
        days[A_HUNT]["ability"]["ability_preset_2"]["ability_info"] = []  # 적용 중 2도 빈 목록
        days[A_HUNT]["ability"]["ability_info"] = []
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        # 빈 어빌리티: 사냥 부스탯 b에서 LUK 9가 빠짐 (2990*1.06 + 0 + 심볼 100)
        self.assertAlmostEqual(result["hunt_status"]["sub"], 2990 * 1.06 + 100)

    def test_hybrid_logic_and_cygnus_blessing_on_one_side(self):
        days = scenario()
        self.add_skill(days, (1,), link("하이브리드 로직", 3, "모든 능력치 10% 증가"))  # 보스 링크에만: 스탯% p +10
        self.add_skill(days, (2,), link("시그너스 블레스", 3, "공격력과 마력 21, 상태 이상 내성 12, 모든 속성 내성 12% 증가"))
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        # 기준일(보스): 주스탯 p=9+6+10=25, B=174+300 -> A=(23474-474)/1.25=18400
        #              부스탯 p=6+10=16, B=15+100 -> A=(3295-115)/1.16, 마력 p=3, B=24 -> A=5000
        # 사냥: 장비·세트 A 차이(주스탯·부스탯 -60/-10, 마력 -5 +시그너스 21), p는 하이브리드가 없어 15·6·3
        hunt = {"main": (23000 / 1.25 - 60) * 1.15 + 60 + 300, "sub": (3180 / 1.16 - 10) * 1.06 + 9 + 100,
                "atk": (5000 - 5 + 21) * 1.03 + 15, "dmg": 80, "boss": 145, "crit": 47}
        self.assertStatus(result["hunt_status"], hunt)
        self.assertStatus(result["boss_status"], HAND_BOSS)  # 보스 세팅은 기준일 세팅과 같음
        # 전투력용 상태창은 링크(하이브리드 로직의 스탯%·시그너스 블레스 마력·데미지·보공·크뎀)를 모두 뺌
        # 보스: 기준일 A(18400, 2741.38, 5000)에 하이브리드 없는 p(15, 6, 3)를 적용, 사냥: 시그너스 21 제외
        boss_power = {"main": 23000 / 1.25 * 1.15 + 474, "sub": 3180 / 1.16 * 1.06 + 115, "atk": 5174,
                      "dmg": 100, "boss": 185, "crit": 56}
        hunt_power = {**hunt, "atk": (5000 - 5) * 1.03 + 15, "dmg": 70, "crit": 43}
        m = model(days)
        self.assertStatus(m.power_status(A_HUNT, BOSS), boss_power)
        self.assertStatus(m.power_status(A_HUNT, HUNT), hunt_power)
        self.assertEqual(result["value"], round(result["base_power"] * hand_factor(boss_power) / hand_factor(hunt_power)))

    def test_link_preset_change_alone_does_not_change_power_multiplier(self):
        # 근거: 게임에서 링크만 사냥 -> 보스 프리셋으로 바꿔도 전투력이 그대로(42,437,716 -> 42,437,716)
        days = scenario()
        self.add_skill(days, (1,), link("하이브리드 로직", 3, "모든 능력치 10% 증가"))  # 스탯%
        self.add_skill(days, (1,), link("시그너스 블레스", 3, "공격력과 마력 25, 상태 이상 내성 12, 모든 속성 내성 12% 증가"))  # 마력
        self.add_skill(days, (2,), link("이네이트 기프트", 3, "데미지 5% 증가" + chr(10) + "재발동 대기시간 30초"))
        m = model(days)
        for no in (1, 3):  # 3은 빈 프리셋
            with self.subTest(link=no):
                result = m.estimate(A_HUNT, {**HUNT, "link": no})
                self.assertIsNone(result["reason"])
                self.assertAlmostEqual(result["multiplier"], 1.0, places=12)
                self.assertEqual(result["value"], result["base_power"])
                # 링크가 다르므로 링크 포함 상태창은 데미지·보공·크뎀·마력·스탯%가 달라짐 (상태창에는 링크가 들어 있음)
                self.assertNotEqual(result["boss_status"], result["hunt_status"])
        linked = m.estimate(A_HUNT, {**HUNT, "link": 1})
        self.assertEqual(linked["boss_status"]["boss"] - linked["hunt_status"]["boss"], 15)  # 데몬스 퓨리
        self.assertAlmostEqual(linked["boss_status"]["atk"] - linked["hunt_status"]["atk"], 25 * 1.03)  # 시그너스(A)
        self.assertGreater(linked["boss_status"]["main"], linked["hunt_status"]["main"])  # 하이브리드 로직 p
        self.assertStatus(m.power_status(A_HUNT, {**HUNT, "link": 1}), m.power_status(A_HUNT, HUNT))

    def test_power_status_keeps_link_in_reference_but_removes_it_from_target(self):
        m = model()
        # 기준일(링크 1 포함)과 같은 세팅: 상태창은 기준일과 같지만 전투력용은 링크 몫(보공 15·크뎀 4)이 빠짐
        self.assertStatus(m.status(REF, BOSS), HAND_BOSS)
        self.assertStatus(m.power_status(REF, BOSS), HAND_BOSS_POWER)
        self.assertStatus(m.power_status(A_HUNT, HUNT), HAND_HUNT_POWER)

    def test_cygnus_blessing_attack_is_a_so_percent_applies(self):
        # 근거: 같은 버프 조건의 두 날 마력 차이 6 = 시그너스 블레스 +4 × 마력% 1.39(5.56)에 가까움 (반올림 포함)
        days = scenario()
        text = "공격력과 마력 {}, 상태 이상 내성 12, 모든 속성 내성 12% 증가"
        self.add_skill(days, (1,), link("시그너스 블레스", 3, text.format(21)))  # 기준일(보스 링크)
        self.add_skill(days, (2,), link("시그너스 블레스", 3, text.format(25)))  # 사냥 링크: +4
        m = model(days)
        # 기준일 마력 5174 = A×1.03 + B(하이퍼 24) -> A = 5000 (시그너스 21은 A에 포함)
        # 사냥: A = 5000 + (25 - 21) - 세트 마력 5, B = 15
        self.assertAlmostEqual(m.status(A_HUNT, HUNT)["atk"], (5000 + 4 - 5) * 1.03 + 15)
        # 링크만 바꾸면(장비 같음) 마력 +4가 마력% 적용 후로 들어가 5174 + 4×1.03
        self.assertAlmostEqual(m.status(REF, {**BOSS, "link": 2})["atk"], 5174 + 4 * 1.03)
        sums = m.sums(REF, {**BOSS, "link": 2})
        self.assertEqual(sums["atk"], {"a": 1000.0 + 5 + 25, "p": 3.0, "b": 24.0})  # a = 무기 1000 + 세트 5 + 시그너스 25

    def test_reference_day_in_hunt_setting(self):
        # 기준일(2026-12-03 실제와 같음)의 날짜 조회가 사냥 세팅이고 상태창이 사냥 재구성값과 같음
        days = scenario()
        hunt_final = {"INT": 19940 * 1.15 + 360, "LUK": 2990 * 1.06 + 109, "마력": 4995 * 1.03 + 15,
                      "데미지": 80, "보스 몬스터 데미지": 145, "크리티컬 데미지": 47}
        days[REF] = day((2, 2, 2), power=30_000_000, final=hunt_final, link_no=2, union_no=2)
        m = model(days)
        self.assertEqual(m.ref_setting, HUNT)
        result = m.estimate(REF, BOSS)
        self.assertIsNone(result["reason"])
        self.assertEqual(result["hunt_setting"], HUNT)
        self.assertStatus(result["hunt_status"], HAND_HUNT)
        self.assertStatus(result["boss_status"], HAND_BOSS)
        self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)
        self.assertEqual(result["value"], round(30_000_000 * HAND_MULTIPLIER))
        other = m.estimate(A_HUNT, BOSS)  # 다른 사냥 날도 같은 보스 상태창
        self.assertStatus(other["boss_status"], HAND_BOSS)

    def add_skill(self, days, nos, skill):
        for d in days.values():
            resp = d["link_skill"]
            applied_no = bosspower.link_applied_no(resp)
            for no in nos:
                resp[f"character_link_skill_preset_{no}"].append(copy.deepcopy(skill))
            if applied_no in nos:
                resp["character_link_skill"].append(copy.deepcopy(skill))

    def test_unlisted_link_skill_on_one_side_means_no_calculation(self):
        days = scenario()
        self.add_skill(days, (2,), link("처음 보는 링크", 1, "데미지 99% 증가"))  # 사냥 링크에만 있음
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("처음 보는 링크", result["reason"])
        days = scenario()
        self.add_skill(days, (1,), link("처음 보는 링크", 1, "데미지 99% 증가"))  # 보스 링크에만 있음 (기준일 쪽)
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("처음 보는 링크", result["reason"])

    def test_unlisted_link_skill_on_both_sides_is_calculated(self):
        days = scenario()
        self.add_skill(days, (1, 2), link("처음 보는 링크", 1, "데미지 99% 증가"))
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertStatus(result["hunt_status"], HAND_HUNT)  # 양쪽에 같으므로 값에 영향 없음
        self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)

    def test_unknown_phrase_used_in_calculation_blocks_value(self):
        days = scenario()
        days[A_HUNT]["union_raider"]["union_state_stat"].append("이상한 유니온 5")  # 사냥(유니온 2) 합계에 쓰임
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("유니온: 이상한 유니온 5", result["reason"])
        self.assertEqual(result["unknown"], ["유니온: 이상한 유니온 5"])
        self.assertIsNotNone(result["hunt_status"])  # 상태창 재구성은 남김
        days = scenario()
        for d in days.values():
            d["link_skill"]["character_link_skill_preset_1"][0]["skill_effect"] = "10초 동안 보스 몬스터 공격 시 데미지 15% 증가"
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("링크 스킬: 링크 스킬 데몬스 퓨리", result["reason"])

    def test_unknown_phrase_in_unused_preset_does_not_block(self):
        days = scenario()
        for d in days.values():  # 어느 세팅도 쓰지 않는 3번 프리셋들
            d["union_raider"]["union_state_stat_preset"][2]["union_state_stat"].append("이상한 유니온 5")
            d["link_skill"]["character_link_skill_preset_3"].append(link("와일드 레이지", 1, "이상한 형식 10"))
            d["ability"]["ability_preset_3"]["ability_info"].append({"ability_value": "이상한 어빌리티 9"})
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertEqual(result["unknown"], [])
        self.assertAlmostEqual(result["multiplier"], HAND_MULTIPLIER, places=9)

    def test_missing_union_or_link_preset_info_gives_reason(self):
        days = scenario()
        del days[A_HUNT]["union_raider"]["union_state_stat_preset"]  # 보스 유니온 1은 적용 중(2)이 아니라 프리셋에서 읽어야 함
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("유니온 프리셋 1", result["reason"])
        days = scenario()
        del days[A_HUNT]["link_skill"]["character_link_skill_preset_1"]
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("링크 스킬 프리셋 1", result["reason"])
        days = scenario()
        del days[REF]["union_raider"]["use_preset_no"]  # 적용 중 유니온 번호를 알 수 없음
        result = estimate_boss_power("아크메이지(불,독)", 280, days, REF, A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("union_raider", result["reason"])

    def test_link_applied_that_matches_no_preset_uses_the_applied_list(self):
        days = scenario()
        days[A_HUNT]["link_skill"]["character_link_skill"] = [copy.deepcopy(WILD)]  # 어느 프리셋과도 다름 (판단 없음)
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertEqual(result["hunt_setting"]["link"], 0)
        self.assertIsNone(result["reason"])
        self.assertStatus(result["hunt_status"], {**HAND_HUNT, "crit": 60 + 20 - (13 + 4 + 20)})  # 판단 4가 빠져 43


class PinkChaliceSetTest(unittest.TestCase):
    """핑크빛 성배를 보스 장신구 세트로 본다(저장된 기록 세 건으로 추론한 것): 사냥 응답 4 / 표 4, 보스 응답 5 / 표 5"""
    SET = "보스 장신구 세트"

    def test_pink_chalice_is_in_the_table_and_the_four_items_are_not(self):
        self.assertEqual(bosspower.SET_ITEMS["핑크빛 성배"], (self.SET,))
        for name in ("정령의 펜던트", "어센던트 펄스 링", "테네브리스 원정대 반지", "그리드 펜던트"):
            self.assertIn(name, bosspower.NO_SET_ITEMS)
            self.assertNotIn(name, bosspower.SET_ITEMS)

    def test_table_counts_match_responses_so_no_warning(self):
        m = model(real_set_scenario())
        for date in (REF, A_HUNT, B_HUNT, B_BOSS):
            m.sums(date, m.applied(date))
        self.assertEqual(m.set_warnings, [])
        # 성배가 표에 없었다면 두 날 모두 응답이 1개 더 많다고 경고했을 것
        days = real_set_scenario()
        for d in days.values():
            for key in ("item_equipment", "item_equipment_preset_1", "item_equipment_preset_2", "item_equipment_preset_3"):
                for it in d["item"][key]:
                    if it["item_name"] == "핑크빛 성배":
                        it["item_name"] = "다른 컵"
        m = model(days)
        self.assertEqual(m.set_warnings, [f"{REF} {self.SET}: 응답 5개 / 대응표로 센 개수 4개"])

    def test_hunt_four_responses_gives_boss_five_sets_with_fifth_tier(self):
        m = model(real_set_scenario())
        # 사냥 날 응답 4 -> 보스로 바꾸면 도미네이터 +1 = 5세트 (정령의 펜던트 등은 NO_SET_ITEMS라 가감 없음)
        self.assertEqual(m.set_counts(A_HUNT, BOSS), ({self.SET: 5}, {self.SET: 4}, {self.SET}))
        result = m.estimate(A_HUNT, BOSS)
        self.assertIsNone(result["reason"])
        self.assertTrue(any("4→5세트" in n and "보스 몬스터 공격 시 데미지 : +20%" in n for n in result["set_notes"]))
        # 5세트 효과(보공 +20)가 보스 세팅에 적용되어 보스 재구성이 기준일(5세트)과 같음
        for key, value in HAND_BOSS.items():
            self.assertAlmostEqual(result["boss_status"][key], value, places=6, msg=key)
        # 사냥(4세트)은 보공 합계 = 잠재 40 + 3세트 10 = 50, 기준일 = 40 + 10 + 20 + 링크 15 + 유니온 40 = 125 -> 200 + 50 - 125
        # 장비 차이는 정령 50 -> 도미네이터 100 (-50), 세트 올스탯·마력 효과는 4세트와 5세트가 같아 상쇄
        hunt = {"main": 19950 * 1.15 + 60 + 300, "sub": 3000 * 1.06 + 9 + 100, "atk": 5000 * 1.03 + 15,
                "dmg": 80, "boss": 200 + 50 - 125, "crit": 47}
        for key, value in hunt.items():
            self.assertAlmostEqual(result["hunt_status"][key], value, places=6, msg=key)
        # 전투력용(링크 제외): 사냥은 데미지 -10·크뎀 -4, 보스는 보공 -15·크뎀 -4
        multiplier = hand_factor(HAND_BOSS_POWER) / hand_factor({**hunt, "dmg": 70, "crit": 43})
        self.assertEqual(result["value"], round(result["base_power"] * multiplier))

    def test_boss_day_to_hunt_goes_down_to_four(self):
        m = model(real_set_scenario())
        self.assertEqual(m.set_counts(B_BOSS, HUNT), ({self.SET: 4}, {self.SET: 5}, {self.SET}))


class SourceSumsTest(unittest.TestCase):
    SOURCES = ["장비", "세트 효과", "링크", "어빌리티", "하이퍼스탯", "유니온", "심볼"]

    def test_sources_add_up_to_the_total_for_every_setting(self):
        m = model()
        for date, setting in ((REF, BOSS), (A_HUNT, HUNT), (A_HUNT, BOSS), (REF, {**BOSS, "link": 2, "union": 3})):
            sums = m.sums(date, setting)
            self.assertEqual(list(sums["by_source"]), self.SOURCES)
            for key in ("main", "sub", "atk"):
                for part in ("a", "p", "b"):
                    with self.subTest(date=date, setting=setting, key=key, part=part):
                        self.assertAlmostEqual(sum(src[key][part] for src in sums["by_source"].values()),
                                               sums[key][part])
            for key in ("dmg", "boss", "crit"):
                with self.subTest(date=date, setting=setting, key=key):
                    self.assertAlmostEqual(sum(src[key] for src in sums["by_source"].values()), sums[key])

    def test_hand_computed_sources_of_boss_setting(self):
        by = model().sums(REF, BOSS)["by_source"]
        # 장비: 무기 INT 500·마력 1000, 모자 INT 1000·올스탯% 6·잠재 INT 9%·마력 3%·보공 40, 도미네이터 INT 100
        self.assertEqual(by["장비"]["main"], {"a": 1600.0, "p": 15.0, "b": 0.0})
        self.assertEqual((by["장비"]["atk"], by["장비"]["boss"]), ({"a": 1000.0, "p": 3.0, "b": 0.0}, 40.0))
        self.assertEqual(by["세트 효과"]["main"]["a"], 10.0)  # 2세트 올스탯 +10 (보공 3세트 효과는 없음)
        self.assertEqual((by["세트 효과"]["atk"]["a"], by["세트 효과"]["boss"]), (5.0, 0.0))
        self.assertEqual((by["링크"]["boss"], by["링크"]["crit"], by["링크"]["dmg"]), (15.0, 4.0, 0.0))
        self.assertEqual(by["어빌리티"]["main"]["b"], 54.0)  # INT 39 + 올스탯 15
        self.assertEqual(by["하이퍼스탯"]["main"]["b"], 120.0)
        self.assertEqual((by["하이퍼스탯"]["dmg"], by["하이퍼스탯"]["crit"], by["하이퍼스탯"]["atk"]["b"]), (39.0, 13.0, 24.0))
        self.assertEqual((by["유니온"]["boss"], by["유니온"]["crit"]), (40.0, 20.0))
        self.assertEqual((by["심볼"]["main"]["b"], by["심볼"]["sub"]["b"]), (300.0, 100.0))
        self.assertEqual(by["심볼"]["main"]["a"], 0.0)

    def test_cygnus_attack_is_listed_as_link_a(self):
        days = scenario()
        for d in days.values():
            d["link_skill"]["character_link_skill_preset_1"].append(
                link("시그너스 블레스", 3, "공격력과 마력 21, 상태 이상 내성 12, 모든 속성 내성 12% 증가"))
        by = model(days).sums(REF, BOSS)["by_source"]
        self.assertEqual(by["링크"]["atk"], {"a": 21.0, "p": 0.0, "b": 0.0})


def sums_of(main, sub, atk, dmg, boss, crit):
    """(a, p, b) 세 값씩으로 만든 합계"""
    def abc(t):
        return {"a": float(t[0]), "p": float(t[1]), "b": float(t[2])}
    return {"main": abc(main), "sub": abc(sub), "atk": abc(atk), "dmg": float(dmg), "boss": float(boss),
            "crit": float(crit)}


class MeasuredPowerRegressionTest(unittest.TestCase):
    """실측(저장소 이전 로그의 합계·상태창, 2026-12-05 게임에서 잰 전투력)으로 링크를 뺀 식을 검증합니다.
    사냥 32,077,925 -> 장비1 35,472,339 -> 어빌리티2 36,333,564 -> 하이퍼스탯2 42,437,716 -> 링크1 42,437,716(변화 없음)
    -> 유니온1 46,601,076. 링크를 바꿔도 전투력이 같으므로 전투력용 상태창에서는 링크 몫을 뺍니다."""
    REF_STATUS = {"main": 41422.0, "sub": 4520.0, "atk": 2995.0, "dmg": 96.0, "boss": 264.0, "crit": 59.25}  # 12-03 사냥
    REF = sums_of((2749, 249, 22720), (1695, 96, 70), (1566, 39, 15), 63, 205, 30)  # 링크 포함
    LINK_HUNT = sums_of((0, 10, 0), (0, 10, 0), (25, 0, 0), 20, 0, 4)  # 기준일 링크 몫: INT p10, LUK p10, 마력 a25, 데미지 20, 크뎀 4
    LINK_BOSS = sums_of((0, 10, 0), (0, 10, 0), (0, 0, 0), 10, 15, 4)  # 보스 링크 몫: INT p10, LUK p10, 데미지 10, 보공 15, 크뎀 4
    HUNT_A = sums_of((2749, 249, 22720), (1695, 96, 70), (1562, 39, 15), 63, 205, 30)  # 마력 a만 1562 (링크 a21)
    LINK_A = sums_of((0, 10, 0), (0, 10, 0), (21, 0, 0), 20, 0, 4)
    BOSS_A = sums_of((2963, 287, 22864), (1816, 119, 30), (1587, 39, 39), 53, 326, 37)
    HUNT_B = sums_of((2530, 246, 22520), (1623, 102, 70), (1442, 39, 15), 64, 195, 30)
    BOSS_B = sums_of((2744, 284, 22589), (1744, 125, 30), (1467, 39, 24), 54, 311, 37)

    def power_factor(self, total, link):
        with_source = {**total, "by_source": {"링크": link}}
        return bosspower.combat_factor(bosspower.reconstruct(
            self.REF_STATUS, self.REF, bosspower.without_source(with_source, "링크")))

    def linked_factor(self, total):
        return bosspower.combat_factor(bosspower.reconstruct(self.REF_STATUS, self.REF, total))

    def error(self, base, actual, hunt, hunt_link, boss, boss_link):
        estimate = base * self.power_factor(boss, boss_link) / self.power_factor(hunt, hunt_link)
        return (estimate - actual) / actual * 100

    def test_without_source_subtracts_every_field(self):
        out = bosspower.without_source({**self.REF, "by_source": {"링크": self.LINK_HUNT}}, "링크")
        self.assertEqual(out["main"], {"a": 2749.0, "p": 239.0, "b": 22720.0})
        self.assertEqual(out["sub"], {"a": 1695.0, "p": 86.0, "b": 70.0})
        self.assertEqual(out["atk"], {"a": 1541.0, "p": 39.0, "b": 15.0})
        self.assertEqual((out["dmg"], out["boss"], out["crit"]), (43.0, 205.0, 26.0))

    def test_link_step_changes_nothing_but_the_linked_status_does_change(self):
        # 사냥 세팅에 보스 링크를 적용(링크 단계): 합계에서 사냥 링크 몫을 빼고 보스 링크 몫을 더함
        def swap(total, old, new):
            out = {k: {p: total[k][p] - old[k][p] + new[k][p] for p in "apb"} for k in ("main", "sub", "atk")}
            out.update({k: total[k] - old[k] + new[k] for k in ("dmg", "boss", "crit")})
            return out
        stepped = swap(self.REF, self.LINK_HUNT, self.LINK_BOSS)
        self.assertAlmostEqual(self.power_factor(stepped, self.LINK_BOSS) / self.power_factor(self.REF, self.LINK_HUNT),
                               1.0, places=12)
        self.assertNotAlmostEqual(self.linked_factor(stepped) / self.linked_factor(self.REF), 1.0, places=4)

    def test_errors_of_this_measurement_a_and_b_are_within_three_percent(self):
        errors = {
            "이번 실측": self.error(32_077_925, 46_601_076, self.REF, self.LINK_HUNT, self.BOSS_A, self.LINK_BOSS),
            "A": self.error(31_234_902, 45_409_929, self.HUNT_A, self.LINK_A, self.BOSS_A, self.LINK_BOSS),
            "B": self.error(24_822_706, 35_609_164, self.HUNT_B, self.LINK_A, self.BOSS_B, self.LINK_BOSS),
        }
        expected = {"이번 실측": -1.92, "A": -1.99, "B": -1.73}  # 메인이 따로 계산한 값
        for name, error in errors.items():
            with self.subTest(name=name):
                self.assertLess(abs(error), 3.0)
                self.assertAlmostEqual(error, expected[name], delta=0.05)

    def test_old_formula_with_link_was_off_by_about_three_percent(self):
        # 링크를 포함하던 식은 이번 실측에서 약 -3.1%였음 (회귀 방지: 링크를 다시 넣으면 이 값으로 돌아감)
        estimate = 32_077_925 * self.linked_factor(self.BOSS_A) / self.linked_factor(self.REF)
        self.assertAlmostEqual((estimate - 46_601_076) / 46_601_076 * 100, -3.14, delta=0.05)


class NonPositiveFactorTest(unittest.TestCase):
    """식 f가 0 이하이면 ZeroDivisionError 대신 CannotCompute"""

    def test_positive_factor(self):
        self.assertEqual(bosspower.positive_factor(2.5, "x"), 2.5)
        for bad in (0, 0.0, -1.5, float("nan")):
            with self.subTest(value=bad), self.assertRaises(CannotCompute) as ctx:
                bosspower.positive_factor(bad, "그날 상태창")
            self.assertIn("그날 상태창", str(ctx.exception))
            self.assertIn("0 이하", str(ctx.exception))

    def test_observed_ratio_with_zero_attack(self):
        days = scenario()
        days[B_BOSS]["stat"] = stat_response(30_000_000, {"마력": 0})  # 실제 상태창 마력 0 -> f = 0
        m = model(days)
        with self.assertRaises(CannotCompute) as ctx:
            m.observed_ratio(B_BOSS)
        self.assertIn("0 이하", str(ctx.exception))
        self.assertGreater(m.observed_ratio(REF), 0)  # 다른 날은 정상

    def test_hunt_reconstruction_with_zero_factor(self):
        # 기준일 데미지를 -225로 두면 사냥 재구성의 (100 + 데미지 + 보공) = 100 + (-225-20) + (200-55) = 0
        days = scenario()
        days[REF]["stat"] = stat_response(30_000_000, {"데미지": -225})
        m = model(days)
        with self.assertRaises(CannotCompute) as ctx:
            m.reconstructed_ratio(A_HUNT)
        self.assertIn("0 이하", str(ctx.exception))
        result = m.estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("사냥 재구성 상태창", result["reason"])
        self.assertIn("0 이하", result["reason"])
        self.assertGreater(m.reconstructed_ratio(REF), 0)  # 기준일(보스 세팅)은 정상: 100-225+200 = 75

    def test_boss_reconstruction_with_zero_factor(self):
        days = scenario()
        days[REF]["stat"] = stat_response(30_000_000, {"데미지": -300})  # 보스(기준일과 같음): 100 - 300 + 200 = 0
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("보스 재구성 상태창", result["reason"])

    def test_boss_check_logs_reason_instead_of_crashing(self):
        days = scenario()
        days[B_BOSS]["stat"] = stat_response(30_000_000, {"마력": 0})
        client = FakeClient(days)
        lines = []
        with mock.patch.object(cmain, "Client", return_value=client), \
                mock.patch.object(cmain, "_boss_history_power", return_value=None):
            cmain.boss_check(CFG, out=lines.append)  # ZeroDivisionError 없이 끝남
        line = next(x for x in lines if f"{B_BOSS}: 적용 중" in x)
        self.assertIn("확인 불가", line)
        self.assertIn("0 이하", line)


class MissingAppliedLinkTest(unittest.TestCase):
    def test_missing_applied_link_list_is_not_treated_as_empty_preset(self):
        # 프리셋 3이 비어 있어도, 적용 중 목록이 없는 응답을 '링크 없음'으로 계산하지 않는다
        for broken in (None, "없음"):
            with self.subTest(broken=broken):
                days = scenario()
                days[A_HUNT]["link_skill"]["character_link_skill"] = broken
                result = model(days).estimate(A_HUNT, BOSS)
                self.assertIsNone(result["value"])
                self.assertIn("링크 스킬 목록이 없음", result["reason"])


class BrokenResponseTest(unittest.TestCase):
    """형식이 깨진 응답은 예외로 끝나지 않고 이유를 돌려준다"""

    def test_null_item_in_equipment(self):
        days = scenario()
        days[A_HUNT]["item"]["item_equipment"].append(None)
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("장비 목록이 아님", result["reason"])

    def test_reference_stat_without_list(self):
        days = scenario()
        days[REF]["stat"] = {"final_stat": None}
        result = estimate_boss_power("아크메이지(불,독)", 280, days, REF, A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("상태창 응답을 읽지 못함", result["reason"])

    def test_empty_set_effect_while_wearing_set_items(self):
        days = scenario()
        days[A_HUNT]["set_effect"]["set_effect"] = []
        result = model(days).estimate(A_HUNT, BOSS)
        self.assertIsNone(result["value"])
        self.assertIn("set_effect 응답이 비어 있는데", result["reason"])

    def test_item_diff_with_text_total_option(self):
        broken = [{**item("벨트", "벨트"), "item_total_option": "x"}]
        self.assertEqual(bosspower.describe_item_diff(broken, broken), [])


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


class ActualBossPowerTest(unittest.TestCase):
    LISTS = {"hyper_stat": [1], "ability": [1], "item": [1, 3]}

    def test_history_power_reads_only_positive_integers(self):
        history = [{"date": "2026-12-01", "boss_combat_power": 35609164}, {"date": "2026-12-02", "boss_combat_power": None},
                   {"date": "2026-12-03", "boss_combat_power": "45409929"}, {"date": "2026-12-04", "boss_combat_power": -5},
                   {"date": "2026-12-05", "boss_combat_power": True}, {"date": "2026-12-06", "boss_combat_power": 0},
                   {"date": "2026-12-07", "boss_combat_power": 4.5e7}, {"date": "2026-12-08"}, "이상한 항목", None]
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "characters" / CHAR
            folder.mkdir(parents=True)
            (folder / "history.json").write_text(json.dumps(history, ensure_ascii=False), encoding="utf-8")
            with mock.patch.object(cmain, "DATA", Path(tmp)):
                self.assertEqual(cmain._boss_history_power(CHAR, "2026-12-01"), 35609164)
                for date in ("2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07",
                             "2026-12-08", "2026-12-09"):
                    with self.subTest(date=date):
                        self.assertIsNone(cmain._boss_history_power(CHAR, date))
                self.assertIsNone(cmain._boss_history_power("없는캐릭터", "2026-12-01"))  # 파일 없음

    def test_history_power_bad_file_formats_are_none(self):
        for text in ("{}", "[", "", '"문자열"', "\ufffe\x00"):
            with self.subTest(text=text), tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp) / "characters" / CHAR
                folder.mkdir(parents=True)
                (folder / "history.json").write_text(text, encoding="utf-8")
                with mock.patch.object(cmain, "DATA", Path(tmp)):
                    self.assertIsNone(cmain._boss_history_power(CHAR, "2026-12-01"))
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "characters" / CHAR
            folder.mkdir(parents=True)
            (folder / "history.json").write_bytes(b"\xff\xfe\x00 bad")  # utf-8로 읽을 수 없음
            with mock.patch.object(cmain, "DATA", Path(tmp)):
                self.assertIsNone(cmain._boss_history_power(CHAR, "2026-12-01"))

    def test_history_path_uses_safe_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "characters" / "ab"
            folder.mkdir(parents=True)
            (folder / "history.json").write_text('[{"date": "2026-12-01", "boss_combat_power": 7}]', encoding="utf-8")
            with mock.patch.object(cmain, "DATA", Path(tmp)):
                self.assertEqual(cmain._boss_history_power("a/b", "2026-12-01"), 7)

    def days(self, applied, power=31_234_902, with_stat=True):
        d = day(applied, power=power)
        if not with_stat:
            del d["stat"]
        return {"2026-12-03": d}

    def test_boss_response_uses_its_own_power(self):
        for applied in ((1, 1, 1), (3, 1, 1)):  # 장비 3은 config 목록 안
            with self.subTest(applied=applied), mock.patch.object(cmain, "_boss_history_power",
                                                                  side_effect=AssertionError("기록 읽기 금지")):
                self.assertEqual(cmain.actual_boss_power(self.days(applied, 45_000_000), "2026-12-03", self.LISTS),
                                 (45_000_000, "날짜 조회"))

    def test_hunt_response_uses_record_never_its_own_power(self):
        for applied in ((2, 2, 1), (1, 2, 1), (1, 1, 2), (2, 2, 2)):
            with self.subTest(applied=applied):
                with mock.patch.object(cmain, "_boss_history_power", return_value=45_409_929):
                    self.assertEqual(cmain.actual_boss_power(self.days(applied), "2026-12-03", self.LISTS),
                                     (45_409_929, "수집 기록"))
                with mock.patch.object(cmain, "_boss_history_power", return_value=None):
                    self.assertEqual(cmain.actual_boss_power(self.days(applied), "2026-12-03", self.LISTS),
                                     (None, None))

    def test_link_or_union_differing_from_boss_constants_is_not_boss_response(self):
        for name, kwargs in (("링크만 다름", {"link_no": 2, "union_no": 1}),
                             ("유니온만 다름", {"link_no": 1, "union_no": 2}),
                             ("둘 다 다름", {"link_no": 2, "union_no": 2})):
            with self.subTest(case=name):
                days = {"2026-12-03": day((1, 1, 1), power=31_234_902, **kwargs)}
                self.assertFalse(cmain._is_boss_response(days["2026-12-03"], self.LISTS))
                with mock.patch.object(cmain, "_boss_history_power", return_value=45_409_929):
                    self.assertEqual(cmain.actual_boss_power(days, "2026-12-03", self.LISTS), (45_409_929, "수집 기록"))
                with mock.patch.object(cmain, "_boss_history_power", return_value=None):
                    self.assertEqual(cmain.actual_boss_power(days, "2026-12-03", self.LISTS), (None, None))
        self.assertTrue(cmain._is_boss_response(day((1, 1, 1), link_no=1, union_no=1), self.LISTS))

    def test_broken_or_missing_link_union_responses_are_not_boss_response(self):
        def broken(key, value):
            d = day((1, 1, 1))
            if value == "삭제":
                del d[key]
            else:
                d[key] = value
            return d
        cases = [("link_skill", "삭제"), ("link_skill", None), ("link_skill", "x"), ("link_skill", {}),
                 ("link_skill", {"character_link_skill": None}), ("link_skill", {"character_link_skill": "x"}),
                 ("union_raider", "삭제"), ("union_raider", None), ("union_raider", []), ("union_raider", {}),
                 ("union_raider", {"use_preset_no": "abc"}), ("union_raider", {"use_preset_no": True}),
                 ("union_raider", {"use_preset_no": None})]
        for key, value in cases:
            with self.subTest(key=key, value=value):
                d = broken(key, value)
                self.assertFalse(cmain._is_boss_response(d, self.LISTS))  # 예외 없이 False
                with mock.patch.object(cmain, "_boss_history_power", return_value=123):
                    self.assertEqual(cmain.actual_boss_power({"2026-12-03": d}, "2026-12-03", self.LISTS),
                                     (123, "수집 기록"))
        for value in (None, "x", [], 5):
            self.assertFalse(cmain._is_boss_response(value, self.LISTS))

    def test_union_number_as_text_is_accepted(self):
        d = day((1, 1, 1))
        d["union_raider"]["use_preset_no"] = "1"
        self.assertTrue(cmain._is_boss_response(d, self.LISTS))

    def test_missing_responses_fall_back_to_record(self):
        with mock.patch.object(cmain, "_boss_history_power", return_value=123):
            self.assertEqual(cmain.actual_boss_power(self.days((1, 1, 1), with_stat=False), "2026-12-03", self.LISTS),
                             (123, "수집 기록"))
            self.assertEqual(cmain.actual_boss_power({}, "2026-12-03", self.LISTS), (123, "수집 기록"))
            days = self.days((1, 1, 1))
            del days["2026-12-03"]["ability"]  # 적용 중 번호를 알 수 없으면 보스 응답으로 보지 않음
            self.assertEqual(cmain.actual_boss_power(days, "2026-12-03", self.LISTS), (123, "수집 기록"))


class BossCheckTest(unittest.TestCase):
    def run_check(self, days=None, cfg=None, history=None, data=None, seed=True, **client_kwargs):
        """history = {날짜: 수집 기록의 boss_combat_power}. 실제 data/ 를 읽지 않도록 기록 읽는 함수를 대체합니다."""
        self.client = FakeClient(scenario() if days is None else days, **client_kwargs)
        self.history = mock.Mock(side_effect=lambda name, date: (history or {}).get(date))
        lines = []
        tmp = tempfile.TemporaryDirectory()  # 기준 비율 파일(boss_estimate.json)을 읽는 data/ 를 임시 폴더로 대체
        self.addCleanup(tmp.cleanup)
        self.data = data or Path(tmp.name)
        if data is None and seed:
            # 합성 시나리오에는 5% 안에 묶이는 버프 날이 없어(실제 로그는 12-01·12-03과 11-30·12-02가 각각 짝) 저장된 비율 하나를 둔다
            self.seeded = self.data / "characters" / CHAR / "boss_estimate.json"
            self.seeded.parent.mkdir(parents=True)
            self.seeded.write_text(json.dumps({"ratios": [{"date": "2026-11-20", "ratio": model().observed_ratio(B_HUNT)}]}),
                                   encoding="utf-8")
        with mock.patch.object(cmain, "Client", return_value=self.client), \
                mock.patch.object(cmain, "DATA", self.data), \
                mock.patch.object(cmain, "_boss_history_power", self.history), \
                mock.patch.object(Path, "write_text", side_effect=AssertionError("파일 쓰기 금지")), \
                mock.patch.object(Path, "mkdir", side_effect=AssertionError("폴더 생성 금지")), \
                mock.patch.object(cmain, "write_json", side_effect=AssertionError("write_json 금지")):
            code = cmain.boss_check(CFG if cfg is None else cfg, out=lines.append)
        self.log = "\n".join(lines)
        return code

    def test_passes_with_exact_data_and_calls_33_times_without_writing(self):
        self.assertEqual(self.run_check(history={REF: 1, B_BOSS: 1}), 0, self.log)  # 날짜 조회가 보스 세팅이면 기록은 안 봄
        self.history.assert_not_called()
        self.assertEqual(self.client.calls, 33)  # 목록 1 + 4일 x 8
        self.client.save_usage.assert_not_called()
        self.assertEqual(sum(1 for p, _ in self.client.calls_log if p == "character/list"), 1)
        dated = [(p, q["date"]) for p, q in self.client.calls_log if p != "character/list"]
        self.assertEqual({d for _, d in dated}, {REF, A_HUNT, B_HUNT, B_BOSS})
        self.assertEqual(len(set(dated)), 32)
        self.assertEqual({p for p, _ in dated}, set(cmain.BOSS_CHECK_ENDPOINTS.values()))
        self.assertEqual(len(cmain.BOSS_CHECK_ENDPOINTS), 8)
        self.assertNotIn(OCID, self.log)
        for needle in ("사냥 재구성", "보스 재구성", "식 비율", "오차 +0.00%", "item_total_option", "set-effect 응답 구조",
                       "보스 장신구 세트 1→2세트", "결과: 통과", "출처: 날짜 조회"):
            self.assertIn(needle, self.log)
        self.assertNotIn("비교 생략", self.log)

    def test_auto_reference_is_compared_next_to_the_fixed_reference(self):
        self.assertEqual(self.run_check(history={REF: 1, B_BOSS: 1}), 0, self.log)
        self.assertEqual(self.client.calls, 33)  # 자동 선택은 받은 응답만 쓰고 더 조회하지 않음
        self.assertIn("자동 기준일: 기준 비율", self.log)
        self.assertIn("저장된 비율 1개와", self.log)
        # 각 쌍의 실제 보스 날짜는 기준일 후보에서 빠지므로 A(보스 12-03)는 12-01을, B(보스 12-01)는 12-03을 기준일로 씀
        for label, auto_ref in (("A", B_BOSS), ("B", REF)):
            block = self.log.split(f"--- {label}:")[1].split("--- ")[0]
            self.assertIn("고정 기준일(2026-12-03) 계산값", block)
            self.assertIn(f"자동 기준일 {auto_ref}(가장 가까운 버프 없는 날): 계산값", block)
            self.assertEqual(block.count("오차 +0.00%"), 2)
        self.assertIn("결과: 통과", self.log)
        self.assertEqual([p for p in self.data.rglob("*") if p.is_file()], [self.seeded])  # 기준 비율 파일을 새로 만들거나 고치지 않음

    def saved_ratio_file(self, *ratios):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, True)
        path = folder / "characters" / CHAR / "boss_estimate.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"ratios": [{"date": f"2026-11-{20 + i}", "ratio": r} for i, r in enumerate(ratios)]}),
                        encoding="utf-8")
        return folder, path

    def test_auto_reference_uses_saved_ratios_read_only(self):
        folder, path = self.saved_ratio_file(model().observed_ratio(B_HUNT))  # 11-30 응답의 식 비율 (버프 날끼리 묶여 기준 비율이 확정됨)
        text = path.read_text(encoding="utf-8")
        self.assertEqual(self.run_check(data=folder), 0, self.log)
        self.assertEqual(path.read_text(encoding="utf-8"), text)
        self.assertIn("저장된 비율 1개와", self.log)

    def test_auto_reference_failure_fails_even_when_fixed_reference_passes(self):
        folder, _ = self.saved_ratio_file(10.0, 10.1)  # 어느 날도 버프 없는 날이 아니라 기준일을 찾지 못함
        self.assertEqual(self.run_check(data=folder), 1)
        self.assertIn("오차 +0.00% (통과)", self.log)  # 고정 기준일은 통과
        self.assertIn("자동 기준일: 계산하지 못함", self.log)
        self.assertIn("결과: 실패", self.log)

    def test_auto_reference_error_over_tolerance_fails(self):
        days = scenario()
        # 12-01(자동 기준일 후보)의 주스탯만 크게 낮춰 재구성 배수를 어긋나게 하고, 전투력도 낮춰 식 비율은 버프 없는 날 그대로 둔다
        low = day((1, 1, 1), final={"INT": 3000})
        cls = "아크메이지(불,독)"
        now = BossPowerModel(cls, 280, {B_BOSS: low}, B_BOSS).observed_ratio(B_BOSS)
        low["stat"] = stat_response(round(30_000_000 * model().observed_ratio(REF) / now), final={"INT": 3000})
        days[B_BOSS] = low
        self.run_check(days, history={B_BOSS: 30_000_000})
        block = self.log.split("--- A:")[1].split("--- ")[0]
        self.assertIn("고정 기준일(2026-12-03) 계산값", block)
        self.assertIn("오차 +0.00% (통과)", block)  # 고정 기준일 경로는 그대로 통과
        self.assertRegex(block, rf"자동 기준일 {B_BOSS}\(가장 가까운 버프 없는 날\).*허용 3.0% 초과")
        self.assertIn("결과: 실패", self.log)

    def test_endpoints_include_link_union_and_symbol(self):
        endpoints = cmain.BOSS_CHECK_ENDPOINTS
        self.assertEqual((endpoints["link_skill"], endpoints["union_raider"], endpoints["symbol"]),
                         ("character/link-skill", "user/union-raider", "character/symbol-equipment"))
        self.assertEqual(cmain.BOSS_CHECK_LINK_UNION, {"link": 1, "union": 1})

    def test_log_shows_reconstructed_ratio_per_date(self):
        self.run_check()
        # 손 계산: 모든 날의 전투력용(링크 제외) 재구성 상태창이 같아 실제 전투력 / f(HAND_BOSS_POWER) 로 같음
        ratio = f"{30_000_000 / hand_factor(HAND_BOSS_POWER):.4f}"
        date_lines = [line for line in self.log.splitlines() if "적용 중 장비" in line]
        self.assertEqual(len(date_lines), 4)
        for line in date_lines:
            with self.subTest(line=line):
                self.assertIn(f"재구성 식 비율 {ratio}", line)
        a_line = next(line for line in date_lines if A_HUNT in line)
        self.assertNotIn(f"식 비율 {ratio},", a_line.replace("재구성 식 비율", ""))  # 버프가 섞인 날의 기존 식 비율은 다름

    def test_log_says_power_excludes_link(self):
        self.run_check()
        self.assertIn("링크 스킬 제외", self.log)
        self.assertIn("전투력은 링크를 반영하지 않음", self.log)
        self.assertIn("링크가 다른 날끼리는 같지 않을 수 있음", self.log)
        multiplier_line = next(line for line in self.log.splitlines() if "그날 전투력" in line)
        self.assertIn("배수 ", multiplier_line)
        self.assertIn("링크 스킬 제외한 상태창 기준", multiplier_line)

    def test_reconstructed_ratio_failure_gives_reason_only(self):
        days = scenario()
        days[A_HUNT]["symbol"]["symbol"] = []  # 재구성은 못 하지만 기존 식 비율은 계산됨
        self.run_check(days)
        line = next(line for line in self.log.splitlines() if f"{A_HUNT}: 적용 중" in line)
        self.assertIn("재구성 식 비율 계산 불가", line)
        self.assertIn("한쪽만 비어", line)
        self.assertIn("식 비율 ", line)
        self.assertNotIn("확인 불가", line)

    def test_log_shows_sums_by_source_for_both_settings(self):
        self.assertEqual(self.run_check(), 0, self.log)
        for label in ("A", "B"):
            block = self.log.split(f"--- {label}:")[1].split("--- ")[0]
            self.assertIn("사냥 세팅", block)
            self.assertIn("보스 세팅", block)
            for source in SourceSumsTest.SOURCES:
                self.assertEqual(block.count(f"    {source}: "), 2, (label, source))  # 사냥·보스 한 번씩
            self.assertEqual(block.count("    합계: "), 2)
        a = self.log.split("--- A:")[1].split("--- ")[0]
        hunt_block, boss_block = a.split(f"보스 세팅({A_HUNT})")
        hunt_block = hunt_block.split(f"사냥 세팅({A_HUNT})")[1]
        # 손 계산 (사냥 날 A_HUNT 응답 기준). 보스: 데미지 = 하이퍼 39, 보공 = 잠재 40 + 링크 15 + 유니온 40, 크뎀 = 13 + 4 + 20
        self.assertIn("    합계: 주스탯(INT) a=1610 p=15 b=474, 부스탯(LUK) a=10 p=6 b=115, 마력 a=1005 p=3 b=24, "
                      "데미지 39, 보공 95, 크뎀 37", boss_block)
        # 사냥: 데미지 = 하이퍼 9 + 링크 10, 보공 40, 크뎀 = 0 + 4 + 20, 세트 1개라 세트 효과 없음
        self.assertIn("    합계: 주스탯(INT) a=1550 p=15 b=360, 부스탯(LUK) p=6 b=109, 마력 a=1000 p=3 b=15, "
                      "데미지 19, 보공 40, 크뎀 24", hunt_block)
        self.assertIn("    유니온: 보공 40, 크뎀 20", boss_block)
        self.assertIn("    심볼: 주스탯(INT) b=300, 부스탯(LUK) b=100", boss_block)
        self.assertIn("    세트 효과: 없음", hunt_block)
        self.assertIn("기준일(2026-12-03) 적용 세팅 출처별 합계", self.log)
        self.assertNotIn(OCID, self.log)

    def test_sums_log_gives_reason_when_not_computable(self):
        days = scenario()
        del days[A_HUNT]["union_raider"]["union_state_stat_preset"]
        self.run_check(days)
        self.assertIn("합계를 구하지 못함", self.log)

    def test_log_shows_link_and_union_numbers(self):
        self.run_check()
        self.assertIn("보스 프리셋: 장비 1 · 어빌리티 1 · 하이퍼스탯 1 · 링크 1 · 유니온 1", self.log)
        self.assertIn(f"{REF}: 적용 중 장비 1 · 어빌리티 1 · 하이퍼스탯 1 · 링크 1 · 유니온 1", self.log)
        self.assertIn(f"{A_HUNT}: 적용 중 장비 2 · 어빌리티 2 · 하이퍼스탯 2 · 링크 2 · 유니온 2", self.log)
        self.assertIn("'link': 1, 'union': 1", self.log)  # 보스 세팅이 계산에 쓰였음
        days = scenario()
        days[A_HUNT]["link_skill"]["character_link_skill"] = [copy.deepcopy(WILD)]  # 어느 링크 프리셋과도 다름
        self.run_check(days)
        self.assertIn(f"{A_HUNT}: 적용 중 장비 2 · 어빌리티 2 · 하이퍼스탯 2 · 링크 프리셋과 다름 · 유니온 2", self.log)

    def hunt_lookup_scenario(self):
        """B의 보스 날짜(2026-12-01) 날짜 조회가 사냥 세팅 응답이고, 그 전투력은 실제 보스 값이 아님"""
        days = scenario()
        days[B_BOSS] = day((2, 2, 1), power=31_234_902, link_no=2, union_no=2)
        return days

    def test_hunt_setting_lookup_uses_recorded_boss_power(self):
        days = self.hunt_lookup_scenario()
        self.assertEqual(self.run_check(days, history={B_BOSS: 30_000_000}), 0, self.log)
        self.history.assert_called_once_with(CHAR, B_BOSS)
        self.assertIn("출처: 수집 기록", self.log)
        self.assertIn("출처: 날짜 조회", self.log)  # A는 날짜 조회가 보스 세팅
        self.assertNotIn("31,234,902", self.log.split("--- B")[1])  # 사냥 세팅 응답의 전투력을 실제값으로 쓰지 않음
        b_log = self.log.split("--- B")[1]
        self.assertIn("실제값 30,000,000", b_log)
        self.assertIn("비교 생략", b_log)  # 사냥 세팅 상태창과는 보스 재구성을 비교하지 않음
        self.assertNotIn("보스 재구성(2026-11-30) vs", b_log)
        self.assertEqual(self.client.calls, 33)

    def test_recorded_boss_power_is_compared_with_tolerance(self):
        days = self.hunt_lookup_scenario()
        # 기록이 20% 높으면 실패 (계산값 30,000,000)
        self.assertEqual(self.run_check(days, history={B_BOSS: 36_000_000}), 1, self.log)
        self.assertIn("허용 3.0% 초과", self.log)
        # 고정 경로는 기록과 약 -1.96%라 통과. 사냥 세팅 응답 전투력(31,234,902)과 비교하면 약 -3.95%라 실패했을 값
        self.run_check(days, history={B_BOSS: 30_600_000})
        b_log = self.log.split("--- B:")[1]
        self.assertRegex(b_log, r"고정 기준일\(2026-12-03\) 계산값 [\d,]+ / 실제값 30,600,000 \(출처: 수집 기록\) / "
                                r"오차 -1\.96% \(통과\)")

    def test_hunt_setting_lookup_without_record_fails(self):
        days = self.hunt_lookup_scenario()
        for history in ({}, {B_BOSS: None}):
            with self.subTest(history=history):
                self.assertEqual(self.run_check(days, history=history), 1, self.log)
                self.assertIn(f"실제 보스 전투력({B_BOSS})을 알 수 없음", self.log)
                self.assertNotIn("실제값", self.log.split("--- B")[1])  # 사냥 세팅 값으로 비교하지 않음
                self.assertIn("결과: 실패", self.log)

    def test_one_preset_outside_config_list_is_not_boss_response(self):
        days = scenario()
        days[B_BOSS] = day((1, 1, 2), power=31_234_902, link_no=1, union_no=1)  # 하이퍼스탯만 사냥(2)
        self.assertEqual(self.run_check(days, history={B_BOSS: 30_000_000}), 0, self.log)
        self.history.assert_called_once_with(CHAR, B_BOSS)
        days[B_BOSS] = day((3, 1, 1), power=29_000_000, link_no=1, union_no=1)  # 장비 3은 config 목록 [1, 3] 안
        self.assertEqual(self.run_check(days, history={B_BOSS: 1}), 1, self.log)  # 응답 전투력(29M)과 비교해 실패
        self.history.assert_not_called()
        self.assertIn("실제값 29,000,000", self.log)

    def test_link_or_union_mismatch_in_lookup_uses_record_and_skips_status_compare(self):
        for name, kwargs in (("링크", {"link_no": 2, "union_no": 1}), ("유니온", {"link_no": 1, "union_no": 2})):
            with self.subTest(case=name):
                days = scenario()
                # 장비·어빌리티·하이퍼스탯은 보스인데 링크 또는 유니온만 사냥: 응답 전투력(31,234,902)은 쓰지 않음
                days[B_BOSS] = day((1, 1, 1), power=31_234_902, **kwargs)
                self.assertEqual(self.run_check(days, history={B_BOSS: 30_000_000}), 0, self.log)
                self.history.assert_called_once_with(CHAR, B_BOSS)
                b_log = self.log.split("--- B")[1]
                self.assertIn("출처: 수집 기록", b_log)
                self.assertIn("비교 생략", b_log)
                self.assertNotIn("31,234,902", b_log)

    def test_missing_link_or_union_response_in_lookup_does_not_raise(self):
        for key in ("link_skill", "union_raider"):
            with self.subTest(key=key):
                days = scenario()
                del days[B_BOSS][key]  # 조회 실패와 같은 모양 (FakeClient가 NexonError를 냄)
                self.run_check(days, history={B_BOSS: 30_000_000})
                # 12-01 응답이 깨져도 고정 경로는 수집 기록으로 통과 (자동 경로는 A의 기준일 후보가 모자라 별개)
                self.assertRegex(self.log.split("--- B:")[1], r"출처: 수집 기록\) / 오차 \+0\.00% \(통과\)")
                self.assertEqual(self.run_check(days), 1, self.log)  # 기록이 없으면 실패
                self.assertIn(f"실제 보스 전투력({B_BOSS})을 알 수 없음", self.log)

    def test_boss_response_without_stat_falls_back_to_record(self):
        days = scenario()
        failures = {("stat", B_BOSS): NexonError("HTTP 500")}
        self.run_check(days, history={B_BOSS: 30_000_000}, failures=failures)
        self.assertRegex(self.log.split("--- B:")[1], r"출처: 수집 기록\) / 오차 \+0\.00% \(통과\)")

    def test_fails_when_error_exceeds_tolerance(self):
        days = scenario()
        days[B_BOSS]["stat"] = stat_response(30_000_000 * 1.2)  # 실제 보스 전투력이 20% 높음
        self.assertEqual(self.run_check(days), 1, self.log)
        self.assertIn("허용 3.0% 초과", self.log)
        self.assertIn("출처: 날짜 조회", self.log)

    def test_failed_lookups_are_logged_masked_and_run_continues(self):
        failures = {("ability", A_HUNT): NexonError(f"HTTP 400 character/ability?ocid={OCID}: 오류"),
                    ("stat", B_BOSS): ValueError(f"빈 본문 {OCID}")}
        self.assertEqual(self.run_check(failures=failures), 1, self.log)
        self.assertNotIn(OCID, self.log)
        self.assertIn("ocid=***", self.log)
        self.assertEqual(self.client.calls, 33)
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
