// 목표 탭: 캐릭터별 목표 추가/삭제(브라우저 저장)와 계산 결과 표시
import { esc, fmtNum, leftBadge, DAY } from "./format.js";
import { fold, foldState } from "./fold.js";
import { goalStart, levelProgress, pace } from "./progress.js";
import { relatedEvents } from "./goalevents.js";
import { tiles } from "./tiles.js";
import * as store from "./store.js";
import { buildExpTable, remainingExp, dailyExpGain } from "./calc/level.js";
import {
  starforceFormFields, readStarforceForm, runSimulations, detectStarforceEvents, starforceItems,
} from "./sfgoal.js";
import { potentialFormFields, syncPotentialFields, readPotentialForm, potentialItems } from "./potgoal.js";
import { matchSetup } from "./calc/setup.js";
import { mergeChecks } from "./roadmap.js";
import { mesoToWon, sumMeso } from "./calc/prices.js";
import { computeGoal } from "./goalresults.js";
import { loadPrices, priceCard, settingPresetCard, bindPresets, bindPriceForm } from "./pricecard.js";

const KEY = "goals";
const TYPES = { level: "레벨", hexa: "HEXA 코어", symbol: "심볼", starforce: "스타포스", potential: "잠재능력", setup: "세팅" };

export const loadGoals = () => store.load(KEY, []);
const saveGoals = (g) => store.save(KEY, g);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const wonText = (meso, prices) => {
  const won = mesoToWon(meso, prices);
  return won != null ? ` <span class="sub">(약 ${fmtNum(won)}원)</span>` : "";
};

function mesoBlock(res, prices) {
  if (!res.hasMeso) return "";
  if (res.needPrice) return '<p class="muted">아래 시세 카드에 솔 에르다 조각 가격을 입력하면 필요 메소를 계산합니다.</p>';
  if (res.meso == null) return "";
  return `<div class="meso-line"><span>${esc(res.mesoLabel)}${res.partial ? " (확인된 부분만)" : ""}</span>` +
    `<b>${fmtNum(res.meso)} 메소${wonText(res.meso, prices)}</b></div>`;
}

function roadmapBlock(goal, steps) {
  const checks = mergeChecks(steps, goal.done);
  if (!checks.total) return "";
  const id = `goal:${goal.id}:roadmap`;
  return `<details class="roadmap" data-fold="${esc(id)}"${foldState(id, false) ? " open" : ""}><summary>로드맵 ${checks.checked}/${checks.total}</summary><ol>` +
    checks.steps.map((s) => `<li><label><input type="checkbox" data-goal="${esc(goal.id)}" data-step="${esc(s.id)}"` +
      `${s.checked ? " checked" : ""}${s.auto === true ? " disabled" : ""}><span>${esc(s.label)}` +
      `${s.auto === true ? ' <span class="sub">(수집 데이터로 확인)</span>' : ""}` +
      `${s.detail ? `<br><span class="sub">${esc(s.detail)}</span>` : ""}</span></label></li>`).join("") +
    '</ol><p class="sub err" data-roadmap-msg role="status"></p></details>';
}

