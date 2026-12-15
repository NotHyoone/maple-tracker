// 환생의 불꽃(장비 추가옵션) 시뮬레이터의 순수 계산부. DOM·전역 난수에 기대지 않고, 난수 함수는 호출하는 쪽이 넘긴다(테스트는 rng32 시드).
//
// 수치표는 web/rules/flame.json (flames·boss·line_count_pct·options 는 공식 안내, 옵션 수치 공식은 커뮤니티 교차 확인 — docs/rules-sources.md).
// 용어: tier = 뽑기 결과의 1~5 번째 단계 확률 칸, stage = 화면·공식의 "n단계" (보스 장비는 tier + 2, 아니면 tier).
// 1회 사용 = 줄 수 뽑기(보스 장비는 4줄 고정) → 후보에서 옵션을 중복 없이 같은 확률로 뽑기 → 줄마다 단계 뽑기.
//   이전(현재 가진) 결과와 옵션·단계가 모두 같으면 다시 뽑는다(같은 불꽃 1개로). 검은 불꽃은 새 결과가 정지 조건을 채우면 항상 새 결과를 쓰고(플레이어가 목표를 채운 쪽을 고름), 못 채웠을 때만 비교값이 더 높은 쪽(낮으면 이전 결과)을 유지한다.
// 줄 = { id, label, keys, unit, minus, stage, value }. value 는 키마다 더해지는 수치이고 수치를 모르면(방어력·이동속도·점프력, 250제 HP/MP 등) null.
// 입력(input)은 폼 값에 환산 계수(coef)를 더한 것이다. coef 는 coefFor() 로 만든다.
import { addOptionCoefficients, addOptionScore } from "./addoption.js";

export const LOG_MAX = 20;                  // 상태에 남기는 최근 기록 수
export const KINDS = ["other", "weapon"];   // 무기 외(방어구·장신구) / 무기
export const FLAMES = ["strong", "eternal", "black", "abyss"];
export const JOBS = ["STR", "DEX", "INT", "LUK", "제논", "데몬어벤져"];
export const MAX_LEVEL = 250;
export const MAX_BASE = 1000;               // 무기 기본 공격력(마력) 입력 상한
export const BOSS_TOP_STAGE = 7;            // 보스 장비의 최고 단계. n추 = BOSS_TOP_STAGE + 1 - 단계 → 1추=7단계 … 5추=3단계
export const MAX_REDRAW = 100;              // 같은 결과 다시 뽑기 안전 상한(후보가 아주 적은 시험용 표에서 무한 반복 방지)

export const DEFAULT_INPUT = {
  kind: "other", boss: true, level: 200, base: 340, flame: "eternal", job: "STR", score: 120, chu: 3, sum: 0, price: 0,
};

/** 시작 상태. lines = 지금 가진 결과(아직 안 돌렸으면 빈 배열), used = 사용한 불꽃 수, keeps = 검은 불꽃으로 이전 결과를 유지한 횟수 */
export function newState() {
  return { lines: [], used: 0, keeps: 0, log: [] };
}

const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const copy = (state) => ({ ...state, lines: [...(state.lines ?? [])], log: [...(state.log ?? [])] });

/** 직업 기준 → 환산 계수 (add_option.json). 제논·데몬어벤져는 special, 나머지는 주스탯 기준 general */
export function coefFor(addOptionRules, job) {
  return addOptionCoefficients(addOptionRules, job, job);
}

/** 이 직업 기준에서 유효한 공격력 계열 옵션 키: INT 는 마력, 나머지는 공격력 */
export const atkKey = (input) => (input?.job === "INT" ? "magic_power" : "attack_power");

// ---------- 후보·수치 ----------

/** 장비 종류·레벨에서 뽑힐 수 있는 옵션 후보(레벨 조건을 만족하는 것만). 규칙이 없으면 [] */
export function candidates(rules, input) {
  const list = rules?.options?.[input?.kind === "weapon" ? "weapon" : "other"];
  if (!Array.isArray(list)) return [];
  return list.filter((o) => (o.min_level ?? 0) <= input.level);
}

