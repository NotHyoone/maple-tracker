import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rng32 } from "../web/js/calc/starforce.js";
import {
  LOG_MAX, DEFAULT_INPUT, newState, coreLevel, inputError, normalizeInput, mainChance, odds, fragmentCost,
  hexaStep, hexaReset, resetError, isHopeless, runUntil, expected, fullRun,
} from "../web/js/calc/simhexastat.js";
import { CARDS, renderSimTab } from "../web/js/sim.js";
import { statusItems, totalItems, compareItems, logLine, AUTO_CAP, CHUNK } from "../web/js/simhexastat.js";
import { fakeDocument, innerHtml } from "./fakedom.mjs";

const R = JSON.parse(readFileSync(new URL("../web/rules/hexa_stat.json", import.meta.url)));
const base = { core: 1, target: 8, sunday: false };
const constant = (x) => () => x;
const at = (main, add1 = 0, add2 = 0) => ({ ...newState(), main, add1, add2 });
const near = (got, want, tol, label = "") => assert.ok(Math.abs(got - want) <= tol, `${label} ${got} vs ${want} (±${tol})`);

/** 화면의 자동 전략을 1회씩 step 으로 재현 */
function byStep(start, input, random) {
  let s = start, steps = 0, resets = 0;
  while (s.main < input.target) {
    if (isHopeless(R, s, input.target)) { s = hexaReset(R, s, input).state; resets++; continue; }
    s = hexaStep(R, s, input, random).state;
    steps++;
  }
  return { state: s, steps, resets };
}

// ---------- 순수 계산 ----------

test("hexa_stat.json: 확률·조각·초기화·개방 비용 표", () => {
  assert.deepEqual(R.main_chance, [0.35, 0.35, 0.35, 0.2, 0.2, 0.2, 0.2, 0.15, 0.1, 0.05, 0]);
  assert.deepEqual(R.fragment_cost, [10, 10, 10, 20, 20, 20, 20, 30, 40, 50, 50]);
  assert.deepEqual(Object.values(R.cores).map((c) => c.reset_meso), [1e7, 2e7, 3.5e7, 5.5e7]);
  assert.deepEqual(Object.values(R.cores).map((c) => [c.open_sol_erda, c.open_fragment, c.open_level]),
    [[5, 10, 260], [10, 200, 265], [15, 350, 270], [20, 550, 275]]);
  assert.deepEqual(R.sunday, { min_main_level: 5, multiplier: 1.2 });
});

test("같은 시드는 같은 결과, 다른 시드는 다른 결과", () => {
  const run = (seed) => runUntil(R, newState(), base, rng32(seed)).state;
  assert.deepEqual(run(7), run(7));
  assert.notDeepEqual(run(7), run(8));
});

test("1회씩 step(+초기화)을 반복한 결과와 runUntil 이 같고 원래 state 는 바뀌지 않는다", () => {
  const start = newState(), snapshot = JSON.stringify(start);
  for (const seed of [1, 2, 99]) {
    const manual = byStep(start, base, rng32(seed));
    const r = runUntil(R, start, base, rng32(seed));
    assert.deepEqual(r.state, manual.state);
    assert.equal(r.steps, manual.steps);
    assert.equal(r.state.resets, manual.resets);
    assert.equal(r.state.attempts, r.steps);
    assert.equal(r.reached, true);
  }
  assert.equal(JSON.stringify(start), snapshot);
  const before = at(4, 4, 4), kept = JSON.stringify(before);
  hexaStep(R, before, base, constant(0));
  hexaReset(R, before, base);
  assert.equal(JSON.stringify(before), kept);
});

test("청크로 나눠 이어 실행해도 한 번에 돌린 것과 같다", () => {
  const whole = runUntil(R, newState(), base, rng32(5));
  const rnd = rng32(5);
  let s = newState(), total = 0, calls = 0;
  for (;;) {
    const r = runUntil(R, s, base, rnd, { maxSteps: 7 });
    s = r.state; total += r.steps; calls++;
    if (r.reached) break;
    assert.equal(r.capped, true);
    assert.equal(r.steps, 7);
    assert.equal(isHopeless(R, s, base.target), false);
  }
  assert.deepEqual(s, whole.state);
  assert.equal(total, whole.steps);
  assert.ok(calls > 1);
});

