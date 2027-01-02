import { test } from "node:test";
import assert from "node:assert/strict";
import { bindFolds, fold, foldCard, foldState } from "../web/js/fold.js";
import { esc } from "../web/js/format.js";
import { load, save } from "../web/js/store.js";
import { accountCard, backupCard, characterPane, eventCard, moreTabHtml, rosterCard, updatesCard } from "../web/js/render.js";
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
  assert.match(html, /<div class="col-side" data-char-panel="summary"><div class="card" data-power-card="c5"><div class="hero">\s*<img [^>]*>\s*<div><div class="name">테스트<\/div>/);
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

test("캐릭터 화면은 버튼, PC 왼쪽 단이 되는 요약, 오류 안내와 두 화면이 있는 내용 영역 순서", () => {
  const html = characterPane({ basic: { character_name: "테스트" }, hexamatrix: [{ hexa_core_name: "코어" }],
    item: [{ item_name: "아이템" }], errors: ["x"] }, { analysis: { hexa_avg: 10, starforce_avg: 15, inner_todo: [] }, recommendations: [] }, new Map(), 0, "c5");
  const m = html.match(/^(<div class="view-seg" [\s\S]*?<\/div>)<div class="col-side" data-char-panel="summary">([\s\S]*)<\/div><div class="col-main">([\s\S]*)<\/div>$/);
  assert.ok(m, "버튼, col-side, col-main 순서");
  const [, seg, side, main] = m;
  assert.match(seg, /^<div class="view-seg" role="group" aria-label="캐릭터 화면">/);
  assert.match(side, /data-power-card="c5"/);
  assert.doesNotMatch(side, /data-fold="char:테스트:(guide|hexa|item)"|data-char-view|일부 정보 조회 실패/);
  assert.match(main, /^<p class="muted">일부 정보 조회 실패: x<\/p><div data-char-panel="todo"/);
  const [todo, spec] = main.split('<div data-char-panel="spec"');
  assert.match(todo, /data-fold="char:테스트:guide"/);
  assert.doesNotMatch(todo, /data-fold="char:테스트:(hexa|item)"/);
  assert.ok(spec.indexOf('data-fold="char:테스트:item"') < spec.indexOf('data-fold="char:테스트:hexa"'));
  assert.doesNotMatch(main, /data-power-card|data-char-view/);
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

test("이벤트 강조 5개는 상태를 저장하지 않는 보상 접기 안에 한 번에 모두 보임", () => {
  const html = eventCard({ highlights: ["하나", "둘", "셋", "넷", "<다섯>"] }, 0);
  assert.match(html, /<div class="fold-b"><ul class="hl"><li>하나<\/li><li>둘<\/li><li>셋<\/li><li>넷<\/li><li>&lt;다섯&gt;<\/li><\/ul><\/div><\/details>/);
  assert.equal((html.match(/<details/g) ?? []).length, 1);
  assert.doesNotMatch(html, /fold more|외 2개/);
  assert.doesNotMatch(html, /data-fold/);
});

const structured = (extra = {}) => ({
  title: "[사전예약 이벤트] 테스트", url: "https://example.com/1", date_event_start: "2026-11-19T10:00:00+09:00",
  date_event_end: "2026-12-30T23:59:00+09:00", category_names: ["헥사/6차 전직"], highlights: ["이름 ×4"],
  type: { id: "pcroom", name: "PC방" },
  conditions: { pcroom: true, worlds: ["챌린저스"], level_min: 200, level_max: null },
  rewards: [
    { key: "a", name: "솔 에르다/솔 에르다 조각 선택권", area: "hexa", count: 4 },
    { key: "b", name: "경험치 4배 쿠폰 (30분)", area: "exp", count: 1500 },
    { key: "c", name: "상급 EXP 교환권", area: "exp", count: null },
    { key: "d", name: "카르마 블랙 큐브", area: "potential", count: 30 },
    { key: "e", name: "의상 세트 교환권", area: "cash", count: null },
  ],
  other_rewards: 3, text_poor: false, eligible_characters: ["본캐"], ineligible_reason: "", ...extra,
});

test("이벤트 카드: 유형 칩, 조건 줄, 보상 영역별 묶음과 수량, 기타 보상 수", () => {
  const html = eventCard(structured(), 0);
  assert.match(html, /<span class="chip">PC방<\/span><span class="chip">헥사\/6차 전직<\/span>/);
  assert.match(html, /조건: 프리미엄 PC방 · 챌린저스 월드 · Lv\.200 이상/);
  // 보상 분야마다 타일 하나: 제목 = 분야, 값 = 첫 보상(수량 포함), 보상이 더 있으면 보조 줄에 "외 n종: 나머지"
  assert.match(html, /<div class="kv"><div><span>HEXA<\/span><b>솔 에르다\/솔 에르다 조각 선택권 ×4<\/b><\/div>/);
  assert.match(html, /<div><span>잠재능력<\/span><b>카르마 블랙 큐브 ×30<\/b><\/div>/);
  assert.match(html, /<div><span>경험치<\/span><b>경험치 4배 쿠폰 \(30분\) ×1,500<\/b><i>외 1종: 상급 EXP 교환권<\/i><\/div>/);
  assert.match(html, /<div><span>꾸미기<\/span><b>의상 세트 교환권<\/b><\/div><\/div>/);
  assert.ok(html.indexOf("<span>HEXA</span>") < html.indexOf("<span>잠재능력</span>") && html.indexOf("<span>잠재능력</span>") < html.indexOf("<span>경험치</span>"));
  assert.equal((html.match(/<div><span>(?:HEXA|잠재능력|경험치|꾸미기)<\/span>/g) ?? []).length, 4, "보상이 없는 분야는 타일이 없다");
  assert.doesNotMatch(html, /<ul class="hl">/);
  assert.match(html, /기타 보상 3개/);
  assert.doesNotMatch(html, /이름 ×4/); // 구조화 보상이 있으면 예전 강조 줄은 숨김
  assert.doesNotMatch(html, /본문이 이미지라/);
  assert.doesNotMatch(html, /대상 캐릭터 없음/);
});

test("이벤트 카드: 단계별 수량(counts)은 '3·2개(단계별)'로, 한 가지뿐이거나 없으면 그대로", () => {
  const html = eventCard(structured({ rewards: [
    { key: "a", name: "VIP 부스터", area: "exp", count: null, counts: [3, 2] },
    { key: "b", name: "상급 EXP 교환권", area: "exp", count: null, counts: [1000, 2000] },
    { key: "c", name: "쿠폰", area: "exp", count: null, counts: [4] },
    { key: "d", name: "사우나", area: "exp", count: 2, counts: [2] },
    { key: "e", name: "깨진", area: "exp", count: null, counts: ["x", 1.5, -1] },
  ] }), 0);
  assert.match(html, /<div><span>경험치<\/span><b>VIP 부스터 3·2개\(단계별\)<\/b><i>외 4종: 상급 EXP 교환권 1,000·2,000개\(단계별\) · 쿠폰 · 사우나 ×2 · 깨진<\/i><\/div>/);
});

test("이벤트 카드: 조건 줄 조합, 조건 없음", () => {
  const cond = (conditions) => eventCard(structured({ conditions }), 0);
  assert.match(cond({ pcroom: false, worlds: [], level_min: 200, level_max: 259 }), /조건: Lv\.200~259</);
  assert.match(cond({ pcroom: false, worlds: [], level_min: null, level_max: 259 }), /조건: Lv\.259 이하</);
  assert.match(cond({ pcroom: true, worlds: [], level_min: null, level_max: null }), /조건: 프리미엄 PC방</);
  for (const conditions of [{ pcroom: false, worlds: [], level_min: null, level_max: null }, null, "x", {}]) {
    assert.doesNotMatch(cond(conditions), /조건:/);
  }
});

test("이벤트 카드: 대상 캐릭터 없음 표시는 빈 배열일 때만, 이미지 본문 안내", () => {
  const none = eventCard(structured({ eligible_characters: [], ineligible_reason: "프리미엄 PC방 전용", text_poor: true }), 0);
  assert.match(none, /<div class="sub err">대상 캐릭터 없음 \(프리미엄 PC방 전용\)<\/div>/);
  assert.match(none, /본문이 이미지라 공지에서 확인/);
  assert.match(eventCard(structured({ eligible_characters: [], ineligible_reason: "" }), 0), /대상 캐릭터 없음<\/div>/);
  assert.doesNotMatch(eventCard(structured({ eligible_characters: undefined }), 0), /대상 캐릭터 없음/);
  assert.doesNotMatch(eventCard(structured(), 0), /대상 캐릭터 없음/);
});

test("이벤트 카드: 구조화 필드가 없는 예전 데이터와 깨진 값도 그려진다", () => {
  const old = eventCard({ title: "예전", url: "https://example.com/2", category_names: ["보스"], highlights: ["줄1", "줄2"] }, 0);
  assert.match(old, /<span class="chip">보스<\/span>/);
  assert.match(old, /<ul class="hl"><li>줄1<\/li><li>줄2<\/li><\/ul>/);
  assert.doesNotMatch(old, /조건:|기타 보상|본문이 이미지라|대상 캐릭터 없음|<b>|class="kv"/);
  const broken = eventCard(structured({ type: "x", rewards: [null, 3, { name: 5, area: "hexa" }, { name: "나", area: "unknown" }],
    other_rewards: -1, conditions: { worlds: "챌린저스", level_min: "200" }, eligible_characters: "x" }), 0);
  assert.doesNotMatch(broken, /<b>|class="kv"|기타 보상|조건:|대상 캐릭터 없음/);
  const noRewards = eventCard(structured({ rewards: [] }), 0);
  assert.match(noRewards, /<li>이름 ×4<\/li>/); // 보상이 비면 예전 강조 줄을 보여 줌
});

test("이벤트 카드: 구조화 필드의 모든 값을 이스케이프한다", () => {
  const html = eventCard(structured({
    type: { id: "x", name: "<img src=x onerror=1>" },
    conditions: { pcroom: false, worlds: ["<b>월드</b>"], level_min: null, level_max: null },
    rewards: [{ key: "x", name: "<script>alert(1)</script>", area: "hexa", count: 2 }, { key: "y", name: "<u>둘째</u>", area: "hexa", count: null }],
    eligible_characters: [], ineligible_reason: '"><svg onload=1>',
  }), 0);
  assert.doesNotMatch(html, /<script>|<img src=x|<svg|<b>월드/);
  assert.match(html, /<b>&lt;script&gt;alert\(1\)&lt;\/script&gt; ×2<\/b>/);
  assert.match(html, /<i>외 1종: &lt;u&gt;둘째&lt;\/u&gt;<\/i>/);
  assert.doesNotMatch(html, /<u>/);
  assert.match(html, /&lt;b&gt;월드&lt;\/b&gt; 월드/);
  assert.match(html, /&quot;&gt;&lt;svg onload=1&gt;/);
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

test("계정·설정 탭: 계정과 소식·설정 소제목 아래 카드를 순서대로 두고 출처 문구로 끝남", (t) => {
  mockStorage(t);
  const html = moreTabHtml([rosterCard([{ character_name: "본캐", character_level: 265 }]), "", accountCard({ achievement: { count: 1 } })],
    [updatesCard([{ title: "공지", url: "https://example.com", date: "2026-12-01" }]), backupCard(true)]);
  const positions = [">계정</h2>", "내 계정 캐릭터", "업적", ">소식·설정</h2>", "업데이트 공지", "내 설정 백업", "Data based on NEXON Open API"]
    .map((s) => html.indexOf(s));
  assert.ok(positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])), String(positions));
  assert.equal((html.match(/<h2 class="grp span-all">/g) ?? []).length, 2);
  assert.match(html, /<p class="muted">Data based on NEXON Open API<\/p>$/);
});

test("계정·설정 탭: 카드가 없는 묶음은 소제목을 만들지 않음", (t) => {
  mockStorage(t);
  const noAccount = moreTabHtml([rosterCard([]), "", accountCard(undefined)], [updatesCard([]), backupCard(true)]);
  assert.doesNotMatch(noAccount, />계정<\/h2>/);
  assert.match(noAccount, />소식·설정<\/h2>/);
  const none = moreTabHtml([rosterCard(undefined), ""], []);
  assert.equal(none, '<p class="muted">Data based on NEXON Open API</p>');
  const oneCard = moreTabHtml(["", "", "<div>카드</div>"], [""]);
  assert.match(oneCard, /^<h2 class="grp span-all">계정<\/h2><div>카드<\/div><p/);
  assert.doesNotMatch(oneCard, /소식·설정/);
});
