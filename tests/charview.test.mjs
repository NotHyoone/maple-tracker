import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OLD_VIEW_KEY, VIEW_KEY, VIEWS, WIDE_QUERY, bindCharView, charViewHtml, loadCharView, scrollUpDistance, shownViews, wideScreen,
} from "../web/js/charview.js";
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

// 폭을 바꿀 수 있는 가짜 matchMedia. value 가 null 이면 matchMedia 가 없는 환경
function useMedia(t, wide) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  const listeners = new Set(), queries = [];
  const media = {
    matches: !!wide,
    addEventListener: (type, fn) => { if (type === "change") listeners.add(fn); },
    removeEventListener: (type, fn) => { if (type === "change") listeners.delete(fn); },
  };
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: wide === null ? undefined : (query) => { queries.push(query); return media; },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "matchMedia", original);
    else delete globalThis.matchMedia;
  });
  const resize = (next) => { media.matches = next; listeners.forEach((fn) => fn({ matches: next })); };
  return { listeners, queries, resize };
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
  const m = html.match(/<div class="col-side" data-char-panel="summary"( hidden)?>([\s\S]*)<\/div><div class="col-main">([\s\S]*?)<div data-char-panel="todo"( hidden)?>([\s\S]*)<\/div><div data-char-panel="spec"( hidden)?>([\s\S]*)<\/div><\/div>$/);
  assert.ok(m, "summary, notice, todo, spec 순서");
  return { summary: m[2], notice: m[3], todo: m[5], spec: m[7], summaryHidden: !!m[1], todoHidden: !!m[4], specHidden: !!m[6] };
};
// 보이는 화면 이름 목록
const visible = (html) => {
  const p = panels(html);
  return VIEWS.filter((v) => !p[`${v}Hidden`]);
};
const pressed = (html) => [...html.matchAll(/data-char-view="(\w+)" class="(on)?" aria-pressed="(true|false)">([^<]*)</g)]
  .map((m) => [m[1], m[2] === "on", m[3], m[4]]);
const selected = (html) => pressed(html).filter((b) => b[2] === "true").map((b) => b[0]);

