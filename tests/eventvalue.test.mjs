import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bestPotentialRows, chanceWithin, rewardValues, valueLine, valueTiles, hasValuedReward, needsPotential, isValuedKey, NOTE,
} from "../web/js/calc/eventvalue.js";
import { tiles } from "../web/js/tiles.js";
import { fakeContainer } from "./fakedom.mjs";
import { bindEventValue, valuePlaceholder } from "../web/js/eventvalue.js";
import { characterPane } from "../web/js/render.js";
import { fmtNum } from "../web/js/format.js";

const row = (potKind, slot, meso, gainPct, chance, extra = {}) => ({ kind: "potential", potKind, slot, name: `${slot}템`, meso, gainPct, chance, ...extra });
const cube = (key, count, counts = []) => ({ key, name: key === "karma_black_cube" ? "카르마 블랙 큐브" : "카르마 화이트 에디셔널 큐브", area: "potential", use: "", count, counts });
const frag = (key, count, counts = [], name) => ({ key, name: name ?? key, area: "hexa", use: "", count, counts });
const ROWS = [row("main", "벨트", 12340000, 0.5, 0.1), row("additional", "모자", 5000000, 0.2, 0.05)];
const PRICES = { fragment: { value: 9e6, updated: "2026-12-15" } };

test("키 판별: 큐브·조각만 환산 대상", () => {
  for (const k of ["karma_black_cube", "karma_white_additional_cube", "sol_erda_fragment", "sol_erda_fragment_voucher", "sol_erda_choice"]) assert.equal(isValuedKey(k), true, k);
  for (const k of ["sol_erda", "karma_starforce_17", "growth_potion", "arcane_symbol", "constructor", "", null, 3]) assert.equal(isValuedKey(k), false, String(k));
  assert.equal(hasValuedReward([{ key: "growth_potion" }, cube("karma_black_cube", 1)]), true);
  assert.equal(hasValuedReward([{ key: "growth_potion" }]), false);
  assert.equal(hasValuedReward(null), false);
  assert.equal(needsPotential([frag("sol_erda_fragment", 3)]), false);
  assert.equal(needsPotential([cube("karma_white_additional_cube", 3)]), true);
});

test("대표 행: 종류별 1억당 증가율이 가장 큰 행, loss·증가율 0 이하·잘못된 값은 제외", () => {
  const rows = [
    row("main", "A", 1e7, 0.1, 0.1),               // 효율 1.0
    row("main", "B", 1e7, 0.3, 0.1),               // 효율 3.0 → 대표
    row("main", "C", 1e7, 9, 0.1, { loss: true }), // loss 제외
    row("main", "D", 1e7, 0, 0.1),                 // 증가율 0 제외
    row("main", "E", 1e7, -1, 0.1),                // 음수 제외
    row("main", "F", 0, 5, 0.1),                   // 비용 0 제외
    row("main", "G", 1e7, 5, 0),                   // 확률 0 제외
    row("main", "H", 1e7, 5, 1.5),                 // 확률 범위 밖 제외
    row("main", "I", 1e7, NaN, 0.1),
    row("additional", "J", 2e7, 0.2, 0.2),
    row("additional", "K", 2e7, 0.2, 0.3),         // 같은 효율이면 앞선 행
    null, 5, "x", { potKind: "other", gainPct: 1, meso: 1, chance: 0.5 },
  ];
  const best = bestPotentialRows(rows);
  assert.equal(best.main.slot, "B");
  assert.equal(best.additional.slot, "J");
  assert.deepEqual(bestPotentialRows([row("main", "L", 1e7, 1, 0.1, { loss: true })]), { main: null, additional: null });
  for (const bad of [null, undefined, {}, "x", 3]) assert.deepEqual(bestPotentialRows(bad), { main: null, additional: null });
});

test("확률: 1 - (1 - chance)^n", () => {
  assert.ok(Math.abs(chanceWithin(0.1, 30) - (1 - 0.9 ** 30)) < 1e-12);
  assert.equal(chanceWithin(0.5, 1), 0.5);
  assert.equal(chanceWithin(1, 5), 1);
  for (const [c, n] of [[0, 3], [-0.1, 3], [1.1, 3], [NaN, 3], [0.1, 0], [0.1, 1.5], [0.1, -2], ["0.1", 3], [null, 3]]) assert.equal(chanceWithin(c, n), null, `${c} ${n}`);
});

