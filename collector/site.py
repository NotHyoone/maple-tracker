"""정적 페이지 빌드: web/ 을 site/ 로 복사하고, 화면에 필요한 데이터를 site/data/app.json 으로 씁니다.

화면은 브라우저에서 JavaScript(web/js/)가 그립니다.
"""
from __future__ import annotations

import json
import shutil

from .history import load_all as history_all
from .util import DATA, ROOT, now_kst, read_json

WEB = ROOT / "web"
SITE = ROOT / "site"


def with_boss_defaults(c: dict, boss_defaults: dict[str, dict[str, int]] | None) -> dict:
    """캐릭터 데이터에 config의 보스 기본 프리셋을 boss_presets로 붙인 사본. 설정이 없으면 c 그대로(키 없음)"""
    defaults = (boss_defaults or {}).get((c.get("basic") or {}).get("character_name"))
    return {**c, "boss_presets": dict(defaults)} if defaults else c


def build(title: str, events: list[dict], updates: list[dict], characters: list[dict],
          roster: list[dict], guides: dict, collected_at: str | None = None,
          account: dict | None = None, boss_defaults: dict[str, dict[str, int]] | None = None) -> None:
    """boss_defaults: config.toml의 캐릭터별 보스 프리셋 첫 번호({이름: {item|ability|hyper_stat: 번호}}).
    화면의 기본 선택이 되도록 그 캐릭터의 boss_presets로 app.json에 넣습니다(숫자만, 설정이 없으면 키 없음)."""
    if SITE.exists():
        shutil.rmtree(SITE)
    shutil.copytree(WEB, SITE)
    payload = {
        "title": title,
        # 페이지에 보이는 '마지막 수집' 시각. --site-only 재빌드 때도 실제 수집 시각을 유지
        "generated_at": (collected_at or now_kst().isoformat())[:16],
        "events": events,
        "updates": updates,
        "roster": roster,
        "account": account or {},
        "characters": [with_boss_defaults(c, boss_defaults) for c in characters],
        "guides": guides,
        "observed_exp": read_json(DATA / "observed_exp.json", {}),
        "history": history_all(),
        "history_state": read_json(DATA / "history" / "state.json", {}),
    }
    out = SITE / "data" / "app.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[site] {SITE} 생성 (data/app.json {out.stat().st_size // 1024}KB)")
