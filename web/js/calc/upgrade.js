// 강화 효율 추천: 스타포스 다음 1성, 심볼 다음 레벨마다 (보스 데미지 증가율, 기대 메소, 1억 메소당 증가율).
// DOM이 없는 순수 함수만 둔다. 입력은 저장된 그대로(문자열 숫자, 필드 누락 가능)를 받는다.
// 증가율은 하이퍼스탯 분석과 같은 damageFactor 로 구하는 근사값이다.
//   rules = { starforce, starforceStats (web/rules/starforce_stats.json), symbol,
//             potential, potentialMeta, hyperStat (없으면 잠재능력 표만 빠진다) }
// 잠재능력의 % 미적용 고정치 B 는 심볼·하이퍼스탯에 더해 account(account.json)의 유니온 공격대원 효과와 어빌리티를 쓴다 (account 는 없어도 된다).
import { pickJob, damageFactor, parseLevels, effectAt, combineIed } from "./hyperstat.js";
import { KINDS, GRADES, GRADE_KO, tableFor, partCode, resetCost, enumerateLines, tierAttempts } from "./potential.js";
import { expected, maxStar, nextStar } from "./starforce.js";
import { parseSymbolName, mesoCost, growthReq, daysFor } from "./symbol.js";

export const DEFAULT_DEFENSE = 300;
export const DEFAULT_OPTS = { safeguard: [], mvp: 0, pcroom: false, includeZero: false, defense: DEFAULT_DEFENSE, keepLines: false };

// 스타포스·심볼은 방어율 무시를 바꾸지 않아 방어율 항이 증가율 비율에서 약분된다.
// 방무가 낮은 캐릭터도 지표가 0이 되지 않도록 방어율 0(항 = 1)으로 계산한다.
// 잠재능력은 방무가 바뀌므로 옵션의 보스 방어율(opts.defense)로 따로 계산한다.
const DAMAGE_OPTS = { defense: 0 };
const HYPER_ATK = "공격력/마력"; // hyperstat.json 의 공마 스탯 이름
const EPS_GAIN = 1e-9; // 증가율(%)이 이 값 이하면 부동소수점 오차로 보고 "좋아지지 않음"으로 센다
const POTENTIAL_KIND_LABEL = { main: "윗잠", additional: "에디" };

// sfgoal.js 의 NO_STARFORCE 와 같은 목록 (계산 모듈이 화면 모듈을 가져오지 않도록 따로 둔다)
const NO_STARFORCE = new Set(["엠블렘", "뱃지", "훈장", "포켓 아이템", "보조무기"]);
const STAT_KEYS = ["str", "dex", "int", "luk"];
const ATK_KEYS = ["attack_power", "magic_power"];
const LOW_MAX = 15; // starforce_stats.json 의 stat.common 이 덮는 마지막 성급
const POTENTIAL_KEYS = [
  "potential_option_1", "potential_option_2", "potential_option_3",
  "additional_potential_option_1", "additional_potential_option_2", "additional_potential_option_3",
];

/** 숫자 또는 "1,234" 같은 문자열 → 숫자. 비었거나 숫자가 아니면 NaN */
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/,/g, "").trim();
  if (s === "") return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
const num0 = (v) => { const n = num(v); return Number.isNaN(n) ? 0 : n; };

const atkKeyOf = (job) => (job.atk === "마력" ? "magic_power" : "attack_power");

// ---------- 스타포스 증가표 ----------

/** 착용 레벨 이하에서 가장 큰 구간값. 가장 작은 구간보다 낮으면 null */
export function bracketOf(table, level) {
  const lv = num(level);
  let found = null;
  for (const b of table?.brackets ?? []) if (lv >= b) found = b;
  return found;
}

/** 그 성급에 오를 때 스탯 종류마다 오르는 값. 표에 없으면 null */
export function statPerStar(table, level, star) {
  const hit = (list) => (list ?? []).find((r) => star >= r.from && star <= r.to)?.per ?? null;
  const common = hit(table?.stat?.common);
  if (common != null) return common;
  const bracket = bracketOf(table, level);
  return bracket == null ? null : hit(table?.stat?.by_bracket?.[String(bracket)]);
}

const bracketText = (table, level) => {
  const b = bracketOf(table, level);
  return `착용 레벨 ${level}(${b == null ? "130 미만" : `${b} 구간`})`;
};

/** 장갑의 공마 종류: 스타포스 옵션 → 기본 공마 → 캐릭터 공마 종류 순 */
function gloveKinds(item, job) {
  const kinds = (o) => ATK_KEYS.filter((k) => num(o?.[k]) > 0);
  const fromSf = kinds(item?.starforce_option);
  if (fromSf.length) return fromSf;
  const fromBase = kinds(item?.base_attack);
  return fromBase.length ? fromBase : [atkKeyOf(job)];
}

/**
 * star 성에 오를 때(star-1 → star) 한 장비가 얻는 공격력/마력. 스탯과 따로 판정한다.
 * prior = 지금까지 스타포스로 오른 공마 { attack_power, magic_power } (무기만 쓴다).
 * 반환 { attack: { attack_power, magic_power } } 또는 표에 없으면 { reason }.
 */
export function attackStep(table, item, star, prior, job) {
  const level = num(item?.item_level);
  const attack = { attack_power: 0, magic_power: 0 };
  const slot = item?.item_equipment_slot;
  if (slot === "무기") {
    const w = table?.attack?.weapon;
    if (!w || star > w.max_star) return { reason: `무기 ${star}성의 공격력/마력 증가량이 확인되지 않음` };
    if (item.base_attack == null || item.etc_attack == null) {
      return { reason: "기본·주문서 공격력 정보가 없어(예전 데이터) 무기 증가량을 계산할 수 없음" };
    }
    for (const k of ATK_KEYS) {
      attack[k] = Math.floor((num0(item.base_attack[k]) + num0(item.etc_attack[k]) + num0(prior?.[k])) / w.divisor) + w.bonus;
    }
  } else if (slot === "장갑") {
    if (star > LOW_MAX) return { reason: `장갑 ${star}성의 공격력/마력 증가량이 확인되지 않음` };
    const g = table?.attack?.glove;
    if (g?.stars?.includes(star)) for (const k of gloveKinds(item, job)) attack[k] = g.per;
  } else if (star > LOW_MAX) {
    const v = table?.attack?.armor_by_bracket?.[String(bracketOf(table, level))]?.[String(star)];
    if (v == null) return { reason: `${bracketText(table, level)} ${star}성의 공격력/마력 증가량이 확인되지 않음` };
    for (const k of ATK_KEYS) attack[k] = v;
  }
  return { attack };
}

