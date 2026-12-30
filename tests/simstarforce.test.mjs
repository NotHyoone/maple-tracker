import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rng32, expected, odds, attemptCost, trace } from "../web/js/calc/starforce.js";
import {
  LOG_MAX, DEFAULT_INPUT, newState, inputError, normalizeInput, starforceStep, runUntil,
} from "../web/js/calc/simstarforce.js";
import { renderSimTab } from "../web/js/sim.js";
import { statusItems, totalItems, compareItems, logLine, AUTO_CAP, CHUNK } from "../web/js/simsf.js";
import { fakeDocument, innerHtml } from "./fakedom.mjs";

const R = JSON.parse(readFileSync(new URL("../web/rules/starforce.json", import.meta.url)));
const base = { level: 200, target: 17, starcatch: false, safeguard: [], mvp: 0, pcroom: false, events: [] };
const constant = (x) => () => x;

// ---------- 순수 계산 ----------

test("같은 시드는 같은 결과, 다른 시드는 다른 결과", () => {
  const run = (seed) => runUntil(R, newState(12), { ...base, starcatch: true }, rng32(seed)).state;
  assert.deepEqual(run(7), run(7));
  assert.notDeepEqual(run(7), run(8));
});

test("1회씩 step 을 반복한 결과와 runUntil 이 같고 원래 state 는 바뀌지 않는다", () => {
  const input = { ...base, starcatch: true };
  const start = newState(12), snapshot = JSON.stringify(start);
  const a = rng32(99), b = rng32(99);
  let s = start, n = 0;
  while (s.star < input.target) { s = starforceStep(R, s, input, a).state; n++; }
  const r = runUntil(R, start, input, b);
  assert.deepEqual(r.state, s);
  assert.equal(r.steps, n);
  assert.equal(r.reached, true);
  assert.equal(JSON.stringify(start), snapshot);
});

test("청크로 나눠 이어 실행해도 한 번에 돌린 것과 같다", () => {
  const input = { ...base, starcatch: true, target: 20 };
  const whole = runUntil(R, newState(15), input, rng32(5));
  const rnd = rng32(5);
  let s = newState(15), total = 0, calls = 0;
  for (;;) {
    const r = runUntil(R, s, input, rnd, { maxSteps: 7 });
    s = r.state; total += r.steps; calls++;
    if (r.reached) break;
    assert.equal(r.capped, true);
    assert.equal(r.steps, 7);
  }
  assert.deepEqual(s, whole.state);
  assert.equal(total, whole.steps);
  assert.ok(calls > 1);
});

test("15성 이상 실패는 하락 없이 유지, 14성 이하도 유지", () => {
  for (const n of [5, 12, 14, 15, 17, 22, 29]) {
    const { state, event } = starforceStep(R, newState(n), { ...base, target: 30 }, constant(0.9999));
    assert.equal(state.star, n, `${n}성`);
    assert.deepEqual(event, { from: n, to: n, result: "keep", cost: attemptCost(R, 200, n, base) });
    assert.equal(state.fails, 1); assert.equal(state.successes, 0); assert.equal(state.destroys, 0);
  }
});

test("파괴: 흔적 성급·복구 장비 수·파괴 횟수를 세고 메소는 시도 비용만 더한다", () => {
  const input = { ...base, target: 30 };
  const mid = (n) => { const o = odds(R, n, input); return o.success + o.destroy / 2; }; // 파괴 구간 한가운데
  for (const n of [15, 18, 20, 21, 22, 25]) {
    const { state, event } = starforceStep(R, newState(n), input, constant(mid(n)));
    const tr = trace(R, n);
    assert.equal(event.result, "destroy");
    assert.equal(state.star, tr.star);
    assert.equal(event.to, tr.star);
    assert.equal(state.itemsUsed, tr.items);
    assert.equal(state.destroys, 1);
    assert.equal(state.meso, attemptCost(R, 200, n, input));
  }
  // 22성 넘어 파괴되면 22성 흔적(복구 장비 4개)
  const high = starforceStep(R, newState(25), input, constant(mid(25)));
  assert.equal(high.state.star, 22); assert.equal(high.state.itemsUsed, 4);
});

