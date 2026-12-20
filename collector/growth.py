"""이벤트 구조화(유형·참여 조건·보상) + 캐릭터 상태 분석 → 캐릭터별 '이벤트로 성장하는 방법' 추천.

규칙 기반입니다. 유형·보상 사전은 web/rules/event_rules.json 에 있고(보상 이름이 사전에 맞으면 보상 기반으로 추천),
사전에 맞는 보상이 없으면 CATEGORIES 의 키워드 분류로 추천합니다. 새로운 종류의 이벤트가 나오면 둘 중 맞는 쪽을 고치세요.
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter
from datetime import date
from math import isfinite
from pathlib import Path

from .util import ROOT, now_kst, parse_dt

RULES_PATH = ROOT / "web" / "rules" / "event_rules.json"

# (id, 표시 이름, 키워드)
CATEGORIES = [
    ("exp", "경험치/레벨업", ["경험치", "EXP", "레벨 업", "레벨업", "성장의 비약", "익스트림 성장", "VIP 사우나", "사우나", "몬스터파크", "몬스터 파크"]),
    ("burning", "버닝/신규 육성", ["버닝", "하이퍼 버닝", "부스터", "점핑", "신규 캐릭터"]),
    ("hexa", "헥사/6차 전직", ["솔 에르다", "헥사", "HEXA", "에르다"]),
    ("symbol", "심볼", ["심볼", "아케인", "어센틱", "그랜드 어센틱"]),
    ("enhance", "장비 강화", ["스타포스", "스타 포스", "큐브", "잠재능력", "에디셔널", "강화", "놀라운 장비강화", "주문서", "샤이닝 스타포스"]),
    ("meso", "메소/재화", ["메소", "솔 에르다 조각", "코인", "포인트", "크레딧"]),
    ("boss", "보스", ["보스", "결정석", "격파"]),
    ("union", "유니온/챔피언", ["유니온", "챔피언", "아티팩트", "레이드"]),
    ("daily", "출석/접속 보상", ["출석", "접속", "매일", "일일", "PC방"]),
    ("cash", "코디/캐시/한정판", ["의자", "코디", "헤어", "성형", "라이딩", "캐시", "데미지 스킨", "칭호", "펫", "현대카드", "이모티콘", "가구"]),
]

CATEGORY_NAMES = {cid: name for cid, name, _ in CATEGORIES}
MAX_SYMBOL = {"아케인심볼": 20, "어센틱심볼": 11, "그랜드 어센틱심볼": 11}
HEXA_MAX = 30
CRYSTAL_MAX = 5  # 유니온 아티팩트 크리스탈 최대 레벨
CHAMPION_MAX = "SSS"  # 유니온 챔피언 최고 등급
PROPENSITY_NAMES = {"charisma": "카리스마", "sensibility": "감성", "insight": "통찰력", "willingness": "의지", "handicraft": "손재주", "charm": "매력"}  # 성향 표시 이름
PROPENSITY_MAX = 100  # 성향 최대 레벨

AREAS = ("hexa", "exp", "potential", "starforce", "symbol", "meso", "cash", "etc")
# 성장에 직접 쓰이는 보상 분야. 순서는 점수가 같을 때의 우선순위
GROWTH_AREAS = ("hexa", "potential", "starforce", "symbol", "exp", "meso")
AREA_CATEGORY = {"exp": "exp", "hexa": "hexa", "symbol": "symbol", "meso": "meso",
                 "potential": "enhance", "starforce": "enhance"}
GRADES = ("레전드리", "유니크", "에픽", "레어")  # 잠재능력 등급 높은 순
HIGHLIGHT_LIMIT = 6
REWARD_LIMIT = 5
TEXT_POOR_LINES = 3  # 제목성 줄을 뺀 의미 있는 줄이 이만큼보다 적으면 본문이 이미지뿐인 공지로 봅니다
TEXT_POOR_NOTE = " (본문이 이미지라 공지에서 보상 확인 필요)"
# 제목성 줄: 보상이나 조건이 아니라 구획 이름인 줄 (공백을 뺀 줄이 이것들로 끝나면 제외)
HEADING_ENDINGS = ("이벤트기간", "참여대상", "참여방법", "참여조건", "이벤트보상", "보상", "대상", "기간", "방법", "이벤트",
                   "바로가기", "상세정보", "판매물품", "안내", "유의사항", "주의사항", "주세요", "출석부", "출석패스", "보급품지원", "미션")
REWARD_HEADING_ENDINGS = ("보상", "보상안내")  # 정규화한 줄이 이것으로 끝나면 보상 구간 제목("이벤트 보상", "지급 보상 안내"). 판매 물품 구간도 끝냅니다
COND_HEADING_ENDINGS = ("참여대상", "참여조건", "이벤트대상", "참가대상")  # 이 제목 다음 구간에서 참여 조건을 읽습니다
# 안내 문장의 끝. "다"만으로는 "솔 에르다" 같은 아이템 이름이 문장이 되어 버려 서술형 어미만 봅니다
SENTENCE_ENDINGS = (".", "요", "니다", "한다", "된다", "있다", "없다", "않다")
# 조건이 아니라 보상·안내 문구이거나 이벤트 일부 콘텐츠(보스·모드·미션 등)의 조건인 줄. "~ 시" 구문은 _SI_PHRASE_RE로 따로 거릅니다
COND_SKIP_WORDS = ("달성", "단계", "추가", "적용되지", "※", "보너스", "효과", "경험치",
                   "보스", "모드", "난이도", "입장", "미션")
COND_PHRASES = ("참여대상", "참여조건")  # 구간 밖에서는 이런 말이 같은 줄에 있을 때만 조건으로 읽음
COND_SECTION_LINES = 3  # 참여 대상 제목 바로 다음 몇 줄까지 조건으로 읽을지
# 판매 물품 구간을 끝내는 보상 구간 제목(정규화한 줄이 정확히 이 중 하나이거나 아래 어미로 끝날 때). "구매 시 추가 보상"처럼 상점 안의 문구로는 끝나지 않음
SHOP_END_HEADERS = ("보상", "이벤트보상", "지급보상", "보상안내", "이벤트보상안내", "지급보상안내", "누적보상")
SHOP_END_ENDINGS = ("이벤트보상", "보상안내")
OTHER_SKIP_WORDS = ("수령", "기간", "지급", "단위", "방법", "까지")  # 사전에 없는 보상 수를 셀 때 뺄 안내 줄
SHOP_HEADER_ENDING = "판매물품"  # 이 줄 뒤는 보상이 아니라 이벤트 상점에서 사는 물건이라 보상으로 세지 않습니다


def _mapping(value) -> dict:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _number(value) -> bool:
    return type(value) is int or (type(value) is float and isfinite(value))


def classify(event: dict) -> list[str]:
    title = event.get("title", "")
    text = event.get("text", "")
    scores = []
    for cid, _, words in CATEGORIES:
        # 제목에 나오면 가중치 3, 본문에 나오면 등장 횟수만큼(최대 3)
        s = sum(3 for w in words if w in title)
        s += min(3, sum(text.count(w) for w in words))
        if s:
            scores.append((s, cid))
    scores.sort(reverse=True)
    return [cid for _, cid in scores[:3]]


def highlights(event: dict, cats: list[str], limit: int = 4, max_len: int = 90) -> list[str]:
    """본문에서 분류 키워드가 들어간 줄 몇 개를 요약으로 뽑습니다. 제목성 줄('...보상', '이벤트 기간' 등)과 ※·서술형 안내 줄은 뺍니다."""
    words = [w for cid, _, ws in CATEGORIES if cid in cats for w in ws]
    out = []
    for line in event.get("text", "").splitlines():
        if (4 <= len(line) <= max_len and any(w in line for w in words) and line not in out
                and not is_heading(line) and not line.startswith("※") and not line.rstrip().endswith(SENTENCE_ENDINGS)):
            out.append(line)
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------------------
# 공지 구조화: 규칙 파일 → 유형·참여 조건·보상

def _norm(text: str) -> str:
    """매칭용 정규화: 전각→반각(NFKC), 소문자, 공백 제거, 물결표 통일."""
    text = unicodedata.normalize("NFKC", str(text)).casefold()
    text = text.replace("∼", "~").replace("〜", "~")
    return re.sub(r"\s+", "", text)


def is_heading(line: str) -> bool:
    """'이벤트 기간', '참여 대상', '일일 누적 접속 시간 보상'처럼 구획 이름인 줄."""
    n = _norm(line)
    return any(n.endswith(ending) for ending in HEADING_ENDINGS)


def _text_list(value) -> list[str]:
    return [v for v in _list(value) if isinstance(v, str) and v.strip()]


def _clean_type(t) -> dict | None:
    if not isinstance(t, dict) or not isinstance(t.get("id"), str) or not t["id"] \
            or not isinstance(t.get("name"), str) or not t["name"]:
        return None
    patterns = _text_list(t.get("title_patterns"))
    if not patterns:
        return None
    cond = _mapping(t.get("condition"))
    return {"id": t["id"], "name": t["name"], "title_patterns": patterns,
            "condition": {"pcroom": cond.get("pcroom") is True, "worlds": _text_list(cond.get("worlds"))},
            "text_poor_note": t.get("text_poor_note") is True}


def _split_anchors(pattern: str) -> tuple[bool, str, bool]:
    """정규화한 패턴에서 (줄 처음 앵커 ^, 본문, 줄 끝 앵커 $)를 나눕니다."""
    norm = _norm(pattern)
    head = norm.startswith("^")
    norm = norm[1:] if head else norm
    tail = norm.endswith("$")
    return head, norm[:-1] if tail else norm, tail


def _clean_reward(r) -> dict | None:
    if not isinstance(r, dict) or not isinstance(r.get("key"), str) or not r["key"] \
            or not isinstance(r.get("name"), str) or not r["name"]:
        return None
    patterns = [p for p in _text_list(r.get("patterns")) if _split_anchors(p)[1]]  # 앵커를 떼면 빈 패턴은 버림
    if not patterns:
        return None
    level_range = r.get("level_range")
    if not (isinstance(level_range, list) and len(level_range) == 2
            and all(type(v) is int for v in level_range) and level_range[0] <= level_range[1]):
        level_range = None
    return {"key": r["key"], "name": r["name"], "patterns": patterns,
            "area": r.get("area") if r.get("area") in AREAS else "etc",
            "use": r["use"] if isinstance(r.get("use"), str) else "", "level_range": level_range,
            "keep_line": r.get("keep_line") is True}


def clean_rules(raw) -> dict:
    """규칙 dict에서 형식이 맞는 항목만 남깁니다(깨진 항목은 건너뜀). 이미 정리된 규칙에 다시 써도 같은 결과입니다."""
    raw = _mapping(raw)
    return {"types": [t for t in map(_clean_type, _list(raw.get("types"))) if t],
            "rewards": [r for r in map(_clean_reward, _list(raw.get("rewards"))) if r]}


def load_rules(path: Path | str | None = None) -> dict:
    """web/rules/event_rules.json 을 읽습니다. 파일이 없거나 깨졌으면 규칙 없이({types: [], rewards: []}) 동작합니다."""
    try:
        raw = json.loads(Path(path or RULES_PATH).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        print(f"[growth] 이벤트 규칙을 읽지 못해 규칙 없이 진행합니다: {err}")
        return clean_rules(None)
    return clean_rules(raw)


def _pattern_regex(pattern: str):
    """패턴 → 정규식. {n}은 숫자, 맨 앞 ^·맨 뒤 $는 줄 처음·끝 일치(짧은 일반명사가 다른 낱말 속에서 맞지 않게)."""
    head, body, tail = _split_anchors(pattern)
    body = r"\d+".join(re.escape(part) for part in body.split("{n}"))
    return re.compile(("^" if head else "") + body + ("$" if tail else ""))


def _compile_rewards(rules: dict) -> list[tuple[dict, list]]:
    return [(r, [_pattern_regex(p) for p in r["patterns"]]) for r in clean_rules(rules)["rewards"]]


def _match_reward(norm_line: str, compiled):
    """한 줄에서 가장 길게 맞은 보상 하나. 길이가 같으면 목록에서 앞선 것."""
    best = None
    for reward, regexes in compiled:
        for regex in regexes:
            m = regex.search(norm_line)
            if m and m.end() > m.start() and (best is None or m.end() - m.start() > best[1].end() - best[1].start()):
                best = (reward, m)
    return best


_COUNT_RES = (re.compile(r"^(?:\([^)]*\))?(\d[\d,]*)개(?!월)"), re.compile(r"^(?:\([^)]*\))?[x×](\d[\d,]*)"))
_EXCHANGE_UNIT_RE = re.compile(r"^(?:\([^)]*\))?\d[\d,]*개(?:교환권|선택권)")  # "100개교환권 1개"의 100은 교환 단위이지 수량이 아님
_COUNT_LINE_RES = (re.compile(r"^(\d[\d,]*)개$"), re.compile(r"^[x×](\d[\d,]*)$"))


def _count_from(regexes, text: str) -> int | None:
    for regex in regexes:
        m = regex.search(text)
        if m:
            return int(m.group(1).replace(",", ""))
    return None


def _count_after_name(rest: str) -> int | None:
    """보상 이름 바로 뒤(정규화한 문자열)에서 수량을 읽습니다. 교환 단위("100개교환권")가 먼저 오면 건너뛰고 그 뒤 "n개"를 읽습니다."""
    unit = _EXCHANGE_UNIT_RE.search(rest)
    return _count_from(_COUNT_RES, rest[unit.end():] if unit else rest)


_LEVEL_RANGE_RES = (re.compile(r"(?:lv\.?|레벨)(\d{2,3})~(?:lv\.?|레벨)?(\d{2,3})"),
                    re.compile(r"(\d{2,3})~(\d{2,3})(?:레벨|lv)"))
_LEVEL_BOUND_RES = (re.compile(r"(?:lv\.?|레벨)(\d{2,3})(이상|이하|미만|초과)"),
                    re.compile(r"(\d{2,3})(?:레벨|lv\.?)(이상|이하|미만|초과)"))
_WORLD_TEXT_RE = re.compile(r"(챌린저스)월드(?:전용|한정)")
_PCROOM_TEXT_RE = re.compile(r"프리미엄pc방(?:전용|이용자)")
_PCROOM_HEADING_RE = re.compile(r"프리미엄pc방(?:전용|이용자)")  # 조건 구간 안에서 제목 취급을 풀어도 되는 문구
_PAREN_RE = re.compile(r"\([^)]*(?:\)|$)")  # 닫는 괄호가 없으면 줄 끝까지
# 한글 낱말 바로 뒤(공백 0~1개)의 "시"가 줄 끝·공백·구두점·괄호나 조사("에"·"엔"·"마다") 앞에 오는 "~ 시" 구문("레벨업 시", "참여 시에는"). "시즌"·"시간"·"시작"은 해당 없음
_SI_PHRASE_RE = re.compile(r"([가-힣]+) ?시(?=$|[\s.,!?:;)\]}>】」』…·~/(-]|에|엔|마다)")
_EFFECT_RE = re.compile(r"\d[\d,.]*(?:배|%)")  # keep_line 효과형 보상(할인·획득 증가)의 수치 근거


def _has_si_phrase(line: str) -> bool:
    """"레벨업 시 지급"처럼 보상·안내 조건을 말하는 "~ 시" 구문이 있는지. "접속 시"만은 조건 문구일 수 있어 허용합니다."""
    text = unicodedata.normalize("NFKC", line)
    return any(m.group(1) != "접속" for m in _SI_PHRASE_RE.finditer(text))


def _level_bounds(norm_line: str) -> tuple[int | None, int | None]:
    norm_line = _PAREN_RE.sub("", norm_line)  # 괄호 안은 부연 설명이라 읽지 않습니다
    lo = hi = None
    for regex in _LEVEL_RANGE_RES:
        m = regex.search(norm_line)
        if m and 1 <= int(m.group(1)) <= int(m.group(2)) <= 300:
            return int(m.group(1)), int(m.group(2))
    for regex in _LEVEL_BOUND_RES:
        for m in regex.finditer(norm_line):  # "200레벨 이상 260레벨 미만"처럼 한 줄에 경계가 둘이면 모두 읽습니다
            if not 1 <= int(m.group(1)) <= 300:
                continue
            n, word = int(m.group(1)), m.group(2)
            if word in ("이상", "초과"):
                n = n if word == "이상" else n + 1
                lo = n if lo is None else min(lo, n)  # 같은 쪽 경계가 여럿이면 느슨한 쪽(놓치는 쪽이 안전)
            else:
                n = n if word == "이하" else n - 1
                hi = n if hi is None else max(hi, n)
    if lo is not None and hi is not None and lo > hi:
        return None, None  # 앞뒤가 맞지 않는 경계는 읽지 않습니다
    return lo, hi


def extract_event(ev: dict, rules: dict | None = None) -> dict:
    """공지 제목·본문에서 유형, 참여 조건, 보상을 규칙으로 뽑습니다. 규칙이 없으면 보상은 비고 유형은 null입니다."""
    rules = clean_rules(rules)
    title = str(ev.get("title") or "")
    ntitle = _norm(title)
    matched = [t for t in rules["types"] if any(_norm(p) in ntitle for p in t["title_patterns"])]
    etype = matched[0] if matched else None  # 유형 표시는 첫 유형, 조건은 맞은 모든 유형의 것을 합칩니다
    pcroom = any(t["condition"]["pcroom"] for t in matched)
    worlds = []
    for t in matched:
        worlds += [w for w in t["condition"]["worlds"] if w not in worlds]
    level_min = level_max = None

    # 줄 정리: 공백 정규화, 같은 줄 중복 제거, 구분선 제거
    lines, seen = [], set()
    for raw in str(ev.get("text") or "").splitlines():
        line = re.sub(r"\s+", " ", raw).strip()
        n = _norm(line)
        if n and n not in seen and re.search(r"\w", n):
            seen.add(n)
            lines.append((line, n))

    compiled = _compile_rewards(rules)
    found: dict[str, dict] = {}
    other = 0
    meaningful = 0
    in_shop = in_reward = False
    cond_left = 0  # '참여 대상' 제목 뒤로 아직 조건으로 읽을 줄 수
    for i, (line, n) in enumerate(lines):
        in_cond = cond_left > 0
        cond_left = max(0, cond_left - 1)
        if n.endswith(SHOP_HEADER_ENDING):
            in_shop = True
            continue
        if n in SHOP_END_HEADERS or n.endswith(SHOP_END_ENDINGS):
            in_shop = False
        if in_shop:
            continue
        heading = is_heading(line)
        if (heading and in_cond and not n.endswith(REWARD_HEADING_ENDINGS)  # "…보상"으로 끝나는 줄은 제목으로 남아 구간을 끝냅니다
                and (_level_bounds(n) != (None, None) or "챌린저스" in n or _PCROOM_HEADING_RE.search(n))):
            heading = False  # 조건 구간 안의 "Lv.200 이상 캐릭터 대상"·"프리미엄 PC방 전용 이벤트" 같은 줄은 제목이 아니라 조건입니다
        if heading:  # 제목성 줄이 구간을 바꿉니다: '참여 대상' 뒤 몇 줄은 조건 구간, '…보상' 뒤는 보상 구간
            cond_left = COND_SECTION_LINES if n.endswith(COND_HEADING_ENDINGS) else 0
            in_reward = n.endswith(REWARD_HEADING_ENDINGS)
        title_like = len(n) >= 2 and (n in ntitle or (len(ntitle) >= 3 and ntitle in n))
        if not heading and not title_like:
            meaningful += 1
        sentence = line.startswith("※") or line.endswith(SENTENCE_ENDINGS)
        # 안내 문장은 보상 이름으로 읽지 않습니다. 단 매칭된 보상 이름 바로 뒤에 수량("n개"·"x n")이 읽힐 때만 지급 문장이라 인정합니다
        hit = _match_reward(n, compiled)
        count = _count_after_name(n[hit[1].end():]) if hit else None
        # 단 keep_line 효과형 보상(할인·획득 증가)은 ※ 줄이 아니고 같은 줄에 "n배"·"n%"가 있으면 서술형이어도 인정합니다(원문 줄을 표시)
        if hit and sentence and count is None and not (hit[0]["keep_line"] and _EFFECT_RE.search(n) and not line.startswith("※")):
            hit = None
        if hit:
            reward, m = hit
            if count is None and i + 1 < len(lines):
                count = _count_from(_COUNT_LINE_RES, lines[i + 1][1])
            entry = found.get(reward["key"])
            if entry is None:
                entry = found[reward["key"]] = {
                    "key": reward["key"], "name": line[:80] if reward["keep_line"] else reward["name"],
                    "area": reward["area"], "use": reward["use"], "count": None, "counts": [],
                    "level_range": reward["level_range"]}
            if count is not None:
                entry["counts"].append(count)  # 줄마다 따로 기록(같은 값이 반복돼도)
            continue
        # 참여 조건: '참여 대상' 제목 바로 다음 몇 줄, 또는 같은 줄에 "참여 대상·조건"이 있는 줄에서만 읽습니다.
        # 보상·안내 문구("달성 시", "1단계", "※", "보너스", "효과", "경험치")와 일부 콘텐츠 조건("보스", "모드", "미션")은 제외.
        # 놓치는 쪽이 안전합니다(조건은 이벤트 전체를 빼므로)
        if (not heading and (in_cond or any(phrase in n for phrase in COND_PHRASES)) and not n.endswith("보상")
                and not any(word in n for word in COND_SKIP_WORDS) and not _has_si_phrase(line)):
            lo, hi = _level_bounds(n)
            level_min = lo if level_min is None else level_min
            level_max = hi if level_max is None else level_max
            wm = _WORLD_TEXT_RE.search(n)
            if wm and wm.group(1) not in worlds:
                worlds.append(wm.group(1))
            if _PCROOM_TEXT_RE.search(n):
                pcroom = True
        # 사전에 없는 보상으로 보이는 줄(대략): 보상 구간 안의 짧은 명사구만 셉니다
        if (in_reward and not heading and not sentence and not title_like and len(n) >= 5 and len(line) <= 40
                and not line.startswith("(") and not any(word in n for word in OTHER_SKIP_WORDS)):
            other += 1
    if level_min is not None and level_max is not None and level_min > level_max:
        level_min = level_max = None  # 서로 다른 줄에서 읽은 경계가 맞지 않으면 어느 쪽도 믿지 않습니다
    for entry in found.values():
        # 수량이 한 줄에서만 확인되면 count, 여러 줄(단계별)이면 count는 null이고 counts에 줄 순서대로 둡니다
        entry["count"] = entry["counts"][0] if len(entry["counts"]) == 1 else None
    return {
        "type": {"id": etype["id"], "name": etype["name"]} if etype else None,
        "conditions": {"pcroom": pcroom, "worlds": worlds, "level_min": level_min, "level_max": level_max},
        "rewards": list(found.values()),
        "other_rewards": other,
        "text_poor": meaningful < TEXT_POOR_LINES or bool(etype and etype["text_poor_note"]),
    }


def reward_label(reward: dict) -> str:
    """"이름 ×n"(수량이 확정), "이름 3·2개(단계별)"(여러 줄에서 다른 수량), 수량을 모르면 이름만."""
    count, counts = reward.get("count"), _list(reward.get("counts"))
    if isinstance(count, int) and count > 0:
        return f"{reward['name']} ×{count:,}"
    steps = [c for c in counts if isinstance(c, int) and c > 0]
    if len(steps) > 1:
        return f"{reward['name']} {'·'.join(f'{c:,}' for c in steps)}개(단계별)"
    return reward["name"]


def reward_usable(reward: dict, level) -> bool:
    """보상의 사용 가능 레벨 구간(level_range)에 캐릭터 레벨이 드는지. 구간이나 레벨을 모르면 쓸 수 있다고 봅니다."""
    lr = reward.get("level_range")
    if not lr or not _number(level) or level <= 0:
        return True
    return lr[0] <= level <= lr[1]


def eligible(ev: dict, character: dict, settings: dict | None = None) -> tuple[bool, str]:
    """이 캐릭터가 이벤트 참여 대상인지와 아니라면 이유. 월드·이벤트 레벨·프리미엄 PC방 순으로 봅니다.
    월드나 레벨을 모르면 그 조건은 따지지 않습니다. 보상별 레벨 구간은 여기서 보지 않습니다(reward_usable)."""
    cond = _mapping(ev.get("conditions"))
    basic = _mapping(_mapping(character).get("basic"))
    worlds = _text_list(cond.get("worlds"))
    world = basic.get("world_name")
    if worlds and isinstance(world, str) and world and not any(world.startswith(w) for w in worlds):
        return False, f"{'·'.join(worlds)} 월드 전용"
    level = basic.get("character_level")
    lo, hi = cond.get("level_min"), cond.get("level_max")
    if _number(level) and level > 0:
        if _number(lo) and level < lo or _number(hi) and level > hi:
            if _number(lo) and _number(hi):
                return False, f"Lv.{lo}~{hi}만 참여 가능"
            return False, f"Lv.{lo} 이상만 참여 가능" if _number(lo) else f"Lv.{hi} 이하만 참여 가능"
    if cond.get("pcroom") is True and _mapping(settings).get("pcroom", True) is False:
        return False, "프리미엄 PC방 전용"
    return True, ""


def days_left(event: dict, now) -> float | None:
    end = parse_dt(event.get("date_event_end"))
    return None if end is None else (end - now).total_seconds() / 86400


def analyze_character(c: dict, account: dict | None = None) -> dict:
    """캐릭터의 성장 상태(무엇이 부족한지)를 정리합니다."""
    b = c.get("basic", {})
    level = b.get("character_level") or 0
    hist = c.get("history", [])

    # 최근 기록으로 하루 평균 경험치 증가(%) 추정
    exp_per_day = None
    if len(hist) >= 2:
        recent = hist[-8:]
        gained = 0.0
        for prev, cur in zip(recent, recent[1:]):
            if cur["level"] == prev["level"]:
                gained += cur["exp_rate"] - prev["exp_rate"]
            elif cur["level"] and prev["level"]:
                gained += (100 - prev["exp_rate"]) + cur["exp_rate"] + 100 * (cur["level"] - prev["level"] - 1)
        span = (date.fromisoformat(recent[-1]["date"]) - date.fromisoformat(recent[0]["date"])).days
        if span > 0:
            exp_per_day = gained / span

    symbols = c.get("symbol", [])
    symbol_todo = []
    for s in symbols:
        kind = s["symbol_name"].split(" : ")[0].strip()
        mx = MAX_SYMBOL.get(kind)
        if mx and s["symbol_level"] < mx:
            symbol_todo.append({"name": s["symbol_name"], "level": s["symbol_level"], "max": mx})

    hexa = c.get("hexamatrix", [])
    hexa_levels = [h["hexa_core_level"] for h in hexa]
    hexa_avg = sum(hexa_levels) / len(hexa_levels) if hexa_levels else 0
    low_cores = sorted(hexa, key=lambda h: h["hexa_core_level"])[:3]

    items = c.get("item", [])
    # 스타포스 강화가 가능한(1성 이상) 장비만 평균
    sf = [int(i["starforce"]) for i in items if str(i.get("starforce") or "").isdigit() and int(i["starforce"]) > 0]
    sf_avg = sum(sf) / len(sf) if sf else 0
    potential_parts = []
    for label, key in (("윗잠", "potential_option_grade"), ("에디", "additional_potential_option_grade")):
        counts = Counter(i.get(key) for i in items if isinstance(i, dict))
        grades = "·".join(f"{g} {counts[g]}" for g in GRADES if counts[g])
        if grades:
            potential_parts.append(f"{label} {grades}")

    account = _mapping(account)
    # 계정 정보(유니온·아티팩트·챔피언)는 수집 기준 캐릭터의 월드 것이라 월드가 다른 캐릭터에는 쓰지 않습니다
    # (web/js/calc/upgrade.js의 otherWorld와 같은 기준). 월드를 모르면(world_name이 문자열이 아니면) 그대로 씁니다.
    if isinstance(account.get("world_name"), str) and account["world_name"] != _mapping(b).get("world_name"):
        account = {}
    union_level = _mapping(account.get("union")).get("level")
    if not _number(union_level):
        union_level = _mapping(c.get("union")).get("union_level")
    artifact = _mapping(account.get("union_artifact"))
    artifact_ap = artifact.get("remain_ap")
    if type(artifact_ap) is not int:
        artifact_ap = None
    crystals_low = sum(
        1 for crystal in _list(artifact.get("crystals"))
        if isinstance(crystal, dict) and _number(crystal.get("level")) and crystal["level"] < CRYSTAL_MAX
    )
    champions_low = [
        {"name": champion["name"], "grade": champion["grade"]}
        for champion in _list(_mapping(account.get("union_champion")).get("champions"))
        if isinstance(champion, dict) and isinstance(champion.get("name"), str) and champion["name"]
        and isinstance(champion.get("grade"), str) and champion["grade"] and champion["grade"] != CHAMPION_MAX
    ]
    propensity = _mapping(c.get("propensity"))
    propensity_low = [
        {"name": name, "level": propensity[key]}
        for key, name in PROPENSITY_NAMES.items()
        if _number(propensity.get(key)) and propensity[key] < PROPENSITY_MAX
    ]
    inner_todo = []
    if artifact_ap is not None and artifact_ap > 0:
        inner_todo.append(f"유니온 아티팩트 남은 AP {artifact_ap} — 효과에 배분하세요")
    if crystals_low:
        inner_todo.append(f"아티팩트 크리스탈 {crystals_low}개가 {CRYSTAL_MAX}레벨 미만")
    if champions_low:
        names = ", ".join(f"{ch['name']} {ch['grade']}" for ch in champions_low[:3])
        if len(champions_low) > 3:
            names += f" 외 {len(champions_low) - 3}명"
        inner_todo.append(f"챔피언 {CHAMPION_MAX} 미만: {names}")
    if propensity_low:
        levels = ", ".join(f"{p['name']} {p['level']}/{PROPENSITY_MAX}" for p in propensity_low)
        inner_todo.append(f"성향 미완성: {levels}")

    return {
        "level": level,
        "exp_rate": float(b.get("character_exp_rate") or 0),
        "exp_per_day": exp_per_day,
        "days_to_next": (100 - float(b.get("character_exp_rate") or 0)) / exp_per_day
        if exp_per_day and exp_per_day > 0 else None,
        "symbol_todo": symbol_todo,
        "hexa_avg": hexa_avg,
        "hexa_count": len(hexa),
        "low_cores": low_cores,
        "starforce_avg": sf_avg,
        "potential_summary": " / ".join(potential_parts),
        "union_level": union_level,
        "artifact_ap": artifact_ap,
        "artifact_crystals_low": crystals_low,
        "champions_low": champions_low,
        "propensity_low": propensity_low,
        "inner_todo": inner_todo[:5],
    }


def _exp_status(a: dict) -> str:
    msg = f"Lv.{a['level']} ({a['exp_rate']:.1f}%)"
    if a["days_to_next"]:
        msg += f" — 지금 속도면 다음 레벨까지 약 {a['days_to_next']:.0f}일"
    return msg


def _starforce_status(a: dict) -> str:
    return f"장착 장비 평균 스타포스 {a['starforce_avg']:.1f}성"


def reasons_for(cat: str, a: dict, roster: list[dict]) -> tuple[int, str] | None:
    """카테고리가 이 캐릭터에게 얼마나 중요한지(점수)와 이유."""
    lv = a["level"]
    if cat == "exp":
        if lv >= 300:
            return None
        return (5 if lv >= 260 else 4), _exp_status(a) + ". 경험치 이벤트를 챙기면 레벨업이 빨라집니다."
    if cat == "burning":
        low = [r for r in roster if r["character_level"] < 260]
        if lv < 260:
            return 5, f"Lv.{lv}로 버닝 혜택을 받을 수 있는 구간입니다."
        if low:
            return 2, f"본캐는 해당 없지만, 260 미만 부캐 {len(low)}명을 키울 때 쓰기 좋습니다(유니온·링크 스킬)."
        return None
    if cat == "hexa":
        if lv < 260:
            return 1, "6차 전직(260) 이후에 의미가 커집니다."
        if a["hexa_count"] == 0:
            return 5, "아직 HEXA 코어가 없습니다. 6차 전직 후 솔 에르다를 모으면 성장 폭이 큽니다."
        if a["hexa_avg"] < HEXA_MAX:
            low = ", ".join(f"{h['hexa_core_name']} Lv.{h['hexa_core_level']}" for h in a["low_cores"])
            return 5, f"HEXA 코어 평균 Lv.{a['hexa_avg']:.1f}/30. 낮은 코어: {low}"
        return None
    if cat == "symbol":
        if not a["symbol_todo"]:
            return None
        todo = ", ".join(f"{s['name'].split(' : ')[-1]} {s['level']}/{s['max']}" for s in a["symbol_todo"][:4])
        return 4, f"미완성 심볼 {len(a['symbol_todo'])}개: {todo}"
    if cat == "enhance":
        return 3, f"{_starforce_status(a)}. 강화 할인·확률 이벤트 때 몰아서 강화하세요."
    if cat == "meso":
        return 2, "메소·재화는 강화와 HEXA 성장에 모두 쓰입니다."
    if cat == "boss":
        return 3, "보스 관련 보상으로 장비·재화를 얻을 수 있습니다."
    if cat == "union":
        details = []
        if a.get("artifact_ap") is not None and a["artifact_ap"] > 0:
            details.append(f"아티팩트 남은 AP {a['artifact_ap']}")
        if a.get("artifact_crystals_low", 0) > 0:
            details.append(f"크리스탈 {CRYSTAL_MAX}레벨 미만 {a['artifact_crystals_low']}개")
        if a.get("champions_low"):
            details.append(f"챔피언 {CHAMPION_MAX} 미만 {len(a['champions_low'])}명")
        if details:
            prefix = f"유니온 Lv.{a['union_level']}. " if a["union_level"] is not None else "유니온 성장 보상. "
            return 3, prefix + ", ".join(details)
        return 2, f"유니온 Lv.{a['union_level']}." if a["union_level"] else "유니온 성장 보상."
    if cat == "daily":
        msg = "접속·출석만으로 받는 보상 — 손이 적게 가니 놓치지 마세요."
        if a.get("propensity_low"):
            levels = ", ".join(f"{p['name']} {p['level']}/{PROPENSITY_MAX}" for p in a["propensity_low"][:3])
            msg += f" 성향 미완성: {levels}"
        return 2, msg
    if cat == "cash":
        return 0, "꾸미기/한정 아이템 위주 — 성장과는 큰 관련이 없습니다."
    return None


def area_state(area: str, a: dict, roster: list[dict]) -> tuple[int, str] | None:
    """보상 분야가 이 캐릭터에게 얼마나 중요한지(점수)와 캐릭터 상태 문구. 쓸모가 없으면 None."""
    if area == "exp":
        if a["level"] >= 300:
            return None
        return (5 if a["level"] >= 260 else 4), _exp_status(a)
    if area == "starforce":
        return 3, _starforce_status(a)
    if area == "potential":
        return 3, f"장비 잠재능력: {a['potential_summary']}" if a.get("potential_summary") else "장비 잠재능력 정보 없음"
    cat = AREA_CATEGORY.get(area)
    r = reasons_for(cat, a, roster) if cat else None
    return r if r and r[0] > 0 else None


def reward_recommendation(rewards: list[dict], a: dict, roster: list[dict]) -> tuple[int, str, str, list[str]] | None:
    """이 캐릭터가 쓸 수 있는 보상에서 (점수, reason, 분류 이름, 보상 문자열 목록)을 만듭니다. 쓸 만한 보상이 없으면 None."""
    usable = [r for r in rewards if reward_usable(r, a["level"]) and r["area"] in GROWTH_AREAS]
    states = {}
    for area in GROWTH_AREAS:
        in_area = [r for r in usable if r["area"] == area]
        state = area_state(area, a, roster) if in_area else None
        if state:
            states[area] = (state, in_area)
    if not states:
        return None
    # 점수가 높은 분야, 같으면 수량이 확인된 보상(단계별 수량 포함)이 있는 분야, 그래도 같으면 GROWTH_AREAS 순서
    best = max(states, key=lambda ar: (states[ar][0][0], any(r["count"] or r["counts"] for r in states[ar][1]), -GROWTH_AREAS.index(ar)))
    (score, status), in_area = states[best]
    # 대표 보상: 이 캐릭터 레벨 구간용 보상, 수량이 확인된 보상 순
    lead = max(in_area, key=lambda r: (bool(r["level_range"]), bool(r["count"]), bool(r["counts"])))
    others = sum(len(v[1]) for v in states.values()) - 1
    head = reward_label(lead) + (f" 외 {others}종" if others else "")
    reason = f"{head} → {lead['use'].rstrip('.')}. {status}" if lead["use"] else f"{head}. {status}"
    if not reason.endswith("."):
        reason += "."
    # 보상 목록: 이유에 쓴 분야의 대표 보상이 맨 앞, 그다음 같은 분야, 나머지는 점수 높은 분야 순
    ordered = [best] + sorted((ar for ar in states if ar != best), key=lambda ar: (-states[ar][0][0], GROWTH_AREAS.index(ar)))
    labels = [reward_label(r) for r in [lead] + [r for r in in_area if r is not lead]]
    labels += [reward_label(r) for ar in ordered[1:] for r in states[ar][1]]
    labels = labels[:REWARD_LIMIT]
    bonus = 1 if any(r["count"] for ar in states for r in states[ar][1]) else 0
    return score + bonus, reason, CATEGORY_NAMES[AREA_CATEGORY[best]], labels


def build_guide(events: list[dict], characters: list[dict], roster: list[dict], account: dict | None = None,
                settings: dict | None = None, rules: dict | None = None) -> dict:
    """settings: {"pcroom": 프리미엄 PC방 이용 여부(기본 True)}, rules: 이벤트 규칙(없으면 web/rules/event_rules.json)"""
    now = now_kst()
    rules = clean_rules(rules) if rules is not None else load_rules()
    for ev in events:
        ev["categories"] = classify(ev)
        ev["category_names"] = [CATEGORY_NAMES[c] for c in ev["categories"]]
        ev.update(extract_event(ev, rules))
        if ev["rewards"]:
            growth_first = sorted(ev["rewards"], key=lambda r: GROWTH_AREAS.index(r["area"]) if r["area"] in GROWTH_AREAS else 99)
            ev["highlights"] = [reward_label(r) for r in growth_first][:HIGHLIGHT_LIMIT]
        else:
            ev["highlights"] = highlights(ev, ev["categories"])
        dl = days_left(ev, now)
        ev["days_left"] = round(dl, 1) if dl is not None else None
        start = parse_dt(ev.get("date_event_start"))
        ev["upcoming"] = bool(start and start > now)

    # 참여 대상 판정: 대상이 아닌 캐릭터에게는 그 이벤트를 추천하지 않습니다
    verdicts = {}
    for ev in events:
        for c in characters:
            verdicts[(ev["notice_id"], c["basic"]["character_name"])] = eligible(ev, c, settings)
        if characters:
            ok_names = [c["basic"]["character_name"] for c in characters if verdicts[(ev["notice_id"], c["basic"]["character_name"])][0]]
            ev["eligible_characters"] = ok_names
            whys = Counter(v[1] for (nid, _), v in verdicts.items() if nid == ev["notice_id"] and not v[0])
            ev["ineligible_reason"] = "" if ok_names or not whys else whys.most_common(1)[0][0]

    guides = {}
    for c in characters:
        name = c["basic"]["character_name"]
        a = analyze_character(c, account)
        recs = []
        for ev in events:
            if not verdicts[(ev["notice_id"], name)][0]:
                continue
            rec = reward_recommendation(ev["rewards"], a, roster) if any(r["area"] in GROWTH_AREAS for r in ev["rewards"]) else None
            if rec:
                score, reason, category, rewards = rec
            elif any(r["area"] in GROWTH_AREAS for r in ev["rewards"]):
                continue  # 보상은 있지만 이 캐릭터에게는 쓸모가 없음(레벨 구간 밖, 만렙 등)
            else:
                relevant = []
                for cat in ev["categories"]:
                    r = reasons_for(cat, a, roster)
                    if r and r[0] > 0:
                        relevant.append((r[0], cat, r[1]))
                if not relevant:
                    continue
                relevant.sort(key=lambda x: -x[0])
                best = relevant[0]
                score, reason, category = best[0], best[2], CATEGORY_NAMES[best[1]]
                # 이 캐릭터에게 필요한 분야의 보상 문구
                rewards = highlights(ev, [cat for _, cat, _ in relevant[:2]], limit=4, max_len=40)
            if ev["days_left"] is not None and ev["days_left"] <= 3 and not ev["upcoming"]:
                score += 1  # 곧 끝나는 이벤트 우선
            if ev["text_poor"]:
                reason += TEXT_POOR_NOTE
            recs.append({
                "notice_id": ev["notice_id"], "title": ev["title"], "url": ev["url"],
                "score": score, "category": category, "reason": reason, "rewards": rewards,
                "days_left": ev["days_left"], "upcoming": ev["upcoming"],
            })
        recs.sort(key=lambda r: (-r["score"], r["days_left"] if r["days_left"] is not None else 999))
        guides[name] = {"analysis": a, "recommendations": recs}
    return guides
