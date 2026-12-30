import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rng32 } from "../web/js/calc/starforce.js";
import { enumerateLines, conditionProbability, makePredicate, tableFor, resetCost, tierAttempts, GRADES } from "../web/js/calc/potential.js";
import {
  LOG_MAX, newState, sampleLines, cubeStep, runUntil, inputError, isDone, isDeadEnd, deadEndGrades, conditionMet, contributes, availableLevels, partNames, baselineFor, condError,
} from "../web/js/calc/simcube.js";
import { fmtNum } from "../web/js/format.js";
import { renderSimTab } from "../web/js/sim.js";
import {
  DEFAULT_INPUT, normalizeInput, toCalcInput, statusItems, totalItems, compareItems, compareNote, pctText, DEAD_MSG, logLine, AUTO_CAP, CHUNK, KEY,
} from "../web/js/simcube.js";
import { fakeDocument, innerHtml } from "./fakedom.mjs";

const T = JSON.parse(readFileSync(new URL("../web/rules/potential.json", import.meta.url)));
const M = JSON.parse(readFileSync(new URL("../web/rules/potential_meta.json", import.meta.url)));
const SF = JSON.parse(readFileSync(new URL("../web/rules/starforce.json", import.meta.url)));
const constant = (x) => () => x;
const STR21 = { mode: "sum", kind: "stat", stat: "STR", min: 21 };
const hat = { kind: "main", part: "모자", level: 150 };

// ---------- sampleLines ----------

function frequencies(lines, exclusive, runs, seed) {
  const rnd = rng32(seed), freq = new Map();
  for (let i = 0; i < runs; i++) {
    const k = sampleLines(lines, exclusive, rnd).join("\u0001");
    freq.set(k, (freq.get(k) ?? 0) + 1);
  }
  return freq;
}

/** 모든 조합의 빈도가 enumerateLines 확률과 5 표준오차 안(확률 0인 조합은 한 번도 나오지 않음)에 있는지 */
function assertMatchesEnumerate(lines, exclusive, runs, seed, label) {
  const freq = frequencies(lines, exclusive, runs, seed), expected = new Map();
  enumerateLines(lines, exclusive, (names, p) => expected.set(names.join("\u0001"), (expected.get(names.join("\u0001")) ?? 0) + p));
  for (const k of freq.keys()) assert.ok(expected.has(k), `${label}: 나오면 안 되는 조합 ${k.replaceAll("\u0001", " / ")}`);
  // 기대 횟수가 20 미만인 조합은 하나로 묶어 비교한다(작은 확률의 정규근사 오차 방지)
  let checked = 0, smallP = 0, smallN = 0;
  for (const [k, p] of expected) {
    if (p * runs < 20) { smallP += p; smallN += freq.get(k) ?? 0; continue; }
    const f = (freq.get(k) ?? 0) / runs, se = Math.sqrt(p * (1 - p) / runs);
    assert.ok(Math.abs(f - p) <= 5 * se + 1e-9, `${label}: ${k.replaceAll("\u0001", " / ")} 빈도 ${f} vs 확률 ${p}`);
    checked++;
  }
  const se = Math.sqrt(smallP * (1 - smallP) / runs);
  assert.ok(Math.abs(smallN / runs - smallP) <= 5 * se + 1e-9, `${label}: 드문 조합 묶음 ${smallN / runs} vs ${smallP}`);
  return checked;
}

test("sampleLines: 작은 표에서 조합별 빈도가 enumerateLines 확률과 맞고 중복 제한을 지킨다", () => {
  const usable = "<쓸만한 윈드 부스터> 스킬 사용 가능", hit = "피격 시 10% 확률로 데미지의 20% 무시";
  const line = [["STR +9%", 0.4], [usable, 0.3], [hit, 0.2], ["크리티컬 데미지 +8%", 0.1]];
  const lines = [line, line, line];
  assert.ok(assertMatchesEnumerate(lines, M.exclusive, 100000, 1, "작은 표") > 20); // 64조합 중 제한에 걸리는 조합은 빠진다
  // 제한: 쓸만한 스킬은 최대 1줄, 피격 데미지 무시는 최대 2줄
  const rnd = rng32(2);
  let usableMax = 0, hitMax = 0;
  for (let i = 0; i < 20000; i++) {
    const names = sampleLines(lines, M.exclusive, rnd);
    usableMax = Math.max(usableMax, names.filter((n) => n === usable).length);
    hitMax = Math.max(hitMax, names.filter((n) => n === hit).length);
  }
  assert.equal(usableMax, 1); assert.equal(hitMax, 2);
  // 제한이 없으면 같은 줄이 세 번 나올 수 있다
  const free = frequencies(lines, { max1: [], max2: [] }, 20000, 3);
  assert.ok(free.has([usable, usable, usable].join("\u0001")));
});

test("sampleLines: 실제 확률표(모자 150 레전드리 윗잠)도 enumerateLines 확률·조건 확률과 맞는다", () => {
  const lines = tableFor(T, "main", "legendary", T.parts["모자"], 150);
  const n = assertMatchesEnumerate(lines, M.exclusive, 60000, 4, "모자 150");
  assert.ok(n > 1000);
  // 조건 확률 (주스탯 21% 이상)
  const rnd = rng32(5), runs = 60000, pred = makePredicate(STR21);
  let hits = 0;
  for (let i = 0; i < runs; i++) if (pred(sampleLines(lines, M.exclusive, rnd))) hits++;
  const p = conditionProbability(lines, pred, M.exclusive), se = Math.sqrt(p * (1 - p) / runs);
  assert.ok(Math.abs(hits / runs - p) <= 5 * se, `${hits / runs} vs ${p}`);
});

test("sampleLines: 난수는 줄마다 한 번, 같은 시드는 같은 결과, 한도에 닿으면 다음 줄에서 제외", () => {
  const lines = tableFor(T, "main", "legendary", T.parts["모자"], 150);
  assert.deepEqual(sampleLines(lines, M.exclusive, rng32(9)), sampleLines(lines, M.exclusive, rng32(9)));
  let calls = 0;
  sampleLines(lines, M.exclusive, () => { calls++; return 0.5; });
  assert.equal(calls, 3);
  // max1: 쓸만한 스킬이 첫 줄에 나오면(난수 구간을 골라) 둘째·셋째 줄에서는 나오지 않는다
  const usable = "<쓸만한 윈드 부스터> 스킬 사용 가능", other = "크리티컬 데미지 +8%";
  const small = [[[usable, 0.5], [other, 0.5]], [[usable, 0.5], [other, 0.5]], [[usable, 0.5], [other, 0.5]]];
  assert.deepEqual(sampleLines(small, M.exclusive, constant(0)), [usable, other, other]);
  // 모든 옵션이 빠지면 뽑을 수 없다
  const dead = [[[usable, 1]], [[usable, 1]], [[usable, 1]]];
  assert.throws(() => sampleLines(dead, M.exclusive, constant(0)), RangeError);
});

// ---------- 천장·등급 상승 ----------

test("천장: 같은 등급에서 천장 횟수째 시도에 반드시 상승하고 카운터가 리셋된다 (윗잠·에디)", () => {
  for (const kind of ["main", "additional"]) {
    const input = { kind, part: "모자", level: 150 };
    let s = newState("rare");
    for (const [grade, next] of [["rare", "epic"], ["epic", "unique"], ["unique", "legendary"]]) {
      const ceiling = M.tier[kind][grade].ceiling;
      for (let i = 1; i < ceiling; i++) { // 난수 0.9999: 확률로는 절대 안 오른다
        const r = cubeStep(T, M, s, input, constant(0.9999));
        s = r.state;
        assert.equal(s.grade, grade, `${kind} ${grade} ${i}번째`);
        assert.equal(s.pity, i);
        assert.equal(r.event.tierUp, false);
      }
      const r = cubeStep(T, M, s, input, constant(0.9999));
      s = r.state;
      assert.equal(s.grade, next, `${kind} ${grade} → ${next} (${ceiling}번째)`);
      assert.equal(s.pity, 0);
      assert.equal(r.event.tierUp, true); assert.equal(r.event.ceilingHit, true);
      assert.equal(r.event.from, grade); assert.equal(r.event.to, next);
    }
    assert.equal(s.tierUps, 3);
    assert.equal(s.attempts, ["rare", "epic", "unique"].reduce((a, g) => a + M.tier[kind][g].ceiling, 0));
    // 레전드리: 더 오르지 않고 카운터도 0
    const top = cubeStep(T, M, s, input, constant(0.9999));
    assert.equal(top.state.grade, "legendary"); assert.equal(top.state.pity, 0); assert.equal(top.event.tierUp, false);
  }
});

