import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_LEVEL, effectTable, shareGain, stepTargets, parseShare, normalizeShares, analyzeHexa,
} from "../web/js/calc/hexaeff.js";
import { hexaCost, withSlots } from "../web/js/calc/hexa.js";
import {
  SHARE_KEY, STALE_TEXT, loadShares, saveShare, hexaSectionHtml, overText, handleHexaChange,
} from "../web/js/hexaeff.js";
import { upgradeInnerHtml, upgradeCardHtml, bindUpgrade } from "../web/js/upgrade.js";
import { exportAll, load, save } from "../web/js/store.js";

const rule = (name) => JSON.parse(readFileSync(new URL(`../web/rules/${name}`, import.meta.url)));
const EFFECT = rule("hexa_effect.json");
const COST = rule("hexa.json");
const RULES = {
  starforce: rule("starforce.json"), starforceStats: rule("starforce_stats.json"), symbol: rule("symbol.json"),
  hexa: COST, hexaEffect: EFFECT,
};
const CALC = { cost: COST, effect: EFFECT };
const TABLE = EFFECT.cores["강화 코어"];
const PRICES = { fragment: { value: 5_000_000 } };

function mockStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key), key: (i) => [...values.keys()][i] ?? null,
    get length() { return values.size; },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return storage;
}

const core = (name, level, type = "강화 코어") => ({ hexa_core_name: name, hexa_core_level: level, hexa_core_type: type });
const chara = (hexamatrix, name = "가상캐릭", job = "가상직업") => ({
  basic: { character_name: name, character_class: job }, hexamatrix,
});
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
const share = (value, level) => ({ share: value, level });

test("효과 표: 30개 값이 식 10+x+5(x≥10)+5(x≥20)+10(x≥30) 과 같고 확인일·출처가 있다", () => {
  assert.equal(TABLE.length, MAX_LEVEL);
  TABLE.forEach((v, i) => {
    const x = i + 1;
    assert.equal(v, 10 + x + (x >= 10 ? 5 : 0) + (x >= 20 ? 5 : 0) + (x >= 30 ? 10 : 0), `Lv.${x}`);
  });
  assert.deepEqual([1, 9, 10, 19, 20, 29, 30].map((x) => TABLE[x - 1]), [11, 19, 25, 34, 40, 49, 60]);
  assert.equal(EFFECT.checked, "2026-12-23");
  assert.ok(EFFECT.sources.length >= 4);
});

test("effectTable: 이름별 → 종류별, 미확인·null·깨진 값은 null", () => {
  const name = "가상 코어";
  assert.equal(effectTable(EFFECT, { name, type: "강화 코어" }), TABLE);
  for (const type of ["마스터리 코어", "스킬 코어", "공용 코어", "constructor", undefined]) {
    assert.equal(effectTable(EFFECT, { name, type }), null, String(type));
  }
  const special = TABLE.map((v) => v + 1);
  assert.equal(effectTable({ ...EFFECT, cores_by_name: { [name]: special } }, { name, type: "강화 코어" }), special);
  // 이름별 항목이 깨졌으면 공통 곡선으로 대신하지 않는다
  assert.equal(effectTable({ ...EFFECT, cores_by_name: { [name]: [1] } }, { name, type: "강화 코어" }), null);
  for (const broken of [null, undefined, {}, { cores: null }, { cores: { "강화 코어": "x" } },
    { cores: { "강화 코어": TABLE.slice(1) } }, { cores: { "강화 코어": TABLE.map((v, i) => (i === 3 ? null : v)) } },
    { cores: { "강화 코어": TABLE.map((v, i) => (i === 3 ? "14" : v)) } }, { cores: { "강화 코어": [...TABLE].reverse() } },
    { cores: { "강화 코어": TABLE.map((v) => -v) } }]) {
    assert.equal(effectTable(broken, { name, type: "강화 코어" }), null, JSON.stringify(broken));
  }
});

