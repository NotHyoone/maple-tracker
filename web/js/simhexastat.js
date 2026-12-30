// 강화 탭의 "헥사 스탯" 카드: 입력 폼 + [1회 강화]·[코어 초기화]·[목표까지 자동]·[처음부터] + 상태·누적·기대값 비교·최근 기록.
// 계산은 calc/simhexastat.js(순수), 여기는 폼 읽기·저장·화면 갱신만 한다. 시뮬 상태(state)는 메모리에만 두고 코어·목표만 store 에 기억한다.
// 이벤트는 강화 탭(sim.js)이 root 에 한 번 위임해 이 카드의 act(name)·change() 로 넘겨 준다.
import { esc, fmtNum, fmtInt, fmtPct, fmtSmall } from "./format.js";
import {
  DEFAULT_INPUT, newState, coreLevel, inputError, normalizeInput, odds, fragmentCost,
  hexaStep, hexaReset, resetError, runUntil, expected,
} from "./calc/simhexastat.js";
import { fillTiles } from "./tiles.js";
import * as store from "./store.js";

export const KEY = "sim:hexastat";
export const CHUNK = 2000;     // 자동 실행에서 한 번(setTimeout 한 번)에 돌리는 강화 수
export const AUTO_CAP = 1e6;   // 자동 실행 한 번의 안전 상한
const LINE_LABELS = { main: "메인", add1: "에디셔널 1", add2: "에디셔널 2" };
const ROMAN = { 1: "I", 2: "II", 3: "III", 4: "IV" };

const inSel = (n) => `[data-sim-in="hs:${n}"]`;
const outSel = (n) => `[data-sim-out="hs:${n}"]`;
const num = (v) => (v === "" || v == null ? NaN : Number(v));

export function initialInput(rules, storage) {
  return normalizeInput(store.load(KEY, null, storage), rules, DEFAULT_INPUT);
}

const hasRules = (ctx) => !!(ctx?.rules?.hexaStat?.cores && ctx.rules.hexaStat.main_chance);

