import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildExpTable, remainingExp, dailyExpGain } from "../web/js/calc/level.js";
import { growthReq, symbolGoal, daysFor, parseSymbolName } from "../web/js/calc/symbol.js";
import { tableFor, hexaCost, hexaGoal } from "../web/js/calc/hexa.js";

const symbolRules = JSON.parse(readFileSync(new URL("../web/rules/symbol.json", import.meta.url)));
const hexaRules = JSON.parse(readFileSync(new URL("../web/rules/hexa.json", import.meta.url)));

test("심볼 성장치 공식이 넥슨 API 실측값과 일치", () => {
  // symbol_require_growth_count 실측 (2026-11-27)
  const measured = [["아케인심볼", 3, 20], ["아케인심볼", 19, 372], ["아케인심볼", 20, 411],
    ["어센틱심볼", 5, 325], ["어센틱심볼", 6, 444], ["어센틱심볼", 8, 736]];
  for (const [kind, lv, req] of measured) assert.equal(growthReq(symbolRules, kind, lv), req, `${kind} Lv.${lv}`);
});

test("그랜드 어센틱심볼: 실제 규칙의 레벨별 성장치와 누적값이 어센틱심볼과 일치", () => {
  const levels = Array.from({ length: 10 }, (_, i) => i + 1);
  const growth = levels.map((n) => growthReq(symbolRules, "그랜드 어센틱심볼", n));
  assert.deepEqual(growth, [29, 76, 141, 224, 325, 444, 581, 736, 909, 1100]);
  assert.equal(growth.reduce((sum, value) => sum + value, 0), 4565);
  assert.deepEqual(growth, levels.map((n) => growthReq(symbolRules, "어센틱심볼", n)));
});

test("symbolGoal: 그랜드 어센틱심볼 탈라하트 Lv.1→11 성장치와 강화 메소", () => {
  const goal = symbolGoal(symbolRules, { symbol_name: "그랜드 어센틱심볼 : 탈라하트", symbol_level: 1, symbol_growth_count: 0 }, 11);
  assert.equal(goal.growth, 4565);
  assert.equal(goal.meso, 16072800000);
});

test("symbolGoal: 모아둔 성장치 차감, 최대 레벨 제한, 성장치 미확인은 null", () => {
  assert.deepEqual(parseSymbolName("어센틱심볼 : 세르니움"), { kind: "어센틱심볼", region: "세르니움" });
  const r = symbolGoal(symbolRules, { symbol_name: "어센틱심볼 : 세르니움", symbol_level: 8, symbol_growth_count: 1710 }, 11);
  // 8→9: 736, 9→10: 909, 10→11: 1100 → 2745 - 1710
  assert.equal(r.growth, 2745 - 1710);
  const c = symbolRules.kinds["어센틱심볼"].cost_meso["세르니움"];
  assert.equal(r.meso, c[7] + c[8] + c[9]); // Lv.8→9, 9→10, 10→11
  // 성장치 공식이 없는 규칙에서도 메소 합산은 유지
  const rules = structuredClone(symbolRules);
  rules.kinds["그랜드 어센틱심볼"].growth = null;
  assert.equal(growthReq(rules, "그랜드 어센틱심볼", 1), null);
  const g = symbolGoal(rules, { symbol_name: "그랜드 어센틱심볼 : 탈라하트", symbol_level: 1, symbol_growth_count: 0 }, 3);
  assert.equal(g.growth, null);
  assert.equal(g.meso, 113600000 + 293300000);
  const capped = symbolGoal(symbolRules, { symbol_name: "아케인심볼 : 레헬른", symbol_level: 19, symbol_growth_count: 0 }, 25);
  assert.equal(capped.growth, 372); // 20에서 멈춤
  assert.equal(symbolGoal(symbolRules, { symbol_name: "아케인심볼 : 레헬른", symbol_level: 20 }, 20).done, true);
  // 이미 충분히 모았으면 0
  assert.equal(symbolGoal(symbolRules, { symbol_name: "어센틱심볼 : 세르니움", symbol_level: 8, symbol_growth_count: 5000 }, 9).growth, 0);
  assert.equal(daysFor(1035, 20), 52);
  assert.equal(daysFor(1035, 0), null);
});

