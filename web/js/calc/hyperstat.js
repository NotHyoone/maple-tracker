// 하이퍼 스탯 분석·최적화. rules = web/rules/hyperstat.json
// DOM이 없는 순수 함수만 둔다. 입력은 저장된 그대로(문자열 숫자, 필드 누락 가능)를 받는다.

// 화면 계산에서 지원하지 않는 직업. 문구는 collector/bosspower.py 의 UNSUPPORTED_CLASSES 중 같은 직업과 같다.
// 수집기(보스 전투력 추정)는 아래 DUAL_SUB_CLASSES 도 계속 지원하지 않는다.
export const UNSUPPORTED_CLASSES = {
  제논: "제논은 주스탯이 셋(STR·DEX·LUK)이라 계산하지 않음",
  데몬어벤져: "데몬어벤져는 HP 기반 스탯이라 계산하지 않음",
};

// 주스탯 LUK, 부스탯이 DEX·STR 둘인 직업 (듀얼블레이더는 API 표기). job.sub = DEX, job.sub2 = STR 이고 식의 부스탯은 둘의 합.
export const DUAL_SUB_CLASSES = new Set(["섀도어", "듀얼블레이드", "듀얼블레이더", "카데나"]);

const SUB_STAT = { STR: "DEX", DEX: "STR", INT: "LUK", LUK: "DEX" };
const MAIN_STATS = ["STR", "DEX", "INT", "LUK"];

// 하이퍼 스탯 이름
const ATK = "공격력/마력";
const DMG = "데미지";
const BOSS = "보스 몬스터 공격 시 데미지 증가";
const CRIT_DMG = "크리티컬 데미지";
const IED = "방어율 무시";
const CRIT_RATE = "크리티컬 확률";

const DEFAULT_DEFENSE = 300;
const EPS = 1e-12;
// 로그를 취할 때 0 이하 값을 이 값으로 바닥을 깔아, 방어율 항이 0이어도 방무를 올리는 쪽이 계속 유리하게 둔다.
const LOG_FLOOR = 1e-12;

/** 숫자 또는 "1,234"/"97.25" 같은 문자열 → 숫자. 비었거나 숫자가 아니면 NaN */
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/,/g, "").trim();
  if (s === "") return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

const maxLevel = (rules) => Number(rules?.max_level) || 0;

/** 레벨 값을 정수 0~max_level 로. 숫자가 아니거나 0 이하면 0, max_level 초과는 max_level 로 자른다 */
function clampLevel(rules, level) {
  const n = num(level);
  if (!(n > 0)) return 0;
  return Math.min(Math.trunc(n), maxLevel(rules));
}

/** 주스탯·부스탯·공격 스탯 이름을 정한다(부스탯이 둘인 직업만 sub2 가 있다). 직업을 정할 수 없으면 { reason } */
export function pickJob(characterClass, stat) {
  const name = String(characterClass ?? "").replace(/\s+/g, "");
  if (Object.hasOwn(UNSUPPORTED_CLASSES, name)) return { reason: UNSUPPORTED_CLASSES[name] };
  if (stat == null || typeof stat !== "object") return { reason: "상태창 정보가 없음" };
  const ap = {};
  for (const s of MAIN_STATS) {
    const n = num(stat[`AP 배분 ${s}`]);
    ap[s] = Number.isNaN(n) ? 0 : n;
  }
  const ordered = Object.values(ap).sort((a, b) => b - a);
  if (!(ordered[0] > 0) || ordered[0] === ordered[1]) {
    return { reason: `AP 배분으로 주스탯을 정할 수 없음 (${MAIN_STATS.map((s) => `${s} ${ap[s]}`).join(", ")})` };
  }
  const main = MAIN_STATS.find((s) => ap[s] === ordered[0]);
  if (DUAL_SUB_CLASSES.has(name)) {
    if (main !== "LUK") return { reason: `${name}는 주스탯이 LUK인데 AP 배분 최댓값이 LUK가 아니라 계산하지 않음 (최댓값: ${main})` };
    return { job: { main, sub: "DEX", sub2: "STR", atk: "공격력" } };
  }
  return { job: { main, sub: SUB_STAT[main], atk: main === "INT" ? "마력" : "공격력" } };
}

