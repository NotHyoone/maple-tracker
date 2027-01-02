// 캐릭터 카드의 전투력 보스/사냥 보기: 날짜 분류, 저장값 검증, 이벤트 연결.
// 분류와 검증은 DOM에 의존하지 않는 순수 함수라 node:test로 테스트합니다. HTML은 render.js가 만듭니다.
import { load, save, remove } from "./store.js";

export const VIEW_KEY = "power:view"; // 공통 (캐릭터와 무관한 보기 모드)
export const PRESETS_KEY = "power:presets"; // 캐릭터별은 `${PRESETS_KEY}:<캐릭터 이름>`
export const PRESET_KEYS = ["item", "ability", "hyper_stat"]; // 화면 순서: 장비 · 어빌리티 · 하이퍼스탯
export const PRESET_LABEL = { item: "장비", ability: "어빌리티", hyper_stat: "하이퍼스탯" };
export const MODES = ["boss", "hunt"];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
/** 프리셋 번호: 1~3 정수만 */
export const validNo = (v) => Number.isInteger(v) && v >= 1 && v <= 3;
const noOrNull = (v) => (validNo(v) ? v : null);
const emptySide = () => ({ item: null, ability: null, hyper_stat: null });

/** config 기본값({item, ability, hyper_stat}, 숫자만) → 항목마다 1~3 정수 또는 null. 없으면 모두 null */
export function normalizeDefault(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  return Object.fromEntries(PRESET_KEYS.map((k) => [k, noOrNull(o[k])]));
}

/** 기본 선택: 보스는 config 기본값, 사냥은 모두 확인 안 함(null) */
export function defaultSelection(configDefault) {
  return { boss: normalizeDefault(configDefault), hunt: emptySide() };
}

/**
 * 저장값·입력값 → { boss: {item, ability, hyper_stat}, hunt: {...} }. 값은 1~3 정수 또는 null(확인 안 함).
 * 저장값에 없거나(undefined) 올바르지 않은 항목은 그 항목만 기본값으로 돌리고, null은 "확인 안 함"으로 그대로 둔다.
 */
export function normalizeSelection(raw, configDefault) {
  const base = defaultSelection(configDefault);
  const source = raw && typeof raw === "object" ? raw : {};
  const out = { boss: {}, hunt: {} };
  for (const mode of MODES) {
    const side = source[mode] && typeof source[mode] === "object" ? source[mode] : {};
    for (const key of PRESET_KEYS) out[mode][key] = side[key] === null || validNo(side[key]) ? side[key] : base[mode][key];
  }
  return out;
}

/** 캐릭터 이름 → 저장 키. 이름이 없으면(빈 값·문자열 아님) null = 저장하지 않고 메모리 기본값으로만 동작 */
export const presetsKey = (name) => (typeof name === "string" && name.trim() !== "" ? `${PRESETS_KEY}:${name}` : null);
const nameOf = (c) => c?.basic?.character_name;

/** 저장된 보기 모드. "boss"·"hunt"만 받고 그 밖(깨진 값 포함)은 boss */
export function loadView(storage) {
  return load(VIEW_KEY, "boss", storage) === "hunt" ? "hunt" : "boss";
}

export function saveView(view, storage) {
  return save(VIEW_KEY, view === "hunt" ? "hunt" : "boss", storage);
}

/** 저장된 캐릭터별 프리셋 선택. 저장소를 못 쓰거나 JSON이 깨졌으면 그 항목은 기본값 */
export function loadSelection(c, storage) {
  const key = presetsKey(nameOf(c));
  return normalizeSelection(key ? load(key, null, storage) : null, c?.boss_presets);
}

export function saveSelection(c, selection, storage) {
  const key = presetsKey(nameOf(c));
  return key ? save(key, normalizeSelection(selection, c?.boss_presets), storage) : false;
}

/**
 * 저장값을 지워 기본값(config)으로 돌린다. 지우기가 안 되는 저장소면 기본값을 그대로 저장한다.
 * 돌려주는 값은 기본 선택
 */
export function resetSelection(c, storage) {
  const key = presetsKey(nameOf(c));
  const selection = defaultSelection(c?.boss_presets);
  if (key) {
    remove(key, storage);
    if (load(key, undefined, storage) !== undefined) save(key, selection, storage);
  }
  return selection;
}

