// 이벤트 탭의 분류 필터: 버튼 줄 HTML(순수 함수)과 클릭 연결.
// 카드는 다시 그리지 않고 hidden 만 바꿔 펼침 상태가 유지된다. 고른 분류는 저장하지 않는다(새로고침하면 항상 전체).
import { esc } from "./format.js";

/** 이벤트의 분류 이름. 배열이 아니면 빈 목록, 문자열이 아닌 값·빈 문자열·중복은 뺀다 */
export function eventCategories(ev) {
  const names = ev?.category_names;
  return Array.isArray(names) ? [...new Set(names.filter((n) => typeof n === "string" && n))] : [];
}

// 빈 문자열은 "전체" (분류 이름은 빈 문자열일 수 없다)
const buttonHtml = (name, label, count, selected) =>
  `<button type="button" data-ev-filter="${esc(name)}" class="${selected ? "on" : ""}" aria-pressed="${selected}">${esc(label)} ${count}</button>`;

/** 필터 버튼 줄: `전체 N` 다음에 분류별 개수가 많은 순(같으면 먼저 나온 순). 분류가 하나도 없으면 빈 문자열 */
export function eventFilterHtml(events) {
  const list = Array.isArray(events) ? events : [];
  const counts = new Map();
  for (const ev of list) for (const name of eventCategories(ev)) counts.set(name, (counts.get(name) ?? 0) + 1);
  if (!counts.size) return "";
  const buttons = buttonHtml("", "전체", list.length, true) +
    [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => buttonHtml(name, name, count, false)).join("");
  return `<div class="ev-filter span-all"><div class="charsel" role="group" aria-label="이벤트 분류">${buttons}</div>` +
    '<p class="sr" aria-live="polite" data-ev-filter-status></p></div>';
}

// 카드의 data-ev-cats(JSON 배열). 깨졌으면 분류 없음으로 본다
function cardCategories(card) {
  try {
    const names = JSON.parse(card.dataset.evCats);
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

const bound = new WeakMap();

/** 필터 버튼 클릭을 root 에 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다). 고른 버튼을 다시 누르면 전체 */
export function bindEventFilter(root) {
  if (!root) return;
  const old = bound.get(root);
  if (old) root.removeEventListener("click", old);
  const onClick = (event) => {
    const button = event.target.closest?.("[data-ev-filter]");
    if (!button || !root.contains(button)) return;
    const picked = button.getAttribute("aria-pressed") === "true" ? "" : button.dataset.evFilter;
    root.querySelectorAll("[data-ev-filter]").forEach((b) => {
      const selected = b.dataset.evFilter === picked;
      b.classList.toggle("on", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
    let shown = 0;
    root.querySelectorAll("[data-ev-cats]").forEach((card) => {
      card.hidden = picked !== "" && !cardCategories(card).includes(picked);
      if (!card.hidden) shown += 1;
    });
    const status = root.querySelector("[data-ev-filter-status]");
    if (status) status.textContent = `${picked || "전체"} ${shown}개 표시`;
  };
  root.addEventListener("click", onClick);
  bound.set(root, onClick);
}
