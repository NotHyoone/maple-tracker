import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildExpTable, remainingExp, dailyExpGain } from "../web/js/calc/level.js";
import { growthReq, symbolGoal, daysFor, parseSymbolName } from "../web/js/calc/symbol.js";
import { tableFor, hexaCost, hexaGoal, withSlots } from "../web/js/calc/hexa.js";

const symbolRules = JSON.parse(readFileSync(new URL("../web/rules/symbol.json", import.meta.url)));
const hexaRules = JSON.parse(readFileSync(new URL("../web/rules/hexa.json", import.meta.url)));

test("심볼 성장치 공식이 넥슨 API 실측값과 일치", () => {
  // symbol_require_growth_count 실측 (2026-11-27)
  const measured = [["아케인심볼", 3, 20], ["아케인심볼", 19, 372], ["아케인심볼", 20, 411],
    ["어센틱심볼", 5, 325], ["어센틱심볼", 6, 444], ["어센틱심볼", 8, 736]];
  for (const [kind, lv, req] of measured) assert.equal(growthReq(symbolRules, kind, lv), req, `${kind} Lv.${lv}`);
});

test("심볼 규칙: 아케인심볼 인하 후 강화 메소와 일일 보상, 세르니움 강화 메소", () => {
  const { cost_meso, daily } = symbolRules.kinds["아케인심볼"];
  const expectedTotals = {
    "소멸의 여로": 176_729_000,
    "츄츄 아일랜드": 214_235_000,
    "레헬른": 251_741_000,
    "아르카나": 289_247_000,
    "모라스": 326_753_000,
    "에스페라": 364_259_000,
  };
  const sum = (costs) => costs.reduce((total, cost) => total + cost, 0);
  const totals = Object.fromEntries(Object.entries(cost_meso).map(([region, costs]) => [region, sum(costs)]));
  assert.deepEqual(totals, expectedTotals);
  assert.equal(sum(Object.values(totals)), 1_622_964_000);
  assert.equal(cost_meso["소멸의 여로"][9], 6_993_000); // Lv.10→11
  assert.deepEqual(daily, Object.fromEntries(Object.keys(expectedTotals).map((region) => [region, 40])));
  assert.equal(sum(symbolRules.kinds["어센틱심볼"].cost_meso["세르니움"]), 3_930_100_000);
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
  assert.equal(hasRealTable("스킬 코어"), true);
});

function hasRealTable(type) { return hexaCost(hexaRules, { name: "?", type }, 0, 1) != null; }

