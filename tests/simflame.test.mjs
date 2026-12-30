import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rng32 } from "../web/js/calc/starforce.js";
import {
  LOG_MAX, DEFAULT_INPUT, newState, candidates, valueOf, weaponAttack, tierProbs, lineCountProbs, optionObject, scoreOf, weaponStats, chuOf, chuStage,
  chuThreshold, meetsGoal, isDone, valueText, coefFor, inputError, flameStep, runUntil, successProbability,
} from "../web/js/calc/simflame.js";
import { renderSimTab } from "../web/js/sim.js";
import {
  normalizeInput, toCalcInput, currentItems, totalItems, compareItems, compareNote, lineText, logLine, pctText, AUTO_CAP, CHUNK, KEY,
} from "../web/js/simflame.js";
import { fakeDocument, innerHtml } from "./fakedom.mjs";

const F = JSON.parse(readFileSync(new URL("../web/rules/flame.json", import.meta.url)));
const A = JSON.parse(readFileSync(new URL("../web/rules/add_option.json", import.meta.url)));
const SF = JSON.parse(readFileSync(new URL("../web/rules/starforce.json", import.meta.url)));
const constant = (x) => () => x;

/** 계산 입력: 기본값에 덮어쓰고 직업 기준의 환산 계수를 붙인다 */
const mk = (over = {}) => { const i = { ...DEFAULT_INPUT, ...over }; return { ...i, coef: coefFor(A, i.job) }; };
const other = (over = {}) => mk(over);
const weapon = (over = {}) => mk({ kind: "weapon", ...over });
const ids = (input) => candidates(F, input).map((o) => o.id);

// ---------- 수치표 ----------

test("flame.json: 공식 안내의 단계 확률·보스·줄 수가 그대로 들어 있다", () => {
  assert.deepEqual(F.flames.strong.tier_pct, [20, 30, 36, 14, 0]);
  assert.deepEqual(F.flames.eternal.tier_pct, [0, 29, 45, 25, 1]);
  assert.deepEqual(F.flames.black.tier_pct, F.flames.eternal.tier_pct);
  assert.deepEqual(F.flames.abyss.tier_pct, [0, 0, 63, 34, 3]);
  for (const f of Object.values(F.flames)) assert.equal(f.tier_pct.reduce((a, b) => a + b, 0), 100);
  assert.equal(F.boss.stage_bonus, 2); assert.equal(F.boss.lines, 4);
  assert.deepEqual([1, 2, 3, 4].map((k) => F.line_count_pct[k]), [40, 40, 16, 4]);
  assert.deepEqual(tierProbs(F, { flame: "abyss" }), [0, 0, 0.63, 0.34, 0.03]);
  assert.deepEqual(lineCountProbs(F, { boss: true }), { 4: 1 });
  const lc = lineCountProbs(F, { boss: false });
  assert.deepEqual([1, 2, 3, 4].map((k) => lc[k]), [0.4, 0.4, 0.16, 0.04]);
  assert.match(F._doc, /gameAddOption/);
  assert.ok(F.formulas.weapon_attack.source.includes("velog"));
});

// ---------- 수치 공식 ----------

test("단일 스탯: (floor(L'/20)+1)×n, 250제는 단계당 12", () => {
  const str = F.options.other.find((o) => o.id === "str");
  assert.equal(valueOf(str, 1, other({ level: 19 })), 1);
  assert.equal(valueOf(str, 1, other({ level: 20 })), 2);
  assert.equal(valueOf(str, 4, other({ level: 200 })), 44);   // 11 × 4
  assert.equal(valueOf(str, 7, other({ level: 200 })), 77);
  assert.equal(valueOf(str, 1, other({ level: 249 })), 13);   // floor(249/20)+1
  assert.equal(valueOf(str, 1, other({ level: 250 })), 12);   // L'=220 → 12
  assert.equal(valueOf(str, 5, other({ level: 250 })), 60);
  assert.equal(valueOf(str, 3, weapon({ level: 150 })), 24);  // 무기도 같은 식
});

test("이중 스탯: (floor(L/40)+1)×n 이고 두 스탯에 각각 더해진다", () => {
  const dual = F.options.other.find((o) => o.id === "str_dex");
  assert.equal(valueOf(dual, 1, other({ level: 39 })), 1);
  assert.equal(valueOf(dual, 1, other({ level: 40 })), 2);
  assert.equal(valueOf(dual, 4, other({ level: 200 })), 24);
  assert.equal(valueOf(dual, 5, other({ level: 250 })), 35);
  const line = { id: "str_dex", label: "STR+DEX", keys: ["str", "dex"], stage: 4, value: 24, unit: "", minus: false };
  assert.deepEqual(optionObject([line, { id: "str", label: "STR", keys: ["str"], stage: 3, value: 33 }]), { str: 57, dex: 24 }); // 같은 스탯은 합산
});

test("최대 HP/MP: floor(L/10)×30×n, 250 레벨은 미확인(null)", () => {
  const hp = F.options.other.find((o) => o.id === "max_hp"), mp = F.options.other.find((o) => o.id === "max_mp");
  assert.equal(valueOf(hp, 4, other({ level: 200 })), 2400);
  assert.equal(valueOf(mp, 1, other({ level: 205 })), 600);
  assert.equal(valueOf(hp, 3, other({ level: 249 })), 24 * 30 * 3);
  assert.equal(valueOf(hp, 3, other({ level: 250 })), null);
  assert.equal(valueOf(mp, 3, other({ level: 250 })), null);
});

test("공격력·마력(무기 외), 올스탯·데미지·보스·착용 레벨 감소는 단계의 고정 배수", () => {
  const get = (kind, id) => F.options[kind].find((o) => o.id === id);
  const i = other({ level: 200 });
  assert.equal(valueOf(get("other", "attack_power"), 5, i), 5);
  assert.equal(valueOf(get("other", "magic_power"), 7, i), 7);
  assert.equal(valueOf(get("other", "all_stat"), 4, i), 4);
  assert.equal(valueOf(get("weapon", "damage"), 6, weapon()), 6);
  assert.equal(valueOf(get("weapon", "boss_damage"), 6, weapon()), 12);
  assert.equal(valueOf(get("other", "level_down"), 5, i), 25);
  // 수치를 만들지 않는 옵션
  for (const id of ["armor", "speed", "jump"]) assert.equal(valueOf(get("other", id) ?? get("weapon", id), 5, i), null);
});

test("무기 공격력·마력: 출처 표 예시 값 (제네시스 튜너·파프니르·앱솔랩스·아케인 스태프)", () => {
  // 3~7단계. 제네시스 6단계는 식으로 162.91 → 163 이다 (지시서 예시는 164 라 1 차이가 난다. docs/rules-sources.md 에 기록)
  assert.deepEqual([3, 4, 5, 6, 7].map((n) => weaponAttack(340, 200, n)), [62, 90, 124, 163, 210]);
  assert.deepEqual([3, 4, 5, 6, 7].map((n) => weaponAttack(164, 150, n)), [20, 29, 40, 53, 68]);
  assert.deepEqual([3, 4, 5, 6, 7].map((n) => weaponAttack(197, 160, n)), [30, 44, 60, 79, 101]);
  assert.deepEqual([3, 4, 5, 6, 7].map((n) => weaponAttack(353, 200, n)), [64, 94, 129, 170, 218]);
  // valueOf 를 거쳐도 같다
  const atk = F.options.weapon.find((o) => o.id === "attack_power");
  assert.equal(valueOf(atk, 5, weapon({ level: 150, base: 164 })), 40);
});

