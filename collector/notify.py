"""디스코드 알림: 종료 임박·새 이벤트와 주간 성장 리포트.

웹훅 주소는 환경변수 DISCORD_WEBHOOK_URL (GitHub Secret)로 받습니다. 없으면 알림만 건너뜁니다.
보낸 기록은 data/notify_state.json 에 남겨 같은 알림을 두 번 보내지 않습니다.
"""
from __future__ import annotations

import http.client
import json
import os
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from .util import DATA, KST, ROOT, now_kst, parse_dt, read_json, write_json

STATE = DATA / "notify_state.json"
CHALLENGERS_PATH = ROOT / "web" / "rules" / "challengers.json"
SEASON_TODO_COUNT = 3  # 주간 알림에 보여 줄 현재 단계 할 일 수
SEASON_TODO_LENGTH = 40  # 할 일 한 줄의 최대 글자 수 (넘으면 …으로 줄임)
MAX_EMBEDS = 10  # 디스코드 메시지당 임베드 최대 개수
COLOR_ENDING, COLOR_NEW = 0xD64545, 0x3B6FD8


def _kst(s: str | None) -> str:
    d = parse_dt(s)
    return d.strftime("%m.%d %H:%M") if d else "-"


def recommendations_for(notice_id, guides: dict, min_score: int = 3) -> list[str]:
    """이 이벤트가 성장에 도움이 되는 캐릭터: '이름: 분야 ★N'"""
    out = []
    for name, g in guides.items():
        for r in g.get("recommendations", []):
            if r["notice_id"] == notice_id and r["score"] >= min_score:
                out.append(f"{name}: {r['category']} {'★' * min(r['score'], 5)}")
    return out


def build_embed(ev: dict, kind: str, days_left: float | None, guides: dict) -> dict:
    if kind == "new":
        title_prefix, color = "🆕 새 이벤트", COLOR_NEW
    else:
        left = "오늘 종료" if days_left is not None and days_left < 1 else f"D-{int(days_left)}"
        title_prefix, color = f"⏰ {left}", COLOR_ENDING
    fields = [{"name": "기간", "value": f"{_kst(ev.get('date_event_start'))} ~ {_kst(ev.get('date_event_end'))}", "inline": False}]
    recs = recommendations_for(ev["notice_id"], guides)
    if recs:
        fields.append({"name": "챙기면 좋은 캐릭터", "value": "\n".join(recs)[:1000], "inline": False})
    if ev.get("highlights"):
        fields.append({"name": "주요 보상", "value": " · ".join(ev["highlights"])[:1000], "inline": False})
    embed = {"title": f"{title_prefix} | {ev['title']}"[:250], "url": ev.get("url"), "color": color, "fields": fields}
    if ev.get("thumbnail_url"):
        embed["thumbnail"] = {"url": ev["thumbnail_url"]}
    return embed


def _format_power_delta(delta: int) -> str:
    magnitude = abs(delta)
    if magnitude < 10_000:
        return f"{delta:+,}"
    value = Decimal(magnitude)
    step = Decimal(f"1e{value.adjusted() - 2}")
    rounded = value.quantize(step, rounding=ROUND_HALF_UP)
    exponent = rounded.adjusted()
    unit_exponent, unit = next((p, unit) for p, unit in ((12, "조"), (8, "억"), (4, "만")) if exponent >= p)
    amount = rounded.scaleb(-unit_exponent)
    places = max(0, 2 - amount.adjusted())
    sign = "-" if delta < 0 else "+"
    return f"{sign}{amount:,.{places}f}{unit}"


