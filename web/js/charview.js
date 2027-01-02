// 캐릭터 탭의 `요약`/`할 일`/`스펙` 화면 전환: 저장값 검증, 버튼·화면 HTML, 이벤트 연결.
// 화면은 모두 그려 두고 hidden 만 바꾸므로 입력·펼침·체크 상태가 유지된다. 요약 카드는 bindPower 가 다시 그리므로 버튼은 그 밖에 둔다.
// 넓은 화면(WIDE_QUERY)에서는 요약을 늘 왼쪽에 두고 `할 일`/`스펙`만 바꾼다(요약 버튼은 style.css 가 숨긴다).
import { load, save } from "./store.js";

export const VIEW_KEY = "char:view2"; // 공통 (모든 캐릭터에 함께 적용)
// 예전 키. 열어 둔 예전 페이지가 계속 덮어쓸 수 있어 읽기만 한다(새 키에 값이 없을 때 이어받음)
export const OLD_VIEW_KEY = "char:view";
export const VIEWS = ["summary", "todo", "spec"]; // 첫 번째가 기본값
const WIDE_WIDTH = 1100; // style.css 의 2단 배치와 같은 기준
export const WIDE_QUERY = `(min-width:${WIDE_WIDTH}px)`;
const LABEL = { summary: "요약", todo: "할 일", spec: "스펙" };

const valid = (view) => (VIEWS.includes(view) ? view : VIEWS[0]);

/**
 * 넓은 화면인지와 그 변화: { matches(), watch(onChange) → 해제 함수 }.
 * matchMedia 가 없으면 innerWidth 와 resize 로 판단하고, innerWidth 도 없으면 좁은 화면으로 본다
 */
export function wideScreen() {
  const media = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(WIDE_QUERY) : null;
  const matches = () => (media ? !!media.matches : globalThis.innerWidth >= WIDE_WIDTH);
  const watch = (onChange) => {
    if (media?.addEventListener) {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    if (media) { // MediaQueryList 가 EventTarget 이 아닌 오래된 브라우저
      media.addListener?.(onChange);
      return () => media.removeListener?.(onChange);
    }
    let last = matches();
    const onResize = () => {
      if (matches() === last) return;
      last = !last;
      onChange();
    };
    globalThis.addEventListener?.("resize", onResize);
    return () => globalThis.removeEventListener?.("resize", onResize);
  };
  return { matches, watch };
}

/** 저장된 화면. 새 키의 VIEWS 값, 없거나 이상하면 예전 키의 todo·spec 만 이어받고, 그 밖(깨진 값·저장 불가 포함)은 summary */
export function loadCharView(storage) {
  const saved = load(VIEW_KEY, null, storage);
  if (VIEWS.includes(saved)) return saved;
  const old = load(OLD_VIEW_KEY, null, storage);
  return old === "todo" || old === "spec" ? old : VIEWS[0];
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
export function charViewHtml(bodies, view = loadCharView(), wide = wideScreen().matches()) {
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
 * 전환 버튼 클릭·초점 이동을 root 에, 폭 변화를 wideScreen 에 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다).
 * 모든 캐릭터의 버튼과 화면을 함께 바꾼다. 폭이 바뀔 때는 저장하지 않고, 고른 값은 저장이 막혀도 남도록 메모리에도 둔다.
 * 넓어져 초점이 있던 요약 버튼이 숨으면 같은 캐릭터의 눌린 버튼으로 초점을 옮긴다
 */
export function bindCharView(root, storage) {
  if (!root) return;
  bound.get(root)?.();
  const screen = wideScreen();
  let chosen = loadCharView(storage);
  const apply = () => {
    const { current, shown } = shownViews(chosen, screen.matches());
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
  // 초점을 가졌거나 화면에서 숨으며 잃은 요약 버튼. CSS 가 먼저 적용돼 폭 변화를 알 때는 activeElement 가 body 일 수 있다
  let held = null;
  const isSummary = (el) => el?.dataset?.charView === "summary" && root.contains(el);
  const onFocusIn = (event) => { held = isSummary(event.target) ? event.target : null; };
  // 다른 요소로 갔거나 버튼이 보이는 채로 초점이 빠졌으면(빈 곳 누름) 사용자가 옮긴 것이다
  const onFocusOut = (event) => { if (event.relatedTarget || event.target.getClientRects?.().length) held = null; };
  const onWidth = () => {
    apply();
    if (!screen.matches()) return;
    const doc = root.ownerDocument;
    const active = doc?.activeElement;
    const from = isSummary(active) ? active : !active || active === doc.body ? held : null;
    held = null;
    from?.closest(".view-seg")?.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  const listeners = [["click", onClick], ["focusin", onFocusIn], ["focusout", onFocusOut]];
  listeners.forEach(([type, fn]) => root.addEventListener(type, fn));
  const unwatch = screen.watch(onWidth);
  bound.set(root, () => {
    listeners.forEach(([type, fn]) => root.removeEventListener(type, fn));
    unwatch();
  });
}
