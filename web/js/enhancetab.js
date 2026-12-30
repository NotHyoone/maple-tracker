// 강화 탭: 안쪽 탭(시뮬레이터 카드들 + 내 기록) 중 하나만 보입니다. 큰 탭이던 "기록"의 저장값 연결도 여기서 합니다.
import { esc } from "./format.js";
import * as store from "./store.js";
import { CARDS, panelId, renderSimTab, tabLabel } from "./sim.js";
import { renderHistoryTab } from "./historytab.js";
import { setupTabs } from "./tabs.js";

export const HISTORY_PANEL = "tool-hist";

/** 저장된 큰 탭이 예전 "기록"(t-hist)이면 강화 탭의 내 기록으로 한 번 연결한다. 큰 탭을 복원하기 전에 부른다 */
export function migrateTabs(storage) {
  if (store.load("tab:main", null, storage) !== "t-hist") return false;
  store.save("tab:sim", HISTORY_PANEL, storage);
  store.save("tab:main", "t-sim", storage);
  return true;
}

/** root(강화 탭 영역)에 안쪽 탭을 그린다. d = app.json + rules. 시뮬레이터와 기록 중 한쪽이 실패해도 다른 쪽은 보인다 */
export function renderEnhanceTab(root, d) {
  const tabs = [...CARDS.map((c) => [panelId(c.id), tabLabel(c)]), [HISTORY_PANEL, "내 기록"]];
  root.innerHTML = `<div class="charsel">${tabs.map(([id, label]) => `<button data-t="${id}">${label}</button>`).join("")}</div>` +
    `<div class="sim-tools"></div><div class="toolpane" id="${HISTORY_PANEL}"></div>`;
  const sims = root.querySelector(".sim-tools");
  const history = root.querySelector(`#${HISTORY_PANEL}`);
  try { renderHistoryTab(history, d); } catch (err) {
    history.innerHTML = `<div class="card"><p class="err">기록을 표시하지 못했습니다: ${esc(err.message)}</p></div>`;
  }
  try { renderSimTab(sims, { rules: d.rules, events: d.events }); } catch (err) {
    // 안쪽 탭마다 패널이 있어야 하므로 오류 안내를 패널별로 넣는다
    sims.innerHTML = CARDS.map((c) => `<div class="toolpane" id="${panelId(c.id)}"><div class="card"><h2>${c.title}</h2>` +
      `<p class="err">시뮬레이터를 표시하지 못했습니다: ${esc(err.message)}</p></div></div>`).join("");
  }
  setupTabs(root.querySelector(".charsel"), [...root.querySelectorAll(".toolpane")], "tab:sim", "강화 도구");
}