function progressBlock(goal, res, c, ctx, now) {
  let ratio, description, deadlineText = "";
  if (goal.type === "level") {
    const start = goalStart(goal, c);
    const current = { level: c.basic.character_level, exp: c.basic.character_exp };
    const table = buildExpTable(ctx.rules.level, ctx.observed);
    ratio = levelProgress(start, current, goal.target, table);
    description = `시작 ${start ? `Lv.${esc(start.level)}` : "기록 중"} → 현재 Lv.${esc(current.level)} → 목표 Lv.${esc(goal.target)}`;
    if (goal.deadline) {
      const p = pace({ remaining: remainingExp(current, goal.target, table).remaining,
        perDay: dailyExpGain(c.history, table), deadline: goal.deadline, now });
      deadlineText = tiles([
        { label: "하루 필요 경험치", value: p.overdue ? "마감 지남" : p.needPerDay == null ? "기록 중" : fmtNum(Math.ceil(p.needPerDay)), tone: p.overdue ? "warn" : "" },
        { label: "현재 속도 예상 완료일", value: p.etaDate ? p.etaDate.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" }) : "기록 중" },
      ]) +
        `<p class="${p.onTrack === true ? "good" : p.onTrack === false ? "err" : "muted"}">${p.onTrack === true ? "목표 날짜 내 달성 가능" : p.onTrack === false ? (p.overdue ? "목표 날짜가 지났습니다" : "현재 속도로는 목표 날짜 초과 예상") : "제때 가능 여부: 기록 중"}</p>`;
    }
  } else {
    const checks = mergeChecks(res.steps, goal.done);
    ratio = checks.total ? checks.checked / checks.total : null;
    description = `로드맵 완료 <span data-roadmap-count>${esc(checks.checked)}/${esc(checks.total)}</span>`;
    if (goal.deadline) {
      const p = pace({ deadline: goal.deadline, now });
      const end = Date.parse(`${goal.deadline}T23:59:59.999+09:00`);
      deadlineText = tiles([p.overdue ? { label: "남은 기간", value: "마감 지남", tone: "warn" }
        : Number.isFinite(end) ? { label: "남은 기간", value: `${Math.ceil((end - now) / DAY)}일` } : { label: "남은 기간", value: "목표 날짜 확인 필요" }]);
    }
  }
  return `<div class="goal-progress"><p class="sub">${description}</p>` +
    `<progress max="1"${ratio == null ? "" : ` value="${esc(ratio)}"`}${goal.type === "level" ? "" : " data-roadmap-progress"} aria-label="목표 진행률"></progress>` +
    `<span class="sub"${goal.type === "level" ? "" : " data-roadmap-percent"}>${ratio == null ? "기록 중" : `${esc(Math.round(ratio * 100))}%`}</span>` +
    (goal.deadline ? `<p class="sub">목표 날짜 ${esc(goal.deadline)}</p>` : "") + deadlineText + "</div>";
}

function goalEventsBlock(goal, res, events, now) {
  const related = relatedEvents(goal, res, events, now);
  if (!related.length) return "";
  const body = '<ul class="list">' + related.map((ev) => {
    const b = leftBadge(ev, now);
    const highlights = Array.isArray(ev.highlights) ? ev.highlights.slice(0, 2) : [];
    return `<li><div>${esc(ev.title)}${highlights.length ? `<p class="sub">${highlights.map(esc).join(" · ")}</p>` : ""}</div>` +
      (b ? `<span class="chip ${esc(b.kind)}">${esc(b.text)}</span>` : "") + "</li>";
  }).join("") + "</ul>";
  return fold({ id: `goal:${goal.id}:events`, cls: "goal-events", title: `도움 되는 이벤트 (${related.length})`, body });
}

function goalCard(goal, res, prices, c, ctx, now) {
  return `<div class="card goal"><div class="goal-h"><h2 class="chip">${esc(TYPES[goal.type])}</h2>` +
    `<button class="btn small" data-del="${esc(goal.id)}" aria-label="${esc(TYPES[goal.type])} 목표 삭제">삭제</button></div>${res.html}${mesoBlock(res, prices)}${progressBlock(goal, res, c, ctx, now)}${roadmapBlock(goal, res.steps)}${goalEventsBlock(goal, res, ctx.events, now)}</div>`;
}

function summaryCard(results, prices) {
  const withMeso = results.filter((r) => r.hasMeso);
  if (!withMeso.length) return "";
  const { total, incomplete } = sumMeso(withMeso);
  if (total == null) return "";
  return `<div class="card summary"><h2>목표 달성에 필요한 메소</h2><div class="big">${fmtNum(total)} 메소</div>` +
    (mesoToWon(total, prices) != null ? `<div class="sub">현금 환산 약 ${fmtNum(mesoToWon(total, prices))}원 (메이플포인트 시세 기준)</div>` : "") +
    (incomplete ? '<p class="muted">수치표나 시세가 없는 항목은 빠져 있어 실제로는 더 필요합니다.</p>' : "") + "</div>";
}

// ---------- 목표 추가 폼 ----------

function addForm(c, i, ctx) {
  const coreOpts = (c.hexamatrix || []).map((h) => `<option value="${esc(h.hexa_core_name)}">${esc(h.hexa_core_name)} (Lv.${esc(h.hexa_core_level)})</option>`).join("");
  const symOpts = (c.symbol || []).map((s) => `<option value="${esc(s.symbol_name)}">${esc(s.symbol_name)} (Lv.${esc(s.symbol_level)})</option>`).join("");
  return `<form class="card goal-form" data-char="${i}"><h2>목표 추가</h2>
<label>종류 <select name="type">
  <option value="level">레벨</option>
  ${c.hexamatrix?.length ? '<option value="hexa">HEXA 코어</option>' : ""}
  ${c.symbol?.length ? '<option value="symbol">심볼</option>' : ""}
  ${starforceItems(c, ctx.rules.starforce).length ? '<option value="starforce">스타포스</option>' : ""}
  ${potentialItems(c, ctx.rules.potential).length ? '<option value="potential">잠재능력</option>' : ""}
  ${potentialItems(c, ctx.rules.potential).length ? '<option value="setup">세팅</option>' : ""}
</select></label>
<label data-for="hexa" hidden>코어 <select name="core"><option value="*">모든 코어</option>${coreOpts}</select></label>
<label data-for="symbol" hidden>심볼 <select name="symbol"><option value="*">모든 심볼</option>${symOpts}</select></label>
${starforceFormFields(c, ctx.rules.starforce)}
${potentialFormFields(c, ctx.rules.potential)}
<fieldset data-for="setup" hidden><legend>세팅 조건</legend>
<label>원하는 세팅 <input name="setupText" placeholder="예: 재획 세팅 맞추고 싶어"></label>
<p class="muted" data-setup-preview role="status"></p>
<label>템플릿 <select name="setupTemplate"><option value="">아래에서 골라 주세요</option>${(ctx.rules.setups?.setups || []).map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("")}</select></label>
<label>최소 줄 수 <select name="setupMin"><option value="1">1줄</option><option value="2">2줄</option><option value="3">3줄</option></select></label>
<label>종류 <select name="setupKind"><option value="main">잠재능력 (윗잠)</option><option value="additional">에디셔널 잠재능력</option></select></label>
</fieldset>
<label data-target-wrap><span data-label-target>목표 레벨</span> <input name="target" type="number" inputmode="numeric" min="1" max="300" required></label>
<label data-for="symbol" hidden>하루 획득량(선택, 비우면 일일 퀘스트 기준) <input name="perDay" type="number" inputmode="numeric" min="0" placeholder="예: 20"></label>
<label>목표 날짜(선택) <input name="deadline" type="date"></label>
<div class="row"><button class="btn primary" type="submit">추가</button></div></form>`;
}

function syncFormFields(form) {
  const type = form.type.value;
  form.querySelectorAll("[data-for]").forEach((el) => { el.hidden = el.dataset.for !== type; });
  const c = form._char;
  const presets = { level: c.basic.character_level + 1, hexa: 30, symbol: 20, starforce: 22 };
  form.target.placeholder = `예: ${presets[type]}`;
  form.querySelector("[data-label-target]").textContent = type === "starforce" ? "목표 성급" : "목표 레벨";
  // 잠재능력은 목표 레벨 대신 목표 등급·옵션 조건을 씁니다
  const usesTarget = !["potential", "setup"].includes(type);
  form.querySelector("[data-target-wrap]").hidden = !usesTarget;
  form.target.required = usesTarget;
  form.target.disabled = !usesTarget;
  syncPotentialFields(form);
}

// ---------- 이벤트 연결 ----------

function bindRoadmap(root) {
  root.querySelectorAll(".roadmap input[data-step]").forEach((box) => box.addEventListener("change", () => {
    const roadmap = box.closest(".roadmap");
    const message = roadmap.querySelector("[data-roadmap-msg]");
    try {
      const latest = loadGoals();
      const goal = latest.find((g) => g.id === box.dataset.goal);
      if (!goal) throw new Error("목표 없음");
      const done = new Set(Array.isArray(goal.done) ? goal.done : []);
      if (box.checked) done.add(box.dataset.step);
      else done.delete(box.dataset.step);
      goal.done = [...done];
      if (!saveGoals(latest)) throw new Error("저장 실패");
      const boxes = [...roadmap.querySelectorAll("input[data-step]")];
      roadmap.querySelector("summary").textContent = `로드맵 ${boxes.filter((b) => b.checked).length}/${boxes.length}`;
      const progress = goal.type !== "level" ? roadmap.closest(".goal")?.querySelector("[data-roadmap-progress]") : null;
      if (progress) {
        const checked = boxes.filter((b) => b.checked).length;
        progress.value = checked / boxes.length;
        const card = roadmap.closest(".goal");
        card.querySelector("[data-roadmap-count]").textContent = `${checked}/${boxes.length}`;
        card.querySelector("[data-roadmap-percent]").textContent = `${Math.round(progress.value * 100)}%`;
      }
      message.textContent = "";
    } catch {
      box.checked = !box.checked;
      message.textContent = "체크를 저장하지 못했습니다. 다시 시도하세요.";
    }
  }));
}

function bindGoalForm(root, ctx, rerender) {
  root.querySelectorAll(".goal-form").forEach((f) => {
    f._char = ctx.chars[Number(f.dataset.char)];
    syncFormFields(f);
    f.type.addEventListener("change", () => syncFormFields(f));
    f.cond?.addEventListener("change", () => syncPotentialFields(f));
    const setups = ctx.rules.setups?.setups || [];
    const preview = () => {
      const selected = setups.find((s) => s.id === f.setupTemplate.value);
      f.querySelector("[data-setup-preview]").textContent = selected ? `연결된 템플릿: ${selected.label}`
        : "맞는 세팅을 찾지 못했습니다. 아래에서 골라 주세요";
    };
    f.setupText.addEventListener("input", () => {
      f.setupTemplate.value = matchSetup(f.setupText.value, setups)?.id || "";
      preview();
    });
    f.setupTemplate.addEventListener("change", preview);
    preview();
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      const goal = { id: newId(), char: f._char.basic.character_name, type: f.type.value, target: Number(f.target.value) };
      goal.created = new Date().toISOString();
      if (f.elements.deadline.value) goal.deadline = f.elements.deadline.value;
      if (goal.type === "level") goal.start = { level: f._char.basic.character_level, exp: f._char.basic.character_exp };
      if (goal.type === "hexa") goal.core = f.core.value;
      if (goal.type === "symbol") { goal.symbol = f.symbol.value; goal.perDay = Number(f.perDay.value) || 0; }
      if (goal.type === "starforce") Object.assign(goal, readStarforceForm(f));
      if (goal.type === "potential") {
        Object.assign(goal, readPotentialForm(f));
        delete goal.target;
        if (goal.cond !== "none" && !(goal.min > 0)) { f.min.focus(); f.min.setCustomValidity("기준값을 입력하세요"); f.min.reportValidity(); f.min.setCustomValidity(""); return; }
      }
      if (goal.type === "setup") {
        if (!setups.some((s) => s.id === f.setupTemplate.value)) {
          f.setupTemplate.setCustomValidity("세팅 템플릿을 선택하세요"); f.setupTemplate.reportValidity(); f.setupTemplate.setCustomValidity(""); return;
        }
        Object.assign(goal, { setup: f.setupTemplate.value, text: f.setupText.value.trim(), min: Number(f.setupMin.value), kind: f.setupKind.value });
        goal.target = goal.min;
      }
      saveGoals([...loadGoals(), goal]);
      rerender();
    });
  });
}

