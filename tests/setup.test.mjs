import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchSetup, setupPlan } from "../web/js/calc/setup.js";
import { tableFor, partCode, makePredicate, conditionProbability, expectedPotential } from "../web/js/calc/potential.js";
import { setupResult } from "../web/js/goalresults.js";

const read = (name) => JSON.parse(readFileSync(new URL(`../web/rules/${name}.json`, import.meta.url)));
const tables = read("potential"), meta = read("potential_meta"), rules = read("setups");
const hunt = rules.setups.find((s) => s.id === "hunt");
const ring = { item_equipment_slot: "반지1", item_equipment_part: "반지", item_name: "반지", item_level: 160, potential_option_grade: "레전드리" };
const weapon = { item_equipment_slot: "무기", item_equipment_part: "무기", item_name: "무기", item_level: 200, potential_option_grade: "레전드리" };
const plan = (items, extra = {}) => setupPlan({ items, tables, meta, setup: hunt, minLines: 1, kind: "main", mainStat: "STR", ...extra });

test("문장 매칭: 재획·보공·미일치, 공백·대소문자, 일치 수·동률", () => {
  assert.equal(matchSetup("재획 세팅 맞추고 싶어", rules.setups)?.id, "hunt");
  assert.equal(matchSetup("보공 올리고 싶다", rules.setups)?.id, "boss");
  assert.equal(matchSetup("모르는 말", rules.setups), null);
  assert.equal(matchSetup("보공 재 획 메 획", rules.setups)?.id, "hunt");
  assert.equal(matchSetup("보공 재획", rules.setups)?.id, "hunt");
  const custom = [{ id: "a", keywords: ["ABC"] }];
  assert.equal(matchSetup("a b C", custom)?.id, "a");
});

test("실제 표: 레전드리 반지 드롭·메획 가능, 무기는 불가; 기존 확률·비용과 동일", () => {
  const p = plan([weapon, ring]);
  assert.equal(p.todo.length, 1);
  assert.equal(p.todo[0].slot, "반지1");
  assert.deepEqual(p.todo[0].availableKinds, ["drop", "meso"]);
  assert.equal(p.impossible[0].slot, "무기");
  const probability = conditionProbability(tableFor(tables, "main", "legendary", partCode(tables, ring), 160),
    makePredicate({ mode: "lines", kinds: hunt.kinds, min: 1 }), meta.exclusive);
  assert.equal(p.todo[0].probability, probability);
  const e = expectedPotential(meta, { kind: "main", level: 160, fromGrade: "legendary", toGrade: "legendary", optionProb: probability });
  assert.equal(p.todo[0].attempts, e.attempts);
  assert.equal(p.todo[0].meso, e.meso);
});

test("현재 드롭 줄 충족: 표기와 API 콜론 표기 모두 분류", () => {
  for (const line of ["아이템 드롭률 +20%", "아이템 드롭률 : +20%"] ) {
    const p = plan([{ ...ring, potential_option_1: line }]);
    assert.equal(p.done.length, 1);
    assert.equal(p.done[0].meso, 0);
    assert.equal(p.nextSteps.length, 0);
  }
  assert.equal(plan([{ ...ring, potential_option_1: "아이템 드롭률 +20%" }], { minLines: 2 }).todo.length, 1);
});

test("유니크 반지는 레전드리 안내 및 승급 비용 포함", () => {
  const row = plan([{ ...ring, potential_option_grade: "유니크" }]).todo[0];
  assert.equal(row.higherGrade, true);
  assert.equal(row.targetGrade, "legendary");
  const e = expectedPotential(meta, { kind: "main", level: 160, fromGrade: "unique", toGrade: "legendary", optionProb: row.probability });
  assert.equal(row.meso, e.meso);
  assert.equal(row.attempts, e.attempts);
});

