"""넥슨 Open API (메이플스토리) 최소 클라이언트. 표준 라이브러리만 사용합니다."""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from . import util

BASE_URL = "https://open.api.nexon.com/maplestory/v1"
RETRY_STATUS = {429, 500, 502, 503, 504}


class NexonError(Exception):
    pass


class NexonQuotaError(NexonError):
    """하루 호출 한도 초과 (HTTP 429 + OPENAPI00007). 한도가 풀릴 때까지 더 호출해도 소용없음"""


class Client:
    def __init__(self, api_key: str | None = None, min_interval: float = 0.25,
                 daily_budget: int | None = None, usage_file: Path | None = None):
        self.api_key = api_key or os.environ.get("NEXON_API_KEY", "").strip()
        if not self.api_key:
            raise SystemExit(
                "NEXON_API_KEY 환경변수가 없습니다. GitHub 저장소의 "
                "Settings > Secrets and variables > Actions 에 등록하세요."
            )
        self.min_interval = min_interval  # 개발용 키는 초당 호출 수가 제한됩니다
        self._last_call = 0.0
        self.calls = 0
        self.quota_exceeded = False
        self.daily_budget = daily_budget
        self.usage_file = usage_file if usage_file is not None else util.DATA / "api_usage.json"
        self._usage_date = util.now_kst().date().isoformat()
        usage = util.read_json(self.usage_file, {})
        self.used_before = 0
        if isinstance(usage, dict) and usage.get("date") == self._usage_date:
            calls = usage.get("calls")
            if type(calls) is int and calls >= 0:
                self.used_before = calls

    def used_today(self) -> int:
        return self.used_before + self.calls

    def remaining(self) -> int:
        return self.daily_budget - self.used_today() if self.daily_budget is not None else 10**9

    def save_usage(self) -> None:
        today = util.now_kst().date().isoformat()
        calls = self.used_today() if today == self._usage_date else self.calls
        if self.quota_exceeded and self.daily_budget is not None:
            calls = max(calls, self.daily_budget)
        util.write_json(self.usage_file, {"date": today, "calls": calls})

    def get(self, path: str, **params) -> dict:
        params = {k: v for k, v in params.items() if v is not None}
        url = f"{BASE_URL}/{path.lstrip('/')}"
        if params:
            url += "?" + urllib.parse.urlencode(params)
        headers = {
            "x-nxopen-api-key": self.api_key,
            "accept": "application/json",
            "user-agent": "maple-tracker",
        }
        if self.quota_exceeded:
            raise NexonQuotaError(f"{path}: 오늘 호출 한도를 이미 넘었습니다")
        for attempt in range(4):
            wait = self.min_interval - (time.monotonic() - self._last_call)
            if wait > 0:
                time.sleep(wait)
            self._last_call = time.monotonic()
            self.calls += 1
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=30) as resp:
                    return json.load(resp)
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "replace")
                # 초당 제한일 수도 있어 한 번만 잠깐 기다렸다가 다시 시도하고, 그래도 같으면 한도 초과로 판단
                if e.code == 429 and "OPENAPI00007" in body:
                    if attempt == 0:
                        time.sleep(3)
                        continue
                    self.quota_exceeded = True
                    raise NexonQuotaError(f"HTTP 429 {path}: 호출 한도 초과") from None
                if e.code in RETRY_STATUS and attempt < 3:
                    time.sleep(1.5 * 2**attempt)
                    continue
                raise NexonError(f"HTTP {e.code} {path}: {body[:300]}") from None
            except (urllib.error.URLError, TimeoutError) as e:
                if attempt < 3:
                    time.sleep(1.5 * 2**attempt)
                    continue
                raise NexonError(f"{path}: {e}") from None
        raise NexonError(f"{path}: retries exhausted")
