import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOPICS, youtubeId, startSeconds, videosHtml } from "../web/js/guidevideos.js";
import { characterPane } from "../web/js/render.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const CHALLENGERS = read("../web/rules/challengers.json");

// 실제 영상이 아닌 시험용 11자 ID
const ID = "abcDEF_-123";
const URL_OK = `https://youtu.be/${ID}`;
const video = (over = {}) => ({ topic: "hexa", title: "헥사 가이드", url: URL_OK, ...over });
const list = (...videos) => ({ videos });

test("허용하는 유튜브 주소 형식에서 ID를 읽는다", () => {
  for (const url of [
    URL_OK,
    `https://youtu.be/${ID}?si=xyz&t=90`,
    `https://youtu.be/${ID}/`,
    `https://youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}&list=PL123&index=2`,
    `https://m.youtube.com/watch?feature=share&v=${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://youtube.com/live/${ID}?feature=share`,
    `https://WWW.YouTube.com/watch?v=${ID}`,
    `https://www.youtube.com:443/watch?v=${ID}`,
  ]) assert.equal(youtubeId(url), ID, url);
});

test("유튜브 영상이 아닌 주소와 값은 거부한다", () => {
  for (const url of [
    `http://youtu.be/${ID}`,
    `javascript:alert("${ID}")`,
    `https://youtube.com.evil.com/watch?v=${ID}`,
    `https://evilyoutube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://evil.com/youtu.be/${ID}`,
    `https://youtu.be@evil.com/${ID}`,
    `https://user:pw@youtu.be/${ID}`,
    `https://youtu.be:8443/${ID}`,
    "https://www.youtube.com/playlist?list=PL1234567890",
    "https://www.youtube.com/channel/UC123456789",
    "https://www.youtube.com/@abcdefghij",
    "https://www.youtube.com/watch",
    `https://www.youtube.com/embed/${ID}`,
    `https://youtu.be/shorts/${ID}`,
    "https://youtu.be/",
    "https://youtu.be/abcDEF_-12",
    "https://youtu.be/abcDEF_-1234",
    "https://youtu.be/abcDEF.!123",
    "https://www.youtube.com/watch?v=%22%3E%3Cimg%20x",
    `youtu.be/${ID}`,
    "", null, undefined, 123, {}, [URL_OK],
  ]) assert.equal(youtubeId(url), null, String(url));
});

test("시작 시각을 초로 바꾸고 없거나 이상하면 0", () => {
  const at = (t) => startSeconds(`${URL_OK}?t=${t}`);
  assert.equal(at("90"), 90);
  assert.equal(at("90s"), 90);
  assert.equal(at("1m30s"), 90);
  assert.equal(at("2m"), 120);
  assert.equal(at("1h2m3s"), 3723);
  assert.equal(at("0"), 0);
  for (const bad of ["", "abc", "-5", "1.5", "s", "m30s", "30s1m", "9".repeat(30)]) assert.equal(at(bad), 0, bad);
  assert.equal(startSeconds(URL_OK), 0);
  assert.equal(startSeconds("주소 아님"), 0);
  assert.equal(startSeconds(null), 0);
});

test("영상 목록 HTML: 새 창 링크·썸네일·채널, 링크는 ID로 다시 만든다", () => {
  const html = videosHtml(list(video({ url: `https://youtu.be/${ID}?si=track&t=1m30s`, channel: "채널A" })), "hexa", "은월");
  assert.ok(html.startsWith('<h3>가이드 영상</h3><ul class="gv"><li>'));
  assert.ok(html.includes(`href="https://www.youtube.com/watch?v=${ID}&amp;t=90s" target="_blank" rel="noopener"`));
  assert.ok(html.includes(`<img src="https://i.ytimg.com/vi/${ID}/mqdefault.jpg" alt="" width="120" height="68" loading="lazy" referrerpolicy="no-referrer">`));
  assert.ok(html.includes('<b>헥사 가이드</b><span class="sub">채널A</span>'));
  assert.ok(!html.includes("track"));
  // 시작 시각·채널이 없으면 생략
  const plain = videosHtml(list(video()), "hexa", "은월");
  assert.ok(plain.includes(`href="https://www.youtube.com/watch?v=${ID}"`));
  assert.ok(!plain.includes('class="sub"'));
});