test("파괴 방지를 건 성급에서는 파괴가 한 번도 없고 비용은 방지 추가분을 포함한다", () => {
  const input = { ...base, starcatch: true, safeguard: [15, 16, 17], target: 18 };
  const rnd = rng32(3);
  for (let i = 0; i < 200; i++) {
    const r = runUntil(R, newState(15), input, rnd);
    assert.equal(r.state.destroys, 0);
    assert.equal(r.state.itemsUsed, 0);
    assert.equal(r.reached, true);
  }
  assert.ok(attemptCost(R, 200, 16, input) > attemptCost(R, 200, 16, base));
  // 방지하지 않은 성급(18→)은 파괴된다
  assert.ok(odds(R, 18, input).destroy > 0);
});

test("1+1 이벤트: 10성 이하는 성공 시 2단계, 11성부터는 1단계, 목표를 넘지 않는다", () => {
  const input = { ...base, target: 17, events: ["onePlusOne"] };
  const up = (n, t = 17) => starforceStep(R, newState(n), { ...input, target: t }, constant(0)).state.star;
  assert.equal(up(3), 5);
  assert.equal(up(9), 11);
  assert.equal(up(10), 12);
  assert.equal(up(11), 12);
  assert.equal(up(10, 11), 11);
  assert.equal(starforceStep(R, newState(3), base, constant(0)).state.star, 4); // 이벤트 없으면 1단계
});

test("5·10·15성 100% 이벤트: 난수가 1에 가까워도 성공, 이벤트가 없으면 유지", () => {
  const input = { ...base, target: 30, events: ["fiveTenFifteen"] };
  for (const n of [5, 10, 15]) {
    assert.equal(starforceStep(R, newState(n), input, constant(0.9999)).event.result, "success", `${n}성`);
    assert.equal(starforceStep(R, newState(n), { ...input, events: [] }, constant(0.9999)).event.result, "keep", `${n}성 이벤트 없음`);
  }
  assert.equal(starforceStep(R, newState(16), input, constant(0.9999)).event.result, "keep");
});

test("목표에서 멈춘다: 도달하면 시도하지 않고, runUntil 은 정확히 필요한 횟수만 한다", () => {
  const input = { ...base, target: 17 };
  const r = runUntil(R, newState(0), input, constant(0));
  assert.equal(r.reached, true); assert.equal(r.capped, false);
  assert.equal(r.steps, 17); assert.equal(r.state.star, 17); assert.equal(r.state.attempts, 17);
  assert.equal(r.state.successes, 17); assert.equal(r.state.fails, 0);
  const again = starforceStep(R, r.state, input, constant(0));
  assert.equal(again.event, null);
  assert.equal(again.state, r.state);
  const noop = runUntil(R, r.state, input, constant(0));
  assert.equal(noop.steps, 0); assert.equal(noop.reached, true);
});

test("maxSteps 상한: 도달 못 하면 capped, 0이면 아무것도 안 한다", () => {
  const stuck = runUntil(R, newState(17), { ...base, target: 18 }, constant(0.9999), { maxSteps: 123 });
  assert.equal(stuck.steps, 123); assert.equal(stuck.capped, true); assert.equal(stuck.reached, false);
  assert.equal(stuck.state.attempts, 123); assert.equal(stuck.state.fails, 123);
  assert.equal(stuck.state.meso, 123 * attemptCost(R, 200, 17, base));
  const none = runUntil(R, newState(17), { ...base, target: 18 }, constant(0.9999), { maxSteps: 0 });
  assert.equal(none.steps, 0); assert.equal(none.capped, true);
});

test("최근 기록은 LOG_MAX 개까지만 남기고 성공+실패=시도 수", () => {
  const r = runUntil(R, newState(17), { ...base, starcatch: true, target: 19 }, rng32(1), { maxSteps: 500 });
  assert.equal(r.state.log.length, Math.min(LOG_MAX, r.state.attempts));
  assert.equal(r.state.successes + r.state.fails, r.state.attempts);
  assert.equal(r.state.log.at(-1).cost > 0, true);
});

