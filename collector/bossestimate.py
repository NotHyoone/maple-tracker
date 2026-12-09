"""사냥 세팅으로 끝난 날(boss_combat_power가 null)의 보스 전투력을 계산해 boss_power_estimate로 저장합니다.

계산식은 bosspower.BossPowerModel이 맡고, 이 모듈은 "어느 날의 상태창을 기준일로 쓸지"를 정하고 호출 수를 관리합니다.
- 기준일의 상태창에는 소비 버프가 섞이면 안 됩니다. 버프가 있어도 API 전투력은 같고 상태창만 오르므로,
  식 비율(실제 전투력 ÷ f(그날 상태창))이 버프가 없을 때(약 0.61~0.62)보다 확 낮은 날(약 0.43~0.44)을 버프 있는 날로 봅니다.
- data/characters/<이름>/boss_estimate.json 에 조회한 모든 날의 식 비율(날짜와 비율만, 버프 여부와 무관, 최근 30개)을 남깁니다.
  기준 비율은 다른 날의 비율과 5% 안에서 함께 묶이는 값 중 최댓값입니다(혼자 튀는 값은 이상치로 보고 제외하되 저장은 함).
  버프는 비율을 낮추기만 하므로 버프 없는 날이 둘 이상 묶이면 기준이 바로 고쳐집니다.
  기준 비율은 묶인 값들이 (a) 퍼져 있거나(최솟값 < 0.85 × 최댓값: 버프 날이 섞여 최댓값이 버프 없는 날) (b) 서로 다른 날이
  7일 이상인데도 퍼짐이 없을 때(버프를 쓰지 않는 캐릭터)만 확정하고, 확정 전에는 계산을 미루며 표본(비율)만 늘립니다.
- 날짜별 원본 응답은 이번 실행의 메모리에만 두고 data/에는 저장하지 않습니다.
"""
from __future__ import annotations

import math
import re
from datetime import date as Date, timedelta
from http.client import HTTPException

from . import bosspower, characters
from .bosspower import DAY_ENDPOINTS, DAY_KEYS, BossPowerModel, CannotCompute
from .nexon import NexonError, NexonQuotaError
from .util import read_json, write_json

RATIO_FILE = "boss_estimate.json"
BUFF_FACTOR = 0.85        # 기준 비율의 이 배수 이상이면 버프 없는 날
RATIO_KEEP = 30           # 남기는 최근 식 비율 수
SPREAD_FREE_DAYS = 7      # 퍼짐이 없어도 이만큼 다른 날의 비율이 모이면 기준 비율을 확정
NEIGHBOR_DAYS = 3         # 기준일을 찾는 대상일 앞뒤 범위 (기준일 후보는 항상 이 안에서만)
CLUSTER_TOLERANCE = 0.05  # 이 비율 안에서 다른 날과 묶이지 않으면 이상치
MAX_TARGETS = 3           # 실행당 캐릭터별 계산 대상일
MAX_EXTRA_DAYS = 3        # 실행당 캐릭터별 기준일을 찾기 위한 추가 조회 일수
# 응답 모양이 예상과 다를 때 나는 오류 (같은 응답이면 다시 해도 같으므로 계산 불가로 봅니다)
_DATA_ERRORS = (KeyError, TypeError, AttributeError, ValueError, IndexError, ArithmeticError)


class FormatProblem(CannotCompute):
    """응답 형식이 예상과 달라 해석하지 못함 (식이나 문구 때문이 아니라 데이터 모양 문제. 로그에서 구분함)"""


def describe(err: Exception) -> str:
    return f"응답 형식 오류({err})" if isinstance(err, FormatProblem) else f"계산 불가({err})"


# ---------------------------------------------------------------- 기준 비율 파일

def _valid_ratio(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def load_ratios(path) -> list[dict]:
    """boss_estimate.json의 [{date, ratio}, ...]를 날짜순으로 읽습니다. 없거나 깨졌으면 빈 목록(읽기만 함)"""
    try:
        data = read_json(path, None)
    except (OSError, ValueError):
        return []
    rows = data.get("ratios") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    by_date = {}
    for row in rows:
        if (isinstance(row, dict) and isinstance(row.get("date"), str)
                and re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["date"]) and _valid_ratio(row.get("ratio"))):
            by_date[row["date"]] = float(row["ratio"])
    return [{"date": d, "ratio": by_date[d]} for d in sorted(by_date)][-RATIO_KEEP:]


