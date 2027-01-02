// 진입점: data/app.json을 읽어 화면을 그리고 탭·백업 동작을 연결합니다.
import { esc } from "./format.js";
import { bindFolds } from "./fold.js";
import * as store from "./store.js";
import {
  characterPane, heroInnerHtml, eventCard, endingSoonCard, rosterCard, accountCard, updatesCard, backupCard, moreTabHtml,
} from "./render.js";
import { bindPower } from "./power.js";
import { bindCharView, wideScreen } from "./charview.js";
import { eventFilterHtml, bindEventFilter } from "./eventfilter.js";
import { bindHyperStat } from "./hyperstat.js";
import { bindChallengers } from "./challengers.js";
import { bindUpgrade } from "./upgrade.js";
import { bindEventValue } from "./eventvalue.js";
import { unionCardHtml, bindUnion } from "./union.js";
import { renderGoalsTab } from "./goals.js";
import { migrateTabs, renderEnhanceTab } from "./enhancetab.js";
import { setupTabs, tabScrollTop } from "./tabs.js";

const $ = (sel, root = document) => root.querySelector(sel);

async function getJSON(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`데이터를 불러오지 못했습니다 (${url}, HTTP ${res.status})`);
  return res.json();
}

async function loadData() {
  const [app, level, hexa, symbol, starforce, potential, potentialMeta, setups, addOption, hyperStat, starforceStats, flame, challengers, hexaEffect, hexaStat, guideVideos, union] = await Promise.all([
    ...["data/app.json", "rules/level.json", "rules/hexa.json", "rules/symbol.json", "rules/starforce.json",
      "rules/potential.json", "rules/potential_meta.json", "rules/setups.json", "rules/add_option.json",
      "rules/hyperstat.json", "rules/starforce_stats.json", "rules/flame.json"].map(getJSON),
    // 챌린저스 시즌 카드 전용 규칙: 못 읽어도 다른 화면은 그대로 그린다(카드만 빠짐)
    getJSON("rules/challengers.json").catch((err) => { console.warn(err); return null; }),
    // HEXA 효과 표: 못 읽으면 강화 효율 카드의 HEXA 절은 비용만 보여 준다
    getJSON("rules/hexa_effect.json").catch((err) => { console.warn(err); return null; }),
    // 강화 탭 헥사 스탯 카드 전용 규칙: 못 읽으면 그 카드만 안내 한 줄을 보인다
    getJSON("rules/hexa_stat.json").catch((err) => { console.warn(err); return null; }),
    // 카드의 가이드 영상 목록: 못 읽으면 영상만 빠진다
    getJSON("rules/guide_videos.json").catch((err) => { console.warn(err); return null; }),
    // 계정·설정 탭 유니온 육성 순서: 못 읽으면 그 카드만 빠진다
    getJSON("rules/union.json").catch((err) => { console.warn(err); return null; })]);
  app.rules = { level, hexa, symbol, starforce, potential, potentialMeta, setups, addOption, hyperStat, starforceStats, flame, challengers, hexaEffect, hexaStat, guideVideos, union };
  return app;
}

function setupBackup() {
  const msg = $("#backup-msg");
  $("#export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(store.exportAll(), null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `maple-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    msg.textContent = "백업 파일을 내려받았습니다.";
  });
  $("#import-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const n = store.importAll(JSON.parse(await file.text()));
      msg.textContent = `${n}개 항목을 가져왔습니다. 새로고침하면 적용됩니다.`;
    } catch (err) {
      msg.textContent = err instanceof SyntaxError ? "JSON 파일이 아닙니다." : err.message;
    }
    e.target.value = "";
  });
}

function onPresetClick(event) {
  const button = event.target.closest?.(".presets button[data-p]");
  if (!button) return;
  const group = button.closest(".presets");
  const card = group.closest("[data-preset-group]");
  if (!card || card.dataset.presetGroup !== group.dataset.group) return;
  group.querySelectorAll("button[data-p]").forEach((b) => {
    const selected = b.dataset.p === button.dataset.p;
    b.classList.toggle("on", selected);
    b.setAttribute("aria-pressed", String(selected));
  });
  card.querySelectorAll(".preset-body").forEach((body) => {
    body.hidden = body.dataset.p !== button.dataset.p;
  });
}