test("버튼 → 요약 → 내용 순서, 세 화면의 카드 목록과 순서, 중복·누락 없음", (t) => {
  useStorage(t, memStorage());
  const html = pane();
  const { summary, notice, todo, spec } = panels(html);
  assert.match(html, /^<div class="view-seg" role="group" aria-label="캐릭터 화면"><button[\s\S]*?<\/div><div class="col-side" data-char-panel="summary">/);
  assert.equal((summary.match(/data-power-card="c0"/g) ?? []).length, 1);
  assert.deepEqual(cardIds(summary), []);
  assert.equal(notice, "");
  assert.deepEqual([...html.matchAll(/data-char-panel="(\w+)"/g)].map((m) => m[1]), VIEWS);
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

test("정보가 거의 없는 캐릭터도 세 화면과 버튼이 있다", (t) => {
  useStorage(t, memStorage());
  const html = characterPane({ basic: { character_name: "빈캐릭터" } }, null, new Map(), NOW);
  const { todo, spec } = panels(html);
  assert.deepEqual(cardIds(todo), ["guide"]);
  assert.deepEqual(cardIds(spec), ["stat"]);
  assert.match(panels(html).summary, /data-power-card=/);
  assert.equal(pressed(html).length, 3);
});

test("오류 안내는 내용 영역 맨 위, 할 일·스펙 밖에 있어 어느 화면에서도 보이고 이스케이프한다", (t) => {
  const s = useStorage(t, memStorage());
  for (const wide of [false, true]) {
    useMedia(t, wide);
    for (const view of VIEWS) {
      store.save(VIEW_KEY, view, s);
      const html = pane(character({ errors: ["<b>실패</b>", "둘"] }));
      const { summary, notice, todo, spec } = panels(html);
      assert.equal(notice, '<p class="muted">일부 정보 조회 실패: &lt;b&gt;실패&lt;/b&gt;; 둘</p>', view);
      assert.doesNotMatch(summary + todo + spec, /일부 정보 조회 실패/);
    }
  }
  assert.doesNotMatch(pane(), /일부 정보 조회 실패/);
});

test("폭과 저장값별 눌린 버튼과 보이는 화면", (t) => {
  const s = useStorage(t, memStorage());
  const cases = [
    // 저장값, 좁은 화면 [버튼, 보이는 화면], 넓은 화면
    [null, "summary", ["summary"], "todo", ["summary", "todo"]],
    ["summary", "summary", ["summary"], "todo", ["summary", "todo"]],
    ["todo", "todo", ["todo"], "todo", ["summary", "todo"]],
    ["spec", "spec", ["spec"], "spec", ["summary", "spec"]],
    ["이상", "summary", ["summary"], "todo", ["summary", "todo"]],
  ];
  for (const [saved, narrowButton, narrowShown, wideButton, wideShown] of cases) {
    s.removeItem("maple-tracker:" + VIEW_KEY);
    if (saved !== null) store.save(VIEW_KEY, saved, s);
    for (const [wide, button, shown] of [[false, narrowButton, narrowShown], [true, wideButton, wideShown]]) {
      const media = useMedia(t, wide);
      const html = pane();
      assert.deepEqual(selected(html), [button], `${saved} ${wide}`);
      assert.deepEqual(visible(html), shown, `${saved} ${wide}`);
      assert.deepEqual(media.queries, [WIDE_QUERY]);
      assert.equal(store.load(VIEW_KEY, null, s), saved, "그리기만 해서는 저장값이 바뀌지 않는다");
    }
    assert.deepEqual(shownViews(saved, false), { current: narrowButton, shown: narrowShown });
    assert.deepEqual(shownViews(saved, true), { current: wideButton, shown: wideShown });
  }
});

test("버튼 이름과 순서: 처음에는 요약, 저장값 todo·spec 은 그대로 연다", (t) => {
  const s = useStorage(t, memStorage());
  assert.deepEqual(pressed(pane()), [["summary", true, "true", "요약"], ["todo", false, "false", "할 일"], ["spec", false, "false", "스펙"]]);
  for (const view of ["todo", "spec"]) {
    store.save(VIEW_KEY, view, s);
    assert.equal(loadCharView(s), view);
    assert.deepEqual(visible(pane()), [view]);
  }
});

test("저장값이 이상하거나 저장소가 막히면 요약", (t) => {
  const s = memStorage();
  for (const bad of ["SPEC", "", 1, null, true, { view: "spec" }, ["spec"]]) {
    store.save(VIEW_KEY, bad, s);
    assert.equal(loadCharView(s), "summary", JSON.stringify(bad));
  }
  s.setItem("maple-tracker:" + VIEW_KEY, "{깨짐");
  assert.equal(loadCharView(s), "summary");
  assert.equal(loadCharView(blocked), "summary");
  useStorage(t, blocked);
  assert.deepEqual(visible(pane()), ["summary"]);
  assert.match(charViewHtml({ summary: "요", todo: "가", spec: "나" }, "이상", false),
    /<div class="col-side" data-char-panel="summary">요<\/div><div class="col-main"><div data-char-panel="todo" hidden>가<\/div><div data-char-panel="spec" hidden>나<\/div><\/div>$/);
});

test("matchMedia 가 없는 환경에서는 좁은 화면으로 그리고 전환한다", (t) => {
  useStorage(t, memStorage());
  useMedia(t, null);
  assert.deepEqual(visible(pane()), ["summary"]);
  const { root, click, state } = fakeRoot();
  bindCharView(root, memStorage());
  bindCharView(root, memStorage());
  click(root.chars[0].buttons[2]);
  assert.deepEqual(state().map((c) => c.hidden), [[true, true, false], [true, true, false]]);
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
  const click = (button) => listeners.filter(([type]) => type === "click")
    .forEach(([, fn]) => fn({ target: { closest: (sel) => (sel === "[data-char-view]" ? button : null) } }));
  const state = () => chars.map((c) => ({ pressed: c.buttons.map((b) => b.attrs.get("aria-pressed")), hidden: c.panels.map((p) => p.hidden) }));
  return { root, click, state };
}

test("한 캐릭터에서 바꾸면 모든 캐릭터에 적용하고 저장, 다시 눌러도 그대로", (t) => {
  useMedia(t, false);
  const s = memStorage();
  const { root, click, state } = fakeRoot();
  bindCharView(root, s);
  click(root.chars[0].buttons[2]);
  const spec = { pressed: ["false", "false", "true"], hidden: [true, true, false] };
  assert.deepEqual(state(), [spec, spec]);
  assert.deepEqual(root.chars.map((c) => c.buttons.map((b) => b.classes.has("on"))), [[false, false, true], [false, false, true]]);
  assert.equal(loadCharView(s), "spec");
  click(root.chars[0].buttons[2]);
  assert.deepEqual(state(), [spec, spec]);
  click(root.chars[1].buttons[1]);
  const todo = { pressed: ["false", "true", "false"], hidden: [true, false, true] };
  assert.deepEqual(state(), [todo, todo]);
  assert.equal(loadCharView(s), "todo");
  click(root.chars[1].buttons[0]);
  const summary = { pressed: ["true", "false", "false"], hidden: [false, true, true] };
  assert.deepEqual(state(), [summary, summary]);
  assert.equal(loadCharView(s), "summary");
});

test("폭이 바뀌면 모든 캐릭터를 다시 맞추고 저장값은 그대로", (t) => {
  const media = useMedia(t, false);
  const s = memStorage();
  const { root, state } = fakeRoot();
  bindCharView(root, s);
  media.resize(true);
  const wide = { pressed: ["false", "true", "false"], hidden: [false, false, true] };
  assert.deepEqual(state(), [wide, wide]);
  assert.equal(store.load(VIEW_KEY, null, s), null);
  media.resize(false);
  const narrow = { pressed: ["true", "false", "false"], hidden: [false, true, true] };
  assert.deepEqual(state(), [narrow, narrow]);
  assert.equal(store.load(VIEW_KEY, null, s), null);
});

test("저장이 막혀도 전환되고, 고른 값은 폭이 바뀌어도 유지", (t) => {
  const media = useMedia(t, false);
  const { root, click, state } = fakeRoot();
  bindCharView(root, blocked);
  click(root.chars[0].buttons[2]);
  const hidden = () => state().map((c) => c.hidden);
  assert.deepEqual(hidden(), [[true, true, false], [true, true, false]]);
  media.resize(true);
  assert.deepEqual(hidden(), [[false, true, false], [false, true, false]]);
  media.resize(false);
  assert.deepEqual(hidden(), [[true, true, false], [true, true, false]]);
  click(root.chars[0].buttons[0]);
  media.resize(true);
  assert.deepEqual(hidden(), [[false, false, true], [false, false, true]]);
  media.resize(false);
  assert.deepEqual(hidden(), [[false, true, true], [false, true, true]]);
});

test("다시 bind 해도 클릭·초점·폭 리스너는 하나씩", (t) => {
  const media = useMedia(t, false);
  const { root } = fakeRoot();
  bindCharView(root, memStorage());
  bindCharView(root, memStorage());
  bindCharView(root, memStorage());
  assert.deepEqual(root.listeners.map(([type]) => type), ["click", "focusin", "focusout"]);
  assert.equal(media.listeners.size, 1);
  assert.doesNotThrow(() => bindCharView(null));
});

test("관련 없는 클릭·root 밖 버튼·모르는 값은 무시", (t) => {
  useMedia(t, false);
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

test("버튼 줄이 붙어 있을 때만 위로 올리고 아래로는 옮기지 않는다", () => {
  assert.equal(scrollUpDistance({ paneTop: 900, stickyTop: 45 }), 0);
  assert.equal(scrollUpDistance({ paneTop: 154, stickyTop: 45 }), 0);
  assert.equal(scrollUpDistance({ paneTop: 45, stickyTop: 45 }), 0);
  assert.equal(scrollUpDistance({ paneTop: 44, stickyTop: 45 }), -1);
  assert.equal(scrollUpDistance({ paneTop: -2000, stickyTop: 45 }), -2045);
});

test("누르면 붙어 있을 때만 스크롤하고, 붙지 않는 화면(넓은 화면)에서는 옮기지 않는다", (t) => {
  useMedia(t, false);
  const scrolls = [];
  let paneTop = 0, position = "sticky";
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    getComputedStyle: () => ({ position, top: "45px" }),
    scrollBy: (x, y) => scrolls.push([x, y]),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  const { root, click } = fakeRoot();
  bindCharView(root, memStorage());
  const button = root.chars[0].buttons[1];
  const seg = { closest: (sel) => (sel === ".pane" ? { getBoundingClientRect: () => ({ top: paneTop }) } : null) };
  button.closest = (sel) => (sel === ".view-seg" ? seg : null);
  for (paneTop of [200, 45]) click(button);
  assert.deepEqual(scrolls, []);
  paneTop = -300;
  click(button);
  assert.deepEqual(scrolls, [[0, -345]]);
  position = "static";
  click(button);
  assert.equal(scrolls.length, 1);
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

// --- 저장 키: 새 키 char:view2, 예전 char:view 는 읽기만 --------------------------------------

test("새 키가 예전 키보다 먼저이고, 새 키가 없거나 이상하면 예전 todo·spec 만 이어받는다", () => {
  assert.equal(VIEW_KEY, "char:view2");
  assert.equal(OLD_VIEW_KEY, "char:view");
  const cases = [
    // 새 키, 예전 키, 결과 (undefined 는 없음)
    ["todo", "spec", "todo"],
    ["summary", "spec", "summary"],
    [undefined, "todo", "todo"],
    [undefined, "spec", "spec"],
    ["이상", "spec", "spec"],
    [undefined, "summary", "summary"],
    [undefined, "SPEC", "summary"],
    [undefined, { view: "spec" }, "summary"],
    ["이상", undefined, "summary"],
    [undefined, undefined, "summary"],
  ];
  for (const [next, old, expected] of cases) {
    const s = memStorage();
    if (next !== undefined) store.save(VIEW_KEY, next, s);
    if (old !== undefined) store.save(OLD_VIEW_KEY, old, s);
    assert.equal(loadCharView(s), expected, JSON.stringify([next, old]));
  }
  const broken = memStorage();
  broken.setItem("maple-tracker:" + VIEW_KEY, "{깨짐");
  store.save(OLD_VIEW_KEY, "spec", broken);
  assert.equal(loadCharView(broken), "spec");
});

test("선택한 뒤에는 예전 페이지가 예전 키를 덮어써도 새 선택이 유지되고, 예전 키는 쓰거나 지우지 않는다", (t) => {
  useMedia(t, false);
  const s = memStorage(), writes = [];
  store.save(OLD_VIEW_KEY, "todo", s);
  const spy = {
    getItem: s.getItem,
    setItem: (k, v) => { writes.push(k); s.setItem(k, v); },
    removeItem: (k) => { writes.push(k); s.removeItem(k); },
  };
  const { root, click, state } = fakeRoot();
  bindCharView(root, spy);
  click(root.chars[0].buttons[0]);
  store.save(OLD_VIEW_KEY, "spec", s);
  assert.equal(loadCharView(s), "summary");
  bindCharView(root, spy);
  click(root.chars[0].buttons[2]);
  assert.deepEqual(state().map((c) => c.hidden), [[true, true, false], [true, true, false]]);
  assert.deepEqual(writes, ["maple-tracker:" + VIEW_KEY, "maple-tracker:" + VIEW_KEY]);
  assert.equal(store.load(OLD_VIEW_KEY, null, s), "spec");
});

// --- 폭 판단: matchMedia 가 없거나 addListener 만 있는 환경 ------------------------------------

// globalThis 의 속성을 바꿔 두고 끝나면 되돌린다
function useGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}
// matchMedia 없이 innerWidth 와 resize 만 있는 환경
function useWidth(t, width) {
  useMedia(t, null);
  const listeners = new Set();
  useGlobal(t, "innerWidth", width);
  useGlobal(t, "addEventListener", (type, fn) => { if (type === "resize") listeners.add(fn); });
  useGlobal(t, "removeEventListener", (type, fn) => { if (type === "resize") listeners.delete(fn); });
  const resize = (next) => { globalThis.innerWidth = next; listeners.forEach((fn) => fn()); };
  return { listeners, resize };
}

test("matchMedia 가 없으면 innerWidth 1100 이상이 넓은 화면, innerWidth 도 없으면 좁은 화면", (t) => {
  useStorage(t, memStorage());
  useMedia(t, null);
  assert.equal(wideScreen().matches(), false); // Node: innerWidth 없음
  for (const [width, wide] of [[375, false], [1099, false], [1100, true], [1280, true]]) {
    useWidth(t, width);
    assert.equal(wideScreen().matches(), wide, String(width));
    assert.deepEqual(visible(pane()), wide ? ["summary", "todo"] : ["summary"], String(width));
  }
});

test("matchMedia 가 없으면 resize 로 폭 변화를 감지하고, 다시 bind 해도 리스너는 하나", (t) => {
  const { listeners, resize } = useWidth(t, 375);
  const { root, state } = fakeRoot();
  bindCharView(root, memStorage());
  bindCharView(root, memStorage());
  assert.equal(listeners.size, 1);
  const hidden = () => state()[0].hidden;
  resize(1280);
  assert.deepEqual(hidden(), [false, false, true]);
  resize(800);
  assert.deepEqual(hidden(), [false, true, true]);
  let changes = 0;
  const unwatch = wideScreen().watch(() => { changes += 1; });
  for (const width of [500, 1099, 1100, 1500, 1101, 1099]) resize(width);
  assert.equal(changes, 2, "기준을 넘을 때만 알린다");
  unwatch();
  assert.equal(listeners.size, 1);
});

test("MediaQueryList 에 addListener 만 있으면 그것으로 걸고 떼며, 다시 bind 해도 리스너는 하나", (t) => {
  const listeners = new Set();
  const media = { matches: false, addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) };
  useGlobal(t, "matchMedia", () => media);
  const { root, state } = fakeRoot();
  bindCharView(root, memStorage());
  bindCharView(root, memStorage());
  assert.equal(listeners.size, 1);
  media.matches = true;
  listeners.forEach((fn) => fn(media));
  assert.deepEqual(state()[0].hidden, [false, false, true]);
  const unwatch = wideScreen().watch(() => {});
  assert.equal(listeners.size, 2);
  unwatch();
  assert.equal(listeners.size, 1);
});

// --- 넓어져 요약 버튼이 숨을 때의 초점 ---------------------------------------------------------

// 초점 이동까지 흉내 낸 fakeRoot. 캐릭터마다 버튼 줄(.view-seg)이 하나씩 있다
function focusRoot(t, saved) {
  const media = useMedia(t, false);
  const s = memStorage();
  if (saved) store.save(VIEW_KEY, saved, s);
  const fake = fakeRoot();
  const { root } = fake;
  const body = {};
  const doc = { body, activeElement: body };
  root.ownerDocument = doc;
  const fire = (type, event) => root.listeners.filter(([y]) => y === type).forEach(([, fn]) => fn(event));
  const calls = [];
  for (const [i, c] of root.chars.entries()) {
    const seg = { querySelector: (sel) => (sel === '[aria-pressed="true"]' ? c.buttons.find((b) => b.attrs.get("aria-pressed") === "true") : null) };
    c.buttons.forEach((b) => {
      b.rendered = true;
      b.getClientRects = () => (b.rendered ? [{}] : []);
      b.closest = (sel) => (sel === ".view-seg" ? seg : null);
      b.focus = (options) => {
        calls.push([i, b.dataset.charView, options]);
        move(b);
      };
    });
  }
  // 초점을 target 으로(null 이면 빈 곳)
  const move = (target) => {
    const from = doc.activeElement;
    if (from !== body) fire("focusout", { target: from, relatedTarget: target });
    doc.activeElement = target ?? body;
    if (target) fire("focusin", { target });
  };
  // CSS 가 버튼을 숨겨 브라우저가 초점을 뺀다. 이벤트를 내는 브라우저와 내지 않는 브라우저가 있다
  const drop = (button, event) => {
    button.rendered = false;
    if (event) fire("focusout", { target: button, relatedTarget: null });
    doc.activeElement = body;
  };
  bindCharView(root, s);
  return { ...fake, media, doc, calls, move, drop };
}
const opts = { preventScroll: true };

test("요약 버튼에 초점이 있을 때 넓어지면 같은 캐릭터의 눌린 버튼으로 옮긴다", (t) => {
  for (const [saved, pressedView] of [[null, "todo"], ["spec", "spec"]]) {
    for (const index of [0, 1]) {
      const f = focusRoot(t, saved);
      f.move(f.root.chars[index].buttons[0]);
      f.media.resize(true);
      assert.deepEqual(f.calls, [[index, pressedView, opts]], `${saved} ${index}`);
    }
  }
});

test("CSS 가 먼저 적용돼 초점이 이미 body 로 빠졌어도 옮긴다", (t) => {
  for (const event of [true, false]) {
    const f = focusRoot(t);
    const summary = f.root.chars[1].buttons[0];
    f.move(summary);
    f.drop(summary, event);
    f.media.resize(true);
    assert.deepEqual(f.calls, [[1, "todo", opts]], String(event));
  }
});

test("사용자가 이미 다른 곳으로 옮겼거나 초점을 뺐으면 건드리지 않는다", (t) => {
  const elsewhere = { dataset: {} };
  const scenarios = {
    "root 밖 요소": (f, summary) => { f.move(summary); f.move(elsewhere); },
    "빈 곳 누름": (f, summary) => { f.move(summary); f.move(null); },
    "다른 화면 버튼": (f, summary) => { f.move(summary); f.move(f.root.chars[0].buttons[2]); },
    "초점을 준 적 없음": () => {},
    "다른 화면 버튼에서 초점이 빠짐": (f) => { f.move(f.root.chars[0].buttons[1]); f.move(null); },
  };
  for (const [name, run] of Object.entries(scenarios)) {
    const f = focusRoot(t);
    run(f, f.root.chars[0].buttons[0]);
    const before = f.doc.activeElement;
    f.media.resize(true);
    assert.deepEqual(f.calls, [], name);
    assert.equal(f.doc.activeElement, before, name);
  }
});

test("넓힐 때만 옮긴다: 좁히기·처음 연결·한 번 옮긴 뒤의 다음 폭 변화에는 옮기지 않는다", (t) => {
  const f = focusRoot(t);
  assert.deepEqual(f.calls, []);
  const summary = f.root.chars[0].buttons[0];
  f.move(summary);
  f.media.resize(false);
  assert.deepEqual(f.calls, []);
  f.media.resize(true);
  f.move(null); // 옮겨 간 버튼에서 빈 곳으로
  f.media.resize(false);
  f.media.resize(true);
  assert.deepEqual(f.calls, [[0, "todo", opts]]);
});