/**
 * star 성에 오를 때(star-1 → star) 한 장비가 얻는 값. 스탯이 미확인이면 공마 계산 전에 그 reason을 돌려준다.
 * prior = 지금까지 스타포스로 오른 공마 { attack_power, magic_power } (무기만 쓴다).
 * 반환 { stat: 스탯 종류마다 오르는 값, attack: { attack_power, magic_power } } 또는 표에 없으면 { reason }.
 */
export function starStep(table, item, star, prior, job) {
  const level = num(item?.item_level);
  const stat = statPerStar(table, level, star);
  if (stat == null) return { reason: `${bracketText(table, level)} ${star}성의 스탯 증가량이 확인되지 않음` };
  const step = attackStep(table, item, star, prior, job);
  if (step.reason) return { reason: step.reason };
  return { stat, attack: step.attack };
}

/** 그 장비가 스탯을 주는 종류. 0성이면 모르므로 네 스탯, 정보가 없으면 null */
function statKinds(item, star) {
  if (star === 0) return STAT_KEYS;
  const sf = item?.starforce_option;
  if (sf == null || typeof sf !== "object") return null;
  const keys = STAT_KEYS.filter((k) => num(sf[k]) > 0);
  return keys.length ? keys : null;
}

/** 장비의 현재 성급 */
export const starOf = (item) => Math.max(0, Math.trunc(num0(item?.starforce)));

/**
 * 현재 성급에서 to 성(기본 다음 1성, 1+1 이벤트면 2성)까지 오를 때 최종 스탯에 더해지는 고정 수치 (% 적용 전).
 * 사이의 성급 중 하나라도 표에 없으면 미확인. 반환 { from, to, delta: { main, sub, atk } } 또는 { reason } (부스탯이 둘이면 delta.sub2 도).
 */
export function starforceGain(item, job, table, to = null) {
  const star = starOf(item);
  const kinds = statKinds(item, star);
  if (!kinds) return { reason: "스타포스 옵션 정보가 없어(예전 데이터) 오르는 스탯 종류를 알 수 없음" };
  const sf = item.starforce_option;
  const target = to ?? star + 1;
  const prior = { attack_power: num0(sf?.attack_power), magic_power: num0(sf?.magic_power) };
  let stat = 0, atk = 0;
  for (let s = star + 1; s <= target; s++) {
    const step = starStep(table, item, s, prior, job);
    if (step.reason) return { reason: step.reason };
    stat += step.stat;
    atk += step.attack[atkKeyOf(job)];
    for (const k of ATK_KEYS) prior[k] += step.attack[k];
  }
  return {
    from: star, to: target,
    delta: {
      main: kinds.includes(job.main.toLowerCase()) ? stat : 0,
      sub: kinds.includes(job.sub.toLowerCase()) ? stat : 0,
      ...(job.sub2 ? { sub2: kinds.includes(job.sub2.toLowerCase()) ? stat : 0 } : {}),
      atk,
    },
  };
}

// ---------- 심볼 ----------

/** 심볼 종류의 레벨별 스탯 = base(Lv.1) + per_level × (Lv − 1). 표가 없으면(미확인) null */
export function symbolStat(rules, kind, level) {
  const s = rules?.kinds?.[kind]?.stat;
  return s ? s.base + s.per_level * (level - 1) : null;
}

/** 다음 레벨로 오를 때 주스탯에 그대로 더해지는 값. 계산할 수 없으면 { reason, status: "unknown"|"excluded" } */
export function symbolGain(sym, rules) {
  const { kind, region } = parseSymbolName(sym?.symbol_name);
  const spec = rules?.kinds?.[kind];
  if (!spec) return { reason: "알 수 없는 심볼 종류", status: "unknown" };
  if (!spec.stat) return { reason: `${kind}은 레벨당 증가량이 확인되지 않음`, status: "unknown" };
  const level = num(sym.symbol_level);
  if (!(level >= 1)) return { reason: "심볼 레벨 정보가 없음", status: "unknown" };
  if (level >= spec.max_level) return { reason: `이미 최대 레벨 (${spec.max_level})`, status: "excluded" };
  return { kind, region, from: level, to: level + 1, delta: { main: symbolStat(rules, kind, level + 1) - symbolStat(rules, kind, level) } };
}

// ---------- 증가율 ----------

/** 장착 장비의 잠재·에디 문구에서 주스탯%·부스탯%(각각 올스탯% 포함)·공마%를 더한 값. 부스탯이 둘이면 sub2 를 따로 더한다 */
export function statScale(items, job) {
  const main = { stat: job.main }, sub = { stat: job.sub }, atk = { atk: job.atk };
  const sub2 = job.sub2 ? { stat: job.sub2 } : null;
  const out = { main: 0, sub: 0, ...(sub2 ? { sub2: 0 } : {}), atk: 0 };
  for (const item of items ?? []) {
    for (const key of POTENTIAL_KEYS) {
      const name = item?.[key];
      if (typeof name !== "string") continue;
      out.main += KINDS.stat.value(name, main);
      out.sub += KINDS.stat.value(name, sub);
      if (sub2) out.sub2 += KINDS.stat.value(name, sub2);
      out.atk += KINDS.atk.value(name, atk);
    }
  }
  return out;
}

