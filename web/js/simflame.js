// 강화 탭의 "환생의 불꽃(추가옵션)" 카드: 입력 폼 + [1회 사용]·[조건까지 자동]·[초기화] + 현재 결과·누적·기대값 비교·최근 기록.
// 계산은 calc/simflame.js(순수), 여기는 폼 읽기·저장·화면 갱신만 한다. 시뮬 상태(state)는 메모리에만 두고 입력만 store 에 기억한다.
// 이벤트는 강화 탭(sim.js)이 root 에 한 번 위임해 이 카드의 act(name)·change() 로 넘겨 준다.
import { esc, fmtNum, fmtInt, fmtPct } from "./format.js";
import {
  KINDS, FLAMES, JOBS, DEFAULT_INPUT, atkKey, coefFor, newState, inputError, flameStep, runUntil, successProbability,
  isDone, scoreOf, weaponStats, chuOf, chuStage, valueText,
} from "./calc/simflame.js";
import { fillTiles } from "./tiles.js";
import * as store from "./store.js";

export const KEY = "sim:flame";
export const CHUNK = 2000;     // 자동 실행에서 한 번(setTimeout 한 번)에 돌리는 시도 수
export const AUTO_CAP = 1e6;   // 자동 실행 한 번의 안전 상한
const KIND_LABEL = { other: "무기 외 (방어구·장신구)", weapon: "무기" };
const JOB_LABEL = { STR: "STR", DEX: "DEX", INT: "INT (마력 기준)", LUK: "LUK", 제논: "제논", 데몬어벤져: "데몬어벤져" };

const inSel = (n) => `[data-sim-in="flame:${n}"]`;
const outSel = (n) => `[data-sim-out="flame:${n}"]`;
const num = (v) => (v === "" || v == null ? NaN : Number(v));
const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** 저장값·폼 값을 입력으로 정리. 허용 목록 밖이면 defaults 의 값을 쓴다. 숫자 칸의 범위는 inputError 가 따로 본다 */
export function normalizeInput(raw, defaults = DEFAULT_INPUT) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
  return {
    kind: pick(r.kind, KINDS, defaults.kind),
    boss: typeof r.boss === "boolean" ? r.boss : defaults.boss,
    level: isInt(r.level) ? r.level : defaults.level,
    base: isInt(r.base) ? r.base : defaults.base,
    flame: pick(r.flame, FLAMES, defaults.flame),
    job: pick(r.job, JOBS, defaults.job),
    score: isNum(r.score) ? r.score : defaults.score,
    chu: pick(r.chu, [1, 2, 3, 4, 5], defaults.chu),
    sum: isNum(r.sum) ? r.sum : defaults.sum,
    price: isNum(r.price) && r.price >= 0 ? r.price : defaults.price,
  };
}

/** 폼 입력 → 계산 입력(환산 계수를 붙인다) */
export function toCalcInput(input, addOptionRules) {
  return { ...input, coef: coefFor(addOptionRules, input.job) };
}

export function initialInput(storage) {
  return normalizeInput(store.load(KEY, null, storage), DEFAULT_INPUT);
}

const hasRules = (ctx) => !!(ctx?.rules?.flame?.flames && ctx.rules.flame.options && ctx.rules.addOption);

