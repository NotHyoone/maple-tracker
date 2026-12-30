// 화면 조각을 HTML 문자열로 만드는 함수들. 모든 데이터 값은 esc()로 이스케이프합니다.
import { esc, fmtNum, fmtDate, leftBadge, isEndingSoon, sparkPoints } from "./format.js";
import { fold, foldCard, foldState } from "./fold.js";
import {
  PRESET_KEYS, PRESET_LABEL, MODES, powerDays, appliedPresets, loadView, loadSelection, normalizeSelection,
} from "./power.js";
import { availablePresets, pickPreset, diffItems } from "./presets.js";
import { addOptionCoefficients, addOptionScore, addOptionText } from "./calc/addoption.js";
import { guessMainStat } from "./potgoal.js";
import { pointsLineHtml, analysisFoldHtml, analysisCtx } from "./hyperstat.js";
import { upgradeCardHtml } from "./upgrade.js";
import { valuePlaceholder, VALUE_NOTE } from "./eventvalue.js";
import { tiles } from "./tiles.js";
import { challengersCard } from "./challengers.js";
import { videosHtml } from "./guidevideos.js";
import { charViewHtml } from "./charview.js";
import { eventCategories } from "./eventfilter.js";

const GRADE = { 레전드리: "L", 유니크: "U", 에픽: "E", 레어: "R" };
const STAT_ROWS = ["보스 몬스터 데미지", "방어율 무시", "최종 데미지", "크리티컬 데미지", "데미지",
  "스타포스", "아이템 드롭률", "메소 획득량", "추가 경험치 획득"];

const link = (url, text, style = "") =>
  `<a href="${esc(url)}" target="_blank" rel="noopener"${style ? ` style="${style}"` : ""}>${esc(text)}</a>`;

export function badge(ev, now) {
  const b = leftBadge(ev, now);
  return b ? `<span class="chip${b.kind ? " " + b.kind : ""}">${esc(b.text)}</span>` : "";
}

/**
 * estimated를 주면(values와 같은 길이의 true/false) 점마다 원을 그린다: 측정은 채운 원, 계산값(true)은 빈 원.
 * 주지 않으면 기존처럼 마지막 점에만 채운 원을 그린다.
 */
export function sparkline(values, emptyText = "기록이 쌓이면(2일 이상) 그래프가 표시됩니다.", estimated = null) {
  const pts = sparkPoints(values);
  if (!pts) return `<p class="muted">${esc(emptyText)}</p>`;
  const dot = ([x, y], hollow) =>
    `<circle class="${hollow ? "sp-e" : "sp-d"}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3"/>`;
  // sparkPoints가 숫자가 아닌 값을 빼므로 같은 기준으로 표시 배열도 맞춘다
  const flags = Array.isArray(estimated)
    ? values.map((v, i) => [v, estimated[i]]).filter(([v]) => v != null && Number.isFinite(Number(v))).map(([, e]) => !!e)
    : null;
  const dots = flags ? pts.map((p, i) => dot(p, flags[i])).join("") : dot(pts.at(-1), false);
  return `<svg class="spark" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="전투력 추이">` +
    `<polyline class="sp-l" points="${pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(" ")}"/>${dots}</svg>`;
}

const MODE_LABEL = { boss: "보스", hunt: "사냥" };
const POWER_NOTE = "수집한 날의 프리셋 번호로 날을 나눕니다. 번호가 없는 예전 기록은 수집 때 config 기준으로 구분한 값을 쓰고, " +
  "보스의 기본 선택은 config.toml의 보스 프리셋입니다(없으면 모두 확인 안 함). 계산값은 보스 선택이 기본값과 같을 때만 보입니다.";

const monthDay = (date) => `${esc(String(date ?? "").slice(5, 7))}.${esc(String(date ?? "").slice(8, 10))}`;

// 전투력 헤드라인: 선택한 모드의 가장 최근 값과 날짜·종류. 값이 하나도 없으면 현재 상태창 전투력을 "(세팅 미확인)"으로 표시
function powerHeadline(st, days) {
  const last = days.at(-1);
  const note = last ? `${monthDay(last.date)} ${last.estimated ? "계산" : "측정"}` : "세팅 미확인";
  return `<div><span>전투력</span><b>${fmtNum(last ? last.value : st["전투력"])} <span class="pw-note">(${note})</span></b></div>`;
}