test("shareGain·stepTargets: 손계산", () => {
  close(shareGain(TABLE, 20, 9, 10), 20 * (125 / 119 - 1));
  close(shareGain(TABLE, 20, 1, 2), 20 * (112 / 111 - 1));
  close(shareGain(TABLE, 20, 1, 10), 20 * (125 / 111 - 1));
  close(shareGain(TABLE, 100, 29, 30), 100 * (160 / 149 - 1));
  assert.equal(shareGain(TABLE, 0, 1, 10), 0);
  assert.deepEqual([0, 1, 8, 9, 10, 19, 20, 28, 29].map(stepTargets),
    [[1, 10], [2, 10], [9, 10], [10], [11, 20], [20], [21, 30], [29, 30], [30]]);
});

test("analyzeHexa: 1→2와 1→10의 비용·증가율, 조각당·1억당, 조각당이 큰 구간 선택", () => {
  const cores = [core("강화A", 1)];
  const a = analyzeHexa(cores, CALC, { 강화A: share(20, 1) }, PRICES);
  const [row] = a.ranked;
  assert.deepEqual(row.steps.map((s) => s.to), [2, 10]);
  const slotted = withSlots(cores)[0];
  for (const s of row.steps) {
    const cost = hexaCost(COST, { name: "강화A", type: "강화 코어", slot: slotted.slot }, 1, s.to);
    assert.deepEqual([s.sol_erda, s.fragment], [cost.sol_erda, cost.fragment]);
    close(s.gain, shareGain(TABLE, 20, 1, s.to));
    close(s.perFragment, s.gain / cost.fragment);
    close(s.per100m, (s.gain / (cost.fragment * 5_000_000)) * 1e8);
  }
  assert.deepEqual([row.steps[0].sol_erda, row.steps[0].fragment], [1, 23]);
  assert.equal(row.steps[1].fragment, 23 + 27 + 30 + 34 + 38 + 42 + 45 + 49 + 150);
  assert.equal(row.best.to, row.steps[0].perFragment >= row.steps[1].perFragment ? 2 : 10);
  assert.equal(row.best.to, 2);
  // 10 직전(8): 8→9 보다 10까지가 조각당 더 크다
  const near = analyzeHexa([core("강화A", 8)], CALC, { 강화A: share(20, 8) }, {}).ranked[0];
  assert.deepEqual(near.steps.map((s) => s.to), [9, 10]);
  assert.equal(near.best.to, 10);
  assert.equal(near.best.per100m, null);
  // 9·19·29 는 두 구간이 같아 한 번만
  for (const level of [9, 19, 29]) {
    assert.equal(analyzeHexa([core("x", level)], CALC, {}, {}).cores[0].steps.length, 1, String(level));
  }
});

test("analyzeHexa: 조각당 증가율이 큰 순, 동률·0%는 원래 순서 유지", () => {
  const cores = [core("낮음", 1), core("높음", 1), core("중간", 1), core("없음", 1)];
  const a = analyzeHexa(cores, CALC, { 낮음: share(5, 1), 높음: share(40, 1), 중간: share(10, 1) }, {});
  assert.deepEqual(a.ranked.map((r) => r.name), ["높음", "중간", "낮음"]);
  assert.deepEqual(a.cores.map((r) => r.name), ["낮음", "높음", "중간", "없음"]);
  assert.equal(a.cores[3].share, null);
  assert.ok(a.cores[3].steps.every((s) => s.gain == null && s.fragment > 0), "비중이 없으면 비용만");
  const zero = analyzeHexa(cores, CALC, { 낮음: share(0, 1), 높음: share(0, 1) }, {});
  assert.deepEqual(zero.ranked.map((r) => [r.name, r.best.gain, r.best.to]), [["낮음", 0, 2], ["높음", 0, 2]]);
});