test("등급 상승 확률: 난수가 rate 미만이면 천장 전이라도 상승, 이상이면 유지, 비용은 시도 전 등급 기준", () => {
  const rate = M.tier.main.epic.rate;
  const below = cubeStep(T, M, newState("epic"), hat, (() => { const xs = [rate - 1e-9, 0, 0, 0]; return () => xs.shift(); })());
  assert.equal(below.state.grade, "unique"); assert.equal(below.event.ceilingHit, false); assert.equal(below.state.tierUps, 1);
  assert.equal(below.event.cost, resetCost(M, "main", 150, "epic")); assert.equal(below.state.meso, resetCost(M, "main", 150, "epic"));
  const at = cubeStep(T, M, newState("epic"), hat, (() => { const xs = [rate, 0, 0, 0]; return () => xs.shift(); })());
  assert.equal(at.state.grade, "epic"); assert.equal(at.state.pity, 1);
  // 비용: 등급이 오른 시도도 오르기 전 등급의 비용
  const next = cubeStep(T, M, newState("unique"), hat, constant(0));
  assert.equal(next.state.grade, "legendary"); assert.equal(next.state.meso, resetCost(M, "main", 150, "unique"));
  // 레벨 구간이 다르면 비용이 다르다(160~199 → 유니크 36,125,000)
  assert.equal(resetCost(M, "main", 160, "unique"), 36125000);
});

test("레전드리는 등급 상승 판정을 하지 않아 난수를 줄 뽑기에만 쓴다", () => {
  let calls = 0;
  cubeStep(T, M, newState("legendary"), hat, () => { calls++; return 0.5; });
  assert.equal(calls, 3);
  calls = 0;
  cubeStep(T, M, newState("epic"), hat, () => { calls++; return 0.5; });
  assert.equal(calls, 4);
});

// ---------- 재현성·실행 ----------

test("같은 시드는 같은 결과, 다른 시드는 다른 결과", () => {
  const input = { ...hat, target: "legendary", cond: STR21 };
  const run = (seed) => runUntil(T, M, newState("unique"), input, rng32(seed)).state;
  assert.deepEqual(run(7), run(7));
  assert.notDeepEqual(run(7), run(8));
});

test("1회씩 step 을 반복한 결과와 runUntil 이 같고 원래 state 는 바뀌지 않는다, 청크 실행도 같다", () => {
  const input = { ...hat, target: "legendary", cond: STR21 };
  const start = newState("epic"), snapshot = JSON.stringify(start);
  const a = rng32(99), b = rng32(99), c = rng32(99);
  let s = start, n = 0;
  while (!isDone(s, input)) { s = cubeStep(T, M, s, input, a).state; n++; }
  const r = runUntil(T, M, start, input, b);
  assert.deepEqual(r.state, s);
  assert.equal(r.steps, n); assert.equal(r.reached, true); assert.equal(r.capped, false);
  assert.equal(JSON.stringify(start), snapshot);
  let t = start, total = 0, calls = 0;
  for (;;) {
    const k = runUntil(T, M, t, input, c, { maxSteps: 7 });
    t = k.state; total += k.steps; calls++;
    if (k.reached) break;
    assert.equal(k.capped, true); assert.equal(k.steps, 7);
  }
  assert.deepEqual(t, s); assert.equal(total, n); assert.ok(calls > 1);
});

test("목표에서 멈춘다: 등급만이면 목표 등급에 닿는 순간, 조건이 있으면 조건을 만족하는 순간", () => {
  // 등급만: 난수 0.9999 → 천장 횟수만 정확히 시도 (레어 10 + 에픽 42)
  const g = runUntil(T, M, newState("rare"), { ...hat, target: "unique" }, constant(0.9999));
  assert.equal(g.reached, true); assert.equal(g.state.grade, "unique");
  assert.equal(g.steps, M.tier.main.rare.ceiling + M.tier.main.epic.ceiling);
  assert.equal(g.state.tierUps, 2);
  // 조건: 만족하는 순간 멈추고, 그 전 상태는 만족하지 않는다
  const input = { ...hat, target: "legendary", cond: STR21 }, pred = makePredicate(STR21);
  const rnd = rng32(31);
  let s = newState("unique");
  for (let i = 0; i < 200; i++) {
    const r = runUntil(T, M, s, input, rnd);
    assert.equal(r.reached, true);
    assert.equal(r.state.grade, "legendary"); assert.equal(pred(r.state.lines), true);
    assert.equal(r.state.log.length, Math.min(LOG_MAX, r.state.attempts));
    if (r.state.attempts > 1) assert.equal(pred(r.state.log.at(-2).lines) && r.state.log.at(-2).to === "legendary", false);
  }
  // 이미 달성한 상태: 시도하지 않는다
  const fin = runUntil(T, M, runUntil(T, M, s, input, rng32(3)).state, input, rng32(4));
  assert.equal(fin.steps, 0); assert.equal(fin.reached, true);
  const done = runUntil(T, M, s, input, rng32(3)).state;
  const again = cubeStep(T, M, done, input, rng32(5));
  assert.equal(again.event, null); assert.equal(again.state, done);
  // 조건 없고 시작 등급 = 목표면 이미 달성(시도 0회)
  assert.equal(runUntil(T, M, newState("unique"), { ...hat, target: "unique" }, rng32(1)).steps, 0);
});

test("목표 등급을 넘는 등급이 나와도 조건을 만족하면 도달(등급은 목표 이상)", () => {
  // 에픽 목표 + 조건: 재설정하다 유니크로 올라도(천장 근처) 조건만 맞으면 끝난다
  const input = { ...hat, target: "epic", cond: { mode: "sum", kind: "stat", stat: "STR", min: 12 } };
  let sawHigher = false;
  const rnd = rng32(77);
  for (let i = 0; i < 2000 && !sawHigher; i++) {
    const r = runUntil(T, M, newState("epic"), input, rnd);
    assert.equal(r.reached, true);
    if (r.state.grade !== "epic") sawHigher = true;
  }
  assert.ok(sawHigher);
});

test("maxSteps 상한: 도달 못 하면 capped, 0이면 아무것도 안 한다, 천장이 없는 것처럼 같은 줄만 나오는 난수여도 안전", () => {
  const input = { ...hat, target: "legendary", cond: STR21 };
  const stuck = runUntil(T, M, newState("legendary"), input, constant(0.9999), { maxSteps: 123 });
  assert.equal(stuck.steps, 123); assert.equal(stuck.capped, true); assert.equal(stuck.reached, false);
  assert.equal(stuck.state.attempts, 123);
  assert.equal(stuck.state.meso, 123 * resetCost(M, "main", 150, "legendary"));
  const none = runUntil(T, M, newState("legendary"), input, constant(0.9999), { maxSteps: 0 });
  assert.equal(none.steps, 0); assert.equal(none.capped, true);
  assert.equal(stuck.state.log.length, LOG_MAX);
  assert.deepEqual(stuck.state.lines, stuck.state.log.at(-1).lines);
  assert.equal(conditionMet(stuck.state, input), false);
  assert.equal(conditionMet(newState("rare"), { ...hat }), null);
  assert.equal(conditionMet(newState("legendary"), input), false); // 줄이 아직 없음
});

// ---------- 막다른 길 ----------

// 윗잠 무기 Lv200: 에픽·유니크에서는 최대 HP % 6 이상이 나오지만 레전드리에서는 확률 0
const DEAD = { kind: "main", part: "무기", level: 200, from: "epic", target: "epic", cond: { mode: "sum", kind: "stat", stat: "최대 HP", min: 6 } };