test("무기 공격력: 부동소수 ceil 이 1 커지는 경우에도 정확히 올림한다", () => {
  // 250×3×4×1.1/100 = 33 이 정확한데 Math.ceil(250*3*4*1.1**1/100) 는 34 가 된다
  assert.equal(Math.ceil((250 * 3 * 4 * 1.1 ** 1) / 100), 34);
  assert.equal(weaponAttack(250, 100, 4), 33);
  assert.equal(weaponAttack(500, 100, 4), 66);
  assert.equal(weaponAttack(500, 120, 5), 121);
  assert.equal(weaponAttack(50, 160, 4), 11);
  assert.equal(weaponAttack(1000, 250, 7), Math.ceil(1000 * 7 * 7 * 1.4641 / 100 - 1e-9));
  assert.equal(weaponAttack(340, 200, 2), null);   // 1~2단계(보스가 아닌 무기)는 미확인
  assert.equal(weaponAttack(340, 200, 3.5), null);
});

test("무기 공/마: 직업 기준에 유효하지 않은 쪽(INT 의 공격력, 그 외의 마력)은 수치 없이 단계만", () => {
  const atk = F.options.weapon.find((o) => o.id === "attack_power"), mat = F.options.weapon.find((o) => o.id === "magic_power");
  assert.equal(valueOf(atk, 5, weapon({ job: "STR", base: 164, level: 150 })), 40);
  assert.equal(valueOf(mat, 5, weapon({ job: "STR", base: 164, level: 150 })), null);
  assert.equal(valueOf(atk, 5, weapon({ job: "INT", base: 164, level: 150 })), null);
  assert.equal(valueOf(mat, 5, weapon({ job: "INT", base: 164, level: 150 })), 40);
  assert.equal(valueText({ value: null }), null);
  assert.equal(valueText({ value: 24, unit: "", minus: false }), "+24");
  assert.equal(valueText({ value: 10, unit: "%", minus: false }), "+10%");
  assert.equal(valueText({ value: 25, unit: "", minus: true }), "-25");
});

// ---------- 후보 ----------

test("후보 수: 레벨 조건에 맞는 옵션만 (무기 외 L200 19개, L65 올스탯 없음, L50 공/마·올스탯 없음, 무기 L80 보스% 없음)", () => {
  assert.equal(candidates(F, other({ level: 200 })).length, 19);
  assert.equal(candidates(F, weapon({ level: 200 })).length, 19);
  const o65 = ids(other({ level: 65 })), o50 = ids(other({ level: 50 })), o59 = ids(other({ level: 59 })), o60 = ids(other({ level: 60 }));
  assert.equal(o65.length, 18); assert.ok(!o65.includes("all_stat")); assert.ok(o65.includes("attack_power") && o65.includes("magic_power"));
  assert.equal(o50.length, 16); assert.ok(!o50.includes("all_stat") && !o50.includes("attack_power") && !o50.includes("magic_power"));
  assert.ok(!o59.includes("attack_power")); assert.ok(o60.includes("attack_power"));
  assert.ok(ids(other({ level: 70 })).includes("all_stat")); assert.ok(!ids(other({ level: 69 })).includes("all_stat"));
  const w80 = ids(weapon({ level: 80 }));
  assert.ok(!w80.includes("boss_damage")); assert.ok(w80.includes("damage")); assert.equal(w80.length, 18);
  assert.ok(ids(weapon({ level: 90 })).includes("boss_damage")); assert.ok(!ids(weapon({ level: 89 })).includes("boss_damage"));
  assert.ok(!ids(weapon({ level: 69 })).includes("all_stat"));
  // 무기는 이동속도·점프력이 없고 무기 외는 보스%·데미지%가 없다
  assert.ok(!ids(weapon()).includes("speed") && !ids(weapon()).includes("jump"));
  assert.ok(!ids(other()).includes("boss_damage") && !ids(other()).includes("damage"));
  assert.ok(ids(other()).includes("speed") && ids(other()).includes("jump"));
  assert.deepEqual(candidates(undefined, other()), []);
  assert.equal(new Set(ids(weapon())).size, 19);
});

// ---------- 뽑기 ----------

/** n 번 한 번씩(빈 상태에서) 쓴 결과의 줄 목록 */
function rolls(input, n, seed) {
  const rnd = rng32(seed), out = [];
  for (let i = 0; i < n; i++) out.push(flameStep(F, newState(), input, rnd).state.lines);
  return out;
}

test("보스 장비는 항상 4줄·3~7단계, 일반은 1~4줄·1~5단계, 옵션은 중복 없이 후보 안에서", () => {
  for (const [name, input] of [["보스 무기 외", other()], ["보스 무기", weapon()], ["일반 무기 외", other({ boss: false })]]) {
    const allowed = new Set(ids(input)), sizes = new Set();
    for (const lines of rolls({ ...input, flame: "strong" }, 3000, 7)) {
      sizes.add(lines.length);
      assert.equal(new Set(lines.map((l) => l.id)).size, lines.length, `${name}: 중복 옵션`);
      for (const l of lines) {
        assert.ok(allowed.has(l.id), `${name}: 후보 밖 ${l.id}`);
        if (input.boss) assert.ok(l.stage >= 3 && l.stage <= 7, `${name}: 단계 ${l.stage}`);
        else assert.ok(l.stage >= 1 && l.stage <= 5, `${name}: 단계 ${l.stage}`);
      }
    }
    if (input.boss) assert.deepEqual([...sizes], [4]); else assert.deepEqual([...sizes].sort(), [1, 2, 3, 4]);
  }
});

test("강력한 불꽃은 최고 단계가 나오지 않고(보스 7, 일반 5), 영원한·검은·심연은 낮은 단계가 나오지 않는다", () => {
  const stages = (input, n, seed) => new Set(rolls(input, n, seed).flat().map((l) => l.stage));
  assert.ok(!stages(other({ flame: "strong" }), 4000, 1).has(7)); assert.ok(stages(other({ flame: "strong" }), 4000, 1).has(6));
  assert.ok(!stages(other({ flame: "strong", boss: false }), 4000, 2).has(5)); assert.ok(stages(other({ flame: "strong", boss: false }), 4000, 2).has(4));
  // 영원한/검은: 1단계(보스 3단계) 없음, 최고 단계는 1%
  for (const flame of ["eternal", "black"]) {
    const s = stages(other({ flame, boss: false }), 6000, 3);
    assert.ok(!s.has(1) && s.has(2) && s.has(5), flame);
    const b = stages(other({ flame }), 6000, 3);
    assert.ok(!b.has(3) && b.has(4) && b.has(7), flame);
  }
  // 심연: 3~5단계만 (보스 5~7)
  assert.deepEqual([...stages(other({ flame: "abyss", boss: false }), 6000, 4)].sort(), [3, 4, 5]);
  assert.deepEqual([...stages(other({ flame: "abyss" }), 6000, 4)].sort(), [5, 6, 7]);
});

test("뽑기 빈도: 줄 수 40/40/16/4, 단계 확률, 옵션은 후보 균등 (5 표준오차 이내)", () => {
  const input = other({ boss: false, flame: "strong", level: 200 }), N = 40000, res = rolls(input, N, 11);
  const within = (hit, p, label) => assert.ok(Math.abs(hit / N - p) <= 5 * Math.sqrt(p * (1 - p) / N) + 1e-9, `${label}: ${hit / N} vs ${p}`);
  [0.4, 0.4, 0.16, 0.04].forEach((p, i) => within(res.filter((r) => r.length === i + 1).length, p, `${i + 1}줄`));
  const lines = res.flat(), M = lines.length;
  tierProbs(F, input).forEach((p, t) => {
    const c = lines.filter((l) => l.stage === t + 1).length, se = Math.sqrt(p * (1 - p) / M);
    assert.ok(Math.abs(c / M - p) <= 5 * se + 1e-9, `${t + 1}단계: ${c / M} vs ${p}`);
  });
  const per = ids(input).length;
  for (const id of ids(input)) {
    const c = lines.filter((l) => l.id === id).length / M, p = 1 / per, se = Math.sqrt(p * (1 - p) / M);
    assert.ok(Math.abs(c - p) <= 5 * se, `${id}: ${c} vs ${p}`);
  }
});

