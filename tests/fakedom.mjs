// 테스트용 가짜 DOM. fillTiles 처럼 createElement·textContent·appendChild 만 쓰는 코드를 확인한다 (테스트 파일이 아니라 도우미).
import { esc } from "../web/js/format.js";

class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.className = "";
    this.children = [];
    this.classes = new Set();
    this._text = "";
    this.classList = { add: (c) => this.classes.add(c) };
    this.ownerDocument = null;
  }
  // textContent 를 쓰면 자식이 모두 지워진다 (실제 DOM 과 같음)
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  appendChild(node) { this.children.push(node); return node; }
}

/** 가짜 문서. createElement 로 만든 노드는 모두 ownerDocument 가 이 문서다 */
export function fakeDocument() {
  const doc = { createElement: (tag) => { const n = new FakeNode(tag); n.ownerDocument = doc; return n; } };
  return doc;
}

/** 채울 빈 요소 하나 */
export const fakeContainer = (doc = fakeDocument()) => doc.createElement("div");

/** 노드 → HTML 문자열 (텍스트는 이스케이프). 컨테이너 자신의 class 는 빼고 안쪽만 돌려준다 */
export function innerHtml(node) {
  return esc(node._text) + node.children.map(outerHtml).join("");
}
export function outerHtml(node) {
  return `<${node.tag}${node.className ? ` class="${esc(node.className)}"` : ""}>${innerHtml(node)}</${node.tag}>`;
}
