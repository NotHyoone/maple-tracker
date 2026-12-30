import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EFFECT_TYPES, parseRules, findJob, gradeIndex, gradeLevels, unionLevel, deployInfo, worldMembers, summarize,
  applyEffects, effectChanges, rankUnion, utilityRows,
} from "../web/js/calc/union.js";
import { BASE_KEY, unionCardHtml, unionRankHtml, bindUnion } from "../web/js/union.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const RAW = read("../web/rules/union.json");
const LEVEL = read("../web/rules/level.json");
const RULES = parseRules(RAW);
const job = (name) => findJob(RULES, name);

// ---------- 픽스처 (data/ 를 읽지 않는다. 캐릭터 이름은 모두 지어낸 것) ----------

const entry = (name, className, level, world = "가월드") =>
  ({ character_name: name, character_class: className, character_level: level, world_name: world });
const members = (...list) => worldMembers(RULES, list, "가월드");

const INT_STAT = {
  "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "1000", "AP 배분 LUK": "4",
  STR: "1000", DEX: "1000", INT: "30000", LUK: "3000", 공격력: "500", 마력: "2000",
  데미지: "100", "보스 몬스터 데미지": "300", "크리티컬 데미지": "80", "방어율 무시": "90",
};
const character = (name, className = "썬콜", stat = INT_STAT, world = "가월드", level = 280) =>
  ({ basic: { character_name: name, character_class: className, character_level: level, world_name: world }, stat });

const data = (over = {}) => ({
  rules: { union: RAW, level: LEVEL },
  observed_exp: {},
  account: { world_name: "가월드", union: { level: 8609 } },
  roster: [
    entry("법사", "썬콜", 280), entry("전사", "파이터", 200), entry("궁수", "헌터", 200), entry("해적", "은월", 200),
    entry("마녀", "메르세데스", 200),
  ],
  characters: [character("법사"), character("전사", "히어로", {
    ...INT_STAT, "AP 배분 STR": "1000", "AP 배분 INT": "4", STR: "30000", INT: "1000", 공격력: "2000",
  })],
  ...over,
});

function mockStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return values;
}
const KEY = `maple-tracker:${BASE_KEY}`;

// ---------- 규칙 파일 ----------

test("union.json: 직업 48개, 값 5개 오름차순, 이름·별칭 중복 없음, 투입 인원 25구간", () => {
  assert.ok(RULES);
  assert.equal(RAW.jobs.length, 48);
  const names = RAW.jobs.flatMap((j) => [j.name, ...(j.aliases ?? [])]).map((n) => n.replace(/\s+/g, ""));
  assert.equal(new Set(names).size, names.length);
  for (const j of RAW.jobs) {
    for (const e of j.effects) {
      assert.ok(Object.hasOwn(EFFECT_TYPES, e.type), `${j.name} ${e.type}`);
      assert.equal(e.values.length, 5, j.name);
      assert.ok(e.values.every((v, i) => i === 0 || v > e.values[i - 1]), `${j.name} ${e.values}`);
    }
  }
  assert.equal(RAW.deploy.length, 25);
  assert.deepEqual(RAW.grades.map((g) => g.level), [60, 100, 140, 200, 250]);
  assert.deepEqual(RAW.zero.levels, [130, 160, 180, 200, 250]);
  assert.equal(RAW.count_top, 42);
  assert.equal(RAW.checked, "2026-12-30");
  assert.match(RAW.source, /Articles\/407$/);
});