/** 보스 무기의 공격력·마력 추옵 값: ceil(base × (floor(L/40)+1) × n × 1.1^(n-3) / 100). 정수 연산이라 부동소수 오차가 없다. n < 3 은 미확인(null) */
export function weaponAttack(base, level, stage) {
  if (!isInt(stage) || stage < 3) return null;
  const k = stage - 3, num = base * (Math.floor(level / 40) + 1) * stage * 11 ** k, den = 100 * 10 ** k;
  const q = (num - (num % den)) / den;
  return num % den ? q + 1 : q;
}

/**
 * 옵션 한 줄이 stage 단계일 때 키마다 더해지는 수치. 수치를 모르면 null(화면은 단계만 표시, 환산에 쓰지 않음).
 * 공식은 flame.json formulas 참고. 단일 스탯의 250제는 단계당 12, 250제 HP/MP 는 미확인.
 */
export function valueOf(option, stage, input) {
  const L = input.level, n = stage;
  switch (option?.type) {
    case "single": return (Math.floor((L === 250 ? 220 : L) / 20) + 1) * n;
    case "dual": return (Math.floor(L / 40) + 1) * n;
    case "hp_mp": return L === 250 ? null : Math.floor(L / 10) * 30 * n;
    case "flat": return option.per * n;
    case "weapon_attack": return option.keys[0] === atkKey(input) ? weaponAttack(input.base, L, n) : null; // 유효하지 않은 쪽(예: INT 의 공격력)은 기본값을 몰라 수치 없음
    default: return null;
  }
}

/** 단계 확률 [1~5] (비율, 합 1) */
export function tierProbs(rules, input) {
  const pct = rules?.flames?.[input?.flame]?.tier_pct ?? [];
  const sum = pct.reduce((a, b) => a + b, 0);
  return sum > 0 ? pct.map((p) => p / sum) : pct.map(() => 0);
}

/** 줄 수 확률 {줄 수: 확률}. 보스 장비는 4줄 고정 */
export function lineCountProbs(rules, input) {
  if (input?.boss) return { [rules?.boss?.lines ?? 4]: 1 };
  const raw = rules?.line_count_pct ?? {}, out = {};
  let sum = 0;
  for (const k of [1, 2, 3, 4]) sum += Number(raw[k]) || 0;
  for (const k of [1, 2, 3, 4]) if (Number(raw[k]) > 0) out[k] = Number(raw[k]) / sum;
  return out;
}

const stageBonus = (rules, input) => (input.boss ? (rules?.boss?.stage_bonus ?? 2) : 0);

/** 줄의 수치 문구("+24", "+10%", "-25"). 수치를 모르면 null */
export function valueText(line) {
  return isNum(line?.value) ? `${line.minus ? "-" : "+"}${line.value}${line.unit ?? ""}` : null;
}

/** 줄 목록 → add_option 의 option 객체(같은 스탯에 붙은 단일+이중 스탯은 합산). 수치 없는 줄은 건너뛴다 */
export function optionObject(lines) {
  const o = {};
  for (const line of lines ?? []) {
    if (!isNum(line.value)) continue;
    for (const key of line.keys) o[key] = (o[key] ?? 0) + line.value;
  }
  return o;
}

/** 환산값(무기 외). 계수가 없으면 null */
export function scoreOf(lines, input) {
  return input?.coef ? addOptionScore(optionObject(lines), input.coef) : null;
}

/** 무기 결과 요약: atk = 유효한 공/마 줄의 수치(없으면 0), atkStage = 그 줄 단계(없으면 null), bd = 보스%+데미지% 합 */
export function weaponStats(lines, input) {
  const key = atkKey(input);
  let atk = 0, atkStage = null, bd = 0;
  for (const line of lines ?? []) {
    const k = line.keys[0];
    if (k === key && isNum(line.value)) { atk = line.value; atkStage = line.stage; }
    else if ((k === "boss_damage" || k === "damage") && isNum(line.value)) bd += line.value;
  }
  return { atk, atkStage, bd };
}

/** 공/마 n추 → 그 단계의 공/마 수치(목표 기준값). 1추=7단계 … 5추=3단계 */
export const chuStage = (chu) => BOSS_TOP_STAGE + 1 - chu;
export const chuThreshold = (input) => weaponAttack(input.base, input.level, chuStage(input.chu));
/** 단계 → 몇 추인지 (3~7단계 → 5~1추, 그 밖은 null) */
export const chuOf = (stage) => (isInt(stage) && stage >= 3 && stage <= BOSS_TOP_STAGE ? BOSS_TOP_STAGE + 1 - stage : null);

