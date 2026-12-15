// 이벤트 보상 가치 환산 (순수 함수, DOM 비의존). 효과가 확인된 보상만 메소로 환산한다.
//  - 카르마 블랙 큐브 = 윗잠 메소 재설정 1회, 카르마 화이트 에디셔널 큐브 = 에디 메소 재설정 1회 (대표 장비 1개의 1회 비용·확률로 환산)
//  - 솔 에르다 조각·조각 교환권·솔 에르다/조각 선택권(조각으로 고른다고 가정) = 개수 × 입력한 조각 시세
// 그 밖의 보상(경험치·심볼·스타포스 강화권 등)은 환산 근거가 없어 다루지 않는다. 입력이 깨져 있으면 그 항목만 건너뛴다.
import { fmtNum, fmtInt } from "../format.js";
import { fragmentsToMeso } from "./prices.js";

const CUBE_KIND = { karma_black_cube: "main", karma_white_additional_cube: "additional" };
const FRAGMENT_KEYS = ["sol_erda_fragment", "sol_erda_fragment_voucher", "sol_erda_choice"];
const KIND_LABEL = { main: "윗잠", additional: "에디" };
// 화면에 쓰는 짧은 이름 (보상 사전의 긴 이름 대신)
const SHORT_NAME = {
  karma_black_cube: "블랙 큐브", karma_white_additional_cube: "화이트 에디 큐브",
  sol_erda_fragment: "조각", sol_erda_fragment_voucher: "조각 교환권", sol_erda_choice: "조각 선택권",
};

export const NOTE = "보상 가치는 메소 재설정 비용·입력한 조각 시세로 환산한 근사값입니다(카르마 큐브 1개 = 메소 재설정 1회, " +
  "조각 교환권·선택권 1장 = 조각 1개로 가정).";

const has = (obj, key) => typeof key === "string" && Object.hasOwn(obj, key); // "constructor" 같은 상속 키는 제외
const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const isObj = (v) => v !== null && typeof v === "object";

/** 가치를 환산하는 보상 key 인가 */
export const isValuedKey = (key) => has(CUBE_KIND, key) || FRAGMENT_KEYS.includes(key);

const valued = (rewards) => (Array.isArray(rewards) ? rewards.filter((r) => isObj(r) && isValuedKey(r.key)) : []);

/** 환산 대상 보상이 하나라도 있나 */
export const hasValuedReward = (rewards) => valued(rewards).length > 0;

/** 큐브 보상이 있나 (있어야 잠재 계산이 필요하다) */
export const needsPotential = (rewards) => valued(rewards).some((r) => has(CUBE_KIND, r.key));

/**
 * 잠재 순위표 → 종류별 대표 행 { main, additional } (없으면 null).
 * 대표 = 그 종류에서 1억당 증가율이 가장 큰 행. 평균 손해(loss)·증가율 0 이하·비용 또는 확률이 올바르지 않은 행은 뺀다. 같으면 앞선 행.
 */
export function bestPotentialRows(rows) {
  const best = { main: null, additional: null };
  const score = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isObj(r) || !has(KIND_LABEL, r.potKind) || r.loss || !positive(r.gainPct) || !positive(r.meso) || !positive(r.chance) || r.chance > 1) continue;
    const eff = r.gainPct / (r.meso / 1e8);
    if (!Number.isFinite(eff) || (best[r.potKind] && eff <= score[r.potKind])) continue;
    best[r.potKind] = r;
    score[r.potKind] = eff;
  }
  return best;
}

/** n 번 안에 한 번이라도 좋아질 확률 = 1 − (1 − chance)^n. 입력이 올바르지 않으면 null */
export function chanceWithin(chance, n) {
  if (!positive(chance) || chance > 1 || !Number.isInteger(n) || n < 1) return null;
  if (chance === 1) return 1;
  return -Math.expm1(n * Math.log1p(-chance));
}