function powerViewToggle(view) {
  return '<div class="power-seg" role="group" aria-label="전투력 세팅 기준">' + MODES.map((mode) =>
    `<button type="button" data-power-view="${mode}" class="${mode === view ? "on" : ""}" aria-pressed="${mode === view}">` +
    `${MODE_LABEL[mode]}</button>`).join("") + "</div>";
}

// 전투력 추이 영역: 선택한 모드의 날(측정값, 보스는 계산값 포함)만 그리고, 하나도 없으면 전체 기록을 그린다.
function powerTrendSection(hist, days, view) {
  const label = MODE_LABEL[view];
  if (days.length) {
    return `<h3>전투력 추이 <span class="sub">${label} 세팅 기준</span></h3>` +
      sparkline(days.map((d) => d.value), `${label} 세팅 기록이 2일 이상 쌓이면 그래프가 표시됩니다.`, days.map((d) => d.estimated)) +
      (days.some((d) => d.estimated)
        ? '<p class="muted">빈 점은 계산값(추정)입니다. 사냥 세팅으로 끝난 날의 보스 전투력을 계산했습니다.</p>' : "");
  }
  const classified = hist.some((h) => h && typeof h === "object" && ("presets" in h || "boss_combat_power" in h));
  return "<h3>전투력 추이</h3>" + sparkline(hist.map((h) => h.combat_power)) +
    (classified ? `<p class="muted">${label} 세팅으로 구분된 기록이 없어 전체 기록을 표시합니다.</p>` : "");
}

// "프리셋 설정" 접기 영역: 보스·사냥 각각 장비·어빌리티·하이퍼스탯 번호(확인 안 함, 1~3)와 지금 적용 중인 번호
function powerPresetsHtml(c, state) {
  const id = `char:${c.basic?.character_name}:power`;
  const open = typeof state.open === "boolean" ? state.open : foldState(id, false);
  const selection = normalizeSelection(state.selection, c.boss_presets);
  const applied = appliedPresets(c);
  const appliedText = PRESET_KEYS.filter((k) => applied[k] != null).map((k) => `${PRESET_LABEL[k]} ${applied[k]}`).join(" · ");
  const select = (mode, key) => {
    const options = [["", "확인 안 함"], ...[1, 2, 3].map((n) => [n, n])].map(([value, text]) =>
      `<option value="${value}"${value === (selection[mode][key] ?? "") ? " selected" : ""}>${text}</option>`).join("");
    return `<label>${PRESET_LABEL[key]} <select data-power-mode="${mode}" data-power-key="${key}" ` +
      `aria-label="${MODE_LABEL[mode]} ${PRESET_LABEL[key]} 프리셋">${options}</select></label>`;
  };
  const rows = MODES.map((mode) =>
    `<div class="power-row"><b>${MODE_LABEL[mode]}</b>${PRESET_KEYS.map((key) => select(mode, key)).join("")}</div>`).join("");
  return `<details class="fold power-presets" data-fold="${esc(id)}" data-power-presets${open ? " open" : ""}>` +
    '<summary><span class="fold-t">프리셋 설정</span></summary><div class="fold-b">' +
    `<p class="muted">지금 적용 중: ${appliedText ? esc(appliedText) : "알 수 없음"}</p>${rows}` +
    '<div class="row"><button type="button" class="btn small" data-power-reset>기본값으로</button></div>' +
    `<p class="muted">${esc(POWER_NOTE)}</p></div></details>`;
}

const DEFAULT_ANALYSIS = { hexa_avg: 0, starforce_avg: 0, exp_per_day: null };

/**
 * 첫 카드(.card[data-power-card]) 안쪽 HTML. state = { view, selection, open }을 주지 않으면 저장소에서 읽는다
 * (bindPower가 카드를 다시 그릴 때는 메모리 상태를 넘긴다)
 */
