// 잠재능력·에디셔널 큐브 시뮬레이터의 순수 계산부. DOM·전역 난수에 기대지 않고, 난수 함수는 호출하는 쪽이 넘긴다(테스트는 rng32 시드).
//
// 규칙은 calc/potential.js 의 확률·비용(tierAttempts·resetCost·enumerateLines)과 같은 모델이다.
//   - 1회 재설정 = (등급이 레전드리가 아니면) 등급 상승 판정 + (새) 등급 표에서 세 줄 다시 뽑기.
//   - 등급 상승 확률 rate, 천장 ceiling: 같은 등급에서 ceiling 번째 시도는 반드시 상승한다(tierAttempts 의 평균 (1-(1-r)^c)/r 은
//     "상승할 때까지 시도 수 = min(기하분포, c)" 의 평균이고, potentialQuantiles 도 min(geo, ceiling)). 그래서 pity(실패 누적)가
//     ceiling-1 이면 다음 시도가 확정 상승이다. 상승하면 pity 를 0으로 되돌린다.
//   - 줄 뽑기는 enumerateLines 와 같은 '중복 제한' 규칙: 제한 계열이 한도에 닿으면 다음 줄에서 그 계열을 빼고 표기확률/(1-빠진 확률 합)으로 뽑는다.
//   - 비용은 시도 전 등급의 resetCost (등급이 오르는 시도도 오르기 전 등급의 비용).
// 기대값(baselineFor)은 이 시뮬과 같은 규칙의 (등급, 천장 카운터) 상태 점화식으로 정확히 계산한다. expectedPotential 은 "등급이 오르는 순간의 세
// 줄은 조건에 쓰지 않고 목표 등급에서 멈춘다"는 근사라서 시뮬과 평균이 다르므로(문서 참고) 비교 기준으로 쓰지 않는다.
import {
  GRADES, tableFor, resetCost, makePredicate, KINDS, conditionProbability,
} from "./potential.js";

export const LOG_MAX = 20; // 상태에 남기는 최근 기록 수
export const CUBE_KINDS = ["main", "additional"];
const KIND_KO = { main: "잠재능력", additional: "에디셔널 잠재능력" };

/** 시작 상태. grade = 시작 등급, lines 는 아직 뽑지 않은 빈 배열 */
export function newState(grade = "rare") {
  return { grade, lines: [], attempts: 0, meso: 0, tierUps: 0, pity: 0, log: [] };
}

const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const copy = (state) => ({ ...state, lines: [...(state.lines ?? [])], log: [...(state.log ?? [])] });

// ---------- 줄 뽑기 ----------

const regexCache = new Map();
const regexOf = (p) => { let r = regexCache.get(p); if (!r) { r = new RegExp(p); regexCache.set(p, r); } return r; };
const catCache = new WeakMap(); // lines → { exclusive, cats, sums(줄별 확률 합), limited(줄에 제한 계열이 있는지) }

function categoryOf(name, rules) {
  for (const [limit, pats] of [[1, rules.max1], [2, rules.max2]]) {
    for (const p of pats) if (regexOf(p).test(name)) return { key: p, limit };
  }
  return null;
}

function categoriesFor(lines, exclusive) {
  const hit = catCache.get(lines);
  if (hit && hit.exclusive === exclusive) return hit;
  const rules = exclusive || { max1: [], max2: [] };
  const cats = lines.map((line) => line.map(([n]) => categoryOf(n, rules)));
  const made = {
    exclusive, cats,
    sums: lines.map((line) => line.reduce((a, [, p]) => a + (p > 0 ? p : 0), 0)),
    limited: cats.map((c) => c.some(Boolean)),
  };
  catCache.set(lines, made);
  return made;
}

/**
 * 표(lines = [[ [이름, 확률] ... ] x3])에서 세 줄을 한 번 뽑아 옵션 이름 배열로 돌려준다. random() 을 줄마다 한 번 쓴다.
 * 중복 제한(exclusive = potential_meta.exclusive)은 enumerateLines 와 같다: 한도에 닿은 계열은 다음 줄에서 빼고 남은 확률로 정규화.
 */