test("난수 경계: 메인 / 에디셔널 1 / 에디셔널 2", () => {
  const line = (state, x, input = base) => hexaStep(R, state, input, constant(x)).event.line;
  assert.equal(line(newState(), 0), "main");
  assert.equal(line(newState(), 0.35 - 1e-9), "main");
  assert.equal(line(newState(), 0.35), "add1");
  assert.equal(line(newState(), 0.675 - 1e-9), "add1");
  assert.equal(line(newState(), 0.675 + 1e-9), "add2");
  assert.equal(line(newState(), 0.9999999), "add2");
  // 메인 10 은 오르지 않고 에디셔널이 반씩
  assert.equal(line(at(10), 0), "add1");
  assert.equal(line(at(10), 0.5), "add2");
});

test("에디셔널 10 상한: 남은 확률은 다른 줄이 모두 갖고 10을 넘지 않는다", () => {
  assert.deepEqual(odds(R, at(0, 10, 0), base), { main: 0.35, add1: 0, add2: 0.65 });
  assert.deepEqual(odds(R, at(0, 0, 10), base), { main: 0.35, add1: 0.65, add2: 0 });
  assert.deepEqual(odds(R, at(0, 10, 10), base), { main: 1, add1: 0, add2: 0 });
  for (const x of [0.35, 0.5, 0.9999999]) {
    assert.equal(hexaStep(R, at(0, 10, 0), base, constant(x)).event.line, "add2");
    assert.equal(hexaStep(R, at(0, 0, 10), base, constant(x)).event.line, "add1");
  }
  const rnd = rng32(4);
  for (let i = 0; i < 500; i++) {
    let s = newState();
    for (;;) {
      const r = hexaStep(R, s, base, rnd);
      if (!r.event) break;
      s = r.state;
      assert.ok(s.main <= 10 && s.add1 <= 10 && s.add2 <= 10);
    }
    assert.equal(coreLevel(s), 20);
  }
});

test("썬데이 메이플은 강화 전 메인 레벨 5 이상에서만 메인 확률 ×1.2", () => {
  for (let m = 0; m <= 10; m++) {
    near(mainChance(R, m, true), R.main_chance[m] * (m >= 5 ? 1.2 : 1), 1e-12, `메인 ${m}`);
    assert.equal(mainChance(R, m, false), R.main_chance[m]);
  }
  const sunday = { ...base, sunday: true };
  near(odds(R, at(4), sunday).main, 0.2, 1e-12);
  near(odds(R, at(5), sunday).main, 0.24, 1e-12);
  near(odds(R, at(5), sunday).add1, 0.38, 1e-12);
  assert.equal(hexaStep(R, at(5), sunday, constant(0.23)).event.line, "main");
  assert.equal(hexaStep(R, at(5), base, constant(0.23)).event.line, "add1");
});

test("모든 상태에서 확률 합은 1이고 음수가 없다", () => {
  for (const sunday of [false, true]) {
    for (let m = 0; m <= 10; m++) for (let a = 0; a <= 10; a++) for (let b = 0; b <= 10; b++) {
      if (m + a + b >= 20) continue;
      const o = odds(R, at(m, a, b), { ...base, sunday });
      near(o.main + o.add1 + o.add2, 1, 1e-12, `${m}/${a}/${b}`);
      assert.ok(o.main >= 0 && o.add1 >= 0 && o.add2 >= 0);
      if (a === 10) assert.equal(o.add1, 0);
      if (b === 10) assert.equal(o.add2, 0);
    }
  }
});

test("조각 비용은 강화 전 메인 레벨 기준이고 어느 줄이 올라도 같다", () => {
  for (let m = 0; m <= 10; m++) {
    assert.equal(fragmentCost(R, at(m)), R.fragment_cost[m]);
    const r = hexaStep(R, at(m), base, constant(0.9999999));
    assert.equal(r.event.cost, R.fragment_cost[m]);
    assert.equal(r.state.fragments, R.fragment_cost[m]);
    assert.equal(r.state.attempts, 1);
  }
});

test("코어 레벨 20 에서는 강화하지 않고 난수도 쓰지 않는다", () => {
  const full = at(3, 10, 7);
  const r = hexaStep(R, full, base, () => assert.fail("난수를 쓰면 안 됨"));
  assert.equal(r.event, null);
  assert.equal(r.state, full);
});

