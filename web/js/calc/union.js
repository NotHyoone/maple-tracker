// 유니온 육성 순서: 다음 등급까지 누구를 키우면 기준 캐릭터의 데미지가 경험치당 가장 많이 오르는지.
// DOM이 없는 순수 함수만 둔다. rules = parseRules(web/rules/union.json).
// 증가율은 하이퍼스탯·강화 효율과 같은 damageFactor 로 구하는 근사값이고, 보스 방어율은 DEFAULT_DEFENSE 로 고정한다.
import { damageFactor } from "./hyperstat.js";
import { DEFAULT_DEFENSE } from "./upgrade.js";

const EPS_GAIN = 1e-9; // 증가율(%)이 이 값 이하면 효과 없음

/** 효과 종류. stats = 오르는 스탯 이름(주·부스탯에 해당할 때만 반영), damage = 데미지 순위에 넣는 효과 */
export const EFFECT_TYPES = {
  str: { label: "STR", stats: ["STR"], damage: true },
  dex: { label: "DEX", stats: ["DEX"], damage: true },
  int: { label: "INT", stats: ["INT"], damage: true },
  luk: { label: "LUK", stats: ["LUK"], damage: true },
  xenon: { label: "STR·DEX·LUK", stats: ["STR", "DEX", "LUK"], damage: true },
  all: { label: "올스탯", stats: ["STR", "DEX", "INT", "LUK"], damage: true },
  boss: { label: "보스 데미지", unit: "%", damage: true },
  crit_damage: { label: "크리티컬 데미지", unit: "%", damage: true },
  ied: { label: "방어율 무시", unit: "%", damage: true },
  crit_rate: { label: "크리티컬 확률", unit: "%" },
  max_hp_pct: { label: "최대 HP", unit: "%" },
  max_mp_pct: { label: "최대 MP", unit: "%" },
  max_hp: { label: "최대 HP" },
  summon_duration: { label: "소환수 지속 시간", unit: "%" },
  proc_damage: { label: "20% 확률 데미지", unit: "%" },
  buff_duration: { label: "버프 지속 시간", unit: "%" },
  status_resist: { label: "상태이상 저항" },
  hp_recover: { label: "HP 회복(70% 확률)", unit: "%" },
  mp_recover: { label: "MP 회복(70% 확률)", unit: "%" },
  cooldown: { label: "재사용 대기시간 감소", unit: "%" },
  meso: { label: "메소 획득량", unit: "%" },
  exp: { label: "경험치 획득량", unit: "%" },
  move_speed: { label: "이동속도·최대 이동속도" },
};

const isName = (v) => typeof v === "string" && v.trim() !== "";
const isCount = (v) => Number.isInteger(v) && v > 0;
const ascending = (list) => list.every((v, i) => isCount(v) && (i === 0 || v > list[i - 1]));

/** 직업 이름 비교용: 공백을 모두 지운다 */
export const normalizeClass = (name) => String(name ?? "").replace(/\s+/g, "");

function parseEffect(e) {
  if (!e || !Object.hasOwn(EFFECT_TYPES, e.type) || !Array.isArray(e.values) || e.values.length !== 5) return null;
  // 방어율 무시 100%는 곱연산에서 0으로 나누게 되므로 받지 않는다
  const max = e.type === "ied" ? 100 : Infinity;
  return e.values.every((v) => Number.isFinite(v) && v >= 0 && v < max) ? { type: e.type, values: [...e.values] } : null;
}

/** union.json → { grades, zero, countTop, deploy, jobs, index } 형식이 하나라도 어긋나면 null */
export function parseRules(raw) {
  const { grades, zero, count_top: countTop, deploy, jobs } = raw && typeof raw === "object" ? raw : {};
  if (!Array.isArray(grades) || grades.length !== 5 || !grades.every((g) => isName(g?.name)) ||
    !ascending(grades.map((g) => g.level))) return null;
  if (!isName(zero?.job) || !Array.isArray(zero.levels) || zero.levels.length !== 5 || !ascending(zero.levels)) return null;
  if (!isCount(countTop)) return null;
  if (!Array.isArray(deploy) || !deploy.length || !ascending(deploy.map((d) => d?.level)) ||
    !deploy.every((d) => isCount(d.count))) return null;
  if (!Array.isArray(jobs) || !jobs.length) return null;
  const parsed = [], index = new Map();
  for (const job of jobs) {
    const aliases = job?.aliases ?? [];
    if (!isName(job?.name) || !Array.isArray(aliases) || !aliases.every(isName) ||
      !Array.isArray(job.effects) || !job.effects.length) return null;
    const effects = job.effects.map(parseEffect);
    if (effects.includes(null)) return null;
    const entry = { name: job.name, effects };
    for (const key of [job.name, ...aliases].map(normalizeClass)) {
      if (index.has(key)) return null;
      index.set(key, entry);
    }
    parsed.push(entry);
  }
  return {
    grades: grades.map((g) => ({ name: g.name, level: g.level })), zero: { job: zero.job, levels: [...zero.levels] },
    countTop, deploy: deploy.map((d) => ({ level: d.level, count: d.count })), jobs: parsed, index,
  };
}

