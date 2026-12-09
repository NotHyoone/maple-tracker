import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bracketOf, statPerStar, starStep, starforceGain, symbolStat, symbolGain, statScale, baseState, increasePct,
  efficiencyOf, rankUpgrades, analyzeUpgrades,
} from "../web/js/calc/upgrade.js";
import { pickJob, damageFactor } from "../web/js/calc/hyperstat.js";
import { expected } from "../web/js/calc/starforce.js";
import {
  normalizeOpts, loadOpts, saveOpts, upgradeInnerHtml, upgradeCardHtml, bindUpgrade,
} from "../web/js/upgrade.js";
import { characterPane } from "../web/js/render.js";
import { load, save } from "../web/js/store.js";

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
  assert.equal(TABLE.source, "넥슨 Open API item_starforce_option 실측, 2026-12-09, 3캐릭터 장비로 누적값 일치 확인");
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

test("미확인: 19성 이상 방어구, 150 구간 16성, 200 구간 방어구 공마, 16성 이상 무기·장갑, 250 구간", () => {
  const reasonOf = (item, job = MAGE) => starforceGain(item, job, TABLE).reason;
  assert.match(reasonOf(mage("귀고리", 160, 18, { starforce_option: { int: 79, luk: 79 } })), /160 구간\) 19성의 스탯/);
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
  assert.deepEqual(normalizeOpts(undefined), { safeguard: [], mvp: 0, pcroom: false, includeZero: false });
  assert.deepEqual(normalizeOpts({ safeguard: [17, "15", 99, 15], mvp: "0.05", pcroom: true, includeZero: true }),
    { safeguard: [15, 17], mvp: 0.05, pcroom: true, includeZero: true });
  // 예전 defense 키는 무시한다
  assert.deepEqual(normalizeOpts({ defense: 150, mvp: 0.1 }), { safeguard: [], mvp: 0.1, pcroom: false, includeZero: false });
  assert.equal("defense" in normalizeOpts({ defense: 150 }), false);
  assert.equal(normalizeOpts({ mvp: 0.2 }).mvp, 0);
  assert.equal(normalizeOpts({ mvp: "x" }).mvp, 0);
  assert.deepEqual(normalizeOpts({ safeguard: "15" }).safeguard, []);
  assert.equal(normalizeOpts({ pcroom: "yes", includeZero: 1 }).pcroom, false);

  const storage = mockStorage(t);
  assert.deepEqual(loadOpts(), normalizeOpts(null));
  saveOpts({ defense: 150, safeguard: [16], mvp: 0.03, pcroom: true, includeZero: false });
  assert.deepEqual(loadOpts(), { safeguard: [16], mvp: 0.03, pcroom: true, includeZero: false });
  assert.ok(storage.getItem("maple-tracker:upgrade:opts"));
  // 예전 버전이 저장해 둔 값에 defense 가 남아 있어도 무시한다
  storage.setItem("maple-tracker:upgrade:opts", JSON.stringify({ defense: 700, safeguard: [15], mvp: 0.05, pcroom: false, includeZero: true }));
  assert.deepEqual(loadOpts(), { safeguard: [15], mvp: 0.05, pcroom: false, includeZero: true });
  storage.setItem("maple-tracker:upgrade:opts", "{깨짐");
  assert.deepEqual(loadOpts(), normalizeOpts(null));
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
  assert.match(open, /<table/);
  assert.match(open, /스타포스 다음 단계/);
  assert.equal(upgradeCardHtml({ id: ID, charKey: "c0", c, rules: null }), "");
  assert.equal(upgradeCardHtml({ id: ID, charKey: "c0", c, rules: { ...RULES, starforceStats: undefined } }), "");
  assert.equal(upgradeInnerHtml(c, null, null, null, ID), "");
});

test("카드: 저장한 옵션이 입력에 반영되고 계산에도 쓰인다", () => {
  const c = character({ item: [mage("귀고리", 160, 15, { item_name: "귀", starforce_option: { int: 40, luk: 40 } })] });
  const opts = { safeguard: [15, 17], mvp: 0.05, pcroom: true, includeZero: true };
  const html = inner(c, opts);
  assert.doesNotMatch(html, /defense|방어율 <input/);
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
  assert.doesNotMatch(html, /<img|<script|<i>|<b>지역|<u>|<s>/);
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
  // 하이퍼스탯 카드 뒤, 내실 카드 앞
  const c2 = { ...c, hyper_stat: { preset_no: 1, presets: [[{ stat_type: "INT", stat_level: 1, stat_increase: "" }], [], []] }, propensity: { charisma: 1 } };
  const full = characterPane(c2, null, new Map(), 0, "c0", null, null, RULES, null);
  assert.ok(full.indexOf("하이퍼스탯") < full.indexOf("강화 효율") && full.indexOf("강화 효율") < full.indexOf("내실"));
  // 진행 중 이벤트는 열 때 자동 반영된다
  save(`fold:char:테스트:upgrade`, true);
  const ev = [{ title: "썬데이 메이플", text: "스타포스 강화 비용 30% 할인", date_event_start: "2026-12-01T00:00+09:00", date_event_end: "2026-12-31T00:00+09:00" }];
  const open = characterPane(c, null, new Map(), Date.parse("2026-12-09T12:00:00+09:00"), "c0", null, null, RULES, ev);
  assert.match(open, /진행 중 스타포스 이벤트 반영: 썬데이 메이플/);
  const out = characterPane(c, null, new Map(), Date.parse("2027-02-01T12:00:00+09:00"), "c0", null, null, RULES, ev);
  assert.match(out, /진행 중인 스타포스 이벤트가 없어/);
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
  assert.deepEqual(root.listeners.map((l) => l.type).sort(), ["change", "toggle"]);
  bindUpgrade(root, chars, RULES, []);
  bindUpgrade(root, chars, RULES, []);
  assert.equal(root.listeners.length, 2);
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
  assert.deepEqual(loadOpts(), { safeguard: [15, 17], mvp: 0.1, pcroom: true, includeZero: true });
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