/** 상태창 → { main, sub, atk, dmg, boss, crit, ied } (하이퍼 분석과 같은 키). 읽을 수 없으면 { reason } */
export function baseState(stat, job) {
  if (stat == null || typeof stat !== "object") return { reason: "상태창 정보가 없음" };
  const keys = {
    main: job.main, sub: job.sub, ...(job.sub2 ? { sub2: job.sub2 } : {}), atk: job.atk,
    dmg: "데미지", boss: "보스 몬스터 데미지", crit: "크리티컬 데미지", ied: "방어율 무시",
  };
  const out = {};
  for (const [k, key] of Object.entries(keys)) {
    out[k] = num(stat[key]);
    if (Number.isNaN(out[k])) return { reason: `상태창 '${key}' 값이 없거나 숫자가 아님` };
  }
  return out;
}

/**
 * delta(고정 수치)를 더했을 때 데미지 지표의 증가율(%).
 * scale 이 있으면 delta × (1 + p/100) 로 반영하고, 없으면(심볼) 그대로 더한다.
 * 지금 지표가 0 이하(방어율을 못 뚫음)이면 비율을 구할 수 없어 null.
 */
export function increasePct(base, delta, scale, opts) {
  const f0 = damageFactor(base, opts);
  if (!(f0 > 0)) return null;
  const k = (p) => 1 + (p ?? 0) / 100;
  const after = {
    ...base,
    main: base.main + (delta.main ?? 0) * k(scale?.main),
    sub: base.sub + (delta.sub ?? 0) * k(scale?.sub),
    atk: base.atk + (delta.atk ?? 0) * k(scale?.atk),
  };
  // 부스탯 둘은 % 가 서로 달라 각각 따로 곱해 더한다
  if (base.sub2 !== undefined) after.sub2 = base.sub2 + (delta.sub2 ?? 0) * k(scale?.sub2);
  return (damageFactor(after, opts) / f0 - 1) * 100;
}

// ---------- 정렬 ----------

/** 1억 메소당 증가율. 메소가 0이거나 없으면 null */
export function efficiencyOf(row) {
  const meso = Number(row?.meso), gain = row?.gainPct == null ? NaN : Number(row.gainPct);
  return Number.isFinite(meso) && meso > 0 && Number.isFinite(gain) ? gain / (meso / 1e8) : null;
}

/** efficiency 를 채워 큰 순으로 정렬하고 rank(1부터)를 붙인다. 효율을 구할 수 없는 행(메소 0·없음)은 맨 끝 */
export function rankUpgrades(rows) {
  const all = (rows ?? []).map((r) => ({ ...r, efficiency: efficiencyOf(r) }));
  const ranked = all.filter((r) => r.efficiency != null).sort((a, b) => b.efficiency - a.efficiency);
  return [...ranked, ...all.filter((r) => r.efficiency == null)].map((r, i) => ({ ...r, rank: i + 1 }));
}

// ---------- 잠재능력 재설정 ----------

const ZERO_EFFECT = Object.freeze({
  mainPct: 0, subPct: 0, atkPct: 0, mainFlat: 0, subFlat: 0, atkFlat: 0, boss: 0, dmg: 0, crit: 0, keep: 1,
});
const ZERO_EFFECT_SUB2 = Object.freeze({ ...ZERO_EFFECT, sub2Pct: 0, sub2Flat: 0 });
const zeroEffect = (job) => (job.sub2 ? ZERO_EFFECT_SUB2 : ZERO_EFFECT);

/**
 * 잠재·에디 옵션 문구 하나 → 효과 벡터.
 *   mainPct·subPct·atkPct: 주스탯·부스탯·공마 % (올스탯 %는 주·부스탯 모두),
 *   mainFlat·subFlat·atkFlat: 고정 수치 (레벨당 줄은 floor(캐릭터 레벨/N)×값),
 *   sub2Pct·sub2Flat: 부스탯이 둘인 직업에만 있는 두 번째 부스탯 몫 (올스탯은 셋 모두),
 *   boss·dmg·crit: 더해지는 %, keep: 방어율 무시를 곱연산으로 합치기 위한 (1 − 방무/100).
 * 공마는 직업의 공마 종류(job.atk)만 센다. 해석하지 못하는 문구(쿨감, 드롭, HP 등)는 모두 0.
 */
export function optionEffect(name, job, charLevel) {
  const v = { ...zeroEffect(job) };
  if (typeof name !== "string") return v;
  const s = name.replace(/\s*:\s*/g, " ").trim(); // API 의 "옵션 : +수치" 표기를 "옵션 +수치" 로
  let m;
  if ((m = s.match(/^(STR|DEX|INT|LUK|올스탯) \+(\d+)(%?)$/))) {
    const suffix = m[3] ? "Pct" : "Flat", amount = Number(m[2]);
    if (m[1] === "올스탯" || m[1] === job.main) v[`main${suffix}`] += amount;
    if (m[1] === "올스탯" || m[1] === job.sub) v[`sub${suffix}`] += amount;
    if (job.sub2 && (m[1] === "올스탯" || m[1] === job.sub2)) v[`sub2${suffix}`] += amount;
  } else if ((m = s.match(/^캐릭터 기준 (\d+)레벨 당 (STR|DEX|INT|LUK) \+(\d+)(?: \(최대 (\d+)레벨\))?$/))) {
    // 공식 확률표는 2026-12부터 "(최대 300레벨)" 꼬리표를 붙인다: 그 레벨을 넘는 캐릭터는 최대 레벨로 계산
    const per = Number(m[1]);
    const level = m[4] && Number.isFinite(charLevel) ? Math.min(charLevel, Number(m[4])) : charLevel;
    const amount = per > 0 && Number.isFinite(level) ? Math.floor(level / per) * Number(m[3]) : 0;
    if (m[2] === job.main) v.mainFlat += amount;
    if (m[2] === job.sub) v.subFlat += amount;
    if (job.sub2 && m[2] === job.sub2) v.sub2Flat += amount;
  } else if ((m = s.match(/^(공격력|마력) \+(\d+)(%?)$/))) {
    if (m[1] === job.atk) v[m[3] ? "atkPct" : "atkFlat"] += Number(m[2]);
  } else if ((m = s.match(/^(보스 몬스터 데미지|데미지|크리티컬 데미지|몬스터 방어율 무시) \+(\d+)%$/))) {
    const amount = Number(m[2]);
    if (m[1] === "보스 몬스터 데미지") v.boss += amount;
    else if (m[1] === "데미지") v.dmg += amount;
    else if (m[1] === "크리티컬 데미지") v.crit += amount;
    else v.keep = 1 - amount / 100;
  }
  return v;
}

