import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { challengersCard, bindChallengers, weekStart, weeklyKey, phaseKey, kstDate } from "../web/js/challengers.js";
import * as store from "../web/js/store.js";
import { renderGoalsTab } from "../web/js/goals.js";
import { characterPane } from "../web/js/render.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const RULES = read("../web/rules/challengers.json");
const LEVEL = read("../web/rules/level.json");

function memStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

const kst = (s) => Date.parse(s);
const char = (over = {}) => ({ basic: { character_name: "도전자", world_name: "챌린저스2", character_level: 262, character_exp_rate: "10.5", ...over } });
const at = (s) => kst(`${s}+09:00`);

test("비챌린저스 월드는 빈 문자열", () => {
  assert.equal(challengersCard(char({ world_name: "스카니아" }), RULES, at("2026-12-20T12:00:00"), memStorage()), "");
  assert.equal(challengersCard(char({ world_name: undefined }), RULES, at("2026-12-20T12:00:00"), memStorage()), "");
});

test("시즌 시작 전·월드 종료 후는 빈 문자열, 경계는 포함", () => {
  const s = memStorage();
  assert.equal(challengersCard(char(), RULES, at("2026-12-17T08:59:59"), s), "");
  assert.notEqual(challengersCard(char(), RULES, at("2026-12-17T09:00:00"), s), "");
  assert.notEqual(challengersCard(char(), RULES, at("2027-03-18T04:00:00"), s), "");
  assert.equal(challengersCard(char(), RULES, at("2027-03-18T04:00:01"), s), "");
});

test("규칙이 없거나 형식이 이상하면 빈 문자열", () => {
  const now = at("2026-12-20T12:00:00"), s = memStorage();
  for (const bad of [undefined, null, {}, [], "x", { season: null }, { season: { world_prefix: "챌린저스" } },
    { season: { ...RULES.season, start: "날짜아님" } }, { season: { ...RULES.season, world_prefix: "" } }]) {
    assert.equal(challengersCard(char(), bad, now, s), "");
  }
  assert.equal(challengersCard(char(), RULES, Number.NaN, s), "");
  assert.equal(challengersCard(null, RULES, now, s), "");
});

