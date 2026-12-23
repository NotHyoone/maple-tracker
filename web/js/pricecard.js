// 목표 탭 아래의 설정 프리셋 카드와 시세 카드: 시세 읽기, HTML, 이벤트 연결. 다시 그리기는 rerender 콜백으로 받습니다.
import { esc } from "./format.js";
import { foldCard, foldState } from "./fold.js";
import * as store from "./store.js";
import { listPresets, savePreset, applyPreset, deletePreset } from "./settingpresets.js";
import { PRICE_ITEMS, normalizePrices, priceFromInput, ageDays, isStale } from "./calc/prices.js";

const PRICE_KEY = "prices";
export const loadPrices = () => normalizePrices(store.load(PRICE_KEY, {}));

// ---------- 설정 프리셋 ----------

export function settingPresetCard() {
  const presets = listPresets();
  const rows = presets.map((p) => {
    const date = Date.parse(p.saved_at);
    const shownDate = Number.isNaN(date) ? "날짜 미상" : new Date(date).toLocaleString("ko-KR");
    return `<li><span>${esc(p.name)}<br><span class="sub">${esc(shownDate)} · 목표 ${esc(p.goals.length)}개</span></span>` +
      `<span class="row"><button type="button" class="btn small" data-setting-apply="${esc(p.name)}">불러오기</button>` +
      `<button type="button" class="btn small" data-setting-delete="${esc(p.name)}">삭제</button></span></li>`;
  }).join("");
  const body = '<form id="setting-preset-form"><label>프리셋 이름 <input name="presetName" required placeholder="예: 본캐 육성"></label>' +
    '<div class="row"><button class="btn primary" type="submit">현재 설정 저장</button></div></form>' +
    '<p class="sub" id="setting-preset-msg" role="status"></p>' +
    (presets.length ? `<ul class="list">${rows}</ul>` : '<p class="muted">저장된 프리셋이 없습니다.</p>');
  return foldCard({ id: "goal:setting-presets", title: "설정 프리셋", cls: "setting-presets", body });
}

export function bindPresets(root, rerender) {
  const presetAction = (action, message, failure = "저장하지 못했습니다 (브라우저 저장 차단)") => {
    try {
      if (!action()) { root.querySelector("#setting-preset-msg").textContent = failure; return; }
      rerender();
      root.querySelector("#setting-preset-msg").textContent = message;
    } catch (err) {
      root.querySelector("#setting-preset-msg").textContent = err.message;
    }
  };
  root.querySelector("#setting-preset-form").addEventListener("submit", (e) => {
    e.preventDefault();
    presetAction(() => savePreset(e.target.elements.presetName.value), "현재 설정을 저장했습니다.");
  });
  root.querySelectorAll("[data-setting-apply]").forEach((b) => b.addEventListener("click", () => {
    if (!confirm(`“${b.dataset.settingApply}” 프리셋을 불러올까요? 현재 목표와 시세를 덮어씁니다.`)) return;
    presetAction(() => applyPreset(b.dataset.settingApply), "프리셋을 불러왔습니다.",
      "설정을 모두 저장하지 못했습니다 (브라우저 저장 차단). 목표만 적용되었을 수 있습니다. 다시 불러와 주세요.");
  }));
  root.querySelectorAll("[data-setting-delete]").forEach((b) => b.addEventListener("click", () => {
    if (!confirm(`“${b.dataset.settingDelete}” 프리셋을 삭제할까요?`)) return;
    presetAction(() => deletePreset(b.dataset.settingDelete), "프리셋을 삭제했습니다.");
  }));
}

// ---------- 시세 카드 ----------

export function priceCard(prices) {
  const rows = Object.entries(PRICE_ITEMS).map(([key, it]) => {
    const p = prices[key];
    const shown = p ? p.value / it.unit : "";
    const age = p ? ageDays(p.updated) : null;
    const status = !p ? '<span class="sub">미입력</span>'
      : `<span class="sub${isStale(p.updated) ? " err" : ""}">${esc(p.updated)} 입력${age ? ` · ${age}일 전` : " · 오늘"}</span>`;
    return `<label>${esc(it.label)} <span class="sub">(${esc(it.unitLabel)}, ${esc(it.hint)})</span>
<input name="${key}" type="number" inputmode="decimal" min="0" step="any" value="${esc(shown)}" placeholder="비워두면 계산에서 제외">${status}</label>`;
  }).join("");
  const hasPrices = Object.keys(prices).length > 0;
  const stale = Object.values(prices).some((p) => isStale(p.updated));
  const open = foldState("goal:prices", !hasPrices || stale);
  return `<details class="card price-card" data-fold="goal:prices"${open ? " open" : ""}><summary><h2>시세</h2>` +
    `<span class="sub">${hasPrices ? "필요 메소 계산에 사용 중" : "입력하면 필요 메소를 계산합니다"}` +
    (stale ? ' <span class="err">· 시세 갱신 필요</span>' : "") + "</span></summary>" +
    `<form id="price-form">${rows}<div class="row"><button class="btn primary" type="submit">시세 저장</button>` +
    '<span class="sub" id="price-msg" role="status"></span></div></form>' +
    '<p class="muted">공식 시세 API가 없어 직접 입력합니다. 입력한 날짜가 함께 저장되고, 14일이 지나면 갱신하라고 알려드립니다.</p></details>';
}

export function bindPriceForm(root, rerender) {
  root.querySelector("#price-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = store.load(PRICE_KEY, {});
    const next = {};
    for (const key of Object.keys(PRICE_ITEMS)) {
      const input = e.target[key].value;
      const old = normalizePrices(raw)[key];
      // 값이 바뀌지 않았으면 입력 날짜도 유지
      if (old && input !== "" && Number(input) * PRICE_ITEMS[key].unit === old.value) { next[key] = old; continue; }
      const p = priceFromInput(key, input);
      if (p) next[key] = p;
    }
    if (!store.save(PRICE_KEY, next)) { root.querySelector("#price-msg").textContent = "저장하지 못했습니다 (브라우저 저장 차단)"; return; }
    rerender();
    root.querySelector("#price-msg").textContent = "저장했습니다.";
  });
}
