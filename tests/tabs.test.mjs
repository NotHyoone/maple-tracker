import { test } from "node:test";
import assert from "node:assert/strict";
import { setupTabs, tabScrollTop } from "../web/js/tabs.js";

// setupTabs 가 쓰는 DOM 만 흉내 낸 요소
function fakeEl(props = {}) {
  const classes = new Set(), attrs = new Map(), listeners = {};
  return {
    dataset: {}, ...props, attrs, classes, focused: 0,
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    setAttribute: (name, value) => attrs.set(name, String(value)),
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    dispatch: (type, event = {}) => (listeners[type] || []).forEach((fn) => fn(event)),
    focus() { this.focused += 1; },
  };
}

function makeTabs(ids) {
  const btns = ids.map((t) => fakeEl({ dataset: { t } }));
  const panes = ids.map((id) => fakeEl({ id }));
  const group = fakeEl({ querySelectorAll: () => btns });
  return { group, btns, panes };
}

// localStorage 를 가짜로 바꿔 실행한다
function withStorage(initial, run) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const mem = new Map(Object.entries(initial).map(([k, v]) => [`maple-tracker:${k}`, JSON.stringify(v)]));
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v),
  } });
  try {
    run((key) => JSON.parse(mem.get(`maple-tracker:${key}`) ?? "null"));
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
}

const press = (btn, key, mods = {}) => {
  const event = { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, prevented: false,
    preventDefault() { this.prevented = true; }, ...mods };
  btn.dispatch("keydown", event);
  return event;
};

// 선택 상태가 .on · aria-selected · tabindex · 패널에 모두 같게 반영됐는지
function assertSelected({ btns, panes }, index) {
  assert.deepEqual(btns.map((b) => b.classes.has("on")), btns.map((_, i) => i === index));
  assert.deepEqual(btns.map((b) => b.attrs.get("aria-selected")), btns.map((_, i) => String(i === index)));
  assert.deepEqual(btns.map((b) => b.attrs.get("tabindex")), btns.map((_, i) => (i === index ? "0" : "-1")));
  assert.deepEqual(panes.map((p) => p.classes.has("on")), panes.map((_, i) => i === index));
}

test("탭: 역할과 속성, 처음에는 첫 탭 선택, 초점은 옮기지 않음", () => withStorage({}, (stored) => {
  const t = makeTabs(["c0", "c1", "c2"]);
  setupTabs(t.group, t.panes, "tab:character", "캐릭터 선택");
  assert.equal(t.group.attrs.get("role"), "tablist");
  assert.equal(t.group.attrs.get("aria-label"), "캐릭터 선택");
  t.btns.forEach((b, i) => {
    assert.equal(b.attrs.get("type"), "button");
    assert.equal(b.attrs.get("role"), "tab");
    assert.equal(b.attrs.get("id"), `tab-c${i}`);
    assert.equal(b.attrs.get("aria-controls"), `c${i}`);
  });
  t.panes.forEach((p, i) => {
    assert.equal(p.attrs.get("role"), "tabpanel");
    assert.equal(p.attrs.get("aria-labelledby"), `tab-c${i}`);
    assert.equal(p.attrs.has("tabindex"), false);
  });
  assertSelected(t, 0);
  assert.equal(stored("tab:character"), "c0");
  assert.deepEqual(t.btns.map((b) => b.focused), [0, 0, 0]);
}));

test("탭: 클릭하면 선택하고 저장", () => withStorage({}, (stored) => {
  const t = makeTabs(["c0", "c1", "c2"]);
  setupTabs(t.group, t.panes, "tab:character", "캐릭터 선택");
  t.btns[2].dispatch("click");
  assertSelected(t, 2);
  assert.equal(stored("tab:character"), "c2");
}));

test("탭: 저장한 탭을 복원하고 초점은 옮기지 않음", () => withStorage({ "tab:main": "b" }, () => {
  const t = makeTabs(["a", "b", "c"]);
  setupTabs(t.group, t.panes, "tab:main", "화면");
  assertSelected(t, 1);
  assert.deepEqual(t.btns.map((b) => b.focused), [0, 0, 0]);
}));

test("탭: 저장한 탭이 없어졌으면 첫 탭", () => withStorage({ "tab:main": "gone" }, (stored) => {
  const t = makeTabs(["a", "b"]);
  setupTabs(t.group, t.panes, "tab:main", "화면");
  assertSelected(t, 0);
  assert.equal(stored("tab:main"), "a");
}));

test("탭: 좌우 방향키는 끝에서 순환, Home·End 는 처음·끝, 선택과 초점이 함께 이동", () => withStorage({}, (stored) => {
  const t = makeTabs(["a", "b", "c"]);
  setupTabs(t.group, t.panes, "tab:main", "화면");
  for (const [from, key, to] of [[0, "ArrowRight", 1], [1, "ArrowRight", 2], [2, "ArrowRight", 0],
    [0, "ArrowLeft", 2], [2, "ArrowLeft", 1], [1, "Home", 0], [0, "End", 2]]) {
    const before = t.btns[to].focused;
    assert.equal(press(t.btns[from], key).prevented, true, `${from} ${key}`);
    assertSelected(t, to);
    assert.equal(t.btns[to].focused, before + 1, `${from} ${key}`);
    assert.equal(stored("tab:main"), ["a", "b", "c"][to]);
  }
}));

