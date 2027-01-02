import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bracketOf, statPerStar, starStep, starforceGain, symbolStat, symbolGain, statScale, baseState, increasePct,
  efficiencyOf, rankUpgrades, analyzeUpgrades, optionEffect, potentialModel, rerollOutcome, tableOutcome, tierUpRate,
  keepRequirements, makeKeepAccept, flatStatSources,
} from "../web/js/calc/upgrade.js";
import { pickJob, damageFactor, combineIed } from "../web/js/calc/hyperstat.js";
import { enumerateLines, conditionProbability, makePredicate, tableFor, resetCost, tierAttempts } from "../web/js/calc/potential.js";
import { expected } from "../web/js/calc/starforce.js";
import {
  normalizeOpts, loadOpts, saveOpts, saveDefense, upgradeInnerHtml, upgradeCardHtml, bindUpgrade, PENDING_HTML,
} from "../web/js/upgrade.js";
import { characterPane } from "../web/js/render.js";
import { load, save } from "../web/js/store.js";
import { fmtNum } from "../web/js/format.js";

const rule = (name) => JSON.parse(readFileSync(new URL(`../web/rules/${name}`, import.meta.url)));
const RULES = { starforce: rule("starforce.json"), starforceStats: rule("starforce_stats.json"), symbol: rule("symbol.json") };
const TABLE = RULES.starforceStats;

const MAGE = { main: "INT", sub: "LUK", atk: "마력" };
const ARCHER = { main: "DEX", sub: "STR", atk: "공격력" };

function mockStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return storage;
}

// ---------- 픽스처 (data/ 를 읽지 않는다) ----------

/** 실측 장비: 스탯 네 가지에 같은 값, 공마는 atkKey 로 */
const measured = (slot, level, star, stat, atk, extra = {}) => ({
  item_equipment_slot: slot, item_name: `${slot}템`, item_level: level, starforce: String(star), starforce_scroll_flag: "미사용",
  starforce_option: { str: stat, dex: stat, int: stat, luk: stat, ...(atk == null ? {} : { attack_power: atk, magic_power: atk }) },
  base_attack: {}, etc_attack: {}, ...extra,
});

/** 0성부터 star 성까지 starStep 을 더한 값 */
function accumulate(item, star, job) {
  const prior = { attack_power: 0, magic_power: 0 };
  let stat = 0;
  for (let s = 1; s <= star; s++) {
    const step = starStep(TABLE, item, s, prior, job);
    assert.equal(step.reason, undefined, `${item.item_equipment_slot} ${item.item_level} ${s}성: ${step.reason}`);
    stat += step.stat;
    prior.attack_power += step.attack.attack_power;
    prior.magic_power += step.attack.magic_power;
  }
  return { stat, prior };
}

test("실측 회귀: 방어구·장신구 누적값이 starforce_option 과 같다", () => {
  const cases = [
    ["펜던트", 75, 5, 10, null], ["망토", 100, 8, 19, null], ["반지1", 130, 18, 61, 24],
    ["펜던트", 140, 17, 58, 17], ["얼굴장식", 140, 18, 67, 27], ["반지1", 160, 17, 66, 21],
    ["귀고리", 160, 18, 79, 33], ["신발", 200, 13, 34, null], ["모자", 250, 12, 31, null],
    // 아래 160 구간 19·20성은 네 스탯 값이 모두 같지는 않은 장비가 있어, 스탯 값은 직업 스탯의 누적값이다
    ["어깨장식", 160, 19, 92, 46], ["신발", 160, 20, 105, 60], ["망토", 160, 20, 105, 60],
  ];
  for (const [slot, level, star, stat, atk] of cases) {
    const it = measured(slot, level, star, stat, atk);
    const { stat: gotStat, prior } = accumulate(it, star, MAGE);
    assert.equal(gotStat, stat, `${slot} ${level} ${star}성 스탯`);
    assert.equal(prior.attack_power, atk ?? 0, `${slot} ${level} ${star}성 공격력`);
    assert.equal(prior.magic_power, atk ?? 0, `${slot} ${level} ${star}성 마력`);
  }
});

test("실측 회귀: 장갑은 5·7·9·11·13·14·15성에서 공마 +1 (종류는 옵션·기본 공마·캐릭터 순)", () => {
  const atkGlove = { item_equipment_slot: "장갑", item_level: 140, starforce: "9", item_name: "g",
    starforce_option: { str: 22, dex: 22, attack_power: 3 }, base_attack: { attack_power: 2 } };
  const a = accumulate(atkGlove, 9, ARCHER);
  assert.equal(a.stat, 22);
  assert.deepEqual(a.prior, { attack_power: 3, magic_power: 0 });
  const magGlove = { item_equipment_slot: "장갑", item_level: 200, starforce: "15", item_name: "g",
    starforce_option: { int: 40, luk: 40, magic_power: 7 }, base_attack: { magic_power: 9 } };
  const m = accumulate(magGlove, 15, MAGE);
  assert.equal(m.stat, 40);
  assert.deepEqual(m.prior, { attack_power: 0, magic_power: 7 });
  // 스타포스 공마가 아직 없으면 기본 공마의 종류를 쓴다
  const early = { item_equipment_slot: "장갑", item_level: 200, starforce: "3", starforce_option: { int: 6, luk: 6 }, base_attack: { magic_power: 9 } };
  assert.deepEqual(starStep(TABLE, early, 5, {}, ARCHER).attack, { attack_power: 0, magic_power: 1 });
  // 둘 다 없으면 캐릭터의 공마 종류
  const bare = { item_equipment_slot: "장갑", item_level: 200, starforce: "3", starforce_option: { dex: 6, str: 6 } };
  assert.deepEqual(starStep(TABLE, bare, 5, {}, ARCHER).attack, { attack_power: 1, magic_power: 0 });
  assert.deepEqual(starStep(TABLE, bare, 5, {}, MAGE).attack, { attack_power: 0, magic_power: 1 });
  // 6성, 8성은 0
  assert.deepEqual(starStep(TABLE, bare, 6, {}, MAGE).attack, { attack_power: 0, magic_power: 0 });
});

test("실측 회귀: 무기 1~15성은 floor((기본+주문서+오른 공마)/50)+1", () => {
  const w1 = { item_equipment_slot: "무기", item_level: 150, base_attack: { attack_power: 128 }, etc_attack: { attack_power: 40 } };
  const r1 = accumulate(w1, 12, ARCHER);
  assert.equal(r1.prior.attack_power, 52);
  assert.equal(r1.stat, 31);
  const w2 = { item_equipment_slot: "무기", item_level: 150, base_attack: { attack_power: 160 }, etc_attack: { attack_power: 40 } };
  assert.equal(accumulate(w2, 15, ARCHER).prior.attack_power, 80);
  // 종류마다 따로 계산한다 (마력은 기본·주문서가 0이라 1성 +1부터)
  const both = accumulate({ ...w2, base_attack: { attack_power: 160, magic_power: 0 } }, 3, ARCHER).prior;
  assert.deepEqual(both, { attack_power: 15, magic_power: 3 });
});

test("실측 회귀: 심볼 스탯", () => {
  for (const [lv, v] of [[3, 500], [19, 2100], [20, 2200]]) assert.equal(symbolStat(RULES.symbol, "아케인심볼", lv), v);
  for (const [lv, v] of [[5, 1300], [6, 1500], [7, 1700], [8, 1900]]) assert.equal(symbolStat(RULES.symbol, "어센틱심볼", lv), v);
  assert.equal(symbolStat(RULES.symbol, "그랜드 어센틱심볼", 3), null);
  assert.equal(RULES.symbol.kinds["그랜드 어센틱심볼"].stat, null);
  assert.equal(symbolStat(RULES.symbol, "없는심볼", 3), null);
});

test("표 파일: source 문구와 구간 규칙", () => {
  assert.equal(TABLE.source, "넥슨 Open API item_starforce_option 실측, 2026-12-09, 3캐릭터 장비로 누적값 일치 확인. 160 구간 19·20성은 2026-12-22 수집분 장비로 확인");
  assert.ok(TABLE._doc);
  assert.deepEqual([[165, 160], [199, 160], [230, 200], [130, 130], [250, 250], [129, null], [300, 250]].map(([l]) => bracketOf(TABLE, l)),
    [160, 160, 200, 130, 250, null, 250]);
  // 1~15성은 모든 레벨 공통, 16성 이상은 구간별
  assert.equal(statPerStar(TABLE, 75, 5), 2);
  assert.equal(statPerStar(TABLE, 75, 6), 3);
  assert.equal(statPerStar(TABLE, 250, 15), 3);
  assert.equal(statPerStar(TABLE, 160, 16), 13);
  assert.equal(statPerStar(TABLE, 200, 22), 15);
  assert.equal(statPerStar(TABLE, 200, 23), null);
});

// ---------- 미확인 ----------

const mage = (slot, level, star, over = {}) => ({
  item_equipment_slot: slot, item_name: `${slot}템`, item_level: level, starforce: String(star), starforce_scroll_flag: "미사용",
  starforce_option: star === 0 ? {} : { int: 1, luk: 1 }, base_attack: {}, etc_attack: {}, ...over,
});

test("미확인: 160 구간 21성 이상 방어구, 150 구간 16성, 200 구간 방어구 공마, 16성 이상 무기·장갑, 250 구간", () => {
  const reasonOf = (item, job = MAGE) => starforceGain(item, job, TABLE).reason;
  assert.match(reasonOf(mage("귀고리", 160, 20, { starforce_option: { int: 105, luk: 105 } })), /160 구간\) 21성의 스탯/);
  // 160 구간 18→19, 19→20 은 계산한다
  assert.deepEqual(starforceGain(mage("귀고리", 160, 18), MAGE, TABLE).delta, { main: 13, sub: 13, atk: 13 });
  assert.deepEqual(starforceGain(mage("귀고리", 160, 19), MAGE, TABLE).delta, { main: 13, sub: 13, atk: 14 });
  assert.match(reasonOf(mage("모자", 150, 15)), /150 구간\) 16성의 스탯/);
  assert.match(reasonOf(mage("신발", 200, 15)), /200 구간\) 16성의 공격력\/마력/);
  assert.match(reasonOf(mage("모자", 250, 15)), /250 구간\) 16성의 스탯/);
  assert.match(reasonOf(mage("장갑", 140, 15)), /장갑 16성의 공격력\/마력/);
  assert.match(reasonOf({ ...mage("무기", 200, 15), base_attack: { magic_power: 300 }, etc_attack: {} }), /무기 16성/);
  assert.match(reasonOf(mage("모자", 120, 15)), /130 미만/);
  // 같은 구간이라도 확인된 성급은 계산한다
  assert.equal(starforceGain(mage("귀고리", 160, 15), MAGE, TABLE).reason, undefined);
  assert.equal(starforceGain(mage("신발", 200, 13), MAGE, TABLE).reason, undefined);
});

test("미확인: 예전 데이터(키 없음)는 null 과 같다", () => {
  const sfGone = mage("모자", 200, 12);
  delete sfGone.starforce_option;
  assert.match(starforceGain(sfGone, MAGE, TABLE).reason, /예전 데이터/);
  assert.match(starforceGain({ ...sfGone, starforce_option: null }, MAGE, TABLE).reason, /예전 데이터/);
  assert.match(starforceGain({ ...sfGone, starforce_option: {} }, MAGE, TABLE).reason, /예전 데이터/);
  const noBase = { ...mage("무기", 150, 5, { starforce_option: { int: 10 } }) };
  delete noBase.base_attack;
  assert.match(starforceGain(noBase, MAGE, TABLE).reason, /무기 증가량을 계산할 수 없음/);
  assert.match(starforceGain({ ...noBase, base_attack: { magic_power: 1 }, etc_attack: null }, MAGE, TABLE).reason, /무기 증가량을 계산할 수 없음/);
  // 방어구는 base/etc 가 없어도 계산한다
  const armor = mage("모자", 200, 12);
  delete armor.base_attack;
  delete armor.etc_attack;
  assert.deepEqual(starforceGain(armor, MAGE, TABLE).delta, { main: 3, sub: 3, atk: 0 });
});

test("starforceGain: 스탯 종류·공마 종류에 따라 주스탯·부스탯·공마만 센다", () => {
  const ring = measured("반지1", 160, 15, 40, null);
  assert.deepEqual(starforceGain(ring, MAGE, TABLE), { from: 15, to: 16, delta: { main: 13, sub: 13, atk: 10 } });
  assert.deepEqual(starforceGain(ring, ARCHER, TABLE).delta, { main: 13, sub: 13, atk: 10 });
  // 법사 방어구(int·luk)를 궁수(DEX/STR)가 보면 스탯이 0
  const hat = mage("모자", 160, 15, { starforce_option: { int: 40, luk: 40 } });
  assert.deepEqual(starforceGain(hat, ARCHER, TABLE).delta, { main: 0, sub: 0, atk: 10 });
  assert.deepEqual(starforceGain(hat, MAGE, TABLE).delta, { main: 13, sub: 13, atk: 10 });
  // 부스탯만 있는 장비
  const subOnly = mage("모자", 200, 12, { starforce_option: { luk: 31 } });
  assert.deepEqual(starforceGain(subOnly, MAGE, TABLE).delta, { main: 0, sub: 3, atk: 0 });
  // 0성은 네 스탯 모두로 본다
  assert.deepEqual(starforceGain(mage("모자", 200, 0), MAGE, TABLE), { from: 0, to: 1, delta: { main: 2, sub: 2, atk: 0 } });
  // 무기 14→15
  const weapon = { item_equipment_slot: "무기", item_level: 150, starforce: "14", item_name: "w",
    starforce_option: { str: 37, dex: 37, attack_power: 70 }, base_attack: { attack_power: 160 }, etc_attack: { attack_power: 40 } };
  assert.deepEqual(starforceGain(weapon, ARCHER, TABLE).delta, { main: 3, sub: 3, atk: Math.floor((200 + 70) / 50) + 1 });
});

// ---------- 캐릭터 단위 ----------

const STAT = {
  INT: "41474", LUK: "9,876", 마력: "3,456", 데미지: "120.5", "보스 몬스터 데미지": "251", "크리티컬 데미지": "63.5",
  "방어율 무시": "92.25", "크리티컬 확률": "100",
  "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "999", "AP 배분 LUK": "4",
};
const POT = { potential_option_1: "INT +9%", potential_option_2: "올스탯 +6%", potential_option_3: "LUK +6%",
  additional_potential_option_1: "마력 +9%", additional_potential_option_2: "최대 MP +60", additional_potential_option_3: null };
const character = (over = {}) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 287, character_class: "아크메이지(불,독)" },
  stat: STAT, item: [], symbol: [], ...over,
});
const sym = (name, level, growth, need) => ({ symbol_name: name, symbol_level: level, symbol_growth_count: growth, symbol_require_growth_count: need, symbol_stat: 0 });
const OPTS = {};
const DMG = { defense: 0 }; // 증가율 계산에 쓰는 방어율 0 (방어율 항 = 1)

test("statScale: 주스탯%·부스탯%(올스탯 포함)·공마%를 잠재·에디에서 더한다", () => {
  const items = [{ ...POT }, { potential_option_1: "INT +12%", potential_option_2: "STR +9%", potential_option_3: "공격력 +9%" }, null, {}];
  // 주스탯 INT: 9+6 + 12 = 27, 부스탯 LUK: 6+6 = 12, 마력: 9
  assert.deepEqual(statScale(items, MAGE), { main: 27, sub: 12, atk: 9 });
  // 궁수: 주 DEX, 부 STR, 공격력
  assert.deepEqual(statScale(items, ARCHER), { main: 6, sub: 6 + 9, atk: 9 });
  // 고정 수치·다른 문구는 세지 않는다
  assert.deepEqual(statScale([{ potential_option_1: "INT +12", potential_option_2: "마력 +30", potential_option_3: "최대 HP +9%" }], MAGE), { main: 0, sub: 0, atk: 0 });
  assert.deepEqual(statScale(undefined, MAGE), { main: 0, sub: 0, atk: 0 });
});

test("baseState: 하이퍼 분석과 같은 상태창 키, 값이 없으면 이유", () => {
  const { job } = pickJob("아크메이지(불,독)", STAT);
  assert.deepEqual(baseState(STAT, job), { main: 41474, sub: 9876, atk: 3456, dmg: 120.5, boss: 251, crit: 63.5, ied: 92.25 });
  assert.match(baseState({ ...STAT, 마력: undefined }, job).reason, /'마력'/);
  assert.match(baseState({ ...STAT, "보스 몬스터 데미지": "abc" }, job).reason, /'보스 몬스터 데미지'/);
  assert.match(baseState(null, job).reason, /상태창/);
});

test("증가율: 부호와 크기, % 적용, 지표가 0이면 null", () => {
  const { job } = pickJob("아크메이지(불,독)", STAT);
  const base = baseState(STAT, job);
  const closed = (main, sub) => ((4 * (base.main + main) + base.sub + sub) / (4 * base.main + base.sub) - 1) * 100;
  // 다른 곱 항은 그대로이므로 (4×주+부) 비율만 바뀐다
  assert.ok(Math.abs(increasePct(base, { main: 100, sub: 0, atk: 0 }, null, DMG) - closed(100, 0)) < 1e-9);
  assert.ok(Math.abs(increasePct(base, { main: 3, sub: 3, atk: 0 }, { main: 200, sub: 100, atk: 0 }, DMG) - closed(9, 6)) < 1e-9);
  // 공마는 (공마+Δ)/공마
  assert.ok(Math.abs(increasePct(base, { main: 0, sub: 0, atk: 10 }, null, DMG) - (10 / base.atk) * 100) < 1e-9);
  assert.ok(Math.abs(increasePct(base, { main: 0, sub: 0, atk: 10 }, { atk: 50 }, DMG) - (15 / base.atk) * 100) < 1e-9);
  assert.equal(increasePct(base, { main: 0, sub: 0, atk: 0 }, null, DMG), 0);
  assert.ok(increasePct(base, { main: 1, sub: 1, atk: 1 }, { main: 100, sub: 100, atk: 100 }, DMG) > increasePct(base, { main: 1, sub: 1, atk: 1 }, null, DMG));
  // 방어율 항은 약분되므로 방어율 값과 무관하게 같고, 방무 0%에 방어율 300이어도 방어율 0으로 계산하면 구해진다
  const noIed = { ...base, ied: 0 };
  assert.ok(increasePct(noIed, { main: 100, sub: 0, atk: 0 }, null, DMG) > 0);
  assert.equal(damageFactor(noIed, { defense: 300 }), 0);
  // 지표 자체가 0(공마 0)이면 비율을 구할 수 없다
  assert.equal(increasePct({ ...base, atk: 0 }, { main: 1, sub: 0, atk: 0 }, null, DMG), null);
  assert.ok(damageFactor(base, DMG) > 0);
});

test("효율 정렬: 큰 순, 메소 0·없음·NaN 은 맨 끝, 순위는 1부터", () => {
  assert.equal(efficiencyOf({ gainPct: 0.5, meso: 2e8 }), 0.25);
  assert.equal(efficiencyOf({ gainPct: 0.5, meso: 0 }), null);
  assert.equal(efficiencyOf({ gainPct: 0.5 }), null);
  assert.equal(efficiencyOf({ gainPct: 0.5, meso: NaN }), null);
  assert.equal(efficiencyOf({ gainPct: null, meso: 1e8 }), null);
  const ranked = rankUpgrades([
    { id: "free", gainPct: 9, meso: 0 }, { id: "low", gainPct: 1, meso: 4e8 }, { id: "none", gainPct: 5 },
    { id: "high", gainPct: 1, meso: 1e8 }, { id: "mid", gainPct: 1, meso: 2e8 },
  ]);
  assert.deepEqual(ranked.map((r) => r.id), ["high", "mid", "low", "free", "none"]);
  assert.deepEqual(ranked.map((r) => r.rank), [1, 2, 3, 4, 5]);
  assert.deepEqual(rankUpgrades([]), []);
  assert.deepEqual(rankUpgrades(undefined), []);
});

const SF_ITEMS = [
  mage("모자", 250, 12, { ...POT, item_name: "에테르넬 모자" }),
  mage("망토", 200, 12, { item_name: "아케인 망토" }),
  mage("귀고리", 160, 15, { item_name: "에스텔라", starforce_option: { str: 40, dex: 40, int: 40, luk: 40 } }),
];

test("analyzeUpgrades: 스타포스 행의 증가율·메소·효율이 개별 계산과 같고 효율 순", () => {
  const c = character({ item: SF_ITEMS });
  const a = analyzeUpgrades(c, RULES, OPTS, { events: [] });
  assert.equal(a.reason, undefined);
  assert.deepEqual(a.job, MAGE);
  assert.deepEqual(a.scale, { main: 15, sub: 12, atk: 9 }); // INT 9 + 올스탯 6, LUK 6 + 올스탯 6, 마력 9
  assert.equal(a.starforce.length, 3);
  for (const r of a.starforce) {
    const meso = expected(RULES.starforce, { level: r.level, from: r.from, to: r.to, starcatch: true, safeguard: [], events: [], mvp: 0, pcroom: false }).meso;
    assert.equal(r.meso, meso);
    assert.ok(r.gainPct > 0);
    assert.ok(Math.abs(r.efficiency - r.gainPct / (r.meso / 1e8)) < 1e-12);
  }
  assert.deepEqual(a.starforce.map((r) => r.rank), [1, 2, 3]);
  assert.ok(a.starforce[0].efficiency >= a.starforce[1].efficiency && a.starforce[1].efficiency >= a.starforce[2].efficiency);
  // 15→16 귀고리가 +13·+10 이라 비용이 비슷한 다른 장비보다 증가율이 크다
  const ear = a.starforce.find((r) => r.slot === "귀고리");
  assert.ok(ear.gainPct > a.starforce.find((r) => r.slot === "망토").gainPct * 3);
  assert.equal(ear.to, 16);
});

test("analyzeUpgrades: 제외 처리 (제네시스·주문서·최대 성급·0성·스타포스 불가 부위)", () => {
  const items = [
    mage("무기", 200, 22, { item_name: "제네시스 카르타" }),
    mage("모자", 200, 12, { starforce_scroll_flag: "사용", item_name: "놀강 모자" }),
    mage("상의", 100, 8, { item_name: "만렙 상의", starforce_option: { int: 19, luk: 19 } }),
    mage("하의", 200, 0, { item_name: "0성 하의" }),
    mage("엠블렘", 100, 0), mage("훈장", 0, 0), mage("보조무기", 100, 5),
    mage("신발", 200, 12, { item_name: "정상 신발" }),
  ];
  const a = analyzeUpgrades(character({ item: items }), RULES, OPTS, null);
  assert.deepEqual(a.starforce.map((r) => r.name), ["정상 신발"]);
  const byName = Object.fromEntries(a.excluded.map((x) => [x.name, x]));
  assert.match(byName["제네시스 카르타"].reason, /제네시스/);
  assert.match(byName["놀강 모자"].reason, /주문서/);
  assert.match(byName["만렙 상의"].reason, /최대 성급 \(8성\)/);
  assert.match(byName["0성 하의"].reason, /0성/);
  assert.ok(a.excluded.every((x) => x.status === "excluded"));
  assert.equal(a.excluded.length, 4, "엠블렘·훈장·보조무기는 목록에도 넣지 않는다");

  // 0성 포함 옵션: 네 스탯 모두로 본다
  const withZero = analyzeUpgrades(character({ item: items }), RULES, { ...OPTS, includeZero: true }, null);
  const zero = withZero.starforce.find((r) => r.name === "0성 하의");
  assert.equal(zero.from, 0);
  assert.ok(zero.gainPct > 0);
  assert.equal(withZero.excluded.some((x) => x.name === "0성 하의"), false);
  // 제네시스 무기는 22성 고정이라 최대 성급 검사보다 먼저 걸린다
  assert.equal(withZero.excluded.some((x) => /제네시스/.test(x.reason)), true);
});