/** 효과 벡터들의 합 (방무는 곱). zero = 그 직업의 빈 효과 벡터 */
function addEffects(list, zero) {
  const out = { ...zero };
  for (const v of list) {
    for (const k of Object.keys(out)) {
      if (k === "keep") out.keep *= v.keep;
      else out[k] += v[k];
    }
  }
  return out;
}

// ---------- % 미적용 고정치 (유니온 공격대원 효과·어빌리티) ----------

const STAT_NAME = "STR|DEX|INT|LUK";
const ALL_STAT_NAMES = new Set(["ALLSTAT", "모든 능력치", "올스탯"]);
const NUM_TEXT = "\\d+(?:,\\d{3})*(?:\\.\\d+)?";
// "STR 80", "STR, DEX, LUK 40", "ALLSTAT 50", "모든 능력치 15" 처럼 이름 목록 뒤에 같은 값. 값 뒤가 %이면 stat 문구가 아니라 뺀다
const FLAT_CLAUSE = new RegExp(
  `(?<![A-Za-z])((?:ALLSTAT|모든 능력치|올스탯|${STAT_NAME})(?:\\s*,\\s*(?:ALLSTAT|모든 능력치|올스탯|${STAT_NAME}))*)\\s+(${NUM_TEXT})(%?)`, "g");
// "AP를 직접 투자한 INT의 2% 만큼 LUK 증가"
const AP_CLAUSE = new RegExp(`AP를 직접 투자한 (${STAT_NAME})의 (\\d+(?:\\.\\d+)?)%\\s*만큼 (${STAT_NAME}) 증가`, "g");

const zeroFlat = (job) => (job.sub2 ? { main: 0, sub: 0, sub2: 0 } : { main: 0, sub: 0 });

/** 문구 하나의 고정 스탯 → { main, sub[, sub2] } (직업의 주·부스탯에 해당하는 것만). 여러 절은 모두 더하고 %·HP·MP 등은 0 */
function flatStatOf(text, job, stat) {
  const out = zeroFlat(job);
  if (typeof text !== "string") return out;
  const add = (name, amount) => {
    const all = ALL_STAT_NAMES.has(name);
    if (all || name === job.main) out.main += amount;
    if (all || name === job.sub) out.sub += amount;
    if (job.sub2 && (all || name === job.sub2)) out.sub2 += amount;
  };
  const rest = text.replace(AP_CLAUSE, (_, from, pct, to) => {
    const ap = Math.max(0, num0(stat?.[`AP 배분 ${from}`]));
    add(to, Math.floor(ap * Number(pct) / 100 + 1e-9));
    return " ";
  });
  for (const m of rest.matchAll(FLAT_CLAUSE)) {
    if (m[3]) continue;
    const amount = Number(m[2].replace(/,/g, ""));
    for (const name of m[1].split(/\s*,\s*/)) add(name.trim(), amount);
  }
  return out;
}

/** 문구 목록의 flatStatOf 합 */
function flatStatSum(lines, job, stat) {
  const out = zeroFlat(job);
  for (const line of Array.isArray(lines) ? lines : []) {
    const v = flatStatOf(line, job, stat);
    out.main += v.main;
    out.sub += v.sub;
    if (job.sub2) out.sub2 += v.sub2;
  }
  return out;
}

/**
 * % 가 적용되지 않는 주·부스탯 고정치 중 심볼·하이퍼스탯 밖의 두 출처.
 *   union: account.union_raider.stats (유니온 공격대원 효과. 점령 효과 union_raider.occupied 는 쓰지 않는다),
 *   ability: c.ability.lines (현재 적용 중 프리셋의 어빌리티 3줄. "AP를 직접 투자한 X의 n% 만큼 Y 증가"는 floor(AP 배분 X × n / 100)).
 * 전체 스탯 표기(ALLSTAT·모든 능력치·올스탯)는 주·부스탯 모두에 더하고, job.main·job.sub 가 아닌 스탯과 %·HP·MP 문구는 0이다.
 * account.world_name 이 문자열이고 c.basic.world_name 과 다르면 다른 월드의 유니온이라 유니온 몫은 0이다 (world_name 이 없으면 적용).
 * account 가 없거나 모양이 깨져도 예외 없이 0. 반환 { main, sub, union: { main, sub }, ability: { main, sub } } (main·sub = 두 출처의 합)
 * 부스탯이 둘인 직업은 세 곳 모두에 sub2 가 더 있다.
 */
export function flatStatSources(c, job, account = null) {
  const raider = account?.union_raider?.stats;
  const otherWorld = typeof account?.world_name === "string" && account.world_name !== c?.basic?.world_name;
  const union = Array.isArray(raider) && !otherWorld ? flatStatSum(raider, job, c?.stat) : zeroFlat(job);
  const ability = flatStatSum(c?.ability?.lines, job, c?.stat);
  return {
    main: union.main + ability.main, sub: union.sub + ability.sub,
    ...(job.sub2 ? { sub2: union.sub2 + ability.sub2 } : {}),
    union, ability,
  };
}