export function sampleLines(lines, exclusive, random) {
  const { cats, sums, limited } = categoriesFor(lines, exclusive);
  const chosen = [];
  let counts = null;
  for (let li = 0; li < 3; li++) {
    const line = lines[li];
    let pick = -1;
    if (!counts || !limited[li]) { // 뺄 옵션이 없는 줄(첫 줄, 제한 계열이 없는 줄): 확률표 그대로
      if (!(sums[li] > 0)) throw new RangeError("옵션 확률표에서 뽑을 수 있는 옵션이 없습니다.");
      const r = random() * sums[li];
      let acc = 0;
      for (let i = 0; i < line.length; i++) {
        const p = line[i][1];
        if (!(p > 0)) continue;
        pick = i; acc += p;
        if (r < acc) break;
      }
    } else {
      let excluded = 0, total = 0;
      const allowed = new Array(line.length);
      for (let i = 0; i < line.length; i++) {
        const p = line[i][1], c = cats[li][i];
        const ok = !c || ((counts[c.key] || 0) < c.limit);
        if (!ok) excluded += p;
        allowed[i] = ok && p > 0;
        if (allowed[i]) total += p;
      }
      const norm = 1 - excluded;
      if (norm <= 0 || total <= 0) throw new RangeError("옵션 확률표에서 뽑을 수 있는 옵션이 없습니다.");
      // 확률은 p/norm 이고 반올림 오차로 합이 1과 아주 조금 다를 수 있어 합으로 한 번 더 맞춘다
      const r = random() * total;
      let acc = 0;
      for (let i = 0; i < line.length; i++) {
        if (!allowed[i]) continue;
        pick = i; acc += line[i][1];
        if (r < acc) break;
      }
    }
    chosen.push(line[pick][0]);
    const c = cats[li][pick];
    if (c) { counts = counts ?? {}; counts[c.key] = (counts[c.key] || 0) + 1; }
  }
  return chosen;
}

// ---------- 입력 검사 ----------

/** 이 부위(이름)·종류에서 모든 등급 표가 있는 레벨 목록 (오름차순). 부위가 없으면 [] */
export function availableLevels(tables, kind, part) {
  const code = tables?.parts?.[part];
  if (code == null) return [];
  const per = GRADES.map((g) => {
    const prefix = `${kind}|${g}|${code}|`;
    return new Set(Object.keys(tables.index ?? {}).filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length))));
  });
  return [...per[0]].filter((lv) => per.every((s) => s.has(lv))).sort((a, b) => a - b);
}

/** 표가 하나라도 있는 부위 이름 목록 (parts 의 순서) */
export function partNames(tables) {
  const codes = new Set(Object.keys(tables?.index ?? {}).map((k) => k.split("|")[2]));
  return Object.entries(tables?.parts ?? {}).filter(([, code]) => codes.has(String(code))).map(([name]) => name);
}

/** 옵션 조건 객체(makePredicate 용) 검사. 문제 없으면 null */
export function condError(cond) {
  if (cond == null) return null;
  if (typeof cond !== "object") return "옵션 조건이 올바르지 않습니다.";
  if (!(typeof cond.min === "number" && Number.isFinite(cond.min) && cond.min >= 1)) return "옵션 조건의 기준값을 1 이상의 숫자로 입력하세요.";
  if (cond.mode === "lines") {
    if (!Array.isArray(cond.kinds) || !cond.kinds.length || !cond.kinds.every((k) => KINDS[k])) return "옵션 조건의 종류가 올바르지 않습니다.";
    return null;
  }
  if (cond.mode === "sum" && KINDS[cond.kind]) return null;
  return "옵션 조건의 종류가 올바르지 않습니다.";
}

/** 줄 하나가 조건에 기여하는지(조건이 보는 옵션 종류의 수치가 0보다 큰 줄) */
export function contributes(cond, name) {
  if (!cond) return false;
  const kinds = cond.mode === "lines" ? cond.kinds : [cond.kind];
  return kinds.some((k) => KINDS[k] && KINDS[k].value(name, cond) > 0);
}

