// 하이퍼스탯 분석 UI. 계산은 calc/hyperstat.js, 여기서는 HTML 생성과 이벤트 연결만 합니다.
// HTML 생성(hyperAnalysisHtml 등)은 순수 함수라 DOM 없이 테스트합니다.
import { esc, fmtInt } from "./format.js";
import { fold, foldState } from "./fold.js";
import { load, save } from "./store.js";
import { pickPreset } from "./presets.js";
import { tiles } from "./tiles.js";
import {
  pickJob, parseLevels, pointsInfo, baseWithoutHyper, applyLevels, damageFactor,
  efficiencyTable, optimize, cumulativeCost, nextCost, relevantStats,
} from "./calc/hyperstat.js";

export const OPTS_KEY = "hyper:opts";
export const DEFAULT_DEFENSE = 300;
const MAX_DEFENSE = 1000;
const CRIT_RATE = "크리티컬 확률"; // 데미지 식에 없는 스탯 (효율표에서 증가율을 표시하지 않음)
const BLOCKED = "현재 배분으로는 방어율을 뚫지 못함"; // 데미지 지표가 0이라 증가율을 구할 수 없을 때

/** 저장값·입력값 → { defense, reserveCrit, keepOthers }. 방어율은 0~1000의 숫자만 인정하고 아니면 기본 300 */
export function normalizeOpts(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const d = typeof o.defense === "number" || (typeof o.defense === "string" && o.defense.trim() !== "")
    ? Number(o.defense) : NaN;
  return {
    defense: Number.isFinite(d) && d >= 0 && d <= MAX_DEFENSE ? d : DEFAULT_DEFENSE,
    reserveCrit: typeof o.reserveCrit === "boolean" ? o.reserveCrit : true,
    keepOthers: typeof o.keepOthers === "boolean" ? o.keepOthers : true,
  };
}

export const loadOpts = (storage) => normalizeOpts(load(OPTS_KEY, null, storage));
export const saveOpts = (opts, storage) => save(OPTS_KEY, normalizeOpts(opts), storage);

/** 프리셋 하나를 분석하는 데 필요한 입력 */
export function analysisCtx(c, no, rules) {
  return { rules, stat: c?.stat, characterClass: c?.basic?.character_class, hyper: c?.hyper_stat, no: Number(no) };
}

/** 사용 포인트·총 포인트·남은 포인트 타일 (총·남은 포인트를 모르면 "정보 없음"). rules 가 없으면 "" */
export function pointsLineHtml(preset, remain, rules) {
  if (!rules?.cost) return "";
  const { used, remain: left, total } = pointsInfo(preset, remain, rules);
  return `<div class="hyper-points">${tiles(total == null
    ? [{ label: "사용 포인트", value: fmtInt(used) }, { label: "남은 포인트", value: "정보 없음" }]
    : [{ label: "사용 포인트", value: fmtInt(used) }, { label: "총 포인트", value: fmtInt(total) }, { label: "남은 포인트", value: fmtInt(left) }])}</div>`;
}