test("analyzeHexa: 만렙 제외, 레벨 0 도 계산, 합계 100 경계와 초과, 레벨 변경", () => {
  const cores = [core("만렙", 30), core("미활성", 0), core("A", 3), core("B", 3)];
  const at = (x, y) => analyzeHexa(cores, CALC, { 만렙: share(50, 30), A: share(x, 3), B: share(y, 2) }, {});
  const a = at(100, 0);
  assert.equal(a.maxed, 1);
  assert.deepEqual(a.cores.map((r) => r.name), ["미활성", "A", "B"]);
  assert.deepEqual(a.cores[0].steps.map((s) => [s.to, s.gain]), [[1, null], [10, null]]);
  assert.equal(a.cores[0].steps[0].fragment, 75);
  assert.deepEqual(a.ranked.map((r) => r.name), ["A", "B"], "만렙은 순위 밖, 비중이 없으면 순위 밖");
  // 레벨 0: r = 111/100, 구간은 0→1 과 0→10
  const fromZero = analyzeHexa(cores, CALC, { 미활성: share(30, 0) }, PRICES).ranked[0];
  assert.deepEqual(fromZero.steps.map((s) => [s.to, s.fragment]), [[1, 75], [10, 513]]);
  close(fromZero.steps[0].gain, 30 * (111 / 100 - 1));
  close(fromZero.steps[1].gain, 30 * (125 / 100 - 1));
  assert.equal(fromZero.best.to, 1);
  assert.equal(fromZero.stale, false);
  assert.equal(a.total, 100);
  assert.equal(a.over, false);
  assert.equal(at(60.1, 39.9).over, false);
  const over = at(60, 40.5);
  assert.equal(over.over, true);
  assert.equal(over.ranked.length, 2, "넘어도 순위는 보여 준다");
  assert.deepEqual(a.ranked.map((r) => r.stale), [false, true]);
});

test("analyzeHexa: 미확인 종류는 다음 1레벨 비용만, 규칙 null·빈 값·잘못된 레벨", () => {
  const cores = [core("마", 9, "마스터리 코어"), core("스", 1, "스킬 코어"), core("공", 0, "공용 코어")];
  const a = analyzeHexa(cores, CALC, { 마: share(30, 9) }, PRICES);
  assert.equal(a.cores.length, 0);
  assert.equal(a.ranked.length, 0);
  assert.deepEqual(a.unknown.map((r) => [r.name, r.steps.length, r.steps[0].to, r.steps[0].gain, r.share]),
    [["마", 1, 10, null, null], ["스", 1, 2, null, null], ["공", 1, 1, null, null]]);
  assert.equal(a.unknown[0].steps[0].fragment, 100);
  const noEffect = analyzeHexa([core("A", 1)], { cost: COST, effect: null }, { A: share(10, 1) }, {});
  assert.deepEqual([noEffect.cores.length, noEffect.unknown.length], [0, 1]);
  const noCost = analyzeHexa([core("A", 1), core("B", 1)], { cost: null, effect: EFFECT }, { A: share(10, 1), B: share(20, 1) }, PRICES);
  assert.deepEqual(noCost.ranked.map((r) => [r.name, r.best.fragment, r.best.perFragment, r.best.per100m]),
    [["A", null, null, null], ["B", null, null, null]]);
  for (const bad of [undefined, null, "x", [], [null]]) {
    assert.deepEqual(analyzeHexa(bad, CALC, null, null).cores, []);
  }
  assert.equal(analyzeHexa([core("A", null), core("B", "x"), core("C", -1), core("D", 1.5)], CALC, {}, {}).cores.length, 0);
});

test("parseShare·normalizeShares: 0~100 만, 빈 값은 지움", () => {
  assert.deepEqual(parseShare("0"), { ok: true, value: 0 });
  assert.deepEqual(parseShare("100"), { ok: true, value: 100 });
  assert.deepEqual(parseShare(" 12.5 "), { ok: true, value: 12.5 });
  assert.deepEqual(parseShare(""), { ok: true, value: null });
  for (const bad of ["-0.1", "100.1", "abc", "Infinity", "NaN"]) assert.equal(parseShare(bad).ok, false, bad);
  assert.deepEqual(normalizeShares({ a: share(10, 1), b: { share: "10", level: 1 }, c: share(101, 1), d: { share: 1 }, e: null, f: 3 }),
    { a: share(10, 1) });
  for (const bad of [null, "x", [share(1, 1)], 3]) assert.deepEqual(normalizeShares(bad), {});
});

