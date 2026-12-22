import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { attackStep, starStep } from "../web/js/calc/upgrade.js";
import { auditStarforce, formatAudit } from "../tools/starforce_audit.mjs";

// 이 테스트는 data/ 를 읽지 않는다. 합성 표와 합성 장비만 쓴다.

const REAL = JSON.parse(readFileSync(new URL("../web/rules/starforce_stats.json", import.meta.url)));
const MAGE = { main: "INT", sub: "LUK", atk: "마력" };

// 200 구간의 16~18성은 스탯 +15, 공마 10·11·12. 19성 이상은 미확인.
const TABLE = {
  brackets: [130, 200],
  superior_name_patterns: ["노바"],
  stat: {
    common: [{ from: 1, to: 5, per: 2 }, { from: 6, to: 15, per: 3 }],
    by_bracket: { 200: [{ from: 16, to: 18, per: 15 }] },
  },
  attack: {
    glove: { stars: [5, 7, 9, 11, 13, 14, 15], per: 1 },
    armor_by_bracket: { 200: { 16: 10, 17: 11, 18: 12 } },
    weapon: { max_star: 15, divisor: 50, bonus: 1 },
  },
};

const stat = (v) => ({ int: v, luk: v });
const both = (v, a) => ({ ...stat(v), attack_power: a, magic_power: a });
const item = (slot, level, star, sf, extra = {}) => ({
  item_equipment_slot: slot, item_name: `${slot} Lv${level}`, item_level: level, starforce: String(star),
  starforce_scroll_flag: "미사용", starforce_option: sf, base_attack: {}, etc_attack: {}, ...extra,
});
const character = (name, items, presets = []) => ({ name, item: items, item_presets: presets });
const audit = (items, name = "테스트") => auditStarforce([character(name, items)], TABLE);
const value = (r, key) => r.confirmed.find((c) => c.key === key)?.value;

test("표와 완전히 일치하는 장비는 일치로 센다", () => {
  const r = audit([item("상의", 200, 18, both(85, 33))]);
  assert.equal(r.summary.checked, 1);
  assert.equal(r.summary.matched, 1);
  assert.equal(r.summary.mismatched, 0);
  assert.equal(r.confirmed.length, 0);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.unsolved.length, 0);
});

test("낮은 성급 장비는 공마 키가 없어도 0으로 일치한다", () => {
  const r = audit([item("모자", 200, 12, stat(31))]);
  assert.equal(r.summary.matched, 1);
});

test("표 합계와 다르면 불일치로 보고한다", () => {
  const r = audit([item("상의", 200, 18, both(86, 33))]);
  assert.equal(r.summary.mismatched, 1);
  assert.equal(r.summary.matched, 0);
  assert.equal(r.mismatches.length, 1);
  assert.equal(r.mismatches[0].part, "스탯");
  assert.equal(r.mismatches[0].predicted, 85);
  assert.equal(r.mismatches[0].observed, 86);
  // 공마만 다를 때도 잡는다 (공격력·마력 따로)
  const atk = audit([item("상의", 200, 18, { ...stat(85), attack_power: 33, magic_power: 30 })]);
  assert.deepEqual(atk.mismatches.map((m) => [m.part, m.predicted, m.observed]), [["마력", 33, 30]]);
});

test("스탯 종류마다 값이 다르면 불일치", () => {
  const r = audit([item("상의", 200, 12, { int: 31, luk: 30 })]);
  assert.equal(r.summary.mismatched, 1);
  assert.match(r.mismatches[0].note, /스탯 종류마다 값이 다름/);
});

// 1~15성 스탯은 직업 스탯(dex·luk)에만, 16성 이상은 네 스탯에 붙는 장비. 1~15성 합은 2×5 + 3×10 = 40
const split = (hi, lo, a) => ({ str: lo, dex: hi, int: lo, luk: hi, attack_power: a, magic_power: a });

test("16성 이상에서 두 스탯 값의 차이가 1~15성 합이면 일치로 센다", () => {
  const r = audit([item("망토", 200, 18, split(85, 45, 33))]);
  assert.equal(r.summary.checked, 1);
  assert.equal(r.summary.matched, 1);
  assert.equal(r.summary.mismatched, 0);
  assert.equal(r.mismatches.length, 0);
  // 경계: 16성 (작은 값은 16성 한 칸)
  const edge = audit([item("망토", 200, 16, split(55, 15, 10))]);
  assert.equal(edge.summary.matched, 1);
  assert.equal(edge.mismatches.length, 0);
});

