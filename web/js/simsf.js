// 강화 탭의 "스타포스 강화" 카드: 입력 폼 + [1회 강화]·[목표까지 자동]·[초기화] + 상태·누적·기대값 비교·최근 기록.
// 계산은 calc/simstarforce.js(순수), 여기는 폼 읽기·저장·화면 갱신만 한다. 시뮬 상태(state)는 메모리에만 두고 입력만 store 에 기억한다.
// 이벤트는 강화 탭(sim.js)이 root 에 한 번 위임해 이 카드의 act(name)·change() 로 넘겨 준다.
import { esc, fmtNum, fmtInt, fmtPct, fmtSmall } from "./format.js";
import { odds, attemptCost, nextStar, expected, has } from "./calc/starforce.js";
import {
  DEFAULT_INPUT, MVP_RATES, SF_EVENTS, newState, inputError, normalizeInput, starforceStep, runUntil,
} from "./calc/simstarforce.js";
import { detectStarforceEvents } from "./sfgoal.js";
import { fillTiles } from "./tiles.js";
import * as store from "./store.js";

export const KEY = "sim:starforce";
export const CHUNK = 2000;     // 자동 실행에서 한 번(setTimeout 한 번)에 돌리는 시도 수
export const AUTO_CAP = 1e6;   // 자동 실행 한 번의 안전 상한
const PCT = { floor: 0.0001 };
const EVENT_LABELS = {
  cost30: "강화 비용 30% 할인", onePlusOne: "10성 이하 1+1", fiveTenFifteen: "5·10·15성 100% 성공", destroy30: "21성 이하 파괴 30% 감소",
};
const MVP_LABELS = { 0: "없음", 0.03: "실버 3%", 0.05: "골드 5%", 0.1: "다이아/레드 10%" };
const RESULT_KO = { success: "성공", keep: "유지", destroy: "파괴" };

const inSel = (n) => `[data-sim-in="sf:${n}"]`;
const outSel = (n) => `[data-sim-out="sf:${n}"]`;

/** 저장값이 있으면 그것, 없으면 기본값. 이벤트는 저장하지 않고 화면을 열 때마다 진행 중인 스타포스 이벤트로 미리 체크한다 */
export function initialInput(rules, events, storage) {
  const defaults = { ...DEFAULT_INPUT, events: detectStarforceEvents(events).events.filter((e) => SF_EVENTS.includes(e)) };
  return normalizeInput(store.load(KEY, null, storage), rules, defaults);
}

/** 감지된 진행 중 이벤트 안내 한 줄 */
export function detectedLine(events) {
  const found = detectStarforceEvents(events);
  const names = found.events.filter((e) => SF_EVENTS.includes(e)).map((e) => EVENT_LABELS[e]);
  return found.titles.length && names.length ? `진행 중: ${found.titles.join(", ")} (${names.join("·")})` : "진행 중인 스타포스 이벤트 없음";
}

const num = (v) => (v === "" || v == null ? NaN : Number(v));

function formHtml(rules, inp, events) {
  const stars = rules.starforce.safeguard.stars;
  const check = (name, value, on, label) =>
    `<label class="ck"><input type="checkbox" data-sim-in="sf:${name}"${value == null ? "" : ` value="${esc(value)}"`}${on ? " checked" : ""}> ${esc(label)}</label>`;
  const numField = (name, label, v) =>
    `<label>${esc(label)} <input type="number" inputmode="numeric" step="1" min="0" data-sim-in="sf:${name}" value="${esc(v)}"></label>`;
  return `<div class="goal-form sim-form">
${numField("level", "장비 레벨", inp.level)}
${numField("star", "시작 성급 (현재)", inp.star)}
${numField("target", "목표 성급", inp.target)}
<p class="muted">스타캐치 배율(성공 확률 ×1.05)은 항상 적용됩니다.</p>
<fieldset class="sf-opts"><legend>강화 조건</legend>
<div class="ck-row">파괴 방지: ${stars.map((s) => check("safeguard", s, inp.safeguard.includes(s), `${s}→${s + 1}`)).join("")}</div>
<label>MVP 할인 (16성 이하) <select data-sim-in="sf:mvp">${MVP_RATES.map((m) => `<option value="${m}"${m === inp.mvp ? " selected" : ""}>${esc(MVP_LABELS[m])}</option>`).join("")}</select></label>
${check("pcroom", null, inp.pcroom, "PC방 (16성 이하 5% 할인)")}
<div class="ck-row">이벤트: ${SF_EVENTS.map((e) => check("event", e, inp.events.includes(e), EVENT_LABELS[e])).join("")}</div>
<p class="muted">${esc(detectedLine(events))}. 이벤트 체크는 이 화면에서만 유효하며 저장하지 않습니다.</p>
</fieldset>
</div>
<div class="row">
<button type="button" class="btn primary" data-sim-act="sf:step">1회 강화</button>
<button type="button" class="btn" data-sim-act="sf:auto">목표까지 자동</button>
<button type="button" class="btn" data-sim-act="sf:stop" hidden>중지</button>
<button type="button" class="btn" data-sim-act="sf:reset">초기화</button>
</div>
<p class="muted" data-sim-out="sf:msg"></p>
<div data-sim-out="sf:status"></div>
<h3>누적</h3><div data-sim-out="sf:total"></div>
<h3>기대값과 비교 <span class="sub">(시작 성급 → 목표 기준 평균)</span></h3><div data-sim-out="sf:compare"></div>
<h3>최근 기록 <span class="sub">(최신이 위)</span></h3><ol class="list" data-sim-out="sf:log"></ol>
<p class="muted">입력을 바꾸면 처음부터 다시 시작합니다. 입력값은 이 브라우저에 기억하고, 진행 상태는 저장하지 않습니다. 사용 메소는 강화 시도 비용만이며 파괴 복구에 쓴 같은 장비는 개수로 따로 셉니다.</p>`;
}