test("입력 검사: 문제마다 이유 문자열, 정상이면 null", () => {
  const ok = { level: 200, star: 12, target: 17 };
  assert.equal(inputError(R, ok), null);
  assert.match(inputError(R, { ...ok, level: 0 }), /장비 레벨/);
  assert.match(inputError(R, { ...ok, level: 200.5 }), /장비 레벨/);
  assert.match(inputError(R, { ...ok, level: NaN }), /장비 레벨/);
  assert.match(inputError(R, { ...ok, level: "200" }), /장비 레벨/);
  assert.match(inputError(R, { ...ok, level: 10000 }), /강화를 할 수 없습니다/); // maxStar 0
  assert.match(inputError(R, { ...ok, star: -1 }), /시작 성급/);
  assert.match(inputError(R, { ...ok, star: NaN }), /시작 성급/);
  assert.match(inputError(R, { ...ok, target: NaN }), /목표 성급/);
  assert.match(inputError(R, { ...ok, star: 17 }), /목표 성급은 시작 성급보다/);
  assert.match(inputError(R, { ...ok, star: 20 }), /목표 성급은 시작 성급보다/);
  assert.match(inputError(R, { ...ok, target: 31 }), /최대 30성/);
  assert.match(inputError(R, { ...ok, level: 100, target: 10 }), /최대 8성/);
  assert.equal(inputError(R, { ...ok, star: 0, level: 100, target: 8 }), null);
  assert.match(inputError(R, null), /장비 레벨/);
  assert.throws(() => starforceStep(R, newState(0), { ...base, target: 31 }, constant(0)), RangeError);
  assert.throws(() => runUntil(R, newState(0), { ...base, level: 0 }, constant(0)), /장비 레벨/);
});

test("저장값 정리: 틀린 값은 기본값, 허용 목록 밖 항목은 제거, 이벤트·스타캐치 저장값은 무시", () => {
  const d = { ...DEFAULT_INPUT, events: ["cost30"] };
  assert.deepEqual(normalizeInput(undefined, R, d), d);
  assert.deepEqual(normalizeInput("x", R, d), d);
  const n = normalizeInput({
    level: "200", star: 5.5, target: 22, starcatch: false, safeguard: [15, 15, 99, "16"], mvp: 0.07, pcroom: true, events: ["onePlusOne", "bogus", "<b>"],
  }, R, d);
  // 스타캐치는 항상 적용(true), 이벤트는 저장값이 아니라 defaults(진행 중 이벤트)를 쓴다
  assert.deepEqual(n, { level: d.level, star: d.star, target: 22, starcatch: true, safeguard: [15], mvp: 0, pcroom: true, events: ["cost30"] });
  assert.equal(normalizeInput({ mvp: 0.1 }, R, d).mvp, 0.1);
});

test("통계: 많은 시행의 평균 메소·평균 파괴·복구 장비·시도 수가 expected() 와 맞는다", () => {
  const cases = [
    { p: { level: 200, from: 12, to: 17, starcatch: true, safeguard: [], events: [], mvp: 0, pcroom: false }, runs: 100000, seed: 2024, mesoTol: 0.02, boomTol: 0.05 },
    { p: { level: 160, from: 12, to: 17, starcatch: true, safeguard: [15, 16], events: ["cost30", "destroy30"], mvp: 0.1, pcroom: true }, runs: 30000, seed: 2025, mesoTol: 0.02, boomTol: null },
    { p: { level: 250, from: 0, to: 17, starcatch: true, safeguard: [], events: ["onePlusOne", "fiveTenFifteen"], mvp: 0, pcroom: false }, runs: 50000, seed: 2026, mesoTol: 0.02, boomTol: 0.08 },
    { p: { level: 200, from: 15, to: 22, starcatch: false, safeguard: [17], events: [], mvp: 0, pcroom: false }, runs: 50000, seed: 2027, mesoTol: 0.02, boomTol: 0.03 },
    // 파괴 방지 없이 destroy30 이벤트로 파괴가 나는 경우
    { p: { level: 200, from: 15, to: 20, starcatch: true, safeguard: [], events: ["destroy30"], mvp: 0, pcroom: false }, runs: 50000, seed: 2028, mesoTol: 0.02, boomTol: 0.03 },
    // 23성 이상에서 시작: 파괴 시 흔적 22성이 시작 성급보다 낮다
    { p: { level: 250, from: 23, to: 25, starcatch: true, safeguard: [], events: [], mvp: 0, pcroom: false }, runs: 50000, seed: 2029, mesoTol: 0.02, boomTol: 0.03 },
  ];
  for (const { p, runs, seed, mesoTol, boomTol } of cases) {
    const e = expected(R, p), rnd = rng32(seed), input = { ...p, target: p.to };
    let meso = 0, booms = 0, items = 0, attempts = 0;
    for (let i = 0; i < runs; i++) {
      const s = runUntil(R, newState(p.from), input, rnd, { maxSteps: 1e7 }).state;
      meso += s.meso; booms += s.destroys; items += s.itemsUsed; attempts += s.attempts;
    }
    const label = `${p.level}레벨 ${p.from}→${p.to}`;
    const within = (got, want, tol) => assert.ok(Math.abs(got / want - 1) <= tol, `${label}: ${got} vs 기대 ${want} (허용 ${tol})`);
    within(meso / runs, e.meso, mesoTol);
    within(attempts / runs, e.attempts, mesoTol);
    if (boomTol != null) { within(booms / runs, e.booms, boomTol); within(items / runs, e.items, boomTol); }
    else assert.equal(booms, 0, `${label}: 파괴 방지로 파괴가 없어야 함`);
  }
});

