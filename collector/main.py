"""실행: python -m collector.main  (환경변수 NEXON_API_KEY 필요)

  --site-only   : API 호출 없이 data/ 의 기존 데이터로 페이지만 다시 생성
  --full        : 하루 1회 캐시를 무시하고 캐릭터·계정 정보를 모두 조회
  --notify-test : 디스코드 웹훅 연결 확인용 테스트 메시지 전송 (--site-only 와 함께 사용)
  --boss-check  : 보스 세팅 전투력 추정식을 실제 측정값과 비교해 검증하고 종료 (data/ 를 쓰지 않음, 33회 호출)
                  고정 기준일과 자동 기준일(bossestimate) 두 경로를 모두 비교
"""
from __future__ import annotations

import json
import sys
import tomllib
from http.client import HTTPException

from . import bossestimate, bosspower, characters, events, fetch_potential, growth, history, notify, site
from .nexon import Client, NexonError, NexonQuotaError
from .util import DATA, ROOT, read_json, safe_name, write_json


def load_config() -> dict:
    with open(ROOT / "config.toml", "rb") as f:
        return tomllib.load(f)


def load_saved() -> tuple[list, list, list, list, dict]:
    ev = read_json(DATA / "events" / "current.json", {}).get("events", [])
    upd = read_json(DATA / "events" / "updates.json", [])
    roster = read_json(DATA / "characters" / "roster.json", {}).get("characters", [])
    chars = []
    for d in sorted((DATA / "characters").glob("*/latest.json")):
        c = read_json(d)
        c["history"] = read_json(d.parent / "history.json", [])
        chars.append(c)
    account = read_json(DATA / "characters" / "account.json", {})
    return ev, upd, chars, roster, account


# --boss-check: 검증할 캐릭터와 날짜 (코드 상수). 기준일은 소비 버프가 없던 날이면 되고 세팅은 무관합니다
# (2026-12-03의 날짜 조회는 사냥 세팅이지만 버프가 없어 기준일로 씁니다).
BOSS_CHECK_CHARACTER = "loss기억"
BOSS_CHECK_REF = "2026-12-03"
# (이름, 사냥 세팅이던 날, 실제로 보스 세팅 전투력을 잰 날). 보스 날짜의 날짜 조회가 사냥 세팅이면
# 그 날의 실제 보스 전투력은 history.json의 boss_combat_power(수집 기록)에서 읽습니다.
BOSS_CHECK_PAIRS = (("A", "2026-12-02", "2026-12-03"), ("B", "2026-11-30", "2026-12-01"))
BOSS_CHECK_TOLERANCE = 3.0  # 계산값과 실제값의 허용 오차 (%)
BOSS_CHECK_ENDPOINTS = bosspower.DAY_ENDPOINTS  # 날짜별 원본 응답 8종의 경로 (자동 계산과 같은 표)
# 보스 세팅의 링크 스킬·유니온 프리셋 번호. config.toml·characters.BOSS_KEYS(일반 수집의 호출 수와 동작)는 건드리지 않고
# 검증용으로만 코드에 둡니다 (실제 응답에서 보스는 1번, 사냥은 2번).
BOSS_CHECK_LINK_UNION = {"link": 1, "union": 1}
STATUS_LABELS = (("main", "주스탯"), ("sub", "부스탯"), ("atk", "공/마"), ("dmg", "데미지"),
                 ("boss", "보공"), ("crit", "크뎀"))


def _status_compare(say, title: str, recon: dict, actual: dict, job) -> None:
    say(f"  {title}")
    names = {"main": f"주스탯({job.main})", "sub": f"부스탯({job.sub})", "atk": job.atk, "dmg": "데미지",
             "boss": "보공", "crit": "크뎀"}
    for key, _ in STATUS_LABELS:
        r, a = recon[key], actual[key]
        diff = f"{(r - a) / a * 100:+.2f}%" if a else "-"
        say(f"    {names[key]}: 재구성 {r:,.2f} / 실제 {a:,.2f} (재구성-실제 {r - a:+,.2f}, {diff})")


