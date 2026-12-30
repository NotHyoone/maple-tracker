// 강화 탭의 시뮬레이터: 직접 눌러 보는 카드 모음. 스타포스 강화·잠재능력 큐브·환생의 불꽃·헥사 스탯 카드.
// 카드는 { id, title, body(ctx), bind(root, ctx) } 모양이고 CARDS 에 추가하면 강화 탭의 안쪽 탭으로 붙는다(enhancetab.js).
// 카드마다 감싸는 패널(.toolpane)을 두어 한 번에 하나만 보인다. 숨은 카드도 DOM 에 남아 입력·결과가 유지된다.
//   - body(ctx): 카드 안쪽 HTML. 버튼은 data-sim-act="<카드id>:<동작>", 입력은 data-sim-in="<카드id>:<이름>"
//   - bind(root, ctx): HTML 이 그려진 뒤 호출. { act(동작), change(), dispose() } 를 돌려준다
// 클릭·변경 이벤트는 root 에 한 번만 달고(다시 그리면 이전 것을 떼고 새로 단다) 카드 id 로 나눠 준다.
import { starforceCard } from "./simsf.js";
import { cubeCard } from "./simcube.js";
import { flameCard } from "./simflame.js";
import { hexaStatCard } from "./simhexastat.js";

export const CARDS = [starforceCard, cubeCard, flameCard, hexaStatCard];

// 안쪽 탭의 짧은 이름. 없으면 카드 제목을 쓴다
const TAB_LABELS = { sf: "스타포스", cube: "큐브", flame: "불꽃", hs: "헥사 스탯" };
export const tabLabel = (card) => TAB_LABELS[card.id] ?? card.title;
export const panelId = (cardId) => `tool-${cardId}`;

const NOTE = '<p class="muted">시뮬레이터는 직접 입력한 장비로 연습해 보는 용도이며 수집 데이터는 쓰지 않습니다. 확률·비용은 게임 수치표 기준의 근사입니다.</p>';

const bound = new WeakMap();

/** root(강화 탭의 시뮬레이터 영역)에 카드들을 그린다. ctx = { rules, events, storage?, random?, schedule? } */
export function renderSimTab(root, ctx) {
  bound.get(root)?.dispose();
  root.innerHTML = CARDS.map((c) =>
    `<div class="toolpane" id="${panelId(c.id)}"><div class="card"><h2>${c.title}</h2>${c.body(ctx)}</div>${NOTE}</div>`).join("");
  const controllers = new Map(CARDS.map((c) => [c.id, c.bind(root, ctx)]));
  const dispatch = (attr, handler) => (event) => {
    const el = event.target?.closest?.(`[${attr}]`);
    if (!el) return;
    const [id, name] = String(el.dataset[attr === "data-sim-act" ? "simAct" : "simIn"] ?? "").split(":");
    const ctl = controllers.get(id);
    if (ctl) handler(ctl, name);
  };
  const onClick = dispatch("data-sim-act", (ctl, name) => ctl.act(name));
  const onChange = dispatch("data-sim-in", (ctl) => ctl.change());
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  bound.set(root, {
    dispose() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      controllers.forEach((c) => c.dispose());
    },
  });
}