def load_challengers(path: Path | str | None = None) -> dict | None:
    """web/rules/challengers.json 을 읽습니다. 파일이 없거나 JSON이 깨졌거나 시즌 정보 형식이 이상하면 None입니다
    (주간 알림은 시즌 줄 없이 계속 보냄)."""
    try:
        raw = json.loads(Path(path or CHALLENGERS_PATH).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        print(f"[notify] 챌린저스 규칙을 읽지 못해 시즌 요약 없이 진행합니다: {err}")
        return None
    season = raw.get("season") if isinstance(raw, dict) else None
    if (not isinstance(season, dict) or not isinstance(season.get("world_prefix"), str) or not season["world_prefix"]
            or _season_time(season.get("start")) is None or _season_time(season.get("mission_end")) is None):
        print("[notify] 챌린저스 규칙의 season 형식이 맞지 않아 시즌 요약 없이 진행합니다")
        return None
    return raw


def _season_time(value) -> datetime | None:
    dt = parse_dt(value) if isinstance(value, str) else None
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=KST)


def _short(text: str, limit: int = SEASON_TODO_LENGTH) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _season_todos(todos, level) -> list[str]:
    """할 일(문자열 또는 {id, text, level})의 문구 목록. level이 있고 캐릭터 레벨이 그 이상인 항목(달성)과
    문구가 없는 항목은 뺍니다. 브라우저의 수동 체크는 알 수 없어 반영하지 않습니다."""
    out = []
    for todo in todos if isinstance(todos, list) else []:
        if isinstance(todo, dict):
            goal = todo.get("level")
            if type(goal) is int and type(level) is int and level >= goal:
                continue
            todo = todo.get("text")
        if isinstance(todo, str) and todo:
            out.append(todo)
    return out


def _season_lines(char: dict, rules: dict | None, now: datetime) -> list[str]:
    """챌린저스 월드 캐릭터이고 시즌(start~mission_end) 중일 때만 시즌 요약 줄 목록, 아니면 빈 목록"""
    if not isinstance(rules, dict) or not isinstance(rules.get("season"), dict):
        return []
    season = rules["season"]
    basic = char.get("basic") if isinstance(char.get("basic"), dict) else {}
    world, prefix = basic.get("world_name"), season.get("world_prefix")
    start, end = _season_time(season.get("start")), _season_time(season.get("mission_end"))
    if not (isinstance(world, str) and isinstance(prefix, str) and prefix and world.startswith(prefix) and start and end):
        return []
    now = now if now.tzinfo else now.replace(tzinfo=KST)
    if not start <= now <= end:
        return []
    today = now.astimezone(KST).date()
    head = [f"챌린저스 시즌 D-{(end.astimezone(KST).date() - today).days}"]

    phase = None
    for p in rules.get("phases") if isinstance(rules.get("phases"), list) else []:
        try:
            if isinstance(p, dict) and date.fromisoformat(p["from"]) <= today <= date.fromisoformat(p["to"]):
                phase = p
                break
        except (KeyError, TypeError, ValueError):
            continue
    if phase and isinstance(phase.get("name"), str):
        head.append(phase["name"])

    level, boss = basic.get("character_level"), rules.get("boss")
    if isinstance(boss, dict) and isinstance(boss.get("name"), str) and type(level) is int:
        levels = boss["levels"] if isinstance(boss.get("levels"), list) else []
        nxt = next((lv for lv in levels if isinstance(lv, dict) and type(lv.get("level")) is int
                    and lv["level"] > level and isinstance(lv.get("difficulty"), str)), None)
        if nxt:
            head.append(f"{boss['name']} 다음 목표 {nxt['difficulty']} Lv.{nxt['level']}")
    lines = [" · ".join(head)]

    todos = _season_todos(phase.get("todos") if phase else None, level)
    lines.extend(f"• {_short(todo)}" for todo in todos[:SEASON_TODO_COUNT])
    return lines