test("깨진 규칙은 null", () => {
  const broken = (change) => { const raw = structuredClone(RAW); change(raw); return parseRules(raw); };
  for (const raw of [null, undefined, "", 1, [], {}]) assert.equal(parseRules(raw), null);
  assert.equal(broken((r) => r.grades.pop()), null);
  assert.equal(broken((r) => { r.grades[1].level = 50; }), null);
  assert.equal(broken((r) => { r.zero.levels = [1, 2]; }), null);
  assert.equal(broken((r) => { delete r.count_top; }), null);
  assert.equal(broken((r) => { r.deploy = []; }), null);
  assert.equal(broken((r) => { r.deploy = [null]; }), null);
  assert.equal(broken((r) => { r.jobs = []; }), null);
  assert.equal(broken((r) => { r.jobs[0] = null; }), null);
  assert.equal(broken((r) => { r.jobs[0].effects[0].type = "없는 종류"; }), null);
  assert.equal(broken((r) => r.jobs[0].effects[0].values.pop()), null);
  assert.equal(broken((r) => { r.jobs[0].effects[0].values[0] = "10"; }), null);
  assert.equal(broken((r) => { r.jobs.find((j) => j.name === "블래스터").effects[0].values[4] = 100; }), null);
  assert.equal(broken((r) => { r.jobs[1].aliases = ["파이터"]; }), null); // 별칭 중복
});

// ---------- 직업·등급 ----------

test("전직명 별칭과 공백은 같은 직업, 모르는 이름은 null", () => {
  const pairs = {
    듀어러: "듀얼블레이드", 듀얼블레이더: "듀얼블레이드", 클레릭: "비숍", 시프: "섀도어", "위자드(불,독)": "불독",
    "위자드(썬,콜)": "썬콜", "아크메이지(불,독)": "불독", "아크메이지(썬,콜)": "썬콜", 파이터: "히어로", 헌터: "보우마스터",
    건슬링거: "캡틴", 스피어맨: "다크나이트", 버커니어: "바이퍼", 인파이터: "바이퍼", 페이지: "팔라딘", 사수: "신궁",
    에인션트아처: "패스파인더", 어쌔신: "나이트로드", "아크메이지 (불, 독)": "불독", "데몬 어벤져": "데몬어벤져",
  };
  for (const [alias, name] of Object.entries(pairs)) assert.equal(job(alias)?.name, name, alias);
  for (const unknown of ["소드맨", "매지션", "아처", "", null, undefined, 5]) assert.equal(job(unknown), null, String(unknown));
});

test("등급 경계: 59/60, 199/200, 249/250, 제로 129/130", () => {
  const hero = job("히어로"), zero = job("제로");
  assert.equal(gradeIndex(RULES, hero, 59), -1);
  assert.equal(gradeIndex(RULES, hero, 60), 0);
  assert.equal(gradeIndex(RULES, hero, 199), 2);
  assert.equal(gradeIndex(RULES, hero, 200), 3);
  assert.equal(gradeIndex(RULES, hero, 249), 3);
  assert.equal(gradeIndex(RULES, hero, 250), 4);
  assert.equal(gradeIndex(RULES, zero, 129), -1);
  assert.equal(gradeIndex(RULES, zero, 130), 0);
  assert.deepEqual(gradeLevels(RULES, zero), [130, 160, 180, 200, 250]);
  assert.deepEqual(gradeLevels(RULES, null), [60, 100, 140, 200, 250]);
});

test("유니온 레벨: 높은 순 42명 합, 제로는 최고 레벨 1명만", () => {
  const many = Array.from({ length: 45 }, (_, i) => entry(`c${i}`, "히어로", 100 + i));
  assert.equal(unionLevel(RULES, members(...many)), many.slice(3).reduce((a, r) => a + r.character_level, 0));
  const zeros = members(entry("a", "제로", 200), entry("b", "제로", 250), entry("c", "제로", 210), entry("d", "히어로", 100));
  assert.equal(unionLevel(RULES, zeros), 350);
  assert.equal(unionLevel(RULES, []), 0);
});