test("같은 시드는 같은 결과, 상태는 바꾸지 않고 정지 조건을 채우면 더 쓰지 않는다", () => {
  const input = other({ score: 80 });
  const a = flameStep(F, newState(), input, rng32(5)), b = flameStep(F, newState(), input, rng32(5));
  assert.deepEqual(a.state, b.state);
  const s0 = newState(), s1 = flameStep(F, s0, input, rng32(6)).state;
  assert.deepEqual(s0, newState());
  assert.equal(s1.used, 1); assert.equal(s1.log.length, 1); assert.equal(s1.log[0].n, 1);
  const win = { ...newState(), lines: [{ id: "str", label: "STR", keys: ["str"], stage: 7, value: 200, unit: "", minus: false }] };
  const r = flameStep(F, win, input, constant(0.3));
  assert.equal(r.event, null); assert.equal(r.state, win);
  assert.throws(() => flameStep(F, newState(), { ...input, level: 0 }, constant(0)), RangeError);
  assert.throws(() => flameStep({}, newState(), input, constant(0)), RangeError);
  assert.throws(() => flameStep(undefined, newState(), input, constant(0)), RangeError);
});

test("같은 결과가 나오면 다시 뽑는다: 연속으로 같은 결과(옵션·단계)가 나오지 않는다", () => {
  // 후보 2개·1줄·단계 2개뿐인 표: 가만두면 4가지 결과가 자주 겹친다
  const tiny = structuredClone(F);
  tiny.options.other = tiny.options.other.filter((o) => o.id === "str" || o.id === "dex");
  tiny.flames.eternal.tier_pct = [0, 50, 50, 0, 0];
  tiny.line_count_pct = { 1: 100, 2: 0, 3: 0, 4: 0 };
  const input = other({ boss: false, job: "STR", score: 10 ** 6 });
  const rnd = rng32(9);
  let s = newState(), same = 0, redrew = 0, prev = null;
  for (let i = 0; i < 400; i++) {
    s = flameStep(tiny, s, input, rnd).state;
    const key = s.lines.map((l) => `${l.id}:${l.stage}`).join("|");
    if (key === prev) same++;
    prev = key;
    if (s.log.at(-1).redraws > 0) redrew++;
  }
  assert.equal(same, 0);
  assert.ok(redrew > 50, `다시 뽑은 횟수 ${redrew}`);
  // 실제 표에서도 연속으로 같은 결과가 나오지 않는다
  const real = other({ boss: false, flame: "abyss", score: 10 ** 6 }), r2 = rng32(10);
  let st = newState(); const keys = [];
  for (let i = 0; i < 3000; i++) { st = flameStep(F, st, real, r2).state; keys.push(st.lines.map((l) => `${l.id}:${l.stage}`).sort().join("|")); }
  assert.ok(keys.every((k, i) => i === 0 || k !== keys[i - 1]));
});

test("검은 불꽃: 새 결과의 비교값이 낮으면 이전 결과를 유지하고(비교값은 무기 외 환산, 무기 공/마→보공+데미지), 다른 불꽃은 항상 새 결과로 바뀐다", () => {
  const rank = (lines, input) => (input.kind === "weapon" ? (() => { const w = weaponStats(lines, input); return [w.atk, w.bd]; })() : [scoreOf(lines, input)]);
  const lowerThan = (a, b) => (a[0] !== b[0] ? a[0] < b[0] : a.length > 1 && a[1] < b[1]);
  for (const input of [other({ flame: "black", score: 10 ** 6 }), weapon({ flame: "black", chu: 1, sum: 999 })]) {
    const rnd = rng32(21);
    let s = newState(), keeps = 0, adopts = 0, best = null;
    for (let i = 0; i < 1500 && !isDone(s, input); i++) {
      const before = s.lines, r = flameStep(F, s, input, rnd);
      s = r.state;
      if (before.length) {
        const worse = lowerThan(rank(r.event.lines, input), rank(before, input));
        assert.equal(r.event.kept, worse, `${i}번째`);
        assert.deepEqual(s.lines, worse ? before : r.event.lines);
        assert.ok(!lowerThan(rank(s.lines, input), best), "가진 결과의 비교값은 내려가지 않는다");
      } else assert.equal(r.event.kept, false);
      best = rank(s.lines, input);
      if (r.event.kept) keeps++; else adopts++;
    }
    assert.ok(keeps > 100 && adopts > 3, `${keeps}/${adopts}`);
    assert.equal(s.keeps, keeps);
  }
  // 영원한 불꽃은 낮아도 새 결과로 바뀐다
  const input = other({ flame: "eternal", score: 10 ** 6 }), rnd = rng32(22);
  let s = newState();
  for (let i = 0; i < 300; i++) { const r = flameStep(F, s, input, rnd); assert.equal(r.event.kept, false); assert.deepEqual(r.state.lines, r.event.lines); s = r.state; }
  assert.equal(s.keeps, 0);
});

test("검은 불꽃: 새 결과가 정지 조건을 채우면 비교값이 낮아도 항상 새 결과를 채택한다 (무기: 공/마는 낮지만 보공+데미지가 조건을 채움)", () => {
  // 무기 후보를 공격력·보스%뿐으로 줄이고 모든 줄을 5단계로 고정한 표: 새 결과는 공격력 5단계(3추 수치)와 보공 10%
  const tiny = structuredClone(F);
  tiny.options.weapon = tiny.options.weapon.filter((o) => o.id === "attack_power" || o.id === "boss_damage");
  tiny.flames.black.tier_pct = [0, 0, 100, 0, 0];     // 보스 장비는 3+2 = 5단계
  const input = weapon({ flame: "black", chu: 3, sum: 10, base: 340, level: 200 });
  const atk = tiny.options.weapon.find((o) => o.id === "attack_power");
  const held = [
    { id: "attack_power", label: "공격력", keys: ["attack_power"], unit: "", minus: false, stage: 7, value: valueOf(atk, 7, input) },   // 공/마는 더 높지만
    { id: "boss_damage", label: "보스", keys: ["boss_damage"], unit: "%", minus: false, stage: 3, value: 6 },                          // 보공+데미지 6 < 10
  ];
  assert.equal(meetsGoal(held, input), false);
  const state = { ...newState(), lines: held, used: 4 };
  const r = flameStep(tiny, state, input, constant(0.5));
  assert.equal(meetsGoal(r.event.lines, input), true);
  assert.ok(weaponStats(r.event.lines, input).atk < weaponStats(held, input).atk);          // 비교값은 이전 쪽이 높다
  assert.equal(r.event.kept, false);
  assert.deepEqual(r.state.lines, r.event.lines);
  assert.equal(r.state.keeps, 0);
  assert.equal(isDone(r.state, input), true);
  // 새 결과가 조건을 채우지 못하면 같은 경우에도 이전 결과를 유지한다(보공+데미지 기준을 높여 못 채우게 함)
  const hard = { ...input, sum: 11 };
  const k = flameStep(tiny, state, hard, constant(0.5));
  assert.equal(k.event.kept, true); assert.deepEqual(k.state.lines, held); assert.equal(k.state.keeps, 1);
});

test("검은 불꽃 + 무기 + 보공+데미지 기준: 평균 사용 개수가 1/p 와 표준오차 안에서 맞다", () => {
  const input = weapon({ flame: "black", chu: 3, sum: 8 }), p = successProbability(F, input), rnd = rng32(131), runs = 1200;
  assert.ok(p > 0.02 && p < 0.5, `p=${p}`);
  let sum = 0, sum2 = 0;
  for (let i = 0; i < runs; i++) { const u = runUntil(F, newState(), input, rnd, { maxSteps: 1e6 }).state.used; sum += u; sum2 += u * u; }
  const mean = sum / runs, se = Math.sqrt(Math.max(0, sum2 / runs - mean * mean) / runs);
  assert.ok(Math.abs(mean - 1 / p) <= 4 * se, `${mean} vs ${1 / p} (SE ${se})`);
});

