import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  UNSUPPORTED_CLASSES, DUAL_SUB_CLASSES, relevantStats, pickJob, effectAt, cumulativeCost, nextCost, parseLevels, pointsInfo,
  baseWithoutHyper, applyLevels, damageFactor, efficiencyTable, optimize,
} from "../web/js/calc/hyperstat.js";

const R = JSON.parse(readFileSync(new URL("../web/rules/hyperstat.json", import.meta.url)));
const row = (stat_type, stat_level, extra = {}) => ({ stat_type, stat_level, stat_increase: "", ...extra });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)), `${msg ?? ""} ${a} vs ${b}`);

// 실측 캐릭터(Lv.287) 프리셋
const PRESET = [
  row("INT", 5), row("LUK", 1), row("크리티컬 확률", 3), row("크리티컬 데미지", 13),
  row("방어율 무시", 11), row("데미지", 13), row("보스 몬스터 공격 시 데미지 증가", 14), row("공격력/마력", 8),
];
const INT_JOB = { main: "INT", sub: "LUK", atk: "마력" };
const STAT = {
  INT: "41474", LUK: "9,876", 마력: "3,456", 데미지: "120.5", "보스 몬스터 데미지": "251", "크리티컬 데미지": "63.5",
  "방어율 무시": "92.25", "크리티컬 확률": "100",
  "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "999", "AP 배분 LUK": "4",
};
const BASE = { main: 20000, sub: 3000, atk: 3000, dmg: 100, boss: 200, crit: 50, ied: 80, critRate: 100 };

test("수치표: 레벨당 비용과 누적 비용", () => {
  assert.equal(R.max_level, 15);
  assert.equal(R.cost.length, 15);
  assert.deepEqual([1, 2, 3, 4, 5, 15].map((l) => cumulativeCost(R, l)), [1, 3, 7, 15, 25, 550]);
  assert.equal(cumulativeCost(R, 0), 0);
  assert.equal(nextCost(R, 0), 1);
  assert.equal(nextCost(R, 14), 110);
  assert.equal(nextCost(R, 15), null);
});

test("수치표: 효과가 메코어 실측과 일치", () => {
  const cases = [
    ["보스 몬스터 공격 시 데미지 증가", 14, 51], ["방어율 무시", 11, 33], ["데미지", 13, 39], ["크리티컬 데미지", 13, 13],
    ["공격력/마력", 8, 24], ["INT", 5, 150], ["크리티컬 확률", 3, 3], ["크리티컬 확률", 9, 13],
  ];
  for (const [type, lv, want] of cases) assert.equal(effectAt(R, type, lv), want, `${type} Lv${lv}`);
  assert.equal(effectAt(R, "크리티컬 확률", 15), 5 + 20);
  assert.equal(effectAt(R, "보스 몬스터 공격 시 데미지 증가", 15), 15 + 40);
});

test("effectAt: 데미지 무관·모르는 스탯은 0, 레벨은 0~15로 자름", () => {
  for (const type of ["HP", "MP", "DF/TF/PP", "상태 이상 내성", "획득 경험치", "아케인포스", "일반 몬스터 공격 시 데미지 증가", "없는스탯", undefined, null]) {
    assert.equal(effectAt(R, type, 10), 0, String(type));
  }
  assert.equal(effectAt(R, "데미지", 0), 0);
  assert.equal(effectAt(R, "데미지", -3), 0);
  assert.equal(effectAt(R, "데미지", 99), 45);
  assert.equal(effectAt(R, "데미지", "13"), 39);
  assert.equal(effectAt(R, "데미지", "abc"), 0);
  assert.equal(effectAt(R, "데미지", 2.9), 6);
  assert.equal(effectAt(null, "데미지", 5), 0);
});

test("cumulativeCost·nextCost: 범위 밖·숫자 아님", () => {
  assert.equal(cumulativeCost(R, 99), 550);
  assert.equal(cumulativeCost(R, -1), 0);
  assert.equal(cumulativeCost(R, "x"), 0);
  assert.equal(nextCost(R, 99), null);
  assert.equal(nextCost(R, -5), 1);
  assert.equal(nextCost(R, undefined), 1);
});

test("parseLevels: 정수화·상한·무시 규칙", () => {
  const rows = [
    row("INT", "5"), row("LUK", 3.9), row("데미지", 99), row("방어율 무시", 0), row("크리티컬 데미지", -2),
    row("보스 몬스터 공격 시 데미지 증가", "abc"), row("공격력/마력", null), row("", 4), { stat_level: 4 }, null,
    row("HP", 2), row("HP", 6),
  ];
  assert.deepEqual(parseLevels(rows, R), { INT: 5, LUK: 3, 데미지: 15, HP: 6 });
  for (const empty of [[], null, undefined, "x", {}]) assert.deepEqual(parseLevels(empty, R), {});
});

test("pointsInfo: 실측 프리셋은 수치표로 사용 1448, 남은 18이면 총 1466", () => {
  assert.deepEqual(pointsInfo(PRESET, 18, R), { used: 1448, remain: 18, total: 1466 });
  assert.deepEqual(pointsInfo(PRESET, "18", R), { used: 1448, remain: 18, total: 1466 });
  // Lv.287 총 포인트 = Σ_{lv=140}^{287}(3+⌊(lv−140)/10⌋)
  let sum = 0;
  for (let lv = 140; lv <= 287; lv++) sum += 3 + Math.floor((lv - 140) / 10);
  assert.equal(sum, 1466);
});