def _weekly_character_embed(char: dict, guides: dict, challengers: dict | None = None,
                            now: datetime | None = None) -> tuple[dict, list[str]] | None:
    history = sorted(
        ((day.date(), h) for h in char.get("history") or [] if (day := parse_dt(h.get("date")))),
        key=lambda entry: entry[0],
    )
    name = (char.get("basic") or {}).get("character_name")
    if len(history) < 2 or not name:
        return None

    latest_day, latest = history[-1]
    cutoff = latest_day - timedelta(days=7)
    previous_day, previous = next((entry for entry in reversed(history[:-1]) if entry[0] <= cutoff), history[0])
    lines = [f"{previous_day:%m.%d} → {latest_day:%m.%d}"]
    growth = []
    old_level, level = previous.get("level"), latest.get("level")
    same_level = level is not None and level == old_level
    if same_level:
        old_rate, rate = previous.get("exp_rate"), latest.get("exp_rate")
        if old_rate is not None and rate is not None:
            exp_delta = f"{rate - old_rate:+.3f}"
            if exp_delta not in ("+0.000", "-0.000"):
                growth.append(f"경험치 {exp_delta}%p")
    elif old_level is not None and level is not None:
        growth.append(f"레벨 {old_level} → {level}")
    # 보스 세팅 기록(측정값, 없는 날은 계산값 boss_power_estimate)이 있으면 그것끼리만 비교합니다
    # (사냥 세팅 값이 섞이면 성장이 아닌 세팅 차이가 됨). 측정값이 있으면 계산값은 쓰지 않습니다.
    boss = []
    for day, h in history:
        for key, estimated in (("boss_combat_power", False), ("boss_power_estimate", True)):
            if isinstance(h.get(key), (int, float)) and not isinstance(h[key], bool):
                boss.append((day, h[key], estimated))
                break
    if boss:
        boss_latest_day, boss_latest, latest_estimated = boss[-1]
        # 리포트 시작일 이전이거나 같은 마지막 보스 기록, 없으면 그 뒤 첫 보스 기록
        boss_day, boss_old, old_estimated = next((entry for entry in reversed(boss) if entry[0] <= previous_day), boss[0])
        if boss_day != boss_latest_day and boss_old != boss_latest:
            growth.append(f"전투력(보스 세팅) {_format_power_delta(int(boss_latest - boss_old))} "
                          f"({boss_day:%m.%d} → {boss_latest_day:%m.%d})"
                          f"{' (계산값 포함)' if latest_estimated or old_estimated else ''}")
    else:
        old_power, power = previous.get("combat_power"), latest.get("combat_power")
        if old_power is not None and power is not None and power != old_power:
            growth.append(f"전투력 {_format_power_delta(power - old_power)}")
    if growth and same_level:
        lines.append(f"레벨 {level}")
    lines.extend(growth or ["변화 없음"])

    guide = guides.get(name, {})
    recs = sorted(guide.get("recommendations", []), key=lambda r: r["score"], reverse=True)[:2]
    if recs:
        lines.extend(["", "추천", *(f"• {r['category']} ★{r['score']} {r['title']}" for r in recs)])
    season_lines = _season_lines(char, challengers, now) if now is not None else []
    if season_lines:
        lines.extend(["", *season_lines])
    todos = guide.get("analysis", {}).get("inner_todo") or []
    embed = {"title": name[:250], "fields": [{"name": "성장 요약", "value": "\n".join(lines), "inline": False}]}
    return embed, todos


def _weekly_summary_with_todos(summary: str, todos: list[str], shown_todos: set[str], limit: int) -> str:
    pending = [todo for todo in todos if todo not in shown_todos][:2]
    if pending:
        summary += "\n\n할 일"
        for todo in pending:
            summary += f"\n• {todo}"
            if len(summary) > limit:
                break
            shown_todos.add(todo)
    return summary[:limit]