test("큐브: 수량 확정이면 n회 비용·확률, 단계별은 1개당만, 수량 없음은 1개당만", () => {
  const [a] = rewardValues([cube("karma_black_cube", 30)], { potentialRows: ROWS });
  assert.equal(a.key, "karma_black_cube");
  assert.equal(a.meso, 30 * 12340000);
  assert.equal(a.text, `블랙 큐브 30개 ${fmtNum(370200000)} (벨트 윗잠 1회 ${fmtNum(12340000)}, 30회 안에 좋아질 확률 약 96%)`);
  const [e] = rewardValues([cube("karma_white_additional_cube", 10)], { potentialRows: ROWS });
  assert.match(e.text, /^화이트 에디 큐브 10개 /);
  assert.match(e.text, /모자 에디 1회 /);
  assert.match(e.text, /10회 안에 좋아질 확률 약 40%\)$/);
  assert.equal(e.meso, 5e7);
  const [s] = rewardValues([cube("karma_black_cube", null, [3, 5])], { potentialRows: ROWS });
  assert.equal(s.meso, null);
  assert.equal(s.text, `블랙 큐브 1개당 ${fmtNum(12340000)} (벨트 윗잠, 단계별 3·5개)`);
  assert.doesNotMatch(s.text, /확률|합계/);
  const [n] = rewardValues([cube("karma_black_cube", null)], { potentialRows: ROWS });
  assert.equal(n.meso, null);
  assert.equal(n.text, `블랙 큐브 1개당 ${fmtNum(12340000)} (벨트 윗잠 기준)`);
  // counts 가 1개뿐이고 count 가 없으면 수량 없음으로 본다
  assert.equal(rewardValues([cube("karma_black_cube", null, [4])], { potentialRows: ROWS })[0].meso, null);
});

test("큐브: 확률 표기 경계 (1% 미만, 99% 이상, 100%)", () => {
  const at = (chance, n) => rewardValues([cube("karma_black_cube", n)], { potentialRows: [row("main", "벨트", 1e7, 0.5, chance)] })[0].text;
  assert.match(at(0.001, 1), /좋아질 확률 1% 미만\)$/);
  assert.match(at(0.5, 20), /좋아질 확률 99% 이상\)$/);
  assert.match(at(1, 2), /좋아질 확률 100%\)$/);
  assert.match(at(0.72, 30), /좋아질 확률 99% 이상\)$/, "부동소수점으로 1 이 되어도 100% 로 쓰지 않는다");
  assert.match(at(0.5, 8), /좋아질 확률 99% 이상\)$/);
  assert.match(at(0.5, 7), /좋아질 확률 약 99%\)$/);
  assert.match(at(0.5, 6), /좋아질 확률 약 98%\)$/);
});

test("큐브: 대표 행이 없으면 비용을 구할 수 없다고만 쓰고 합계에 넣지 않는다", () => {
  for (const potentialRows of [null, [], [row("main", "벨트", 1e7, 1, 0.1, { loss: true })], [row("additional", "모자", 1e7, 1, 0.1)]]) {
    const [v] = rewardValues([cube("karma_black_cube", 30)], { potentialRows });
    assert.equal(v.meso, null);
    assert.equal(v.text, "블랙 큐브 30개 (1회 비용 미확인)");
  }
  // 윗잠 행만 있으면 에디 큐브만 구할 수 없다
  const vs = rewardValues([cube("karma_black_cube", 2), cube("karma_white_additional_cube", 2)], { potentialRows: [ROWS[0]] });
  assert.ok(vs[0].meso > 0);
  assert.equal(vs[1].meso, null);
  assert.equal(vs[1].text, "화이트 에디 큐브 2개 (1회 비용 미확인)");
  assert.equal(rewardValues([cube("karma_white_additional_cube", null)], { potentialRows: [] })[0].text, "화이트 에디 큐브 (1회 비용 미확인)");
  assert.doesNotMatch(valueLine(vs), /합계/);
});

