import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  normalizeOpts, loadOpts, saveOpts, analysisCtx, analyze, stepSim, pointsLineHtml, hyperAnalysisHtml, bindHyperStat,
} from "../web/js/hyperstat.js";
import { characterPane } from "../web/js/render.js";
import { parseLevels, baseWithoutHyper, applyLevels, damageFactor } from "../web/js/calc/hyperstat.js";

const R = JSON.parse(readFileSync(new URL("../web/rules/hyperstat.json", import.meta.url)));
const row = (stat_type, stat_level, extra = {}) => ({ stat_type, stat_level, stat_increase: "", ...extra });

const STAT = {
  INT: "41474", LUK: "9,876", 마력: "3,456", 데미지: "120.5", "보스 몬스터 데미지": "251", "크리티컬 데미지": "63.5",
  "방어율 무시": "92.25", "크리티컬 확률": "100",
  "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "999", "AP 배분 LUK": "4",
};
// 프리셋 1(적용 중)
const PRESET1 = [row("INT", 5), row("데미지", 5), row("공격력/마력", 15), row("HP", 2)];
const character = (hyper, extra = {}) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 287, character_class: "아크메이지(불,독)" },
  stat: STAT, hyper_stat: hyper, ...extra,
});
const hyper = (over = {}) => ({ preset_no: 1, presets: [PRESET1, [row("INT", 3)], []], ...over });
const ctxOf = (c, no = 1) => analysisCtx(c, no, R);
const html = (c, no = 1, opts = null, sim = null) => hyperAnalysisHtml(ctxOf(c, no), opts, sim);
const used1 = 25 + 25 + 550 + 3; // INT5 + 데미지5 + 공마15 + HP2 (누적 비용)
// 타일 마크업: <div[ class="tone"]><span>제목</span><b>값</b>[<i>보조</i>]</div>. 같은 제목이 여럿이면 나온 순서대로 모두 돌려준다
const tilesByLabel = (h, label) => [...h.matchAll(new RegExp(`<div(?: class="(\\w+)")?><span>${label}</span><b>([^<]*)</b>(?:<i>([^<]*)</i>)?</div>`, "g"))]
  .map(([, tone, value, note]) => ({ tone, value, note }));
const buttonTag = (h, stat, delta) =>
  h.match(new RegExp(`<button[^>]*data-stat="${stat}" data-delta="${delta}"[^>]*>`))?.[0];

test("normalizeOpts: 기본값, 방어율 범위·NaN, 불리언 아닌 값", () => {
  assert.deepEqual(normalizeOpts(undefined), { defense: 300, reserveCrit: true, keepOthers: true });
  assert.deepEqual(normalizeOpts(null), { defense: 300, reserveCrit: true, keepOthers: true });
  assert.equal(normalizeOpts({ defense: "250" }).defense, 250);
  assert.equal(normalizeOpts({ defense: 0 }).defense, 0);
  assert.equal(normalizeOpts({ defense: 1000 }).defense, 1000);
  for (const bad of [1001, -1, NaN, Infinity, "abc", "", "  ", null, undefined, true, {}]) {
    assert.equal(normalizeOpts({ defense: bad }).defense, 300, String(bad));
  }
  assert.deepEqual(normalizeOpts({ reserveCrit: false, keepOthers: "no" }), { defense: 300, reserveCrit: false, keepOthers: true });
});

test("opts 저장·불러오기: 저장소 없음·깨진 값은 기본값", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual(loadOpts(storage), { defense: 300, reserveCrit: true, keepOthers: true });
  saveOpts({ defense: "150", reserveCrit: false, keepOthers: true }, storage);
  assert.deepEqual(loadOpts(storage), { defense: 150, reserveCrit: false, keepOthers: true });
  assert.ok([...mem.keys()].includes("maple-tracker:hyper:opts"));
  mem.set("maple-tracker:hyper:opts", "{깨짐");
  assert.deepEqual(loadOpts(storage), { defense: 300, reserveCrit: true, keepOthers: true });
});