test("레벨: 남은 경험치, 빠진 레벨 표시, 근사 여부", () => {
  const table = buildExpTable({ exp: { 251: 1000 } }, { 250: { required: 500 }, 252: 2000 });
  assert.deepEqual(remainingExp({ level: 250, exp: 100 }, 253, table), { remaining: 400 + 1000 + 2000, missing: [], approx: true });
  assert.deepEqual(remainingExp({ level: 250, exp: 100 }, 255, table).missing, [253, 254]);
  assert.equal(remainingExp({ level: 250, exp: 100 }, 255, table).remaining, null);
  assert.equal(remainingExp({ level: 251, exp: 0 }, 252, table).approx, false);
  assert.equal(remainingExp({ level: 260, exp: 0 }, 250, table).remaining, 0);
});

test("dailyExpGain: 레벨업 포함 기록", () => {
  const table = buildExpTable({ exp: { 250: 1000, 251: 2000 } });
  const h = [{ date: "2026-11-01", level: 250, exp: 200 }, { date: "2026-11-02", level: 250, exp: 700 },
    { date: "2026-11-04", level: 251, exp: 500 }];
  // 500 + (300 + 500) = 1300 / 3일
  assert.equal(dailyExpGain(h, table), 1300 / 3);
  assert.equal(dailyExpGain(h.slice(0, 1), table), null);
  assert.equal(dailyExpGain([{ date: "2026-11-01", level: 249, exp: 1 }, { date: "2026-11-02", level: 250, exp: 1 }], table), null);
});

test("HEXA: 이름별 표 우선, 없으면 종류별, 둘 다 없으면 null", () => {
  const fake = { max_level: 3,
    cores: { A: [{ sol_erda: 5, fragment: 100 }, { sol_erda: 1, fragment: 30 }, { sol_erda: 2, fragment: 40 }], B: null },
    cores_by_name: { special: { table: [{ sol_erda: 9, fragment: 9 }, { sol_erda: 9, fragment: 9 }, { sol_erda: 9, fragment: 9 }], source: "s" } } };
  assert.deepEqual(hexaCost(fake, { name: "x", type: "A" }, 1, 3), { sol_erda: 3, fragment: 70, source: null });
  assert.equal(hexaCost(fake, { name: "special", type: "B" }, 0, 1).sol_erda, 9);
  assert.equal(hexaCost(fake, { name: "y", type: "B" }, 0, 1), null);
  const g = hexaGoal(fake, [{ hexa_core_type: "A", hexa_core_level: 1, hexa_core_name: "x" },
    { hexa_core_type: "A", hexa_core_level: 3, hexa_core_name: "done" },
    { hexa_core_type: "B", hexa_core_level: 0, hexa_core_name: "y" }], 3);
  assert.equal(g.rows.length, 2);
  assert.equal(g.total, null);
  assert.deepEqual(g.partial, { sol_erda: 3, fragment: 70 });
  assert.deepEqual(g.unknownTypes, ["B"]);
});

test("HEXA 실제 표: 솔 야누스 누적값이 출처 페이지와 일치", () => {
  assert.deepEqual(hexaCost(hexaRules, { name: "솔 야누스", type: "공용 코어" }, 0, 30).sol_erda, 208);
  assert.deepEqual(hexaCost(hexaRules, { name: "솔 야누스", type: "공용 코어" }, 0, 20).fragment, 2916);
  assert.equal(hasRealTable("스킬 코어"), false);
});

function hasRealTable(type) { return hexaCost(hexaRules, { name: "?", type }, 0, 1) != null; }