def _sums_text(job, sums: dict) -> str:
    """합계(sums) 한 덩어리를 한 줄로: 주스탯·부스탯·공/마는 a(%적용) p(스탯%) b(%미적용), 나머지는 더하기 값. 0은 생략"""
    names = {"main": f"주스탯({job.main})", "sub": f"부스탯({job.sub})", "atk": job.atk, "dmg": "데미지",
             "boss": "보공", "crit": "크뎀"}
    parts = []
    for key in ("main", "sub", "atk"):
        shown = [f"{k}={sums[key][k]:g}" for k in ("a", "p", "b") if sums[key][k]]
        if shown:
            parts.append(f"{names[key]} " + " ".join(shown))
    for key in ("dmg", "boss", "crit"):
        if sums[key]:
            parts.append(f"{names[key]} {sums[key]:g}")
    return ", ".join(parts) or "없음"


def _say_sums(say, model, title: str, date: str, setting: dict) -> None:
    """세팅의 출처별 합계(장비/세트 효과/링크/어빌리티/하이퍼스탯/유니온/심볼)와 총합을 출력합니다. 숫자만 출력합니다."""
    try:
        sums = model.sums(date, setting)
    except bosspower.CannotCompute as err:
        say(f"  {title}: 합계를 구하지 못함 ({err})")
        return
    say(f"  {title} 출처별 합계 {setting} (a=%적용 수치, p=스탯%, b=%미적용 수치, 0은 생략)")
    for source, part in sums["by_source"].items():
        say(f"    {source}: {_sums_text(model.job, part)}")
    say(f"    합계: {_sums_text(model.job, sums)}")


def _link_text(no) -> str:
    """링크 프리셋 번호 표시. 0은 적용 중인 링크 스킬이 어느 프리셋과도 같지 않다는 뜻"""
    return "프리셋과 다름" if no == 0 else str(no)


def _boss_history_power(name: str, date: str) -> int | None:
    """data/characters/<이름>/history.json 에서 그 날짜의 boss_combat_power를 읽기만 합니다.
    파일이 없거나 형식이 이상하거나 양의 정수가 아니면 None"""
    try:
        history = read_json(DATA / "characters" / safe_name(name) / "history.json", None)
    except (OSError, ValueError):
        return None
    if not isinstance(history, list):
        return None
    for entry in history:
        if isinstance(entry, dict) and entry.get("date") == date:
            value = entry.get("boss_combat_power")
            return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None
    return None


def _is_boss_response(day, preset_lists: dict) -> bool:
    """그 날 응답이 보스 세팅인지: 적용 중인 hyper_stat·ability·item 번호가 모두 config 보스 프리셋 목록 안이고,
    링크 스킬(적용 중 목록과 같은 프리셋)과 유니온(use_preset_no)도 BOSS_CHECK_LINK_UNION과 같을 때만 True.
    응답이 없거나 깨졌으면 예외 없이 False"""
    if not isinstance(day, dict):
        return False
    if not all(characters.preset_no(k, day.get(k)) in preset_lists[k] for k in characters.BOSS_KEYS):
        return False
    link, union = day.get("link_skill"), day.get("union_raider")
    if not (isinstance(link, dict) and isinstance(link.get("character_link_skill"), list)
            and isinstance(union, dict)):
        return False
    return (bosspower.link_applied_no(link) == BOSS_CHECK_LINK_UNION["link"]
            and characters.to_int(union.get("use_preset_no"), None) == BOSS_CHECK_LINK_UNION["union"])