export function heroInnerHtml(c, guide, state = null) {
  const a = guide?.analysis || DEFAULT_ANALYSIS;
  const b = c.basic, st = c.stat || {};
  const rate = Number(b.character_exp_rate) || 0;
  const hist = c.history || [];
  const s = state ?? { view: loadView(), selection: loadSelection(c) };
  const view = s.view === "hunt" ? "hunt" : "boss";
  const { days } = powerDays(hist, s.selection, c.boss_presets, view);
  return `<div class="hero">
<img src="${esc(b.character_image)}" alt="">
<div><div class="name">${esc(b.character_name)}</div>
<div class="sub">${esc(b.world_name)} · ${esc(b.character_class)} · ${esc(b.character_guild_name || "길드 없음")}</div>
<div><b>Lv.${esc(b.character_level)}</b> <span class="sub">${rate.toFixed(3)}%</span></div>
<div class="bar"><i style="width:${Math.min(rate, 100).toFixed(1)}%"></i></div></div></div>
${powerViewToggle(view)}
<div class="kv">
${powerHeadline(st, days)}
<div><span>유니온</span><b>${esc(a.union_level || "-")}</b></div>
<div><span>하루 평균 경험치</span><b>${a.exp_per_day != null ? a.exp_per_day.toFixed(2) + "%" : "기록 중"}</b></div>
<div><span>다음 레벨까지</span><b>${a.days_to_next ? `약 ${Math.round(a.days_to_next)}일` : "-"}</b></div>
<div><span>아케인 / 어센틱 포스</span><b>${esc(st["아케인포스"] ?? "-")} / ${esc(st["어센틱포스"] ?? "-")}</b></div>
<div><span>무릉도장</span><b>${esc(c.dojang?.dojang_best_floor || "-")}층</b></div>
</div>
${powerTrendSection(hist, days, view)}
${powerPresetsHtml(c, s)}`;
}

function heroCard(c, guide, group) {
  return `<div class="card" data-power-card="${esc(group)}">${heroInnerHtml(c, guide)}</div>`;
}

// group 을 주면 보상 가치 타일의 빈 자리를 둔다(bindEventValue 가 화면을 그린 뒤 채움). 없으면 예전 출력 그대로
function guideCard(guide, eventsById, now, prefix, group = null, videos = "") {
  const todos = guide?.analysis?.inner_todo;
  const inner = Array.isArray(todos) && todos.length
    ? `<h3>내실 할 일</h3><ul class="list">${todos.map((todo) => `<li>${esc(todo)}</li>`).join("")}</ul>` : "";
  let hasValue = false;
  const recs = (guide?.recommendations || []).slice(0, 8).map((r) => {
    const ev = eventsById.get(r.notice_id) || {};
    const slot = valuePlaceholder(group, r.notice_id, ev.rewards);
    if (slot) hasValue = true;
    return `<div class="rec"><span class="score">${"★".repeat(Math.min(r.score, 5))}</span> ${badge(ev, now)} ` +
      `<span class="chip">${esc(r.category)}</span><br>${link(r.url, r.title)}<p>${esc(r.reason)}</p>` +
      (r.rewards?.length ? `<p>🎁 ${esc(r.rewards.join(" · "))}</p>` : "") + slot + "</div>";
  });
  const valueNote = hasValue ? `<p class="muted">${esc(VALUE_NOTE)}</p>` : "";
  const more = recs.length > 4 ? fold({ id: `${prefix}:recs-more`, title: `추천 ${recs.length - 3}개 더 보기`, body: recs.slice(3).join("") }) : "";
  const body = recs.length ? recs.slice(0, more ? 3 : recs.length).join("") + more
    : '<p class="muted">지금 이 캐릭터에게 특별히 필요한 이벤트가 없습니다.</p>';
  return foldCard({ id: `${prefix}:guide`, title: "이벤트로 성장하기", open: true, body: inner + body + valueNote + videos });
}

function statCard(st, id) {
  const body = '<ul class="list">' +
    STAT_ROWS.map((k) => `<li><span>${esc(k)}</span><span class="r">${esc(st[k] ?? "-")}</span></li>`).join("") +
    "</ul>";
  return foldCard({ id, title: "주요 스탯", meta: `${STAT_ROWS.length}개`, body });
}