def merge_ratios(saved: list[dict], new: dict[str, float]) -> list[dict]:
    """저장된 비율에 새로 구한 비율을 합쳐 날짜순 최근 RATIO_KEEP개만 남깁니다 (이미 있는 날짜는 저장된 값을 유지)"""
    by_date = {r["date"]: r["ratio"] for r in saved}
    for d, v in new.items():
        by_date.setdefault(d, round(v, 6))
    return [{"date": d, "ratio": by_date[d]} for d in sorted(by_date)][-RATIO_KEEP:]


def is_buff_free(ratio: float, baseline: float) -> bool:
    """식 비율이 기준 비율의 BUFF_FACTOR배 이상이면 버프 없음 (경계값 포함)"""
    return ratio >= BUFF_FACTOR * baseline


def clustered(ratios: dict[str, float]) -> dict[str, float]:
    """각 값 v의 [v×0.95, v×1.05] 안에 자기 말고 다른 날이 있으면 묶인 값입니다. 혼자 튀는 값(이상치)은 빠집니다."""
    items = list(ratios.items())
    return {d: v for i, (d, v) in enumerate(items)
            if any(j != i and v * (1 - CLUSTER_TOLERANCE) <= w <= v * (1 + CLUSTER_TOLERANCE)
                   for j, (_, w) in enumerate(items))}


def baseline_status(ratios: dict[str, float]) -> tuple[float | None, str | None]:
    """알려진 식 비율({날짜: 비율})의 (기준 비율, 확정 이유). 묶인 값이 없으면 (None, None), 확정 전이면 이유가 None.
    기준 비율은 묶인 값 중 최댓값이고 확정 조건도 묶인 값들 기준입니다.
    이유: "spread" 묶인 값이 퍼져 있음, "samples" 묶인 날이 SPREAD_FREE_DAYS일 이상인데 퍼짐이 없음"""
    values = list(clustered(ratios).values())
    if not values:
        return None, None
    top = max(values)
    if min(values) < BUFF_FACTOR * top:
        return top, "spread"
    return top, ("samples" if len(values) >= SPREAD_FREE_DAYS else None)


# ---------------------------------------------------------------- 날짜별 응답 조회

def fetch_day(client, reserve: int, ocid: str, cache: dict, date: str) -> dict:
    """그 날의 원본 응답 8종 중 cache에 없는 것만 조회해 cache[date]에 넣습니다. 예산이 모자라면 하나도 부르지 않고
    characters._OutOfBudget, 한도 초과는 NexonQuotaError, 조회 오류는 그대로 올라갑니다."""
    day = cache.setdefault(date, {})
    missing = [key for key in DAY_KEYS if key not in day]
    if missing and client.remaining() - reserve < len(missing):
        raise characters._OutOfBudget
    for key in missing:
        day[key] = characters._boss_get(client, reserve, DAY_ENDPOINTS[key], ocid=ocid, date=date)
    return day


def job_problem(character_class, stat=None) -> str | None:
    """API 호출 없이 계산할 수 없다고 확정할 수 있는 직업·주스탯이면 이유. 확정 사유는 둘뿐입니다:
    지원하지 않는 직업 이름(UNSUPPORTED_CLASSES)과, 오늘 상태창의 AP 배분으로 정해진 INT·DEX가 아닌 주스탯.
    오늘 상태창을 읽지 못하거나 전투력이 0이거나 AP 배분으로 주스탯을 정할 수 없으면(빈 응답 등) 알 수 없는 것이므로
    None을 돌려주고 날짜별 경로가 판단하게 합니다."""
    name = re.sub(r"\s+", "", str(character_class or ""))
    if name in bosspower.UNSUPPORTED_CLASSES:
        return bosspower.UNSUPPORTED_CLASSES[name]
    if stat is None:
        return None
    try:
        bosspower.stat_power(stat)
        sm = bosspower.stat_map(stat)
        ap = {key: bosspower.to_int(sm.get(f"AP 배분 {key}")) for key in bosspower.STAT_NAMES}
    except (CannotCompute, TypeError, KeyError, AttributeError):
        return None
    ordered = sorted(ap.values(), reverse=True)
    if ordered[0] <= 0 or ordered[0] == ordered[1]:
        return None
    main = max(ap, key=ap.get)
    if main in bosspower._JOBS:
        return None
    return f"주스탯 {main} 직업은 아직 지원하지 않음 (INT·DEX 직업만)"


