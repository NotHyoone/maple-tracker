// 목표 탭의 이벤트 연결(시세 저장, 설정 프리셋, 목표 추가·삭제)을 renderGoalsTab 을 통해 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderGoalsTab } from "../web/js/goals.js";

const noop = () => {};
const event = (target) => ({ preventDefault: noop, target });

function mockStorage(t, initial = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map(Object.entries(initial).map(([k, v]) => [`maple-tracker:${k}`, JSON.stringify(v)]));
  const state = { blocked: false, read: (key) => JSON.parse(values.get(`maple-tracker:${key}`) ?? "null") };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { if (state.blocked) throw new Error("차단"); values.set(key, value); },
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return state;
}

const element = (dataset = {}) => ({ dataset, textContent: "",
  addEventListener(type, fn) { this[type] = fn; } });

// innerHTML 을 다시 쓰면 querySelector 로 찾은 요소도 새것이 된다. 다시 그리기 전에 쓴 메시지는 남지 않는다.
function fakeRoot(lists = {}) {
  let html = "", nodes = {};
  const root = {
    renders: 0,
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; nodes = {}; root.renders++; },
    querySelector: (sel) => nodes[sel] ??= element(),
    querySelectorAll: (sel) => lists[sel] ?? [],
  };
  return root;
}

const context = () => ({ chars: [{ basic: { character_name: "테스트", character_level: 250, character_exp: 20 } }],
  rules: { level: {}, setups: { setups: [{ id: "hunt", label: "재획", keywords: ["재획"] }] } }, setupTabs: noop });

const priceTarget = (fragment, mpPer100m) => ({ fragment: { value: fragment }, mpPer100m: { value: mpPer100m } });

test("시세 저장: 바뀐 값만 새 날짜, 다시 그린 뒤 메시지, 저장 차단은 다시 그리지 않음", (t) => {
  const storage = mockStorage(t, { prices: { fragment: { value: 3e6, updated: "2026-01-01" } } });
  const root = fakeRoot();
  renderGoalsTab(root, context());
  root.querySelector("#price-form").submit(event(priceTarget("300", "2000")));
  assert.deepEqual(storage.read("prices").fragment, { value: 3e6, updated: "2026-01-01" });
  assert.equal(storage.read("prices").mpPer100m.value, 2000);
  assert.match(storage.read("prices").mpPer100m.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(root.renders, 2);
  assert.equal(root.querySelector("#price-msg").textContent, "저장했습니다.");

  storage.blocked = true;
  root.querySelector("#price-form").submit(event(priceTarget("", "")));
  assert.equal(root.renders, 2);
  assert.equal(root.querySelector("#price-msg").textContent, "저장하지 못했습니다 (브라우저 저장 차단)");
  assert.equal(storage.read("prices").mpPer100m.value, 2000);
});

test("설정 프리셋: 저장·불러오기·삭제의 성공과 실패 메시지", (t) => {
  const originalConfirm = globalThis.confirm;
  let answer = true;
  globalThis.confirm = () => answer;
  t.after(() => { globalThis.confirm = originalConfirm; });
  const storage = mockStorage(t, { goals: [] });
  const apply = element({ settingApply: "본캐" }), remove = element({ settingDelete: "본캐" });
  const root = fakeRoot({ "[data-setting-apply]": [apply], "[data-setting-delete]": [remove] });
  const save = (value) => root.querySelector("#setting-preset-form").submit(event({ elements: { presetName: { value } } }));
  const message = () => root.querySelector("#setting-preset-msg").textContent;
  renderGoalsTab(root, context());

  save("본캐");
  assert.equal(message(), "현재 설정을 저장했습니다.");
  assert.equal(storage.read("setting-presets")[0].name, "본캐");
  assert.equal(root.renders, 2);

  save("  ");
  assert.equal(message(), "프리셋 이름을 입력하세요.");
  storage.blocked = true;
  save("부캐");
  assert.equal(message(), "저장하지 못했습니다 (브라우저 저장 차단)");
  apply.click();
  assert.equal(message(), "설정을 모두 저장하지 못했습니다 (브라우저 저장 차단). 목표만 적용되었을 수 있습니다. 다시 불러와 주세요.");
  assert.equal(root.renders, 2);
  storage.blocked = false;

  apply.click();
  assert.equal(message(), "프리셋을 불러왔습니다.");
  assert.equal(root.renders, 3);
  answer = false;
  remove.click();
  assert.equal(storage.read("setting-presets").length, 1);
  answer = true;
  remove.click();
  assert.equal(message(), "프리셋을 삭제했습니다.");
  assert.deepEqual(storage.read("setting-presets"), []);
  assert.equal(root.renders, 4);
});

test("목표 삭제: 고른 목표만 지우고 다시 그림", (t) => {
  const goals = [{ id: "a", char: "테스트", type: "level", target: 260 },
    { id: "b", char: "테스트", type: "level", target: 270 }];
  const storage = mockStorage(t, { goals });
  const button = element({ del: "a" });
  const root = fakeRoot({ "[data-del]": [button] });
  renderGoalsTab(root, context());
  button.click();
  assert.deepEqual(storage.read("goals"), [goals[1]]);
  assert.equal(root.renders, 2);
  assert.ok(!root.innerHTML.includes('data-del="a"'));
  assert.ok(root.innerHTML.includes('data-del="b"'));
});

test("목표 추가: 종류별 값 저장 후 다시 그림, 템플릿 없는 세팅은 저장하지 않음", (t) => {
  const storage = mockStorage(t);
  let invalid = "";
  const field = (value) => ({ value, addEventListener: noop });
  const template = { ...field(""), reportValidity: noop, setCustomValidity: (text) => { invalid ||= text; } };
  const form = Object.assign(element({ char: "0" }), {
    type: field("symbol"), target: field("15"), symbol: field("*"), perDay: field("20"),
    elements: { deadline: field("") }, setupTemplate: template, setupText: field(" 재획 세팅 "),
    setupMin: field("2"), setupKind: field("main"), querySelectorAll: () => [], querySelector: () => ({}),
  });
  const root = fakeRoot({ ".goal-form": [form] });
  renderGoalsTab(root, context());

  form.submit(event());
  const [goal] = storage.read("goals");
  assert.deepEqual([goal.char, goal.type, goal.target, goal.symbol, goal.perDay], ["테스트", "symbol", 15, "*", 20]);
  assert.ok(!("deadline" in goal));
  assert.equal(root.renders, 2);

  form.type.value = "setup";
  form.submit(event());
  assert.equal(invalid, "세팅 템플릿을 선택하세요");
  assert.equal(storage.read("goals").length, 1);
  assert.equal(root.renders, 2);

  template.value = "hunt";
  form.submit(event());
  const added = storage.read("goals")[1];
  assert.deepEqual([added.setup, added.text, added.min, added.kind, added.target], ["hunt", "재획 세팅", 2, "main", 2]);
  assert.equal(root.renders, 3);
});
