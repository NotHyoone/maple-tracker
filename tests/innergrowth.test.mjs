import { test } from "node:test";
import assert from "node:assert/strict";
import { characterPane, accountCard } from "../web/js/render.js";

const render = (fields = {}) => characterPane({ basic: { character_name: "테스트" }, ...fields }, null, new Map(), 0);

const renderGuide = (guide) => characterPane({ basic: { character_name: "테스트" } },
  guide?.analysis ? { ...guide, analysis: { hexa_avg: 0, starforce_avg: 0, ...guide.analysis } } : guide, new Map(), 0);

test("성장 가이드의 내실 할 일을 추천 목록 위에 표시", () => {
  const html = renderGuide({ analysis: { inner_todo: ["남은 AP 2", "성향 미완성"] }, recommendations: [
    { notice_id: 1, score: 3, category: "유니온", url: "https://example.com", title: "추천 이벤트", reason: "추천 이유" },
  ] });
  assert.ok(html.includes('<h3>내실 할 일</h3><ul class="list"><li>남은 AP 2</li><li>성향 미완성</li></ul>'));
  assert.ok(html.indexOf("내실 할 일") < html.indexOf('<div class="rec">'));
});

test("내실 할 일이 없거나 배열이 아니면 소제목과 목록 생략", () => {
  for (const guide of [null, {}, { analysis: null }, ...[undefined, null, [], "할 일", {}].map((inner_todo) => ({ analysis: { inner_todo } }))]) {
    assert.doesNotMatch(renderGuide(guide), /내실 할 일/);
  }
});

test("성장 가이드 내실 할 일의 script 문자열 이스케이프", () => {
  const html = renderGuide({ analysis: { inner_todo: ['<script>alert("x")</script> &'] } });
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp;'));
  assert.doesNotMatch(html, /<script>/);
});

test("내실과 계정 데이터가 없거나 비어 있으면 카드 생략", () => {
  assert.doesNotMatch(render(), /<h2>내실/);
  assert.doesNotMatch(render({ propensity: {}, link_skill: { skills: [], own: {} }, vmatrix: { cores: [] }, other_stat: [] }), /<h2>내실/);
  for (const account of [undefined, null, {}, { union: {}, union_raider: { stats: [] }, achievement: { count: null } }]) {
    assert.equal(accountCard(account), "");
  }
});

test("성향 6종·링크·상위 V코어 5개·기타 스탯 표시 및 입력 보존", () => {
  const fields = {
    propensity: { charisma: 100, sensibility: 90, insight: 80, willingness: 70, handicraft: 60, charm: 0 },
    link_skill: { skills: [{ name: "링크", level: 2 }], own: { name: "자신", level: 3 } },
    vmatrix: { cores: Array.from({ length: 6 }, (_, i) => ({ name: `코어${i}`, level: i + 1 })) },
    other_stat: [{ type: "종류", stats: ["공격력: 10", "데미지: 5%"] }],
  };
  const before = JSON.stringify(fields), html = render(fields);
  for (const text of ["카리스마", "감성", "통찰력", "의지", "손재주", "매력", "Lv.0", "링크", "자신", "코어 6개", "공격력: 10 · 데미지: 5%"]) assert.ok(html.includes(text), text);
  assert.ok(html.indexOf("코어5") < html.indexOf("코어4"));
  assert.doesNotMatch(html, /코어0/);
  assert.equal(JSON.stringify(fields), before);
});

test("계정의 유니온·공격대·아티팩트·챔피언·휘장·업적 표시", () => {
  const html = accountCard({
    union: { level: 9000, grade: "그랜드 마스터", artifact_level: 40 },
    union_raider: { stats: ["공격력 +5"], occupied: ["보공 +10%"] },
    union_artifact: { effects: [{ name: "아티팩트 효과", level: 10 }] },
    union_champion: { champions: [{ name: "용사", grade: "SS", class: "직업" }], badge: ["데미지 +5%"] },
    achievement: { count: 359 },
  });
  for (const text of ["Lv.9000", "그랜드 마스터", "Lv.40", "공격력 +5", "보공 +10%", "아티팩트 효과", "Lv.10", "용사", "SS · 직업", "휘장 효과", "데미지 +5%", "달성 359개"]) assert.ok(html.includes(text), text);
});

test("업적 개수는 0도 표시하고 누락·null과 이전 등급·점수는 생략", () => {
  for (const count of [0, 359]) {
    const html = accountCard({ achievement: { count, grade: "골드", score: 100 } });
    assert.ok(html.includes("업적"));
    assert.ok(html.includes(`달성 ${count}개`));
    assert.doesNotMatch(html, /골드|100점/);
  }
  for (const achievement of [null, {}, { count: null }, { grade: "골드", score: 100 }]) {
    assert.equal(accountCard({ achievement }), "");
  }
});

test("업적 개수는 summaryCard에서 한 번 이스케이프", () => {
  const html = accountCard({ achievement: { count: "<>&" } });
  assert.ok(html.includes("달성 &lt;&gt;&amp;개"));
  assert.doesNotMatch(html, /&amp;lt;|&amp;gt;|&amp;amp;/);
});

test("내실과 계정의 모든 동적 문자열을 이스케이프", () => {
  const x = '<img src=x onerror="alert(1)">';
  const html = render({ propensity: { charm: x }, link_skill: { skills: [{ name: x, level: x }], own: { name: x, level: x } },
    vmatrix: { cores: [{ name: x, level: x }] }, other_stat: [{ type: x, stats: [x] }] }) +
    accountCard({ union: { level: x, grade: x, artifact_level: x }, union_raider: { stats: [x], occupied: [x] },
      union_artifact: { effects: [{ name: x, level: x }] }, union_champion: { champions: [{ name: x, grade: x, class: x }], badge: [x] },
      achievement: { count: x } });
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(!html.includes(x));
});