function hexaCard(hexa, a, id, videos = "") {
  if (!hexa?.length) return "";
  const body = '<ul class="list">' +
    hexa.map((h) => `<li><span>${esc(h.hexa_core_name)}<br><span class="sub">${esc(h.hexa_core_type)}</span></span>` +
      `<span class="r">Lv.${esc(h.hexa_core_level)}/30</span></li>`).join("") + "</ul>" + videos;
  return foldCard({ id, title: "HEXA 코어", meta: `평균 Lv.${a.hexa_avg.toFixed(1)} · ${hexa.length}개`, body });
}

function symbolCard(sym, id, videos = "") {
  if (!sym?.length) return "";
  const body = '<ul class="list">' + sym.map((s) => {
    const growth = s.symbol_require_growth_count ? ` (${esc(s.symbol_growth_count)}/${esc(s.symbol_require_growth_count)})` : "";
    return `<li><span>${esc(s.symbol_name)}</span><span class="r">Lv.${esc(s.symbol_level)}${growth}</span></li>`;
  }).join("") + "</ul>" + videos;
  return foldCard({ id, title: "심볼", meta: `${sym.length}개`, body });
}

function presetCard({ id, title, meta, group, presets, current, renderBody, fallback = "", footer = "" }) {
  const numbers = availablePresets(presets);
  if (!numbers.length) return fallback ? foldCard({ id, title, meta, body: fallback + footer }) : "";
  const selected = numbers.includes(Number(current)) ? Number(current) : numbers[0];
  const buttons = numbers.map((no) => `<button type="button" data-p="${no}"` +
    ` class="${no === selected ? "on" : ""}" aria-pressed="${no === selected}">${no}` +
    `${no === Number(current) ? ' <span class="sub">적용 중</span>' : ""}</button>`).join("");
  const bodies = numbers.map((no) => `<div class="preset-body" data-p="${no}"${no === selected ? "" : " hidden"}>` +
    renderBody(pickPreset(presets, no), no) + "</div>").join("");
  const body = '<div class="preset-heading">' +
    `<div class="presets" data-group="${esc(group)}" role="group" aria-label="프리셋"><span class="sub">프리셋</span>${buttons}</div>` +
    `</div>${bodies}${footer}`;
  return foldCard({ id, title, meta, body, presetGroup: group });
}

// 환산값: 소수 첫째 자리까지, 정수면 소수 없이. 1만 미만 정수는 기존 포맷 함수를 쓴다.
const fmtScore = (v) => Number.isInteger(v) && Math.abs(v) < 1e4 ? fmtNum(v) :
  v.toLocaleString("ko-KR", { maximumFractionDigits: 1 });

function addOptionLine(it, coef) {
  const text = addOptionText(it.add_option, coef);
  if (!text) return "";
  const score = addOptionScore(it.add_option, coef);
  return `<br><span class="sub">추옵 ${esc(text)}${score == null ? "" : ` <span class="nw">(환산 ${esc(fmtScore(score))})</span>`}</span>`;
}

function itemTable(items, changed = new Set(), coef = null) {
  const rows = items.map((it) => {
    const pot = it.potential_option_grade || "", add = it.additional_potential_option_grade || "";
    const opts = [it.potential_option_1, it.potential_option_2, it.potential_option_3].filter(Boolean).join(" / ");
    const sf = String(it.starforce || "0") !== "0" ? `★${esc(it.starforce)}` : "";
    const lv = it.item_level ? `<span class="sub">Lv.${esc(it.item_level)} · </span>` : "";
    return `<tr${changed.has(it.item_equipment_slot) ? ' class="diff"' : ""}><td><img src="${esc(it.item_icon)}" alt=""></td>` +
      `<td>${esc(it.item_name)}<br>${lv}<span class="sub">${esc(opts)}</span>${addOptionLine(it, coef)}</td>` +
      `<td class="r">${sf}<br><span class="g-${esc(pot)}">${GRADE[pot] || ""}</span> <span class="g-${esc(add)}">${GRADE[add] || ""}</span></td></tr>`;
  }).join("");
  return `<table><caption class="sr">장비 표. 열: 아이콘, 이름·레벨·옵션, 스타포스와 잠재·에디셔널 등급</caption>${rows}</table>`;
}