const usedOf = (rules, levels) => Object.values(levels ?? {}).reduce((a, lv) => a + cumulativeCost(rules, lv), 0);
const signedPct = (v, digits = 2) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%` : "-");
const gainOf = (f, base) => (base > 0 && Number.isFinite(f) ? (f / base - 1) * 100 : NaN);

// 데미지 변화 타일. 현재 지표가 0이 아니면 증가율, 0이면(방어율을 못 뚫음) 돌파 여부. breakNote 는 돌파했을 때 보조 줄에 덧붙일 말
function gainTile(label, current, factor, breakNote) {
  if (current > 0) {
    const gain = gainOf(factor, current);
    return { label, value: signedPct(gain), tone: gain < 0 ? "warn" : gain > 0 ? "hi" : "" };
  }
  return { label, value: factor > 0 ? "방어율 돌파" : "돌파 못 함", tone: factor > 0 ? "hi" : "warn",
    note: `${BLOCKED}${factor > 0 ? ` · ${breakNote.yes}` : breakNote.no ? ` · ${breakNote.no}` : ""}` };
}

/**
 * 프리셋 분석에 쓸 값을 모두 계산한다. 계산할 수 없으면 { reason }.
 * 기준 상태는 상태창에서 "적용 중 프리셋"의 하이퍼 기여분을 뺀 것이고, 분석 대상 프리셋은 ctx.no.
 */
export function analyze(ctx, rawOpts) {
  const { rules, hyper } = ctx ?? {};
  if (!rules?.cost) return { reason: "하이퍼스탯 수치표가 없음" };
  const opts = normalizeOpts(rawOpts);
  const job = pickJob(ctx.characterClass, ctx.stat);
  if (job.reason) return { reason: job.reason };
  const applied = Number(hyper?.preset_no);
  if (![1, 2, 3].includes(applied)) return { reason: "적용 중인 프리셋을 알 수 없어 기준 상태를 계산할 수 없음" };
  const appliedPreset = pickPreset(hyper?.presets, applied);
  if (!Array.isArray(appliedPreset)) return { reason: "적용 중인 프리셋 정보가 없어 기준 상태를 계산할 수 없음" };
  const base = baseWithoutHyper(ctx.stat, parseLevels(appliedPreset, rules), job.job, rules);
  if (base.reason) return { reason: base.reason };

  const preset = pickPreset(hyper.presets, ctx.no);
  const levels = parseLevels(preset, rules);
  const info = pointsInfo(preset, hyper.remain_points?.[ctx.no - 1], rules);
  const budgetIsTotal = info.total != null;
  // 남은 포인트를 모르면 총 포인트(프리셋 공통)의 하한인 "가장 많이 쓴 프리셋의 사용량"을 예산으로 쓴다
  const maxUsed = Math.max(info.used, ...hyper.presets.map((p) => pointsInfo(p, null, rules).used));
  const budget = budgetIsTotal ? info.total : maxUsed;
  const relevant = relevantStats(job.job, rules);
  const fixed = {};
  if (opts.keepOthers) {
    for (const [type, lv] of Object.entries(levels)) if (!relevant.includes(type)) fixed[type] = lv;
  }
  const rec = optimize(base, job.job, rules, { budget, defense: opts.defense, reserveCrit: opts.reserveCrit, fixed, current: levels });
  const current = damageFactor(applyLevels(base, levels, job.job, rules), { defense: opts.defense });
  return { rules, job: job.job, base, opts, levels, info, budget, budgetIsTotal, relevant, rec, current };
}

/**
 * 시뮬레이션 한 칸 조정. 반환은 새 객체이고, 막히면 받은 levels 를 그대로 돌려준다.
 * 막히는 경우: 데미지 관련 스탯이 아님 / +가 최대 레벨이거나 (사용 + 다음 비용) 이 예산(a.budget) 초과 / −가 0레벨.
 * a 는 analyze() 결과({ rules, budget }).
 */
export function stepSim(levels, stat, delta, a) {
  const rules = a?.rules;
  if (!rules?.stats?.[stat]?.damage || !Number.isFinite(a?.budget)) return levels;
  const lv = Number(levels?.[stat]) || 0;
  if (delta > 0) {
    const cost = nextCost(rules, lv);
    if (cost == null || usedOf(rules, levels) + cost > a.budget) return levels;
    return { ...levels, [stat]: lv + 1 };
  }
  if (delta < 0 && lv > 0) {
    const next = { ...levels, [stat]: lv - 1 };
    if (next[stat] === 0) delete next[stat];
    return next;
  }
  return levels;
}

function optsHtml(opts) {
  return '<div class="row">' +
    `<label>보스 방어율 <input type="number" min="0" max="${MAX_DEFENSE}" step="10" value="${esc(opts.defense)}" data-hyper-opt="defense"> %</label>` +
    `<label><input type="checkbox" data-hyper-opt="reserveCrit"${opts.reserveCrit ? " checked" : ""}> 크리티컬 확률 100% 확보</label>` +
    `<label><input type="checkbox" data-hyper-opt="keepOthers"${opts.keepOthers ? " checked" : ""}> 데미지 무관 스탯 유지</label>` +
    "</div>";
}

function recommendHtml(a) {
  const budgetText = a.budgetIsTotal ? "" :
    `<p class="muted">남은 포인트 정보가 없어 가장 많이 쓴 프리셋의 포인트(${fmtInt(a.budget)}) 안에서 다시 나눈 결과입니다.</p>`;
  if (a.rec.reason) return `<h4>① 추천 배분</h4>${budgetText}<p class="muted">${esc(a.rec.reason)}</p>`;
  const names = Object.keys(a.rules.stats);
  const types = [...new Set([...Object.keys(a.levels), ...Object.keys(a.rec.levels)])]
    .sort((x, y) => (names.indexOf(x) + 1 || 999) - (names.indexOf(y) + 1 || 999));
  const rows = types.map((type) => {
    const cur = a.levels[type] ?? 0, rec = a.rec.levels[type] ?? 0;
    return `<tr${cur !== rec ? ' class="diff"' : ""}><td>${esc(type)}</td><td class="n">${esc(cur)}</td>` +
      `<td class="n">${cur !== rec ? `<b class="good">${esc(rec)}</b>` : esc(rec)}</td></tr>`;
  }).join("");
  const gain = gainTile("예상 데미지", a.current, a.rec.factor, { yes: "추천 배분은 돌파", no: "추천 배분도 돌파하지 못함" });
  return `<h4>① 추천 배분</h4>${budgetText}` +
    `<table><thead><tr><th>스탯</th><th class="n">현재 Lv</th><th class="n">추천 Lv</th></tr></thead><tbody>${rows}</tbody></table>` +
    tiles([gain, { label: "사용 포인트", value: fmtInt(a.rec.used) }, { label: "예산", value: fmtInt(a.budget) }]);
}

function efficiencyHtml(a, sim) {
  const table = efficiencyTable(a.base, sim, a.job, a.rules, { defense: a.opts.defense });
  // 최고 효율: 1포인트당 증가율이 가장 큰 행. 지표가 0이라 증가율이 없으면 방어율을 뚫는 데 드는 포인트(unlockCost)가 가장 낮은 행
  let best = table.reduce((m, r) => (r.perPoint > (m?.perPoint ?? 0) ? r : m), null);
  if (!best) best = table.filter((r) => r.unlocks).reduce((m, r) => (!m || r.unlockCost < m.unlockCost ? r : m), null);
  const blocked = table.some((r) => "unlocks" in r);
  const dash = '<td class="n">-</td>';
  const left = a.budget - usedOf(a.rules, sim); // 시뮬레이션 기준 남은 포인트
  const rows = table.map((r) => {
    const noGain = r.gainPct == null || r.statType === CRIT_RATE;
    const short = r.unlocks && r.unlockCost > left ? '<br><span class="sub">예산 부족</span>' : "";
    const gainCells = r.unlocks ? `<td class="n"><b>Lv.${esc(r.unlockLevel)}에서 돌파</b></td>` +
      `<td class="n">돌파까지 ${fmtInt(r.unlockCost)}포인트${short}</td>` :
      noGain ? dash + dash : `<td class="n">${signedPct(r.gainPct, 3)}</td><td class="n">${signedPct(r.perPoint, 3)}</td>`;
    return `<tr><td>${esc(r.statType)}${r === best ? ' <span class="good">최고 효율</span>' : ""}</td>` +
      `<td class="n">${esc(r.level)}</td>` +
      (r.nextCost == null ? dash : `<td class="n">${fmtInt(r.nextCost)}</td>`) + gainCells + "</tr>";
  }).join("");
  return "<h4>② 레벨 효율 (다음 1레벨)</h4>" +
    '<table><thead><tr><th>스탯</th><th class="n">Lv</th><th class="n">다음 비용</th><th class="n">증가율</th><th class="n">1포인트당</th></tr></thead>' +
    `<tbody>${rows}</tbody></table>` +
    (blocked && !best ? '<p class="muted">한 스탯만 올려서는 방어율을 뚫지 못함</p>' : "");
}

function simHtml(a, sim) {
  const used = usedOf(a.rules, sim);
  const factor = damageFactor(applyLevels(a.base, sim, a.job, a.rules), { defense: a.opts.defense });
  const gain = gainTile("현재 대비 데미지", a.current, factor, { yes: "이 조정은 돌파", no: "" });
  const btn = (stat, delta, label, blocked) =>
    `<button type="button" class="btn small" data-hyper-act="step" data-stat="${esc(stat)}" data-delta="${delta}"` +
    ` aria-label="${esc(stat)} 레벨 ${delta > 0 ? "올리기" : "내리기"}"${blocked ? " disabled" : ""}>${label}</button>`;
  const rows = a.relevant.map((stat) => {
    const lv = sim[stat] ?? 0;
    return `<tr><td>${esc(stat)}</td><td class="n nw">${btn(stat, -1, "−", stepSim(sim, stat, -1, a) === sim)} ` +
      `Lv.${esc(lv)} ${btn(stat, 1, "+", stepSim(sim, stat, 1, a) === sim)}</td></tr>`;
  }).join("");
  return "<h4>③ 직접 조정해 보기</h4>" +
    `<table><caption class="sr">하이퍼스탯 직접 조정 표. 열: 스탯, 레벨과 내리기·올리기 버튼</caption><tbody>${rows}</tbody></table>` +
    tiles([gain, { label: "사용 포인트", value: fmtInt(used) }, { label: "예산", value: fmtInt(a.budget) }]) +
    '<div class="row"><button type="button" class="btn small" data-hyper-act="reset">현재로</button>' +
    `<button type="button" class="btn small" data-hyper-act="apply"${a.rec.reason ? " disabled" : ""}>추천 적용</button></div>`;
}

const NOTE = '<p class="muted">저장된 상태창(소비 버프가 섞일 수 있음)에서 적용 중인 프리셋의 효과를 빼서 계산한 추정입니다. ' +
  "적용 중이 아닌 프리셋은 장비·어빌리티 차이를 반영하지 않습니다. 하이퍼스탯의 주스탯·공격력/마력은 %가 적용되지 않는 것으로 계산했습니다. " +
  "하이퍼스탯은 하루 1회 수집되어, 그날 하이퍼 프리셋을 바꿨다면 기준이 어긋날 수 있습니다.</p>";

/**
 * 분석 영역의 안쪽 HTML (순수 함수).
 * ctx = analysisCtx(...), rawOpts = 저장된 입력, simLevels = 시뮬레이션 중인 레벨(없으면 프리셋 현재 레벨).
 * rules 가 없으면 "".
 */
export function hyperAnalysisHtml(ctx, rawOpts, simLevels = null) {
  if (!ctx?.rules) return "";
  const a = analyze(ctx, rawOpts);
  if (a.reason) return `<p class="muted">${esc(a.reason)}</p>`;
  const sim = simLevels && typeof simLevels === "object" ? simLevels : a.levels;
  return optsHtml(a.opts) + recommendHtml(a) + efficiencyHtml(a, sim) + simHtml(a, sim) + NOTE;
}

/** 프리셋 본문에 넣는 접이식 분석 영역. 열려 있을 때만 내용을 미리 그리고, 닫혀 있으면 열 때 채운다 */
export function analysisFoldHtml({ foldId, charKey, no, ctx }) {
  const inner = foldState(foldId, false) ? hyperAnalysisHtml(ctx, loadOpts(), null) : "";
  return fold({
    id: foldId, title: "분석 (추정)",
    body: `<div class="hyper-analysis" data-hyper-char="${esc(charKey)}" data-p="${esc(no)}">${inner}</div>`,
  });
}

const bound = new WeakMap();

/**
 * 분석 영역 이벤트를 root 에 한 번만 건다 (다시 부르면 이전 리스너를 떼고 새로 건다).
 * charsByGroup: Map(data-hyper-char 값 → 캐릭터). 시뮬레이션 상태는 이 호출 안의 메모리에만 둔다.
 * click: 시뮬레이션 버튼 / change: 입력(저장 후 열려 있는 분석 영역 모두 다시 그림) / toggle: 열 때 내용 채움.
 */
export function bindHyperStat(root, charsByGroup, rules) {
  if (!root || !rules) return;
  bound.get(root)?.forEach(([type, fn, capture]) => root.removeEventListener(type, fn, capture));
  const sims = new Map();
  const keyOf = (box) => `${box.dataset.hyperChar}|${box.dataset.p}`;
  const ctxOf = (box) => {
    const c = charsByGroup.get(box.dataset.hyperChar);
    return c ? analysisCtx(c, box.dataset.p, rules) : null;
  };
  const redraw = (box) => {
    const ctx = ctxOf(box);
    if (ctx) box.innerHTML = hyperAnalysisHtml(ctx, loadOpts(), sims.get(keyOf(box)) ?? null);
  };

  const onClick = (event) => {
    const button = event.target.closest?.("button[data-hyper-act]");
    const box = button?.closest(".hyper-analysis");
    const ctx = box && root.contains(box) ? ctxOf(box) : null;
    if (!ctx || button.disabled) return;
    const key = keyOf(box);
    const act = button.dataset.hyperAct;
    if (act === "reset") sims.delete(key);
    else {
      const a = analyze(ctx, loadOpts());
      if (a.reason) return;
      if (act === "apply") {
        if (a.rec.reason) return;
        sims.set(key, { ...a.rec.levels });
      } else if (act === "step") {
        sims.set(key, stepSim(sims.get(key) ?? a.levels, button.dataset.stat, Number(button.dataset.delta), a));
      } else return;
    }
    redraw(box);
  };

  const onChange = (event) => {
    const input = event.target.closest?.("[data-hyper-opt]");
    if (!input || !input.closest(".hyper-analysis") || !root.contains(input)) return;
    const name = input.dataset.hyperOpt;
    const opts = loadOpts();
    opts[name] = input.type === "checkbox" ? input.checked : input.value;
    saveOpts(opts);
    root.querySelectorAll(".hyper-analysis").forEach((box) => {
      if (box.closest("details")?.open) redraw(box);
    });
  };

  const onToggle = (event) => {
    const details = event.target;
    if (!details.matches?.("details[data-fold]") || !details.open) return;
    // 바깥 하이퍼스탯 카드의 토글에는 반응하지 않도록 이 fold 본문의 직계 영역만 찾는다 (fold.js 마크업: details > .fold-b > 본문)
    const box = details.querySelector(":scope > .fold-b > .hyper-analysis");
    if (box) redraw(box);
  };

  const handlers = [["click", onClick, false], ["change", onChange, false], ["toggle", onToggle, true]];
  handlers.forEach(([type, fn, capture]) => root.addEventListener(type, fn, capture));
  bound.set(root, handlers);
}