def actual_boss_power(days: dict, boss_date: str, preset_lists: dict) -> tuple[int | None, str | None]:
    """보스 날짜의 실제 보스 세팅 전투력과 출처. 날짜 조회 응답이 보스 세팅(장비·어빌리티·하이퍼스탯·링크·유니온)이면 그 응답의 전투력,
    아니면 수집 기록(history.json). 사냥 세팅 응답의 전투력은 쓰지 않으며 둘 다 없으면 (None, None)"""
    day = days.get(boss_date) or {}
    if _is_boss_response(day, preset_lists):
        try:
            return bosspower.stat_power(day["stat"]), "날짜 조회"
        except (bosspower.CannotCompute, KeyError):
            pass
    recorded = _boss_history_power(BOSS_CHECK_CHARACTER, boss_date)
    return (recorded, "수집 기록") if recorded else (None, None)


def _auto_reference_check(say, auto, hunt_date: str, boss_date: str, boss: dict, actual: int | None) -> bool:
    """자동 기준일 선택(bossestimate) 결과를 출력하고 실제값과의 오차가 허용 안인지 돌려줍니다.
    이미 받은 응답만 쓰며 추가 조회·저장은 하지 않습니다. 실제 보스 날짜(boss_date)는 검증의 정답이 나온 날이라
    기준일 후보에서 뺍니다."""
    out = auto.compute(hunt_date, setting=boss, exclude={boss_date})
    if out["state"] != "value":
        say(f"  자동 기준일: 계산하지 못함 ({'다시 시도할 수 있음' if out['state'] == 'defer' else '계산 불가'}: {out['reason']})")
        return False
    ref = out["ref"]
    kind = "그 날 자신" if ref == hunt_date else "가장 가까운 버프 없는 날"
    if actual is None:
        say(f"  자동 기준일 {ref}({kind}): 계산값 {out['value']:,} (실제 보스 전투력을 몰라 비교하지 못함)")
        return False
    error = (out["value"] - actual) / actual * 100
    ok = abs(error) <= BOSS_CHECK_TOLERANCE
    say(f"  자동 기준일 {ref}({kind}): 계산값 {out['value']:,} / 실제값 {actual:,} / 오차 {error:+.2f}% "
        f"({'통과' if ok else f'허용 {BOSS_CHECK_TOLERANCE}% 초과'})")
    return ok