test("pointsInfo: stat_point 가 있어도 수치표 기준 (일치하면 같은 값, 다르면 수치표)", () => {
  // 일치: INT5=25, LUK1=1
  const match = [row("INT", 5, { stat_point: 25 }), row("LUK", 1, { stat_point: "1" })];
  assert.deepEqual(pointsInfo(match, 4, R), { used: 26, remain: 4, total: 30 });
  // 불일치: stat_point 합(32)이 아니라 수치표(26)
  const mismatch = [row("INT", 5, { stat_point: 30 }), row("LUK", 1, { stat_point: "2" })];
  assert.deepEqual(pointsInfo(mismatch, 4, R), { used: 26, remain: 4, total: 30 });
  // 일부 행에 없거나 숫자가 아니어도, 전부 0 이어도 수치표
  assert.equal(pointsInfo(match.map((r, i) => (i === 1 ? { ...r, stat_point: "abc" } : r)), 0, R).used, 26);
  assert.equal(pointsInfo(match.map((r) => ({ ...r, stat_point: 0 })), 0, R).used, 26);
  assert.equal(pointsInfo(PRESET.map((r) => ({ ...r, stat_point: 1 })), 18, R).used, 1448);
});

test("pointsInfo: remain 이 숫자가 아니면 remain·total 은 null", () => {
  for (const bad of [null, undefined, "", "abc", NaN, -1]) {
    assert.deepEqual(pointsInfo(PRESET, bad, R), { used: 1448, remain: null, total: null }, String(bad));
  }
  assert.deepEqual(pointsInfo(PRESET, 0, R), { used: 1448, remain: 0, total: 1448 });
});

test("pointsInfo: 빈 프리셋·null", () => {
  for (const empty of [[], null, undefined]) assert.deepEqual(pointsInfo(empty, 5, R), { used: 0, remain: 5, total: 5 });
  assert.deepEqual(pointsInfo(null, null, R), { used: 0, remain: null, total: null });
});

test("pickJob: 주스탯과 부스탯·공격 스탯", () => {
  const ap = (s, d, i, l) => ({ "AP 배분 STR": s, "AP 배분 DEX": d, "AP 배분 INT": i, "AP 배분 LUK": l });
  assert.deepEqual(pickJob("아크메이지(불,독)", ap("4", "4", "999", "4")), { job: { main: "INT", sub: "LUK", atk: "마력" } });
  assert.deepEqual(pickJob("보우마스터", ap("4", "999", "4", "4")), { job: { main: "DEX", sub: "STR", atk: "공격력" } });
  assert.deepEqual(pickJob("히어로", ap("999", "4", "4", "4")), { job: { main: "STR", sub: "DEX", atk: "공격력" } });
  assert.deepEqual(pickJob("나이트로드", ap("4", "4", "4", "1,000")), { job: { main: "LUK", sub: "DEX", atk: "공격력" } });
});

test("pickJob: 미지원 직업(공백 무시)·AP 동률·AP 없음", () => {
  const ap = { "AP 배분 STR": "4", "AP 배분 DEX": "999", "AP 배분 INT": "4", "AP 배분 LUK": "4" };
  assert.equal(pickJob("제논", ap).reason, UNSUPPORTED_CLASSES.제논);
  assert.equal(pickJob(" 데몬 어벤져 ", ap).reason, UNSUPPORTED_CLASSES.데몬어벤져);
  assert.deepEqual(Object.keys(UNSUPPORTED_CLASSES), ["제논", "데몬어벤져"]);
  assert.match(pickJob("보우마스터", { ...ap, "AP 배분 STR": "999" }).reason, /AP 배분/);
  assert.match(pickJob("보우마스터", { "AP 배분 STR": "0", "AP 배분 DEX": "0", "AP 배분 INT": "0", "AP 배분 LUK": "0" }).reason, /AP 배분/);
  assert.match(pickJob("보우마스터", { "AP 배분 DEX": "abc" }).reason, /AP 배분/);
  assert.ok(pickJob("보우마스터", {}).reason);
  assert.ok(pickJob("보우마스터", null).reason);
  assert.ok(pickJob(undefined, undefined).reason);
});

test("baseWithoutHyper: 하이퍼 기여분을 뺀다 (방무는 곱연산)", () => {
  const levels = parseLevels(PRESET, R);
  const base = baseWithoutHyper(STAT, levels, INT_JOB, R);
  assert.equal(base.reason, undefined);
  assert.equal(base.main, 41474 - 150);
  assert.equal(base.sub, 9876 - 30);
  assert.equal(base.atk, 3456 - 24);
  near(base.dmg, 120.5 - 39);
  near(base.boss, 251 - 51);
  near(base.crit, 63.5 - 13);
  assert.equal(base.critRate, 100 - 3);
  near(base.ied, 100 * (1 - (1 - 0.9225) / (1 - 0.33)));
  // 하이퍼 없으면 상태창 그대로
  const plain = baseWithoutHyper(STAT, {}, INT_JOB, R);
  assert.equal(plain.main, 41474);
  near(plain.ied, 92.25);
});