test("초기화: 코어 레벨 10 미만은 거부, 비용은 코어 I~IV, 쓴 조각은 그대로", () => {
  const low = { ...at(3, 3, 3), fragments: 120 };
  const no = hexaReset(R, low, base);
  assert.equal(no.event, null);
  assert.equal(no.state, low);
  assert.match(no.error, /10 이상.*현재 9/);
  assert.equal(resetError(R, at(4, 3, 3)), null);
  for (const [core, meso] of [[1, 1e7], [2, 2e7], [3, 3.5e7], [4, 5.5e7]]) {
    const r = hexaReset(R, { ...at(4, 3, 3), fragments: 120, attempts: 10 }, { ...base, core });
    assert.equal(r.error, null);
    assert.deepEqual(r.event, { type: "reset", level: 10, meso });
    assert.deepEqual([r.state.main, r.state.add1, r.state.add2], [0, 0, 0]);
    assert.equal(r.state.meso, meso);
    assert.equal(r.state.resets, 1);
    assert.equal(r.state.fragments, 120);
    assert.equal(r.state.attempts, 10);
  }
  for (const core of [0, 5, "1", undefined]) assert.throws(() => hexaReset(R, at(5, 5), { core }), RangeError);
});

test("못 닿게 되는 시점의 코어 레벨은 항상 10 이상이고 자동은 그 즉시 초기화한다", () => {
  for (let target = 1; target <= 10; target++) {
    for (let m = 0; m <= 10; m++) for (let a = 0; a <= 10; a++) for (let b = 0; b <= 10; b++) {
      if (m + a + b <= 20 && isHopeless(R, at(m, a, b), target)) assert.ok(m + a + b >= 10, `${target}: ${m}/${a}/${b}`);
    }
  }
  assert.equal(isHopeless(R, at(0, 6, 6), 8), false); // 남은 8회를 모두 메인에 쓰면 닿음
  assert.equal(isHopeless(R, at(0, 7, 6), 8), true);
  assert.equal(isHopeless(R, at(8, 10, 2), 8), false); // 이미 도달
  // 13번째 강화로 못 닿게 되면 상한이 그 자리여도 바로 초기화한다
  const r = runUntil(R, newState(), base, constant(0.9999999), { maxSteps: 13 });
  assert.equal(r.state.resets, 1);
  assert.equal(coreLevel(r.state), 0);
  assert.equal(r.state.fragments, 130);
});

test("목표에서 멈추고, maxSteps 상한이면 capped, 0이면 강화하지 않는다", () => {
  const r = runUntil(R, newState(), base, constant(0));
  assert.equal(r.reached, true);
  assert.equal(r.steps, 8);
  assert.equal(r.state.main, 8);
  assert.equal(r.state.fragments, 140);
  const noop = runUntil(R, r.state, base, constant(0));
  assert.equal(noop.steps, 0); assert.equal(noop.reached, true);
  const capped = runUntil(R, newState(), base, constant(0.9999999), { maxSteps: 100 });
  assert.equal(capped.capped, true);
  assert.equal(capped.steps, 100);
  assert.equal(capped.state.resets, 7); // 13회마다 초기화
  assert.equal(capped.state.meso, 7e7);
  const none = runUntil(R, newState(), base, constant(0), { maxSteps: 0 });
  assert.equal(none.steps, 0); assert.equal(none.capped, true);
  assert.equal(capped.state.log.length, LOG_MAX);
});

test("입력 검사: 문제마다 이유 문자열, 정상이면 null", () => {
  assert.equal(inputError(R, base), null);
  assert.equal(inputError(R, { core: 4, target: 1 }), null);
  assert.equal(inputError(R, { core: 4, target: 10 }), null);
  for (const core of [0, 5, 1.5, "1", NaN, undefined]) assert.match(inputError(R, { ...base, core }), /스탯 코어/);
  for (const target of [0, 11, 7.5, "8", NaN, undefined]) assert.match(inputError(R, { ...base, target }), /목표 메인 레벨/);
  assert.match(inputError(R, null), /스탯 코어/);
  assert.throws(() => runUntil(R, newState(), { ...base, target: 11 }, constant(0)), RangeError);
  assert.throws(() => expected(R, { ...base, core: 9 }), /스탯 코어/);
});

