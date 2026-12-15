// 표시용 포맷/시간 계산 — DOM에 의존하지 않는 순수 함수 (node:test로 테스트)

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const NUMBER_UNITS = [[12, "조"], [8, "억"], [4, "만"]];

export function fmtNum(v) {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  if (v == null || v === "" || !Number.isFinite(n)) return "-";
  const magnitude = Math.abs(n);
  // 정수로 반올림한 값으로 1만 미만인지, 0인지만 판단한다. 1만 이상은 원래 값을 그대로 쓴다.
  const rounded = Math.round(magnitude);
  const sign = n < 0 && rounded !== 0 ? "-" : "";
  if (rounded < 1e4) return sign + rounded.toLocaleString("ko-KR");

  // 단위로 나누기 전에 십진수의 네 번째 자리로 반올림한다.
  const [coefficient, power] = magnitude.toExponential().split("e");
  const digits = coefficient.replace(".", "");
  let exponent = Number(power);
  let significant = Number(digits.slice(0, 3).padEnd(3, "0"));
  if (digits.charAt(3) >= "5") significant += 1;
  if (significant === 1000) {
    significant = 100;
    exponent += 1;
  }

  const [unitExponent, unit] = NUMBER_UNITS.find(([p]) => exponent >= p);
  const places = 2 - (exponent - unitExponent);
  const amount = places > 0
    ? (significant / 10 ** places).toFixed(places)
    : (BigInt(significant) * 10n ** BigInt(-places)).toLocaleString("ko-KR");
  return `${sign}${amount}${unit}`;
}

export function fmtPct(ratio, digits = 2, { floor } = {}) {
  if (ratio === 0) return "0%"; // 정확히 0이면 "0.01% 미만" 같은 하한 표기를 쓰지 않는다
  if (ratio >= 0.9995) return "100%";
  if (floor != null && ratio < floor) return `${floor * 100}% 미만`;
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** 개수처럼 정확히 보여야 하는 정수: 10573 → "10,573" */
export function fmtInt(v) {
  const n = Math.round(Number(v));
  return v == null || !Number.isFinite(n) ? "-" : n.toLocaleString("ko-KR");
}

export function fmtSmall(v, digits) {
  if (!Number.isFinite(v)) return "-";
  return v >= 100 ? fmtInt(v) : v.toFixed(digits);
}

// 넥슨 API 시각은 이미 KST("2026-11-26T10:00+09:00")이므로 문자열에서 바로 꺼냄
// → 기기 시간대와 무관하게 한국시간으로 표시
export function fmtDate(s) {
  if (typeof s !== "string" || s.length < 16) return "-";
  return `${s.slice(5, 7)}.${s.slice(8, 10)} ${s.slice(11, 16)}`;
}

export const DAY = 864e5;

export function daysLeft(end, now = Date.now()) {
  const t = Date.parse(end ?? "");
  return Number.isNaN(t) ? null : (t - now) / DAY;
}

export function isUpcoming(start, now = Date.now()) {
  const t = Date.parse(start ?? "");
  return !Number.isNaN(t) && t > now;
}

/** 이벤트 남은 기간 배지 정보: {text, kind: 'new'|'hot'|''} 또는 null */
export function leftBadge(ev, now = Date.now()) {
  if (isUpcoming(ev.date_event_start, now)) return { text: `${fmtDate(ev.date_event_start)} 시작`, kind: "new" };
  const dl = daysLeft(ev.date_event_end, now);
  if (dl == null) return null;
  if (dl < 1) return { text: "오늘 종료", kind: "hot" };
  return { text: `D-${Math.floor(dl)}`, kind: dl <= 3 ? "hot" : "" };
}

export function isEndingSoon(ev, now = Date.now()) {
  const dl = daysLeft(ev.date_event_end, now);
  return dl != null && dl >= 0 && dl <= 3 && !isUpcoming(ev.date_event_start, now);
}

/** 스파크라인 좌표. 값이 2개 미만이면 null */
export function sparkPoints(values, w = 300, h = 60, pad = 6) {
  const vals = values.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (vals.length < 2) return null;
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  return vals.map((v, i) => [
    pad + (i * (w - 2 * pad)) / (vals.length - 1),
    h - pad - ((v - lo) / span) * (h - 2 * pad),
  ]);
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * 전투력 추이에 쓸 기록 선택. boss_combat_power는 보스 세팅으로 측정한 값(숫자), 보스 세팅이 아니었던 날은 null,
 * 키가 없으면 아직 확인하지 않은 날이다. boss_power_estimate는 null인 날에 계산한 보스 전투력(숫자, 계산 불가면 null)이다.
 * - 측정값이 숫자면 측정값, 아니면 계산값이 숫자일 때 계산값을 쓴다 (측정값이 있으면 언제나 측정값이 우선).
 *   숫자인 날이 있으면 {mode: "boss", days: [{date, value, estimated}]} (estimated는 계산값이면 true)
 * - 필드는 있는데 숫자가 하루도 없으면 {mode: "fallback"} (전체 기록 사용)
 * - 필드가 전혀 없으면 {mode: "all"} (기존 표시)
 */
export function powerTrend(history) {
  const hist = Array.isArray(history) ? history : [];
  const days = [];
  for (const h of hist) {
    if (isNum(h?.boss_combat_power)) days.push({ date: h.date, value: h.boss_combat_power, estimated: false });
    else if (isNum(h?.boss_power_estimate)) days.push({ date: h.date, value: h.boss_power_estimate, estimated: true });
  }
  if (days.length) return { mode: "boss", days };
  return { mode: hist.some((h) => h && "boss_combat_power" in h) ? "fallback" : "all" };
}