test("baseWithoutHyper → applyLevels 왕복이 상태창으로 돌아온다", () => {
  const levels = parseLevels(PRESET, R);
  const base = baseWithoutHyper(STAT, levels, INT_JOB, R);
  const back = applyLevels(base, levels, INT_JOB, R);
  near(back.main, 41474); near(back.sub, 9876); near(back.atk, 3456);
  near(back.dmg, 120.5); near(back.boss, 251); near(back.crit, 63.5); near(back.ied, 92.25); near(back.critRate, 100);
  // 하이퍼 방무 15레벨(45%)에서도
  const high = { "방어율 무시": 15 };
  const b2 = baseWithoutHyper(STAT, high, INT_JOB, R);
  near(applyLevels(b2, high, INT_JOB, R).ied, 92.25);
  // 방무는 단순 합이 아니라 곱연산: 80% + 33% → 86.6%
  near(applyLevels({ ...BASE, ied: 80 }, { "방어율 무시": 11 }, INT_JOB, R).ied, 86.6);
});

test("baseWithoutHyper: 항목 없음·숫자 아님·입력 없음 → reason", () => {
  for (const key of ["INT", "LUK", "마력", "데미지", "보스 몬스터 데미지", "크리티컬 데미지", "방어율 무시", "크리티컬 확률"]) {
    assert.match(baseWithoutHyper({ ...STAT, [key]: undefined }, {}, INT_JOB, R).reason, new RegExp(key), key);
    assert.match(baseWithoutHyper({ ...STAT, [key]: "abc" }, {}, INT_JOB, R).reason, new RegExp(key), key);
    assert.match(baseWithoutHyper({ ...STAT, [key]: "" }, {}, INT_JOB, R).reason, new RegExp(key), key);
  }
  for (const bad of [null, undefined, {}]) assert.ok(baseWithoutHyper(bad, {}, INT_JOB, R).reason);
  assert.ok(baseWithoutHyper(STAT, {}, null, R).reason);
  assert.ok(baseWithoutHyper(STAT, null, INT_JOB, R).main > 0);
});

test("applyLevels: 입력이 없거나 reason 이면 reason", () => {
  assert.ok(applyLevels(null, {}, INT_JOB, R).reason);
  assert.equal(applyLevels({ reason: "x" }, {}, INT_JOB, R).reason, "x");
  assert.ok(applyLevels(BASE, {}, null, R).reason);
  assert.deepEqual(applyLevels(BASE, null, INT_JOB, R), BASE);
});

test("damageFactor: 식 그대로 계산, 방어율 항은 0으로 자름", () => {
  const s = { main: 1000, sub: 100, atk: 50, dmg: 10, boss: 20, crit: 5, ied: 50, critRate: 0 };
  assert.equal(damageFactor(s, {}), 0); // 1 − 3×0.5 < 0 → 0으로 자름
  near(damageFactor(s, { defense: 100 }), 4100 * 50 * 130 * 140 * 0.5);
  near(damageFactor({ ...s, ied: 90 }, undefined), 4100 * 50 * 130 * 140 * (1 - 3 * 0.1));
  near(damageFactor({ ...s, ied: 90 }, { defense: "abc" }), 4100 * 50 * 130 * 140 * 0.7);
  for (const bad of [null, undefined, { reason: "x" }]) assert.equal(damageFactor(bad, {}), 0);
});

test("efficiencyTable: 증가율 = 다음 레벨 적용 전후 비, perPoint = gainPct / nextCost", () => {
  const levels = { INT: 5, 데미지: 15, "방어율 무시": 3 };
  const t = efficiencyTable(BASE, levels, INT_JOB, R, { defense: 300 });
  const by = Object.fromEntries(t.map((r) => [r.statType, r]));
  // 직업과 무관한 주스탯·데미지 무관 스탯은 없음
  assert.deepEqual(Object.keys(by).sort(), ["INT", "LUK", "공격력/마력", "데미지", "방어율 무시", "보스 몬스터 공격 시 데미지 증가", "크리티컬 데미지", "크리티컬 확률"].sort());
  const f0 = damageFactor(applyLevels(BASE, levels, INT_JOB, R), { defense: 300 });
  const f1 = damageFactor(applyLevels(BASE, { ...levels, INT: 6 }, INT_JOB, R), { defense: 300 });
  near(by.INT.gainPct, (f1 / f0 - 1) * 100);
  assert.equal(by.INT.level, 5);
  assert.equal(by.INT.nextCost, 15);
  near(by.INT.perPoint, by.INT.gainPct / 15);
  for (const r of t.filter((x) => x.nextCost != null)) near(r.perPoint, r.gainPct / r.nextCost, r.statType);
  // 15레벨은 null
  assert.deepEqual(by["데미지"], { statType: "데미지", level: 15, nextCost: null, gainPct: null, perPoint: null });
  // 크확은 식에 없어 0
  assert.equal(by["크리티컬 확률"].gainPct, 0);
  assert.equal(by["크리티컬 확률"].perPoint, 0);
  assert.equal(by["크리티컬 확률"].nextCost, 1);
  assert.ok(by["공격력/마력"].gainPct > 0);
});

