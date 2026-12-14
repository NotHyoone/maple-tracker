"""잠재능력 옵션 확률표 수집 (수동 실행 도구).

넥슨 공식 확률 공개 페이지의 '확률 검색'(잠재능력 재설정/블랙 큐브, 에디셔널 잠재능력 재설정)에서
내 캐릭터들이 착용한 장비의 (부위, 레벨) 조합에 해당하는 줄별 옵션 확률을 받아 web/rules/potential.json 에 저장합니다.

  python -m collector.fetch_potential

장비를 바꿨을 때만 다시 실행하면 됩니다. 요청 사이에 1초씩 쉽니다.
공식 페이지에 표가 아예 없는 조합(응답 원문이 정상 조각이고 표를 0개 읽음)은 potential.json 의 unavailable 에 기록하고 다시 받지 않습니다.
빈 본문·전체 문서(점검·오류 페이지)·표 마크업 변경, 또는 한 번에 요청한 장비 조합(부위·레벨)이 2개 이상인데 정상 표를 하나도 받지 못한 경우(일괄 장애)는 기록하지 않습니다.
사이트를 만들 때마다 collector.main 이 표가 없는 장비 조합을 로그로 경고합니다(warn_missing).
이미 받은 (종류, 등급, 부위, 레벨) 표는 다시 받지 않으므로, 출력의 fetched 는 마지막 실행 날짜일 뿐
모든 표를 그날 받았다는 뜻은 아닙니다. 공식 확률이 바뀌면 potential.json 을 지우고 다시 받으세요.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

from .util import DATA, ROOT, now_kst, read_json

URL = "https://maplestory.nexon.com/Guide/OtherProbability/cube/GetSearchProbList"
REFERER = "https://maplestory.nexon.com/Guide/OtherProbability/cube/black"
CUBES = {"main": "5062010", "additional": "5062500"}  # 잠재능력 재설정/블랙 큐브, 에디셔널 잠재능력 재설정
GRADES = {"rare": 1, "epic": 2, "unique": 3, "legendary": 4}  # 공식 확률 검색의 등급 코드
# 공식 확률 검색의 부위 코드
PARTS = {"무기": 1, "엠블렘": 2, "보조무기": 3, "방패": 5, "모자": 6, "상의": 7, "한벌옷": 8, "하의": 9,
         "신발": 10, "장갑": 11, "망토": 12, "벨트": 13, "어깨장식": 14, "얼굴장식": 15, "눈장식": 16,
         "귀고리": 17, "반지": 18, "펜던트": 19, "기계 심장": 20}
OUT = ROOT / "web" / "rules" / "potential.json"


def part_code(item: dict) -> int | None:
    for key in (item.get("item_equipment_part"), re.sub(r"\d+$", "", item.get("item_equipment_slot") or "")):
        if key in PARTS:
            return PARTS[key]
    return None


def parse_tables(page: str) -> list[list[list]]:
    """[[줄1 옵션들], [줄2], [줄3]], 옵션 = [이름, 확률(0~1)]"""
    lines = []
    for t in re.findall(r"<table.*?</table>", page, re.S | re.I):
        rows = []
        for tr in re.findall(r"<tr.*?</tr>", t, re.S | re.I):
            cells = [" ".join(html.unescape(re.sub(r"<[^>]+>", " ", c)).split())
                     for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S | re.I)]
            if len(cells) == 2 and cells[1].endswith("%"):
                rows.append([cells[0], round(float(cells[1].rstrip("%")) / 100, 10)])
        if rows:
            lines.append(rows)
    return lines


def fetch_raw(cube: str, grade: int, part: int, level: int) -> str:
    """공식 확률 검색 응답 원문(XHR용 HTML 조각)을 돌려줍니다."""
    data = urllib.parse.urlencode({"nCubeItemID": cube, "nGrade": grade, "nPartsType": part, "nReqLev": level}).encode()
    req = urllib.request.Request(URL, data=data, headers={
        "User-Agent": "Mozilla/5.0 (maple-tracker)", "Referer": REFERER, "X-Requested-With": "XMLHttpRequest"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def classify_page(raw: str) -> tuple[list, str]:
    """응답 원문을 (표 목록, 분류)로 나눕니다. 분류는 다음 중 하나입니다.

    - "bad": 형식 이상. 본문이 비었거나, 전체 문서(<html·<body, 점검·오류 페이지로 봄)이거나,
      <table 이 있는데 표를 0개 읽음(마크업 변경). 기록하지 않고 다음에 다시 시도합니다.
    - "none": 위에 해당하지 않으면서 표가 0개 (공식 페이지에 표가 없다는 후보).
    - "ok": 표를 1개 이상 읽음. 줄이 3개가 아니면 호출부가 형식 이상으로 처리합니다.
    """
    if not raw or not raw.strip() or re.search(r"<html|<body", raw, re.I):
        return [], "bad"
    lines = parse_tables(raw)
    if lines:
        return lines, "ok"
    return [], "bad" if re.search(r"<table", raw, re.I) else "none"


def fetch(cube: str, grade: int, part: int, level: int) -> list:
    return parse_tables(fetch_raw(cube, grade, part, level))


def combos_from_items(chars) -> set[tuple[int, int]]:
    """캐릭터 목록(각각 'item' 장비 목록 포함)에서 (부위코드, 레벨) 조합을 모읍니다. 레벨은 250까지만 씁니다."""
    combos = set()
    for c in chars:
        for it in (c or {}).get("item") or []:
            code, lv = part_code(it), it.get("item_level") or 0
            if code and lv:
                combos.add((code, min(int(lv), 250)))
    return combos


def wanted_combos() -> set[tuple[int, int]]:
    return combos_from_items(read_json(f, {}) for f in (DATA / "characters").glob("*/latest.json"))


def missing_combos(potential: dict, combos) -> list[dict]:
    """표가 하나라도 없는 (부위코드, 레벨)마다 {part, level, missing: ["cube|grade", ...]}.

    CUBES x GRADES 전체가 대상이고, index 에 있거나 unavailable(공식 페이지에 표가 없는 조합)에 기록된 표는 뺍니다.
    """
    index = potential.get("index") or {}
    unavailable = set(potential.get("unavailable") or [])
    out = []
    for part, lv in sorted({(p, min(int(lv), 250)) for p, lv in combos}):
        missing = [f"{c}|{g}" for c in CUBES for g in GRADES
                   if (key := f"{c}|{g}|{part}|{lv}") not in index and key not in unavailable]
        if missing:
            out.append({"part": part, "level": lv, "missing": missing})
    return out


def github_escape(text: str) -> str:
    """GitHub 워크플로 명령 메시지 이스케이프"""
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def warn_missing(potential: dict, combos, out=print) -> list[dict]:
    """확률표가 없는 장비 조합을 한 줄로 경고합니다(없으면 출력 없음). 부위와 레벨만 쓰고 아이템 이름은 쓰지 않습니다."""
    missing = missing_combos(potential, combos)
    if not missing:
        return missing
    names = {code: name for name, code in PARTS.items()}
    where = ", ".join(f"{names.get(m['part']) or '부위' + str(m['part'])} Lv.{m['level']}" for m in missing)
    tables = sum(len(m["missing"]) for m in missing)
    msg = (f"확률표가 없는 장비 {len(missing)}조합(표 {tables}개): {where} "
           "→ python -m collector.fetch_potential 실행 후 커밋하세요")
    out(f"[potential] {msg}")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        out(f"::warning title=잠재 확률표 누락::{github_escape(msg)}")
    return missing


def main() -> int:
    old = read_json(OUT, {"tables": {}, "index": {}})
    tables, index = old.get("tables", {}), old.get("index", {})
    unavailable = set(old.get("unavailable") or [])
    combos = sorted(wanted_combos())
    todo = [(*m.split("|"), e["part"], e["level"]) for e in missing_combos(old, combos) for m in e["missing"]]
    print(f"[potential] 조합 {len(combos)}개, 새로 받을 표 {len(todo)}개")
    candidates = []  # "표 없음" 후보 (일괄 장애가 아닐 때만 unavailable 에 기록)
    received = 0  # 정상 표를 읽은 응답 수 (서비스가 정상이었다는 근거)
    for i, (cube, grade, part, lv) in enumerate(todo, 1):
        try:
            lines, kind = classify_page(fetch_raw(CUBES[cube], GRADES[grade], part, lv))
        except Exception as err:  # noqa: BLE001 - 하나 실패해도 나머지는 계속
            print(f"  실패 {cube} {grade} 부위{part} Lv.{lv}: {err}")
            continue
        if kind == "bad":
            print(f"  응답 형식 이상(빈 본문·전체 문서·표 마크업 변경), 기록하지 않음 {cube} {grade} 부위{part} Lv.{lv}")
            time.sleep(1)
            continue
        if kind == "none":  # 표를 0개 읽음: 공식 페이지에 이 조합의 표가 없는 후보
            candidates.append(f"{cube}|{grade}|{part}|{lv}")
            print(f"  공식 페이지에 표 없음 후보 {cube} {grade} 부위{part} Lv.{lv}")
            time.sleep(1)
            continue
        if len(lines) != 3:
            print(f"  표 형식이 예상과 다름 {cube} {grade} 부위{part} Lv.{lv}: {len(lines)}줄")
            continue
        received += 1
        h = hashlib.sha1(json.dumps(lines, ensure_ascii=False).encode()).hexdigest()[:12]
        tables[h] = lines
        index[f"{cube}|{grade}|{part}|{lv}"] = h
        print(f"  {i}/{len(todo)} {cube} {grade} 부위{part} Lv.{lv} → {h}")
        time.sleep(1)
    # 여러 장비 조합을 요청했는데 정상 표를 하나도 받지 못했으면 일괄 장애(점검·오류 응답)로 보고 기록하지 않는다
    # (실패가 섞여 있어도 같음). 조합이 하나뿐이면 그 장비에 정말 표가 없을 수 있어 기록한다.
    requested = {(part, lv) for _, _, part, lv in todo}
    if candidates and len(requested) >= 2 and received == 0:
        print(f"  정상 표를 하나도 받지 못해 '표 없음'을 기록하지 않음 (조합 {len(requested)}개·요청 {len(todo)}개, 점검 가능성, 다음 실행에서 다시 시도)")
    else:
        unavailable.update(candidates)
    out = {
        "_doc": "잠재능력 줄별 옵션 확률. index['cube|grade|부위코드|레벨'] → tables[해시] = [줄1, 줄2, 줄3], 줄 = [[옵션, 확률]]",
        "source": "넥슨 공식 확률 공개 '확률 검색' (maplestory.nexon.com/Guide/OtherProbability/cube/black, /addi)",
        "fetched": now_kst().date().isoformat(),
        "parts": PARTS,
        "tables": tables,
        "index": dict(sorted(index.items())),
        "unavailable": sorted(unavailable),
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"[potential] 저장: 표 {len(tables)}종, 조합 {len(index)}개 → {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
