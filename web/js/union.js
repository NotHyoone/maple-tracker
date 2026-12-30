// 계정·설정 탭 "유니온 육성 순서" 카드. 계산은 calc/union.js, 여기서는 HTML 생성과 기준 캐릭터 선택만 합니다.
// HTML 생성(unionCardHtml·unionRankHtml)은 DOM 없이 테스트합니다. data = app.json + rules (rules.union 이 없거나 깨지면 카드 없음).
import { esc, fmtInt, fmtNum } from "./format.js";
import { fold, foldCard } from "./fold.js";
import { load, save } from "./store.js";
import { tiles } from "./tiles.js";
import { pickJob } from "./calc/hyperstat.js";
import { baseState, DEFAULT_DEFENSE } from "./calc/upgrade.js";
import { buildExpTable, remainingExp } from "./calc/level.js";
import { parseRules, worldMembers, summarize, rankUnion, utilityRows, gradeName } from "./calc/union.js";

export const BASE_KEY = "union:base"; // 기준 캐릭터 이름
const TOP = 10;

/** 카드에 필요한 것 모음. 규칙·월드·명단이 없으면 null */
function unionContext(data) {
  const rules = parseRules(data?.rules?.union);
  const world = data?.account?.world_name;
  if (!rules || typeof world !== "string" || !world) return null;
  const members = worldMembers(rules, data.roster, world);
  if (!members.length) return null;
  const bases = (Array.isArray(data.characters) ? data.characters : []).filter((c) =>
    c?.basic?.world_name === world && typeof c.basic.character_name === "string" && c.basic.character_name);
  return { rules, summary: summarize(rules, members, data.account.union?.level), bases, data };
}

/** 저장된 이름의 캐릭터, 없으면 첫 번째 */
const pickBase = (bases, name) => bases.find((c) => c.basic.character_name === name) ?? bases[0] ?? null;

const number = (v) => v.toLocaleString("ko-KR");
const changeText = (changes) => changes.map((x) => `${x.label} ${number(x.from)}→${number(x.to)}${x.unit}`).join(", ");

function summaryTiles({ level, computed, deploy, gradeCounts }, rules) {
  const first = rules.deploy[0].level;
  const count = deploy.count == null ? `투입 인원 표는 Lv.${fmtInt(first)}부터` : `투입 가능 ${deploy.count}명`;
  const next = deploy.next
    ? { label: "다음 투입 인원까지", value: `${fmtInt(deploy.next.remaining)} 레벨`, note: `Lv.${fmtInt(deploy.next.level)}에서 ${deploy.next.count}명` }
    : { label: "다음 투입 인원까지", value: "최고 구간", note: `Lv.${fmtInt(rules.deploy.at(-1).level)} 이상 ${deploy.count}명` };
  return tiles([
    { label: "유니온 레벨", value: fmtInt(level), note: computed ? `${count} · 명단으로 계산` : count },
    next,
    { label: "등급별 캐릭터", value: gradeCounts.map((g) => `${g.name} ${g.count}`).join(" · ") },
  ]);
}

const gradeCell = (rules, r) => `${esc(gradeName(rules, r.from))}→${esc(gradeName(rules, r.to))}`;