test("efficiencyTable: 데미지 지표가 0(방어율을 못 뚫음)이면 증가율 대신 돌파 정보", () => {
  // 방무 72.89%, 방어율 380: (1 − 3.8×0.2711) < 0 → 지표 0. 방무 1레벨(+3%)이면 뚫는다
  const blocked = { ...BASE, ied: 72.89 };
  const opts = { defense: 380 };
  assert.equal(damageFactor(applyLevels(blocked, {}, INT_JOB, R), opts), 0);
  const by = Object.fromEntries(efficiencyTable(blocked, {}, INT_JOB, R, opts).map((r) => [r.statType, r]));
  assert.deepEqual(by["방어율 무시"], { statType: "방어율 무시", level: 0, nextCost: 1, gainPct: null, perPoint: null, unlockLevel: 1, unlockCost: 1, unlocks: true });
  // 다른 스탯은 올려도 방어율 항이 그대로라 못 뚫는다
  assert.deepEqual(by["데미지"], { statType: "데미지", level: 0, nextCost: 1, gainPct: null, perPoint: null, unlockLevel: null, unlockCost: null, unlocks: false });
  assert.equal(by.INT.unlockLevel, null);
  // 크확은 식에 없어 그대로 0이고 돌파 필드가 붙지 않는다
  assert.deepEqual(by["크리티컬 확률"], { statType: "크리티컬 확률", level: 0, nextCost: 1, gainPct: 0, perPoint: 0 });
  // 뚫고 있으면 돌파 필드가 없다
  const normal = efficiencyTable(BASE, {}, INT_JOB, R, { defense: 300 });
  for (const r of normal) assert.equal("unlockLevel" in r || "unlocks" in r, false, r.statType);
});

test("efficiencyTable: 방무 여러 레벨이 필요하면 최소 레벨과 누적 비용", () => {
  // 방무 60%, 방어율 300: 1 − 3×0.4×(1−H/100) > 0 ⇔ H > 16.67% → 방무 Lv6 (18%). Lv5 (15%)까지는 지표 0
  const base = { ...BASE, ied: 60 };
  const opts = { defense: 300 };
  const factorAt = (lv) => damageFactor(applyLevels(base, { "방어율 무시": lv }, INT_JOB, R), opts);
  assert.equal(factorAt(1), 0);
  assert.equal(factorAt(5), 0);
  assert.ok(factorAt(6) > 0);
  const row = (levels) => efficiencyTable(base, levels, INT_JOB, R, opts).find((r) => r.statType === "방어율 무시");
  assert.deepEqual(row({}), { statType: "방어율 무시", level: 0, nextCost: 1, gainPct: null, perPoint: null, unlockLevel: 6, unlockCost: 40, unlocks: true });
  // 이미 4레벨이면 현재 레벨(누적 15)에서 6레벨(누적 40)까지
  assert.deepEqual([row({ "방어율 무시": 4 }).unlockLevel, row({ "방어율 무시": 4 }).unlockCost], [6, 25]);
  // 5레벨이면 다음 1레벨(비용 15)로 돌파
  assert.deepEqual([row({ "방어율 무시": 5 }).unlockLevel, row({ "방어율 무시": 5 }).unlockCost], [6, 15]);
  // 6레벨부터는 뚫고 있어 일반 행(증가율 있음)
  assert.equal(row({ "방어율 무시": 6 }).unlocks, undefined);
  assert.ok(row({ "방어율 무시": 6 }).gainPct > 0);
});

test("efficiencyTable: 한 스탯으로 돌파할 수 없으면 unlockLevel·unlockCost 는 null", () => {
  const base = { ...BASE, ied: 50 };
  const rows = efficiencyTable(base, {}, INT_JOB, R, { defense: 1000 }); // 방무 45%를 더해도 1 − 10×0.5×0.55 < 0
  assert.equal(damageFactor(applyLevels(base, { "방어율 무시": 15 }, INT_JOB, R), { defense: 1000 }), 0);
  for (const r of rows.filter((x) => x.statType !== "크리티컬 확률")) {
    assert.equal(r.unlockLevel, null, r.statType);
    assert.equal(r.unlockCost, null, r.statType);
    assert.equal(r.unlocks, false, r.statType);
    assert.equal(r.gainPct, null);
  }
});

test("efficiencyTable: 못 뚫는 상태의 15레벨 행은 null 필드만, 크확 15레벨은 돌파 필드 없음", () => {
  const base = { ...BASE, ied: 50 };
  const levels = { "방어율 무시": 15, "크리티컬 확률": 15 };
  const rows = efficiencyTable(base, levels, INT_JOB, R, { defense: 1000 });
  assert.deepEqual(rows.find((r) => r.statType === "방어율 무시"),
    { statType: "방어율 무시", level: 15, nextCost: null, gainPct: null, perPoint: null, unlockLevel: null, unlockCost: null, unlocks: false });
  assert.deepEqual(rows.find((r) => r.statType === "크리티컬 확률"),
    { statType: "크리티컬 확률", level: 15, nextCost: null, gainPct: null, perPoint: null });
});

