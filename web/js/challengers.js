// 챌린저스 월드 "시즌 스펙업" 카드. 규칙은 rules/challengers.json, 여기서는 HTML 생성과 체크(단계별·주간 할 일) 저장만 합니다.
// HTML 생성(challengersCard)은 DOM 없이 테스트할 수 있는 순수 함수입니다(저장소는 인자로 주입).
import { esc, DAY } from "./format.js";
import { foldCard, fold } from "./fold.js";
import { load, save } from "./store.js";
import { buildExpTable, remainingExp, dailyExpGain } from "./calc/level.js";

const KST_OFFSET = 9 * 36e5;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const THURSDAY = 4;
const NOTICE_URL = "https://maplestory.nexon.com/News/Event/";

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : "");
const stamp = (now) => (now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : Number(now));

/** 시각 → KST 기준 날짜 "YYYY-MM-DD" */
export function kstDate(now) {
  return new Date(stamp(now) + KST_OFFSET).toISOString().slice(0, 10);
}

/** 시각 → 그 시각이 속한 주의 시작(KST 목요일 00:00)의 날짜 "YYYY-MM-DD". 수요일 23:59는 지난주, 목요일 00:00부터 새 주 */
export function weekStart(now) {
  const kst = new Date(stamp(now) + KST_OFFSET);
  const back = (kst.getUTCDay() - THURSDAY + 7) % 7;
  return new Date(kst.getTime() - back * DAY).toISOString().slice(0, 10);
}

/** 주간 체크 저장 키. 캐릭터 이름과 주 시작 날짜가 들어가 주가 바뀌면 자동으로 빈 상태가 된다 */
export function weeklyKey(name, now) {
  return `challengers:weekly:${name}:${weekStart(now)}`;
}

/** 단계별 할 일 체크 저장 키. 시즌 시작 날짜와 단계 시작 날짜가 들어가 시즌·단계가 바뀌면 빈 상태가 된다 */
export function phaseKey(name, seasonStart, from) {
  return `challengers:phase:${name}:${kstDate(seasonStart)}:${from}`;
}

const loadChecked = (key, storage) => {
  const saved = load(key, [], storage);
  return new Set(arr(saved).filter((id) => typeof id === "string"));
};

// 규칙 형식 확인: 시즌 이름·월드 접두사·시각 3개(시작, 미션 마감, 월드 종료)가 있어야 카드를 그린다
function validSeason(rules) {
  const s = rules?.season;
  if (!s || typeof s !== "object") return null;
  const start = Date.parse(str(s.start)), end = Date.parse(str(s.world_end));
  if (!str(s.world_prefix) || Number.isNaN(start) || Number.isNaN(end)) return null;
  return { season: s, start, end };
}

function missionHtml(season, today) {
  const missionEnd = Date.parse(str(season.mission_end));
  const name = esc(season.name || "챌린저스 월드");
  if (Number.isNaN(missionEnd)) return `<p><b>${name}</b></p>`;
  const endDate = kstDate(missionEnd);
  const left = Math.round((Date.parse(endDate) - Date.parse(today)) / DAY);
  if (left >= 0) {
    return `<p><b>${name}</b> · 미션 마감 <b>${left === 0 ? "D-day(오늘)" : `D-${esc(left)}`}</b> ` +
      `<span class="sub">${esc(endDate)} 까지</span></p>`;
  }
  const claim = DATE_RE.test(str(season.claim_until)) ? ` 보상 수령 기한은 ${esc(season.claim_until)}까지입니다.` : "";
  return `<p><b>${name}</b> · 미션이 끝났습니다.${claim}</p>`;
}

// 할 일 한 줄. level 항목은 캐릭터 레벨로 자동 판정(저장하지 않음), id가 있으면 수동 체크, 그 밖(예전 문자열 형식)은 문구만
function todoHtml(t, level, done) {
  const text = typeof t === "string" ? t : str(t?.text);
  if (!text) return "";
  const id = str(t?.id);
  const box = (attrs, note = "") => `<li><label><input type="checkbox" ${attrs}> ${esc(text)}${note}</label></li>`;
  if (Number.isInteger(t?.level)) {
    return box(`data-chal-auto="${esc(id)}"${level !== null && level >= t.level ? " checked" : ""} disabled`,
      ' <span class="sub">(레벨로 자동 체크)</span>');
  }
  if (!id) return `<li><span>${esc(text)}</span></li>`;
  return box(`data-chal-phase="${esc(id)}"${done.has(id) ? " checked" : ""}`);
}

