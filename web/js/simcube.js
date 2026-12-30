// 강화 탭의 "잠재능력·에디셔널 큐브" 카드: 입력 폼 + [1회 재설정]·[조건까지 자동]·[초기화] + 상태·세 줄·누적·기대값 비교·최근 기록.
// 계산은 calc/simcube.js(순수), 여기는 폼 읽기·저장·화면 갱신만 한다. 시뮬 상태(state)는 메모리에만 두고 입력만 store 에 기억한다.
// 이벤트는 강화 탭(sim.js)이 root 에 한 번 위임해 이 카드의 act(name)·change() 로 넘겨 준다.
import { esc, fmtNum, fmtInt, fmtPct } from "./format.js";
import { GRADES, resetCost } from "./calc/potential.js";
import {
  CUBE_KINDS, newState, inputError, cubeStep, runUntil, isDone, isDeadEnd, deadEndGrades, conditionMet, contributes, availableLevels, partNames, baselineFor,
} from "./calc/simcube.js";
import { CONDITIONS, condText } from "./potgoal.js";
import { fillTiles } from "./tiles.js";
import * as store from "./store.js";

export const KEY = "sim:cube";
export const CHUNK = 2000;     // 자동 실행에서 한 번(setTimeout 한 번)에 돌리는 시도 수
export const AUTO_CAP = 1e6;   // 자동 실행 한 번의 안전 상한
export const STATS = ["STR", "DEX", "INT", "LUK", "최대 HP"];
export const ATKS = ["공격력", "마력"];
const KIND_LABEL = { main: "잠재능력 (윗잠)", additional: "에디셔널 잠재능력" };

export const DEFAULT_INPUT = {
  kind: "main", part: "모자", level: 150, from: "epic", target: "legendary", cond: "none", stat: "STR", atk: "공격력", min: 21,
};

const inSel = (n) => `[data-sim-in="cube:${n}"]`;
const outSel = (n) => `[data-sim-out="cube:${n}"]`;
const num = (v) => (v === "" || v == null ? NaN : Number(v));
const isInt = (v) => typeof v === "number" && Number.isInteger(v);

/** 레벨은 선택한 종류·부위에서 확률표가 있는 레벨만 허용한다. 목록에 없으면 첫 값(목록이 비면 기본값) */
function levelFor(r, tables, defaults) {
  const kind = CUBE_KINDS.includes(r.kind) ? r.kind : defaults.kind;
  const part = partNames(tables).includes(r.part) ? r.part : defaults.part;
  const levels = availableLevels(tables, kind, part);
  return levels.includes(r.level) ? r.level : (levels[0] ?? defaults.level);
}

/** 저장값·폼 값을 입력으로 정리. 허용 목록 밖이면 defaults 의 값을 쓴다. 레벨·기준값의 범위는 inputError 가 따로 본다 */
export function normalizeInput(raw, tables, defaults = DEFAULT_INPUT) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
  return {
    kind: pick(r.kind, CUBE_KINDS, defaults.kind),
    part: pick(r.part, partNames(tables), defaults.part),
    level: levelFor(r, tables, defaults),
    from: pick(r.from, GRADES, defaults.from),
    target: pick(r.target, GRADES, defaults.target),
    cond: pick(r.cond, Object.keys(CONDITIONS), defaults.cond),
    stat: pick(r.stat, STATS, defaults.stat),
    atk: pick(r.atk, ATKS, defaults.atk),
    min: isInt(r.min) ? r.min : defaults.min,
  };
}

/** 폼 입력 → 계산 입력({kind, part, level, from, target, cond}). cond 는 makePredicate 용 객체 또는 null */
export function toCalcInput(f) {
  return { kind: f.kind, part: f.part, level: f.level, from: f.from, target: f.target, cond: CONDITIONS[f.cond]?.make?.(f) ?? null };
}

export function initialInput(tables, storage) {
  return normalizeInput(store.load(KEY, null, storage), tables, DEFAULT_INPUT);
}