/** 그 레벨까지 쌓인 효과. 데미지와 무관하거나 모르는 스탯은 0 */
export function effectAt(rules, statType, level) {
  const spec = rules?.stats?.[statType];
  if (!spec?.damage || !Array.isArray(spec.effect)) return 0;
  const lv = clampLevel(rules, level);
  let total = 0;
  for (const { from, to, per } of spec.effect) {
    const n = Math.min(lv, to) - from + 1;
    if (n > 0) total += n * per;
  }
  return total;
}

/** 0→level 까지 쓴 누적 포인트 */
export function cumulativeCost(rules, level) {
  const lv = clampLevel(rules, level);
  let total = 0;
  for (let i = 0; i < lv; i++) total += rules.cost[i];
  return total;
}

/** level→level+1 에 필요한 포인트. 최대 레벨이면 null */
export function nextCost(rules, level) {
  const lv = clampLevel(rules, level);
  return lv >= maxLevel(rules) ? null : rules.cost[lv];
}

/**
 * 프리셋 행 → { [stat_type]: 레벨 }.
 * 레벨은 정수로 내리고(3.7→3), 15 초과는 15로 자른다. 숫자가 아니거나 0 이하이거나 stat_type 이 없는 행은 무시.
 * 같은 stat_type 이 여러 번 나오면 마지막 행을 쓴다.
 */
export function parseLevels(preset, rules) {
  const out = {};
  if (!Array.isArray(preset)) return out;
  for (const row of preset) {
    const type = row?.stat_type;
    if (typeof type !== "string" || type === "") continue;
    const lv = clampLevel(rules, row.stat_level);
    if (lv > 0) out[type] = lv;
  }
  return out;
}

/**
 * 포인트 사용량. 항상 수치표(레벨별 누적 비용)로 계산한다.
 * 저장된 stat_point 는 쓰지 않는다: 모든 행에 있어도 그 합이 수치표와 다르면 수치표를 따라야
 * 시뮬레이션의 사용 포인트 계산과 같은 기준이 되고, 같으면 어차피 같은 값이기 때문이다.
 * remain 이 0 이상의 숫자가 아니면 remain·total 은 null.
 */
export function pointsInfo(preset, remain, rules) {
  const used = Object.values(parseLevels(preset, rules)).reduce((a, lv) => a + cumulativeCost(rules, lv), 0);
  const r = num(remain);
  if (!(r >= 0)) return { used, remain: null, total: null };
  return { used, remain: r, total: used + r };
}

const levelOf = (rules, levels, type) => clampLevel(rules, levels?.[type]);

/** 방어율 무시 두 값을 곱연산으로 합친다 (%) */
export const combineIed = (a, b) => 100 * (1 - (1 - a / 100) * (1 - b / 100));

/**
 * 상태창에서 하이퍼 스탯 기여분을 뺀 기준 상태.
 * 주·부스탯·공마는 하이퍼가 %가 적용되지 않는 수치라 그대로 뺀다(collector/bosspower.py 와 같은 규칙).
 * 방어율 무시는 곱연산이라 비율로 푼다: base = 100 × (1 − (1 − T/100) / (1 − H/100)).
 * 필요한 항목이 없거나 숫자가 아니면 { reason }.
 * 하이퍼가 상태창보다 크게 나오는 등 데이터가 어긋나도 값을 자르지 않고 그대로 계산한다.
 */
