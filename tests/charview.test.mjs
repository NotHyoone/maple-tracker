import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VIEW_KEY, VIEWS, bindCharView, charViewHtml, loadCharView, revealDistance } from "../web/js/charview.js";
import { challengersCard, phaseKey, weeklyKey } from "../web/js/challengers.js";
import { characterPane, heroInnerHtml } from "../web/js/render.js";
import * as store from "../web/js/store.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const CHALLENGERS = read("../web/rules/challengers.json");
const NOW = Date.parse("2026-12-20T12:00:00+09:00");
const RULES = { starforce: {}, starforceStats: {}, symbol: {}, challengers: CHALLENGERS };

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}
const blocked = { getItem() { throw new Error("차단"); }, setItem() { throw new Error("차단"); } };

function useStorage(t, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return value;
}

const ITEM = { item_equipment_slot: "모자", item_name: "모자", starforce: "17" };
const character = (over = {}) => ({
  basic: { character_name: "도전자", world_name: "챌린저스2", character_class: "은월", character_level: 262, character_exp_rate: "1" },
  stat: {},
  hexamatrix: [{ hexa_core_name: "코어", hexa_core_type: "스킬 코어", hexa_core_level: 1 }],
  symbol: [{ symbol_name: "심볼", symbol_level: 5 }],
  item: [ITEM],
  ability: { grade: "레전드리", preset_no: 1, lines: ["가"] },
  hyper_stat: { preset_no: 1, presets: [[{ stat_type: "INT", stat_level: 1 }], [], []] },
  propensity: { charisma: 10 },
  ...over,
});
const pane = (c = character(), group = "c0") => characterPane(c, null, new Map(), NOW, group, null, null, RULES);

// 카드(<details class="card …">)의 id 를 순서대로. 카드 안쪽 접기는 class="fold" 라 포함되지 않는다
const cardIds = (html) => [...html.matchAll(/<details class="card [^"]*" data-fold="char:[^:"]+:([^"]+)"/g)].map((m) => m[1]);
const panels = (html) => {
  const m = html.match(/<div data-char-panel="todo"( hidden)?>([\s\S]*)<\/div><div data-char-panel="spec"( hidden)?>([\s\S]*)<\/div><\/div>$/);
  assert.ok(m, "todo 다음 spec 화면");
  return { todo: m[2], spec: m[4], todoHidden: !!m[1], specHidden: !!m[3] };
};
const pressed = (html) => [...html.matchAll(/data-char-view="(\w+)" class="(on)?" aria-pressed="(true|false)">([^<]*)</g)]
  .map((m) => [m[1], m[2] === "on", m[3], m[4]]);

test("두 화면의 카드 목록과 순서, 중복·누락 없음", (t) => {
  useStorage(t, memStorage());
  const html = pane();
  const { todo, spec } = panels(html);
  assert.deepEqual(cardIds(todo), ["challengers", "guide", "upgrade"]);
  assert.deepEqual(cardIds(spec), ["stat", "item", "hexa", "symbol", "ability", "hyper", "inner"]);
  assert.deepEqual(cardIds(html), [...cardIds(todo), ...cardIds(spec)]);
  assert.equal(new Set(cardIds(html)).size, 10);
  assert.equal((html.match(/data-power-card=/g) ?? []).length, 1);
  assert.doesNotMatch(todo + spec, /data-power-card/);
});

test("챌린저스가 아닌 캐릭터: 할 일은 이벤트·강화 효율, 스펙은 같은 목록", (t) => {
  useStorage(t, memStorage());
  const c = character({ basic: { ...character().basic, world_name: "스카니아" } });
  const { todo, spec } = panels(pane(c));
  assert.deepEqual(cardIds(todo), ["guide", "upgrade"]);
  assert.deepEqual(cardIds(spec), ["stat", "item", "hexa", "symbol", "ability", "hyper", "inner"]);
});

test("정보가 거의 없는 캐릭터도 두 화면과 버튼이 있다", (t) => {
  useStorage(t, memStorage());
  const html = characterPane({ basic: { character_name: "빈캐릭터" } }, null, new Map(), NOW);
  const { todo, spec } = panels(html);
  assert.deepEqual(cardIds(todo), ["guide"]);
  assert.deepEqual(cardIds(spec), ["stat"]);
  assert.equal(pressed(html).length, 2);
});

test("오류 안내는 요약 카드 바로 아래, 두 화면 밖에 있고 이스케이프한다", (t) => {
  const s = useStorage(t, memStorage());
  for (const view of VIEWS) {
    store.save(VIEW_KEY, view, s);
    const html = pane(character({ errors: ["<b>실패</b>", "둘"] }));
    const [side, main] = html.split('<div class="col-main">');
    assert.match(side, /<\/details><\/div><p class="muted">일부 정보 조회 실패: &lt;b&gt;실패&lt;\/b&gt;; 둘<\/p><\/div>$/, view);
    assert.doesNotMatch(main, /일부 정보 조회 실패/);
  }
  assert.doesNotMatch(pane(), /일부 정보 조회 실패/);
});