def boss_check(cfg: dict, out=print) -> int:
    """보스 세팅 전투력 추정(bosspower)을 실제 측정값과 비교합니다. data/ 를 쓰지 않으며(사용량 저장 포함)
    A·B 모두 오차가 BOSS_CHECK_TOLERANCE% 이내면 0, 아니면 1을 돌려줍니다. 로그는 공개될 수 있어 ocid는 가립니다."""
    secret = {"ocid": ""}

    def say(msg: str = "") -> None:
        text = str(msg)
        if secret["ocid"]:
            text = text.replace(secret["ocid"], "***")
        out(f"[boss-check] {text}")

    boss_cfg = characters.parse_boss_presets((cfg.get("characters") or {}).get("boss_presets"))
    preset_lists = boss_cfg.get(BOSS_CHECK_CHARACTER) or {}
    if not all(preset_lists.get(k) for k in characters.BOSS_KEYS):
        say(f"config.toml [characters.boss_presets.\"{BOSS_CHECK_CHARACTER}\"] 에 "
            f"{'·'.join(characters.BOSS_KEYS)} 프리셋 번호가 모두 있어야 합니다. 중단")
        return 1
    boss = {k: preset_lists[k][0] for k in characters.BOSS_KEYS}  # 목록의 첫 번호를 사용
    boss.update(BOSS_CHECK_LINK_UNION)
    say(f"보스 프리셋: 장비 {boss['item']} · 어빌리티 {boss['ability']} · 하이퍼스탯 {boss['hyper_stat']} · "
        f"링크 {_link_text(boss['link'])} · 유니온 {boss['union']}")

    daily_budget = (cfg.get("api") or {}).get("daily_budget")
    client = Client(daily_budget=daily_budget)
    try:
        try:
            roster = characters.fetch_roster(client)
        except (NexonError, OSError, HTTPException, ValueError) as err:
            say(f"캐릭터 목록 조회 실패, 중단: {err}")
            return 1
        me = next((c for c in roster if c["character_name"] == BOSS_CHECK_CHARACTER), None)
        if me is None:
            say(f"계정 목록에 {BOSS_CHECK_CHARACTER} 캐릭터가 없음, 중단")
            return 1
        secret["ocid"] = me["ocid"]

        dates = list(dict.fromkeys([BOSS_CHECK_REF, *(d for _, h, b in BOSS_CHECK_PAIRS for d in (h, b))]))
        days: dict[str, dict] = {d: {} for d in dates}
        failures: list[str] = []
        stop_reason = None
        for date in dates:
            for key, path in BOSS_CHECK_ENDPOINTS.items():
                if stop_reason:
                    failures.append(f"{date} {key}: {stop_reason}")
                    continue
                if client.remaining() < 1:
                    stop_reason = "하루 호출 예산을 모두 써서 조회하지 않음"
                    failures.append(f"{date} {key}: {stop_reason}")
                    continue
                try:
                    days[date][key] = client.get(path, ocid=me["ocid"], date=date)
                except NexonQuotaError as err:
                    stop_reason = "호출 한도 초과로 조회하지 않음"
                    failures.append(f"{date} {key}: {err}")
                except (NexonError, OSError, HTTPException, ValueError) as err:
                    failures.append(f"{date} {key}: {err}")
        say(f"조회 {client.calls}회, 실패 {len(failures)}건 (사용량은 data/api_usage.json 에 기록하지 않음)")
        for f in failures:
            say(f"  조회 실패 {f}")

        level = me.get("character_level")
        try:
            model = bosspower.BossPowerModel(me.get("character_class"), level, days, BOSS_CHECK_REF)
            model_error = None
            say(f"직업 {me.get('character_class')} Lv.{level}: 주스탯 {model.job.main} / 부스탯 {model.job.sub} / "
                f"{model.job.atk} 기준")
        except bosspower.CannotCompute as err:
            model, model_error = None, str(err)
            say(f"재구성 모델을 만들지 못함: {model_error}")

        say("날짜별 적용 프리셋과 전투력 (식 비율 = 실제 전투력 / f(그날 상태창), 버프 없는 날끼리는 비슷해야 하지만 "
            "상태창에는 링크가 들어 있어 링크가 다른 날끼리는 같지 않을 수 있음, "
            "재구성 식 비율 = 실제 전투력 / f(적용 중 세팅의 재구성 상태창에서 링크 스킬 제외, 전투력은 링크를 반영하지 않음))")
        for date in dates:
            parts = []
            try:
                if model is None:
                    raise bosspower.CannotCompute(model_error or "")
                applied = model.applied(date)
                parts.append(f"적용 중 장비 {applied['item']} · 어빌리티 {applied['ability']} · "
                             f"하이퍼스탯 {applied['hyper_stat']} · 링크 {_link_text(applied['link'])} · "
                             f"유니온 {applied['union']}")
                parts.append(f"전투력 {bosspower.stat_power(days[date]['stat']):,}")
                parts.append(f"식 비율 {model.observed_ratio(date):.4f}")
                try:  # 재구성 상태창 기준 비율: 재구성이 맞다면 버프 없는 날끼리 같아야 하고, 어긋남이 곧 재구성 오차
                    parts.append(f"재구성 식 비율 {model.reconstructed_ratio(date):.4f}")
                except bosspower.CannotCompute as err:
                    parts.append(f"재구성 식 비율 계산 불가 ({err})")
            except bosspower.CannotCompute as err:
                parts.append(f"확인 불가 ({err})")
            say(f"  {date}: " + ", ".join(parts))

        if model is not None:
            _say_sums(say, model, f"기준일({BOSS_CHECK_REF}) 적용 세팅", BOSS_CHECK_REF, model.ref_setting)
        # 자동 기준일: 받은 날짜 응답의 식 비율로 버프 없는 날을 가려 기준일을 고름 (data/ 의 기준 비율 파일은 읽기만 함)
        saved_ratios = bossestimate.load_ratios(
            DATA / "characters" / safe_name(BOSS_CHECK_CHARACTER) / bossestimate.RATIO_FILE)
        auto = bossestimate.Estimator(me.get("character_class"), days, lambda date: level, saved=saved_ratios)
        for date in dates:
            auto.learn(date)
        if auto.confirmed:
            say(f"자동 기준일: 기준 비율 {auto.baseline:.4f} (저장된 비율 {len(saved_ratios)}개와 받은 날의 최댓값, "
                f"{'비율이 퍼져 있어 확정' if auto.confirmed == 'spread' else '퍼짐 없이 7일 이상이라 확정'}), "
                f"버프 없는 날 {', '.join(d for d in dates if auto.buff_free(d)) or '없음'} "
                "(각 쌍의 실제 보스 날짜는 기준일 후보에서 뺌, 추가 조회 없음)")
        else:
            say(f"자동 기준일: 기준 비율을 확정하지 못함 (비율을 아는 날 {len(auto.known)}일 중 5% 안에 묶인 날 {len(bossestimate.clustered(auto.known))}일, 퍼짐이 없고 {bossestimate.SPREAD_FREE_DAYS}일 미만)")
        passed = []
        for label, hunt_date, boss_date in BOSS_CHECK_PAIRS:
            say(f"--- {label}: 사냥 {hunt_date} → 실제 보스 {boss_date}")
            if model is None:
                say(f"  계산하지 못함: {model_error}")
                passed.append(False)
                continue
            est = model.estimate(hunt_date, boss)
            actual, source = actual_boss_power(days, boss_date, preset_lists)
            fixed_ok = False
            if est["value"] is None:
                say(f"  계산하지 못함: {est['reason']}")
            else:
                say(f"  그날 전투력 {est['base_power']:,} × 배수 {est['multiplier']:.4f} (링크 스킬 제외한 상태창 기준) "
                    f"(사냥 세팅 {est['hunt_setting']}, 보스 세팅 {est['boss_setting']})")
            if est["value"] is None or actual is None:
                if actual is None:
                    say(f"  실제 보스 전투력({boss_date})을 알 수 없음 (보스 세팅(장비·어빌리티·하이퍼스탯·링크·유니온) 날짜 조회도, 수집 기록의 boss_combat_power도 없음)")
            else:
                error = (est["value"] - actual) / actual * 100
                fixed_ok = abs(error) <= BOSS_CHECK_TOLERANCE
                say(f"  고정 기준일({BOSS_CHECK_REF}) 계산값 {est['value']:,} / 실제값 {actual:,} (출처: {source}) / "
                    f"오차 {error:+.2f}% ({'통과' if fixed_ok else f'허용 {BOSS_CHECK_TOLERANCE}% 초과'})")
            auto_ok = _auto_reference_check(say, auto, hunt_date, boss_date, boss, actual)
            passed.append(fixed_ok and auto_ok)
            # 오차 원인을 찾기 위한 상세: 두 세팅의 출처별 합계, 재구성 상태창과 실제 상태창
            if est["hunt_setting"]:
                _say_sums(say, model, f"사냥 세팅({hunt_date})", hunt_date, est["hunt_setting"])
                _say_sums(say, model, f"보스 세팅({hunt_date})", hunt_date, boss)
            try:
                if est["hunt_status"]:
                    _status_compare(say, f"사냥 재구성({hunt_date}) vs 그날 실제 상태창(버프가 섞였을 수 있음)",
                                    est["hunt_status"], bosspower.status_from_stat(
                                        days[hunt_date]["stat"], model.job), model.job)
                if est["boss_status"]:
                    if _is_boss_response(days.get(boss_date), preset_lists):
                        _status_compare(say, f"보스 재구성({hunt_date}) vs 실제 보스 상태창({boss_date})",
                                        est["boss_status"], bosspower.status_from_stat(
                                            days[boss_date]["stat"], model.job), model.job)
                    else:
                        say(f"  보스 재구성 vs 실제 보스 상태창 비교 생략: {boss_date} 날짜 조회가 보스 세팅"
                            "(장비·어빌리티·하이퍼스탯·링크·유니온)이 아니어서 그 상태창은 보스 상태창이 아님")
            except (bosspower.CannotCompute, KeyError) as err:
                say(f"  상태창 비교 불가: {err}")
            try:
                diff = bosspower.describe_item_diff(model.items(hunt_date, boss["item"]),
                                                    model.items(boss_date, boss["item"]))
                say(f"  보스 프리셋 장비({boss['item']}번) 차이 {hunt_date} → {boss_date}: "
                    f"{'없음' if not diff else f'{len(diff)}건'}")
                for line in diff:
                    say(f"    {line}")
            except bosspower.CannotCompute as err:
                say(f"  장비 차이 비교 불가: {err}")

        if model is not None:
            say("--- 모르는 문구 (전투력과 무관한 문구는 무시 목록에 있음, 이 목록은 해석하지 못한 것이며 "
                "계산에 쓰인 합계에 있으면 그 쌍은 계산하지 않음)")
            for u in model.unknown or ["없음"]:
                say(f"  {u}")
            say("--- 세트 효과")
            for n in model.set_notes or ["바뀐 세트 없음"]:
                say(f"  {n}")
            for w in model.set_warnings:
                say(f"  대응표 불일치: {w}")
        sample = next((d["set_effect"] for d in days.values() if isinstance(d.get("set_effect"), dict)), None)
        if sample is not None:
            say(f"  set-effect 응답 구조: {json.dumps(characters.shape(sample, max_depth=7), ensure_ascii=False)}")
        item_sample = next((it for d in days.values() if isinstance(d.get("item"), dict)
                            for it in d["item"].get("item_equipment") or [] if isinstance(it, dict)), None)
        if item_sample is not None:
            say("  장비 항목 키: " + json.dumps(characters.shape(
                {k: v for k, v in item_sample.items() if k in ("item_total_option", "soul_option")}),
                ensure_ascii=False))
        result = len(passed) == len(BOSS_CHECK_PAIRS) and all(passed)
        say(f"결과: {'통과' if result else '실패 또는 검증 불가'} (A·B 모두 고정 기준일과 자동 기준일 두 경로의 오차가 "
            f"{BOSS_CHECK_TOLERANCE}% 이내여야 통과)")
        return 0 if result else 1
    finally:
        # 의도적으로 client.save_usage()를 부르지 않습니다 (data/ 에 쓰지 않음)
        say(f"API 호출 {client.calls}회")


