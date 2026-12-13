import { test } from "node:test";
import assert from "node:assert/strict";
import { bindFolds, fold, foldCard, foldState } from "../web/js/fold.js";
import { esc } from "../web/js/format.js";
import { load, save } from "../web/js/store.js";
import { accountCard, backupCard, characterPane, eventCard, rosterCard } from "../web/js/render.js";
import { renderGoalsTab } from "../web/js/goals.js";

function mockStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return storage;
}

test("접기 마크업은 id를 이스케이프하고 제목 HTML과 선택적 요약을 보존", () => {
  const id = 'id"<&', title = `${esc("<제목>&")} <span class="sub">12개</span>`;
  assert.equal(fold({ id, title, meta: esc("<요약>"), open: true, body: "내용", cls: "x" }),
    '<details class="fold x" data-fold="id&quot;&lt;&amp;" open><summary><span class="fold-t">&lt;제목&gt;&amp; <span class="sub">12개</span></span> <span class="fold-m">&lt;요약&gt;</span></summary><div class="fold-b">내용</div></details>');
  assert.equal(fold({ id, title: "제목", body: "내용" }),
    '<details class="fold" data-fold="id&quot;&lt;&amp;"><summary><span class="fold-t">제목</span></summary><div class="fold-b">내용</div></details>');
  assert.match(foldCard({ id, title, body: "내용" }), /<summary><h2>&lt;제목&gt;&amp; <span class="sub">12개<\/span><\/h2><\/summary>/);
});

test("접기는 저장된 boolean을 우선하고 저장소 오류나 잘못된 값은 기본값 사용", (t) => {
  const storage = mockStorage(t);
  const args = { id: "shared", title: "제목", body: "내용" };
  assert.equal(foldState("shared", true, storage), true);
  save("fold:shared", false, storage);
  assert.doesNotMatch(fold({ ...args, open: true }), / open>/);
  save("fold:shared", true, storage);
  assert.match(foldCard(args), / open>/);
  save("fold:shared", "true", storage);
  assert.equal(foldState("shared", false, storage), false);
  const blocked = { getItem() { throw new Error("차단"); } };
  assert.equal(foldState("shared", true, blocked), true);
  assert.equal(foldState("shared", false, blocked), false);
});

test("toggle은 캡처에서 한 번 등록하고 초기 렌더링 대신 실제 상태 변경을 저장", (t) => {
  mockStorage(t);
  const original = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  let observe, toggle, bindings = 0;
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: class {
    constructor(callback) { observe = callback; }
    observe() {}
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "MutationObserver", original);
    else delete globalThis.MutationObserver;
  });
  const id = "goal:add:테스트";
  const key = "fold:" + id;
  const details = () => ({ open: true, dataset: { fold: id }, matches: (sel) => sel === "details[data-fold]" });
  const initial = details();
  const root = {
    querySelectorAll: () => [initial],
    addEventListener: (name, callback, capture) => {
      assert.equal(name, "toggle");
      assert.equal(capture, true);
      bindings++;
      toggle = callback;
    },
  };
  bindFolds(root);
  bindFolds(root);
  assert.equal(bindings, 1);
  toggle({ target: initial });
  assert.equal(load(key, null), null);
  initial.open = false;
  toggle({ target: initial });
  assert.equal(load(key, null), false);
  const added = details();
  observe([{ addedNodes: [{ querySelectorAll: () => [added] }] }]);
  toggle({ target: added });
  assert.equal(load(key, null), false);
  added.open = false;
  toggle({ target: added });
  added.open = true;
  toggle({ target: added });
  assert.equal(load(key, null), true);
  toggle({ target: { matches: () => false, open: false } });
  assert.equal(load(key, null), true);
});

