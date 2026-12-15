import { test } from "node:test";
import assert from "node:assert/strict";
import { tiles, fillTiles } from "../web/js/tiles.js";
import { fakeDocument, fakeContainer, innerHtml } from "./fakedom.mjs";

test("tiles: 제목 + 큰 값, 항목마다 .kv 안의 div 하나", () => {
  assert.equal(tiles([{ label: "전투력", value: "12억" }]), '<div class="kv"><div><span>전투력</span><b>12억</b></div></div>');
  const html = tiles([{ label: "가", value: "1" }, { label: "나", value: "2" }]);
  assert.equal((html.match(/<div><span>/g) ?? []).length, 2);
  assert.ok(html.indexOf("가") < html.indexOf("나"));
  // 숫자도 값이 된다 (0 포함)
  assert.match(tiles([{ label: "횟수", value: 0 }]), /<b>0<\/b>/);
});

test("tiles: 빈 입력·그릴 수 없는 항목은 건너뛰고 아무것도 없으면 빈 문자열", () => {
  for (const bad of [[], null, undefined, "x", 3, {}, [null], [undefined, null, 5, "x", []], [{}], [{ label: "제목만" }], [{ value: "값만" }],
    [{ label: "", value: "1" }], [{ label: "가", value: "" }], [{ label: "가", value: NaN }], [{ label: "가", value: null }]]) {
    assert.equal(tiles(bad), "", JSON.stringify(bad));
  }
  const html = tiles([null, { label: "가", value: "1" }, 7, { label: "나" }, { label: "다", value: "3" }]);
  assert.deepEqual(html.match(/<span>(.)<\/span>/g), ["<span>가</span>", "<span>다</span>"]);
});

test("tiles: note 는 박스 안 <i>, tone 은 hi·warn 클래스만 (그 밖의 값은 무시)", () => {
  assert.equal(tiles([{ label: "가", value: "1", note: "보조" }]), '<div class="kv"><div><span>가</span><b>1</b><i>보조</i></div></div>');
  assert.match(tiles([{ label: "합계", value: "9", tone: "hi" }]), /<div class="hi"><span>합계<\/span><b>9<\/b><\/div>/);
  assert.match(tiles([{ label: "손해", value: "-1", tone: "warn", note: "주의" }]), /<div class="warn"><span>손해<\/span><b>-1<\/b><i>주의<\/i><\/div>/);
  for (const tone of ["x", "", null, 3, 'hi" onclick="1', "hi warn"]) assert.doesNotMatch(tiles([{ label: "가", value: "1", tone }]), /class="[^k]|onclick/, String(tone));
  // 빈 note 는 <i> 를 만들지 않는다
  for (const note of ["", null, undefined, NaN]) assert.doesNotMatch(tiles([{ label: "가", value: "1", note }]), /<i>/);
});

test("tiles: 제목·값·보조 줄을 모두 이스케이프", () => {
  const evil = '<script>alert(1)</script>"&\'';
  const html = tiles([{ label: evil, value: evil, note: evil, tone: "hi" }]);
  assert.doesNotMatch(html, /<script/);
  assert.equal((html.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;&amp;&#39;/g) ?? []).length, 3);
  assert.equal(tiles([{ label: "<b>x</b>", value: "<img src=x onerror=1>" }]).includes("<img"), false);
});

// ---------- fillTiles ----------

test("fillTiles: tiles() 와 같은 구조(tone·note 포함)를 createElement·textContent 로 채운다", () => {
  const items = [{ label: "합계", value: "약 3억", tone: "hi" }, { label: "가", value: "1", note: "보조" }, { label: "나", value: "2", tone: "warn" }];
  const el = fakeContainer();
  fillTiles(el, items);
  assert.equal(innerHtml(el), tiles(items).replace(/^<div class="kv">/, "").replace(/<\/div>$/, ""));
  assert.ok(el.classes.has("kv"), "컨테이너가 .kv 가 된다");
  assert.equal(el.children.length, 3);
});

test("fillTiles: 다시 채우면 이전 내용을 지우고, 빈 items 는 비운다", () => {
  const el = fakeContainer();
  fillTiles(el, [{ label: "가", value: "1" }, { label: "나", value: "2" }]);
  fillTiles(el, [{ label: "다", value: "3" }]);
  assert.equal(innerHtml(el), "<div><span>다</span><b>3</b></div>");
  for (const empty of [[], null, undefined, [null], [{ label: "가" }]]) {
    fillTiles(el, [{ label: "가", value: "1" }]);
    fillTiles(el, empty);
    assert.equal(el.children.length, 0, JSON.stringify(empty));
    assert.equal(el.textContent, "");
  }
});

test("fillTiles: 텍스트는 textContent 로만 들어가 태그가 되지 않는다", () => {
  const el = fakeContainer();
  fillTiles(el, [{ label: "<img src=x onerror=1>", value: "<script>", note: "<b>" }]);
  const [box] = el.children;
  assert.deepEqual(box.children.map((c) => [c.tag, c.textContent]), [["span", "<img src=x onerror=1>"], ["b", "<script>"], ["i", "<b>"]]);
  assert.equal(innerHtml(el).includes("<img"), false);
});

test("fillTiles: 요소가 없거나 문서를 못 찾으면 던지지 않는다", () => {
  assert.doesNotThrow(() => fillTiles(null, [{ label: "가", value: "1" }]));
  assert.doesNotThrow(() => fillTiles(undefined, []));
  const orphan = { textContent: "남은 내용", children: [] }; // ownerDocument·document 가 없는 요소: 비우기만 한다
  assert.doesNotThrow(() => fillTiles(orphan, [{ label: "가", value: "1" }]));
  assert.equal(orphan.textContent, "");
  // ownerDocument 가 없으면 전역 document 를 쓴다
  const doc = fakeDocument();
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  try {
    const el = { textContent: "", children: [], appendChild(n) { this.children.push(n); } };
    fillTiles(el, [{ label: "가", value: "1" }]);
    assert.equal(el.children.length, 1);
  } finally {
    if (original) Object.defineProperty(globalThis, "document", original); else delete globalThis.document;
  }
});