/** 정지 조건을 만족하는 줄 모음인가. 무기 외: 환산 ≥ 기준, 무기: 공/마 수치 ≥ n추 수치 그리고 보공+데미지 합 ≥ 기준 */
export function meetsGoal(lines, input) {
  if (!lines?.length) return false;
  if (input.kind === "weapon") {
    const w = weaponStats(lines, input);
    return w.atk >= chuThreshold(input) && w.bd >= input.sum;
  }
  const s = scoreOf(lines, input);
  return s != null && s >= input.score;
}

export const isDone = (state, input) => meetsGoal(state.lines, input);

/** 검은 불꽃의 비교값: 무기 외 [환산값], 무기 [공/마 수치, 보공+데미지 합] (앞에서부터 사전식 비교) */
function rankOf(lines, input) {
  if (input.kind === "weapon") { const w = weaponStats(lines, input); return [w.atk, w.bd]; }
  return [scoreOf(lines, input) ?? 0];
}

function lower(a, b) { // a < b (사전식)
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// ---------- 입력 검사 ----------

/** 입력 검사. 문제 없으면 null, 있으면 사용자에게 보일 이유(미확인으로 막는 경우 포함). 나올 수 없는 조건(확률 0)은 여기서 보지 않는다 */
export function inputError(input) {
  const i = input ?? {};
  if (!KINDS.includes(i.kind)) return "장비 종류(무기 외/무기)를 고르세요.";
  if (!isInt(i.level) || i.level < 1 || i.level > MAX_LEVEL) return `장비 레벨을 1~${MAX_LEVEL} 사이의 정수로 입력하세요.`;
  if (!FLAMES.includes(i.flame)) return "불꽃 종류를 고르세요.";
  if (!JOBS.includes(i.job)) return "직업 기준을 고르세요.";
  if (i.kind === "weapon") {
    if (!isInt(i.base) || i.base < 1 || i.base > MAX_BASE) return `무기의 기본 공격력(마력)을 1~${MAX_BASE} 사이의 정수로 입력하세요.`;
    if (!i.boss) return "보스 장비가 아닌 무기는 1~2단계 공격력·마력 공식이 출처마다 달라 수치를 확인하지 못해 지원하지 않습니다(보스 장비를 체크하세요).";
  }
  if (i.job === "데몬어벤져" && i.level === MAX_LEVEL) return "데몬어벤져 기준의 레벨 250 장비는 최대 HP 추가옵션 수치를 확인하지 못해 지원하지 않습니다.";
  if (i.kind === "weapon") {
    if (!isInt(i.chu) || i.chu < 1 || i.chu > 5) return "공/마 추옵은 1~5추 중에서 고르세요.";
    if (!isNum(i.sum) || i.sum < 0) return "보공%+데미지% 합 기준을 0 이상의 숫자로 입력하세요.";
  } else {
    if (!isNum(i.score) || i.score < 0) return "환산 기준을 0 이상의 숫자로 입력하세요.";
    if (!i.coef) return "직업 기준의 환산 계수를 찾지 못했습니다.";
  }
  if (i.price != null && !(isNum(i.price) && i.price >= 0)) return "불꽃 1개 가격을 0 이상의 숫자로 입력하세요(비우면 0).";
  return null;
}

// ---------- 뽑기 ----------

const sumOf = (arr) => arr.reduce((a, b) => a + b, 0);

const planCache = new WeakMap(); // rules 객체 → (input 객체 → 계획). 같은 입력 객체로 flameStep 을 여러 번 부를 때(1회씩 누르기·시험) 다시 만들지 않는다. input 은 바꾸지 않는다고 본다

/** 입력마다 한 번 만들어 두는 뽑기 계획: 후보(단계별 수치 포함)와 누적 확률 */
function makePlan(rules, input) {
  if (rules === null || typeof rules !== "object") return buildPlan(rules, input);
  let byInput = planCache.get(rules);
  if (!byInput) { byInput = new WeakMap(); planCache.set(rules, byInput); }
  let plan = byInput.get(input);
  if (!plan) { plan = buildPlan(rules, input); byInput.set(input, plan); }
  return plan;
}

function buildPlan(rules, input) {
  const bonus = stageBonus(rules, input), probs = tierProbs(rules, input), counts = lineCountProbs(rules, input);
  const cum = (arr) => { let a = 0; return arr.map((p) => (a += p)); };
  const cands = candidates(rules, input).map((o) => ({
    id: o.id, label: o.label, keys: o.keys, unit: o.unit ?? "", minus: !!o.minus, values: probs.map((_, t) => valueOf(o, t + 1 + bonus, input)),
  }));
  const countKeys = Object.keys(counts).map(Number);
  if (!(sumOf(probs) > 0)) throw new RangeError("불꽃 단계 확률표가 없습니다.");
  if (!cands.length) throw new RangeError("뽑을 수 있는 옵션 후보가 없습니다.");
  if (!countKeys.length) throw new RangeError("옵션 개수 확률표가 없습니다.");
  return { cands, bonus, probs, tierCum: cum(probs), countKeys, countCum: cum(countKeys.map((k) => counts[k])) };
}

/** 누적 확률 cum 에서 x(0~1) 가 속하는 칸. 확률 0 인 칸은 고르지 않는다 */
function pickCum(cum, x) {
  for (let i = 0; i < cum.length; i++) {
    const lo = i ? cum[i - 1] : 0;
    if (cum[i] > lo && x < cum[i]) return i;
  }
  for (let i = cum.length - 1; i >= 0; i--) if (cum[i] > (i ? cum[i - 1] : 0)) return i; // x 가 1 이상이면 마지막 유효 칸
  return 0;
}

function rollLines(plan, random) {
  const n = plan.cands.length;
  const k = Math.min(n, plan.countKeys[pickCum(plan.countCum, random())]);
  const idx = Array.from({ length: n }, (_, i) => i);
  const lines = [];
  for (let i = 0; i < k; i++) { // 부분 Fisher-Yates: 중복 없이 같은 확률로
    const j = i + Math.min(n - i - 1, Math.floor(random() * (n - i)));
    [idx[i], idx[j]] = [idx[j], idx[i]];
    const c = plan.cands[idx[i]], t = pickCum(plan.tierCum, random());
    lines.push({ id: c.id, label: c.label, keys: c.keys, unit: c.unit, minus: c.minus, stage: t + 1 + plan.bonus, value: c.values[t] });
  }
  return lines;
}

/** 옵션·단계가 모두 같은 결과인지 비교하는 키(순서 무관) */
const resultKey = (lines) => lines.map((l) => `${l.id}:${l.stage}`).sort().join("|");

/** s(복사본)를 불꽃 1개를 쓴 결과로 고친다 */
function apply(plan, s, input, random) {
  const heldKey = s.lines.length ? resultKey(s.lines) : null;
  let lines = rollLines(plan, random), redraws = 0;
  while (heldKey !== null && resultKey(lines) === heldKey && redraws < MAX_REDRAW) { lines = rollLines(plan, random); redraws++; }
  // 검은 불꽃: 새 결과가 정지 조건을 채우면 비교값과 관계없이 채택하고, 못 채웠을 때만 비교값이 낮은 새 결과를 버린다
  const kept = input.flame === "black" && s.lines.length > 0 && !meetsGoal(lines, input) && lower(rankOf(lines, input), rankOf(s.lines, input));
  if (!kept) s.lines = lines;
  s.used++;
  if (kept) s.keeps++;
  const event = { n: s.used, lines, kept, redraws };
  s.log.push(event);
  if (s.log.length > LOG_MAX) s.log.shift();
  return event;
}

function checkInput(input) {
  const why = inputError(input);
  if (why) throw new RangeError(why);
}

/**
 * 불꽃 1개 사용. state 는 바꾸지 않고 새 상태를 돌려준다. rules = flame.json, input = 폼 값 + coef.
 * 이미 정지 조건을 만족하면 사용하지 않고 event 가 null. 입력이 잘못되면 RangeError.
 * 반환 {state, event}. event = { n(몇 번째), lines(이번에 나온 결과), kept(검은 불꽃: 이전 결과 유지), redraws(같은 결과라 다시 뽑은 횟수) }
 */
export function flameStep(rules, state, input, random) {
  checkInput(input);
  if (isDone(state, input)) return { state, event: null };
  const next = copy(state);
  const event = apply(makePlan(rules, input), next, input, random);
  return { state: next, event };
}

/** 정지 조건을 만족하거나 maxSteps 개 쓸 때까지 계속한다. 이어 부르면 이어서 진행해 청크 실행에 쓴다. 반환 {state, steps, reached, capped} */
export function runUntil(rules, state, input, random, { maxSteps = 1e6 } = {}) {
  checkInput(input);
  const s = copy(state), plan = makePlan(rules, input);
  let steps = 0;
  while (!isDone(s, input) && steps < maxSteps) { apply(plan, s, input, random); steps++; }
  const reached = isDone(s, input);
  return { state: s, steps, reached, capped: !reached };
}

// ---------- 정확한 확률 ----------

const SCALE = 1e6; // 환산값은 소수(HP/35 등)가 있어 정수로 바꿔 더한다(같은 값은 같은 키로 합쳐진다)

/** 후보 c 가 단계 t(0~4)에서 목표 계산에 더하는 정수 기여값 */
function contribution(c, t, input) {
  const v = c.values[t];
  if (input.kind === "weapon") {
    if (c.keys[0] === atkKey(input)) return isNum(v) && v >= chuThreshold(input) ? 1 : 0; // 짝수는 보공+데미지, 홀수 비트는 "공/마 조건 충족"
    if (c.keys[0] === "boss_damage" || c.keys[0] === "damage") return isNum(v) ? 2 * v : 0;
    return 0;
  }
  let sum = 0;
  for (const key of c.keys) {
    if (!isNum(v)) break;
    const w = input.coef.weights[key];
    if (isNum(w)) sum += v * w;
    if (key === "max_hp" && input.coef.hpDivisor) sum += v / input.coef.hpDivisor;
  }
  return Math.round(sum * SCALE);
}

const binom = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return Math.round(r); };