// 좁은 화면에서 제목(.top)은 밀려 올라가고 큰 탭만 고정되도록, 실제 높이를 style.css 의 변수로 넘긴다
function trackHeaderHeight() {
  const header = $("header"), top = $(".top", header);
  const apply = () => {
    const title = top.getBoundingClientRect().height;
    const { style } = document.documentElement;
    style.setProperty("--title-h", `${title}px`);
    style.setProperty("--nav-h", `${header.getBoundingClientRect().height - title}px`);
  };
  apply();
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(apply);
    observer.observe(top);
    observer.observe($("nav", header));
  } else window.addEventListener("resize", apply);
}

function render(d) {
  const now = Date.now();
  document.title = d.title;
  $("#title").textContent = d.title;
  $("#updated").textContent = `마지막 수집 ${d.generated_at.slice(0, 16).replace("T", " ")} (KST)`;

  const eventsById = new Map(d.events.map((ev) => [ev.notice_id, ev]));
  const chars = d.characters;

  $("#tabs").innerHTML =
    '<button data-t="t-char">캐릭터</button>' +
    `<button data-t="t-event">이벤트 ${d.events.length}</button>` +
    '<button data-t="t-goal">목표</button>' +
    '<button data-t="t-sim">강화</button>' +
    '<button data-t="t-more">계정·설정</button>';

  const sel = chars.map((c, i) => `<button data-t="c${i}">${esc(c.basic.character_name)}</button>`).join("");
  const panes = chars.map((c, i) =>
    `<div class="pane" id="c${i}">${characterPane(c, d.guides[c.basic.character_name], eventsById, now, `c${i}`, d.rules.addOption, d.rules.hyperStat, d.rules, d.events, d.observed_exp)}</div>`).join("");

  trackHeaderHeight();

  $("#app").innerHTML = `
<section id="t-char"><div class="charsel">${sel}</div>${panes || '<p class="muted">수집된 캐릭터가 없습니다.</p>'}</section>
<section id="t-event">${endingSoonCard(d.events, now)}${eventFilterHtml(d.events)}${d.events.map((ev) => eventCard(ev, now)).join("") || '<p class="muted">진행 중인 이벤트가 없습니다.</p>'}</section>
<section id="t-goal"></section>
<section id="t-sim"></section>
<section id="t-more">${moreTabHtml([rosterCard(d.roster), unionCardHtml(d), accountCard(d.account)], [updatesCard(d.updates), backupCard(store.available())])}</section>`;

  migrateTabs();
  renderEnhanceTab($("#t-sim"), d);
  renderGoalsTab($("#t-goal"), { chars, rules: d.rules, observed: d.observed_exp, events: d.events, setupTabs });
  // 큰 탭을 바꾸면 처음부터 보여 준다(안쪽 탭은 보던 자리를 유지). 좁은 화면은 큰 탭 줄이 움직이지 않게 제목이 숨는 위치까지만 올린다.
  // 스크롤 위치는 화면이 바뀌기 전에 읽는다(짧은 화면으로 바뀌면 브라우저가 먼저 줄일 수 있다)
  const title = $("header .top");
  setupTabs($("#tabs"), [...document.querySelectorAll("main > section")], "tab:main", "화면",
    (id, scrollY) => window.scrollTo(0, tabScrollTop({ scrollY, titleHeight: title.getBoundingClientRect().height, wide: wideScreen().matches() })),
    () => window.scrollY);
  setupTabs($("#t-char .charsel"), [...document.querySelectorAll(".pane")], "tab:character", "캐릭터 선택");
  setupBackup();
  const app = $("#app");
  app.removeEventListener("click", onPresetClick);
  app.addEventListener("click", onPresetClick);
  bindFolds($("#app"));
  const charsByGroup = new Map(chars.map((c, i) => [`c${i}`, c]));
  bindHyperStat(app, charsByGroup, d.rules.hyperStat);
  bindChallengers(app);
  bindUpgrade(app, charsByGroup, d.rules, d.events, d.account);
  bindEventValue(app, charsByGroup, d.rules, d.events, d.account);
  bindUnion(app, d);
  bindPower(app, charsByGroup, (c, state) => heroInnerHtml(c, d.guides[c.basic.character_name], state));
  bindCharView(app);
  bindEventFilter(app);
}

loadData().then(render).catch((err) => {
  $("#app").innerHTML = `<div class="card"><p class="err">${esc(err.message)}</p>` +
    '<button class="btn" onclick="location.reload()">다시 시도</button></div>';
  console.error(err);
});