// ---------- 표시 조각 ----------

test("상태·누적·비교 타일", () => {
  const input = { ...base, starcatch: true, target: 17, events: ["onePlusOne"] };
  const s = statusItems(R, input, newState(8));
  assert.equal(s[0].value, "★8");
  assert.equal(s[1].note, "성공 시 2성 상승");
  assert.deepEqual(s.map((t) => t.label), ["현재 성급", "다음 시도 성공", "유지", "파괴", "다음 1회 비용"]);
  const hi = statusItems(R, input, { ...newState(17) });
  assert.deepEqual(hi, [{ label: "현재 성급", value: "★17", note: "목표 ★17 도달", tone: "hi" }]);
  const guarded = statusItems(R, { ...input, events: [], safeguard: [16] }, newState(16));
  assert.equal(guarded.at(-1).note, "파괴 방지 포함");

  const state = { ...newState(12), attempts: 3, meso: 5e7, destroys: 1, itemsUsed: 1, successes: 1, fails: 2 };
  const t = totalItems(state);
  assert.equal(t.find((x) => x.label === "성공 / 실패").value, "1 / 2");
  assert.equal(t.find((x) => x.label === "파괴 횟수").tone, "warn");

  const baseline = { meso: 2.5e7, booms: 0.5 };
  const c = compareItems(baseline, { ...state, star: 17 }, input);
  assert.equal(c[1].note, "평균의 2.00배"); assert.equal(c[1].tone, "warn");
  assert.equal(c[3].note, "평균의 2.00배");
  assert.equal(compareItems(baseline, { ...state, meso: 1e7, star: 17 }, input)[1].tone, "hi");
  assert.equal(compareItems(baseline, state, input)[1].tone, ""); // 아직 진행 중이면 판정하지 않음
  assert.equal(compareItems(baseline, newState(12), input)[1].note, "아직 시도 전");
  assert.deepEqual(compareItems(null, state, input), []);
  assert.deepEqual(compareItems({ meso: 0, booms: 0 }, state, input), []);

  assert.equal(logLine({ from: 17, to: 18, result: "success", cost: 12340000 }), "17→18 성공 · 1,230만");
  assert.equal(logLine({ from: 17, to: 17, result: "keep", cost: 1000 }), "17성 유지 · 1,000");
  assert.equal(logLine({ from: 20, to: 20, result: "destroy", cost: 1000 }), "20→20 파괴 · 1,000");
});

// ---------- 화면 (가짜 DOM) ----------