test("버튼과 화면: 기본은 할 일, 저장값을 복원한다", (t) => {
  const s = useStorage(t, memStorage());
  let html = pane();
  assert.deepEqual(pressed(html), [["todo", true, "true", "할 일"], ["spec", false, "false", "스펙"]]);
  assert.match(html, /<div class="view-seg" role="group" aria-label="캐릭터 화면"><button type="button"/);
  assert.equal(panels(html).todoHidden, false);
  assert.equal(panels(html).specHidden, true);
  store.save(VIEW_KEY, "spec", s);
  html = pane();
  assert.deepEqual(pressed(html).map((b) => b[2]), ["false", "true"]);
  assert.equal(panels(html).todoHidden, true);
  assert.equal(panels(html).specHidden, false);
});

test("저장값이 이상하거나 저장소가 막히면 할 일", (t) => {
  const s = memStorage();
  for (const bad of ["SPEC", "", 1, null, true, { view: "spec" }, ["spec"]]) {
    store.save(VIEW_KEY, bad, s);
    assert.equal(loadCharView(s), "todo", JSON.stringify(bad));
  }
  s.setItem("maple-tracker:" + VIEW_KEY, "{깨짐");
  assert.equal(loadCharView(s), "todo");
  assert.equal(loadCharView(blocked), "todo");
  useStorage(t, blocked);
  assert.equal(panels(pane()).specHidden, true);
  assert.match(charViewHtml({ todo: "가", spec: "나" }, "이상"), /<div data-char-panel="todo">가<\/div><div data-char-panel="spec" hidden>나<\/div>$/);
});

