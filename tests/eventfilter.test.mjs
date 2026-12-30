import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bindEventFilter, eventCategories, eventFilterHtml } from "../web/js/eventfilter.js";
import { endingSoonCard, eventCard } from "../web/js/render.js";

const ev = (...category_names) => ({ category_names });
// [data-ev-filter 값, 보이는 글, aria-pressed, class]
const buttons = (html) => [...html.matchAll(/<button type="button" data-ev-filter="([^"]*)" class="(on)?" aria-pressed="(true|false)">([^<]*)<\/button>/g)]
  .map((m) => [m[1], m[4], m[3], m[2] ?? ""]);

test("필터 버튼: 전체가 맨 앞, 개수가 많은 순, 같으면 먼저 나온 순", () => {
  const html = eventFilterHtml([ev("보스", "심볼"), ev("헥사/6차 전직", "심볼"), ev("헥사/6차 전직", "메소/재화"), ev()]);
  assert.deepEqual(buttons(html), [
    ["", "전체 4", "true", "on"],
    ["심볼", "심볼 2", "false", ""],
    ["헥사/6차 전직", "헥사/6차 전직 2", "false", ""],
    ["보스", "보스 1", "false", ""],
    ["메소/재화", "메소/재화 1", "false", ""],
  ]);
  assert.match(html, /^<div class="ev-filter span-all"><div class="charsel" role="group" aria-label="이벤트 분류">/);
  assert.match(html, /<p class="sr" aria-live="polite" data-ev-filter-status><\/p><\/div>$/);
});

test("분류가 하나도 없거나 이벤트가 없으면 버튼 줄이 없다", () => {
  for (const events of [[], [ev()], [{}, ev("")], [{ category_names: "보스" }, { category_names: [3, null] }], null, undefined, "x"]) {
    assert.equal(eventFilterHtml(events), "", JSON.stringify(events));
  }
});

test("깨진 분류 값은 건너뛰고 예외가 없다", () => {
  for (const bad of [null, undefined, {}, { category_names: null }, { category_names: "보스" }, { category_names: { 0: "보스" } }, { category_names: 3 }]) {
    assert.deepEqual(eventCategories(bad), [], JSON.stringify(bad));
  }
  assert.deepEqual(eventCategories(ev(1, null, {}, ["심볼"], "", "보스", "보스")), ["보스"]);
  const events = [{ category_names: "보스" }, ev(1, "심볼", null), null];
  assert.deepEqual(buttons(eventFilterHtml(events)).map((b) => b[1]), ["전체 3", "심볼 1"]);
  for (const names of ["보스", 3, { a: 1 }, [1, null, {}]]) {
    const html = eventCard({ category_names: names }, 0);
    assert.match(html, /data-ev-cats="\[\]"/);
    assert.doesNotMatch(html, /class="chip"/);
  }
});

const SPECIAL = ['<img src=x>', 'A&B "큰" \'작은\'', "헥사/6차 전직"];
const unescape = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[k]);