const hasAddOption = (c) => [c.item, ...(c.item_presets || [])].some((items) =>
  Array.isArray(items) && items.some((it) => addOptionText(it?.add_option, null)));

function itemCard(c, a, group, id, addOptionRules, videos = "") {
  const coef = addOptionCoefficients(addOptionRules, c.basic?.character_class, guessMainStat(c));
  const base = availablePresets(c.item_presets).includes(Number(c.item_preset_no)) ?
    pickPreset(c.item_presets, c.item_preset_no) : c.item || [];
  return presetCard({ id, title: "장비", meta: `평균 ${a.starforce_avg.toFixed(1)}성`, group,
    presets: c.item_presets, current: c.item_preset_no, renderBody: (items) => itemTable(items, diffItems(base, items), coef),
    fallback: c.item?.length ? itemTable(c.item, new Set(), coef) : "",
    footer: '<p class="muted">오른쪽 글자: 잠재 / 에디셔널 등급 (L 레전드리 · U 유니크 · E 에픽 · R 레어)</p>' +
      (hasAddOption(c) ? '<p class="muted">추옵 환산은 주스탯 기준 커뮤니티 계산식이며, 보스 데미지·데미지와 부스탯은 넣지 않았습니다.</p>' : "") + videos });
}

function abilityCard(ability, group, id, videos = "") {
  if (!ability) return "";
  const body = (value) => `<p class="g-${esc(value.grade)}">${esc(value.grade)}</p><ul class="list">` +
    (value.lines || []).map((line) => `<li>${esc(line)}</li>`).join("") + "</ul>";
  const grade = pickPreset(ability.presets, ability.preset_no)?.grade || ability.grade;
  return presetCard({ id, title: "어빌리티", meta: esc(grade), group, presets: ability.presets,
    current: ability.preset_no, renderBody: body, fallback: ability.grade || ability.lines?.length ? body(ability) : "", footer: videos });
}

// analysis = { c, rules, charKey }. rules 가 없으면(null) 포인트 줄·분석 없이 예전과 같은 화면
function hyperStatCard(hyper, group, id, analysis = null, videos = "") {
  if (!hyper) return "";
  const current = Number(hyper.preset_no);
  const meta = [1, 2, 3].includes(current) ? `프리셋 ${current} 적용 중` : "";
  const rules = analysis?.rules;
  return presetCard({ id, title: "하이퍼스탯", meta, group, presets: hyper.presets, current,
    renderBody: (stats, no) => (rules ? pointsLineHtml(stats, hyper.remain_points?.[no - 1], rules) : "") +
      '<ul class="list">' + stats.map((stat) =>
        `<li><span>${esc(stat.stat_type)}<br><span class="sub">${esc(stat.stat_increase)}</span></span>` +
        `<span class="r">Lv.${esc(stat.stat_level)}</span></li>`).join("") + "</ul>" +
      (rules ? analysisFoldHtml({ foldId: `${id}:analysis:${no}`, charKey: analysis.charKey, no,
        ctx: analysisCtx(analysis.c, no, rules) }) : ""), footer: videos });
}

function summaryRows(rows) {
  return rows.length ? '<ul class="list">' +
    rows.map(([label, value]) => `<li><span>${esc(label)}</span><span class="r">${esc(value)}</span></li>`).join("") + "</ul>" : "";
}

function innerGrowthCard(c, id, videos = "") {
  const rows = [];
  const labels = { charisma: "카리스마", sensibility: "감성", insight: "통찰력", willingness: "의지", handicraft: "손재주", charm: "매력" };
  for (const [key, label] of Object.entries(labels)) {
    if (c.propensity?.[key] != null) rows.push([label, `Lv.${c.propensity[key]}`]);
  }
  for (const skill of c.link_skill?.skills || []) rows.push([skill.name, `Lv.${skill.level ?? "-"}`]);
  if (c.link_skill?.own?.name) rows.push([`자신의 링크 · ${c.link_skill.own.name}`, `Lv.${c.link_skill.own.level ?? "-"}`]);
  const cores = c.vmatrix?.cores || [];
  if (cores.length) {
    rows.push(["V매트릭스", `코어 ${cores.length}개`]);
    for (const core of [...cores].sort((a, b) => Number(b.level) - Number(a.level)).slice(0, 5)) {
      rows.push([core.name, `Lv.${core.level ?? "-"}`]);
    }
  }
  for (const stat of c.other_stat || []) {
    if (stat.stats?.length) rows.push([stat.type, stat.stats.join(" · ")]);
  }
  return rows.length ? foldCard({ id, title: "내실", meta: `${rows.length}개 항목`, body: summaryRows(rows) + videos }) : "";
}