test("analyzeUpgrades: 미확인 항목은 순위 밖 목록에 이유와 함께", () => {
  const items = [
    mage("신발", 200, 15, { item_name: "200 방어구" }),
    mage("모자", 150, 15, { item_name: "150 모자" }),
    { ...mage("무기", 150, 15, { item_name: "15성 무기" }), base_attack: { magic_power: 100 }, etc_attack: {} },
    mage("망토", 200, 12, { item_name: "정상" }),
  ];
  const a = analyzeUpgrades(character({ item: items }), RULES, OPTS, null);
  assert.deepEqual(a.starforce.map((r) => r.name), ["정상"]);
  assert.deepEqual(a.excluded.filter((x) => x.status === "unknown").map((x) => x.name).sort(), ["150 모자", "15성 무기", "200 방어구"]);
  assert.ok(a.excluded.every((x) => x.reason.length > 0 && x.kind === "starforce"));
});

test("analyzeUpgrades: 옵션(파괴 방지·MVP·PC방)과 이벤트가 비용에 반영된다", () => {
  const c = character({ item: [mage("귀고리", 160, 15, { item_name: "x", starforce_option: { int: 40, luk: 40 } })] });
  const get = (opts, events = []) => analyzeUpgrades(c, RULES, { ...OPTS, ...opts }, { events }).starforce[0];
  const plain = get({});
  assert.ok(plain.booms > 0);
  assert.equal(get({ safeguard: [15] }).booms, 0);
  assert.ok(get({ safeguard: [15] }).meso > plain.meso);
  assert.ok(get({ mvp: 0.1 }).meso < plain.meso);
  assert.ok(get({ pcroom: true }).meso < plain.meso);
  assert.ok(get({}, ["cost30"]).meso < plain.meso);
  assert.ok(get({}, ["destroy30"]).booms < plain.booms);
  assert.ok(get({}, ["fiveTenFifteen"]).meso < plain.meso);
  // 예전 옵션 키(defense)는 계산에 영향이 없다
  assert.equal(get({ defense: 1000 }).gainPct, plain.gainPct);
});

test("analyzeUpgrades: 심볼 (지금 가능·남은 성장치·일수·최대 레벨·미확인)", () => {
  const symbols = [
    sym("아케인심볼 : 소멸의 여로", 19, 318, 372),
    sym("어센틱심볼 : 세르니움", 5, 237, 325),
    sym("어센틱심볼 : 아르크스", 6, 500, 444),
    sym("아케인심볼 : 모라스", 20, 0, 411),
    sym("그랜드 어센틱심볼 : 탈라하트", 1, 0, 29),
    sym("미지의심볼 : 어딘가", 3, 0, 20),
  ];
  const a = analyzeUpgrades(character({ symbol: symbols }), RULES, OPTS, null);
  const byRegion = Object.fromEntries(a.symbol.map((r) => [r.region, r]));
  assert.equal(byRegion["소멸의 여로"].remaining, 54);
  assert.equal(byRegion["소멸의 여로"].days, 2); // 하루 40
  assert.equal(byRegion["소멸의 여로"].ready, false);
  assert.equal(byRegion["소멸의 여로"].meso, RULES.symbol.kinds["아케인심볼"].cost_meso["소멸의 여로"][18]);
  assert.equal(byRegion["세르니움"].remaining, 88);
  assert.equal(byRegion["세르니움"].days, 3); // 하루 30
  assert.equal(byRegion["아르크스"].ready, true);
  assert.equal(byRegion["아르크스"].remaining, 0);
  assert.equal(byRegion["아르크스"].days, 0);
  // 주스탯 그대로 더함: 아케인 +100, 어센틱 +200
  const base = a.base;
  assert.ok(Math.abs(byRegion["소멸의 여로"].gainPct - (400 / (4 * base.main + base.sub)) * 100) < 1e-9);
  assert.ok(Math.abs(byRegion["세르니움"].gainPct - (800 / (4 * base.main + base.sub)) * 100) < 1e-9);
  // 제외·미확인
  const ex = Object.fromEntries(a.excluded.map((x) => [x.region, x]));
  assert.equal(ex["모라스"].status, "excluded");
  assert.match(ex["모라스"].reason, /최대 레벨 \(20\)/);
  assert.equal(ex["탈라하트"].status, "unknown");
  assert.match(ex["탈라하트"].reason, /확인되지 않음/);
  assert.equal(ex["어딘가"].status, "unknown");
  assert.equal(a.symbol.length, 3);
  // 효율 정렬
  assert.ok(a.symbol.every((r, i) => i === 0 || a.symbol[i - 1].efficiency >= r.efficiency));
  // 성장치 필드가 없는 예전 데이터는 식으로 보충
  const old = { symbol_name: "어센틱심볼 : 세르니움", symbol_level: 5, symbol_growth_count: 237 };
  const o = analyzeUpgrades(character({ symbol: [old] }), RULES, OPTS, null).symbol[0];
  assert.equal(o.remaining, 88);
  const noInfo = analyzeUpgrades(character({ symbol: [{ symbol_name: "어센틱심볼 : 세르니움", symbol_level: 5 }] }), RULES, OPTS, null).symbol[0];
  assert.equal(noInfo.remaining, 325);
  assert.deepEqual(symbolGain(sym("어센틱심볼 : 오디움", 7, 0, 1), RULES.symbol), { kind: "어센틱심볼", region: "오디움", from: 7, to: 8, delta: { main: 200 } });
});

test("지원하지 않는 직업·상태창 문제는 이유만 돌려준다", () => {
  assert.match(analyzeUpgrades(character({ basic: { character_class: "제논" } }), RULES, OPTS).reason, /제논/);
  assert.match(analyzeUpgrades(character({ stat: undefined }), RULES, OPTS).reason, /상태창/);
  assert.match(analyzeUpgrades(character({ stat: { ...STAT, "AP 배분 STR": "999" } }), RULES, OPTS).reason, /주스탯/);
  assert.match(analyzeUpgrades(character({ stat: { ...STAT, 마력: "" } }), RULES, OPTS).reason, /'마력'/);
  assert.match(analyzeUpgrades(character(), {}, OPTS).reason, /수치표/);
  assert.match(analyzeUpgrades(character(), { ...RULES, starforceStats: undefined }, OPTS).reason, /수치표/);
  // 방무가 낮아도(방어율 300이면 지표 0) 방어율 항을 빼고 계산하므로 막히지 않는다
  const noIed = analyzeUpgrades(character({ stat: { ...STAT, "방어율 무시": "0" }, item: SF_ITEMS }), RULES, OPTS);
  assert.equal(noIed.reason, undefined);
  assert.ok(noIed.starforce.length > 0 && noIed.starforce.every((r) => r.gainPct > 0));
  assert.match(analyzeUpgrades(character({ stat: { ...STAT, 마력: "0" } }), RULES, OPTS).reason, /올바르지 않아/);
  // item·symbol 이 배열이 아니어도 죽지 않는다
  const a = analyzeUpgrades(character({ item: "x", symbol: {} }), RULES, OPTS);
  assert.deepEqual([a.starforce, a.symbol, a.excluded], [[], [], []]);
});

// ---------- 화면 ----------

test("normalizeOpts·loadOpts·saveOpts: 기본값, 범위, 저장 키 upgrade:opts", (t) => {
  assert.deepEqual(normalizeOpts(undefined), { safeguard: [], mvp: 0, pcroom: false, includeZero: false, defense: 300, keepLines: false });
  assert.deepEqual(normalizeOpts({ safeguard: [17, "15", 99, 15], mvp: "0.05", pcroom: true, includeZero: true, defense: "250" }),
    { safeguard: [15, 17], mvp: 0.05, pcroom: true, includeZero: true, defense: 250, keepLines: false });
  // 보스 방어율: 숫자면 0~1000 으로 자르고, 숫자가 아니면 기본 300. 모르는 키는 버린다
  assert.equal(normalizeOpts({ defense: 150 }).defense, 150);
  assert.deepEqual([0, 1000, "0", 0.5].map((d) => normalizeOpts({ defense: d }).defense), [0, 1000, 0, 0.5]);
  assert.deepEqual([1200, -5, "1200", "-5", 1001, -1].map((d) => normalizeOpts({ defense: d }).defense), [1000, 0, 1000, 0, 1000, 0]);
  assert.deepEqual(["abc", "", "  ", null, NaN, Infinity, true, [], {}].map((d) => normalizeOpts({ defense: d }).defense),
    Array(9).fill(300));
  assert.equal("zzz" in normalizeOpts({ zzz: 1 }), false);
  assert.equal(normalizeOpts({ mvp: 0.2 }).mvp, 0);
  assert.equal(normalizeOpts({ mvp: "x" }).mvp, 0);
  assert.deepEqual(normalizeOpts({ safeguard: "15" }).safeguard, []);
  assert.equal(normalizeOpts({ pcroom: "yes", includeZero: 1 }).pcroom, false);
  // keepLines: 불리언만 받고, 없거나 다른 타입이면 false (예전 저장값 호환)
  assert.equal(normalizeOpts({ keepLines: true }).keepLines, true);
  assert.deepEqual([undefined, null, 1, "true", "yes", [], {}].map((v) => normalizeOpts({ keepLines: v }).keepLines), Array(7).fill(false));

  const storage = mockStorage(t);
  assert.deepEqual(loadOpts(), normalizeOpts(null));
  saveOpts({ defense: 150, safeguard: [16], mvp: 0.03, pcroom: true, includeZero: false });
  assert.equal(loadOpts().keepLines, false);
  saveOpts({ ...loadOpts(), keepLines: true });
  assert.equal(JSON.parse(storage.getItem("maple-tracker:upgrade:opts")).keepLines, true);
  assert.equal(loadOpts().keepLines, true);
  assert.equal(loadOpts(undefined, "누구든").keepLines, true, "계정 단위 공통 옵션");
  saveOpts({ ...loadOpts(), keepLines: false });
  assert.deepEqual(loadOpts(), { safeguard: [16], mvp: 0.03, pcroom: true, includeZero: false, defense: 150, keepLines: false });
  assert.ok(storage.getItem("maple-tracker:upgrade:opts"));
  // 1단계 버전이 defense 없이 저장해 둔 값은 기본 300, 범위를 벗어난 값도 기본값
  storage.setItem("maple-tracker:upgrade:opts", JSON.stringify({ safeguard: [15], mvp: 0.05, pcroom: false, includeZero: true }));
  assert.deepEqual(loadOpts(), { safeguard: [15], mvp: 0.05, pcroom: false, includeZero: true, defense: 300, keepLines: false });
  storage.setItem("maple-tracker:upgrade:opts", JSON.stringify({ defense: 5000 }));
  assert.equal(loadOpts().defense, 1000);
  assert.equal(storage.getItem("maple-tracker:upgrade:opts").includes("5000"), true, "읽기만 하고 다시 쓰지는 않는다");
  storage.setItem("maple-tracker:upgrade:opts", "{깨짐");
  assert.deepEqual(loadOpts(), normalizeOpts(null));
});

test("loadOpts·saveOpts: 방어율은 캐릭터 이름별, 나머지 옵션은 공통 키", (t) => {
  const storage = mockStorage(t);
  const key = (k) => storage.getItem(`maple-tracker:${k}`);
  // A·B 에 서로 다른 방어율을 저장해도 서로 영향이 없다
  saveOpts({ ...normalizeOpts(null), defense: 150, mvp: 0.05 }, undefined, "A");
  saveOpts({ ...normalizeOpts(null), defense: 500, mvp: 0.05 }, undefined, "B");
  assert.equal(loadOpts(undefined, "A").defense, 150);
  assert.equal(loadOpts(undefined, "B").defense, 500);
  assert.equal(loadOpts(undefined, "C").defense, 300, "저장값도 예전 공통 값도 없으면 300");
  assert.equal(loadOpts().defense, 300);
  assert.equal(key("upgrade:defense:A"), "150");
  assert.equal(key("upgrade:defense:B"), "500");
  // 나머지 옵션은 모든 캐릭터가 공통으로 본다
  assert.equal(loadOpts(undefined, "C").mvp, 0.05);
  // 방어율을 바꿔도 MVP·PC방 같은 공통 옵션은 그대로다 (saveDefense 는 다른 키를 건드리지 않는다)
  saveOpts({ ...normalizeOpts(null), mvp: 0.1, pcroom: true, safeguard: [16] });
  const commonBefore = key("upgrade:opts");
  saveDefense("250", undefined, "A");
  assert.equal(loadOpts(undefined, "A").defense, 250);
  assert.equal(key("upgrade:opts"), commonBefore);
  assert.deepEqual(loadOpts(undefined, "A"), { safeguard: [16], mvp: 0.1, pcroom: true, includeZero: false, defense: 250, keepLines: false });
  assert.deepEqual(loadOpts(undefined, "B"), { safeguard: [16], mvp: 0.1, pcroom: true, includeZero: false, defense: 500, keepLines: false });
  // saveOpts(opts, storage, name) 는 defense 만 캐릭터 키로, 나머지는 공통 키로 나눠 저장 (공통 키에는 defense 가 새로 쓰이지 않는다)
  storage.setItem("maple-tracker:upgrade:opts", "{}");
  saveOpts({ safeguard: [15], mvp: 0.03, pcroom: false, includeZero: true, defense: 120 }, undefined, "D");
  assert.deepEqual(JSON.parse(key("upgrade:opts")), { safeguard: [15], mvp: 0.03, pcroom: false, includeZero: true, keepLines: false });
  assert.equal(key("upgrade:defense:D"), "120");
  assert.equal(loadOpts(undefined, "E").defense, 300);
  assert.equal(loadOpts(undefined, "E").includeZero, true);
});

test("loadOpts: 캐릭터 저장값 → 예전 공통 defense → 300 순으로 대체하고, 범위·숫자 아님은 기존 규칙", (t) => {
  const storage = mockStorage(t);
  const set = (k, v) => storage.setItem(`maple-tracker:${k}`, JSON.stringify(v));
  // 예전 버전이 공통 키에 저장한 방어율은 캐릭터 저장값이 없는 캐릭터가 이어받는다
  set("upgrade:opts", { mvp: 0.03, defense: 220 });
  assert.equal(loadOpts(undefined, "A").defense, 220);
  assert.equal(loadOpts().defense, 220);
  // 캐릭터 저장값이 있으면 그 값이 우선
  set("upgrade:defense:A", 90);
  assert.equal(loadOpts(undefined, "A").defense, 90);
  assert.equal(loadOpts(undefined, "B").defense, 220);
  // 캐릭터 값이 0 이어도 저장값으로 본다 (falsy 로 건너뛰지 않음)
  set("upgrade:defense:A", 0);
  assert.equal(loadOpts(undefined, "A").defense, 0);
  // 범위 자르기, 숫자 문자열, 숫자가 아닌 값은 normalizeOpts 규칙
  set("upgrade:defense:A", 5000);
  assert.equal(loadOpts(undefined, "A").defense, 1000);
  set("upgrade:defense:A", -3);
  assert.equal(loadOpts(undefined, "A").defense, 0);
  set("upgrade:defense:A", "175");
  assert.equal(loadOpts(undefined, "A").defense, 175);
  // JSON 은 읽히지만 숫자가 아닌 캐릭터 값은 없는 것과 같다: 공통 값 → 300
  for (const bad of ["abc", "", "  ", { x: 1 }, [], true, null]) {
    set("upgrade:defense:A", bad);
    assert.equal(loadOpts(undefined, "A").defense, 220, JSON.stringify(bad));
  }
  storage.setItem("maple-tracker:upgrade:opts", JSON.stringify({ mvp: 0.03 }));
  set("upgrade:defense:A", "abc");
  assert.equal(loadOpts(undefined, "A").defense, 300, "공통 값도 없으면 300");
  set("upgrade:opts", { mvp: 0.03, defense: 220 });
  // 깨진 JSON 이면 저장값이 없는 것으로 보고 공통 값으로
  storage.setItem("maple-tracker:upgrade:defense:A", "{깨짐");
  assert.equal(loadOpts(undefined, "A").defense, 220);
  // 공통 키가 깨졌거나 객체가 아니어도 캐릭터 값은 읽는다
  storage.setItem("maple-tracker:upgrade:opts", "{깨짐");
  set("upgrade:defense:A", 60);
  assert.deepEqual(loadOpts(undefined, "A"), { ...normalizeOpts(null), defense: 60 });
  set("upgrade:opts", 5);
  assert.equal(loadOpts(undefined, "A").defense, 60);
  assert.equal(loadOpts(undefined, "B").defense, 300);
  // 방어율 저장은 범위를 자르고 숫자가 아니면 300 으로 저장 (저장 시점에 정규화되므로 숫자로 남는다)
  saveDefense("1200", undefined, "A");
  assert.equal(loadOpts(undefined, "A").defense, 1000);
  saveDefense("abc", undefined, "A");
  assert.equal(loadOpts(undefined, "A").defense, 300);
});

test("loadOpts·saveOpts: 이름이 없으면 공통 키를 쓴다 (빈 문자열·공백·문자열 아님 포함)", (t) => {
  const storage = mockStorage(t);
  const keys = () => { const out = []; for (const k of ["upgrade:opts", "upgrade:defense:", "upgrade:defense:undefined", "upgrade:defense:null"]) if (storage.getItem(`maple-tracker:${k}`) != null) out.push(k); return out; };
  for (const name of [undefined, null, "", "   ", 5, {}]) {
    saveDefense(200, undefined, name);
    assert.deepEqual(keys(), ["upgrade:opts"], `이름 ${JSON.stringify(name)}`);
    assert.equal(loadOpts(undefined, name).defense, 200);
    saveOpts({ ...normalizeOpts(null), defense: 130, mvp: 0.05 }, undefined, name);
    assert.equal(loadOpts(undefined, name).defense, 130);
    assert.equal(loadOpts().defense, 130);
    assert.equal(loadOpts().mvp, 0.05);
    assert.deepEqual(keys(), ["upgrade:opts"]);
  }
  // 이름이 있는 캐릭터는 공통 값을 기본으로 이어받되, 자기 값이 생기면 공통 값은 바뀌지 않는다
  assert.equal(loadOpts(undefined, "A").defense, 130);
  saveDefense(40, undefined, "A");
  assert.equal(loadOpts().defense, 130);
  // 사용 안 하는 인자: storage 를 직접 줘도 같은 규칙
  const own = new Map();
  const mem = { getItem: (k) => own.get(k) ?? null, setItem: (k, v) => own.set(k, v) };
  saveOpts({ ...normalizeOpts(null), defense: 77 }, mem, "Z");
  assert.equal(loadOpts(mem, "Z").defense, 77);
  assert.equal(loadOpts(mem, "Y").defense, 300);
  assert.equal(own.get("maple-tracker:upgrade:defense:Z"), "77");
});

const ID = "char:테스트:upgrade";
const manyItems = (n) => ["모자", "상의", "하의", "신발", "망토", "어깨장식", "벨트", "귀고리", "눈장식", "얼굴장식", "펜던트", "펜던트2"]
  .slice(0, n).map((slot, i) => mage(slot, 200, 12, { item_name: `장비${i}` }));
const inner = (c, opts = null, ev = { events: [], titles: [] }) => upgradeInnerHtml(c, RULES, opts, ev, ID);
const rankCells = (html) => [...html.matchAll(/<tr><td class="n">(\d+)<\/td>/g)].map((m) => Number(m[1]));

test("카드: 기본은 접힘이고 열려 있을 때만 내용을 그린다, rules 없으면 카드 없음", (t) => {
  mockStorage(t);
  const c = character({ item: manyItems(3) });
  const closed = upgradeCardHtml({ id: ID, charKey: "c0", c, rules: RULES });
  assert.match(closed, /<h2>강화 효율<\/h2>/);
  assert.doesNotMatch(closed, /<details[^>]* open/);
  assert.match(closed, /data-upgrade-char="c0"/);
  assert.doesNotMatch(closed, /<table/);
  save(`fold:${ID}`, true);
  const open = upgradeCardHtml({ id: ID, charKey: "c0", c, rules: RULES });
  assert.match(open, /<details[^>]* open/);
  // 열린 카드도 페이지를 그릴 때는 계산하지 않고 "계산 중…"만 둔다 (bindUpgrade 가 나중에 채움)
  assert.match(open, /data-upgrade-pending/);
  assert.ok(open.includes(PENDING_HTML));
  assert.doesNotMatch(open, /<table/);
  assert.doesNotMatch(closed, /data-upgrade-pending/);
  assert.equal(upgradeCardHtml({ id: ID, charKey: "c0", c, rules: null }), "");
  assert.equal(upgradeCardHtml({ id: ID, charKey: "c0", c, rules: { ...RULES, starforceStats: undefined } }), "");
  assert.equal(upgradeInnerHtml(c, null, null, null, ID), "");
});

test("카드: 저장한 옵션이 입력에 반영되고 계산에도 쓰인다", () => {
  const c = character({ item: [mage("귀고리", 160, 15, { item_name: "귀", starforce_option: { int: 40, luk: 40 } })] });
  const opts = { safeguard: [15, 17], mvp: 0.05, pcroom: true, includeZero: true };
  const html = inner(c, opts);
  assert.match(html, /보스 방어율 <input type="number" min="0" max="1000" step="10" value="300" data-upgrade-opt="defense"> % <span class="sub">이 캐릭터만 적용<\/span>/);
  assert.match(inner(c, { defense: 150 }), /value="150" data-upgrade-opt="defense"/);
  assert.match(html, /data-upgrade-opt="safeguard" value="15" checked/);
  assert.doesNotMatch(html, /data-upgrade-opt="safeguard" value="16" checked/);
  assert.match(html, /data-upgrade-opt="safeguard" value="17" checked/);
  assert.match(html, /<option value="0.05" selected>/);
  assert.match(html, /data-upgrade-opt="pcroom" checked/);
  assert.match(html, /data-upgrade-opt="includeZero" checked/);
  const plain = inner(c, null);
  assert.doesNotMatch(plain, / checked/);
  assert.match(plain, /<option value="0" selected>/);
  // 파괴 방지 15성이면 파괴 기대가 "-"
  const guarded = inner(c, { safeguard: [15] });
  const row = (h) => h.match(/<tr><td class="n">1<\/td>.*?<\/tr>/s)[0];
  assert.match(row(guarded), /<td class="n">-<\/td><\/tr>$/);
  assert.doesNotMatch(row(plain), /<td class="n">-<\/td><\/tr>$/);
});

test("카드: 상위 10개 + 더 보기, 순위 연속", () => {
  const html = inner(character({ item: manyItems(12) }));
  assert.deepEqual(rankCells(html), Array.from({ length: 12 }, (_, i) => i + 1));
  const moreAt = html.indexOf("더 보기 (2개)");
  assert.ok(moreAt > 0);
  const before = rankCells(html.slice(0, moreAt)), after = rankCells(html.slice(moreAt));
  assert.equal(before.length, 10);
  assert.deepEqual(after, [11, 12]);
  assert.match(html, /data-fold="char:테스트:upgrade:more"/);
  // 10개 이하면 더 보기 없음
  assert.doesNotMatch(inner(character({ item: manyItems(10) })), /더 보기/);
});