test("저장값 정리: 틀린 값은 기본값, 썬데이 저장값은 무시", () => {
  assert.deepEqual(DEFAULT_INPUT, { core: 1, target: 8, sunday: false });
  assert.deepEqual(normalizeInput(undefined, R), DEFAULT_INPUT);
  assert.deepEqual(normalizeInput("x", R), DEFAULT_INPUT);
  assert.deepEqual(normalizeInput({ core: "2", target: 99, sunday: true }, R), DEFAULT_INPUT);
  assert.deepEqual(normalizeInput({ core: 3, target: 10, sunday: true }, R), { core: 3, target: 10, sunday: false });
  assert.deepEqual(normalizeInput({ core: 9, target: 0 }, R), DEFAULT_INPUT);
});

// ---------- 기대값 ----------

test("초기화 없이 20회: 평균 조각·메인 레벨이 공개값과 맞는다", () => {
  const plain = fullRun(R);
  near(plain.fragments, 323.111, 0.01);
  near(plain.meanMain, 5.2374, 0.0001);
  near(plain.mainDist.reduce((a, b) => a + b, 0), 1, 1e-12);
  const sunday = fullRun(R, true);
  near(sunday.fragments, 325.9, 0.1);
  near(sunday.meanMain, 5.363, 0.002);
});

test("목표 1~10 의 한 번 도전 성공 확률은 20회 분포의 P(메인 ≥ 목표)와 같다", () => {
  for (const sunday of [false, true]) {
    const { mainDist } = fullRun(R, sunday);
    for (let target = 1; target <= 10; target++) {
      const e = expected(R, { core: 2, target, sunday });
      near(e.success, mainDist.slice(target).reduce((a, b) => a + b, 0), 1e-12, `목표 ${target}`);
      near(e.fragments, e.attemptFragments / e.success, 1e-9);
      near(e.resets, 1 / e.success - 1, 1e-9);
      near(e.meso, e.resets * 2e7, 1e-3);
    }
  }
  // 목표 1: 20회 모두 메인이 안 오를 때만 실패
  near(expected(R, { ...base, target: 1 }).success, 1 - 0.65 ** 20, 1e-12);
});

test("시뮬 평균이 정확한 기대값과 맞는다 (조각·초기화 횟수·초기화 메소)", () => {
  for (const { input, seed } of [
    { input: { core: 1, target: 6, sunday: false }, seed: 2024 },
    { input: { core: 3, target: 7, sunday: true }, seed: 2025 },
  ]) {
    const e = expected(R, input), rnd = rng32(seed), runs = 20000;
    let fragments = 0, resets = 0, meso = 0;
    for (let i = 0; i < runs; i++) {
      const s = runUntil(R, newState(), input, rnd).state;
      fragments += s.fragments; resets += s.resets; meso += s.meso;
    }
    near(fragments / runs / e.fragments, 1, 0.02, `목표 ${input.target} 조각`);
    near(resets / runs / e.resets, 1, 0.03, `목표 ${input.target} 초기화`);
    near(meso / runs / e.meso, 1, 0.03, `목표 ${input.target} 메소`);
  }
});

// ---------- 표시 조각 ----------

test("상태·누적·비교 타일과 기록 문구", () => {
  const s = statusItems(R, base, at(3, 2, 1));
  assert.deepEqual(s.map((t) => t.label), ["메인 스탯", "에디셔널 1", "에디셔널 2", "코어 레벨", "다음 메인 확률", "다음 에디셔널 확률", "다음 강화 조각"]);
  assert.equal(s[0].value, "Lv.3");
  assert.equal(s[3].value, "6/20");
  assert.equal(s[4].value, "20.00%");
  assert.equal(s[5].value, "40.00% / 40.00%");
  assert.equal(s[6].value, "20개");
  const full = statusItems(R, base, at(8, 10, 2));
  assert.equal(full[0].tone, "hi");
  assert.equal(full.at(-1).value, "불가");

  const state = { ...at(8), attempts: 30, fragments: 800, resets: 2, meso: 2e7 };
  assert.deepEqual(totalItems(state).map((t) => t.value), ["30회", "800개", "2회", "2,000만 메소"]);
  const baseline = { success: 0.25, fragments: 400, resets: 4, meso: 4e7 };
  const c = compareItems(baseline, state);
  assert.equal(c[0].value, "25.000%");
  assert.equal(c[2].label, "이번 누적 조각");
  assert.equal(c[2].note, "평균의 2.00배");
  assert.equal(c[2].tone, ""); // 아직 도달 전
  assert.equal(c[3].note, "이번 2회는 평균의 0.50배");
  // 첫 도달 뒤에는 그때 값으로 비교한다
  const after = compareItems(baseline, { ...state, fragments: 5000, resets: 40 }, { fragments: 800, resets: 2 });
  assert.equal(after[2].label, "첫 도달까지 조각");
  assert.equal(after[2].value, "800개");
  assert.equal(after[2].note, "평균의 2.00배"); assert.equal(after[2].tone, "warn");
  assert.equal(after[3].note, "첫 도달까지 2회는 평균의 0.50배");
  assert.equal(compareItems(baseline, state, { fragments: 200, resets: 0 })[2].tone, "hi");
  assert.equal(compareItems(baseline, newState())[2].note, "아직 강화 전");
  assert.deepEqual(compareItems(null, state), []);
  // 1 미만의 성공 확률은 100% 로 보이지 않고, 평균 초기화가 1회 미만이면 배수를 숨긴다
  const easy = { success: 0.9999999, fragments: 30, resets: 0.5, meso: 5e6 };
  assert.equal(compareItems(easy, state)[0].value, "99.999%");
  assert.equal(compareItems(easy, state)[3].note, "");
  assert.equal(compareItems({ ...easy, success: 1 }, state)[0].value, "100%");

  assert.equal(logLine({ type: "up", line: "add2", from: 2, to: 3, cost: 20 }), "에디셔널 2 2→3 · 조각 20개");
  assert.equal(logLine({ type: "reset", level: 13, meso: 1e7 }), "코어 초기화 (코어 레벨 13) · 1,000만 메소");
});