const sameSide = (a, b) => PRESET_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));

const usablePresets = (p) => (p && typeof p === "object" && !Array.isArray(p) && Object.keys(p).length ? p : null);

/**
 * 날짜 분류. history = [{date, combat_power, presets?, boss_combat_power?, boss_power_estimate?}], selection = normalizeSelection 결과,
 * configDefault = config 보스 기본값({item, ability, hyper_stat}), mode = "boss" | "hunt"(그 밖은 boss). 반환: { days: [{date, value, estimated}] }
 * - 보스 선택이 config 기본값과 같으면 presets 유무와 관계없이 boss_combat_power가 숫자인 날은 보스 날(측정)이고 값은 boss_combat_power이다
 *   (수집기가 config 기준으로 잰 값이라 presets 비교보다 우선. 같은 날 보스에서 사냥으로 바꾼 날이나 config 목록의 다른 번호를 쓴 날도 보스 날).
 * - presets가 있는 날(빈 객체는 없는 것으로 봄): boss는 boss 항목 중 null이 아닌 것이 모두 같을 때(모두 null이면 보스 날 없음), hunt는 지정한 항목이
 *   모두 같을 때. 지정이 없는 hunt(기본 사냥)는 보스 선택 항목이 모두 presets에 있고 하나라도 다를 때만 성립하며, 값이 같은 날의 boss_combat_power면
 *   (보스 측정 전투력이므로) 뺀다. 보스 항목이 모두 null이면 기본 사냥 날은 없다. 날에 없는 항목을 확인해야 하면 그 기준으로는 알 수 없음(일치도 불일치도 아님).
 * - presets가 없는 예전 날: boss는 boss_combat_power가 숫자일 때 그 값(측정), hunt는 boss_combat_power가 null일 때 combat_power.
 * - boss 모드에서 보스 날이 아닌 날에 boss_power_estimate가 숫자이고 boss 선택이 configDefault와 같으면 그 값을 계산값(estimated)으로 쓴다.
 */
export function powerDays(history, selection, configDefault, mode) {
  const sel = normalizeSelection(selection, configDefault);
  const bossWanted = PRESET_KEYS.filter((k) => sel.boss[k] !== null);
  const huntWanted = PRESET_KEYS.filter((k) => sel.hunt[k] !== null);
  const bossIsDefault = sameSide(sel.boss, normalizeDefault(configDefault));
  const wantHunt = mode === "hunt";
  const known = (presets, keys) => keys.every((k) => validNo(presets[k]));
  const allEqual = (presets, side, keys) => known(presets, keys) && keys.every((k) => presets[k] === side[k]);
  const days = [];
  for (const h of Array.isArray(history) ? history : []) {
    if (!h || typeof h !== "object") continue;
    const presets = usablePresets(h.presets);
    const power = isNum(h.combat_power) && h.combat_power > 0 ? h.combat_power : null;
    const measured = isNum(h.boss_combat_power) ? h.boss_combat_power : null;
    let isBoss = false, bossValue = null;
    if (bossIsDefault && measured !== null) {
      isBoss = true;
      bossValue = measured;
    } else if (presets) {
      if (bossWanted.length && allEqual(presets, sel.boss, bossWanted)) { isBoss = true; bossValue = power; }
    } else if (measured !== null) {
      isBoss = true;
      bossValue = measured;
    }
    if (!wantHunt) {
      if (isBoss) {
        if (bossValue !== null) days.push({ date: h.date, value: bossValue, estimated: false });
      } else if (bossIsDefault && isNum(h.boss_power_estimate)) {
        days.push({ date: h.date, value: h.boss_power_estimate, estimated: true });
      }
      continue;
    }
    let value = null;
    if (presets) {
      if (huntWanted.length) {
        if (allEqual(presets, sel.hunt, huntWanted)) value = power;
      } else if (bossWanted.length && known(presets, bossWanted) && !allEqual(presets, sel.boss, bossWanted)) {
        if (!(bossIsDefault && measured !== null && power === measured)) value = power;
      }
    } else if (h.boss_combat_power === null) {
      value = power;
    }
    if (value !== null) days.push({ date: h.date, value, estimated: false });
  }
  return { days };
}