test("현재 등급에서도 가능하지만 상위 등급이 더 싸면 기대 메소가 적은 등급을 목표로 고름", () => {
  const boss = rules.setups.find((s) => s.id === "boss");
  const epicWeapon = { item_equipment_slot: "무기", item_equipment_part: "무기", item_name: "무기", item_level: 150, potential_option_grade: "에픽" };
  const at = (minLines) => setupPlan({ items: [epicWeapon], tables, meta, setup: boss, minLines, kind: "main", mainStat: "STR" }).todo[0];
  const cost = (toGrade, minLines) => {
    const prob = conditionProbability(tableFor(tables, "main", toGrade, partCode(tables, epicWeapon), 150),
      makePredicate({ mode: "lines", kinds: boss.kinds, min: minLines, stat: "STR", atk: "공격력" }), meta.exclusive);
    return prob > 0 ? expectedPotential(meta, { kind: "main", level: 150, fromGrade: "epic", toGrade, optionProb: prob }).meso : Infinity;
  };
  // 1줄: 에픽에서 바로 돌리는 편이 가장 쌈
  const one = at(1);
  assert.equal(one.targetGrade, "epic");
  assert.equal(one.note, "작업 필요");
  // 2줄: 에픽에서도 가능하지만 유니크로 올려 돌리는 편이 쌈
  assert.ok(cost("epic", 2) < Infinity && cost("unique", 2) < cost("epic", 2));
  const two = at(2);
  const cheapest = ["epic", "unique", "legendary"].reduce((a, g) => (cost(g, 2) < cost(a, 2) ? g : a));
  assert.equal(two.targetGrade, cheapest);
  assert.notEqual(two.targetGrade, "epic");
  assert.equal(two.meso, cost(two.targetGrade, 2));
  assert.equal(two.higherGrade, true);
  assert.equal(two.note, "상위 등급에서 하는 편이 기대 메소가 적음");
});

test("비용을 모르면 가장 낮은 후보 등급, 등급 없는 장비도 가장 낮은 후보 등급을 목표로 함", () => {
  const boss = rules.setups.find((s) => s.id === "boss");
  const weapon150 = { item_equipment_slot: "무기", item_equipment_part: "무기", item_name: "무기", item_level: 150 };
  const run = (item, m = meta) => setupPlan({ items: [item], tables, meta: m, setup: boss, minLines: 2, kind: "main", mainStat: "STR" }).todo[0];
  // 에픽 재설정 비용이 없으면 모든 후보의 비용을 모름 → 가장 낮은 후보(에픽), 메소는 추측하지 않음
  const noEpicCost = structuredClone(meta);
  for (const bracket of Object.values(noEpicCost.cost.main)) delete bracket.epic;
  const unknown = run({ ...weapon150, potential_option_grade: "에픽" }, noEpicCost);
  assert.equal(unknown.targetGrade, "epic");
  assert.equal(unknown.meso, null);
  // 등급 없음: 비용 비교 없이 가장 낮은 후보 등급(확률이 0보다 큰 첫 등급)
  const none = run(weapon150);
  const first = ["rare", "epic", "unique", "legendary"].find((g) => conditionProbability(tableFor(tables, "main", g, partCode(tables, weapon150), 150),
    makePredicate({ mode: "lines", kinds: boss.kinds, min: 2, stat: "STR", atk: "공격력" }), meta.exclusive) > 0);
  assert.equal(none.targetGrade, first);
  assert.equal(none.meso, null);
  assert.match(none.note, /먼저 부여/);
});

test("누락 필드·미수집 확률표·빈 장비: 예외 없고 비용을 추측하지 않음", () => {
  assert.doesNotThrow(() => plan([{}, { ...ring, potential_option_grade: undefined }]));
  assert.equal(plan([{}]).impossible[0].meso, null);
  assert.equal(plan([{ ...ring, potential_option_grade: undefined }]).todo[0].probability, null);
  assert.equal(plan([{ ...ring, item_level: 199 }]).impossible[0].meso, null);
  assert.deepEqual(plan([]), { done: [], todo: [], impossible: [], nextSteps: [] });
  const noCosts = { ...meta, cost: {} };
  const row = plan([ring], { meta: noCosts }).todo[0];
  assert.ok(row.attempts > 0);
  assert.equal(row.meso, null);
});

