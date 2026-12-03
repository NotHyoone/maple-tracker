// 프리셋 선택과 장비 비교 — DOM에 의존하지 않는 순수 함수.
export function availablePresets(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((preset, i) => {
    const filled = Array.isArray(preset) ? preset.length > 0 :
      preset && (preset.grade || preset.lines?.length);
    return filled ? [i + 1] : [];
  });
}

export function pickPreset(presets, no) {
  const n = Number(no);
  return Array.isArray(presets) && Number.isInteger(n) && n >= 1 ? presets[n - 1] ?? null : null;
}

const ITEM_FIELDS = ["item_name", "starforce", "potential_option_grade",
  "potential_option_1", "potential_option_2", "potential_option_3",
  "additional_potential_option_grade", "additional_potential_option_1",
  "additional_potential_option_2", "additional_potential_option_3"];

// 추가옵션은 키 순서와 무관하게 비교하고, 한쪽이라도 정보가 없으면(null·키 없음) 비교하지 않는다.
const addOptionKey = (option) => option && typeof option === "object" && !Array.isArray(option) ?
  JSON.stringify(Object.keys(option).sort().map((k) => [k, option[k]])) : null;

function addOptionChanged(left, right) {
  const a = addOptionKey(left.add_option), b = addOptionKey(right.add_option);
  return a != null && b != null && a !== b;
}

export function diffItems(base, other) {
  const bySlot = (items) => new Map((Array.isArray(items) ? items : [])
    .filter((it) => it?.item_equipment_slot)
    .map((it) => [it.item_equipment_slot, it]));
  const a = bySlot(base), b = bySlot(other);
  const changed = new Set();
  for (const slot of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(slot), right = b.get(slot);
    if (!left || !right || ITEM_FIELDS.some((key) =>
      String(left[key] ?? (key === "starforce" ? "0" : "")) !==
      String(right[key] ?? (key === "starforce" ? "0" : ""))) ||
      addOptionChanged(left, right)) changed.add(slot);
  }
  return changed;
}