test("영웅 카드는 항상 펼쳐 표시하고, 캐릭터별 접기와 내실 할 일·추천 표시를 유지", () => {
  const recommendations = Array.from({ length: 5 }, (_, i) => ({ title: `추천 내용 ${i + 1}`, score: 1 }));
  const html = characterPane({ basic: { character_name: "테스트" }, hexamatrix: [{ hexa_core_name: "코어" }],
    item: [{ item_name: "아이템" }] }, { analysis: { hexa_avg: 18.3, starforce_avg: 17.2, inner_todo: ["할 일"] }, recommendations },
  new Map(), 0, "c5");
  assert.match(html, /^<div class="card" data-power-card="c5"><div class="hero">\s*<img [^>]*>\s*<div><div class="name">테스트<\/div>/);
  assert.doesNotMatch(html, /data-fold="char:테스트:hero"/);
  assert.match(html, /<details class="card fold" data-fold="char:테스트:guide" open>/);
  assert.match(html, /<details class="card fold" data-fold="char:테스트:hexa"><summary><h2>HEXA 코어<\/h2> <span class="fold-m">평균 Lv\.18\.3 · 1개/);
  assert.match(html, /<details class="card fold" data-fold="char:테스트:item"><summary><h2>장비<\/h2> <span class="fold-m">평균 17\.2성/);
  const [visible, more] = html.split('<details class="fold" data-fold="char:테스트:recs-more">');
  assert.match(visible, /<h3>내실 할 일<\/h3>.*할 일/);
  assert.equal((visible.match(/class="rec"/g) ?? []).length, 3);
  assert.match(more, /추천 2개 더 보기/);
  assert.equal((more.match(/class="rec"/g) ?? []).length, 2);
});

test("추천 10개 중 앞 3개를 기본 표시하고 다음 5개만 접기에 표시", () => {
  const recommendations = Array.from({ length: 10 }, (_, i) => ({ title: "추천 내용 " + (i + 1), score: 1 }));
  const html = characterPane({ basic: { character_name: "테스트" } }, { recommendations }, new Map(), 0);
  const [visible, rest] = html.split('<details class="fold" data-fold="char:테스트:recs-more">');
  assert.ok(rest);
  const [more] = rest.split("</details>");
  const titles = (part) => [...part.matchAll(/>추천 내용 (\d+)<\/a>/g)].map((m) => Number(m[1]));
  assert.deepEqual(titles(visible), [1, 2, 3]);
  assert.match(more, /^<summary><span class="fold-t">추천 5개 더 보기<\/span><\/summary>/);
  assert.deepEqual(titles(more), [4, 5, 6, 7, 8]);
  assert.doesNotMatch(html, />추천 내용 (?:9|10)<\/a>/);
});

test("저장 차단 시 백업 카드 요약에 경고를 표시하고 기본으로 열림", (t) => {
  mockStorage(t);
  assert.match(backupCard(false), /^<details class="card fold" data-fold="acct:backup" open><summary><h2>내 설정 백업<\/h2> <span class="fold-m"><span class="err">저장 차단됨<\/span><\/span><\/summary>/);
  assert.match(backupCard(true), /^<details class="card fold" data-fold="acct:backup"><summary><h2>내 설정 백업<\/h2><\/summary>/);
});

test("계정 캐릭터 12명 중 최고 레벨 10명만 기본 표시하고 입력 순서는 보존", () => {
  const roster = Array.from({ length: 12 }, (_, i) => ({ character_level: String(200 + i) }));
  const html = rosterCard(roster);
  const [top, more] = html.split('<details class="fold" data-fold="acct:roster-more">');
  const levels = (part) => [...part.matchAll(/Lv\.(\d+)/g)].map((m) => Number(m[1]));
  assert.match(top, /<h2>내 계정 캐릭터 <span class="sub">12명/);
  assert.deepEqual(levels(top), [211, 210, 209, 208, 207, 206, 205, 204, 203, 202]);
  assert.match(more, /전체 12명 보기/);
  assert.deepEqual(levels(more), [201, 200]);
  assert.equal(roster[0].character_level, "200");
});