function formHtml(flame, f) {
  const opt = (value, label, on) => `<option value="${esc(value)}"${on ? " selected" : ""}>${esc(label)}</option>`;
  const sel = (name, label, options) => `<label>${esc(label)} <select data-sim-in="flame:${name}">${options}</select></label>`;
  const numField = (name, label, v, min = 0, step = 1) =>
    `<label>${esc(label)} <input type="number" inputmode="${step === "any" ? "decimal" : "numeric"}" step="${step}" min="${min}" data-sim-in="flame:${name}" value="${esc(v)}"></label>`;
  return `<div class="goal-form sim-form">
${sel("kind", "장비 종류", KINDS.map((k) => opt(k, KIND_LABEL[k], k === f.kind)).join(""))}
<label class="ck"><input type="checkbox" data-sim-in="flame:boss"${f.boss ? " checked" : ""}> 보스 장비 (3~7단계, 옵션 4개 고정)</label>
${numField("level", "장비 레벨 (1~250)", f.level, 1)}
${numField("base", "무기 기본 공격력(마력) (무기만, 1~1000)", f.base, 1)}
${sel("flame", "불꽃 종류", FLAMES.map((k) => opt(k, flame.flames[k]?.label ?? k, k === f.flame)).join(""))}
${sel("job", "직업 기준", JOBS.map((j) => opt(j, JOB_LABEL[j], j === f.job)).join(""))}
<fieldset class="sf-opts"><legend>정지 조건</legend>
${numField("score", "환산 (무기 외) 이상", f.score, 0, "any")}
${sel("chu", "공/마 추옵 (무기)", [1, 2, 3, 4, 5].map((c) => opt(c, `${c}추 이상 (${chuStage(c)}단계 이상)`, c === f.chu)).join(""))}
${numField("sum", "보공%+데미지% 합 (무기, 선택) 이상", f.sum, 0, "any")}
<p class="muted">무기 외는 환산이 기준 이상이 될 때까지, 무기는 공격력(INT 기준은 마력) 추옵이 n추 이상이고 보스%+데미지% 합이 기준 이상이 될 때까지 계속 사용합니다. 1추=7단계 … 5추=3단계입니다.</p>
</fieldset>
${numField("price", "불꽃 1개 가격 (메소, 선택)", f.price, 0)}
<p class="muted">보스가 아닌 무기, 데몬어벤져 기준의 레벨 250 장비는 수치를 확인하지 못해 실행할 수 없습니다. 제로 무기(라피스·라즐리)는 별도 규칙이라 지원하지 않습니다. 방어력·이동속도·점프력과 레벨 250의 최대 HP/MP는 수치 대신 단계만 표시합니다.</p>
</div>
<div class="row">
<button type="button" class="btn primary" data-sim-act="flame:step">1회 사용</button>
<button type="button" class="btn" data-sim-act="flame:auto">조건까지 자동</button>
<button type="button" class="btn" data-sim-act="flame:stop" hidden>중지</button>
<button type="button" class="btn" data-sim-act="flame:reset">초기화</button>
</div>
<p class="muted" data-sim-out="flame:msg"></p>
<h3>현재 결과</h3><div data-sim-out="flame:current"></div>
<h3>누적</h3><div data-sim-out="flame:total"></div>
<h3>기대값과 비교 <span class="sub">(불꽃 1개로 조건을 채울 확률 기준)</span></h3><p class="muted" data-sim-out="flame:cmpnote"></p><div data-sim-out="flame:compare"></div>
<h3>최근 기록 <span class="sub">(최신이 위)</span></h3><ol class="list" data-sim-out="flame:log"></ol>
<p class="muted">입력을 바꾸면 처음부터 다시 시작합니다. 입력값은 이 브라우저에 기억하고, 진행 상태는 저장하지 않습니다. 단계 확률·옵션 후보는 공식 안내이고 옵션 수치 공식은 커뮤니티 교차 확인이라 공식 값이 아닙니다(출처는 docs/rules-sources.md). 확률·평균은 "이전과 같은 결과는 다시 뽑음" 규칙을 반영하지 않은 정확한 값입니다(차이가 아주 작음). 검은 불꽃은 새 결과가 정지 조건을 채우면 항상 새 결과를 쓰고, 못 채웠을 때만 새 결과의 비교값(무기 외 환산값, 무기는 공/마 수치 다음 보공+데미지)이 현재보다 낮으면 이전 결과를 유지합니다.</p>`;
}

/** 이 카드의 HTML 본문 (접이식 카드는 sim.js 가 감싼다) */
export function flameBody(ctx) {
  if (!hasRules(ctx)) return '<p class="muted">환생의 불꽃 수치표를 불러오지 못해 사용할 수 없습니다.</p>';
  return formHtml(ctx.rules.flame, initialInput(ctx.storage));
}

/** 확률 표기: 끝의 0은 떼어 "3.500%" 대신 "3.5%" */
export const pctText = (p) => fmtPct(p, p < 0.001 ? 4 : 3, { floor: 0.00001 }).replace(/(\.\d*?)0+%$/, "$1%").replace(/\.%$/, "%");

const atkName = (input) => (atkKey(input) === "magic_power" ? "마력" : "공격력");

/** 줄 하나의 문구: "STR +55 (5단계)", 수치를 모르면 "방어력 (4단계)" */
export function lineText(line) {
  const v = valueText(line);
  return v == null ? `${line.label} (${line.stage}단계)` : `${line.label} ${v} (${line.stage}단계)`;
}

/** 현재 결과 타일: 줄마다 "옵션 / +수치 / n단계", 무기 외는 환산, 무기는 공/마 n추와 보공+데미지 합 */
export function currentItems(input, state, cin = input) {
  if (!state.lines.length) return [{ label: "현재 결과", value: "없음", note: "[1회 사용]을 눌러 시작합니다" }];
  const done = isDone(state, cin);
  const items = state.lines.map((l) => {
    const v = valueText(l);
    return v == null
      ? { label: l.label, value: `${l.stage}단계`, note: "수치 미확인" }
      : { label: l.label, value: v, note: `${l.stage}단계${l.keys.length > 1 ? " · 각각" : ""}` };
  });
  if (input.kind === "weapon") {
    const w = weaponStats(state.lines, cin), chu = chuOf(w.atkStage);
    items.push({
      label: `${atkName(input)} 추옵`, value: chu ? `${chu}추` : "없음",
      note: chu ? `+${w.atk} · ${w.atkStage}단계` : `목표 ${input.chu}추 이상`, tone: done ? "hi" : "",
    });
    items.push({ label: "보공+데미지", value: `${w.bd}%`, note: input.sum > 0 ? `목표 ${input.sum}% 이상` : "", tone: done ? "hi" : "" });
  } else {
    const score = scoreOf(state.lines, cin);
    items.push({ label: "환산", value: String(score), note: `목표 ${input.score}급 이상`, tone: done ? "hi" : "" });
  }
  return items;
}