export function accountCard(account) {
  if (!account) return "";
  const rows = [], union = account.union || {};
  if (union.level != null || union.grade) rows.push(["유니온", `Lv.${union.level ?? "-"} · ${union.grade || "-"}`]);
  if (union.artifact_level != null) rows.push(["아티팩트", `Lv.${union.artifact_level}`]);
  const achievement = account.achievement || {};
  if (achievement.count != null) rows.push(["업적", `달성 ${achievement.count}개`]);
  const groups = [
    ["raider", "공격대 효과", account.union_raider?.stats],
    ["occupied", "점령 효과", account.union_raider?.occupied],
    ["artifact", "아티팩트 효과", account.union_artifact?.effects?.map((e) => `${e.name ?? ""} · Lv.${e.level ?? "-"}`)],
    ["champion", "챔피언", account.union_champion?.champions?.map((c) => [c.name, c.grade, c.class].filter(Boolean).join(" · "))],
    ["badge", "휘장 효과", account.union_champion?.badge],
  ];
  const details = groups.filter(([, , values]) => values?.length).map(([id, title, values]) => fold({
    id: `acct:${id}`, title: `${title} (${values.length})`,
    body: '<ul class="list">' + values.map((value) => `<li>${esc(value)}</li>`).join("") + "</ul>",
  })).join("");
  return rows.length || details ? `<div class="card"><h2>계정 공통 내실</h2>${summaryRows(rows)}${details}</div>` : "";
}

export function characterPane(c, guide, eventsById, now, group = JSON.stringify([c.basic.world_name, c.basic.character_name]), addOptionRules = null, hyperRules = null, rules = null, events = null, observed = null) {
  const a = guide?.analysis || DEFAULT_ANALYSIS;
  const prefix = `char:${c.basic.character_name}`;
  const errors = c.errors?.length ? `<p class="muted">일부 정보 조회 실패: ${esc(c.errors.join("; ").slice(0, 300))}</p>` : "";
  // 카드별 가이드 영상(목록에 없으면 빈 문자열이라 화면은 그대로다)
  const video = (topic) => videosHtml(rules?.guideVideos, topic, c.basic.character_class, now);
  const todo = challengersCard(c, rules?.challengers, now, undefined, rules?.level, observed, video("challengers")) +
    guideCard(guide, eventsById, now, prefix, group, video("event")) +
    upgradeCardHtml({ id: `${prefix}:upgrade`, charKey: group, c, rules, events, now, videos: video("upgrade") });
  const spec = statCard(c.stat || {}, `${prefix}:stat`) +
    itemCard(c, a, `${group}:item`, `${prefix}:item`, addOptionRules, video("item")) +
    hexaCard(c.hexamatrix, a, `${prefix}:hexa`, video("hexa")) + symbolCard(c.symbol, `${prefix}:symbol`, video("symbol")) +
    abilityCard(c.ability, `${group}:ability`, `${prefix}:ability`, video("ability")) +
    hyperStatCard(c.hyper_stat, `${group}:hyper`, `${prefix}:hyper`, { c, rules: hyperRules, charKey: group }, video("hyper")) +
    innerGrowthCard(c, `${prefix}:inner`, video("inner"));
  // col-side·col-main: PC 넓은 화면(style.css의 min-width:1100px)에서 2단으로 나누는 래퍼. 모바일에서는 스타일이 없어 순서대로 놓인다
  return '<div class="col-side">' + heroCard(c, guide, group) + errors + '</div><div class="col-main">' +
    charViewHtml({ todo, spec }) + "</div>";
}

const REWARD_AREAS = [["hexa", "HEXA"], ["potential", "잠재능력"], ["starforce", "스타포스"], ["symbol", "심볼"],
  ["exp", "경험치"], ["meso", "메소"], ["cash", "꾸미기"], ["etc", "기타"]];