// ---------- 화면 (가짜 DOM) ----------

const STORE_KEY = "maple-tracker:sim:hexastat";

function setup({ stored, random, chunk, autoCap, rules = R } = {}) {
  const doc = fakeDocument();
  const values = new Map(stored ? [[STORE_KEY, JSON.stringify(stored)]] : []);
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const out = Object.fromEntries(["msg", "status", "total", "compare", "log"].map((n) => [n, doc.createElement(n === "log" ? "ol" : "div")]));
  const inputs = { core: { value: String(stored?.core ?? 1) }, target: { value: String(stored?.target ?? 8) }, sunday: { value: "", checked: false } };
  const stop = { hidden: true };
  const listeners = { click: [], change: [] };
  const lookup = new Map();
  for (const [n, el] of Object.entries(out)) lookup.set(`[data-sim-out="hs:${n}"]`, el);
  for (const [n, el] of Object.entries(inputs)) lookup.set(`[data-sim-in="hs:${n}"]`, el);
  lookup.set('[data-sim-act="hs:stop"]', stop);
  const root = {
    ownerDocument: doc, innerHTML: "",
    querySelector: (sel) => lookup.get(sel) ?? null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => listeners[t].push(fn),
    removeEventListener: (t, fn) => { listeners[t] = listeners[t].filter((f) => f !== fn); },
  };
  const queue = [];
  const ctx = { rules: { hexaStat: rules }, events: [], storage, random: random ?? rng32(11), schedule: (fn) => queue.push(fn), chunk, autoCap };
  // 다른 카드는 규칙 없이 그릴 수 없으므로 헥사 스탯 카드만 따로 묶어 본다
  const card = CARDS.find((c) => c.id === "hs");
  let ctl;
  const render = () => { ctl?.dispose(); root.innerHTML = card.body(ctx); ctl = card.bind(root, ctx); };
  const click = (act) => ctl.act(act);
  const change = () => ctl.change();
  const flush = (limit = 5000) => { let n = 0; while (queue.length && n++ < limit) queue.shift()(); return n; };
  return { root, ctx, out, inputs, stop, listeners, queue, values, render, click, change, flush, html: (n) => innerHtml(out[n]) };
}

test("카드 목록에 헥사 스탯이 있고 HTML 에 버튼·입력·안내가 그려진다", () => {
  assert.equal(CARDS.at(-1).id, "hs");
  assert.equal(CARDS.at(-1).title, "헥사 스탯");
  const s = setup();
  s.render();
  const h = s.root.innerHTML;
  for (const act of ["step", "reinit", "auto", "stop", "reset"]) assert.match(h, new RegExp(`data-sim-act="hs:${act}"`));
  for (const name of ["core", "target", "sunday"]) assert.match(h, new RegExp(`data-sim-in="hs:${name}"`));
  assert.match(h, /1회 강화/); assert.match(h, /코어 초기화 \(메소 사용\)/); assert.match(h, /목표까지 자동/); assert.match(h, /처음부터/);
  assert.match(h, /<option value="1" selected>스탯 코어 I<\/option>/);
  assert.match(h, /data-sim-in="hs:target" value="8"/);
  assert.doesNotMatch(h, /data-sim-in="hs:sunday" checked/);
  assert.match(h, /공식 값이 아닌 커뮤니티 수치입니다/);
  assert.match(h, /30개로 적은 자료/);
  assert.match(h, /개방 비용은 누적에 넣지 않습니다: I 솔 에르다 5·조각 10 \(Lv\.260\)/);
  assert.match(h, /목표에 못 닿게 된 순간 초기화/);
});

