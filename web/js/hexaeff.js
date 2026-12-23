// 캐릭터 탭 "강화 효율" 카드의 HEXA 절. 계산은 calc/hexaeff.js, 여기서는 HTML·비중 저장·이벤트만 다룹니다.
// 비중을 바꾸면 결과 영역([data-hexa-result])·합계 안내([data-hexa-over])와 그 행의 안내만 바꿉니다. 입력칸은 다시 만들지 않아 Tab 이동이 유지되고,
// 카드의 다른 계산(잠재능력)도 다시 돌지 않습니다.
import { esc, fmtInt } from "./format.js";
import { fold } from "./fold.js";
import { load, save } from "./store.js";
import { tiles } from "./tiles.js";
import { loadPrices } from "./goals.js";
import { analyzeHexa, effectTable, normalizeShares, parseShare } from "./calc/hexaeff.js";

export const SHARE_KEY = "hexa:share"; // 캐릭터별 `${SHARE_KEY}:<캐릭터 이름>` = { 코어 이름: { share, level } }
export const STALE_TEXT = "코어 레벨이 바뀌었습니다. 비중을 다시 재세요";

const shareKey = (name) => (typeof name === "string" && name.trim() !== "" ? `${SHARE_KEY}:${name}` : null);
const unsaved = new Map(); // 저장에 실패한 값은 이 화면에서만 유지한다

export function loadShares(name, storage) {
  const key = shareKey(name);
  if (!key) return {};
  return normalizeShares(unsaved.get(key) ?? load(key, {}, storage));
}

/** 코어 하나의 비중을 저장(value 가 null 이면 지움). 반환: { shares, saved } */
export function saveShare(name, core, value, level, storage) {
  const shares = loadShares(name, storage);
  if (value == null) delete shares[core];
  else shares[core] = { share: value, level: Number(level) };
  const key = shareKey(name);
  if (!key) return { shares, saved: false };
  const saved = save(key, shares, storage);
  if (saved) unsaved.delete(key);
  else unsaved.set(key, shares);
  return { shares, saved };
}