/** 직업 이름(전직명 별칭 포함) → 직업. 모르는 이름은 추측하지 않고 null */
export const findJob = (rules, className) => rules.index.get(normalizeClass(className)) ?? null;

/** 그 직업의 등급 레벨 5개 (제로만 다름) */
export const gradeLevels = (rules, job) =>
  (job && job === findJob(rules, rules.zero.job) ? rules.zero.levels : rules.grades.map((g) => g.level));

/** 등급 번호 0(B)~4(SSS), B에 못 미치면 -1 */
export function gradeIndex(rules, job, level) {
  return gradeLevels(rules, job).filter((min) => level >= min).length - 1;
}

export const gradeName = (rules, index) => rules.grades[index]?.name ?? "없음";

/** 유니온 레벨 = 레벨이 높은 순 countTop 명의 합. 제로는 최고 레벨 1명만. members = [{ job, level }] */
export function unionLevel(rules, members) {
  const zero = findJob(rules, rules.zero.job);
  let zeroLevel = 0;
  const levels = [];
  for (const m of members) {
    if (zero && m.job === zero) zeroLevel = Math.max(zeroLevel, m.level);
    else levels.push(m.level);
  }
  if (zeroLevel) levels.push(zeroLevel);
  return levels.sort((a, b) => b - a).slice(0, rules.countTop).reduce((sum, v) => sum + v, 0);
}

/** { count: 지금 투입 가능 인원(표의 첫 구간 미만이면 null), next: { level, count, remaining } | null(최고 구간) } */
export function deployInfo(rules, level) {
  const current = rules.deploy.filter((d) => level >= d.level).at(-1);
  const next = rules.deploy.find((d) => d.level > level);
  return {
    count: current?.count ?? null,
    next: next ? { level: next.level, count: next.count, remaining: next.level - level } : null,
  };
}

// 문자열 비교는 로캘에 기대지 않고 코드 순서로 (결과가 환경마다 같게)
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** 명단에서 그 월드의 캐릭터만 → [{ name, className, level, job }]. 레벨이 양의 정수가 아닌 줄은 뺀다 */
export function worldMembers(rules, roster, worldName) {
  if (!Array.isArray(roster)) return [];
  return roster.filter((r) => r && typeof r === "object" && r.world_name === worldName && isCount(Number(r.character_level)))
    .map((r) => ({
      name: String(r.character_name ?? ""),
      className: typeof r.character_class === "string" ? r.character_class : "",
      level: Number(r.character_level),
      job: findJob(rules, r.character_class),
    }));
}

/**
 * 명단 요약. members = worldMembers 결과, apiLevel = account.union.level (있으면 우선).
 * 반환 { level, computed(API 값이 없어 명단으로 계산했는지), deploy, gradeCounts: [{ name, count }] (높은 등급부터, 0명은 뺌),
 *        candidates: 직업마다 최고 레벨 1명 중 다음 등급이 있는 것 [{ job, name, level, from, to, target }] (규칙의 직업 순서),
 *        missing: 보유하지 않은 직업 이름, unknown: 확인되지 않은 직업 이름 }
 */
export function summarize(rules, members, apiLevel) {
  const computed = !(Number.isFinite(apiLevel) && apiLevel > 0);
  const level = computed ? unionLevel(rules, members) : apiLevel;
  const counts = new Map();
  const best = new Map();
  const unknown = new Set();
  for (const m of members) {
    const grade = gradeIndex(rules, m.job, m.level);
    counts.set(grade, (counts.get(grade) ?? 0) + 1);
    if (!m.job) {
      if (m.className) unknown.add(m.className);
      continue;
    }
    const prev = best.get(m.job);
    if (!prev || m.level > prev.level || (m.level === prev.level && byText(m.name, prev.name) < 0)) best.set(m.job, m);
  }
  const candidates = [];
  for (const job of rules.jobs) {
    const m = best.get(job);
    if (!m) continue;
    const from = gradeIndex(rules, job, m.level);
    if (from >= rules.grades.length - 1) continue;
    candidates.push({ job, name: m.name, level: m.level, from, to: from + 1, target: gradeLevels(rules, job)[from + 1] });
  }
  return {
    level, computed, deploy: deployInfo(rules, level),
    gradeCounts: [...counts].sort(([a], [b]) => b - a).map(([i, count]) => ({ name: gradeName(rules, i), count })),
    candidates,
    missing: rules.jobs.filter((job) => !best.has(job)).map((job) => job.name),
    unknown: [...unknown].sort(byText),
  };
}

