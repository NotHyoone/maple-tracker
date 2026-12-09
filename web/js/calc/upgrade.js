// 강화 효율 추천: 스타포스 다음 1성, 심볼 다음 레벨마다 (보스 데미지 증가율, 기대 메소, 1억 메소당 증가율).
// DOM이 없는 순수 함수만 둔다. 입력은 저장된 그대로(문자열 숫자, 필드 누락 가능)를 받는다.
// 증가율은 하이퍼스탯 분석과 같은 damageFactor 로 구하는 근사값이다.
//   rules = { starforce, starforceStats (web/rules/starforce_stats.json), symbol }
import { pickJob, damageFactor } from "./hyperstat.js";
import { KINDS } from "./potential.js";
import { expected, maxStar, nextStar } from "./starforce.js";
import { parseSymbolName, mesoCost, growthReq, daysFor } from "./symbol.js";

export const DEFAULT_OPTS = { safeguard: [], mvp: 0, pcroom: false, includeZero: false };

// 스타포스·심볼은 방어율 무시를 바꾸지 않아 방어율 항이 증가율 비율에서 약분된다.
// 방무가 낮은 캐릭터도 지표가 0이 되지 않도록 방어율 0(항 = 1)으로 계산한다.
const DAMAGE_OPTS = { defense: 0 };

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
 * star 성에 오를 때(star-1 → star) 한 장비가 얻는 값.
 * prior = 지금까지 스타포스로 오른 공마 { attack_power, magic_power } (무기만 쓴다).
 * 반환 { stat: 스탯 종류마다 오르는 값, attack: { attack_power, magic_power } } 또는 표에 없으면 { reason }.
 */
export function starStep(table, item, star, prior, job) {
  const level = num(item?.item_level);
  const stat = statPerStar(table, level, star);
  if (stat == null) return { reason: `${bracketText(table, level)} ${star}성의 스탯 증가량이 확인되지 않음` };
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
  return { stat, attack };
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
 * 사이의 성급 중 하나라도 표에 없으면 미확인. 반환 { from, to, delta: { main, sub, atk } } 또는 { reason }.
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

/** 장착 장비의 잠재·에디 문구에서 주스탯%·부스탯%(각각 올스탯% 포함)·공마%를 더한 값 */
export function statScale(items, job) {
  const main = { stat: job.main }, sub = { stat: job.sub }, atk = { atk: job.atk };
  const out = { main: 0, sub: 0, atk: 0 };
  for (const item of items ?? []) {
    for (const key of POTENTIAL_KEYS) {
      const name = item?.[key];
      if (typeof name !== "string") continue;
      out.main += KINDS.stat.value(name, main);
      out.sub += KINDS.stat.value(name, sub);
      out.atk += KINDS.atk.value(name, atk);
    }
  }
  return out;
}

/** 상태창 → { main, sub, atk, dmg, boss, crit, ied } (하이퍼 분석과 같은 키). 읽을 수 없으면 { reason } */
export function baseState(stat, job) {
  if (stat == null || typeof stat !== "object") return { reason: "상태창 정보가 없음" };
  const keys = {
    main: job.main, sub: job.sub, atk: job.atk,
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

// ---------- 전체 ----------

/**
 * 한 캐릭터의 강화 효율.
 * opts = { safeguard[], mvp, pcroom, includeZero } (없는 값은 DEFAULT_OPTS), sfEvents = detectStarforceEvents 결과 { events }.
 * 반환 { job, base, scale, starforce: 순위표, symbol: 순위표, excluded: [{ kind, status: "unknown"|"excluded", name, reason, ... }] }
 * 또는 계산할 수 없으면 { reason }.
 */
export function analyzeUpgrades(c, rules, rawOpts = null, sfEvents = null) {
  const sfRules = rules?.starforce, table = rules?.starforceStats, symRules = rules?.symbol;
  if (!sfRules || !table || !symRules) return { reason: "강화 효율 수치표가 없음" };
  const picked = pickJob(c?.basic?.character_class, c?.stat);
  if (picked.reason) return { reason: picked.reason };
  const job = picked.job;
  const base = baseState(c.stat, job);
  if (base.reason) return { reason: base.reason };
  const opts = { ...DEFAULT_OPTS, ...(rawOpts ?? {}) };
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

  return { job, base, scale, starforce: rankUpgrades(sfRows), symbol: rankUpgrades(symRows), excluded };
}
