import { test } from "node:test";
import assert from "node:assert/strict";
import { powerTrend } from "../web/js/format.js";
import { characterPane } from "../web/js/render.js";

const day = (date, combat, boss) => ({ date, combat_power: combat, ...(boss === undefined ? {} : { boss_combat_power: boss }) });
const character = (history) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 280, character_class: "레테" },
  stat: { 전투력: "45,410,000" },
  history,
});
const render = (history) => characterPane(character(history), null, new Map(), 0);
const sparkSvg = /<svg class="spark"/;
const polylinePoints = (html) => html.match(/<polyline class="sp-l" points="([^"]*)"/)?.[1].split(" ") ?? [];

test("powerTrend: 숫자가 있으면 boss, 모두 null이면 fallback, 필드가 없으면 all", () => {
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null), day("2026-12-02", 2, 30), day("2026-12-03", 3)]),
    { mode: "boss", days: [{ date: "2026-12-02", value: 30 }] });
  assert.deepEqual(powerTrend([day("2026-12-01", 1, null), day("2026-12-02", 2, null)]), { mode: "fallback" });
  assert.deepEqual(powerTrend([day("2026-12-01", 1), day("2026-12-02", 2)]), { mode: "all" });
  for (const empty of [[], undefined, null]) assert.deepEqual(powerTrend(empty), { mode: "all" });
});

test("powerTrend: 숫자가 아닌 값은 보스 기록으로 세지 않음", () => {
  assert.deepEqual(powerTrend([day("2026-12-01", 1, "4000"), day("2026-12-02", 2, NaN)]), { mode: "fallback" });
  assert.deepEqual(powerTrend([null, day("2026-12-02", 2)]), { mode: "all" });
});

test("보스 세팅 기록이 있으면 그 값만으로 그래프를 그리고 제목·최근 측정을 표시", () => {
  const html = render([
    day("2026-11-26", 30_000_000, 34_210_000), day("2026-11-30", 20_000_000, null), day("2026-12-01", 25_000_000),
    day("2026-12-03", 31_230_000, 45_410_000), day("2026-12-04", 31_000_000),
  ]);
  assert.match(html, /<h3>전투력 추이 <span class="sub">보스 세팅 기준<\/span><\/h3>/);
  assert.match(html, sparkSvg);
  assert.equal(polylinePoints(html).length, 2); // 보스 기록 2일만 사용 (사냥 세팅 값 제외)
  assert.match(html, /최근 측정 12\.03 · 4,540만/);
  assert.doesNotMatch(html, /전체 기록을 표시/);
  // 카드 위쪽의 현재 전투력은 그대로
  assert.match(html, /<span>전투력<\/span><b>4,540만<\/b>/);
});

test("보스 세팅 기록이 1일뿐이면 그래프 대신 2일 이상 필요하다고 안내", () => {
  const html = render([day("2026-12-02", 30_000_000, null), day("2026-12-03", 31_230_000, 45_410_000), day("2026-12-04", 31_000_000)]);
  assert.match(html, /보스 세팅 기준/);
  assert.doesNotMatch(html, sparkSvg);
  assert.match(html, /보스 세팅 기록이 2일 이상 쌓이면 그래프가 표시됩니다/);
  assert.doesNotMatch(html, /기록이 쌓이면\(2일 이상\)/);
  assert.match(html, /최근 측정 12\.03 · 4,540만/);
});

test("필드는 있는데 숫자가 하루도 없으면 전체 기록 그래프와 안내", () => {
  const html = render([day("2026-12-02", 30_000_000, null), day("2026-12-03", 31_000_000, null), day("2026-12-04", 32_000_000)]);
  assert.match(html, /<h3>전투력 추이<\/h3>/);
  assert.doesNotMatch(html, /보스 세팅 기준|최근 측정/);
  assert.equal(polylinePoints(html).length, 3);
  assert.match(html, /보스 세팅으로 측정된 기록이 없어 전체 기록을 표시합니다/);
});

test("필드가 전혀 없으면 기존과 똑같이 표시", () => {
  const html = render([day("2026-12-02", 30_000_000), day("2026-12-03", 31_000_000)]);
  assert.match(html, /<h3>전투력 추이<\/h3><svg class="spark"/);
  assert.equal(polylinePoints(html).length, 2);
  assert.doesNotMatch(html, /보스 세팅/);
  const single = render([day("2026-12-03", 31_000_000)]);
  assert.match(single, /<h3>전투력 추이<\/h3><p class="muted">기록이 쌓이면\(2일 이상\) 그래프가 표시됩니다\.<\/p>/);
  assert.doesNotThrow(() => render(undefined));
});

test("측정 날짜 값은 이스케이프", () => {
  const html = render([day("2026-12-02", 1, 100), { date: '<b>"12-03"</b>', combat_power: 2, boss_combat_power: 200 }]);
  assert.doesNotMatch(html, /<b>"/);
  assert.match(html, /최근 측정 2-\.3&quot; · 200/);
});