test("탭: 수정 키 조합과 다른 키는 아무것도 하지 않음", () => withStorage({}, () => {
  const t = makeTabs(["a", "b", "c"]);
  setupTabs(t.group, t.panes, "tab:main", "화면");
  const ignored = [["ArrowLeft", { altKey: true }], ["ArrowRight", { ctrlKey: true }], ["Home", { metaKey: true }],
    ["End", { shiftKey: true }], ["ArrowUp"], ["ArrowDown"], ["Tab"], ["Enter"], [" "], ["a"]];
  for (const [key, mods] of ignored) {
    assert.equal(press(t.btns[0], key, mods).prevented, false, key);
    assertSelected(t, 0);
  }
  assert.deepEqual(t.btns.map((b) => b.focused), [0, 0, 0]);
}));

test("탭: 버튼이 0개여도 오류 없이 아무것도 저장하지 않음", () => withStorage({}, (stored) => {
  const t = makeTabs([]);
  assert.doesNotThrow(() => setupTabs(t.group, t.panes, "tab:character", "캐릭터 선택"));
  assert.equal(t.group.attrs.has("role"), false);
  assert.equal(stored("tab:character"), null);
}));

test("탭: 중첩된 두 묶음은 서로 간섭하지 않음", () => withStorage({}, (stored) => {
  const main = makeTabs(["t-char", "t-goal"]), sel = makeTabs(["c0", "c1"]);
  setupTabs(main.group, main.panes, "tab:main", "화면");
  setupTabs(sel.group, sel.panes, "tab:character", "캐릭터 선택");
  press(sel.btns[0], "ArrowRight");
  assertSelected(sel, 1);
  assertSelected(main, 0);
  press(main.btns[0], "End");
  assertSelected(main, 1);
  assertSelected(sel, 1);
  assert.equal(stored("tab:main"), "t-goal");
  assert.equal(stored("tab:character"), "c1");
}));

test("탭: 처음 표시와 저장된 탭 복원 때는 알리지 않고, 클릭·키보드로 다른 탭을 고를 때만 알림", () => {
  for (const saved of [{}, { "tab:main": "c" }, { "tab:main": "gone" }]) {
    withStorage(saved, () => {
      const t = makeTabs(["a", "b", "c"]);
      const changed = [];
      setupTabs(t.group, t.panes, "tab:main", "화면", (id) => changed.push(id));
      assert.deepEqual(changed, []);
    });
  }
  withStorage({}, () => {
    const t = makeTabs(["a", "b", "c"]);
    const changed = [];
    setupTabs(t.group, t.panes, "tab:main", "화면", (id) => changed.push(id));
    t.btns[0].dispatch("click");               // 이미 고른 탭
    press(t.btns[0], "Home");                  // 이미 첫 탭
    press(t.btns[0], "ArrowDown");             // 다루지 않는 키
    press(t.btns[0], "ArrowRight", { altKey: true });
    assert.deepEqual(changed, []);
    t.btns[1].dispatch("click");
    press(t.btns[1], "ArrowRight");
    press(t.btns[2], "Home");
    t.btns[0].dispatch("click");
    assert.deepEqual(changed, ["b", "c", "a"]);
  });
});

test("탭: 안쪽 탭을 바꿔도 큰 탭의 알림은 울리지 않음", () => withStorage({}, () => {
  const main = makeTabs(["t-char", "t-goal"]), sel = makeTabs(["c0", "c1"]);
  let moved = 0;
  setupTabs(main.group, main.panes, "tab:main", "화면", () => { moved += 1; });
  setupTabs(sel.group, sel.panes, "tab:character", "캐릭터 선택");
  sel.btns[1].dispatch("click");
  press(sel.btns[1], "ArrowLeft");
  assert.equal(moved, 0);
  main.btns[1].dispatch("click");
  assert.equal(moved, 1);
}));

test("큰 탭 이동: 좁은 화면은 제목이 숨는 위치까지만 올리고, 넓은 화면은 맨 위", () => {
  const narrow = (scrollY) => tabScrollTop({ scrollY, titleHeight: 57, wide: false });
  assert.equal(narrow(0), 0);
  assert.equal(narrow(30), 30);
  assert.equal(narrow(57), 57);
  assert.equal(narrow(58), 57);
  assert.equal(narrow(800), 57);
  assert.equal(tabScrollTop({ scrollY: 800, titleHeight: 57.4, wide: false }), 58);
  for (const scrollY of [0, 30, 800]) assert.equal(tabScrollTop({ scrollY, titleHeight: 57, wide: true }), 0, String(scrollY));
});

test("탭: measure 는 화면이 바뀌기 전에 부르고 그 값을 onChange 에 넘긴다", () => withStorage({}, () => {
  const t = makeTabs(["a", "b"]);
  const seen = [];
  setupTabs(t.group, t.panes, "tab:main", "화면", (id, before) => seen.push([id, before]),
    () => t.panes.findIndex((p) => p.classes.has("on")));
  assert.deepEqual(seen, []);
  t.btns[1].dispatch("click");
  press(t.btns[1], "Home");
  t.btns[0].dispatch("click"); // 이미 고른 탭
  assert.deepEqual(seen, [["b", 0], ["a", 1]]);
}));
