// 강화 탭: 안쪽 탭의 id 연결, 하나만 선택, 접힘 저장값 무시, 렌더링 실패 격리, 예전 "기록" 탭 저장값 연결
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HISTORY_PANEL, migrateTabs, renderEnhanceTab } from "../web/js/enhancetab.js";
import { setupTabs } from "../web/js/tabs.js";
import * as store from "../web/js/store.js";

const rule = (name) => JSON.parse(readFileSync(new URL(`../web/rules/${name}.json`, import.meta.url)));
const RULES = { starforce: rule("starforce"), potentialMeta: rule("potential_meta"), hexaStat: rule("hexa_stat") };
const data = (rules = {}) => ({ rules: { ...RULES, ...rules }, events: [], history: {}, history_state: {} });

const IDS = ["tool-sf", "tool-cube", "tool-flame", "tool-hs", "tool-hist"];
const NOTE = /시뮬레이터는 직접 입력한 장비로/;

function mockStorage(t, initial = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map(Object.entries(initial).map(([k, v]) => [`maple-tracker:${k}`, JSON.stringify(v)]));
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return (key) => JSON.parse(values.get(`maple-tracker:${key}`) ?? "null");
}

function fakeEl(props = {}) {
  const classes = new Set(), attrs = new Map(), listeners = {};
  return {
    dataset: {}, innerHTML: "", attrs, classes,
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    setAttribute: (name, value) => attrs.set(name, String(value)),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    dispatch: (type, event = {}) => (listeners[type] || []).forEach((fn) => fn(event)),
    focus() {},
    ...props,
  };
}