/**
 * 장비 줄이 바뀌었을 때의 최종 스탯을 근사하는 모델 { A, B, flat } 또는 { reason }.
 * 주스탯 최종값 M = A × (1 + p/100) + B 로 보고 A = (M − B) / (1 + p/100) 를 역산한다 (p = 장착 장비 잠재·에디의 % 합).
 * B = % 가 적용되지 않는 고정치: 주스탯은 심볼 symbol_stat 합 + 적용 중인 하이퍼스탯 프리셋 + 유니온 공격대원 효과·어빌리티,
 * 부스탯은 하이퍼스탯 + 유니온 공격대원 효과·어빌리티, 공마는 하이퍼스탯만 (유니온·어빌리티의 몫은 flatStatSources, account 가 없으면 유니온은 0).
 * flat = flatStatSources 결과(출처별 내역). 하이퍼스탯 정보가 없으면 그 몫은 0으로 본다. A 가 0 이하면 { reason }.
 */
export function potentialModel(c, job, base, scale, rules, account = null) {
  const symbols = Array.isArray(c?.symbol) ? c.symbol : [];
  const hs = c?.hyper_stat, hyperRules = rules?.hyperStat;
  const preset = Array.isArray(hs?.presets) ? hs.presets[Math.trunc(Number(hs.preset_no)) - 1] : null;
  const levels = hyperRules ? parseLevels(preset, hyperRules) : {};
  const eff = (type) => (hyperRules ? effectAt(hyperRules, type, levels[type] ?? 0) : 0);
  const flat = flatStatSources(c, job, account);
  const B = {
    main: symbols.reduce((sum, sym) => sum + num0(sym?.symbol_stat), 0) + eff(job.main) + flat.main,
    sub: eff(job.sub) + flat.sub,
    ...(job.sub2 ? { sub2: eff(job.sub2) + flat.sub2 } : {}),
    atk: eff(HYPER_ATK),
  };
  const names = { main: job.main, sub: job.sub, sub2: job.sub2, atk: job.atk };
  const A = {};
  for (const k of job.sub2 ? ["main", "sub", "sub2", "atk"] : ["main", "sub", "atk"]) {
    A[k] = (base[k] - B[k]) / (1 + scale[k] / 100);
    if (!(A[k] > 0)) {
      return { reason: `${names[k]} 상태창 값 ${base[k]}에서 % 미적용 고정치 ${B[k]}를 빼면 0 이하라 최종 스탯을 근사할 수 없음` };
    }
  }
  return { A, B, flat };
}

/**
 * 현재 줄(cur = 효과 벡터 합)을 새 줄 조합으로 바꿨을 때 보스 데미지 지표의 증가율(%)을 돌려주는 함수를 만든다.
 * 주스탯 M' = (A + Δ고정) × (1 + (p + Δ%)/100) + B (고정은 % 적용 대상으로 본다), 부스탯·공마도 같다.
 * 부스탯이 둘이면 각각 이 식으로 따로 구한다 (% 가 서로 다르다).
 * 보공·데미지·크뎀은 더하고, 방무는 현재 줄의 몫을 빼고(1 − (1 − 방무)/현재 줄 곱) 새 줄을 곱한다.
 * 반환 함수는 (효과 벡터 3개) → 증가율(%). 효과 벡터를 한 번 더하고 damageFactor 를 한 번 부른다.
 */
function makeEvaluator({ A, B }, base, scale, cur, dmgOpts, f0) {
  const iedWithout = cur.keep > 0 ? Math.max(0, 100 * (1 - (1 - base.ied / 100) / cur.keep)) : base.ied;
  const dual = A.sub2 !== undefined;
  return (x, y, z) => {
    const km = 1 + (scale.main + x.mainPct + y.mainPct + z.mainPct - cur.mainPct) / 100;
    const ks = 1 + (scale.sub + x.subPct + y.subPct + z.subPct - cur.subPct) / 100;
    const ka = 1 + (scale.atk + x.atkPct + y.atkPct + z.atkPct - cur.atkPct) / 100;
    const after = {
      main: (A.main + x.mainFlat + y.mainFlat + z.mainFlat - cur.mainFlat) * km + B.main,
      sub: (A.sub + x.subFlat + y.subFlat + z.subFlat - cur.subFlat) * ks + B.sub,
      sub2: dual ? (A.sub2 + x.sub2Flat + y.sub2Flat + z.sub2Flat - cur.sub2Flat) *
        (1 + (scale.sub2 + x.sub2Pct + y.sub2Pct + z.sub2Pct - cur.sub2Pct) / 100) + B.sub2 : 0,
      atk: (A.atk + x.atkFlat + y.atkFlat + z.atkFlat - cur.atkFlat) * ka + B.atk,
      dmg: base.dmg + x.dmg + y.dmg + z.dmg - cur.dmg,
      boss: base.boss + x.boss + y.boss + z.boss - cur.boss,
      crit: base.crit + x.crit + y.crit + z.crit - cur.crit,
      ied: combineIed(iedWithout, 100 * (1 - x.keep * y.keep * z.keep)),
    };
    return (damageFactor(after, dmgOpts) / f0 - 1) * 100;
  };
}

/**
 * 줄별 표 한 장을 한 번 순회해 { chance: Pr[g > 0], gain: E[max(0, g)], mean: E[g] } 를 돌려준다.
 * g = 1회 재설정 결과의 증가율 %. mean 은 나빠지는 결과도 부호 그대로 더한 평균이다.
 * accept(옵션 이름 3개) 가 있으면 g > 0 이어도 accept 가 false 인 조합은 chance·gain 에 넣지 않는다 (mean 은 그대로).
 */
export function tableOutcome(lines, exclusive, vecOf, evaluate, accept = null) {
  let chance = 0, gain = 0, mean = 0;
  enumerateLines(lines, exclusive, (names, prob) => {
    const g = evaluate(vecOf(names[0]), vecOf(names[1]), vecOf(names[2]));
    mean += prob * g;
    if (g > EPS_GAIN && (!accept || accept(names))) { chance += prob; gain += prob * g; }
  });
  return { chance, gain, mean };
}