test("명단은 같은 월드만, 레벨이 이상한 줄은 뺀다", () => {
  const list = members(entry("a", "히어로", 200), entry("b", "비숍", 210, "나월드"), entry("c", "렌", "150"),
    entry("d", "렌", 0), entry("e", "렌", null), entry("f", "렌", "abc"), null, "x");
  assert.deepEqual(list.map((m) => [m.name, m.level]), [["a", 200], ["c", 150]]);
  assert.deepEqual(worldMembers(RULES, undefined, "가월드"), []);
});

test("투입 인원 경계: 499/500, 8999/9000, 12500", () => {
  assert.deepEqual(deployInfo(RULES, 499), { count: null, next: { level: 500, count: 9, remaining: 1 } });
  assert.deepEqual(deployInfo(RULES, 500), { count: 9, next: { level: 1000, count: 10, remaining: 500 } });
  assert.deepEqual(deployInfo(RULES, 8999), { count: 37, next: { level: 9000, count: 38, remaining: 1 } });
  assert.deepEqual(deployInfo(RULES, 9000), { count: 38, next: { level: 9500, count: 39, remaining: 500 } });
  assert.deepEqual(deployInfo(RULES, 12500), { count: 45, next: null });
  assert.deepEqual(deployInfo(RULES, 13000), { count: 45, next: null });
});

test("요약: 직업 중복은 최고 레벨 1명, SSS 제외, 모르는 직업·없는 직업, API 유니온 레벨 우선", () => {
  const list = members(entry("낮음", "히어로", 140), entry("높음", "파이터", 205), entry("만렙", "비숍", 250),
    entry("부캐", "클레릭", 100), entry("이상", "소드맨", 70), entry("제로", "제로", 129), entry("새싹", "렌", 10));
  const s = summarize(RULES, list, 1234);
  assert.equal(s.level, 1234);
  assert.equal(s.computed, false);
  assert.deepEqual(s.candidates.map((c) => [c.job.name, c.name, c.from, c.to, c.target]), [
    ["히어로", "높음", 3, 4, 250], ["제로", "제로", -1, 0, 130], ["렌", "새싹", -1, 0, 60],
  ]);
  assert.deepEqual(s.unknown, ["소드맨"]);
  assert.ok(s.missing.includes("팔라딘") && !s.missing.includes("비숍") && !s.missing.includes("히어로"));
  assert.equal(s.missing.length, 48 - 4);
  assert.deepEqual(s.gradeCounts, [
    { name: "SSS", count: 1 }, { name: "SS", count: 1 }, { name: "S", count: 1 }, { name: "A", count: 1 },
    { name: "B", count: 1 }, { name: "없음", count: 2 },
  ]);
  for (const bad of [undefined, null, 0, NaN, "8609"]) {
    const c = summarize(RULES, list, bad);
    assert.equal(c.computed, true, String(bad));
    assert.equal(c.level, 140 + 205 + 250 + 100 + 70 + 129 + 10);
  }
});

// ---------- 효과·순위 ----------

const BASE = { main: 30000, sub: 3000, atk: 2000, dmg: 100, boss: 300, crit: 80, ied: 90 };
const INT_JOB = { main: "INT", sub: "LUK", atk: "마력" };
const DUAL = { main: "LUK", sub: "DEX", sub2: "STR", atk: "공격력" };

test("방어율 무시는 곱연산: 이전 값의 몫을 덜고 새 값을 합친다", () => {
  const after = applyEffects(BASE, INT_JOB, job("블래스터").effects, 3, 4);
  assert.ok(Math.abs(after.ied - 100 * (1 - (0.1 / 0.95) * 0.94)) < 1e-9);
  // 미달 등급의 이전 값은 0
  assert.ok(Math.abs(applyEffects(BASE, INT_JOB, job("블래스터").effects, -1, 0).ied - 100 * (1 - 0.1 * 0.99)) < 1e-9);
});