test("runUntil: 정지 조건에서 멈추고, 청크로 이어 부르면 한 번에 부른 것과 같고, maxSteps 에서 멈춘다", () => {
  const input = other({ score: 110 });
  const whole = runUntil(F, newState(), input, rng32(31), { maxSteps: 1e6 });
  assert.equal(whole.reached, true); assert.equal(whole.capped, false);
  assert.ok(scoreOf(whole.state.lines, input) >= 110);
  assert.equal(whole.state.used, whole.steps);
  const rnd = rng32(31);
  let s = newState(), total = 0, r;
  do { r = runUntil(F, s, input, rnd, { maxSteps: 7 }); s = r.state; total += r.steps; } while (!r.reached);
  assert.equal(total, whole.steps);
  assert.deepEqual(s.lines, whole.state.lines);
  assert.ok(s.log.length <= LOG_MAX);
  const capped = runUntil(F, newState(), other({ score: 10 ** 6 }), rng32(32), { maxSteps: 50 });
  assert.equal(capped.steps, 50); assert.equal(capped.reached, false); assert.equal(capped.capped, true); assert.equal(capped.state.used, 50);
  assert.equal(capped.state.log.length, LOG_MAX);
  assert.equal(capped.state.log.at(-1).n, 50);
  assert.equal(runUntil(F, whole.state, input, rnd, { maxSteps: 10 }).steps, 0);
});

// ---------- 환산·무기 요약 ----------

test("환산: addOptionCoefficients 계수로 계산하고 직업 기준에 따라 유효한 옵션이 달라진다", () => {
  const mkLine = (id, keys, stage, value) => ({ id, label: id, keys, stage, value });
  const lines = [mkLine("str", ["str"], 5, 55), mkLine("str_dex", ["str", "dex"], 5, 30), mkLine("attack_power", ["attack_power"], 4, 4),
    mkLine("magic_power", ["magic_power"], 3, 3), mkLine("all_stat", ["all_stat"], 4, 4), mkLine("armor", ["armor"], 5, null), mkLine("max_hp", ["max_hp"], 5, 3000)];
  assert.equal(scoreOf(lines, mk({ job: "STR" })), 55 + 30 + 4 * 4 + 4 * 10);
  assert.equal(scoreOf(lines, mk({ job: "DEX" })), 30 + 4 * 4 + 40);                 // 주스탯 DEX 는 이중 스탯 쪽만
  assert.equal(scoreOf(lines, mk({ job: "INT" })), 0 + 3 * 4 + 40);                  // INT 는 마력만
  assert.equal(scoreOf(lines, mk({ job: "제논" })), (55 + 30) + 30 + 16 + 4 * 20);   // 제논: STR(85)+DEX(30)+LUK, 올스탯 ×20
  assert.equal(scoreOf(lines, mk({ job: "데몬어벤져" })), 101.7);                    // 공격력 4×4 + 최대 HP 3000÷35 = 101.71… → 소수 첫째 자리
  assert.equal(scoreOf(lines, { ...mk(), coef: null }), null);
  assert.equal(coefFor(A, "데몬어벤져").hpDivisor, 35);
  assert.equal(coefFor(A, "LUK").weights.luk, 1);
  assert.equal(coefFor({}, "STR"), null);
});

test("무기 요약·n추: 1추=7단계 … 5추=3단계, 값은 그 단계의 공/마 수치와 비교한다", () => {
  assert.deepEqual([3, 4, 5, 6, 7].map(chuOf), [5, 4, 3, 2, 1]);
  assert.equal(chuOf(2), null); assert.equal(chuOf(8), null); assert.deepEqual([1, 2, 3, 4, 5].map(chuStage), [7, 6, 5, 4, 3]);
  const w = weapon({ base: 164, level: 150, chu: 3 });
  assert.equal(chuThreshold(w), 40);           // 5단계
  const line = (id, stage, value) => ({ id, label: id, keys: [id], stage, value });
  const lines = [line("attack_power", 5, 40), line("boss_damage", 6, 12), line("damage", 4, 4), line("magic_power", 7, null), line("str", 5, 99)];
  assert.deepEqual(weaponStats(lines, w), { atk: 40, atkStage: 5, bd: 16 });
  assert.equal(meetsGoal(lines, w), true);
  assert.equal(meetsGoal(lines, { ...w, sum: 17 }), false);
  assert.equal(meetsGoal(lines, { ...w, chu: 2 }), false);                           // 6단계 수치 53 필요
  assert.equal(meetsGoal(lines, { ...w, job: "INT" }), false);                       // INT 기준은 마력(수치 없음)을 본다
  assert.deepEqual(weaponStats([], w), { atk: 0, atkStage: null, bd: 0 });
  assert.equal(meetsGoal([], w), false);
});

// ---------- 입력 검사 ----------

test("inputError: 미확인으로 막는 경우와 범위 검사", () => {
  assert.equal(inputError(mk()), null);
  assert.equal(inputError(mk({ kind: "weapon" })), null);
  assert.match(inputError(weapon({ boss: false })), /보스 장비가 아닌 무기/);
  assert.equal(inputError(other({ boss: false })), null);
  assert.match(inputError(other({ job: "데몬어벤져", level: 250 })), /데몬어벤져 기준의 레벨 250/);
  assert.match(inputError(weapon({ job: "데몬어벤져", level: 250 })), /데몬어벤져 기준의 레벨 250/);
  assert.equal(inputError(other({ job: "데몬어벤져", level: 249 })), null);
  assert.equal(inputError(other({ job: "STR", level: 250 })), null);
  assert.match(inputError(other({ level: 0 })), /1~250/);
  assert.match(inputError(other({ level: 251 })), /1~250/);
  assert.match(inputError(other({ level: 150.5 })), /1~250/);
  assert.match(inputError(other({ level: NaN })), /1~250/);
  assert.match(inputError(other({ level: "200" })), /1~250/);
  assert.equal(inputError(other({ level: 1 })), null);
  assert.match(inputError(weapon({ base: 0 })), /기본 공격력\(마력\).*1~1000/);
  assert.match(inputError(weapon({ base: 1001 })), /1~1000/);
  assert.match(inputError(weapon({ base: 340.5 })), /1~1000/);
  assert.match(inputError(weapon({ base: NaN })), /1~1000/);
  assert.equal(inputError(weapon({ base: 1000 })), null); assert.equal(inputError(weapon({ base: 1 })), null);
  assert.equal(inputError(other({ base: NaN })), null);                                   // 무기 외는 기본 공격력을 쓰지 않는다
  assert.match(inputError(other({ kind: "armor" })), /장비 종류/);
  assert.match(inputError(other({ flame: "x" })), /불꽃 종류/);
  assert.match(inputError(other({ job: "궁수" })), /직업 기준/);
  assert.match(inputError(other({ score: NaN })), /환산 기준/);
  assert.match(inputError(other({ score: -1 })), /환산 기준/);
  assert.match(inputError(weapon({ chu: 0 })), /1~5추/);
  assert.match(inputError(weapon({ chu: 6 })), /1~5추/);
  assert.match(inputError(weapon({ sum: -1 })), /보공/);
  assert.match(inputError(weapon({ sum: NaN })), /보공/);
  assert.match(inputError(other({ price: -5 })), /가격/);
  assert.match(inputError(other({ price: NaN })), /가격/);
  assert.equal(inputError(other({ price: 12345 })), null);
  assert.match(inputError({ ...mk(), coef: null }), /환산 계수/);
  assert.match(inputError(null), /장비 종류/);
  // 나올 수 없는 조건은 입력 오류가 아니라 확률 0 으로 알린다
  assert.equal(inputError(other({ score: 9999 })), null);
});

// ---------- 정확한 확률 ----------