function setup({ stored, events = [], random } = {}) {
  const doc = fakeDocument();
  const values = new Map(stored ? [["maple-tracker:sim:starforce", JSON.stringify(stored)]] : []);
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const out = Object.fromEntries(["msg", "status", "total", "compare", "log"].map((n) => [n, doc.createElement(n === "log" ? "ol" : "div")]));
  const field = (value) => ({ value: String(value), checked: false });
  const inputs = {
    level: field(200), star: field(0), target: field(17), mvp: field(0), pcroom: field(""),
  };
  const groups = { safeguard: [15, 16, 17].map(field), event: ["cost30", "destroy30", "fiveTenFifteen", "onePlusOne"].map(field) };
  const stop = { hidden: true };
  const listeners = { click: [], change: [] };
  const lookup = new Map();
  for (const [n, el] of Object.entries(out)) lookup.set(`[data-sim-out="sf:${n}"]`, el);
  for (const [n, el] of Object.entries(inputs)) lookup.set(`[data-sim-in="sf:${n}"]`, el);
  lookup.set('[data-sim-act="sf:stop"]', stop);
  const root = {
    ownerDocument: doc, innerHTML: "",
    querySelector: (sel) => lookup.get(sel) ?? null,
    querySelectorAll: (sel) => groups[sel.match(/sf:(\w+)/)?.[1]] ?? [],
    addEventListener: (t, fn) => listeners[t].push(fn),
    removeEventListener: (t, fn) => { listeners[t] = listeners[t].filter((f) => f !== fn); },
  };
  groups.event.forEach((el, i) => { el.value = ["cost30", "destroy30", "fiveTenFifteen", "onePlusOne"][i]; });
  groups.safeguard.forEach((el, i) => { el.value = String([15, 16, 17][i]); });
  const queue = [];
  const ctx = { rules: { starforce: R }, events, storage, random: random ?? rng32(11), schedule: (fn) => queue.push(fn) };
  const target = (act, kind = "act") => ({ closest: (sel) => (sel === `[data-sim-${kind}]` ? { dataset: kind === "act" ? { simAct: act } : { simIn: act } } : null) });
  const fire = (type, t) => listeners[type].forEach((fn) => fn({ target: t }));
  const click = (act) => fire("click", target(`sf:${act}`));
  const change = (name) => fire("change", target(`sf:${name}`, "in"));
  const flush = (limit = 5000) => { let n = 0; while (queue.length && n++ < limit) queue.shift()(); return n; };
  return { root, ctx, out, inputs, groups, stop, listeners, queue, values, click, change, flush, render: () => renderSimTab(root, ctx), html: (n) => innerHtml(out[n]) };
}