test("두 스탯 값 장비의 미지수는 한 번만 근거로 삼아 확정한다", () => {
  const r = audit([item("망토", 200, 19, split(100, 60, 46))]);
  assert.equal(r.summary.withUnknown, 1);
  assert.equal(r.summary.mismatched, 0);
  assert.equal(value(r, "stat:200:19"), 15);
  assert.equal(value(r, "armor_atk:200:19"), 13);
  assert.equal(r.confirmed.find((c) => c.key === "stat:200:19").evidence.length, 1);
  assert.equal(r.conflicts.length, 0);
  // 풀리지 않을 때도 스탯 방정식은 하나
  const open = audit([item("망토", 200, 20, split(115, 75, 58))]);
  assert.equal(open.unsolved.filter((u) => u.unknowns[0].startsWith("stat:")).length, 1);
  assert.equal(open.unsolved.find((u) => u.unknowns[0].startsWith("stat:")).evidence.length, 1);
});

test("두 스탯 값의 차이가 1~15성 합이 아니면 불일치", () => {
  for (const lo of [44, 46]) {
    const r = audit([item("망토", 200, 18, split(85, lo, 33))]);
    assert.equal(r.summary.mismatched, 1, `작은 값 ${lo}`);
    assert.equal(r.mismatches.length, 1);
    assert.match(r.mismatches[0].note, /스탯 종류마다 값이 다름/);
  }
  // 값이 세 종류면 큰 값과 작은 값의 차이가 40 이어도 불일치
  const three = audit([item("망토", 200, 18, { str: 45, dex: 85, int: 60, attack_power: 33, magic_power: 33 })]);
  assert.match(three.mismatches[0].note, /스탯 종류마다 값이 다름/);
});

test("네 스탯 중 빠진 스탯이 있으면 두 값의 차이가 1~15성 합이어도 불일치", () => {
  const r = audit([item("망토", 200, 18, { dex: 85, luk: 45, attack_power: 33, magic_power: 33 })]);
  assert.equal(r.summary.mismatched, 1);
  assert.match(r.mismatches[0].note, /스탯 종류마다 값이 다름/);
});

test("15성 이하는 두 스탯 값의 차이가 40이어도 불일치", () => {
  const r = audit([item("망토", 200, 15, split(50, 10, 0))]);
  assert.equal(r.summary.mismatched, 1);
  assert.match(r.mismatches[0].note, /스탯 종류마다 값이 다름/);
});

test("두 스탯 값의 차이는 40이지만 16성 이상 합이 표와 다르면 불일치", () => {
  const r = audit([item("망토", 200, 18, split(86, 46, 33))]);
  assert.equal(r.summary.mismatched, 1);
  assert.equal(r.summary.matched, 0);
  assert.deepEqual(r.mismatches.map((m) => [m.part, m.predicted, m.observed]), [["스탯", 85, 86], ["스탯(16성 이상 몫)", 45, 46]]);
});

test("미지수가 하나뿐이면 값을 확정하고 표에 넣을 곳을 적는다", () => {
  const r = audit([item("상의", 200, 19, both(100, 46))], "A캐릭");
  assert.equal(r.summary.withUnknown, 1);
  assert.equal(value(r, "stat:200:19"), 15);
  assert.equal(value(r, "armor_atk:200:19"), 13);
  const s = r.confirmed.find((c) => c.key === "stat:200:19");
  assert.equal(s.location, 'stat.by_bracket["200"] 19성 +15');
  assert.equal(r.confirmed.find((c) => c.key === "armor_atk:200:19").location, 'attack.armor_by_bracket["200"]["19"] = 13');
  assert.equal(s.evidence.length, 1);
  assert.deepEqual([s.evidence[0].slot, s.evidence[0].level, s.evidence[0].star, s.evidence[0].character], ["상의", 200, 19, "A캐릭"]);
});