/** 확률 표기. 1회 확률이 1이 아닌 한 100%로 쓰지 않는다(부동소수점으로 1이 되어도 "99% 이상") */
function fmtChance(p, certain) {
  if (certain) return "100%";
  if (p < 0.005) return "1% 미만";
  return p >= 0.995 ? "99% 이상" : `약 ${Math.round(p * 100)}%`;
}

/** 수량: 확정(count)이면 { n }, 단계별(counts 가 2개 이상)이면 { steps }, 아니면 {} */
function quantity(r) {
  if (Number.isInteger(r.count) && r.count > 0) return { n: r.count };
  const steps = Array.isArray(r.counts) ? r.counts.filter((c) => Number.isInteger(c) && c > 0) : [];
  return steps.length > 1 ? { steps } : {};
}

const stepsText = (steps) => `단계별 ${steps.map((v) => fmtInt(v)).join("·")}개`;

// 항목: text(한 줄 문구, valueLine 용)와 label/value/note(타일, valueTiles 용)를 함께 만든다.
// 수량 확정 "이름 n개 메소", 단계별·수량 없음 "이름 1개당 메소 (단계별 a·b개)", 환산 불가 "이름 n개 (사유)"
function cubeValue(r, best) {
  const kind = CUBE_KIND[r.key], name = SHORT_NAME[r.key], q = quantity(r), row = best?.[kind];
  const count = q.n ? ` ${fmtInt(q.n)}개` : "";
  if (!row) {
    return { key: r.key, text: `${name}${count} (1회 비용 미확인)`, meso: null,
      label: `${name}${count}`, value: "미확인", note: "1회 비용을 구할 수 없음" };
  }
  const who = `${row.slot ?? "대표 장비"} ${KIND_LABEL[kind]}`;
  const slot = `${who} 1회 ${fmtNum(row.meso)}`;
  const total = q.n ? q.n * row.meso : NaN;
  if (Number.isFinite(total)) {
    const p = chanceWithin(row.chance, q.n);
    const chance = p == null ? "" : `${fmtInt(q.n)}회 안에 좋아질 확률 ${fmtChance(p, row.chance === 1)}`;
    return { key: r.key, meso: total, text: `${name} ${fmtInt(q.n)}개 ${fmtNum(total)} (${slot}${chance ? `, ${chance}` : ""})`,
      label: `${name} ${fmtInt(q.n)}개`, value: fmtNum(total), note: chance ? `${slot} · ${chance}` : slot };
  }
  const note = q.steps ? `${who}, ${stepsText(q.steps)}` : `${who} 기준`;
  return { key: r.key, meso: null, text: `${name} 1개당 ${fmtNum(row.meso)} (${note})`,
    label: name, value: `1개당 ${fmtNum(row.meso)}`, note };
}

function fragmentValue(r, price) {
  const name = SHORT_NAME[r.key], q = quantity(r);
  if (!price) {
    return { key: r.key, meso: null, text: `${name}${q.n ? ` ${fmtInt(q.n)}개` : ""} (조각 시세를 넣으면 환산)`,
      label: `${name}${q.n ? ` ${fmtInt(q.n)}개` : ""}`, value: "시세 입력 필요", note: "목표 탭에서 조각 시세를 넣으면 환산" };
  }
  if (q.n) {
    const total = fragmentsToMeso(q.n, { fragment: { value: price } });
    if (Number.isFinite(total)) {
      return { key: r.key, meso: total, text: `${name} ${fmtInt(q.n)}개 ${fmtNum(total)}`,
        label: `${name} ${fmtInt(q.n)}개`, value: fmtNum(total), note: `조각 1개 ${fmtNum(price)} 기준` };
    }
  }
  const steps = q.steps ? ` (${stepsText(q.steps)})` : "";
  return { key: r.key, meso: null, text: `${name} 1개당 ${fmtNum(price)}${steps}`,
    label: name, value: `1개당 ${fmtNum(price)}`, note: q.steps ? stepsText(q.steps) : "" };
}