/** 등급 상승 한 단계의 1회 유효 확률 = 1 / 천장 반영 평균 시도 수. rate 가 0 이하이거나 숫자가 아니면 0 */
export function tierUpRate(tier) {
  const rate = tier?.rate;
  if (!(rate > 0)) return 0; // rate 0 은 0 으로 둔다: potential_meta 에 없는 값이고 tierAttempts(0, N) 은 NaN 이 된다
  const r = 1 / tierAttempts(rate, tier.ceiling);
  return Number.isFinite(r) && r > 0 ? Math.min(1, r) : 0;
}

/**
 * 장비 하나·종류(윗잠/에디) 하나의 재설정 효율. 현재 등급에서는 좋아질 때만 채택하고,
 * 등급이 오르면 3줄이 나빠도 항상 채택한다고 본다. 1회 비용 cost, 1회 등급 상승 확률 r(= tierRate) 에 대해
 *   gain   = (1 − r) × E_현재[max(0, g)] + r × E_다음[g]   (다음 등급 쪽은 부호 있는 평균이라 음수일 수 있음)
 *   chance = (1 − r) × Pr_현재[g > 0] + r × Pr_다음[g > 0]
 * 로 gainPct = gain, chance, expectedMeso = cost / chance, avgGain = ((1 − r) × E_현재[max(0, g)] + r × E_다음[max(0, g)]) / chance
 * (좋아졌을 때의 평균이라 음수가 되지 않음) 를 돌려준다. gain 이 음수(평균 손해)이면 loss = true 이고 expectedMeso 는 null 이다:
 * 등급이 오르면 나빠도 채택되어 "좋아질 때까지" 반복한다는 가정이 맞지 않기 때문이다.
 * r 은 천장을 반영한 1 / tierAttempts 를 넘겨야 한다(tierUpRate). nextLines 가 없으면(레전드리) 등급 상승은 섞지 않는다.
 * accept(옵션 이름 3개)가 있으면 현재 등급 쪽 채택 조건에만 더해진다(등급 상승 결과는 그대로 항상 채택).
 * 표는 [[[이름, 확률] ...] x3] 형식.
 */
export function rerollOutcome({ cost, currentLines, nextLines, tierRate, exclusive, vecOf, evaluate, accept = null }) {
  const now = tableOutcome(currentLines, exclusive, vecOf, evaluate, accept);
  const r = nextLines ? tierRate : 0;
  const up = r > 0 ? tableOutcome(nextLines, exclusive, vecOf, evaluate) : { chance: 0, gain: 0, mean: 0 };
  const chance = (1 - r) * now.chance + r * up.chance;
  const raw = (1 - r) * now.gain + r * up.mean;
  const gain = Math.abs(raw) < EPS_GAIN ? 0 : raw; // 부동소수점 잡음은 0으로 ("-0.000%" 방지)
  const loss = gain < -EPS_GAIN;
  return {
    meso: cost, gainPct: gain, chance,
    expectedMeso: chance > 0 && !loss ? cost / chance : null,
    // 좋아졌을 때의 평균. 평균 손해 행은 "손해"와 "+%"가 함께 보여 혼동되므로 표시하지 않는다.
    avgGain: chance > 0 && !loss ? ((1 - r) * now.gain + r * up.gain) / chance : null,
    loss,
    tierRate: r,
  };
}

// ---------- 전체 ----------

/**
 * 한 캐릭터의 강화 효율.
 * opts = { safeguard[], mvp, pcroom, includeZero, defense, keepLines } (없는 값은 DEFAULT_OPTS), sfEvents = detectStarforceEvents 결과 { events }.
 * defense(보스 방어율 %)는 잠재능력의 방어율 무시 계산에만 쓰고, 스타포스·심볼 증가율은 방어율 항을 1로 둔다.
 * 반환 { job, base, scale, starforce: 순위표, symbol: 순위표, potential: 순위표, potentialReason: string|null,
 *        excluded: [{ kind, status: "unknown"|"excluded", name, reason, ... }] }
 * 또는 계산할 수 없으면 { reason }.
 * potential 행: { kind: "potential", potKind: "main"|"additional", slot, name, level, grade, gradeName,
 *   meso: 1회 재설정 비용, gainPct: 1회 기대 증가율(등급이 오르면 부호 있는 평균이라 음수 가능), chance: 좋아질 확률,
 *   expectedMeso(gainPct 가 음수이면 null), avgGain: 좋아졌을 때의 평균 증가율, loss: gainPct 가 음수(평균 손해),
 *   tierRate: 천장을 반영한 1회 등급 상승 확률,
 *   lostLines: 현재 줄 중 쿨감·드롭·메소 문구(효과 0으로 계산되어 재설정하면 잃을 수 있는 줄),
 *   keepLines: opts.keepLines 가 켜졌을 때 현재 줄에서 지켜야 하는 [{ kind: "cooldown"|"drop"|"meso", min }] (꺼져 있으면 []), efficiency, rank }
 * keepLines 옵션: 현재 등급 결과는 g > 0 이고 위 종류별 합계가 현재 이상일 때만 채택한다. 등급 상승 결과는 이 옵션과 관계없이 항상 채택.
 * 잠재 결과는 (캐릭터 객체, 수치표, account 객체, 방어율, keepLines)가 같으면 재사용한다. 스타포스 옵션(MVP·PC방·파괴 방지·0성)과는 무관하다.
 * account(account.json 내용)는 잠재 계산의 % 미적용 고정치(유니온 공격대원 효과)에만 쓰고, 스타포스·심볼 증가율에는 영향이 없다.
 */
