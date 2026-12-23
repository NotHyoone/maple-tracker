// HEXA 스탯 강화 시뮬레이터의 순수 계산부. DOM·전역 난수에 기대지 않고, 난수 함수는 호출하는 쪽이 넘긴다(테스트는 rng32 시드).
// rules = web/rules/hexa_stat.json
//
// 스탯 코어 = 메인 1줄(main) + 에디셔널 2줄(add1·add2). 1회 강화마다 셋 중 한 줄이 1 오른다.
//   random() 한 번으로: x < 메인 확률 → main, x < 메인 + 에디셔널1 확률 → add1, 그 밖 → add2.
//   메인 확률과 조각 비용은 강화 전 메인 레벨로 정하고, 나머지 확률은 10 미만인 에디셔널 줄이 나눠 갖는다.
// 조각(fragments)은 강화에 쓴 조각, meso 는 초기화에 쓴 메소다(개방 비용은 넣지 않는다).

export const LOG_MAX = 20; // 상태에 남기는 최근 기록 수

export const DEFAULT_INPUT = { core: 1, target: 8, sunday: false };

/** 시작 상태 (세 줄 0, 누적 0) */
export function newState() {
  return { main: 0, add1: 0, add2: 0, attempts: 0, fragments: 0, resets: 0, meso: 0, log: [] };
}

/** 코어 레벨 = 세 줄의 합 */
export const coreLevel = (state) => state.main + state.add1 + state.add2;

const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const validCore = (rules, core) => isInt(core) && Object.prototype.hasOwnProperty.call(rules.cores, core);
const validTarget = (rules, target) => isInt(target) && target >= 1 && target <= rules.line_max;

/** 입력 검사. input = { core, target }(+sunday). 문제 없으면 null, 있으면 사용자에게 보일 이유 문자열 */
export function inputError(rules, input) {
  if (!validCore(rules, input?.core)) return "스탯 코어를 I~IV 중에서 고르세요.";
  if (!validTarget(rules, input.target)) return `목표 메인 레벨을 1~${rules.line_max}의 정수로 입력하세요.`;
  return null;
}

/** 저장값·폼 값을 입력으로 정리. 값이 틀리면 defaults 의 값을 쓴다. 썬데이 체크는 저장하지 않아 항상 defaults */
export function normalizeInput(raw, rules, defaults = DEFAULT_INPUT) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    core: validCore(rules, r.core) ? r.core : defaults.core,
    target: validTarget(rules, r.target) ? r.target : defaults.target,
    sunday: defaults.sunday,
  };
}

/** 강화 전 메인 레벨이 main 일 때의 메인 상승 확률 */
export function mainChance(rules, main, sunday = false) {
  const p = rules.main_chance[main];
  return sunday && main >= rules.sunday.min_main_level ? p * rules.sunday.multiplier : p;
}

/** 다음 1회의 줄별 확률 {main, add1, add2} */
export function odds(rules, state, input) {
  const open1 = state.add1 < rules.line_max, open2 = state.add2 < rules.line_max;
  if (!open1 && !open2) return { main: 1, add1: 0, add2: 0 };
  const main = mainChance(rules, state.main, input?.sunday), share = (1 - main) / (open1 && open2 ? 2 : 1);
  return { main, add1: open1 ? share : 0, add2: open2 ? share : 0 };
}

/** 다음 1회 강화에 드는 조각 수 */
export const fragmentCost = (rules, state) => rules.fragment_cost[state.main];

function push(s, event) {
  s.log.push(event);
  if (s.log.length > LOG_MAX) s.log.shift();
  return event;
}

/** s(복사본)를 한 번 강화한다. 코어 레벨이 최대면 난수를 쓰지 않고 null */
function apply(rules, s, input, random) {
  if (coreLevel(s) >= rules.core_max) return null;
  const o = odds(rules, s, input), cost = fragmentCost(rules, s), x = random();
  // add2 가 막혀 있으면 소수 오차로 add2 에 떨어지지 않게 add1 로 본다
  const line = x < o.main ? "main" : o.add2 === 0 || x < o.main + o.add1 ? "add1" : "add2";
  const from = s[line];
  s[line] = from + 1;
  s.attempts++;
  s.fragments += cost;
  return push(s, { type: "up", line, from, to: from + 1, cost });
}

/** s(복사본)의 세 줄을 0으로 되돌리고 메소를 더한다. 쓴 조각은 그대로다 */
function applyReset(rules, s, core) {
  const meso = rules.cores[core].reset_meso, level = coreLevel(s);
  s.main = 0; s.add1 = 0; s.add2 = 0;
  s.resets++;
  s.meso += meso;
  return push(s, { type: "reset", level, meso });
}

const copy = (state) => ({ ...state, log: [...(state.log ?? [])] });

/** 1회 강화. state 는 바꾸지 않고 새 상태를 돌려준다. 반환 {state, event}. 코어 레벨이 최대면 event 가 null */
export function hexaStep(rules, state, input, random) {
  const next = copy(state);
  const event = apply(rules, next, input, random);
  return { state: event ? next : state, event };
}