test("포인트 타일: remain 있음 → 사용·총·남은 포인트, 없음 → 남은 포인트 정보 없음, rules 없음 → 빈 문자열", () => {
  const preset = [row("INT", 5), row("LUK", 1)];
  const known = pointsLineHtml(preset, 4, R);
  assert.match(known, /^<div class="hyper-points"><div class="kv">/);
  assert.deepEqual([tilesByLabel(known, "사용 포인트")[0].value, tilesByLabel(known, "총 포인트")[0].value, tilesByLabel(known, "남은 포인트")[0].value], ["26", "30", "4"]);
  const unknown = pointsLineHtml(preset, null, R);
  assert.equal(tilesByLabel(unknown, "사용 포인트")[0].value, "26");
  assert.equal(tilesByLabel(unknown, "남은 포인트")[0].value, "정보 없음");
  assert.doesNotMatch(pointsLineHtml(preset, undefined, R), /총 포인트/);
  assert.doesNotMatch(unknown, /총 포인트/);
  // stat_point 가 있어도 수치표 기준 (INT5=25, LUK1=1)
  const withPoints = [row("INT", 5, { stat_point: 30 }), row("LUK", 1, { stat_point: "2" })];
  const full = pointsLineHtml(withPoints, 0, R);
  assert.deepEqual([tilesByLabel(full, "사용 포인트")[0].value, tilesByLabel(full, "총 포인트")[0].value, tilesByLabel(full, "남은 포인트")[0].value], ["26", "26", "0"]);
  assert.equal(pointsLineHtml(preset, 4, null), "");
  assert.equal(tilesByLabel(pointsLineHtml(null, null, R), "사용 포인트")[0].value, "0");
});

const render = (c, rules) => characterPane(c, null, new Map(), 0, "c0", null, rules);

test("rules 없이 렌더하면 포인트 줄·분석 없이 예전과 같다", () => {
  const c = character(hyper());
  const plain = characterPane(c, null, new Map(), 0, "c0");
  assert.equal(render(c, null), plain);
  assert.doesNotMatch(plain, /hyper-analysis|분석 \(추정\)|hyper-points|사용 /);
  assert.match(plain, /하이퍼스탯/);
});

test("rules 가 있으면 프리셋마다 포인트 줄과 닫힌 분석 영역이 나온다", () => {
  const c = character(hyper({ remain_points: [18, null, "5"] }));
  const out = render(c, R);
  assert.deepEqual(tilesByLabel(out, "총 포인트").map((t) => t.value), [(used1 + 18).toLocaleString("ko-KR")]);
  assert.deepEqual(tilesByLabel(out, "남은 포인트").map((t) => t.value), ["18", "정보 없음"]); // 프리셋 2: remain null
  assert.deepEqual(tilesByLabel(out, "사용 포인트").map((t) => t.value), [used1.toLocaleString("ko-KR"), "7"]);
  assert.equal((out.match(/<div class="hyper-analysis" data-hyper-char="c0" data-p="\d">/g) ?? []).length, 2); // 빈 프리셋 3 제외
  assert.match(out, /data-hyper-char="c0" data-p="1"/);
  assert.match(out, /<span class="fold-t">분석 \(추정\)<\/span>/);
  assert.doesNotMatch(out, /data-fold="char:테스트:hyper:analysis:1" open/); // 기본 닫힘
  // 포인트 줄은 목록보다 위
  assert.ok(out.indexOf("hyper-points") < out.indexOf('<ul class="list"><li><span>INT'));
});

test("remain_points 가 아예 없는 예전 데이터도 렌더된다", () => {
  const out = render(character(hyper()), R);
  assert.ok(tilesByLabel(out, "남은 포인트").every((t) => t.value === "정보 없음"));
});