/**
 * 이벤트 보상 → [{ key, text, meso, label, value, note }] (보상 순서대로, 환산 대상만).
 * text 는 한 줄 문구(valueLine), label·value·note 는 타일(valueTiles)용이다. meso 는 수량이 확정된 항목의 메소 상당액이고, 단계별·수량 없음·환산 불가는 null (합계에 넣지 않는다).
 * rewards = 이벤트의 rewards 배열, potentialRows = analyzeUpgrades 의 potential 순위표(없으면 큐브는 "구할 수 없음"), prices = loadPrices() 결과.
 * 같은 key 가 여러 번 나오면 첫 항목만 쓴다.
 */
export function rewardValues(rewards, options = null) {
  const { potentialRows = null, prices = null } = options ?? {};
  const best = bestPotentialRows(potentialRows);
  const price = positive(prices?.fragment?.value) ? prices.fragment.value : null;
  const seen = new Set(), out = [];
  for (const r of valued(rewards)) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push(has(CUBE_KIND, r.key) ? cubeValue(r, best) : fragmentValue(r, price));
  }
  return out;
}

/**
 * rewardValues 결과 → 한 줄 문구. 메소가 확정된 항목이 둘 이상이면 "보상 가치(메소 환산) 약 X — 항목 · 항목", 아니면 "보상 가치(메소 환산) — 항목 · 항목".
 * 단계별·수량 없음·환산 불가 항목은 합계에서 빠진다. 항목이 없으면 ""
 */
export function valueLine(values) {
  const list = (Array.isArray(values) ? values : []).filter((v) => isObj(v) && typeof v.text === "string" && v.text);
  if (!list.length) return "";
  const known = list.filter((v) => typeof v.meso === "number" && Number.isFinite(v.meso) && v.meso >= 0);
  const head = known.length >= 2 ? `보상 가치(메소 환산) 약 ${fmtNum(known.reduce((sum, v) => sum + v.meso, 0))}` : "보상 가치(메소 환산)";
  return `${head} — ${list.map((v) => v.text).join(" · ")}`;
}

/**
 * rewardValues 결과 → 타일 항목 [{ label, value, note?, tone? }] (tiles/fillTiles 입력). 환산 항목이 없으면 [].
 * 항목이 있으면 맨 앞에 항상 합계 타일(tone "hi", "보상 가치(메소 환산)")을 두고 이어서 항목별 타일을 보상 순서대로 둔다.
 * 합계 값: 메소가 확정된 항목이 하나 이상이면 "약 X"(하나뿐이면 그 값, 합계에서 빠진 항목이 있으면 보조 줄 "합계에서 n개 제외(미확인·단계별 등)"), 없으면 "—"와 보조 줄 "수량이 확정된 항목 없음".
 * 단계별·수량 없음·환산 불가 항목은 합계에서 빠진다(타일은 그대로 나온다).
 */
export function valueTiles(values) {
  const list = (Array.isArray(values) ? values : []).filter((v) => isObj(v) && typeof v.label === "string" && v.label && typeof v.value === "string" && v.value);
  if (!list.length) return [];
  const known = list.filter((v) => typeof v.meso === "number" && Number.isFinite(v.meso) && v.meso >= 0);
  const left = list.length - known.length; // 합계에서 빠진 항목(비용 미확인·단계별·수량 없음·시세 없음)
  const head = known.length
    ? { label: "보상 가치(메소 환산)", value: `약 ${fmtNum(known.reduce((sum, v) => sum + v.meso, 0))}`, tone: "hi",
      note: left ? `합계에서 ${left}개 제외(미확인·단계별 등)` : "" }
    : { label: "보상 가치(메소 환산)", value: "—", note: "수량이 확정된 항목 없음", tone: "hi" };
  return [head, ...list.map((v) => ({ label: v.label, value: v.value, note: typeof v.note === "string" ? v.note : "" }))];
}