/** 초기화를 할 수 없는 이유. 할 수 있으면 null */
export function resetError(rules, state) {
  const level = coreLevel(state);
  return level < rules.reset_min_level ? `코어 레벨 ${rules.reset_min_level} 이상이어야 초기화할 수 있습니다 (현재 ${level}).` : null;
}

/**
 * 코어 초기화. state 는 바꾸지 않는다. 반환 {state, event, error}.
 * 코어 레벨이 모자라면 거부한다(event null, error 에 이유). 코어 값이 잘못되면 RangeError.
 */
export function hexaReset(rules, state, input) {
  if (!validCore(rules, input?.core)) throw new RangeError("스탯 코어를 I~IV 중에서 고르세요.");
  const error = resetError(rules, state);
  if (error) return { state, event: null, error };
  const next = copy(state);
  const event = applyReset(rules, next, input.core);
  return { state: next, event, error: null };
}

/**
 * 남은 강화를 모두 메인에 써도 목표에 못 닿는가. 이때 코어 레벨은 main + core_max - target 보다 크므로
 * (목표 <= 10, 최대 20) 항상 초기화 조건(10 이상)을 만족한다.
 */
export const isHopeless = (rules, state, target) =>
  state.main < target && state.main + (rules.core_max - coreLevel(state)) < target;

/**
 * 메인이 목표에 닿거나 maxSteps 번 강화할 때까지 계속한다. 목표에 못 닿게 되면 바로 초기화한다(초기화는 강화 횟수에 안 센다).
 * 같은 호출을 이어 부르면(청크 실행) 이어서 진행한다.
 * 반환 {state, steps: 이번에 한 강화 수, reached: 목표 도달, capped: 도달 못 하고 상한에서 멈춤}
 */
export function runUntil(rules, state, input, random, { maxSteps = 1e6 } = {}) {
  const why = inputError(rules, input);
  if (why) throw new RangeError(why);
  const s = copy(state);
  let steps = 0;
  while (s.main < input.target) {
    if (isHopeless(rules, s, input.target)) { applyReset(rules, s, input.core); continue; }
    if (steps >= maxSteps) break;
    apply(rules, s, input, random);
    steps++;
  }
  const reached = s.main >= input.target;
  return { state: s, steps, reached, capped: !reached };
}

/**
 * 0에서 시작한 한 번의 도전을 상태 전이로 정확히 계산한다. target 이 없으면 최대 레벨까지 모두 강화한다.
 * 메인 확률·조각은 메인 레벨만으로 정해지므로 (강화 횟수, 메인 레벨) 분포면 충분하다
 * (에디셔널 두 줄이 모두 10이 되는 것은 코어 레벨 20 이후라 영향이 없다).
 */
function walk(rules, sunday, target) {
  let dist = new Array(rules.line_max + 1).fill(0), success = 0, fragments = 0;
  dist[0] = 1;
  for (let level = 0; level < rules.core_max; level++) {
    const next = new Array(dist.length).fill(0);
    dist.forEach((mass, main) => {
      if (mass === 0) return;
      // 목표에 닿으면 성공, 남은 강화로 못 닿으면 포기: 어느 쪽이든 더 강화하지 않는다
      if (target != null && (main >= target || main + (rules.core_max - level) < target)) {
        if (main >= target) success += mass;
        return;
      }
      const p = mainChance(rules, main, sunday);
      fragments += mass * rules.fragment_cost[main];
      if (p > 0) next[main + 1] += mass * p;
      next[main] += mass * (1 - p);
    });
    dist = next;
  }
  if (target != null) dist.forEach((mass, main) => { if (main >= target) success += mass; });
  return { dist, success, fragments };
}

/**
 * "목표에 못 닿게 되면 바로 초기화"하는 전략의 정확한 평균.
 * 반환 {success: 한 번 도전의 성공 확률 P, attemptFragments: 한 번 도전의 평균 조각 F,
 *       fragments: 목표까지 평균 조각 F/P, resets: 평균 초기화 횟수 1/P - 1, meso: 평균 초기화 메소}
 */
export function expected(rules, input) {
  const why = inputError(rules, input);
  if (why) throw new RangeError(why);
  const { success, fragments } = walk(rules, input.sunday, input.target);
  const resets = 1 / success - 1;
  return {
    success, attemptFragments: fragments, fragments: fragments / success,
    resets, meso: resets * rules.cores[input.core].reset_meso,
  };
}

/** 초기화 없이 코어 레벨 최대까지 강화할 때의 {fragments: 평균 조각, mainDist: 메인 레벨별 확률, meanMain} */
export function fullRun(rules, sunday = false) {
  const { dist, fragments } = walk(rules, sunday, null);
  return { fragments, mainDist: dist, meanMain: dist.reduce((sum, p, main) => sum + p * main, 0) };
}