test("분석: 미지원 직업·적용 프리셋 없음·상태창 값 없음은 이유만 보여 준다", () => {
  const xenon = character(hyper(), { basic: { character_name: "제논이", character_class: "제논" } });
  const h1 = html(xenon);
  assert.match(h1, /<p class="muted">제논은 주스탯이 셋/);
  assert.doesNotMatch(h1, /<table|<input|<button/);
  for (const bad of [null, 0, 4, undefined]) {
    const h = html(character(hyper({ preset_no: bad })));
    assert.match(h, /적용 중인 프리셋을 알 수 없어/, String(bad));
    assert.doesNotMatch(h, /<table|<input/);
  }
  assert.match(html(character(hyper({ preset_no: 3, presets: [PRESET1] }))), /적용 중인 프리셋 정보가 없어/); // 적용 중 프리셋 데이터 없음
  assert.match(html(character(hyper(), { stat: { ...STAT, 데미지: undefined } })), /상태창 &#39;데미지&#39;/);
  assert.match(html(character(null)), /적용 중인 프리셋을 알 수 없어/);
  assert.equal(hyperAnalysisHtml({ ...ctxOf(character(hyper())), rules: null }, null), "");
  assert.equal(hyperAnalysisHtml(null, null), "");
});

test("분석: 입력·추천표·효율표·시뮬레이션이 모두 나온다", () => {
  const c = character(hyper({ remain_points: [100, null, null] }));
  const h = html(c);
  assert.match(h, /data-hyper-opt="defense"[^>]*value="300"|value="300"[^>]*data-hyper-opt="defense"/);
  assert.match(h, /data-hyper-opt="reserveCrit" checked/);
  assert.match(h, /data-hyper-opt="keepOthers" checked/);
  assert.match(h, /① 추천 배분/);
  assert.match(h, /<th class="n">현재 Lv<\/th><th class="n">추천 Lv<\/th>/);
  const [rec] = tilesByLabel(h, "예상 데미지");
  assert.match(rec.value, /^[+-]\d+\.\d{2}%$/);
  assert.equal(rec.tone, rec.value.startsWith("-") ? "warn" : rec.value === "+0.00%" ? undefined : "hi");
  assert.equal(tilesByLabel(h, "예산")[0].value, (used1 + 100).toLocaleString("ko-KR"));
  assert.match(tilesByLabel(h, "사용 포인트")[0].value, /^[\d,]+$/);
  assert.match(h, /② 레벨 효율/);
  assert.match(h, /최고 효율/);
  assert.match(h, /③ 직접 조정해 보기/);
  const sim0 = [tilesByLabel(h, "사용 포인트").at(-1), tilesByLabel(h, "예산").at(-1), tilesByLabel(h, "현재 대비 데미지")[0]];
  assert.deepEqual(sim0.map((t) => t.value), [used1.toLocaleString("ko-KR"), (used1 + 100).toLocaleString("ko-KR"), "+0.00%"]);
  assert.match(h, /data-hyper-act="reset"/);
  assert.match(h, /data-hyper-act="apply"(?! disabled)/);
  assert.match(h, /소비 버프/);
  // 공마는 이미 15레벨 → 효율표에 다음 비용 -
  assert.match(h, /<tr><td>공격력\/마력<\/td><td class="n">15<\/td><td class="n">-<\/td><td class="n">-<\/td><td class="n">-<\/td><\/tr>/);
  // 크확은 식에 없어 증가율을 표시하지 않음
  assert.match(h, /<tr><td>크리티컬 확률<\/td><td class="n">0<\/td><td class="n">1<\/td><td class="n">-<\/td><td class="n">-<\/td><\/tr>/);
  // 주스탯이 INT 인 직업에 STR/DEX 는 없고 LUK 는 있다
  assert.doesNotMatch(h, /<td>STR<\/td>|<td>DEX<\/td>/);
  assert.match(h, /<td>LUK<\/td>/);
  // 추천이 현재와 다른 행은 강조
  assert.match(h, /<tr class="diff">.*<b class="good">/);
  // 데미지 무관 스탯(HP)은 현재=추천이라 강조되지 않음
  assert.match(h, /<tr><td>HP<\/td><td class="n">2<\/td><td class="n">2<\/td><\/tr>/);
});

test("분석: 남은 포인트 정보가 없으면 가장 많이 쓴 프리셋의 사용량을 예산으로 쓰고 문구로 알린다", () => {
  const h = html(character(hyper()));
  assert.match(h, new RegExp(`가장 많이 쓴 프리셋의 포인트\\(${used1}\\) 안에서 다시 나눈 결과`));
  assert.equal(tilesByLabel(h, "예산")[0].value, used1.toLocaleString("ko-KR"));
  // 사용량이 적은 프리셋 2(7)를 분석해도 예산은 프리셋 1의 603
  const h2 = html(character(hyper()), 2);
  assert.match(h2, new RegExp(`가장 많이 쓴 프리셋의 포인트\\(${used1}\\)`));
  assert.deepEqual([tilesByLabel(h2, "사용 포인트").at(-1).value, tilesByLabel(h2, "예산").at(-1).value], ["7", used1.toLocaleString("ko-KR")]);
  // 남은 포인트가 있으면 사용 + 남은
  const known = html(character(hyper({ remain_points: [3, 4, null] })), 2);
  assert.doesNotMatch(known, /남은 포인트 정보가 없어/);
  assert.deepEqual([tilesByLabel(known, "사용 포인트").at(-1).value, tilesByLabel(known, "예산").at(-1).value], ["7", "11"]);
});

test("적용 중이 아닌 프리셋 분석: 기준은 적용 중 프리셋에서 빼고, 현재 값은 분석 프리셋 레벨로 계산", () => {
  const preset2 = [row("INT", 3), row("방어율 무시", 5), row("데미지", 10)];
  const c = character(hyper({ presets: [PRESET1, preset2, []], remain_points: [0, 20, null] }));
  const a = analyze(ctxOf(c, 2), null);
  const base1 = baseWithoutHyper(STAT, parseLevels(PRESET1, R), { main: "INT", sub: "LUK", atk: "마력" }, R);
  const job = a.job;
  assert.deepEqual(a.base, base1);
  assert.deepEqual(a.levels, parseLevels(preset2, R));
  assert.equal(a.current, damageFactor(applyLevels(base1, parseLevels(preset2, R), job, R), { defense: 300 }));
  // 분석 프리셋 기준으로 뺐다면 나올 값과 다르다 (회귀 방지)
  const wrong = baseWithoutHyper(STAT, parseLevels(preset2, R), job, R);
  assert.notDeepEqual(a.base, wrong);
  // 적용 중 프리셋을 분석하면 기준이 같고 현재 값은 상태창 그대로
  const a1 = analyze(ctxOf(c, 1), null);
  assert.deepEqual(a1.base, base1);
  assert.equal(a1.current, damageFactor(applyLevels(base1, parseLevels(PRESET1, R), job, R), { defense: 300 }));
});

test("방어율을 못 뚫는 현재 배분: 효율표는 방어율 돌파 표시, 추천·시뮬레이션 문구가 바뀐다", () => {
  // 방무 72.89%, 방어율 380 → 방어율 항이 0
  const stat = { ...STAT, "방어율 무시": "72.89" };
  const c = character({ preset_no: 1, presets: [[row("INT", 5)], [], []], remain_points: [50, null, null] }, { stat });
  const h = html(c, 1, { defense: 380 });
  const [recBreak] = tilesByLabel(h, "예상 데미지");
  assert.deepEqual(recBreak, { tone: "hi", value: "방어율 돌파", note: "현재 배분으로는 방어율을 뚫지 못함 · 추천 배분은 돌파" });
  assert.equal(tilesByLabel(h, "예산")[0].value, "75");
  assert.doesNotMatch(h, /예상 데미지<\/span><b>[+-]/);
  assert.match(h, /<tr><td>방어율 무시 <span class="good">최고 효율<\/span><\/td><td class="n">0<\/td><td class="n">1<\/td><td class="n"><b>Lv\.1에서 돌파<\/b><\/td><td class="n">돌파까지 1포인트<\/td><\/tr>/);
  assert.equal((h.match(/최고 효율/g) ?? []).length, 1);
  assert.doesNotMatch(h, /\+0\.000%/);
  assert.deepEqual(tilesByLabel(h, "현재 대비 데미지"), [{ tone: "warn", value: "돌파 못 함", note: "현재 배분으로는 방어율을 뚫지 못함" }]);
  assert.deepEqual([tilesByLabel(h, "사용 포인트").at(-1).value, tilesByLabel(h, "예산").at(-1).value], ["25", "75"]);
  // 방무를 올린 시뮬레이션은 돌파 문구
  const a = analyze(ctxOf(c), { defense: 380 });
  assert.equal(a.current, 0);
  const sim = stepSim(a.levels, "방어율 무시", 1, a);
  assert.deepEqual(tilesByLabel(html(c, 1, { defense: 380 }, sim), "현재 대비 데미지"),
    [{ tone: "hi", value: "방어율 돌파", note: "현재 배분으로는 방어율을 뚫지 못함 · 이 조정은 돌파" }]);
  // 방어율이 낮으면 증가율
  assert.match(tilesByLabel(html(c, 1, { defense: 100 }), "예상 데미지")[0].value, /^[+-]/);
});

test("방무 여러 레벨이 필요하면 효율표에 돌파 레벨과 포인트, 최고 효율 표시", () => {
  // 방무 60%, 방어율 300 → 방무 Lv6(누적 40)에서 돌파
  const stat = { ...STAT, "방어율 무시": "60" };
  const c = character({ preset_no: 1, presets: [[row("INT", 5)], [], []], remain_points: [100, null, null] }, { stat });
  const h = html(c, 1, { defense: 300 });
  assert.match(h, /<tr><td>방어율 무시 <span class="good">최고 효율<\/span><\/td><td class="n">0<\/td><td class="n">1<\/td><td class="n"><b>Lv\.6에서 돌파<\/b><\/td><td class="n">돌파까지 40포인트<\/td><\/tr>/);
  assert.equal((h.match(/최고 효율/g) ?? []).length, 1);
  assert.doesNotMatch(h, /예산 부족/);
  // 남은 포인트(10)가 돌파 비용(40)보다 적으면 예산 부족 표시
  const poor = character({ preset_no: 1, presets: [[row("INT", 5)], [], []], remain_points: [10, null, null] }, { stat });
  assert.match(html(poor, 1, { defense: 300 }), /돌파까지 40포인트<br><span class="sub">예산 부족<\/span>/);
  assert.doesNotMatch(h, /한 스탯만 올려서는/);
  assert.match(h, /방어율을 뚫지 못함/);
});

test("한 스탯으로 돌파할 수 없으면 최고 효율 없이 안내 문구", () => {
  const stat = { ...STAT, "방어율 무시": "50" };
  const c = character({ preset_no: 1, presets: [[row("INT", 5)], [], []], remain_points: [100, null, null] }, { stat });
  const h = html(c, 1, { defense: 1000 });
  assert.match(h, /<p class="muted">한 스탯만 올려서는 방어율을 뚫지 못함<\/p>/);
  assert.doesNotMatch(h, /최고 효율|에서 돌파/);
  // 정상 상태에서는 안내 문구가 없다
  assert.doesNotMatch(html(character(hyper({ remain_points: [100, null, null] }))), /한 스탯만 올려서는/);
});

test("상태창과 하이퍼가 어긋나 곱 항이 0 이하면 방어율 문구 대신 불일치 이유", () => {
  // 하이퍼 공마 15레벨(45)인데 상태창 마력이 45 → 기준 마력 0
  const c = character(hyper(), { stat: { ...STAT, 마력: "45" } });
  const h = html(c);
  assert.match(h, /<p class="muted">상태창과 하이퍼스탯 값이 맞지 않아 계산할 수 없음 \(항목: 마력\)<\/p>/);
  assert.doesNotMatch(h, /방어율을 뚫지 못함|<table/);
});

test("토글 핸들러: 바깥 카드 토글은 무시하고 분석 fold 본문의 영역만 그린다", () => {
  const handlers = {};
  const root = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: () => {},
  };
  bindHyperStat(root, new Map([["c0", character(hyper())]]), R);
  const dataset = { hyperChar: "c0", p: "1" };
  const box = { dataset, innerHTML: "" };
  // 바깥 카드(details) 안에 분석 fold 가 중첩된 마크업을 흉내 낸다. 직계 본문 선택자만 box 를 찾는다.
  const outer = { open: true, matches: () => true, querySelector: (sel) => (sel === ".hyper-analysis" ? box : null) };
  handlers.toggle({ target: outer });
  assert.equal(box.innerHTML, "", "바깥 카드 토글로 분석을 계산하면 안 됨");
  const inner = { open: true, matches: () => true, querySelector: (sel) => (sel === ":scope > .fold-b > .hyper-analysis" ? box : null) };
  handlers.toggle({ target: inner });
  assert.match(box.innerHTML, /① 추천 배분/);
  box.innerHTML = "";
  handlers.toggle({ target: { ...inner, open: false } });
  assert.equal(box.innerHTML, "", "닫힐 때는 그리지 않음");
});