export function totalItems(input, state, cin = input) {
  const done = isDone(state, cin), items = [{ label: "사용한 불꽃", value: `${fmtInt(state.used)}개` }];
  if (input.price > 0) items.push({ label: "사용 메소", value: `${fmtNum(state.used * input.price)} 메소` });
  if (input.flame === "black") items.push({ label: "이전 유지", value: `${fmtInt(state.keeps)}회` });
  items.push({ label: "목표", value: done ? "달성" : "미달성", tone: done ? "hi" : "" });
  return items;
}

/** 기대값 비교 안내 한 줄. p = 불꽃 1개로 조건을 채울 확률 */
export function compareNote(input, p, state) {
  if (p == null) return "";
  if (p === 0) return "이 조건은 나올 수 없습니다. 자동 실행은 막았고 [1회 사용]만 할 수 있습니다.";
  const mean = 1 / p;
  const cmp = state.used ? ` — 지금까지 ${fmtInt(state.used)}개 사용 (평균의 ${(state.used / mean).toFixed(2)}배)` : " — 아직 사용 전";
  return `평균 ${fmtInt(mean)}개가 필요합니다${cmp}.`;
}

/** 기대값 비교 타일 */
export function compareItems(input, p, state, cin = input) {
  if (!(p > 0)) return [];
  const mean = 1 / p, done = isDone(state, cin);
  const times = (got, want) => (state.used ? `평균의 ${(got / want).toFixed(2)}배` : "아직 사용 전");
  const tone = (got, want) => (done ? (got / want <= 1 ? "hi" : got / want >= 2 ? "warn" : "") : "");
  const items = [
    { label: "1개로 조건 달성 확률", value: pctText(p) },
    { label: "평균 필요 개수", value: `${fmtInt(mean)}개` },
    { label: "이번 사용 수", value: `${fmtInt(state.used)}개`, note: times(state.used, mean), tone: tone(state.used, mean) },
  ];
  if (input.price > 0) {
    items.push(
      { label: "평균 메소", value: `${fmtNum(mean * input.price)} 메소` },
      { label: "이번 누적 메소", value: `${fmtNum(state.used * input.price)} 메소`, note: times(state.used, mean), tone: tone(state.used, mean) },
    );
  }
  return items;
}

/** 최근 기록 한 줄: "12번째 · STR +55 (5단계) / ... · 환산 118.4 · 이전 유지" */
export function logLine(e, input, cin = input) {
  const summary = input.kind === "weapon"
    ? (() => { const w = weaponStats(e.lines, cin), chu = chuOf(w.atkStage); return `${atkName(input)} ${chu ? `${chu}추` : "없음"} · 보공+데미지 ${w.bd}%`; })()
    : `환산 ${scoreOf(e.lines, cin)}`;
  return `${e.n}번째 · ${e.lines.map(lineText).join(" / ")} · ${summary}${e.kept ? " · 이전 유지" : ""}${e.redraws ? " · 같은 결과라 다시 뽑음" : ""}`;
}

/**
 * 카드 동작을 만든다. root = 강화 탭의 시뮬레이터 영역(안에 formHtml 이 그려져 있어야 함).
 * ctx = { rules, storage?, random?, schedule?, chunk?, autoCap? }  (random·schedule·chunk·autoCap 은 테스트용으로 바꿀 수 있다)
 * 반환 { act(name), change(), dispose() }
 */