test("솔 에르다 조각: 개수 × 조각 시세, 시세가 없으면 안내", () => {
  const [f] = rewardValues([frag("sol_erda_fragment", 30, [30], "솔 에르다 조각")], { prices: PRICES });
  assert.equal(f.meso, 2.7e8);
  assert.equal(f.text, `조각 30개 ${fmtNum(2.7e8)}`);
  const [v] = rewardValues([frag("sol_erda_fragment_voucher", 2, [2], "솔 에르다 조각 교환권")], { prices: PRICES });
  assert.equal(v.meso, 1.8e7);
  assert.equal(v.text, `조각 교환권 2개 ${fmtNum(1.8e7)}`);
  const [c] = rewardValues([frag("sol_erda_choice", 5, [5], "솔 에르다/솔 에르다 조각 선택권")], { prices: PRICES });
  assert.equal(c.meso, 4.5e7);
  assert.equal(c.text, `조각 선택권 5개 ${fmtNum(4.5e7)}`);
  // 단계별·수량 없음은 1개당만
  const [st] = rewardValues([frag("sol_erda_fragment", null, [1, 2], "솔 에르다 조각")], { prices: PRICES });
  assert.equal(st.meso, null);
  assert.equal(st.text, `조각 1개당 ${fmtNum(9e6)} (단계별 1·2개)`);
  const [no] = rewardValues([frag("sol_erda_choice", null, [], "선택권")], { prices: PRICES });
  assert.equal(no.meso, null);
  assert.equal(no.text, `조각 선택권 1개당 ${fmtNum(9e6)}`);
  // 시세 없음
  for (const prices of [null, undefined, {}, { fragment: { value: 0 } }, { fragment: { value: "x" } }, { fragment: { value: -5 } }]) {
    const [n] = rewardValues([frag("sol_erda_fragment", 30, [30], "솔 에르다 조각")], { prices });
    assert.equal(n.meso, null);
    assert.equal(n.text, "조각 30개 (조각 시세를 넣으면 환산)");
  }
  assert.equal(rewardValues([frag("sol_erda_choice", null, [])], { prices: {} })[0].text, "조각 선택권 (조각 시세를 넣으면 환산)");
});

test("합계: 메소가 확정된 항목이 둘 이상일 때만 앞에, 단계별·수량 없는 항목은 제외", () => {
  const rewards = [cube("karma_black_cube", 30), frag("sol_erda_fragment", 30, [30], "솔 에르다 조각"), cube("karma_white_additional_cube", null)];
  const values = rewardValues(rewards, { potentialRows: ROWS, prices: PRICES });
  const line = valueLine(values);
  assert.ok(line.startsWith(`보상 가치(메소 환산) 약 ${fmtNum(30 * 12340000 + 2.7e8)} — 블랙 큐브 30개 `), line);
  assert.equal(line.split(" · ").length, 3);
  assert.doesNotMatch(line, /합계/);
  // 확정 항목이 하나뿐이면 합계 없이 "보상 가치(메소 환산) —"
  const one = valueLine(rewardValues([cube("karma_black_cube", 30), frag("sol_erda_fragment", null, [1, 2])], { potentialRows: ROWS, prices: PRICES }));
  assert.match(one, /^보상 가치\(메소 환산\) — 블랙 큐브 30개 /);
  assert.doesNotMatch(one, /환산\) 약/);
  assert.match(valueLine(rewardValues([cube("karma_black_cube", 30)], { potentialRows: ROWS })), /^보상 가치\(메소 환산\) — /);
  assert.equal(valueLine([]), "");
});

