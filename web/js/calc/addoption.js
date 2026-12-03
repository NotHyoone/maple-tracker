// 장비 추가옵션 환산 — DOM에 의존하지 않는 순수 함수. 계수는 web/rules/add_option.json (커뮤니티 기준).
const STATS = ["str", "dex", "int", "luk"];

// 옵션 표시 순서와 이름. suffix가 있으면 값 뒤에 붙입니다.
const OPTIONS = [
  ["str", "STR"], ["dex", "DEX"], ["int", "INT"], ["luk", "LUK"],
  ["attack_power", "공격력"], ["magic_power", "마력"], ["all_stat", "올스탯", "%"],
  ["max_hp", "최대 HP"], ["max_mp", "최대 MP"], ["armor", "방어력"], ["speed", "이동속도"], ["jump", "점프력"],
  ["boss_damage", "보스 데미지", "%"], ["damage", "데미지", "%"], ["equipment_level_decrease", "착용 레벨 -"],
];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);

/**
 * 캐릭터의 환산 계수 선택. 직업 예외(제논, 데몬어벤져)를 먼저 보고, 없으면 주스탯으로 정한다.
 * 반환: { weights: {옵션키: 계수}, hpDivisor: 숫자|null }, 계수를 정할 수 없으면 null.
 */
export function addOptionCoefficients(rules, characterClass, mainStat) {
  const special = rules?.special?.[characterClass];
  if (isObj(special?.weights)) {
    return { weights: { ...special.weights }, hpDivisor: isNum(special.max_hp_divisor) && special.max_hp_divisor > 0 ? special.max_hp_divisor : null };
  }
  const g = rules?.general, main = String(mainStat ?? "").toLowerCase();
  if (!isObj(g) || !STATS.includes(main)) return null;
  return { weights: { [main]: g.main_stat, [main === "int" ? "magic_power" : "attack_power"]: g.attack, all_stat: g.all_stat }, hpDivisor: null };
}

const valid = (v) => isNum(v) && v !== 0;

/** 환산값(소수 첫째 자리 반올림). 계수나 추가옵션 정보가 없으면 null. */
export function addOptionScore(option, coef) {
  if (!isObj(option) || !coef?.weights) return null;
  let sum = 0;
  for (const [key, w] of Object.entries(coef.weights)) if (isNum(w) && valid(option[key])) sum += option[key] * w;
  if (coef.hpDivisor && valid(option.max_hp)) sum += option.max_hp / coef.hpDivisor;
  return Math.round(sum * 10) / 10;
}

/** 옵션 문구. 환산에 쓰는 옵션을 앞에 두고 나머지는 정해진 순서. 표시할 옵션이 없으면 "". */
export function addOptionText(option, coef) {
  if (!isObj(option)) return "";
  const used = (key) => (isNum(coef?.weights?.[key]) && coef.weights[key] !== 0) || (key === "max_hp" && !!coef?.hpDivisor);
  const shown = OPTIONS.filter(([key]) => valid(option[key]));
  const ordered = [...shown.filter(([key]) => used(key)), ...shown.filter(([key]) => !used(key))];
  return ordered.map(([key, label, suffix = ""]) => {
    const v = option[key].toLocaleString("ko-KR");
    return key === "equipment_level_decrease" ? `${label}${v}` : `${label} ${v}${suffix}`;
  }).join(" · ");
}