test("버튼과 카드의 분류 이름을 이스케이프하고, 되돌리면 원래 값이다", () => {
  const html = eventFilterHtml([ev(...SPECIAL)]);
  assert.doesNotMatch(html, /<img/);
  assert.deepEqual(buttons(html).slice(1).map((b) => unescape(b[0])), SPECIAL);
  const card = eventCard(ev(...SPECIAL), 0);
  assert.doesNotMatch(card, /<img/);
  assert.deepEqual(JSON.parse(unescape(card.match(/data-ev-cats="([^"]*)"/)[1])), SPECIAL);
});

// 버튼·카드·알림 자리만 있는 가짜 root
function fakeRoot(names, cards) {
  const node = (dataset, attrs = {}) => {
    const map = new Map(Object.entries(attrs)), classes = new Set();
    return {
      dataset, classes, hidden: false,
      classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
      setAttribute: (name, value) => map.set(name, value),
      getAttribute: (name) => map.get(name) ?? null,
    };
  };
  const btns = ["", ...names].map((name, i) => node({ evFilter: name }, { "aria-pressed": String(i === 0) }));
  const cardNodes = cards.map((evCats) => node({ evCats }));
  const status = { textContent: "" };
  const listeners = [];
  const root = {
    listeners, btns, cards: cardNodes, status,
    addEventListener: (type, fn) => listeners.push([type, fn]),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex(([y, f]) => y === type && f === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    contains: (n) => btns.includes(n),
    querySelectorAll: (sel) => (sel === "[data-ev-filter]" ? btns : sel === "[data-ev-cats]" ? cardNodes : []),
    querySelector: (sel) => (sel === "[data-ev-filter-status]" ? status : null),
  };
  const click = (button) => listeners.forEach(([, fn]) => fn({ target: { closest: (sel) => (sel === "[data-ev-filter]" ? button : null) } }));
  const hidden = () => cardNodes.map((c) => c.hidden);
  const pressed = () => btns.map((b) => b.getAttribute("aria-pressed"));
  return { root, click, hidden, pressed };
}

const NAMES = ["심볼", "A&B/C"];
const CARDS = [JSON.stringify(["심볼"]), JSON.stringify(["A&B/C", "심볼"]), JSON.stringify([]), "{깨짐", '"심볼"'];

test("고르기, 다른 분류로 바꾸기, 다시 누르기, 전체", () => {
  const { root, click, hidden, pressed } = fakeRoot(NAMES, CARDS);
  bindEventFilter(root);
  assert.deepEqual(hidden(), [false, false, false, false, false]);
  assert.equal(root.status.textContent, "", "처음에는 알리지 않는다");
  click(root.btns[1]);
  assert.deepEqual(hidden(), [false, false, true, true, true]);
  assert.deepEqual(pressed(), ["false", "true", "false"]);
  assert.deepEqual(root.btns.map((b) => b.classes.has("on")), [false, true, false]);
  assert.equal(root.status.textContent, "심볼 2개 표시");
  click(root.btns[2]); // 하나만 고른다
  assert.deepEqual(hidden(), [true, false, true, true, true]);
  assert.deepEqual(pressed(), ["false", "false", "true"]);
  assert.equal(root.status.textContent, "A&B/C 1개 표시");
  click(root.btns[2]); // 다시 누르면 전체
  assert.deepEqual(hidden(), [false, false, false, false, false]);
  assert.deepEqual(pressed(), ["true", "false", "false"]);
  assert.equal(root.status.textContent, "전체 5개 표시");
  click(root.btns[1]);
  click(root.btns[0]);
  assert.deepEqual(hidden(), [false, false, false, false, false]);
  click(root.btns[0]); // 전체를 다시 눌러도 전체
  assert.deepEqual(pressed(), ["true", "false", "false"]);
});

test("다시 bind 해도 리스너는 하나, 관련 없는 클릭과 root 밖 버튼은 무시", () => {
  const { root, click, hidden, pressed } = fakeRoot(NAMES, CARDS);
  bindEventFilter(root);
  bindEventFilter(root);
  assert.equal(root.listeners.length, 1);
  click(null);
  click({ dataset: { evFilter: "심볼" }, getAttribute: () => "false" });
  assert.deepEqual(hidden(), [false, false, false, false, false]);
  click(root.btns[1]); // 리스너가 둘이면 바로 다시 전체가 된다
  assert.deepEqual(pressed(), ["false", "true", "false"]);
  assert.doesNotThrow(() => bindEventFilter(null));
});

const REWARDS = [
  { name: "기타품", area: "etc" }, { name: "경험치 쿠폰", area: "exp", count: 2 },
  { name: "심볼권", area: "symbol" }, { name: "조각", area: "hexa" }, { name: "둘째 조각", area: "hexa" },
];
const summaryOf = (html) => html.match(/<summary><span class="fold-t">보상 보기<\/span>(?: <span class="fold-m">([^<]*)<\/span>)?<\/summary>/)?.[1];

test("보상 접기: 기본 접힘, 저장하지 않고, 제목·분류 칩 밖에 보상만 담는다", () => {
  const html = eventCard({ title: "제목", category_names: ["심볼"], rewards: REWARDS, other_rewards: 2, text_poor: true,
    eligible_characters: [], ineligible_reason: "전용" }, 0);
  const [head, body] = html.split('<details class="fold ev-rw">');
  assert.doesNotMatch(html, /data-fold|<details[^>]* open/);
  assert.match(head, /제목.*<span class="chip">심볼<\/span>.*대상 캐릭터 없음 \(전용\).*본문이 이미지라 공지에서 확인<\/div><\/div>$/);
  assert.doesNotMatch(head, /class="kv"|기타 보상/);
  assert.match(body, /<div class="fold-b"><div class="kv">.*<\/div><div class="sub">기타 보상 2개<\/div><\/div><\/details><\/div>$/);
});

test("보상 접기 요약은 REWARD_AREAS 의 이름과 순서", () => {
  assert.equal(summaryOf(eventCard({ rewards: REWARDS }, 0)), "HEXA · 심볼 · 경험치 · 기타");
  const all = ["etc", "cash", "meso", "exp", "symbol", "starforce", "potential", "hexa"].map((area) => ({ name: area, area }));
  assert.equal(summaryOf(eventCard({ rewards: all }, 0)), "HEXA · 잠재능력 · 스타포스 · 심볼 · 경험치 · 메소 · 꾸미기 · 기타");
});

test("보상 접기: 넣을 것이 없으면 만들지 않고, highlights·기타 보상만 있으면 요약 없이 만든다", () => {
  for (const extra of [{}, { rewards: [], highlights: [], other_rewards: 0 }, { rewards: [{ name: "나", area: "unknown" }], highlights: ["숨김"] }]) {
    assert.doesNotMatch(eventCard({ title: "가", text_poor: true, ...extra }, 0), /<details|보상 보기/, JSON.stringify(extra));
  }
  for (const extra of [{ highlights: ["줄1"] }, { other_rewards: 3 }]) {
    const html = eventCard(extra, 0);
    assert.match(html, /<details class="fold ev-rw"><summary><span class="fold-t">보상 보기<\/span><\/summary>/, JSON.stringify(extra));
    assert.doesNotMatch(html, /fold-m/);
  }
});

test("곧 끝나는 이벤트는 필터 대상이 아니고, 숨김은 카드의 display:flex 보다 우선한다", () => {
  const soon = endingSoonCard([{ title: "가", category_names: ["심볼"], date_event_end: "2026-12-31T00:00:00+09:00" }],
    Date.parse("2026-12-30T00:00:00+09:00"));
  assert.match(soon, /곧 끝나는 이벤트/);
  assert.doesNotMatch(soon, /data-ev-cats/);
  const css = readFileSync(new URL("../web/style.css", import.meta.url), "utf8");
  assert.match(css, /^\[hidden\]\{display:none !important\}/m);
});
