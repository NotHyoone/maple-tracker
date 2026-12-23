import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { potentialResult } from "../web/js/potgoal.js";
import { setupResult } from "../web/js/goalresults.js";
import { expectedPotential, GRADE_KO } from "../web/js/calc/potential.js";
import { fmtNum, fmtInt } from "../web/js/format.js";

const read = (name) => JSON.parse(readFileSync(new URL(`../web/rules/${name}.json`, import.meta.url)));
const tables = read("potential"), meta = read("potential_meta"), setups = read("setups");
const ctx = { rules: { potential: tables, potentialMeta: meta, setups } };
const ring = { item_equipment_slot: "반지1", item_equipment_part: "반지", item_name: "반지 <b>", item_level: 160, potential_option_grade: "에픽",
  potential_option_1: "INT +9%", potential_option_2: "INT +9%", potential_option_3: "STR +9%" };

const tile = (html, label) => html.match(new RegExp(`<div(?: class="(\\w+)")?><span>${label}</span><b>([^<]*)</b>(?:<i>([^<]*)</i>)?</div>`));

test("잠재능력 목표 결과: 평균 재설정 횟수·평균 메소와 운에 따른 비용 4칸이 타일로 나온다", () => {
  const html = potentialResult({ slot: "반지1", potKind: "main", toGrade: "legendary", cond: "none" }, { item: [ring] }, ctx).html;
  const p = { kind: "main", level: 160, fromGrade: GRADE_KO["에픽"], toGrade: "legendary", optionProb: null };
  const e = expectedPotential(meta, p);
  assert.equal(tile(html, "평균 재설정 횟수")[2], `${fmtInt(e.attempts)}회`);
  assert.equal(tile(html, "평균 메소")[2], `${fmtNum(e.meso)} 메소`);
  assert.equal((html.match(/<div class="kv">/g) ?? []).length, 2);
  // 운에 따른 비용은 모의 시행이라 값은 매번 조금 다르다 (형식만 확인)
  for (const label of ["운 좋음 \\(상위 10%\\)", "보통 \\(중간값\\)", "운 나쁨 \\(하위 10%\\)", "최악 1%"]) assert.match(tile(html, label)[2], /^[\d.,]+(만|억|조)? 메소$/, label);
  assert.ok(html.indexOf("<h3>운에 따른 비용</h3><div class=\"kv\">") > html.indexOf("평균 메소"));
  assert.match(html, /반지 &lt;b&gt;/);
  assert.doesNotMatch(html, /<b>반지/);
});

test("세팅 결과: 충족·작업 필요·불가 부위 수 타일 (불가가 있으면 warn)", () => {
  const weapon = { item_equipment_slot: "무기", item_equipment_part: "무기", item_name: "무기", item_level: 200, potential_option_grade: "레전드리" };
  const html = setupResult({ setup: "hunt", min: 1, kind: "main" }, { item: [ring, weapon] }, ctx).html;
  assert.match(html, /<div class="kv"><div><span>충족<\/span><b>\d+부위<\/b><\/div><div><span>작업 필요<\/span><b>\d+부위<\/b><\/div><div class="warn"><span>불가<\/span><b>\d+부위<\/b><\/div><\/div>/);
  assert.doesNotMatch(html, /충족 \d+ \/ 작업 필요/);
  // 불가가 하나도 없으면 강조하지 않는다
  const ok = setupResult({ setup: "hunt", min: 1, kind: "main" }, { item: [{ ...ring, item_equipment_part: "반지" }] }, ctx).html;
  assert.match(ok, /<div><span>불가<\/span><b>0부위<\/b><\/div>/);
});
