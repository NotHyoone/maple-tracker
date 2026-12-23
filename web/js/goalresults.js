// 목표별 계산 + 표시: 목표 하나를 카드에 넣을 결과({ html, steps, meso 등 })로 바꿉니다. DOM은 쓰지 않고, 저장소는 접기 상태만 읽습니다.
import { esc, fmtNum, fmtInt } from "./format.js";
import { fold } from "./fold.js";
import { tiles } from "./tiles.js";
import { buildExpTable, remainingExp, dailyExpGain } from "./calc/level.js";
import { symbolGoal, daysFor } from "./calc/symbol.js";
import { hexaGoal, withSlots } from "./calc/hexa.js";
import { starforceResult } from "./sfgoal.js";
import { potentialResult, potentialItems, guessMainStat } from "./potgoal.js";
import { setupPlan } from "./calc/setup.js";
import { levelSteps, symbolSteps, hexaSteps, setupSteps } from "./roadmap.js";
import { KINDS } from "./calc/potential.js";
import { fragmentsToMeso } from "./calc/prices.js";

function rangeText(levels) {
  if (!levels.length) return "";
  const parts = [];
  let s = levels[0], p = levels[0];
  for (const l of [...levels.slice(1), null]) {
    if (l === p + 1) { p = l; continue; }
    parts.push(s === p ? `${s}` : `${s}~${p}`);
    s = p = l;
  }
  return parts.join(", ");
}

function levelResult(goal, c, ctx) {
  const b = c.basic;
  const table = buildExpTable(ctx.rules.level, ctx.observed);
  const r = remainingExp({ level: b.character_level, exp: b.character_exp }, goal.target, table);
  const steps = levelSteps({ level: b.character_level, exp: b.character_exp }, goal.target, table);
  const head = `Lv.${esc(b.character_level)} (${Number(b.character_exp_rate).toFixed(2)}%) → <b>Lv.${esc(goal.target)}</b>`;
  if (Number(goal.target) <= b.character_level) return { steps, html: `${head}<p class="good">달성했습니다 🎉</p>` };
  if (r.remaining == null) {
    return { steps, html: `${head}<p class="muted">필요 경험치를 아직 모르는 레벨이 있어 계산할 수 없습니다: Lv.${esc(rangeText(r.missing))}</p>` };
  }
  const perDay = dailyExpGain(c.history, table);
  const days = perDay > 0 ? Math.ceil(r.remaining / perDay) : null;
  return { steps, html: head + tiles([
    { label: "남은 경험치", value: fmtNum(r.remaining) },
    { label: "최근 하루 평균", value: perDay != null ? fmtNum(perDay) : "기록 중" },
    { label: "예상 기간", value: days != null ? `약 ${days}일` : "-" },
  ]) +
    (r.approx ? '<p class="muted">일부 레벨은 실측 근사값(오차 0.01% 이하)으로 계산했습니다.</p>' : "") +
    (perDay == null ? '<p class="muted">예상 기간은 이틀 이상 기록이 쌓이면 표시됩니다.</p>' : "") };
}