test("successProbability: 손으로 푼 작은 표와 같다", () => {
  const tiny = structuredClone(F);
  tiny.options.other = tiny.options.other.filter((o) => o.id === "str" || o.id === "dex");
  tiny.flames.eternal.tier_pct = [0, 50, 50, 0, 0];     // 2단계(22)·3단계(33) 반반
  const base = { boss: false, job: "STR", level: 200, score: 33 };
  const one = { 1: 100, 2: 0, 3: 0, 4: 0 }, two = { 1: 0, 2: 100, 3: 0, 4: 0 }, mix = { 1: 50, 2: 50, 3: 0, 4: 0 };
  const p = (counts, over = {}) => { tiny.line_count_pct = counts; return successProbability(tiny, other({ ...base, ...over })); };
  assert.ok(Math.abs(p(one) - 0.25) < 1e-12);                            // STR 을 고르고(1/2) 3단계(1/2)
  assert.ok(Math.abs(p(two) - 0.5) < 1e-12);                             // 두 줄이 STR·DEX 이고 STR 이 3단계
  assert.ok(Math.abs(p(mix) - (0.5 * 0.25 + 0.5 * 0.5)) < 1e-12);
  assert.ok(Math.abs(p(two, { score: 22 }) - 1) < 1e-12);
  assert.equal(p(two, { score: 34 }), 0);
  assert.ok(Math.abs(p(one, { score: 22 }) - 0.5) < 1e-12);
  assert.ok(Math.abs(p(one, { score: 0 }) - 1) < 1e-12);
  // 소수 환산(데몬어벤져 HP/35)은 소수 첫째 자리 반올림 뒤 비교: 한 줄 HP 만 있는 표
  const hpOnly = structuredClone(F);
  hpOnly.options.other = hpOnly.options.other.filter((o) => o.id === "max_hp");
  hpOnly.flames.eternal.tier_pct = [0, 100, 0, 0, 0];
  hpOnly.line_count_pct = one;
  const da = { boss: false, job: "데몬어벤져", level: 200 };   // HP 2×600=1200 → 환산 34.3
  assert.equal(successProbability(hpOnly, other({ ...da, score: 34.3 })), 1);
  assert.equal(successProbability(hpOnly, other({ ...da, score: 34.4 })), 0);
  // 보스 줄 수 4 고정, 후보 19개 중 4개: 모든 후보가 같은 조건(환산 0)이면 1
  assert.ok(Math.abs(successProbability(F, other({ score: 0 })) - 1) < 1e-9);
  assert.ok(Math.abs(successProbability(F, weapon({ chu: 5, sum: 0 })) - successProbability(F, weapon({ chu: 5, sum: 0, flame: "black" }))) < 1e-15);
  assert.throws(() => successProbability(F, other({ level: 0 })), RangeError);
});

/** 빈 상태에서 한 번 쓴 결과가 조건을 채운 비율이 successProbability 와 5 표준오차 안에 있는지 (같은 시드라 결정적) */
function assertMonteCarlo(label, input, runs, seed) {
  const p = successProbability(F, input), rnd = rng32(seed);
  let hit = 0;
  for (let i = 0; i < runs; i++) if (meetsGoal(flameStep(F, newState(), input, rnd).state.lines, input)) hit++;
  const se = Math.sqrt(p * (1 - p) / runs);
  assert.ok(p > 0 && p < 1, `${label}: p=${p}`);
  assert.ok(Math.abs(hit / runs - p) <= 5 * se, `${label}: 시뮬 ${hit / runs} vs 계산 ${p} (SE ${se})`);
  return p;
}

test("successProbability: 고정 시드 몬테카를로 빈도와 통계 오차 안에서 일치 (무기 외 환산)", () => {
  assertMonteCarlo("STR 환산 100 보스 영원한", other({ score: 100 }), 30000, 101);
  assertMonteCarlo("DEX 환산 90 보스 강력한", other({ score: 90, job: "DEX", flame: "strong" }), 30000, 102);
  assertMonteCarlo("제논 환산 150 보스 영원한 L160", other({ score: 150, job: "제논", level: 160 }), 30000, 103);
  assertMonteCarlo("데몬어벤져 환산 100 (소수 환산)", other({ score: 100, job: "데몬어벤져" }), 30000, 104);
  assertMonteCarlo("INT 환산 60 일반 L120 (줄 수 변동)", other({ score: 60, job: "INT", boss: false, level: 120, flame: "strong" }), 30000, 105);
  assertMonteCarlo("LUK 환산 16 일반 L50 (후보 16개)", other({ score: 16, job: "LUK", boss: false, level: 50, flame: "strong" }), 30000, 106);
  assertMonteCarlo("STR L250 환산 120 심연", other({ score: 120, level: 250, flame: "abyss" }), 30000, 107);
});

test("successProbability: 고정 시드 몬테카를로 빈도와 통계 오차 안에서 일치 (무기 추옵)", () => {
  assertMonteCarlo("무기 3추 이상", weapon({ chu: 3 }), 30000, 111);
  assertMonteCarlo("무기 2추 이상 + 보공+데미지 12", weapon({ chu: 2, sum: 12 }), 40000, 112);
  assertMonteCarlo("무기 INT 4추 이상 + 보공+데미지 8 강력한 L150", weapon({ chu: 4, sum: 8, job: "INT", flame: "strong", level: 150, base: 164 }), 30000, 113);
  assertMonteCarlo("무기 5추 이상 + 보공+데미지 20 심연", weapon({ chu: 5, sum: 20, flame: "abyss" }), 40000, 114);
  assertMonteCarlo("무기 L80 (보스% 없음) 3추 + 보공+데미지 6", weapon({ chu: 3, sum: 6, level: 80 }), 30000, 115);
  // 나올 수 없는 조건은 정확히 0
  assert.equal(successProbability(F, weapon({ chu: 1, sum: 999 })), 0);
  assert.equal(successProbability(F, other({ score: 9999 })), 0);
  assert.equal(successProbability(F, weapon({ chu: 1, flame: "strong" })), 0);   // 강력한은 7단계가 없다
});

test("평균 사용 개수: 시뮬 평균이 1/p 와 표준오차 안에서 맞다", () => {
  const input = other({ score: 100 }), p = successProbability(F, input), rnd = rng32(121), runs = 600;
  let sum = 0, sum2 = 0;
  for (let i = 0; i < runs; i++) { const u = runUntil(F, newState(), input, rnd, { maxSteps: 1e6 }).state.used; sum += u; sum2 += u * u; }
  const mean = sum / runs, se = Math.sqrt(Math.max(0, sum2 / runs - mean * mean) / runs);
  // 같은 결과 다시 뽑기 규칙은 확률에 반영하지 않아 아주 작은 차이가 있을 수 있어 여유(4 SE)를 둔다
  assert.ok(Math.abs(mean - 1 / p) <= 4 * se, `${mean} vs ${1 / p} (SE ${se})`);
});

// ---------- 표시 조각 ----------

const line = (id, label, keys, stage, value, extra = {}) => ({ id, label, keys, stage, value, unit: "", minus: false, ...extra });

test("정리·변환: 저장값은 허용 목록으로 걸러지고 계산 입력에 환산 계수가 붙는다", () => {
  assert.deepEqual(normalizeInput(undefined), DEFAULT_INPUT);
  assert.deepEqual(normalizeInput("x"), DEFAULT_INPUT);
  const n = normalizeInput({ kind: "<b>", boss: "yes", level: "200", base: 1.5, flame: "black", job: "INT", score: "9", chu: 9, sum: 3, price: -1 });
  assert.deepEqual(n, { ...DEFAULT_INPUT, flame: "black", job: "INT", sum: 3 });
  assert.equal(normalizeInput({ boss: false }).boss, false);
  assert.equal(normalizeInput({ level: 300 }).level, 300);             // 범위는 inputError 가 본다
  assert.equal(normalizeInput({ price: 1500 }).price, 1500);
  assert.equal(toCalcInput(DEFAULT_INPUT, A).coef.weights.str, 1);
  assert.equal(toCalcInput({ ...DEFAULT_INPUT, job: "데몬어벤져" }, A).coef.hpDivisor, 35);
});