test("계정 요약은 펼치고 공격대 효과는 묶음 제목에만 표시", () => {
  const html = accountCard({ union: { level: 9000 }, achievement: { count: 10 }, union_raider: { stats: ["공격력 +1", "DEX +2"], occupied: [] } });
  const [summary, details] = html.split('<details class="fold" data-fold="acct:raider">');
  assert.match(summary, /유니온.*Lv\.9000.*업적.*달성 10개/);
  assert.match(details, /공격대 효과 \(2\).*<li>공격력 \+1<\/li><li>DEX \+2<\/li>/);
  assert.equal((html.match(/공격대 효과/g) ?? []).length, 1);
  assert.doesNotMatch(html, /점령 효과/);
});

test("이벤트 강조 5개는 앞 3개와 상태를 저장하지 않는 외 2개로 나뉨", () => {
  const html = eventCard({ highlights: ["하나", "둘", "셋", "넷", "<다섯>"] }, 0);
  assert.match(html, /<ul class="hl"><li>하나<\/li><li>둘<\/li><li>셋<\/li><\/ul><details class="fold more"><summary>외 2개<\/summary><ul class="hl"><li>넷<\/li><li>&lt;다섯&gt;<\/li><\/ul><\/details>/);
  assert.doesNotMatch(html, /data-fold/);
});

test("목표 pane 뒤에 시세·설정 배치, 기본 폼 상태와 저장된 접기 상태 재렌더링", (t) => {
  mockStorage(t);
  save("goals", [{ id: "main", char: "본캐", type: "level", target: 270 }]);
  save("prices", { fragment: { value: 10_000, updated: "2000-01-01" } });
  save("fold:goal:prices", false);
  const root = { innerHTML: "", querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [] };
  const chars = ["본캐", "부캐"].map((character_name) => ({ basic: { character_name, character_level: 265 } }));
  const ctx = { chars, rules: { level: {} }, setupTabs() {} };
  renderGoalsTab(root, ctx);
  const html = root.innerHTML;
  const positions = ['id="goal-sel"', 'id="g0"', 'id="g1"', 'data-fold="goal:prices"', 'data-fold="goal:setting-presets"', "목표는 이 브라우저에만 저장됩니다"].map((s) => html.indexOf(s));
  assert.ok(positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])));
  const pane0 = html.slice(positions[1], positions[2]);
  const pane1 = html.slice(positions[2], positions[3]);
  assert.match(pane0, /data-fold="goal:add:본캐"><summary><span class="fold-t">＋ 목표 추가<\/span><\/summary><div class="fold-b"><form class="card goal-form" data-char="0"/);
  assert.match(pane1, /아래에서 추가해 보세요.*data-fold="goal:add:부캐" open><summary>/);
  assert.match(html, /data-fold="goal:prices"><summary>[^]*시세 갱신 필요[^<]*<\/span><\/span><\/summary>/);
  assert.match(html, /data-fold="goal:setting-presets"><summary><h2>설정 프리셋<\/h2>/);
  save("fold:goal:add:부캐", false);
  save("fold:goal:main:roadmap", true);
  renderGoalsTab(root, ctx);
  assert.match(root.innerHTML, /data-fold="goal:add:부캐"><summary>/);
  assert.match(root.innerHTML, /data-fold="goal:main:roadmap" open><summary>로드맵/);
});

test("목표 추가 접기는 이름별로 구분하고 한 캐릭터의 저장 상태가 다른 캐릭터에 영향 없음", (t) => {
  mockStorage(t);
  const root = { innerHTML: "", querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [] };
  const chars = ["본캐", "부캐"].map((character_name) => ({ basic: { character_name, character_level: 265 } }));
  const ctx = { chars, rules: { level: {} }, setupTabs() {} };
  renderGoalsTab(root, ctx);
  const folds = [...root.innerHTML.matchAll(/data-fold="(goal:add:[^"]+)" open>/g)].map((m) => m[1]);
  assert.deepEqual(folds, ["goal:add:본캐", "goal:add:부캐"]);

  save("fold:goal:add:본캐", false);
  renderGoalsTab(root, ctx);
  assert.match(root.innerHTML, /data-fold="goal:add:본캐"><summary>/);
  assert.match(root.innerHTML, /data-fold="goal:add:부캐" open><summary>/);
});
