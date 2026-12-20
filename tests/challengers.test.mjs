import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { challengersCard, bindChallengers, weekStart, weeklyKey, kstDate } from "../web/js/challengers.js";
import * as store from "../web/js/store.js";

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
  assert.equal(challengersCard(char({ world_name: "스카니아" }), null, RULES, at("2026-12-20T12:00:00"), memStorage()), "");
  assert.equal(challengersCard(char({ world_name: undefined }), null, RULES, at("2026-12-20T12:00:00"), memStorage()), "");
});

test("시즌 시작 전·월드 종료 후는 빈 문자열, 경계는 포함", () => {
  const s = memStorage();
  assert.equal(challengersCard(char(), null, RULES, at("2026-12-17T08:59:59"), s), "");
  assert.notEqual(challengersCard(char(), null, RULES, at("2026-12-17T09:00:00"), s), "");
  assert.notEqual(challengersCard(char(), null, RULES, at("2027-03-18T04:00:00"), s), "");
  assert.equal(challengersCard(char(), null, RULES, at("2027-03-18T04:00:01"), s), "");
});

test("규칙이 없거나 형식이 이상하면 빈 문자열", () => {
  const now = at("2026-12-20T12:00:00"), s = memStorage();
  for (const bad of [undefined, null, {}, [], "x", { season: null }, { season: { world_prefix: "챌린저스" } },
    { season: { ...RULES.season, start: "날짜아님" } }, { season: { ...RULES.season, world_prefix: "" } }]) {
    assert.equal(challengersCard(char(), null, bad, now, s), "");
  }
  assert.equal(challengersCard(char(), null, RULES, Number.NaN, s), "");
  assert.equal(challengersCard(null, null, RULES, now, s), "");
});