test("현재 결과·누적·비교 타일, 기록 줄", () => {
  const input = { ...DEFAULT_INPUT, price: 1000 }, cin = toCalcInput(input, A);
  assert.deepEqual(currentItems(input, newState(), cin).map((t) => t.value), ["없음"]);
  const lines = [line("str_dex", "STR+DEX", ["str", "dex"], 4, 24), line("str", "STR", ["str"], 5, 55), line("armor", "방어력", ["armor"], 4, null), line("all_stat", "올스탯", ["all_stat"], 6, 6, { unit: "%" })];
  const s = { ...newState(), used: 7, lines };
  const items = currentItems(input, s, cin);
  assert.deepEqual(items.slice(0, 4).map((t) => [t.label, t.value, t.note]), [
    ["STR+DEX", "+24", "4단계 · 각각"], ["STR", "+55", "5단계"], ["방어력", "4단계", "수치 미확인"], ["올스탯", "+6%", "6단계"],
  ]);
  const score = 55 + 24 + 60;
  assert.deepEqual(items.at(-1), { label: "환산", value: String(score), note: "목표 120급 이상", tone: "hi" });
  assert.equal(currentItems({ ...input, score: 200 }, s, { ...cin, score: 200 }).at(-1).tone, "");
  // 무기: 공/마 n추와 보공+데미지
  const wInput = { ...DEFAULT_INPUT, kind: "weapon", base: 164, level: 150, chu: 3, sum: 10 }, wCin = toCalcInput(wInput, A);
  const wl = [line("attack_power", "공격력", ["attack_power"], 5, 40), line("boss_damage", "보스 몬스터 공격 시 데미지", ["boss_damage"], 6, 12, { unit: "%" }), line("magic_power", "마력", ["magic_power"], 7, null)];
  const w = currentItems(wInput, { ...newState(), lines: wl }, wCin);
  assert.deepEqual(w.slice(-2).map((t) => [t.label, t.value, t.note, t.tone]), [["공격력 추옵", "3추", "+40 · 5단계", "hi"], ["보공+데미지", "12%", "목표 10% 이상", "hi"]]);
  const none = currentItems({ ...wInput, job: "INT" }, { ...newState(), lines: wl.slice(0, 2) }, toCalcInput({ ...wInput, job: "INT" }, A));
  assert.deepEqual(none.slice(-2).map((t) => [t.label, t.value, t.tone]), [["마력 추옵", "없음", ""], ["보공+데미지", "12%", ""]]);

  assert.deepEqual(totalItems(input, s, cin).map((t) => [t.label, t.value]), [["사용한 불꽃", "7개"], ["사용 메소", "7,000 메소"], ["목표", "달성"]]);
  assert.deepEqual(totalItems({ ...input, price: 0, flame: "black" }, { ...s, keeps: 3 }, cin).map((t) => t.label), ["사용한 불꽃", "이전 유지", "목표"]);
  assert.equal(totalItems({ ...input, price: 0 }, newState(), cin).at(-1).value, "미달성");

  const p = successProbability(F, cin), mean = 1 / p;
  const c0 = compareItems(input, p, newState(), cin);
  assert.deepEqual(c0.map((t) => t.label), ["1개로 조건 달성 확률", "평균 필요 개수", "이번 사용 수", "평균 메소", "이번 누적 메소"]);
  assert.equal(c0[0].value, pctText(p)); assert.equal(c0[2].note, "아직 사용 전");
  assert.equal(compareItems({ ...input, price: 0 }, p, newState(), cin).length, 3);
  const fast = { ...s, used: Math.floor(mean / 2) }, slow = { ...s, used: Math.ceil(mean * 3) };
  assert.equal(compareItems(input, p, fast, cin)[2].tone, "hi");
  assert.equal(compareItems(input, p, slow, cin)[2].tone, "warn");
  assert.equal(compareItems(input, p, slow, cin)[2].note, `평균의 ${(slow.used / mean).toFixed(2)}배`);
  assert.equal(compareItems(input, p, { ...fast, lines: [] }, cin)[2].tone, "");            // 달성 전에는 판정하지 않음
  assert.deepEqual(compareItems(input, 0, s, cin), []); assert.deepEqual(compareItems(input, null, s, cin), []);
  assert.match(compareNote(input, p, newState()), /^평균 \d[\d,]*개가 필요합니다 — 아직 사용 전\.$/);
  assert.match(compareNote(input, p, slow), /지금까지 [\d,]+개 사용 \(평균의 3\.\d\d배\)/);
  assert.match(compareNote(input, 0, s), /이 조건은 나올 수 없습니다/);
  assert.equal(compareNote(input, null, s), "");
  assert.doesNotMatch(compareNote({ ...wInput, flame: "black" }, 0.1, newState()), /더 걸릴 수 있습니다/);   // 검은 불꽃도 평균은 1/p
  assert.equal(pctText(0.035), "3.5%"); assert.equal(pctText(0.5), "50%"); assert.equal(pctText(0.0000291), "0.0029%"); assert.equal(pctText(1), "100%");

  assert.equal(lineText(lines[0]), "STR+DEX +24 (4단계)"); assert.equal(lineText(lines[2]), "방어력 (4단계)");
  assert.equal(logLine({ n: 12, lines, kept: false, redraws: 0 }, input, cin), `12번째 · STR+DEX +24 (4단계) / STR +55 (5단계) / 방어력 (4단계) / 올스탯 +6% (6단계) · 환산 ${score}`);
  assert.match(logLine({ n: 3, lines, kept: true, redraws: 1 }, input, cin), /· 이전 유지 · 같은 결과라 다시 뽑음$/);
  assert.match(logLine({ n: 1, lines: wl, kept: false, redraws: 0 }, wInput, wCin), /· 공격력 3추 · 보공\+데미지 12%$/);
  assert.equal(AUTO_CAP, 1e6); assert.equal(CHUNK, 2000);
});

// ---------- 화면 (가짜 DOM) ----------

function setup({ stored, random, chunk, autoCap, flame = F } = {}) {
  const doc = fakeDocument();
  const values = new Map(stored ? [[`maple-tracker:${KEY}`, JSON.stringify(stored)]] : []);
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const out = Object.fromEntries(["msg", "current", "total", "compare", "cmpnote", "log"].map((n) => [n, doc.createElement(n === "log" ? "ol" : n === "msg" || n === "cmpnote" ? "p" : "div")]));
  const d = { ...DEFAULT_INPUT, ...(stored ?? {}) };
  const inputs = Object.fromEntries(["kind", "level", "base", "flame", "job", "score", "chu", "sum", "price"].map((n) => [n, { value: String(d[n]) }]));
  inputs.boss = { checked: d.boss };
  const buttons = Object.fromEntries(["step", "auto", "stop", "reset"].map((n) => [n, { hidden: n === "stop", disabled: false }]));
  const listeners = { click: [], change: [] };
  const lookup = new Map();
  for (const [n, el] of Object.entries(out)) lookup.set(`[data-sim-out="flame:${n}"]`, el);
  for (const [n, el] of Object.entries(inputs)) lookup.set(`[data-sim-in="flame:${n}"]`, el);
  for (const [n, el] of Object.entries(buttons)) lookup.set(`[data-sim-act="flame:${n}"]`, el);
  const root = {
    ownerDocument: doc, innerHTML: "",
    querySelector: (sel) => lookup.get(sel) ?? null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => listeners[t].push(fn),
    removeEventListener: (t, fn) => { listeners[t] = listeners[t].filter((f) => f !== fn); },
  };
  const queue = [];
  const ctx = { rules: { starforce: SF, flame, addOption: A }, events: [], storage, random: random ?? rng32(11), schedule: (fn) => queue.push(fn), chunk, autoCap };
  const target = (act, kind = "act") => ({ closest: (sel) => (sel === `[data-sim-${kind}]` ? { dataset: kind === "act" ? { simAct: act } : { simIn: act } } : null) });
  const fire = (type, t) => listeners[type].forEach((fn) => fn({ target: t }));
  const click = (act) => fire("click", target(`flame:${act}`));
  const change = (name) => fire("change", target(`flame:${name}`, "in"));
  const flush = (limit = 5000) => { let n = 0; while (queue.length && n++ < limit) queue.shift()(); return n; };
  return { root, ctx, out, inputs, buttons, listeners, queue, values, click, change, flush, render: () => renderSimTab(root, ctx), html: (n) => innerHtml(out[n]) };
}