test("카드: 표 열, 심볼 표, 이벤트 문구, 안내 문구", () => {
  const c = character({ item: manyItems(1), symbol: [sym("아케인심볼 : 모라스", 19, 0, 372), sym("어센틱심볼 : 세르니움", 5, 325, 325)] });
  const html = inner(c);
  for (const head of ["순위", "부위·이름", "성급", "증가율", "기대 메소", "파괴 기대", "1억당 증가율", "지역", "남은 성장치·일수"]) {
    assert.ok(html.includes(`>${head}</th>`), head);
  }
  // 열 순서: 순위 기준인 1억당 증가율이 이름·성급 바로 뒤 (모바일에서 가로 스크롤돼도 먼저 보이게)
  const heads = (h) => [...h.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
  const [sfTable, symTable] = html.split("심볼 다음 레벨");
  assert.deepEqual(heads(sfTable), ["순위", "부위·이름", "성급", "1억당 증가율", "증가율", "기대 메소", "파괴 기대"]);
  assert.deepEqual(heads(symTable), ["지역", "레벨", "1억당 증가율", "증가율", "메소", "남은 성장치·일수"]);
  const cells = (h) => [...h.match(/<tbody>.*?<\/tr>/s)[0].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  const sf = cells(sfTable), sy = cells(symTable);
  assert.match(sf[2], /★12→13/);
  assert.match(sf[3], /^\+\d/); // 1억당 증가율
  assert.match(sy[1], /Lv\.19→20/);
  assert.match(sy[2], /^\+\d/);
  assert.match(html, /★12→13/);
  assert.match(html, /Lv\.19→20/);
  assert.match(html, /성장치 372 · 약 10일/);
  assert.match(html, /<span class="good">지금 가능<\/span>/);
  assert.match(html, /진행 중인 스타포스 이벤트가 없어 이벤트 없이 계산했습니다/);
  assert.match(inner(c, null, { events: ["cost30"], titles: ["샤이닝 <b>이벤트</b>"] }), /진행 중 스타포스 이벤트 반영: 샤이닝 &lt;b&gt;이벤트&lt;\/b&gt;/);
  for (const note of ["근사값", "소비 버프", "파괴됐을 때 장비 값", "포스 효과는 반영하지 않습니다", "실측으로 확인된"]) {
    assert.ok(html.includes(note), note);
  }
  // 이벤트를 켜면 기대 메소가 줄어든다
  const meso = (h) => h.match(/<td class="n nw">★12→13<\/td><td class="n"><b>[^<]*<\/b><\/td><td class="n">[^<]*<\/td><td class="n">([^<]*)<\/td>/)[1];
  assert.notEqual(meso(html), meso(inner(c, null, { events: ["cost30"], titles: [] })));
});

test("카드: 미확인·제외 목록은 접힌 목록에 이유와 함께, 미확인이 먼저", () => {
  const items = [mage("모자", 150, 15, { item_name: "미확인템" }), mage("망토", 200, 0, { item_name: "영성템" }), mage("신발", 200, 12)];
  const html = inner(character({ item: items }));
  assert.match(html, /미확인·제외 2개/);
  assert.match(html, /data-fold="char:테스트:upgrade:excluded"/);
  assert.ok(html.indexOf("미확인템") < html.indexOf("영성템"));
  assert.match(html, /<span class="chip">미확인<\/span> 모자 · 미확인템 ★15<br><span class="sub">착용 레벨 150\(150 구간\) 16성의 스탯 증가량이 확인되지 않음/);
  assert.match(html, /<span class="chip">제외<\/span> 망토 · 영성템 ★0/);
  // 모두 순위에 들면 목록 자체가 없다
  assert.doesNotMatch(inner(character({ item: [mage("신발", 200, 12)] })), /미확인·제외/);
  // 추천할 장비가 없으면 안내
  assert.match(inner(character({ item: [] })), /추천할 수 있는 장비가 없습니다/);
});

test("카드: 계산 불가 이유는 옵션과 함께 보여 준다", () => {
  const html = inner(character({ basic: { character_name: "테스트", character_class: "제논" } }));
  assert.match(html, /제논은 주스탯이 셋/);
  assert.match(html, /data-upgrade-opt="mvp"/);
  assert.doesNotMatch(html, /<table/);
});

test("카드: XSS — 이름·부위·심볼·이유·이벤트 제목을 이스케이프", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const items = [mage("신발", 200, 12, { item_name: evil }), mage("<i>슬롯</i>", 200, 12, { item_name: "b" }),
    mage("모자", 150, 15, { item_name: '"><script>alert(2)</script>' })];
  const symbols = [sym("아케인심볼 : <b>지역</b>", 5, 0, 30), sym("<u>종류</u> : 모라스", 5, 0, 30)];
  const html = inner(character({ item: items, symbol: symbols }), null, { events: [], titles: [`<s>${evil}</s>`] });
  assert.doesNotMatch(html, /<img|<script|<i>슬롯|<b>지역|<u>|<s>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
  // data 속성
  const card = upgradeCardHtml({ id: '"><b>x</b>', charKey: '"><b>y</b>', c: character(), rules: RULES });
  assert.doesNotMatch(card, /<b>[xy]<\/b>/);
  assert.match(card, /data-upgrade-char="&quot;&gt;&lt;b&gt;y&lt;\/b&gt;"/);
});

test("카드: 예전 데이터(스타포스 옵션·기본/주문서 공마 키 없음)도 깨지지 않고 미확인으로", () => {
  const stripped = (it) => { const o = { ...it }; delete o.starforce_option; delete o.base_attack; delete o.etc_attack; return o; };
  const items = [stripped(mage("모자", 200, 12, { item_name: "옛모자" })), stripped(mage("무기", 150, 5, { item_name: "옛무기" })),
    stripped(mage("장갑", 200, 0, { item_name: "옛장갑" }))];
  const c = character({ item: items, symbol: [{ symbol_name: "아케인심볼 : 모라스", symbol_level: 5 }] });
  let html;
  assert.doesNotThrow(() => { html = inner(c, { includeZero: true }); });
  assert.match(html, /예전 데이터/);
  assert.match(html, /옛모자/);
  // 0성 장갑은 키가 없어도 계산된다 (스탯 네 가지·캐릭터 공마 종류)
  assert.deepEqual(analyzeUpgrades(c, RULES, { includeZero: true }).starforce.map((r) => r.name), ["옛장갑"]);
  // 상태창이 아예 없는 캐릭터
  assert.doesNotThrow(() => inner({ basic: {} }));
  assert.match(inner({ basic: {} }), /상태창 정보가 없음|주스탯/);
});

test("characterPane: 기존 호출은 그대로 동작하고, 규칙·이벤트를 넘기면 카드가 붙는다", (t) => {
  mockStorage(t);
  const c = character({ item: manyItems(2), basic: { character_name: "테스트", world_name: "스카니아", character_level: 287, character_class: "아크메이지(불,독)" } });
  const plain = characterPane(c, null, new Map(), 0);
  assert.doesNotMatch(plain, /강화 효율/);
  assert.doesNotThrow(() => characterPane(c, null, new Map(), 0, "c0"));
  assert.doesNotThrow(() => characterPane(c, null, new Map(), 0, "c0", null, null));
  assert.doesNotMatch(characterPane(c, null, new Map(), 0, "c0", null, null, null, null), /강화 효율/);
  const withCard = characterPane(c, null, new Map(), 0, "c0", null, null, RULES, []);
  assert.match(withCard, /<h2>강화 효율<\/h2>/);
  assert.match(withCard, /data-fold="char:테스트:upgrade"/);
  assert.doesNotMatch(withCard, /<details[^>]*data-fold="char:테스트:upgrade"[^>]* open/);
  assert.doesNotThrow(() => characterPane(c, null, new Map(), 0, "c0", null, null, RULES));
  // 강화 효율은 할 일 화면, 하이퍼스탯·내실 카드는 스펙 화면(하이퍼스탯 뒤에 내실)
  const c2 = { ...c, hyper_stat: { preset_no: 1, presets: [[{ stat_type: "INT", stat_level: 1, stat_increase: "" }], [], []] }, propensity: { charisma: 1 } };
  const full = characterPane(c2, null, new Map(), 0, "c0", null, null, RULES, null);
  const [todo, spec] = full.split('<div data-char-panel="spec"');
  assert.match(todo, /<h2>강화 효율<\/h2>/);
  assert.doesNotMatch(spec, /<h2>강화 효율<\/h2>/);
  assert.ok(spec.indexOf("<h2>하이퍼스탯</h2>") >= 0 && spec.indexOf("<h2>하이퍼스탯</h2>") < spec.indexOf("<h2>내실</h2>"));
  // 열린 채 저장된 카드는 "계산 중…"으로 그려진다 (이벤트 반영은 bindUpgrade 테스트에서)
  save(`fold:char:테스트:upgrade`, true);
  assert.ok(characterPane(c, null, new Map(), 0, "c0", null, null, RULES, []).includes(PENDING_HTML));
});

function fakeRoot() {
  const listeners = [];
  return {
    listeners,
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
    removeEventListener: (type, fn, capture) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (i >= 0) listeners.splice(i, 1);
    },
    contains: () => true,
    querySelectorAll: () => [],
  };
}

test("bindUpgrade: 다시 불러도 리스너가 중복되지 않고, 규칙·root 가 없으면 걸지 않는다", () => {
  const root = fakeRoot();
  const chars = new Map([["c0", character()]]);
  bindUpgrade(root, chars, RULES, []);
  assert.deepEqual(root.listeners.map((l) => l.type).sort(), ["change", "click", "toggle"]);
  bindUpgrade(root, chars, RULES, []);
  bindUpgrade(root, chars, RULES, []);
  assert.equal(root.listeners.length, 3);
  bindUpgrade(null, chars, RULES);
  bindUpgrade({ addEventListener: () => assert.fail("호출되면 안 됨") }, chars, null);
  bindUpgrade({ addEventListener: () => assert.fail("호출되면 안 됨") }, chars, { ...RULES, starforceStats: undefined });
});

test("bindUpgrade: 옵션 변경은 저장하고 열린 카드만 다시 그리며, 열 때 내용을 채운다", (t) => {
  mockStorage(t);
  const root = fakeRoot();
  const c = character({ item: manyItems(2) });
  const mkBox = (open) => ({
    dataset: { upgradeChar: "c0", upgradeFold: ID }, innerHTML: "처음",
    closest: (sel) => (sel === "details" ? { open } : null),
    querySelectorAll: () => [{ checked: true, value: "15" }, { checked: false, value: "16" }, { checked: true, value: "17" }],
  });
  const openBox = mkBox(true), closedBox = mkBox(false);
  root.querySelectorAll = (sel) => (sel === ".upgrade-box" ? [openBox, closedBox] : []);
  bindUpgrade(root, new Map([["c0", c]]), RULES, []);
  const on = (type) => root.listeners.find((l) => l.type === type).fn;

  const input = (name, extra) => {
    const el = { dataset: { upgradeOpt: name }, type: "text", value: "", closest: (sel) => (sel === ".upgrade-box" ? openBox : null), ...extra };
    return { target: { closest: (sel) => (sel === "[data-upgrade-opt]" ? el : null) } };
  };
  on("change")(input("includeZero", { type: "checkbox", checked: true }));
  assert.equal(loadOpts().includeZero, true);
  assert.match(openBox.innerHTML, /data-upgrade-opt="includeZero" checked/);
  assert.equal(closedBox.innerHTML, "처음");
  on("change")(input("pcroom", { type: "checkbox", checked: true }));
  assert.equal(loadOpts().pcroom, true);
  on("change")(input("safeguard", { type: "checkbox", checked: true, value: "15" }));
  assert.deepEqual(loadOpts().safeguard, [15, 17]);
  on("change")(input("mvp", { type: "select-one", value: "0.1" }));
  assert.equal(loadOpts().mvp, 0.1);
  on("change")(input("defense", { type: "number", value: "250" }));
  assert.equal(loadOpts(undefined, "테스트").defense, 250, "방어율은 캐릭터 이름 키에 저장");
  assert.equal(loadOpts().defense, 300, "공통 키의 방어율은 그대로");
  assert.equal(loadOpts(undefined, "다른캐릭").defense, 300);
  assert.match(openBox.innerHTML, /value="250" data-upgrade-opt="defense"/);
  on("change")(input("defense", { type: "number", value: "abc" }));
  assert.equal(loadOpts(undefined, "테스트").defense, 300);
  assert.deepEqual(loadOpts(), { safeguard: [15, 17], mvp: 0.1, pcroom: true, includeZero: true, defense: 300, keepLines: false });
  // 관계없는 입력은 무시
  const before = JSON.stringify(load("upgrade:opts"));
  on("change")({ target: { closest: () => null } });
  assert.equal(JSON.stringify(load("upgrade:opts")), before);

  // toggle: 열릴 때 채움, 닫힘·다른 details 는 무시
  closedBox.innerHTML = "";
  const details = (open, matches = true) => ({ open, matches: () => matches, querySelector: (sel) => (sel === ":scope > .fold-b > .upgrade-box" ? closedBox : null) });
  on("toggle")({ target: details(false) });
  assert.equal(closedBox.innerHTML, "");
  on("toggle")({ target: details(true, false) });
  assert.equal(closedBox.innerHTML, "");
  on("toggle")({ target: details(true) });
  assert.match(closedBox.innerHTML, /<table/);
});

test("bindUpgrade: 방어율은 그 캐릭터의 열린 카드만 다시 그리고, 다른 옵션은 열린 카드를 모두 다시 그린다", (t) => {
  mockStorage(t);
  const root = fakeRoot();
  const named = (name) => character({ basic: { ...character().basic, character_name: name }, item: manyItems(2) });
  const mkBox = (key, open = true) => ({
    dataset: { upgradeChar: key, upgradeFold: ID }, innerHTML: "처음",
    closest: (sel) => (sel === "details" ? { open } : null),
    querySelectorAll: () => [],
  });
  const a = mkBox("c0"), b = mkBox("c1"), a2 = mkBox("c2"), closedA = mkBox("c0", false);
  root.querySelectorAll = (sel) => (sel === ".upgrade-box" ? [a, b, a2, closedA] : []);
  // c0 과 c2 는 같은 이름(다른 그룹 키)이라 같은 방어율 저장 키를 쓴다
  bindUpgrade(root, new Map([["c0", named("에이")], ["c1", named("비")], ["c2", named("에이")]]), RULES, []);
  const change = root.listeners.find((l) => l.type === "change").fn;
  const input = (box, name, extra) => {
    const el = { dataset: { upgradeOpt: name }, type: "number", value: "", closest: (sel) => (sel === ".upgrade-box" ? box : null), ...extra };
    return { target: { closest: (sel) => (sel === "[data-upgrade-opt]" ? el : null) } };
  };
  change(input(a, "defense", { value: "120" }));
  assert.equal(loadOpts(undefined, "에이").defense, 120);
  assert.equal(loadOpts(undefined, "비").defense, 300);
  assert.equal(loadOpts().defense, 300);
  assert.match(a.innerHTML, /value="120" data-upgrade-opt="defense"/);
  assert.match(a2.innerHTML, /value="120" data-upgrade-opt="defense"/);
  assert.equal(b.innerHTML, "처음", "다른 캐릭터 카드는 그대로");
  assert.equal(closedA.innerHTML, "처음", "닫힌 카드는 그대로");
  // 다른 캐릭터의 방어율은 그 캐릭터 값으로
  change(input(b, "defense", { value: "480" }));
  assert.deepEqual([loadOpts(undefined, "에이").defense, loadOpts(undefined, "비").defense], [120, 480]);
  assert.match(b.innerHTML, /value="480" data-upgrade-opt="defense"/);
  assert.match(a.innerHTML, /value="120" data-upgrade-opt="defense"/);
  // MVP 같은 공통 옵션을 바꾸면 열린 카드를 모두 다시 그리고, 캐릭터별 방어율은 건드리지 않는다
  a.innerHTML = b.innerHTML = a2.innerHTML = "처음";
  change(input(a, "mvp", { type: "select-one", value: "0.1" }));
  assert.equal(loadOpts(undefined, "에이").mvp, 0.1);
  assert.equal(loadOpts(undefined, "비").mvp, 0.1);
  assert.deepEqual([loadOpts(undefined, "에이").defense, loadOpts(undefined, "비").defense, loadOpts().defense], [120, 480, 300]);
  assert.match(a.innerHTML, /<option value="0.1" selected>/);
  assert.match(b.innerHTML, /<option value="0.1" selected>/);
  assert.match(b.innerHTML, /value="480" data-upgrade-opt="defense"/);
  assert.match(a2.innerHTML, /<option value="0.1" selected>/);
  assert.equal(closedA.innerHTML, "처음");
  // 열 때(toggle)도 그 캐릭터의 방어율로 그린다
  const details = { open: true, matches: () => true, querySelector: () => closedA };
  root.listeners.find((l) => l.type === "toggle").fn({ target: details });
  assert.match(closedA.innerHTML, /value="120" data-upgrade-opt="defense"/);
});

test("bindUpgrade: 이름이 없는 캐릭터의 방어율은 공통 키에 저장하고 열린 카드를 모두 다시 그린다", (t) => {
  mockStorage(t);
  const root = fakeRoot();
  const nameless = character({ basic: { character_level: 287, character_class: "아크메이지(불,독)" }, item: manyItems(1) });
  const named = character({ item: manyItems(1) });
  const mkBox = (key, open = true) => ({
    dataset: { upgradeChar: key, upgradeFold: ID }, innerHTML: "처음",
    closest: (sel) => (sel === "details" ? { open } : null), querySelectorAll: () => [],
  });
  const n = mkBox("c0"), m = mkBox("c1"), closed = mkBox("c1", false);
  root.querySelectorAll = (sel) => (sel === ".upgrade-box" ? [n, m, closed] : []);
  bindUpgrade(root, new Map([["c0", nameless], ["c1", named]]), RULES, []);
  const change = root.listeners.find((l) => l.type === "change").fn;
  const edit = (box, value) => {
    const el = { dataset: { upgradeOpt: "defense" }, type: "number", value, closest: () => box };
    change({ target: { closest: (sel) => (sel === "[data-upgrade-opt]" ? el : null) } });
  };
  edit(n, "200");
  assert.equal(loadOpts().defense, 200);
  assert.equal(load("upgrade:opts").defense, 200);
  assert.match(n.innerHTML, /value="200" data-upgrade-opt="defense"/);
  // 공통 값이 이름 있는 캐릭터(저장값 없음)의 대체값이라 열린 카드 전체를 다시 그린다 (닫힌 카드는 그대로)
  assert.match(m.innerHTML, /value="200" data-upgrade-opt="defense"/);
  assert.equal(closed.innerHTML, "처음");
  assert.equal(loadOpts(undefined, "테스트").defense, 200);
  // 이름 있는 캐릭터가 자기 값을 저장한 뒤에는 그 캐릭터 카드만 다시 그린다
  n.innerHTML = m.innerHTML = "처음";
  edit(m, "90");
  assert.equal(loadOpts(undefined, "테스트").defense, 90);
  assert.equal(loadOpts().defense, 200, "공통 값은 그대로");
  assert.match(m.innerHTML, /value="90" data-upgrade-opt="defense"/);
  assert.equal(n.innerHTML, "처음");
});

test("bindUpgrade: 열린 채 그려진 카드는 화면을 그린 뒤 보이는 것부터 채우고, 그 캐릭터의 방어율·진행 중 이벤트로 그린다", (t) => {
  mockStorage(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-09T12:00:00+09:00") });
  saveDefense(125, undefined, "테스트");
  const order = [];
  const box = (label, key, open, selected) => {
    const attrs = new Set(["data-upgrade-pending"]);
    let html = PENDING_HTML;
    return { dataset: { upgradeChar: key, upgradeFold: ID }, offsetParent: null,
      get innerHTML() { return html; }, set innerHTML(v) { order.push(label); html = v; },
      hasAttribute: (a) => attrs.has(a), removeAttribute: (a) => attrs.delete(a), closest: (sel) => (sel === "details" ? { open } : sel === ".pane.on" && selected ? {} : null) };
  };
  const hidden = box("hidden", "c0", true, false), shown = box("shown", "c1", true, true);
  const closed = box("closed", "c0", false, false), filled = box("filled", "c1", true, false);
  filled.removeAttribute("data-upgrade-pending"); // toggle 이벤트가 먼저 채운 카드
  const root = fakeRoot();
  root.querySelectorAll = (sel) => (sel === ".upgrade-box[data-upgrade-pending]" ? [hidden, closed, shown, filled] : []);
  const chars = new Map([["c0", character({ item: manyItems(1) })],
    ["c1", character({ basic: { ...character().basic, character_name: "다른" }, item: manyItems(1) })]]);
  const ev = [{ title: "썬데이 메이플", text: "스타포스 강화 비용 30% 할인", date_event_start: "2026-12-01T00:00+09:00", date_event_end: "2026-12-31T00:00+09:00" }];
  bindUpgrade(root, chars, RULES, ev);
  assert.equal(shown.innerHTML, PENDING_HTML, "bind 하는 순간에는 계산하지 않는다");
  t.mock.timers.tick(0);
  assert.match(shown.innerHTML, /value="300" data-upgrade-opt="defense"/, "고른 캐릭터 먼저, 다른 캐릭터는 기본 방어율");
  assert.match(shown.innerHTML, /진행 중 스타포스 이벤트 반영: 썬데이 메이플/);
  assert.equal(shown.hasAttribute("data-upgrade-pending"), false);
  t.mock.timers.runAll();
  assert.match(hidden.innerHTML, /value="125" data-upgrade-opt="defense"/, "그 캐릭터의 방어율");
  assert.deepEqual(order, ["shown", "hidden"], "고른 캐릭터부터, 닫힌 카드·이미 채운 카드는 건너뜀");
  assert.equal(closed.innerHTML, PENDING_HTML, "닫힌 카드는 채우지 않는다");
  assert.equal(filled.innerHTML, PENDING_HTML, "이미 채워진 카드(pending 없음)는 다시 계산하지 않는다");
});

test("bindUpgrade: 계산 중인 카드의 toggle 은 바로 계산하지 않고 미뤘다가, 그때도 열려 있으면 채운다", (t) => {
  mockStorage(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const attrs = new Set(["data-upgrade-pending"]);
  const box = { dataset: { upgradeChar: "c0", upgradeFold: ID }, innerHTML: PENDING_HTML, offsetParent: null,
    hasAttribute: (a) => attrs.has(a), removeAttribute: (a) => attrs.delete(a), closest: () => ({ open: false }) };
  const root = fakeRoot(); // pending 목록은 비어 있음: 페이지를 그린 뒤 닫았다가 다시 연 경우
  bindUpgrade(root, new Map([["c0", character({ item: manyItems(1) })]]), RULES, []);
  const details = { open: true, matches: () => true, querySelector: () => box };
  root.listeners.find((l) => l.type === "toggle").fn({ target: details });
  assert.equal(box.innerHTML, PENDING_HTML, "toggle 순간에는 계산하지 않는다");
  t.mock.timers.runAll();
  assert.match(box.innerHTML, /<table/);
  assert.equal(attrs.has("data-upgrade-pending"), false);
  // 미룬 사이 다시 닫혔으면 채우지 않는다
  attrs.add("data-upgrade-pending"); box.innerHTML = PENDING_HTML;
  root.listeners.find((l) => l.type === "toggle").fn({ target: details });
  details.open = false;
  t.mock.timers.runAll();
  assert.equal(box.innerHTML, PENDING_HTML);
});

test("bindUpgrade: 다시 bind 하면 이전 예약은 그리지 않고, 순서 목록의 카드는 toggle 이 와도 순서대로, 캐릭터가 없으면 안내", (t) => {
  mockStorage(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const order = [];
  const box = (label, key, selected) => {
    const attrs = new Set(["data-upgrade-pending"]);
    let html = PENDING_HTML;
    return { label, dataset: { upgradeChar: key, upgradeFold: ID }, offsetParent: null,
      get innerHTML() { return html; }, set innerHTML(v) { order.push(label); html = v; },
      hasAttribute: (a) => attrs.has(a), removeAttribute: (a) => attrs.delete(a), closest: (sel) => (sel === ".pane.on" ? (selected ? {} : null) : { open: true }) };
  };
  const first = box("first", "c0", false), second = box("second", "c0", true), ghost = box("ghost", "없는키", false);
  const root = fakeRoot();
  root.querySelectorAll = (sel) => (sel === ".upgrade-box[data-upgrade-pending]" ? [first, second, ghost] : []);
  const oldChars = { get: () => assert.fail("이전 bind 의 데이터로 그리면 안 됨") };
  bindUpgrade(root, oldChars, RULES, []);
  const chars = new Map([["c0", character({ item: manyItems(1) })]]);
  bindUpgrade(root, chars, RULES, []);
  // 페이지를 그릴 때 열린 details 마다 toggle 이 와도, 순서 목록에 있는 카드는 바로·따로 계산하지 않는다
  const toggle = root.listeners.find((l) => l.type === "toggle").fn;
  toggle({ target: { open: true, matches: () => true, querySelector: () => first } });
  assert.deepEqual(order, []);
  t.mock.timers.runAll();
  assert.deepEqual(order, ["second", "first", "ghost"], "고른 캐릭터 먼저, 각 카드는 한 번만");
  assert.match(first.innerHTML, /<table/);
  assert.match(ghost.innerHTML, /데이터를 찾지 못했습니다/, "계산 중…으로 남지 않는다");
});

// ---------- 슈페리얼·1+1 ----------

test("슈페리얼 장비(타일런트·노바·헬리시움)는 수치 미지원으로 제외하고 문구는 표 파일에서 읽는다", () => {
  assert.deepEqual(TABLE.superior_name_patterns, ["타일런트", "노바", "헬리시움"]);
  const items = [
    mage("모자", 200, 12, { item_name: "타일런트 아케인 모자" }),
    mage("상의", 200, 12, { item_name: "노바 상의" }),
    mage("장갑", 200, 12, { item_name: "헬리시움 글러브" }),
    mage("신발", 200, 12, { item_name: "정상 신발" }),
  ];
  const a = analyzeUpgrades(character({ item: items }), RULES, OPTS, null);
  assert.deepEqual(a.starforce.map((r) => r.name), ["정상 신발"]);
  assert.deepEqual(a.excluded.map((x) => [x.name, x.status, x.reason]), [
    ["타일런트 아케인 모자", "excluded", "슈페리얼 장비 (수치 미지원)"],
    ["노바 상의", "excluded", "슈페리얼 장비 (수치 미지원)"],
    ["헬리시움 글러브", "excluded", "슈페리얼 장비 (수치 미지원)"],
  ]);
  // 0성·최대 성급 검사보다 먼저 걸린다 (슈페리얼은 최대 15성)
  const sup15 = analyzeUpgrades(character({ item: [mage("모자", 150, 15, { item_name: "타일런트 모자" })] }), RULES, OPTS, null);
  assert.match(sup15.excluded[0].reason, /슈페리얼/);
  // 표 파일의 패턴을 바꾸면 따라 바뀐다
  const custom = { ...RULES, starforceStats: { ...TABLE, superior_name_patterns: ["정상"] } };
  assert.equal(analyzeUpgrades(character({ item: items }), custom, OPTS, null).starforce.some((r) => r.name === "정상 신발"), false);
  assert.match(inner(character({ item: items })), /<span class="chip">제외<\/span> 모자 · 타일런트 아케인 모자 ★12<br><span class="sub">슈페리얼 장비 \(수치 미지원\)/);
});

test("1+1 이벤트: 10성 이하는 한 번 성공에 2성이 올라 from→from+2 로 계산한다", () => {
  const ev = { events: ["onePlusOne"] };
  const item = (star, over = {}) => mage("신발", 200, star, { item_name: `s${star}`, starforce_option: star === 0 ? {} : { int: 1, luk: 1 }, ...over });
  const run = (items, events = ev) => analyzeUpgrades(character({ item: items }), RULES, { includeZero: true }, events);
  const plain = run([item(9)], null).starforce[0];
  const one = run([item(9)]).starforce[0];
  assert.deepEqual([plain.from, plain.to, one.from, one.to], [9, 10, 9, 11]);
  // 증가율은 2성분 (10→11 스탯 3+3), 비용은 expected 의 to=11
  assert.ok(one.gainPct > plain.gainPct * 1.9);
  const want = expected(RULES.starforce, { level: 200, from: 9, to: 11, starcatch: true, safeguard: [], events: ["onePlusOne"], mvp: 0, pcroom: false });
  assert.equal(one.meso, want.meso);
  assert.deepEqual(starforceGain(mage("신발", 200, 9), MAGE, TABLE, 11).delta, { main: 6, sub: 6, atk: 0 });
  // 10성은 12성까지, 11성 이상은 이벤트와 무관하게 1성
  assert.deepEqual([run([item(10)]).starforce[0].to, run([item(11)]).starforce[0].to, run([item(12)]).starforce[0].to], [12, 12, 13]);
  // 상한은 최대 성급: 레벨 100(최대 8성)의 7성은 8성까지만
  const lv100 = analyzeUpgrades(character({ item: [mage("망토", 100, 7, { item_name: "l100" })] }), RULES, OPTS, ev).starforce[0];
  assert.deepEqual([lv100.from, lv100.to], [7, 8]);
  // 0성도 포함 옵션이면 0→2
  assert.deepEqual([run([item(0)]).starforce[0].from, run([item(0)]).starforce[0].to], [0, 2]);
  // 화면에는 ★9→11
  assert.match(inner(character({ item: [item(9)] }), null, { events: ["onePlusOne"], titles: ["1+1"] }), /★9→11/);
  // 장갑은 사이의 5·7·9성 공마 +1이 2성분 합쳐진다 (9→11: 11성 +1)
  const glove = (star) => ({ item_equipment_slot: "장갑", item_level: 200, starforce: String(star), starforce_option: { int: 20, luk: 20, magic_power: 3 }, base_attack: { magic_power: 5 } });
  assert.equal(starforceGain(glove(8), MAGE, TABLE, 10).delta.atk, 1);
  assert.equal(starforceGain(glove(8), MAGE, TABLE, 11).delta.atk, 2);
});

test("1+1: 두 성급 중 하나라도 표에 없으면 미확인", () => {
  const short = { ...TABLE, stat: { ...TABLE.stat, common: [{ from: 1, to: 10, per: 2 }] } };
  const it = mage("신발", 200, 10);
  assert.match(starforceGain(it, MAGE, short, 11).reason, /11성의 스탯/);
  assert.match(starforceGain(mage("신발", 200, 9), MAGE, short, 11).reason, /11성의 스탯/);
  assert.equal(starforceGain(mage("신발", 200, 8), MAGE, short, 10).reason, undefined);
  // 무기는 기본·주문서 공격력이 없으면 몇 성이든 미확인
  const noBase = mage("무기", 150, 9, { starforce_option: { int: 20 } });
  delete noBase.base_attack;
  assert.match(starforceGain(noBase, MAGE, TABLE, 11).reason, /무기 증가량을 계산할 수 없음/);
  assert.equal(analyzeUpgrades(character({ item: [noBase] }), RULES, OPTS, { events: ["onePlusOne"] }).excluded[0].status, "unknown");
});

// ---------- 잠재능력 재설정 ----------

const POT_TABLES = rule("potential.json");
const POT_META = rule("potential_meta.json");
const HYPER = rule("hyperstat.json");
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("enumerateLines: 확률 합 1, 조합 수, 확률 0 이하 옵션은 나오지 않는다", () => {
  const lines = [[["A", 0.5], ["B", 0.5]], [["A", 0.25], ["B", 0.75], ["C", 0]], [["Z", 1]]];
  const seen = [];
  enumerateLines(lines, undefined, (names, prob) => seen.push([names.join(","), prob]));
  assert.deepEqual(seen, [["A,A,Z", 0.125], ["A,B,Z", 0.375], ["B,A,Z", 0.125], ["B,B,Z", 0.375]]);
  // visit 가 받은 배열을 보관해도 다음 조합에 덮이지 않는다
  const kept = [];
  enumerateLines(lines, undefined, (names) => kept.push(names));
  assert.deepEqual(kept.map((n) => n.join("")), ["AAZ", "ABZ", "BAZ", "BBZ"]);
  // 실제 표: 모든 표에서 합이 1 (공식 표기 확률의 반올림 오차 안)
  for (const h of Object.values(POT_TABLES.tables)) {
    let sum = 0;
    enumerateLines(h, POT_META.exclusive, (_, p) => { sum += p; });
    close(sum, 1, 1e-4);
  }
});

test("enumerateLines: 중복 제한을 반영한다 (최대 1줄·최대 2줄, 줄이 비면 그 가지는 없음)", () => {
  const collect = (lines, ex) => {
    const m = new Map();
    enumerateLines(lines, ex, (names, p) => m.set(names.join(","), p));
    return m;
  };
  const max1 = { max1: ["^<쓸만한"], max2: [] };
  const a = collect([[["<쓸만한 A>", 0.5], ["X", 0.5]], [["<쓸만한 A>", 0.5], ["Y", 0.5]], [["Z", 1]]], max1);
  assert.deepEqual([...a.keys()].sort(), ["<쓸만한 A>,Y,Z", "X,<쓸만한 A>,Z", "X,Y,Z"]);
  close(a.get("<쓸만한 A>,Y,Z"), 0.5); // 둘째 줄에서 쓸만한이 빠져 Y 가 1
  close(a.get("X,<쓸만한 A>,Z"), 0.25);
  close(a.get("X,Y,Z"), 0.25);
  // 제한이 없으면 독립
  assert.equal(collect([[["<쓸만한 A>", 0.5], ["X", 0.5]], [["<쓸만한 A>", 0.5], ["Y", 0.5]], [["Z", 1]]], { max1: [], max2: [] }).size, 4);
  // 최대 2줄: 세 줄 모두 같은 계열인 조합은 없고, 나머지는 재정규화돼 합이 1
  const max2 = { max1: [], max2: ["^피격"] };
  const b = collect([[["피격 A", 0.5], ["X", 0.5]], [["피격 A", 0.5], ["X", 0.5]], [["피격 A", 0.5], ["X", 0.5]]], max2);
  assert.equal(b.has("피격 A,피격 A,피격 A"), false);
  close(b.get("피격 A,피격 A,X"), 0.25 * 1);
  close([...b.values()].reduce((x, y) => x + y, 0), 1);
  // 한 줄의 모든 옵션이 빠지면 그 가지는 확률 0 으로 사라진다
  assert.equal(collect([[["<쓸만한 A>", 1]], [["<쓸만한 B>", 1]], [["Z", 1]]], max1).size, 0);
  // exclusive 가 없으면 제한 없음
  assert.equal(collect([[["<쓸만한 A>", 1]], [["<쓸만한 B>", 1]], [["Z", 1]]], null).size, 1);
});

test("conditionProbability: 공용 순회로 바꾼 뒤에도 값이 같다 (고정값 + 순회 합과 일치)", () => {
  const real = tableFor(POT_TABLES, "main", "legendary", 1, 200);
  // 바꾸기 전 구현으로 구한 값
  close(conditionProbability(real, makePredicate({ mode: "lines", kinds: ["boss"], min: 2 }), POT_META.exclusive), 0.0276500526338784, 1e-12);
  close(conditionProbability(real, makePredicate({ mode: "sum", kind: "boss", min: 40 }), POT_META.exclusive), 0.07861530897128122, 1e-12);
  // 손계산: 첫 줄이 A 이고 둘째 줄이 B
  const lines = [[["A", 0.5], ["B", 0.5]], [["A", 0.25], ["B", 0.75]], [["Z", 1]]];
  close(conditionProbability(lines, (n) => n[0] === "A" && n[1] === "B", undefined), 0.375, 1e-15);
  close(conditionProbability(lines, () => true, { max1: [], max2: [] }), 1, 1e-15);
  let manual = 0;
  enumerateLines(real, POT_META.exclusive, (n, p) => { if (n.filter((x) => x.startsWith("보스")).length >= 2) manual += p; });
  assert.equal(conditionProbability(real, makePredicate({ mode: "lines", kinds: ["boss"], min: 2 }), POT_META.exclusive), manual);
});

test("optionEffect: 주스탯·올스탯 %, 고정, 레벨당 줄, 직업 공마만, 데미지류, 방무는 곱 형태", () => {
  const E = (name, job = MAGE, lv = 287) => optionEffect(name, job, lv);
  const zero = E("쓸데없는 문구");
  assert.deepEqual(zero, { mainPct: 0, subPct: 0, atkPct: 0, mainFlat: 0, subFlat: 0, atkFlat: 0, boss: 0, dmg: 0, crit: 0, keep: 1 });
  assert.equal(E("INT +9%").mainPct, 9);
  assert.equal(E("LUK +9%").subPct, 9);
  assert.deepEqual([E("STR +9%").mainPct, E("STR +9%").subPct], [0, 0]); // 법사에게 STR 은 쓸모 없음
  assert.deepEqual([E("STR +9%", ARCHER).subPct, E("DEX +9%", ARCHER).mainPct], [9, 9]);
  // 올스탯 %: 주·부스탯 모두
  assert.deepEqual([E("올스탯 +7%").mainPct, E("올스탯 +7%").subPct], [7, 7]);
  // 고정 수치 (올스탯 고정 포함)
  assert.deepEqual([E("INT +14").mainFlat, E("INT +14").mainPct, E("LUK +14").subFlat], [14, 0, 14]);
  assert.deepEqual([E("올스탯 +20").mainFlat, E("올스탯 +20").subFlat], [20, 20]);
  // 레벨당 줄: floor(캐릭터 레벨 / N) × 값, 주스탯이 아닌 스탯은 0
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2").mainFlat, 31 * 2);
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2", MAGE, 8).mainFlat, 0);
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2", MAGE, 9).mainFlat, 2);
  assert.equal(E("캐릭터 기준 9레벨 당 LUK +1").subFlat, 31);
  assert.equal(E("캐릭터 기준 9레벨 당 STR +2").mainFlat, 0);
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2", MAGE, NaN).mainFlat, 0, "캐릭터 레벨을 모르면 0");
  // 공식 확률표의 "(최대 N레벨)" 꼬리표: 같은 효과로 읽고, N레벨을 넘으면 N레벨로 계산
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2 (최대 300레벨)").mainFlat, 31 * 2);
  assert.equal(E("캐릭터 기준 9레벨 당 LUK +1 (최대 300레벨)").subFlat, 31);
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2 (최대 300레벨)", MAGE, 340).mainFlat, 33 * 2, "300레벨로 계산");
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2", MAGE, 340).mainFlat, 37 * 2, "꼬리표가 없으면 상한 없음");
  assert.equal(E("캐릭터 기준 9레벨 당 INT +2 (최대 300레벨)", MAGE, NaN).mainFlat, 0);
  // 공마는 직업의 공마 종류만 (% 와 고정)
  assert.deepEqual([E("마력 +9%").atkPct, E("공격력 +9%").atkPct, E("마력 +30").atkFlat, E("공격력 +30").atkFlat], [9, 0, 30, 0]);
  assert.deepEqual([E("마력 +9%", ARCHER).atkPct, E("공격력 +9%", ARCHER).atkPct, E("공격력 +30", ARCHER).atkFlat], [0, 9, 30]);
  // 보공·데미지·크뎀은 더하는 값이고 서로 섞이지 않는다
  assert.deepEqual([E("보스 몬스터 데미지 +40%").boss, E("보스 몬스터 데미지 +40%").dmg], [40, 0]);
  assert.deepEqual([E("데미지 +12%").dmg, E("데미지 +12%").boss], [12, 0]);
  assert.equal(E("크리티컬 데미지 +8%").crit, 8);
  assert.equal(E("크리티컬 확률 +8%").crit, 0);
  // 방무는 곱 형태 keep = 1 − 방무/100
  assert.ok(Math.abs(E("몬스터 방어율 무시 +40%").keep - 0.6) < 1e-15);
  // 퍼센트가 없는 데미지 문구·잘못된 입력·API 의 "옵션 : +수치" 표기
  assert.equal(E("데미지 +12").dmg, 0);
  assert.deepEqual(E(null), zero);
  assert.deepEqual(E(undefined), zero);
  assert.equal(E("INT : +9%").mainPct, 9);
  assert.equal(E("최대 HP +9%").mainPct, 0);
  assert.equal(E("스킬 재사용 대기시간 -2초").boss, 0);
  // 원본 상수가 오염되지 않는다
  E("INT +9%").mainPct = 99;
  assert.equal(E("INT +9%").mainPct, 9);
  assert.equal(E("없음").mainPct, 0);
});

test("방무: combineIed 는 하이퍼스탯과 같은 곱연산이고 현재 줄은 빼고 새 줄을 곱한다", () => {
  close(combineIed(50, 40), 70);
  // 92.25% 에서 +30% 줄을 빼고 +40% 줄을 넣으면 남는 비율 7.75% × 0.6/0.7
  const without = 100 * (1 - (1 - 0.9225) / 0.7);
  close(combineIed(without, 40), 100 * (1 - 0.0775 * 0.6 / 0.7), 1e-9);
});

// ---- 합성 표 픽스처: 모자(부위 6), 레벨 200, 윗잠·에디 레전드리/유니크 ----

const HP = "최대 HP +9%"; // 효과 0
const BOSS40 = "보스 몬스터 데미지 +40%";
const BOSS_BASE = 100 + 120.5 + 251; // STAT 의 100 + 데미지 + 보공
const gBoss = (n) => (40 * n / BOSS_BASE) * 100; // 보스 줄 n개 늘어난 증가율 (%)
const synth = (tables) => ({
  parts: { 모자: 6, 상의: 6, 하의: 6, 신발: 6, 망토: 6, 벨트: 6, 장갑: 6, 어깨장식: 6, 귀고리: 6, 눈장식: 6, 얼굴장식: 6, 펜던트: 6 },
  index: Object.fromEntries(Object.keys(tables).map((k) => [k, k])), tables,
});
const same3 = (...opts) => [opts, opts, opts]; // 세 줄이 같은 표
const SYN_BOSS = synth({
  "main|legendary|6|200": same3([BOSS40, 0.25], [HP, 0.75]),
  "main|unique|6|200": same3([BOSS40, 0.5], [HP, 0.5]),
  "additional|legendary|6|200": same3([BOSS40, 0.25], [HP, 0.75]),
});
const SYN = { ...RULES, potential: SYN_BOSS, potentialMeta: POT_META, hyperStat: HYPER };
const potItem = (over = {}) => ({
  item_equipment_slot: "모자", item_equipment_part: "모자", item_name: "잠재모자", item_level: 200, starforce: "0", starforce_scroll_flag: "미사용",
  potential_option_grade: "레전드리", potential_option_1: HP, potential_option_2: HP, potential_option_3: HP, ...over,
});
const potOf = (c, rules = SYN, opts = OPTS) => analyzeUpgrades(c, rules, opts, null);

test("잠재 재설정: 확실히 좋아지는 표는 손계산과 일치 (P, E, 기대 메소, 평균, 1억당)", () => {
  const a = potOf(character({ item: [potItem()] }));
  assert.equal(a.potentialReason, null);
  assert.equal(a.potential.length, 1);
  const r = a.potential[0];
  const cost = resetCost(POT_META, "main", 200, "legendary");
  assert.equal(cost, 45000000);
  const P = 1 - 0.75 ** 3, E = gBoss(0.75); // 보스 줄 수의 기대값 3 × 0.25
  assert.deepEqual([r.kind, r.potKind, r.slot, r.name, r.level, r.grade, r.gradeName, r.rank], ["potential", "main", "모자", "잠재모자", 200, "legendary", "레전드리", 1]);
  close(r.chance, P, 1e-4);
  close(r.gainPct, E, 1e-4);
  assert.equal(r.meso, cost);
  close(r.expectedMeso, cost / r.chance, 1e-3);
  close(r.avgGain, r.gainPct / r.chance, 1e-9);
  close(r.efficiency, (E / cost) * 1e8, 1e-3);
  assert.equal(r.tierRate, 0);
  assert.equal(a.excluded.filter((x) => x.kind === "potential").length, 0);
  // 줄별 확률이 정확히 1/4 이므로 합은 거의 1
  close(r.chance, P, 1e-12);
  close(r.gainPct, E, 1e-12);
});

test("잠재 재설정: 현재 줄과 같은 효과만 나오는 표는 P=0, 효율 0, 기대 메소는 없음", () => {
  const only = synth({ "main|legendary|6|200": [[["INT +9%", 1]], [["INT +9%", 1]], [["INT +9%", 1]]] });
  // 현재 줄이 INT +9% 세 줄이면 바꿔도 똑같다 (부동소수점 오차로 좋아진다고 세지 않는다)
  const c = character({ item: [potItem({ potential_option_1: "INT +9%", potential_option_2: "INT +9%", potential_option_3: "INT +9%" })] });
  const r = potOf(c, { ...SYN, potential: only }).potential[0];
  assert.equal(r.chance, 0);
  assert.equal(r.gainPct, 0);
  assert.equal(r.efficiency, 0);
  assert.equal(r.expectedMeso, null);
  assert.equal(r.avgGain, null);
  assert.equal(r.rank, 1);
  // 줄 순서만 다른 같은 합도 좋아지지 않는다 (효과는 합으로 본다)
  const swapped = synth({ "main|legendary|6|200": [[["INT +9%", 1]], [[HP, 1]], [["INT +9%", 1]]] });
  const c2 = character({ item: [potItem({ potential_option_1: HP, potential_option_2: "INT +9%", potential_option_3: "INT +9%" })] });
  assert.equal(potOf(c2, { ...SYN, potential: swapped }).potential[0].chance, 0);
});

test("잠재 재설정: 좋아질 때만 채택 — 나빠지는 결과는 E 에 음수로 들어가지 않는다", () => {
  // 현재: 보스 +40% 한 줄. 새 결과가 k줄 보스면 증가율은 (k−1) 줄분 (k=0 은 나빠짐)
  const c = character({ item: [potItem({ potential_option_1: BOSS40 })] });
  const r = potOf(c).potential[0];
  const pk = (k) => [0.75 ** 3, 3 * 0.25 * 0.75 ** 2, 3 * 0.25 ** 2 * 0.75, 0.25 ** 3][k];
  close(r.chance, pk(2) + pk(3), 1e-4);
  close(r.gainPct, pk(2) * gBoss(1) + pk(3) * gBoss(2), 1e-4);
  // 현재 줄이 최고(보스 세 줄)면 다 같거나 나빠지므로 P=0
  const best = potOf(character({ item: [potItem({ potential_option_1: BOSS40, potential_option_2: BOSS40, potential_option_3: BOSS40 })] })).potential[0];
  assert.equal(best.chance, 0);
  assert.equal(best.gainPct, 0);
  // 지금 현재 줄 효과는 되돌려지고(빼기) 새 결과로 바뀐다: 보스 두 줄 → 한 줄도 나빠짐일 뿐
  const two = potOf(character({ item: [potItem({ potential_option_1: BOSS40, potential_option_2: BOSS40 })] })).potential[0];
  close(two.chance, 0.25 ** 3, 1e-4);
  close(two.gainPct, 0.25 ** 3 * gBoss(1), 1e-4);
});

test("tierUpRate: 1 / tierAttempts (천장 반영), 천장이 없으면 rate, 잘못된 값은 0", () => {
  const T = POT_META.tier;
  close(tierUpRate(T.main.rare), 0.150000001275 / (1 - (1 - 0.150000001275) ** 10), 1e-12);
  close(tierUpRate(T.main.rare), 1 / tierAttempts(0.150000001275, 10), 1e-15);
  assert.ok(Math.abs(tierUpRate(T.main.rare) - 0.187) < 5e-4, "윗잠 레어 약 0.187");
  close(tierUpRate(T.main.unique), 0.014 / (1 - 0.986 ** 107), 1e-12);
  assert.ok(tierUpRate(T.main.unique) > 0.014, "천장이 있으면 rate 보다 높다");
  assert.equal(tierUpRate({ rate: 0.2 }), 0.2, "ceiling 이 없으면 rate");
  assert.equal(tierUpRate({ rate: 0.2, ceiling: 0 }), 0.2);
  assert.equal(tierUpRate({ rate: 1, ceiling: 5 }), 1);
  assert.deepEqual([{ rate: 0, ceiling: 5 }, { rate: -1 }, { rate: NaN }, {}, null, undefined].map(tierUpRate), [0, 0, 0, 0, 0, 0]);
});

test("tableOutcome: 한 번 순회하며 chance·gain(양수만)·mean(부호 있음)을 함께 돌려준다", () => {
  // 각 줄이 A/B 반반이면 A 줄 수 k ~ Bin(3, 1/2), 결과 g = k − 2
  const L = same3(["A", 0.5], ["B", 0.5]);
  const vec = (name) => ({ n: name === "A" ? 1 : 0 });
  let calls = 0;
  const ev = (x, y, z) => { calls++; return x.n + y.n + z.n - 2; };
  const out = tableOutcome(L, undefined, vec, ev);
  assert.equal(calls, 8, "조합 2^3 을 한 번만 평가");
  close(out.chance, 0.125, 1e-15); // k = 3
  close(out.gain, 0.125 * 1, 1e-15); // E[max(0, g)]
  close(out.mean, -0.5, 1e-15); // E[g] = 1.5 − 2
  // 확률 합이 1 이므로 mean 은 gain 에서 나빠지는 몫(k=0,1)을 뺀 값: 0.125 − (0.125×2 + 0.375×1) = −0.5
  const allGood = tableOutcome(L, undefined, vec, (x, y, z) => x.n + y.n + z.n + 1);
  close(allGood.chance, 1, 1e-15);
  close(allGood.gain, allGood.mean, 1e-15);
  const none = tableOutcome(L, undefined, vec, () => -1);
  assert.deepEqual([none.chance, none.gain], [0, 0]);
  close(none.mean, -1, 1e-15);
  // 부동소수점 오차 수준(1e-9 이하)은 좋아지지 않음으로 세지만 mean 에는 들어간다
  const eps = tableOutcome(L, undefined, vec, () => 1e-10);
  assert.deepEqual([eps.chance, eps.gain], [0, 0]);
  close(eps.mean, 1e-10, 1e-20);
});

test("rerollOutcome: 현재 등급은 좋아질 때만, 다음 등급은 항상 채택 — 손계산", () => {
  const vec = (name) => ({ n: name === "A" ? 1 : 0 });
  const ev = (x, y, z) => x.n + y.n + z.n - 2; // g = k − 2
  const NOW = same3(["A", 0.5], ["B", 0.5]); // k ~ Bin(3, .5): chance .125, gain .125
  const NEXT = same3(["A", 0.25], ["B", 0.75]); // k ~ Bin(3, .25): 평균 g = .75 − 2 = −1.25, Pr[g>0] = 1/64
  const run = (r, nextLines = NEXT) => rerollOutcome({ cost: 100, currentLines: NOW, nextLines, tierRate: r, exclusive: undefined, vecOf: vec, evaluate: ev });
  // r = 0.5: gain = 0.5 × 0.125 + 0.5 × (−1.25), chance = 0.5 × 0.125 + 0.5 / 64
  const out = run(0.5);
  close(out.gainPct, 0.5 * 0.125 + 0.5 * -1.25, 1e-15);
  close(out.gainPct, -0.5625, 1e-15);
  close(out.chance, 0.5 * 0.125 + 0.5 / 64, 1e-15);
  // 평균 손해 행은 평균 증가율을 표시하지 않는다
  assert.equal(out.avgGain, null);
  assert.equal(out.loss, true);
  assert.equal(out.expectedMeso, null, "평균 손해이면 기대 메소는 없음");
  assert.equal(out.meso, 100);
  assert.equal(out.tierRate, 0.5);
  // 다음 등급 표가 현재보다 나쁜 결과만 내도 gain 에 음수 기여가 들어간다 (r 이 커질수록 gain 이 줄어든다)
  const worse = same3(["B", 1]); // g = −2 항상
  close(run(0.1, worse).gainPct, 0.9 * 0.125 + 0.1 * -2, 1e-15);
  assert.ok(run(0.1, worse).gainPct < run(0, worse).gainPct);
  close(run(0.1, worse).chance, 0.9 * 0.125, 1e-15);
  assert.equal(run(0.1, worse).avgGain, null); // gain < 0 → 평균 손해라 표시하지 않음
  // 손해가 아니면 좋아졌을 때의 평균 = 좋아진 몫 / chance (다음 등급 결과가 모두 나쁘면 현재 등급 몫뿐)
  close(run(0.05, worse).avgGain, 1, 1e-15);
  assert.equal(run(0.1, worse).loss, true);
  // r = 0 이면 다음 등급 표를 보지 않고 현재 등급만 (예전과 같은 값)
  const base = run(0);
  close(base.gainPct, 0.125, 1e-15);
  close(base.chance, 0.125, 1e-15);
  close(base.avgGain, 1, 1e-15);
  assert.equal(base.loss, false);
  close(base.expectedMeso, 800, 1e-9);
  // 작은 r 에서는 gain 이 양수면 avgGain = gain / chance
  const small = run(0.05);
  close(small.gainPct, 0.95 * 0.125 + 0.05 * -1.25, 1e-15);
  assert.ok(small.gainPct > 0);
  assert.equal(small.loss, false);
  close(small.expectedMeso, 100 / small.chance, 1e-9);
  close(small.avgGain, (0.95 * 0.125 + 0.05 / 64) / small.chance, 1e-15);
  // chance 가 0 이면 기대 메소·평균은 null
  const never = rerollOutcome({ cost: 100, currentLines: same3(["B", 1]), nextLines: same3(["B", 1]), tierRate: 0.3, exclusive: undefined, vecOf: vec, evaluate: ev });
  assert.deepEqual([never.chance, never.expectedMeso, never.avgGain, never.loss], [0, null, null, true]);
  close(never.gainPct, 0.3 * -2, 1e-15);
  // 레전드리(다음 등급 없음)는 r 을 줘도 섞지 않는다
  const legend = run(0.5, null);
  close(legend.gainPct, 0.125, 1e-15);
  close(legend.chance, 0.125, 1e-15);
  close(legend.avgGain, 1, 1e-15);
  assert.equal(legend.loss, false);
  assert.equal(legend.tierRate, 0);
});

test("잠재 재설정: 레전드리 미만은 천장을 반영한 등급 상승 확률 r = 1/tierAttempts 를 섞는다", () => {
  const c = character({ item: [potItem({ potential_option_grade: "유니크" })] });
  const r = potOf(c).potential[0];
  const tier = POT_META.tier.main.unique;
  assert.deepEqual(tier, { rate: 0.014, ceiling: 107 });
  const rr = 1 / tierAttempts(tier.rate, tier.ceiling);
  assert.equal(r.tierRate, rr);
  assert.ok(r.tierRate > tier.rate, "천장 때문에 rate 0.014 보다 높다");
  close(r.tierRate, 0.014 / (1 - 0.986 ** 107), 1e-12);
  const cost = resetCost(POT_META, "main", 200, "unique");
  assert.equal(r.meso, cost, "1회 비용은 현재 등급(유니크) 기준");
  assert.equal(r.gradeName, "유니크");
  // 현재 줄은 효과 0(HP)이라 다음 등급 결과도 모두 0 이상 → 손계산: (1−r)·유니크 + r·레전드리
  const pu = 1 - 0.5 ** 3, pl = 1 - 0.75 ** 3;
  close(r.chance, (1 - rr) * pu + rr * pl, 1e-4);
  close(r.gainPct, (1 - rr) * gBoss(1.5) + rr * gBoss(0.75), 1e-4);
  close(r.avgGain, r.gainPct / r.chance, 1e-9);
  // 천장이 없는 메타면 rate 그대로 (예전 동작)
  const noCeil = { ...POT_META, tier: { ...POT_META.tier, main: { ...POT_META.tier.main, unique: { rate: 0.014 } } } };
  const r2 = potOf(c, { ...SYN, potentialMeta: noCeil }).potential[0];
  assert.equal(r2.tierRate, 0.014);
  close(r2.gainPct, 0.986 * gBoss(1.5) + 0.014 * gBoss(0.75), 1e-4);
  // 레전드리는 섞지 않는다
  assert.equal(potOf(character({ item: [potItem()] })).potential[0].tierRate, 0);
  // 에디는 에디의 상승 확률·비용
  const add = potOf(character({ item: [potItem({
    potential_option_grade: null, additional_potential_option_grade: "레전드리",
    additional_potential_option_1: HP, additional_potential_option_2: HP, additional_potential_option_3: HP,
  })] })).potential[0];
  assert.equal(add.potKind, "additional");
  assert.equal(add.meso, 88000000);
  // rerollOutcome 직접: 다음 등급 표가 없으면(레전드리) 섞지 않고, r 이 0 이어도 같다
  const ev = (x, y, z) => (x.boss + y.boss + z.boss > 0 ? 5 : -5);
  const vec = (name) => optionEffect(name, MAGE, 287);
  const L = same3([BOSS40, 0.5], [HP, 0.5]);
  const out = rerollOutcome({ cost: 100, currentLines: L, nextLines: null, tierRate: 0.5, exclusive: POT_META.exclusive, vecOf: vec, evaluate: ev });
  close(out.chance, 0.875);
  close(out.gainPct, 0.875 * 5);
  assert.equal(out.tierRate, 0);
});

test("rerollOutcome: 부동소수점 잡음 수준의 음수 gain 은 0으로 보고 손해로 표시하지 않음", () => {
  const one = (name) => [[[name, 1]], [[name, 1]], [[name, 1]]];
  const evaluate = (a) => (a === "Z" ? -1e-13 : 0);
  const out = rerollOutcome({ cost: 100, currentLines: one("A"), nextLines: one("Z"), tierRate: 0.5, exclusive: undefined, vecOf: (n) => n, evaluate });
  assert.equal(out.gainPct, 0);
  assert.equal(out.loss, false);
  assert.equal(out.chance, 0);
});

test("잠재 재설정: 등급이 오르면 3줄이 나빠도 채택 — 다음 등급 표가 나쁘면 gain 이 줄거나 음수가 되고 순위 아래로 간다", () => {
  // 현재: 보스 +40% 두 줄(g = gBoss(k − 2)). 유니크 표 [보스 .5, HP .5], 레전드리 표 [보스 .25, HP .75]
  const cur = { potential_option_grade: "유니크", potential_option_1: BOSS40, potential_option_2: BOSS40 };
  const pk = (p, k) => [1, 3, 3, 1][k] * p ** k * (1 - p) ** (3 - k);
  const nowGain = pk(0.5, 3) * gBoss(1), nowChance = pk(0.5, 3);
  // 레전드리 평균: E[k] − 2 = 0.75 − 2 → 보스 줄 −1.25 개분 (나빠지는 결과도 부호 그대로)
  const nextMean = gBoss(0.75 - 2), nextChance = pk(0.25, 3);
  const withTier = (rate, ceiling) => ({ ...POT_META, tier: { ...POT_META.tier, main: { ...POT_META.tier.main, unique: { rate, ceiling } } } });
  const at = (rate, ceiling) => potOf(character({ item: [potItem(cur)] }), { ...SYN, potentialMeta: withTier(rate, ceiling) }).potential[0];
  const r = at(0.014, 107);
  const rr = 1 / tierAttempts(0.014, 107);
  close(r.gainPct, (1 - rr) * nowGain + rr * nextMean, 1e-4);
  close(r.chance, (1 - rr) * nowChance + rr * nextChance, 1e-4);
  assert.ok(r.gainPct < (1 - rr) * nowGain, "다음 등급의 나쁜 결과가 음수로 기여");
  // 예전 규칙(좋아질 때만, 천장 무시)보다 gain 이 작다
  assert.ok(r.gainPct < (1 - 0.014) * nowGain + 0.014 * pk(0.25, 3) * gBoss(1));
  // r 이 크면 gain 이 음수: 효율이 음수이고 기대 메소·avgGain 은 null, 순위는 맨 아래
  const neg = at(0.9, 0);
  close(neg.tierRate, 0.9, 1e-15);
  close(neg.gainPct, 0.1 * nowGain + 0.9 * nextMean, 1e-4);
  assert.ok(neg.gainPct < 0);
  close(neg.chance, 0.1 * nowChance + 0.9 * nextChance, 1e-4);
  assert.ok(neg.chance > 0);
  assert.equal(neg.loss, true);
  assert.equal(neg.expectedMeso, null, "평균 손해이면 기대 메소는 없음");
  assert.equal(neg.avgGain, null, "평균 손해이면 평균 증가율은 없음");
  assert.ok(neg.efficiency < 0);
  // 평균 손해가 아닌 행(작은 r)은 기대 메소를 유지하고 loss 가 아니다
  assert.equal(r.loss, false);
  close(r.expectedMeso, r.meso / r.chance, 1e-3);
  const items = [potItem({ item_name: "음수", ...cur }), potItem({ item_name: "양수", potential_option_grade: "레전드리" }), potItem({ item_name: "영", potential_option_1: BOSS40, potential_option_2: BOSS40, potential_option_3: BOSS40 })];
  const ranked = potOf(character({ item: items }), { ...SYN, potentialMeta: withTier(0.9, 0) }).potential;
  assert.deepEqual(ranked.map((x) => x.name), ["양수", "영", "음수"]);
  assert.ok(ranked[2].efficiency < 0 && ranked[1].efficiency === 0);
});

test("잠재 재설정: 레어·에픽 행은 실제 메타의 유효 등급 상승 확률(천장 반영)을 쓴다", () => {
  // 확률표는 합성(레어·에픽 다음 등급까지), 등급 상승 확률·천장·비용은 실제 potential_meta.json
  const tables = synth({
    ...SYN_BOSS.tables,
    "main|rare|6|200": same3([BOSS40, 0.5], [HP, 0.5]),
    "main|epic|6|200": same3([BOSS40, 0.5], [HP, 0.5]),
  });
  const rules = { ...SYN, potential: tables };
  const row = (grade) => potOf(character({ item: [potItem({ potential_option_grade: grade })] }), rules).potential[0];
  const [rare, epic] = [row("레어"), row("에픽")];
  close(rare.tierRate, 1 / tierAttempts(0.150000001275, 10), 1e-12);
  assert.ok(Math.abs(rare.tierRate - 0.187) < 5e-4, "윗잠 레어 약 0.187");
  close(epic.tierRate, 1 / tierAttempts(0.035, 42), 1e-12);
  assert.ok(rare.tierRate > 0.15 && epic.tierRate > 0.035, "천장 때문에 rate 보다 높다");
  // 손계산 (현재 줄은 효과 0이라 모든 결과가 0 이상): gain = (1−r)·E_현재 + r·E_다음, 에픽의 다음 등급은 유니크 표
  close(rare.gainPct, (1 - rare.tierRate) * gBoss(1.5) + rare.tierRate * gBoss(1.5), 1e-4);
  close(epic.gainPct, (1 - epic.tierRate) * gBoss(1.5) + epic.tierRate * gBoss(1.5), 1e-4);
  assert.equal(rare.meso, resetCost(POT_META, "main", 200, "rare"));
  assert.equal(epic.meso, resetCost(POT_META, "main", 200, "epic"));
});

test("잠재 재설정: 레벨당 줄은 고정으로 더하고 % 를 적용하며, 하이퍼·심볼 고정치는 % 에서 빠진다", () => {
  const level = synth({ "main|legendary|6|200": [[["캐릭터 기준 9레벨 당 INT +2", 1]], [[HP, 1]], [[HP, 1]]] });
  const other = { item_equipment_slot: "신발", item_name: "다른템", item_level: 200, potential_option_1: "INT +12%" };
  const M = 41474, S = 9876;
  const gMain = (main) => ((4 * main + S) / (4 * M + S) - 1) * 100;
  // 주스탯 % 합 p = 12: 고정 +62 는 62 × 1.12
  const a = potOf(character({ item: [potItem(), other] }), { ...SYN, potential: level }).potential;
  assert.equal(a.length, 1);
  close(a[0].gainPct, gMain(M + 62 * 1.12), 1e-9);
  assert.equal(a[0].chance, 1);
  // 심볼 symbol_stat 1000 + 하이퍼 INT 2레벨(60): 이 둘은 % 미적용이라 INT +10% 는 (M − 1060) 에만 붙는다
  const pct = synth({ "main|legendary|6|200": [[["INT +10%", 1]], [[HP, 1]], [[HP, 1]]] });
  const hyper = { preset_no: 2, presets: [[], [{ stat_type: "INT", stat_level: 2, stat_increase: "" }], []] };
  const withB = potOf(character({
    item: [potItem()], symbol: [{ ...sym("아케인심볼 : 모라스", 5, 0, 30), symbol_stat: 1000 }], hyper_stat: hyper,
  }), { ...SYN, potential: pct });
  close(withB.potential[0].gainPct, gMain(M + 0.1 * (M - 1060)), 1e-9);
  const noB = potOf(character({ item: [potItem()] }), { ...SYN, potential: pct });
  close(noB.potential[0].gainPct, gMain(M + 0.1 * M), 1e-9);
  assert.ok(noB.potential[0].gainPct > withB.potential[0].gainPct);
  // 하이퍼스탯 정보가 없으면(키 없음·프리셋 번호 없음) 그 몫은 0
  assert.equal(potOf(character({ item: [potItem()], hyper_stat: { preset_no: 9, presets: [] } }), { ...SYN, potential: pct }).potential[0].gainPct,
    noB.potential[0].gainPct);
  assert.equal(potOf(character({ item: [potItem()] }), { ...SYN, hyperStat: undefined, potential: pct }).potential[0].gainPct, noB.potential[0].gainPct);
  // 공마: 하이퍼 공격력/마력 3레벨(+9)은 % 미적용. 직업 공마(마력)만 반영하고 공격력 줄은 효과 0
  const atk = synth({ "main|legendary|6|200": [[["마력 +10%", 1]], [[HP, 1]], [[HP, 1]]] });
  const hyperAtk = { preset_no: 1, presets: [[{ stat_type: "공격력/마력", stat_level: 3, stat_increase: "" }]] };
  const ra = potOf(character({ item: [potItem()], hyper_stat: hyperAtk }), { ...SYN, potential: atk }).potential[0];
  close(ra.gainPct, ((3456 + 0.1 * (3456 - 9)) / 3456 - 1) * 100, 1e-9);
  const wrongAtk = synth({ "main|legendary|6|200": [[["공격력 +50%", 1]], [[HP, 1]], [[HP, 1]]] });
  assert.equal(potOf(character({ item: [potItem()] }), { ...SYN, potential: wrongAtk }).potential[0].chance, 0);
});

test("잠재 재설정: 방무는 곱연산이고 보스 방어율 옵션에 따라 달라진다", () => {
  const ied = synth({ "main|legendary|6|200": [[["몬스터 방어율 무시 +40%", 1]], [[HP, 1]], [[HP, 1]]] });
  const c = character({ item: [potItem({ potential_option_1: "몬스터 방어율 무시 +30%" })] });
  const term = (d, keep) => 1 - (d / 100) * 0.0775 * keep; // 방어율 항: 상태창 방무 92.25% 의 남은 7.75% 에 줄 비율을 곱한다
  for (const d of [300, 100, 0]) {
    const r = potOf(c, { ...SYN, potential: ied }, { defense: d }).potential[0];
    close(r.gainPct, (term(d, 0.6 / 0.7) / term(d, 1) - 1) * 100, 1e-9);
    assert.equal(r.chance, d > 0 ? 1 : 0, `방어율 ${d}`); // 방어율 0 이면 방무가 의미 없어 좋아지지 않는다
  }
  // 기본 방어율은 300, 옵션을 안 주거나 NaN 이어도 300
  const base = potOf(c, { ...SYN, potential: ied }).potential[0].gainPct;
  close(base, potOf(c, { ...SYN, potential: ied }, { defense: 300 }).potential[0].gainPct, 1e-12);
  close(base, potOf(c, { ...SYN, potential: ied }, { defense: "abc" }).potential[0].gainPct, 1e-12);
  // 현재 줄의 방무 30% 줄이 빠지고 40% 줄이 들어간다: 새 줄이 10% 라면 오히려 나빠진다
  const weaker = synth({ "main|legendary|6|200": [[["몬스터 방어율 무시 +20%", 1]], [[HP, 1]], [[HP, 1]]] });
  assert.equal(potOf(c, { ...SYN, potential: weaker }).potential[0].chance, 0);
});

test("잠재 재설정: 스타포스·심볼 증가율은 방어율 옵션과 무관하다", () => {
  const c = character({ item: [...SF_ITEMS, potItem()], symbol: [sym("아케인심볼 : 모라스", 5, 0, 30)] });
  const a = potOf(c, SYN, { defense: 300 }), b = potOf(c, SYN, { defense: 0 });
  assert.deepEqual(a.starforce.map((r) => r.gainPct), b.starforce.map((r) => r.gainPct));
  assert.deepEqual(a.symbol.map((r) => r.gainPct), b.symbol.map((r) => r.gainPct));
});

test("잠재 재설정: 방어율을 못 뚫으면(지표 0) 잠재 표만 이유를 보여 주고 스타포스는 계산된다", () => {
  const c = character({ stat: { ...STAT, "방어율 무시": "0" }, item: [...SF_ITEMS, potItem()] });
  const a = potOf(c);
  assert.equal(a.reason, undefined);
  assert.ok(a.starforce.length > 0);
  assert.deepEqual(a.potential, []);
  assert.match(a.potentialReason, /방어율 300%.*뚫지 못해/);
  // 방어율을 낮추면 계산된다
  const low = potOf(c, SYN, { defense: 50 });
  assert.equal(low.potentialReason, null);
  assert.equal(low.potential.length, 1);
  // 수치표가 없으면 이유만
  assert.match(potOf(c, RULES).potentialReason, /수치표가 없음/);
  assert.match(potOf(c, { ...SYN, potentialMeta: undefined }).potentialReason, /수치표가 없음/);
});

test("잠재 재설정: A 근사 실패(고정치가 최종값 이상)는 미확인 목록으로", () => {
  const model = potentialModel(character({ symbol: [{ symbol_stat: 99999 }] }), MAGE, { main: 41474, sub: 9876, atk: 3456 }, { main: 0, sub: 0, atk: 0 }, SYN);
  assert.match(model.reason, /INT 상태창 값 41474.*99999.*근사할 수 없음/);
  const ok = potentialModel(character(), MAGE, { main: 41474, sub: 9876, atk: 3456 }, { main: 27, sub: 12, atk: 9 }, SYN);
  close(ok.A.main, 41474 / 1.27, 1e-9);
  assert.deepEqual(ok.B, { main: 0, sub: 0, atk: 0 });
  // 부스탯·공마가 하이퍼 고정치보다 작아도 실패
  const hyperAtk = { preset_no: 1, presets: [[{ stat_type: "공격력/마력", stat_level: 15, stat_increase: "" }]] };
  assert.match(potentialModel(character({ hyper_stat: hyperAtk }), MAGE, { main: 41474, sub: 9876, atk: 40 }, { main: 0, sub: 0, atk: 0 }, SYN).reason, /마력 상태창 값 40/);

  const c = character({
    item: [potItem(), potItem({ potential_option_grade: null, additional_potential_option_grade: "레어", item_name: "에디모자" }), potItem({ potential_option_grade: null })],
    symbol: [{ ...sym("아케인심볼 : 모라스", 5, 0, 30), symbol_stat: 99999 }],
  });
  const a = potOf(c);
  assert.deepEqual(a.potential, []);
  const rows = a.excluded.filter((x) => x.kind === "potential");
  assert.deepEqual(rows.map((x) => [x.potKind, x.name, x.status]), [["main", "잠재모자", "unknown"], ["additional", "에디모자", "unknown"]]);
  assert.ok(rows.every((x) => /근사할 수 없음/.test(x.reason)));
});

test("잠재 재설정: 제외·미확인 (등급 없음은 조용히, 부위·표·비용·알 수 없는 등급은 이유와 함께)", () => {
  const items = [
    potItem({ item_name: "정상" }),
    potItem({ item_name: "등급없음", potential_option_grade: null }),
    potItem({ item_name: "빈문자열", potential_option_grade: "" }),
    { item_equipment_slot: "뱃지", item_name: "부위없음", item_level: 100, potential_option_grade: "레전드리", potential_option_1: HP },
    potItem({ item_name: "표없음", item_level: 170 }),
    potItem({ item_name: "레벨없음", item_level: undefined }),
    potItem({ item_name: "이상한등급", potential_option_grade: "신화" }),
    potItem({ item_name: "레어", potential_option_grade: "레어" }),
  ];
  const a = potOf(character({ item: items }));
  assert.deepEqual(a.potential.map((r) => r.name), ["정상"]);
  const pe = Object.fromEntries(a.excluded.filter((x) => x.kind === "potential").map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(pe).sort(), ["레벨없음", "레어", "부위없음", "이상한등급", "표없음"]);
  assert.ok(Object.values(pe).every((x) => x.status === "unknown" && x.potKind === "main"));
  assert.match(pe["부위없음"].reason, /부위는 잠재능력 확률표가 없음/);
  assert.match(pe["표없음"].reason, /윗잠 레전드리 확률표가 없음 \(착용 레벨 170\)/);
  assert.match(pe["레벨없음"].reason, /착용 레벨/);
  assert.match(pe["이상한등급"].reason, /알 수 없는 잠재능력 등급 \(신화\)/);
  assert.match(pe["레어"].reason, /확률표가 없음/);
  // 비용표 없음 / 등급 상승 확률 없음 / 다음 등급 표 없음
  const noCost = { ...POT_META, cost: { main: {} } };
  assert.match(potOf(character({ item: [potItem()] }), { ...SYN, potentialMeta: noCost }).excluded.find((x) => x.kind === "potential").reason, /재설정 비용표가 없음/);
  const uniq = [potItem({ potential_option_grade: "유니크" })];
  const noTier = { ...POT_META, tier: { main: {}, additional: {} } };
  assert.match(potOf(character({ item: uniq }), { ...SYN, potentialMeta: noTier }).excluded.find((x) => x.kind === "potential").reason, /등급 상승 확률이 없음/);
  const noNext = synth({ "main|unique|6|200": SYN_BOSS.tables["main|unique|6|200"] });
  assert.match(potOf(character({ item: uniq }), { ...SYN, potential: noNext }).excluded.find((x) => x.kind === "potential").reason, /다음 등급\(레전드리\) 확률표가 없음/);
  // item 에 null 이 섞여도 죽지 않는다
  assert.doesNotThrow(() => potOf(character({ item: [null, undefined, potItem()] })));
});

test("잠재 재설정: 윗잠·에디를 따로 계산하고 1억당 증가율 큰 순으로 순위를 매긴다", () => {
  const both = potItem({
    item_name: "둘다", additional_potential_option_grade: "레전드리",
    additional_potential_option_1: HP, additional_potential_option_2: HP, additional_potential_option_3: HP,
  });
  const half = potItem({ item_name: "보스한줄", potential_option_1: BOSS40 });
  const top = potItem({ item_name: "보스세줄", potential_option_1: BOSS40, potential_option_2: BOSS40, potential_option_3: BOSS40 });
  const a = potOf(character({ item: [top, both, half] }));
  assert.equal(a.potential.length, 4);
  assert.deepEqual(a.potential.map((r) => r.rank), [1, 2, 3, 4]);
  const effs = a.potential.map((r) => r.efficiency);
  assert.deepEqual([...effs].sort((x, y) => y - x), effs);
  // 윗잠(45M) 이 에디(88M)보다 싸므로 같은 표에서 윗잠 "둘다" 가 1위, 에디가 2위
  assert.deepEqual(a.potential.slice(0, 2).map((r) => [r.name, r.potKind]), [["둘다", "main"], ["둘다", "additional"]]);
  assert.ok(Math.abs(a.potential[0].efficiency / a.potential[1].efficiency - 88 / 45) < 1e-9);
  assert.equal(a.potential[3].name, "보스세줄");
  assert.equal(a.potential[3].efficiency, 0);
  // 효율을 구할 수 없는 행(비용 0)은 맨 끝
  const free = { ...POT_META, cost: { main: { "200-249": { legendary: 0 } }, additional: POT_META.cost.additional } };
  const f = potOf(character({ item: [top, half] }), { ...SYN, potentialMeta: free }).potential;
  assert.deepEqual(f.map((r) => r.efficiency), [null, null]);
});

test("잠재 재설정: 실제 확률표·메타·하이퍼 표로도 계산되고 값이 유한하다", () => {
  const real = { ...RULES, potential: POT_TABLES, potentialMeta: POT_META, hyperStat: HYPER };
  const items = [
    potItem({ item_equipment_slot: "신발", item_equipment_part: "신발", item_name: "신발", potential_option_1: "INT +9%", potential_option_2: "INT +9%", potential_option_3: "STR +9%", potential_option_grade: "유니크" }),
    potItem({ item_equipment_slot: "무기", item_equipment_part: "무기", item_name: "무기", potential_option_1: "INT +12%" }),
  ];
  const a = analyzeUpgrades(character({ item: items }), real, OPTS, null);
  assert.equal(a.potentialReason, null);
  assert.equal(a.potential.length, 2);
  for (const r of a.potential) {
    assert.ok(r.chance > 0 && r.chance < 1, `${r.name} P=${r.chance}`);
    assert.ok(Number.isFinite(r.efficiency), r.name);
    if (r.loss) assert.equal(r.expectedMeso, null, r.name);
    else assert.ok(r.expectedMeso > r.meso, "기대 메소는 1회 비용보다 크다");
  }
  // 무기는 좋아질 일만 있어 양수, 신발(이미 좋은 줄 + 유니크)은 등급이 올라도 평균이 나빠 음수 → 순위 아래, 평균 증가율 null
  const [weapon, shoe] = a.potential;
  assert.equal(weapon.name, "무기");
  assert.ok(weapon.efficiency > 0 && weapon.avgGain > 0);
  assert.equal(shoe.name, "신발");
  assert.ok(shoe.gainPct < 0 && shoe.efficiency < 0);
  assert.equal(shoe.loss, true);
  assert.equal(shoe.expectedMeso, null);
  assert.equal(shoe.avgGain, null, "평균 손해이면 평균 증가율은 없음");
  assert.equal(weapon.loss, false);
  assert.deepEqual(a.potential.map((r) => r.rank), [1, 2]);
});

// ---- 화면 ----

const EV = { events: [], titles: [] };
const innerPot = (c, opts = null, rules = SYN) => upgradeInnerHtml(c, rules, opts, EV, ID);
const potSection = (html) => html.split("<h4>잠재능력 재설정</h4>")[1]?.split("</table>")[0] ?? "";
const heads = (h) => [...h.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
const cellsOf = (h) => [...h.match(/<tbody>.*?<\/tr>/s)[0].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((m) => m[1].replace(/<[^>]+>/g, ""));

test("카드: 잠재능력 표는 심볼 표 다음, 열 순서와 값 표기", () => {
  const c = character({ item: [potItem()], symbol: [sym("아케인심볼 : 모라스", 5, 0, 30)] });
  const html = innerPot(c);
  assert.ok(html.indexOf("심볼 다음 레벨") < html.indexOf("잠재능력 재설정"));
  assert.ok(html.indexOf("잠재능력 재설정") < html.indexOf("근사값입니다"));
  const sec = potSection(html);
  assert.deepEqual(heads(sec), ["순위", "부위·이름", "종류·등급", "1억당 증가율", "좋아질 확률", "기대 메소(좋아질 때까지)", "평균 증가율"]);
  const r = potOf(c).potential[0];
  const cells = cellsOf(sec);
  assert.equal(cells[0], "1");
  assert.equal(cells[1], "모자잠재모자 · Lv.200");
  assert.equal(cells[2], "윗잠 레전드리");
  assert.match(cells[3], /^\+\d+\.\d{3}%$/);
  assert.equal(cells[4], `${(r.chance * 100).toFixed(2)}%`);
  assert.equal(cells[5], fmtNum(r.expectedMeso));
  assert.equal(cells[6], `+${r.avgGain.toFixed(3)}%`);
  // 안내 문구
  for (const note of ["방어율은 잠재능력 방무 계산에만 쓰임", "좋아지는 결과만 채택", "천장 반영 평균 시도 수의 역수", "등급이 오르면 옵션과 관계없이 채택", "% 미적용 고정치"]) {
    assert.ok(html.includes(note), note);
  }
  assert.ok(!html.includes("천장은 무시"), "예전 안내문은 없다");
  assert.ok(!html.includes("3줄이 지금보다 나쁘면 채택하지 않는"), "예전 안내문은 없다");
  assert.doesNotMatch(html, /잠재능력과 HEXA는 계산하지 않습니다/);
  // P=0 행은 기대 메소·평균을 "-" 로
  const flat = innerPot(character({ item: [potItem({ potential_option_1: BOSS40, potential_option_2: BOSS40, potential_option_3: BOSS40 })] }));
  const fc = cellsOf(potSection(flat));
  assert.deepEqual(fc.slice(4), ["0.00%", "-", "-"]);
  assert.match(fc[3], /^\+0\.000%$/);
});

test("카드: 평균 손해 행은 기대 메소를 - 로 두고 ⚠ 재설정 시 평균 손해를 붙이며, 이름은 이스케이프한다", () => {
  const meta = { ...POT_META, tier: { ...POT_META.tier, main: { ...POT_META.tier.main, unique: { rate: 0.9 } } } };
  const rules = { ...SYN, potentialMeta: meta };
  const evil = "<b>x</b>";
  const items = [
    potItem({ item_name: evil, potential_option_grade: "유니크", potential_option_1: BOSS40, potential_option_2: BOSS40 }),
    potItem({ item_name: "정상", item_equipment_slot: "신발", item_equipment_part: "신발", potential_option_grade: "레전드리" }),
  ];
  const html = innerPot(character({ item: items }), null, rules);
  const rows = html.slice(html.indexOf("잠재능력 재설정")).split("<tr>").slice(1).map((r) => r.split("</tr>")[0]);
  const lossRow = rows.find((r) => r.includes("&lt;b&gt;x&lt;/b&gt;")), okRow = rows.find((r) => r.includes("정상"));
  assert.match(lossRow, /<span class="sub" title="[^"]+">⚠ 재설정 시 평균 손해<\/span>/);
  assert.doesNotMatch(okRow, /평균 손해/);
  const cells = [...lossRow.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  assert.equal(cells[5], "-", "기대 메소");
  assert.match(cells[3], /^-\d+\.\d{3}%$/, "1억당 증가율은 음수");
  assert.equal(cells[6], "-", "평균 손해 행은 평균 증가율도 -");
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.ok(html.indexOf("정상") < html.indexOf("&lt;b&gt;x&lt;/b&gt;"), "음수 행은 아래");
  for (const note of ["1회 비용 ÷ 1회 좋아질 확률", "강제 채택은 반영하지 않은 근사", "1회 재설정의 기대 증가율"]) assert.ok(html.includes(note), note);
  // 평균 손해가 아닌 화면에는 표시가 없다
  assert.doesNotMatch(innerPot(character({ item: [potItem()] })), /평균 손해<\/span>/);
});

test("카드: 잠재능력 상위 10개 + 더 보기, 순위 연속", () => {
  const slots = ["모자", "상의", "하의", "신발", "망토", "벨트", "장갑", "어깨장식", "귀고리", "눈장식", "얼굴장식", "펜던트"];
  const items = slots.map((slot, i) => potItem({ item_equipment_slot: slot, item_equipment_part: slot, item_name: `장비${i}` }));
  const html = innerPot(character({ item: items }));
  const all = [...html.slice(html.indexOf("잠재능력 재설정")).matchAll(/<tr><td class="n">(\d+)<\/td>/g)].map((m) => Number(m[1]));
  assert.deepEqual(all, Array.from({ length: 12 }, (_, i) => i + 1));
  const moreAt = html.indexOf("더 보기 (2개)");
  assert.ok(moreAt > 0);
  const rank = (h) => [...h.matchAll(/<tr><td class="n">(\d+)<\/td>/g)].map((m) => Number(m[1]));
  assert.equal(rank(html.slice(html.indexOf("잠재능력 재설정"), moreAt)).length, 10);
  assert.deepEqual(rank(html.slice(moreAt)), [11, 12]);
  assert.match(html, /data-fold="char:테스트:upgrade:potmore"/);
  assert.doesNotMatch(innerPot(character({ item: items.slice(0, 10) })), /더 보기/);
});

test("카드: 잠재능력 — 추천 없음·이유·수치표 없음, 미확인 목록 표기", () => {
  assert.match(innerPot(character({ item: [] })), /<h4>잠재능력 재설정<\/h4><p class="muted">추천할 수 있는 장비가 없습니다/);
  const blocked = innerPot(character({ stat: { ...STAT, "방어율 무시": "0" }, item: [potItem()] }));
  assert.match(blocked, /<h4>잠재능력 재설정<\/h4><p class="muted">보스 방어율 300%를 현재 방어율 무시 0%로 뚫지 못해/);
  assert.equal(potSection(blocked).includes("<table"), false);
  assert.match(innerPot(character({ item: [potItem()] }), null, RULES), /잠재능력 수치표가 없음/);
  const html = innerPot(character({ item: [potItem({ item_name: "표없는템", item_level: 170 }), potItem({ item_name: "에디만", potential_option_grade: null,
    additional_potential_option_grade: "에픽" })] }));
  assert.match(html, /<span class="chip">미확인<\/span> 모자 · 표없는템 윗잠<br><span class="sub">윗잠 레전드리 확률표가 없음 \(착용 레벨 170\)/);
  assert.match(html, /<span class="chip">미확인<\/span> 모자 · 에디만 에디<br><span class="sub">에디 에픽 확률표가 없음/);
});

test("카드: 잠재능력 XSS — 이름·부위·알 수 없는 등급을 이스케이프", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const items = [
    potItem({ item_name: evil, item_equipment_slot: "신발" }),
    potItem({ item_name: "b", item_equipment_slot: "<i>슬롯</i>", item_equipment_part: "신발" }),
    potItem({ item_name: "c", potential_option_grade: "<script>alert(2)</script>" }),
  ];
  const html = innerPot(character({ item: items }));
  assert.doesNotMatch(html, /<img|<script|<i>슬롯/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /알 수 없는 잠재능력 등급 \(&lt;script&gt;alert\(2\)&lt;\/script&gt;\)/);
  assert.match(html, /&lt;i&gt;슬롯&lt;\/i&gt;/);
});

test("카드: 방어율 옵션을 바꾸면 잠재 표가 달라진다 (방무 줄 기준)", () => {
  const ied = synth({ "main|legendary|6|200": [[["몬스터 방어율 무시 +40%", 1]], [[HP, 1]], [[HP, 1]]] });
  const c = character({ item: [potItem({ potential_option_1: "몬스터 방어율 무시 +30%" })] });
  const at = (d) => cellsOf(potSection(innerPot(c, { defense: d }, { ...SYN, potential: ied })))[3];
  assert.notEqual(at(300), at(100));
  assert.equal(at(300), at(300));
});

// ---- 쿨감·드롭·메소 줄 표시, 잠재 결과 재사용 ----

test("잠재 재설정: 쿨감·드롭·메소 줄이 현재 줄에 있으면 lostLines 로 알리고 화면에 ⚠ 를 붙인다", () => {
  const cd = "스킬 재사용 대기시간 -2초";
  const c = character({ item: [
    potItem({ item_name: "쿨감모자", potential_option_1: cd, potential_option_2: "아이템 드롭률 +20%", potential_option_3: "메소 획득량 +20%" }),
    potItem({ item_name: "깨끗한모자", item_equipment_slot: "신발", item_equipment_part: "신발", potential_option_1: "INT +9%", potential_option_2: BOSS40 }),
  ] });
  const a = potOf(c);
  const byName = Object.fromEntries(a.potential.map((r) => [r.name, r]));
  assert.deepEqual(byName["쿨감모자"].lostLines, [cd, "아이템 드롭률 +20%", "메소 획득량 +20%"]);
  assert.deepEqual(byName["깨끗한모자"].lostLines, []);
  // 계산은 그대로: 쿨감 줄은 효과 0
  const html = innerPot(c);
  const rows = html.slice(html.indexOf("잠재능력 재설정")).split("<tr>").slice(1).map((r) => r.split("</tr>")[0]);
  const lostRow = rows.find((r) => r.includes("쿨감모자")), cleanRow = rows.find((r) => r.includes("깨끗한모자"));
  assert.match(lostRow, /<span class="sub" title="재설정하면 이 줄을 잃을 수 있음\(효과 0으로 계산\)">⚠ 스킬 재사용 대기시간 -2초, 아이템 드롭률 \+20%, 메소 획득량 \+20% 포함<\/span>/);
  assert.doesNotMatch(cleanRow, /⚠/);
  for (const note of ["쿨감·드롭·메소 등 보스 데미지와 무관한 줄은 효과 0으로 계산", "등급이 오르면 옵션과 관계없이 채택", "스타포스와 비교할 때 감안"]) {
    assert.ok(html.includes(note), note);
  }
  // 에디 줄도 같은 방식, API 의 "옵션 : 수치" 표기, 모르는 값은 무시
  const add = potOf(character({ item: [potItem({ potential_option_grade: null, additional_potential_option_grade: "레전드리",
    additional_potential_option_1: "스킬 재사용 대기시간 : -1초", additional_potential_option_2: null, additional_potential_option_3: HP })] }));
  assert.deepEqual(add.potential[0].lostLines, ["스킬 재사용 대기시간 : -1초"]);
  // XSS
  const evil = potOf(character({ item: [potItem({ potential_option_1: "<b>x</b> 재사용 대기시간 -2초" })] }));
  assert.deepEqual(evil.potential[0].lostLines, ["<b>x</b> 재사용 대기시간 -2초"]);
  const evilHtml = innerPot(character({ item: [potItem({ potential_option_1: "<b>x</b> 재사용 대기시간 -2초" })] }));
  assert.doesNotMatch(evilHtml, /<b>x<\/b>/);
  assert.match(evilHtml, /&lt;b&gt;x&lt;\/b&gt; 재사용 대기시간 -2초 포함/);
});

test("잠재 재설정: 같은 데이터·수치표·방어율이면 결과를 재사용하고, 스타포스 옵션만 바뀐 경우에도 마찬가지", () => {
  const c = character({ item: [...SF_ITEMS, potItem()] });
  const a = analyzeUpgrades(c, SYN, { defense: 300 }, null);
  const b = analyzeUpgrades(c, SYN, { defense: 300, mvp: 0.1, pcroom: true, safeguard: [15], includeZero: true }, null);
  assert.equal(b.potential, a.potential, "같은 객체(다시 순회하지 않음)");
  assert.equal(b.potential[0], a.potential[0]);
  assert.notEqual(b.starforce[0].meso, a.starforce[0].meso, "스타포스는 옵션을 반영해 다시 계산");
  // 방어율·수치표·캐릭터 데이터가 다르면 새로 계산
  const at200 = analyzeUpgrades(c, SYN, { defense: 200 }, null).potential;
  assert.notEqual(at200, a.potential);
  // 방어율을 바꿨다가 300 으로 돌아와도 처음 결과를 다시 쓴다 (방어율별로 보관)
  assert.equal(analyzeUpgrades(c, SYN, { defense: 300 }, null).potential, a.potential);
  assert.equal(analyzeUpgrades(c, SYN, {}, null).potential, a.potential, "기본 방어율 300");
  assert.equal(analyzeUpgrades(c, SYN, { defense: 200 }, null).potential, at200);
  assert.notEqual(analyzeUpgrades(c, { ...SYN, potentialMeta: { ...POT_META } }, { defense: 300 }, null).potential, a.potential);
  assert.notEqual(analyzeUpgrades({ ...c }, SYN, { defense: 300 }, null).potential, a.potential);
  // 사유가 있는 결과도 같다
  const blocked = character({ stat: { ...STAT, "방어율 무시": "0" }, item: [potItem()] });
  assert.equal(potOf(blocked).potentialReason, potOf(blocked).potentialReason);
});

// ---- 쿨감·드롭·메소 줄 유지 옵션 (keepLines) ----

const CD2 = "스킬 재사용 대기시간 -2초";
const CD1 = "스킬 재사용 대기시간 -1초";
const DROP20 = "아이템 드롭률 +20%";
const MESO20 = "메소 획득량 +20%";

test("keepRequirements·makeKeepAccept: 종류별 합계가 현재 이상이면 통과, 현재에 없는 종류는 조건이 없다", () => {
  // 쿨감 합계: 현재 -2초 → 결과에 합계 2초 이상 (-1초 두 줄도 2초)
  const req = keepRequirements([CD2, "LUK +9%", "LUK +9%"]);
  assert.deepEqual(req, [{ kind: "cooldown", min: 2 }]);
  const ok = makeKeepAccept(req);
  assert.equal(ok([CD2, HP, HP]), true);
  assert.equal(ok([CD1, CD1, HP]), true, "합이 같으면 통과");
  assert.equal(ok([CD1, HP, HP]), false, "합이 모자라면 탈락");
  assert.equal(ok([BOSS40, BOSS40, BOSS40]), false);
  assert.equal(ok([CD2, CD2, CD2]), true, "더 많아도 통과");
  // 현재 쿨감 합 3 (-2초 + -1초)
  assert.deepEqual(keepRequirements([CD2, CD1, HP]), [{ kind: "cooldown", min: 3 }]);
  assert.equal(makeKeepAccept(keepRequirements([CD2, CD1, HP]))([CD2, HP, HP]), false);
  // 메소·드롭은 각각, 여러 종류가 있으면 모두 만족해야 한다
  const both = keepRequirements([DROP20, MESO20, HP]);
  assert.deepEqual(both, [{ kind: "drop", min: 20 }, { kind: "meso", min: 20 }]);
  const acc = makeKeepAccept(both);
  assert.equal(acc([DROP20, MESO20, BOSS40]), true);
  assert.equal(acc([DROP20, DROP20, BOSS40]), false, "메소가 없다");
  assert.equal(acc([MESO20, MESO20, DROP20]), true);
  assert.equal(makeKeepAccept(keepRequirements([MESO20, HP, HP]))([MESO20, HP, HP]), true);
  assert.equal(makeKeepAccept(keepRequirements([MESO20, HP, HP]))([DROP20, HP, HP]), false, "다른 종류로는 대체 안 됨");
  // API 의 "옵션 : 수치" 콜론 표기도 같은 값 (결과 쪽 표기가 달라도 같은 종류)
  assert.deepEqual(keepRequirements(["스킬 재사용 대기시간 : -2초", "메소 획득량 : +20%", null]),
    [{ kind: "cooldown", min: 2 }, { kind: "meso", min: 20 }]);
  assert.equal(makeKeepAccept(keepRequirements(["스킬 재사용 대기시간 : -2초", HP, HP]))([CD2, HP, HP]), true);
  // 현재에 없는 종류·모르는 값·문자열이 아닌 줄이면 조건이 없다 (null = 무조건 통과)
  assert.deepEqual(keepRequirements([HP, "INT +9%", BOSS40]), []);
  assert.equal(makeKeepAccept([]), null);
  assert.deepEqual(keepRequirements([null, undefined, 3]), []);
});

test("tableOutcome: accept 는 chance·gain 에만 적용되고 mean 은 그대로 — 손계산", () => {
  // 세 줄이 A/B 반반, g = k − 1 (k = A 줄 수): k=2 → 1, k=3 → 2
  const L = same3(["A", 0.5], ["B", 0.5]);
  const vec = (name) => ({ n: name === "A" ? 1 : 0 });
  const ev = (x, y, z) => x.n + y.n + z.n - 1;
  const off = tableOutcome(L, undefined, vec, ev);
  close(off.chance, 0.5, 1e-15); // 3/8 + 1/8
  close(off.gain, 0.375 * 1 + 0.125 * 2, 1e-15);
  close(off.mean, 0.5, 1e-15);
  // 첫 줄이 A 인 조합만 채택: k=2 에서 0.5 × (2 × 0.25) = 0.25, k=3 에서 0.125
  const first = (names) => names[0] === "A";
  const on = tableOutcome(L, undefined, vec, ev, first);
  close(on.chance, 0.25 + 0.125, 1e-15);
  close(on.gain, 0.25 * 1 + 0.125 * 2, 1e-15);
  close(on.mean, off.mean, 1e-15);
  // accept 는 g > 0 인 조합에서만 부른다 (g ≤ 0 은 어차피 탈락)
  const seen = [];
  tableOutcome(L, undefined, vec, ev, (names) => { seen.push(names.join("")); return true; });
  assert.equal(seen.length, 4, "k ≥ 2 인 조합 3 + 1");
  // 전부 거절하면 chance·gain 0, mean 은 그대로. null/생략은 조건 없음
  const none = tableOutcome(L, undefined, vec, ev, () => false);
  assert.deepEqual([none.chance, none.gain], [0, 0]);
  close(none.mean, 0.5, 1e-15);
  assert.deepEqual(tableOutcome(L, undefined, vec, ev, null), off);
});

test("rerollOutcome: accept 는 현재 등급 쪽 chance·gain 에만, 등급 상승 쪽은 그대로 — 손계산", () => {
  const vec = (name) => ({ n: name === "A" ? 1 : 0 });
  const ev = (x, y, z) => x.n + y.n + z.n - 2; // g = k − 2
  const NOW = same3(["A", 0.5], ["B", 0.5]); // Pr[g>0] = .125, E[max(0,g)] = .125
  const NEXT = same3(["A", 0.25], ["B", 0.75]); // 평균 g = −1.25, Pr[g>0] = 1/64
  const run = (accept) => rerollOutcome({ cost: 100, currentLines: NOW, nextLines: NEXT, tierRate: 0.05, exclusive: undefined, vecOf: vec, evaluate: ev, accept });
  const off = run(null);
  close(off.gainPct, 0.95 * 0.125 + 0.05 * -1.25, 1e-15);
  close(off.chance, 0.95 * 0.125 + 0.05 / 64, 1e-15);
  // 현재 결과를 전부 거절: now 몫만 빠지고 up 몫(mean, chance)은 같다. NEXT 의 어떤 결과도 accept 를 거치지 않는다
  const asked = [];
  const rejectAll = run((names) => { asked.push(names); return false; });
  close(rejectAll.gainPct, 0.05 * -1.25, 1e-15);
  close(rejectAll.chance, 0.05 / 64, 1e-15);
  assert.ok(asked.every((n) => n.every((x) => x === "A")), "accept 는 현재 표의 g>0 조합(AAA)에서만 불린다");
  assert.equal(asked.length, 1);
  // 현재 표만 달라지고 up 몫은 그대로: 차이 = (1 − r) × now 몫
  close(off.gainPct - rejectAll.gainPct, 0.95 * 0.125, 1e-15);
  close(off.chance - rejectAll.chance, 0.95 * 0.125, 1e-15);
  // 모두 통과시키면 옵션을 끈 것과 같다
  assert.deepEqual(run(() => true), off);
  // 등급 상승이 있는 합성 표(AAA 이외는 나쁜 결과)에서도 up 은 now 의 조건과 무관하게 항상 채택된다
  const goodNext = same3(["A", 1]); // g = +1 항상
  const up = rerollOutcome({ cost: 100, currentLines: NOW, nextLines: goodNext, tierRate: 0.2, exclusive: undefined, vecOf: vec, evaluate: ev, accept: () => false });
  close(up.chance, 0.2, 1e-15);
  close(up.gainPct, 0.2 * 1, 1e-15);
});

// 쿨감 줄 합성 표: 줄마다 보스 25% · 쿨감(-2초) 25% · HP(효과 0) 50%
const KEEP_NOW = same3([BOSS40, 0.25], [CD2, 0.25], [HP, 0.5]);
// nowGrade 가 유니크면 다음 등급(레전드리) 표는 쿨감이 없는 보스 25% · HP 75%
const KEEP_RULES = (nowKind, nowGrade) => ({
  ...SYN,
  potential: synth(nowGrade === "legendary" ? { "main|legendary|6|200": KEEP_NOW } : {
    [`main|${nowGrade}|6|200`]: KEEP_NOW,
    "main|legendary|6|200": same3([BOSS40, 0.25], [HP, 0.75]),
  }),
});
const KEEP_CHAR = (over = {}) => character({ item: [potItem({ potential_option_grade: "레전드리", potential_option_1: CD2, ...over })] });

test("잠재 재설정 keepLines: 옵션을 켜면 현재 등급의 chance·gain 이 유지 조건을 통과한 결과만 센다 (레전드리 손계산)", () => {
  const rules = KEEP_RULES("main", "legendary");
  const c = KEEP_CHAR();
  const off = potOf(c, rules, { ...OPTS, keepLines: false }).potential[0];
  const on = potOf(c, rules, { ...OPTS, keepLines: true }).potential[0];
  // 현재 쿨감 줄은 효과 0이므로 g = 40n / BOSS_BASE (n = 보스 줄 수)
  close(off.chance, 1 - 0.75 ** 3, 1e-12);
  close(off.gainPct, gBoss(0.75), 1e-12);
  // 켜면: 쿨감 줄 c ≥ 1, 보스 줄 n ≥ 1 인 조합만.
  //   Pr = 1 − P(n=0) − P(c=0) + P(n=0,c=0) = 1 − .75³ − .75³ + .5³,  E[n; c≥1] = .75 − 3 × .25 × .75²
  close(on.chance, 1 - 2 * 0.75 ** 3 + 0.5 ** 3, 1e-12);
  close(on.gainPct, gBoss(1) * (0.75 - 3 * 0.25 * 0.75 ** 2), 1e-12);
  assert.ok(on.chance < off.chance && on.gainPct < off.gainPct);
  close(on.expectedMeso, on.meso / on.chance, 1e-3);
  close(on.avgGain, on.gainPct / on.chance, 1e-9);
  close(on.efficiency, (on.gainPct / on.meso) * 1e8, 1e-3);
  assert.deepEqual(off.keepLines, []);
  assert.deepEqual(on.keepLines, [{ kind: "cooldown", min: 2 }]);
  assert.deepEqual(on.lostLines, off.lostLines, "lostLines 는 옵션과 무관");
});

test("잠재 재설정 keepLines: 등급 상승 결과(mean·chance)는 옵션과 관계없이 그대로 — 유니크 손계산", () => {
  const rules = KEEP_RULES("main", "unique");
  const c = KEEP_CHAR({ potential_option_grade: "유니크" });
  const r = tierUpRate(POT_META.tier.main.unique);
  assert.ok(r > 0 && r < 0.05);
  const off = potOf(c, rules, { ...OPTS, keepLines: false }).potential[0];
  const on = potOf(c, rules, { ...OPTS, keepLines: true }).potential[0];
  // 다음 등급(레전드리) 표는 쿨감이 없지만 항상 채택: mean = gBoss(0.75), Pr[g>0] = 1 − .75³
  const upMean = gBoss(0.75), upChance = 1 - 0.75 ** 3;
  close(off.gainPct, (1 - r) * gBoss(0.75) + r * upMean, 1e-12);
  close(off.chance, (1 - r) * (1 - 0.75 ** 3) + r * upChance, 1e-12);
  close(on.gainPct, (1 - r) * gBoss(1) * (0.75 - 3 * 0.25 * 0.75 ** 2) + r * upMean, 1e-12);
  close(on.chance, (1 - r) * (1 - 2 * 0.75 ** 3 + 0.5 ** 3) + r * upChance, 1e-12);
  // 차이는 (1 − r) × 현재 등급 몫뿐
  close(off.gainPct - on.gainPct, (1 - r) * (gBoss(0.75) - gBoss(1) * (0.75 - 3 * 0.25 * 0.75 ** 2)), 1e-12);
  assert.equal(on.tierRate, off.tierRate);
});

test("잠재 재설정 keepLines: 콜론 표기·메소·드롭, 현재에 없는 종류는 옵션을 끈 것과 같다", () => {
  const rules = KEEP_RULES("main", "legendary");
  const colon = potOf(KEEP_CHAR({ potential_option_1: "스킬 재사용 대기시간 : -2초" }), rules, { ...OPTS, keepLines: true }).potential[0];
  const plain = potOf(KEEP_CHAR(), rules, { ...OPTS, keepLines: true }).potential[0];
  assert.deepEqual(colon.keepLines, [{ kind: "cooldown", min: 2 }]);
  close(colon.chance, plain.chance, 1e-15);
  close(colon.gainPct, plain.gainPct, 1e-15);
  // 메소·드롭: 표에 그 줄이 없으면 아무 결과도 통과하지 못해 chance 0
  const noMeso = potOf(KEEP_CHAR({ potential_option_1: "메소 획득량 : +20%" }), rules, { ...OPTS, keepLines: true }).potential[0];
  assert.deepEqual(noMeso.keepLines, [{ kind: "meso", min: 20 }]);
  assert.equal(noMeso.chance, 0);
  assert.equal(noMeso.gainPct, 0);
  assert.equal(noMeso.expectedMeso, null);
  const withMesoRules = { ...SYN, potential: synth({ "main|legendary|6|200": same3([BOSS40, 0.25], [MESO20, 0.25], [HP, 0.5]) }) };
  const meso = potOf(KEEP_CHAR({ potential_option_1: MESO20, potential_option_2: DROP20 }), withMesoRules, { ...OPTS, keepLines: true }).potential[0];
  assert.deepEqual(meso.keepLines, [{ kind: "drop", min: 20 }, { kind: "meso", min: 20 }]);
  assert.equal(meso.chance, 0, "드롭 줄이 표에 없어 어느 결과도 통과하지 못함");
  // 현재에 해당 종류가 없으면 조건이 없다: on/off 결과가 같고 keepLines 도 비어 있다
  const clean = character({ item: [potItem({ potential_option_1: "INT +9%", potential_option_2: HP })] });
  const a = potOf(clean, rules, { ...OPTS, keepLines: false }).potential[0];
  const b = potOf(clean, rules, { ...OPTS, keepLines: true }).potential[0];
  assert.deepEqual(b.keepLines, []);
  assert.deepEqual({ ...b, keepLines: undefined }, { ...a, keepLines: undefined });
  // 에디도 같은 방식
  const addRules = { ...SYN, potential: synth({ "additional|legendary|6|200": KEEP_NOW }) };
  const add = potOf(character({ item: [potItem({ potential_option_grade: null, additional_potential_option_grade: "레전드리",
    additional_potential_option_1: CD2, additional_potential_option_2: HP, additional_potential_option_3: HP })] }), addRules, { ...OPTS, keepLines: true }).potential[0];
  assert.equal(add.potKind, "additional");
  close(add.chance, 1 - 2 * 0.75 ** 3 + 0.5 ** 3, 1e-12);
});

test("잠재 재설정 keepLines: 캐시 키에 들어가 옵션을 바꾸면 다시 계산하고, MVP 등만 바꾸면 재사용한다", () => {
  const c = character({ item: [...SF_ITEMS, potItem({ potential_option_1: CD2 })] });
  const rules = KEEP_RULES("main", "legendary");
  const off = analyzeUpgrades(c, rules, { defense: 300 }, null);
  const on = analyzeUpgrades(c, rules, { defense: 300, keepLines: true }, null);
  assert.notEqual(on.potential, off.potential, "keepLines 가 다르면 새로 계산");
  assert.notEqual(on.potential[0].chance, off.potential[0].chance);
  // 같은 keepLines 는 각각 재사용 (끄고 켜기를 반복해도 다시 순회하지 않는다)
  assert.equal(analyzeUpgrades(c, rules, { defense: 300, keepLines: true, mvp: 0.1, pcroom: true }, null).potential, on.potential, "MVP·PC방만 바뀌면 재사용");
  assert.equal(analyzeUpgrades(c, rules, { defense: 300, keepLines: false, mvp: 0.05, safeguard: [15], includeZero: true }, null).potential, off.potential);
  assert.equal(analyzeUpgrades(c, rules, {}, null).potential, off.potential, "keepLines 없으면 꺼짐");
  assert.equal(analyzeUpgrades(c, rules, { keepLines: true }, null).potential, on.potential);
  // 방어율과 keepLines 는 독립된 키
  const on200 = analyzeUpgrades(c, rules, { defense: 200, keepLines: true }, null).potential;
  assert.notEqual(on200, on.potential);
  assert.notEqual(on200, analyzeUpgrades(c, rules, { defense: 200 }, null).potential);
  assert.equal(analyzeUpgrades(c, rules, { defense: 200, keepLines: true }, null).potential, on200);
  // 불리언이 아닌 값(true 가 아님)은 꺼짐으로 취급
  assert.equal(analyzeUpgrades(c, rules, { defense: 300, keepLines: "false" }, null).potential, off.potential);
});

test("카드: 쿨감·드롭·메소 줄 유지 체크박스, 켜면 ⚠ 문구가 바뀌고 끄면 기존 문구", () => {
  const rules = KEEP_RULES("main", "legendary");
  const c = character({ item: [
    potItem({ item_name: "쿨감모자", potential_option_1: CD2, potential_option_2: MESO20 }),
    potItem({ item_name: "깨끗한신발", item_equipment_slot: "신발", item_equipment_part: "신발", potential_option_1: "INT +9%" }),
  ] });
  const rowsOf = (html) => html.slice(html.indexOf("잠재능력 재설정")).split("<tr>").slice(1).map((r) => r.split("</tr>")[0]);
  const find = (html, name) => rowsOf(html).find((r) => r.includes(name));
  const off = innerPot(c, null, rules);
  assert.match(off, /<input type="checkbox" data-upgrade-opt="keepLines"> 쿨감·드롭·메소 줄 유지<\/label>/);
  assert.doesNotMatch(off, /data-upgrade-opt="keepLines" checked/);
  assert.match(find(off, "쿨감모자"), /⚠ 스킬 재사용 대기시간 -2초, 메소 획득량 \+20% 포함<\/span>/);
  assert.doesNotMatch(off, /유지 조건 적용/);
  const on = innerPot(c, { keepLines: true }, rules);
  assert.match(on, /data-upgrade-opt="keepLines" checked> 쿨감·드롭·메소 줄 유지/);
  assert.match(find(on, "쿨감모자"), /<span class="sub" title="[^"]+">⚠ 쿨감 -2초, 메소 \+20% 유지 조건 적용<\/span>/);
  assert.doesNotMatch(find(on, "쿨감모자"), /포함/);
  assert.doesNotMatch(find(on, "깨끗한신발"), /⚠/, "유지 대상이 없는 행에는 표시가 없다");
  // 안내문
  for (const note of ["쿨감·드롭·메소 줄 유지", "등급 상승 결과는 이 옵션과 관계없이 채택"]) assert.ok(on.includes(note), note);
  // 드롭만 있는 행
  const drop = innerPot(character({ item: [potItem({ potential_option_1: DROP20 })] }), { keepLines: true }, rules);
  assert.match(drop, /⚠ 드롭 \+20% 유지 조건 적용/);
  // 저장된 옵션(normalizeOpts)을 거쳐도 같다
  assert.match(innerPot(c, normalizeOpts({ keepLines: true }), rules), /유지 조건 적용/);
  // 계산이 실제로 바뀐 값이 화면 셀에 반영
  const cell = (h) => cellsOf(potSection(h))[4];
  assert.notEqual(cell(innerPot(character({ item: [potItem({ potential_option_1: CD2 })] }), { keepLines: true }, rules)),
    cell(innerPot(character({ item: [potItem({ potential_option_1: CD2 })] }), { keepLines: false }, rules)));
});

test("카드: 쿨감 유지 문구·체크박스는 XSS 이스케이프 (줄 이름이 그대로 나오는 ⚠ 포함 문구)", () => {
  const evil = "<b>x</b> 재사용 대기시간 -2초";
  const c = character({ item: [potItem({ potential_option_1: evil })] });
  const off = innerPot(c, { keepLines: false });
  assert.doesNotMatch(off, /<b>x<\/b>/);
  assert.match(off, /&lt;b&gt;x&lt;\/b&gt; 재사용 대기시간 -2초 포함/);
  // 켜면 유지 문구는 종류·수치만 보여 주므로 이름이 새어 나오지 않고, 마크업도 깨지지 않는다
  const on = innerPot(c, { keepLines: true });
  assert.doesNotMatch(on, /<b>x|x<\/b>/);
  assert.match(on, /⚠ 쿨감 -2초 유지 조건 적용/);
  // 저장소에 문자열 등 이상한 값이 들어 있어도 체크되지 않는다
  assert.doesNotMatch(innerPot(c, { keepLines: "<script>" }), /keepLines" checked/);
});

test("카드 이벤트: 체크박스를 바꾸면 keepLines 를 공통 키에 저장하고 열린 카드를 다시 그린다", (t) => {
  mockStorage(t);
  const rules = KEEP_RULES("main", "legendary");
  const c = KEEP_CHAR();
  const openBox = { dataset: { upgradeChar: "c0", upgradeFold: ID }, innerHTML: "처음", removeAttribute() {},
    closest: (sel) => (sel === "details" ? { open: true } : null), querySelectorAll: () => [] };
  const listeners = [];
  const root = {
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }), removeEventListener() {},
    contains: () => true, querySelectorAll: (sel) => (sel === ".upgrade-box" ? [openBox] : []),
  };
  bindUpgrade(root, new Map([["c0", c]]), rules, []);
  const change = listeners.find((l) => l.type === "change").fn;
  const el = { dataset: { upgradeOpt: "keepLines" }, type: "checkbox", checked: true, closest: (sel) => (sel === ".upgrade-box" ? openBox : null) };
  change({ target: { closest: (sel) => (sel === "[data-upgrade-opt]" ? el : null) } });
  assert.equal(loadOpts().keepLines, true);
  assert.match(openBox.innerHTML, /data-upgrade-opt="keepLines" checked/);
  assert.match(openBox.innerHTML, /유지 조건 적용/);
  el.checked = false;
  change({ target: { closest: (sel) => (sel === "[data-upgrade-opt]" ? el : null) } });
  assert.equal(loadOpts().keepLines, false);
  assert.doesNotMatch(openBox.innerHTML, /유지 조건 적용/);
});

// ---- % 미적용 고정치: 유니온 공격대원 효과·어빌리티 ----

const union = (...stats) => ({ union_raider: { stats, occupied: [] }, world_name: "스카니아" });
const abil = (...lines) => character({ ability: { lines } });
const flatOf = (stats, lines, job = MAGE, account = union(...stats), c = abil(...lines)) => {
  const r = flatStatSources(c, job, account);
  return { main: r.main, sub: r.sub };
};

test("flatStatSources: 유니온 문구 파싱 (이름 목록, 여러 절, 전체 스탯, 값 뒤 %와 HP·기타 문구는 0)", () => {
  assert.deepEqual(flatOf(["INT 80 증가"], []), { main: 80, sub: 0 });
  assert.deepEqual(flatOf(["LUK 80 증가"], []), { main: 0, sub: 80 });
  assert.deepEqual(flatOf(["STR 80 증가", "DEX 80 증가"], []), { main: 0, sub: 0 }, "직업과 무관한 스탯");
  assert.deepEqual(flatOf(["ALLSTAT 50, 최대 HP 2500 증가"], []), { main: 50, sub: 50 }, "HP 몫은 세지 않는다");
  assert.deepEqual(flatOf(["STR, DEX, LUK 40 증가"], []), { main: 0, sub: 40 });
  assert.deepEqual(flatOf(["STR, DEX, LUK 40 증가"], [], ARCHER), { main: 40, sub: 40 });
  assert.deepEqual(flatOf(["INT, LUK 40 증가"], []), { main: 40, sub: 40 });
  assert.deepEqual(flatOf(["LUK 9 증가, DEX 5 증가"], [], ARCHER), { main: 5, sub: 0 });
  assert.deepEqual(flatOf(["INT 1,000 증가"], []), { main: 1000, sub: 0 }, "천 단위 쉼표");
  assert.deepEqual(flatOf(["INT 80 증가", "INT 80 증가", "LUK 40 증가"], []), { main: 160, sub: 40 }, "줄마다 합산");
  for (const text of ["크리티컬 데미지 6% 증가", "최대 HP 5% 증가", "최대 HP 2000 증가", "INT 5% 증가", "방어율 무시 5% 증가",
    "적 공격마다 70%의 확률로 순수 MP의 8% 회복", "공격 시 20%의 확률로 데미지 16% 증가", "보스 몬스터 공격 시 데미지 5% 증가",
    "이동속도, 최대 이동속도 8 증가. 최대 이동속도 170 이상 시 초과분의 20% 적용", "", "STR"]) {
    assert.deepEqual(flatOf([text], []), { main: 0, sub: 0 }, text);
  }
  // 전체 스탯 표기 세 가지는 주·부스탯 모두
  for (const name of ["ALLSTAT", "모든 능력치", "올스탯"]) {
    assert.deepEqual(flatOf([`${name} 15 증가`], []), { main: 15, sub: 15 }, name);
    assert.deepEqual(flatOf([`${name} 15 증가`], [], ARCHER), { main: 15, sub: 15 }, name);
  }
  assert.deepEqual(flatOf([`ALLSTAT 5%`], []), { main: 0, sub: 0 }, "전체 스탯 % 는 고정치가 아님");
});

test("flatStatSources: 어빌리티 문구 파싱과 AP 비례 줄", () => {
  assert.deepEqual(flatOf([], ["LUK 9 증가, DEX 5 증가", "모든 능력치 15 증가", "STR 20 증가, LUK 10 증가"]), { main: 15, sub: 34 });
  assert.deepEqual(flatOf([], ["보스 몬스터 공격 시 데미지 10% 증가", "최대 HP 105 증가"]), { main: 0, sub: 0 });
  // AP 비례: INT 999 의 2% = 19.98 → 19 (LUK 이 부스탯)
  const apLine = "AP를 직접 투자한 INT의 2% 만큼 LUK 증가";
  assert.deepEqual(flatOf([], [apLine]), { main: 0, sub: 19 });
  assert.deepEqual(flatOf([], ["AP를 직접 투자한 INT의 2.5% 만큼 LUK 증가"]), { main: 0, sub: 24 }, "소수 % (floor(24.975))");
  assert.deepEqual(flatOf([], ["AP를 직접 투자한 INT의 10% 만큼 INT 증가"]), { main: 99, sub: 0 }, "도착 스탯이 주스탯");
  assert.deepEqual(flatOf([], ["AP를 직접 투자한 STR의 2% 만큼 DEX 증가"]), { main: 0, sub: 0 }, "직업과 무관한 도착 스탯");
  // 도착이 부스탯인 직업 (궁수: 주 DEX, 부 STR): AP 배분 DEX 1318 의 2% = 26
  const archer = character({ stat: { ...STAT, "AP 배분 DEX": "1318" }, ability: { lines: ["AP를 직접 투자한 DEX의 2% 만큼 STR 증가"] } });
  assert.deepEqual(flatOf([], [], ARCHER, null, archer), { main: 0, sub: 26 });
  // AP 배분 값이 없거나 숫자가 아니거나 음수면 0
  for (const stat of [{ ...STAT, "AP 배분 INT": undefined }, { ...STAT, "AP 배분 INT": "abc" }, { ...STAT, "AP 배분 INT": "-50" }, { ...STAT, "AP 배분 INT": "" }, null]) {
    assert.deepEqual(flatOf([], [], MAGE, null, character({ stat, ability: { lines: [apLine] } })), { main: 0, sub: 0 }, JSON.stringify(stat?.["AP 배분 INT"]));
  }
  // 한 문자열에 AP 절과 일반 절이 같이 있어도 둘 다 센다
  assert.deepEqual(flatOf([], [`${apLine}, INT 7 증가`]), { main: 7, sub: 19 });
});

test("flatStatSources: 출처별 내역과 점령 효과 제외", () => {
  const account = { union_raider: { stats: ["INT 80 증가", "LUK 40 증가"], occupied: ["INT 999 증가"] } };
  const r = flatStatSources(abil("INT 20 증가", "AP를 직접 투자한 INT의 2% 만큼 LUK 증가"), MAGE, account);
  assert.deepEqual(r, { main: 100, sub: 59, union: { main: 80, sub: 40 }, ability: { main: 20, sub: 19 } });
});

test("flatStatSources: 월드가 다르면 유니온 0 (어빌리티는 그대로), world_name 이 없거나 문자열이 아니면 적용", () => {
  const stats = ["INT 80 증가"], lines = ["INT 20 증가"];
  const c = abil(...lines); // 월드 스카니아
  assert.deepEqual(flatStatSources(c, MAGE, { ...union(...stats), world_name: "루나" }), { main: 20, sub: 0, union: { main: 0, sub: 0 }, ability: { main: 20, sub: 0 } });
  assert.deepEqual(flatOf(stats, lines, MAGE, { ...union(...stats), world_name: "스카니아" }, c), { main: 100, sub: 0 });
  const legacy = { union_raider: { stats, occupied: [] } };
  assert.deepEqual(flatOf(stats, lines, MAGE, legacy, c), { main: 100, sub: 0 }, "예전 데이터(world_name 없음)");
  for (const world_name of [null, 123, undefined]) {
    assert.deepEqual(flatOf(stats, lines, MAGE, { ...legacy, world_name }, c), { main: 100, sub: 0 }, String(world_name));
  }
  // 캐릭터 월드가 없으면 문자열인 account.world_name 과 달라 적용하지 않는다
  const noWorld = { ...c, basic: { character_name: "x" } };
  assert.equal(flatStatSources(noWorld, MAGE, union(...stats)).union.main, 0);
});

test("flatStatSources: account 가 없거나 모양이 깨져도 예외 없이 0", () => {
  const zero = { main: 0, sub: 0, union: { main: 0, sub: 0 }, ability: { main: 0, sub: 0 } };
  for (const account of [null, undefined, {}, [], "x", 1, { union_raider: null }, { union_raider: {} }, { union_raider: { stats: "INT 80 증가" } },
    { union_raider: { stats: { 0: "INT 80 증가" } } }, { union_raider: { stats: [null, 5, {}, ["INT 80 증가"]] } }]) {
    assert.deepEqual(flatStatSources(character(), MAGE, account), zero, JSON.stringify(account));
  }
  for (const c of [character(), character({ ability: null }), character({ ability: {} }), character({ ability: { lines: "INT 80 증가" } }),
    character({ ability: { lines: [null, 3, {}] } }), null, undefined, {}]) {
    assert.deepEqual(flatStatSources(c, MAGE, null), zero);
  }
  // 직업 인자는 필수 형태 (account 생략 가능)
  assert.deepEqual(flatStatSources(abil("INT 20 증가"), MAGE).main, 20);
});

test("potentialModel: 유니온·어빌리티가 B 에 더해지고 A 가 그만큼 줄어든다", () => {
  const base = { main: 41474, sub: 9876, atk: 3456 }, scale = { main: 27, sub: 12, atk: 9 };
  const c = abil("INT 20 증가", "AP를 직접 투자한 INT의 2% 만큼 LUK 증가");
  const acc = union("INT 80 증가", "LUK 40 증가", "ALLSTAT 50, 최대 HP 2500 증가");
  const none = potentialModel(c, MAGE, base, scale, SYN);
  const withAcc = potentialModel(c, MAGE, base, scale, SYN, acc);
  // account 가 없어도 어빌리티는 들어간다
  assert.deepEqual(none.B, { main: 20, sub: 19, atk: 0 });
  assert.deepEqual(withAcc.B, { main: 150, sub: 109, atk: 0 });
  assert.deepEqual(withAcc.flat, { main: 150, sub: 109, union: { main: 130, sub: 90 }, ability: { main: 20, sub: 19 } });
  close(withAcc.A.main, (41474 - 150) / 1.27);
  close(withAcc.A.sub, (9876 - 109) / 1.12);
  close(withAcc.A.atk, 3456 / 1.09);
  assert.ok(withAcc.A.main < none.A.main && withAcc.A.sub < none.A.sub);
  // 심볼·하이퍼스탯과 함께 더한다
  const withSym = potentialModel({ ...c, symbol: [{ symbol_stat: 1000 }] }, MAGE, base, scale, SYN, acc);
  assert.equal(withSym.B.main, 1150);
  // 출처가 커서 A <= 0 이 되면 이유
  const huge = potentialModel(c, MAGE, base, scale, SYN, union("INT 50000 증가"));
  assert.match(huge.reason, /INT 상태창 값 41474.*50020.*근사할 수 없음/);
  const hugeSub = potentialModel(c, MAGE, base, scale, SYN, union("LUK 9900 증가"));
  assert.match(hugeSub.reason, /LUK 상태창 값 9876.*9919.*근사할 수 없음/);
});

test("analyzeUpgrades: account 를 주면 % 줄 가치는 줄고 스타포스·심볼은 그대로, account 객체가 바뀌면 다시 계산", () => {
  const pct = synth({ "main|legendary|6|200": [[["INT +30%", 1]], [[HP, 1]], [[HP, 1]]] });
  const rules = { ...SYN, potential: pct };
  const c = character({ item: [...SF_ITEMS, potItem()], symbol: [sym("아케인심볼 : 모라스", 5, 0, 30)] });
  const acc = union("INT 8000 증가");
  const plain = analyzeUpgrades(c, rules, OPTS, null);
  const withAcc = analyzeUpgrades(c, rules, OPTS, null, acc);
  const gain = (a) => a.potential.find((r) => r.name === "잠재모자").gainPct;
  assert.ok(gain(plain) > 0);
  assert.ok(gain(withAcc) > 0 && gain(withAcc) < gain(plain), `${gain(withAcc)} < ${gain(plain)}`);
  assert.deepEqual(withAcc.starforce.map((r) => r.gainPct), plain.starforce.map((r) => r.gainPct));
  assert.deepEqual(withAcc.symbol.map((r) => r.gainPct), plain.symbol.map((r) => r.gainPct));
  // 같은 account 객체면 결과 재사용, 새 객체면 다시 계산, account 를 빼면 account 없는 결과를 다시 계산
  assert.equal(analyzeUpgrades(c, rules, OPTS, null, acc).potential, withAcc.potential);
  const acc2 = union("INT 8000 증가");
  const again = analyzeUpgrades(c, rules, OPTS, null, acc2);
  assert.notEqual(again.potential, withAcc.potential);
  close(gain(again), gain(withAcc));
  const bigger = analyzeUpgrades(c, rules, OPTS, null, union("INT 16000 증가"));
  assert.ok(gain(bigger) < gain(withAcc));
  assert.notEqual(analyzeUpgrades(c, rules, OPTS, null).potential, withAcc.potential);
  // 다른 월드의 유니온이면 account 가 없을 때와 같은 값
  close(gain(analyzeUpgrades(c, rules, OPTS, null, { ...union("INT 8000 증가"), world_name: "루나" })), gain(plain));
  // 출처가 커서 A 를 못 구하면 잠재 행은 미확인 목록으로
  const broke = analyzeUpgrades(c, rules, OPTS, null, union("INT 60000 증가"));
  assert.deepEqual(broke.potential, []);
  assert.ok(broke.excluded.some((x) => x.kind === "potential" && x.status === "unknown" && /근사할 수 없음/.test(x.reason)));
  assert.ok(broke.starforce.length > 0);
});

test("카드: account 가 잠재 계산에 전달되고 안내 문구에 새 범위가 적힌다", () => {
  const pct = synth({ "main|legendary|6|200": [[["INT +30%", 1]], [[HP, 1]], [[HP, 1]]] });
  const rules = { ...SYN, potential: pct };
  const c = character({ item: [potItem()] });
  const a = upgradeInnerHtml(c, rules, OPTS, EV, ID);
  const b = upgradeInnerHtml(c, rules, OPTS, EV, ID, union("INT 8000 증가"));
  assert.notEqual(cellsOf(potSection(a))[3], cellsOf(potSection(b))[3]);
  for (const html of [a, b]) {
    assert.ok(html.includes("유니온 공격대원 효과·어빌리티"));
    assert.ok(html.includes("유니온 점령 효과·아티팩트·챔피언 휘장의 스탯"));
    assert.ok(html.includes("주스탯 %는 잠재·에디 %만 쓰므로"));
  }
});

test("bindUpgrade: account 를 넘기면 열 때 그린 잠재 표에 반영된다", (t) => {
  mockStorage(t);
  const pct = synth({ "main|legendary|6|200": [[["INT +30%", 1]], [[HP, 1]], [[HP, 1]]] });
  const rules = { ...SYN, potential: pct };
  const c = character({ item: [potItem()] });
  const fill = (account) => {
    const root = fakeRoot();
    const box = { dataset: { upgradeChar: "c0", upgradeFold: ID }, innerHTML: "" };
    const details = { open: true, matches: () => true, querySelector: () => box };
    bindUpgrade(root, new Map([["c0", c]]), rules, [], account);
    root.listeners.find((l) => l.type === "toggle").fn({ target: details });
    return cellsOf(potSection(box.innerHTML))[3];
  };
  const without = fill(undefined), withAcc = fill(union("INT 8000 증가"));
  assert.match(without, /^\+\d+\.\d{3}%$/);
  assert.notEqual(withAcc, without);
});

// ---- 1위 요약 타일 ----

const tileHtml = (section) => section.match(/<div class="kv"><div(?: class="(\w+)")?><span>([^<]*)<\/span><b>([^<]*)<\/b><i>([^<]*)<\/i><\/div><\/div>/);

test("카드: 스타포스·심볼·잠재 표마다 위에 1위 요약 타일 하나 (1위 행과 같은 값), 표는 그대로", () => {
  const c = character({ item: manyItems(3), symbol: [sym("아케인심볼 : 모라스", 19, 0, 372), sym("어센틱심볼 : 세르니움", 5, 325, 325)] });
  const html = innerPot(character({ ...c, item: [...manyItems(3), potItem()] }));
  const sf = html.split("<h4>스타포스 다음 단계</h4>")[1].split("<h4>")[0];
  const sym1 = html.split("<h4>심볼 다음 레벨</h4>")[1].split("<h4>")[0];
  const pot = html.split("<h4>잠재능력 재설정</h4>")[1].split("<h4>")[0];
  for (const [name, section] of [["스타포스", sf], ["심볼", sym1], ["잠재", pot]]) {
    assert.equal((section.match(/class="kv"/g) ?? []).length, 1, `${name}: 타일 하나`);
    assert.ok(section.indexOf('class="kv"') < section.indexOf("<table"), `${name}: 표 위`);
    assert.match(section, /<table>|<table /, `${name}: 표는 그대로`);
  }
  // 스타포스: 1위 행과 같은 부위·이름·구간·효율·기대 메소
  const a = analyzeUpgrades(character({ item: manyItems(3), symbol: c.symbol }), SYN, OPTS, null);
  const top = a.starforce[0];
  const [, tone, label, value, note] = tileHtml(sf);
  assert.equal(label, `1위 ${top.slot} · ${top.name}`);
  assert.equal(value, `1억당 ${top.efficiency >= 0 ? "+" : ""}${top.efficiency.toFixed(3)}%`);
  assert.equal(tone, undefined);
  assert.ok(note.startsWith(`★${top.from}→${top.to} · 기대 ${fmtNum(top.meso)} 메소`), note);
  // 심볼: 1위 행과 같은 지역·종류·레벨 구간, 지금 가능 여부
  const sTop = a.symbol[0];
  const [, , sLabel, sValue, sNote] = tileHtml(sym1);
  assert.equal(sLabel, `1위 ${sTop.region} · ${sTop.symKind}`);
  assert.match(sValue, /^1억당 \+\d/);
  assert.ok(sNote.startsWith(`Lv.${sTop.from}→${sTop.to}`), sNote);
  assert.match(sNote, sTop.ready ? /지금 가능$/ : /약 \d+일$|일수 미상$/);
  // 잠재: 1위 행의 종류·등급·1회 비용·기대 메소
  const pTop = potOf(character({ item: [...manyItems(3), potItem()] })).potential[0];
  const [, , pLabel, pValue, pNote] = tileHtml(pot);
  assert.equal(pLabel, `1위 ${pTop.slot} · ${pTop.name}`);
  assert.match(pValue, /^1억당 \+\d/);
  assert.equal(pNote, `${pTop.potKind === "main" ? "윗잠" : "에디"} ${pTop.gradeName} · 1회 ${fmtNum(pTop.meso)} 메소 · 기대 ${fmtNum(pTop.expectedMeso)} 메소(좋아질 때까지)`);
});

test("카드: 표가 비면 요약 타일도 없고, 평균 손해가 1위면 warn 타일", () => {
  const html = inner(character({ item: [] }));
  assert.doesNotMatch(html, /class="kv"/);
  assert.match(html, /<h4>스타포스 다음 단계<\/h4><p class="muted">추천할 수 있는 장비가 없습니다/);
  assert.match(html, /<h4>심볼 다음 레벨<\/h4><p class="muted">추천할 수 있는 심볼이 없습니다/);
  // 잠재: 하나뿐인 장비가 평균 손해면 1위여도 warn, 기대 메소는 생략
  const real = { ...RULES, potential: POT_TABLES, potentialMeta: POT_META, hyperStat: HYPER };
  const shoe = potItem({ item_equipment_slot: "신발", item_equipment_part: "신발", item_name: "신발", potential_option_1: "INT +9%", potential_option_2: "INT +9%", potential_option_3: "STR +9%", potential_option_grade: "유니크" });
  const pot = upgradeInnerHtml(character({ item: [shoe] }), real, OPTS, EV, ID).split("<h4>잠재능력 재설정</h4>")[1].split("<h4>")[0];
  const [, tone, label, value, note] = tileHtml(pot);
  assert.equal(tone, "warn");
  assert.equal(label, "1위 신발 · 신발");
  assert.match(value, /^1억당 -\d/);
  assert.doesNotMatch(note, /기대/);
  assert.match(note, /^윗잠 \S+ · 1회 /);
});

// ---------- 부스탯이 둘인 직업 (주 LUK, 부 DEX·STR) ----------

const DUAL = { main: "LUK", sub: "DEX", sub2: "STR", atk: "공격력" };
const DUAL_STAT = {
  LUK: "30,000", DEX: "3,000", STR: "1,000", 공격력: "5,000", 데미지: "100", "보스 몬스터 데미지": "250", "크리티컬 데미지": "65",
  "방어율 무시": "92", "크리티컬 확률": "100",
  "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "4", "AP 배분 LUK": "999",
};
// 잠재·에디 %: LUK 9+6, DEX 6+6, STR 4+6, 공격력 9
const DUAL_POT = { potential_option_1: "LUK +9%", potential_option_2: "올스탯 +6%", potential_option_3: "DEX +6%",
  additional_potential_option_1: "STR +4%", additional_potential_option_2: "공격력 +9%", additional_potential_option_3: null };
const dualCharacter = (over = {}) => character({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 287, character_class: "듀얼블레이더" },
  stat: DUAL_STAT, ...over,
});
const dualItem = (slot, level, star, keys, over = {}) =>
  mage(slot, level, star, { starforce_option: Object.fromEntries(keys.map((k) => [k, 40])), ...over });
const DUAL_BASE = { main: 30000, sub: 3000, sub2: 1000, atk: 5000 };
// 방어율 0 에서 (4×LUK + DEX + STR) × 공격력 의 증가율
const dualGain = (main, sub, sub2, atk = DUAL_BASE.atk) =>
  (((4 * main + sub + sub2) * atk) / ((4 * 30000 + 3000 + 1000) * 5000) - 1) * 100;

test("부스탯 둘: statScale·baseState·starforceGain 은 STR 을 sub2 로 따로 센다", () => {
  assert.deepEqual(statScale([DUAL_POT], DUAL), { main: 15, sub: 12, sub2: 10, atk: 9 });
  assert.deepEqual(baseState(DUAL_STAT, DUAL), { ...DUAL_BASE, dmg: 100, boss: 250, crit: 65, ied: 92 });
  assert.match(baseState({ ...DUAL_STAT, STR: undefined }, DUAL).reason, /'STR'/);
  const gain = (keys) => starforceGain(dualItem("반지1", 160, 15, keys), DUAL, TABLE).delta;
  assert.deepEqual(gain(["str", "dex", "int", "luk"]), { main: 13, sub: 13, sub2: 13, atk: 10 });
  assert.deepEqual(gain(["dex", "luk"]), { main: 13, sub: 13, sub2: 0, atk: 10 });
  assert.deepEqual(gain(["str"]), { main: 0, sub: 0, sub2: 13, atk: 10 });
  assert.deepEqual(starforceGain(mage("모자", 200, 0), DUAL, TABLE).delta, { main: 2, sub: 2, sub2: 2, atk: 0 });
});

test("부스탯 둘: increasePct 는 DEX %와 STR %를 따로 곱한다", () => {
  const base = baseState(DUAL_STAT, DUAL);
  const scale = { main: 50, sub: 20, sub2: 10, atk: 9 };
  const got = increasePct(base, { main: 13, sub: 13, sub2: 13, atk: 10 }, scale, DMG);
  close(got, dualGain(30000 + 13 * 1.5, 3000 + 13 * 1.2, 1000 + 13 * 1.1, 5000 + 10 * 1.09));
  // 심볼처럼 주스탯만 있는 delta 는 부스탯을 건드리지 않는다
  close(increasePct(base, { main: 100 }, null, DMG), dualGain(30100, 3000, 1000));
});

test("단일 부스탯 직업의 job·base·scale·delta·효과·고정치에는 sub2 키가 없다", () => {
  const { job } = pickJob("아크메이지(불,독)", STAT);
  const delta = starforceGain(mage("모자", 200, 12), job, TABLE).delta;
  const flat = flatStatSources(character(), job);
  for (const obj of [job, baseState(STAT, job), statScale([DUAL_POT], job), delta, optionEffect("올스탯 +6%", job, 287), flat, flat.union, flat.ability]) {
    assert.equal(Object.keys(obj).some((k) => k.startsWith("sub2")), false, JSON.stringify(obj));
  }
});

test("부스탯 둘: optionEffect 는 STR·DEX 를 따로, 올스탯은 셋 모두, 레벨당 STR 줄", () => {
  const E = (name) => optionEffect(name, DUAL, 287);
  const pick = (v) => [v.mainPct, v.subPct, v.sub2Pct, v.mainFlat, v.subFlat, v.sub2Flat];
  assert.deepEqual(pick(E("STR +9%")), [0, 0, 9, 0, 0, 0]);
  assert.deepEqual(pick(E("DEX +9%")), [0, 9, 0, 0, 0, 0]);
  assert.deepEqual(pick(E("올스탯 +7%")), [7, 7, 7, 0, 0, 0]);
  assert.deepEqual(pick(E("올스탯 +20")), [0, 0, 0, 20, 20, 20]);
  assert.deepEqual(pick(E("STR +14")), [0, 0, 0, 0, 0, 14]);
  assert.deepEqual(pick(E("캐릭터 기준 9레벨 당 STR +2")), [0, 0, 0, 0, 0, 31 * 2]);
  assert.deepEqual(pick(E("INT +9%")), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(pick(E("없음")), [0, 0, 0, 0, 0, 0]);
});

const DUAL_ACCOUNT = { union_raider: { stats: ["STR, DEX, LUK 40 증가", "STR 80 증가", "DEX 60 증가", "ALLSTAT 50, 최대 HP 2500 증가", "STR 5% 증가"] } };
const DUAL_ABILITY = { lines: ["AP를 직접 투자한 LUK의 2% 만큼 STR 증가", "LUK 9 증가, DEX 5 증가"] };

test("부스탯 둘: 유니온·어빌리티 고정치는 STR 을 sub2 로 센다", () => {
  const c = dualCharacter({ ability: DUAL_ABILITY });
  const got = flatStatSources(c, DUAL, DUAL_ACCOUNT);
  assert.deepEqual(got.union, { main: 90, sub: 150, sub2: 170 });
  assert.deepEqual(got.ability, { main: 9, sub: 5, sub2: 19 });
  assert.deepEqual([got.main, got.sub, got.sub2], [99, 155, 189]);
  // 다른 월드의 유니온·account 없음은 0
  assert.deepEqual(flatStatSources(c, DUAL, { ...DUAL_ACCOUNT, world_name: "다른월드" }).union, { main: 0, sub: 0, sub2: 0 });
  assert.equal(flatStatSources(c, DUAL).sub2, 19);
  // potentialModel: B.sub2 = 하이퍼 STR 2레벨(60) + 고정치, A 는 STR % 로 따로 역산
  const hyper = { preset_no: 1, presets: [[{ stat_type: "STR", stat_level: 2, stat_increase: "" }]] };
  const model = potentialModel(dualCharacter({ ability: DUAL_ABILITY, hyper_stat: hyper }), DUAL, DUAL_BASE,
    { main: 15, sub: 12, sub2: 10, atk: 9 }, { hyperStat: HYPER }, DUAL_ACCOUNT);
  assert.equal(model.B.sub2, 249);
  close(model.A.sub2, (1000 - 249) / 1.1);
  close(model.A.sub, (3000 - 155) / 1.12);
  // STR 이 % 미적용 고정치 이하면 STR 을 알려 주는 reason
  assert.match(potentialModel(dualCharacter(), DUAL, { ...DUAL_BASE, sub2: 40 }, { main: 0, sub: 0, sub2: 0, atk: 0 }, {}, DUAL_ACCOUNT).reason,
    /STR 상태창 값 40/);
});

test("부스탯 둘: 잠재 재설정은 STR·DEX 줄을 각자의 % 로 계산한다", () => {
  const other = { item_equipment_slot: "신발", item_name: "다른템", item_level: 200, potential_option_1: "DEX +20%", potential_option_2: "STR +10%" };
  const gainOf = (line) => {
    const table = synth({ "main|legendary|6|200": [[[line, 1]], [[HP, 1]], [[HP, 1]]] });
    return potOf(dualCharacter({ item: [potItem(), other] }), { ...SYN, potential: table }).potential[0].gainPct;
  };
  close(gainOf("STR +10%"), dualGain(30000, 3000, (1000 / 1.1) * 1.2), 1e-9);
  close(gainOf("DEX +10%"), dualGain(30000, (3000 / 1.2) * 1.3, 1000), 1e-9);
  close(gainOf("올스탯 +10%"), dualGain(33000, (3000 / 1.2) * 1.3, (1000 / 1.1) * 1.2), 1e-9);
  close(gainOf("캐릭터 기준 9레벨 당 STR +2"), dualGain(30000, 3000, (1000 / 1.1 + 62) * 1.1), 1e-9);
  // 현재 줄의 STR 몫은 sub2 에서 빼고 새 DEX 줄은 sub 에 더한다
  const table = synth({ "main|legendary|6|200": [[["DEX +10%", 1]], [[HP, 1]], [[HP, 1]]] });
  const swapped = potOf(dualCharacter({ item: [potItem({ potential_option_1: "STR +10%" })] }), { ...SYN, potential: table }).potential[0];
  close(swapped.gainPct, dualGain(30000, 3000 * 1.1, 1000 / 1.1), 1e-9);
});

test("부스탯 둘: analyzeUpgrades 가 듀얼블레이더의 순위표를 돌려준다", () => {
  const items = [
    potItem({ starforce: "12", starforce_option: { dex: 30, luk: 30 }, base_attack: {}, etc_attack: {} }),
    dualItem("반지1", 160, 15, ["str", "dex", "int", "luk"], DUAL_POT),
  ];
  const a = potOf(dualCharacter({ item: items, symbol: [sym("아케인심볼 : 소멸의 여로", 19, 318, 372)] }));
  assert.equal(a.reason, undefined);
  assert.deepEqual(a.job, DUAL);
  assert.deepEqual(a.scale, { main: 15, sub: 12, sub2: 10, atk: 9 });
  assert.deepEqual(a.starforce.map((r) => r.rank), [1, 2]);
  const ring = a.starforce.find((r) => r.slot === "반지1");
  close(ring.gainPct, dualGain(30000 + 13 * 1.15, 3000 + 13 * 1.12, 1000 + 13 * 1.1, 5000 + 10 * 1.09));
  close(a.symbol[0].gainPct, dualGain(30100, 3000, 1000));
  assert.equal(a.potentialReason, null);
  assert.equal(a.potential.length, 1);
  assert.ok(a.potential[0].chance > 0 && a.potential[0].rank === 1);
  // AP 최댓값이 LUK 가 아니면 이유만
  assert.match(potOf(dualCharacter({ stat: { ...DUAL_STAT, "AP 배분 LUK": "4", "AP 배분 DEX": "999" } })).reason, /주스탯이 LUK/);
});

test("부스탯 둘: 잠재 재설정의 % 미적용 STR 고정치(하이퍼·유니온·어빌리티)에는 STR % 가 붙지 않는다", () => {
  const table = synth({ "main|legendary|6|200": [[["STR +10%", 1]], [[HP, 1]], [[HP, 1]]] });
  const gain = (over, account = null) =>
    analyzeUpgrades(dualCharacter({ item: [potItem()], ...over }), { ...SYN, potential: table }, OPTS, null, account).potential[0].gainPct;
  // 하이퍼 STR 2레벨(60)
  const hyper = { preset_no: 1, presets: [[{ stat_type: "STR", stat_level: 2, stat_increase: "" }]] };
  close(gain({ hyper_stat: hyper }), dualGain(30000, 3000, 1000 + 0.1 * (1000 - 60)), 1e-9);
  // 유니온 170 + 어빌리티 19
  close(gain({ ability: DUAL_ABILITY }, DUAL_ACCOUNT), dualGain(30000, 3000, 1000 + 0.1 * (1000 - 189)), 1e-9);
});

test("부스탯 둘: 잠재 재설정은 현재 줄의 STR 고정·레벨당 STR 몫을 빼고 새 줄을 더한다", () => {
  const other = { item_equipment_slot: "신발", item_name: "다른템", item_level: 200, potential_option_1: "STR +10%" };
  const gain = (current, offered) => {
    const table = synth({ "main|legendary|6|200": [[[offered, 1]], [[HP, 1]], [[HP, 1]]] });
    const c = dualCharacter({ item: [potItem({ potential_option_1: current }), other] });
    return potOf(c, { ...SYN, potential: table }).potential[0].gainPct;
  };
  // STR % 10: STR' = (1000 / 1.1 − 현재 고정 + 새 고정) × 1.1
  close(gain("STR +14", "STR +20"), dualGain(30000, 3000, 1000 + (20 - 14) * 1.1), 1e-9);
  close(gain("캐릭터 기준 9레벨 당 STR +2", "STR +100"), dualGain(30000, 3000, 1000 + (100 - 62) * 1.1), 1e-9);
});
