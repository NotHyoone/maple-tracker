import { test } from "node:test";
import assert from "node:assert/strict";
import {
  esc, fmtNum, fmtSigned, fmtPct, fmtInt, fmtSmall, fmtDate, DAY, daysLeft, leftBadge, isEndingSoon, sparkPoints,
} from "../web/js/format.js";

const NOW = Date.parse("2026-11-27T12:00+09:00");

test("esc는 HTML 특수문자를 이스케이프", () => {
  assert.equal(esc(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  assert.equal(esc(null), "");
});

test("fmtNum은 유효숫자 3자리로 반올림해 단위 하나로 표시", () => {
  for (const [value, expected] of [
    [0, "0"], [999, "999"], [9999, "9,999"], [-500, "-500"], [999.5, "1,000"], [-999.5, "-1,000"],
    [10000, "1.00만"], [15900, "1.59만"], [15950, "1.60만"], [99999, "10.0만"], [123456, "12.3만"],
    [9995000, "1,000만"], [12345678, "1,230만"], [99995000, "1.00억"],
    [2436000000, "24.4억"], [1e8, "1.00억"], [1e9, "10.0억"], [103000000, "1.03억"], [1622964000, "16.2억"],
    [999500000000, "1.00조"], [2e12, "2.00조"], [109463084746746, "109조"], [1.5e15, "1,500조"], [1.5e16, "15,000조"],
    [-15900, "-1.59만"], ["2,436,000,000", "24.4억"], [null, "-"], [undefined, "-"], ["", "-"], ["abc", "-"],
  ]) {
    assert.equal(fmtNum(value), expected, String(value));
  }
});

test("fmtSigned는 디스코드와 같은 부호와 숫자 단위를 표시", () => {
  for (const [value, expected] of [
    [0, "+0"], [9999, "+9,999"], [10000, "+1.00만"], [15900, "+1.59만"], [15950, "+1.60만"],
    [99999, "+10.0만"], [9995000, "+1,000만"], [12345678, "+1,230만"], [99995000, "+1.00억"],
    [103000000, "+1.03억"], [-15900, "-1.59만"],
  ]) {
    assert.equal(fmtSigned(value), expected, String(value));
  }
  assert.equal(fmtSigned(-9999), "-9,999");
  assert.equal(fmtSigned(null), "-");
});

test("fmtPct는 스타포스와 잠재능력의 확률 표기를 유지", () => {
  const starforce = { floor: 0.0001 };
  assert.equal(fmtPct(0.9995, 2, starforce), "100%");
  assert.equal(fmtPct(0.00009, 2, starforce), "0.01% 미만");
  assert.equal(fmtPct(0.1234, 2, starforce), "12.34%");

  const potential = { floor: 0.00001 };
  assert.equal(fmtPct(0.9995, 3, potential), "100%");
  assert.equal(fmtPct(0.000009, 4, potential), "0.001% 미만");
  assert.equal(fmtPct(0.000123, 4, potential), "0.0123%");
  assert.equal(fmtPct(0.001, 3, potential), "0.100%");
  assert.equal(fmtPct(0), "0.00%");
});

test("fmtSmall은 100 미만에서 지정한 소수 자릿수를 표시", () => {
  assert.equal(fmtSmall(12, 2), "12.00");
  assert.equal(fmtSmall(99.9, 1), "99.9");
  assert.equal(fmtSmall(100, 2), "100");
  assert.equal(fmtSmall(1234.5, 1), "1,235");
  assert.equal(fmtSmall(null, 1), "-");
  assert.equal(fmtSmall("abc", 1), "-");
  assert.equal(fmtSmall(NaN, 1), "-");
});

test("DAY는 하루의 밀리초 수", () => {
  assert.equal(DAY, 86_400_000);
});

test("fmtInt는 반올림 없이 정확한 개수", () => {
  assert.equal(fmtInt(10573), "10,573");
  assert.equal(fmtInt(null), "-");
});

test("fmtDate는 기기 시간대와 무관하게 KST 문자열 그대로", () => {
  assert.equal(fmtDate("2026-11-26T10:00+09:00"), "11.26 10:00");
  assert.equal(fmtDate(null), "-");
});

test("daysLeft / leftBadge", () => {
  assert.equal(daysLeft("2026-11-30T12:00+09:00", NOW), 3);
  assert.equal(daysLeft(null, NOW), null);
  assert.deepEqual(leftBadge({ date_event_end: "2026-12-16T23:59+09:00" }, NOW), { text: "D-19", kind: "" });
  assert.deepEqual(leftBadge({ date_event_end: "2026-11-29T23:59+09:00" }, NOW), { text: "D-2", kind: "hot" });
  assert.deepEqual(leftBadge({ date_event_end: "2026-11-27T23:59+09:00" }, NOW), { text: "오늘 종료", kind: "hot" });
  assert.deepEqual(leftBadge({ date_event_start: "2026-12-01T10:00+09:00", date_event_end: "2026-12-30T23:59+09:00" }, NOW),
    { text: "12.01 10:00 시작", kind: "new" });
});

test("isEndingSoon은 이미 끝났거나 예정인 이벤트를 제외", () => {
  assert.equal(isEndingSoon({ date_event_end: "2026-11-29T23:59+09:00" }, NOW), true);
  assert.equal(isEndingSoon({ date_event_end: "2026-11-26T23:59+09:00" }, NOW), false);
  assert.equal(isEndingSoon({ date_event_start: "2026-11-28T10:00+09:00", date_event_end: "2026-11-29T23:59+09:00" }, NOW), false);
});

test("sparkPoints", () => {
  assert.equal(sparkPoints([5]), null);
  assert.equal(sparkPoints([null, 3]), null);
  const p = sparkPoints([1, 2, 3]);
  assert.equal(p.length, 3);
  assert.deepEqual(p[0], [6, 54]);
  assert.deepEqual(p[2], [294, 6]);
  assert.equal(sparkPoints([7, 7]).length, 2); // 값이 같아도 0으로 나누지 않음
});
