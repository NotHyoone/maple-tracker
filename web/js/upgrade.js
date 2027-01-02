// 강화 효율 카드 UI. 계산은 calc/upgrade.js, 여기서는 HTML 생성과 이벤트 연결만 합니다.
// HTML 생성(upgradeInnerHtml 등)은 순수 함수라 DOM 없이 테스트합니다.
import { esc, fmtNum, fmtInt, fmtSmall } from "./format.js";
import { fold, foldCard, foldState } from "./fold.js";
import { load, save } from "./store.js";
import { detectStarforceEvents } from "./sfgoal.js";
import { tiles } from "./tiles.js";
import { hexaSectionHtml, handleHexaChange, handleHexaClick } from "./hexaeff.js";
import { analyzeUpgrades, DEFAULT_DEFENSE } from "./calc/upgrade.js";

export const OPTS_KEY = "upgrade:opts";
export const DEFENSE_KEY = "upgrade:defense"; // 캐릭터별 보스 방어율은 `${DEFENSE_KEY}:<캐릭터 이름>`
const SAFEGUARD_STARS = [15, 16, 17];
const MVP_OPTIONS = [[0, "없음"], [0.03, "실버 3%"], [0.05, "골드 5%"], [0.1, "다이아/레드 10%"]];
const TOP = 10;
const MAX_DEFENSE = 1000;

/** 저장값·입력값 → { safeguard, mvp, pcroom, includeZero, defense, keepLines }. 알 수 없는 값은 기본값, 모르는 키는 버린다. 방어율은 숫자면 0~1000으로 자르고 숫자가 아니면 300 */
export function normalizeOpts(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const mvp = Number(o.mvp);
  const d = typeof o.defense === "number" || (typeof o.defense === "string" && o.defense.trim() !== "") ? Number(o.defense) : NaN;
  return {
    safeguard: Array.isArray(o.safeguard)
      ? SAFEGUARD_STARS.filter((s) => o.safeguard.some((v) => Number(v) === s)) : [],
    mvp: MVP_OPTIONS.some(([v]) => v === mvp) ? mvp : 0,
    pcroom: typeof o.pcroom === "boolean" ? o.pcroom : false,
    includeZero: typeof o.includeZero === "boolean" ? o.includeZero : false,
    defense: Number.isFinite(d) ? Math.min(MAX_DEFENSE, Math.max(0, d)) : DEFAULT_DEFENSE,
    keepLines: typeof o.keepLines === "boolean" ? o.keepLines : false,
  };
}

