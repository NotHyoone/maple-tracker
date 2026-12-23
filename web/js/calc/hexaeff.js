// HEXA 강화 코어 효율(순수 함수). 효과 표 = web/rules/hexa_effect.json, 비용 표 = web/rules/hexa.json
// 전체 데미지 증가율(%) = 비중(%) × (r − 1), r = (100 + 다음 레벨 증가) / (100 + 현재 레벨 증가)
// 비중은 현재 레벨에서 잰 "전체 데미지 중 그 스킬의 점유율"입니다.
import { withSlots, hexaCost } from "./hexa.js";

export const MAX_LEVEL = 30;

// 재료표를 API 순번으로 고르는 종류(rules/hexa.json 의 cores_by_slot)와 그 종류의 전체 코어 수.
// 순번표는 코어가 모두 있을 때의 순서를 전제하므로, 덜 연 캐릭터는 어느 표인지 알 수 없다.
const SLOT_COUNTS = { "스킬 코어": 3 };

const isTable = (t) => Array.isArray(t) && t.length === MAX_LEVEL &&
  t.every((v, i) => Number.isFinite(v) && v >= 0 && (i === 0 || v >= t[i - 1]));
const own = (obj, key) => obj != null && typeof obj === "object" && Object.hasOwn(obj, key);

/**
 * 코어의 효과 표(표[i] = 레벨 i+1의 최종 데미지 증가 %). 이름별 → 종류별. 없거나 깨졌으면 null.
 * 이름별 항목이 있는데 깨졌으면 공통 곡선과 다른 코어일 수 있어 종류별 표로 대신하지 않는다.
 */
export function effectTable(rules, { name, type } = {}) {
  const table = own(rules?.cores_by_name, name) ? rules.cores_by_name[name]
    : own(rules?.cores, type) ? rules.cores[type] : null;
  return isTable(table) ? table : null;
}

const effectAt = (table, level) => (level <= 0 ? 0 : table[level - 1]);

/** 비중 share(%)인 스킬의 코어를 from → to 로 올릴 때 전체 데미지 증가율(%) */
export function shareGain(table, share, from, to) {
  return share * ((100 + effectAt(table, to)) / (100 + effectAt(table, from)) - 1);
}

/** 계산할 도착 레벨: 다음 1레벨과 다음 10단위 레벨(같으면 하나) */
export function stepTargets(level) {
  const next = level + 1;
  const tier = Math.min(MAX_LEVEL, (Math.floor(level / 10) + 1) * 10);
  return tier === next ? [next] : [next, tier];
}

const isShare = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;

/** 입력칸 문자열 → { ok, value }. 빈 값은 { ok: true, value: null }(지움), 0~100 밖·숫자 아님은 ok: false */
export function parseShare(text) {
  const s = String(text ?? "").trim();
  if (s === "") return { ok: true, value: null };
  const n = Number(s);
  return isShare(n) ? { ok: true, value: n } : { ok: false, value: null };
}

/** 저장값에서 올바른 항목만: { 코어 이름: { share, level(입력 당시 코어 레벨) } } */
export function normalizeShares(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw)
    .filter(([, v]) => v && typeof v === "object" && isShare(v.share) && Number.isInteger(v.level))
    .map(([name, v]) => [name, { share: v.share, level: v.level }]));
}

const coreLevel = (v) => (v == null || v === "" || !Number.isInteger(Number(v)) || Number(v) < 0 ? null : Number(v));

// 조각당 증가율이 큰 순. 구할 수 없으면(비용 미확인) 맨 뒤
const rankValue = (row) => row.best.perFragment ?? -Infinity;

/**
 * 캐릭터의 HEXA 코어 목록 → 화면용 분석.
 * rules = { cost: hexa.json, effect: hexa_effect.json }, shares = 저장된 비중, prices = normalizePrices 결과
 * cores: 효과를 아는 코어(원래 순서), ranked: 그중 비중이 있어 순위를 매긴 코어, unknown: 효과 미확인 코어,
 * maxed: 만렙이라 뺀 수, total: 순위에 쓴 비중 합계, over: 합계가 100% 초과
 */
export function analyzeHexa(hexamatrix, rules, shares, prices) {
  const saved = normalizeShares(shares);
  const price = prices?.fragment?.value > 0 ? prices.fragment.value : null;
  const list = Array.isArray(hexamatrix) ? hexamatrix.filter((c) => c && typeof c === "object") : [];
  const cores = [], unknown = [];
  let maxed = 0;
  const count = (type) => list.filter((c) => c.hexa_core_type === type).length;
  // 재료표를 슬롯으로 고르므로 걸러 내기 전에 전체 목록에 withSlots 를 적용한다
  for (const c of withSlots(list)) {
    const level = coreLevel(c.hexa_core_level);
    if (level == null) continue;
    if (level >= MAX_LEVEL) { maxed++; continue; }
    const name = String(c.hexa_core_name ?? ""), type = String(c.hexa_core_type ?? "");
    const table = effectTable(rules?.effect, { name, type });
    const entry = table && own(saved, name) ? saved[name] : null;
    const slotUnknown = own(SLOT_COUNTS, type) && !own(rules?.cost?.cores_by_name, name) && count(type) < SLOT_COUNTS[type];
    const steps = (table ? stepTargets(level) : [level + 1]).map((to) => {
      const cost = slotUnknown ? null : hexaCost(rules?.cost, { name, type, slot: c.slot }, level, to);
      const gain = entry ? shareGain(table, entry.share, level, to) : null;
      const fragment = cost ? cost.fragment : null;
      const meso = price != null && fragment > 0 ? fragment * price : null;
      return {
        to, sol_erda: cost ? cost.sol_erda : null, fragment, gain,
        perFragment: gain != null && fragment > 0 ? gain / fragment : null,
        per100m: gain != null && meso != null ? (gain / meso) * 1e8 : null,
      };
    });
    const row = { name, type, level, steps, slotUnknown, share: entry?.share ?? null, stale: !!entry && entry.level !== level };
    (table ? cores : unknown).push(row);
  }
  const ranked = cores.filter((r) => r.share != null)
    .map((r) => ({ ...r, best: r.steps.reduce((a, b) => ((b.perFragment ?? -Infinity) > (a.perFragment ?? -Infinity) ? b : a)) }))
    .sort((a, b) => (rankValue(a) === rankValue(b) ? 0 : rankValue(b) > rankValue(a) ? 1 : -1));
  const total = ranked.reduce((sum, r) => sum + r.share, 0);
  return { cores, ranked, unknown, maxed, total, over: total > 100 + 1e-9, hasPrice: price != null };
}