test("12-20: D-day 숫자, 1단계, 힐데 노멀 Lv.270 목표", () => {
  const html = challengersCard(char(), RULES, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /챌린저스 월드 시즌 5/);
  assert.match(html, /D-87/); // 12-20 → 3-17
  assert.match(html, /1단계/);
  assert.match(html, /목표 <b>Lv\.270<\/b>/);
  assert.match(html, /노멀 Lv\.270/);
  assert.match(html, /남은 레벨 8/);
  assert.doesNotMatch(html, /2단계 \(/);
  assert.match(html, /data-chal-auto="level-270" disabled> Lv\.270 달성 </);
  assert.match(html, /data-chal-phase="hilde-normal"> 힐데 노멀 격파</);
});

test("미션 마감 당일은 D-day, 마감 뒤는 보상 수령 기한 안내", () => {
  const s = memStorage();
  assert.match(challengersCard(char(), RULES, at("2027-03-17T12:00:00"), s), /D-day/);
  const after = challengersCard(char(), RULES, at("2027-03-18T01:00:00"), s);
  assert.match(after, /미션이 끝났습니다/);
  assert.match(after, /2027-03-24/);
  assert.doesNotMatch(after, /D-\d/);
});

test("2027-01-15는 2단계", () => {
  const html = challengersCard(char({ character_level: 275 }), RULES, at("2027-01-15T12:00:00"), memStorage());
  assert.match(html, /2단계 \(2027-01-01 ~ 2027-01-31\)/);
  assert.match(html, /목표 <b>Lv\.280<\/b>/);
  assert.match(html, /하드 Lv\.280/);
  assert.match(html, /남은 레벨 5/);
});

test("레벨 286은 모든 난이도 도전 가능, 285도 마찬가지", () => {
  for (const level of [285, 286]) {
    const html = challengersCard(char({ character_level: level }), RULES, at("2027-01-15T12:00:00"), memStorage());
    assert.match(html, /모든 난이도 도전 가능/);
    assert.doesNotMatch(html, /남은 레벨/);
  }
  assert.doesNotMatch(challengersCard(char({ character_level: 284 }), RULES, at("2027-01-15T12:00:00"), memStorage()), /모든 난이도/);
});

test("목표 티어 강조와 이후 티어는 접힘", () => {
  const html = challengersCard(char(), RULES, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /<b>그랜드마스터<\/b> <span class="chip new">목표<\/span>/);
  assert.match(html, /솔 야누스 스킬 강화권\(20레벨\)/);
  assert.equal(html.match(/class="chip new"/g).length, 1);
  const fold = /<details class="fold more"[^>]*>[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.match(fold, /목표 이후 티어 \(2개\)/);
  assert.match(fold, /슈퍼챌린저/);
  assert.doesNotMatch(html.replace(fold, ""), /슈퍼챌린저/);
  assert.match(html, /브론즈/);
});

test("상점 우선순위·공지 링크·확인 필요 안내", () => {
  const html = challengersCard(char(), RULES, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /카르마 스타포스 17성 강화권\(160제\)/);
  assert.match(html, /href="https:\/\/maplestory\.nexon\.com\/News\/Event\/1449"/);
  assert.match(html, /공지 원문 확인 필요/);
  assert.match(html, /티어별 필요 점수와 미션 단계별 점수/);
});

test("주 시작: 수요일 23:59와 목요일 00:00은 다른 주, 목요일 00:00과 다음 수요일 23:59는 같은 주", () => {
  assert.equal(weekStart(at("2026-12-23T23:59:00")), "2026-12-17");
  assert.equal(weekStart(at("2026-12-24T00:00:00")), "2026-12-24");
  assert.equal(weekStart(at("2026-12-30T23:59:00")), "2026-12-24");
  assert.equal(weekStart(at("2026-12-31T00:00:00")), "2026-12-31");
  assert.notEqual(weeklyKey("도전자", at("2026-12-23T23:59:00")), weeklyKey("도전자", at("2026-12-24T00:00:00")));
  assert.equal(weeklyKey("도전자", at("2026-12-24T00:00:00")), weeklyKey("도전자", at("2026-12-30T23:59:00")));
  assert.notEqual(weeklyKey("도전자", at("2026-12-24T00:00:00")), weeklyKey("다른이", at("2026-12-24T00:00:00")));
  // 기기 시간대와 무관하게 KST: UTC 15:00 은 KST 다음 날 00:00
  assert.equal(kstDate(Date.parse("2026-12-23T15:00:00Z")), "2026-12-24");
  assert.equal(weekStart(Date.parse("2026-12-23T15:00:00Z")), "2026-12-24");
});

test("until 이 지난 주간 항목은 숨기고, until 당일까지는 보임", () => {
  const s = memStorage();
  assert.match(challengersCard(char(), RULES, at("2027-02-14T23:00:00"), s), /챌린저스 길드 아레나/);
  const html = challengersCard(char(), RULES, at("2027-02-15T00:00:00"), s);
  assert.doesNotMatch(html, /챌린저스 길드 아레나/);
  assert.match(html, /챌린저스 서플라이 수령/);
  assert.match(challengersCard(char(), RULES, at("2026-12-20T12:00:00"), s), /data-chal-weekly="arena"/);
});

test("체크 상태 복원, 주가 바뀌면 초기화, 캐릭터별 분리", () => {
  const s = memStorage();
  const now = at("2026-12-25T12:00:00");
  store.save(weeklyKey("도전자", now), ["hilde", "pass"], s);
  const html = challengersCard(char(), RULES, now, s);
  assert.match(html, /data-chal-weekly="hilde" checked/);
  assert.match(html, /data-chal-weekly="pass" checked/);
  assert.doesNotMatch(html, /data-chal-weekly="supply" checked/);
  // 다음 주(목요일 00:00)는 비어 있다
  assert.doesNotMatch(challengersCard(char(), RULES, at("2026-12-31T00:00:00"), s), /checked/);
  // 다른 캐릭터는 비어 있다
  assert.doesNotMatch(challengersCard(char({ character_name: "다른이" }), RULES, now, s), /checked/);
  // 깨진 저장값은 무시
  store.save(weeklyKey("도전자", now), { hilde: true }, s);
  assert.doesNotMatch(challengersCard(char(), RULES, now, s), /checked/);
});

// change 이벤트 위임: 가짜 root 와 가짜 체크박스
function fakeRoot(key) {
  const listeners = new Map();
  const box = { dataset: { chalKey: key } };
  const root = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t, fn) => { if (listeners.get(t) === fn) listeners.delete(t); },
    contains: (n) => n === box,
    listeners,
  };
  const check = (id, checked) => {
    const input = { checked, dataset: { chalWeekly: id }, closest: (sel) => (sel === "[data-chal-box]" ? box : input) };
    listeners.get("change")({ target: { closest: (sel) => (sel === "[data-chal-weekly]" ? input : null) } });
  };
  return { root, check, box };
}