test("HEXA 실제 표: 길이와 0→10/20/30 누적 재료", () => {
  const cases = [
    ["오버로드 : 이터널 게이즈", "스킬 코어", hexaRules.cores["스킬 코어"], [[30, 680], [80, 2110], [150, 4500]]],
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
  const origin = hexaCost(hexaRules, { name: "오버로드 : 이터널 게이즈", type: "스킬 코어" }, 1, 30);
  assert.deepEqual([origin.sol_erda, origin.fragment], [145, 4400]);
});

test("HEXA withSlots: 종류별 API 순번을 새 객체에 붙이고 원본은 보존", () => {
  const cores = ["스킬 코어", "스킬 코어", "스킬 코어", "마스터리 코어", "공용 코어"]
    .map((hexa_core_type, i) => ({ hexa_core_type, hexa_core_name: `코어 ${i}`, hexa_core_level: i }));
  cores[0].slot = 99;
  const before = structuredClone(cores);
  const result = withSlots(cores);
  assert.deepEqual(result.map((c) => c.slot), [0, 1, 2, 0, 0]);
  assert.deepEqual(cores, before);
  result.forEach((c, i) => {
    assert.notEqual(c, cores[i]);
    assert.deepEqual(c, { ...cores[i], slot: [0, 1, 2, 0, 0][i] });
  });
  assert.deepEqual(withSlots([]), []);
});

test("HEXA 실제 표: 직업별 이름과 무관하게 슬롯별 재료를 적용", () => {
  const cases = [
    ["임의 오리진", "스킬 코어", 0, 150, 4500],
    ["임의 어센트", "스킬 코어", 1, 150, 4500],
    ["임의 세 번째", "스킬 코어", 2, 117, 3442],
    ["임의 스킬", "스킬 코어", undefined, 150, 4500],
    ["임의 마스터리", "마스터리 코어", 0, 83, 2252],
    ["임의 강화", "강화 코어", 0, 123, 3383],
    ["솔 야누스", "공용 코어", 0, 208, 6268],
    ["솔 헤카테", "공용 코어", 1, 208, 6268],
  ];
  for (const [name, type, slot, sol, frag] of cases) {
    const cost = hexaCost(hexaRules, { name, type, slot }, 0, 30);
    assert.deepEqual([cost.sol_erda, cost.fragment], [sol, frag], `${name}/${slot}`);
  }
  const thirdCore = hexaRules.cores_by_slot["스킬 코어"]["2"];
  assert.equal(thirdCore.table.length, 30);
  assert.deepEqual(tableFor(hexaRules, { name: "임의 이름", type: "스킬 코어", slot: 2 }), {
    table: thirdCore.table, source: thirdCore.source,
  });
  for (const [level, sol, frag] of [[10, 27, 572], [20, 64, 1641], [30, 117, 3442]]) {
    const cost = hexaCost(hexaRules, { name: "임의 이름", type: "스킬 코어", slot: 2 }, 0, level);
    assert.deepEqual([cost.sol_erda, cost.fragment], [sol, frag]);
  }
  const commonCore = { name: "프라이멀 퓨리 VI", type: "공용 코어", slot: 2 };
  const commonTable = hexaRules.cores["공용 코어"];
  assert.equal(commonTable.length, 30);
  assert.deepEqual([commonTable[9].fragment, commonTable[19].fragment, commonTable[29].fragment], [180, 315, 450]);
  for (const [level, sol, frag] of [[1, 4, 90], [10, 28, 610], [20, 74, 1886], [30, 137, 4035]]) {
    const cost = hexaCost(hexaRules, commonCore, 0, level);
    assert.deepEqual([cost.sol_erda, cost.fragment], [sol, frag], `${commonCore.name}: 0→${level}`);
  }
  assert.deepEqual(Object.keys(hexaRules.cores_by_name).sort(), ["솔 야누스", "솔 헤카테"].sort());
  assert.equal(hexaRules.cores_by_suffix, undefined);
});

test("HEXA hexaGoal: 레테 전체 목록의 강화 재료가 모두 확인됨", () => {
  const cores = withSlots([
    ...["오버로드 : 이터널 게이즈", "앱솔루트 레인", "보이드 오리진"].map((hexa_core_name) => ({ hexa_core_name, hexa_core_type: "스킬 코어", hexa_core_level: 0 })),
    ...["솔 야누스", "솔 헤카테", "프라이멀 퓨리 VI"].map((hexa_core_name) => ({ hexa_core_name, hexa_core_type: "공용 코어", hexa_core_level: 0 })),
  ]);
  const g = hexaGoal(hexaRules, cores, 30);
  assert.deepEqual(g.unknownTypes, []);
  assert.deepEqual(g.total, { sol_erda: 117 + 150 * 2 + 208 * 2 + 137, fragment: 3442 + 4500 * 2 + 6268 * 2 + 4035 });
  assert.deepEqual(g.partial, g.total);
  for (const [i, expected] of [[0, 4500], [1, 4500], [2, 3442]]) {
    const filtered = hexaGoal(hexaRules, cores.filter((c) => c.hexa_core_name === cores[i].hexa_core_name), 30);
    assert.equal(filtered.total.fragment, expected);
  }
  assert.equal(hexaGoal(hexaRules, [{ hexa_core_name: "임의 이름", hexa_core_type: "스킬 코어", hexa_core_level: 0 }], 30).total.fragment, 4500);
});

test("HEXA 실제 표: 세 번째 스킬 코어는 순서가 아니라 이름으로 고름 (안 연 코어가 있어도)", () => {
  const fragments = (names) => hexaGoal(hexaRules, withSlots(names.map((hexa_core_name) =>
    ({ hexa_core_name, hexa_core_type: "스킬 코어", hexa_core_level: 1 }))), 2).rows.map((r) => r.cost.fragment);
  // 레테 3개: API 순서 [오리진, 어센트, 세 번째]
  assert.deepEqual(fragments(["오버로드 : 이터널 게이즈", "앱솔루트 레인", "보이드 오리진"]), [30, 30, 21]);
  // 듀얼블레이더: 어센트 미개방이라 세 번째 코어가 두 번째로 당겨짐
  assert.deepEqual(fragments(["카르마 블레이드", "암영난참"]), [30, 21]);
  // 메르세데스: 오리진 하나
  assert.deepEqual(fragments(["언페이딩 글로리"]), [30]);
  // 세 번째 코어만 있는 경우
  assert.deepEqual(fragments(["베리안 서지"]), [21]);
});

test("HEXA tableFor: 세 번째 스킬 코어 이름 표기 차이·\"/\" 묶음·새 직업·이름 누락", () => {
  const entry = hexaRules.cores_by_slot["스킬 코어"]["2"];
  const third = { table: entry.table, source: entry.source };
  const type = { table: hexaRules.cores["스킬 코어"], source: hexaRules.cores_source["스킬 코어"] };
  const pick = (name, slot) => tableFor(hexaRules, { name, type: "스킬 코어", slot });
  const squash = (s) => s.replace(/\s+/g, "");
  assert.equal(entry.names.length, 49);
  assert.equal(new Set(entry.names.map(squash)).size, 49);
  for (const name of entry.names) assert.deepEqual(pick(name, 0), third, name);
  for (const name of ["보이드오리진", "  보이드  오리진 ", "레조넌스:와일드 피어스", "헥스:듄 버스트",
    "다른 스킬/보이드 오리진", "보이드 오리진 / 다른 스킬"]) {
    assert.deepEqual(pick(name, 0), third, name);
  }
  // 이름 일부만 겹치는 것은 일치가 아니다
  for (const name of ["보이드", "보이드 오리진 강화", "다른 스킬/또 다른 스킬", "/"]) assert.deepEqual(pick(name, 0), type, name);
  // 목록에 없는 새 직업: 세 번째 자리면 세 번째 표
  assert.deepEqual(pick("새 직업 스킬", 2), third);
  assert.deepEqual(pick("새 직업 스킬", 1), type);
  for (const name of [undefined, null, "", 123, {}, ["보이드 오리진"]]) {
    assert.deepEqual(pick(name, 0), type, String(name));
    assert.deepEqual(pick(name, 2), third, String(name));
  }
  // 이름 목록은 그 종류 안에서만 본다
  assert.equal(tableFor(hexaRules, { name: "보이드 오리진", type: "마스터리 코어", slot: 0 }).table, hexaRules.cores["마스터리 코어"]);
});

test("HEXA tableFor: 이름 → 정수 슬롯 → 종류 우선순위와 종류별 출처", () => {
  const named = { table: [{ sol_erda: 1, fragment: 10 }], source: "name" };
  const slotted = { table: [{ sol_erda: 2, fragment: 20 }], source: "slot" };
  const fake = { max_level: 1, source: "fallback",
    cores_by_name: { special: named },
    cores_by_slot: { A: { "0": slotted } },
    cores: { A: [{ sol_erda: 3, fragment: 30 }] }, cores_source: { A: "type" } };
  assert.deepEqual(tableFor(fake, { name: "special", type: "A", slot: 0 }), named);
  assert.deepEqual(tableFor(fake, { name: "일반", type: "A", slot: 0 }), slotted);
  for (const slot of [undefined, "0", null, 0.5, NaN, Infinity, -1, 1]) {
    assert.deepEqual(tableFor(fake, { name: "일반", type: "A", slot }), { table: fake.cores.A, source: "type" });
  }
  // 이름 목록(names)은 순번보다 앞서고 이름별 표보다는 뒤
  const listed = { names: ["special", "목록 이름", 7, null], table: [{ sol_erda: 4, fragment: 40 }], source: "list" };
  fake.cores_by_slot.A["5"] = listed;
  const picked = { table: listed.table, source: "list" };
  assert.deepEqual(tableFor(fake, { name: "special", type: "A", slot: 0 }), named);
  assert.deepEqual(tableFor(fake, { name: "목록이름", type: "A", slot: 0 }), picked);
  assert.deepEqual(tableFor(fake, { name: "목록 이름", type: "A" }), picked);
  delete fake.cores_source;
  assert.equal(tableFor(fake, { type: "A" }).source, "fallback");
  delete fake.source;
  assert.equal(tableFor(fake, { type: "A" }).source, null);
});
