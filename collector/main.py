"""실행: python -m collector.main  (환경변수 NEXON_API_KEY 필요)

  --site-only   : API 호출 없이 data/ 의 기존 데이터로 페이지만 다시 생성
  --full        : 하루 1회 캐시를 무시하고 캐릭터·계정 정보를 모두 조회
  --notify-test : 디스코드 웹훅 연결 확인용 테스트 메시지 전송 (--site-only 와 함께 사용)
  --boss-check  : 보스 세팅 전투력 추정식을 실제 측정값과 비교해 검증하고 종료 (data/ 를 쓰지 않음, 약 21회 호출)
"""
from __future__ import annotations

import json
import sys
import tomllib
from http.client import HTTPException

from . import bosspower, characters, events, growth, history, notify, site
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


# --boss-check: 검증할 캐릭터와 날짜 (코드 상수). 기준일은 버프가 없던 보스 세팅의 날입니다.
BOSS_CHECK_CHARACTER = "loss기억"
BOSS_CHECK_REF = "2026-12-03"
# (이름, 사냥 세팅이던 날, 실제로 보스 세팅 전투력을 잰 날)
BOSS_CHECK_PAIRS = (("A", "2026-12-02", "2026-12-03"), ("B", "2026-11-30", "2026-12-01"))
BOSS_CHECK_TOLERANCE = 3.0  # 계산값과 실제값의 허용 오차 (%)
BOSS_CHECK_ENDPOINTS = {
    "stat": characters.EVERY_RUN["stat"],
    "item": characters.DAILY["item"],
    "ability": characters.DAILY["ability"],
    "hyper_stat": characters.DAILY["hyper_stat"],
    "set_effect": characters.DAILY["set_effect"],
}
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
    say(f"보스 프리셋: 장비 {boss['item']} · 어빌리티 {boss['ability']} · 하이퍼스탯 {boss['hyper_stat']}")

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

        say("날짜별 적용 프리셋과 전투력 (식 비율 = 실제 전투력 / f(그날 상태창), 버프 없는 날끼리는 비슷해야 함)")
        for date in dates:
            parts = []
            try:
                if model is None:
                    raise bosspower.CannotCompute(model_error or "")
                applied = model.applied(date)
                parts.append(f"적용 중 장비 {applied['item']} · 어빌리티 {applied['ability']} · "
                             f"하이퍼스탯 {applied['hyper_stat']}")
                parts.append(f"전투력 {bosspower.stat_power(days[date]['stat']):,}")
                parts.append(f"식 비율 {model.observed_ratio(date):.4f}")
            except bosspower.CannotCompute as err:
                parts.append(f"확인 불가 ({err})")
            say(f"  {date}: " + ", ".join(parts))

        passed = []
        for label, hunt_date, boss_date in BOSS_CHECK_PAIRS:
            say(f"--- {label}: 사냥 {hunt_date} → 실제 보스 {boss_date}")
            if model is None:
                say(f"  계산하지 못함: {model_error}")
                passed.append(False)
                continue
            est = model.estimate(hunt_date, boss)
            try:
                actual = bosspower.stat_power(days[boss_date]["stat"])
            except (bosspower.CannotCompute, KeyError):
                actual = None
            if est["value"] is None:
                say(f"  계산하지 못함: {est['reason']}")
            else:
                say(f"  그날 전투력 {est['base_power']:,} × 배수 {est['multiplier']:.4f} "
                    f"(사냥 세팅 {est['hunt_setting']}, 보스 세팅 {est['boss_setting']})")
            if est["value"] is None or actual is None:
                if actual is None:
                    say(f"  실제 보스 전투력({boss_date})을 알 수 없음")
                passed.append(False)
            else:
                error = (est["value"] - actual) / actual * 100
                ok = abs(error) <= BOSS_CHECK_TOLERANCE
                passed.append(ok)
                say(f"  계산값 {est['value']:,} / 실제값 {actual:,} / 오차 {error:+.2f}% "
                    f"({'통과' if ok else f'허용 {BOSS_CHECK_TOLERANCE}% 초과'})")
            # 오차 원인을 찾기 위한 상세: 재구성 상태창과 실제 상태창
            try:
                if est["hunt_status"]:
                    _status_compare(say, f"사냥 재구성({hunt_date}) vs 그날 실제 상태창(버프가 섞였을 수 있음)",
                                    est["hunt_status"], bosspower.status_from_stat(
                                        days[hunt_date]["stat"], model.job), model.job)
                if est["boss_status"]:
                    _status_compare(say, f"보스 재구성({hunt_date}) vs 실제 보스 상태창({boss_date})",
                                    est["boss_status"], bosspower.status_from_stat(
                                        days[boss_date]["stat"], model.job), model.job)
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
            say("--- 모르는 문구 (전투력과 무관한 문구는 무시 목록에 있음, 이 목록은 해석하지 못해 0으로 가정한 것)")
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
        say(f"결과: {'통과' if result else '실패 또는 검증 불가'} (A·B 모두 오차 {BOSS_CHECK_TOLERANCE}% 이내여야 통과)")
        return 0 if result else 1
    finally:
        # 의도적으로 client.save_usage()를 부르지 않습니다 (data/ 에 쓰지 않음)
        say(f"API 호출 {client.calls}회")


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

    guides = growth.build_guide(ev, chars, roster, account)
    write_json(DATA / "guide.json", {safe_name(k): v for k, v in guides.items()})
    collected_at = read_json(DATA / "events" / "current.json", {}).get("collected_at")
    site.build(cfg.get("site", {}).get("title", "메이플 트래커"), ev, upd, chars, roster, guides, collected_at, account)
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