test("막다른 길: 레전드리에서만 조건 확률이 0이면 그 등급이 막힌 등급이고, 입력 검사는 통과한다", () => {
  assert.equal(inputError(T, M, DEAD), null);
  assert.deepEqual(deadEndGrades(T, M, DEAD), ["legendary"]);
  assert.deepEqual(deadEndGrades(T, M, { ...DEAD, cond: null }), []);
  // 위 등급으로 오르면 가능한 등급은 막힌 것이 아니다: 모든 등급(목표 이상)에서 0이면 전부 막힘, 목표 미만 등급도 위가 가능하면 아님
  assert.deepEqual(deadEndGrades(T, M, { ...hat, from: "rare", target: "legendary", cond: STR21 }), []);
  assert.deepEqual(deadEndGrades(T, M, { ...hat, from: "legendary", target: "legendary", cond: { ...STR21, min: 999 } }), GRADES);
  const b = baselineFor(T, M, DEAD);
  assert.equal(b.attempts, Infinity);
  assert.deepEqual(b.probs.map((p) => p.prob === 0), [false, false, true]);
});

test("막다른 길: runUntil 이 deadEnd 로 즉시 돌려주고 상한까지 돌지 않는다, 이어 불러도 시도하지 않는다", () => {
  const input = { ...DEAD, deadGrades: deadEndGrades(T, M, DEAD) };
  // 난수 0.9999: 천장으로만 오른다 (에픽 42회 + 유니크 107회 → 레전드리). 조건이 먼저 만족되지 않는지는 아래에서 확인한다
  const r = runUntil(T, M, newState("epic"), input, constant(0.9999), { maxSteps: 1e6 });
  assert.equal(r.deadEnd, true); assert.equal(r.reached, false); assert.equal(r.capped, false);
  assert.equal(r.state.grade, "legendary");
  assert.equal(r.steps, M.tier.main.epic.ceiling + M.tier.main.unique.ceiling);
  assert.equal(isDeadEnd(r.state, input), true);
  const again = runUntil(T, M, r.state, input, constant(0.9999), { maxSteps: 1e6 });
  assert.equal(again.steps, 0); assert.equal(again.deadEnd, true);
  // deadGrades 를 안 넣어도 runUntil 이 스스로 계산한다
  assert.equal(runUntil(T, M, newState("epic"), DEAD, constant(0.9999)).deadEnd, true);
  // 막다른 길이 아닌 입력은 deadEnd 가 false (도달·상한)
  const ok = runUntil(T, M, newState("legendary"), { ...hat, target: "legendary", cond: STR21 }, constant(0.9999), { maxSteps: 50 });
  assert.equal(ok.deadEnd, false); assert.equal(ok.capped, true);
  assert.equal(isDeadEnd(newState("legendary"), { ...hat, target: "legendary", cond: STR21, deadGrades: [] }), false);
  assert.equal(isDeadEnd(newState("legendary"), hat), false);
});

test("막다른 길: 많은 시도 중 조건을 먼저 만족하거나 막다른 길로 끝난다 (둘 중 하나로 반드시 멈춤)", () => {
  // 상승이 빠른 메타(확률 0.3·천장 5)라 레전드리로 올라가 막히는 경우가 자주 생긴다
  const QUICK = { ...M, tier: { ...M.tier, main: { rare: { rate: 0.3, ceiling: 5 }, epic: { rate: 0.3, ceiling: 5 }, unique: { rate: 0.3, ceiling: 5 } } } };
  const input = { ...DEAD, deadGrades: deadEndGrades(T, QUICK, DEAD) }, rnd = rng32(6);
  let reached = 0, dead = 0;
  for (let i = 0; i < 200; i++) {
    const r = runUntil(T, QUICK, newState("epic"), input, rnd, { maxSteps: 1e6 });
    assert.equal(r.reached !== r.deadEnd, true);
    assert.equal(r.capped, false);
    if (r.reached) { reached++; assert.notEqual(r.state.grade, "legendary"); } else { dead++; assert.equal(r.state.grade, "legendary"); }
  }
  assert.ok(reached > 20 && dead > 20, `${reached}/${dead}`);
});

// ---------- 입력 검사 ----------

test("입력 검사: 문제마다 이유 문자열, 정상이면 null", () => {
  const ok = { ...hat, from: "epic", target: "legendary", cond: null };
  assert.equal(inputError(T, M, ok), null);
  assert.equal(inputError(T, M, { ...ok, cond: STR21 }), null);
  assert.equal(inputError(T, M, { ...ok, from: "legendary", cond: STR21 }), null);
  assert.match(inputError(T, M, null), /큐브 종류/);
  assert.match(inputError(T, M, { ...ok, kind: "red" }), /큐브 종류/);
  assert.match(inputError(T, M, { ...ok, part: "없는부위" }), /없는부위 부위는 잠재능력 확률표가 없습니다/);
  assert.match(inputError(T, M, { ...ok, part: undefined }), /확률표가 없습니다/);
  assert.match(inputError(T, M, { ...ok, level: 0 }), /장비 레벨/);
  assert.match(inputError(T, M, { ...ok, level: 150.5 }), /장비 레벨/);
  assert.match(inputError(T, M, { ...ok, level: NaN }), /장비 레벨/);
  assert.match(inputError(T, M, { ...ok, level: "150" }), /장비 레벨/);
  assert.match(inputError(T, M, { ...ok, level: 200 }), /Lv\.200 모자의 잠재능력 에픽 확률표가 없습니다\. 표가 있는 레벨: 150, 250/);
  assert.match(inputError(T, M, { ...ok, from: "diamond" }), /시작 등급/);
  assert.match(inputError(T, M, { ...ok, target: "mythic" }), /목표 등급이 올바르지/);
  assert.match(inputError(T, M, { ...ok, from: "unique", target: "epic" }), /목표 등급은 시작 등급 이상/);
  assert.match(inputError(T, M, { ...ok, from: "unique", target: "unique" }), /옵션 조건을 지정/);
  assert.equal(inputError(T, M, { ...ok, from: "unique", target: "unique", cond: STR21 }), null);
  assert.match(inputError(T, M, { ...ok, cond: { ...STR21, min: NaN } }), /기준값/);
  assert.match(inputError(T, M, { ...ok, cond: { ...STR21, min: 0 } }), /기준값/);
  assert.match(inputError(T, M, { ...ok, cond: { mode: "sum", kind: "bogus", min: 3 } }), /종류가 올바르지/);
  assert.match(inputError(T, M, { ...ok, cond: { mode: "lines", kinds: [], min: 1 } }), /종류가 올바르지/);
  assert.match(inputError(T, M, { ...ok, cond: { mode: "x", min: 1 } }), /종류가 올바르지/);
  assert.match(inputError(T, M, { ...ok, cond: 5 }), /조건이 올바르지/);
  assert.match(inputError(T, M, { ...ok, cond: { ...STR21, min: 999 } }), /나올 수 없는 옵션 조건/);
  // 표가 없는 에디셔널 조합
  const noAddi = T.parts["기계 심장"] != null && availableLevels(T, "additional", "기계 심장").length === 0;
  if (noAddi) assert.match(inputError(T, M, { ...ok, kind: "additional", part: "기계 심장", level: 100 }), /표가 없습니다/);
  // step·runUntil 은 잘못된 입력에 RangeError
  assert.throws(() => cubeStep(T, M, newState("epic"), { ...hat, level: 200 }, constant(0)), RangeError);
  assert.throws(() => cubeStep(T, M, newState("epic"), { ...hat, kind: "x" }, constant(0)), /큐브 종류/);
  assert.throws(() => runUntil(T, M, newState("epic"), { ...hat, target: "x" }, constant(0)), /목표 등급/);
  assert.throws(() => runUntil(T, M, newState("epic"), { ...hat }, constant(0)), /목표 등급/);
  assert.throws(() => cubeStep(T, M, newState("bogus"), hat, constant(0)), /시작 등급/);
  // 비용·확률 메타가 빠진 경우
  assert.match(inputError(T, { ...M, cost: {} }, ok), /비용표/);
  assert.match(inputError(T, { ...M, tier: { main: {} } }, ok), /등급 상승 확률/);
  assert.equal(condError(null), null);
});