def build_weekly(chars: list[dict], guides: dict, events: list[dict], now: datetime,
                 challengers_path: Path | str | None = None) -> dict | None:
    challengers = load_challengers(challengers_path)
    ending = []
    cutoff = now + timedelta(days=7)
    for ev in events:
        start, end = parse_dt(ev.get("date_event_start")), parse_dt(ev.get("date_event_end"))
        if end and now <= end <= cutoff and (start is None or start <= now):
            ending.append((end, ev["title"]))
    ending.sort(key=lambda item: item[0])

    embeds = []
    character_summaries = []
    shown_todos: set[str] = set()
    for char in chars:
        if len(embeds) == MAX_EMBEDS - bool(ending):
            break
        character = _weekly_character_embed(char, guides, challengers, now)
        if character is not None:
            embed, todos = character
            field = embed["fields"][0]
            summary = field["value"]
            character_summaries.append((field, summary, todos))
            field["value"] = _weekly_summary_with_todos(summary, todos, shown_todos, 1000)
            embeds.append(embed)
    if ending:
        lines = [f"D-{(end - now).days} {title}" for end, title in ending[:5]]
        embeds.append({"title": "이벤트", "fields": [{"name": "7일 안에 종료", "value": "\n".join(lines)[:1000], "inline": False}]})
    if not embeds:
        return None

    # 디스코드는 메시지에 포함된 임베드 텍스트의 합도 6,000자로 제한합니다.
    fields = [embed["fields"][0] for embed in embeds]
    remaining = 6000 - sum(len(embed["title"]) for embed in embeds) - sum(len(field["name"]) for field in fields)
    if sum(len(field["value"]) for field in fields) > remaining:
        limit = remaining // len(fields)
        # 잘린 할 일은 표시된 것으로 세지 않도록 새 제한으로 다시 채웁니다.
        shown_todos.clear()
        for field, summary, todos in character_summaries:
            field["value"] = _weekly_summary_with_todos(summary, todos, shown_todos, limit)
        if ending:
            fields[-1]["value"] = fields[-1]["value"][:limit]
    return {"username": "메이플 트래커", "content": "📈 주간 성장 리포트", "embeds": embeds,
            "allowed_mentions": {"parse": []}}


def plan(events: list[dict], state: dict, cfg: dict, now=None) -> tuple[list[tuple[dict, str, float | None, str]], dict]:
    """보낼 알림 목록 [(이벤트, 종류, 남은 일수, 상태 키)]과 새 상태. 실제 전송은 하지 않음"""
    now = now or now_kst()
    thresholds = sorted({float(d) for d in cfg.get("ending_days", [3, 1])}, reverse=True)
    sent = dict(state.get("sent", {}))
    first_run = "sent" not in state
    todo = []
    for ev in events:
        nid = str(ev["notice_id"])
        start, end = parse_dt(ev.get("date_event_start")), parse_dt(ev.get("date_event_end"))
        keys = set(sent.get(nid, []))
        # 새 이벤트: 처음 실행 때는 이미 진행 중인 것을 '본 것'으로만 기록
        if "new" not in keys:
            if cfg.get("new_events", True) and not first_run and (start is None or start <= now):
                todo.append((ev, "new", None, "new"))
            keys.add("new")
        if end and (start is None or start <= now):
            left = (end - now).total_seconds() / 86400
            due = [d for d in thresholds if 0 <= left <= d and f"d{d:g}" not in keys]
            if due:
                # 여러 기준을 한 번에 넘었으면(예: 늦게 켬) 가장 가까운 것 하나만 보내고 나머지도 보낸 것으로 기록
                for d in due:
                    keys.add(f"d{d:g}")
                todo.append((ev, "ending", left, f"d{min(due):g}"))
        sent[nid] = sorted(keys)
    # 끝난 지 오래된 이벤트 기록 정리
    live = {str(e["notice_id"]) for e in events}
    sent = {k: v for k, v in sent.items() if k in live}
    return todo, {"sent": sent, "updated": now.isoformat(timespec="minutes")}


