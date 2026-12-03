import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addOptionCoefficients, addOptionScore, addOptionText } from "../web/js/calc/addoption.js";
import { characterPane } from "../web/js/render.js";

const RULES = JSON.parse(readFileSync(new URL("../web/rules/add_option.json", import.meta.url)));
const coef = (cls, main) => addOptionCoefficients(RULES, cls, main);
const score = (option, cls, main) => addOptionScore(option, coef(cls, main));

test("계수표에 _doc이 있고 커뮤니티 기준임을 밝힘", () => {
  assert.match(RULES._doc, /커뮤니티/);
  assert.match(RULES._doc, /공식 값이 아닙니다/);
});

test("일반 직업: 주스탯 + 공격력(INT는 마력) x4 + 올스탯% x10", () => {
  assert.equal(score({ int: 142, str: 35, luk: 35, magic_power: 4 }, "레테", "INT"), 158);
  assert.equal(score({ int: 60, max_hp: 3500, jump: 5, all_stat: 6 }, "레테", "INT"), 120);
  assert.equal(score({ dex: 40, int: 16, jump: 3, equipment_level_decrease: 20 }, "메르세데스", "DEX"), 40);
});

test("INT 직업의 공격력과 DEX 직업의 마력은 환산에 넣지 않음", () => {
  assert.equal(score({ int: 10, attack_power: 5 }, "레테", "INT"), 10);
  assert.equal(score({ dex: 10, magic_power: 5 }, "메르세데스", "DEX"), 10);
  assert.equal(score({ dex: 10, attack_power: 5 }, "메르세데스", "DEX"), 30);
  assert.equal(score({ int: 10, magic_power: 5 }, "레테", "INT"), 30);
});

test("제논: STR+DEX+LUK + 공격력 x4 + 올스탯% x20", () => {
  assert.equal(score({ str: 10, dex: 10, luk: 10, int: 99, attack_power: 5, magic_power: 9, all_stat: 3 }, "제논", "DEX"), 30 + 20 + 60);
  assert.equal(score({ str: 8, dex: 8, luk: 8 }, "제논", "LUK"), 24);
});

test("데몬어벤져: HP/35 + 공격력 x4, 올스탯 없음", () => {
  assert.equal(score({ max_hp: 3500, attack_power: 10 }, "데몬어벤져", "STR"), 140);
  assert.equal(score({ max_hp: 3500, str: 50, all_stat: 7 }, "데몬어벤져", "STR"), 100);
  assert.equal(score({ max_hp: 100 }, "데몬어벤져", "STR"), 2.9);
});

test("직업 예외가 주스탯 추정보다 우선", () => {
  assert.deepEqual(coef("제논", "INT"), coef("제논", "STR"));
  assert.equal(coef("데몬어벤져", "STR").hpDivisor, 35);
});

test("환산값은 소수 첫째 자리로 반올림", () => {
  assert.equal(score({ max_hp: 50 }, "데몬어벤져", "STR"), 1.4);
  assert.equal(score({ max_hp: 35 }, "데몬어벤져", "STR"), 1);
});

test("정보 없음(null·키 없음)은 null, {}는 0", () => {
  const c = coef("레테", "INT");
  assert.equal(addOptionScore(null, c), null);
  assert.equal(addOptionScore(undefined, c), null);
  assert.equal(addOptionScore([], c), null);
  assert.equal(addOptionScore({}, c), 0);
  assert.equal(addOptionText(null, c), "");
  assert.equal(addOptionText(undefined, c), "");
  assert.equal(addOptionText({}, c), "");
});

test("계수표가 없거나 주스탯이 잘못되면 계수 null, 환산 null이며 문구는 유지", () => {
  for (const rules of [undefined, null, {}, { general: null }]) {
    assert.equal(addOptionCoefficients(rules, "레테", "INT"), null);
  }
  assert.equal(coef("레테", undefined), null);
  assert.equal(coef("레테", "XYZ"), null);
  assert.equal(addOptionScore({ int: 5 }, null), null);
  assert.equal(addOptionText({ int: 5 }, null), "INT 5");
});

test("모르는 키와 숫자가 아닌 값은 무시", () => {
  const option = { int: "100", str: NaN, dex: Infinity, luk: null, magic_power: 4, foo: 99, all_stat: "6", max_hp: {} };
  assert.equal(score(option, "레테", "INT"), 16);
  assert.equal(addOptionText(option, coef("레테", "INT")), "마력 4");
  assert.equal(score({ foo: 1 }, "레테", "INT"), 0);
  assert.equal(addOptionText({ foo: 1 }, coef("레테", "INT")), "");
});

test("문구: 환산 옵션을 앞에, 나머지는 정해진 순서, %와 착용 레벨 감소 표기", () => {
  const c = coef("레테", "INT");
  assert.equal(addOptionText({ int: 142, str: 35, luk: 35, magic_power: 4 }, c), "INT 142 · 마력 4 · STR 35 · LUK 35");
  assert.equal(addOptionText({ jump: 5, all_stat: 6, max_hp: 3500, int: 60 }, c), "INT 60 · 올스탯 6% · 최대 HP 3,500 · 점프력 5");
  assert.equal(addOptionText({ boss_damage: 2, damage: 1, armor: 3, equipment_level_decrease: 20, speed: 4 }, c),
    "방어력 3 · 이동속도 4 · 보스 데미지 2% · 데미지 1% · 착용 레벨 -20");
  assert.equal(addOptionText({ max_hp: 3500, str: 9, attack_power: 10 }, coef("데몬어벤져", "STR")), "공격력 10 · 최대 HP 3,500 · STR 9");
  assert.equal(addOptionText({ int: 1 }, coef("제논", "INT")), "INT 1");
});