const NO_TABLE = "확률표 없음";
const levelOptions = (levels, cur) => (levels.length
  ? levels.map((lv) => `<option value="${lv}"${lv === cur ? " selected" : ""}>Lv.${lv}</option>`).join("")
  : `<option value="" disabled selected>${NO_TABLE}</option>`);

function formHtml(tables, meta, f) {
  const opt = (value, label, on) => `<option value="${esc(value)}"${on ? " selected" : ""}>${esc(label)}</option>`;
  const sel = (name, label, options) => `<label>${esc(label)} <select data-sim-in="cube:${name}">${options}</select></label>`;
  const gradeOpts = (cur) => GRADES.map((g) => opt(g, meta.grade_names[g], g === cur)).join("");
  return `<div class="goal-form sim-form">
${sel("kind", "종류", CUBE_KINDS.map((k) => opt(k, KIND_LABEL[k], k === f.kind)).join(""))}
${sel("part", "부위", partNames(tables).map((p) => opt(p, p, p === f.part)).join(""))}
${sel("level", "장비 레벨", levelOptions(availableLevels(tables, f.kind, f.part), f.level))}
<p class="muted">확률표는 공식 확률 검색에서 받은 부위·레벨만 있습니다(<code>python -m collector.fetch_potential</code>로 추가). 종류·부위를 바꾸면 고를 수 있는 레벨이 바뀝니다.</p>
${sel("from", "시작 등급 (현재)", gradeOpts(f.from))}
${sel("target", "목표 등급", gradeOpts(f.target))}
<fieldset class="sf-opts"><legend>옵션 조건 (선택)</legend>
${sel("cond", "조건", Object.entries(CONDITIONS).map(([k, v]) => opt(k, v.label, k === f.cond)).join(""))}
${sel("stat", "주스탯 (주스탯 % 조건에 사용)", STATS.map((s) => opt(s, s, s === f.stat)).join(""))}
${sel("atk", "공격력/마력 (공·마 % 조건에 사용)", ATKS.map((s) => opt(s, s, s === f.atk)).join(""))}
<label>기준값 (이상) <input type="number" inputmode="numeric" step="1" min="1" data-sim-in="cube:min" value="${esc(f.min)}"></label>
<p class="muted">조건을 정하면 목표 등급에 닿은 뒤에도 조건을 만족할 때까지 계속 재설정합니다. 예: 주스탯 % 합계 21 이상(올스탯 포함).</p>
</fieldset>
</div>
<div class="row">
<button type="button" class="btn primary" data-sim-act="cube:step">1회 재설정</button>
<button type="button" class="btn" data-sim-act="cube:auto">조건까지 자동</button>
<button type="button" class="btn" data-sim-act="cube:stop" hidden>중지</button>
<button type="button" class="btn" data-sim-act="cube:reset">초기화</button>
</div>
<p class="muted" data-sim-out="cube:msg"></p>
<div data-sim-out="cube:status"></div>
<h3>현재 세 줄</h3><ul class="list" data-sim-out="cube:lines"></ul>
<h3>누적</h3><div data-sim-out="cube:total"></div>
<h3>기대값과 비교 <span class="sub">(시작 등급 → 목표 기준 평균)</span></h3><p class="muted" data-sim-out="cube:cmpnote"></p><div data-sim-out="cube:compare"></div>
<h3>최근 기록 <span class="sub">(최신이 위)</span></h3><ol class="list" data-sim-out="cube:log"></ol>
<p class="muted">입력을 바꾸면 처음부터 다시 시작합니다(시작 등급의 세 줄은 비어 있는 상태). 입력값은 이 브라우저에 기억하고, 진행 상태는 저장하지 않습니다. 메소 재설정 기준이며 등급 상승 확률·천장·비용과 줄별 확률은 잠재능력 목표 탭과 같은 수치표이고, 평균은 이 시뮬과 같은 규칙으로 계산한 값입니다(목표 탭의 평균은 등급이 오르는 순간의 줄을 쓰지 않는 근사라 조금 다를 수 있습니다). "이전과 같은 결과는 다시 뽑음" 규칙은 반영하지 않았습니다.</p>`;
}