test("스탯 효과: 주·부스탯(sub2 포함)에만 더하고 올스탯·제논·보공·크뎀을 처리한다", () => {
  const base = { ...BASE, sub2: 2000 };
  const apply = (name, pj) => applyEffects(base, pj, job(name).effects, 3, 4);
  assert.equal(apply("히어로", DUAL).sub2, 2020);
  assert.equal(apply("히어로", DUAL).sub, 3000);
  assert.equal(apply("보우마스터", DUAL).sub, 3020);
  assert.equal(apply("섀도어", DUAL).main, 30020);
  assert.deepEqual([apply("레테", DUAL).main, apply("레테", DUAL).sub, apply("레테", DUAL).sub2], [30010, 3010, 2010]);
  assert.deepEqual([apply("제논", DUAL).main, apply("제논", DUAL).sub, apply("제논", DUAL).sub2], [30010, 3010, 2010]);
  const xenonInt = applyEffects(BASE, INT_JOB, job("제논").effects, 3, 4);
  assert.deepEqual([xenonInt.main, xenonInt.sub, "sub2" in xenonInt], [30000, 3010, false]);
  assert.equal(applyEffects(BASE, INT_JOB, job("데몬어벤져").effects, 3, 4).boss, 301);
  assert.equal(applyEffects(BASE, INT_JOB, job("은월").effects, 3, 4).crit, 81);
  assert.equal(applyEffects(BASE, INT_JOB, job("썬콜").effects, -1, 0).main, 30010);
  assert.equal(base.main, 30000); // 원본은 그대로
});

test("효과 변화 값: 미보유 등급은 0", () => {
  assert.deepEqual(effectChanges(job("썬콜").effects, -1, 0).map((x) => [x.label, x.from, x.to]), [["INT", 0, 10]]);
  assert.deepEqual(effectChanges(job("레테").effects, 3, 4).map((x) => [x.label, x.from, x.to]),
    [["올스탯", 40, 50], ["최대 HP", 2000, 2500]]);
});

const candidate = (name, level = 200, from = 3) => ({ job: job(name), name: `${name}캐`, level, from, to: from + 1, target: 250 });

test("순위: 경험치당 증가율 순, 모르는 경험치는 뒤, 증가분 0은 세기만 하고 뺀다", () => {
  const exp = { 200: 1000, 210: 100 };
  const expOf = (level) => ({ remaining: exp[level] ?? null, approx: level === 210 });
  const result = rankUnion([
    candidate("썬콜", 200), candidate("비숍", 210), candidate("히어로", 200), candidate("메르세데스"),
    candidate("은월", 220), candidate("데몬어벤져", 200),
  ], INT_JOB, BASE, expOf);
  assert.equal(result.noEffect, 1); // 히어로 STR 은 INT 캐릭터에게 효과 없음 (메르세데스는 편의 효과라 세지 않음)
  assert.deepEqual(result.rows.map((r) => r.job.name), ["비숍", "데몬어벤져", "썬콜", "은월"]);
  assert.equal(result.rows.at(-1).exp, null);
  assert.equal(result.rows[0].approx, true);
  assert.ok(result.rows.every((r) => r.gain > 0));
});

test("동률은 증가율, 직업 이름 순으로 결정적", () => {
  const expOf = () => ({ remaining: 100, approx: false });
  const ids = (list) => rankUnion(list, INT_JOB, BASE, expOf).rows.map((r) => r.job.name);
  const list = [candidate("플레임위자드"), candidate("라라"), candidate("비숍")];
  assert.deepEqual(ids(list), ["라라", "비숍", "플레임위자드"]);
  assert.deepEqual(ids([...list].reverse()), ["라라", "비숍", "플레임위자드"]);
});

test("방어율을 못 뚫으면 reason", () => {
  assert.ok(rankUnion([candidate("썬콜")], INT_JOB, { ...BASE, ied: 0 }, () => ({ remaining: 1 })).reason);
});