function hexaResult(goal, c, ctx) {
  const all = withSlots(c.hexamatrix || []);
  const cores = goal.core === "*" ? all : all.filter((h) => h.hexa_core_name === goal.core);
  if (!cores.length) return { steps: [], html: '<p class="muted">해당 HEXA 코어가 없습니다. (6차 전직 전이거나 코어 이름이 바뀌었을 수 있습니다)</p>' };
  const g = hexaGoal(ctx.rules.hexa, cores, goal.target);
  const head = `${esc(goal.core === "*" ? "모든 코어" : goal.core)} → <b>Lv.${esc(goal.target)}</b>`;
  if (!g.rows.length) return { steps: [], html: `${head}<p class="good">달성했습니다 🎉</p>` };
  const list = '<ul class="list">' + g.rows.map((r) =>
    `<li><span>${esc(r.name)}<br><span class="sub">${esc(r.type)}</span></span><span class="r">Lv.${r.from} → ${esc(goal.target)}` +
    (r.cost ? `<br>솔 에르다 ${fmtInt(r.cost.sol_erda)} · 조각 ${fmtInt(r.cost.fragment)}` : '<br><span class="sub">재료표 미확인</span>') + "</span></li>").join("") + "</ul>";
  const kv = (t) => tiles([{ label: "솔 에르다", value: `${fmtInt(t.sol_erda)}개` }, { label: "솔 에르다 조각", value: `${fmtInt(t.fragment)}개` }]);
  let total;
  if (g.total) total = kv(g.total);
  else if (g.partial) total = '<p class="muted">재료표가 있는 코어만 합친 값입니다.</p>' + kv(g.partial) +
    `<p class="muted">재료표를 확인하지 못한 코어 ${g.rows.filter((r) => !r.cost).length}개(아래 목록에서 재료가 비어 있는 코어)는 빠져 있습니다.</p>`;
  else total = `<p class="muted">재료표를 아직 확인하지 못해(${esc(g.unknownTypes.join(", "))}) 필요 재료를 계산할 수 없습니다. 패치로 요구량이 여러 번 바뀌어 확인된 최신 표만 넣고 있습니다.</p>`;
  const src = g.sources.length ? `<p class="muted">재료표 출처: ${esc(g.sources.join(" / "))}</p>` : "";
  // 솔 에르다는 거래 불가 → 조각만 메소로 환산
  const frag = (g.total || g.partial)?.fragment ?? null;
  return {
    html: head + total + list + src,
    steps: hexaSteps(g.rows, goal.target),
    hasMeso: frag != null,
    meso: fragmentsToMeso(frag, ctx.prices),
    partial: !g.total,
    needPrice: frag != null && !ctx.prices.fragment,
    mesoLabel: "조각 구매 메소",
  };
}

function symbolResult(goal, c, ctx) {
  const syms = (c.symbol || []).filter((s) => goal.symbol === "*" ? true : s.symbol_name === goal.symbol);
  const rows = syms.map((s) => ({ s, r: symbolGoal(ctx.rules.symbol, s, goal.target) })).filter((x) => !x.r.done);
  const head = `${esc(goal.symbol === "*" ? "모든 심볼" : goal.symbol)} → <b>Lv.${esc(goal.target)}</b> <span class="sub">(최대 레벨을 넘으면 최대까지)</span>`;
  if (!rows.length) return { steps: [], html: `${head}<p class="good">달성했습니다 🎉</p>` };
  // 하루 획득량: 직접 입력값 > 공식 일일 퀘스트 지급량
  const dailyOf = (r) => Number(goal.perDay) || ctx.rules.symbol?.kinds?.[r.kind]?.daily?.[r.region] || 0;
  const list = '<ul class="list">' + rows.map(({ s, r }) => {
    const days = daysFor(r.growth, dailyOf(r));
    return `<li><span>${esc(r.region || s.symbol_name)}<br><span class="sub">${esc(r.kind)} Lv.${esc(s.symbol_level)}</span></span><span class="r">` +
      (r.growth == null ? "성장치표 미확인" : `성장치 ${fmtInt(r.growth)} 더 필요${days != null ? `<br>약 ${days}일` : ""}`) +
      (r.meso != null ? `<br>${fmtNum(r.meso)} 메소` : "") + "</span></li>";
  }).join("") + "</ul>";
  const known = rows.filter((x) => x.r.growth != null);
  const totalGrowth = known.reduce((a, x) => a + x.r.growth, 0);
  const mesoUnknown = rows.some((x) => x.r.meso == null);
  const mesoKnown = rows.filter((x) => x.r.meso != null);
  const html = head + tiles([
    { label: "더 모아야 할 성장치 합계", value: fmtInt(totalGrowth) },
    { label: "강화 메소", value: mesoUnknown ? "비용표 미확인" : `${fmtNum(rows.reduce((a, x) => a + x.r.meso, 0))} 메소` },
  ]) +
    (rows.some(({ r }) => r.growth != null && !dailyOf(r)) ? '<p class="muted">하루 획득량을 모르는 심볼은 목표에 하루 획득량을 입력하면 예상 기간을 계산합니다.</p>' : "") +
    (Number(goal.perDay) ? `<p class="muted">하루 ${fmtInt(goal.perDay)}개 기준</p>` : '<p class="muted">예상 기간은 공식 일일 퀘스트 지급량 기준이며 주간 컨텐츠 등은 빠져 있습니다.</p>') +
    list + '<p class="muted">강화 메소 출처: 인벤 심볼 강화표(아케인은 2026-09-17 업데이트의 30% 인하 반영)</p>';
  return {
    html, hasMeso: true,
    steps: symbolSteps(rows, goal.target),
    meso: mesoKnown.length ? mesoKnown.reduce((a, x) => a + x.r.meso, 0) : null,
    partial: mesoUnknown, mesoLabel: "강화 메소",
  };
}