test("두 장비로 연쇄 확정: 18성까지 아는 A, 19·20성이 미지수인 B, 19성이 미지수인 C", () => {
  const r = auditStarforce([
    character("A", [item("상의", 200, 18, both(85, 33))]),
    character("B", [item("상의", 200, 20, both(116, 60))]), // 19+20성 스탯 합 31, 공마 합 27
    character("C", [item("하의", 200, 19, both(100, 46))]), // 19성 스탯 15, 공마 13
  ], TABLE);
  assert.equal(r.summary.checked, 3);
  assert.equal(r.summary.matched, 1);
  assert.equal(r.summary.withUnknown, 2);
  assert.equal(value(r, "stat:200:19"), 15);
  assert.equal(value(r, "stat:200:20"), 16);
  assert.equal(value(r, "armor_atk:200:19"), 13);
  assert.equal(value(r, "armor_atk:200:20"), 14);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.unsolved.length, 0);
  // 20성 값의 근거에는 B 와 C 가 모두 들어간다
  const s20 = r.confirmed.find((c) => c.key === "stat:200:20");
  assert.deepEqual(s20.evidence.map((e) => e.character).sort(), ["B", "C"]);
});

test("같은 미지수에 다른 값이 나오면 충돌로 보고하고 확정하지 않는다", () => {
  const r = auditStarforce([
    character("A", [item("상의", 200, 19, both(100, 46))]),
    character("B", [item("상의", 200, 19, both(101, 46))]),
  ], TABLE);
  assert.equal(r.summary.conflicts, 1);
  assert.equal(r.conflicts[0].type, "충돌");
  assert.equal(r.conflicts[0].key, "stat:200:19");
  assert.deepEqual(r.conflicts[0].candidates.map((c) => c.value).sort((x, y) => x - y), [15, 16]);
  assert.equal(value(r, "stat:200:19"), undefined);
  assert.equal(value(r, "armor_atk:200:19"), 13); // 공마는 서로 같아 확정된다
});

test("증가량은 성급마다 1 이상: 합이 모자라면 풀리지 않음이 아니라 표 오류 의심", () => {
  // 19·20성 스탯 합 1 (< 2), 공마 합 2 (= 2 이므로 정상 범위)
  const r = audit([item("상의", 200, 20, both(86, 35))]);
  assert.equal(r.summary.suspects, 1);
  assert.equal(r.suspects.length, 1);
  assert.deepEqual(r.suspects[0].unknowns, ["stat:200:19", "stat:200:20"]);
  assert.equal(r.suspects[0].sum, 1);
  assert.equal(r.unsolved.length, 1);
  assert.equal(r.unsolved[0].sum, 2);
  assert.equal(r.summary.confirmed, 0);
  const text = formatAudit(r).join("\n");
  assert.match(text, /표 오류 의심 1개/);
  assert.match(text, /-- 표 오류 의심/);
  // 경계: 합이 정확히 N 이면 의심이 아니다
  const edge = audit([item("상의", 200, 20, both(87, 35))]);
  assert.equal(edge.summary.suspects, 0);
  assert.equal(edge.unsolved.length, 2);
});

test("미지수 1개의 값이 1 미만(0 또는 음수)이면 확정하지 않고 표 오류 의심", () => {
  for (const [stat19, atk19] of [[85, 33], [84, 32]]) { // 증가량 0, 음수
    const r = audit([item("상의", 200, 19, both(stat19, atk19))]);
    assert.equal(r.summary.confirmed, 0, `스탯 ${stat19}`);
    assert.equal(r.summary.conflicts, 0);
    assert.deepEqual(r.suspects.map((u) => u.unknowns[0]).sort(), ["armor_atk:200:19", "stat:200:19"]);
  }
  // 1 은 정상 (경계)
  const ok = audit([item("상의", 200, 19, both(86, 34))]);
  assert.equal(ok.summary.suspects, 0);
  assert.equal(value(ok, "stat:200:19"), 1);
  // 의심 값은 연쇄에도 쓰지 않는다
  const chain = auditStarforce([
    character("A", [item("상의", 200, 19, both(85, 33))]),
    character("B", [item("하의", 200, 20, both(116, 60))]),
  ], TABLE);
  assert.equal(chain.summary.confirmed, 0);
  assert.equal(chain.summary.suspects, 1 * 2);
});

