// 캐릭터 탭 카드 안의 "가이드 영상". 목록은 rules/guide_videos.json, 여기서는 주소 해석과 HTML 생성만 합니다(DOM 없이 테스트).
import { esc } from "./format.js";
import { kstDate } from "./challengers.js";

/** 영상을 붙일 수 있는 카드 */
export const TOPICS = ["event", "challengers", "hexa", "symbol", "item", "ability", "hyper", "upgrade", "inner"];

const SHORT_HOST = "youtu.be";
const LONG_HOSTS = ["youtube.com", "www.youtube.com", "m.youtube.com"];
const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const TIME_RE = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const parseUrl = (url) => {
  if (typeof url !== "string") return null;
  try { return new URL(url); } catch { return null; }
};

/** 유튜브 영상 주소 → 영상 ID. https 유튜브의 watch·youtu.be·shorts·live 주소가 아니면 null */
export function youtubeId(url) {
  const u = parseUrl(url);
  // host 는 기본이 아닌 포트를 포함하므로 포트가 붙은 주소도 여기서 걸러진다
  if (!u || u.protocol !== "https:" || u.username || u.password) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  let id = null;
  if (u.host === SHORT_HOST) {
    if (parts.length === 1) id = parts[0];
  } else if (LONG_HOSTS.includes(u.host)) {
    if (parts.length === 1 && parts[0] === "watch") id = u.searchParams.get("v");
    else if (parts.length === 2 && (parts[0] === "shorts" || parts[0] === "live")) id = parts[1];
  }
  return id && ID_RE.test(id) ? id : null;
}

/** 주소의 시작 시각 t(90, 90s, 1m30s, 1h2m3s) → 초. 없거나 알 수 없는 형식이면 0 */
export function startSeconds(url) {
  const m = TIME_RE.exec(parseUrl(url)?.searchParams.get("t") ?? "");
  if (!m) return 0;
  const [h, min, s] = m.slice(1).map((v) => Number(v ?? 0));
  const total = h * 3600 + min * 60 + s;
  return Number.isSafeInteger(total) ? total : 0;
}

const isText = (v) => typeof v === "string" && v.trim() !== "";

// classes 가 없으면 모든 직업. 있는데 직업 이름 목록이 아니면(빈 목록 포함) 잘못된 항목으로 보고 보이지 않는다
function matchesClass(classes, characterClass) {
  if (classes === undefined) return true;
  return Array.isArray(classes) && classes.length > 0 && classes.every(isText) && classes.includes(characterClass);
}

// 실제로 있는 날짜의 "YYYY-MM-DD" 인지(2027-02-30 처럼 다음 달로 넘어가는 값은 거른다)
function isDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(v);
}

// 시각 → 한국 날짜. 날짜로 읽을 수 없으면 null(kstDate 는 이때 예외를 던진다)
function todayOf(now) {
  if (now === null) return null;
  try { return kstDate(now); } catch { return null; }
}

// from·until(양 끝 포함)이 없으면 제한 없음. 형식이 잘못됐으면 보이지 않고, from > until 이면 어떤 날도 들지 않는다
function inPeriod({ from, until }, today) {
  if (from === undefined && until === undefined) return true;
  if (today === null || (from !== undefined && !isDate(from)) || (until !== undefined && !isDate(until))) return false;
  return (from === undefined || from <= today) && (until === undefined || today <= until);
}

function itemHtml(video, id) {
  const start = startSeconds(video.url);
  const href = `https://www.youtube.com/watch?v=${id}${start ? `&t=${start}s` : ""}`;
  return `<li><a href="${esc(href)}" target="_blank" rel="noopener">` +
    `<img src="https://i.ytimg.com/vi/${esc(id)}/mqdefault.jpg" alt="" width="120" height="68" loading="lazy" referrerpolicy="no-referrer">` +
    `<span><b>${esc(video.title)}</b>${isText(video.channel) ? `<span class="sub">${esc(video.channel)}</span>` : ""}</span></a></li>`;
}

/**
 * 한 카드(topic)의 영상 목록 HTML. rules = rules/guide_videos.json 내용, characterClass = 캐릭터 직업 이름,
 * now = 표시 기간(from·until, 한국 날짜)을 판단할 시각(ms·Date·ISO 문자열).
 * 기간 밖이거나 잘못된 항목은 건너뛰고, 보일 영상이 없으면(규칙 없음·형식 오류 포함) 빈 문자열. 순서는 파일 순서
 */
export function videosHtml(rules, topic, characterClass, now = Date.now()) {
  if (!TOPICS.includes(topic) || !Array.isArray(rules?.videos)) return "";
  const today = todayOf(now);
  const items = rules.videos.map((video) => {
    if (video?.topic !== topic || !isText(video.title) || !matchesClass(video.classes, characterClass) || !inPeriod(video, today)) return "";
    const id = youtubeId(video.url);
    return id ? itemHtml(video, id) : "";
  }).join("");
  return items ? `<h3>가이드 영상</h3><ul class="gv">${items}</ul>` : "";
}