/** 이 카드의 HTML 본문 (접이식 카드는 sim.js 가 감싼다) */
export function cubeBody(ctx) {
  if (!hasRules(ctx)) return '<p class="muted">잠재능력 확률표를 불러오지 못해 사용할 수 없습니다.</p>';
  return formHtml(ctx.rules.potential, ctx.rules.potentialMeta, initialInput(ctx.rules.potential, ctx.storage));
}

const hasRules = (ctx) => !!(ctx?.rules?.potential?.index && ctx.rules.potentialMeta?.tier);

/** 확률 표기: 끝의 0은 떼어 "3.500%" 대신 "3.5%", "15.000%" 대신 "15%" */
export const pctText = (p) => fmtPct(p, p < 0.001 ? 4 : 3, { floor: 0.00001 }).replace(/(\.\d*?)0+%$/, "$1%").replace(/\.%$/, "%");

/** 현재 상태 타일: 등급(목표 도달 시 hi), 천장까지 남은 횟수, 다음 1회 비용, 조건 만족 여부 */
export function statusItems(meta, f, cin, state) {
  const ko = meta.grade_names, done = isDone(state, cin);
  const items = [{
    label: "현재 등급", value: ko[state.grade],
    note: done ? "목표 도달" : `목표 ${ko[cin.target]}${cin.cond ? ` + ${condText(f)}` : ""}`, tone: done ? "hi" : "",
  }];
  if (state.grade === "legendary") items.push({ label: "천장까지", value: "최고 등급", note: "더 오를 등급이 없습니다" });
  else {
    const t = meta.tier[cin.kind][state.grade], left = t.ceiling ? t.ceiling - state.pity : null;
    items.push({
      label: "천장까지 남은 횟수", value: left == null ? "천장 없음" : `${left}회`,
      note: left === 1 ? "다음 시도는 확정 상승" : `상승 확률 ${pctText(t.rate)}${t.ceiling ? ` · 천장 ${t.ceiling}회` : ""}`,
    });
  }
  items.push({ label: "다음 1회 비용", value: `${fmtNum(resetCost(meta, cin.kind, cin.level, state.grade))} 메소` });
  if (cin.cond) {
    const met = conditionMet(state, cin);
    items.push({ label: "옵션 조건", value: state.attempts ? (met ? "만족" : "불만족") : "시도 전", note: condText(f), tone: met ? "hi" : "" });
  }
  return items;
}

export function totalItems(state) {
  return [
    { label: "시도 수", value: `${fmtInt(state.attempts)}회` },
    { label: "사용 메소", value: `${fmtNum(state.meso)} 메소` },
    { label: "등급 상승 횟수", value: `${fmtInt(state.tierUps)}회` },
  ];
}

export const DEAD_MSG = "현재 등급에서는 조건을 만족할 수 없어 더 진행할 수 없습니다(초기화 필요).";

/**
 * 기대값을 계산할 수 없을 때(끝낼 수 없는 조건) 비교 영역에 보일 안내 한 줄. 계산할 수 있으면 "".
 * 모든 등급에서 조건 확률이 0이면 "나올 수 없는 조건", 일부 등급만 0이면 그 등급으로 오르면 끝나지 않을 수 있다고 알린다.
 */
export function compareNote(baseline, meta) {
  if (!baseline || (Number.isFinite(baseline.attempts) && Number.isFinite(baseline.meso) && baseline.meso > 0)) return "";
  const zero = (baseline.probs ?? []).filter((p) => p.prob === 0);
  if (zero.length && zero.length < baseline.probs.length) {
    return `${zero.map((p) => meta?.grade_names?.[p.grade] ?? p.grade).join("·")}로 오르면 이 조건이 나오지 않아 끝나지 않을 수 있어 평균을 계산할 수 없습니다.`;
  }
  return "이 조건은 평균을 계산할 수 없습니다(나올 수 없는 조건).";
}