/** 지금 적용 중인 프리셋 번호 {item, ability, hyper_stat}(모르면 null). 최신 기록의 presets, 없으면 latest의 번호 */
export function appliedPresets(c) {
  const last = Array.isArray(c?.history) ? c.history.at(-1) : null;
  const fromHistory = last?.presets && typeof last.presets === "object" ? last.presets : {};
  const latest = { item: c?.item_preset_no, ability: c?.ability?.preset_no, hyper_stat: c?.hyper_stat?.preset_no };
  return Object.fromEntries(PRESET_KEYS.map((k) => [k, noOrNull(Number(fromHistory[k])) ?? noOrNull(Number(latest[k]))]));
}

const bound = new WeakMap();

/**
 * 카드의 전환·select·기본값 버튼 이벤트를 root에 위임으로 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다).
 * charsByGroup: Map(data-power-card 값 → 캐릭터), draw(c, {view, selection, open}) → 카드 안쪽 HTML (render.js의 heroInnerHtml).
 * 보기 모드는 공통이라 바꾸면 모든 카드를, 프리셋 선택은 그 캐릭터 카드만 다시 그리며 접기 영역이 열려 있었다면 열린 채로 둔다.
 * 저장소를 쓸 수 없어도 메모리 상태로 동작한다.
 */
export function bindPower(root, charsByGroup, draw, storage) {
  if (!root) return;
  bound.get(root)?.forEach(([type, fn]) => root.removeEventListener(type, fn));
  let view = loadView(storage);
  const selections = new Map();
  const selectionOf = (group) => {
    if (!selections.has(group)) selections.set(group, loadSelection(charsByGroup.get(group), storage));
    return selections.get(group);
  };
  const redraw = (card) => {
    const group = card.dataset.powerCard;
    const c = charsByGroup.get(group);
    if (!c) return;
    const open = card.querySelector?.("[data-power-presets]")?.open;
    card.innerHTML = draw(c, { view, selection: selectionOf(group), open });
  };
  // 다시 그려도 같은 자리라 화면은 옮기지 않는다
  const refocus = (card, selector) => card.querySelector?.(selector)?.focus?.({ preventScroll: true });

  const onClick = (event) => {
    const viewButton = event.target.closest?.("[data-power-view]");
    if (viewButton && root.contains(viewButton)) {
      const next = viewButton.dataset.powerView;
      if (!MODES.includes(next) || next === view) return;
      view = next;
      saveView(view, storage);
      const own = viewButton.closest?.("[data-power-card]"); // 다시 그리면 버튼이 떨어져 나가 카드를 찾을 수 없다
      const cards = [...(root.querySelectorAll?.("[data-power-card]") ?? [])];
      cards.forEach(redraw);
      if (own) refocus(own, `[data-power-view="${view}"]`);
      return;
    }
    const reset = event.target.closest?.("[data-power-reset]");
    const card = reset?.closest("[data-power-card]");
    if (!card || !root.contains(card)) return;
    const group = card.dataset.powerCard;
    const c = charsByGroup.get(group);
    if (!c) return;
    selections.set(group, resetSelection(c, storage));
    redraw(card);
    refocus(card, "[data-power-reset]");
  };

  const onChange = (event) => {
    const select = event.target.closest?.("[data-power-key]");
    const card = select?.closest("[data-power-card]");
    if (!card || !root.contains(card)) return;
    const { powerMode: mode, powerKey: key } = select.dataset;
    const group = card.dataset.powerCard;
    const c = charsByGroup.get(group);
    if (!c || !MODES.includes(mode) || !PRESET_KEYS.includes(key)) return;
    const value = select.value === "" ? null : Number(select.value);
    if (value !== null && !validNo(value)) { redraw(card); return; } // 올바르지 않은 값은 무시하고 현재 선택대로 다시 그린다
    const next = normalizeSelection(selectionOf(group), c.boss_presets);
    next[mode][key] = value;
    selections.set(group, next);
    saveSelection(c, next, storage);
    redraw(card);
    refocus(card, `[data-power-mode="${mode}"][data-power-key="${key}"]`);
  };

  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  bound.set(root, [["click", onClick], ["change", onChange]]);
}
