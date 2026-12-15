// 스타포스 강화 시뮬레이터의 순수 계산부. DOM·전역 난수에 기대지 않고, 난수 함수는 호출하는 쪽이 넘긴다(테스트는 rng32 시드).
//
// 판정은 calc/starforce.js 의 expected()·simulate() 와 같은 규칙이다.
//   x = random() 한 번으로: x < 성공 → nextStar, x < 성공+파괴 → 파괴(흔적 성급으로, 같은 장비 n개 소모), 그 밖 → 유지.
//   확률·비용·흔적은 odds / attemptCost / trace 를 그대로 쓰고, 15성 이상 실패는 하락 없이 유지다.
// 사용 메소(meso)는 강화 시도 비용만 더한다(파괴 복구에 쓴 같은 장비는 개수만 itemsUsed 에 센다 — expected 의 meso·items 와 같은 구분).
import { odds, attemptCost, nextStar, trace, maxStar } from "./starforce.js";

export const LOG_MAX = 20; // 상태에 남기는 최근 기록 수
export const MVP_RATES = [0, 0.03, 0.05, 0.1];
export const SF_EVENTS = ["cost30", "destroy30", "fiveTenFifteen", "onePlusOne"];

export const DEFAULT_INPUT = {
  level: 200, star: 0, target: 17, starcatch: true, safeguard: [], mvp: 0, pcroom: false, events: [],
};

/** 시작 상태. star = 시작 성급 */
export function newState(star = 0) {
  return { star, attempts: 0, meso: 0, destroys: 0, itemsUsed: 0, successes: 0, fails: 0, log: [] };
}

const isInt = (v) => typeof v === "number" && Number.isInteger(v);

/** 레벨·목표만 보는 검사 (상태와 무관). 문제 없으면 null */
function configError(rules, input) {
  const { level, target } = input ?? {};
  if (!isInt(level) || level < 1) return "장비 레벨을 1 이상의 정수로 입력하세요.";
  const max = maxStar(rules, level);
  if (max <= 0) return `Lv.${level} 장비는 스타포스 강화를 할 수 없습니다.`;
  if (!isInt(target) || target < 1) return "목표 성급을 1 이상의 정수로 입력하세요.";
  if (target > max) return `Lv.${level} 장비는 최대 ${max}성까지 강화할 수 있습니다.`;
  return null;
}

/** 입력 검사. input = { level, star, target }(+옵션). 문제 없으면 null, 있으면 사용자에게 보일 이유 문자열 */
export function inputError(rules, input) {
  const { level, star, target } = input ?? {};
  // 레벨 → 시작 성급 → 목표(정수·최대 성급) → 시작과 목표 비교 순으로 첫 문제만 알린다
  if (!isInt(level) || level < 1 || maxStar(rules, level) <= 0) return configError(rules, input);
  if (!isInt(star) || star < 0) return "시작 성급을 0 이상의 정수로 입력하세요.";
  const why = configError(rules, input);
  if (why) return why;
  return star >= target ? "목표 성급은 시작 성급보다 커야 합니다." : null;
}

/** 저장값·폼 값을 입력으로 정리. 값이 틀리면 defaults 의 값을 쓴다. 정수 여부·범위(레벨·성급)는 inputError 가 따로 본다 */
export function normalizeInput(raw, rules, defaults = DEFAULT_INPUT) {
  const r = raw && typeof raw === "object" ? raw : {};
  const int = (v, d) => (typeof v === "number" && Number.isInteger(v) ? v : d);
  const bool = (v, d) => (typeof v === "boolean" ? v : d);
  const stars = rules?.safeguard?.stars ?? [];
  const list = (v, allowed, d) => (Array.isArray(v) ? [...new Set(v)].filter((x) => allowed.includes(x)) : d);
  return {
    level: int(r.level, defaults.level),
    star: int(r.star, defaults.star),
    target: int(r.target, defaults.target),
    starcatch: true, // 2026-03-19부터 성공 확률 배율을 항상 적용(rules.starcatch.always_from). 저장값은 무시
    safeguard: list(r.safeguard, stars, defaults.safeguard),
    mvp: MVP_RATES.includes(r.mvp) ? r.mvp : defaults.mvp,
    pcroom: bool(r.pcroom, defaults.pcroom),
    events: defaults.events, // 이벤트는 저장하지 않는다: 화면을 열 때마다 진행 중인 이벤트로 정한다
  };
}

/** n성에서 한 번 시도할 때의 확률·비용·결과 성급. cache(Map)를 주면 같은 입력의 성급별 계산을 재사용 */
function plan(rules, input, n, max, cache) {
  let p = cache?.get(n);
  if (p) return p;
  const o = odds(rules, n, input), tr = trace(rules, n);
  p = {
    success: o.success, destroy: o.destroy, cost: attemptCost(rules, input.level, n, input),
    next: nextStar(n, input.target, max, input), traceStar: tr.star, items: tr.items,
  };
  cache?.set(n, p);
  return p;
}

/** s(복사본)를 한 번 시도한 결과로 고친다. 이미 목표면 null */
function apply(rules, s, input, max, random, cache) {
  if (s.star >= input.target) return null;
  const from = s.star, p = plan(rules, input, from, max, cache), x = random();
  let result, to;
  if (x < p.success) { result = "success"; to = p.next; s.successes++; }
  else if (x < p.success + p.destroy) { result = "destroy"; to = p.traceStar; s.destroys++; s.itemsUsed += p.items; s.fails++; }
  else { result = "keep"; to = from; s.fails++; }
  s.star = to; s.attempts++; s.meso += p.cost;
  const event = { from, to, result, cost: p.cost };
  s.log.push(event);
  if (s.log.length > LOG_MAX) s.log.shift();
  return event;
}

const copy = (state) => ({ ...state, log: [...(state.log ?? [])] });

/**
 * 1회 시도. state 는 바꾸지 않고 새 상태를 돌려준다.
 * 반환 {state, event}. 이미 목표 성급이면 시도하지 않고 event 가 null. 레벨·목표가 잘못되면 RangeError.
 */
export function starforceStep(rules, state, input, random) {
  const why = configError(rules, input);
  if (why) throw new RangeError(why);
  const next = copy(state);
  const event = apply(rules, next, input, maxStar(rules, input.level), random, null);
  return { state: event ? next : state, event };
}

/**
 * 목표 성급에 닿거나 maxSteps 번 시도할 때까지 계속한다. 같은 호출을 이어 부르면(청크 실행) 이어서 진행한다.
 * 반환 {state, steps: 이번에 한 시도 수, reached: 목표 도달, capped: 도달 못 하고 상한에서 멈춤}
 */
export function runUntil(rules, state, input, random, { maxSteps = 1e6 } = {}) {
  const why = configError(rules, input);
  if (why) throw new RangeError(why);
  const s = copy(state), max = maxStar(rules, input.level), cache = new Map();
  let steps = 0;
  while (s.star < input.target && steps < maxSteps) {
    apply(rules, s, input, max, random, cache);
    steps++;
  }
  const reached = s.star >= input.target;
  return { state: s, steps, reached, capped: !reached };
}
