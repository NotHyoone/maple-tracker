import { test } from "node:test";
import assert from "node:assert/strict";
import { powerTrend } from "../web/js/format.js";
import { characterPane } from "../web/js/render.js";

const day = (date, combat, boss, estimate) => ({
  date, combat_power: combat,
  ...(boss === undefined ? {} : { boss_combat_power: boss }),
  ...(estimate === undefined ? {} : { boss_power_estimate: estimate }),
});
const character = (history) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 280, character_class: "레테" },
  stat: { 전투력: "45,410,000" },
  history,
});
const render = (history) => characterPane(character(history), null, new Map(), 0);
const sparkSvg = /<svg class="spark"/;
const circles = (html) => [...html.matchAll(/<circle class="(sp-d|sp-e)"/g)].map((m) => m[1]);
const polylinePoints = (html) => html.match(/<polyline class="sp-l" points="([^"]*)"/)?.[1].split(" ") ?? [];

test("powerTrend: 숫자가 있으면 boss, 모두 null이면 fallback, 필드가 없으면 all", () => {
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null), day("2026-12-02", 2, 30), day("2026-12-03", 3)]),
    { mode: "boss", days: [{ date: "2026-12-02", value: 30, estimated: false }] });
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null), day("2026-12-02", 2, null)]), { mode: "fallback" });
  assert.deepEqual(powerTrend([day("2026-12-01", 1), day("2026-12-02", 2)]), { mode: "all" });
  for (const empty of [[], undefined, null]) assert.deepEqual(powerTrend(empty), { mode: "all" });
});

test("powerTrend: 숫자가 아닌 값은 보스 기록으로 세지 않음", () => {
  assert.deepEqual(powerTrend([day("2026-12-01", 1, "4000"), day("2026-12-02", 2, NaN)]), { mode: "fallback" });
  assert.deepEqual(powerTrend([null, day("2026-12-02", 2)]), { mode: "all" });
});

const headline = (html) => html.match(/<div><span>전투력<\/span><b>([^<]*) <span class="pw-note">\(([^)]*)\)<\/span><\/b><\/div>/)?.slice(1);

test("보스 세팅 기록이 있으면 그 값만으로 그래프를 그리고 헤드라인에 최근 측정을 표시", () => {
  const html = render([
    day("2026-11-26", 30_000_000, 34_210_000), day("2026-11-30", 20_000_000, null), day("2026-12-01", 25_000_000),
    day("2026-12-03", 31_230_000, 45_410_000), day("2026-12-04", 31_000_000),
  ]);
  assert.match(html, /<h3>전투력 추이 <span class="sub">보스 세팅 기준<\/span><\/h3>/);
  assert.match(html, sparkSvg);
  assert.equal(polylinePoints(html).length, 2); // 보스 기록 2일만 사용 (사냥 세팅 값 제외)
  assert.deepEqual(headline(html), ["4,540만", "12.03 측정"]);
  assert.doesNotMatch(html, /전체 기록을 표시|세팅 미확인/);
});

test("보스 세팅 기록이 1일뿐이면 그래프 대신 2일 이상 필요하다고 안내", () => {
  const html = render([day("2026-12-02", 30_000_000, null), day("2026-12-03", 31_230_000, 45_410_000), day("2026-12-04", 31_000_000)]);
  assert.match(html, /보스 세팅 기준/);
  assert.doesNotMatch(html, sparkSvg);
  assert.match(html, /보스 세팅 기록이 2일 이상 쌓이면 그래프가 표시됩니다/);
  assert.doesNotMatch(html, /기록이 쌓이면\(2일 이상\)/);
  assert.deepEqual(headline(html), ["4,540만", "12.03 측정"]);
});

test("필드는 있는데 숫자가 하루도 없으면 전체 기록 그래프와 안내, 헤드라인은 세팅 미확인", () => {
  const html = render([day("2026-12-02", 30_000_000, null), day("2026-12-03", 31_000_000, null), day("2026-12-04", 32_000_000)]);
  assert.match(html, /<h3>전투력 추이<\/h3>/);
  assert.doesNotMatch(html, /<span class="sub">[^<]* 세팅 기준/);
  assert.equal(polylinePoints(html).length, 3);
  assert.match(html, /보스 세팅으로 구분된 기록이 없어 전체 기록을 표시합니다/);
  assert.deepEqual(headline(html), ["4,540만", "세팅 미확인"]); // 현재 상태창 전투력(45,410,000)
});

test("필드가 전혀 없으면 기존과 똑같이 표시", () => {
  const html = render([day("2026-12-02", 30_000_000), day("2026-12-03", 31_000_000)]);
  assert.match(html, /<h3>전투력 추이<\/h3><svg class="spark"/);
  assert.equal(polylinePoints(html).length, 2);
  assert.doesNotMatch(html, /<span class="sub">[^<]* 세팅 기준|구분된 기록이 없어/);
  const single = render([day("2026-12-03", 31_000_000)]);
  assert.match(single, /<h3>전투력 추이<\/h3><p class="muted">기록이 쌓이면\(2일 이상\) 그래프가 표시됩니다\.<\/p>/);
  assert.doesNotThrow(() => render(undefined));
});