test("탭 HTML: 카드·버튼·입력이 그려지고 저장값은 이스케이프·검증된다", () => {
  const s = setup({ stored: { level: '"><img src=x onerror=1>', star: 3, target: 22, events: ["onePlusOne", "<script>"], starcatch: false, safeguard: [16], pcroom: true } });
  s.render();
  const h = s.root.innerHTML;
  assert.match(h, /<div class="toolpane" id="tool-sf"><div class="card"><h2>스타포스 강화<\/h2>/);
  assert.match(h, /<h2>스타포스 강화<\/h2>/);
  for (const act of ["step", "auto", "stop", "reset"]) assert.match(h, new RegExp(`data-sim-act="sf:${act}"`));
  assert.match(h, /1회 강화/); assert.match(h, /목표까지 자동/); assert.match(h, /초기화/);
  assert.doesNotMatch(h, /<img|<script/);
  assert.match(h, /data-sim-in="sf:level"[^>]*value="200"/);          // 잘못된 레벨은 기본값
  assert.match(h, /data-sim-in="sf:star"[^>]*value="3"/);
  assert.match(h, /data-sim-in="sf:target"[^>]*value="22"/);
  assert.match(h, /data-sim-in="sf:safeguard" value="16" checked/);
  assert.doesNotMatch(h, /data-sim-in="sf:safeguard" value="15" checked/);
  assert.doesNotMatch(h, /sf:event" value="\w+" checked/); // 예전 저장값의 이벤트는 무시
  assert.match(h, /data-sim-in="sf:pcroom" checked/);
  assert.doesNotMatch(h, /sf:starcatch/);                    // 스타캐치 체크박스 없음
  assert.match(h, /스타캐치 배율\(성공 확률 ×1\.05\)은 항상 적용/);
  assert.match(h, /진행 중인 스타포스 이벤트 없음/);
});

test("탭 HTML: 저장값이 없으면 진행 중인 스타포스 이벤트가 미리 체크된다", () => {
  const now = Date.now();
  const ev = { title: "샤이닝 스타포스", text: "스타포스 강화 비용 30% 할인, 파괴 확률 30% 감소", date_event_start: new Date(now - 1e6).toISOString(), date_event_end: new Date(now + 1e9).toISOString() };
  const s = setup({ events: [ev] });
  s.render();
  assert.match(s.root.innerHTML, /data-sim-in="sf:event" value="cost30" checked/);
  assert.match(s.root.innerHTML, /data-sim-in="sf:event" value="destroy30" checked/);
  assert.doesNotMatch(s.root.innerHTML, /data-sim-in="sf:event" value="onePlusOne" checked/);
  const none = setup();
  none.render();
  assert.doesNotMatch(none.root.innerHTML, /sf:event" value="\w+" checked/);
  assert.match(s.root.innerHTML, /진행 중: 샤이닝 스타포스 \(강화 비용 30% 할인·21성 이하 파괴 30% 감소\)/);
  // 제목은 이스케이프된다
  const evil = setup({ events: [{ ...ev, title: "샤이닝 스타포스 <img onerror=1>" }] });
  evil.render();
  assert.doesNotMatch(evil.root.innerHTML, /<img/);
  assert.match(evil.root.innerHTML, /&lt;img onerror=1&gt;/);
});

test("처음 그린 화면: 시작 성급·확률·비용·기대값이 나오고 기록은 비어 있다", () => {
  const s = setup();
  s.render();
  assert.match(s.html("status"), /<span>현재 성급<\/span><b>★0<\/b><i>목표 ★17<\/i>/);
  assert.match(s.html("status"), /<span>다음 시도 성공<\/span>/);
  assert.match(s.html("total"), /<span>시도 수<\/span><b>0회<\/b>/);
  assert.match(s.html("compare"), /<span>평균 메소<\/span>/);
  assert.match(s.html("compare"), /아직 시도 전/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.stop.hidden, true);
});

test("[1회 강화]: 시도 1회가 누적과 기록에 반영되고 [초기화]로 돌아간다", () => {
  const s = setup();
  s.render();
  s.click("step");
  assert.match(s.html("total"), /<span>시도 수<\/span><b>1회<\/b>/);
  assert.equal(s.out.log.children.length, 1);
  assert.match(s.out.log.children[0].textContent, /^0→1 성공 · /);
  s.click("step"); s.click("step");
  assert.equal(s.out.log.children.length, 3);
  assert.match(s.out.log.children[0].textContent, /^\d+→\d+ 성공|^\d+성 유지/); // 최신이 위
  s.click("reset");
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.out.msg.textContent, "초기화했습니다.");
  assert.match(s.html("status"), /<b>★0<\/b>/);
});

test("최근 기록은 최신이 위", () => {
  const s = setup({ random: constant(0) });
  s.render();
  s.click("step"); s.click("step"); s.click("step");
  assert.deepEqual(s.out.log.children.map((li) => li.textContent.split(" ")[0]), ["2→3", "1→2", "0→1"]);
});

test("[목표까지 자동]: 청크로 나눠 실행해 목표에서 멈추고 안내한다", () => {
  const s = setup({ stored: { level: 200, star: 12, target: 17 } });
  s.render();
  s.click("auto");
  assert.equal(s.stop.hidden, false);
  assert.equal(s.queue.length, 1);
  s.click("auto"); // 실행 중 다시 눌러도 중복 예약 없음
  assert.equal(s.queue.length, 1);
  s.flush();
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /^목표 ★17 도달/);
  assert.match(s.html("status"), /<div class="hi"><span>현재 성급<\/span><b>★17<\/b>/);
  assert.ok(s.out.log.children.length > 0 && s.out.log.children.length <= LOG_MAX);
  s.click("step"); // 도달 후에는 더 시도하지 않음
  assert.match(s.out.msg.textContent, /이미 목표에 도달/);
});

test("자동 실행 상한: 1회 호출은 AUTO_CAP 에서 멈추고 안내하며 다시 누르면 이어서 한다", () => {
  const s = setup({ random: constant(0.9999), stored: { level: 200, star: 17, target: 18 } });
  s.render();
  s.click("auto");
  const ticks = s.flush(10000);
  assert.equal(ticks, Math.ceil(AUTO_CAP / CHUNK));
  assert.match(s.out.msg.textContent, /안전 상한 1,000,000회/);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.html("total"), /<b>1,000,000회<\/b>/);
  assert.equal(s.stop.hidden, true);
  s.click("auto");
  s.flush(10000);
  assert.match(s.html("total"), /<b>2,000,000회<\/b>/);
});

