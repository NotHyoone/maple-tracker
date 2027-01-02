// 캐릭터 탭의 `요약`/`할 일`/`스펙` 화면 전환: 저장값 검증, 버튼·화면 HTML, 이벤트 연결.
// 화면은 모두 그려 두고 hidden 만 바꾸므로 입력·펼침·체크 상태가 유지된다. 요약 카드는 bindPower 가 다시 그리므로 버튼은 그 밖에 둔다.
// 넓은 화면(WIDE_QUERY)에서는 요약을 늘 왼쪽에 두고 `할 일`/`스펙`만 바꾼다(요약 버튼은 style.css 가 숨긴다).
import { load, save } from "./store.js";

export const VIEW_KEY = "char:view"; // 공통 (모든 캐릭터에 함께 적용)
export const VIEWS = ["summary", "todo", "spec"]; // 첫 번째가 기본값
export const WIDE_QUERY = "(min-width:1100px)"; // style.css 의 2단 배치와 같은 기준
const LABEL = { summary: "요약", todo: "할 일", spec: "스펙" };

const valid = (view) => (VIEWS.includes(view) ? view : VIEWS[0]);
// matchMedia 가 없으면 좁은 화면으로 본다
const wideMedia = () => (typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(WIDE_QUERY) : null);

/** 저장된 화면. VIEWS 의 값만 받고 그 밖(깨진 값·저장 불가 포함)은 summary */
export function loadCharView(storage) {
  return valid(load(VIEW_KEY, VIEWS[0], storage));
}

/** 고른 화면과 폭 → { current: 눌린 버튼, shown: 보이는 화면 목록 }. 넓은 화면의 summary 는 todo 로 보여 준다 */
export function shownViews(view, wide) {
  const chosen = valid(view);
  if (!wide) return { current: chosen, shown: [chosen] };
  const current = chosen === "summary" ? "todo" : chosen;
  return { current, shown: ["summary", current] };
}

/**
 * bodies = { summary, todo, spec } 화면별 카드 HTML 과 notice(어느 화면에서도 보이는 안내, 내용 영역 맨 위).
 * view·wide 를 주지 않으면 저장소와 화면 폭에서 읽는다.
 * col-side·col-main 은 넓은 화면에서 왼쪽·오른쪽 단이 된다.
 */
export function charViewHtml(bodies, view = loadCharView(), wide = !!wideMedia()?.matches) {
  const { current, shown } = shownViews(view, wide);
  const hidden = (v) => (shown.includes(v) ? "" : " hidden");
  const buttons = VIEWS.map((v) =>
    `<button type="button" data-char-view="${v}" class="${v === current ? "on" : ""}" aria-pressed="${v === current}">${LABEL[v]}</button>`).join("");
  const panel = (v) => `<div data-char-panel="${v}"${hidden(v)}>${bodies[v]}</div>`;
  return `<div class="view-seg" role="group" aria-label="캐릭터 화면">${buttons}</div>` +
    `<div class="col-side" data-char-panel="summary"${hidden("summary")}>${bodies.summary}</div>` +
    `<div class="col-main">${bodies.notice ?? ""}${panel("todo")}${panel("spec")}</div>`;
}

/**
 * 버튼을 누른 뒤 스크롤할 거리(px). paneTop: 버튼 줄의 원래 자리(캐릭터 화면 윗선), stickyTop: 버튼 줄이 붙는 높이.
 * 버튼 줄이 붙어 있을 만큼 내려가 있으면 새 내용의 시작점까지 올릴 음수, 아니면 0 (아래로는 옮기지 않는다)
 */
export function scrollUpDistance({ paneTop, stickyTop }) {
  return Math.min(0, paneTop - stickyTop);
}

function scrollToStart(button) {
  const seg = button.closest?.(".view-seg");
  const pane = seg?.closest(".pane");
  if (!pane || typeof window === "undefined") return;
  const style = window.getComputedStyle(seg);
  if (style.position !== "sticky") return; // 넓은 화면
  const distance = scrollUpDistance({ paneTop: pane.getBoundingClientRect().top, stickyTop: parseFloat(style.top) || 0 });
  if (distance) window.scrollBy(0, distance);
}

const bound = new WeakMap();

/**
 * 전환 버튼 클릭을 root 에, 폭 변화를 matchMedia 에 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다).
 * 모든 캐릭터의 버튼과 화면을 함께 바꾼다. 폭이 바뀔 때는 저장하지 않고, 고른 값은 저장이 막혀도 남도록 메모리에도 둔다
 */
export function bindCharView(root, storage) {
  if (!root) return;
  bound.get(root)?.();
  const media = wideMedia();
  let chosen = loadCharView(storage);
  const apply = () => {
    const { current, shown } = shownViews(chosen, !!media?.matches);
    root.querySelectorAll("[data-char-view]").forEach((b) => {
      const selected = b.dataset.charView === current;
      b.classList.toggle("on", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
    root.querySelectorAll("[data-char-panel]").forEach((panel) => { panel.hidden = !shown.includes(panel.dataset.charPanel); });
  };
  const onClick = (event) => {
    const button = event.target.closest?.("[data-char-view]");
    if (!button || !root.contains(button)) return;
    const view = button.dataset.charView;
    if (!VIEWS.includes(view)) return;
    chosen = view;
    apply();
    save(VIEW_KEY, view, storage);
    scrollToStart(button);
  };
  root.addEventListener("click", onClick);
  media?.addEventListener?.("change", apply);
  bound.set(root, () => {
    root.removeEventListener("click", onClick);
    media?.removeEventListener?.("change", apply);
  });
}