const signed = (v, digits) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%` : "-");
const perFragmentText = (v) => signed(v, 5);
const gainText = (v) => signed(v, 3);
const costText = (s) => (s.fragment == null ? "비용 미확인" : `솔 에르다 ${fmtInt(s.sol_erda)} · 조각 ${fmtInt(s.fragment)}`);
const shareText = (v) => `${Number(v.toFixed(2))}%`;

const CLOSED_TEXT = "열지 않은 강화 코어는 수집 목록에 없을 수 있어 여기에 표시되지 않습니다.";

const noteHtml = (job) => '<p class="muted">비중은 전투분석에서 <b>현재 레벨</b>로 잰 그 스킬의 데미지 점유율입니다. ' +
  "코어 레벨이 하나라도 바뀌면 다른 스킬의 비중도 조금 달라질 수 있습니다. " +
  "공식 표가 아니라 커뮤니티 자료의 공통식 기준이며, 일부 강화 코어는 증가 곡선이 공통식과 다르거나 추가 효과가 있어 실제와 다를 수 있습니다. " +
  (job === "레테" ? "레테의 강화 코어는 직접 확인한 자료가 없어 공통식을 적용했습니다. " : "") +
  `${CLOSED_TEXT}</p>`;

let noteSeq = 0; // 안내 id 는 여러 캐릭터·코어·다시 그리기에 걸쳐 겹치지 않아야 한다

function inputRow(r) {
  const costs = r.steps.map((s) => `Lv.${esc(r.level)}→${esc(s.to)}: ${esc(costText(s))}`).join("<br>");
  const noteId = `hexa-note-${++noteSeq}`;
  const keep = r.stale
    ? `<button type="button" class="btn small" data-hexa-keep="${esc(r.name)}" aria-label="${esc(r.name)} 이 비중 그대로 사용">이 비중 그대로 사용</button>` : "";
  return `<li data-hexa-row><div>${esc(r.name)}<div class="sub">${costs}</div>${keep}` + // 버튼은 안내 위: 안내가 늘어도 클릭 중에 밀리지 않게
    `<div class="sub err" id="${noteId}" role="status" data-hexa-note>${r.stale ? STALE_TEXT : ""}</div></div>` +
    '<span class="r"><label>비중 <input type="number" min="0" max="100" step="any" inputmode="decimal"' +
    ` value="${esc(r.share ?? "")}" data-hexa-share="${esc(r.name)}" aria-label="${esc(r.name)} 비중(%)"` +
    ` aria-describedby="${noteId}"> %</label></span></li>`;
}

function rankRow(r, i, hasPrice) {
  const best = r.best;
  const others = r.steps.filter((s) => s.to !== best.to)
    .map((s) => `<br><span class="sub">→${esc(s.to)}: ${perFragmentText(s.perFragment)}</span>`).join("");
  const stale = r.stale ? '<br><span class="sub err">⚠ 예전 레벨에서 잰 비중</span>' : "";
  return `<tr><td class="n">${i + 1}</td>` +
    `<td>${esc(r.name)}<br><span class="sub">비중 ${esc(shareText(r.share))}</span>${stale}</td>` +
    `<td class="nw">Lv.${esc(r.level)}→${esc(best.to)}${others}</td>` +
    `<td class="n"><b>${perFragmentText(best.perFragment)}</b></td>` +
    (hasPrice ? `<td class="n">${gainText(best.per100m)}</td>` : "") +
    `<td class="n">${gainText(best.gain)}</td><td class="n">${esc(costText(best))}</td></tr>`;
}

/** 비중 합계 초과 안내(상태 영역에 넣는 글). 넘지 않으면 "" */
export const overText = (a) => (a.over ? `비중 합계가 ${shareText(a.total)}로 100%를 넘습니다. 입력값을 확인하세요.` : "");

/** 다시 그리는 영역: 1위 타일, 순위표. a = analyzeHexa 결과 */
export function hexaResultHtml(a) {
  if (!a.ranked.length) return '<p class="muted">비중을 입력하면 조각당 데미지 증가율이 큰 순으로 보여 줍니다.</p>';
  const top = a.ranked[0], best = top.best;
  const tile = tiles([{
    label: `1위 ${top.name}`,
    value: best.perFragment == null ? `증가율 ${gainText(best.gain)}` : `조각당 ${perFragmentText(best.perFragment)}`,
    note: [`Lv.${top.level}→${best.to}`, `증가율 ${gainText(best.gain)}`, costText(best),
      best.per100m == null ? null : `1억당 ${gainText(best.per100m)}`, top.stale ? "⚠ 예전 레벨에서 잰 비중" : null].filter(Boolean).join(" · "),
    tone: top.stale ? "warn" : "",
  }]);
  const table = '<div class="setup-table"><table><thead><tr><th class="n">순위</th><th>코어</th><th>구간</th>' +
    '<th class="n">조각당 증가율</th>' + (a.hasPrice ? '<th class="n">1억당 증가율</th>' : "") +
    '<th class="n">증가율</th><th class="n">비용</th></tr></thead>' +
    `<tbody>${a.ranked.map((r, i) => rankRow(r, i, a.hasPrice)).join("")}</tbody></table></div>`;
  const priceNote = a.hasPrice
    ? "1억당 증가율의 메소는 입력한 솔 에르다 조각 시세만 셉니다(솔 에르다는 시세 항목이 없어 제외). 시세를 바꿔 입력한 뒤 카드를 다시 펼치면 반영됩니다."
    : "목표 탭의 시세에 솔 에르다 조각 가격을 입력한 뒤 카드를 다시 펼치면 1억 메소당 증가율도 보여 줍니다.";
  return `${tile}${table}<p class="muted">${priceNote}</p>`;
}

function unknownHtml(rows, foldId) {
  if (!rows.length) return "";
  const items = rows.map((r) => `<li><span>${esc(r.name)}<br><span class="sub">${esc(r.type)} · Lv.${esc(r.level)}→${esc(r.steps[0].to)}</span></span>` +
    `<span class="r">${esc(costText(r.steps[0])).replace(" · ", "<br>")}</span></li>`).join("");
  const why = rows.some((r) => r.slotUnknown)
    ? '<p class="muted">스킬 코어 3개를 모두 열기 전에는 어느 재료표인지 알 수 없어 비용 미확인으로 둡니다.</p>' : "";
  return fold({ id: `${foldId}:hexaunknown`, title: `효과 미확인 코어 ${rows.length}개`, cls: "more", body: `<ul class="list">${items}</ul>${why}` });
}

const analyze = (c, rules, shares, prices) =>
  analyzeHexa(c.hexamatrix, { cost: rules?.hexa, effect: rules?.hexaEffect }, shares, prices);

/** HEXA 절. 코어가 없으면 "". shares·prices 를 주지 않으면 브라우저 저장값을 읽는다 */
export function hexaSectionHtml(c, rules, foldId, { shares, prices } = {}) {
  if (!Array.isArray(c?.hexamatrix) || !c.hexamatrix.length) return "";
  const title = "<h4>HEXA 강화 코어</h4>";
  try {
    const a = analyze(c, rules, shares ?? loadShares(c.basic?.character_name), prices ?? loadPrices());
    const noTable = !effectTable(rules?.hexaEffect, { type: "강화 코어" });
    const main = a.cores.length
      ? `${noteHtml(c.basic?.character_class)}<ul class="list">${a.cores.map(inputRow).join("")}</ul>` +
        `<div class="muted err" role="status" data-hexa-over>${esc(overText(a))}</div><div data-hexa-result>${hexaResultHtml(a)}</div>`
      : `<p class="muted">${noTable ? "효과 수치표를 불러오지 못해 비용만 보여 줍니다." : `효율을 계산할 수 있는 강화 코어가 없습니다. ${CLOSED_TEXT}`}</p>`;
    const maxed = a.maxed ? `<p class="muted">만렙 코어 ${a.maxed}개는 제외했습니다.</p>` : "";
    return `<div data-hexa>${title}${main}${maxed}${unknownHtml(a.unknown, foldId)}</div>`;
  } catch (err) {
    return `${title}<p class="muted">HEXA 효율을 계산하지 못했습니다: ${esc(err.message)}</p>`; // 카드의 다른 표는 그대로 둔다
  }
}

/** 이벤트 대상 요소 → 그 캐릭터·코어·입력칸. 이 카드의 요소가 아니면 null */
function context(el, coreName, root, charsByGroup) {
  const box = el.closest(".upgrade-box");
  if (!box || !root.contains(box)) return null;
  const c = charsByGroup.get(box.dataset.upgradeChar);
  const core = c?.hexamatrix?.find((h) => h?.hexa_core_name === coreName);
  return core ? { c, core, row: el.closest("[data-hexa-row]") } : null;
}

/** 비중을 지금 코어 레벨로 저장하고, 그 행의 안내와 결과 영역만 바꾼다 */
function apply({ c, core, row }, input, value, rules) {
  const { shares, saved } = saveShare(c.basic?.character_name, core.hexa_core_name, value, core.hexa_core_level);
  input.removeAttribute("aria-invalid");
  row.querySelector("[data-hexa-note]").textContent = saved ? "" : "브라우저에 저장하지 못해 새로고침하면 사라집니다";
  row.querySelector("[data-hexa-keep]")?.remove();
  const section = input.closest("[data-hexa]");
  const over = section.querySelector("[data-hexa-over]"), result = section.querySelector("[data-hexa-result]");
  try {
    const a = analyze(c, rules, shares, loadPrices());
    over.textContent = overText(a);
    result.innerHTML = hexaResultHtml(a);
  } catch (err) {
    over.textContent = "";
    result.innerHTML = `<p class="muted">HEXA 효율을 계산하지 못했습니다: ${esc(err.message)}</p>`;
  }
}

/** 비중 입력의 change 처리. 비중 입력이 아니면 false (카드의 다른 옵션 처리로 넘김) */
export function handleHexaChange(event, root, charsByGroup, rules) {
  const input = event.target.closest?.("[data-hexa-share]");
  if (!input) return false;
  const ctx = context(input, input.dataset.hexaShare, root, charsByGroup);
  if (!ctx) return true;
  const parsed = input.validity?.badInput ? { ok: false } : parseShare(input.value);
  if (parsed.ok) apply(ctx, input, parsed.value, rules);
  else {
    const prev = loadShares(ctx.c.basic?.character_name)[input.dataset.hexaShare];
    input.setAttribute("aria-invalid", "true");
    ctx.row.querySelector("[data-hexa-note]").textContent =
      "0~100 사이 숫자가 아니라 저장하지 않았습니다" + (prev ? ` (저장된 ${shareText(prev.share)}로 계산 중)` : "");
  }
  return true;
}

/** "이 비중 그대로 사용" click 처리: 저장된 비중을 지금 레벨로 다시 저장한다 (같은 값을 다시 넣으면 change 가 나지 않으므로) */
export function handleHexaClick(event, root, charsByGroup, rules) {
  const button = event.target.closest?.("[data-hexa-keep]");
  if (!button) return;
  const name = button.dataset.hexaKeep;
  const ctx = context(button, name, root, charsByGroup);
  const prev = ctx && loadShares(ctx.c.basic?.character_name)[name];
  if (!prev) return;
  const input = ctx.row.querySelector("[data-hexa-share]");
  input.value = String(prev.share);
  apply(ctx, input, prev.share, rules);
  input.focus();
}