export function baseWithoutHyper(stat, levels, job, rules) {
  if (stat == null || typeof stat !== "object") return { reason: "상태창 정보가 없음" };
  if (!job?.main || !job?.sub || !job?.atk) return { reason: "직업 정보가 없음" };
  const keys = {
    main: job.main, sub: job.sub, ...(job.sub2 ? { sub2: job.sub2 } : {}), atk: job.atk,
    dmg: "데미지", boss: "보스 몬스터 데미지", crit: "크리티컬 데미지", ied: "방어율 무시", critRate: "크리티컬 확률",
  };
  const v = {};
  for (const [k, key] of Object.entries(keys)) {
    v[k] = num(stat[key]);
    if (Number.isNaN(v[k])) return { reason: `상태창 '${key}' 값이 없거나 숫자가 아님` };
  }
  const eff = (type) => effectAt(rules, type, levelOf(rules, levels, type));
  const hyperIed = eff(IED);
  if (hyperIed >= 100) return { reason: "하이퍼 방어율 무시 값이 올바르지 않음" };
  const base = {
    main: v.main - eff(job.main),
    sub: v.sub - eff(job.sub),
    ...(job.sub2 ? { sub2: v.sub2 - eff(job.sub2) } : {}),
    atk: v.atk - eff(ATK),
    dmg: v.dmg - eff(DMG),
    boss: v.boss - eff(BOSS),
    crit: v.crit - eff(CRIT_DMG),
    ied: 100 * (1 - (1 - v.ied / 100) / (1 - hyperIed / 100)),
    critRate: v.critRate - eff(CRIT_RATE),
  };
  // 데미지 식의 곱 항이 0 이하이면 상태창과 하이퍼 데이터가 어긋난 것 (방어율 항 때문에 0이 되는 것과 구분한다)
  const broken = [
    [4 * base.main + base.sub + (base.sub2 ?? 0), "4×주스탯+부스탯"], [base.atk, job.atk],
    [100 + base.dmg + base.boss, "100+데미지+보공"], [135 + base.crit, "135+크뎀"],
  ].filter(([value]) => !(value > 0)).map(([, name]) => name);
  if (broken.length) return { reason: `상태창과 하이퍼스탯 값이 맞지 않아 계산할 수 없음 (항목: ${broken.join(", ")})` };
  return base;
}

/** 기준 상태에 하이퍼 레벨을 더한 상태. base 가 { reason } 이거나 없으면 { reason } */
export function applyLevels(base, levels, job, rules) {
  if (base == null || typeof base !== "object") return { reason: "기준 상태가 없음" };
  if (base.reason) return { reason: base.reason };
  if (!job?.main || !job?.sub) return { reason: "직업 정보가 없음" };
  const eff = (type) => effectAt(rules, type, levelOf(rules, levels, type));
  return {
    main: base.main + eff(job.main),
    sub: base.sub + eff(job.sub),
    ...(job.sub2 ? { sub2: base.sub2 + eff(job.sub2) } : {}),
    atk: base.atk + eff(ATK),
    dmg: base.dmg + eff(DMG),
    boss: base.boss + eff(BOSS),
    crit: base.crit + eff(CRIT_DMG),
    ied: combineIed(base.ied, eff(IED)),
    critRate: base.critRate + eff(CRIT_RATE),
  };
}

/** 방어율 항: max(0, 1 − 방어율/100 × (1 − 방무/100)) */
const defenseTerm = (defense, ied) => Math.max(0, 1 - (defense / 100) * (1 - ied / 100));

function defenseOf(opts) {
  const d = num(opts?.defense);
  return Number.isNaN(d) ? DEFAULT_DEFENSE : d;
}

/**
 * 데미지 지표 (상대 비교용, 단위 없음).
 * (4×주스탯+부스탯) × 공마 × (100+데미지+보공) × (135+크뎀) × 방어율 항. 부스탯이 둘인 직업의 부스탯은 sub + sub2.
 * collector/bosspower.py combat_factor 와 같은 형태에 방무 항을 더한 것. 크리티컬 확률은 식에 없다.
 * status 가 없거나 { reason } 이면 0.
 */