test("연쇄 중 나온 값이 어긋나도 충돌", () => {
  const r = auditStarforce([
    character("A", [item("상의", 200, 19, both(100, 46))]),
    character("B", [item("상의", 200, 20, both(116, 60))]),
    character("C", [item("상의", 200, 20, both(120, 60))]),
  ], TABLE);
  assert.ok(r.conflicts.some((c) => c.key === "stat:200:20" && c.type === "충돌"));
  assert.equal(value(r, "stat:200:19"), 15);
  assert.equal(value(r, "stat:200:20"), undefined);
});

test("풀리지 않은 방정식은 합과 평균(정수일 때만)을 보고한다", () => {
  const r = audit([item("상의", 200, 20, both(115, 58))]); // 스탯 19+20성 합 30, 공마 합 25
  assert.equal(r.summary.confirmed, 0);
  assert.equal(r.unsolved.length, 2);
  const s = r.unsolved.find((u) => u.unknowns[0].startsWith("stat:"));
  assert.deepEqual(s.unknowns, ["stat:200:19", "stat:200:20"]);
  assert.equal(s.sum, 30);
  assert.equal(s.average, 15);
  const a = r.unsolved.find((u) => u.unknowns[0].startsWith("armor_atk:"));
  assert.equal(a.sum, 25);
  assert.equal(a.average, null);
});

test("미지수가 있어도 아는 부분은 비교한다 (공마만 어긋남)", () => {
  // 19성: 스탯은 미지수 1개, 공마도 미지수 1개이므로 둘 다 방정식. 130 미만 구간 장비는 스탯이 모두 아는 값
  const r = audit([item("상의", 200, 19, both(100, 46)), item("하의", 130, 10, { int: 25, luk: 25, attack_power: 3, magic_power: 3 })]);
  assert.equal(r.summary.mismatched, 1);
  assert.deepEqual(r.mismatches.map((m) => [m.slot, m.part]), [["하의", "공격력"], ["하의", "마력"]]);
});

test("무기: 1~15성은 누적 식으로 일치하고, 쓰지 않는 공마 종류는 비교하지 않는다", () => {
  // 기본 160 + 주문서 40, 15성 → 공격력 80. 마력은 기본·주문서·관측이 모두 0이라 건너뛴다
  const w = item("무기", 200, 15, { int: 40, luk: 40, attack_power: 80 }, { base_attack: { attack_power: 160 }, etc_attack: { attack_power: 40 } });
  const r = audit([w]);
  assert.equal(r.summary.matched, 1);
  assert.equal(r.mismatches.length, 0);
});

test("무기: 16성부터는 무기마다 따로 미지수라 서로 충돌하지 않고, 첫 미확인 이후는 모두 묶는다", () => {
  const base = { base_attack: { attack_power: 160 }, etc_attack: { attack_power: 40 } };
  const r = auditStarforce([
    character("A", [item("무기", 200, 16, { ...stat(55), attack_power: 89 }, base)]),
    character("B", [item("무기", 200, 16, { ...stat(55), attack_power: 91 }, base)]),
    character("C", [item("무기", 200, 17, { ...stat(70), attack_power: 100 }, base)]), // 16·17성 합 20
  ], TABLE);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.confirmed.map((c) => c.value).sort((x, y) => x - y), [9, 11]);
  assert.ok(r.confirmed.every((c) => /^weapon_atk:200:16:ap#\d+$/.test(c.key)));
  assert.match(r.confirmed[0].location, /^무기 200 구간 16성 공격력 \+\d+/);
  assert.equal(r.unsolved.length, 1);
  assert.equal(r.unsolved[0].unknowns.length, 2);
  assert.equal(r.unsolved[0].sum, 20);
  assert.equal(r.unsolved[0].average, 10);
});

test("무기: 기본·주문서 공마 정보가 없으면 공마는 비교하지 않고 참고에 적는다", () => {
  const w = item("무기", 200, 15, { int: 40, luk: 40, attack_power: 80 });
  delete w.base_attack; delete w.etc_attack;
  const r = audit([w]);
  assert.equal(r.summary.matched, 1); // 스탯은 비교했다
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /공격력\/마력을 비교하지 않음/);
});