/** 기대값 비교 타일. baseline = baselineFor() 결과(시뮬과 같은 규칙의 정확한 평균, 시작 입력 기준) */
export function compareItems(meta, baseline, state, cin) {
  if (!baseline || compareNote(baseline, meta)) return [];
  const done = isDone(state, cin), ko = meta.grade_names;
  const times = (got, want) => (state.attempts ? `평균의 ${(got / want).toFixed(2)}배` : "아직 시도 전");
  const tone = (got, want) => (done ? (got / want <= 1 ? "hi" : got / want >= 2 ? "warn" : "") : "");
  const items = [];
  if (baseline.probs?.length) {
    const [first, ...rest] = baseline.probs;
    items.push({
      label: "조건 1회 확률", value: pctText(first.prob),
      note: rest.length ? `${ko[first.grade]} 기준 · ${rest.map((r) => `${ko[r.grade]} ${pctText(r.prob)}`).join(" · ")}` : `${ko[first.grade]} 기준`,
    });
  }
  items.push(
    { label: "평균 시도 수", value: `${fmtInt(baseline.attempts)}회` },
    { label: "이번 시도 수", value: `${fmtInt(state.attempts)}회`, note: times(state.attempts, baseline.attempts), tone: tone(state.attempts, baseline.attempts) },
    { label: "평균 메소", value: `${fmtNum(baseline.meso)} 메소` },
    { label: "이번 누적 메소", value: `${fmtNum(state.meso)} 메소`, note: times(state.meso, baseline.meso), tone: tone(state.meso, baseline.meso) },
  );
  return items;
}

/** 최근 기록 한 줄: "유니크 → 레전드리 ↑ · 보스 몬스터 데미지 +40% / ..." (등급이 그대로면 "유니크 · ...") */
export function logLine(meta, e) {
  const ko = meta.grade_names, lines = e.lines.join(" / ");
  return e.tierUp ? `${ko[e.from]} → ${ko[e.to]} ↑${e.ceilingHit ? " (천장)" : ""} · ${lines}` : `${ko[e.to]} · ${lines}`;
}

/**
 * 카드 동작을 만든다. root = 강화 탭의 시뮬레이터 영역(안에 formHtml 이 그려져 있어야 함).
 * ctx = { rules, storage?, random?, schedule?, chunk?, autoCap? }  (random·schedule·chunk·autoCap 은 테스트용으로 바꿀 수 있다)
 * 반환 { act(name), change(), dispose() }
 */
