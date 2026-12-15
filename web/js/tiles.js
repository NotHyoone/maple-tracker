// "작은 제목 + 큰 숫자" 타일(.kv). 문장으로 늘어놓던 수치를 한눈에 보이게 하는 공통 조각이다.
// tiles(items)는 HTML 문자열, fillTiles(el, items)는 같은 구조를 DOM 으로 채운다(지연 채우기용).
// items = [{ label, value, note?, tone? }]. tone 은 "hi"(강조·합계) 또는 "warn"(손해·주의), 그 밖의 값은 무시한다.
// 모든 텍스트는 이스케이프(HTML) 또는 textContent(DOM)로만 들어간다. 순수 함수라 DOM 없이 테스트한다.
import { esc } from "./format.js";

const TONES = new Set(["hi", "warn"]);
const isText = (v) => (typeof v === "string" && v !== "") || (typeof v === "number" && Number.isFinite(v));

/** items → 그릴 수 있는 항목만 정리한 배열. null·객체가 아닌 값·제목 또는 값이 없는 항목은 건너뛴다 */
function clean(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    if (it === null || typeof it !== "object" || !isText(it.label) || !isText(it.value)) continue;
    out.push({
      label: String(it.label), value: String(it.value),
      note: isText(it.note) ? String(it.note) : "",
      tone: TONES.has(it.tone) ? it.tone : "",
    });
  }
  return out;
}

/** 타일 묶음 HTML(`<div class="kv">…</div>`). 그릴 항목이 없으면 "" */
export function tiles(items) {
  const list = clean(items);
  if (!list.length) return "";
  return '<div class="kv">' + list.map((t) =>
    `<div${t.tone ? ` class="${t.tone}"` : ""}><span>${esc(t.label)}</span><b>${esc(t.value)}</b>${t.note ? `<i>${esc(t.note)}</i>` : ""}</div>`).join("") + "</div>";
}

/**
 * el 의 내용을 타일로 채운다(.kv 클래스도 붙인다). 이전 내용은 먼저 비우고, 그릴 항목이 없으면 비운 채로 둔다.
 * innerHTML 을 쓰지 않고 createElement·textContent 로만 만든다. 문서를 못 찾으면(el.ownerDocument·document 모두 없음) 비우기만 한다.
 */
export function fillTiles(el, items) {
  if (!el) return;
  el.textContent = "";
  const list = clean(items);
  const doc = el.ownerDocument ?? globalThis.document;
  if (!list.length || !doc?.createElement) return;
  el.classList?.add("kv");
  const make = (tag, text, cls = "") => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== null) node.textContent = text;
    return node;
  };
  for (const t of list) {
    const box = make("div", null, t.tone);
    box.appendChild(make("span", t.label));
    box.appendChild(make("b", t.value));
    if (t.note) box.appendChild(make("i", t.note));
    el.appendChild(box);
  }
}