test("저장값 복원: 코어·목표는 되살리고 틀린 값·썬데이는 버리며 이스케이프된다", () => {
  const ok = setup({ stored: { core: 3, target: 10, sunday: true } });
  ok.render();
  assert.match(ok.root.innerHTML, /<option value="3" selected>/);
  assert.match(ok.root.innerHTML, /data-sim-in="hs:target" value="10"/);
  assert.doesNotMatch(ok.root.innerHTML, /data-sim-in="hs:sunday" checked/);
  const bad = setup({ stored: { core: '"><img src=x onerror=1>', target: "<script>" } });
  bad.render();
  assert.doesNotMatch(bad.root.innerHTML, /<img|<script/);
  assert.match(bad.root.innerHTML, /<option value="1" selected>/);
  assert.match(bad.root.innerHTML, /data-sim-in="hs:target" value="8"/);
});

test("규칙 파일이 없으면 안내 한 줄만 그리고 동작해도 오류가 없다, 탭의 다른 카드와 함께 그려진다", () => {
  const s = setup({ rules: null });
  s.render();
  assert.match(s.root.innerHTML, /수치표를 불러오지 못해/);
  s.click("step"); s.click("auto"); s.change();
  assert.equal(s.queue.length, 0);
  // 탭 전체 렌더에서 이 카드가 자기 패널로 붙는다
  const tab = setup();
  const sf = JSON.parse(readFileSync(new URL("../web/rules/starforce.json", import.meta.url)));
  renderSimTab(tab.root, { ...tab.ctx, rules: { starforce: sf, hexaStat: R } });
  assert.match(tab.root.innerHTML, /<div class="toolpane" id="tool-hs"><div class="card"><h2>헥사 스탯<\/h2>/);
  const target = { closest: (sel) => (sel === "[data-sim-act]" ? { dataset: { simAct: "hs:step" } } : null) };
  tab.listeners.click.forEach((fn) => fn({ target }));
  assert.match(tab.html("total"), /<span>강화 횟수<\/span><b>1회<\/b>/);
});

test("처음 그린 화면: 0 레벨·확률·조각·기대값이 나오고 기록은 비어 있다", () => {
  const s = setup();
  s.render();
  assert.match(s.html("status"), /<span>메인 스탯<\/span><b>Lv\.0<\/b><i>목표 Lv\.8<\/i>/);
  assert.match(s.html("status"), /<span>코어 레벨<\/span><b>0\/20<\/b>/);
  assert.match(s.html("status"), /<span>다음 메인 확률<\/span><b>35\.00%<\/b>/);
  assert.match(s.html("status"), /<span>다음 강화 조각<\/span><b>10개<\/b>/);
  assert.match(s.html("total"), /<span>강화 횟수<\/span><b>0회<\/b>/);
  assert.match(s.html("compare"), /<span>한 번 도전 성공 확률<\/span><b>7\.238%<\/b>/);
  assert.match(s.html("compare"), /<span>평균 조각<\/span><b>3,747개<\/b>/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.stop.hidden, true);
});

test("[1회 강화]·[코어 초기화]·[처음부터]", () => {
  const s = setup({ random: constant(0.9999999) });
  s.render();
  s.click("step");
  assert.match(s.html("total"), /<span>강화 횟수<\/span><b>1회<\/b>/);
  assert.equal(s.out.log.children[0].textContent, "에디셔널 2 0→1 · 조각 10개");
  s.click("reinit");
  assert.match(s.out.msg.textContent, /코어 레벨 10 이상.*현재 1/);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.html("total"), /<span>초기화 횟수<\/span><b>0회<\/b>/);
  for (let i = 0; i < 9; i++) s.click("step");
  s.click("reinit");
  assert.match(s.out.msg.textContent, /코어를 초기화했습니다 \(1,000만 메소\)/);
  assert.equal(s.out.msg.className, "muted");
  assert.match(s.html("total"), /<span>초기화 횟수<\/span><b>1회<\/b>/);
  assert.match(s.html("total"), /<span>사용 조각<\/span><b>100개<\/b>/);
  assert.match(s.html("status"), /<span>코어 레벨<\/span><b>0\/20<\/b>/);
  assert.match(s.out.log.children[0].textContent, /^코어 초기화/);
  s.click("reset");
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.match(s.html("total"), /<span>초기화 메소<\/span><b>0 메소<\/b>/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.out.msg.textContent, "처음부터 다시 시작합니다.");
});