// 수량: 확정이면 " ×n", 여러 줄에서 다른 수량(단계별)이면 " 3·2개(단계별)", 모르면 빈 문자열 (이스케이프는 tiles 가 한다)
function rewardCountText(r) {
  if (Number.isInteger(r.count) && r.count > 0) return ` ×${r.count.toLocaleString("ko-KR")}`;
  const steps = Array.isArray(r.counts) ? r.counts.filter((c) => Number.isInteger(c) && c > 0) : [];
  return steps.length > 1 ? ` ${steps.map((c) => c.toLocaleString("ko-KR")).join("·")}개(단계별)` : "";
}

// 보상을 분야별로 묶는다(REWARD_AREAS 순서, 보상이 있는 분야만). 구조화 필드가 없거나 깨진 값은 건너뛴다.
function rewardGroups(rewards) {
  if (!Array.isArray(rewards)) return [];
  return REWARD_AREAS.map(([area, label]) => ({
    label,
    names: rewards.filter((r) => r && typeof r.name === "string" && r.name && r.area === area)
      .map((r) => r.name + rewardCountText(r)),
  })).filter((g) => g.names.length);
}

// 보상 분야별 타일: 제목 = 분야, 값 = 첫 보상(이름 + 확인된 수량), 보상이 더 있으면 보조 줄에 "외 n종: 나머지".
function rewardGroupsHtml(groups) {
  return tiles(groups.map(({ label, names }) =>
    ({ label, value: names[0], note: names.length > 1 ? `외 ${names.length - 1}종: ${names.slice(1).join(" · ")}` : "" })));
}

// 이벤트 카드의 보상 접기(기본 접힘). 펼침 상태는 저장하지 않으므로 data-fold 를 붙이지 않는다
function rewardFoldHtml(groups, body) {
  if (!body) return "";
  const summary = groups.map((g) => g.label).join(" · ");
  return '<details class="fold ev-rw"><summary><span class="fold-t">보상 보기</span>' +
    `${summary ? ` <span class="fold-m">${esc(summary)}</span>` : ""}</summary><div class="fold-b">${body}</div></details>`;
}

function conditionText(c) {
  if (!c || typeof c !== "object") return "";
  const parts = [];
  if (c.pcroom === true) parts.push("프리미엄 PC방");
  if (Array.isArray(c.worlds)) parts.push(...c.worlds.filter((w) => typeof w === "string" && w).map((w) => `${w} 월드`));
  const lo = Number.isFinite(c.level_min) ? c.level_min : null;
  const hi = Number.isFinite(c.level_max) ? c.level_max : null;
  if (lo != null && hi != null) parts.push(`Lv.${lo}~${hi}`);
  else if (lo != null) parts.push(`Lv.${lo} 이상`);
  else if (hi != null) parts.push(`Lv.${hi} 이하`);
  return parts.length ? `조건: ${parts.join(" · ")}` : "";
}