test("타일 항목: 큐브 수량 확정은 제목 '이름 n개', 값 합계 메소, 보조 줄에 1회 비용·확률", () => {
  const [a] = rewardValues([cube("karma_black_cube", 30)], { potentialRows: ROWS });
  assert.equal(a.label, "블랙 큐브 30개");
  assert.equal(a.value, fmtNum(370200000));
  assert.equal(a.note, `벨트 윗잠 1회 ${fmtNum(12340000)} · 30회 안에 좋아질 확률 약 96%`);
  const [e] = rewardValues([cube("karma_white_additional_cube", 10)], { potentialRows: ROWS });
  assert.deepEqual([e.label, e.value], ["화이트 에디 큐브 10개", fmtNum(5e7)]);
  assert.match(e.note, /^모자 에디 1회 .* · 10회 안에 좋아질 확률 약 40%$/);
  // 확률 표기 경계는 보조 줄에도 그대로
  const at = (chance, n) => rewardValues([cube("karma_black_cube", n)], { potentialRows: [row("main", "벨트", 1e7, 0.5, chance)] })[0].note;
  assert.match(at(0.5, 20), /좋아질 확률 99% 이상$/);
  assert.match(at(1, 2), /좋아질 확률 100%$/);
  assert.match(at(0.001, 1), /좋아질 확률 1% 미만$/);
});

test("타일 항목: 단계별·수량 없음은 '1개당 …', 비용 미확인은 '미확인', 조각은 시세 유무에 따라", () => {
  const [steps] = rewardValues([cube("karma_black_cube", null, [1, 3])], { potentialRows: ROWS });
  assert.deepEqual([steps.label, steps.value, steps.note], ["블랙 큐브", `1개당 ${fmtNum(12340000)}`, "벨트 윗잠, 단계별 1·3개"]);
  const [none] = rewardValues([cube("karma_black_cube", null)], { potentialRows: ROWS });
  assert.deepEqual([none.label, none.value, none.note], ["블랙 큐브", `1개당 ${fmtNum(12340000)}`, "벨트 윗잠 기준"]);
  const [unknown] = rewardValues([cube("karma_white_additional_cube", 30)], { potentialRows: [] });
  assert.deepEqual([unknown.label, unknown.value, unknown.note], ["화이트 에디 큐브 30개", "미확인", "1회 비용을 구할 수 없음"]);
  assert.deepEqual(rewardValues([cube("karma_white_additional_cube", null)], { potentialRows: [] }).map((v) => v.label), ["화이트 에디 큐브"]);
  const [noPrice] = rewardValues([frag("sol_erda_choice", 4, [4])], { prices: {} });
  assert.deepEqual([noPrice.label, noPrice.value, noPrice.note], ["조각 선택권 4개", "시세 입력 필요", "목표 탭에서 조각 시세를 넣으면 환산"]);
  assert.equal(rewardValues([frag("sol_erda_choice", null, [])], { prices: {} })[0].label, "조각 선택권");
  const [priced] = rewardValues([frag("sol_erda_fragment", 30, [30])], { prices: PRICES });
  assert.deepEqual([priced.label, priced.value], ["조각 30개", fmtNum(2.7e8)]);
  assert.equal(priced.note, `조각 1개 ${fmtNum(9e6)} 기준`);
  const [stepFrag] = rewardValues([frag("sol_erda_fragment", null, [1, 2])], { prices: PRICES });
  assert.deepEqual([stepFrag.label, stepFrag.value, stepFrag.note], ["조각", `1개당 ${fmtNum(9e6)}`, "단계별 1·2개"]);
  const [noneFrag] = rewardValues([frag("sol_erda_fragment", null, [])], { prices: PRICES });
  assert.equal(noneFrag.note, "");
  // 문구(text)는 그대로
  assert.equal(stepFrag.text, `조각 1개당 ${fmtNum(9e6)} (단계별 1·2개)`);
});