/** 종류·부위·레벨·시작 등급(from)·조건·표/비용 존재만 보는 검사 (목표와 무관). 문제 없으면 null */
function configError(tables, meta, input, from) {
  const { kind, part, level, cond } = input ?? {};
  if (!CUBE_KINDS.includes(kind)) return "큐브 종류(잠재능력/에디셔널)를 고르세요.";
  const code = typeof part === "string" ? tables?.parts?.[part] : undefined;
  if (code == null) return `${part ?? "(없음)"} 부위는 잠재능력 확률표가 없습니다.`;
  if (!isInt(level) || level < 1) return "장비 레벨을 1 이상의 정수로 입력하세요.";
  const gi = GRADES.indexOf(from);
  if (gi < 0) return "시작 등급이 올바르지 않습니다.";
  const why = condError(cond);
  if (why) return why;
  for (let g = gi; g < GRADES.length; g++) {
    if (!tableFor(tables, kind, GRADES[g], code, level)) {
      const lv = availableLevels(tables, kind, part);
      return `Lv.${level} ${part}의 ${KIND_KO[kind]} ${meta?.grade_names?.[GRADES[g]] ?? GRADES[g]} 확률표가 없습니다.` +
        (lv.length ? ` 표가 있는 레벨: ${lv.join(", ")}` : ` 이 부위는 ${KIND_KO[kind]} 표가 없습니다.`);
    }
    if (resetCost(meta, kind, level, GRADES[g]) == null) return "재설정 비용표가 없습니다.";
    if (g < GRADES.length - 1) {
      const t = meta?.tier?.[kind]?.[GRADES[g]];
      if (!(t && t.rate > 0 && t.rate <= 1)) return "등급 상승 확률표가 없습니다.";
    }
  }
  return null;
}

/**
 * 입력 검사. input = { kind, part, level, from(시작 등급), target(목표 등급), cond? }. 문제 없으면 null, 있으면 이유 문자열.
 * 종류 → 부위 → 레벨 → 시작 등급 → 조건 → 표 → 목표 등급·순서 → 조건이 나올 수 있는지 순으로 첫 문제만 알린다.
 */
export function inputError(tables, meta, input) {
  const why = configError(tables, meta, input, input?.from);
  if (why) return why;
  const fi = GRADES.indexOf(input.from), ti = GRADES.indexOf(input.target);
  if (ti < 0) return "목표 등급이 올바르지 않습니다.";
  if (ti < fi) return "목표 등급은 시작 등급 이상이어야 합니다.";
  if (ti === fi && !input.cond) return "목표 등급이 시작 등급과 같으면 옵션 조건을 지정해야 합니다.";
  if (input.cond) {
    const predicate = makePredicate(input.cond), code = tables.parts[input.part];
    const possible = GRADES.slice(ti).some((g) => conditionProbability(tableFor(tables, input.kind, g, code, input.level), predicate, meta.exclusive) > 0);
    if (!possible) return "이 부위·등급에서는 나올 수 없는 옵션 조건입니다.";
  }
  return null;
}

// ---------- 시도 ----------

/** 목표 도달 판정: 등급이 목표 이상이고, 조건이 있으면 현재 세 줄이 조건을 만족. target 이 없으면 항상 false */
export function isDone(state, input, predicate = input?.cond ? makePredicate(input.cond) : null) {
  const ti = GRADES.indexOf(input?.target);
  if (ti < 0 || GRADES.indexOf(state.grade) < ti) return false;
  return !predicate || (state.lines.length === 3 && predicate(state.lines));
}

/** 현재 세 줄이 조건을 만족하는지(조건 없으면 null) */
export function conditionMet(state, input) {
  if (!input?.cond) return null;
  return state.lines.length === 3 && makePredicate(input.cond)(state.lines);
}

/**
 * 더 진행할 수 없는(조건을 만족할 방법이 없는) 현재 등급 목록. 조건이 있을 때만 계산한다.
 * 등급 g 에서 막다른 길 = g 와 목표 등급 이상인 모든 등급(g 이상)의 1회 조건 확률이 0 (위 등급으로 오르면 가능할 수 있으면 막힌 것이 아니다).
 * 확률 계산은 비싸므로 입력마다 한 번 계산해 input.deadGrades 에 넣어 두고 runUntil·화면이 그 값을 쓴다.
 */
const probCache = new WeakMap(); // cond 객체 → { tables, meta, byKey: Map }

/**
 * 시작 등급 이상 각 등급의 1회 조건 확률 배열(시작 등급 미만은 0, 조건 없으면 모두 1). 조건 객체·입력별로 기억한다
 * (같은 입력으로 runUntil·baselineFor 를 여러 번 부르는 청크 실행·시뮬 반복에서 다시 세지 않게; cond 객체는 바꾸지 않는다고 본다).
 */