export function setupResult(goal, c, ctx) {
  const setup = ctx.rules.setups?.setups?.find((s) => s.id === goal.setup);
  if (!setup) return { steps: [], html: '<p class="muted">세팅 템플릿을 찾을 수 없습니다.</p>' };
  const plan = setupPlan({ items: potentialItems(c, ctx.rules.potential), tables: ctx.rules.potential, meta: ctx.rules.potentialMeta,
    setup, minLines: goal.min, kind: goal.kind, mainStat: guessMainStat(c) });
  const rows = [...plan.done, ...plan.todo, ...plan.impossible];
  const body = rows.map((r) => `<tr><td>${esc(r.slot)}<br><span class="sub">${esc(r.item.item_name || "")}</span></td>` +
    `<td>${esc(r.options.filter(Boolean).join(" / ") || "옵션 없음")}</td><td>${esc(r.note)}` +
    `${r.targetGrade ? `<br>${esc(ctx.rules.potentialMeta.grade_names[r.targetGrade])} · ${esc(r.availableKinds.map((k) => KINDS[k].label).join(" / "))}` : ""}</td>` +
    `<td>${r.probability == null ? "—" : esc((r.probability * 100).toPrecision(4) + "%")}</td>` +
    `<td>${r.attempts == null ? "—" : esc(fmtInt(r.attempts))}</td><td>${r.meso == null ? "—" : esc(fmtNum(r.meso))}</td></tr>`).join("");
  const known = plan.todo.filter((r) => r.meso != null);
  const table = '<div class="setup-table"><table><thead><tr><th>부위</th><th>현재 옵션</th><th>상태·목표 옵션</th><th>1회 확률</th><th>평균 횟수</th><th>기대 메소</th></tr></thead>' +
    `<tbody>${body}</tbody></table></div>`;
  return { html: `<h3>${esc(setup.label)}</h3><p>${esc(goal.text || "")}</p>` +
    `<p>${esc(goal.kind === "additional" ? "에디셔널 잠재능력" : "잠재능력 (윗잠)")} · ${esc(goal.min)}줄 이상</p>` +
    tiles([{ label: "충족", value: `${plan.done.length}부위` }, { label: "작업 필요", value: `${plan.todo.length}부위` },
      { label: "불가", value: `${plan.impossible.length}부위`, tone: plan.impossible.length ? "warn" : "" }]) +
    (goal.id == null ? table : fold({ id: `goal:${goal.id}:setup-table`, title: "부위별 표 보기", body: table })) +
    '<h3>다음에 할 일</h3>' +
    (plan.nextSteps.length ? `<ol>${plan.nextSteps.map((s) => `<li>${esc(s.slot)}: ${esc(s.text)}</li>`).join("")}</ol>` : '<p class="muted">작업할 수 있는 장비가 없습니다.</p>') +
    '<p class="muted">확률 높은 순, 같은 확률이면 기대 비용이 낮은 순입니다. 확률은 표시된 목표 등급 기준이며 평균 횟수·비용에는 필요한 등급 상승을 포함합니다. 공식 줄별 확률·중복 제한과 기존 재설정 비용표를 사용합니다. 등급 상승 순간의 옵션과 이전과 같은 결과 재추첨은 제외한 근사입니다. 에디셔널 비용은 기존 메타의 계산기 출처를 따릅니다. —는 계산 불가입니다.</p>',
    steps: setupSteps(plan),
    hasMeso: true, meso: known.length || plan.done.length ? known.reduce((sum, r) => sum + r.meso, 0) : null,
    partial: plan.todo.some((r) => r.meso == null), mesoLabel: "세팅 평균 비용" };
}

const RESULT = { level: levelResult, hexa: hexaResult, symbol: symbolResult, starforce: starforceResult, potential: potentialResult, setup: setupResult };

export function computeGoal(goal, c, ctx) {
  try { return RESULT[goal.type](goal, c, ctx); } catch (err) {
    return { steps: [], html: `<p class="err">계산 오류: ${esc(err.message)}</p>` };
  }
}