function formHtml(rules, inp) {
  const cores = Object.entries(rules.cores);
  const opening = cores.map(([id, c]) => `${ROMAN[id] ?? id} 솔 에르다 ${fmtInt(c.open_sol_erda)}·조각 ${fmtInt(c.open_fragment)} (Lv.${c.open_level})`).join(", ");
  return `<div class="goal-form sim-form">
<label>스탯 코어 <select data-sim-in="hs:core">${cores.map(([id, c]) => `<option value="${esc(id)}"${Number(id) === inp.core ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select></label>
<label>목표 메인 레벨 (1~${esc(rules.line_max)}) <input type="number" inputmode="numeric" step="1" min="1" max="${esc(rules.line_max)}" data-sim-in="hs:target" value="${esc(inp.target)}"></label>
<label class="ck"><input type="checkbox" data-sim-in="hs:sunday"${inp.sunday ? " checked" : ""}> 썬데이 메이플 (메인 ${esc(rules.sunday.min_main_level)}레벨부터 메인 확률 ×${esc(rules.sunday.multiplier)})</label>
<p class="muted">확률·조각 수는 공식 값이 아닌 커뮤니티 수치입니다 (MapleStory Wiki, 오렌지머시룸의 KMS 1.2.379 정리, 커뮤니티 계산기·인벤). 코어 II~IV 개방·초기화 비용과 썬데이 혜택은 공식 공지, 코어 I 비용은 커뮤니티 정리 기준입니다.</p>
<p class="muted">메인 8레벨 조각은 30개로 적은 자료도 있으나 40개로 계산합니다.</p>
<p class="muted">개방 비용은 누적에 넣지 않습니다: ${esc(opening)}.</p>
<p class="muted">[목표까지 자동]은 남은 강화를 모두 메인에 써도 목표에 못 닿게 되면 바로 코어를 초기화합니다(초기화 메소 누적).</p>
</div>
<div class="row">
<button type="button" class="btn primary" data-sim-act="hs:step">1회 강화</button>
<button type="button" class="btn" data-sim-act="hs:reinit">코어 초기화 (메소 사용)</button>
<button type="button" class="btn" data-sim-act="hs:auto">목표까지 자동</button>
<button type="button" class="btn" data-sim-act="hs:stop" hidden>중지</button>
<button type="button" class="btn" data-sim-act="hs:reset">처음부터</button>
</div>
<p class="muted" data-sim-out="hs:msg"></p>
<div data-sim-out="hs:status"></div>
<h3>누적</h3><div data-sim-out="hs:total"></div>
<h3>기대값과 비교 <span class="sub">(목표에 못 닿게 된 순간 초기화할 때의 평균)</span></h3><div data-sim-out="hs:compare"></div>
<h3>최근 기록 <span class="sub">(최신이 위)</span></h3><ol class="list" data-sim-out="hs:log"></ol>
<p class="muted">입력을 바꾸면 처음부터 다시 시작합니다. 코어와 목표는 이 브라우저에 기억하고, 썬데이 체크와 진행 상태는 저장하지 않습니다.</p>`;
}

/** 이 카드의 HTML 본문 (접이식 카드는 sim.js 가 감싼다) */
export function hexaStatBody(ctx) {
  if (!hasRules(ctx)) return '<p class="muted">수치표를 불러오지 못해 헥사 스탯 시뮬레이터를 쓸 수 없습니다.</p>';
  return formHtml(ctx.rules.hexaStat, initialInput(ctx.rules.hexaStat, ctx.storage));
}

/** 현재 상태 타일: 세 줄, 코어 레벨, 다음 강화의 확률·조각 */
export function statusItems(rules, input, state) {
  const level = coreLevel(state), reached = state.main >= input.target;
  const items = [
    { label: "메인 스탯", value: `Lv.${state.main}`, note: reached ? `목표 Lv.${input.target} 도달` : `목표 Lv.${input.target}`, tone: reached ? "hi" : "" },
    { label: "에디셔널 1", value: `Lv.${state.add1}` },
    { label: "에디셔널 2", value: `Lv.${state.add2}` },
    { label: "코어 레벨", value: `${level}/${rules.core_max}` },
  ];
  if (level >= rules.core_max) return [...items, { label: "다음 강화", value: "불가", note: `코어 레벨 ${rules.core_max}`, tone: "warn" }];
  const o = odds(rules, state, input);
  return [
    ...items,
    { label: "다음 메인 확률", value: fmtPct(o.main) },
    { label: "다음 에디셔널 확률", value: `${fmtPct(o.add1)} / ${fmtPct(o.add2)}`, note: "1 / 2" },
    { label: "다음 강화 조각", value: `${fmtInt(fragmentCost(rules, state))}개` },
  ];
}

export function totalItems(state) {
  return [
    { label: "강화 횟수", value: `${fmtInt(state.attempts)}회` },
    { label: "사용 조각", value: `${fmtInt(state.fragments)}개` },
    { label: "초기화 횟수", value: `${fmtInt(state.resets)}회` },
    { label: "초기화 메소", value: `${fmtNum(state.meso)} 메소` },
  ];
}

// 1 미만의 확률이 반올림으로 "100%" 로 보이지 않게 한다 (목표 1 은 99.982%)
const successPct = (p) => (p < 1 ? `${Math.min(p * 100, 99.999).toFixed(3)}%` : "100%");

/**
 * 기대값 비교 타일. baseline = expected() 결과.
 * first = 목표에 처음 닿은 순간의 {fragments, resets} (아직이면 null). 평균은 "한 번 도달"까지라서
 * 도달한 뒤에는 계속 늘어나는 누적 대신 이 값과 비교한다.
 */
export function compareItems(baseline, state, first = null) {
  if (!baseline || !(baseline.fragments > 0)) return [];
  const mine = first ?? state;
  const ratio = mine.fragments / baseline.fragments;
  const started = state.attempts > 0;
  return [
    { label: "한 번 도전 성공 확률", value: successPct(baseline.success), note: "0에서 성공 또는 포기까지" },
    { label: "평균 조각", value: `${fmtInt(baseline.fragments)}개` },
    { label: first ? "첫 도달까지 조각" : "이번 누적 조각", value: `${fmtInt(mine.fragments)}개`, note: started ? `평균의 ${ratio.toFixed(2)}배` : "아직 강화 전", tone: first ? (ratio <= 1 ? "hi" : ratio >= 2 ? "warn" : "") : "" },
    { label: "평균 초기화 횟수", value: `${fmtSmall(baseline.resets, 2)}회`, note: started && baseline.resets >= 1 ? `${first ? "첫 도달까지" : "이번"} ${fmtInt(mine.resets)}회는 평균의 ${(mine.resets / baseline.resets).toFixed(2)}배` : "" },
    { label: "평균 초기화 메소", value: `${fmtNum(baseline.meso)} 메소` },
  ];
}

export function logLine(e) {
  if (e.type === "reset") return `코어 초기화 (코어 레벨 ${e.level}) · ${fmtNum(e.meso)} 메소`;
  return `${LINE_LABELS[e.line]} ${e.from}→${e.to} · 조각 ${fmtInt(e.cost)}개`;
}

/**
 * 카드 동작을 만든다. root = 강화 탭의 시뮬레이터 영역(안에 formHtml 이 그려져 있어야 함).
 * ctx = { rules, storage?, random?, schedule?, chunk?, autoCap? }  (뒤의 넷은 테스트용으로 바꿀 수 있다)
 * 반환 { act(name), change(), dispose() }
 */
export function bindHexaStat(root, ctx) {
  if (!hasRules(ctx)) return { act() {}, change() {}, dispose() {} };
  const rules = ctx.rules.hexaStat;
  const random = ctx.random ?? Math.random;
  const schedule = ctx.schedule ?? ((fn) => setTimeout(fn, 0));
  const chunk = ctx.chunk ?? CHUNK, autoCap = ctx.autoCap ?? AUTO_CAP;
  const q = (sel) => root.querySelector(sel);
  const doc = () => root.ownerDocument ?? globalThis.document;

  let input = initialInput(rules, ctx.storage);
  let error = null, state = newState(), baseline = null;
  let first = null;   // 목표에 처음 닿은 순간의 {fragments, resets}. 처음부터·입력 변경 때 지운다
  let token = 0;   // 자동 실행 식별자. 바뀌면 이미 예약된 청크는 아무것도 하지 않는다
  let running = false;

  const setMsg = (text, kind = "muted") => {
    const el = q(outSel("msg"));
    if (!el) return;
    el.textContent = text;
    el.className = kind;
  };

  function readForm() {
    return {
      core: num(q(inSel("core"))?.value), target: num(q(inSel("target"))?.value),
      sunday: !!q(inSel("sunday"))?.checked,
    };
  }

  function draw() {
    const show = (name, items) => fillTiles(q(outSel(name)), items);
    const log = q(outSel("log"));
    if (log) log.textContent = "";
    const stop = q('[data-sim-act="hs:stop"]');
    if (stop) stop.hidden = !running;
    if (error) { show("status", []); show("total", []); show("compare", []); return; }
    show("status", statusItems(rules, input, state));
    show("total", totalItems(state));
    show("compare", compareItems(baseline, state, first));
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
    state = newState();
    first = null;
    baseline = error ? null : expected(rules, input);
    setMsg(error ?? note, error ? "err" : "muted");
    draw();
  }

  const done = () => state.main >= input.target;
  const maxed = () => coreLevel(state) >= rules.core_max;
  const markFirst = () => { if (!first && done()) first = { fragments: state.fragments, resets: state.resets }; };
  const finishMsg = () => `목표 메인 Lv.${input.target} 도달 — 강화 ${fmtInt(state.attempts)}회, 조각 ${fmtInt(state.fragments)}개, 초기화 ${fmtInt(state.resets)}회(${fmtNum(state.meso)} 메소).`;
  const maxedMsg = () => `코어 레벨 ${rules.core_max}이라 더 강화할 수 없습니다. 코어를 초기화하거나 처음부터 시작하세요.`;

  function stepOnce() {
    if (error) return;
    const wasDone = done();
    const r = hexaStep(rules, state, input, random);
    if (!r.event) { setMsg(maxedMsg()); return; }
    state = r.state;
    markFirst();
    setMsg([!wasDone && done() ? finishMsg() : "", maxed() ? maxedMsg() : ""].filter(Boolean).join(" "));
    draw();
  }

  function reinit() {
    if (error) return;
    const r = hexaReset(rules, state, input);
    if (!r.event) { setMsg(r.error, "err"); return; }
    state = r.state;
    setMsg(`코어를 초기화했습니다 (${fmtNum(r.event.meso)} 메소).`);
    draw();
  }

  function auto() {
    if (error || running) return;
    if (done()) {
      setMsg(`이미 목표에 도달했습니다. ${resetError(rules, state) === null ? "코어를 초기화하거나 " : ""}처음부터 시작하세요.`);
      return;
    }
    const mine = ++token;
    running = true;
    let ran = 0;
    setMsg("자동 강화 중…");
    const tick = () => {
      if (mine !== token) return;
      const r = runUntil(rules, state, input, random, { maxSteps: Math.min(chunk, autoCap - ran) });
      state = r.state; ran += r.steps;
      markFirst();
      if (r.reached) { running = false; setMsg(finishMsg()); }
      else if (ran >= autoCap) {
        running = false;
        setMsg(`안전 상한 ${fmtInt(autoCap)}회에 도달해 멈췄습니다 (누적 ${fmtInt(state.attempts)}회). 다시 누르면 이어서 진행합니다.`, "err");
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
      else if (name === "reinit") reinit();
      else if (name === "auto") auto();
      else if (name === "stop") stop();
      else if (name === "reset") reset("처음부터 다시 시작합니다.");
    },
    change() {
      const raw = readForm();
      const { sunday, ...persisted } = raw; // 썬데이 체크는 저장하지 않는다
      store.save(KEY, persisted, ctx.storage);
      input = { ...normalizeInput(raw, rules, DEFAULT_INPUT), target: raw.target, sunday };
      reset(state.attempts ? "입력을 바꿔 처음부터 다시 시작합니다." : "");
    },
    dispose() { token++; running = false; },
  };
  reset();
  return apis;
}

export const hexaStatCard = { id: "hs", title: "헥사 스탯", body: hexaStatBody, bind: bindHexaStat };