test("baseWithoutHyper: 곱 항이 0 이하가 되면(상태창과 하이퍼가 어긋남) 항목을 알려 주는 reason", () => {
  const levels = { INT: 15, 데미지: 15, "크리티컬 데미지": 15, "공격력/마력": 15, "보스 몬스터 공격 시 데미지 증가": 15 };
  // 상태창 INT 400 < 하이퍼 INT 450 → 4×주스탯+부스탯 < 0
  let r = baseWithoutHyper({ ...STAT, INT: "400", LUK: "10" }, levels, INT_JOB, R);
  assert.match(r.reason, /상태창과 하이퍼스탯 값이 맞지 않아 계산할 수 없음 \(항목: 4×주스탯\+부스탯\)/);
  // 마력 0 이하, 데미지 합 0 이하, 크뎀 합 0 이하
  r = baseWithoutHyper({ ...STAT, 마력: "45" }, levels, INT_JOB, R);
  assert.match(r.reason, /항목: 마력\)/);
  r = baseWithoutHyper({ ...STAT, 데미지: "45", "보스 몬스터 데미지": "55" }, levels, INT_JOB, R); // 하이퍼를 빼면 둘 다 0 → 100 > 0
  assert.equal(r.reason, undefined);
  r = baseWithoutHyper({ ...STAT, 데미지: "0", "보스 몬스터 데미지": "0" }, { 데미지: 15, "보스 몬스터 공격 시 데미지 증가": 15 }, INT_JOB, R);
  assert.match(r.reason, /항목: 100\+데미지\+보공\)/); // 100 − 45 − 55 = 0
  r = baseWithoutHyper({ ...STAT, "크리티컬 데미지": "-135" }, {}, INT_JOB, R);
  assert.match(r.reason, /항목: 135\+크뎀\)/);
  // 여러 항목이면 모두 나열, 직업이 STR 계열이면 공격력
  r = baseWithoutHyper({ ...STAT, 마력: "0", "크리티컬 데미지": "-200" }, {}, INT_JOB, R);
  assert.match(r.reason, /항목: 마력, 135\+크뎀\)/);
  const str = { main: "STR", sub: "DEX", atk: "공격력" };
  r = baseWithoutHyper({ ...STAT, STR: "100", DEX: "50", 공격력: "0" }, {}, str, R);
  assert.match(r.reason, /항목: 공격력\)/);
  // 경계: 정확히 0이면 reason, 양수 최소는 통과
  assert.ok(baseWithoutHyper({ ...STAT, 마력: "0" }, {}, INT_JOB, R).reason);
  assert.equal(baseWithoutHyper({ ...STAT, 마력: "1" }, {}, INT_JOB, R).reason, undefined);
});

test("efficiencyTable: 빈 입력", () => {
  assert.deepEqual(efficiencyTable(null, {}, INT_JOB, R), []);
  assert.deepEqual(efficiencyTable({ reason: "x" }, {}, INT_JOB, R), []);
  assert.deepEqual(efficiencyTable(BASE, {}, null, R), []);
  assert.equal(efficiencyTable(BASE, null, INT_JOB, R).length, 8);
  assert.deepEqual(efficiencyTable(BASE, {}, INT_JOB, null), []);
});

/** 전수 탐색: 크확을 뺀 7개(부스탯이 둘이면 8개) 스탯의 모든 레벨 조합 (비용이 예산 이하) 중 최대 factor */
function bruteForce(base, job, budget, defense, fixed = {}) {
  const types = [job.main, job.sub, ...(job.sub2 ? [job.sub2] : []), "공격력/마력", "데미지", "보스 몬스터 공격 시 데미지 증가", "크리티컬 데미지", "방어율 무시"];
  let best = -1;
  const levels = { ...fixed };
  const go = (i, left) => {
    if (i === types.length) {
      best = Math.max(best, damageFactor(applyLevels(base, levels, job, R), { defense }));
      return;
    }
    if (Object.hasOwn(fixed, types[i])) return go(i + 1, left);
    for (let lv = 0; lv <= 15; lv++) {
      const c = cumulativeCost(R, lv);
      if (c > left) break;
      levels[types[i]] = lv;
      go(i + 1, left - c);
    }
    delete levels[types[i]];
  };
  go(0, budget);
  return best;
}

test("optimize: 작은 예산에서 전수 탐색과 같은 factor", () => {
  for (const budget of [0, 1, 7, 30, 42]) {
    const res = optimize(BASE, INT_JOB, R, { budget, defense: 300, reserveCrit: false });
    assert.equal(res.reason, undefined);
    assert.ok(res.used <= budget, `used ${res.used} <= ${budget}`);
    near(res.factor, bruteForce(BASE, INT_JOB, budget, 300), `budget ${budget}`);
    // 보고된 used 는 levels 의 실제 비용과 같다
    const cost = Object.values(res.levels).reduce((a, lv) => a + cumulativeCost(R, lv), 0);
    assert.equal(res.used, cost);
    for (const lv of Object.values(res.levels)) assert.ok(lv > 0);
  }
});

test("optimize: 방어율이 달라도, 주스탯이 다른 직업이어도 전수 탐색과 일치", () => {
  const dex = { main: "DEX", sub: "STR", atk: "공격력" };
  for (const defense of [0, 100, 380]) {
    const res = optimize({ ...BASE, ied: 70 }, dex, R, { budget: 36, defense, reserveCrit: false });
    near(res.factor, bruteForce({ ...BASE, ied: 70 }, dex, 36, defense), `defense ${defense}`);
  }
});

test("optimize: fixed 는 그 레벨로 두고 포인트를 먼저 뺀다", () => {
  const fixed = { "공격력/마력": 2, HP: 3, 데미지: 0 };
  const res = optimize(BASE, INT_JOB, R, { budget: 40, defense: 300, reserveCrit: false, fixed });
  assert.equal(res.levels["공격력/마력"], 2);
  assert.equal(res.levels.HP, 3);
  assert.equal(res.levels["데미지"], undefined);
  assert.ok(res.used <= 40);
  near(res.factor, bruteForce(BASE, INT_JOB, 40 - 3 - 7, 300, { "공격력/마력": 2, 데미지: 0 }) , "fixed");
});