test("부위·레벨 목록: 표가 있는 부위만, 레벨은 모든 등급 표가 있는 값만", () => {
  assert.ok(partNames(T).includes("모자"));
  assert.ok(partNames(T).length >= 10);
  assert.deepEqual(availableLevels(T, "main", "모자"), [150, 250]);
  assert.deepEqual(availableLevels(T, "main", "없는부위"), []);
  assert.deepEqual(availableLevels(undefined, "main", "모자"), []);
  assert.deepEqual(partNames(undefined), []);
  // 250 넘는 레벨은 250 표를 쓴다 (tableFor 와 같은 규칙)
  assert.equal(inputError(T, M, { ...hat, level: 300, from: "epic", target: "legendary" }), null);
  const s = cubeStep(T, M, newState("legendary"), { ...hat, level: 300 }, rng32(1)).state;
  assert.equal(s.meso, resetCost(M, "main", 300, "legendary"));
});

test("contributes: 조건이 보는 옵션만 기여 줄로 센다", () => {
  assert.equal(contributes(STR21, "STR +12%"), true);
  assert.equal(contributes(STR21, "올스탯 +9%"), true);
  assert.equal(contributes(STR21, "DEX +12%"), false);
  assert.equal(contributes(null, "STR +12%"), false);
  const wse = { mode: "lines", kinds: ["atk", "boss", "ied"], atk: "공격력", min: 2 };
  assert.equal(contributes(wse, "보스 몬스터 데미지 +40%"), true);
  assert.equal(contributes(wse, "크리티컬 데미지 +8%"), false);
});

// ---------- 통계 ----------

test("통계: 많은 시행의 평균 시도 수·메소가 baselineFor(정확한 기댓값)와 맞는다 (표준오차 4배 이내)", () => {
  // 시행 수는 시간(파일 전체 8초 이하)과 검출력의 절충이다. 시드를 고정하므로 결과는 결정적이다.
  // 기대값은 시뮬과 같은 규칙의 (등급, 천장 카운터) 점화식이라 "등급이 오르는 순간의 줄", "목표 등급을 넘어 오르는 경우"도 정확히 반영한다.
  // 첫 케이스는 상승이 빠른 메타(확률 0.6·천장 4)와 확률이 높은 조건이라 SE 가 작아, 오르는 순간의 줄을 빼먹으면(평균 1회 차이) 바로 실패한다.
  const FAST = { ...M, tier: { ...M.tier, main: { ...M.tier.main, unique: { rate: 0.6, ceiling: 4 } } } };
  const stat = (min) => ({ mode: "sum", kind: "stat", stat: "STR", min });
  const cases = [
    { name: "윗잠 유니크→레전드리 + 주스탯 12% (빠른 상승 메타)", meta: FAST, input: { ...hat, from: "unique", target: "legendary", cond: stat(12) }, runs: 4000, seed: 2024 },
    { name: "윗잠 에픽→에픽 + 주스탯 12% (목표보다 위 등급으로 오를 수 있음)", input: { ...hat, from: "epic", target: "epic", cond: stat(12) }, runs: 1600, seed: 2029 },
    { name: "윗잠 유니크→유니크 + 주스탯 18% (레전드리로 오를 수 있음)", input: { ...hat, from: "unique", target: "unique", cond: stat(18) }, runs: 1600, seed: 2030 },
    { name: "윗잠 레전드리 유지 + 주스탯 21%", input: { ...hat, from: "legendary", target: "legendary", cond: STR21 }, runs: 2600, seed: 2026 },
    { name: "윗잠 레어→유니크 (등급만)", input: { ...hat, from: "rare", target: "unique", cond: null }, runs: 2400, seed: 2028 },
    { name: "에디 무기 Lv200 레전드리 유지 + 공격력 12%", input: { kind: "additional", part: "무기", level: 200, from: "legendary", target: "legendary", cond: { mode: "sum", kind: "atk", atk: "공격력", min: 12 } }, runs: 3000, seed: 2027 },
    { name: "윗잠 유니크→레전드리 + 주스탯 21%", input: { ...hat, from: "unique", target: "legendary", cond: STR21 }, runs: 1000, seed: 2025 },
  ];
  const report = [];
  for (const { name, input, runs, seed, meta = M } of cases) {
    assert.equal(inputError(T, meta, input), null, name);
    const b = baselineFor(T, meta, input), rnd = rng32(seed);
    let sa = 0, sa2 = 0, sm = 0, sm2 = 0;
    for (let i = 0; i < runs; i++) {
      const s = runUntil(T, meta, newState(input.from), input, rnd, { maxSteps: 1e7 }).state;
      sa += s.attempts; sa2 += s.attempts ** 2; sm += s.meso; sm2 += s.meso ** 2;
    }
    const ma = sa / runs, mm = sm / runs;
    const seA = Math.sqrt(Math.max(0, sa2 / runs - ma * ma) / runs), seM = Math.sqrt(Math.max(0, sm2 / runs - mm * mm) / runs);
    report.push(`${name}: 시도 ${ma.toFixed(2)} vs ${b.attempts.toFixed(2)} (SE ${seA.toFixed(2)}, ${((ma - b.attempts) / seA).toFixed(1)}SE), 메소 ${(mm / 1e6).toFixed(1)}M vs ${(b.meso / 1e6).toFixed(1)}M (SE ${(seM / 1e6).toFixed(1)}M, ${((mm - b.meso) / seM).toFixed(1)}SE)`);
    assert.ok(Math.abs(ma - b.attempts) <= 4 * seA, `${name}: 시도 수 ${ma} vs ${b.attempts} (SE ${seA})`);
    assert.ok(Math.abs(mm - b.meso) <= 4 * seM, `${name}: 메소 ${mm} vs ${b.meso} (SE ${seM})`);
  }
  if (process.env.SIMCUBE_REPORT) console.log(report.join("\n"));
});

test("통계: 등급 상승 시도 수의 평균은 tierAttempts, 천장 횟수를 넘지 않는다", () => {
  const rnd = rng32(11), runs = 1500;
  for (const kind of ["main", "additional"]) {
    const t = M.tier[kind].epic, input = { kind, part: "모자", level: 150, target: "unique" };
    let sum = 0, sum2 = 0, max = 0;
    for (let i = 0; i < runs; i++) {
      const a = runUntil(T, M, newState("epic"), input, rnd).state.attempts;
      sum += a; sum2 += a * a; max = Math.max(max, a);
    }
    const mean = sum / runs, se = Math.sqrt(Math.max(0, sum2 / runs - mean * mean) / runs);
    assert.ok(max <= t.ceiling, `${kind}: 최대 ${max} > 천장 ${t.ceiling}`);
    assert.ok(Math.abs(mean - tierAttempts(t.rate, t.ceiling)) <= 4 * se, `${kind}: ${mean} vs ${tierAttempts(t.rate, t.ceiling)} (SE ${se})`);
  }
});

test("baselineFor(점화식): 조건이 없으면 tierAttempts 의 합과 시도당 비용의 곱의 합과 같다", () => {
  for (const [kind, from, target] of [["main", "rare", "unique"], ["main", "epic", "legendary"], ["additional", "rare", "legendary"], ["additional", "unique", "unique"]]) {
    if (from === target) continue;
    const b = baselineFor(T, M, { kind, part: "모자", level: 150, from, target, cond: null });
    let a = 0, m = 0;
    for (let g = GRADES.indexOf(from); g < GRADES.indexOf(target); g++) {
      const t = M.tier[kind][GRADES[g]], n = tierAttempts(t.rate, t.ceiling);
      a += n; m += n * resetCost(M, kind, 150, GRADES[g]);
    }
    assert.ok(Math.abs(b.attempts - a) < 1e-9 * a, `${kind} ${from}→${target}: ${b.attempts} vs ${a}`);
    assert.ok(Math.abs(b.meso - m) < 1e-9 * m);
    assert.equal(b.probs, null);
  }
});