test("HEXA 실제 표: 길이와 0→10/20/30 누적 재료", () => {
  const cases = [
    ["보이드 오리진", "스킬 코어", hexaRules.cores_by_suffix["오리진"].table, [[30, 680], [80, 2110], [150, 4500]]],
    ["?", "마스터리 코어", hexaRules.cores["마스터리 코어"], [[18, 342], [45, 1057], [83, 2252]]],
    ["?", "강화 코어", hexaRules.cores["강화 코어"], [[27, 513], [67, 1588], [123, 3383]]],
    ["솔 헤카테", "공용 코어", hexaRules.cores_by_name["솔 헤카테"].table, [[46, 903], [116, 2916], [208, 6268]]],
  ];
  for (const [name, type, table, totals] of cases) {
    assert.equal(table.length, 30, `${name}/${type}`);
    for (const [i, [sol_erda, fragment]] of totals.entries()) {
      const cost = hexaCost(hexaRules, { name, type }, 0, (i + 1) * 10);
      assert.deepEqual({ sol_erda: cost.sol_erda, fragment: cost.fragment }, { sol_erda, fragment }, `${name}/${type}: 0→${(i + 1) * 10}`);
    }
  }
  assert.deepEqual(hexaRules.cores_by_name["솔 헤카테"].table, hexaRules.cores_by_name["솔 야누스"].table);
  const origin = hexaCost(hexaRules, { name: "보이드 오리진", type: "스킬 코어" }, 1, 30);
  assert.deepEqual([origin.sol_erda, origin.fragment], [145, 4400]);
});

test("HEXA tableFor: 오리진 접미사와 등록된 어센트·세 번째 코어에 스킬 표를 적용하고 미확인 코어는 null", () => {
  assert.deepEqual(tableFor(hexaRules, { name: "보이드 오리진", type: "스킬 코어" }), {
    table: hexaRules.cores_by_suffix["오리진"].table,
    source: hexaRules.cores_by_suffix["오리진"].source,
  });
  assert.deepEqual(tableFor(hexaRules, { name: "앱솔루트 레인", type: "스킬 코어" }), {
    table: hexaRules.cores_by_suffix["오리진"].table,
    source: hexaRules.cores_by_name["앱솔루트 레인"].source,
  });
  const ascent = hexaCost(hexaRules, { name: "앱솔루트 레인", type: "스킬 코어" }, 0, 30);
  assert.deepEqual([ascent.sol_erda, ascent.fragment], [150, 4500]);
  const thirdCore = hexaRules.cores_by_name["오버로드 : 이터널 게이즈"];
  assert.equal(thirdCore.table.length, 30);
  assert.deepEqual(tableFor(hexaRules, { name: "오버로드 : 이터널 게이즈", type: "스킬 코어" }), {
    table: thirdCore.table,
    source: thirdCore.source,
  });
  for (const [level, sol_erda, fragment] of [[10, 27, 572], [20, 64, 1641], [30, 117, 3442]]) {
    const cost = hexaCost(hexaRules, { name: "오버로드 : 이터널 게이즈", type: "스킬 코어" }, 0, level);
    assert.deepEqual([cost.sol_erda, cost.fragment], [sol_erda, fragment], `오버로드 : 이터널 게이즈: 0→${level}`);
  }
  assert.equal(tableFor(hexaRules, { name: "프라이멀 퓨리 VI", type: "공용 코어" }), null);
  assert.equal(hexaRules.cores["스킬 코어"], null);
  assert.equal(hexaRules.cores["공용 코어"], null);
});

test("HEXA tableFor: 이름 → 첫 접미사 → 종류 우선순위와 종류별 출처", () => {
  const named = { table: [{ sol_erda: 1, fragment: 10 }], source: "name" };
  const suffix = { table: [{ sol_erda: 2, fragment: 20 }], source: "suffix" };
  const fake = { max_level: 1, source: "fallback",
    cores_by_name: { "보이드 오리진": named },
    cores_by_suffix: { "오리진": suffix, "리진": named },
    cores: { A: [{ sol_erda: 3, fragment: 30 }] }, cores_source: { A: "type" } };
  assert.deepEqual(tableFor(fake, { name: "보이드 오리진", type: "A" }), named);
  assert.deepEqual(tableFor(fake, { name: "다른 오리진", type: "A" }), suffix);
  assert.deepEqual(tableFor(fake, { name: "일반", type: "A" }), { table: fake.cores.A, source: "type" });
  delete fake.cores_source;
  assert.equal(tableFor(fake, { type: "A" }).source, "fallback");
  delete fake.source;
  assert.equal(tableFor(fake, { type: "A" }).source, null);
});