test("체크박스 변경이 저장소에 저장되고 다시 그리면 복원된다", () => {
  const s = memStorage();
  const now = at("2026-12-25T12:00:00");
  const { root, check } = fakeRoot(weeklyKey("도전자", now));
  bindChallengers(root, s);
  check("pass", true);
  check("hilde", true);
  check("pass", false);
  assert.deepEqual(store.load(weeklyKey("도전자", now), null, s), ["hilde"]);
  const html = challengersCard(char(), RULES, now, s);
  assert.match(html, /data-chal-weekly="hilde" checked/);
  assert.doesNotMatch(html, /data-chal-weekly="pass" checked/);
});

test("bindChallengers 를 다시 불러도 리스너는 하나, 관련 없는 변경은 무시", () => {
  const s = memStorage();
  const { root, check } = fakeRoot("challengers:weekly:x:2026-12-24");
  bindChallengers(root, s);
  bindChallengers(root, s);
  assert.equal(root.listeners.size, 1);
  root.listeners.get("change")({ target: { closest: () => null } });
  root.contains = () => false; // 카드 밖의 체크박스
  check("pass", true);
  assert.equal(store.load("challengers:weekly:x:2026-12-24", null, s), null);
  assert.doesNotThrow(() => bindChallengers(null, s));
});