/** 캐릭터 이름 → 그 캐릭터의 방어율 저장 키. 이름이 없으면(빈 값·문자열 아님) null = 공통 키를 쓴다 */
const defenseKey = (name) => (typeof name === "string" && name.trim() !== "" ? `${DEFENSE_KEY}:${name}` : null);
const isNumeric = (v) => (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(Number(v));
const nameOf = (c) => c?.basic?.character_name;

/**
 * 저장된 옵션. 방어율만 캐릭터별이라 name 이 있으면 읽는 순서는 그 캐릭터의 저장값 → 공통 `upgrade:opts` 의 defense(예전 값) → 300.
 * name 이 없으면 공통 키만 읽는다. 나머지 옵션(MVP·PC방 등)은 계정 단위라 항상 공통 키에서 읽는다.
 */
export function loadOpts(storage, name) {
  const common = load(OPTS_KEY, null, storage);
  const key = defenseKey(name);
  const own = key ? load(key, null, storage) : null;
  if (!isNumeric(own)) return normalizeOpts(common); // 저장값이 없거나 숫자가 아니면(깨진 JSON 포함) 예전 공통 값 → 300
  return normalizeOpts({ ...(common && typeof common === "object" ? common : {}), defense: own });
}

/**
 * 옵션 저장. name 이 있으면 defense 는 그 캐릭터 키로, 나머지는 공통 키로 나눠 저장한다
 * (공통 키에 이미 있는 defense 는 다른 캐릭터의 기본값으로 쓰이므로 그대로 둔다). name 이 없으면 전부 공통 키.
 */
export function saveOpts(opts, storage, name) {
  const o = normalizeOpts(opts);
  const key = defenseKey(name);
  if (!key) return save(OPTS_KEY, o, storage);
  const { defense, ...rest } = o;
  const legacy = load(OPTS_KEY, null, storage)?.defense;
  const ok = save(key, defense, storage);
  return save(OPTS_KEY, legacy === undefined ? rest : { ...rest, defense: legacy }, storage) && ok;
}

/** 방어율만 저장한다 (다른 옵션은 건드리지 않음). name 이 있으면 그 캐릭터 키, 없으면 공통 키 */
export function saveDefense(defense, storage, name) {
  const value = normalizeOpts({ defense }).defense;
  const key = defenseKey(name);
  if (key) return save(key, value, storage);
  const common = load(OPTS_KEY, null, storage);
  return save(OPTS_KEY, normalizeOpts({ ...(common && typeof common === "object" ? common : {}), defense: value }), storage);
}

const hasRules = (rules) => !!(rules?.starforce && rules?.starforceStats && rules?.symbol);
const signedPct = (v) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(3)}%` : "-");

function optsHtml(o) {
  const mvp = MVP_OPTIONS.map(([v, label]) => `<option value="${v}"${v === o.mvp ? " selected" : ""}>${esc(label)}</option>`).join("");
  const safeguard = SAFEGUARD_STARS.map((s) =>
    `<label class="nw"><input type="checkbox" data-upgrade-opt="safeguard" value="${s}"${o.safeguard.includes(s) ? " checked" : ""}> ${s}→${s + 1}</label>`).join(" ");
  return '<div class="row">' +
    `<span>파괴 방지: ${safeguard}</span>` +
    `<label>MVP 할인 <select data-upgrade-opt="mvp">${mvp}</select></label>` +
    `<label><input type="checkbox" data-upgrade-opt="pcroom"${o.pcroom ? " checked" : ""}> PC방</label>` +
    `<label><input type="checkbox" data-upgrade-opt="includeZero"${o.includeZero ? " checked" : ""}> 0성 장비 포함</label>` +
    `<label title="${esc(KEEP_OPT_TITLE)}"><input type="checkbox" data-upgrade-opt="keepLines"${o.keepLines ? " checked" : ""}> 쿨감·드롭·메소 줄 유지</label>` +
    `<label>보스 방어율 <input type="number" min="0" max="${MAX_DEFENSE}" step="10" value="${esc(o.defense)}" data-upgrade-opt="defense"> % <span class="sub">이 캐릭터만 적용</span></label>` +
    "</div>";
}

// 1위 요약 타일: 값은 1억당 증가율(효율을 구할 수 없으면 증가율), 효율이 음수(평균 손해)면 warn
function topTile(r, label, note) {
  const eff = r.efficiency;
  return tiles([{ label: `1위 ${label}`, value: eff == null ? `증가율 ${signedPct(r.gainPct)}` : `1억당 ${signedPct(eff)}`, note,
    tone: r.loss || (eff != null && eff < 0) ? "warn" : "" }]);
}

const effText = (r) => (r.efficiency == null ? "-" : `<b>${signedPct(r.efficiency)}</b>`);

function starforceRow(r) {
  const booms = r.booms >= 0.005 ? `${fmtSmall(r.booms, 2)}회` : "-";
  return `<tr><td class="n">${esc(r.rank)}</td>` +
    `<td>${esc(r.slot)}<br><span class="sub">${esc(r.name)} · Lv.${esc(r.level)}</span></td>` +
    `<td class="n nw">★${esc(r.from)}→${esc(r.to)}</td><td class="n">${effText(r)}</td><td class="n">${signedPct(r.gainPct)}</td>` +
    `<td class="n">${fmtNum(r.meso)}</td><td class="n">${booms}</td></tr>`;
}

const starforceTable = (rows) => '<div class="setup-table"><table><thead><tr><th class="n">순위</th><th>부위·이름</th>' +
  '<th class="n">성급</th><th class="n">1억당 증가율</th><th class="n">증가율</th><th class="n">기대 메소</th>' +
  `<th class="n">파괴 기대</th></tr></thead><tbody>${rows.map(starforceRow).join("")}</tbody></table></div>`;

function starforceHtml(rows, foldId) {
  if (!rows.length) return '<h4>스타포스 다음 단계</h4><p class="muted">추천할 수 있는 장비가 없습니다. 아래 미확인·제외 목록을 확인하세요.</p>';
  const rest = rows.slice(TOP);
  const more = rest.length
    ? fold({ id: `${foldId}:more`, title: `더 보기 (${rest.length}개)`, cls: "more", body: starforceTable(rest) }) : "";
  const top = rows[0], booms = top.booms >= 0.005 ? ` · 파괴 기대 ${fmtSmall(top.booms, 2)}회` : "";
  const tile = topTile(top, `${top.slot} · ${top.name}`, `★${top.from}→${top.to} · 기대 ${fmtNum(top.meso)} 메소${booms}`);
  return `<h4>스타포스 다음 단계</h4>${tile}${starforceTable(rows.slice(0, TOP))}${more}`;
}

function symbolRow(r) {
  const state = r.ready ? '<span class="good">지금 가능</span>'
    : `${r.remaining == null ? "-" : `성장치 ${fmtInt(r.remaining)}`} · ${r.days == null ? "일수 미상" : `약 ${esc(r.days)}일`}`;
  return `<tr><td>${esc(r.region)}<br><span class="sub">${esc(r.symKind)}</span></td>` +
    `<td class="n nw">Lv.${esc(r.from)}→${esc(r.to)}</td><td class="n">${effText(r)}</td><td class="n">${signedPct(r.gainPct)}</td>` +
    `<td class="n">${fmtNum(r.meso)}</td><td class="n">${state}</td></tr>`;
}

function symbolHtml(rows) {
  if (!rows.length) return '<h4>심볼 다음 레벨</h4><p class="muted">추천할 수 있는 심볼이 없습니다.</p>';
  const top = rows[0];
  const state = top.ready ? "지금 가능" : top.days == null ? "일수 미상" : `약 ${top.days}일`;
  const tile = topTile(top, `${top.region} · ${top.symKind}`,
    [`Lv.${top.from}→${top.to}`, top.meso == null ? null : `${fmtNum(top.meso)} 메소`, state].filter(Boolean).join(" · "));
  return `<h4>심볼 다음 레벨</h4>${tile}` + '<div class="setup-table"><table><thead><tr><th>지역</th><th class="n">레벨</th>' +
    '<th class="n">1억당 증가율</th><th class="n">증가율</th><th class="n">메소</th><th class="n">남은 성장치·일수</th></tr></thead>' +
    `<tbody>${rows.map(symbolRow).join("")}</tbody></table></div>`;
}

const POT_KIND = { main: "윗잠", additional: "에디" };
const plainPct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : "-");

const LOSS_TITLE = "등급이 오르면 나빠도 채택되어 재설정 1회의 기대 증가율이 음수(평균 손해)";
const LOST_TITLE = "재설정하면 이 줄을 잃을 수 있음(효과 0으로 계산)";

const KEEP_OPT_TITLE = "켜면 현재 등급에서는 현재 줄의 쿨감·드롭·메소 합계를 지키는 결과만 좋아진 것으로 셉니다. 등급 상승 결과는 이 옵션과 관계없이 채택";
const KEEP_TITLE = "결과 3줄에 현재 줄의 이 합계 이상이 있어야 좋아진 것으로 셈(등급 상승 결과는 이 옵션과 관계없이 채택)";
const KEEP_LABEL = { cooldown: (v) => `쿨감 -${v}초`, drop: (v) => `드롭 +${v}%`, meso: (v) => `메소 +${v}%` };

/** 현재 줄 문구. 유지 옵션이 적용된 행(keepLines 가 있음)은 무엇을 지키는지, 아니면 잃을 수 있는 줄을 보여 준다 */
function lostHtml(lines, keep) {
  if (Array.isArray(keep) && keep.length) {
    const text = keep.map((k) => KEEP_LABEL[k.kind]?.(k.min) ?? k.kind).join(", ");
    return `<br><span class="sub" title="${esc(KEEP_TITLE)}">⚠ ${esc(text)} 유지 조건 적용</span>`;
  }
  if (!Array.isArray(lines) || !lines.length) return "";
  return `<br><span class="sub" title="${esc(LOST_TITLE)}">⚠ ${esc(lines.join(", "))} 포함</span>`;
}

function lossHtml(r) {
  return r.loss ? `<br><span class="sub" title="${esc(LOSS_TITLE)}">⚠ 재설정 시 평균 손해</span>` : "";
}

function potentialRow(r) {
  const meso = r.expectedMeso == null ? "-" : fmtNum(r.expectedMeso);
  const avg = r.avgGain == null ? "-" : signedPct(r.avgGain);
  return `<tr><td class="n">${esc(r.rank)}</td>` +
    `<td>${esc(r.slot)}<br><span class="sub">${esc(r.name)} · Lv.${esc(r.level)}</span>${lostHtml(r.lostLines, r.keepLines)}${lossHtml(r)}</td>` +
    `<td class="nw">${esc(POT_KIND[r.potKind] ?? r.potKind)} ${esc(r.gradeName)}</td><td class="n">${effText(r)}</td>` +
    `<td class="n">${plainPct(r.chance)}</td><td class="n">${meso}</td><td class="n">${avg}</td></tr>`;
}

const potentialTable = (rows) => '<div class="setup-table"><table><thead><tr><th class="n">순위</th><th>부위·이름</th>' +
  '<th>종류·등급</th><th class="n">1억당 증가율</th><th class="n">좋아질 확률</th>' +
  '<th class="n">기대 메소(좋아질 때까지)</th><th class="n">평균 증가율</th>' +
  `</tr></thead><tbody>${rows.map(potentialRow).join("")}</tbody></table></div>`;

function potentialHtml(a, foldId) {
  const title = "<h4>잠재능력 재설정</h4>";
  if (a.potentialReason) return `${title}<p class="muted">${esc(a.potentialReason)}</p>`;
  const rows = a.potential ?? [];
  if (!rows.length) return `${title}<p class="muted">추천할 수 있는 장비가 없습니다. 아래 미확인·제외 목록을 확인하세요.</p>`;
  const rest = rows.slice(TOP);
  const more = rest.length
    ? fold({ id: `${foldId}:potmore`, title: `더 보기 (${rest.length}개)`, cls: "more", body: potentialTable(rest) }) : "";
  const top = rows[0];
  const tile = topTile(top, `${top.slot} · ${top.name}`,
    [`${POT_KIND[top.potKind] ?? top.potKind} ${top.gradeName}`, top.meso == null ? null : `1회 ${fmtNum(top.meso)} 메소`,
      top.expectedMeso == null ? null : `기대 ${fmtNum(top.expectedMeso)} 메소(좋아질 때까지)`].filter(Boolean).join(" · "));
  return `${title}${tile}${potentialTable(rows.slice(0, TOP))}${more}`;
}

function excludedHtml(list, foldId) {
  if (!list.length) return "";
  const sorted = [...list.filter((x) => x.status === "unknown"), ...list.filter((x) => x.status !== "unknown")];
  const items = sorted.map((x) => {
    const label = x.kind === "starforce" ? `${x.slot} · ${x.name} ★${x.star}`
      : x.kind === "potential" ? `${x.slot} · ${x.name} ${POT_KIND[x.potKind] ?? ""}` : x.name;
    const chip = x.status === "unknown" ? "미확인" : "제외";
    return `<li><span><span class="chip">${chip}</span> ${esc(label)}<br><span class="sub">${esc(x.reason)}</span></span></li>`;
  }).join("");
  return fold({ id: `${foldId}:excluded`, title: `미확인·제외 ${list.length}개`, cls: "more", body: `<ul class="list">${items}</ul>` });
}

const NOTE = '<p class="muted">근사값입니다. 상태창 값에 소비 버프가 섞여 있으면 오차가 생기고, 잠재능력의 주스탯·부스탯·공격력/마력 %만 스탯 %로 반영합니다. ' +
  "심볼 스탯은 % 없이 주스탯에 그대로 더하며 아케인·어센틱 포스 효과는 반영하지 않습니다. " +
  "파괴됐을 때 장비 값(대체 비용)은 비용에 포함하지 않았고, 파괴 기대는 횟수만 표시합니다. " +
  "스타포스 표는 실측으로 확인된 (착용 레벨 구간, 성급)만 쓰며, 확인되지 않은 곳은 추천에서 빼고 아래 목록에 이유를 적었습니다. " +
  "스타포스·심볼은 방어율 무시를 바꾸지 않아 보스 방어율과 무관한 증가율입니다(방어율은 잠재능력 방무 계산에만 쓰임). 슈페리얼 장비는 수치가 달라 제외합니다. " +
  "잠재능력 재설정은 장비마다 윗잠·에디를 따로 계산하며, 현재 등급에서는 한 번 돌렸을 때 지금 3줄보다 좋아지는 결과만 채택한다고 봅니다. " +
  "좋아질 확률은 보스 데미지 지표가 오를 확률이고, 기대 메소는 1회 비용 ÷ 그 확률, 평균 증가율은 좋아졌을 때의 평균입니다(평균 손해 행은 기대 메소·평균 증가율을 \"-\"로 둡니다). " +
  "1억당 증가율은 1회 재설정의 기대 증가율(현재 등급은 좋아질 때만 채택, 등급 상승 시엔 결과와 관계없이 채택) ÷ 1회 비용 × 1억입니다. " +
  "레전드리 미만의 기대 메소는 1회 비용 ÷ 1회 좋아질 확률이며, 등급 상승 시 강제 채택은 반영하지 않은 근사입니다. " +
  "레전드리 미만은 1회 등급 상승 확률(천장 반영 평균 시도 수의 역수)로 섞고, 등급이 오르면 옵션과 관계없이 채택한다고 봅니다. " +
  "그래서 등급이 오르는 결과가 지금 3줄보다 나쁘면 1회 기대 증가율과 1억당 증가율이 음수가 될 수 있고, 이런 행은 기대 메소를 -로 두고 ⚠ 재설정 시 평균 손해로 표시하며 순위 아래로 갑니다. " +
  "쿨감·드롭·메소 등 보스 데미지와 무관한 줄은 효과 0으로 계산하므로, 그런 줄이 있는 장비는 ⚠로 표시했고 재설정하면 그 줄을 잃을 수 있습니다. " +
  "\"쿨감·드롭·메소 줄 유지\"를 켜면 현재 등급에서는 결과에 그 종류의 합계가 현재 이상으로 남을 때만 좋아진 것으로 셉니다(등급 상승 결과는 이 옵션과 관계없이 채택). " +
  "주스탯 %는 잠재·에디 %만 쓰므로 잠재 % 줄의 가치는 실제보다 높게, 스타포스 고정치의 가치는 낮게 나올 수 있어 스타포스와 비교할 때 감안하세요. " +
  "최종 스탯은 상태창 값에서 % 미적용 고정치(심볼·하이퍼스탯·유니온 공격대원 효과·어빌리티)를 빼 역산한 근사입니다. " +
  "유니온 점령 효과·아티팩트·챔피언 휘장의 스탯과 잠재·에디 밖의 주스탯 %는 아직 보지 않습니다. " +
  "잠재능력 확률표를 받지 않은 부위·레벨의 장비는 미확인으로 둡니다. " +
  "HEXA는 강화 코어만 위의 HEXA 절에서 입력한 비중으로 따로 계산하며, 다른 표의 증가율과 기준이 달라 바로 비교하지 않습니다.</p>";

/**
 * 카드 본문(옵션 + 표 + 안내). 순수 함수.
 * c = 캐릭터, rules = { starforce, starforceStats, symbol, hexa, hexaEffect }, rawOpts = 저장된 옵션, sfEvents = detectStarforceEvents 결과, foldId = 카드 id
 */
export function upgradeInnerHtml(c, rules, rawOpts, sfEvents, foldId, account = null) {
  if (!hasRules(rules)) return "";
  const opts = normalizeOpts(rawOpts);
  const head = optsHtml(opts);
  let a;
  try { a = analyzeUpgrades(c, rules, opts, sfEvents, account); } catch (err) {
    a = { reason: `강화 효율을 계산하지 못했습니다: ${err.message}` }; // 한 캐릭터의 계산 오류로 화면 전체가 멈추지 않게 한다
  }
  const hexa = hexaSectionHtml(c, rules, foldId); // 직업 미지원·계산 오류와 무관하게 보여 준다
  if (a.reason) return `${head}<p class="muted">${esc(a.reason)}</p>${hexa}`;
  const titles = sfEvents?.titles ?? [];
  const eventNote = titles.length ? `진행 중 스타포스 이벤트 반영: ${titles.join(", ")}` : "진행 중인 스타포스 이벤트가 없어 이벤트 없이 계산했습니다.";
  return head + `<p class="muted">${esc(eventNote)}</p>` + starforceHtml(a.starforce, foldId) + symbolHtml(a.symbol) +
    potentialHtml(a, foldId) + excludedHtml(a.excluded, foldId) + hexa + NOTE;
}

export const PENDING_HTML = '<p class="muted">계산 중…</p>';

/**
 * 캐릭터 탭의 접이식 카드. 기본은 접힘이다. 열린 채 저장된 카드도 페이지를 그릴 때는 계산하지 않고 "계산 중…"만 넣는다
 * (잠재 계산이 캐릭터당 수백 ms라 첫 화면이 멈추지 않게). 내용은 bindUpgrade 가 화면을 그린 뒤 채운다. rules 가 없으면 ""
 * (예전 호출의 c·events·now 인자는 받아도 무시한다. 캐릭터와 이벤트는 bindUpgrade 가 반영한다)
 * videos = 가이드 영상 HTML. bindUpgrade 가 .upgrade-box 안을 통째로 바꾸므로 박스 뒤에 붙인다
 */
export function upgradeCardHtml({ id, charKey, rules, videos = "" }) {
  if (!hasRules(rules)) return "";
  const open = foldState(id, false);
  return foldCard({
    id, title: "강화 효율", meta: "스타포스·심볼·잠재능력 재설정·HEXA",
    body: `<div class="upgrade-box" data-upgrade-char="${esc(charKey)}" data-upgrade-fold="${esc(id)}"${open ? " data-upgrade-pending" : ""}>` +
      `${open ? PENDING_HTML : ""}</div>${videos}`,
  });
}

const bound = new WeakMap();
const generations = new WeakMap(); // root → bind 회차. 다시 bind 하면 이전 회차가 예약한 채우기는 아무것도 하지 않는다

/**
 * 카드 이벤트를 root 에 한 번만 건다 (다시 부르면 이전 리스너를 떼고 새로 건다).
 * charsByGroup: Map(data-upgrade-char 값 → 캐릭터). change: 옵션 저장 후 열려 있는 카드 모두 다시 그림 / toggle: 열 때 내용 채움 / click: HEXA "이 비중 그대로 사용".
 */
export function bindUpgrade(root, charsByGroup, rules, events = null, account = null) {
  if (!root || !hasRules(rules)) return;
  bound.get(root)?.forEach(([type, fn, capture]) => root.removeEventListener(type, fn, capture));
  const gen = (generations.get(root) ?? 0) + 1;
  generations.set(root, gen);
  const alive = () => generations.get(root) === gen;
  const redraw = (box) => {
    const c = charsByGroup.get(box.dataset.upgradeChar);
    box.removeAttribute?.("data-upgrade-pending");
    box.innerHTML = c ? upgradeInnerHtml(c, rules, loadOpts(undefined, nameOf(c)), detectStarforceEvents(events), box.dataset.upgradeFold, account)
      : '<p class="muted">이 캐릭터의 데이터를 찾지 못했습니다.</p>';
  };
  // 열린 채 그려진 카드("계산 중…")는 화면이 먼저 그려진 뒤 이 순서(고른 캐릭터의 카드 먼저, 할 일 화면이 숨어 있어도 같음)대로 하나씩 채우고, 카드 사이마다 브라우저에 양보한다.
  const pending = [...(root.querySelectorAll?.(".upgrade-box[data-upgrade-pending]") ?? [])]
    .sort((a, b) => Number(b.closest?.(".pane.on") != null) - Number(a.closest?.(".pane.on") != null));

  const onChange = (event) => {
    if (handleHexaChange(event, root, charsByGroup, rules)) return; // HEXA 비중: HEXA 절만 다시 그림
    const input = event.target.closest?.("[data-upgrade-opt]");
    const box = input?.closest(".upgrade-box");
    if (!box || !root.contains(box)) return;
    const name = input.dataset.upgradeOpt;
    let only = null; // 이름 있는 캐릭터의 방어율은 그 캐릭터의 열린 카드만 다시 그린다
    if (name === "defense") {
      const owner = nameOf(charsByGroup.get(box.dataset.upgradeChar));
      saveDefense(input.value, undefined, owner);
      only = defenseKey(owner); // 이름이 없으면 null: 공통 키가 바뀌어 모든 카드의 대체값이 달라지므로 전부 다시 그린다
    } else {
      const opts = loadOpts(); // 공통 키 옵션만 (방어율은 공통 값 그대로 다시 저장되어 바뀌지 않는다)
      if (name === "safeguard") {
        opts.safeguard = [...box.querySelectorAll('[data-upgrade-opt="safeguard"]')].filter((x) => x.checked).map((x) => Number(x.value));
      } else opts[name] = input.type === "checkbox" ? input.checked : input.value;
      saveOpts(opts);
    }
    root.querySelectorAll(".upgrade-box").forEach((b) => {
      if (!b.closest("details")?.open) return;
      if (only != null && defenseKey(nameOf(charsByGroup.get(b.dataset.upgradeChar))) !== only) return;
      redraw(b);
    });
  };

  const onToggle = (event) => {
    const details = event.target;
    if (!details.matches?.("details[data-fold]") || !details.open) return;
    // 이 카드의 본문 직계 영역만 찾는다 (fold.js 마크업: details > .fold-b > 본문)
    const box = details.querySelector(":scope > .fold-b > .upgrade-box");
    if (!box) return;
    if (!box.hasAttribute?.("data-upgrade-pending")) { redraw(box); return; }
    // 계산 중인 카드: 아직 순서 목록에 있으면 그 순서를 따른다(페이지를 그릴 때 열린 details 마다 나는 toggle).
    // 목록에서 이미 지나갔으면(그때 닫혀 있었음) 따로 미뤄 채운다.
    if (pending.includes(box)) return;
    setTimeout(() => { if (alive() && box.hasAttribute("data-upgrade-pending") && details.open) redraw(box); }, 0);
  };

  const onClick = (event) => handleHexaClick(event, root, charsByGroup, rules);

  const handlers = [["change", onChange, false], ["click", onClick, false], ["toggle", onToggle, true]];
  handlers.forEach(([type, fn, capture]) => root.addEventListener(type, fn, capture));
  // (옵션 변경 등으로 먼저 채워진 카드는 data-upgrade-pending 이 없어 건너뛴다)
  const fillNext = () => {
    if (!alive()) return;
    const box = pending.shift();
    if (!box) return;
    if (box.hasAttribute?.("data-upgrade-pending") && box.closest?.("details")?.open) redraw(box);
    setTimeout(fillNext, 0);
  };
  if (pending.length) setTimeout(fillNext, 0);
  bound.set(root, handlers);
}