test("주의 문구에 하루 1회 수집 안내가 있다", () => {
  assert.match(html(character(hyper())), /하루 1회 수집되어, 그날 하이퍼 프리셋을 바꿨다면 기준이 어긋날 수 있습니다/);
});

test("분석: 데미지 무관 스탯 유지를 끄면 추천에서 HP 가 사라진다", () => {
  const c = character(hyper({ remain_points: [100, null, null] }));
  assert.match(html(c, 1, { keepOthers: true }), /<td>HP<\/td>/);
  const off = html(c, 1, { keepOthers: false });
  assert.match(off, /<tr class="diff"><td>HP<\/td><td class="n">2<\/td><td class="n"><b class="good">0<\/b>/);
  assert.doesNotMatch(off, /data-hyper-opt="keepOthers" checked/);
});

test("분석: 방어율 입력값이 폼에 반영되고 범위 밖이면 기본값", () => {
  const c = character(hyper());
  assert.match(html(c, 1, { defense: 150 }), /value="150"/);
  assert.match(html(c, 1, { defense: 99999 }), /value="300"/);
  assert.match(html(c, 1, { defense: "abc" }), /value="300"/);
});

test("시뮬레이션: 예산 초과·최대 레벨이면 +, 0레벨이면 − 가 disabled", () => {
  // 예산 = 사용 + 1: 다음 비용 1짜리만 올릴 수 있다
  const h = html(character(hyper({ remain_points: [1, null, null] })));
  assert.ok(/ disabled/.test(buttonTag(h, "공격력/마력", 1)), "공마 15레벨");
  assert.ok(/ disabled/.test(buttonTag(h, "데미지", 1)), "데미지 다음 비용 10 > 남은 1");
  assert.ok(!/ disabled/.test(buttonTag(h, "방어율 무시", 1)), "방무 0→1 은 비용 1");
  assert.ok(/ disabled/.test(buttonTag(h, "방어율 무시", -1)), "0레벨 −");
  assert.ok(!/ disabled/.test(buttonTag(h, "공격력/마력", -1)));
  assert.ok(!/ disabled/.test(buttonTag(h, "데미지", -1)));
  // 남은 포인트가 없으면 전부 + 불가
  const none = html(character(hyper()));
  for (const m of none.matchAll(/<button[^>]*data-delta="1"[^>]*>/g)) assert.match(m[0], / disabled/);
  // 시뮬레이션 레벨을 넘기면 그 레벨이 표시되고 요약이 바뀐다
  const sim = html(character(hyper({ remain_points: [5, null, null] })), 1, null, { INT: 5, 데미지: 5 });
  assert.match(sim, /<td>공격력\/마력<\/td><td class="n nw">.*Lv\.0 /);
});