test("장갑: 1~15성은 표와 비교하고, 16성 이상은 두 종류 공마가 같은 미지수로 묶인다", () => {
  const g9 = item("장갑", 200, 9, { int: 22, luk: 22, magic_power: 3 }, { base_attack: { magic_power: 9 } });
  assert.equal(audit([g9]).summary.matched, 1);
  // 17성: 1~15성 몫 7은 마력에만, 16·17성 몫은 둘 다에 붙는다 (공격력 25, 마력 32)
  const g17 = item("장갑", 200, 17, { int: 70, luk: 70, attack_power: 25, magic_power: 32 }, { base_attack: { magic_power: 9 } });
  const r = audit([g17]);
  assert.equal(r.summary.mismatched, 0);
  assert.equal(r.unsolved.length, 1);
  assert.deepEqual(r.unsolved[0].unknowns, ["glove_atk:200:16", "glove_atk:200:17"]);
  assert.equal(r.unsolved[0].sum, 25);
  // 16성 장갑이 있으면 16성 값이 확정되고 17성 값도 이어서 풀린다
  const g16 = item("장갑", 200, 16, { int: 55, luk: 55, attack_power: 13, magic_power: 20 }, { base_attack: { magic_power: 9 } });
  const r2 = auditStarforce([character("A", [g17]), character("B", [g16])], TABLE);
  assert.equal(value(r2, "glove_atk:200:16"), 13);
  assert.equal(value(r2, "glove_atk:200:17"), 12);
  assert.match(r2.confirmed[0].location, /^장갑 200 구간 16성 공격력\/마력 \+13/);
});

test("16성 이상 장갑의 1~15성 공마 종류를 정할 수 없으면 판정 불가로 따로 보고하고 방정식을 만들지 않는다", () => {
  // 공격력-마력 차이 5 는 1~15성 몫(7)과 맞지 않는다. 스탯은 표와 맞는다
  const g = item("장갑", 200, 17, { int: 70, luk: 70, attack_power: 25, magic_power: 20 }, { base_attack: { magic_power: 9 } });
  const r = audit([g], "글러브주인");
  assert.equal(r.summary.undetermined, 1);
  assert.equal(r.summary.matched, 0);
  assert.equal(r.summary.mismatched, 0);
  assert.equal(r.undetermined.length, 1);
  assert.match(r.undetermined[0].reason, /공격력-마력 차이\(5\)가 1~15성 몫과 맞지 않아/);
  assert.equal(r.undetermined[0].character, "글러브주인");
  assert.equal(r.confirmed.length, 0);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.unsolved.length, 0);
  assert.equal(r.suspects.length, 0);
  const text = formatAudit(r).join("\n");
  assert.match(text, /판정 불가 1개/);
  assert.match(text, /-- 판정 불가 장비/);
  // 이런 장갑이 다른 장비의 확정을 막거나 충돌을 만들지 않는다
  const r2 = auditStarforce([character("A", [g]), character("B", [item("장갑", 200, 16, { int: 55, luk: 55, attack_power: 13, magic_power: 20 }, { base_attack: { magic_power: 9 } })])], TABLE);
  assert.equal(r2.conflicts.length, 0);
  assert.equal(value(r2, "glove_atk:200:16"), 13);
  // 공격력도 마력도 0 이면 1~15성 몫이 있어야 하는 표와 맞지 않아 판정 불가
  assert.equal(audit([item("장갑", 200, 17, stat(70), { base_attack: {} })]).summary.undetermined, 1);
});

test("제외 대상은 검사하지 않고 이유별로 센다", () => {
  const ok = both(85, 33);
  const r = audit([
    item("상의", 200, 0, {}),
    item("하의", 200, 18, null),
    item("신발", 200, 18, ok, { starforce_scroll_flag: "사용" }),
    item("모자", 200, 18, ok, { starforce_scroll_flag: undefined }),
    item("망토", 200, 15, stat(40), { item_name: "노바 망토" }),
    item("엠블렘", 200, 5, stat(10)),
    item("보조무기", 200, 5, stat(10)),
    item("벨트", 200, 18, ok), // 이것만 검사 대상
  ]);
  assert.equal(r.summary.checked, 1);
  assert.equal(r.summary.matched, 1);
  const by = Object.fromEntries(r.summary.excluded.map((e) => [e.reason, e.count]));
  assert.equal(by["0성"], 1);
  assert.equal(by["starforce_option 없음"], 1);
  assert.equal(by["놀라운 장비 강화 주문서 사용(또는 정보 없음)"], 2);
  assert.equal(by["슈페리얼 장비"], 1);
  assert.equal(by["스타포스가 없는 부위"], 2);
  assert.equal(by["제네시스 무기 (22성 고정)"], undefined); // 제네시스는 통째로 빼지 않는다
});

