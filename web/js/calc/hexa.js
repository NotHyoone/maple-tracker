// HEXA 코어 목표 계산. rules = web/rules/hexa.json
// 표는 이름별(cores_by_name) → cores_by_slot 의 names 에 이름이 있는 항목 → 종류 안 API 순서별(cores_by_slot, 0부터)
// → 종류별(cores) 순서로 찾습니다. API 순서는 안 연 코어만큼 당겨지므로 세 번째 스킬 코어는 이름으로 고릅니다.
// 순번 "2"는 names 목록에 없는 새 직업을 위한 보조 규칙입니다.
// 전체 API 목록에 withSlots를 적용한 뒤 목표 코어를 필터링해야 슬롯이 유지됩니다.

/** 원본을 변경하지 않고 같은 종류 안에서의 API 순번을 붙입니다. */
export function withSlots(cores) {
  const counts = new Map();
  return cores.map((c) => {
    const slot = counts.get(c.hexa_core_type) ?? 0;
    counts.set(c.hexa_core_type, slot + 1);
    return { ...c, slot };
  });
}

const squash = (s) => s.replace(/\s+/g, "");

// names 에 이름이 있는 항목(공백 무시). API 이름은 "A/B"처럼 묶여 올 수 있어 조각 하나만 맞아도 일치
function listedEntry(entries, name) {
  if (typeof name !== "string") return null;
  const parts = name.split("/").map(squash);
  return Object.values(entries ?? {}).find((e) => Array.isArray(e?.names) &&
    e.names.some((n) => typeof n === "string" && parts.includes(squash(n)))) ?? null;
}

/** 코어의 재료표 {table, source} 또는 null */
export function tableFor(rules, { name, type, slot }) {
  const max = rules?.max_level ?? 30;
  const byName = rules?.cores_by_name?.[name];
  if (Array.isArray(byName?.table) && byName.table.length >= max) return { table: byName.table, source: byName.source };
  const slots = rules?.cores_by_slot?.[type];
  const bySlot = listedEntry(slots, name) ?? (Number.isInteger(slot) ? slots?.[String(slot)] : null);
  if (Array.isArray(bySlot?.table) && bySlot.table.length >= max) return { table: bySlot.table, source: bySlot.source };
  const byType = rules?.cores?.[type];
  if (Array.isArray(byType) && byType.length >= max) return { table: byType, source: rules.cores_source?.[type] ?? rules.source ?? null };
  return null;
}

/** from → to 레벨까지 필요한 {sol_erda, fragment, source}. 표가 없으면 null */
export function hexaCost(rules, core, from, to) {
  const t = tableFor(rules, core);
  if (!t) return null;
  const max = rules.max_level ?? 30;
  from = Math.max(0, Number(from)); to = Math.min(max, Number(to));
  let sol_erda = 0, fragment = 0;
  for (let i = from; i < to; i++) {
    sol_erda += Number(t.table[i].sol_erda || 0);
    fragment += Number(t.table[i].fragment || 0);
  }
  return { sol_erda, fragment, source: t.source };
}

/** 여러 코어를 목표 레벨로: cores=[{hexa_core_type, hexa_core_level, hexa_core_name, slot?}] */
export function hexaGoal(rules, cores, target) {
  const rows = cores.map((c) => ({
    name: c.hexa_core_name, type: c.hexa_core_type, from: Number(c.hexa_core_level),
    cost: hexaCost(rules, { name: c.hexa_core_name, type: c.hexa_core_type, slot: c.slot }, c.hexa_core_level, target),
  })).filter((r) => r.from < Number(target));
  const known = rows.filter((r) => r.cost);
  const unknown = rows.filter((r) => !r.cost);
  const partial = known.reduce((s, r) => ({ sol_erda: s.sol_erda + r.cost.sol_erda, fragment: s.fragment + r.cost.fragment }),
    { sol_erda: 0, fragment: 0 });
  return {
    rows,
    total: unknown.length ? null : partial,  // 모든 코어의 표가 있을 때만
    partial: known.length ? partial : null,   // 표가 있는 코어만 합친 값
    unknownTypes: [...new Set(unknown.map((r) => r.type))],
    sources: [...new Set(known.map((r) => r.cost.source).filter(Boolean))],
  };
}