test("시뮬레이션 요약: 올린 만큼 데미지 증가율이 +로 나온다", () => {
  const c = character(hyper({ remain_points: [10, null, null] }));
  const a = analyze(ctxOf(c), null);
  const sim = stepSim(a.levels, "방어율 무시", 1, a);
  const h = html(c, 1, null, sim);
  assert.deepEqual([tilesByLabel(h, "사용 포인트").at(-1).value, tilesByLabel(h, "예산").at(-1).value],
    [(used1 + 1).toLocaleString("ko-KR"), (used1 + 10).toLocaleString("ko-KR")]);
  const [simGain] = tilesByLabel(h, "현재 대비 데미지");
  assert.match(simGain.value, /^\+[0-9.]+%$/);
  assert.notEqual(simGain.value, "+0.00%");
  assert.equal(simGain.tone, "hi");
});

test("stepSim: 경계", () => {
  const c = character(hyper({ remain_points: [20, null, null] }));
  const a = analyze(ctxOf(c), null);
  const lv = a.levels;
  // + : 한 칸 오르고 원본은 그대로
  const up = stepSim(lv, "방어율 무시", 1, a);
  assert.deepEqual(up, { ...lv, "방어율 무시": 1 });
  assert.equal(lv["방어율 무시"], undefined);
  // 최대 레벨 +
  assert.equal(stepSim(lv, "공격력/마력", 1, a), lv);
  // 0레벨 −
  assert.equal(stepSim(lv, "방어율 무시", -1, a), lv);
  // − : 1→0 이면 키가 사라진다
  assert.equal("방어율 무시" in stepSim(up, "방어율 무시", -1, a), false);
  assert.equal(stepSim(lv, "데미지", -1, a)["데미지"], 4);
  // 예산: 20 남음 → 데미지 5→6 (비용 15) 가능, 그 다음 6→7 (20) 은 남은 5 라 불가
  const six = stepSim(lv, "데미지", 1, a);
  assert.equal(six["데미지"], 6);
  assert.equal(stepSim(six, "데미지", 1, a), six);
  // 데미지 무관 스탯·모르는 스탯·delta 0 은 그대로
  assert.equal(stepSim(lv, "HP", 1, a), lv);
  assert.equal(stepSim(lv, "없는스탯", 1, a), lv);
  assert.equal(stepSim(lv, "데미지", 0, a), lv);
  assert.equal(stepSim(lv, "데미지", 1, null), lv);
  assert.equal(stepSim(lv, "데미지", 1, { rules: R, budget: NaN }), lv);
  assert.deepEqual(stepSim(null, "방어율 무시", 1, { rules: R, budget: 5 }), { "방어율 무시": 1 });
});