test("규칙·캐릭터 값은 모두 이스케이프", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const rules = {
    season: { name: evil, world_prefix: "챌린저스", start: RULES.season.start, mission_end: RULES.season.mission_end,
      world_end: RULES.season.world_end, claim_until: RULES.season.claim_until },
    goal_tier: evil,
    boss: { name: evil, levels: [{ difficulty: evil, level: 300 }] },
    tiers: [{ name: evil, goal: true, rewards: [evil] }, { name: evil, rewards: [evil] }],
    phases: [{ name: evil, from: "2026-12-17", to: "2026-12-31", level_goal: 270, todos: [evil] }],
    weekly: [{ id: evil, text: evil }],
    shop_priority: [evil],
    notices: [{ id: 1449, title: evil }],
    unverified: [evil],
  };
  const html = challengersCard(char({ character_name: evil }), rules, at("2026-12-20T12:00:00"), memStorage());
  assert.ok(html.length > 0);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("깨진 규칙 항목은 건너뛰고 나머지를 그린다", () => {
  const rules = { ...RULES, tiers: "x", phases: [null, { from: 1 }], weekly: [null, { id: 3 }, { id: "ok", text: "정상" }],
    boss: { levels: "x" }, shop_priority: [1, null], notices: [{ id: "abc" }, { id: -1 }], unverified: null };
  const html = challengersCard(char(), rules, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /정상/);
  assert.doesNotMatch(html, /undefined|null|NaN/);
  assert.doesNotMatch(html, /maplestory\.nexon\.com\/News\/Event/);
});

const DAY = 864e5;
const P1 = "2026-12-20T12:00:00";
const card = (over, now = P1, rules = RULES, s = memStorage()) =>
  challengersCard(char(over), rules, at(now), s, LEVEL);
// "지금 단계" 구역만 잘라 낸다(보스·주간 구역의 문구와 섞이지 않게). 바로 뒤는 주간 할 일 묶음이거나 보스 제목
const phaseSection = (html) => /<h3>지금 단계[\s\S]*?(?=<div data-chal-box data-chal-key="challengers:weekly:|<h3>)/.exec(html)?.[0] ?? "";
const SEASON_START = at("2026-12-17T09:00:00");

test("단계 목표: 미달은 표시 없음, 같은 레벨·초과는 달성과 다음 목표", () => {
  const under = phaseSection(card({ character_level: 269 }));
  assert.match(under, /목표 <b>Lv\.270<\/b>/);
  assert.doesNotMatch(under, /class="good">달성<|다음 목표/);
  for (const level of [270, 278]) {
    const html = phaseSection(card({ character_level: level }));
    assert.match(html, /목표 <b>Lv\.270<\/b> <span class="good">달성<\/span> · 다음 목표 Lv\.280 \(2단계\)/);
  }
});

test("다음 목표는 현재 레벨보다 높은 첫 뒤 단계, 없으면 생략", () => {
  // 2단계 목표(280)도 넘었으면 3단계
  for (const level of [280, 282]) {
    assert.match(phaseSection(card({ character_level: level })), /다음 목표 Lv\.285 \(3단계\)/);
  }
  const all = phaseSection(card({ character_level: 285 }));
  assert.match(all, /class="good">달성</);
  assert.doesNotMatch(all, /다음 목표/);
  // 3단계(뒤에는 목표 없는 4단계만): 달성만
  const third = phaseSection(card({ character_level: 286 }, "2027-02-10T12:00:00"));
  assert.match(third, /목표 <b>Lv\.285<\/b> <span class="good">달성<\/span>/);
  assert.doesNotMatch(third, /다음 목표/);
  // 4단계: 목표 자체가 없음
  assert.doesNotMatch(phaseSection(card({ character_level: 290 }, "2027-03-05T12:00:00")), /목표|class="good"/);
});

test("레벨 항목은 자동 판정: 넘으면 checked disabled, 못 넘으면 disabled만", () => {
  for (const [level, checked] of [[269, false], [270, true], [278, true]]) {
    const html = card({ character_level: level });
    const input = /<input type="checkbox" data-chal-auto="level-270"[^>]*>/.exec(html)[0];
    assert.match(input, / disabled>/);
    assert.equal(/ checked/.test(input), checked, `Lv.${level}`);
    assert.doesNotMatch(input, /data-chal-phase/);
    // 격파는 레벨을 넘어도 수동
    assert.match(html, /data-chal-phase="hilde-normal">/);
  }
  // 저장값에 레벨 항목 id가 있어도 무시한다
  const s = memStorage();
  store.save(phaseKey("도전자", SEASON_START, "2026-12-17"), ["level-270"], s);
  assert.match(card({}, P1, RULES, s), /data-chal-auto="level-270" disabled>/);
});

test("레벨이 숫자가 아니면 달성 판정 없음", () => {
  for (const level of [undefined, null, "278", true]) {
    const html = card({ character_level: level });
    assert.match(phaseSection(html), /목표 <b>Lv\.270<\/b>/);
    assert.doesNotMatch(phaseSection(html), /class="good">달성<|다음 목표/);
    assert.match(html, /data-chal-auto="level-270" disabled>/);
    assert.match(html, /data-chal-phase="hilde-normal">/);
  }
});

function changePhase(root, box, id, checked) {
  const input = { checked, dataset: { chalPhase: id }, closest: (sel) => (sel === "[data-chal-box]" ? box : input) };
  root.listeners.get("change")({ target: { closest: (sel) => (sel === "[data-chal-phase]" ? input : null) } });
}

test("단계별 수동 체크 저장·복원, 단계·캐릭터·시즌별 분리, 주간 체크와 섞이지 않음", () => {
  const s = memStorage();
  const key = phaseKey("도전자", SEASON_START, "2026-12-17");
  assert.equal(key, "challengers:phase:도전자:2026-12-17:2026-12-17");
  const weekly = weeklyKey("도전자", at(P1));
  store.save(weekly, ["hilde"], s);
  assert.match(card({}, P1, RULES, s), new RegExp(`data-chal-key="${key}"`));
  const { root, box } = fakeRoot(key);
  bindChallengers(root, s);
  changePhase(root, box, "hilde-normal", true);
  changePhase(root, box, "exp-coupons", true);
  changePhase(root, box, "exp-coupons", false);
  assert.deepEqual(store.load(key, null, s), ["hilde-normal"]);
  assert.deepEqual(store.load(weekly, null, s), ["hilde"]);
  const html = card({}, P1, RULES, s);
  assert.match(html, /data-chal-phase="hilde-normal" checked>/);
  assert.match(html, /data-chal-phase="exp-coupons">/);
  assert.match(html, /data-chal-weekly="hilde" checked/);
  // 주가 바뀌어도 단계 체크는 남는다
  assert.match(card({}, "2026-12-31T12:00:00", RULES, s), /data-chal-phase="hilde-normal" checked>/);
  // 다른 단계·다른 캐릭터·다른 시즌은 비어 있다(같은 id를 써도)
  const same = { ...RULES, phases: [{ ...RULES.phases[0], from: "2026-12-18" }] };
  assert.doesNotMatch(card({}, P1, same, s), /data-chal-phase="hilde-normal" checked/);
  assert.doesNotMatch(card({ character_name: "다른이" }, P1, RULES, s), /data-chal-phase="hilde-normal" checked/);
  const season = { ...RULES, season: { ...RULES.season, start: "2026-12-18T09:00:00+09:00" } };
  assert.doesNotMatch(card({}, P1, season, s), /data-chal-phase="hilde-normal" checked/);
  // 깨진 저장값은 무시
  store.save(key, { "hilde-normal": true }, s);
  assert.doesNotMatch(card({}, P1, RULES, s), /data-chal-phase="hilde-normal" checked/);
});

const withTodos = (todos) => ({ ...RULES, phases: [{ name: "1단계", from: "2026-12-17", to: "2026-12-31", level_goal: 270, todos }] });

test("예전 문자열 할 일과 id 없는 항목은 체크박스 없이 문구만", () => {
  const html = phaseSection(card({}, P1, withTodos(["예전 할 일", { text: "id 없는 할 일" }])));
  assert.match(html, /<li><span>예전 할 일<\/span><\/li>/);
  assert.match(html, /<li><span>id 없는 할 일<\/span><\/li>/);
  assert.doesNotMatch(html, /<input/);
});

test("깨진 할 일 항목은 건너뛴다", () => {
  const html = phaseSection(card({ character_level: 278 }, P1, withTodos([null, 3, true, [], {}, "", { id: "a" },
    { id: "b", text: 5 }, { id: 7, text: "숫자 id" }, { id: "c", text: "문자 레벨", level: "270" }])));
  assert.equal(html.match(/<li>/g).length, 2);
  assert.match(html, /<li><span>숫자 id<\/span><\/li>/);
  assert.match(html, /data-chal-phase="c"> 문자 레벨</); // 정수가 아닌 level은 없는 것으로 본다
  assert.doesNotMatch(html, /undefined|null|NaN|\[object/);
  for (const todos of [undefined, "x", []]) assert.doesNotMatch(phaseSection(card({}, P1, withTodos(todos))), /<ul|data-chal-box/);
});

test("객체 할 일의 id·문구도 이스케이프", () => {
  const evil = '"><img src=x>';
  const html = card({}, P1, withTodos([{ id: evil, text: evil }, { id: evil, text: evil, level: 1 }]));
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /data-chal-phase="&quot;&gt;&lt;img src=x&gt;"/);
  assert.match(html, /data-chal-auto="&quot;&gt;&lt;img src=x&gt;"/);
});

test("규칙 파일의 할 일은 모두 객체이고 id는 단계 안에서 유일", () => {
  for (const phase of RULES.phases) {
    const ids = phase.todos.map((t) => t.id);
    for (const t of phase.todos) {
      assert.match(t.id, /^[a-z0-9-]+$/);
      assert.ok(typeof t.text === "string" && t.text);
      if ("level" in t) assert.ok(Number.isInteger(t.level));
    }
    assert.equal(new Set(ids).size, ids.length, phase.name);
  }
});

// 예상 일수 손계산용 경험치 표: 260=100, 261=200, 262=400, 263~269=각 100
const EXP = { exp: { 260: 100, 261: 200, 262: 400, ...Object.fromEntries([263, 264, 265, 266, 267, 268, 269].map((l) => [l, 100])) } };
// 260(50) → 262(100): 50 + 200 + 100 = 350, 2일 → 하루 175. 262(100)에서 270까지 300 + 700 = 1000 → 6일.
// 같은 기록의 % 합(50 + 100 + 25 = 175%p, 하루 87.5%)을 262 필요 경험치에 곱하면 하루 350 → 3일이 되어 부풀려진다
const HISTORY = [{ date: "2026-12-18", level: 260, exp: 50 }, { date: "2026-12-20", level: 262, exp: 100 }];
const climber = (over = {}) => ({ ...char({ character_exp: 100, character_exp_rate: "25" }), history: HISTORY, ...over });
const ending = (left, rules = RULES) => ({ ...rules, season: { ...rules.season,
  mission_end: left === null ? undefined : `${kstDate(at(P1) + left * DAY)}T23:59:00+09:00` } });
const estimate = (c, rules = RULES, levelRules = EXP, observed = null) =>
  challengersCard(c, rules, at(P1), memStorage(), levelRules, observed);
const daysOf = (html) => { const m = /약 (\d+)일/.exec(html); return m ? Number(m[1]) : null; };

test("힐데 예상 일수: 레벨업이 섞인 기록은 경험치 절대값으로 계산", () => {
  assert.equal(daysOf(estimate(climber())), 6);
  // 가이드의 % 속도는 더 이상 쓰지 않는다: 마감까지 3~5일이면 예전 방식은 '가능', 실제는 '어려움'
  for (const left of [3, 4, 5]) {
    const html = estimate(climber(), ending(left));
    assert.match(html, /지금 속도로는 시즌 안에 Lv\.270 도달이 어려움\(대략\)/);
    assert.doesNotMatch(html, /도달 가능/);
  }
});

test("시즌 안 도달 판정: 같은 날·여유는 가능, 마감 당일·후·마감 날짜 없음", () => {
  for (const left of [6, 7]) {
    const html = estimate(climber(), ending(left));
    assert.match(html, /지금 속도면 시즌 안에 Lv\.270 도달 가능\(대략\)/);
    assert.doesNotMatch(html, /어려움/);
  }
  assert.match(estimate(climber(), ending(0)), /어려움\(대략\)/);
  for (const left of [-1, null]) {
    const html = estimate(climber(), ending(left));
    assert.equal(daysOf(html), 6);
    assert.doesNotMatch(html, /시즌 안에/);
  }
});

test("기록 부족·0 이하·계산 불가면 일수와 판정을 생략", () => {
  const same = [{ date: "2026-12-18", level: 262, exp: 100 }, { date: "2026-12-20", level: 262, exp: 100 }];
  const cases = [[climber({ history: undefined }), EXP], [climber({ history: [] }), EXP],
    [climber({ history: HISTORY.slice(1) }), EXP], [climber({ history: same }), EXP],
    [climber({ history: [same[0], { ...same[1], exp: 50 }] }), EXP],
    [climber(), null], [climber(), { exp: { 262: 400 } }],
    [climber({ history: [{ date: "2026-12-18", level: 199, exp: 0 }, HISTORY[1]] }), EXP]];
  for (const [c, levelRules] of cases) {
    const html = estimate(c, RULES, levelRules);
    assert.match(html, /남은 레벨 8/);
    assert.equal(daysOf(html), null);
    assert.doesNotMatch(html, /시즌 안에/);
  }
  assert.equal(daysOf(estimate(climber({ basic: { ...climber().basic, character_level: 285 } }))), null);
});

test("목표 탭의 레벨 목표와 예상 일수가 같다(실측 경험치 표 포함)", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const s = memStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: s });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  // 199는 정확값 표에 없어 observed_exp 가 있어야 기록의 레벨업을 계산할 수 있다
  const observed = { 199: { required: 80 } };
  const levelRules = { exp: { ...EXP.exp, ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [200 + i, 10])) } };
  const c = climber({ history: [{ date: "2026-12-15", level: 199, exp: 30 }, ...HISTORY] });
  store.save("goals", [{ id: "g1", type: "level", char: "도전자", target: 270 }], s);
  const root = { innerHTML: "", querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [] };
  renderGoalsTab(root, { chars: [c], rules: { level: levelRules }, observed, setupTabs() {} });
  const goalDays = Number(/예상 기간[\s\S]*?약 (\d+)일/.exec(root.innerHTML)?.[1]);
  assert.ok(goalDays > 0);
  assert.equal(daysOf(estimate(c, RULES, levelRules, observed)), goalDays);
  assert.equal(daysOf(estimate(c, RULES, levelRules)), null);
});