function gradeProbs(tables, meta, input) {
  if (!input.cond) return GRADES.map(() => 1);
  let entry = probCache.get(input.cond);
  if (!entry || entry.tables !== tables || entry.meta !== meta) { entry = { tables, meta, byKey: new Map() }; probCache.set(input.cond, entry); }
  const key = `${input.kind}|${input.part}|${input.level}|${input.from}`;
  if (!entry.byKey.has(key)) {
    const code = tables.parts[input.part], predicate = makePredicate(input.cond), fi = GRADES.indexOf(input.from);
    entry.byKey.set(key, GRADES.map((g, i) => (i < fi ? 0 : conditionProbability(tableFor(tables, input.kind, g, code, input.level), predicate, meta.exclusive))));
  }
  return entry.byKey.get(key);
}

/**
 * 더 진행할 수 없는(조건을 만족할 방법이 없는) 현재 등급 목록. 조건이 있을 때만 계산한다.
 * 등급 g 에서 막다른 길 = g 와 목표 등급 이상인 모든 등급(g 이상)의 1회 조건 확률이 0 (위 등급으로 오르면 가능할 수 있으면 막힌 것이 아니다).
 * 입력마다 한 번 계산해 input.deadGrades 에 넣어 두면 runUntil·화면이 그 값을 쓴다(없으면 runUntil 이 기억된 값으로 계산).
 */
export function deadEndGrades(tables, meta, input) {
  if (!input?.cond) return [];
  const ti = Math.max(0, GRADES.indexOf(input.target)), probs = gradeProbs(tables, meta, { ...input, from: input.from ?? input.target });
  const possible = GRADES.map((_, i) => i >= ti && probs[i] > 0);
  return GRADES.filter((_, g) => !possible.slice(Math.max(g, ti)).some(Boolean));
}

/** 현재 등급이 막다른 길인가 (input.deadGrades 가 없으면 아니라고 본다) */
export const isDeadEnd = (state, input) => !!input?.deadGrades?.includes(state.grade) && !isDone(state, input);

/** s(복사본)를 한 번 재설정한 결과로 고친다 */
function apply(tables, meta, s, input, code, random) {
  const from = s.grade, cost = resetCost(meta, input.kind, input.level, from);
  let tierUp = false, ceilingHit = false;
  if (from !== "legendary") {
    const t = meta.tier[input.kind][from];
    const forced = !!t.ceiling && s.pity + 1 >= t.ceiling;
    const rolled = random() < t.rate; // 천장이어도 난수는 항상 하나 쓴다(난수 소비 횟수를 일정하게)
    tierUp = forced || rolled;
    ceilingHit = forced && !rolled;
  }
  if (tierUp) { s.grade = GRADES[GRADES.indexOf(from) + 1]; s.pity = 0; s.tierUps++; }
  else if (from !== "legendary") s.pity++;
  s.lines = sampleLines(tableFor(tables, input.kind, s.grade, code, input.level), meta.exclusive, random);
  s.attempts++; s.meso += cost;
  const event = { from, to: s.grade, tierUp, ceilingHit, cost, lines: [...s.lines] };
  s.log.push(event);
  if (s.log.length > LOG_MAX) s.log.shift();
  return event;
}

/**
 * 1회 재설정. state 는 바꾸지 않고 새 상태를 돌려준다. input = { kind, part, level, cond?, target? }.
 * target 이 있고 이미 달성했으면 시도하지 않고 event 가 null. 입력이 잘못되면(표 없음 등) RangeError.
 * 반환 {state, event}. event = { from, to, tierUp, ceilingHit, cost, lines }
 */
export function cubeStep(tables, meta, state, input, random) {
  const why = configError(tables, meta, input, state.grade);
  if (why) throw new RangeError(why);
  if (isDone(state, input)) return { state, event: null };
  const next = copy(state);
  const event = apply(tables, meta, next, input, tables.parts[input.part], random);
  return { state: next, event };
}

/**
 * 목표 등급 도달 + (조건이 있으면) 조건 만족까지, 또는 maxSteps 번 재설정할 때까지 계속한다. 이어 부르면 이어서 진행해 청크 실행에 쓴다.
 * input.target 필요. 반환 {state, steps: 이번에 한 시도 수, reached, capped: 도달 못 하고 상한에서 멈춤, deadEnd: 막다른 길이라 멈춤}
 * 막다른 길(조건을 만족할 수 없는 등급에 들어감)이면 상한까지 돌지 않고 바로 deadEnd 로 돌려준다. input.deadGrades(deadEndGrades)를 미리 넣어 두면 다시 계산하지 않는다.
 */