const valueAt = (effect, grade) => (grade < 0 ? 0 : effect.values[grade]);

/** 효과마다 지금 → 다음 값. [{ type, label, unit, from, to }] */
export const effectChanges = (effects, from, to) => effects.map((e) => ({
  type: e.type, label: EFFECT_TYPES[e.type].label, unit: EFFECT_TYPES[e.type].unit ?? "",
  from: valueAt(e, from), to: valueAt(e, to),
}));

export const isDamageJob = (job) => job.effects.some((e) => EFFECT_TYPES[e.type].damage);

/**
 * 기준 상태(baseState 결과)에서 그 효과를 from 등급 값 → to 등급 값으로 바꾼 상태.
 * 유니온 스탯은 % 가 적용되지 않아 최종 주·부스탯에 그대로 더하고, 방어율 무시는 곱연산이라 이전 값의 몫을 덜어 낸 뒤 새 값을 합친다.
 */
export function applyEffects(base, pickedJob, effects, from, to) {
  const after = { ...base };
  for (const e of effects) {
    const old = valueAt(e, from), next = valueAt(e, to);
    const stats = EFFECT_TYPES[e.type].stats;
    if (stats) {
      for (const key of ["main", "sub", "sub2"]) {
        if (pickedJob[key] && stats.includes(pickedJob[key])) after[key] += next - old;
      }
    } else if (e.type === "boss") after.boss += next - old;
    else if (e.type === "crit_damage") after.crit += next - old;
    else if (e.type === "ied") after.ied = 100 * (1 - (1 - after.ied / 100) / (1 - old / 100) * (1 - next / 100));
  }
  return after;
}

const efficiencyOf = (row) => (row.exp > 0 ? row.gain / row.exp : null);

/** 경험치당 증가율 큰 순. 경험치를 모르는 행은 뒤에서 증가율 순. 동률은 증가율, 직업 이름 */
function compareRows(a, b) {
  const x = efficiencyOf(a), y = efficiencyOf(b);
  if ((x === null) !== (y === null)) return x === null ? 1 : -1;
  return (x === null ? 0 : y - x) || b.gain - a.gain || byText(a.job.name, b.job.name);
}

/**
 * candidates(summarize 결과) 중 데미지 효과가 있는 직업의 순위.
 * pickedJob = pickJob 결과의 job, base = baseState 결과, expOf(level, target) → { remaining: number|null, approx }.
 * 반환 { rows: [{ ...후보, changes, gain(%), exp(null=모름), approx }], noEffect: 증가분 0인 수 } 또는 { reason }.
 */
export function rankUnion(candidates, pickedJob, base, expOf) {
  const opts = { defense: DEFAULT_DEFENSE };
  const f0 = damageFactor(base, opts);
  if (!(f0 > 0)) return { reason: `보스 방어율 ${DEFAULT_DEFENSE}%를 뚫지 못하거나 상태창 값이 맞지 않아 증가율을 계산할 수 없음` };
  const rows = [];
  let noEffect = 0;
  for (const c of candidates) {
    if (!isDamageJob(c.job)) continue;
    const gain = (damageFactor(applyEffects(base, pickedJob, c.job.effects, c.from, c.to), opts) / f0 - 1) * 100;
    if (!(gain > EPS_GAIN)) { noEffect++; continue; }
    const need = expOf(c.level, c.target);
    rows.push({ ...c, changes: effectChanges(c.job.effects, c.from, c.to), gain, exp: need.remaining, approx: need.approx });
  }
  return { rows: rows.sort(compareRows), noEffect };
}

/** 데미지로 환산할 수 없는 효과만 있는 직업의 다음 등급 변화 [{ ...후보, changes }] */
export const utilityRows = (candidates) => candidates.filter((c) => !isDamageJob(c.job))
  .map((c) => ({ ...c, changes: effectChanges(c.job.effects, c.from, c.to) }));