test("baselineFor(점화식): 레전드리만이면 1/p, 비용/p, 불가능하면 Infinity", () => {
  const p = conditionProbability(tableFor(T, "main", "legendary", T.parts["모자"], 150), makePredicate(STR21), M.exclusive);
  const b = baselineFor(T, M, { ...hat, from: "legendary", target: "legendary", cond: STR21 });
  assert.ok(Math.abs(b.attempts - 1 / p) < 1e-9);
  assert.ok(Math.abs(b.meso - resetCost(M, "main", 150, "legendary") / p) < 1e-3);
  assert.deepEqual(b.probs, [{ grade: "legendary", prob: p }]);
  const none = baselineFor(T, M, { ...hat, from: "legendary", target: "legendary", cond: { ...STR21, min: 999 } });
  assert.equal(none.attempts, Infinity); assert.equal(none.meso, Infinity);
  // 목표 등급까지 오른 뒤 끝낼 수 없으면 오를 수 있는 한 평균이 무한이다
  assert.equal(baselineFor(T, M, { ...hat, from: "unique", target: "legendary", cond: { ...STR21, min: 999 } }).attempts, Infinity);
});

test("baselineFor(점화식): 손으로 푼 작은 경우와 같다 (항상 오르는 메타, 천장 없는 메타)", () => {
  const ALWAYS = { ...M, tier: { main: { rare: { rate: 0.5, ceiling: 1 }, epic: { rate: 0.5, ceiling: 1 }, unique: { rate: 0.5, ceiling: 1 } }, additional: M.tier.additional } };
  const cost = (g) => resetCost(M, "main", 150, g);
  const nocond = baselineFor(T, ALWAYS, { ...hat, from: "rare", target: "legendary", cond: null });
  assert.equal(nocond.attempts, 3);
  assert.equal(nocond.meso, cost("rare") + cost("epic") + cost("unique"));
  // 에픽→에픽 + 조건: 첫 시도에 반드시 유니크로 오르고, 조건이 안 되면 다음 시도에 레전드리로 올라 거기서 1/pL
  const cp = (g) => conditionProbability(tableFor(T, "main", g, T.parts["모자"], 150), makePredicate(STR21), M.exclusive);
  const [pU, pL] = [cp("unique"), cp("legendary")];
  const b = baselineFor(T, ALWAYS, { ...hat, from: "epic", target: "epic", cond: STR21 });
  const wantA = 1 + (1 - pU) * (1 + (1 - pL) / pL);
  const wantM = cost("epic") + (1 - pU) * (cost("unique") + (1 - pL) * cost("legendary") / pL);
  assert.ok(Math.abs(b.attempts - wantA) < 1e-9 * wantA, `${b.attempts} vs ${wantA}`);
  assert.ok(Math.abs(b.meso - wantM) < 1e-9 * wantM);
  assert.deepEqual(b.probs.map((x) => x.grade), ["epic", "unique", "legendary"]);
  // 천장 없는 메타(ceiling 0): 상승 확률 0.5 → 레어→에픽 평균 2회
  const NOCEIL = { ...M, tier: { ...M.tier, main: { ...M.tier.main, rare: { rate: 0.5, ceiling: 0 } } } };
  assert.ok(Math.abs(baselineFor(T, NOCEIL, { ...hat, from: "rare", target: "epic", cond: null }).attempts - 2) < 1e-12);
  const sim = (() => { let n = 0; const rnd = rng32(8); for (let i = 0; i < 4000; i++) n += runUntil(T, NOCEIL, newState("rare"), { ...hat, target: "epic" }, rnd).state.attempts; return n / 4000; })();
  assert.ok(Math.abs(sim - 2) < 0.1, `${sim}`);
});

// ---------- 표시 조각 ----------

const ko = M.grade_names;
const fmtMeso = fmtNum;
const form = { ...DEFAULT_INPUT, cond: "stat", min: 21 };

test("정리·변환: 저장값은 허용 목록으로 걸러지고 폼은 계산 입력으로 바뀐다", () => {
  assert.deepEqual(normalizeInput(undefined, T), DEFAULT_INPUT);
  assert.deepEqual(normalizeInput("x", T), DEFAULT_INPUT);
  const n = normalizeInput({ kind: "red", part: "<b>", level: "150", from: "mythic", target: "unique", cond: "evil", stat: "DEX", atk: "마력", min: 2.5 }, T);
  assert.deepEqual(n, { ...DEFAULT_INPUT, target: "unique", stat: "DEX", atk: "마력" });
  assert.equal(normalizeInput({ kind: "additional", part: "무기", level: 200, min: 30, cond: "boss" }, T).part, "무기");
  // 레벨은 그 종류·부위에서 확률표가 있는 값만: 없으면 목록의 첫 값
  assert.equal(normalizeInput({ part: "무기", level: 200 }, T).level, 200);
  assert.equal(normalizeInput({ part: "무기", level: 250 }, T).level, 150);
  assert.equal(normalizeInput({ part: "신발", level: 999 }, T).level, 100);
  assert.equal(normalizeInput({ part: "신발", level: "160" }, T).level, 100);
  assert.equal(normalizeInput({ part: "<b>", level: 250 }, T).level, 250);               // 부위가 기본값(모자)이면 모자의 목록
  const T3 = { ...T, index: Object.fromEntries(Object.entries(T.index).filter(([k]) => !k.startsWith("additional|") || !k.includes("|20|"))) };
  assert.equal(normalizeInput({ kind: "additional", part: "기계 심장", level: 100 }, T3).level, DEFAULT_INPUT.level); // 목록이 비면 기본값
  assert.equal(toCalcInput(DEFAULT_INPUT).cond, null);
  assert.deepEqual(toCalcInput({ ...DEFAULT_INPUT, cond: "stat", stat: "INT", min: 21 }).cond, { mode: "sum", kind: "stat", stat: "INT", min: 21 });
  assert.deepEqual(toCalcInput({ ...DEFAULT_INPUT, cond: "wse", atk: "마력", min: 2 }).cond, { mode: "lines", kinds: ["atk", "boss", "ied"], atk: "마력", min: 2 });
});