test("optimize: 고정 비용이 예산을 넘으면 reason", () => {
  const r = optimize(BASE, INT_JOB, R, { budget: 100, fixed: { HP: 15 } });
  assert.match(r.reason, /550/);
  assert.equal(r.levels, undefined);
  assert.equal(optimize(BASE, INT_JOB, R, { budget: 550, fixed: { HP: 15 }, reserveCrit: false }).used, 550);
});

test("optimize: 크확 예약은 100% 가 되는 최소 레벨, 15로도 안 되면 15", () => {
  // 기준 크확 95 → +5 필요 → Lv5 (포인트 25)
  const res = optimize({ ...BASE, critRate: 95 }, INT_JOB, R, { budget: 100, defense: 300 });
  assert.equal(res.levels["크리티컬 확률"], 5);
  assert.ok(res.used <= 100);
  // 기준 크확 91 → +9 필요: Lv5=5, Lv6=7, Lv7=9 → Lv7
  assert.equal(optimize({ ...BASE, critRate: 91 }, INT_JOB, R, { budget: 200 }).levels["크리티컬 확률"], 7);
  // 25로도 모자라면 15
  assert.equal(optimize({ ...BASE, critRate: 50 }, INT_JOB, R, { budget: 600 }).levels["크리티컬 확률"], 15);
  // 이미 100 이상이거나 reserveCrit=false 면 0레벨(생략)
  assert.equal(optimize(BASE, INT_JOB, R, { budget: 100 }).levels["크리티컬 확률"], undefined);
  assert.equal(optimize({ ...BASE, critRate: 90 }, INT_JOB, R, { budget: 100, reserveCrit: false }).levels["크리티컬 확률"], undefined);
  // 예약 후 나머지로 전수 탐색과 같은 값 (크확 Lv5 = 25포인트)
  const small = optimize({ ...BASE, critRate: 95 }, INT_JOB, R, { budget: 55 });
  near(small.factor, bruteForce({ ...BASE, critRate: 95 }, INT_JOB, 30, 300, { "크리티컬 확률": 5 }));
  assert.equal(small.used <= 55, true);
});

test("optimize: 크확 예약이 예산을 넘으면 reason, fixed 크확이 예약보다 우선", () => {
  assert.match(optimize({ ...BASE, critRate: 50 }, INT_JOB, R, { budget: 100 }).reason, /크리티컬 확률/);
  const r = optimize({ ...BASE, critRate: 95 }, INT_JOB, R, { budget: 100, fixed: { "크리티컬 확률": 2 } });
  assert.equal(r.levels["크리티컬 확률"], 2);
});

test("optimize: 실제 규모(예산 1500·2000)가 빠르게 끝나고 예산을 지킨다", () => {
  const t0 = Date.now();
  for (const budget of [1500, 2000]) {
    const res = optimize({ ...BASE, critRate: 92 }, INT_JOB, R, { budget });
    assert.ok(res.used <= budget);
    assert.ok(res.factor > 0);
    for (const lv of Object.values(res.levels)) assert.ok(lv >= 0 && lv <= 15);
  }
  assert.ok(Date.now() - t0 < 5000, "느림");
  // 예산이 모자라지 않으면 모든 데미지 스탯을 15로 채움 (필요 포인트 6×550 + 크확)
  const rich = optimize({ ...BASE, critRate: 92 }, INT_JOB, R, { budget: 5000 });
  assert.equal(rich.levels["데미지"], 15);
  assert.equal(rich.levels["방어율 무시"], 15);
  assert.equal(rich.levels.INT, 15);
  assert.equal(rich.levels.LUK, 15);
});

test("optimize: 동률이면 포인트를 덜 쓴다 (효과 없는 스탯에는 쓰지 않음)", () => {
  // 예산이 남아도 모든 스탯이 의미 있으니, 예산 0이면 0 사용
  const zero = optimize(BASE, INT_JOB, R, { budget: 0 });
  assert.deepEqual(zero.levels, {});
  assert.equal(zero.used, 0);
  near(zero.factor, damageFactor(BASE, { defense: 300 }));
});

test("optimize: 방어율 항이 0인 기준에서도 방무를 올리는 쪽으로 간다", () => {
  const res = optimize({ ...BASE, ied: 60 }, INT_JOB, R, { budget: 500, reserveCrit: false });
  assert.ok(res.levels["방어율 무시"] > 0);
  assert.ok(res.factor > 0);
});

test("optimize: 잘못된 입력은 예외 없이 reason", () => {
  assert.ok(optimize(null, INT_JOB, R, { budget: 10 }).reason);
  assert.ok(optimize(undefined, INT_JOB, R, { budget: 10 }).reason);
  assert.equal(optimize({ reason: "x" }, INT_JOB, R, { budget: 10 }).reason, "x");
  assert.ok(optimize(BASE, null, R, { budget: 10 }).reason);
  for (const budget of [undefined, null, "abc", -1, NaN]) assert.ok(optimize(BASE, INT_JOB, R, { budget }).reason, String(budget));
  assert.ok(optimize(BASE, INT_JOB, R, undefined).reason);
  // 문자열 예산·소수 예산
  assert.ok(optimize(BASE, INT_JOB, R, { budget: "30" }).used <= 30);
  assert.ok(optimize(BASE, INT_JOB, R, { budget: 30.9 }).used <= 30);
  // fixed 에 숫자 아닌 값은 무시
  assert.deepEqual(optimize(BASE, INT_JOB, R, { budget: 0, fixed: { HP: "abc", MP: null } }).levels, {});
});