/** 이 카드의 HTML 본문 (접이식 카드는 sim.js 가 감싼다) */
export function starforceBody(ctx) {
  return formHtml(ctx.rules, initialInput(ctx.rules.starforce, ctx.events, ctx.storage), ctx.events);
}

const guardedNote = (rules, input, n) => (input.safeguard.includes(n) && rules.safeguard.stars.includes(n) && !(has(input, "fiveTenFifteen") && n === 15)) ? "파괴 방지 포함" : "";

/** 현재 상태 타일: 성급(목표 도달 시 hi), 다음 시도 확률, 다음 1회 비용 */
export function statusItems(rules, input, state) {
  if (state.star >= input.target) return [{ label: "현재 성급", value: `★${state.star}`, note: `목표 ★${input.target} 도달`, tone: "hi" }];
  const o = odds(rules, state.star, input), n = state.star;
  const gain = nextStar(n, input.target, input.target, input) - n;
  return [
    { label: "현재 성급", value: `★${n}`, note: `목표 ★${input.target}` },
    { label: "다음 시도 성공", value: fmtPct(o.success, 2, PCT), note: gain > 1 ? `성공 시 ${gain}성 상승` : "" },
    { label: "유지", value: fmtPct(o.keep, 2, PCT) },
    { label: "파괴", value: fmtPct(o.destroy, 2, PCT), tone: o.destroy > 0 ? "warn" : "" },
    { label: "다음 1회 비용", value: `${fmtNum(attemptCost(rules, input.level, n, input))} 메소`, note: guardedNote(rules, input, n) },
  ];
}

export function totalItems(state) {
  return [
    { label: "시도 수", value: `${fmtInt(state.attempts)}회` },
    { label: "사용 메소", value: `${fmtNum(state.meso)} 메소` },
    { label: "파괴 횟수", value: `${fmtInt(state.destroys)}회`, tone: state.destroys > 0 ? "warn" : "" },
    { label: "복구에 든 같은 장비", value: `${fmtInt(state.itemsUsed)}개` },
    { label: "성공 / 실패", value: `${fmtInt(state.successes)} / ${fmtInt(state.fails)}` },
  ];
}

/** 기대값 비교 타일. baseline = expected() 결과(시뮬 시작 입력 기준) */
export function compareItems(baseline, state, input) {
  if (!baseline || !(baseline.meso > 0)) return [];
  const reached = state.star >= input.target;
  const ratio = state.meso / baseline.meso;
  return [
    { label: "평균 메소", value: `${fmtNum(baseline.meso)} 메소` },
    { label: "이번 누적 메소", value: `${fmtNum(state.meso)} 메소`, note: state.attempts ? `평균의 ${ratio.toFixed(2)}배` : "아직 시도 전", tone: reached ? (ratio <= 1 ? "hi" : ratio >= 2 ? "warn" : "") : "" },
    { label: "평균 파괴", value: `${fmtSmall(baseline.booms, 2)}회` },
    { label: "이번 파괴", value: `${fmtInt(state.destroys)}회`, note: baseline.booms > 0 && state.attempts ? `평균의 ${(state.destroys / baseline.booms).toFixed(2)}배` : "" },
  ];
}

export function logLine(e) {
  const head = e.result === "keep" ? `${e.from}성 유지` : `${e.from}→${e.to} ${RESULT_KO[e.result]}`;
  return `${head} · ${fmtNum(e.cost)}`;
}

/**
 * 카드 동작을 만든다. root = 강화 탭의 시뮬레이터 영역(안에 formHtml 이 그려져 있어야 함).
 * ctx = { rules, events, storage?, random?, schedule? }  (random·schedule 은 테스트용으로 바꿀 수 있다)
 * 반환 { act(name), change(), dispose() }
 */