def guide_settings(guide_cfg) -> dict:
    """config.toml [guide]에서 이벤트 추천 설정을 읽습니다. pcroom은 TOML 불리언만 받고, 아니면 경고 후 기본값 true."""
    value = guide_cfg.get("pcroom", True) if isinstance(guide_cfg, dict) else True
    if not isinstance(value, bool):
        print(f"[main] config.toml [guide] pcroom 은 true/false 여야 합니다(받은 값 {value!r}). 기본값 true 를 씁니다.")
        value = True
    return {"pcroom": value}


def warn_potential_missing(chars: list) -> None:
    """확률표가 없는 장비 조합을 로그로 경고합니다. 실패해도 수집·배포가 막히지 않게 한 줄만 남깁니다.

    조합은 디스크가 아니라 메모리의 chars(수집 직후 값 또는 저장된 latest.json)에서 만듭니다.
    """
    try:
        potential = read_json(fetch_potential.OUT)
        if not isinstance(potential, dict):
            raise ValueError("potential.json 을 읽지 못함")
        fetch_potential.warn_missing(potential, fetch_potential.combos_from_items(chars))
    except Exception as err:  # noqa: BLE001 - 경고 단계 실패가 사이트 빌드·배포를 막지 않도록
        print(f"[potential] 확률표 누락 점검 중단: {err}")