export function analyzeUpgrades(c, rules, rawOpts = null, sfEvents = null, account = null) {
  const sfRules = rules?.starforce, table = rules?.starforceStats, symRules = rules?.symbol;
  if (!sfRules || !table || !symRules) return { reason: "강화 효율 수치표가 없음" };
  const picked = pickJob(c?.basic?.character_class, c?.stat);
  if (picked.reason) return { reason: picked.reason };
  const job = picked.job;
  const base = baseState(c.stat, job);
  if (base.reason) return { reason: base.reason };
  const opts = { ...DEFAULT_OPTS, ...(rawOpts ?? {}) };
  const defense = Number.isFinite(num(opts.defense)) ? num(opts.defense) : DEFAULT_DEFENSE;
  const dmg = DAMAGE_OPTS;
  if (!(damageFactor(base, dmg) > 0)) {
    return { reason: "상태창 값(주·부스탯, 공마, 데미지, 크리티컬 데미지)이 올바르지 않아 증가율을 구할 수 없음" };
  }
  const items = Array.isArray(c.item) ? c.item : [], symbols = Array.isArray(c.symbol) ? c.symbol : [];
  const scale = statScale(items, job);
  const events = sfEvents?.events ?? [];
  const sfRows = [], symRows = [], excluded = [];

  for (const it of items) {
    const slot = it?.item_equipment_slot, level = num(it?.item_level);
    if (!it || NO_STARFORCE.has(slot) || !(level > 0)) continue;
    const star = starOf(it);
    const id = { kind: "starforce", slot, name: it.item_name, level, star };
    const skip = (status, reason) => excluded.push({ ...id, status, reason });
    if (it.starforce_scroll_flag === "사용") { skip("excluded", "놀라운 장비 강화 주문서를 사용한 장비"); continue; }
    if (slot === "무기" && String(it.item_name ?? "").includes("제네시스")) { skip("excluded", "제네시스 무기 (22성 고정)"); continue; }
    if ((table.superior_name_patterns ?? []).some((p) => String(it.item_name ?? "").includes(p))) {
      skip("excluded", "슈페리얼 장비 (수치 미지원)"); continue;
    }
    const max = maxStar(sfRules, level);
    if (star >= max) { skip("excluded", `이미 최대 성급 (${max}성)`); continue; }
    if (star === 0 && !opts.includeZero) { skip("excluded", "0성 장비 (옵션으로 포함할 수 있음)"); continue; }
    // 1+1 이벤트(10성 이하)면 한 번 성공에 2성이 오른다. 상한은 최대 성급
    const gain = starforceGain(it, job, table, nextStar(star, max, max, { events }));
    if (gain.reason) { skip("unknown", gain.reason); continue; }
    const cost = expected(sfRules, {
      level, from: gain.from, to: gain.to, starcatch: true, safeguard: opts.safeguard ?? [], events,
      mvp: Number(opts.mvp) || 0, pcroom: !!opts.pcroom,
    });
    sfRows.push({ ...id, from: gain.from, to: gain.to, gainPct: increasePct(base, gain.delta, scale, dmg), meso: cost.meso, booms: cost.booms });
  }

  for (const sym of symbols) {
    const { kind, region } = parseSymbolName(sym?.symbol_name);
    const id = { kind: "symbol", symKind: kind, region, name: sym?.symbol_name, level: num(sym?.symbol_level) };
    const skip = (status, reason) => excluded.push({ ...id, status, reason });
    const gain = symbolGain(sym, symRules);
    if (gain.reason) { skip(gain.status, gain.reason); continue; }
    const meso = mesoCost(symRules, kind, region, gain.from);
    if (meso == null) { skip("unknown", "강화 메소 표가 없음"); continue; }
    const required = num(sym.symbol_require_growth_count);
    const need = required > 0 ? required : growthReq(symRules, kind, gain.from);
    const remaining = need == null ? null : Math.max(0, need - num0(sym.symbol_growth_count));
    symRows.push({
      ...id, from: gain.from, to: gain.to, gainPct: increasePct(base, gain.delta, null, dmg), meso,
      remaining, days: remaining == null ? null : daysFor(remaining, symRules.kinds[kind].daily?.[region]),
      ready: remaining === 0,
    });
  }

  const keep = opts.keepLines === true;
  const pot = cachedPotential(c, rules, account, defense, keep, () => {
    const r = potentialRows(c, items, job, base, scale, rules, defense, keep, account);
    return { ...r, rows: rankUpgrades(r.rows) };
  });
  excluded.push(...pot.excluded);
  return {
    job, base, scale, starforce: rankUpgrades(sfRows), symbol: rankUpgrades(symRows),
    potential: pot.rows, potentialReason: pot.reason, excluded,
  };
}

// 잠재 결과는 캐릭터 데이터·수치표·account·방어율·keepLines 에만 의존하므로 옵션(MVP·PC방 등)이 바뀌어도 다시 순회하지 않는다.
// 캐릭터 객체는 불변으로 가정한다(제자리 수정 시 이전 결과가 나옴). 반환한 순위표 배열·행도 캐시와 공유되므로 호출부에서 고치지 않는다.
const potentialCache = new WeakMap(); // 캐릭터 객체 → Map(방어율·keepLines → { refs, value })

function cachedPotential(c, rules, account, defense, keep, compute) {
  const refs = [rules?.potential, rules?.potentialMeta, rules?.hyperStat, account];
  let byDefense = potentialCache.get(c);
  if (!byDefense) { byDefense = new Map(); potentialCache.set(c, byDefense); }
  const key = `${defense}|${keep ? 1 : 0}`;
  const hit = byDefense.get(key);
  if (hit && hit.refs.every((r, i) => r === refs[i])) return hit.value;
  const value = compute();
  byDefense.set(key, { refs, value });
  return value;
}

const KEEP_KINDS = ["cooldown", "drop", "meso"]; // 효과 0으로 계산하지만 실제로는 가치가 있는 종류

/** API 의 "옵션 : 수치" 표기를 확률표 표기("옵션 수치")로 맞춘다. 문자열이 아니면 "" */
const lineKey = (name) => (typeof name === "string" ? name.replace(/\s*:\s*/g, " ").trim() : "");

