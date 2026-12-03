"""보스 세팅 전투력 추정 (1단계: 실제 측정값과 비교해 검증하기 위한 순수 계산).

API를 부르지 않고, 호출 쪽(collector.main --boss-check)이 날짜별로 받은 원본 응답만 받아 계산합니다.

식: f = (4×주스탯 + 부스탯)/100 × 마력(또는 공격력) × (100+데미지+보공)/100 × (135+크뎀)/100 × (제네시스 무기면 1.1)
    보스 전투력 = 그날 실제 전투력 × f(보스 상태창) ÷ f(그날 적용 중 세팅 상태창)

그날 상태창에는 소비 버프가 섞이므로 쓰지 않고, 버프가 없던 기준일의 상태창에서 재구성합니다.
    재구성 상태창(세팅 X, 날짜 d) = 기준일 상태창 + 합계(X, d) - 합계(기준일에 적용 중이던 세팅, 기준일)
스탯%가 있어 주스탯·부스탯·마력(공격력)은 A×(1+p)+B로 다룹니다.
    A: %가 적용되는 수치(장비 옵션·세트 효과), p: 스탯%(잠재능력·올스탯%), B: %가 적용되지 않는 수치(어빌리티·하이퍼스탯)
기준일 상태창의 총합에서 알고 있는 B와 p로 A를 역산한 뒤, A·p·B에 세팅 차이를 더해 다시 합칩니다.

근사입니다. 상태창 B에는 심볼·유니온·아티팩트처럼 여기서 더하지 않는 값도 있어 역산한 A에 섞여 들어가고,
스탯%도 장비 잠재능력과 올스탯%만 압니다. 세팅 사이 차이가 작을수록 오차가 작습니다.
측정값에 맞추는 보정 계수는 넣지 않았습니다.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from .characters import preset_no, stat_map, to_int

STAT_NAMES = ("STR", "DEX", "INT", "LUK")


class CannotCompute(Exception):
    """계산에 필요한 정보가 없거나 지원하지 않는 경우. 메시지가 계산하지 못한 이유입니다."""


# ---------------------------------------------------------------- 옵션 문구 해석

_QTY = (r"(?P<q>STR|DEX|INT|LUK|힘|민첩성|지력|운|올스탯|모든 능력치|공격력과 마력|공격력|마력|"
        r"크리티컬 데미지|보스 몬스터(?: 공격 시)? 데미지|데미지)")
_NUM = r"(?P<v>\d+(?:\.\d+)?)"
_PLUS = re.compile(rf"^{_QTY} \+{_NUM}(?P<pct>%)?$")           # INT +9%, 마력 +10, 보스 몬스터 데미지 +40%
_INCREASE = re.compile(rf"^{_QTY} {_NUM}(?P<pct>%)? 증가$")    # INT 39 증가, 보스 몬스터 공격 시 데미지 10% 증가
_PER_LEVEL = re.compile(rf"^캐릭터 기준 (?P<step>\d+)레벨 당 {_QTY} \+{_NUM}(?P<pct>%)?$")

_STAT_ALIAS = {"STR": "STR", "힘": "STR", "DEX": "DEX", "민첩성": "DEX", "INT": "INT", "지력": "INT",
               "LUK": "LUK", "운": "LUK"}
_PERCENT_ONLY = {"데미지": "DMG", "크리티컬 데미지": "CRIT"}  # 값 자체가 %인 항목 (보공은 아래에서 따로 처리)

# 전투력과 무관해 명시적으로 무시하는 문구 (앞에 이름이 붙는 변형까지 포함해 검색)
IGNORED_PATTERNS = tuple(re.compile(p) for p in (
    r"방어율 무시", r"크리티컬 확률", r"최대 (?:HP|MP)", r"^(?:HP|MP)\b", r"드롭률", r"메소 획득량",
    r"재사용 대기시간", r"^방어력", r"이동속도", r"점프력", r"^일반 몬스터", r"경험치", r"추가 스킬",
    r"무적시간", r"^피격", r"^공격 시 \d+% 확률", r"상태이상", r"스탠스", r"버프 지속시간",
    r"소환수 지속시간", r"공격 속도", r"속성 내성",
))


def _normalize(clause: str) -> str:
    return re.sub(r"\s+", " ", clause.replace(":", " ").replace("：", " ")).strip()


def _split_clauses(text: str) -> list[str]:
    # '1,250'처럼 숫자 사이의 쉼표는 나누지 않는다
    return [c for c in re.split(r",\s*(?=\D)|\n", text) if c.strip()]


def _put(eff: dict, q: str, value: float, pct: bool, prefix: str = "") -> bool:
    """해석한 한 항목을 효과 사전에 더합니다. 해석할 수 없는 조합이면 False.
    키: STR/DEX/INT/LUK/ALL(고정 수치), 같은 이름_PCT(%), ATT/MAG(+_PCT), DMG/BOSS/CRIT(%)"""
    if q in _STAT_ALIAS:
        key = _STAT_ALIAS[q] + ("_PCT" if pct else "")
    elif q in ("올스탯", "모든 능력치"):
        key = "ALL" + ("_PCT" if pct else "")
    elif q == "공격력과 마력":
        for sub in ("ATT", "MAG"):
            k = prefix + sub + ("_PCT" if pct else "")
            eff[k] = eff.get(k, 0.0) + value
        return True
    elif q in ("공격력", "마력"):
        key = ("ATT" if q == "공격력" else "MAG") + ("_PCT" if pct else "")
    elif q.startswith("보스 몬스터"):
        if not pct:
            return False
        key = "BOSS"
    elif q in _PERCENT_ONLY:
        if not pct:
            return False
        key = _PERCENT_ONLY[q]
    else:
        return False
    eff[prefix + key] = eff.get(prefix + key, 0.0) + value
    return True


def parse_option(text) -> tuple[dict, list[str]]:
    """옵션 문구(쉼표·줄바꿈으로 여러 개)를 (효과 사전, 모르는 문구 목록)으로 해석합니다.
    전투력과 무관한 문구는 IGNORED_PATTERNS로 무시하고, 어느 쪽도 아니면 모르는 문구로 돌려줍니다(0으로 처리하지 않음).
    '캐릭터 기준 N레벨 당 X +n'은 'LV:<키>:<N>' 항목으로 남기며 resolve_levels로 레벨을 곱해 풉니다."""
    eff: dict[str, float] = {}
    unknown: list[str] = []
    if text is None or not str(text).strip():
        return eff, unknown
    for raw in _split_clauses(str(text)):
        clause = _normalize(raw)
        if not clause:
            continue
        if m := _PER_LEVEL.match(clause):
            if _put(eff, m["q"], float(m["v"]), bool(m["pct"]), prefix=f"LV:{m['step']}:"):
                continue
        elif (m := _PLUS.match(clause)) or (m := _INCREASE.match(clause)):
            if _put(eff, m["q"], float(m["v"]), bool(m["pct"])):
                continue
        if any(p.search(clause) for p in IGNORED_PATTERNS):
            continue
        unknown.append(clause)
    return eff, unknown


def _merge(dst: dict, src: dict) -> None:
    for k, v in src.items():
        dst[k] = dst.get(k, 0.0) + v


def resolve_levels(eff: dict, level: int) -> dict:
    """'LV:<N>:<키>' 항목을 level // N 배로 풀어 일반 키에 더한 새 사전을 돌려줍니다."""
    out: dict[str, float] = {}
    for k, v in eff.items():
        if k.startswith("LV:"):
            _, step, key = k.split(":", 2)
            out[key] = out.get(key, 0.0) + (level // int(step)) * v
        else:
            out[k] = out.get(k, 0.0) + v
    return out


# ---------------------------------------------------------------- 장비·세트 효과

# item_total_option(추가옵션·스타포스·주문서 포함 합계) 키. all_stat·boss_damage·damage는 %입니다.
TOTAL_OPTION_KEYS = {"str": "STR", "dex": "DEX", "int": "INT", "luk": "LUK", "all_stat": "ALL_PCT",
                     "attack_power": "ATT", "magic_power": "MAG", "boss_damage": "BOSS", "damage": "DMG"}
TOTAL_OPTION_IGNORED = {"max_hp", "max_mp", "armor", "speed", "jump", "ignore_monster_armor",
                        "equipment_level_decrease", "max_hp_rate", "max_mp_rate"}
POTENTIAL_KEYS = tuple(f"{p}_option_{i}" for p in ("potential", "additional_potential") for i in (1, 2, 3))


def item_effects(item: dict) -> tuple[dict, list[str]]:
    """장비 한 개의 효과: item_total_option + 잠재능력 6줄 + 소울 옵션. 추가옵션은 합계에 이미 들어 있어 따로 더하지 않습니다."""
    eff: dict[str, float] = {}
    unknown: list[str] = []
    total = item.get("item_total_option")
    if isinstance(total, dict):
        for key, value in total.items():
            number = to_int(value)
            if key in TOTAL_OPTION_KEYS:
                eff[TOTAL_OPTION_KEYS[key]] = eff.get(TOTAL_OPTION_KEYS[key], 0.0) + number
            elif key not in TOTAL_OPTION_IGNORED and number:
                unknown.append(f"item_total_option.{key}={value}")
    for key in (*POTENTIAL_KEYS, "soul_option"):
        e, u = parse_option(item.get(key))
        _merge(eff, e)
        unknown += u
    return eff, unknown


# 세트 효과 대응표: 장비 이름 -> 그 장비가 개수에 포함되는 세트
DAWN_SET = "여명의 보스 세트"
BOSS_ACC_SET = "보스 장신구 세트"
SET_ITEMS: dict[str, tuple[str, ...]] = {
    **{n: (DAWN_SET,) for n in ("트와일라이트 마크", "에스텔라 이어링", "데이브레이크 펜던트",
                                "여명의 가디언 엔젤 링")},
    **{n: (BOSS_ACC_SET,) for n in (
        "응축된 힘의 결정석", "아쿠아틱 레터 눈장식", "블랙빈 마크", "파풀라투스 마크", "지옥의 불꽃",
        "데아 시두스 이어링", "매커네이터 펜던트", "도미네이터 펜던트", "혼테일의 목걸이",
        "카오스 혼테일의 목걸이", "실버블라썸 링", "고귀한 이피아의 반지", "가디언 엔젤 링",
        "분노한 자쿰의 벨트", "골든 클로버 벨트", "로얄 블랙메탈 숄더", "영생의 돌", "크리스탈 웬투스 뱃지")},
}
# 세트가 없는 것으로 확인한 장비 (바뀌어도 세트 개수에 영향이 없음)
NO_SET_ITEMS = frozenset({"정령의 펜던트", "어센던트 펄스 링", "테네브리스 원정대 반지", "그리드 펜던트",
                          "컨티뉴어스 링", "리스트레인트 링"})
MEDAL_SLOT = "훈장"  # 훈장이 바뀐 경우는 세트 개수는 보지 않고 item_total_option만 반영


def collect_set_tiers(set_effect_responses) -> dict[str, dict[int, str]]:
    """character/set-effect 응답들에서 {세트 이름: {세트 개수: 옵션 문구}}를 모읍니다.
    set_option_full을 우선하고, 없는 구간은 set_effect_info로 채웁니다(응답마다 달라 여러 날 것을 합칩니다)."""
    full: dict[str, dict[int, str]] = {}
    info: dict[str, dict[int, str]] = {}
    for resp in set_effect_responses:
        for s in (resp.get("set_effect") or []) if isinstance(resp, dict) else []:
            name = s.get("set_name")
            if not name:
                continue
            for field, target in (("set_option_full", full), ("set_effect_info", info)):
                for e in s.get(field) or []:
                    if isinstance(e, dict) and e.get("set_option"):
                        target.setdefault(name, {})[to_int(e.get("set_count"))] = e["set_option"]
    out = {name: dict(tiers) for name, tiers in info.items()}
    for name, tiers in full.items():
        out.setdefault(name, {}).update(tiers)
    return out


def item_names(items: list[dict]) -> set[str]:
    """세트 개수 비교용 장비 이름 집합 (같은 이름은 한 번으로 셉니다. 훈장은 제외)"""
    return {it["item_name"] for it in items or []
            if it.get("item_name") and it.get("item_equipment_slot") != MEDAL_SLOT}


def weapon_factor(items: list[dict]) -> float:
    """제네시스 무기면 1.1"""
    for it in items or []:
        if it.get("item_equipment_slot") == "무기" and str(it.get("item_name") or "").startswith("제네시스"):
            return 1.1
    return 1.0


# ---------------------------------------------------------------- 직업

UNSUPPORTED_CLASSES = {
    "제논": "제논은 주스탯이 셋(STR·DEX·LUK)이라 계산하지 않음",
    "데몬어벤져": "데몬어벤져는 HP 기반 스탯이라 계산하지 않음",
    "섀도어": "섀도어는 부스탯이 둘(DEX·STR)이라 계산하지 않음",
    "듀얼블레이드": "듀얼블레이드는 부스탯이 둘(DEX·STR)이라 계산하지 않음",
    "듀얼블레이더": "듀얼블레이더는 부스탯이 둘(DEX·STR)이라 계산하지 않음",
    "카데나": "카데나는 부스탯이 둘(DEX·STR)이라 계산하지 않음",
}


@dataclass(frozen=True)
class Job:
    main: str      # 주스탯 (INT/DEX)
    sub: str       # 부스탯
    atk: str       # 상태창 항목 이름 ('마력'/'공격력')
    atk_key: str   # 효과 사전 키 ('MAG'/'ATT')


_JOBS = {"INT": Job("INT", "LUK", "마력", "MAG"), "DEX": Job("DEX", "STR", "공격력", "ATT")}


def pick_job(character_class, stat: dict) -> Job:
    """직업과 AP 배분이 가장 큰 스탯으로 주스탯을 정합니다. 지원하지 않으면 CannotCompute"""
    name = re.sub(r"\s+", "", str(character_class or ""))
    if name in UNSUPPORTED_CLASSES:
        raise CannotCompute(UNSUPPORTED_CLASSES[name])
    sm = stat_map(stat)
    ap = {s: to_int(sm.get(f"AP 배분 {s}")) for s in STAT_NAMES}
    ordered = sorted(ap.values(), reverse=True)
    if ordered[0] <= 0 or ordered[0] == ordered[1]:
        raise CannotCompute(f"AP 배분으로 주스탯을 정할 수 없음 ({ap})")
    main = max(ap, key=ap.get)
    if main not in _JOBS:
        raise CannotCompute(f"주스탯 {main} 직업은 아직 지원하지 않음 (INT·DEX 직업만)")
    return _JOBS[main]


# ---------------------------------------------------------------- 상태창과 식

STATUS_KEYS = ("main", "sub", "atk", "dmg", "boss", "crit")


def _number(value) -> float:
    return float(str(value).replace(",", ""))


def status_from_stat(stat, job: Job) -> dict[str, float]:
    """character/stat 응답에서 식에 쓰는 항목을 꺼냅니다. 없으면 CannotCompute"""
    try:
        sm = stat_map(stat)
        names = {"main": job.main, "sub": job.sub, "atk": job.atk, "dmg": "데미지", "boss": "보스 몬스터 데미지",
                 "crit": "크리티컬 데미지"}
        return {key: _number(sm[name]) for key, name in names.items()}
    except (TypeError, KeyError, AttributeError, ValueError) as err:
        raise CannotCompute(f"상태창 응답에서 식에 필요한 항목을 읽지 못함 ({type(err).__name__}: {err})") from None


def stat_power(stat) -> int:
    try:
        power = to_int(stat_map(stat).get("전투력"))
    except (TypeError, KeyError, AttributeError):
        power = 0
    if power <= 0:
        raise CannotCompute("상태창 응답에 전투력이 없음")
    return power


def combat_factor(status: dict, weapon: float = 1.0) -> float:
    """f = (4×주스탯 + 부스탯)/100 × 마력(공격력) × (100+데미지+보공)/100 × (135+크뎀)/100 × 무기 배수"""
    return ((4 * status["main"] + status["sub"]) / 100 * status["atk"]
            * (100 + status["dmg"] + status["boss"]) / 100 * (135 + status["crit"]) / 100 * weapon)


def build_sums(a_eff: dict, b_eff: dict, job: Job, level: int) -> tuple[dict, list[str]]:
    """a_eff(장비·세트: %적용)와 b_eff(어빌리티·하이퍼스탯: %미적용)를 상태창 항목별 합계로 만듭니다.
    stat 항목마다 {a, p, b}, 나머지는 더하기만 하는 합계입니다."""
    a, b = resolve_levels(a_eff, level), resolve_levels(b_eff, level)
    unknown = [f"%미적용 항목에 % 옵션 {k}" for k, v in sorted(b.items()) if k.endswith("_PCT") and v]

    def group(stat_key: str, all_key: bool) -> dict:
        return {"a": a.get(stat_key, 0.0) + (a.get("ALL", 0.0) if all_key else 0.0),
                "p": a.get(stat_key + "_PCT", 0.0) + (a.get("ALL_PCT", 0.0) if all_key else 0.0),
                "b": b.get(stat_key, 0.0) + (b.get("ALL", 0.0) if all_key else 0.0)}

    sums = {"main": group(job.main, True), "sub": group(job.sub, True), "atk": group(job.atk_key, False)}
    for key, eff_key in (("dmg", "DMG"), ("boss", "BOSS"), ("crit", "CRIT")):
        sums[key] = a.get(eff_key, 0.0) + b.get(eff_key, 0.0)
    return sums, unknown


def reconstruct(ref_status: dict, ref_sums: dict, target_sums: dict) -> dict[str, float]:
    """재구성 상태창 = 기준일 상태창 + 합계(대상) - 합계(기준 세팅). 스탯·공/마는 A×(1+p)+B로 다룹니다."""
    out = {}
    for key in ("main", "sub", "atk"):
        ref, tgt = ref_sums[key], target_sums[key]
        a_ref = (ref_status[key] - ref["b"]) / (1 + ref["p"] / 100)  # %적용 수치를 역산
        if a_ref <= 0:
            raise CannotCompute(f"기준일 {key} 상태창에서 %적용 수치를 역산하지 못함 ({a_ref:.0f})")
        out[key] = (a_ref + tgt["a"] - ref["a"]) * (1 + tgt["p"] / 100) + tgt["b"]
    for key in ("dmg", "boss", "crit"):
        out[key] = ref_status[key] + target_sums[key] - ref_sums[key]
    return out


# ---------------------------------------------------------------- 모델

class BossPowerModel:
    """날짜별 원본 응답(days[날짜] = {stat, item, ability, hyper_stat, set_effect})과 기준일로 재구성 상태창을 만듭니다.
    세팅은 {'item': 번호, 'ability': 번호, 'hyper_stat': 번호}입니다. 계산할 수 없으면 CannotCompute."""

    def __init__(self, character_class, level, days: dict[str, dict], ref_date: str):
        if not isinstance(level, int) or isinstance(level, bool) or level <= 0:
            raise CannotCompute("캐릭터 레벨을 알 수 없음")
        self.days, self.level, self.ref_date = days, level, ref_date
        self.unknown: list[str] = []   # 모르는 문구 (출처 포함, 중복 제거)
        self.set_notes: list[str] = []  # 바뀐 세트와 그 구간의 옵션 문구
        self.set_warnings: list[str] = []  # 대응표 개수와 응답 개수가 다른 세트
        self._sums_cache: dict = {}
        self._checked_dates: set[str] = set()
        self._require(ref_date)
        self.job = pick_job(character_class, days[ref_date]["stat"])
        self.tiers = collect_set_tiers(d["set_effect"] for d in days.values() if "set_effect" in d)
        self.ref_status = status_from_stat(days[ref_date]["stat"], self.job)
        self.ref_setting = self.applied(ref_date)
        self.ref_sums = self.sums(ref_date, self.ref_setting)

    # -- 입력 확인
    def _require(self, date: str) -> dict:
        day = self.days.get(date)
        missing = [k for k in ("stat", "item", "ability", "hyper_stat", "set_effect")
                   if not isinstance(day, dict) or not isinstance(day.get(k), dict)]
        if missing:
            raise CannotCompute(f"{date} 응답이 없음: {', '.join(missing)}")
        return day

    def _note_unknown(self, source: str, phrases: list[str]) -> None:
        for p in phrases:
            entry = f"{source}: {p}"
            if entry not in self.unknown:
                self.unknown.append(entry)

    def applied(self, date: str) -> dict:
        """그 날 적용 중이던 세팅(프리셋 번호)"""
        day = self._require(date)
        out = {}
        for key in ("item", "ability", "hyper_stat"):
            no = preset_no(key, day[key])
            if no is None:
                raise CannotCompute(f"{date} {key} 응답에 적용 중인 프리셋 번호가 없음")
            out[key] = no
        return out

    # -- 세팅의 구성 요소
    def items(self, date: str, no: int) -> list[dict]:
        resp = self._require(date)["item"]
        if no == self.applied(date)["item"] and resp.get("item_equipment"):
            return resp["item_equipment"]
        items = resp.get(f"item_equipment_preset_{no}")
        if not items:
            raise CannotCompute(f"{date} 장비 프리셋 {no} 정보가 없음")
        return items

    def _lines(self, date: str, key: str, no: int) -> list[str]:
        resp = self._require(date)[key]
        if key == "ability":
            if no == self.applied(date)["ability"] and resp.get("ability_info"):
                info = resp["ability_info"]
            else:
                preset = resp.get(f"ability_preset_{no}")
                if not isinstance(preset, dict):
                    raise CannotCompute(f"{date} 어빌리티 프리셋 {no} 정보가 없음")
                info = preset.get("ability_info") or []
            return [a.get("ability_value") for a in info if isinstance(a, dict)]
        preset = resp.get(f"hyper_stat_preset_{no}")
        if not isinstance(preset, list):
            raise CannotCompute(f"{date} 하이퍼스탯 프리셋 {no} 정보가 없음")
        return [s.get("stat_increase") for s in preset
                if isinstance(s, dict) and to_int(s.get("stat_level")) != 0]

    def set_counts(self, date: str, setting: dict) -> tuple[dict, dict, set]:
        """(그 세팅의 세트 개수, 응답의 적용 중 세팅 개수, 바뀐 세트). 적용 중이 아닌 세팅은 달라진 장비만 대응표로 가감합니다."""
        applied = self.applied(date)
        base = {s["set_name"]: to_int(s.get("total_set_count"))
                for s in self.days[date]["set_effect"].get("set_effect") or []
                if isinstance(s, dict) and s.get("set_name")}
        if setting["item"] == applied["item"]:
            return dict(base), base, set()
        current = item_names(self.items(date, applied["item"]))
        target = item_names(self.items(date, setting["item"]))
        counts, changed = dict(base), set()
        for names, step in ((sorted(current - target), -1), (sorted(target - current), 1)):
            for name in names:
                if name in SET_ITEMS:
                    for s in SET_ITEMS[name]:
                        counts[s] = max(0, counts.get(s, 0) + step)
                        changed.add(s)
                elif name not in NO_SET_ITEMS:
                    raise CannotCompute(f"세트 대응표에 없는 장비라 세트 변화를 알 수 없음: {name} "
                                        f"({date} 장비 프리셋 {applied['item']}와 {setting['item']}가 다름)")
        return counts, base, changed

    def _check_table(self, date: str) -> None:
        """적용 중 세팅의 장비를 대응표로 세어 응답의 세트 개수와 맞는지 확인합니다(맞지 않으면 대응표가 틀렸을 수 있음)."""
        if date in self._checked_dates:
            return
        self._checked_dates.add(date)
        names = item_names(self.items(date, self.applied(date)["item"]))
        api = {s["set_name"]: to_int(s.get("total_set_count"))
               for s in self.days[date]["set_effect"].get("set_effect") or []
               if isinstance(s, dict) and s.get("set_name")}
        for set_name in sorted({s for sets in SET_ITEMS.values() for s in sets}):
            predicted = sum(1 for n in names if set_name in SET_ITEMS.get(n, ()))
            if predicted != api.get(set_name, 0):
                self.set_warnings.append(
                    f"{date} {set_name}: 응답 {api.get(set_name, 0)}개 / 대응표로 센 개수 {predicted}개")

    def _set_effects(self, date: str, setting: dict) -> dict:
        counts, base, changed = self.set_counts(date, setting)
        eff: dict[str, float] = {}
        for name, count in sorted(counts.items()):
            tiers = self.tiers.get(name)
            if not tiers:
                if name in changed and max(count, base.get(name, 0)) >= 2:
                    raise CannotCompute(f"바뀐 세트의 효과 표(set_option_full)를 알 수 없음: {name}")
                continue
            for need, text in sorted(tiers.items()):
                if need <= count:
                    e, u = parse_option(text)
                    _merge(eff, e)
                    self._note_unknown("세트 효과", u)
            if name in changed:
                lo, hi = sorted((base.get(name, 0), count))
                gained = [f"{need}세트 {text}" for need, text in sorted(tiers.items()) if lo < need <= hi]
                self.set_notes.append(f"{date} {name} {base.get(name, 0)}→{count}세트"
                                      f"{', 바뀐 구간: ' + ' / '.join(gained) if gained else ', 효과가 바뀌는 구간 없음'}")
        return eff

    def sums(self, date: str, setting: dict) -> dict:
        """날짜 date의 응답으로 세팅(setting)의 합계를 구합니다."""
        cache_key = (date, tuple(sorted(setting.items())))
        if cache_key in self._sums_cache:
            return self._sums_cache[cache_key]
        self._check_table(date)
        a_eff: dict[str, float] = {}
        for item in self.items(date, setting["item"]):
            e, u = item_effects(item)
            _merge(a_eff, e)
            self._note_unknown(f"장비 {item.get('item_equipment_slot')}", u)
        _merge(a_eff, self._set_effects(date, setting))
        b_eff: dict[str, float] = {}
        for key, source in (("ability", "어빌리티"), ("hyper_stat", "하이퍼스탯")):
            for line in self._lines(date, key, setting[key]):
                e, u = parse_option(line)
                _merge(b_eff, e)
                self._note_unknown(source, u)
        sums, unknown = build_sums(a_eff, b_eff, self.job, self.level)
        self._note_unknown("계산", unknown)
        self._sums_cache[cache_key] = sums
        return sums

    # -- 결과
    def status(self, date: str, setting: dict) -> dict:
        """날짜 date에 세팅(setting)을 적용했을 때의 재구성 상태창"""
        return reconstruct(self.ref_status, self.ref_sums, self.sums(date, setting))

    def weapon(self, date: str, setting: dict) -> float:
        return weapon_factor(self.items(date, setting["item"]))

    def factor(self, date: str, setting: dict) -> float:
        return combat_factor(self.status(date, setting), self.weapon(date, setting))

    def observed_ratio(self, date: str) -> float:
        """그 날 실제 전투력 ÷ f(그 날 실제 상태창). 버프가 없는 날끼리는 비슷해야 해서 버프 판별에 씁니다."""
        applied = self.applied(date)
        status = status_from_stat(self._require(date)["stat"], self.job)
        return stat_power(self.days[date]["stat"]) / combat_factor(status, self.weapon(date, applied))

    def estimate(self, from_date: str, boss_setting: dict) -> dict:
        """from_date의 전투력을 boss_setting 기준으로 환산합니다. 항상 dict를 돌려주며 계산하지 못하면
        value가 None이고 reason에 이유가 있습니다."""
        result = {"from_date": from_date, "boss_setting": dict(boss_setting), "hunt_setting": None,
                  "base_power": None, "value": None, "reason": None, "multiplier": None,
                  "hunt_status": None, "boss_status": None}
        try:
            hunt = self.applied(from_date)
            result["hunt_setting"] = hunt
            result["base_power"] = stat_power(self._require(from_date)["stat"])
            result["hunt_status"] = self.status(from_date, hunt)
            result["boss_status"] = self.status(from_date, boss_setting)
            multiplier = (combat_factor(result["boss_status"], self.weapon(from_date, boss_setting))
                          / combat_factor(result["hunt_status"], self.weapon(from_date, hunt)))
            result["multiplier"] = multiplier
            result["value"] = round(result["base_power"] * multiplier)
        except CannotCompute as err:
            result["reason"] = str(err)
        result["unknown"] = list(self.unknown)
        result["set_notes"] = list(self.set_notes)
        result["set_warnings"] = list(self.set_warnings)
        return result


def estimate_boss_power(character_class, level, days: dict, ref_date: str, from_date: str,
                        boss_setting: dict) -> dict:
    """모델 만들기까지 포함한 한 번 호출용. 직업·기준일 문제도 value=None, reason으로 돌려줍니다."""
    try:
        model = BossPowerModel(character_class, level, days, ref_date)
    except CannotCompute as err:
        return {"from_date": from_date, "boss_setting": dict(boss_setting), "hunt_setting": None,
                "base_power": None, "value": None, "reason": str(err), "multiplier": None,
                "hunt_status": None, "boss_status": None, "unknown": [], "set_notes": [], "set_warnings": []}
    return model.estimate(from_date, boss_setting)


# ---------------------------------------------------------------- 로그용 장비 비교

def _slot_key(item: dict) -> str:
    return str(item.get("item_equipment_slot") or item.get("item_equipment_part") or "?")


def describe_item_diff(before: list[dict], after: list[dict]) -> list[str]:
    """두 장비 목록(같은 슬롯끼리)의 차이를 한 줄씩 돌려줍니다: 이름, 스타포스, item_total_option·잠재능력 변화"""
    a = {_slot_key(it): it for it in before or []}
    b = {_slot_key(it): it for it in after or []}
    lines = []
    for slot in sorted(set(a) | set(b)):
        x, y = a.get(slot), b.get(slot)
        if x is None or y is None:
            lines.append(f"{slot}: {'추가 ' + str(y.get('item_name')) if x is None else '제거 ' + str(x.get('item_name'))}")
            continue
        parts = []
        if x.get("item_name") != y.get("item_name"):
            parts.append(f"이름 {x.get('item_name')} → {y.get('item_name')}")
        if str(x.get("starforce")) != str(y.get("starforce")):
            parts.append(f"스타포스 {x.get('starforce')} → {y.get('starforce')}")
        tx, ty = x.get("item_total_option") or {}, y.get("item_total_option") or {}
        changes = [f"{k} {tx.get(k, 0)}→{ty.get(k, 0)}" for k in sorted(set(tx) | set(ty))
                   if to_int(tx.get(k)) != to_int(ty.get(k))]
        if changes:
            parts.append("item_total_option " + ", ".join(changes))
        for k in (*POTENTIAL_KEYS, "soul_option"):
            if x.get(k) != y.get(k):
                parts.append(f"{k} {x.get(k)} → {y.get(k)}")
        if parts:
            lines.append(f"{slot} {y.get('item_name')}: " + "; ".join(parts))
    return lines