test("제네시스 무기: 공마는 빼고 스탯은 표와 비교한다", () => {
  const genesis = (v, extra = {}) => item("무기", 200, 18, { ...stat(v), attack_power: 999 }, { item_name: "제네시스 카르타", base_attack: { attack_power: 1 }, etc_attack: {}, ...extra });
  const ok = audit([genesis(85)]);
  assert.equal(ok.summary.checked, 1);
  assert.equal(ok.summary.matched, 1);
  assert.equal(ok.mismatches.length, 0); // 공마 999 는 비교하지 않는다
  assert.deepEqual(ok.summary.partial, [{ reason: "제네시스 무기 공마(22성 고정)", count: 1 }]);
  assert.match(formatAudit(ok).join("\n"), /제네시스 무기 공마\(22성 고정\) 1개/);
  // 스탯이 표와 다르면 불일치로 잡는다
  const bad = audit([genesis(86)]);
  assert.equal(bad.summary.mismatched, 1);
  assert.deepEqual(bad.mismatches.map((m) => [m.part, m.predicted, m.observed]), [["스탯", 85, 86]]);
  // 스탯 미지수는 방정식으로 확정할 수 있다 (200 구간 19성)
  const sf = audit([item("무기", 200, 19, { ...stat(100), attack_power: 5 }, { item_name: "제네시스 카르타" })]);
  assert.equal(value(sf, "stat:200:19"), 15);
  assert.equal(sf.confirmed.length, 1);
});

test("같은 장비가 현재 장비와 여러 프리셋에 나오면 하나로 친다", () => {
  const a = item("상의", 200, 18, both(85, 33));
  const b = item("하의", 200, 18, both(85, 33)); // 부위가 다르면 다른 장비
  const r = auditStarforce([character("A", [a, b], [[a], [{ ...a }, b], []])], TABLE);
  assert.equal(r.summary.checked, 2);
  assert.equal(r.summary.duplicates, 3);
  // 성급이나 옵션이 다르면 다른 장비
  const r2 = auditStarforce([character("A", [a], [[{ ...a, starforce: "17", starforce_option: both(74, 21) }]])], TABLE);
  assert.equal(r2.summary.checked, 2);
  assert.equal(r2.summary.duplicates, 0);
  // 다른 캐릭터의 같은 모양 장비는 별개의 장비
  const r3 = auditStarforce([character("A", [a]), character("B", [a])], TABLE);
  assert.equal(r3.summary.checked, 2);
});

test("입력이 비었거나 모양이 이상해도 죽지 않는다", () => {
  assert.equal(auditStarforce([], TABLE).summary.checked, 0);
  assert.equal(auditStarforce(null, TABLE).summary.checked, 0);
  const r = auditStarforce([{ name: "x" }, { name: "y", item: [null, 3], item_presets: { 1: "no", 2: [item("상의", 200, 18, both(85, 33))] } }], TABLE);
  assert.equal(r.summary.checked, 1);
});

test("formatAudit: 요약과 확정값·근거를 한국어로 낸다", () => {
  const r = auditStarforce([
    character("A", [item("상의", 200, 18, both(85, 33)), item("하의", 200, 20, both(115, 58))]),
    character("B", [item("신발", 200, 19, both(100, 46))]),
  ], TABLE);
  const text = formatAudit(r).join("\n");
  assert.match(text, /검사한 장비 3개/);
  assert.match(text, /표와 일치 1개/);
  assert.match(text, /stat\.by_bracket\["200"\] 19성 \+15/);
  assert.match(text, /근거: 신발 착용 레벨 200 19성 \(캐릭터 B, 신발 Lv200\)/);
  assert.match(text, /attack\.armor_by_bracket\["200"\]\["20"\] = 12/);
});