test("characterPane 이 history 와 observed_exp 를 시즌 카드에 넘긴다", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: at(P1) });
  const c = climber({ history: [{ date: "2026-12-18", level: 199, exp: 30 }, HISTORY[1]] });
  const levelRules = { exp: { ...EXP.exp, ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [200 + i, 10])) } };
  const pane = (observed) => characterPane(c, null, new Map(), at(P1), "c0", null, null,
    { challengers: RULES, level: levelRules }, null, observed);
  assert.match(pane({ 199: { required: 80 } }), /지금 속도로 약 \d+일/);
  assert.doesNotMatch(pane(null), /지금 속도로 약 \d+일/);
});

test("레벨 자동 항목에만 '레벨로 자동 체크' 표시", () => {
  const html = phaseSection(card());
  assert.match(html, /Lv\.270 달성 <span class="sub">\(레벨로 자동 체크\)<\/span><\/label>/);
  assert.equal(html.match(/레벨로 자동 체크/g).length, 1);
});

test("규칙 파일 1~3단계는 레벨 항목, 힐데 항목 순으로 시작", () => {
  const hilde = ["hilde-normal", "hilde-hard", "hilde-extreme"];
  RULES.phases.slice(0, 3).forEach((p, i) => {
    assert.deepEqual(p.todos.slice(0, 2).map((t) => t.id), [`level-${p.level_goal}`, hilde[i]]);
    assert.equal(p.todos[0].level, p.level_goal);
  });
});

test("다음 단계 이름도 이스케이프", () => {
  const rules = { ...RULES, phases: [RULES.phases[0], { ...RULES.phases[1], name: "<img src=x>" }] };
  const html = card({ character_level: 270 }, P1, rules);
  assert.match(html, /다음 목표 Lv\.280 \(&lt;img src=x&gt;\)/);
  assert.doesNotMatch(html, /<img/);
});
