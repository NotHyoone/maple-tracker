// 시뮬 탭: 직접 눌러 보는 시뮬레이터 카드 모음. 스타포스 강화·잠재능력 큐브·환생의 불꽃·헥사 스탯 카드.
// 카드는 { id, title, body(ctx), bind(root, ctx) } 모양이고 CARDS 에 추가하면 탭에 붙는다.
//   - body(ctx): 접이식 카드 안쪽 HTML. 버튼은 data-sim-act="<카드id>:<동작>", 입력은 data-sim-in="<카드id>:<이름>"
//   - bind(root, ctx): HTML 이 그려진 뒤 호출. { act(동작), change(), dispose() } 를 돌려준다
// 클릭·변경 이벤트는 root 에 한 번만 달고(다시 그리면 이전 것을 떼고 새로 단다) 카드 id 로 나눠 준다.
import { foldCard } from "./fold.js";
import { starforceCard } from "./simsf.js";
import { cubeCard } from "./simcube.js";
import { flameCard } from "./simflame.js";
import { hexaStatCard } from "./simhexastat.js";

export const CARDS = [starforceCard, cubeCard, flameCard, hexaStatCard];

const bound = new WeakMap();

/** root(시뮬 탭 영역)에 카드들을 그린다. ctx = { rules, events, storage?, random?, schedule? } */
export function renderSimTab(root, ctx) {
  bound.get(root)?.dispose();
  root.innerHTML = CARDS.map((c) => foldCard({ id: `sim:${c.id}`, title: c.title, open: true, body: c.body(ctx) })).join("") +
    '<p class="muted">시뮬레이터는 직접 입력한 장비로 연습해 보는 용도이며 수집 데이터는 쓰지 않습니다. 확률·비용은 게임 수치표 기준의 근사입니다.</p>';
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