// renderEnhanceTab 이 쓰는 DOM 만 흉내 낸다. 버튼과 패널은 그려진 HTML 에서 읽는다
function fakeTab() {
  const sims = fakeEl(), history = fakeEl({ id: "tool-hist" });
  let btns, panes;
  const buttons = () => btns ??= [...root.innerHTML.matchAll(/<button data-t="([^"]+)">([^<]+)<\/button>/g)]
    .map(([, id, label]) => fakeEl({ dataset: { t: id }, label }));
  const group = fakeEl({ querySelectorAll: () => buttons() });
  const root = fakeEl({
    querySelector: (sel) => ({ ".charsel": group, ".sim-tools": sims, "#tool-hist": history }[sel] ?? null),
    querySelectorAll: (sel) => (sel !== ".toolpane" ? [] : panes ??= [
      ...[...sims.innerHTML.matchAll(/class="toolpane" id="([^"]+)"/g)].map(([, id]) => fakeEl({ id })), history]),
  });
  const chunk = (id) => sims.innerHTML.split('<div class="toolpane" ').find((s) => s.startsWith(`id="${id}"`));
  return { root, sims, history, group, chunk, btns: buttons, panes: () => root.querySelectorAll(".toolpane") };
}

function assertSelected(tab, id) {
  assert.deepEqual(tab.panes().filter((p) => p.classes.has("on")).map((p) => p.id), [id]);
  assert.deepEqual(tab.btns().filter((b) => b.classes.has("on")).map((b) => b.dataset.t), [id]);
  assert.deepEqual(tab.btns().filter((b) => b.attrs.get("aria-selected") === "true").map((b) => b.dataset.t), [id]);
}

test("강화 탭: 안쪽 탭 5개의 이름과 버튼·패널 id 연결", (t) => {
  const saved = mockStorage(t);
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  assert.deepEqual(tab.btns().map((b) => b.label), ["스타포스", "큐브", "불꽃", "헥사 스탯", "내 기록"]);
  assert.deepEqual(tab.btns().map((b) => b.dataset.t), IDS);
  assert.deepEqual(tab.panes().map((p) => p.id), IDS);
  assert.equal(HISTORY_PANEL, "tool-hist");
  assert.match(tab.root.innerHTML, /^<div class="charsel">/);
  assert.equal(tab.group.attrs.get("aria-label"), "강화 도구");
  tab.btns().forEach((b, i) => {
    assert.equal(b.attrs.get("aria-controls"), IDS[i]);
    assert.equal(b.attrs.get("id"), `tab-${IDS[i]}`);
    assert.equal(tab.panes()[i].attrs.get("aria-labelledby"), `tab-${IDS[i]}`);
  });
  assertSelected(tab, "tool-sf");
  assert.equal(saved("tab:sim"), "tool-sf");
  assert.match(tab.history.innerHTML, /사용 기록/);
});

test("강화 탭: 하나만 선택되고, 다른 안쪽 탭을 다녀와도 그려진 내용을 다시 만들지 않음", (t) => {
  const saved = mockStorage(t);
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  const before = [tab.sims.innerHTML, tab.history.innerHTML];
  for (const i of [1, 2, 3, 4, 0]) {
    tab.btns()[i].dispatch("click");
    assertSelected(tab, IDS[i]);
    assert.equal(saved("tab:sim"), IDS[i]);
  }
  assert.deepEqual([tab.sims.innerHTML, tab.history.innerHTML], before);
});

test("강화 탭: 안내 문구는 시뮬레이터 패널마다 있고 내 기록에는 없음", (t) => {
  mockStorage(t);
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  for (const id of IDS.slice(0, 4)) assert.match(tab.chunk(id), NOTE, id);
  assert.doesNotMatch(tab.history.innerHTML, NOTE);
  assert.doesNotMatch(tab.root.innerHTML, NOTE);
});

test("강화 탭: 예전에 저장한 접힘 상태가 있어도 카드는 접기 없이 보임", (t) => {
  mockStorage(t, { "fold:sim:sf": false, "fold:sim:cube": false, "fold:sim:flame": false, "fold:sim:hs": false });
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  assert.doesNotMatch(tab.sims.innerHTML, /data-fold="sim:|class="card fold/);
  for (const [id, title] of [["tool-sf", "스타포스 강화"], ["tool-cube", "잠재능력·에디셔널 큐브"],
    ["tool-flame", "환생의 불꽃(추가옵션)"], ["tool-hs", "헥사 스탯"]]) {
    assert.ok(tab.chunk(id).startsWith(`id="${id}"><div class="card"><h2>${title}</h2>`), id);
  }
});

test("강화 탭: 저장한 안쪽 탭을 복원", (t) => {
  mockStorage(t, { "tab:sim": "tool-flame" });
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  assertSelected(tab, "tool-flame");
});

test("강화 탭: 시뮬레이터가 실패해도 내 기록은 보이고 패널마다 안내", (t) => {
  mockStorage(t);
  const tab = fakeTab();
  const d = data();
  Object.defineProperty(d.rules, "hexaStat", { get() { throw new Error("<고장>"); } });
  renderEnhanceTab(tab.root, d);
  assert.match(tab.history.innerHTML, /사용 기록/);
  assert.deepEqual(tab.panes().map((p) => p.id), IDS);
  for (const id of IDS.slice(0, 4)) assert.match(tab.chunk(id), /시뮬레이터를 표시하지 못했습니다: &lt;고장&gt;/, id);
  tab.btns()[4].dispatch("click");
  assertSelected(tab, "tool-hist");
});

test("강화 탭: 내 기록이 실패해도 시뮬레이터는 보임", (t) => {
  mockStorage(t);
  const tab = fakeTab();
  const d = data();
  Object.defineProperty(d, "history", { get() { throw new Error("<깨짐>"); } });
  renderEnhanceTab(tab.root, d);
  assert.match(tab.history.innerHTML, /기록을 표시하지 못했습니다: &lt;깨짐&gt;/);
  assert.match(tab.sims.innerHTML, /data-sim-act="sf:step"/);
  assert.doesNotMatch(tab.sims.innerHTML, /시뮬레이터를 표시하지 못했습니다/);
  assertSelected(tab, "tool-sf");
});

test("예전 기록 탭 저장값은 강화 탭의 내 기록으로 한 번 연결", (t) => {
  const saved = mockStorage(t, { "tab:main": "t-hist", "tab:sim": "tool-cube" });
  assert.equal(migrateTabs(), true);
  assert.equal(saved("tab:main"), "t-sim");
  assert.equal(saved("tab:sim"), "tool-hist");
  // 옮긴 뒤 고른 안쪽 탭은 다시 덮어쓰지 않는다
  store.save("tab:sim", "tool-hs");
  assert.equal(migrateTabs(), false);
  assert.equal(saved("tab:sim"), "tool-hs");
  // 큰 탭과 안쪽 탭 복원까지 이어진다
  store.save("tab:main", "t-hist");
  migrateTabs();
  const tab = fakeTab();
  renderEnhanceTab(tab.root, data());
  assertSelected(tab, "tool-hist");
  const ids = ["t-char", "t-event", "t-goal", "t-sim", "t-more"];
  const btns = ids.map((id) => fakeEl({ dataset: { t: id } })), panes = ids.map((id) => fakeEl({ id }));
  setupTabs(fakeEl({ querySelectorAll: () => btns }), panes, "tab:main", "화면");
  assert.deepEqual(panes.filter((p) => p.classes.has("on")).map((p) => p.id), ["t-sim"]);
});

test("예전 기록 탭이 아니거나 저장값이 없으면 바꾸지 않음", (t) => {
  const saved = mockStorage(t);
  assert.equal(migrateTabs(), false);
  assert.equal(saved("tab:main"), null);
  assert.equal(saved("tab:sim"), null);
  for (const value of ["t-char", "t-sim", "t-event", "gone", 3, null, ["t-hist"]]) {
    store.save("tab:main", value);
    assert.equal(migrateTabs(), false, String(value));
    assert.deepEqual(saved("tab:main"), value);
    assert.equal(saved("tab:sim"), null);
  }
});

test("저장이 막혀 있어도 연결에서 예외가 나지 않음", (t) => {
  const fail = () => { throw new Error("차단"); };
  assert.doesNotThrow(() => migrateTabs({ getItem: fail, setItem: fail }));
  assert.doesNotThrow(() => migrateTabs({ getItem: () => '"t-hist"', setItem: fail }));
  assert.doesNotThrow(() => migrateTabs({ getItem: () => "{깨진 값", setItem: fail }));
  // localStorage 접근 자체가 막힌 브라우저
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: fail });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  assert.equal(migrateTabs(), false);
  const tab = fakeTab();
  assert.doesNotThrow(() => renderEnhanceTab(tab.root, data()));
  assertSelected(tab, "tool-sf");
});