// level = 캐릭터 레벨(숫자가 아니면 null: 달성 판정 없음), season = { name, start }는 체크 저장 키용
function phaseHtml(phases, today, level, season, storage) {
  const dated = arr(phases).filter((p) => DATE_RE.test(str(p?.from)) && DATE_RE.test(str(p?.to)));
  const phase = dated.find((p) => p.from <= today && today <= p.to);
  if (!phase) return "";
  let goal = "";
  if (Number.isFinite(phase.level_goal)) {
    goal = ` · 목표 <b>Lv.${esc(phase.level_goal)}</b>`;
    if (level !== null && level >= phase.level_goal) {
      goal += ' <span class="good">달성</span>';
      const next = dated.find((p) => p.from > phase.to && Number.isFinite(p.level_goal) && p.level_goal > level);
      if (next) goal += ` · 다음 목표 Lv.${esc(next.level_goal)}${str(next.name) ? ` (${esc(next.name)})` : ""}`;
    }
  }
  const key = phaseKey(season.name, season.start, phase.from);
  const done = loadChecked(key, storage);
  const items = arr(phase.todos).map((t) => todoHtml(t, level, done)).join("");
  return `<h3>지금 단계 <span class="sub">${esc(phase.name)} (${esc(phase.from)} ~ ${esc(phase.to)})${goal}</span></h3>` +
    (items ? `<div data-chal-box data-chal-key="${esc(key)}"><ul class="list">${items}</ul></div>` : "");
}

// 힐데 예상 일수: 목표 탭(goalresults.js)과 같은 계산. 남은 경험치를 최근 기록의 하루 평균 획득 경험치(절대값)로 나눈다. 계산할 수 없으면 null
function estimateDays(c, levelRules, observed, target) {
  if (!levelRules?.exp) return null;
  const table = buildExpTable(levelRules, observed);
  const { remaining } = remainingExp({ level: c.basic.character_level, exp: c.basic.character_exp }, target, table);
  const perDay = dailyExpGain(c.history, table);
  if (remaining == null || !(perDay > 0)) return null;
  return Math.ceil(remaining / perDay);
}

// 예상 일수를 미션 마감(KST 날짜)까지 남은 날과 비교한 한 줄. 마감 날짜가 없거나 지났으면 빈 문자열
function seasonFitHtml(days, level, missionEnd, today) {
  const end = Date.parse(str(missionEnd));
  if (Number.isNaN(end)) return "";
  const left = Math.round((Date.parse(kstDate(end)) - Date.parse(today)) / DAY);
  if (left < 0) return "";
  return days <= left ? `<p><span class="good">지금 속도면 시즌 안에 Lv.${esc(level)} 도달 가능(대략)</span></p>`
    : `<p class="err">지금 속도로는 시즌 안에 Lv.${esc(level)} 도달이 어려움(대략)</p>`;
}

function bossHtml(c, boss, levelRules, observed, missionEnd, today) {
  const levels = arr(boss?.levels).filter((l) => Number.isFinite(l?.level));
  if (!levels.length) return "";
  const level = Number(c.basic.character_level);
  const title = `<h3>${esc(boss.name || "시즌 보스")} 도전</h3>`;
  const next = Number.isFinite(level) ? levels.find((l) => l.level > level) : null;
  if (!Number.isFinite(level)) return "";
  if (!next) return `${title}<p><span class="good">모든 난이도 도전 가능</span></p>`;
  const days = estimateDays(c, levelRules, observed, next.level);
  const eta = days == null ? "" : ` · 지금 속도로 약 ${esc(days)}일 <span class="sub">(대략)</span>`;
  return `${title}<p>다음 목표 <b>${esc(next.difficulty)} Lv.${esc(next.level)}</b> · 남은 레벨 ${esc(next.level - level)}${eta}</p>` +
    (days == null ? "" : seasonFitHtml(days, next.level, missionEnd, today));
}

function tiersHtml(tiers, goalTier, foldId) {
  const list = arr(tiers).filter((t) => t && typeof t.name === "string");
  if (!list.length) return "";
  const row = (t, isGoal) => `<li><span>${isGoal ? `<b>${esc(t.name)}</b> <span class="chip new">목표</span>` : esc(t.name)}` +
    `<br><span class="sub">${esc(arr(t.rewards).join(" · "))}</span></span></li>`;
  let goalAt = list.findIndex((t) => t.goal === true);
  if (goalAt < 0 && goalTier) goalAt = list.findIndex((t) => t.name === goalTier);
  const shown = goalAt < 0 ? list : list.slice(0, goalAt + 1);
  const rest = goalAt < 0 ? [] : list.slice(goalAt + 1);
  const rows = shown.map((t, i) => row(t, i === goalAt)).join("");
  const more = rest.length ? fold({ id: foldId, title: `목표 이후 티어 (${rest.length}개)`, cls: "more",
    body: `<ul class="list">${rest.map((t) => row(t, false)).join("")}</ul>` }) : "";
  return `<h3>티어 보상</h3><ul class="list">${rows}</ul>${more}`;
}