/** 효과 0으로 계산하지만 실제로는 가치가 있는 줄(쿨감·드롭·메소). 재설정하면 잃을 수 있어 표시한다 */
function isIgnoredLine(name) {
  const s = lineKey(name);
  return KEEP_KINDS.some((k) => KINDS[k].value(s) > 0);
}

/** 옵션 이름 → [쿨감 초, 드롭 %, 메소 %] (해당 없으면 0). sumsOf 를 만들 때마다 새 캐시를 가진다 */
function makeKeepSums() {
  const cache = new Map();
  return (name) => {
    let v = cache.get(name);
    if (!v) { const s = lineKey(name); v = KEEP_KINDS.map((k) => KINDS[k].value(s)); cache.set(name, v); }
    return v;
  };
}

/** 현재 줄 3개에서 합계가 0보다 큰 종류 → [{ kind, min }] (없으면 []) */
export function keepRequirements(curNames, sumsOf = makeKeepSums()) {
  const total = [0, 0, 0];
  for (const n of curNames) sumsOf(n).forEach((v, i) => { total[i] += v; });
  return KEEP_KINDS.map((kind, i) => ({ kind, min: total[i] })).filter((r) => r.min > 0);
}

/**
 * 유지 조건 판정 함수: (결과 3줄 이름) → 요구한 종류마다 합계가 min 이상이면 true. 요구가 없으면 null(조건 없음).
 * 종류별 합계는 sumsOf(옵션 이름별 캐시)로 구한다.
 */
export function makeKeepAccept(requirements, sumsOf = makeKeepSums()) {
  if (!requirements.length) return null;
  const idx = requirements.map((r) => KEEP_KINDS.indexOf(r.kind));
  return (names) => {
    const a = sumsOf(names[0]), b = sumsOf(names[1]), c = sumsOf(names[2]);
    return requirements.every((r, j) => a[idx[j]] + b[idx[j]] + c[idx[j]] >= r.min);
  };
}

/** 장착 장비 전체의 잠재·에디 재설정 효율. 반환 { rows, excluded, reason } (reason = 표 전체를 못 만든 이유) */
function potentialRows(c, items, job, base, scale, rules, defense, keep, account) {
  const pot = rules?.potential, meta = rules?.potentialMeta;
  if (!pot || !meta) return { rows: [], excluded: [], reason: "잠재능력 수치표가 없음" };
  const dmgOpts = { defense };
  const f0 = damageFactor(base, dmgOpts);
  if (!(f0 > 0)) {
    return { rows: [], excluded: [], reason: `보스 방어율 ${defense}%를 현재 방어율 무시 ${base.ied}%로 뚫지 못해 증가율을 구할 수 없음` };
  }
  const model = potentialModel(c, job, base, scale, rules, account);
  const charLevel = num(c?.basic?.character_level);
  const cache = new Map();
  const vecOf = (name) => {
    let v = cache.get(name);
    if (!v) { v = optionEffect(name, job, charLevel); cache.set(name, v); }
    return v;
  };
  const sumsOf = makeKeepSums(); // 유지 조건용 종류별 합계 캐시 (장비 전체가 공유)
  const rows = [], excluded = [];
  for (const it of items) {
    if (!it) continue;
    for (const kind of ["main", "additional"]) {
      const prefix = kind === "main" ? "potential" : "additional_potential";
      const rawGrade = it[`${prefix}_option_grade`];
      if (rawGrade == null || rawGrade === "") continue; // 잠재능력이 없는 장비
      const grade = GRADE_KO[rawGrade] ?? (GRADES.includes(rawGrade) ? rawGrade : null);
      const level = num(it.item_level);
      const id = {
        kind: "potential", potKind: kind, slot: it.item_equipment_slot, name: it.item_name, level,
        grade, gradeName: meta.grade_names?.[grade] ?? String(rawGrade),
      };
      const skip = (reason) => excluded.push({ ...id, status: "unknown", reason });
      if (!grade) { skip(`알 수 없는 잠재능력 등급 (${rawGrade})`); continue; }
      if (model.reason) { skip(model.reason); continue; }
      if (!(level > 0)) { skip("착용 레벨 정보가 없음"); continue; }
      const code = partCode(pot, it);
      if (code == null) { skip("이 부위는 잠재능력 확률표가 없음"); continue; }
      const currentLines = tableFor(pot, kind, grade, code, level);
      if (!currentLines) { skip(`${POTENTIAL_KIND_LABEL[kind]} ${id.gradeName} 확률표가 없음 (착용 레벨 ${level})`); continue; }
      const cost = resetCost(meta, kind, level, grade);
      if (cost == null) { skip("재설정 비용표가 없음"); continue; }
      let nextLines = null, tierRate = 0;
      if (grade !== "legendary") {
        const tier = meta.tier?.[kind]?.[grade];
        if (!(tier?.rate >= 0)) { skip("등급 상승 확률이 없음"); continue; }
        tierRate = tierUpRate(tier);
        const next = GRADES[GRADES.indexOf(grade) + 1];
        nextLines = tableFor(pot, kind, next, code, level);
        if (!nextLines) { skip(`다음 등급(${meta.grade_names?.[next] ?? next}) 확률표가 없음`); continue; }
      }
      const curNames = [1, 2, 3].map((n) => it[`${prefix}_option_${n}`]);
      const cur = addEffects(curNames.map(vecOf), zeroEffect(job));
      const lostLines = curNames.filter(isIgnoredLine);
      const evaluate = makeEvaluator(model, base, scale, cur, dmgOpts, f0);
      const keepLines = keep ? keepRequirements(curNames, sumsOf) : [];
      const accept = makeKeepAccept(keepLines, sumsOf);
      rows.push({
        ...id,
        ...rerollOutcome({ cost, currentLines, nextLines, tierRate, exclusive: meta.exclusive, vecOf, evaluate, accept }),
        lostLines, keepLines,
      });
    }
  }
  return { rows, excluded, reason: null };
}
