import { esc } from "./format.js";
import { load, save } from "./store.js";

const selector = "details[data-fold]";
const boundRoots = new WeakSet();

export function foldState(id, defaultOpen, storage) {
  const saved = load(`fold:${id}`, defaultOpen, storage);
  return typeof saved === "boolean" ? saved : defaultOpen;
}

export function fold({ id, title, meta = "", open = false, body, cls = "" }) {
  return `<details class="fold${cls ? ` ${cls}` : ""}" data-fold="${esc(id)}"${foldState(id, open) ? " open" : ""}>` +
    `<summary><span class="fold-t">${title}</span>${meta ? ` <span class="fold-m">${meta}</span>` : ""}</summary>` +
    `<div class="fold-b">${body}</div></details>`;
}

export function foldCard({ id, title, meta = "", open = false, body, cls = "", presetGroup }) {
  const group = presetGroup == null ? "" : ` data-preset-group="${esc(presetGroup)}"`;
  return `<details class="card fold${cls ? ` ${cls}` : ""}" data-fold="${esc(id)}"${foldState(id, open) ? " open" : ""}${group}>` +
    `<summary><h2>${title}</h2>${meta ? ` <span class="fold-m">${meta}</span>` : ""}</summary>` +
    `<div class="fold-b">${body}</div></details>`;
}

export function bindFolds(root = document) {
  if (boundRoots.has(root)) return;
  boundRoots.add(root);

  // HTML에 open이 있어도 toggle이 발생하므로 렌더링 직후 상태를 먼저 기록한다.
  const rendered = new WeakMap();
  const remember = (el) => rendered.set(el, el.open);
  root.querySelectorAll(selector).forEach(remember);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.matches?.(selector)) remember(node);
        node.querySelectorAll?.(selector).forEach(remember);
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true });

  root.addEventListener("toggle", ({ target }) => {
    if (!target.matches?.(selector) || rendered.get(target) === target.open) return;
    rendered.set(target, target.open);
    save(`fold:${target.dataset.fold}`, target.open);
  }, true);
}