function weeklyHtml(weekly, name, now, storage) {
  const today = kstDate(now);
  const items = arr(weekly).filter((w) => typeof w?.id === "string" && w.id && typeof w.text === "string" &&
    !(DATE_RE.test(str(w.until)) && today > w.until));
  if (!items.length) return "";
  const key = weeklyKey(name, now);
  const done = loadChecked(key, storage);
  const boxes = items.map((w) => `<li><label><input type="checkbox" data-chal-weekly="${esc(w.id)}"${done.has(w.id) ? " checked" : ""}> ` +
    `${esc(w.text)}</label></li>`).join("");
  return `<div data-chal-box data-chal-key="${esc(key)}"><h3>이번 주 할 일 <span class="sub">목요일 00:00(KST)에 초기화 · 이번 주 시작 ${esc(weekStart(now))}</span></h3>` +
    `<ul class="list">${boxes}</ul></div>`;
}

function shopHtml(shop) {
  const items = arr(shop).filter((s) => typeof s === "string" && s);
  return items.length ? `<h3>상점 우선순위</h3><ol class="hl">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : "";
}

function noticesHtml(notices) {
  const items = arr(notices).filter((n) => Number.isInteger(n?.id) && n.id > 0);
  return items.length ? `<h3>공지</h3><ul class="hl">${items.map((n) =>
    `<li><a href="${esc(NOTICE_URL + n.id)}" target="_blank" rel="noopener">${esc(n.title || `공지 ${n.id}`)}</a></li>`).join("")}</ul>` : "";
}

function unverifiedHtml(list) {
  const items = arr(list).filter((s) => typeof s === "string" && s);
  return items.length ? '<h3>공지 원문 확인 필요</h3><p class="muted">아래 내용은 공지 본문이 이미지라 확인하지 못했습니다. 공지 원문을 직접 확인하세요.</p>' +
    `<ul class="hl">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "";
}

/**
 * 챌린저스 월드 캐릭터의 시즌 스펙업 카드 HTML. 해당 없으면(규칙 없음·형식 오류·다른 월드·시즌 밖) 빈 문자열.
 * c = 캐릭터(history는 힐데 예상 일수 계산용), rules = rules/challengers.json, now = 시각(ms·Date·ISO 문자열),
 * storage = store.js 에 넘기는 저장소(없으면 localStorage), levelRules = rules/level.json(힐데 예상 일수 계산용, 없으면 남은 레벨만),
 * observed = app.json의 observed_exp(목표 탭과 같은 경험치 표를 만들기 위한 실측값), videos = 본문 맨 아래에 붙일 가이드 영상 HTML
 */
export function challengersCard(c, rules, now, storage, levelRules = null, observed = null, videos = "") {
  const info = validSeason(rules);
  const world = c?.basic?.world_name, name = c?.basic?.character_name;
  const t = stamp(now);
  if (!info || typeof world !== "string" || !world.startsWith(info.season.world_prefix) || Number.isNaN(t)) return "";
  if (t < info.start || t > info.end) return "";
  const today = kstDate(t);
  const id = `char:${name}:challengers`;
  const level = Number.isFinite(c.basic.character_level) ? c.basic.character_level : null;
  // 자주 보지 않는 내용은 "시즌 정보" 접기 하나에 모은다(넣을 것이 없으면 접기도 없다)
  const seasonInfo = tiersHtml(rules.tiers, rules.goal_tier, `${id}:tiers-more`) + shopHtml(rules.shop_priority) +
    noticesHtml(rules.notices) + unverifiedHtml(rules.unverified);
  const body = missionHtml(info.season, today) + phaseHtml(rules.phases, today, level, { name, start: info.start }, storage) +
    weeklyHtml(rules.weekly, name, t, storage) +
    bossHtml(c, rules.boss, levelRules, observed, info.season.mission_end, today) +
    (seasonInfo ? fold({ id: `${id}:season-info`, title: "시즌 정보", body: seasonInfo }) : "") + videos;
  const meta = rules.goal_tier ? `목표 ${esc(rules.goal_tier)}` : "";
  return foldCard({ id, title: "챌린저스 시즌 스펙업", meta, open: true, body });
}

const bound = new WeakMap();

/** 단계별·주간 체크박스 변경을 root 에 한 번만 건다(다시 부르면 이전 리스너를 떼고 새로 건다). 체크 상태는 카드가 그려질 때의 키(data-chal-key)에 저장한다 */
export function bindChallengers(root, storage) {
  if (!root) return;
  const old = bound.get(root);
  if (old) root.removeEventListener("change", old);
  const onChange = (event) => {
    const input = event.target?.closest?.("[data-chal-weekly]") || event.target?.closest?.("[data-chal-phase]");
    const box = input?.closest("[data-chal-box]");
    if (!input || !box || !root.contains(box)) return;
    const key = box.dataset.chalKey;
    if (!key) return;
    const id = input.dataset.chalWeekly ?? input.dataset.chalPhase;
    const done = loadChecked(key, storage);
    if (input.checked) done.add(id); else done.delete(id);
    save(key, [...done], storage);
  };
  root.addEventListener("change", onChange);
  bound.set(root, onChange);
}