test("저장·복원: 캐릭터별 키, 입력 당시 레벨, 지움, 백업 대상, 저장 실패는 화면에서만 유지", (t) => {
  mockStorage(t);
  assert.equal(saveShare("가", "A", 12.5, 3).saved, true);
  saveShare("가", "B", 30, "4");
  saveShare("나", "A", 50, 7);
  assert.deepEqual(load(`${SHARE_KEY}:가`), { A: share(12.5, 3), B: share(30, 4) });
  assert.deepEqual(loadShares("나"), { A: share(50, 7) });
  saveShare("가", "B", null, 4);
  assert.deepEqual(loadShares("가"), { A: share(12.5, 3) });
  assert.ok("hexa:share:가" in exportAll().data);
  save(`${SHARE_KEY}:깨짐`, "문자열");
  assert.deepEqual(loadShares("깨짐"), {});
  assert.equal(saveShare("", "A", 1, 1).saved, false);
  assert.deepEqual(loadShares(""), {});
  const blocked = { getItem() { throw new Error("차단"); }, setItem() { throw new Error("차단"); } };
  assert.equal(saveShare("차단캐릭", "A", 10, 1, blocked).saved, false);
  assert.equal(saveShare("차단캐릭", "B", 20, 1, blocked).saved, false);
  assert.deepEqual(loadShares("차단캐릭", blocked), { A: share(10, 1), B: share(20, 1) });
});

const inputsOf = (html) => [...html.matchAll(/<input [^>]*data-hexa-share="([^"]*)"/g)].map((m) => m[1]);

test("HEXA 절: 강화 코어에만 입력칸(레벨 0 포함), 미확인 접이식, 만렙·안내 문구, 시세 유무", (t) => {
  mockStorage(t);
  const c = chara([core("강화A", 9), core("미활성", 0), core("만렙", 30), core("마스터", 3, "마스터리 코어")]);
  const html = hexaSectionHtml(c, RULES, "f", { shares: {}, prices: {} });
  assert.deepEqual(inputsOf(html), ["강화A", "미활성"]);
  assert.match(html, /type="number" min="0" max="100" step="any" inputmode="decimal" value="" data-hexa-share="강화A"/);
  assert.match(html, /Lv\.9→10: 솔 에르다 8 · 조각 150/);
  assert.match(html, /Lv\.0→1: 솔 에르다 4 · 조각 75/);
  assert.match(html, /열지 않은 강화 코어는 수집 목록에 없을 수 있어/);
  assert.match(html, /다른 스킬의 비중도 조금 달라질 수/);
  assert.match(html, /증가 곡선이 공통식과 다르거나 추가 효과/);
  assert.doesNotMatch(html, /레테|data-hexa-keep|잴 수 없어/);
  assert.match(hexaSectionHtml(chara([core("강화A", 1)], "가상캐릭", "레테"), RULES, "f"), /레테의 강화 코어는 직접 확인한 자료가 없어/);
  assert.match(html, /만렙 코어 1개는 제외/);
  assert.match(html, /효과 미확인 코어 1개/);
  assert.match(html, /전투분석/);
  assert.match(html, /커뮤니티 자료/);
  assert.doesNotMatch(html, /<table/);
  const ranked = hexaSectionHtml(c, RULES, "f", { shares: { 강화A: share(20, 9) }, prices: {} });
  assert.match(ranked, /value="20"/);
  assert.match(ranked, /1위 강화A/);
  assert.ok(ranked.includes(`+${(20 * (125 / 119 - 1)).toFixed(3)}%`));
  assert.ok(ranked.includes(`조각당 +${(20 * (125 / 119 - 1) / 150).toFixed(5)}%`));
  assert.doesNotMatch(ranked, /1억당 증가율<\/th>/);
  assert.match(ranked, /목표 탭의 시세에 솔 에르다 조각 가격을 입력한 뒤 카드를 다시 펼치면/);
  assert.doesNotMatch(ranked, new RegExp(STALE_TEXT));
  const priced = hexaSectionHtml(c, RULES, "f", { shares: { 강화A: share(20, 9) }, prices: PRICES });
  assert.match(priced, /1억당 증가율<\/th>/);
  assert.match(priced, /입력한 뒤 카드를 다시 펼치면 반영/);
  assert.ok(priced.includes(`1억당 +${(20 * (125 / 119 - 1) / (150 * 5_000_000) * 1e8).toFixed(3)}%`));
  const stale = hexaSectionHtml(c, RULES, "f", { shares: { 강화A: share(20, 8) }, prices: {} });
  assert.match(stale, new RegExp(STALE_TEXT));
  assert.match(stale, /예전 레벨에서 잰 비중/);
  // 버튼은 안내보다 앞: 안내가 늘어도 버튼이 밀려 클릭이 빗나가지 않는다
  assert.match(stale, /<button type="button" class="btn small" data-hexa-keep="강화A" aria-label="강화A 이 비중 그대로 사용">이 비중 그대로 사용<\/button><div [^>]*data-hexa-note>/);
  // 저장값과 목표 탭 시세를 직접 읽는다
  saveShare("가상캐릭", "강화A", 33, 9);
  save("prices", { fragment: { value: 5_000_000 } });
  const stored = hexaSectionHtml(c, RULES, "f");
  assert.match(stored, /value="33"/);
  assert.match(stored, /1억당 증가율<\/th>/);
  assert.doesNotMatch(hexaSectionHtml(chara(c.hexamatrix, "다른캐릭"), RULES, "f"), /value="33"/);
});