test("[중지]: 예약된 청크가 더 돌지 않는다", () => {
  const s = setup({ random: constant(0.9999), stored: { level: 200, star: 17, target: 18 } });
  s.render();
  s.click("auto");
  s.queue.shift()(); // 첫 청크만 실행
  assert.match(s.html("total"), /<b>2,000회<\/b>/);
  s.click("stop");
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /중지했습니다/);
  s.flush();
  assert.match(s.html("total"), /<b>2,000회<\/b>/);
});

test("입력을 바꾸면 저장하고 처음부터 다시 시작한다, 잘못된 입력은 이유만 보이고 동작하지 않는다", () => {
  const s = setup();
  s.render();
  s.click("step"); s.click("step");
  s.inputs.star.value = "5";
  s.groups.event[3].checked = true; // 1+1
  s.groups.safeguard[1].checked = true;
  s.inputs.mvp.value = "0.1";
  s.change("star");
  const saved = JSON.parse(s.values.get("maple-tracker:sim:starforce"));
  assert.deepEqual(saved, { level: 200, star: 5, target: 17, safeguard: [16], mvp: 0.1, pcroom: false }); // 이벤트·스타캐치는 저장하지 않는다
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.match(s.html("status"), /<b>★5<\/b>/);
  assert.match(s.out.msg.textContent, /처음부터 다시 시작/);
  assert.equal(s.out.log.children.length, 0);

  s.inputs.target.value = "99";
  s.change("target");
  assert.equal(s.out.msg.className, "err");
  assert.match(s.out.msg.textContent, /최대 30성/);
  assert.equal(s.out.status.children.length, 0);
  s.click("step"); s.click("auto");
  assert.equal(s.queue.length, 0);
  assert.equal(s.out.log.children.length, 0);

  s.inputs.target.value = "";
  s.change("target");
  assert.match(s.out.msg.textContent, /목표 성급/);
  s.inputs.target.value = "5";
  s.change("target");
  assert.match(s.out.msg.textContent, /목표 성급은 시작 성급보다/);
});

test("이벤트 체크는 그 화면에서만 유효하다: 바꾼 이벤트가 판정에 쓰이고 저장·재렌더 후에는 사라진다", () => {
  const s = setup({ random: constant(0), stored: { level: 200, star: 3, target: 17 } });
  s.render();
  s.inputs.star.value = "3"; // 가짜 폼은 저장값을 채우지 않으므로 직접 맞춘다
  s.groups.event[3].checked = true; // 1+1
  s.change("event");
  s.click("step");
  assert.match(s.html("status"), /<b>★5<\/b>/); // 3 → 5 (2단계)
  assert.doesNotMatch(s.values.get("maple-tracker:sim:starforce"), /events|onePlusOne/);
  s.render();
  assert.doesNotMatch(s.root.innerHTML, /sf:event" value="\w+" checked/);
  s.inputs.star.value = "3"; s.groups.event[3].checked = false;
  s.change("star");
  s.click("step");
  assert.match(s.html("status"), /<b>★4<\/b>/); // 이벤트 없이 3 → 4
});

test("다시 그려도 이벤트가 중복으로 걸리지 않고 이전 자동 실행은 멈춘다", () => {
  const s = setup({ random: constant(0.9999), stored: { level: 200, star: 17, target: 18 } });
  s.render();
  s.click("auto");
  s.render();
  assert.equal(s.listeners.click.length, 1);
  assert.equal(s.listeners.change.length, 1);
  s.flush(); // 이전 렌더에서 예약한 청크
  assert.match(s.html("total"), /<b>0회<\/b>/);
  s.click("step");
  assert.match(s.html("total"), /<b>1회<\/b>/);
});

test("모르는 동작·다른 카드 이벤트는 무시한다", () => {
  const s = setup();
  s.render();
  s.click("nothing");
  s.listeners.click.forEach((fn) => fn({ target: { closest: () => ({ dataset: { simAct: "zz:step" } }) } }));
  s.listeners.click.forEach((fn) => fn({ target: { closest: () => null } }));
  s.listeners.change.forEach((fn) => fn({ target: { closest: () => null } }));
  assert.match(s.html("total"), /<b>0회<\/b>/);
});