test("valueTiles: 항상 맨 앞에 hi 합계 타일(확정 항목 합계, 없으면 —), 이어서 항목별 타일", () => {
  const rewards = [cube("karma_black_cube", 30), frag("sol_erda_fragment", 30, [30], "솔 에르다 조각"), cube("karma_white_additional_cube", null)];
  const list = valueTiles(rewardValues(rewards, { potentialRows: ROWS, prices: PRICES }));
  assert.equal(list.length, 4);
  assert.deepEqual(list[0], { label: "보상 가치(메소 환산)", value: `약 ${fmtNum(30 * 12340000 + 2.7e8)}`, tone: "hi", note: "합계에서 1개 제외(미확인·단계별 등)" });
  assert.deepEqual(list.slice(1).map((t) => t.label), ["블랙 큐브 30개", "조각 30개", "화이트 에디 큐브"]);
  assert.ok(list.slice(1).every((t) => !t.tone), "항목 타일에는 tone 이 없다");
  // 확정이 하나뿐이면 그 값이 합계, 없으면 "—"와 안내 (단계별·수량 없음·미확인·시세 없음은 합계에서 제외)
  const one = valueTiles(rewardValues([cube("karma_black_cube", 30), frag("sol_erda_fragment", null, [1, 2])], { potentialRows: ROWS, prices: PRICES }));
  assert.deepEqual(one.map((t) => t.label), ["보상 가치(메소 환산)", "블랙 큐브 30개", "조각"]);
  assert.deepEqual(one[0], { label: "보상 가치(메소 환산)", value: `약 ${fmtNum(370200000)}`, tone: "hi", note: "합계에서 1개 제외(미확인·단계별 등)" });
  // 빠진 항목이 없으면 보조 줄도 없다
  const all = valueTiles(rewardValues([cube("karma_black_cube", 30), frag("sol_erda_fragment", 30, [30])], { potentialRows: ROWS, prices: PRICES }));
  assert.equal(all[0].note, "");
  assert.doesNotMatch(tiles(all), /제외/);
  assert.equal(valueTiles(rewardValues([cube("karma_black_cube", 30)], { potentialRows: ROWS }))[0].note, "");
  // 여럿이 빠지면 개수만큼
  const many = valueTiles(rewardValues([cube("karma_black_cube", 30), cube("karma_white_additional_cube", 30), frag("sol_erda_choice", 2), frag("sol_erda_fragment", null, [1, 2])], { potentialRows: [ROWS[0]], prices: {} }));
  assert.equal(many[0].note, "합계에서 3개 제외(미확인·단계별 등)");
  const none = valueTiles(rewardValues([cube("karma_black_cube", 30)], { potentialRows: [] }));
  assert.equal(none.length, 2);
  assert.deepEqual(none[0], { label: "보상 가치(메소 환산)", value: "—", note: "수량이 확정된 항목 없음", tone: "hi" });
  const unpriced = valueTiles(rewardValues([cube("karma_black_cube", null, [1, 3]), frag("sol_erda_fragment", 1)], { potentialRows: ROWS, prices: {} }));
  assert.deepEqual([unpriced[0].value, unpriced[0].tone], ["—", "hi"]);
  assert.equal(unpriced.length, 3);
  // 합계 금액은 valueLine 의 "약 X" 와 같다
  assert.ok(valueLine(rewardValues(rewards, { potentialRows: ROWS, prices: PRICES })).includes(list[0].value));
  // HTML 로도 그려진다
  assert.match(tiles(list), /<div class="hi"><span>보상 가치\(메소 환산\)<\/span><b>약 /);
});

test("valueTiles: 비었거나 깨진 입력은 빈 배열, label·value 가 없는 항목은 건너뜀", () => {
  for (const bad of [null, undefined, [], "x", 3, {}, [null, 5, { text: "문구만" }, { label: "제목만" }, { label: "", value: "1" }]]) assert.deepEqual(valueTiles(bad), []);
  const list = valueTiles([{ label: "가", value: "1", meso: 5 }, { label: "나", value: "2", meso: 7, note: 3 }, null]);
  assert.deepEqual(list.map((t) => t.label), ["보상 가치(메소 환산)", "가", "나"]);
  // 환산 항목이 없으면(빈 values) 합계 타일도 없다
  assert.deepEqual(valueTiles(rewardValues([{ key: "growth_potion", count: 1 }], { potentialRows: ROWS })), []);
  assert.deepEqual(valueTiles([{ label: "가", value: "1", meso: null }])[0], { label: "보상 가치(메소 환산)", value: "—", note: "수량이 확정된 항목 없음", tone: "hi" });
  assert.equal(list[0].value, `약 ${fmtNum(12)}`);
  assert.equal(list[2].note, "", "문자열이 아닌 note 는 비운다");
});