test("12-20: D-day 숫자, 1단계, 힐데 노멀 Lv.270 목표", () => {
  const html = challengersCard(char(), null, RULES, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /챌린저스 월드 시즌 5/);
  assert.match(html, /D-87/); // 12-20 → 3-17
  assert.match(html, /1단계/);
  assert.match(html, /목표 <b>Lv\.270<\/b>/);
  assert.match(html, /노멀 Lv\.270/);
  assert.match(html, /남은 레벨 8/);
  assert.doesNotMatch(html, /2단계 \(/);
  assert.match(html, /Lv\.270 달성 후 힐데 노멀 격파/);
});

test("미션 마감 당일은 D-day, 마감 뒤는 보상 수령 기한 안내", () => {
  const s = memStorage();
  assert.match(challengersCard(char(), null, RULES, at("2027-03-17T12:00:00"), s), /D-day/);
  const after = challengersCard(char(), null, RULES, at("2027-03-18T01:00:00"), s);
  assert.match(after, /미션이 끝났습니다/);
  assert.match(after, /2027-03-24/);
  assert.doesNotMatch(after, /D-\d/);
});

test("2027-01-15는 2단계", () => {
  const html = challengersCard(char({ character_level: 275 }), null, RULES, at("2027-01-15T12:00:00"), memStorage());
  assert.match(html, /2단계 \(2027-01-01 ~ 2027-01-31\)/);
  assert.match(html, /목표 <b>Lv\.280<\/b>/);
  assert.match(html, /하드 Lv\.280/);
  assert.match(html, /남은 레벨 5/);
});

test("레벨 286은 모든 난이도 도전 가능, 285도 마찬가지", () => {
  for (const level of [285, 286]) {
    const html = challengersCard(char({ character_level: level }), null, RULES, at("2027-01-15T12:00:00"), memStorage());
    assert.match(html, /모든 난이도 도전 가능/);
    assert.doesNotMatch(html, /남은 레벨/);
  }
  assert.doesNotMatch(challengersCard(char({ character_level: 284 }), null, RULES, at("2027-01-15T12:00:00"), memStorage()), /모든 난이도/);
});

test("힐데 예상 일수: 하루 평균 경험치와 레벨표가 있을 때만", () => {
  const now = at("2026-12-20T12:00:00"), s = memStorage();
  const guide = { analysis: { exp_per_day: 5 } };
  const html = challengersCard(char(), guide, RULES, now, s, LEVEL);
  const days = Number(/약 (\d+)일/.exec(html)?.[1]);
  assert.ok(days > 0 && Number.isInteger(days));
  // 레벨표 없음, 속도 없음·0·음수·숫자 아님이면 남은 레벨만
  for (const [g, lv] of [[guide, null], [null, LEVEL], [{ analysis: { exp_per_day: 0 } }, LEVEL],
    [{ analysis: { exp_per_day: -1 } }, LEVEL], [{ analysis: { exp_per_day: "5" } }, LEVEL]]) {
    const h = challengersCard(char(), g, RULES, now, s, lv);
    assert.match(h, /남은 레벨 8/);
    assert.doesNotMatch(h, /약 \d+일/);
  }
  // 속도가 2배면 일수는 절반 근처
  const fast = Number(/약 (\d+)일/.exec(challengersCard(char(), { analysis: { exp_per_day: 10 } }, RULES, now, s, LEVEL))?.[1]);
  assert.ok(fast < days);
});

test("목표 티어 강조와 이후 티어는 접힘", () => {
  const html = challengersCard(char(), null, RULES, at("2026-12-20T12:00:00"), memStorage());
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
  const html = challengersCard(char(), null, RULES, at("2026-12-20T12:00:00"), memStorage());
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
  assert.match(challengersCard(char(), null, RULES, at("2027-02-14T23:00:00"), s), /챌린저스 길드 아레나/);
  const html = challengersCard(char(), null, RULES, at("2027-02-15T00:00:00"), s);
  assert.doesNotMatch(html, /챌린저스 길드 아레나/);
  assert.match(html, /챌린저스 서플라이 수령/);
  assert.match(challengersCard(char(), null, RULES, at("2026-12-20T12:00:00"), s), /data-chal-weekly="arena"/);
});

test("체크 상태 복원, 주가 바뀌면 초기화, 캐릭터별 분리", () => {
  const s = memStorage();
  const now = at("2026-12-25T12:00:00");
  store.save(weeklyKey("도전자", now), ["hilde", "pass"], s);
  const html = challengersCard(char(), null, RULES, now, s);
  assert.match(html, /data-chal-weekly="hilde" checked/);
  assert.match(html, /data-chal-weekly="pass" checked/);
  assert.doesNotMatch(html, /data-chal-weekly="supply" checked/);
  // 다음 주(목요일 00:00)는 비어 있다
  assert.doesNotMatch(challengersCard(char(), null, RULES, at("2026-12-31T00:00:00"), s), /checked/);
  // 다른 캐릭터는 비어 있다
  assert.doesNotMatch(challengersCard(char({ character_name: "다른이" }), null, RULES, now, s), /checked/);
  // 깨진 저장값은 무시
  store.save(weeklyKey("도전자", now), { hilde: true }, s);
  assert.doesNotMatch(challengersCard(char(), null, RULES, now, s), /checked/);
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
  const html = challengersCard(char(), null, RULES, now, s);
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
  const html = challengersCard(char({ character_name: evil }), null, rules, at("2026-12-20T12:00:00"), memStorage());
  assert.ok(html.length > 0);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("깨진 규칙 항목은 건너뛰고 나머지를 그린다", () => {
  const rules = { ...RULES, tiers: "x", phases: [null, { from: 1 }], weekly: [null, { id: 3 }, { id: "ok", text: "정상" }],
    boss: { levels: "x" }, shop_priority: [1, null], notices: [{ id: "abc" }, { id: -1 }], unverified: null };
  const html = challengersCard(char(), null, rules, at("2026-12-20T12:00:00"), memStorage());
  assert.match(html, /정상/);
  assert.doesNotMatch(html, /undefined|null|NaN/);
  assert.doesNotMatch(html, /maplestory\.nexon\.com\/News\/Event/);
});