test("전체 흐름: 저장된 형태의 데이터에서 계산", () => {
  const { job } = pickJob("아크메이지(불,독)", STAT);
  const levels = parseLevels(PRESET, R);
  const base = baseWithoutHyper(STAT, levels, job, R);
  const info = pointsInfo(PRESET, 18, R);
  const res = optimize(base, job, R, { budget: info.total, fixed: { HP: 0 } });
  assert.ok(res.used <= info.total);
  const current = damageFactor(applyLevels(base, levels, job, R), { defense: 300 });
  // 같은 예산에서 최적해는 현재 배분보다 나쁘지 않다 (현재 배분은 크확 3레벨이라 예약 조건이 달라 같은 조건으로 비교)
  const same = optimize(base, job, R, { budget: info.total, reserveCrit: false });
  assert.ok(same.factor >= current - 1e-6);
});

// ---------- 부스탯이 둘인 직업 (주 LUK, 부 DEX·STR) ----------

const DUAL_JOB = { main: "LUK", sub: "DEX", sub2: "STR", atk: "공격력" };
const DUAL_AP = { "AP 배분 STR": "4", "AP 배분 DEX": "4", "AP 배분 INT": "4", "AP 배분 LUK": "999" };
const DUAL_STAT = {
  LUK: "30,000", DEX: "3,000", STR: "1,000", 공격력: "5,000", 데미지: "100", "보스 몬스터 데미지": "250", "크리티컬 데미지": "65",
  "방어율 무시": "92", "크리티컬 확률": "100", ...DUAL_AP,
};
const DUAL_BASE = { main: 500, sub: 100, sub2: 50, atk: 3000, dmg: 100, boss: 200, crit: 50, ied: 80, critRate: 100 };

test("pickJob: 부스탯이 둘인 직업은 sub2 까지 (공백 무시), 다른 직업에는 sub2 가 없다", () => {
  assert.deepEqual([...DUAL_SUB_CLASSES], ["섀도어", "듀얼블레이드", "듀얼블레이더", "카데나"]);
  for (const name of [...DUAL_SUB_CLASSES, " 듀얼 블레이더 "]) assert.deepEqual(pickJob(name, DUAL_AP), { job: DUAL_JOB }, name);
  const other = pickJob("나이트로드", DUAL_AP).job;
  assert.deepEqual(other, { main: "LUK", sub: "DEX", atk: "공격력" });
  assert.equal("sub2" in other, false);
});

test("pickJob: 부스탯이 둘인 직업인데 AP 최댓값이 LUK 가 아니거나 정할 수 없으면 reason", () => {
  for (const name of DUAL_SUB_CLASSES) {
    for (const top of ["STR", "DEX", "INT"]) {
      const r = pickJob(name, { ...DUAL_AP, "AP 배분 LUK": "4", [`AP 배분 ${top}`]: "999" });
      assert.equal(r.job, undefined);
      assert.match(r.reason, new RegExp(`${name}.*LUK.*${top}`), `${name} ${top}`);
    }
    assert.match(pickJob(name, { ...DUAL_AP, "AP 배분 DEX": "999" }).reason, /AP 배분으로 주스탯을 정할 수 없음/);
    assert.match(pickJob(name, null).reason, /상태창/);
  }
});

test("damageFactor: 부스탯은 sub + sub2", () => {
  const s = { main: 1000, sub: 100, sub2: 40, atk: 50, dmg: 10, boss: 20, crit: 5, ied: 100, critRate: 0 };
  near(damageFactor(s, {}), 4140 * 50 * 130 * 140);
});

test("relevantStats: 부스탯이 둘이면 STR·DEX·LUK, INT 는 뺀다", () => {
  const types = relevantStats(DUAL_JOB, R);
  assert.deepEqual(types.filter((t) => ["STR", "DEX", "INT", "LUK"].includes(t)), ["STR", "DEX", "LUK"]);
  assert.equal(types.length, 9);
  const table = efficiencyTable(DUAL_BASE, {}, DUAL_JOB, R);
  assert.deepEqual(table.map((r) => r.statType), types);
  const by = Object.fromEntries(table.map((r) => [r.statType, r]));
  assert.ok(by.STR.gainPct > 0);
  near(by.STR.gainPct, by.DEX.gainPct);
});

test("baseWithoutHyper → applyLevels: 부스탯 둘 모두에서 하이퍼 몫을 빼고 되돌린다", () => {
  const levels = { LUK: 5, DEX: 2, STR: 3 };
  const base = baseWithoutHyper(DUAL_STAT, levels, DUAL_JOB, R);
  assert.deepEqual([base.main, base.sub, base.sub2, base.atk], [30000 - 150, 3000 - 60, 1000 - 90, 5000]);
  const back = applyLevels(base, levels, DUAL_JOB, R);
  assert.deepEqual([back.main, back.sub, back.sub2], [30000, 3000, 1000]);
  // 단일 부스탯 직업의 결과에는 sub2 키가 없다
  const single = baseWithoutHyper(STAT, {}, INT_JOB, R);
  assert.equal("sub2" in single, false);
  assert.equal("sub2" in applyLevels(single, {}, INT_JOB, R), false);
});