/**
 * 불꽃 1개를 썼을 때 정지 조건을 만족할 정확한 확률(0~1). 줄 수 분포 × (후보 n개 중 k개 비복원 균등 선택) × 줄마다 독립인 단계 분포.
 * 후보별 기여 분포를 다항식처럼 합성하는 DP(후보를 하나씩 넣으며 "고른 개수 × 기여 합"별 확률 질량을 모음)이고 나눗셈은 C(n,k)로 한다.
 * "이전과 같은 결과면 다시 뽑는다"는 반영하지 않는다(문서 참고): 재추첨은 기대값 차이가 아주 작다.
 * 검은 불꽃도 새 결과가 조건을 채우면 항상 채택되므로 모든 불꽃 종류에서 평균 필요 개수는 1/p 이다.
 */
export function successProbability(rules, input) {
  checkInput(input);
  const plan = makePlan(rules, input), n = plan.cands.length, counts = lineCountProbs(rules, input);
  const dists = plan.cands.map((c) => {
    const d = new Map();
    plan.probs.forEach((p, t) => { if (p > 0) { const key = contribution(c, t, input); d.set(key, (d.get(key) ?? 0) + p); } });
    return d;
  });
  const kmax = Math.min(n, Math.max(...Object.keys(counts).map(Number)));
  const g = Array.from({ length: kmax + 1 }, () => new Map());
  g[0].set(0, 1);
  for (const d of dists) {
    for (let c = kmax - 1; c >= 0; c--) { // 큰 개수부터 채워야 같은 후보를 두 번 쓰지 않는다
      for (const [sum, mass] of g[c]) {
        for (const [key, p] of d) g[c + 1].set(sum + key, (g[c + 1].get(sum + key) ?? 0) + mass * p);
      }
    }
  }
  const ok = (key) => {
    if (input.kind === "weapon") return (key & 1) === 1 && (key >> 1) >= input.sum;
    return Math.round((key / SCALE) * 10) / 10 >= input.score; // addOptionScore 와 같은 소수 첫째 자리 반올림
  };
  let total = 0;
  for (const [kStr, pk] of Object.entries(counts)) {
    const k = Math.min(Number(kStr), n);
    let hit = 0;
    for (const [key, mass] of g[k]) if (ok(key)) hit += mass;
    total += pk * (hit / binom(n, k));
  }
  return Math.min(1, total);
}