test("상태·누적·비교 타일, 기록 줄", () => {
  const cin = toCalcInput(form);
  const s0 = statusItems(M, form, cin, newState("unique"));
  assert.deepEqual(s0.map((t) => t.label), ["현재 등급", "천장까지 남은 횟수", "다음 1회 비용", "옵션 조건"]);
  assert.equal(s0[0].value, "유니크"); assert.match(s0[0].note, /목표 레전드리 \+ STR 주스탯 % 합계 21% 이상/); assert.equal(s0[0].tone, "");
  assert.equal(s0[1].value, `${M.tier.main.unique.ceiling}회`);
  assert.equal(s0[1].note, "상승 확률 1.4% · 천장 107회");
  assert.equal(statusItems(M, form, cin, newState("epic"))[1].note, "상승 확률 3.5% · 천장 42회");
  assert.equal(statusItems(M, form, cin, newState("rare"))[1].note, "상승 확률 15% · 천장 10회");
  assert.equal(statusItems(M, { ...form, kind: "additional" }, toCalcInput({ ...form, kind: "additional" }), newState("unique"))[1].note, "상승 확률 0.7% · 천장 214회");
  assert.equal(s0[2].value, `${fmtMeso(resetCost(M, "main", 150, "unique"))} 메소`);
  assert.equal(s0[3].value, "시도 전");
  const near = { ...newState("unique"), pity: M.tier.main.unique.ceiling - 1 };
  assert.equal(statusItems(M, form, cin, near)[1].value, "1회"); assert.match(statusItems(M, form, cin, near)[1].note, /확정 상승/);
  // 레전드리 + 조건 만족 → hi
  const done = { ...newState("legendary"), attempts: 3, lines: ["STR +12%", "STR +9%", "DEX +9%"] };
  const sd = statusItems(M, form, cin, done);
  assert.equal(sd[0].tone, "hi"); assert.equal(sd[0].note, "목표 도달");
  assert.equal(sd[1].value, "최고 등급");
  assert.equal(sd.at(-1).value, "만족"); assert.equal(sd.at(-1).tone, "hi");
  const notYet = { ...done, lines: ["STR +12%", "DEX +9%", "LUK +9%"] };
  assert.equal(statusItems(M, form, cin, notYet).at(-1).value, "불만족");
  assert.equal(statusItems(M, form, cin, notYet)[0].tone, "");
  // 조건 없음 → 조건 타일 없음
  assert.equal(statusItems(M, DEFAULT_INPUT, toCalcInput(DEFAULT_INPUT), newState("epic")).length, 3);

  const total = totalItems({ ...newState("epic"), attempts: 1234, meso: 5e7, tierUps: 2 });
  assert.deepEqual(total.map((t) => t.value), ["1,234회", `${fmtMeso(5e7)} 메소`, "2회"]);

  const baseline = baselineFor(T, M, cin);
  const c0 = compareItems(M, baseline, newState("unique"), cin);
  assert.deepEqual(c0.map((t) => t.label), ["조건 1회 확률", "평균 시도 수", "이번 시도 수", "평균 메소", "이번 누적 메소"]);
  assert.equal(c0[2].note, "아직 시도 전");
  assert.equal(c0[0].note, "레전드리 기준");
  const fast = { ...done, attempts: Math.floor(baseline.attempts / 2), meso: baseline.meso / 2 };
  assert.equal(compareItems(M, baseline, fast, cin)[4].tone, "hi");
  const slow = { ...done, attempts: Math.ceil(baseline.attempts * 3), meso: baseline.meso * 3 };
  assert.equal(compareItems(M, baseline, slow, cin)[4].tone, "warn");
  assert.match(compareItems(M, baseline, slow, cin)[4].note, /평균의 3\.00배/);
  assert.equal(compareItems(M, baseline, { ...notYet, attempts: 5, meso: 1e9 }, cin)[4].tone, ""); // 진행 중이면 판정하지 않음
  assert.deepEqual(compareItems(M, null, newState("epic"), cin), []);
  // 끝낼 수 없는 조건은 타일 대신 안내 한 줄
  const never = baselineFor(T, M, { ...toCalcInput(form), from: "legendary", target: "legendary", cond: { ...STR21, min: 999 } });
  assert.deepEqual(compareItems(M, never, newState("legendary"), cin), []);
  assert.match(compareNote(never, M), /평균을 계산할 수 없습니다\(나올 수 없는 조건\)/);
  assert.equal(compareNote(baseline, M), ""); assert.equal(compareNote(null, M), "");
  // 일부 등급만 확률 0이면 그 등급 이름을 넣은 문구, 모든 등급이 0이면 원래 문구
  assert.equal(compareNote(baselineFor(T, M, DEAD), M), "레전드리로 오르면 이 조건이 나오지 않아 끝나지 않을 수 있어 평균을 계산할 수 없습니다.");
  assert.match(compareNote(never, M), /^이 조건은 평균을 계산할 수 없습니다\(나올 수 없는 조건\)\.$/);
  assert.deepEqual(compareItems(M, baselineFor(T, M, DEAD), newState("epic"), toCalcInput(DEAD)), []);
  // 조건 확률은 목표 등급부터 위 등급까지 보조 줄로
  const eb = baselineFor(T, M, { ...hat, from: "epic", target: "epic", cond: { mode: "sum", kind: "stat", stat: "STR", min: 12 } });
  const ec = compareItems(M, eb, newState("epic"), toCalcInput({ ...form, from: "epic", target: "epic", min: 12 }))[0];
  assert.equal(ec.value, pctText(eb.probs[0].prob));
  assert.equal(ec.note, `에픽 기준 · 유니크 ${pctText(eb.probs[1].prob)} · 레전드리 ${pctText(eb.probs[2].prob)}`);
  // 확률 표기: 끝의 0을 뗀다
  assert.equal(pctText(0.035), "3.5%"); assert.equal(pctText(0.15), "15%"); assert.equal(pctText(0.007), "0.7%");
  assert.equal(pctText(1), "100%"); assert.equal(pctText(0), "0%"); assert.equal(pctText(0.00615), "0.615%"); assert.equal(pctText(0.0000291), "0.0029%");

  assert.equal(logLine(M, { from: "unique", to: "legendary", tierUp: true, ceilingHit: false, lines: ["보스 몬스터 데미지 +40%", "공격력 +12%", "크리티컬 데미지 +8%"] }),
    "유니크 → 레전드리 ↑ · 보스 몬스터 데미지 +40% / 공격력 +12% / 크리티컬 데미지 +8%");
  assert.equal(logLine(M, { from: "unique", to: "legendary", tierUp: true, ceilingHit: true, lines: ["a", "b", "c"] }), "유니크 → 레전드리 ↑ (천장) · a / b / c");
  assert.equal(logLine(M, { from: "epic", to: "epic", tierUp: false, ceilingHit: false, lines: ["a", "b", "c"] }), "에픽 · a / b / c");
});

// ---------- 화면 (가짜 DOM) ----------

function setup({ stored, random, chunk, autoCap } = {}) {
  const doc = fakeDocument();
  const values = new Map(stored ? [[`maple-tracker:${KEY}`, JSON.stringify(stored)]] : []);
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const outNames = ["msg", "status", "lines", "total", "compare", "cmpnote", "log"];
  const out = Object.fromEntries(outNames.map((n) => [n, doc.createElement(n === "log" ? "ol" : n === "lines" ? "ul" : "div")]));
  const field = (value) => ({ value: String(value) });
  const d = { ...DEFAULT_INPUT, ...(stored ?? {}) };
  const inputs = Object.fromEntries(["kind", "part", "from", "target", "cond", "stat", "atk", "min"].map((n) => [n, field(d[n])]));
  inputs.level = doc.createElement("select");       // 레벨은 select: change() 가 option 을 다시 채운다
  inputs.level.value = String(d.level);
  const stop = { hidden: true };
  const listeners = { click: [], change: [] };
  const lookup = new Map();
  for (const [n, el] of Object.entries(out)) lookup.set(`[data-sim-out="cube:${n}"]`, el);
  for (const [n, el] of Object.entries(inputs)) lookup.set(`[data-sim-in="cube:${n}"]`, el);
  lookup.set('[data-sim-act="cube:stop"]', stop);
  const root = {
    ownerDocument: doc, innerHTML: "",
    querySelector: (sel) => lookup.get(sel) ?? null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => listeners[t].push(fn),
    removeEventListener: (t, fn) => { listeners[t] = listeners[t].filter((f) => f !== fn); },
  };
  const queue = [];
  const ctx = { rules: { starforce: SF, potential: T, potentialMeta: M }, events: [], storage, random: random ?? rng32(11), schedule: (fn) => queue.push(fn), chunk, autoCap };
  const target = (act, kind = "act") => ({ closest: (sel) => (sel === `[data-sim-${kind}]` ? { dataset: kind === "act" ? { simAct: act } : { simIn: act } } : null) });
  const fire = (type, t) => listeners[type].forEach((fn) => fn({ target: t }));
  const click = (act) => fire("click", target(`cube:${act}`));
  const change = (name) => fire("change", target(`cube:${name}`, "in"));
  const flush = (limit = 5000) => { let n = 0; while (queue.length && n++ < limit) queue.shift()(); return n; };
  return { root, ctx, out, inputs, stop, listeners, queue, values, click, change, flush, render: () => renderSimTab(root, ctx), html: (n) => innerHtml(out[n]) };
}

const savedOf = (s) => JSON.parse(s.values.get(`maple-tracker:${KEY}`));

