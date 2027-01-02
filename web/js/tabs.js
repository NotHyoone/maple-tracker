// 탭 묶음(WAI-ARIA Tabs 패턴): 선택·저장·복원과 키보드 이동
import * as store from "./store.js";

/** 큰 탭을 바꾼 뒤의 세로 위치. 넓은 화면은 맨 위, 좁은 화면은 제목이 숨는 위치까지만 올린다(이미 더 위면 그대로) */
export function tabScrollTop({ scrollY, titleHeight, wide }) {
  return wide ? 0 : Math.min(scrollY, Math.ceil(titleHeight));
}

// onChange(id, measured): 사용자가 클릭·키보드로 다른 탭을 골랐을 때만 부른다(처음 표시·저장된 탭 복원 때는 아니다).
// measure(): 화면을 바꾸기 전에 불러 그 값을 onChange 에 넘긴다
export function setupTabs(group, panes, key, label, onChange, measure) {
  const btns = [...group.querySelectorAll("[data-t]")];
  // 탭이 하나도 없으면 빈 tablist 를 만들지 않는다
  if (!btns.length) return;
  group.setAttribute("role", "tablist");
  group.setAttribute("aria-label", label);
  let current = null;
  const show = (id) => {
    if (!btns.some((b) => b.dataset.t === id)) return;
    current = id;
    btns.forEach((b) => {
      const selected = b.dataset.t === id;
      b.classList.toggle("on", selected);
      b.setAttribute("aria-selected", String(selected));
      b.setAttribute("tabindex", selected ? "0" : "-1");
    });
    panes.forEach((p) => p.classList.toggle("on", p.id === id));
    store.save(key, id);
  };
  const pick = (id) => {
    if (id === current) return;
    const measured = measure?.();
    show(id);
    onChange?.(id, measured);
  };
  btns.forEach((b, i) => {
    b.setAttribute("type", "button");
    b.setAttribute("role", "tab");
    b.setAttribute("id", `tab-${b.dataset.t}`);
    b.setAttribute("aria-controls", b.dataset.t);
    b.addEventListener("click", () => pick(b.dataset.t));
    b.addEventListener("keydown", (e) => {
      // 수정 키 조합은 브라우저 몫 (Alt+← 는 뒤로 가기)
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const next = { ArrowLeft: (i + btns.length - 1) % btns.length, ArrowRight: (i + 1) % btns.length,
        Home: 0, End: btns.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      pick(btns[next].dataset.t);
      btns[next].focus();
    });
  });
  panes.forEach((p) => {
    p.setAttribute("role", "tabpanel");
    p.setAttribute("aria-labelledby", `tab-${p.id}`);
  });
  const saved = store.load(key, null);
  show(btns.some((b) => b.dataset.t === saved) ? saved : btns[0].dataset.t);
}