test("baseWithoutHyper: STR 누락·숫자 아님 → reason, 곱 항 검사는 부스탯 합으로", () => {
  for (const bad of [undefined, "", "abc"]) {
    assert.match(baseWithoutHyper({ ...DUAL_STAT, STR: bad }, {}, DUAL_JOB, R).reason, /'STR'/, String(bad));
  }
  // 4×(10−150) + 500 + 100 > 0: STR 이 있어 통과, STR 이 0 이면 0 이하
  const stat = { ...DUAL_STAT, LUK: "10", DEX: "500", STR: "100" };
  assert.equal(baseWithoutHyper(stat, { LUK: 5 }, DUAL_JOB, R).reason, undefined);
  assert.match(baseWithoutHyper({ ...stat, STR: "0" }, { LUK: 5 }, DUAL_JOB, R).reason, /항목: 4×주스탯\+부스탯/);
});

test("optimize: 부스탯이 둘이어도 작은 예산에서 전수 탐색과 같은 factor", () => {
  for (const budget of [0, 1, 7, 30, 42]) {
    const res = optimize(DUAL_BASE, DUAL_JOB, R, { budget, defense: 300, reserveCrit: false });
    assert.equal(res.reason, undefined);
    assert.ok(res.used <= budget);
    near(res.factor, bruteForce(DUAL_BASE, DUAL_JOB, budget, 300), `budget ${budget}`);
    assert.equal(res.used, Object.values(res.levels).reduce((a, lv) => a + cumulativeCost(R, lv), 0));
  }
  // 부스탯만 남기고 모두 고정하면 DEX·STR 에 나눠 담는다 (3+3 레벨 = 14포인트가 한쪽 4레벨 15포인트보다 낫다)
  const fixed = { LUK: 0, "공격력/마력": 0, 데미지: 0, "보스 몬스터 공격 시 데미지 증가": 0, "크리티컬 데미지": 0, "방어율 무시": 0 };
  const res = optimize(DUAL_BASE, DUAL_JOB, R, { budget: 14, reserveCrit: false, fixed });
  assert.deepEqual(res.levels, { DEX: 3, STR: 3 });
  near(res.factor, bruteForce(DUAL_BASE, DUAL_JOB, 14, 300, fixed));
});

test("optimize: 부스탯이 둘인 직업도 실제 규모(예산 2000)가 빠르게 끝난다", () => {
  const t0 = Date.now();
  const res = optimize({ ...DUAL_BASE, main: 20000, critRate: 92 }, DUAL_JOB, R, { budget: 2000 });
  assert.ok(res.used <= 2000 && res.factor > 0);
  assert.ok(Date.now() - t0 < 5000, "느림");
});

test("optimize: current 를 주면 두 부스탯은 현재 배분에 가까운 쪽으로 (지표·포인트는 그대로)", () => {
  // 부스탯 말고는 0으로 고정하면 10포인트는 3+2 레벨(7+3)로 나뉜다
  const fixed = { LUK: 0, "공격력/마력": 0, 데미지: 0, "보스 몬스터 공격 시 데미지 증가": 0, "크리티컬 데미지": 0, "방어율 무시": 0 };
  const opts = { budget: 10, reserveCrit: false, fixed };
  const run = (over) => optimize(DUAL_BASE, DUAL_JOB, R, { ...opts, ...over });
  const plain = run();
  assert.deepEqual(plain.levels, { DEX: 2, STR: 3 });
  // 이미 최적인 배분을 current 로 주면 그대로 추천한다
  for (const current of [{ DEX: 3, STR: 2 }, { DEX: 2, STR: 3 }]) {
    assert.deepEqual(run({ current }), { ...plain, levels: current });
  }
  // 현재와 차이 합이 작은 쪽, 같으면 맞바꾸지 않는다
  assert.deepEqual(run({ current: { DEX: 5 } }).levels, { DEX: 3, STR: 2 });
  assert.deepEqual(run({ current: { STR: 5 } }).levels, { DEX: 2, STR: 3 });
  assert.deepEqual(run({ current: { DEX: 4, STR: 4 } }).levels, { DEX: 2, STR: 3 });
  for (const current of [undefined, null, {}]) assert.deepEqual(run({ current }), plain);
  // 0레벨이 되는 쪽의 키는 생략한다
  assert.deepEqual(run({ budget: 1 }).levels, { STR: 1 });
  assert.deepEqual(run({ budget: 1, current: { DEX: 1 } }).levels, { DEX: 1 });
});

test("optimize: 부스탯 하나라도 fixed 면 맞바꾸지 않고, 단일 부스탯 직업은 current 와 무관하다", () => {
  const rest = { LUK: 0, "공격력/마력": 0, 데미지: 0, "보스 몬스터 공격 시 데미지 증가": 0, "크리티컬 데미지": 0, "방어율 무시": 0 };
  for (const [stat, other] of [["DEX", "STR"], ["STR", "DEX"]]) {
    const res = optimize(DUAL_BASE, DUAL_JOB, R, {
      budget: 10, reserveCrit: false, fixed: { ...rest, [stat]: 2 }, current: { [stat]: 3, [other]: 2 },
    });
    assert.deepEqual(res.levels, { [stat]: 2, [other]: 3 }, stat);
  }
  const single = { budget: 300, defense: 300 };
  assert.deepEqual(optimize(BASE, INT_JOB, R, { ...single, current: { LUK: 15, INT: 0, DEX: 3 } }), optimize(BASE, INT_JOB, R, single));
});