test("에디셔널 필드, 마력 분류, 확률순 정렬", () => {
  const additional = plan([{ ...ring, additional_potential_option_grade: "레전드리" }], { kind: "additional" }).todo[0];
  assert.ok(additional.probability > 0);
  assert.deepEqual(additional.availableKinds, ["drop", "meso"]);
  const boss = rules.setups.find((s) => s.id === "boss");
  assert.equal(plan([{ ...weapon, additional_potential_option_1: "마력 : +12%" }],
    { setup: boss, kind: "additional", mainStat: "INT" }).done.length, 1);
  const p = plan([{}, ring, { ...ring, item_equipment_slot: "반지2" }]);
  assert.equal(p.todo[0].slot, "반지1");
  assert.equal(p.todo[1].slot, "반지2");
  assert.equal(p.nextSteps[0].slot, "반지1");
});

test("잘못된 조건 거부", () => {
  for (const minLines of [0, 4, 1.5]) assert.throws(() => plan([ring], { minLines }));
  assert.throws(() => plan([ring], { setup: { kinds: ["unknown"] } }));
});

test("결과 카드 이스케이프, 표만 접기 및 불가 장비를 제외한 합계", () => {
  const result = setupResult({ id: 'goal"<', setup: "hunt", text: '<script>"&', min: 1, kind: "main" },
    { item: [ring, { ...weapon, item_name: "<img>" }] }, { rules: { potential: tables, potentialMeta: meta, setups: rules } });
  assert.ok(result.html.includes("&lt;script&gt;"));
  assert.ok(result.html.includes("&lt;img&gt;"));
  assert.ok(!result.html.includes("<script>"));
  assert.match(result.html, /<span>충족<\/span><b>0부위<\/b><\/div><div><span>작업 필요<\/span><b>1부위<\/b><\/div><div class="warn"><span>불가<\/span><b>\d+부위<\/b>[^]*<details class="fold" data-fold="goal:goal&quot;&lt;:setup-table"><summary>[^]*부위별 표 보기[^]*class="setup-table"[^]*<\/details><h3>다음에 할 일<\/h3>/);
  assert.equal(result.meso, plan([ring]).todo[0].meso);
  assert.equal(result.hasMeso, true);
  assert.equal(result.partial, false);
});

test("확률표 없는 부위는 불가로 분류하고 작업 목록에서 제외", () => {
  const medal = { item_equipment_part: "훈장", item_name: "훈장", item_level: 200 };
  for (const item of [medal, {}]) {
    assert.equal(partCode(tables, item), null);
    const p = plan([ring, item]);
    assert.deepEqual(p.todo.map((r) => r.item), [ring]);
    assert.deepEqual(p.nextSteps.map((s) => s.slot), [ring.item_equipment_slot]);
    assert.equal(p.impossible.length, 1);
    assert.equal(p.impossible[0].item, item);
    assert.equal(p.impossible[0].note, "잠재능력 확률표가 없는 부위");
  }
  const result = setupResult({ setup: "hunt", min: 1, kind: "main" },
    { item: [ring, medal] }, { rules: { potential: tables, potentialMeta: meta, setups: rules } });
  assert.ok(!result.html.includes("훈장"));
  assert.equal(result.partial, false);
  assert.equal(result.meso, plan([ring]).todo[0].meso);
});

test("세팅 부분 합계는 todo의 미확인 비용만 반영", () => {
  const done = { ...ring, potential_option_1: "아이템 드롭률 +20%" };
  const unknown = { ...ring, item_equipment_slot: "반지2", potential_option_grade: undefined };
  const cases = [
    { items: [done, weapon], meso: 0, partial: false },
    { items: [weapon], meso: null, partial: false },
    { items: [], meso: null, partial: false },
    { items: [ring, done, weapon], meso: plan([ring]).todo[0].meso, partial: false },
    { items: [ring, done, weapon, unknown], meso: plan([ring]).todo[0].meso, partial: true },
    { items: [done, unknown], meso: 0, partial: true },
    { items: [unknown], meso: null, partial: true },
  ];
  for (const { items, meso, partial } of cases) {
    const result = setupResult({ setup: "hunt", min: 1, kind: "main" },
      { item: items }, { rules: { potential: tables, potentialMeta: meta, setups: rules } });
    assert.equal(result.meso, meso);
    assert.equal(result.partial, partial);
  }
});