test("topic·직업으로 고르고 파일 순서를 지킨다", () => {
  const rules = list(
    video({ title: "첫째" }),
    video({ title: "심볼용", topic: "symbol" }),
    video({ title: "은월 전용", classes: ["은월", "팬텀"] }),
    video({ title: "비숍 전용", classes: ["비숍"] }),
    video({ title: "마지막" }),
  );
  const titles = (topic, cls) => [...videosHtml(rules, topic, cls).matchAll(/<b>(.*?)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(titles("hexa", "은월"), ["첫째", "은월 전용", "마지막"]);
  assert.deepEqual(titles("hexa", "비숍"), ["첫째", "비숍 전용", "마지막"]);
  assert.deepEqual(titles("hexa", undefined), ["첫째", "마지막"]);
  assert.deepEqual(titles("symbol", "은월"), ["심볼용"]);
  assert.equal(videosHtml(rules, "item", "은월"), "");
});

test("빈 목록·null·깨진 형식은 빈 문자열이고 잘못된 항목만 건너뛴다", () => {
  for (const rules of [undefined, null, 0, "videos", [], {}, { videos: null }, { videos: {} }, { videos: "x" }, list()]) {
    assert.equal(videosHtml(rules, "hexa", "은월"), "", JSON.stringify(rules));
  }
  const bad = [null, "문자열", 1, video({ title: "" }), video({ title: "  " }), video({ title: 3 }), video({ url: "https://example.com" }),
    video({ url: undefined }), video({ classes: "은월" }), video({ classes: [] }), video({ classes: [1] })];
  assert.equal(videosHtml(list(...bad), "hexa", "은월"), "");
  assert.equal(videosHtml(list(...bad, video({ title: "정상" })), "hexa", "은월").match(/<li>/g).length, 1);
  // 목록에 없는 topic 은 항목에 적혀 있어도 그리지 않는다
  assert.equal(videosHtml(list(video({ topic: "stat" })), "stat", "은월"), "");
});

test("제목·채널을 이스케이프한다", () => {
  const evil = '<img src=x onerror="a()">&\'';
  const html = videosHtml(list(video({ title: evil, channel: evil })), "hexa", "은월");
  assert.ok(!html.includes("<img src=x"));
  assert.equal(html.split("&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;").length - 1, 2);
});

// --- 카드 안 위치 -----------------------------------------------------------------------------

const NOW = Date.parse("2026-12-20T12:00:00+09:00");
const BASE_RULES = { starforce: {}, starforceStats: {}, symbol: {}, challengers: CHALLENGERS };
const ITEM = { item_equipment_slot: "모자", item_name: "모자", starforce: "17" };
const CHARACTER = {
  basic: { character_name: "영상이", world_name: "챌린저스2", character_class: "은월", character_level: 262, character_exp_rate: "1" },
  hexamatrix: [{ hexa_core_name: "코어", hexa_core_type: "스킬 코어", hexa_core_level: 1 }],
  symbol: [{ symbol_name: "심볼", symbol_level: 5 }],
  item: [ITEM], item_presets: [[ITEM], [ITEM], []], item_preset_no: 1,
  ability: { grade: "레전드리", preset_no: 1, lines: ["가"], presets: [{ grade: "레전드리", lines: ["가"] }, { grade: "유니크", lines: ["나"] }] },
  hyper_stat: { preset_no: 1, presets: [[{ stat_type: "INT", stat_level: 1 }], [{ stat_type: "LUK", stat_level: 2 }]] },
  propensity: { charisma: 10 },
};
const CARD_OF = {
  event: "char:영상이:guide", challengers: "char:영상이:challengers", hexa: "char:영상이:hexa", symbol: "char:영상이:symbol",
  item: "char:영상이:item", ability: "char:영상이:ability", hyper: "char:영상이:hyper", upgrade: "char:영상이:upgrade",
  inner: "char:영상이:inner",
};
const ALL = list(...TOPICS.map((topic) => video({ topic, title: `영상-${topic}` })));

const pane = (guideVideos, c = CHARACTER) => characterPane(c, null, new Map(), NOW, "c0", null, null,
  guideVideos === undefined ? BASE_RULES : { ...BASE_RULES, guideVideos });
// 카드는 서로 중첩되지 않는다(안쪽 접기는 class="fold")
const cards = (html) => new Map(html.split('<details class="card ').slice(1)
  .map((part) => [/data-fold="([^"]*)"/.exec(part)[1], part]));

test("topic마다 해당 카드 본문 맨 아래에만 영상이 나온다", () => {
  const plain = pane(undefined);
  for (const topic of TOPICS) {
    const rules = list(video({ topic, title: `영상-${topic}` }));
    const html = pane(rules);
    const v = videosHtml(rules, topic, "은월");
    assert.equal(html.split(v).length - 1, 1, topic);
    assert.ok(cards(html).get(CARD_OF[topic])?.includes(`${v}</div></details>`), topic);
    // 영상 조각을 빼면 기존 출력과 완전히 같다
    assert.equal(html.replace(v, ""), plain, topic);
  }
});

test("프리셋 카드에 프리셋 본문이 없어도 영상이 남는다", () => {
  const c = { ...CHARACTER, item_presets: undefined, ability: { grade: "레전드리", lines: ["가"] } };
  const rules = list(video({ topic: "item" }), video({ topic: "ability" }));
  const found = cards(pane(rules, c));
  for (const topic of ["item", "ability"]) {
    const card = found.get(CARD_OF[topic]);
    assert.ok(!card.includes("preset-body"), topic);
    assert.ok(card.includes(`${videosHtml(rules, topic, "은월")}</div></details>`), topic);
  }
});

test("강화 효율 영상은 다시 그리는 .upgrade-box 바깥 뒤에 둔다", () => {
  const rules = list(video({ topic: "upgrade" }));
  const card = cards(pane(rules)).get(CARD_OF.upgrade);
  assert.match(card, /<div class="upgrade-box"[^>]*><\/div><h3>가이드 영상<\/h3>/);
});

test("카드가 없는 캐릭터에게는 영상도 없다", () => {
  const c = { basic: { character_name: "빈캐릭터", world_name: "스카니아", character_class: "은월" } };
  const html = characterPane(c, null, new Map(), NOW, "c0", null, null, { guideVideos: ALL });
  assert.deepEqual([...html.matchAll(/<b>영상-(\w+)<\/b>/g)].map((m) => m[1]), ["event"]);
});

test("보일 영상이 없으면 characterPane 출력이 기존과 같다", () => {
  const plain = pane(undefined);
  assert.ok(!plain.includes("가이드 영상"));
  for (const rules of [null, list(), { videos: "깨짐" }, list(video({ classes: ["비숍"] })), list(video({ url: "https://example.com" }))]) {
    assert.equal(pane(rules), plain, JSON.stringify(rules));
  }
});

// --- 실제 규칙 파일 ---------------------------------------------------------------------------

test("web/rules/guide_videos.json 의 모든 항목이 화면에 나올 수 있다", () => {
  const rules = read("../web/rules/guide_videos.json");
  assert.ok(Array.isArray(rules.videos));
  rules.videos.forEach((v, i) => {
    const where = `videos[${i}]`;
    assert.ok(TOPICS.includes(v?.topic), `${where} topic`);
    assert.ok(typeof v.title === "string" && v.title.trim() !== "", `${where} title`);
    assert.ok(youtubeId(v.url), `${where} url`);
    // 읽지 못하는 시작 시각(t=1:30 등)은 조용히 처음부터 열리므로 여기서 드러낸다
    const t = new URL(v.url).searchParams.get("t");
    assert.ok(t === null || /^0+s?$/.test(t) || startSeconds(v.url) > 0, `${where} t`);
    assert.ok(v.channel === undefined || typeof v.channel === "string", `${where} channel`);
    if (v.classes !== undefined) {
      assert.ok(Array.isArray(v.classes) && v.classes.length > 0 && v.classes.every((c) => typeof c === "string" && c.trim()),
        `${where} classes`);
    }
    // 오타(모르는 필드 이름 등)를 배포 전에 드러낸다
    for (const key of Object.keys(v)) assert.ok(["topic", "title", "url", "channel", "classes"].includes(key), `${where} ${key}`);
  });
});