test("코어 레벨 20 이면 더 강화할 수 없다고 안내한다, 목표에 닿으면 알리고 계속 강화할 수 있다", () => {
  const s = setup({ random: constant(0.9999999) });
  s.render();
  for (let i = 0; i < 20; i++) s.click("step");
  assert.match(s.out.msg.textContent, /코어 레벨 20이라 더 강화할 수 없습니다/);
  s.click("step");
  assert.match(s.out.msg.textContent, /더 강화할 수 없습니다/);
  assert.match(s.html("total"), /<span>강화 횟수<\/span><b>20회<\/b>/);

  const t = setup({ random: constant(0), stored: { core: 1, target: 2 } });
  t.render();
  t.click("step"); t.click("step");
  assert.match(t.out.msg.textContent, /^목표 메인 Lv\.2 도달/);
  t.click("step");
  assert.equal(t.out.msg.textContent, "");
  assert.match(t.html("total"), /<span>강화 횟수<\/span><b>3회<\/b>/);
  t.click("auto");
  assert.match(t.out.msg.textContent, /이미 목표에 도달/);
  assert.equal(t.queue.length, 0);
});

test("[목표까지 자동]: 청크로 나눠 실행해 목표에서 멈추고 안내한다", () => {
  const s = setup({ chunk: 3, random: constant(0) });
  s.render();
  s.click("auto");
  assert.equal(s.stop.hidden, false);
  s.click("auto"); // 실행 중 다시 눌러도 중복 예약 없음
  assert.equal(s.queue.length, 1);
  assert.equal(s.flush(), 3);
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /^목표 메인 Lv\.8 도달 — 강화 8회, 조각 140개, 초기화 0회/);
  assert.match(s.html("status"), /<div class="hi"><span>메인 스탯<\/span><b>Lv\.8<\/b>/);
});

test("자동 실행 상한: autoCap 에서 멈추고 안내하며 다시 누르면 이어서 한다", () => {
  assert.equal(CHUNK, 2000);
  assert.equal(AUTO_CAP, 1e6);
  const s = setup({ random: constant(0.9999999), chunk: 30, autoCap: 100 });
  s.render();
  s.click("auto");
  assert.equal(s.flush(), 4);
  assert.match(s.out.msg.textContent, /안전 상한 100회/);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.html("total"), /<b>100회<\/b>/);
  assert.match(s.html("total"), /<span>초기화 횟수<\/span><b>7회<\/b>/);
  assert.equal(s.stop.hidden, true);
  s.click("auto");
  s.flush();
  assert.match(s.html("total"), /<b>200회<\/b>/);
});

test("[중지]와 다시 그리기: 예약된 청크가 더 돌지 않는다", () => {
  const s = setup({ random: constant(0.9999999), chunk: 5 });
  s.render();
  s.click("auto");
  s.queue.shift()();
  assert.match(s.html("total"), /<b>5회<\/b>/);
  s.click("stop");
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /중지했습니다 \(5회\)/);
  s.flush();
  assert.match(s.html("total"), /<b>5회<\/b>/);
  s.click("auto");
  s.render(); // dispose
  s.flush();
  assert.match(s.html("total"), /<b>0회<\/b>/);
});