test("측정 날짜 값은 이스케이프", () => {
  const html = render([day("2026-12-02", 1, 100), { date: '<b>"12-03"</b>', combat_power: 2, boss_combat_power: 200 }]);
  assert.doesNotMatch(html, /<b>"/);
  assert.match(html, /\(2-\.3&quot; 측정\)/);
});

test("powerTrend: 측정값이 있으면 측정값, 없으면 계산값을 쓰고 계산값에 estimated 표시", () => {
  const trend = powerTrend([
    day("2026-12-01", 1, null, 31), day("2026-12-02", 2, 20, 99), day("2026-12-03", 3, null, null),
    day("2026-12-04", 4, null), day("2026-12-05", 5, null, 35), day("2026-12-06", 6, 30),
  ]);
  assert.deepEqual(trend, { mode: "boss", days: [
    { date: "2026-12-01", value: 31, estimated: true },
    { date: "2026-12-02", value: 20, estimated: false }, // 측정값이 있으면 계산값은 무시
    { date: "2026-12-05", value: 35, estimated: true },
    { date: "2026-12-06", value: 30, estimated: false },
  ] });
});

test("powerTrend: 계산값만 있어도 boss 모드, 계산값이 숫자가 아니면 fallback", () => {
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null, 31), day("2026-12-02", 2, null, 32)]),
    { mode: "boss", days: [{ date: "2026-12-01", value: 31, estimated: true }, { date: "2026-12-02", value: 32, estimated: true }] });
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null, null), day("2026-12-02", 2, null, "40")]), { mode: "fallback" });
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null, NaN)]), { mode: "fallback" });
});

test("측정과 계산이 섞이면 점마다 채운 원/빈 원, 안내, 헤드라인 종류(계산)", () => {
  const html = render([
    day("2026-12-01", 1, 40_000_000), day("2026-12-02", 2, null, 41_000_000), day("2026-12-03", 3, null, 42_000_000),
  ]);
  assert.deepEqual(circles(html), ["sp-d", "sp-e", "sp-e"]);
  assert.equal(polylinePoints(html).length, 3);
  assert.match(html, /빈 점은 계산값\(추정\)/);
  assert.deepEqual(headline(html), ["4,200만", "12.03 계산"]);
});

test("마지막이 측정값이면 측정 라벨, 계산값이 없으면 안내 없음", () => {
  const mixed = render([day("2026-12-01", 1, null, 41_000_000), day("2026-12-02", 2, 42_000_000)]);
  assert.deepEqual(circles(mixed), ["sp-e", "sp-d"]);
  assert.deepEqual(headline(mixed), ["4,200만", "12.02 측정"]);
  const measuredOnly = render([day("2026-12-01", 1, 40_000_000), day("2026-12-02", 2, 42_000_000)]);
  assert.deepEqual(circles(measuredOnly), ["sp-d", "sp-d"]);
  assert.doesNotMatch(measuredOnly, /빈 점|\(\d\d\.\d\d 계산\)/);
});

test("계산값만 있는 캐릭터도 보스 세팅 기준 그래프, 1일뿐이면 안내만", () => {
  const html = render([day("2026-12-01", 1, null, 41_000_000), day("2026-12-02", 2, null, 42_000_000), day("2026-12-03", 3, null)]);
  assert.match(html, /보스 세팅 기준/);
  assert.deepEqual(circles(html), ["sp-e", "sp-e"]);
  const one = render([day("2026-12-01", 1, null, 41_000_000), day("2026-12-02", 2, null)]);
  assert.doesNotMatch(one, sparkSvg);
  assert.match(one, /보스 세팅 기록이 2일 이상 쌓이면/);
  assert.deepEqual(headline(one), ["4,100만", "12.01 계산"]);
});

test("계산값 날짜도 이스케이프", () => {
  const html = render([day("2026-12-02", 1, null, 100), { date: '<b>"12-03"</b>', combat_power: 2, boss_combat_power: null, boss_power_estimate: 200 }]);
  assert.doesNotMatch(html, /<b>"/);
  assert.match(html, /\(2-\.3&quot; 계산\)/);
});

test("sparkline: 표시 배열을 주지 않으면 기존처럼 마지막 점만, 숫자가 아닌 값은 표시도 함께 건너뜀", async () => {
  const { sparkline } = await import("../web/js/render.js");
  assert.deepEqual(circles(sparkline([1, 2, 3])), ["sp-d"]);
  assert.deepEqual(circles(sparkline([1, null, 2, 3], undefined, [false, true, true, false])), ["sp-d", "sp-e", "sp-d"]);
  assert.match(sparkline([1], "없음", [true]), /<p class="muted">없음<\/p>/);
});