test("탭 HTML: 카드·버튼·입력이 그려지고 저장값은 이스케이프·검증된다", () => {
  const s = setup({ stored: { kind: "additional", part: '"><img src=x onerror=1>', level: '"><script>1</script>', from: "unique", target: "<b>", cond: "boss", stat: "LUK", min: 30 } });
  s.render();
  const h = s.root.innerHTML;
  assert.match(h, /<div class="toolpane" id="tool-cube"><div class="card"><h2>잠재능력·에디셔널 큐브<\/h2>/);
  assert.match(h, /<h2>잠재능력·에디셔널 큐브<\/h2>/);
  for (const act of ["step", "auto", "stop", "reset"]) assert.match(h, new RegExp(`data-sim-act="cube:${act}"`));
  assert.match(h, /1회 재설정/); assert.match(h, /조건까지 자동/); assert.match(h, /초기화/);
  assert.doesNotMatch(h, /<img|<script/);
  assert.match(h, /<select data-sim-in="cube:level"><option value="150" selected>Lv\.150<\/option><option value="250">Lv\.250<\/option><\/select>/); // 잘못된 레벨은 목록의 첫 값
  assert.doesNotMatch(h, /<input[^>]*cube:level/);
  assert.match(h, /data-sim-in="cube:min"[^>]*value="30"/);
  assert.match(h, /<option value="additional" selected>/);
  assert.match(h, /<option value="모자" selected>/);                                   // 허용 목록 밖 부위는 기본값
  assert.match(h, /<option value="unique" selected>유니크<\/option>/);
  assert.match(h, /<option value="legendary" selected>레전드리<\/option>/);            // 잘못된 목표 등급은 기본값
  assert.match(h, /<option value="boss" selected>/);
  assert.match(h, /<option value="LUK" selected>/);
  assert.match(h, /확률표는 공식 확률 검색에서 받은 부위·레벨만 있습니다\(<code>python -m collector\.fetch_potential<\/code>로 추가\)/);
  // 스타포스 카드도 같은 탭에 함께 그려진다
  assert.match(h, /id="tool-sf"/);
});

test("확률표가 없으면 카드는 안내만 보이고 아무 동작도 하지 않는다", () => {
  const s = setup();
  s.ctx.rules = { starforce: SF };
  s.render();
  assert.match(s.root.innerHTML, /잠재능력 확률표를 불러오지 못해/);
  s.click("step"); s.change("level");
  assert.equal(s.out.log.children.length, 0);
});

test("처음 그린 화면: 상태·비교가 나오고 기록·줄은 비어 있다", () => {
  const s = setup();
  s.render();
  assert.match(s.html("status"), /<span>현재 등급<\/span><b>에픽<\/b><i>목표 레전드리<\/i>/);
  assert.match(s.html("status"), /<span>천장까지 남은 횟수<\/span><b>42회<\/b>/);
  assert.match(s.html("status"), /<span>다음 1회 비용<\/span>/);
  assert.match(s.html("total"), /<span>시도 수<\/span><b>0회<\/b>/);
  assert.match(s.html("compare"), /<span>평균 메소<\/span>/);
  assert.match(s.html("compare"), /아직 시도 전/);
  assert.equal(s.out.lines.children.length, 0);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.stop.hidden, true);
  assert.equal(s.out.msg.textContent, "");
});

test("[1회 재설정]: 줄·누적·기록에 반영되고 [초기화]로 돌아간다", () => {
  const s = setup({ stored: { cond: "stat", min: 21, from: "unique" } });
  s.render();
  s.click("step");
  assert.match(s.html("total"), /<span>시도 수<\/span><b>1회<\/b>/);
  assert.equal(s.out.lines.children.length, 3);
  assert.equal(s.out.log.children.length, 1);
  assert.match(s.out.log.children[0].textContent, /^(유니크|레전드리)/);
  assert.match(s.html("status"), /<span>옵션 조건<\/span><b>(만족|불만족)<\/b>/);
  s.click("step"); s.click("step");
  assert.equal(s.out.log.children.length, 3);
  s.click("reset");
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.equal(s.out.log.children.length, 0); assert.equal(s.out.lines.children.length, 0);
  assert.equal(s.out.msg.textContent, "초기화했습니다.");
  assert.match(s.html("status"), /<b>유니크<\/b>/);
});

test("세 줄·기록은 textContent 로만 들어가고(HTML 해석 없음) 조건에 기여하는 줄에만 표시가 붙는다", () => {
  const evil = "크리티컬 데미지 +8%<img src=x>";
  const T2 = { ...T, tables: { ...T.tables } };
  const key = T.index["main|legendary|6|150"];
  T2.tables[key] = T.tables[key].map(() => [[evil, 0.5], ["STR +12%", 0.5]]);
  const xs = [0, 0.9, 0.9];                       // 첫 줄은 evil, 나머지 두 줄은 STR +12%
  const s = setup({ random: () => xs.shift(), stored: { from: "legendary", cond: "stat", min: 21 } });
  s.ctx.rules = { starforce: SF, potential: T2, potentialMeta: M };
  s.render();
  s.click("step");
  assert.deepEqual(s.out.lines.children.map((li) => li.textContent), [evil, "▶ STR +12%", "▶ STR +12%"]);
  assert.doesNotMatch(s.html("lines"), /<img/);               // 이스케이프된 텍스트만
  assert.match(s.html("lines"), /&lt;img src=x&gt;/);
  assert.match(s.out.log.children[0].textContent, /<img/);
  assert.match(s.html("status"), /<div class="hi"><span>옵션 조건<\/span><b>만족<\/b>/); // 12 + 12 = 24 >= 21
});

test("[조건까지 자동]: 청크로 나눠 실행해 목표에서 멈추고 안내한다", () => {
  const s = setup({ stored: { from: "unique", cond: "stat", min: 21 } });
  s.render();
  s.click("auto");
  assert.equal(s.stop.hidden, false);
  assert.equal(s.queue.length, 1);
  s.click("auto"); // 실행 중 다시 눌러도 중복 예약 없음
  assert.equal(s.queue.length, 1);
  s.flush();
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /^목표 도달/);
  assert.match(s.html("status"), /<div class="hi"><span>현재 등급<\/span><b>레전드리<\/b>/);
  assert.match(s.html("status"), /<div class="hi"><span>옵션 조건<\/span><b>만족<\/b>/);
  assert.ok(s.out.log.children.length > 0 && s.out.log.children.length <= LOG_MAX);
  assert.ok(s.out.lines.children.some((li) => li.textContent.startsWith("▶ ")));
  s.click("step"); // 도달 후에는 더 시도하지 않음
  assert.match(s.out.msg.textContent, /이미 목표에 도달/);
});

test("자동 실행 상한 기본값은 청크 2,000회·상한 1,000,000회", () => {
  assert.equal(CHUNK, 2000); assert.equal(AUTO_CAP, 1e6);
});

test("자동 실행 상한: 1회 호출은 상한에서 멈추고 안내하며 다시 누르면 이어서 한다 (작은 상한을 주입)", () => {
  const s = setup({ random: constant(0.9999), chunk: 2000, autoCap: 5000, stored: { from: "legendary", cond: "stat", min: 21 } });
  s.render();
  s.click("auto");
  const ticks = s.flush(10000);
  assert.equal(ticks, 3);                                   // 2,000 + 2,000 + 1,000
  assert.match(s.out.msg.textContent, /안전 상한 5,000회/);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.html("total"), /<b>5,000회<\/b>/);
  assert.equal(s.stop.hidden, true);
  s.click("auto");
  s.queue.shift()();                                        // 다시 누르면 이어서 진행
  assert.match(s.html("total"), /<b>7,000회<\/b>/);
  assert.equal(s.stop.hidden, false);
});

test("[중지]: 예약된 청크가 더 돌지 않는다", () => {
  const s = setup({ random: constant(0.9999), chunk: 300, autoCap: 5000, stored: { from: "legendary", cond: "stat", min: 21 } });
  s.render();
  s.click("auto");
  s.queue.shift()(); // 첫 청크만 실행
  assert.match(s.html("total"), /<b>300회<\/b>/);
  s.click("stop");
  assert.equal(s.stop.hidden, true);
  assert.match(s.out.msg.textContent, /중지했습니다/);
  s.flush();
  assert.match(s.html("total"), /<b>300회<\/b>/);
});