# ---------------------------------------------------------------- 기준일 선택과 계산

def _iso(day: Date) -> str:
    return day.isoformat()


class Estimator:
    """한 캐릭터의 날짜별 응답(days)으로 버프 판별·기준일 선택·계산을 합니다.
    fetch(date)는 days[date]를 채우는 함수이고, None이면 이미 있는 날만 씁니다(--boss-check).
    saved는 저장된 [{date, ratio}]입니다. 조회 예외는 그대로 올라가며 계산 쪽 문제는 결과(dict)의 state로 돌려줍니다.
    응답은 필요할 때만(대상일·기준일이 정해진 뒤) 조회하므로, 비율을 이미 아는 날은 호출 없이 판단합니다."""

    def __init__(self, character_class, days: dict, level_of, fetch=None, today: str | None = None,
                 saved: list[dict] | None = None, max_extra: int = MAX_EXTRA_DAYS):
        self.character_class, self.days, self.level_of = character_class, days, level_of
        self._fetch, self.today = fetch, today
        self.known: dict[str, float] = {r["date"]: r["ratio"] for r in saved or []}  # 날짜 -> 식 비율
        self.unusable: set[str] = set()   # 응답은 받았지만 식 비율을 구하지 못한 날 (이번 실행 한정)
        self.extra_left = max_extra

    # -- 응답
    def complete(self, date: str) -> bool:
        day = self.days.get(date)
        return isinstance(day, dict) and all(key in day for key in DAY_KEYS)

    def fetch(self, date: str, extra: bool = False) -> None:
        if self._fetch is None or self.complete(date):
            return
        if extra:
            self.extra_left -= 1
        self._fetch(date)

    # -- 식 비율과 기준 비율
    def ratio(self, date: str) -> float:
        """그 날의 식 비율 (이미 알면 응답 없이 그 값). 응답이 없거나 구하지 못하면 CannotCompute"""
        if date in self.known:
            return self.known[date]
        if not self.complete(date):  # 아직 받지 못한 날은 나중에 받을 수 있으므로 실패로 기억하지 않음
            raise CannotCompute(f"{date} 응답이 모두 있지 않음")
        try:
            value = BossPowerModel(self.character_class, self.level_of(date), self.days, date).observed_ratio(date)
            if not _valid_ratio(value):
                raise CannotCompute(f"{date} 식 비율이 올바르지 않음 ({value})")
        except CannotCompute:
            self.unusable.add(date)
            raise
        except _DATA_ERRORS as err:
            self.unusable.add(date)
            raise FormatProblem(f"{date} {type(err).__name__}: {err}") from None
        self.known[date] = float(value)
        return float(value)

    def learn(self, date: str) -> float | None:
        """응답이 있는 날의 식 비율을 알아 둡니다. 구하지 못하면 None"""
        try:
            return self.ratio(date)
        except CannotCompute:
            return None

    @property
    def baseline(self) -> float | None:
        return baseline_status(self.known)[0]

    @property
    def confirmed(self) -> str | None:
        """기준 비율을 확정한 이유 ("spread"/"samples"), 아직이면 None"""
        return baseline_status(self.known)[1]

    def outliers(self) -> list[str]:
        """다른 날과 묶이지 않아 기준 비율에서 제외된 날짜 (비율은 저장됨)"""
        kept = clustered(self.known)
        return sorted(d for d in self.known if d not in kept)

    def buff_free(self, date: str) -> bool:
        """그 날이 버프 없는 날인지 (기준 비율이 확정되고 식 비율을 알 때만 True).
        기준 비율보다 높은 값은 묶이지 않은 이상치라 기준일로 믿지 않습니다."""
        if not self.confirmed or date not in self.known:
            return False
        return is_buff_free(self.known[date], self.baseline) and self.known[date] <= self.baseline

    # -- 기준일
    def _fetch_neighbor(self, date: str) -> bool:
        """이웃 날(추가 조회)의 응답을 받습니다. 한도 초과·예산 부족은 그대로 올리고, 그 밖의 조회 오류(NexonError)는
        그 날만 이번 실행에서 쓸 수 없는 날로 보고 False를 돌려줍니다(대상일 자신의 조회 오류와 달리 멈추지 않음)."""
        try:
            self.fetch(date, extra=True)
        except NexonQuotaError:
            raise
        except NexonError:
            self.unusable.add(date)
            return False
        return True

    def _next_reference(self, target: str, tried: set, exclude) -> tuple[str | None, bool]:
        """버프 없는 가장 가까운 기준일을 (응답이 없으면 조회해서) 돌려줍니다. 후보는 항상 대상일 앞뒤 NEIGHBOR_DAYS일 안입니다.
        1) 응답이 있거나 비율을 아는 날 중 버프 없는 날을 가까운 순(같으면 이른 날짜)으로,
        2) 없으면 비율을 모르는 앞뒤 날(-1일, +1일, -2일, ...)을 하나씩 조회해 비율을 배우며 찾습니다 (오늘·미래 제외).
        추가 조회는 extra_left일까지입니다. 반환은 (기준일 또는 None, 없다고 확정할 수 있는지):
        앞뒤 NEIGHBOR_DAYS일이 모두 지난 날이고 비율을 알며(조회에 실패한 이웃이 있으면 확정하지 않고 미룸)
        시도하지 않은 버프 없는 날이 없을 때만 True입니다. 이번 실행에서 계산에 실패한 기준일(tried)은 후보에서 빠집니다."""
        t = Date.fromisoformat(target)

        def dist(d):
            return abs((Date.fromisoformat(d) - t).days)

        def allowed(d):
            return d != target and d not in tried and d not in exclude and dist(d) <= NEIGHBOR_DAYS

        past = lambda d: self.today is None or d < self.today
        pending = False
        for x in [x for x in self.days if self.complete(x)]:
            self.learn(x)  # 응답이 있는 날은 비율을 알아 둠
        near = {x for x in self.known if past(x)} | {x for x in self.days if self.complete(x)}
        for d in sorted((d for d in near if allowed(d)), key=lambda d: (dist(d), d)):
            if not self.buff_free(d):
                continue
            if self.complete(d):
                return d, False
            if self._fetch is None or self.extra_left <= 0 or not self._fetch_neighbor(d):
                pending = True  # 조회하지 못한 버프 없는 날이 있으니 없다고 확정하지 않음
                continue
            return d, False
        for step in range(1, NEIGHBOR_DAYS + 1):
            for sign in (-1, 1):
                d = _iso(t + timedelta(days=sign * step))
                if not allowed(d):
                    continue
                if not past(d):
                    pending = True
                    continue
                if d in self.known or d in self.unusable:
                    continue
                if not self.complete(d):
                    if self._fetch is None or self.extra_left <= 0:
                        pending = True
                        continue
                    if not self._fetch_neighbor(d):
                        pending = True  # 일시 오류일 수 있으니 이 날을 모른 채로 두고 없다고 확정하지 않음
                        continue
                self.learn(d)
                if self.buff_free(d):
                    return d, False
        return None, not pending

    # -- 계산
    @staticmethod
    def boss_setting(wanted: dict, applied: dict) -> dict:
        """config 목록의 첫 번호를 쓰고, 없는 항목은 그 날 적용 중인 번호를 씁니다 (link는 항상 적용 중인 번호)"""
        def pick(key):
            return wanted[key][0] if wanted.get(key) else applied[key]
        return {"item": pick("item"), "ability": pick("ability"), "hyper_stat": pick("hyper_stat"),
                "link": applied["link"], "union": pick("union")}

    def _estimate(self, target: str, ref: str, wanted, setting) -> dict:
        """ref를 기준일로 target을 계산합니다. 못 하면 CannotCompute(FormatProblem 포함)"""
        try:
            model = BossPowerModel(self.character_class, self.level_of(ref), self.days, ref)
            boss = setting if setting is not None else self.boss_setting(wanted or {}, model.applied(target))
            estimate = model.estimate(target, boss)
        except CannotCompute:
            raise
        except _DATA_ERRORS as err:
            raise FormatProblem(f"{type(err).__name__}: {err}") from None
        if estimate["value"] is None:
            raise CannotCompute(estimate["reason"])
        return estimate

    def compute(self, target: str, wanted: dict | None = None, setting: dict | None = None,
                exclude=frozenset()) -> dict:
        """target 날의 보스 전투력을 계산합니다. setting이 없으면 wanted와 그 날 적용 중 번호로 만듭니다.
        exclude는 기준일로 쓰지 않을 날입니다. 돌려주는 dict의 state는
        "value"(value·ref·estimate), "cannot"(다시 해도 안 됨, reason), "defer"(나중에 다시, reason)입니다.
        기준일 쪽 문제로 계산하지 못하면 다음 기준일 후보를 시도하고, 대상일 자신 때문일 때만 cannot입니다."""
        def outcome(state, reason=None, value=None, ref=None, estimate=None):
            return {"state": state, "reason": reason, "value": value, "ref": ref, "estimate": estimate}

        try:
            if target not in self.known and not self.complete(target):
                self.fetch(target)
            own = self.ratio(target)
        except CannotCompute as err:
            return outcome("cannot", describe(err))
        if not self.confirmed:
            return outcome("defer", "버프를 가를 기준 비율이 아직 확정되지 않음")
        tried: set[str] = set()
        buff_free_self = self.buff_free(target)
        while True:
            if buff_free_self:
                ref = target
            else:
                ref, none_exists = self._next_reference(target, tried, exclude)
                if ref is None:
                    if none_exists:
                        if tried:
                            return outcome("cannot", f"기준일 없음 (앞뒤 {NEIGHBOR_DAYS}일의 버프 없는 날이 모두 기준일로 계산할 수 없었음)")
                        return outcome("cannot", f"기준일 없음 (앞뒤 {NEIGHBOR_DAYS}일에 버프 없는 날이 없음)")
                    return outcome("defer", "버프 없는 기준일을 찾지 못했거나 아직 조회할 수 없음")
            try:
                self.fetch(target)
                estimate = self._estimate(target, ref, wanted, setting)
                return outcome("value", value=int(estimate["value"]), ref=ref, estimate=estimate)
            except CannotCompute as err:
                if ref == target:
                    return outcome("cannot", describe(err), ref=ref)
                try:  # 기준일을 대상일 자신으로 바꿔도 안 되면 대상일 쪽 문제, 되면 그 기준일의 문제
                    self._estimate(target, target, wanted, setting)
                except CannotCompute as own_err:
                    return outcome("cannot", describe(own_err), ref=ref)
                tried.add(ref)