export function damageFactor(status, opts) {
  if (status == null || typeof status !== "object" || status.reason) return 0;
  const s = status;
  return (4 * s.main + s.sub + (s.sub2 ?? 0)) * s.atk * (100 + s.dmg + s.boss) * (135 + s.crit) * defenseTerm(defenseOf(opts), s.ied);
}

/** 데미지 식에 들어가는(레벨을 올릴 의미가 있는) 하이퍼 스탯. 직업과 무관한 주스탯 3개는 뺀다 */
export function relevantStats(job, rules) {
  if (!job?.main || !job?.sub) return [];
  return Object.entries(rules?.stats ?? {})
    .filter(([type, spec]) => spec.damage &&
      (!MAIN_STATS.includes(type) || type === job.main || type === job.sub || type === job.sub2))
    .map(([type]) => type);
}

/**
 * 스탯마다 다음 1레벨을 올렸을 때의 효율.
 * → [{ statType, level, nextCost, gainPct, perPoint }], rules.stats 순서.
 * gainPct = damageFactor 증가율(%), perPoint = gainPct / nextCost.
 * 15레벨이면 nextCost·gainPct·perPoint 는 null.
 * 크리티컬 확률은 데미지 식에 없으므로 gainPct·perPoint 는 0 (최적화에서는 100% 맞추기용으로만 쓴다).
 * 지금 데미지 지표가 0(방어율을 못 뚫음)이면 증가율을 비로 구할 수 없으므로 gainPct·perPoint 는 null 이고,
 * 크확을 뺀 행에 돌파 정보를 둔다 (이 필드들은 그 경우에만 있다):
 *   unlockLevel = 다른 스탯은 그대로 두고 이 스탯만 올렸을 때 지표가 0보다 커지는 최소 레벨 (최대 15, 못 뚫으면 null),
 *   unlockCost = 현재 레벨에서 그 레벨까지의 누적 포인트 (못 뚫으면 null),
 *   unlocks = unlockLevel != null.
 * 15레벨 행은 올릴 수 없으므로 세 값이 null/false.
 * 기준 상태가 없으면 [].
 */
export function efficiencyTable(base, levels, job, rules, opts) {
  if (!base || base.reason || !job?.main || !job?.sub) return [];
  const f0 = damageFactor(applyLevels(base, levels, job, rules), opts);
  return relevantStats(job, rules).map((statType) => {
    const level = levelOf(rules, levels, statType);
    const cost = nextCost(rules, level);
    const blocked = !(f0 > 0) && statType !== CRIT_RATE;
    if (cost == null) {
      return { statType, level, nextCost: null, gainPct: null, perPoint: null,
        ...(blocked ? { unlockLevel: null, unlockCost: null, unlocks: false } : {}) };
    }
    if (statType === CRIT_RATE) return { statType, level, nextCost: cost, gainPct: 0, perPoint: 0 };
    if (blocked) {
      let unlockLevel = null;
      for (let lv = level + 1; lv <= maxLevel(rules) && unlockLevel == null; lv++) {
        if (damageFactor(applyLevels(base, { ...levels, [statType]: lv }, job, rules), opts) > 0) unlockLevel = lv;
      }
      const unlockCost = unlockLevel == null ? null : cumulativeCost(rules, unlockLevel) - cumulativeCost(rules, level);
      return { statType, level, nextCost: cost, gainPct: null, perPoint: null, unlockLevel, unlockCost, unlocks: unlockLevel != null };
    }
    const f1 = damageFactor(applyLevels(base, { ...levels, [statType]: level + 1 }, job, rules), opts);
    const gainPct = (f1 / f0 - 1) * 100;
    return { statType, level, nextCost: cost, gainPct, perPoint: gainPct / cost };
  });
}

const safeLog = (x) => Math.log(Math.max(x, LOG_FLOOR));