test("편의 효과 목록은 데미지 효과가 없는 직업만 (레테는 순위 쪽)", () => {
  const rows = utilityRows([candidate("메르세데스"), candidate("레테"), candidate("와일드헌터"), candidate("썬콜")]);
  assert.deepEqual(rows.map((r) => r.job.name), ["메르세데스", "와일드헌터"]);
  assert.deepEqual(rows[0].changes.map((x) => [x.from, x.to]), [[5, 6]]);
});

// ---------- 화면 ----------

test("카드: 요약·순위·편의 효과·보유하지 않은 직업·안내", () => {
  const html = unionCardHtml(data({ roster: [...data().roster, entry("이상", "소드맨", 70)] }));
  assert.ok(html.includes("유니온 육성 순서"));
  assert.ok(html.includes("<span>유니온 레벨</span><b>8,609</b><i>투입 가능 37명</i>"));
  assert.ok(html.includes("<b>391 레벨</b><i>Lv.9,000에서 38명</i>"));
  assert.ok(html.includes("SSS 1 · SS 4 · B 1"));
  assert.ok(html.includes("은월") && html.includes("크리티컬 데미지 5→6%"));
  assert.ok(html.includes("이 캐릭터에게 효과 없음 2명")); // 히어로(STR)·보우마스터(DEX)
  assert.ok(html.includes("편의 효과 1개") && html.includes("재사용 대기시간 감소 5→6%"));
  assert.ok(html.includes("확인되지 않은 직업: 소드맨"));
  assert.ok(html.includes("보유하지 않은 직업: "));
  assert.ok(html.includes("유니온 레벨·점령 포인트 증가는 순위에 반영하지 않았습니다"));
  assert.ok(html.includes("보스 방어율은 300%"));
  assert.ok(/<td class="n">\d\.\d+조<\/td>|<td class="n">[\d,.]+억<\/td>/.test(html));
});

test("경험치를 모르는 레벨은 미확인, 실측 근사값은 약", () => {
  const low = { roster: [entry("새싹", "썬콜", 61)] };
  assert.ok(unionCardHtml(data(low)).includes('<td class="n">미확인</td>'));
  // 뒤로 밀린 이유를 알리고, 미확인 행이 없으면 안내도 없다
  assert.match(unionCardHtml(data(low)), /필요 경험치 미확인 \d+명은/);
  assert.doesNotMatch(unionCardHtml(data()), /필요 경험치 미확인/);
  const observed = Object.fromEntries(Array.from({ length: 39 }, (_, i) => [61 + i, 1000000]));
  assert.ok(unionCardHtml(data({ ...low, observed_exp: observed })).includes('<td class="n">약 3,900만</td>'));
});

test("최고 구간·500 미만·API 값이 없을 때의 요약", () => {
  const max = unionCardHtml(data({ account: { world_name: "가월드", union: { level: 12500 } } }));
  assert.ok(max.includes("<b>최고 구간</b><i>Lv.12,500 이상 45명</i>"));
  const low = unionCardHtml(data({ account: { world_name: "가월드" }, roster: [entry("a", "썬콜", 200)] }));
  assert.ok(low.includes("<b>200</b><i>투입 인원 표는 Lv.500부터 · 명단으로 계산</i>"));
  assert.ok(low.includes("<b>300 레벨</b><i>Lv.500에서 9명</i>"));
});

test("10명을 넘으면 나머지는 더 보기", () => {
  const roster = ["썬콜", "비숍", "배틀메이지", "루미너스", "플레임위자드", "키네시스", "일리움", "라라", "은월", "데몬어벤져", "레테", "블래스터"]
    .map((name, i) => entry(`c${i}`, name, 200));
  const html = unionCardHtml(data({ roster }));
  assert.ok(html.includes("더 보기 (2개)"));
  assert.ok(html.includes('<td class="n">11</td>'));
});