// 렌더링
const item = (slot, fields = {}) => ({ item_equipment_slot: slot, item_name: "장비", starforce: "17", ...fields });
const character = (fields = {}) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 280, character_class: "레테" },
  stat: { STR: "100", DEX: "100", INT: "40000", LUK: "100" },
  item: [item("무기", { add_option: { int: 142, str: 35, luk: 35, magic_power: 4 } })], ...fields,
});
const render = (c, rules = RULES) => characterPane(c, null, new Map(), 0, undefined, rules);
const NOTE = /추옵 환산은 주스탯 기준 커뮤니티 계산식/;

test("추옵 줄과 안내 문구 표시", () => {
  const html = render(character());
  assert.match(html, /<span class="sub">추옵 INT 142 · 마력 4 · STR 35 · LUK 35 <span class="nw">\(환산 158\)<\/span><\/span>/);
  assert.match(html, NOTE);
  assert.match(html, /보스 데미지·데미지와 부스탯은 넣지 않았습니다/);
});

test("추옵 줄은 잠재 줄 다음에 위치", () => {
  const html = render(character({ item: [item("무기", { potential_option_1: "STR +9%", add_option: { int: 1 } })] }));
  assert.ok(html.indexOf("STR +9%") < html.indexOf("추옵 INT 1"));
});

test("환산 표시 형식: 0, 소수, 정수", () => {
  assert.match(render(character({ item: [item("무기", { add_option: { speed: 5 } })] })), /추옵 이동속도 5 <span class="nw">\(환산 0\)<\/span>/);
  const dva = character({ basic: { ...character().basic, character_class: "데몬어벤져" },
    item: [item("무기", { add_option: { max_hp: 50 } })] });
  assert.match(render(dva), /최대 HP 50 <span class="nw">\(환산 1\.4\)<\/span>/);
});

test("추가옵션이 없거나 정보가 없으면 줄과 안내 생략", () => {
  for (const add of [{}, null, undefined, { foo: 1 }]) {
    const html = render(character({ item: [item("무기", { add_option: add })] }));
    assert.doesNotMatch(html, /추옵|환산/);
    assert.match(html, /<h2>장비<\/h2>/);
  }
  assert.doesNotMatch(render(character({ item: [item("무기")] })), NOTE);
});

test("일부 장비만 추가옵션이 있으면 그 장비에만 줄 표시", () => {
  const html = render(character({ item: [item("무기", { add_option: { int: 5 } }), item("모자", { add_option: {} }), item("장갑")] }));
  assert.equal((html.match(/<span class="sub">추옵 /g) || []).length, 1);
  assert.equal((html.match(NOTE) || []).length, 1);
});

test("계수표가 없으면 환산만 빼고 옵션 문구는 표시", () => {
  for (const rules of [null, {}]) {
    const html = render(character(), rules);
    assert.match(html, /추옵 STR 35 · INT 142 · LUK 35 · 마력 4<\/span>/);
    assert.doesNotMatch(html, /환산 \d/);
  }
});

test("프리셋 장비에도 추옵 표시", () => {
  const html = render(character({
    item: [], item_presets: [[item("무기", { add_option: { int: 10 } })], [], [item("무기", { add_option: { int: 20 } })]], item_preset_no: 1,
  }));
  assert.match(html, /data-p="1">[^]*추옵 INT 10 <span class="nw">\(환산 10\)<\/span>/);
  assert.match(html, /data-p="3" hidden>[^]*추옵 INT 20 <span class="nw">\(환산 20\)<\/span>/);
  assert.match(html, NOTE);
});

test("직업별 계수 선택: 제논, 데몬어벤져, 주스탯 추정", () => {
  const xenon = character({ basic: { ...character().basic, character_class: "제논" },
    item: [item("무기", { add_option: { str: 10, dex: 10, luk: 10, attack_power: 2 } })] });
  assert.match(render(xenon), /환산 38\)/);
  const dex = character({ stat: { STR: "1", DEX: "9000", INT: "1", LUK: "1" },
    item: [item("무기", { add_option: { dex: 10, attack_power: 2, magic_power: 7 } })] });
  assert.match(render(dex), /환산 18\)/);
});

test("추옵 값을 이스케이프", () => {
  const html = render(character({ item: [item("무기", { add_option: { '<img src=x onerror="bad">': 5, int: 5 } })] }));
  assert.doesNotMatch(html, /<img src=x/);
  const bad = { int: 1 };
  const withClass = character({ basic: { ...character().basic, character_class: '<b>"x"</b>' }, item: [item("무기", { add_option: bad })] });
  assert.doesNotMatch(render(withClass), /<b>"x"/);
});

test("기존 characterPane 호출(계수표 인자 없음)이 그대로 동작", () => {
  const html = characterPane(character(), null, new Map(), 0);
  assert.match(html, /추옵 STR 35 · INT 142/);
  assert.doesNotMatch(html, /환산 \d/);
  assert.doesNotThrow(() => characterPane(character(), null, new Map(), 0, "g1"));
  assert.doesNotThrow(() => characterPane(character({ stat: undefined, item: undefined }), null, new Map(), 0, "g1", RULES));
});
