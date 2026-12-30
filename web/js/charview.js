// 캐릭터 탭의 `할 일`/`스펙` 화면 전환: 저장값 검증, 버튼·화면 HTML, 이벤트 연결.
// 두 화면은 모두 그려 두고 hidden 만 바꾸므로 입력·펼침·체크 상태가 유지된다. 요약 카드는 bindPower 가 다시 그리므로 버튼은 그 밖에 둔다.
import { load, save } from "./store.js";

export const VIEW_KEY = "char:view"; // 공통 (모든 캐릭터에 함께 적용)
export const VIEWS = ["todo", "spec"]; // 첫 번째가 기본값
const LABEL = { todo: "할 일", spec: "스펙" };

const valid = (view) => (VIEWS.includes(view) ? view : VIEWS[0]);

/** 저장된 화면. "todo"·"spec"만 받고 그 밖(깨진 값·저장 불가 포함)은 todo */
export function loadCharView(storage) {
  return valid(load(VIEW_KEY, VIEWS[0], storage));
}

/** bodies = { todo, spec } 화면별 카드 HTML. view 를 주지 않으면 저장소에서 읽는다 */
export function charViewHtml(bodies, view = loadCharView()) {
  const current = valid(view);
  const buttons = VIEWS.map((v) =>
    `<button type="button" data-char-view="${v}" class="${v === current ? "on" : ""}" aria-pressed="${v === current}">${LABEL[v]}</button>`).join("");
  return `<div class="view-seg" role="group" aria-label="캐릭터 화면">${buttons}</div>` +
    VIEWS.map((v) => `<div data-char-panel="${v}"${v === current ? "" : " hidden"}>${bodies[v]}</div>`).join("");
}

// 버튼이 바닥에 붙어 있을 때(휴대폰) 누르면 고른 화면이 아직 아래에 있으므로, 버튼 줄과 함께 보이는 자리로 옮긴다
/** 옮길 거리(px). 고른 화면이 이미 화면 위쪽 3/4 안에서 시작하면 0 */
export function revealDistance({ panelTop, viewport, header, buttons }) {
  return panelTop < viewport * 0.75 ? 0 : panelTop - header - buttons - 24;
}

function revealPanel(button, view) {
  const seg = button.closest?.(".view-seg");
  const panel = button.closest?.(".pane")?.querySelector(`[data-char-panel="${view}"]`);
  if (!seg || !panel || typeof window === "undefined") return;
  const distance = revealDistance({ panelTop: panel.getBoundingClientRect().top, viewport: window.innerHeight,
    header: document.querySelector("header")?.offsetHeight ?? 0, buttons: seg.offsetHeight });
  if (distance) window.scrollBy(0, distance);
}

const bound = new WeakMap();

/** 전환 버튼 클릭을 root 에 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다). 모든 캐릭터의 버튼과 화면을 함께 바꾼다 */
export function bindCharView(root, storage) {
  if (!root) return;
  const old = bound.get(root);
  if (old) root.removeEventListener("click", old);
  const onClick = (event) => {
    const button = event.target.closest?.("[data-char-view]");
    if (!button || !root.contains(button)) return;
    const view = button.dataset.charView;
    if (!VIEWS.includes(view)) return;
    root.querySelectorAll("[data-char-view]").forEach((b) => {
      const selected = b.dataset.charView === view;
      b.classList.toggle("on", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
    root.querySelectorAll("[data-char-panel]").forEach((panel) => { panel.hidden = panel.dataset.charPanel !== view; });
    save(VIEW_KEY, view, storage);
    revealPanel(button, view);
  };
  root.addEventListener("click", onClick);
  bound.set(root, onClick);
}