export function bindCube(root, ctx) {
  if (!hasRules(ctx)) return { act() {}, change() {}, dispose() {} };
  const tables = ctx.rules.potential, meta = ctx.rules.potentialMeta;
  const random = ctx.random ?? Math.random;
  const schedule = ctx.schedule ?? ((fn) => setTimeout(fn, 0));
  const chunk = ctx.chunk ?? CHUNK, cap = ctx.autoCap ?? AUTO_CAP;   // 테스트에서 작은 값으로 바꾼다
  const q = (sel) => root.querySelector(sel);
  const doc = () => root.ownerDocument ?? globalThis.document;

  let input = initialInput(tables, ctx.storage);
  let cin = toCalcInput(input);
  let error = null, state = newState(input.from), baseline = null;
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
    return { kind: v("kind"), part: v("part"), level: num(v("level")), from: v("from"), target: v("target"), cond: v("cond"), stat: v("stat"), atk: v("atk"), min: num(v("min")) };
  };

  /** 종류·부위에 맞는 레벨 목록으로 select 를 다시 채우고 현재 레벨을 고른다 */
  function syncLevels() {
    const el = q(inSel("level")), d = doc();
    if (!el || !d?.createElement) return;
    const levels = availableLevels(tables, input.kind, input.part);
    el.textContent = "";
    const add = (value, text, disabled = false) => {
      const o = d.createElement("option");
      o.value = value; o.textContent = text;
      if (disabled) o.disabled = true;
      el.appendChild(o);
    };
    if (levels.length) levels.forEach((lv) => add(String(lv), `Lv.${lv}`));
    else add("", NO_TABLE, true);
    el.value = levels.length ? String(input.level) : "";
  }

  function fillList(el, texts, marks = []) {
    if (!el) return;
    el.textContent = "";
    const d = doc();
    if (!d?.createElement) return;
    texts.forEach((t, i) => {
      const li = d.createElement("li");
      li.textContent = (marks[i] ? "▶ " : "") + t;
      el.appendChild(li);
    });
  }

  function draw() {
    const show = (name, items) => fillTiles(q(outSel(name)), items);
    const stop = q('[data-sim-act="cube:stop"]');
    if (stop) stop.hidden = !running;
    if (error) {
      show("status", []); show("total", []); show("compare", []);
      const note = q(outSel("cmpnote"));
      if (note) note.textContent = "";
      fillList(q(outSel("lines")), []); fillList(q(outSel("log")), []);
      return;
    }
    show("status", statusItems(meta, input, cin, state));
    show("total", totalItems(state));
    show("compare", compareItems(meta, baseline, state, cin));
    const note = q(outSel("cmpnote"));
    if (note) note.textContent = compareNote(baseline, meta);
    fillList(q(outSel("lines")), state.lines, state.lines.map((n) => contributes(cin.cond, n)));
    fillList(q(outSel("log")), [...state.log].reverse().map((e) => logLine(meta, e)));
  }

  function reset(note = "") {
    token++; running = false;
    cin = toCalcInput(input);
    error = inputError(tables, meta, cin);
    if (!error) cin.deadGrades = deadEndGrades(tables, meta, cin);   // 등급별 조건 확률은 입력마다 한 번만 계산해 둔다
    state = newState(GRADES.includes(input.from) ? input.from : "rare");
    baseline = error ? null : baselineFor(tables, meta, cin);
    setMsg(error ?? note, error ? "err" : "muted");
    draw();
  }

  const done = () => isDone(state, cin);
  const finishMsg = () => `목표 도달 — ${fmtInt(state.attempts)}회, ${fmtNum(state.meso)} 메소 사용, 등급 상승 ${fmtInt(state.tierUps)}회.`;

  function stepOnce() {
    if (error) return;
    if (done()) { setMsg("이미 목표에 도달했습니다. 초기화하면 다시 시작합니다."); return; }
    if (isDeadEnd(state, cin)) { setMsg(DEAD_MSG, "err"); return; }
    state = cubeStep(tables, meta, state, cin, random).state;
    setMsg(done() ? finishMsg() : isDeadEnd(state, cin) ? DEAD_MSG : "", isDeadEnd(state, cin) ? "err" : "muted");
    draw();
  }

  function auto() {
    if (error || running) return;
    if (done()) { setMsg("이미 목표에 도달했습니다. 초기화하면 다시 시작합니다."); return; }
    if (isDeadEnd(state, cin)) { setMsg(DEAD_MSG, "err"); return; }
    const mine = ++token;
    running = true;
    let ran = 0;
    setMsg("자동 재설정 중…");
    const tick = () => {
      if (mine !== token) return;
      const r = runUntil(tables, meta, state, cin, random, { maxSteps: Math.min(chunk, cap - ran) });
      state = r.state; ran += r.steps;
      if (r.reached) { running = false; setMsg(finishMsg()); }
      else if (r.deadEnd) { running = false; setMsg(DEAD_MSG, "err"); }
      else if (ran >= cap) {
        running = false;
        setMsg(`안전 상한 ${fmtInt(cap)}회에 도달해 멈췄습니다 (현재 ${meta.grade_names[state.grade]}, ${fmtInt(state.attempts)}회). 다시 누르면 이어서 진행합니다.`, "err");
      } else setMsg(`자동 재설정 중… ${fmtInt(state.attempts)}회`);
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
      // 선택 항목(레벨 포함)은 허용 목록으로 정리하고, 기준값 칸은 틀린 값을 그대로 둬서 inputError 가 이유를 알리게 한다
      input = { ...normalizeInput(raw, tables, DEFAULT_INPUT), min: raw.min };
      store.save(KEY, input, ctx.storage);
      syncLevels();
      reset(state.attempts ? "입력을 바꿔 처음부터 다시 시작합니다." : "");
    },
    dispose() { token++; running = false; },
  };
  reset();
  return apis;
}

export const cubeCard = { id: "cube", title: "잠재능력·에디셔널 큐브", body: cubeBody, bind: bindCube };