# ---------------------------------------------------------------- 수집 연결

def _measured(row) -> int | None:
    value = row.get("boss_combat_power") if isinstance(row, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _estimate_character(client, e: dict, today: Date, window: list[str], reserve: int) -> bool:
    """한 캐릭터를 처리합니다. 한도 초과·예산 부족으로 전체를 멈춰야 하면 True"""
    ocid, name = e["ocid"], e["name"]

    def say(msg: str) -> None:
        print(f"[characters] {name} {msg}".replace(ocid, "***") if ocid else f"[characters] {name} {msg}")

    by_date = {h.get("date"): h for h in e["history"]}
    pending = [d for d in window if d in by_date and "boss_combat_power" in by_date[d]
               and by_date[d]["boss_combat_power"] is None and "boss_power_estimate" not in by_date[d]]
    if not pending:
        return False
    results: dict[str, int | None] = {}
    stop_all = False
    ratio_path = e["path"].parent / RATIO_FILE
    saved = load_ratios(ratio_path)
    estimator = None
    problem = job_problem(e.get("class"), e.get("stat"))
    if problem:  # 직업·주스탯 문제는 호출 없이 모든 대상일을 계산 불가로 확정
        results = {d: None for d in pending}
        say(f"{len(pending)}일은 계산할 수 없어 null 저장: 계산 불가({problem})")
    else:
        cache = e.setdefault("day_cache", {})

        def level_of(date):
            level = by_date.get(date, {}).get("level")
            ok = isinstance(level, int) and not isinstance(level, bool) and level > 0
            return level if ok else e.get("level")

        estimator = Estimator(e.get("class"), cache, level_of,
                              fetch=lambda date: fetch_day(client, reserve, ocid, cache, date),
                              today=today.isoformat(), saved=saved)
        try:
            if estimator.confirmed:
                targets = pending[:MAX_TARGETS]
            else:
                # 기준 비율 확정 전에는 비율을 모르는 날을 조회해 표본을 늘립니다 (같은 날을 다시 조회하지 않음)
                targets = [d for d in pending if d not in estimator.known][:MAX_TARGETS]
                for date in targets:
                    estimator.fetch(date)
                    estimator.learn(date)
                if estimator.confirmed:
                    say(f"기준 비율 {estimator.baseline:.4f} 확정 (표본 {len(estimator.known)}일, "
                        f"{'비율이 퍼져 있음' if estimator.confirmed == 'spread' else '퍼짐 없이 7일 이상'})")
                else:
                    say(f"기준 비율을 아직 확정하지 못해(표본 {len(estimator.known)}일) 계산을 미룸"
                        + ("" if targets else ", 새로 조회할 날도 없음"))
            if estimator.outliers():
                say(f"이상치로 보고 기준 비율에서 제외: {', '.join(estimator.outliers())} (비율은 저장함)")
            for date in targets:
                out = estimator.compute(date, wanted=e["wanted"])
                if out["state"] == "value":
                    results[date] = out["value"]
                    say(f"{date} 보스 전투력 계산 {out['value']:,} (기준일 {out['ref']}"
                        f"{', 그 날 자신' if out['ref'] == date else ''})")
                elif out["state"] == "cannot":
                    results[date] = None
                    say(f"{date} 계산할 수 없어 null 저장: {out['reason']}")
                else:
                    say(f"{date} 계산을 미룸: {out['reason']}")
        except characters._OutOfBudget:
            say("하루 예산 부족으로 보스 전투력 계산 중단")
            stop_all = True
        except NexonQuotaError:
            say("호출 한도 초과로 보스 전투력 계산 중단")
            stop_all = True
        except (NexonError, OSError, HTTPException, ValueError) as err:
            say(f"조회 실패, 보스 전투력 계산 중단: {str(err).replace(ocid, '***')}")

    for date, value in results.items():
        by_date[date]["boss_power_estimate"] = value
    if results:
        write_json(e["path"], e["history"])
        say(f"보스 전투력 계산 {sum(v is not None for v in results.values())}일, 계산 불가 "
            f"{sum(v is None for v in results.values())}일 저장")
        _log_continuity(say, by_date, results)
    if estimator is not None:  # 조회한 날의 식 비율은 버프 여부와 무관하게 남김 (중단돼도 배운 비율은 저장)
        merged = merge_ratios(saved, estimator.known)
        if merged != saved:
            write_json(ratio_path, {"ratios": merged})
    return stop_all


def _log_continuity(say, by_date: dict, results: dict) -> None:
    """이번에 계산한 값과 바로 앞뒤 날짜의 측정값을 비교해 로그로 남깁니다 (저장은 하지 않음)"""
    for date, value in sorted(results.items()):
        if value is None:
            continue
        for step in (-1, 1):
            near = (Date.fromisoformat(date) + timedelta(days=step)).isoformat()
            measured = _measured(by_date.get(near))
            if measured:
                say(f"지속 확인: 계산 {date} {value:,} / 측정 {near} {measured:,} ({(value - measured) / measured * 100:+.2f}%)")


def estimate_boss_history(client, entries: list[dict], today, reserve: int) -> None:
    """어제부터 HISTORY_FILL_DAYS일 안에서 boss_combat_power가 null이고 boss_power_estimate 키가 없는 날을 최신부터
    캐릭터별 최대 MAX_TARGETS일 계산해 그 날짜에 boss_power_estimate로 저장합니다(오늘은 제외, 측정값이 있는 날은 건드리지 않음).
    계산하면 정수, 다시 해도 안 되는 경우(직업·주스탯, 대상일 자신의 모르는 문구·응답 형식, 앞뒤 3일에 버프 없는 날이 없음)는
    null이고, 조회 오류·예산 부족·기준 비율 미확정·아직 조회할 수 없는 기준일은 저장하지 않습니다.
    예산 부족·한도 초과면 전체, 조회 오류면 그 캐릭터만 멈추며 이미 계산한 값은 저장합니다. 파일 쓰기 오류는 그대로 올라갑니다."""
    window = [(today - timedelta(days=i)).isoformat() for i in range(1, characters.HISTORY_FILL_DAYS + 1)]
    for e in entries:
        if _estimate_character(client, e, today, window, reserve):
            return