def main(argv: list[str]) -> int:
    if "--boss-check" in argv:
        return boss_check(load_config())
    cfg = load_config()
    saved = load_saved()
    ev, upd, chars, roster, account = saved
    if "--site-only" not in argv:
        api = cfg.get("api", {})
        daily_budget = api.get("daily_budget")
        reserve = int(api.get("reserve", 0))
        client = Client(daily_budget=daily_budget)
        stage_calls = {"events": 0, "characters": 0, "history": 0}
        # 각 단계가 실패해도(호출 한도 초과 등) 이전에 저장한 데이터로 페이지를 만들어 배포는 계속합니다
        try:
            before = client.calls
            try:
                e = events.collect(client)
                ev, upd = e["events"], e["updates"]
            except NexonError as err:
                print(f"[events] 수집 실패, 저장된 이벤트 사용: {err}")
            finally:
                stage_calls["events"] = client.calls - before
            before = client.calls
            try:
                ch = characters.collect(client, cfg.get("characters", {}),
                                        cfg.get("roster", {}).get("enabled", True), full="--full" in argv,
                                        reserve=reserve)
                chars, roster = ch["characters"], ch["roster"]
                account = ch["account"]
            except NexonError as err:
                print(f"[characters] 수집 실패, 저장된 캐릭터 정보 사용: {err}")
            finally:
                stage_calls["characters"] = client.calls - before
            if not client.quota_exceeded:
                before = client.calls
                try:
                    history.collect(client, cfg.get("history", {}), reserve=reserve, full="--full" in argv)
                except Exception as err:  # noqa: BLE001 - 기록 수집 실패가 다른 수집을 막지 않도록
                    print(f"[history] 수집 중단: {err}")
                finally:
                    stage_calls["history"] = client.calls - before
        finally:
            client.save_usage()
            print(f"[main] API 호출 {client.calls}회 "
                  f"(이벤트 {stage_calls['events']} · 캐릭터 {stage_calls['characters']} · 기록 {stage_calls['history']}), "
                  f"오늘 누적 {client.used_today()} / 예산 {daily_budget if daily_budget is not None else '제한 없음'}"
                  f"{' (호출 한도 초과로 일부 수집 생략)' if client.quota_exceeded else ''}")

    # config 순서대로 정렬
    order = {n: i for i, n in enumerate(cfg.get("characters", {}).get("names") or [])}
    chars.sort(key=lambda c: order.get(c["basic"]["character_name"], 99))

    guide_cfg = cfg.get("guide", {})
    guides = growth.build_guide(ev, chars, roster, account, guide_settings(guide_cfg))
    write_json(DATA / "guide.json", {safe_name(k): v for k, v in guides.items()})
    collected_at = read_json(DATA / "events" / "current.json", {}).get("collected_at")
    site.build(cfg.get("site", {}).get("title", "메이플 트래커"), ev, upd, chars, roster, guides, collected_at, account,
               characters.boss_default_presets(cfg.get("characters", {}).get("boss_presets")))
    warn_potential_missing(chars)
    if "--notify-test" in argv:
        notify.send_test(ev, guides, cfg.get("site", {}).get("url"))
    elif "--site-only" not in argv:
        try:
            notify.notify(ev, guides, cfg.get("notify", {}), cfg.get("site", {}).get("url"), chars=chars)
        except Exception as err:  # noqa: BLE001 - 알림 실패가 수집·배포를 막지 않도록
            print(f"[notify] 알림 중단: {err}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