test("깨진 입력은 건너뛰고 던지지 않는다", () => {
  for (const bad of [null, undefined, "x", 3, {}, [null, 5, "x", [], {}, { key: 3 }, { key: "growth_potion" }]]) {
    assert.deepEqual(rewardValues(bad, { potentialRows: ROWS, prices: PRICES }), []);
  }
  assert.doesNotThrow(() => rewardValues([cube("karma_black_cube", 30)]));
  assert.doesNotThrow(() => rewardValues([cube("karma_black_cube", 30)], null));
  // 수량이 이상하면 수량 없음으로
  for (const count of [0, -3, 1.5, NaN, "30", Infinity]) {
    const [v] = rewardValues([{ key: "karma_black_cube", count, counts: [count] }], { potentialRows: ROWS });
    assert.equal(v.meso, null, String(count));
    assert.match(v.text, /^블랙 큐브 1개당 /, "수량이 이상하면 수량 없음");
  }
  // 같은 key 는 한 번만
  assert.equal(rewardValues([cube("karma_black_cube", 1), cube("karma_black_cube", 2)], { potentialRows: ROWS }).length, 1);
  assert.equal(valueLine(null), "");
  assert.equal(valueLine([null, { text: "" }, { text: 3 }, { text: "가", meso: -1 }, { text: "나", meso: NaN }]), "보상 가치(메소 환산) — 가 · 나");
  // 값이 너무 커 비정상이면 합계에서 빠진다
  assert.equal(rewardValues([cube("karma_black_cube", 1e308)], { potentialRows: [row("main", "벨트", 1e300, 1, 0.1)] })[0].meso, null);
});

// ---------- 화면 ----------

const guide = (recs) => ({ analysis: { hexa_avg: 0, starforce_avg: 0, exp_per_day: null }, recommendations: recs });
const rec = (id, extra = {}) => ({ notice_id: id, score: 3, category: "HEXA", title: "이벤트", url: "https://example.com/a", reason: "이유", rewards: [], ...extra });
const char = (name = "테스트") => ({ basic: { character_name: name, world_name: "스카니아", character_level: 287, character_class: "아크메이지(불,독)", character_image: "" }, stat: {} });