const savedOf = (s) => JSON.parse(s.values.get(`maple-tracker:${KEY}`));

test("탭 HTML: 카드·버튼·입력이 그려지고 저장값은 이스케이프·검증된다", () => {
  const s = setup({ stored: { kind: "weapon", flame: '"><img src=x onerror=1>', job: "<script>1</script>", level: '"><b>', price: "<i>", chu: 2, score: 77 } });
  s.render();
  const h = s.root.innerHTML;
  assert.match(h, /<div class="toolpane" id="tool-flame"><div class="card"><h2>환생의 불꽃\(추가옵션\)<\/h2>/);
  assert.match(h, /<h2>환생의 불꽃\(추가옵션\)<\/h2>/);
  for (const act of ["step", "auto", "stop", "reset"]) assert.match(h, new RegExp(`data-sim-act="flame:${act}"`));
  assert.match(h, /1회 사용/); assert.match(h, /조건까지 자동/); assert.match(h, /초기화/);
  assert.doesNotMatch(h, /<img|<script/);
  assert.match(h, /<option value="weapon" selected>무기<\/option>/);
  assert.match(h, /<option value="eternal" selected>영원한 환생의 불꽃<\/option>/);   // 허용 목록 밖은 기본값
  assert.match(h, /<option value="STR" selected>STR<\/option>/);
  assert.match(h, /<option value="2" selected>2추 이상 \(6단계 이상\)<\/option>/);
  assert.match(h, /data-sim-in="flame:level"[^>]*value="200"/);
  assert.match(h, /data-sim-in="flame:score"[^>]*value="77"/);
  assert.match(h, /<input type="number" inputmode="decimal" step="any" min="0" data-sim-in="flame:score"/);   // 환산 기준은 소수 가능
  assert.match(h, /<input type="number" inputmode="decimal" step="any" min="0" data-sim-in="flame:sum"/);
  assert.match(h, /<input type="number" inputmode="numeric" step="1" min="1" data-sim-in="flame:level"/);
  assert.match(h, /<input type="checkbox" data-sim-in="flame:boss" checked>/);
  assert.match(h, /제로 무기\(라피스·라즐리\)/);
  for (const k of ["strong", "eternal", "black", "abyss"]) assert.match(h, new RegExp(`<option value="${k}"`));
  // 다른 카드도 같은 탭에 그려진다
  assert.match(h, /id="tool-sf"/);
});

test("수치표·환산 계수가 없으면 카드는 안내만 보이고 아무 동작도 하지 않는다", () => {
  for (const rules of [{ starforce: SF }, { starforce: SF, flame: F }, { starforce: SF, addOption: A }]) {
    const s = setup();
    s.ctx.rules = rules;
    s.render();
    assert.match(s.root.innerHTML, /환생의 불꽃 수치표를 불러오지 못해/);
    s.click("step"); s.change("level");
    assert.equal(s.out.log.children.length, 0);
  }
});

test("처음 그린 화면: 비교가 나오고 결과·기록은 비어 있다", () => {
  const s = setup();
  s.render();
  assert.match(s.html("current"), /<span>현재 결과<\/span><b>없음<\/b>/);
  assert.match(s.html("total"), /<span>사용한 불꽃<\/span><b>0개<\/b>/);
  assert.match(s.html("total"), /<span>목표<\/span><b>미달성<\/b>/);
  assert.doesNotMatch(s.html("total"), /사용 메소/);                                  // 가격 0 이면 비용 타일 없음
  assert.match(s.html("compare"), /<span>1개로 조건 달성 확률<\/span>/);
  assert.match(s.html("compare"), /아직 사용 전/);
  assert.doesNotMatch(s.html("compare"), /메소/);
  assert.match(s.out.cmpnote.textContent, /^평균 [\d,]+개가 필요합니다 — 아직 사용 전\.$/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.buttons.stop.hidden, true);
  assert.equal(s.buttons.step.disabled, false); assert.equal(s.buttons.auto.disabled, false);
  assert.equal(s.out.msg.textContent, "");
});

test("[1회 사용]: 결과·누적·기록(최신이 위)에 반영되고 [초기화]로 돌아간다, 가격을 넣으면 메소 타일이 생긴다", () => {
  const s = setup({ stored: { price: 2500, score: 200 } });
  s.render();
  s.click("step");
  assert.match(s.html("total"), /<span>사용한 불꽃<\/span><b>1개<\/b>/);
  assert.match(s.html("total"), /<span>사용 메소<\/span><b>2,500 메소<\/b>/);
  assert.match(s.html("compare"), /평균 메소/);
  assert.match(s.html("current"), /<span>환산<\/span>/);
  assert.equal(s.out.current.children.length, 5);                                      // 보스 4줄 + 환산
  assert.equal(s.out.log.children.length, 1);
  assert.match(s.out.log.children[0].textContent, /^1번째 · .* · 환산 /);
  s.click("step"); s.click("step");
  assert.equal(s.out.log.children.length, 3);
  assert.match(s.out.log.children[0].textContent, /^3번째/);
  s.click("reset");
  assert.match(s.html("total"), /<b>0개<\/b>/);
  assert.equal(s.out.log.children.length, 0);
  assert.equal(s.out.msg.textContent, "초기화했습니다.");
  assert.match(s.html("current"), /<b>없음<\/b>/);
});

test("옵션 이름·결과는 textContent 로만 들어간다 (HTML 해석 없음)", () => {
  const evil = structuredClone(F), evilLabel = "STR<img src=x onerror=1>";
  evil.options.other.find((o) => o.id === "str").label = evilLabel;
  const s = setup({ flame: evil, random: constant(0), stored: { score: 10 ** 6 } });   // 난수 0: 첫 후보(STR)부터 고른다
  s.render();
  s.click("step");
  assert.ok(s.out.current.children.some((box) => box.children[0].textContent === evilLabel));
  assert.doesNotMatch(s.html("current"), /<img/);
  assert.match(s.html("current"), /&lt;img src=x/);
  assert.match(s.out.log.children[0].textContent, /<img/);
});

test("[조건까지 자동]: 청크로 나눠 실행해 목표에서 멈추고 안내한다", () => {
  const s = setup({ stored: { score: 100 } });
  s.render();
  s.click("auto");
  assert.equal(s.buttons.stop.hidden, false);
  assert.equal(s.queue.length, 1);
  s.click("auto");                                                 // 실행 중 다시 눌러도 중복 예약 없음
  assert.equal(s.queue.length, 1);
  s.flush();
  assert.equal(s.buttons.stop.hidden, true);
  assert.match(s.out.msg.textContent, /^목표 달성 — 불꽃 [\d,]+개 사용/);
  assert.match(s.html("total"), /<span>목표<\/span><b>달성<\/b>/);
  assert.match(s.html("current"), /<div class="hi"><span>환산<\/span>/);
  assert.ok(s.out.log.children.length > 0 && s.out.log.children.length <= LOG_MAX);
  s.click("step");
  assert.match(s.out.msg.textContent, /이미 목표를 달성/);
  s.click("auto");
  assert.equal(s.queue.length, 0);
});