export function bindStarforce(root, ctx) {
  const rules = ctx.rules.starforce;
  const random = ctx.random ?? Math.random;
  const schedule = ctx.schedule ?? ((fn) => setTimeout(fn, 0));
  const q = (sel) => root.querySelector(sel);
  const doc = () => root.ownerDocument ?? globalThis.document;

  let input = initialInput(rules, ctx.events, ctx.storage);
  let error = null, state = newState(input.star), baseline = null;
  let token = 0;   // 자동 실행 식별자. 바뀌면 이미 예약된 청크는 아무것도 하지 않는다
  let running = false;

  const setMsg = (text, kind = "muted") => {
    const el = q(outSel("msg"));
    if (!el) return;
    el.textContent = text;
    el.className = kind;
  };

  function readForm() {
    const checked = (name) => [...root.querySelectorAll(inSel(name))].filter((el) => el.checked);
    return {
      level: num(q(inSel("level"))?.value), star: num(q(inSel("star"))?.value), target: num(q(inSel("target"))?.value),
      safeguard: checked("safeguard").map((el) => Number(el.value)),
      mvp: Number(q(inSel("mvp"))?.value) || 0, pcroom: !!q(inSel("pcroom"))?.checked,
      events: checked("event").map((el) => el.value),
    };
  }

  function draw() {
    const show = (name, items) => fillTiles(q(outSel(name)), items);
    const log = q(outSel("log"));
    if (log) log.textContent = "";
    const stop = q('[data-sim-act="sf:stop"]');
    if (stop) stop.hidden = !running;
    if (error) { show("status", []); show("total", []); show("compare", []); return; }
    show("status", statusItems(rules, input, state));
    show("total", totalItems(state));
    show("compare", compareItems(baseline, state, input));
    const d = doc();
    if (log && d?.createElement) {
      for (const e of [...state.log].reverse()) {
        const li = d.createElement("li");
        li.textContent = logLine(e);
        log.appendChild(li);
      }
    }
  }

  function reset(note = "") {
    token++; running = false;
    error = inputError(rules, input);
    state = newState(Number.isInteger(input.star) ? input.star : 0);
    baseline = error ? null : expected(rules, { ...input, from: input.star, to: input.target });
    setMsg(error ?? note, error ? "err" : "muted");
    draw();
  }

  const done = () => state.star >= input.target;
  const finishMsg = () => `목표 ★${input.target} 도달 — ${fmtInt(state.attempts)}회, ${fmtNum(state.meso)} 메소 사용, 파괴 ${fmtInt(state.destroys)}회.`;

  function stepOnce() {
    if (error) return;
    if (done()) { setMsg("이미 목표에 도달했습니다. 초기화하면 다시 시작합니다."); return; }
    const r = starforceStep(rules, state, input, random);
    state = r.state;
    setMsg(done() ? finishMsg() : "");
    draw();
  }

  function auto() {
    if (error || running) return;
    if (done()) { setMsg("이미 목표에 도달했습니다. 초기화하면 다시 시작합니다."); return; }
    const mine = ++token;
    running = true;
    let ran = 0;
    setMsg("자동 강화 중…");
    const tick = () => {
      if (mine !== token) return;
      const r = runUntil(rules, state, input, random, { maxSteps: Math.min(CHUNK, AUTO_CAP - ran) });
      state = r.state; ran += r.steps;
      if (r.reached) { running = false; setMsg(finishMsg()); }
      else if (ran >= AUTO_CAP) {
        running = false;
        setMsg(`안전 상한 ${fmtInt(AUTO_CAP)}회에 도달해 멈췄습니다 (현재 ★${state.star}, ${fmtInt(state.attempts)}회). 다시 누르면 이어서 진행합니다.`, "err");
      } else setMsg(`자동 강화 중… ${fmtInt(state.attempts)}회`);
      draw();
      if (running) schedule(tick);
    };
    draw();
    schedule(tick);
  }

  function stop() {
    if (!running) return;
    token++; running = false;
    setMsg(`중지했습니다 (${fmtInt(state.attempts)}회).`);
    draw();
  }

  const apis = {
    act(name) {
      if (name === "step") stepOnce();
      else if (name === "auto") auto();
      else if (name === "stop") stop();
      else if (name === "reset") reset("초기화했습니다.");
    },
    change() {
      const raw = readForm();
      const { events, ...persisted } = raw; // 이벤트는 저장하지 않는다
      store.save(KEY, persisted, ctx.storage);
      input = { ...normalizeInput(raw, rules, DEFAULT_INPUT), level: raw.level, star: raw.star, target: raw.target, events: events.filter((e) => SF_EVENTS.includes(e)) };
      reset(state.attempts ? "입력을 바꿔 처음부터 다시 시작합니다." : "");
    },
    dispose() { token++; running = false; },
  };
  reset();
  return apis;
}

export const starforceCard = { id: "sf", title: "스타포스 강화", body: starforceBody, bind: bindStarforce };