test("추천 행: 환산 대상 보상이 있는 행에만 빈 자리와 안내를 두고 모두 이스케이프한다", () => {
  const events = new Map([[1, { notice_id: 1, rewards: [cube("karma_black_cube", 3)] }], [2, { notice_id: 2, rewards: [{ key: "growth_potion", count: 1 }] }],
    ["a\"<b>", { notice_id: "a\"<b>", rewards: [frag("sol_erda_fragment", 1)] }]]);
  const html = characterPane(char(), guide([rec(1), rec(2), rec("a\"<b>")]), events, 0, 'c"<0>');
  assert.equal((html.match(/class="rec-value kv"/g) ?? []).length, 2);
  assert.match(html, /<div class="rec-value kv" data-value-char="c&quot;&lt;0&gt;" data-value-notice="1"><\/div>/);
  assert.match(html, /data-value-notice="a&quot;&lt;b&gt;"/);
  assert.doesNotMatch(html, /data-value-notice="2"/);
  assert.ok(html.includes(NOTE));
  // 환산 대상이 없으면 예전 출력 그대로 (안내도 없음)
  const plain = characterPane(char(), guide([rec(2)]), events, 0, "c0");
  assert.doesNotMatch(plain, /rec-value|근사값입니다\(카르마/);
  assert.match(NOTE, /조각 교환권·선택권 1장 = 조각 1개/);
  assert.doesNotMatch(characterPane(char(), guide([rec(99)]), new Map(), 0, "c0"), /rec-value/);
  assert.equal(valuePlaceholder(null, 1, [cube("karma_black_cube", 1)]), "");
  assert.equal(valuePlaceholder("", 1, [cube("karma_black_cube", 1)]), "");
});

// 빈 자리(:empty)는 display:none 이라 자기 offsetParent 는 항상 null 이다. 보이는지는 감싼 .rec 의 offsetParent 로만 판단한다
function fakeEl(group, notice, visible = true) {
  return Object.assign(fakeContainer(), { dataset: { valueChar: group, valueNotice: String(notice) }, offsetParent: null,
    closest: (sel) => (sel === ".rec" ? { offsetParent: visible ? {} : null } : null) });
}
// 채워진 타일 → [[제목, 값, 보조 줄?], ...]
const tilesOf = (el) => el.children.map((box) => box.children.map((c) => c.textContent));
const labelsOf = (el) => tilesOf(el).map(([label]) => label);
const rootOf = (els) => ({ querySelectorAll: (sel) => (sel === ".rec-value[data-value-char]" ? els : []) });
const EVENTS = [
  { notice_id: 1, rewards: [cube("karma_black_cube", 30), frag("sol_erda_fragment", 2, [2], "솔 에르다 조각")] },
  { notice_id: 2, rewards: [frag("sol_erda_fragment", 4, [4], "솔 에르다 조각"), { key: "growth_potion", count: 1 }] },
  { notice_id: 3, rewards: [{ key: "growth_potion", count: 1 }] },
];

test("bindEventValue: 화면을 그린 뒤 캐릭터 하나씩 채우고, 보이는 캐릭터(감싼 .rec 기준)와 큐브 없는 행은 계산을 아낀다", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const analyze = (c, rules, opts, sf, account) => { calls.push({ name: c.basic.character_name, opts, account }); return { potential: ROWS }; };
  const hiddenCube = fakeEl("c0", 1, false), hiddenFrag = fakeEl("c0", 2, false);
  const shownCube = fakeEl("c1", 1, true), noValue = fakeEl("c1", 3, true), ghost = fakeEl("없는키", 1, true);
  const onlyFrag = fakeEl("c2", 2, false);
  for (const el of [hiddenCube, shownCube]) assert.equal(el.offsetParent, null, "빈 자리 자신은 항상 null");
  const root = rootOf([hiddenCube, hiddenFrag, shownCube, noValue, ghost, onlyFrag]);
  const chars = new Map([["c0", char("에이")], ["c1", char("비")], ["c2", char("씨")]]);
  const account = { world_name: "스카니아" };
  bindEventValue(root, chars, {}, EVENTS, account, { analyze, getPrices: () => PRICES });
  assert.equal(shownCube.children.length, 0, "bind 하는 순간에는 계산하지 않는다");
  assert.equal(calls.length, 0);
  t.mock.timers.runAll();
  assert.deepEqual(calls.map((x) => x.name), ["비", "에이"], "보이는 캐릭터(c1) 먼저, 큐브 없는 행만 있는 캐릭터는 analyzeUpgrades 를 부르지 않는다");
  assert.deepEqual(labelsOf(shownCube), ["보상 가치(메소 환산)", "블랙 큐브 30개", "조각 2개"]);
  assert.match(tilesOf(shownCube)[0][1], /^약 /);
  assert.ok(shownCube.classes.has("kv"));
  assert.equal(noValue.children.length, 0, "환산할 보상이 없으면 비워 둔다");
  assert.equal(calls[0].account, account);
  assert.equal(calls[0].opts.defense, 300);
  assert.ok(labelsOf(hiddenCube).includes("블랙 큐브 30개"));
  assert.deepEqual(labelsOf(hiddenFrag), ["보상 가치(메소 환산)", "조각 4개"], "확정 항목이 하나뿐이어도 합계 타일이 있다");
  assert.equal(tilesOf(hiddenFrag)[0][1], `약 ${tilesOf(hiddenFrag)[1][1]}`, "하나뿐이면 합계는 그 항목의 값");
  assert.deepEqual(labelsOf(onlyFrag), ["보상 가치(메소 환산)", "조각 4개"]);
  assert.equal(ghost.children.length, 0, "캐릭터를 못 찾으면 비워 둔다");
});

test("bindEventValue: 정렬은 감싼 행 기준이라 보이는 캐릭터가 뒤에 있어도 먼저 채운다", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const order = [];
  const els = [fakeEl("c0", 1, false), fakeEl("c1", 1, false), fakeEl("c2", 1, true)];
  // 부모(.rec)가 없는 DOM 은 parentElement 를 쓴다
  const bare = Object.assign(fakeContainer(), { dataset: { valueChar: "c3", valueNotice: "1" }, offsetParent: null, parentElement: { offsetParent: {} } });
  const chars = new Map([0, 1, 2, 3].map((i) => [`c${i}`, char(`캐${i}`)]));
  bindEventValue(rootOf([...els, bare]), chars, {}, EVENTS, null, { analyze: (c) => { order.push(c.basic.character_name); return { potential: ROWS }; }, getPrices: () => ({}) });
  t.mock.timers.runAll();
  assert.deepEqual(order, ["캐2", "캐3", "캐0", "캐1"]);
});