test("자동 실행 상한: 상한에서 멈추고 안내하며 다시 누르면 이어서 한다 (작은 상한을 주입)", () => {
  const s = setup({ random: rng32(41), chunk: 2000, autoCap: 5000, stored: { score: 10 ** 6 } });
  s.render();
  // 목표가 불가능하면 자동을 막으므로, 아주 어려운 조건(확률 > 0)을 쓴다: 환산 200 이상
  s.inputs.score.value = "200"; s.change("score");
  assert.equal(s.out.msg.className, "muted");
  assert.ok(successProbability(F, toCalcInput(normalizeInput({ score: 200 }), A)) > 0);
  s.click("auto");
  const ticks = s.flush(10000);
  assert.equal(ticks, 3);                                          // 2,000 + 2,000 + 1,000
  assert.match(s.out.msg.textContent, /안전 상한 5,000개/);
  assert.equal(s.out.msg.className, "err");
  assert.match(s.html("total"), /<b>5,000개<\/b>/);
  assert.equal(s.buttons.stop.hidden, true);
  s.click("auto");
  s.queue.shift()();
  assert.match(s.html("total"), /<b>7,000개<\/b>/);
  assert.equal(s.buttons.stop.hidden, false);
});

test("[중지]: 예약된 청크가 더 돌지 않는다", () => {
  const s = setup({ random: rng32(42), chunk: 300, autoCap: 5000 });
  s.render();
  s.inputs.score.value = "200"; s.change("score");
  s.click("auto");
  s.queue.shift()();
  assert.match(s.html("total"), /<b>300개<\/b>/);
  s.click("stop");
  assert.equal(s.buttons.stop.hidden, true);
  assert.match(s.out.msg.textContent, /중지했습니다/);
  s.flush();
  assert.match(s.html("total"), /<b>300개<\/b>/);
});

test("입력을 바꾸면 저장하고 처음부터 다시 시작한다", () => {
  const s = setup();
  s.render();
  s.click("step"); s.click("step");
  s.inputs.job.value = "데몬어벤져"; s.inputs.flame.value = "black"; s.inputs.level.value = "160"; s.inputs.price.value = "1000"; s.inputs.score.value = "90"; s.inputs.boss.checked = false;
  s.change("job");
  assert.deepEqual(savedOf(s), { kind: "other", boss: false, level: 160, base: 340, flame: "black", job: "데몬어벤져", score: 90, chu: 3, sum: 0, price: 1000 });
  assert.match(s.html("total"), /<span>사용한 불꽃<\/span><b>0개<\/b>/);
  assert.match(s.html("total"), /이전 유지/);
  assert.match(s.out.msg.textContent, /처음부터 다시 시작/);
  assert.equal(s.out.log.children.length, 0);
  // 허용 목록 밖 값(조작된 폼)은 기본값이 된다
  s.inputs.flame.value = "<img>"; s.inputs.kind.value = "<b>"; s.inputs.chu.value = "9";
  s.change("flame");
  assert.equal(savedOf(s).flame, "eternal"); assert.equal(savedOf(s).kind, "other"); assert.equal(savedOf(s).chu, 3);
  assert.equal(s.out.msg.className, "muted");
  // 무기로 바꾸면 공/마 추옵 조건으로 진행한다
  s.inputs.kind.value = "weapon"; s.inputs.boss.checked = true; s.inputs.level.value = "200"; s.inputs.job.value = "STR"; s.inputs.chu.value = "4";
  s.change("kind");
  s.click("step");
  assert.match(s.html("current"), /<span>공격력 추옵<\/span>/);
  assert.match(s.out.log.children[0].textContent, /공격력 (\d추|없음) · 보공\+데미지 \d+%/);
  assert.match(s.out.cmpnote.textContent, /평균 [\d,]+개가 필요합니다/);
});

test("미확인·잘못된 입력은 이유만 보이고 [1회 사용]·[조건까지 자동] 버튼이 비활성되어 동작하지 않는다", () => {
  const s = setup();
  s.render();
  const expectBlocked = (re) => {
    assert.equal(s.out.msg.className, "err");
    assert.match(s.out.msg.textContent, re);
    assert.equal(s.buttons.step.disabled, true); assert.equal(s.buttons.auto.disabled, true);
    assert.equal(s.out.current.children.length, 0); assert.equal(s.out.compare.children.length, 0); assert.equal(s.out.cmpnote.textContent, "");
    s.click("step"); s.click("auto");
    assert.equal(s.queue.length, 0); assert.equal(s.out.log.children.length, 0);
  };
  s.inputs.kind.value = "weapon"; s.inputs.boss.checked = false; s.change("kind");
  expectBlocked(/보스 장비가 아닌 무기/);
  s.inputs.boss.checked = true; s.inputs.base.value = "0"; s.change("base");
  expectBlocked(/1~1000/);
  s.inputs.base.value = "340"; s.change("base");
  assert.equal(s.out.msg.className, "muted"); assert.equal(s.buttons.step.disabled, false); assert.equal(s.buttons.auto.disabled, false);
  s.inputs.kind.value = "other"; s.inputs.job.value = "데몬어벤져"; s.inputs.level.value = "250"; s.change("level");
  expectBlocked(/데몬어벤져 기준의 레벨 250/);
  s.inputs.level.value = "251"; s.change("level");
  expectBlocked(/1~250/);
  s.inputs.level.value = ""; s.change("level");
  expectBlocked(/1~250/);
  s.inputs.level.value = "200"; s.inputs.score.value = ""; s.change("score");
  expectBlocked(/환산 기준/);
  s.inputs.score.value = "120"; s.inputs.price.value = "-1"; s.change("price");
  expectBlocked(/가격/);
  s.inputs.price.value = ""; s.change("price");                                  // 가격을 비우면 0
  assert.equal(s.out.msg.className, "muted"); assert.equal(savedOf(s).price, 0);
});

test("나올 수 없는 조건(확률 0): 안내하고 자동 실행만 막는다 ([1회 사용]은 가능)", () => {
  const s = setup({ stored: { score: 9999 } });
  s.render();
  assert.equal(s.out.msg.className, "muted");
  assert.match(s.out.cmpnote.textContent, /이 조건은 나올 수 없습니다/);
  assert.equal(s.out.compare.children.length, 0);
  assert.equal(s.buttons.auto.disabled, true); assert.equal(s.buttons.step.disabled, false);
  s.click("auto");
  assert.equal(s.queue.length, 0);
  assert.match(s.out.msg.textContent, /나올 수 없어 자동 실행을 하지 않습니다/);
  s.click("step");
  assert.match(s.html("total"), /<b>1개<\/b>/);
  // 강력한 불꽃 + 7단계 공/마(1추)도 나올 수 없다
  const w = setup({ stored: { kind: "weapon", flame: "strong", chu: 1 } });
  w.render();
  assert.match(w.out.cmpnote.textContent, /이 조건은 나올 수 없습니다/);
  assert.equal(w.buttons.auto.disabled, true);
  // 조건을 바꾸면 다시 켜진다
  w.inputs.chu.value = "2"; w.change("chu");
  assert.equal(w.buttons.auto.disabled, false);
});

test("다시 그려도 이벤트가 중복으로 걸리지 않고 이전 자동 실행은 멈춘다", () => {
  const s = setup({ random: rng32(43) });
  s.render();
  s.inputs.score.value = "200"; s.change("score");
  s.click("auto");
  s.render();
  assert.equal(s.listeners.click.length, 1);
  assert.equal(s.listeners.change.length, 1);
  s.flush();
  assert.match(s.html("total"), /<b>0개<\/b>/);
  s.click("step");
  assert.match(s.html("total"), /<b>1개<\/b>/);
});

test("모르는 동작·다른 카드 이벤트는 무시한다", () => {
  const s = setup();
  s.render();
  s.click("nothing");
  s.listeners.click.forEach((fn) => fn({ target: { closest: () => ({ dataset: { simAct: "zz:step" } }) } }));
  s.listeners.click.forEach((fn) => fn({ target: { closest: () => null } }));
  assert.match(s.html("total"), /<b>0개<\/b>/);
});