export function bindFlame(root, ctx) {
  if (!hasRules(ctx)) return { act() {}, change() {}, dispose() {} };
  const rules = ctx.rules.flame, addOption = ctx.rules.addOption;
  const random = ctx.random ?? Math.random;
  const schedule = ctx.schedule ?? ((fn) => setTimeout(fn, 0));
  const chunk = ctx.chunk ?? CHUNK, cap = ctx.autoCap ?? AUTO_CAP;   // 테스트에서 작은 값으로 바꾼다
  const q = (sel) => root.querySelector(sel);
  const doc = () => root.ownerDocument ?? globalThis.document;

  let input = initialInput(ctx.storage);
  let cin = toCalcInput(input, addOption);
  let error = null, state = newState(), prob = null;
  let token = 0;   // 자동 실행 식별자. 바뀌면 이미 예약된 청크는 아무것도 하지 않는다
  let running = false;

  const setMsg = (text, kind = "muted") => {
    const el = q(outSel("msg"));
    if (!el) return;
    el.textContent = text;
    el.className = kind;
  };

  const readForm = () => {
    const v = (n) => q(inSel(n))?.value;
    return {
      kind: v("kind"), boss: !!q(inSel("boss"))?.checked, level: num(v("level")), base: num(v("base")), flame: v("flame"), job: v("job"),
      score: num(v("score")), chu: Number(v("chu")), sum: v("sum") === "" ? 0 : num(v("sum")), price: v("price") === "" ? 0 : num(v("price")),
    };
  };

  function fillList(el, texts) {
    if (!el) return;
    el.textContent = "";
    const d = doc();
    if (!d?.createElement) return;
    for (const t of texts) {
      const li = d.createElement("li");
      li.textContent = t;
      el.appendChild(li);
    }
  }

  const impossible = () => prob === 0;

  function draw() {
    const show = (name, items) => fillTiles(q(outSel(name)), items);
    const set = (act, disabled) => { const b = q(`[data-sim-act="flame:${act}"]`); if (b) b.disabled = disabled; };
    const stop = q('[data-sim-act="flame:stop"]');
    if (stop) stop.hidden = !running;
    set("step", !!error); set("auto", !!error || impossible());
    const note = q(outSel("cmpnote"));
    if (error) {
      show("current", []); show("total", []); show("compare", []);
      if (note) note.textContent = "";
      fillList(q(outSel("log")), []);
      return;
    }
    show("current", currentItems(input, state, cin));
    show("total", totalItems(input, state, cin));
    show("compare", compareItems(input, prob, state, cin));
    if (note) note.textContent = compareNote(input, prob, state);
    fillList(q(outSel("log")), [...state.log].reverse().map((e) => logLine(e, input, cin)));
  }

  function reset(note = "") {
    token++; running = false;
    cin = toCalcInput(input, addOption);
    error = inputError(cin);
    state = newState();
    prob = null;
    if (!error) {
      try { prob = successProbability(rules, cin); } catch (err) { error = err.message; }
    }
    setMsg(error ?? note, error ? "err" : "muted");
    draw();
  }

  const done = () => isDone(state, cin);
  const finishMsg = () => `목표 달성 — 불꽃 ${fmtInt(state.used)}개 사용${input.price > 0 ? `, ${fmtNum(state.used * input.price)} 메소` : ""}.`;

  function stepOnce() {
    if (error) return;
    if (done()) { setMsg("이미 목표를 달성했습니다. 초기화하면 다시 시작합니다."); return; }
    state = flameStep(rules, state, cin, random).state;
    setMsg(done() ? finishMsg() : "");
    draw();
  }

  function auto() {
    if (error || running) return;
    if (done()) { setMsg("이미 목표를 달성했습니다. 초기화하면 다시 시작합니다."); return; }
    if (impossible()) { setMsg("이 조건은 나올 수 없어 자동 실행을 하지 않습니다.", "err"); return; }
    const mine = ++token;
    running = true;
    let ran = 0;
    setMsg("자동 사용 중…");
    const tick = () => {
      if (mine !== token) return;
      const r = runUntil(rules, state, cin, random, { maxSteps: Math.min(chunk, cap - ran) });
      state = r.state; ran += r.steps;
      if (r.reached) { running = false; setMsg(finishMsg()); }
      else if (ran >= cap) {
        running = false;
        setMsg(`안전 상한 ${fmtInt(cap)}개에 도달해 멈췄습니다 (현재 ${fmtInt(state.used)}개 사용). 다시 누르면 이어서 진행합니다.`, "err");
      } else setMsg(`자동 사용 중… ${fmtInt(state.used)}개`);
      draw();
      if (running) schedule(tick);
    };
    draw();
    schedule(tick);
  }

  function stop() {
    if (!running) return;
    token++; running = false;
    setMsg(`중지했습니다 (${fmtInt(state.used)}개 사용).`);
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
      // 선택 항목은 허용 목록으로 정리하고, 숫자 칸은 틀린 값을 그대로 둬서 inputError 가 이유를 알리게 한다
      input = { ...normalizeInput(raw, DEFAULT_INPUT), level: raw.level, base: raw.base, score: raw.score, sum: raw.sum, price: raw.price };
      store.save(KEY, input, ctx.storage);
      reset(state.used ? "입력을 바꿔 처음부터 다시 시작합니다." : "");
    },
    dispose() { token++; running = false; },
  };
  reset();
  return apis;
}

export const flameCard = { id: "flame", title: "환생의 불꽃(추가옵션)", body: flameBody, bind: bindFlame };
