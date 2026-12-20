"""내 캐릭터 정보 수집 + 일별 기록."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from http.client import HTTPException
from pathlib import Path

from .nexon import Client, NexonError, NexonQuotaError
from .util import DATA, KST, now_kst, parse_dt, read_json, safe_name, write_json

CHAR_DIR = DATA / "characters"
SHAPE_LOG_KEYS = ()
CHALLENGERS_PREFIX = "챌린저스"  # 챌린저스 월드 이름의 접두 (web/rules/challengers.json의 season.world_prefix와 같음)

# 키 이름 -> API 경로. 4명(챌린저스 캐릭터 포함) 기준 매번 21회(목록 포함), 하루 1회 추가 36+5회.
# item·ability·hyper_stat은 전투력을 잰 그 시점의 프리셋 번호를 history에 짝지어 남기려고 매 실행 받습니다.
EVERY_RUN = {
    "basic": "character/basic",
    "stat": "character/stat",
    "item": "character/item-equipment",
    "ability": "character/ability",
    "hyper_stat": "character/hyper-stat",
}
PRESET_KEYS = ("item", "ability", "hyper_stat")  # history의 presets 필드 순서이자 EVERY_RUN 중 프리셋 번호가 있는 항목
DAILY = {
    "hexamatrix": "character/hexamatrix",
    "hexamatrix_stat": "character/hexamatrix-stat",
    "symbol": "character/symbol-equipment",
    "set_effect": "character/set-effect",
    "dojang": "character/dojang",
    "link_skill": "character/link-skill",
    "propensity": "character/propensity",
    "vmatrix": "character/vmatrix",
    "other_stat": "character/other-stat",
}
ENDPOINTS = {**EVERY_RUN, **DAILY}  # 캐릭터 단위 조회 전체 (날짜 지정 조회에서 경로를 찾을 때 씀)
ACCOUNT = {
    "union": "user/union",
    "union_raider": "user/union-raider",
    "union_artifact": "user/union-artifact",
    "union_champion": "user/union-champion",
    "achievement": "user/achievement",
}

ITEM_KEYS = (
    "item_equipment_part", "item_equipment_slot", "item_name", "item_icon", "starforce",
    "potential_option_grade", "potential_option_1", "potential_option_2", "potential_option_3",
    "additional_potential_option_grade", "additional_potential_option_1",
    "additional_potential_option_2", "additional_potential_option_3", "scroll_upgrade",
    "starforce_scroll_flag",
)
# 추가옵션 (all_stat, boss_damage, damage는 %)
ADD_OPTION_KEYS = (
    "str", "dex", "int", "luk", "max_hp", "max_mp", "attack_power", "magic_power", "armor",
    "speed", "jump", "boss_damage", "damage", "all_stat", "equipment_level_decrease",
)
# 스타포스로 오른 수치 (강화 효율 계산과 성급별 증가표 검증용)
STARFORCE_OPTION_KEYS = ("str", "dex", "int", "luk", "attack_power", "magic_power")
# 장비 기본·주문서 공격력·마력 (15성 이하 무기의 공마 증가는 기본+주문서+이전 성급 공마에 비례)
BASE_ATTACK_KEYS = ("attack_power", "magic_power")


def shape(obj, depth=0, max_depth=4):
    """응답 값은 남기지 않고 키, 타입, 리스트 길이와 첫 항목 구조만 반환합니다."""
    if depth > max_depth:
        return "..."
    if isinstance(obj, dict):
        return {key: shape(value, depth + 1, max_depth) for key, value in obj.items()}
    if isinstance(obj, list):
        return {"_list_len": len(obj),
                "_item": [shape(obj[0], depth + 1, max_depth)] if obj else []}
    return "null" if obj is None else type(obj).__name__


def fetch_roster(client: Client) -> list[dict]:
    data = client.get("character/list")
    roster = [
        {k: c[k] for k in ("ocid", "character_name", "world_name", "character_class", "character_level")}
        for acc in data.get("account_list", []) for c in acc.get("character_list", [])
    ]
    roster.sort(key=lambda c: -c["character_level"])
    return roster


def is_challengers_world(world_name) -> bool:
    return isinstance(world_name, str) and world_name.startswith(CHALLENGERS_PREFIX)


def pick_targets(roster: list[dict], cfg: dict) -> list[dict]:
    names = cfg.get("names") or []
    if names:
        by_name = {c["character_name"]: c for c in roster}
        missing = [n for n in names if n not in by_name]
        if missing:
            print(f"[characters] 계정에서 찾을 수 없는 캐릭터: {missing}")
        targets = [by_name[n] for n in names if n in by_name]
    else:
        targets = roster[: int(cfg.get("auto_top", 3))]
    # 챌린저스 월드 캐릭터가 선택에 없으면 계정의 챌린저스 최고 레벨 캐릭터를 끝에 더합니다.
    # targets[0]은 계정 정보(유니온 등)를 조회하는 기준이라 비어 있으면 더하지 않고, 순서도 바꾸지 않습니다.
    if cfg.get("challengers") is True and targets and not any(is_challengers_world(t.get("world_name")) for t in targets):
        found = [c for c in roster if is_challengers_world(c.get("world_name"))]
        if found:
            targets.append(max(found, key=lambda c: c.get("character_level") or 0))
        else:
            print("[characters] 계정에서 챌린저스 월드 캐릭터를 찾을 수 없음")
    return targets


def stat_map(stat: dict) -> dict:
    return {s["stat_name"]: s["stat_value"] for s in stat.get("final_stat", [])}


def slim_numbers(option: dict | None, keys) -> dict | None:
    """keys 중 0이 아닌 값만 숫자로 남깁니다. 응답에 정보가 없으면 None, 남는 값이 없으면 {}입니다."""
    if not isinstance(option, dict):
        return None
    return {k: v for k in keys if (v := to_int(option.get(k)))}


def slim_add_option(option: dict | None) -> dict | None:
    """붙은 추가옵션만 숫자로 남깁니다. 응답에 정보가 없으면 None, 붙은 옵션이 없으면 {}입니다."""
    return slim_numbers(option, ADD_OPTION_KEYS)


def symbol_stat(symbol: dict) -> int | None:
    """심볼이 올려 주는 스탯 (symbol_str/dex/int/luk 중 가장 큰 값). 값이 하나도 없으면 None"""
    values = [v for k in ("symbol_str", "symbol_dex", "symbol_int", "symbol_luk")
              if (v := to_int(symbol.get(k), None)) is not None]
    return max(values) if values else None


def slim_items(items: list[dict] | None) -> list[dict]:
    return [
        {**{k: it.get(k) for k in ITEM_KEYS},
         # 스타포스 강화 비용은 아이템 레벨로 정해집니다
         "item_level": (it.get("item_base_option") or {}).get("base_equipment_level"),
         "add_option": slim_add_option(it.get("item_add_option")),
         "starforce_option": slim_numbers(it.get("item_starforce_option"), STARFORCE_OPTION_KEYS),
         "base_attack": slim_numbers(it.get("item_base_option"), BASE_ATTACK_KEYS),
         "etc_attack": slim_numbers(it.get("item_etc_option"), BASE_ATTACK_KEYS)}
        for it in items or []
    ]


def slim(raw: dict) -> dict:
    """페이지 표시/분석에 필요한 부분만 남겨 저장 용량을 줄입니다."""
    out = dict(raw)
    if "item" in raw:
        item = raw["item"] or {}
        out["item"] = slim_items(item.get("item_equipment"))
        out["item_presets"] = [
            slim_items(item.get(f"item_equipment_preset_{i}")) for i in range(1, 4)
        ]
        out["item_preset_no"] = item.get("preset_no")
    if "symbol" in raw:
        out["symbol"] = [{**{k: s.get(k) for k in (
            "symbol_name", "symbol_icon", "symbol_level", "symbol_force",
            "symbol_growth_count", "symbol_require_growth_count")}, "symbol_stat": symbol_stat(s)}
            for s in raw["symbol"].get("symbol", [])]
    if "stat" in raw:
        out["stat"] = stat_map(raw["stat"])
    if "hexamatrix" in raw:
        out["hexamatrix"] = [{k: h.get(k) for k in ("hexa_core_name", "hexa_core_type", "hexa_core_level")}
                             for h in raw["hexamatrix"].get("character_hexa_core_equipment") or []]
    if "set_effect" in raw:
        out["set_effect"] = [{"name": s.get("set_name"), "count": s.get("total_set_count")}
                             for s in raw["set_effect"].get("set_effect", [])]
    if "ability" in raw:
        ability = raw["ability"] or {}
        out["ability"] = {
            "grade": ability.get("ability_grade"),
            "lines": [a["ability_value"] for a in ability.get("ability_info") or []],
            "presets": [
                {"grade": preset.get("ability_preset_grade"),
                 "lines": [a["ability_value"] for a in preset.get("ability_info") or []]}
                if (preset := ability.get(f"ability_preset_{i}")) is not None else None
                for i in range(1, 4)
            ],
            "preset_no": ability.get("preset_no"),
        }
    if "hyper_stat" in raw:
        hyper_stat = raw.get("hyper_stat") or {}
        try:
            preset_no = int(hyper_stat.get("use_preset_no"))
        except (TypeError, ValueError):
            preset_no = None
        out["hyper_stat"] = {
            "preset_no": preset_no,
            "presets": [
                [{k: s.get(k) for k in ("stat_type", "stat_level", "stat_increase")}
                 for s in hyper_stat.get(f"hyper_stat_preset_{i}") or []
                 if to_int(s.get("stat_level")) != 0]
                for i in range(1, 4)
            ],
            # 프리셋별 남은 포인트 (수치표로 계산한 사용 포인트 + 남은 포인트 = 총 포인트). 숫자가 아니면 None
            "remain_points": [to_int(hyper_stat.get(f"hyper_stat_preset_{i}_remain_point"), None)
                              for i in range(1, 4)],
        }
    if "link_skill" in raw:
        link = raw.get("link_skill") or {}
        own = link.get("character_owned_link_skill") or {}
        out["link_skill"] = {
            "skills": [{"name": s.get("skill_name"), "level": s.get("skill_level"),
                        "icon": s.get("skill_icon")}
                       for s in link.get("character_link_skill") or []],
            "own": {"name": own.get("skill_name"), "level": own.get("skill_level")} if own else {},
        }
    if "propensity" in raw:
        out["propensity"] = {k: (raw.get("propensity") or {}).get(f"{k}_level")
                             for k in ("charisma", "sensibility", "insight", "willingness", "handicraft", "charm")}
    if "vmatrix" in raw:
        matrix = raw.get("vmatrix") or {}
        out["vmatrix"] = {
            "cores": [{"name": c.get("v_core_name"), "level": c.get("v_core_level"),
                       "type": c.get("v_core_type")}
                      for c in matrix.get("character_v_core_equipment") or [] if c.get("v_core_name")],
            "remain_slot_upgrade_point": matrix.get("character_v_matrix_remain_slot_upgrade_point"),
        }
    if "other_stat" in raw:
        out["other_stat"] = [
            {"type": s.get("other_stat_type"),
             "stats": [f"{v.get('stat_name') or ''}: {v.get('stat_value') if v.get('stat_value') is not None else ''}"
                       for v in s.get("stat_info") or []]}
            for s in (raw.get("other_stat") or {}).get("other_stat") or []]
    return out


def slim_account(raw: dict) -> dict:
    out = {}
    if "union" in raw:
        u = raw.get("union") or {}
        out["union"] = {k: u.get(f"union_{k}") for k in ("level", "grade", "artifact_level")}
    if "union_raider" in raw:
        r = raw.get("union_raider") or {}
        out["union_raider"] = {"stats": r.get("union_raider_stat") or [],
                               "occupied": r.get("union_occupied_stat") or []}
    if "union_artifact" in raw:
        a = raw.get("union_artifact") or {}
        out["union_artifact"] = {
            "effects": [{"name": e.get("name"), "level": e.get("level")}
                        for e in a.get("union_artifact_effect") or []],
            "crystals": [{"name": c.get("name"), "level": c.get("level")}
                         for c in a.get("union_artifact_crystal") or []],
            "remain_ap": a.get("union_artifact_remain_ap"),
        }
    if "union_champion" in raw:
        c = raw.get("union_champion") or {}
        out["union_champion"] = {
            "champions": [{"name": v.get("champion_name"), "grade": v.get("champion_grade"),
                           "class": v.get("champion_class")} for v in c.get("union_champion") or []],
            "badge": [v.get("stat") for v in c.get("champion_badge_total_info") or []],
        }
    if "achievement" in raw:
        a = raw.get("achievement") or {}
        accounts = a.get("account_list") if isinstance(a, dict) else None
        achievements = [account.get("achievement_achieve") if isinstance(account, dict) else None
                        for account in accounts] if isinstance(accounts, list) else []
        out["achievement"] = {
            "count": sum(len(items) for items in achievements)
            if isinstance(accounts, list) and all(isinstance(items, list) for items in achievements) else None,
        }
    return out


def collected_today(value: str | None, now: datetime) -> bool:
    if not isinstance(value, str):
        return False
    try:
        dt = datetime.fromisoformat(value)
        return dt.replace(tzinfo=dt.tzinfo or now.tzinfo).astimezone(now.tzinfo).date() == now.date()
    except ValueError:
        return False


def to_int(v, default=0):
    try:
        return int(float(str(v).replace(",", "")))
    except (TypeError, ValueError):
        return default


def snapshot(c: dict, today: str, raw: dict | None = None) -> dict:
    """history 한 줄. raw는 이번 실행에서 받은 원본 응답이며, 그 안에 있는 프리셋 번호만 presets에 넣습니다
    (실패·이전 값 재사용·번호 없음은 뺌, 셋 다 없으면 키 자체를 만들지 않음). 날짜 지정 채우기는 raw를 주지 않습니다."""
    b, st = c.get("basic", {}), c.get("stat", {})
    snap = {
        "date": today,
        "level": b.get("character_level"),
        "exp": b.get("character_exp"),
        "exp_rate": float(b.get("character_exp_rate") or 0),
        "combat_power": to_int(st.get("전투력")),
        "arcane_force": to_int(st.get("아케인포스")),
        "authentic_force": to_int(st.get("어센틱포스")),
        "union_level": (c.get("union") or {}).get("union_level"),
        "dojang_floor": (c.get("dojang") or {}).get("dojang_best_floor"),
    }
    presets = {key: no for key in PRESET_KEYS if key in (raw or {}) and (no := preset_no(key, raw[key])) is not None}
    if presets:
        snap["presets"] = presets
    return snap


OBSERVED_EXP = DATA / "observed_exp.json"
MAX_EXTRA_PROBES = 8  # 실행당 추가로 조회할 부캐 수 (API 호출 한도 보호)


def observe_exp(observed: dict, basic: dict, today: str) -> None:
    """경험치와 경험치%로 그 레벨의 필요 경험치를 역산해 기록합니다.
    %가 소수점 3자리까지라 %가 높을수록 정확하므로, 같은 레벨이면 %가 더 높은 측정을 남깁니다."""
    lv, exp = basic.get("character_level"), basic.get("character_exp")
    try:
        rate = float(basic.get("character_exp_rate") or 0)
    except ValueError:
        return
    if not lv or exp is None or rate < 1 or lv >= 300:
        return
    key = str(lv)
    if key in observed and observed[key]["rate"] >= rate:
        return
    observed[key] = {"required": round(exp / (rate / 100)), "rate": rate, "date": today,
                     # 경험치%가 0.0005 반올림되어 생기는 최대 상대 오차
                     "max_error": round(0.0005 / rate, 7)}


HISTORY_FILL_DAYS = 30      # 어제부터 이만큼 과거까지 빠진 날을 채움
HISTORY_FILL_PER_RUN = 10   # 실행당 캐릭터별로 채우는 최대 일수 (하루 2회 호출)


def history_day_snapshot(basic, stat, day: str) -> dict | None:
    """과거 하루의 basic/stat 응답으로 기록 한 줄을 만듭니다. 레벨·경험치·전투력이 없으면 None."""
    if not isinstance(basic, dict) or not isinstance(stat, dict):
        return None
    try:
        snap = snapshot(slim({"basic": basic, "stat": stat}), day)
    except (ValueError, TypeError, AttributeError, KeyError):  # 형식이 다른 응답은 불완전으로 취급
        return None
    if not snap["level"] or snap["exp"] is None or snap["combat_power"] <= 0:
        return None
    return snap


def created_date(basic) -> date | None:
    """basic 응답의 character_date_create(예: "2026-08-31T00:00+09:00")의 KST 날짜. 없거나 형식이 다르면 None"""
    value = basic.get("character_date_create") if isinstance(basic, dict) else None
    dt = parse_dt(value) if isinstance(value, str) else None
    if dt is None:
        return None
    return dt.astimezone(KST).date() if dt.tzinfo else dt.date()


def fill_history(client: Client, entries: list[tuple], today, reserve: int) -> None:
    """history에 없는 날(어제부터 HISTORY_FILL_DAYS일)을 날짜 지정 조회로 채웁니다.
    entries: (ocid, 이름, history, history.json 경로[, 캐릭터 생성일(date)]). history 리스트를 그 자리에서 고치며 이미 있는 날은
    건드리지 않고, 채운 캐릭터는 채우기가 끝나는 대로 history.json을 다시 씁니다.
    생성일을 주면 그보다 이전 날은 조회하지 않습니다(생성 전 응답은 불완전해 매 실행 다시 조회하게 되므로). 생성일이 없으면 모든 날을 봅니다.
    한도 초과·예산 부족이면 전체, 조회 오류(NexonError, 연결 끊김·응답 해석 실패 등)나 불완전한 응답이면
    그 캐릭터만 멈춥니다. 조회 부분의 예외만 처리하며 파일 쓰기 오류는 그대로 올라갑니다."""
    window = [(today - timedelta(days=i)).isoformat() for i in range(1, HISTORY_FILL_DAYS + 1)]
    for ocid, name, history, path, *extra in entries:
        created = extra[0] if extra else None
        have = {h.get("date") for h in history}
        filled, stop_all = 0, False
        missing = [d for d in window if d not in have and (created is None or d >= created.isoformat())]
        for day in missing[:HISTORY_FILL_PER_RUN]:
            if client.remaining() - reserve < 2:
                print("[characters] 하루 예산 부족으로 빠진 기록 채우기 중단")
                stop_all = True
                break
            try:
                basic = client.get(EVERY_RUN["basic"], ocid=ocid, date=day)
                stat = client.get(EVERY_RUN["stat"], ocid=ocid, date=day)
            except NexonQuotaError:
                print("[characters] 호출 한도 초과로 빠진 기록 채우기 중단")
                stop_all = True
                break
            except (NexonError, OSError, HTTPException, ValueError) as err:
                # Client.get()은 HTTPError·URLError·TimeoutError만 NexonError로 바꾸므로 연결 끊김과
                # 빈 본문·HTML 같은 JSON 해석 오류(ValueError)도 여기서 받는다
                print(f"[characters] {name} {day} 기록 조회 실패, 채우기 중단: {str(err).replace(ocid, '***')}")
                break
            snap = history_day_snapshot(basic, stat, day)
            if snap is None:
                print(f"[characters] {name} {day} 응답이 불완전해 채우기 중단")
                break
            history.append(snap)
            filled += 1
        if filled:
            history.sort(key=lambda h: h["date"])
            write_json(path, history)
            print(f"[characters] {name} 빠진 기록 {filled}일 채움")
        if stop_all:
            return


BOSS_KEYS = ("hyper_stat", "ability", "item")  # 보스 세팅 확인 순서
BOSS_CALC_KEYS = (*BOSS_KEYS, "union")  # config에 적을 수 있는 항목. union은 보스 전투력 계산에만 쓰고 세팅 확인에는 쓰지 않음
BOSS_PRESET_FIELD = {"hyper_stat": "use_preset_no", "ability": "preset_no", "item": "preset_no"}
BOSS_CHECK_PER_RUN = 10  # 실행당 캐릭터별로 보스 세팅 여부를 확인하는 과거 최대 일수


class _OutOfBudget(Exception):
    """하루 예산에서 reserve를 뺀 남은 호출이 없음"""


def parse_boss_presets(value) -> dict[str, dict[str, list[int]]]:
    """config의 보스 프리셋 번호를 {캐릭터: {hyper_stat|ability|item|union: [번호, ...]}}로 검증합니다.
    union(유니온 상태 스탯 프리셋)은 보스 전투력 계산에만 쓰고 보스 세팅 확인에는 쓰지 않으므로 혼자 있으면 오류입니다.
    잘못된 설정은 로그만 남기고 그 캐릭터(또는 전체)의 세팅 구분을 끕니다."""
    if value is None:
        return {}
    if not isinstance(value, dict):
        print("[characters] boss_presets 설정이 표가 아니어서 보스 세팅 구분을 끔")
        return {}
    out = {}
    for name, setting in value.items():
        problem = None
        if not isinstance(setting, dict) or not setting:
            problem = "항목이 없거나 표가 아님"
        elif unknown := [key for key in setting if key not in BOSS_CALC_KEYS]:
            problem = f"모르는 항목 {unknown}"
        elif not any(key in setting for key in BOSS_KEYS):
            problem = f"{'·'.join(BOSS_KEYS)} 중 하나는 있어야 함"
        elif any(not isinstance(nums, list) or not nums or not all(type(n) is int for n in nums)
                 for nums in setting.values()):
            problem = "프리셋 번호는 비어 있지 않은 정수 목록이어야 함"
        if problem:
            print(f"[characters] {name} 보스 프리셋 설정 오류({problem}), 세팅 구분을 끔")
        else:
            out[name] = {key: list(setting[key]) for key in BOSS_CALC_KEYS if key in setting}
    return out


def boss_default_presets(value) -> dict[str, dict[str, int]]:
    """config의 보스 프리셋을 사이트의 캐릭터별 기본 선택 {캐릭터: {item|ability|hyper_stat: 번호}}으로 바꿉니다.
    각 항목은 config 목록의 첫 번호이고, 없는 항목은 뺍니다(union은 화면에서 쓰지 않음). 잘못된 설정은 parse_boss_presets와 같이 그 캐릭터를 뺍니다."""
    return {name: {key: nums[0] for key in PRESET_KEYS if (nums := setting.get(key))}
            for name, setting in parse_boss_presets(value).items()}


def preset_no(key: str, response) -> int | None:
    """character/hyper-stat(use_preset_no, 문자열일 수 있음)·ability·item-equipment 응답의 적용 중 프리셋 번호"""
    value = response.get(BOSS_PRESET_FIELD[key]) if isinstance(response, dict) else None
    if isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _boss_mismatch(wanted: dict, known: dict) -> bool:
    """이번 실행에서 이미 받은 응답 중 보스 프리셋이 아닌 것이 있는지 (호출 없음)"""
    for key in BOSS_KEYS:
        if key in wanted and key in known:
            no = preset_no(key, known[key])
            if no is None:
                raise ValueError(f"{key} 응답에 프리셋 번호가 없음")
            if no not in wanted[key]:
                return True
    return False


def _boss_get(client: Client, reserve: int, path: str, **params) -> dict:
    if client.remaining() - reserve < 1:
        raise _OutOfBudget
    return client.get(path, **params)


def _dated_get(client: Client, reserve: int, key: str, path: str, ocid: str, date: str, cache: dict | None) -> dict:
    """날짜 지정 조회. cache({날짜: {항목: 응답}})가 있으면 이미 받은 응답은 다시 받지 않고, 새로 받은 응답은 넣습니다."""
    day = cache.setdefault(date, {}) if cache is not None else None
    if day is not None and key in day:
        return day[key]
    response = _boss_get(client, reserve, path, ocid=ocid, date=date)
    if day is not None:
        day[key] = response
    return response


def boss_setting_matches(client: Client, reserve: int, ocid: str, wanted: dict, known: dict | None = None,
                         date: str | None = None, cache: dict | None = None) -> bool:
    """보스 프리셋이 모두 적용 중인지 hyper_stat → ability → item 순서로 확인하고, 하나라도 다르면 바로 멈춥니다.
    known은 이번 실행에서 이미 받은 {항목: 응답}이라 다시 조회하지 않고, date가 없으면 지금 상태를 조회합니다.
    cache는 date 조회에서 받은 응답을 이번 실행 동안 재사용하기 위한 {날짜: {항목: 응답}}입니다(보스 전투력 계산이 같은 응답을 씀).
    응답에 프리셋 번호가 없으면 ValueError, 예산이 없으면 _OutOfBudget입니다."""
    known = known or {}
    if _boss_mismatch(wanted, known):
        return False
    for key in BOSS_KEYS:
        if key in wanted and key not in known:
            response = (_dated_get(client, reserve, key, ENDPOINTS[key], ocid, date, cache) if date
                        else _boss_get(client, reserve, ENDPOINTS[key], ocid=ocid))
            no = preset_no(key, response)
            if no is None:
                raise ValueError(f"{key} 응답에 프리셋 번호가 없음")
            if no not in wanted[key]:
                return False
    return True


def stat_power(stat) -> int | None:
    """character/stat 응답의 전투력. 없거나 0 이하이거나 형식이 다르면 None"""
    try:
        power = to_int(stat_map(stat).get("전투력"))
    except (TypeError, KeyError, AttributeError):
        return None
    return power if power > 0 else None


def measure_boss_today(client: Client, entries: list[dict], reserve: int) -> None:
    """오늘 측정한 전투력이 보스 세팅 값인지 확인해 오늘 기록의 boss_combat_power를 갱신합니다.
    entries의 power가 None이면(이번 실행에서 stat을 못 받음) 건너뜁니다. 이번 실행에서 받지 못한 프리셋은
    지금 조회하며, 다르면 값을 쓰지 않습니다. 예산 부족·한도 초과면 전체, 조회 오류면 그 캐릭터만 멈춥니다."""
    for e in entries:
        if e["power"] is None:
            continue
        try:
            matched = boss_setting_matches(client, reserve, e["ocid"], e["wanted"], e["known"])
        except _OutOfBudget:
            print("[characters] 하루 예산 부족으로 보스 세팅 확인 중단")
            return
        except NexonQuotaError:
            print("[characters] 호출 한도 초과로 보스 세팅 확인 중단")
            return
        except (NexonError, OSError, HTTPException, ValueError) as err:
            print(f"[characters] {e['name']} 보스 세팅 확인 실패: {str(err).replace(e['ocid'], '***')}")
            continue
        if matched and e["today"].get("boss_combat_power") != e["power"]:
            e["today"]["boss_combat_power"] = e["power"]
            write_json(e["path"], e["history"])


def check_boss_history(client: Client, entries: list[dict], today, reserve: int) -> None:
    """어제부터 HISTORY_FILL_DAYS일 안에서 boss_combat_power 키가 없는 날을 최신부터 캐릭터별 최대
    BOSS_CHECK_PER_RUN일 확인합니다. 그 날 프리셋이 모두 보스 세팅이면 그 날짜의 전투력을 다시 조회해 저장하고
    (기존 combat_power는 시점이 달라 쓰지 않음), 아니면 null을 저장합니다. 기존 필드는 바꾸지 않습니다.
    응답에 프리셋 번호·전투력이 없거나 조회 오류면 그 날은 저장하지 않고 그 캐릭터만 멈춥니다.
    예산 부족·한도 초과면 전체를 멈추며, 파일 쓰기 오류는 그대로 올라갑니다."""
    window = [(today - timedelta(days=i)).isoformat() for i in range(1, HISTORY_FILL_DAYS + 1)]
    for e in entries:
        ocid, name, wanted = e["ocid"], e["name"], e["wanted"]
        by_date = {h.get("date"): h for h in e["history"]}
        checked, stop_all = 0, False
        for day in [d for d in window if d in by_date and "boss_combat_power" not in by_date[d]][:BOSS_CHECK_PER_RUN]:
            try:
                value = None
                if boss_setting_matches(client, reserve, ocid, wanted, date=day, cache=e.get("day_cache")):
                    value = stat_power(_dated_get(client, reserve, "stat", EVERY_RUN["stat"], ocid, day,
                                                  e.get("day_cache")))
                    if value is None:
                        print(f"[characters] {name} {day} 전투력 응답이 불완전해 보스 세팅 확인 중단")
                        break
            except _OutOfBudget:
                print("[characters] 하루 예산 부족으로 보스 세팅 확인 중단")
                stop_all = True
                break
            except NexonQuotaError:
                print("[characters] 호출 한도 초과로 보스 세팅 확인 중단")
                stop_all = True
                break
            except (NexonError, OSError, HTTPException, ValueError) as err:
                print(f"[characters] {name} {day} 보스 세팅 확인 실패, 중단: {str(err).replace(ocid, '***')}")
                break
            by_date[day]["boss_combat_power"] = value
            checked += 1
        if checked:
            write_json(e["path"], e["history"])
            print(f"[characters] {name} 보스 세팅 {checked}일 확인")
        if stop_all:
            return


def estimate_boss_history(client: Client, entries: list[dict], today, reserve: int) -> None:
    """check_boss_history 다음에 부르는 보스 전투력 계산 (bossestimate와 서로 가져오므로 여기서 늦게 가져옴)"""
    from . import bossestimate
    bossestimate.estimate_boss_history(client, entries, today, reserve)


def collect(client: Client, cfg: dict, roster_enabled: bool = True, full: bool = False,
            reserve: int = 0) -> dict:
    now = now_kst()
    today = now.date().isoformat()
    roster = fetch_roster(client)
    targets = pick_targets(roster, cfg)
    boss_presets = parse_boss_presets(cfg.get("boss_presets"))
    previous_account = read_json(CHAR_DIR / "account.json", {})
    account = previous_account
    writes = []
    if targets and (full or not collected_today(account.get("collected_at"), now)):
        raw, errors = {}, []
        for key, path in ACCOUNT.items():
            try:
                raw[key] = client.get(path, ocid=targets[0]["ocid"])
                if key in SHAPE_LOG_KEYS:
                    print(f"[shape] {key} {json.dumps(shape(raw[key]), ensure_ascii=False)}")
            except NexonQuotaError:
                raise
            except NexonError as err:
                errors.append(f"{key}: {err}")
        # 유니온 공격대원 효과는 targets[0] 의 월드 기준이라 그 월드를 함께 저장한다 (다른 월드 캐릭터에는 적용하지 않기 위해)
        # union_raider 를 이번에 받지 못해 이전 값을 쓰면 world_name 도 이전 값을 그대로 쓴다
        world_name = targets[0].get("world_name") if "union_raider" in raw else previous_account.get("world_name")
        account = {**{k: previous_account[k] for k in ACCOUNT if k in previous_account},
                   **slim_account(raw), "world_name": world_name, "collected_at": now.isoformat(), "errors": errors}
        writes.append((CHAR_DIR / "account.json", account))
    results, fill_entries, boss_entries = [], [], []
    for index, t in enumerate(targets):
        name = t["character_name"]
        folder = CHAR_DIR / safe_name(name)
        previous = read_json(folder / "latest.json", {})
        fetch_daily = full or not collected_today(previous.get("daily_collected_at"), now)
        retry_keys = {error.split(": ", 1)[0] for error in previous.get("errors", []) if ": " in error}
        daily = DAILY if fetch_daily else {key: path for key, path in DAILY.items() if key in retry_keys}
        raw, errors = {}, []
        for key, path in (EVERY_RUN | daily).items():
            try:
                raw[key] = client.get(path, ocid=t["ocid"])
                # 프리셋 3종은 매 실행 받지만 모양 로그는 예전처럼 하루 1회 수집 때만 남깁니다
                if index == 0 and key in SHAPE_LOG_KEYS and (key not in PRESET_KEYS or fetch_daily):
                    print(f"[shape] {key} {json.dumps(shape(raw[key]), ensure_ascii=False)}")
            except NexonQuotaError:
                raise  # 한도 초과면 불완전한 데이터로 덮어쓰지 않도록 전체 중단
            except NexonError as err:
                errors.append(f"{key}: {str(err).replace(t['ocid'], '***')}")
            except (OSError, HTTPException, ValueError) as err:
                # Client.get()은 HTTPError·URLError·TimeoutError만 NexonError로 바꾸므로 연결 끊김과 빈 본문·HTML 같은
                # JSON 해석 오류도 그 항목의 오류로 받아 이전 값을 재사용합니다(수집 전체가 멈추지 않게)
                errors.append(f"{key}: {str(err).replace(t['ocid'], '***')}")
        if "basic" not in raw:
            print(f"[characters] {name} 기본 정보 조회 실패, 건너뜀: {errors}")
            continue
        c = slim(raw)
        # 재사용 값은 이미 slim 형식이므로 다시 slim()을 거치지 않습니다.
        for key in (*DAILY, *PRESET_KEYS, "item_presets", "item_preset_no"):
            if key not in c and key in previous:
                c[key] = previous[key]
        # 유니온은 계정 정보(targets[0] 월드 기준)라 월드가 다른 캐릭터에는 붙이지 않습니다. 월드를 모르면 붙입니다.
        account_world = account.get("world_name")
        if not isinstance(account_world, str) or account_world == t.get("world_name"):
            if account.get("union"):
                c["union"] = {f"union_{k}": v for k, v in account["union"].items()}
            elif "union" in previous:
                c["union"] = previous["union"]
        c["collected_at"] = now.isoformat()
        c["daily_collected_at"] = now.isoformat() if fetch_daily else previous.get("daily_collected_at")
        c["errors"] = errors
        writes.append((folder / "latest.json", dict(c)))

        history = read_json(folder / "history.json", [])
        snap = snapshot(c, today, raw)
        # 오늘 기록은 매 실행 새로 만들므로, 같은 날 앞선 실행에서 저장한 보스 세팅 전투력은 이어받습니다.
        earlier = next((h for h in history if h["date"] == today and "boss_combat_power" in h), None)
        if earlier:
            snap["boss_combat_power"] = earlier["boss_combat_power"]
        history = [h for h in history if h["date"] != today] + [snap]
        history.sort(key=lambda h: h["date"])
        writes.append((folder / "history.json", history))
        c["history"] = history
        fill_entries.append((t["ocid"], name, history, folder / "history.json", created_date(c["basic"])))
        if wanted := boss_presets.get(name):
            # 프리셋은 매 실행 받지만 실패하면 이전 값을 재사용하므로, 이번 실행에서 받은(raw에 있는) 것만 오늘 stat과 짝지을 수 있습니다.
            boss_entries.append({
                "ocid": t["ocid"], "name": name, "wanted": wanted, "history": history,
                "path": folder / "history.json", "today": snap, "day_cache": {},
                "class": t.get("character_class"), "level": c["basic"].get("character_level"),
                "stat": raw.get("stat"),
                "known": {key: raw[key] for key in wanted if key in raw},
                "power": snap["combat_power"] if "stat" in raw and snap["combat_power"] > 0 else None})
        results.append(c)
        print(f"[characters] {name} Lv.{c['basic'].get('character_level')} 저장 (오류 {len(errors)}건)")

    # 레벨별 필요 경험치 실측: 상세 수집 캐릭터 + 아직 측정 안 된 레벨의 부캐 몇 명
    observed = read_json(OBSERVED_EXP, {})
    for c in results:
        observe_exp(observed, c["basic"], today)
    tracked = {t["ocid"] for t in targets}
    probes = [r for r in roster if r["ocid"] not in tracked and str(r["character_level"]) not in observed
              and r["character_level"] < 300]
    for r in probes[:MAX_EXTRA_PROBES]:
        try:
            observe_exp(observed, client.get("character/basic", ocid=r["ocid"]), today)
        except NexonQuotaError:
            break
        except NexonError:
            pass
    for path, value in writes:
        write_json(path, value)
    write_json(OBSERVED_EXP, dict(sorted(observed.items(), key=lambda kv: int(kv[0]))))

    public_roster = [{k: v for k, v in r.items() if k != "ocid"} for r in roster] if roster_enabled else []
    write_json(CHAR_DIR / "roster.json", {"collected_at": now.isoformat(), "characters": public_roster})
    # 오늘 데이터를 모두 저장한 뒤에 채웁니다. 채우기 중 어떤 문제가 생겨도 오늘 수집분은 이미 저장돼 있습니다.
    measure_boss_today(client, boss_entries, reserve)
    fill_history(client, fill_entries, now.date(), reserve)
    check_boss_history(client, boss_entries, now.date(), reserve)
    estimate_boss_history(client, boss_entries, now.date(), reserve)
    return {"characters": results, "roster": public_roster, "account": account}