test("bindEventValue: 계산에 넘기는 옵션은 강화 효율 카드와 같은 loadOpts(undefined, 이름) (캐릭터별 방어율·keepLines)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map([
    ["maple-tracker:upgrade:defense:에이", "120"],
    ["maple-tracker:upgrade:opts", JSON.stringify({ keepLines: true, defense: 250, mvp: 0.1 })],
  ]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "localStorage", original); else delete globalThis.localStorage; });
  const seen = {};
  const analyze = (c, rules, opts) => { seen[c.basic.character_name] = opts; return { potential: ROWS }; };
  const chars = new Map([["c0", char("에이")], ["c1", char("비")]]);
  bindEventValue(rootOf([fakeEl("c0", 1), fakeEl("c1", 1)]), chars, {}, EVENTS, null, { analyze, getPrices: () => ({}) });
  t.mock.timers.runAll();
  assert.equal(seen["에이"].defense, 120, "그 캐릭터의 저장된 방어율");
  assert.equal(seen["비"].defense, 250, "저장값이 없으면 공통 키의 예전 값");
  for (const name of ["에이", "비"]) {
    assert.equal(seen[name].keepLines, true);
    assert.equal(seen[name].mvp, 0.1);
  }
});

test("bindEventValue: 시세가 없으면 안내, 계산·시세 읽기가 던져도 계속 채운다, 다시 bind 하면 이전 예약은 무시", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = fakeEl("c0", 1), b = fakeEl("c1", 1);
  const chars = new Map([["c0", char("에이")], ["c1", char("비")]]);
  bindEventValue(rootOf([a, b]), chars, {}, EVENTS, null, {
    analyze: (c) => { if (c.basic.character_name === "에이") throw new Error("boom"); return { potential: ROWS }; },
    getPrices: () => { throw new Error("저장소 없음"); },
  });
  t.mock.timers.runAll();
  assert.deepEqual(tilesOf(a), [["보상 가치(메소 환산)", "—", "수량이 확정된 항목 없음"], ["블랙 큐브 30개", "미확인", "1회 비용을 구할 수 없음"],
    ["조각 2개", "시세 입력 필요", "목표 탭에서 조각 시세를 넣으면 환산"]]);
  assert.ok(labelsOf(b).includes("블랙 큐브 30개"));

  const root = rootOf([fakeEl("c0", 1)]);
  bindEventValue(root, { get: () => assert.fail("이전 bind 의 데이터로 채우면 안 됨") }, {}, EVENTS);
  const el = fakeEl("c0", 1);
  root.querySelectorAll = () => [el];
  bindEventValue(root, new Map([["c0", char()]]), {}, EVENTS, null, { analyze: () => ({ potential: ROWS }), getPrices: () => ({}) });
  t.mock.timers.runAll();
  assert.ok(labelsOf(el).includes("블랙 큐브 30개"));
  // 입력이 없어도 던지지 않는다
  assert.doesNotThrow(() => bindEventValue(null, new Map(), {}, []));
  assert.doesNotThrow(() => bindEventValue({ querySelectorAll: () => [] }, new Map(), {}, null));
  assert.doesNotThrow(() => bindEventValue({}, new Map(), {}, null));
});

test("bindEventValue: 기본 계산 경로 (잠재 규칙이 없으면 큐브는 비용 미확인, 시세는 브라우저 저장값)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const values = new Map([["maple-tracker:prices", JSON.stringify({ fragment: { value: 1e7, updated: "2026-12-15" } })]]);
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "localStorage", original); else delete globalThis.localStorage; });
  const el = fakeEl("c0", 1);
  bindEventValue(rootOf([el]), new Map([["c0", char()]]), {}, EVENTS);
  t.mock.timers.runAll();
  assert.deepEqual(tilesOf(el).map(([label, value]) => [label, value]), [["보상 가치(메소 환산)", `약 ${fmtNum(2e7)}`], ["블랙 큐브 30개", "미확인"], ["조각 2개", fmtNum(2e7)]]);
});