test("추천이 불가능하면 이유를 보여 주고 추천 적용은 비활성", () => {
  // 크확 100% 확보에 필요한 포인트(15레벨 550)가 예산을 넘는 경우
  const c = character({ preset_no: 1, presets: [[row("INT", 1)], [], []] }, { stat: { ...STAT, "크리티컬 확률": "50" } });
  const h = html(c);
  assert.match(h, /크리티컬 확률 15레벨\(550포인트\)을 확보하면 예산 1포인트를 넘음/);
  assert.match(h, /data-hyper-act="apply" disabled/);
  assert.doesNotMatch(h, /예상 데미지/);
  // 끄면 추천이 나온다
  assert.match(html(c, 1, { reserveCrit: false }), /예상 데미지/);
});

test("HTML 이스케이프: stat_type·직업·상태창 문자열의 태그가 그대로 나오지 않는다", () => {
  const evil = "<script>alert(1)</script>";
  const c = character({ preset_no: 1, presets: [[row("INT", 2), row(evil, 3), row('"><img src=x>', 4)], [], []], remain_points: [5, null, null] },
    { basic: { character_name: "테스트", world_name: "스카니아", character_class: "아크메이지(불,독)" } });
  const out = html(c) + render(c, R);
  assert.doesNotMatch(out, /<script>|<img src=x>/);
  assert.match(out, /&lt;script&gt;/);
  // reason 문구와 data 속성
  const group = '"><b>x</b>';
  const pane = characterPane(c, null, new Map(), 0, group, null, R);
  assert.doesNotMatch(pane, /<b>x<\/b>/);
  assert.match(pane, /data-hyper-char="&quot;&gt;&lt;b&gt;x&lt;\/b&gt;"/);
  const noAp = hyperAnalysisHtml(analysisCtx(character(hyper(), { stat: { "AP 배분 INT": "<i>" } }), 1, R), null);
  assert.doesNotMatch(noAp, /<i>/);
});