def post(webhook: str, payload: dict) -> None:
    req = urllib.request.Request(webhook, data=json.dumps(payload).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "maple-tracker (github actions)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        r.read()


def send_test(events: list[dict], guides: dict, site_url: str | None = None, sender=post) -> bool:
    """웹훅 연결 확인용 테스트 메시지 (상태는 바꾸지 않음)"""
    webhook = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    if not webhook:
        print("[notify] DISCORD_WEBHOOK_URL이 등록되어 있지 않습니다. 저장소 Secrets에 먼저 등록하세요.")
        return False
    ending = sorted((e for e in events if e.get("date_event_end")), key=lambda e: e["date_event_end"])
    embeds = []
    if ending:
        d = parse_dt(ending[0]["date_event_end"])
        left = (d - now_kst()).total_seconds() / 86400 if d else None
        embeds.append(build_embed(ending[0], "ending", max(left or 0, 0), guides))
    payload = {"username": "메이플 트래커",
               "content": f"✅ 테스트 메시지입니다. 실제 알림은 이런 모양으로 옵니다. {site_url or ''}".strip(),
               "embeds": embeds, "allowed_mentions": {"parse": []}}
    try:
        sender(webhook, payload)
    except (urllib.error.URLError, TimeoutError) as err:
        print(f"[notify] 테스트 메시지 전송 실패 (웹훅 주소를 확인하세요): {err}")
        return False
    print("[notify] 테스트 메시지를 보냈습니다")
    return True


def notify(events: list[dict], guides: dict, cfg: dict, site_url: str | None = None, sender=post,
           chars: list[dict] | None = None) -> int:
    """이벤트 알림과 주간 리포트를 보내고 전송한 이벤트 알림 수를 반환합니다."""
    if not cfg.get("discord", True):
        return 0
    webhook = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    state = read_json(STATE, {})
    now = now_kst()
    todo, new_state = plan(events, state, cfg, now)
    if not webhook:
        print(f"[notify] DISCORD_WEBHOOK_URL이 없어 알림을 건너뜁니다 (보낼 알림 {len(todo)}건)")
        return 0  # 웹훅이 없으면 상태도 저장하지 않아, 나중에 등록하면 그때 알림이 갑니다
    if "weekly" in state:
        new_state["weekly"] = state["weekly"]
    # 종료 임박을 먼저, 그다음 새 이벤트
    todo.sort(key=lambda t: (t[1] != "ending", t[2] if t[2] is not None else 99))
    sent_count = 0
    for i in range(0, len(todo), MAX_EMBEDS):
        chunk = todo[i:i + MAX_EMBEDS]
        content = cfg.get("mention", "") or ""
        if site_url and i == 0:
            content = (content + f" 메이플 트래커: {site_url}").strip()
        payload = {"username": "메이플 트래커", "content": content or None,
                   "embeds": [build_embed(ev, kind, left, guides) for ev, kind, left, _ in chunk],
                   "allowed_mentions": {"parse": ["everyone", "roles"] if cfg.get("mention") else []}}
        try:
            sender(webhook, payload)
            sent_count += len(chunk)
        except (OSError, http.client.HTTPException, ValueError) as err:
            # 실패한 것은 다음 실행 때 다시 보내도록 상태에서 되돌림
            print(f"[notify] 디스코드 전송 실패 ({type(err).__name__})")
            old_sent = state.get("sent", {})
            for ev, kind, _, _ in todo[i:]:
                nid = str(ev["notice_id"])
                if nid in old_sent:
                    new_state["sent"][nid] = old_sent[nid]
                elif kind == "new":
                    new_state["sent"].pop(nid, None)
                else:
                    new_state["sent"][nid] = ["new"]  # 종료 알림만 다시 보내고, 새 이벤트 알림은 중복으로 보내지 않음
            break
    iso = now.isocalendar()
    week = f"{iso.year}-W{iso.week:02d}"
    if cfg.get("weekly_report", True) and chars and new_state.get("weekly") != week:
        payload = build_weekly(chars, guides, events, now)
        try:
            if payload is not None:
                sender(webhook, payload)
        except (OSError, http.client.HTTPException, ValueError) as err:
            print(f"[notify] 주간 리포트 전송 실패 ({week}, {type(err).__name__})")
        else:
            new_state["weekly"] = week
            if payload is not None:
                print(f"[notify] 주간 리포트 전송 ({week})")
    write_json(STATE, new_state)
    print(f"[notify] 디스코드 알림 {sent_count}건 전송")
    return sent_count