test("기준 캐릭터 reason·같은 월드 수집 캐릭터 없음: 요약과 편의 효과는 남는다", () => {
  const xenon = unionCardHtml(data({ characters: [character("법사", "제논")] }));
  assert.ok(xenon.includes("제논은 주스탯이 셋") && !xenon.includes("<table>"));
  const noStat = unionCardHtml(data({ characters: [character("법사", "썬콜", { ...INT_STAT, 데미지: undefined })] }));
  assert.ok(noStat.includes("상태창 &#39;데미지&#39; 값이 없거나 숫자가 아님"));
  const other = unionCardHtml(data({ characters: [character("법사", "썬콜", INT_STAT, "나월드")] }));
  assert.ok(other.includes("같은 월드의 수집 캐릭터가 없어") && !other.includes("data-union-base"));
  for (const html of [xenon, noStat, other]) assert.ok(html.includes("유니온 레벨") && html.includes("편의 효과 1개"));
});

test("데이터나 규칙이 없으면 빈 문자열", () => {
  const d = data();
  for (const bad of [
    undefined, null, {}, { ...d, roster: undefined }, { ...d, roster: [] }, { ...d, roster: {} },
    { ...d, roster: [entry("a", "썬콜", 200, "나월드")] }, { ...d, account: {} }, { ...d, account: undefined },
    { ...d, account: { world_name: 3 } }, { ...d, rules: {} }, { ...d, rules: { union: null } },
    { ...d, rules: { union: { jobs: "x" } } },
  ]) assert.equal(unionCardHtml(bad), "");
  assert.equal(unionRankHtml({ ...d, rules: {} }, "법사"), "");
});

test("계산 오류는 카드 안에만 알린다", () => {
  const html = unionCardHtml(data({ observed_exp: { 100: null } }));
  assert.ok(html.includes("표시하지 못했습니다"));
});

test("외부 문자열은 이스케이프한다", () => {
  const bad = '<img src=x onerror="1">';
  const html = unionCardHtml(data({
    account: { world_name: bad, union: { level: 100 } },
    roster: [entry(bad, "썬콜", 200, bad), entry("y", `직업${bad}`, 200, bad), entry(`유틸${bad}`, "메르세데스", 200, bad)],
    characters: [character(bad, "썬콜", INT_STAT, bad, bad)],
  }));
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("<img"));
});

test("저장한 기준 캐릭터를 복원하고, 없는 이름이면 첫 번째", (t) => {
  const values = mockStorage(t);
  const selected = () => unionCardHtml(data()).match(/<option value="([^"]*)" selected>/)[1];
  assert.equal(selected(), "법사");
  values.set(KEY, JSON.stringify("전사"));
  assert.equal(selected(), "전사");
  assert.equal(unionCardHtml(data()).includes("STR 80→100"), true);
  values.set(KEY, JSON.stringify("없는이름"));
  assert.equal(selected(), "법사");
  values.set(KEY, "{깨진");
  assert.equal(selected(), "법사");
});

test("선택을 바꾸면 순위만 다시 그리고 저장한다. 다시 bind 해도 리스너는 하나", (t) => {
  const values = mockStorage(t);
  const listeners = new Set();
  const root = {
    addEventListener: (type, fn) => listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    contains: () => true,
  };
  let writes = 0, inner = "";
  const target = { set innerHTML(v) { writes++; inner = v; }, get innerHTML() { return inner; } };
  const box = { querySelector: () => target };
  const select = { value: "전사", closest: () => box };
  const change = (el) => listeners.forEach((fn) => fn({ target: { closest: () => el } }));

  bindUnion(root, data());
  bindUnion(root, data());
  assert.equal(listeners.size, 1);
  change(select);
  assert.equal(writes, 1);
  assert.equal(values.get(KEY), JSON.stringify("전사"));
  assert.equal(inner, unionRankHtml(data(), "전사"));
  assert.ok(inner.includes("STR 80→100"));
  change(null); // 다른 입력의 change 는 무시
  assert.equal(writes, 1);
  assert.doesNotThrow(() => bindUnion(null, data()));
});