// 버튼·화면만 있는 가짜 root (캐릭터 2명)
function fakeRoot() {
  const node = (dataset) => {
    const attrs = new Map(), classes = new Set();
    return {
      dataset, attrs, classes, hidden: false,
      classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
      setAttribute: (name, value) => attrs.set(name, value),
    };
  };
  const chars = [0, 1].map(() => ({
    buttons: VIEWS.map((v) => node({ charView: v })),
    panels: VIEWS.map((v) => node({ charPanel: v })),
  }));
  const listeners = [];
  const root = {
    listeners, chars,
    addEventListener: (type, fn) => listeners.push([type, fn]),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex(([y, f]) => y === type && f === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    contains: (n) => chars.some((c) => c.buttons.includes(n)),
    querySelectorAll: (sel) => chars.flatMap((c) => (sel === "[data-char-view]" ? c.buttons : sel === "[data-char-panel]" ? c.panels : [])),
  };
  const click = (button) => listeners.forEach(([, fn]) => fn({ target: { closest: (sel) => (sel === "[data-char-view]" ? button : null) } }));
  const state = () => chars.map((c) => ({ pressed: c.buttons.map((b) => b.attrs.get("aria-pressed")), hidden: c.panels.map((p) => p.hidden) }));
  return { root, click, state };
}

test("한 캐릭터에서 바꾸면 모든 캐릭터에 적용하고 저장, 다시 눌러도 그대로", () => {
  const s = memStorage();
  const { root, click, state } = fakeRoot();
  bindCharView(root, s);
  click(root.chars[0].buttons[1]);
  const spec = { pressed: ["false", "true"], hidden: [true, false] };
  assert.deepEqual(state(), [spec, spec]);
  assert.deepEqual(root.chars.map((c) => c.buttons.map((b) => b.classes.has("on"))), [[false, true], [false, true]]);
  assert.equal(loadCharView(s), "spec");
  click(root.chars[0].buttons[1]);
  assert.deepEqual(state(), [spec, spec]);
  click(root.chars[1].buttons[0]);
  const todo = { pressed: ["true", "false"], hidden: [false, true] };
  assert.deepEqual(state(), [todo, todo]);
  assert.equal(loadCharView(s), "todo");
});

test("저장이 막혀도 전환되고, 다시 bind 해도 리스너는 하나", () => {
  const { root, click, state } = fakeRoot();
  bindCharView(root, blocked);
  bindCharView(root, blocked);
  assert.equal(root.listeners.length, 1);
  click(root.chars[0].buttons[1]);
  assert.deepEqual(state().map((c) => c.hidden), [[true, false], [true, false]]);
  assert.doesNotThrow(() => bindCharView(null));
});

test("관련 없는 클릭·root 밖 버튼·모르는 값은 무시", () => {
  const s = memStorage();
  const { root, click, state } = fakeRoot();
  bindCharView(root, s);
  const before = state();
  click(null);
  click({ dataset: { charView: "spec" } }); // root 밖
  root.chars[0].buttons[1].dataset.charView = "other";
  click(root.chars[0].buttons[1]);
  assert.deepEqual(state(), before);
  assert.equal(store.load(VIEW_KEY, null, s), null);
});

test("요약 카드 다시 그리기(전투력 전환)에는 화면 버튼이 들어가지 않는다", (t) => {
  useStorage(t, memStorage());
  assert.doesNotMatch(heroInnerHtml(character(), null), /data-char-view|data-char-panel/);
});

// --- 챌린저스 카드 안 순서와 시즌 정보 접기 ----------------------------------------------------

const card = (rules = CHALLENGERS, s = memStorage(), videos = "") => challengersCard(character(), rules, NOW, s, null, null, videos);
const SEASON_INFO = 'data-fold="char:도전자:challengers:season-info"';

test("챌린저스 본문은 마감, 지금 단계, 이번 주, 시즌 보스, 시즌 정보, 영상 순서", (t) => {
  useStorage(t, memStorage());
  const html = card(CHALLENGERS, memStorage(), "<p>영상자리</p>");
  const order = ["미션 마감", "<h3>지금 단계", "<h3>이번 주 할 일", "<h3>힐데 도전", SEASON_INFO, "<h3>티어 보상",
    'data-fold="char:도전자:challengers:tiers-more"', "<h3>상점 우선순위", "<h3>공지</h3>", "<h3>공지 원문 확인 필요", "<p>영상자리</p></div></details>"]
    .map((s) => html.indexOf(s));
  assert.ok(order.every((pos, i) => pos >= 0 && (!i || pos > order[i - 1])), String(order));
  assert.ok(html.endsWith("<p>영상자리</p></div></details>"));
});

test("시즌 정보는 기본 접힘이고 저장한 펼침 상태를 따른다", (t) => {
  const s = useStorage(t, memStorage());
  assert.match(card(), new RegExp(`<details class="fold" ${SEASON_INFO}><summary><span class="fold-t">시즌 정보</span></summary>`));
  store.save("fold:char:도전자:challengers:season-info", true, s);
  assert.match(card(), new RegExp(`<details class="fold" ${SEASON_INFO} open>`));
  assert.match(card(), /<details class="card fold" data-fold="char:도전자:challengers" open>/);
});

test("시즌 정보에 넣을 것이 없으면 접기를 만들지 않고, 하나만 있어도 만든다", (t) => {
  useStorage(t, memStorage());
  const empty = { ...CHALLENGERS, tiers: [], shop_priority: [], notices: [], unverified: [] };
  for (const rules of [empty, { ...empty, tiers: undefined, shop_priority: "x", notices: [{ id: "a" }], unverified: [1] }]) {
    const html = card(rules);
    assert.doesNotMatch(html, /season-info|시즌 정보/);
    assert.match(html, /<h3>지금 단계/);
  }
  const only = {
    tiers: CHALLENGERS.tiers, shop_priority: CHALLENGERS.shop_priority,
    notices: CHALLENGERS.notices, unverified: CHALLENGERS.unverified,
  };
  for (const [key, value] of Object.entries(only)) {
    assert.match(card({ ...empty, [key]: value }), /<span class="fold-t">시즌 정보<\/span>/, key);
  }
});

test("체크 저장 키와 카드 접기 id 는 그대로", (t) => {
  useStorage(t, memStorage());
  const s = memStorage();
  const phase = "challengers:phase:도전자:2026-12-17:2026-12-17";
  const weekly = "challengers:weekly:도전자:2026-12-17";
  assert.equal(phaseKey("도전자", Date.parse(CHALLENGERS.season.start), "2026-12-17"), phase);
  assert.equal(weeklyKey("도전자", NOW), weekly);
  store.save(phase, ["hilde-normal"], s);
  store.save(weekly, ["hilde"], s);
  const html = card(CHALLENGERS, s);
  assert.ok(html.includes(`data-chal-key="${phase}"`));
  assert.ok(html.includes(`data-chal-key="${weekly}"`));
  assert.match(html, /data-chal-phase="hilde-normal" checked>/);
  assert.match(html, /data-chal-weekly="hilde" checked>/);
});

test("고른 화면이 아래에 있을 때만 버튼 줄과 함께 보이도록 옮긴다", () => {
  const size = { viewport: 800, header: 106, buttons: 54 };
  assert.equal(revealDistance({ ...size, panelTop: 200 }), 0);
  assert.equal(revealDistance({ ...size, panelTop: -500 }), 0);
  assert.equal(revealDistance({ ...size, panelTop: 599 }), 0);
  assert.equal(revealDistance({ ...size, panelTop: 780 }), 780 - 106 - 54 - 24);
});