/** 곱의 독립 인자 묶음. value(lv) 는 그 묶음의 항에 로그를 취한 값 */
function buildGroups(base, job, rules, defense) {
  const e = (type, lv) => effectAt(rules, type, lv[type] ?? 0);
  const stat = job.sub2
    ? { stats: [job.main, job.sub, job.sub2], value: (lv) =>
      safeLog(4 * (base.main + e(job.main, lv)) + base.sub + e(job.sub, lv) + base.sub2 + e(job.sub2, lv)) }
    : { stats: [job.main, job.sub], value: (lv) => safeLog(4 * (base.main + e(job.main, lv)) + base.sub + e(job.sub, lv)) };
  return [
    stat,
    { stats: [ATK], value: (lv) => safeLog(base.atk + e(ATK, lv)) },
    { stats: [DMG, BOSS], value: (lv) => safeLog(100 + base.dmg + base.boss + e(DMG, lv) + e(BOSS, lv)) },
    { stats: [CRIT_DMG], value: (lv) => safeLog(135 + base.crit + e(CRIT_DMG, lv)) },
    { stats: [IED], value: (lv) => safeLog(defenseTerm(defense, combineIed(base.ied, e(IED, lv)))) },
  ];
}

/** 그룹의 모든 레벨 조합 → [{ cost, value, lv }]. fixed 스탯은 그 레벨 하나만, 포인트는 0(이미 차감됨) */
function groupOptions(group, fixed, rules, cap) {
  const max = maxLevel(rules);
  let combos = [{ cost: 0, lv: {} }];
  for (const stat of group.stats) {
    const isFixed = Object.hasOwn(fixed, stat);
    const choices = isFixed ? [fixed[stat]] : Array.from({ length: max + 1 }, (_, i) => i);
    const next = [];
    for (const c of combos) {
      for (const level of choices) {
        const cost = c.cost + (isFixed ? 0 : cumulativeCost(rules, level));
        if (cost <= cap) next.push({ cost, lv: { ...c.lv, [stat]: level } });
      }
    }
    combos = next;
  }
  return combos.map((c) => ({ cost: c.cost, lv: c.lv, value: group.value(c.lv) }));
}

/**
 * 예산 안에서 damageFactor 가 최대가 되는 레벨 조합 (정확한 최적해).
 * 각 항이 곱의 독립 인자이므로 로그를 취하면 합이 되어, 그룹별 레벨 조합을 한 묶음으로 보는
 * 정수 포인트 배낭 DP 로 푼다: {주·부스탯}, {공마}, {데미지·보공}, {크뎀}, {방무}.
 * 가치가 같으면(오차 1e-12 이내) 포인트를 덜 쓰는 쪽을 고른다.
 *
 * opts.fixed: { stat_type: 레벨 } 그 레벨로 두고 포인트를 먼저 뺀다. 최적화 대상 스탯이어도 고정값이 우선한다.
 *   숫자가 아닌 값은 무시, 정수로 내리고 0~15로 자른다.
 * opts.reserveCrit(기본 true): 기준 크확이 100 미만이면 100 이상이 되는 최소 레벨(15로도 안 되면 15)을 먼저 확보한다.
 *   그 포인트가 남은 예산보다 크면 { reason }. false 이거나 기준 크확이 100 이상이면 크확은 0레벨.
 *   크확이 fixed 에 있으면 reserveCrit 과 상관없이 fixed 값을 쓴다.
 * opts.current: { stat_type: 레벨 } 현재 배분(선택). 부스탯이 둘이면 두 부스탯은 효과·비용이 같아 결과의 두 레벨을 맞바꿔도 같으므로,
 *   맞바꾸는 편이 현재와의 레벨 차이 합이 더 작으면 맞바꾼다. 둘 중 하나라도 fixed 에 있으면 그대로 둔다.
 * 반환 levels 에는 fixed 와 크확을 포함하고 0레벨은 생략한다. used = 고정+크확+배분 포인트 합.
 * factor 는 최종 레벨을 applyLevels 로 적용한 상태의 damageFactor (로그 클램프와 무관한 실제 값).
 */