test("입력을 바꾸면 코어·목표만 저장하고 처음부터 다시 시작한다, 잘못된 입력은 이유만 보인다", () => {
  const s = setup({ random: constant(0) });
  s.render();
  s.click("step");
  s.inputs.core.value = "4";
  s.inputs.target.value = "6";
  s.inputs.sunday.checked = true;
  s.change();
  assert.deepEqual(JSON.parse(s.values.get(STORE_KEY)), { core: 4, target: 6 });
  assert.match(s.out.msg.textContent, /처음부터 다시 시작/);
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.match(s.html("status"), /<i>목표 Lv\.6<\/i>/);
  for (let i = 0; i < 5; i++) s.click("step");
  assert.match(s.html("status"), /<span>다음 메인 확률<\/span><b>24\.00%<\/b>/); // 썬데이가 적용됨

  for (const value of ["11", "0", "", "7.5"]) {
    s.inputs.target.value = value;
    s.change();
    assert.equal(s.out.msg.className, "err", value);
    assert.match(s.out.msg.textContent, /목표 메인 레벨/);
    assert.equal(s.out.status.children.length, 0);
    s.click("step"); s.click("reinit"); s.click("auto");
    assert.equal(s.queue.length, 0);
    assert.equal(s.out.log.children.length, 0);
  }
});

test("첫 도달 때의 조각·초기화 횟수를 고정해 비교하고 누적은 계속 늘어난다 (1회 강화·자동)", () => {
  for (const mode of ["step", "auto"]) {
    let calls = 0;
    // 13번 에디셔널만 올라 1회 초기화한 뒤 메인만 오른다: 첫 도달까지 조각 270, 초기화 1회
    const s = setup({ random: () => (++calls <= 13 ? 0.9999999 : 0) });
    s.render();
    if (mode === "auto") { s.click("auto"); s.flush(); }
    else {
      for (let i = 0; i < 13; i++) s.click("step");
      s.click("reinit");
      for (let i = 0; i < 8; i++) s.click("step");
    }
    const frozen = /<span>첫 도달까지 조각<\/span><b>270개<\/b>/;
    const resets = /첫 도달까지 1회는 평균의 0\.08배/;
    assert.match(s.html("compare"), frozen, mode);
    assert.match(s.html("compare"), resets, mode);
    s.click("step"); s.click("step"); // 메인 9, 10 → 코어 레벨 10
    s.click("reinit");
    s.click("auto"); s.flush(); // 두 번째 도달
    assert.match(s.html("total"), /<span>사용 조각<\/span><b>500개<\/b>/, mode);
    assert.match(s.html("total"), /<span>초기화 횟수<\/span><b>2회<\/b>/, mode);
    assert.match(s.html("compare"), frozen, mode);
    assert.match(s.html("compare"), resets, mode);
    s.click("reset");
    assert.match(s.html("compare"), /<span>이번 누적 조각<\/span><b>0개<\/b>/, mode);
    s.click("auto"); s.flush();
    assert.match(s.html("compare"), /<span>첫 도달까지 조각<\/span><b>140개<\/b>/, mode);
    s.change();
    assert.doesNotMatch(s.html("compare"), /첫 도달/, mode);
  }
});

test("목표 도달 뒤 자동: 초기화할 수 있을 때만 코어 초기화를 권한다", () => {
  const s = setup({ random: constant(0) });
  s.render();
  for (let i = 0; i < 8; i++) s.click("step");
  s.click("auto");
  assert.equal(s.out.msg.textContent, "이미 목표에 도달했습니다. 처음부터 시작하세요.");
  s.click("step"); s.click("step"); // 코어 레벨 10
  s.click("auto");
  assert.equal(s.out.msg.textContent, "이미 목표에 도달했습니다. 코어를 초기화하거나 처음부터 시작하세요.");
  assert.equal(s.queue.length, 0);
});

test("목표 1: 성공 확률은 100% 로 반올림되지 않고 초기화 배수는 보이지 않는다", () => {
  const s = setup({ random: constant(0), stored: { core: 1, target: 1 } });
  s.render();
  assert.match(s.html("compare"), /<span>한 번 도전 성공 확률<\/span><b>99\.982%<\/b>/);
  s.click("step");
  assert.match(s.html("compare"), /<span>평균 초기화 횟수<\/span><b>0\.00회<\/b><\/div>/);
});

test("선택 규칙 파일이 null 이어도 강화 탭은 카드 4개를 모두 그린다", () => {
  const s = setup();
  const sf = JSON.parse(readFileSync(new URL("../web/rules/starforce.json", import.meta.url)));
  renderSimTab(s.root, { ...s.ctx, rules: { starforce: sf, potential: null, potentialMeta: null, flame: null, addOption: null, hexaStat: null } });
  const cards = [...s.root.innerHTML.matchAll(/class="toolpane" id="tool-(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards, ["sf", "cube", "flame", "hs"]);
  assert.match(s.root.innerHTML, /수치표를 불러오지 못해 헥사 스탯/);
});