test("attackStep: 방어구·장갑·무기의 공마만 따로 계산한다", () => {
  assert.deepEqual(attackStep(REAL, item("상의", 160, 17, {}), 17, null, MAGE), { attack: { attack_power: 11, magic_power: 11 } });
  assert.deepEqual(attackStep(REAL, item("상의", 160, 17, {}), 10, null, MAGE), { attack: { attack_power: 0, magic_power: 0 } });
  assert.deepEqual(attackStep(REAL, item("장갑", 140, 9, {}, { base_attack: { attack_power: 2 } }), 9, null, MAGE), { attack: { attack_power: 1, magic_power: 0 } });
  const w = item("무기", 150, 12, {}, { base_attack: { attack_power: 160 }, etc_attack: { attack_power: 40 } });
  assert.deepEqual(attackStep(REAL, w, 11, { attack_power: 50, magic_power: 0 }, MAGE).attack.attack_power, 6);
  assert.deepEqual(attackStep(REAL, w, 11, { attack_power: 49, magic_power: 0 }, MAGE).attack.attack_power, 5);
});

test("attackStep: 표에 없으면 reason (스탯과 따로 판정)", () => {
  const armor200 = item("상의", 200, 16, {});
  // 200 구간 방어구 16성: 스탯은 있어도(스탯 +15) 공마는 미확인
  const noAtk = attackStep(REAL, armor200, 16, null, MAGE);
  assert.match(noAtk.reason, /착용 레벨 200\(200 구간\) 16성의 공격력\/마력 증가량이 확인되지 않음/);
  assert.equal("attack" in noAtk, false);
  assert.match(attackStep(REAL, item("장갑", 200, 16, {}), 16, null, MAGE).reason, /장갑 16성의 공격력\/마력/);
  assert.match(attackStep(REAL, item("무기", 150, 16, {}, { base_attack: {}, etc_attack: {} }), 16, null, MAGE).reason, /무기 16성의 공격력\/마력/);
  assert.match(attackStep(REAL, item("무기", 150, 5, {}, { base_attack: undefined, etc_attack: undefined }), 5, null, MAGE).reason, /기본·주문서 공격력 정보가 없어/);
  // 스탯만 미확인이고 공마는 아는 칸: starStep 은 스탯 reason, attackStep 은 공마 값
  const statGap = { ...TABLE, attack: { ...TABLE.attack, armor_by_bracket: { 200: { 19: 13 } } } };
  const armor19 = item("상의", 200, 19, {});
  assert.match(starStep(statGap, armor19, 19, null, MAGE).reason, /19성의 스탯 증가량이 확인되지 않음/);
  assert.deepEqual(attackStep(statGap, armor19, 19, null, MAGE), { attack: { attack_power: 13, magic_power: 13 } });
});

test("starStep: attackStep 분리 뒤에도 스탯 미확인이 먼저, 값은 두 함수가 같다", () => {
  // 150 구간 16성: 스탯과 공마가 모두 미확인이면 스탯 reason 이 먼저
  const r = starStep(REAL, item("상의", 150, 16, {}), 16, null, MAGE);
  assert.match(r.reason, /16성의 스탯 증가량이 확인되지 않음/);
  // 200 구간 16성: 스탯은 아는데 공마가 미확인 → 공마 reason
  assert.match(starStep(REAL, item("상의", 200, 16, {}), 16, null, MAGE).reason, /16성의 공격력\/마력 증가량이 확인되지 않음/);
  // 둘 다 아는 경우
  const it = item("상의", 160, 17, {});
  const step = starStep(REAL, it, 17, null, MAGE);
  assert.equal(step.stat, 13);
  assert.deepEqual(step.attack, attackStep(REAL, it, 17, null, MAGE).attack);
});

test("CLI: 임시 폴더의 latest.json 을 읽어 콘솔에만 출력한다", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-audit-"));
  try {
    mkdirSync(join(dir, "캐릭 하나"));
    writeFileSync(join(dir, "캐릭 하나", "latest.json"), JSON.stringify({
      basic: { character_name: "캐릭 하나" },
      item: [item("모자", 250, 12, stat(31)), item("반지1", 130, 18, both(61, 24))],
      item_presets: [],
    }));
    writeFileSync(join(dir, "account.json"), "{}"); // 폴더가 아닌 파일은 건너뛴다
    const script = fileURLToPath(new URL("../tools/starforce_audit.mjs", import.meta.url));
    const out = execFileSync(process.execPath, [script, dir], { encoding: "utf8" });
    assert.match(out, /검사한 장비 2개/);
    assert.match(out, /표와 일치 2개/);
    const missing = spawnSync(process.execPath, [script, join(dir, "없는 폴더")], { encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /캐릭터 폴더를 찾을 수 없음/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