test("bindHyperStat: 다시 불러도 리스너가 중복되지 않는다", () => {
  const listeners = [];
  const root = {
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
    removeEventListener: (type, fn, capture) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const chars = new Map([["c0", character(hyper())]]);
  bindHyperStat(root, chars, R);
  assert.deepEqual(listeners.map((l) => l.type).sort(), ["change", "click", "toggle"]);
  bindHyperStat(root, chars, R);
  bindHyperStat(root, chars, R);
  assert.equal(listeners.length, 3);
  // rules·root 가 없으면 아무것도 걸지 않는다
  bindHyperStat(null, chars, R);
  bindHyperStat({ addEventListener: () => assert.fail("호출되면 안 됨") }, chars, null);
});

test("분석: 부스탯이 둘인 직업은 현재 배분이 최적이면 DEX·STR 을 맞바꾸라고 추천하지 않는다", () => {
  const stat = {
    LUK: "30,000", DEX: "3,000", STR: "1,000", 공격력: "5,000", 데미지: "100", "보스 몬스터 데미지": "250", "크리티컬 데미지": "65",
    "방어율 무시": "92", "크리티컬 확률": "100", "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "4", "AP 배분 LUK": "999",
  };
  const run = (levels) => {
    const preset = Object.entries(levels).map(([type, lv]) => row(type, lv));
    const used = parseLevels(preset, R);
    const remain = 3310 - Object.values(used).reduce((sum, lv) => sum + R.cost.slice(0, lv).reduce((a, b) => a + b, 0), 0);
    const c = character({ preset_no: 1, presets: [preset, [], []], remain_points: [remain, null, null] },
      { stat, basic: { character_name: "테스트", character_level: 287, character_class: "듀얼블레이더" } });
    return analyze(ctxOf(c), null);
  };
  // 첫 추천을 적용한 배분과, 거기서 DEX·STR 만 맞바꾼 배분을 각각 다시 분석하면 그 배분 그대로 추천한다
  const best = run({ LUK: 15, DEX: 8, STR: 9 }).rec.levels;
  assert.notEqual(best.DEX, best.STR);
  const swapped = { ...best, DEX: best.STR, STR: best.DEX };
  for (const levels of [best, swapped]) assert.deepEqual(run(levels).rec.levels, levels);
});

test("직접 조정 표에 화면에 숨긴 표 이름이 있다", () => {
  const h = html(character(hyper()));
  assert.match(h, /③ 직접 조정해 보기<\/h4><table><caption class="sr">하이퍼스탯 직접 조정 표\. 열: [^<]+<\/caption><tbody>/);
});
