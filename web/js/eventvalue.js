// 이벤트 추천 행의 "보상 가치" 타일. 계산·타일 항목은 calc/eventvalue.js(순수 함수), 여기서는 빈 자리 HTML과 지연 채우기만 한다.
// 잠재 계산이 캐릭터당 수백 ms라 첫 화면에서는 계산하지 않고, 화면을 그린 뒤 캐릭터 하나씩 채운다(bindUpgrade 와 같은 방식).
import { esc } from "./format.js";
import { loadOpts } from "./upgrade.js";
import { detectStarforceEvents } from "./sfgoal.js";
import { loadPrices } from "./pricecard.js";
import { analyzeUpgrades } from "./calc/upgrade.js";
import { fillTiles } from "./tiles.js";
import { hasValuedReward, needsPotential, rewardValues, valueTiles } from "./calc/eventvalue.js";

export { NOTE as VALUE_NOTE } from "./calc/eventvalue.js";

/** 추천 행에 둘 빈 자리(타일 묶음 .kv 가 될 div, 비어 있으면 CSS 로 숨김). 환산할 보상이 없거나 그룹 키가 없으면 "" */
export function valuePlaceholder(group, noticeId, rewards) {
  if (group == null || group === "" || !hasValuedReward(rewards)) return "";
  return `<div class="rec-value kv" data-value-char="${esc(group)}" data-value-notice="${esc(noticeId)}"></div>`;
}

const generations = new WeakMap(); // root → bind 회차. 다시 bind 하면 이전 회차가 예약한 채우기는 아무것도 하지 않는다

/**
 * 화면의 .rec-value 자리를 캐릭터 하나씩 채운다. charsByGroup: Map(data-value-char 값 → 캐릭터).
 * 보이는 캐릭터부터, 캐릭터 사이마다 브라우저에 양보한다. 큐브가 없는 행만 있는 캐릭터는 analyzeUpgrades 를 부르지 않는다.
 * deps({ analyze, getPrices })는 테스트용이다. 시세는 채우는 순간 읽으므로 목표 탭에서 바꾼 시세는 다음 화면 갱신부터 반영된다.
 */
export function bindEventValue(root, charsByGroup, rules, events = null, account = null, deps = {}) {
  if (!root) return;
  const gen = (generations.get(root) ?? 0) + 1;
  generations.set(root, gen);
  const analyze = deps.analyze ?? analyzeUpgrades, getPrices = deps.getPrices ?? loadPrices;
  const eventsById = new Map((Array.isArray(events) ? events : []).filter((ev) => ev && typeof ev === "object").map((ev) => [String(ev.notice_id), ev]));
  const byChar = new Map();
  for (const el of root.querySelectorAll?.(".rec-value[data-value-char]") ?? []) {
    const key = el.dataset?.valueChar;
    if (key == null) continue;
    if (!byChar.has(key)) byChar.set(key, []);
    byChar.get(key).push(el);
  }
  // 빈 자리는 :empty 일 때 display:none 이라 자기 offsetParent 는 항상 null 이다. 보이는지는 감싼 추천 행(.rec)으로 판단한다
  const shown = (el) => (el.closest?.(".rec") ?? el.parentElement ?? el).offsetParent != null;
  const visible = (list) => list.some(shown);
  const queue = [...byChar].sort((a, b) => Number(visible(b[1])) - Number(visible(a[1])));

  const fill = ([key, els]) => {
    const c = charsByGroup?.get?.(key);
    if (!c) return;
    let prices = {};
    try { prices = getPrices() ?? {}; } catch { /* 시세를 못 읽으면 시세 없음으로 */ }
    let rows; // 잠재 순위표: 이 캐릭터에 큐브 행이 있을 때만, 한 번만 계산한다
    const potential = () => {
      if (rows === undefined) {
        try {
          const a = analyze(c, rules, loadOpts(undefined, c.basic?.character_name), detectStarforceEvents(events), account);
          rows = Array.isArray(a?.potential) ? a.potential : [];
        } catch { rows = []; } // 한 캐릭터의 계산 오류로 다른 줄이 멈추지 않게 한다
      }
      return rows;
    };
    for (const el of els) {
      const rewards = eventsById.get(String(el.dataset?.valueNotice))?.rewards;
      fillTiles(el, valueTiles(rewardValues(rewards, { potentialRows: needsPotential(rewards) ? potential() : null, prices })));
    }
  };

  const fillNext = () => {
    if (generations.get(root) !== gen) return;
    const item = queue.shift();
    if (!item) return;
    fill(item);
    setTimeout(fillNext, 0);
  };
  if (queue.length) setTimeout(fillNext, 0);
}