export function optimize(base, job, rules, opts = {}) {
  if (!base || typeof base !== "object") return { reason: "기준 상태가 없음" };
  if (base.reason) return { reason: base.reason };
  if (!job?.main || !job?.sub) return { reason: "직업 정보가 없음" };
  const budget = num(opts?.budget);
  if (!(budget >= 0)) return { reason: "예산이 올바르지 않음" };
  const total = Math.trunc(budget);
  const defense = defenseOf(opts);

  const fixed = {};
  for (const [type, lv] of Object.entries(opts?.fixed ?? {})) {
    if (!Number.isNaN(num(lv))) fixed[type] = clampLevel(rules, lv);
  }
  const fixedCost = Object.values(fixed).reduce((a, lv) => a + cumulativeCost(rules, lv), 0);
  if (fixedCost > total) return { reason: `고정한 스탯에 ${fixedCost}포인트가 필요해 예산 ${total}포인트를 넘음` };

  let critCost = 0;
  if (!Object.hasOwn(fixed, CRIT_RATE) && (opts?.reserveCrit ?? true) && base.critRate < 100) {
    let lv = 0;
    while (lv < maxLevel(rules) && base.critRate + effectAt(rules, CRIT_RATE, lv) < 100) lv++;
    critCost = cumulativeCost(rules, lv);
    if (fixedCost + critCost > total) {
      return { reason: `크리티컬 확률 ${lv}레벨(${critCost}포인트)을 확보하면 예산 ${total}포인트를 넘음` };
    }
    if (lv > 0) fixed[CRIT_RATE] = lv;
  }

  const cap = total - fixedCost - critCost;
  const groups = buildGroups(base, job, rules, defense);
  const options = groups.map((g) => groupOptions(g, fixed, rules, cap));

  // dp[u] = 지금까지의 그룹에 정확히 u포인트를 썼을 때 로그 가치의 최댓값
  let dp = new Float64Array(cap + 1).fill(-Infinity);
  dp[0] = 0;
  const choice = [];
  for (const opts_ of options) {
    const next = new Float64Array(cap + 1).fill(-Infinity);
    const pick = new Int32Array(cap + 1).fill(-1);
    for (let u = 0; u <= cap; u++) {
      if (dp[u] === -Infinity) continue;
      for (let i = 0; i < opts_.length; i++) {
        const nu = u + opts_[i].cost;
        if (nu > cap) continue;
        const v = dp[u] + opts_[i].value;
        if (v > next[nu]) { next[nu] = v; pick[nu] = i; }
      }
    }
    dp = next;
    choice.push(pick);
  }

  let bestU = 0;
  for (let u = 1; u <= cap; u++) if (dp[u] > dp[bestU] + EPS) bestU = u;

  const levels = { ...fixed };
  let u = bestU;
  for (let g = groups.length - 1; g >= 0; g--) {
    const o = options[g][choice[g][u]];
    Object.assign(levels, o.lv);
    u -= o.cost;
  }
  if (job.sub2 && opts?.current && !Object.hasOwn(fixed, job.sub) && !Object.hasOwn(fixed, job.sub2)) {
    const a = levels[job.sub] ?? 0, b = levels[job.sub2] ?? 0;
    const curA = levelOf(rules, opts.current, job.sub), curB = levelOf(rules, opts.current, job.sub2);
    if (Math.abs(b - curA) + Math.abs(a - curB) < Math.abs(a - curA) + Math.abs(b - curB)) {
      levels[job.sub] = b;
      levels[job.sub2] = a;
    }
  }
  for (const type of Object.keys(levels)) if (levels[type] === 0) delete levels[type];

  const factor = damageFactor(applyLevels(base, levels, job, rules), { defense });
  return { levels, used: fixedCost + critCost + bestU, factor };
}