export function eventCard(ev, now) {
  const typeChip = ev.type && typeof ev.type.name === "string" && ev.type.name ? `<span class="chip">${esc(ev.type.name)}</span>` : "";
  const categories = eventCategories(ev);
  const chips = categories.map((n) => `<span class="chip">${esc(n)}</span>`).join("");
  const hasRewards = Array.isArray(ev.rewards) && ev.rewards.length > 0;
  // 사전에 맞은 보상이 있으면 영역별로 묶어 보여 주고, 없으면 예전처럼 본문에서 뽑은 줄을 보여 준다
  const hl = hasRewards ? [] : (ev.highlights || []).map((h) => `<li>${esc(h)}</li>`);
  const thumb = ev.thumbnail_url ? `<img src="${esc(ev.thumbnail_url)}" alt="" loading="lazy">` : "";
  const cond = conditionText(ev.conditions);
  const otherCount = Number.isInteger(ev.other_rewards) && ev.other_rewards > 0 ? `<div class="sub">기타 보상 ${esc(ev.other_rewards)}개</div>` : "";
  const poor = ev.text_poor === true ? '<div class="sub">본문이 이미지라 공지에서 확인</div>' : "";
  const noTarget = Array.isArray(ev.eligible_characters) && ev.eligible_characters.length === 0
    ? `<div class="sub err">대상 캐릭터 없음${ev.ineligible_reason ? ` (${esc(ev.ineligible_reason)})` : ""}</div>` : "";
  const groups = rewardGroups(ev.rewards);
  const rewardBody = rewardGroupsHtml(groups) + otherCount + (hl.length ? `<ul class="hl">${hl.join("")}</ul>` : "");
  // data-ev-cats: 이벤트 탭 분류 필터(eventfilter.js)가 읽는다
  return `<div class="card ev" data-ev-cats="${esc(JSON.stringify(categories))}">${thumb}<div>${link(ev.url, ev.title)}` +
    `<div class="sub">${fmtDate(ev.date_event_start)} ~ ${fmtDate(ev.date_event_end)}</div>` +
    `<div class="chips">${badge(ev, now)}${typeChip}${chips}</div>` +
    (cond ? `<div class="sub">${esc(cond)}</div>` : "") + noTarget + poor +
    `</div>${rewardFoldHtml(groups, rewardBody)}</div>`;
}

export function endingSoonCard(events, now) {
  const ending = events.filter((ev) => isEndingSoon(ev, now));
  if (!ending.length) return "";
  return `<div class="card span-all"><h2>곧 끝나는 이벤트</h2><ul class="list">` +
    ending.map((ev) => `<li>${link(ev.url, ev.title, "color:inherit")}<span class="r">${badge(ev, now)}</span></li>`).join("") +
    "</ul></div>";
}

export function rosterCard(roster) {
  if (!roster?.length) return "";
  const rows = [...roster].sort((a, b) => Number(b.character_level || 0) - Number(a.character_level || 0))
    .map((r) => `<li><span>${esc(r.character_name)} <span class="sub">${esc(r.world_name)} · ${esc(r.character_class)}</span></span>` +
      `<span class="r">Lv.${esc(r.character_level)}</span></li>`);
  const more = rows.length > 10 ? fold({ id: "acct:roster-more", title: `전체 ${rows.length}명 보기`, body: `<ul class="list">${rows.slice(10).join("")}</ul>` }) : "";
  return `<div class="card"><h2>내 계정 캐릭터 <span class="sub">${roster.length}명</span></h2><ul class="list">${rows.slice(0, 10).join("")}</ul>${more}</div>`;
}

export function updatesCard(updates) {
  if (!updates?.length) return "";
  const body = '<ul class="list">' +
    updates.map((u) => `<li>${link(u.url, u.title, "color:inherit")}<span class="r">${fmtDate(u.date)}</span></li>`).join("") +
    "</ul>";
  return foldCard({ id: "acct:updates", title: "업데이트 공지", body });
}

/** 계정·설정 탭: 소제목 아래 카드 묶음. 카드가 하나도 없는 묶음은 소제목도 만들지 않는다 */
export function moreTabHtml(accountCards, settingCards) {
  const group = (title, cards) => {
    const body = cards.join("");
    return body ? `<h2 class="grp span-all">${title}</h2>${body}` : "";
  };
  return group("계정", accountCards) + group("소식·설정", settingCards) + '<p class="muted">Data based on NEXON Open API</p>';
}

export function backupCard(storageOk) {
  const body = `<p class="muted">목표·시세 같은 설정은 이 기기의 브라우저에만 저장됩니다. 다른 기기로 옮기거나 브라우저 데이터를 지우기 전에 내보내 두세요.</p>
${storageOk ? "" : '<p class="err">이 브라우저에서는 저장이 차단되어 있어(사생활 보호 모드 등) 설정이 유지되지 않습니다.</p>'}
<div class="row"><button class="btn" id="export-btn">내보내기</button>
<label class="btn" for="import-file">가져오기</label><input type="file" id="import-file" accept="application/json,.json" class="sr"></div>
<p class="muted" id="backup-msg" role="status"></p>`;
  const meta = storageOk ? "" : '<span class="err">저장 차단됨</span>';
  return foldCard({ id: "acct:backup", title: "내 설정 백업", meta, open: !storageOk, body });
}