function rankTable(rules, rows, offset) {
  const body = rows.map((r, i) => `<tr><td class="n">${offset + i + 1}</td>` +
    `<td>${esc(r.job.name)}<br><span class="sub">${esc(r.name)} · Lv.${esc(r.level)}<br>${esc(changeText(r.changes))}</span></td>` +
    `<td class="nw">${gradeCell(rules, r)}<br><span class="sub">Lv.${esc(r.target)}</span></td>` +
    `<td class="n">+${r.gain.toFixed(3)}%</td>` +
    `<td class="n">${r.exp == null ? "미확인" : `${r.approx ? "약 " : ""}${fmtNum(r.exp)}`}</td></tr>`).join("");
  return '<div class="setup-table"><table><thead><tr><th class="n">순위</th><th>직업</th><th>등급</th>' +
    `<th class="n">데미지</th><th class="n">경험치</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function rankHtml(ctx, name) {
  const c = pickBase(ctx.bases, name);
  if (!c) return '<p class="muted">같은 월드의 수집 캐릭터가 없어 순위를 계산할 수 없습니다.</p>';
  const picked = pickJob(c.basic.character_class, c.stat);
  const base = picked.reason ? picked : baseState(c.stat, picked.job);
  const table = buildExpTable(ctx.data.rules.level, ctx.data.observed_exp);
  const result = base.reason ? base : rankUnion(ctx.summary.candidates, picked.job, base,
    (level, target) => remainingExp({ level, exp: 0 }, target, table));
  if (result.reason) return `<p class="muted">${esc(result.reason)}</p>`;
  const { rows, noEffect } = result;
  const none = noEffect ? `<p class="muted">이 캐릭터에게 효과 없음 ${noEffect}명</p>` : "";
  if (!rows.length) return `<p class="muted">다음 등급으로 올려 데미지가 오르는 직업이 없습니다.</p>${none}`;
  // 경험치를 모르는 행은 calc/union.js 가 뒤에 두므로 순서가 효율과 다를 수 있음을 알린다
  const unknown = rows.filter((x) => x.exp == null).length;
  const unknownNote = unknown ? `<p class="muted">필요 경험치 미확인 ${unknown}명은 효율을 비교할 수 없어 맨 뒤에 두었습니다. Lv.200 미만은 필요 경험치가 적어 실제로는 먼저 키우는 편이 나을 수 있습니다.</p>` : "";
  const rest = rows.slice(TOP);
  const more = rest.length
    ? fold({ id: "acct:union-more", title: `더 보기 (${rest.length}개)`, cls: "more", body: rankTable(ctx.rules, rest, TOP) }) : "";
  return rankTable(ctx.rules, rows.slice(0, TOP), 0) + unknownNote + more + none;
}

/** 순위 영역 HTML (기준 캐릭터 = name, 없으면 첫 번째). 카드를 그릴 수 없는 데이터면 "" */
export function unionRankHtml(data, name) {
  const ctx = unionContext(data);
  return ctx ? rankHtml(ctx, name) : "";
}

function utilityHtml(rules, candidates) {
  const rows = utilityRows(candidates);
  if (!rows.length) return "";
  const items = rows.map((r) => `<li><span>${esc(r.job.name)}<br><span class="sub">${esc(r.name)} · Lv.${esc(r.level)} · ` +
    `${gradeCell(rules, r)} (Lv.${esc(r.target)})</span></span><span class="r">${esc(changeText(r.changes))}</span></li>`).join("");
  return fold({ id: "acct:union-utility", title: `편의 효과 ${rows.length}개`, cls: "more", body: `<ul class="list">${items}</ul>` });
}

function selectHtml(bases, name) {
  if (!bases.length) return "";
  const current = pickBase(bases, name);
  const options = bases.map((c) => `<option value="${esc(c.basic.character_name)}"${c === current ? " selected" : ""}>` +
    `${esc(c.basic.character_name)} (${esc(c.basic.character_class)} Lv.${esc(c.basic.character_level)})</option>`).join("");
  return `<div class="row"><label>기준 캐릭터 <select data-union-base>${options}</select></label></div>`;
}

const listLine = (label, names) => (names.length ? `<p class="muted">${label}: ${esc(names.join(", "))}</p>` : "");

const NOTE = '<p class="muted">유니온 레벨·점령 포인트 증가는 순위에 반영하지 않았습니다.</p>' +
  `<p class="muted">근사값입니다. 증가율은 기준 캐릭터의 현재 상태창에서 그 직업의 공격대원 효과만 다음 등급 값으로 바꿔 계산하며 보스 방어율은 ${DEFAULT_DEFENSE}%로 고정합니다. ` +
  "순위는 증가율 ÷ 필요 경험치가 큰 순입니다. 명단에 경험치가 없어 필요 경험치는 현재 레벨 0% 기준이고, \"약\"은 실측 근사값이 섞인 값입니다.</p>";

/** 계정·설정 탭 카드. 데이터·규칙이 없으면 "", 계산 오류는 카드 안에만 알린다(다른 화면은 그대로) */
export function unionCardHtml(data) {
  try {
    const ctx = unionContext(data);
    if (!ctx) return "";
    const { rules, summary, bases } = ctx;
    const saved = load(BASE_KEY, null);
    const body = '<div class="union-box">' + summaryTiles(summary, rules) + selectHtml(bases, saved) +
      `<div data-union-rank>${rankHtml(ctx, saved)}</div>` + utilityHtml(rules, summary.candidates) +
      listLine("보유하지 않은 직업", summary.missing) + listLine("확인되지 않은 직업", summary.unknown) + NOTE + "</div>";
    return foldCard({ id: "acct:union", title: "유니온 육성 순서", meta: `유니온 Lv.${fmtInt(summary.level)}`, body });
  } catch (err) {
    return `<div class="card"><h2>유니온 육성 순서</h2><p class="err">표시하지 못했습니다: ${esc(err.message)}</p></div>`;
  }
}

const bound = new WeakMap();

/** 기준 캐릭터 선택을 root 에 한 번만 건다 (다시 부르면 이전 리스너를 떼고 새로 건다). 순위 영역만 다시 그려 select 의 포커스는 남는다 */
export function bindUnion(root, data) {
  if (!root) return;
  const previous = bound.get(root);
  if (previous) root.removeEventListener("change", previous);
  const onChange = (event) => {
    const select = event.target.closest?.("select[data-union-base]");
    const box = select?.closest(".union-box");
    if (!box || !root.contains(box)) return;
    save(BASE_KEY, select.value);
    const target = box.querySelector("[data-union-rank]");
    if (!target) return;
    try { target.innerHTML = unionRankHtml(data, select.value); } catch (err) {
      target.innerHTML = `<p class="err">순위를 계산하지 못했습니다: ${esc(err.message)}</p>`;
    }
  };
  root.addEventListener("change", onChange);
  bound.set(root, onChange);
}