test("입력을 바꾸면 저장하고 처음부터 다시 시작한다, 잘못된 입력은 이유만 보이고 동작하지 않는다", () => {
  const s = setup();
  s.render();
  s.click("step"); s.click("step");
  s.inputs.cond.value = "stat"; s.inputs.min.value = "21"; s.inputs.from.value = "unique";
  s.change("cond");
  assert.deepEqual(savedOf(s), { kind: "main", part: "모자", level: 150, from: "unique", target: "legendary", cond: "stat", stat: "STR", atk: "공격력", min: 21 });
  assert.match(s.html("total"), /<b>0회<\/b>/);
  assert.match(s.html("status"), /<b>유니크<\/b>/);
  assert.match(s.out.msg.textContent, /처음부터 다시 시작/);
  assert.equal(s.out.log.children.length, 0);
  assert.deepEqual(s.inputs.level.children.map((o) => o.value), ["150", "250"]);

  // 레벨은 select 라 목록 밖 값(조작된 폼)은 첫 값이 된다
  s.inputs.level.value = "200";
  s.change("level");
  assert.equal(s.out.msg.className, "muted");
  assert.equal(s.inputs.level.value, "150");
  assert.equal(savedOf(s).level, 150);

  s.inputs.min.value = "";
  s.change("min");
  assert.equal(s.out.msg.className, "err");
  assert.match(s.out.msg.textContent, /기준값/);
  assert.equal(s.out.status.children.length, 0);
  s.click("step"); s.click("auto");
  assert.equal(s.queue.length, 0);
  assert.equal(s.out.log.children.length, 0); assert.equal(s.out.lines.children.length, 0);
  s.inputs.min.value = "999";
  s.change("min");
  assert.match(s.out.msg.textContent, /나올 수 없는 옵션 조건/);
  s.inputs.min.value = "21"; s.inputs.from.value = "legendary"; s.inputs.target.value = "epic";
  s.change("target");
  assert.match(s.out.msg.textContent, /목표 등급은 시작 등급 이상/);
  s.inputs.cond.value = "none"; s.inputs.target.value = "legendary";
  s.change("cond");
  assert.match(s.out.msg.textContent, /옵션 조건을 지정/);
  // 허용 목록 밖 값(조작된 폼)은 저장 전에 기본값으로 바뀐다
  s.inputs.part.value = "<img>"; s.inputs.from.value = "epic"; s.inputs.cond.value = "stat";
  s.change("part");
  assert.equal(s.out.msg.className, "muted");
  assert.match(s.html("status"), /<b>에픽<\/b>/);
});

test("종류·부위를 바꾸면 레벨 목록이 갱신되고 새 표로 다시 시작한다 (에디셔널, 무기 Lv200)", () => {
  const s = setup();
  s.render();
  s.inputs.kind.value = "additional"; s.inputs.part.value = "무기"; s.inputs.level.value = "200";
  s.change("kind");
  assert.equal(s.out.msg.className, "muted");
  assert.deepEqual(s.inputs.level.children.map((o) => o.value), ["150", "160", "200"]);
  assert.deepEqual(s.inputs.level.children.map((o) => o.textContent), ["Lv.150", "Lv.160", "Lv.200"]);
  assert.equal(s.inputs.level.value, "200");
  assert.match(s.html("status"), /<span>천장까지 남은 횟수<\/span><b>152회<\/b>/);
  s.click("step");
  assert.match(s.html("total"), /<b>1회<\/b>/);
  assert.deepEqual(savedOf(s), { ...DEFAULT_INPUT, kind: "additional", part: "무기", level: 200 });
  // 부위를 바꿔 현재 레벨(200)이 목록에 없으면 첫 값
  s.inputs.part.value = "모자";
  s.change("part");
  assert.deepEqual(s.inputs.level.children.map((o) => o.value), ["150", "250"]);
  assert.equal(s.inputs.level.value, "150");
  assert.equal(savedOf(s).level, 150);
  assert.match(s.html("total"), /<b>0회<\/b>/);
});

test("레벨 목록이 비는 종류·부위는 '확률표 없음'만 보이고 이유를 알린다", () => {
  const T3 = { ...T, index: Object.fromEntries(Object.entries(T.index).filter(([k]) => !(k.startsWith("additional|") && k.split("|")[2] === "20"))) };
  const s = setup();
  s.ctx.rules = { starforce: SF, potential: T3, potentialMeta: M };
  s.render();
  s.inputs.kind.value = "additional"; s.inputs.part.value = "기계 심장";
  s.change("kind");
  assert.equal(s.inputs.level.children.length, 1);
  assert.equal(s.inputs.level.children[0].textContent, "확률표 없음");
  assert.equal(s.inputs.level.children[0].disabled, true);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.out.msg.textContent, /확률표가 없습니다/);
  s.click("step"); s.click("auto");
  assert.equal(s.queue.length, 0); assert.equal(s.out.log.children.length, 0);
  // 초기 HTML 도 같은 안내
  const html = setup({ stored: { kind: "additional", part: "기계 심장" } });
  html.ctx.rules = { starforce: SF, potential: T3, potentialMeta: M };
  html.render();
  assert.match(html.root.innerHTML, /<option value="" disabled selected>확률표 없음<\/option>/);
});

const deadStored = { part: "무기", level: 200, from: "epic", target: "epic", cond: "stat", stat: "최대 HP", min: 6 };

test("막다른 길(화면): 비교 영역은 안내 한 줄, 자동 실행은 상한까지 돌지 않고 멈추며 1회도 더 진행하지 않는다", () => {
  const s = setup({ random: constant(0.9999), stored: deadStored });
  s.render();
  assert.equal(s.out.msg.className, "muted");
  assert.equal(s.out.cmpnote.textContent, "레전드리로 오르면 이 조건이 나오지 않아 끝나지 않을 수 있어 평균을 계산할 수 없습니다.");
  assert.equal(s.out.compare.children.length, 0);
  s.click("auto");
  const ticks = s.flush(10000);
  assert.equal(ticks, 1);                                   // 한 청크 안에서 막다른 길을 알아채고 멈춘다 (기본 청크 2,000, 상한 1,000,000)
  assert.equal(s.stop.hidden, true);
  assert.equal(s.out.msg.textContent, DEAD_MSG); assert.equal(s.out.msg.className, "err");
  assert.match(s.html("status"), /<b>레전드리<\/b>/);
  const attempts = M.tier.main.epic.ceiling + M.tier.main.unique.ceiling;
  assert.match(s.html("total"), new RegExp(`<b>${attempts}회</b>`));
  s.click("step"); s.click("auto");
  assert.match(s.html("total"), new RegExp(`<b>${attempts}회</b>`));
  assert.equal(s.queue.length, 0);
  assert.equal(s.out.msg.textContent, DEAD_MSG);
  s.click("reset");                                          // 초기화하면 다시 진행할 수 있다
  assert.equal(s.out.msg.className, "muted");
  s.click("step");
  assert.match(s.html("total"), /<b>1회<\/b>/);
});

test("막다른 길(화면): 1회씩 눌러 막다른 등급에 들어가면 그 순간 안내하고 더 진행하지 않는다", () => {
  const s = setup({ random: constant(0.9999), stored: deadStored });
  s.render();
  const need = M.tier.main.epic.ceiling + M.tier.main.unique.ceiling;
  for (let i = 0; i < need - 1; i++) s.click("step");
  assert.notEqual(s.out.msg.textContent, DEAD_MSG);
  s.click("step");
  assert.equal(s.out.msg.textContent, DEAD_MSG); assert.equal(s.out.msg.className, "err");
  s.click("step");
  assert.match(s.html("total"), new RegExp(`<b>${need}회</b>`));
});

test("다시 그려도 이벤트가 중복으로 걸리지 않고 이전 자동 실행은 멈춘다", () => {
  const s = setup({ random: constant(0.9999), stored: { from: "legendary", cond: "stat", min: 21 } });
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
  assert.match(s.html("total"), /<b>0회<\/b>/);
});

test("GRADES 순서는 상승 순서와 같다", () => {
  assert.deepEqual(GRADES, ["rare", "epic", "unique", "legendary"]);
  assert.equal(ko.legendary, "레전드리");
});