test("HEXA 절: 코어 없음은 절 없음, 규칙 null·깨짐, 합계 초과, 이스케이프", (t) => {
  mockStorage(t);
  for (const hexamatrix of [[], undefined, null, "x"]) assert.equal(hexaSectionHtml({ basic: {}, hexamatrix }, RULES, "f"), "");
  assert.match(hexaSectionHtml(chara([core("마", 1, "마스터리 코어")]), RULES, "f"), /강화 코어가 없습니다\. 열지 않은 강화 코어는/);
  for (const hexaEffect of [null, { cores: { "강화 코어": [1] } }]) {
    const html = hexaSectionHtml(chara([core("A", 1)]), { ...RULES, hexaEffect }, "f");
    assert.match(html, /효과 수치표를 불러오지 못해/);
    assert.match(html, /효과 미확인 코어 1개/);
    assert.doesNotMatch(html, /<input/);
  }
  assert.match(hexaSectionHtml(chara([core("A", 1)]), { ...RULES, hexa: null }, "f"), /비용 미확인/);
  const brokenCost = { max_level: 30, cores: { "강화 코어": Array(30).fill(null) } };
  assert.match(hexaSectionHtml(chara([core("A", 1)]), { ...RULES, hexa: brokenCost }, "f"), /계산하지 못했습니다/);
  const two = [core("A", 1), core("B", 1)];
  const over = { A: share(70, 1), B: share(40, 1) };
  assert.match(overText(analyzeHexa(two, CALC, over, {})), /합계가 110%로 100%를 넘습니다/);
  assert.equal(overText(analyzeHexa(two, CALC, {}, {})), "");
  const overHtml = hexaSectionHtml(chara(two), RULES, "f", { shares: over, prices: {} });
  assert.match(overHtml, /<div class="muted err" role="status" data-hexa-over>비중 합계가 110%[^<]*<\/div><div data-hexa-result>[\s\S]*<table/);
  assert.doesNotMatch(overHtml, /aria-live/);
  const evil = '"><img src=x onerror=alert(1)>';
  const html = hexaSectionHtml(chara([core(evil, 1), core("<b>마</b>", 1, "<i>종류</i>")]), RULES, '"><s>', { shares: { [evil]: share(10, 1) }, prices: {} });
  assert.doesNotMatch(html, /<img|<b>마|<i>종류|<s>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("강화 효율 카드: 미지원 직업·계산 오류에도 HEXA 절이 나오고, meta·안내 문구를 고쳤다", (t) => {
  mockStorage(t);
  const c = chara([core("강화A", 1)], "가상캐릭", "제논");
  const html = upgradeInnerHtml(c, RULES, null, { events: [], titles: [] }, "f");
  assert.match(html, /제논은 주스탯이 셋/);
  assert.match(html, /data-hexa-share="강화A"/);
  const broken = { ...c, get item() { throw new Error("깨짐"); }, stat: {} };
  assert.match(upgradeInnerHtml(broken, RULES, null, null, "f"), /data-hexa-share="강화A"/);
  assert.match(upgradeCardHtml({ id: "f", charKey: "c0", c, rules: RULES }), /스타포스·심볼·잠재능력 재설정·HEXA/);
  assert.doesNotMatch(upgradeInnerHtml(chara([], "가상캐릭", "제논"), RULES, null, null, "f"), /HEXA 강화 코어/);
  assert.doesNotMatch(readFileSync(new URL("../web/js/upgrade.js", import.meta.url), "utf8"), /HEXA는 계산하지 않습니다/);
});

/** 비중 입력 하나와 그 주변 요소. 카드 본문(box)·HEXA 절을 다시 그리면 실패한다 */
function fakeInput(name, value, extra = {}) {
  const note = { textContent: "이전 안내" }, result = { innerHTML: "처음" }, over = { textContent: "" };
  const attrs = new Map(), state = { keep: true, focused: 0 };
  const box = {
    dataset: { upgradeChar: "c0", upgradeFold: "f" },
    set innerHTML(v) { assert.fail("카드 전체를 다시 그리면 안 됨"); },
  };
  const keep = { dataset: { hexaKeep: name }, remove: () => { state.keep = false; } };
  const row = {
    querySelector: (sel) => (sel === "[data-hexa-note]" ? note : sel === "[data-hexa-keep]" ? (state.keep ? keep : null)
      : sel === "[data-hexa-share]" ? input : null),
  };
  const section = {
    querySelector: (sel) => (sel === "[data-hexa-result]" ? result : sel === "[data-hexa-over]" ? over : null),
    set innerHTML(v) { assert.fail("입력칸을 다시 만들면 안 됨"); },
  };
  const parents = { ".upgrade-box": box, "[data-hexa-row]": row, "[data-hexa]": section };
  const input = {
    dataset: { hexaShare: name }, value, closest: (sel) => parents[sel] ?? null,
    setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), focus: () => { state.focused++; }, ...extra,
  };
  keep.closest = input.closest;
  const on = (attr, el) => ({ target: { closest: (sel) => (sel === attr ? el : null) } });
  return { event: on("[data-hexa-share]", input), click: on("[data-hexa-keep]", keep), input, note, result, over, attrs, state };
}

test("비중 입력: HEXA 결과만 다시 그리고 잠재 계산을 돌리지 않는다, 잘못된 값은 저장하지 않는다", (t) => {
  mockStorage(t);
  const listeners = {};
  const root = {
    addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: () => {},
    contains: () => true, querySelectorAll: () => [],
  };
  const c = chara([core("강화A", 9), core("강화B", 1)]);
  // analyzeUpgrades 가 읽는 값: 손대면 실패
  for (const key of ["item", "stat", "symbol"]) Object.defineProperty(c, key, { get: () => assert.fail(`${key} 를 읽으면 안 됨`) });
  bindUpgrade(root, new Map([["c0", c]]), RULES, []);

  const first = fakeInput("강화A", "20");
  listeners.change(first.event);
  assert.deepEqual(loadShares("가상캐릭"), { 강화A: share(20, 9) });
  assert.match(first.result.innerHTML, /1위 강화A/);
  assert.equal(first.note.textContent, "");

  for (const [value, extra] of [["150", {}], ["-1", {}], ["", { validity: { badInput: true } }]]) {
    const bad = fakeInput("강화A", value, extra);
    listeners.change(bad.event);
    assert.deepEqual(loadShares("가상캐릭"), { 강화A: share(20, 9) }, value);
    assert.match(bad.note.textContent, /저장하지 않았습니다 \(저장된 20%로 계산 중\)/);
    assert.equal(bad.result.innerHTML, "처음");
    assert.equal(bad.attrs.get("aria-invalid"), "true");
  }

  const fixed = fakeInput("강화A", "70");
  fixed.attrs.set("aria-invalid", "true");
  listeners.change(fixed.event);
  assert.equal(fixed.attrs.has("aria-invalid"), false);
  assert.equal(fixed.over.textContent, "");
  const second = fakeInput("강화B", "40");
  listeners.change(second.event);
  assert.match(second.over.textContent, /합계가 110%/);
  listeners.change(fakeInput("강화B", "").event);

  const cleared = fakeInput("강화A", "");
  listeners.change(cleared.event);
  assert.deepEqual(loadShares("가상캐릭"), {});
  assert.doesNotMatch(cleared.result.innerHTML, /<table/);

  // 목록에 없는 코어·비중 입력이 아닌 이벤트
  listeners.change(fakeInput("없는코어", "10").event);
  assert.deepEqual(loadShares("가상캐릭"), {});
  assert.equal(handleHexaChange({ target: { closest: () => null } }, root, new Map(), RULES), false);
});

test("레벨이 바뀐 뒤 다시 입력하면 지금 레벨로 저장하고 안내를 지운다", (t) => {
  mockStorage(t);
  const c = chara([core("강화A", 10)]);
  saveShare("가상캐릭", "강화A", 20, 9);
  assert.match(hexaSectionHtml(c, RULES, "f"), new RegExp(STALE_TEXT));
  const again = fakeInput("강화A", "21");
  handleHexaChange(again.event, { contains: () => true }, new Map([["c0", c]]), RULES);
  assert.deepEqual(loadShares("가상캐릭"), { 강화A: share(21, 10) });
  assert.equal(again.note.textContent, "");
  assert.doesNotMatch(again.result.innerHTML, /예전 레벨/);
});

test("\"이 비중 그대로 사용\": 지금 레벨로 저장하고 결과·안내를 갱신한 뒤 입력칸에 포커스", (t) => {
  mockStorage(t);
  const listeners = {};
  const root = {
    addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: () => {},
    contains: () => true, querySelectorAll: () => [],
  };
  const c = chara([core("강화A", 10)]);
  for (const key of ["item", "stat", "symbol"]) Object.defineProperty(c, key, { get: () => assert.fail(`${key} 를 읽으면 안 됨`) });
  bindUpgrade(root, new Map([["c0", c]]), RULES, []);
  saveShare("가상캐릭", "강화A", 20, 9);
  const fake = fakeInput("강화A", "999");
  fake.attrs.set("aria-invalid", "true");
  listeners.click(fake.click);
  assert.deepEqual(loadShares("가상캐릭"), { 강화A: share(20, 10) });
  assert.equal(fake.input.value, "20");
  assert.equal(fake.note.textContent, "");
  assert.equal(fake.attrs.has("aria-invalid"), false);
  assert.equal(fake.state.keep, false);
  assert.equal(fake.state.focused, 1);
  assert.match(fake.result.innerHTML, /1위 강화A/);
  assert.doesNotMatch(fake.result.innerHTML, /예전 레벨/);
  assert.doesNotMatch(hexaSectionHtml(c, RULES, "f"), /data-hexa-keep/);
  // 다른 click, 저장값이 없는 코어는 아무것도 하지 않는다
  listeners.click({ target: { closest: () => null } });
  saveShare("가상캐릭", "강화A", null, 10);
  const gone = fakeInput("강화A", "");
  listeners.click(gone.click);
  assert.deepEqual([gone.result.innerHTML, gone.state.focused], ["처음", 0]);
});

test("레벨 0 강화 코어도 입력하면 계산하고 레벨 0으로 저장한다", (t) => {
  mockStorage(t);
  const c = chara([core("강화A", 0)]);
  assert.deepEqual(inputsOf(hexaSectionHtml(c, RULES, "f")), ["강화A"]);
  const fake = fakeInput("강화A", "30");
  handleHexaChange(fake.event, { contains: () => true }, new Map([["c0", c]]), RULES);
  assert.deepEqual(loadShares("가상캐릭"), { 강화A: share(30, 0) });
  assert.match(fake.result.innerHTML, /Lv\.0→1[\s\S]*\+3\.300%/);
});

test("비중 입력 직후에도 1억당 열이 남는다", (t) => {
  mockStorage(t);
  save("prices", { fragment: { value: 5_000_000 } });
  const c = chara([core("강화A", 9)]);
  const fake = fakeInput("강화A", "20");
  handleHexaChange(fake.event, { contains: () => true }, new Map([["c0", c]]), RULES);
  assert.match(fake.result.innerHTML, /1억당 증가율<\/th>/);
  assert.match(fake.result.innerHTML, /1억당 \+/);
});

test("저장에 실패했다가 복구되면 메모리 값이 아니라 저장값을 쓴다", (t) => {
  const storage = mockStorage(t);
  const blocked = { getItem: storage.getItem, setItem() { throw new Error("가득 참"); } };
  assert.equal(saveShare("복구캐릭", "A", 10, 1, blocked).saved, false);
  assert.deepEqual(loadShares("복구캐릭"), { A: share(10, 1) });
  assert.equal(saveShare("복구캐릭", "B", 20, 1).saved, true);
  assert.deepEqual(load(`${SHARE_KEY}:복구캐릭`), { A: share(10, 1), B: share(20, 1) });
  save(`${SHARE_KEY}:복구캐릭`, { A: share(55, 2) }); // 다른 탭·백업 가져오기로 바뀐 저장값
  assert.deepEqual(loadShares("복구캐릭"), { A: share(55, 2) });
});

test("강화 효율 카드: 지원 직업에서도 HEXA 절이 있다", (t) => {
  mockStorage(t);
  const stat = {
    INT: "41474", LUK: "9876", 마력: "3456", 데미지: "120.5", "보스 몬스터 데미지": "251", "크리티컬 데미지": "63.5",
    "방어율 무시": "92.25", "크리티컬 확률": "100",
    "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "999", "AP 배분 LUK": "4",
  };
  const c = { ...chara([core("강화A", 1)], "가상캐릭", "아크메이지(불,독)"), stat, item: [], symbol: [] };
  const html = upgradeInnerHtml(c, RULES, null, { events: [], titles: [] }, "f");
  assert.match(html, /스타포스 다음 단계/);
  assert.match(html, /<div data-hexa><h4>HEXA 강화 코어<\/h4>[\s\S]*data-hexa-share="강화A"/);
});

test("스킬 코어 비용: 3개 모두면 순번별 표를 쓰고, 3개 미만이면 비용 미확인 (강화·마스터리·공용은 그대로)", () => {
  const skill = (name, level) => core(name, level, "스킬 코어");
  const others = [core("마", 1, "마스터리 코어"), core("강", 1), core("솔 야누스", 1, "공용 코어"), core("공용 가상", 1, "공용 코어")];
  const fragments = (a) => Object.fromEntries([...a.cores, ...a.unknown].map((r) => [r.name, r.steps[0].fragment]));
  const rest = { 마: 15, 강: 23, "솔 야누스": 38, "공용 가상": 25 };
  // 순번 0 = 세 번째 스킬 코어(1→2 조각 21), 나머지 = 오리진·어센트(30). 순번(withSlots·slot)이 빠지면 모두 30
  assert.deepEqual(fragments(analyzeHexa([skill("셋", 1), skill("어", 1), skill("오", 1), ...others], CALC, {}, {})),
    { 셋: 21, 어: 30, 오: 30, ...rest });
  // 첫 번째가 만렙이라 빠져도 뒤 코어의 순번은 밀리지 않는다
  assert.deepEqual(fragments(analyzeHexa([skill("셋", 30), skill("어", 1), skill("오", 1)], CALC, {}, {})), { 어: 30, 오: 30 });
  for (const list of [[skill("오", 1)], [skill("오", 1), skill("어", 1)]]) {
    const a = analyzeHexa([...list, ...others], CALC, {}, {});
    const skills = a.unknown.filter((r) => r.type === "스킬 코어");
    assert.equal(skills.length, list.length);
    assert.ok(skills.every((r) => r.slotUnknown && r.steps[0].fragment == null && r.steps[0].sol_erda == null));
    assert.deepEqual(fragments(a), { ...Object.fromEntries(list.map((c) => [c.hexa_core_name, null])), ...rest });
  }
});

test("HEXA 절: 스킬 코어가 3개 미만이면 이유를 적고, 안내 id 는 겹치지 않으며 입력칸과 이어진다", (t) => {
  mockStorage(t);
  const list = [core("강화A", 1), core("강화B", 1), core("오", 1, "스킬 코어")];
  const html = hexaSectionHtml(chara(list), RULES, "f") + hexaSectionHtml(chara(list), RULES, "f");
  assert.match(html, /비용 미확인[\s\S]*스킬 코어 3개를 모두 열기 전에는/);
  const ids = [...html.matchAll(/ id="(hexa-note-\d+)" role="status"/g)].map((m) => m[1]);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual([...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1]), ids);
  const full = [core("a", 1, "스킬 코어"), core("b", 1, "스킬 코어"), core("c", 1, "스킬 코어")];
  assert.doesNotMatch(hexaSectionHtml(chara(full), RULES, "f"), /3개를 모두 열기 전/);
});