function bindDelete(root, rerender) {
  root.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    saveGoals(loadGoals().filter((g) => g.id !== b.dataset.del));
    rerender();
  }));
}

// ---------- 탭 전체 ----------

export function renderGoalsTab(root, ctx) {
  const now = Date.now();
  const goals = loadGoals();
  ctx.prices = loadPrices();
  ctx.sfEvents = detectStarforceEvents(ctx.events);
  const simJobs = [];
  const sel = ctx.chars.map((c, i) => `<button data-t="g${i}">${esc(c.basic.character_name)}</button>`).join("");
  const panes = ctx.chars.map((c, i) => {
    const mine = goals.filter((g) => g.char === c.basic.character_name);
    const results = mine.map((g) => computeGoal(g, c, ctx));
    results.forEach((r) => r.sim && simJobs.push(r.sim));
    return `<div class="gpane" id="g${i}">` + summaryCard(results, ctx.prices) +
      (mine.length ? mine.map((g, j) => goalCard(g, results[j], ctx.prices, c, ctx, now)).join("") : '<p class="muted card">아직 목표가 없습니다. 아래에서 추가해 보세요.</p>') +
      fold({ id: `goal:add:${c.basic.character_name}`, title: "＋ 목표 추가", open: !mine.length, body: addForm(c, i, ctx) }) + "</div>";
  }).join("");
  root.innerHTML = `<div class="charsel" id="goal-sel">${sel}</div>${panes}${priceCard(ctx.prices)}${settingPresetCard()}` +
    '<p class="muted">목표는 이 브라우저에만 저장됩니다. 계정·설정 탭에서 백업할 수 있습니다.</p>';

  const rerender = () => renderGoalsTab(root, ctx);
  bindRoadmap(root);
  bindPresets(root, rerender);
  bindGoalForm(root, ctx, rerender);
  bindPriceForm(root, rerender);
  bindDelete(root, rerender);
  ctx.setupTabs(root.querySelector("#goal-sel"), [...root.querySelectorAll(".gpane")], "tab:goalchar", "목표를 볼 캐릭터");
  runSimulations(root, simJobs, ctx.rules.starforce);
}