export function runUntil(tables, meta, state, input, random, { maxSteps = 1e6 } = {}) {
  const why = configError(tables, meta, input, state.grade) ?? (GRADES.includes(input?.target) ? null : "목표 등급이 올바르지 않습니다.");
  if (why) throw new RangeError(why);
  const s = copy(state), code = tables.parts[input.part], predicate = input.cond ? makePredicate(input.cond) : null;
  const dead = input.deadGrades ?? deadEndGrades(tables, meta, input);
  let steps = 0, deadEnd = false;
  while (!isDone(s, input, predicate) && steps < maxSteps) {
    if (dead.includes(s.grade)) { deadEnd = true; break; }
    apply(tables, meta, s, input, code, random); steps++;
  }
  const reached = isDone(s, input, predicate);
  return { state: s, steps, reached, capped: !reached && !deadEnd, deadEnd };
}

const mul = (a, b) => (a === 0 || b === 0 ? 0 : a * b); // 0 × Infinity = 0 (그 경로로는 가지 않음)

/**
 * 시뮬과 같은 규칙의 정확한 기대값 (등급 g, 천장 카운터 k) 상태 점화식. input 은 inputError 가 null 인 입력.
 *   1회 비용 c_g, 상승 확률 u = (k+1 >= 천장 ? 1 : rate). 상승하면 (g+1, 0) 에서 새 줄을 뽑아 s_{g+1} 확률로 끝나고,
 *   못 오르면 같은 등급의 새 줄이 p_g 확률로 끝난다. 끝나지 않으면 (g+1, 0) 또는 (g, k+1) 로 간다.
 *   p_g = 목표 등급 미만이면 0, 이상이면 조건 확률(조건 없으면 1). 레전드리는 상승이 없어 1/p_L, 메소 c_L/p_L (p_L = 0 이면 Infinity).
 * 반환 { attempts, meso, probs }. probs = 조건이 있을 때 목표 등급 이상 각 등급의 1회 조건 확률 [{grade, prob}], 없으면 null.
 */
export function baselineFor(tables, meta, input) {
  const last = GRADES.length - 1;
  const fi = GRADES.indexOf(input.from), ti = GRADES.indexOf(input.target);
  const condP = gradeProbs(tables, meta, input);
  const p = GRADES.map((_, g) => (g < ti ? 0 : condP[g]));
  const cost = GRADES.map((g) => resetCost(meta, input.kind, input.level, g));
  // next = 한 등급 위 (g+1, 0) 의 기대 [시도, 메소]
  let next = [p[last] > 0 ? 1 / p[last] : Infinity, p[last] > 0 ? cost[last] / p[last] : Infinity];
  for (let g = last - 1; g >= fi; g--) {
    const t = meta.tier[input.kind][GRADES[g]], ceiling = t.ceiling || 0, s = p[g + 1];
    const upA = mul(1 - s, next[0]), upM = mul(1 - s, next[1]);
    let cur;
    if (ceiling) {
      let a = 0, m = 0; // (g, k+1) 의 값. k = ceiling-1 에서는 u=1 이라 쓰이지 않는다
      for (let k = ceiling - 1; k >= 0; k--) {
        const u = k + 1 >= ceiling ? 1 : t.rate, stay = (1 - u) * (1 - p[g]);
        a = 1 + u * upA + mul(stay, a);
        m = cost[g] + u * upM + mul(stay, m);
      }
      cur = [a, m];
    } else { // 천장이 없으면 카운터가 필요 없다: E = 1 + u(1-s)E' + (1-u)(1-p)E
      const stay = (1 - t.rate) * (1 - p[g]), d = 1 - stay;
      cur = d > 0 ? [(1 + t.rate * upA) / d, (cost[g] + t.rate * upM) / d] : [Infinity, Infinity];
    }
    next = cur;
  }
  return {
    attempts: next[0], meso: next[1],
    probs: input.cond ? GRADES.slice(ti).map((grade, i) => ({ grade, prob: condP[ti + i] })) : null,
  };
}
