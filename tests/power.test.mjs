import { test } from "node:test";
import assert from "node:assert/strict";
import {
  powerDays, normalizeSelection, normalizeDefault, defaultSelection, loadView, saveView, loadSelection, saveSelection,
  resetSelection, appliedPresets, bindPower, VIEW_KEY, presetsKey,
} from "../web/js/power.js";
import { heroInnerHtml, characterPane } from "../web/js/render.js";
import { load, save } from "../web/js/store.js";

// ---------- 공통 도구 (data/ 를 읽지 않는다) ----------

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial).map(([k, v]) => [`maple-tracker:${k}`, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
  };
}
const raw = (st, key) => st.m.get(`maple-tracker:${key}`);
const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };

const NONE = { item: null, ability: null, hyper_stat: null };
const BOSS_PRESETS = { item: 1, ability: 2, hyper_stat: 2 };
const HUNT_PRESETS = { item: 2, ability: 1, hyper_stat: 1 };
const CONFIG = { item: 1, ability: 2, hyper_stat: 2 };
const sel = (boss = CONFIG, hunt = NONE) => ({ boss: { ...NONE, ...boss }, hunt: { ...NONE, ...hunt } });
const day = (date, power, presets, extra = {}) => ({ date, combat_power: power, ...(presets ? { presets } : {}), ...extra });
const dayValues = (result) => result.days.map((d) => [d.date, d.value, d.estimated]);

// ---------- 분류 ----------

test("powerDays: presets가 있는 날은 보스 항목이 모두 같을 때 보스 날, 사냥 날은 지정한 항목이 모두 같을 때", () => {
  const history = [
    day("2026-12-01", 100, { item: 1, ability: 2, hyper_stat: 2 }), // 보스
    day("2026-12-02", 50, { item: 2, ability: 1, hyper_stat: 1 }), // 사냥
    day("2026-12-03", 60, { item: 1, ability: 2, hyper_stat: 1 }), // 일부만 보스 -> 보스 아님
    day("2026-12-04", 110, { item: 1, ability: 2, hyper_stat: 2 }), // 보스
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "boss")), [["2026-12-01", 100, false], ["2026-12-04", 110, false]]);
  // 사냥을 장비 2로 지정하면 장비가 2인 날만
  assert.deepEqual(dayValues(powerDays(history, sel(CONFIG, { item: 2 }), CONFIG, "hunt")), [["2026-12-02", 50, false]]);
  // 사냥 지정 항목이 둘이면 둘 다 같아야 함
  assert.deepEqual(dayValues(powerDays(history, sel(CONFIG, { item: 1, hyper_stat: 1 }), CONFIG, "hunt")), [["2026-12-03", 60, false]]);
  // 사냥을 모두 확인 안 함으로 두면 보스 날이 아닌 날 전부
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "hunt")), [["2026-12-02", 50, false], ["2026-12-03", 60, false]]);
});

test("powerDays: 보스 항목 중 확인 안 함(null)은 건너뛰고, 모두 null이면 보스 날이 없다", () => {
  const history = [
    day("2026-12-01", 100, { item: 3, ability: 2, hyper_stat: 2 }),
    day("2026-12-02", 50, { item: 3, ability: 1, hyper_stat: 2 }),
  ];
  assert.deepEqual(dayValues(powerDays(history, sel({ item: null, ability: null, hyper_stat: 2 }), null, "boss")),
    [["2026-12-01", 100, false], ["2026-12-02", 50, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel({ item: null, ability: 2, hyper_stat: null }), null, "boss")), [["2026-12-01", 100, false]]);
  assert.deepEqual(powerDays(history, sel(NONE), null, "boss"), { days: [] });
  // 보스 기준이 없으면(보스 항목이 모두 null) 사냥을 지정하지 않은 한 사냥 날도 만들지 않는다
  assert.deepEqual(powerDays(history, sel(NONE), null, "hunt"), { days: [] });
  assert.deepEqual(dayValues(powerDays(history, sel(NONE, { item: 3 }), null, "hunt")), [["2026-12-01", 100, false], ["2026-12-02", 50, false]]);
});

test("powerDays: 날에 없는 항목을 확인해야 하면 일치하지 않는 것으로 본다", () => {
  const history = [day("2026-12-01", 100, { item: 1, ability: 2 }), day("2026-12-02", 70, { item: 2, ability: 2 })];
  assert.deepEqual(powerDays(history, sel(), CONFIG, "boss"), { days: [] }); // hyper_stat이 없음
  assert.deepEqual(dayValues(powerDays(history, sel({ item: 1, ability: 2 }), CONFIG, "boss")), [["2026-12-01", 100, false]]);
  // 사냥도 마찬가지: 지정한 hyper_stat이 날에 없으면 사냥 날이 아님
  assert.deepEqual(powerDays(history, sel(CONFIG, { hyper_stat: 1 }), CONFIG, "hunt"), { days: [] });
});

test("powerDays: 항목이 빠진 날은 보스도 기본 사냥도 아니다 (보스 값이 사냥에 섞이지 않음)", () => {
  const history = [
    day("2026-12-01", 100, { ability: 2, hyper_stat: 2 }), // item 조회가 실패해 빠진 보스 날
    day("2026-12-02", 50, { ability: 1, hyper_stat: 1 }), // item이 빠진 사냥 날
    day("2026-12-03", 60, { item: 2, ability: 1, hyper_stat: 1 }), // 모두 있는 사냥 날
  ];
  assert.deepEqual(powerDays(history, sel(), CONFIG, "boss"), { days: [] });
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "hunt")), [["2026-12-03", 60, false]]);
  // 보스 선택이 확인하는 항목만 있으면 충분하다
  assert.deepEqual(dayValues(powerDays(history, sel({ ability: 2 }), null, "boss")), [["2026-12-01", 100, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel({ ability: 2 }), null, "hunt")), [["2026-12-02", 50, false], ["2026-12-03", 60, false]]);
});

test("powerDays: 빈 presets는 예전 날 규칙을 쓴다", () => {
  const history = [
    day("2026-12-01", 30, {}, { boss_combat_power: 90 }),
    day("2026-12-02", 31, {}, { boss_combat_power: null }),
    day("2026-12-03", 32, {}),
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "boss")), [["2026-12-01", 90, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "hunt")), [["2026-12-02", 31, false]]);
});

test("powerDays: 보스 선택이 config와 같으면 presets가 있는 날도 수집기의 boss_combat_power가 보스 값이다", () => {
  const history = [
    // 같은 날 보스로 잰 뒤 사냥으로 바꾼 날: 마지막 실행은 사냥 presets, 전투력은 사냥 값
    day("2026-12-01", 40, HUNT_PRESETS, { boss_combat_power: 100 }),
    // config 목록의 다른 번호(item 3)로 보스를 쓴 날: presets는 선택(item 1)과 다르지만 수집기는 보스로 측정
    day("2026-12-02", 101, { item: 3, ability: 2, hyper_stat: 2 }, { boss_combat_power: 101 }),
    // 마지막 실행이 보스였던 날(측정값과 같은 전투력)
    day("2026-12-03", 102, BOSS_PRESETS, { boss_combat_power: 102 }),
    day("2026-12-04", 41, HUNT_PRESETS, { boss_combat_power: null }),
    day("2026-12-05", 42, HUNT_PRESETS),
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "boss")),
    [["2026-12-01", 100, false], ["2026-12-02", 101, false], ["2026-12-03", 102, false]]);
  // 기본 사냥: 보스 측정값과 같은 전투력인 날은 빼고, 같은 날 사냥으로 바꾼 날(값이 다름)은 사냥 값으로 둔다
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "hunt")),
    [["2026-12-01", 40, false], ["2026-12-04", 41, false], ["2026-12-05", 42, false]]);
  // 사냥 지정 선택은 지정 항목이 모두 같을 때만 성립 (item 3 지정 -> 12-02)
  assert.deepEqual(dayValues(powerDays(history, sel(CONFIG, { item: 3 }), CONFIG, "hunt")), [["2026-12-02", 101, false]]);
});

test("powerDays: 보스 선택이 config와 다르면 presets 비교만 쓰고, 예전 날은 boss_combat_power를 쓴다", () => {
  const other = sel({ item: 2, ability: 1, hyper_stat: 1 }); // config(1/2/2)와 다른 선택
  const history = [
    day("2026-12-01", 40, HUNT_PRESETS, { boss_combat_power: 100 }), // 측정값은 무시, presets는 선택과 같음
    day("2026-12-02", 102, BOSS_PRESETS, { boss_combat_power: 102 }),
    day("2026-12-03", 30, null, { boss_combat_power: 90 }), // 예전 날
    day("2026-12-04", 31, null, { boss_combat_power: null }),
  ];
  assert.deepEqual(dayValues(powerDays(history, other, CONFIG, "boss")), [["2026-12-01", 40, false], ["2026-12-03", 90, false]]);
  assert.deepEqual(dayValues(powerDays(history, other, CONFIG, "hunt")), [["2026-12-02", 102, false], ["2026-12-04", 31, false]]);
});

test("powerDays: 보스 기준이 없으면 사냥 날을 만들지 않지만 예전 날의 boss_combat_power === null 규칙은 그대로", () => {
  const history = [
    day("2026-12-01", 40, HUNT_PRESETS),
    day("2026-12-02", 31, null, { boss_combat_power: null }),
    day("2026-12-03", 30, null, { boss_combat_power: 90 }),
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(NONE), null, "hunt")), [["2026-12-02", 31, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel(NONE), null, "boss")), [["2026-12-03", 90, false]]);
});

test("powerDays: presets가 없는 예전 날은 boss_combat_power가 숫자면 보스(측정), null이면 사냥, 키가 없으면 어느 쪽도 아님", () => {
  const history = [
    day("2026-12-01", 30, null, { boss_combat_power: 90 }),
    day("2026-12-02", 31, null, { boss_combat_power: null }),
    day("2026-12-03", 32), // 아직 확인하지 않은 날
    day("2026-12-04", 0, null, { boss_combat_power: null }), // 측정 실패로 0인 전투력은 쓰지 않음
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), null, "boss")), [["2026-12-01", 90, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel(), null, "hunt")), [["2026-12-02", 31, false]]);
  // 선택이 어떻든 예전 날은 수집 때 구분한 값을 쓴다
  assert.deepEqual(dayValues(powerDays(history, sel(NONE, { item: 2 }), null, "hunt")), [["2026-12-02", 31, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel(NONE), null, "boss")), [["2026-12-01", 90, false]]);
});

test("powerDays: 새 날과 예전 날이 섞여도 각자 규칙으로 분류하고 날짜 순서를 유지", () => {
  const history = [
    day("2026-12-01", 30, null, { boss_combat_power: 90 }),
    day("2026-12-02", 31, null, { boss_combat_power: null }),
    day("2026-12-03", 120, { item: 1, ability: 2, hyper_stat: 2 }),
    day("2026-12-04", 40, { item: 2, ability: 2, hyper_stat: 2 }),
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "boss")), [["2026-12-01", 90, false], ["2026-12-03", 120, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "hunt")), [["2026-12-02", 31, false], ["2026-12-04", 40, false]]);
});

test("powerDays: 계산값은 boss 모드에서 보스 날이 아닌 날에, 보스 선택이 config 기본값과 같을 때만 쓴다", () => {
  const history = [
    day("2026-12-01", 30, null, { boss_combat_power: 90 }),
    day("2026-12-02", 31, null, { boss_combat_power: null, boss_power_estimate: 95 }),
    day("2026-12-03", 33, null, { boss_combat_power: null, boss_power_estimate: null }), // 계산 불가
    day("2026-12-04", 120, { item: 1, ability: 2, hyper_stat: 2 }, { boss_power_estimate: 999 }), // 보스 날은 측정값이 우선
    day("2026-12-05", 40, { item: 2, ability: 1, hyper_stat: 1 }, { boss_power_estimate: 100 }), // 새 날의 사냥 날
    day("2026-12-06", 41, null, { boss_combat_power: null, boss_power_estimate: "100" }), // 숫자가 아님
  ];
  assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, "boss")),
    [["2026-12-01", 90, false], ["2026-12-02", 95, true], ["2026-12-04", 120, false], ["2026-12-05", 100, true]]);
  // 선택이 config와 다르면 계산값은 쓰지 않는다 (보스 날 판정은 선택대로)
  assert.deepEqual(dayValues(powerDays(history, sel({ item: 1, ability: 2, hyper_stat: 1 }), CONFIG, "boss")), [["2026-12-01", 90, false]]);
  assert.deepEqual(dayValues(powerDays(history, sel({ ...CONFIG, item: null }), CONFIG, "boss")),
    [["2026-12-01", 90, false], ["2026-12-04", 120, false]]); // item 확인 안 함은 config와 다른 선택
  // 사냥 보기에는 계산값이 없다
  assert.ok(powerDays(history, sel(), CONFIG, "hunt").days.every((d) => !d.estimated));
  // config 기본값이 없을 때(모두 null)는 모두 null인 선택과 같다
  assert.deepEqual(dayValues(powerDays(history, sel(NONE), null, "boss")),
    [["2026-12-01", 90, false], ["2026-12-02", 95, true], ["2026-12-04", 999, true], ["2026-12-05", 100, true]]);
  assert.deepEqual(dayValues(powerDays(history, sel(CONFIG), undefined, "boss")), [["2026-12-01", 90, false], ["2026-12-04", 120, false]]);
});

test("powerDays: 알 수 없는 모드는 boss, 이상한 입력과 값은 건너뛴다", () => {
  const history = [day("2026-12-01", 100, { item: 1, ability: 2, hyper_stat: 2 })];
  for (const mode of [undefined, "other", null, 1]) assert.deepEqual(dayValues(powerDays(history, sel(), CONFIG, mode)), [["2026-12-01", 100, false]]);
  for (const bad of [undefined, null, "x", {}]) assert.deepEqual(powerDays(bad, sel(), CONFIG, "boss"), { days: [] });
  const odd = [null, 3, "x", day("2026-12-02", 0, { item: 1, ability: 2, hyper_stat: 2 }), day("2026-12-03", NaN, { item: 1, ability: 2, hyper_stat: 2 }),
    day("2026-12-04", 70, [1, 2]), { date: "2026-12-05", combat_power: 80, presets: null, boss_combat_power: 80 }];
  assert.deepEqual(dayValues(powerDays(odd, sel(), CONFIG, "boss")), [["2026-12-05", 80, false]]);
  // 선택이 깨져 있어도 던지지 않고 기본 선택으로 계산
  assert.deepEqual(dayValues(powerDays(history, "깨짐", CONFIG, "boss")), [["2026-12-01", 100, false]]);
  assert.deepEqual(dayValues(powerDays(history, { boss: { item: 9, ability: "2", hyper_stat: 2 } }, CONFIG, "boss")), [["2026-12-01", 100, false]]);
});

// ---------- 저장값 검증 ----------

test("normalizeSelection: 1~3 정수·null만 받고 나머지는 그 항목만 기본값, 없는 항목도 기본값", () => {
  assert.deepEqual(normalizeSelection(undefined, CONFIG), { boss: CONFIG, hunt: NONE });
  assert.deepEqual(normalizeSelection(null, null), { boss: NONE, hunt: NONE });
  assert.deepEqual(normalizeSelection({ boss: { item: 3, ability: null, hyper_stat: 1 }, hunt: { item: 2 } }, CONFIG),
    { boss: { item: 3, ability: null, hyper_stat: 1 }, hunt: { item: 2, ability: null, hyper_stat: null } });
  // 항목이 없으면(undefined) config 기본값, null은 "확인 안 함"으로 보존
  assert.deepEqual(normalizeSelection({ boss: { ability: null } }, CONFIG).boss, { item: 1, ability: null, hyper_stat: 2 });
  for (const bad of [0, 4, -1, 1.5, "1", "2", true, NaN, Infinity, [], {}, undefined]) {
    assert.deepEqual(normalizeSelection({ boss: { item: bad, ability: bad, hyper_stat: bad }, hunt: { item: bad } }, CONFIG),
      { boss: CONFIG, hunt: NONE }, `${String(bad)}는 기본값`);
  }
  for (const bad of ["x", 7, [], true]) assert.deepEqual(normalizeSelection(bad, CONFIG), defaultSelection(CONFIG));
  assert.deepEqual(normalizeSelection({ boss: "x", hunt: [1] }, CONFIG), defaultSelection(CONFIG));
  const input = { boss: { item: 2 } };
  normalizeSelection(input, CONFIG);
  assert.deepEqual(input, { boss: { item: 2 } }); // 입력은 바꾸지 않는다
});

test("normalizeDefault: config 기본값은 1~3 정수만, 없으면 모두 null", () => {
  assert.deepEqual(normalizeDefault({ item: 1, ability: 2, hyper_stat: 3 }), { item: 1, ability: 2, hyper_stat: 3 });
  assert.deepEqual(normalizeDefault({ hyper_stat: 2, item: 9, ability: "1", union: 1 }), { item: null, ability: null, hyper_stat: 2 });
  for (const none of [undefined, null, "x", 3]) assert.deepEqual(normalizeDefault(none), NONE);
  assert.deepEqual(defaultSelection({ item: 1 }), { boss: { item: 1, ability: null, hyper_stat: null }, hunt: NONE });
});

test("loadView/saveView: boss·hunt만 받고 그 밖은 boss, 저장소를 못 써도 던지지 않는다", () => {
  assert.equal(loadView(memStorage()), "boss");
  assert.equal(loadView(memStorage({ [VIEW_KEY]: '"hunt"' })), "hunt");
  for (const bad of ["boss", "other", 1, null, ["hunt"], { v: "hunt" }]) {
    assert.equal(loadView(memStorage({ [VIEW_KEY]: JSON.stringify(bad) })), "boss");
  }
  assert.equal(loadView(memStorage({ [VIEW_KEY]: "{깨진 JSON" })), "boss");
  const st = memStorage();
  assert.equal(saveView("hunt", st), true);
  assert.equal(raw(st, VIEW_KEY), '"hunt"');
  assert.equal(loadView(st), "hunt");
  saveView("이상한 값", st);
  assert.equal(loadView(st), "boss");
  assert.equal(loadView(broken), "boss");
  assert.equal(saveView("hunt", broken), false);
});

test("loadSelection/saveSelection: 캐릭터별 키에 저장하고, 깨진 값은 그 항목만 기본값", () => {
  const c = { basic: { character_name: "테스트" }, boss_presets: CONFIG };
  assert.equal(presetsKey("테스트"), "power:presets:테스트");
  assert.deepEqual(loadSelection(c, memStorage()), { boss: CONFIG, hunt: NONE }); // 기본값은 config
  assert.deepEqual(loadSelection({ basic: { character_name: "테스트" } }, memStorage()), { boss: NONE, hunt: NONE }); // config 없음
  const st = memStorage();
  assert.equal(saveSelection(c, { boss: { item: 3, ability: null, hyper_stat: 1 }, hunt: { item: 2 } }, st), true);
  assert.deepEqual(JSON.parse(raw(st, "power:presets:테스트")),
    { boss: { item: 3, ability: null, hyper_stat: 1 }, hunt: { item: 2, ability: null, hyper_stat: null } });
  assert.deepEqual(loadSelection(c, st).boss, { item: 3, ability: null, hyper_stat: 1 });
  assert.deepEqual(loadSelection({ basic: { character_name: "다른 캐릭" }, boss_presets: CONFIG }, st).boss, CONFIG); // 캐릭터별
  // 깨진 JSON, 모양이 다른 값, 일부 항목만 이상한 값
  for (const bad of ["{깨짐", "null", "[]", '"x"', "7"]) assert.deepEqual(loadSelection(c, memStorage({ "power:presets:테스트": bad })), defaultSelection(CONFIG));
  assert.deepEqual(loadSelection(c, memStorage({ "power:presets:테스트": { boss: { item: 9, ability: 1, hyper_stat: "2" }, hunt: { item: 2, ability: 0 } } })),
    { boss: { item: 1, ability: 1, hyper_stat: 2 }, hunt: { item: 2, ability: null, hyper_stat: null } });
  // 저장소를 못 쓰면 메모리 기본값
  assert.deepEqual(loadSelection(c, broken), defaultSelection(CONFIG));
  assert.equal(saveSelection(c, defaultSelection(CONFIG), broken), false);
  // 이름이 없는 캐릭터는 저장하지 않는다 (다른 캐릭터와 키가 섞이지 않게)
  for (const noName of [{ basic: {} }, { basic: { character_name: "  " } }, {}, undefined]) {
    const empty = memStorage();
    assert.equal(saveSelection(noName, defaultSelection(null), empty), false);
    assert.equal(empty.m.size, 0);
  }
});

test("resetSelection: 저장값을 지워 기본값으로, 지우기가 안 되는 저장소면 기본값을 저장", () => {
  const c = { basic: { character_name: "테스트" }, boss_presets: CONFIG };
  const st = memStorage({ "power:presets:테스트": { boss: { item: 3 } } });
  assert.deepEqual(resetSelection(c, st), defaultSelection(CONFIG));
  assert.equal(st.m.size, 0);
  const noRemove = { ...memStorage({ "power:presets:테스트": { boss: { item: 3 } } }) };
  noRemove.removeItem = () => {};
  assert.deepEqual(resetSelection(c, noRemove), defaultSelection(CONFIG));
  assert.deepEqual(loadSelection(c, noRemove), defaultSelection(CONFIG));
  assert.deepEqual(resetSelection(c, broken), defaultSelection(CONFIG));
});

test("appliedPresets: 최신 기록의 presets를 쓰고, 항목이 없으면 latest의 번호, 없으면 null", () => {
  const c = { history: [day("2026-12-01", 1, { item: 3, ability: 3, hyper_stat: 3 }), day("2026-12-02", 1, { item: 2, hyper_stat: 1 })],
    item_preset_no: 1, ability: { preset_no: 3 }, hyper_stat: { preset_no: 2 } };
  assert.deepEqual(appliedPresets(c), { item: 2, ability: 3, hyper_stat: 1 });
  assert.deepEqual(appliedPresets({ item_preset_no: "2", hyper_stat: { preset_no: 7 } }), { item: 2, ability: null, hyper_stat: null });
  assert.deepEqual(appliedPresets({}), NONE);
  assert.deepEqual(appliedPresets(undefined), NONE);
});

// ---------- 렌더 ----------

const character = (history, extra = {}) => ({
  basic: { character_name: "테스트", world_name: "스카니아", character_level: 280, character_class: "레테" },
  stat: { 전투력: "45,410,000" }, history, ...extra,
});
const BOSS_DAY = { item: 1, ability: 2, hyper_stat: 2 };
const HUNT_DAY = { item: 2, ability: 1, hyper_stat: 1 };
const HISTORY = [
  day("2026-12-10", 55_000_000, BOSS_DAY), day("2026-12-11", 40_000_000, HUNT_DAY),
  day("2026-12-12", 55_700_000, BOSS_DAY), day("2026-12-13", 41_000_000, HUNT_DAY),
];
const state = (view, selection = defaultSelection(CONFIG), open) => ({ view, selection, open });
const head = (html) => html.match(/<div><span>전투력<\/span><b>([^<]*) <span class="pw-note">\(([^)]*)\)<\/span><\/b><\/div>/)?.slice(1);
const circles = (html) => [...html.matchAll(/<circle class="(sp-d|sp-e)"/g)].map((m) => m[1]);
const points = (html) => html.match(/<polyline class="sp-l" points="([^"]*)"/)?.[1].split(" ") ?? [];

test("카드: 보스 보기는 보스 날의 최근 값, 사냥 보기는 사냥 날의 최근 값과 날짜·종류", () => {
  const c = character(HISTORY, { boss_presets: CONFIG });
  const boss = heroInnerHtml(c, null, state("boss"));
  assert.deepEqual(head(boss), ["5,570만", "12.12 측정"]);
  assert.match(boss, /<h3>전투력 추이 <span class="sub">보스 세팅 기준<\/span><\/h3>/);
  assert.equal(points(boss).length, 2);
  assert.match(boss, /data-power-view="boss" class="on" aria-pressed="true"/);
  assert.match(boss, /data-power-view="hunt" class="" aria-pressed="false"/);
  const hunt = heroInnerHtml(c, null, state("hunt"));
  assert.deepEqual(head(hunt), ["4,100만", "12.13 측정"]);
  assert.match(hunt, /<h3>전투력 추이 <span class="sub">사냥 세팅 기준<\/span><\/h3>/);
  assert.equal(points(hunt).length, 2);
  assert.match(hunt, /data-power-view="hunt" class="on" aria-pressed="true"/);
  // 알 수 없는 보기 값은 boss
  assert.deepEqual(head(heroInnerHtml(c, null, state("other"))), ["5,570만", "12.12 측정"]);
  // 그래프와 헤드라인만 바뀌고 나머지 지표는 같다
  const rest = (html) => html.match(/<div><span>유니온<\/span>[\s\S]*<\/div>\n<h3>/)[0];
  assert.equal(rest(boss), rest(hunt));
});

test("카드: 계산값은 헤드라인에 계산으로, 그래프에는 빈 점으로 표시", () => {
  const c = character([
    day("2026-12-10", 55_000_000, BOSS_DAY), day("2026-12-11", 40_000_000, HUNT_DAY, { boss_power_estimate: 54_000_000 }),
  ], { boss_presets: CONFIG });
  const html = heroInnerHtml(c, null, state("boss"));
  assert.deepEqual(head(html), ["5,400만", "12.11 계산"]);
  assert.deepEqual(circles(html), ["sp-d", "sp-e"]);
  assert.match(html, /빈 점은 계산값\(추정\)/);
  // 보스 선택을 config와 다르게 바꾸면 계산값은 빠진다
  const changed = heroInnerHtml(c, null, state("boss", normalizeSelection({ boss: { item: 2 } }, CONFIG)));
  assert.doesNotMatch(changed, /빈 점|계산\)/);
  assert.doesNotMatch(heroInnerHtml(c, null, state("hunt")), /빈 점/);
});

test("카드: 선택 모드의 값이 하나도 없으면 상태창 전투력을 (세팅 미확인)과 함께 표시하고 전체 기록 그래프", () => {
  const c = character([day("2026-12-10", 55_000_000), day("2026-12-11", 40_000_000)]);
  const html = heroInnerHtml(c, null, state("boss", defaultSelection(null)));
  assert.deepEqual(head(html), ["4,540만", "세팅 미확인"]);
  assert.match(html, /<h3>전투력 추이<\/h3><svg class="spark"/);
  assert.equal(points(html).length, 2);
  assert.doesNotMatch(html, /구분된 기록이 없어/);
  // 기록이 구분되어 있는데 선택한 모드에 날이 없으면 안내를 붙인다
  const noHunt = character([day("2026-12-10", 55_000_000, BOSS_DAY)], { boss_presets: CONFIG });
  const hunt = heroInnerHtml(noHunt, null, state("hunt"));
  assert.deepEqual(head(hunt), ["4,540만", "세팅 미확인"]);
  assert.match(hunt, /사냥 세팅으로 구분된 기록이 없어 전체 기록을 표시합니다/);
  assert.doesNotThrow(() => heroInnerHtml(character(undefined), null, state("boss")));
  assert.deepEqual(head(heroInnerHtml({ basic: { character_name: "x" } }, null, state("boss"))), ["-", "세팅 미확인"]);
});

test("카드: 예전 기록(presets 없음)만 있어도 기본 선택으로 동작하고 저장값이 없으면 보스 보기", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const st = memStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: st });
  t.after(() => { if (original) Object.defineProperty(globalThis, "localStorage", original); else delete globalThis.localStorage; });
  const c = character([
    { date: "2026-12-02", combat_power: 30_000_000, boss_combat_power: null },
    { date: "2026-12-03", combat_power: 31_230_000, boss_combat_power: 45_410_000 },
  ], { boss_presets: CONFIG });
  assert.deepEqual(head(heroInnerHtml(c, null)), ["4,540만", "12.03 측정"]);
  save(VIEW_KEY, "hunt");
  assert.deepEqual(head(heroInnerHtml(c, null)), ["3,000만", "12.02 측정"]);
  // characterPane 도 같은 저장값을 읽는다
  assert.match(characterPane(c, null, new Map(), 0, "c0"), /<div class="card" data-power-card="c0">/);
  assert.deepEqual(head(characterPane(c, null, new Map(), 0, "c0")), ["3,000만", "12.02 측정"]);
});

test("카드: 프리셋 설정 영역은 select 선택값과 지금 적용 중인 번호, 기본값 버튼을 보여 준다", () => {
  const c = character(HISTORY, { boss_presets: CONFIG, item_preset_no: 3 });
  const selection = normalizeSelection({ hunt: { item: 2, ability: null, hyper_stat: 1 } }, CONFIG);
  const html = heroInnerHtml(c, null, state("boss", selection));
  const selectOf = (mode, key) => html.match(new RegExp(`<select data-power-mode="${mode}" data-power-key="${key}"[^>]*>(.*?)</select>`))[1];
  assert.match(selectOf("boss", "item"), /<option value="">확인 안 함<\/option><option value="1" selected>1<\/option><option value="2">2<\/option><option value="3">3<\/option>/);
  assert.match(selectOf("boss", "ability"), /<option value="2" selected>/);
  assert.match(selectOf("hunt", "item"), /<option value="2" selected>/);
  assert.match(selectOf("hunt", "ability"), /<option value="" selected>확인 안 함<\/option>/);
  assert.match(selectOf("hunt", "hyper_stat"), /<option value="1" selected>/);
  assert.equal([...html.matchAll(/<select /g)].length, 6);
  assert.match(html, /지금 적용 중: 장비 2 · 어빌리티 1 · 하이퍼스탯 1/); // 최신 기록(12-13 사냥 날)의 번호
  assert.match(html, /<button type="button" class="btn small" data-power-reset>기본값으로<\/button>/);
  assert.match(html, /<details class="fold power-presets" data-fold="char:테스트:power" data-power-presets>/);
  assert.match(html, /프리셋 설정/);
  // 접힘 상태: 넘기면 열린 채로, 안 넘기면 저장 상태(기본 닫힘)
  assert.match(heroInnerHtml(c, null, state("boss", selection, true)), /data-power-presets open>/);
  assert.doesNotMatch(heroInnerHtml(c, null, state("boss", selection, false)), /data-power-presets open>/);
  // 기록이 없으면 latest의 번호
  const noHist = heroInnerHtml(character([], { item_preset_no: 3, ability: { preset_no: 1 }, hyper_stat: { preset_no: 2 } }), null, state("boss"));
  assert.match(noHist, /지금 적용 중: 장비 3 · 어빌리티 1 · 하이퍼스탯 2/);
  assert.match(heroInnerHtml(character([]), null, state("boss")), /지금 적용 중: 알 수 없음/);
});

test("카드: 캐릭터 이름·날짜·그룹은 이스케이프", () => {
  const evil = '<img src=x onerror=1>"\'';
  const c = {
    basic: { character_name: evil, world_name: evil, character_class: evil, character_guild_name: evil, character_image: evil },
    stat: { 전투력: evil }, history: [{ date: evil, combat_power: 5, presets: BOSS_DAY }, { date: `${evil}2`, combat_power: 6, presets: BOSS_DAY }],
    boss_presets: CONFIG,
  };
  for (const view of ["boss", "hunt"]) {
    const html = characterPane(c, null, new Map(), 0, evil);
    assert.doesNotMatch(html, /<img src=x|onerror=1>/);
    assert.doesNotMatch(heroInnerHtml(c, null, state(view)), /<img src=x/);
  }
  assert.match(characterPane(c, null, new Map(), 0, evil), /data-power-card="&lt;img src=x onerror=1&gt;&quot;&#39;"/);
  assert.match(characterPane(c, null, new Map(), 0, evil), /data-fold="char:&lt;img src=x onerror=1&gt;&quot;&#39;:power"/);
  const headlineHtml = heroInnerHtml(c, null, state("boss")).match(/<span class="pw-note">[^<]*<\/span>/)[0];
  assert.doesNotMatch(headlineHtml, /[<>]img|"'/); // 날짜 조각도 이스케이프(따옴표가 속성을 깨지 않음)
});

// ---------- 이벤트 (mock DOM) ----------

function fakeRoot(cards) {
  const listeners = [];
  return {
    listeners,
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    contains: () => true,
    querySelectorAll: (sel) => (sel === "[data-power-card]" ? cards : []),
    on: (type) => listeners.find((l) => l.type === type).fn,
  };
}
function fakeCard(group, open) {
  const focused = [];
  const card = {
    dataset: { powerCard: group }, innerHTML: "처음", focused,
    querySelector: (sel) => (sel === "[data-power-presets]" ? { open } : { focus: () => focused.push(sel) }),
  };
  return card;
}
const clickOn = (target) => ({ target: { closest: (sel) => (target[sel] ?? null) } });
const viewButton = (value, card) => ({ dataset: { powerView: value }, closest: (sel) => (sel === "[data-power-card]" ? card : null) });
const resetButton = (card) => ({ closest: (sel) => (sel === "[data-power-card]" ? card : null) });
const selectEl = (mode, key, value, card) => ({
  dataset: { powerMode: mode, powerKey: key }, value, closest: (sel) => (sel === "[data-power-card]" ? card : null),
});

function setup(chars, storage = memStorage()) {
  const cards = [...chars.keys()].map((g) => fakeCard(g, g === "c0"));
  const root = fakeRoot(cards);
  const draws = [];
  const draw = (c, s) => { draws.push({ name: c.basic.character_name, ...s }); return `그림:${c.basic.character_name}:${s.view}:${JSON.stringify(s.selection.boss)}:${s.open}`; };
  bindPower(root, chars, draw, storage);
  return { root, cards, draws, storage };
}
const twoChars = () => new Map([
  ["c0", character(HISTORY, { boss_presets: CONFIG })],
  ["c1", { ...character(HISTORY), basic: { character_name: "다른캐릭" } }],
]);

test("bindPower: 다시 불러도 리스너가 중복되지 않고 root가 없으면 걸지 않는다", () => {
  const { root } = setup(twoChars());
  assert.deepEqual(root.listeners.map((l) => l.type).sort(), ["change", "click"]);
  bindPower(root, twoChars(), () => "", memStorage());
  bindPower(root, twoChars(), () => "", memStorage());
  assert.equal(root.listeners.length, 2);
  assert.doesNotThrow(() => bindPower(null, twoChars(), () => ""));
});

test("bindPower: 전환 버튼은 공통 키에 저장하고 모든 카드를 다시 그린다", () => {
  const { root, cards, draws, storage } = setup(twoChars());
  root.on("click")(clickOn({ "[data-power-view]": viewButton("hunt", cards[0]) }));
  assert.equal(raw(storage, VIEW_KEY), '"hunt"');
  assert.deepEqual(cards.map((c) => c.innerHTML), [
    `그림:테스트:hunt:${JSON.stringify(CONFIG)}:true`, `그림:다른캐릭:hunt:${JSON.stringify(NONE)}:false`]);
  assert.deepEqual(draws.map((d) => d.view), ["hunt", "hunt"]);
  assert.deepEqual(cards[0].focused, ['[data-power-view="hunt"]']); // 다시 그린 뒤 같은 버튼으로 포커스 복원
  // 같은 값을 다시 누르거나 이상한 값이면 아무것도 하지 않는다
  draws.length = 0;
  root.on("click")(clickOn({ "[data-power-view]": viewButton("hunt", cards[0]) }));
  root.on("click")(clickOn({ "[data-power-view]": viewButton("x", cards[0]) }));
  assert.equal(draws.length, 0);
  root.on("click")(clickOn({ "[data-power-view]": viewButton("boss", cards[1]) }));
  assert.equal(raw(storage, VIEW_KEY), '"boss"');
  // 관련 없는 클릭은 무시
  draws.length = 0;
  root.on("click")({ target: { closest: () => null } });
  root.on("click")({ target: {} });
  assert.equal(draws.length, 0);
});

test("bindPower: 다시 그려 누른 버튼이 떨어져 나가도 같은 버튼으로 초점을 돌려주고 화면은 옮기지 않는다", () => {
  let attached = true;
  const focused = [];
  const card = {
    dataset: { powerCard: "c0" },
    set innerHTML(html) { attached = false; }, // 안쪽을 갈면 누른 버튼은 카드 밖이 된다
    querySelector: (sel) => (sel === "[data-power-presets]" ? { open: false } : { focus: (options) => focused.push([sel, options]) }),
  };
  const button = { dataset: { powerView: "hunt" }, closest: (sel) => (sel === "[data-power-card]" && attached ? card : null) };
  const root = fakeRoot([card]);
  bindPower(root, twoChars(), () => "", memStorage());
  root.on("click")(clickOn({ "[data-power-view]": button }));
  assert.equal(button.closest("[data-power-card]"), null);
  assert.deepEqual(focused, [['[data-power-view="hunt"]', { preventScroll: true }]]);
});

test("bindPower: 저장된 보기 모드로 시작한다", () => {
  const { root, cards, draws } = setup(twoChars(), memStorage({ [VIEW_KEY]: '"hunt"' }));
  root.on("click")(clickOn({ "[data-power-view]": viewButton("boss", cards[0]) }));
  assert.equal(draws[0].view, "boss"); // hunt에서 boss로 바뀌었으므로 다시 그림
  const second = setup(twoChars(), memStorage({ [VIEW_KEY]: "{깨짐" }));
  second.root.on("click")(clickOn({ "[data-power-view]": viewButton("boss", second.cards[0]) }));
  assert.equal(second.draws.length, 0); // 깨진 값은 boss라 같은 값
});

test("bindPower: select 변경은 그 캐릭터 키에 저장하고 그 카드만 다시 그리며 열린 상태를 유지", () => {
  const { root, cards, draws, storage } = setup(twoChars());
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "item", "3", cards[0]) }));
  assert.deepEqual(JSON.parse(raw(storage, "power:presets:테스트")).boss, { item: 3, ability: 2, hyper_stat: 2 });
  assert.equal(raw(storage, "power:presets:다른캐릭"), undefined);
  assert.equal(cards[0].innerHTML, `그림:테스트:boss:${JSON.stringify({ item: 3, ability: 2, hyper_stat: 2 })}:true`); // 열린 채
  assert.equal(cards[1].innerHTML, "처음"); // 다른 캐릭터 카드는 그대로
  assert.equal(draws.length, 1);
  assert.deepEqual(cards[0].focused, ['[data-power-mode="boss"][data-power-key="item"]']);
  // 확인 안 함 선택은 null로 저장
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "ability", "", cards[0]) }));
  assert.deepEqual(JSON.parse(raw(storage, "power:presets:테스트")).boss, { item: 3, ability: null, hyper_stat: 2 });
  // 사냥 선택
  root.on("change")(clickOn({ "[data-power-key]": selectEl("hunt", "hyper_stat", "1", cards[0]) }));
  assert.deepEqual(JSON.parse(raw(storage, "power:presets:테스트")).hunt, { item: null, ability: null, hyper_stat: 1 });
  assert.equal(draws.at(-1).selection.hunt.hyper_stat, 1);
  // 닫혀 있던 카드는 닫힌 채로
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "item", "2", cards[1]) }));
  assert.match(cards[1].innerHTML, /:undefined$|:false$/);
  assert.ok(!cards[1].innerHTML.endsWith(":true"));
  assert.deepEqual(JSON.parse(raw(storage, "power:presets:다른캐릭")).boss.item, 2);
});

test("bindPower: 올바르지 않은 select 값·관계없는 변경은 저장하지 않는다", () => {
  const { root, cards, draws, storage } = setup(twoChars());
  for (const bad of ["0", "4", "x", "1.5", "-1"]) {
    root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "item", bad, cards[0]) }));
  }
  assert.equal(raw(storage, "power:presets:테스트"), undefined);
  assert.ok(draws.every((d) => d.selection.boss.item === 1)); // 현재 선택 그대로 다시 그림
  draws.length = 0;
  root.on("change")(clickOn({ "[data-power-key]": selectEl("other", "item", "1", cards[0]) }));
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "union", "1", cards[0]) }));
  root.on("change")({ target: { closest: () => null } });
  assert.equal(draws.length, 0);
  assert.equal(raw(storage, "power:presets:테스트"), undefined);
});

test("bindPower: 기본값으로 버튼은 저장값을 지우고 config 기본값으로 그 카드만 다시 그린다", () => {
  const { root, cards, storage } = setup(twoChars());
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "item", "3", cards[0]) }));
  root.on("change")(clickOn({ "[data-power-key]": selectEl("hunt", "item", "2", cards[1]) }));
  root.on("click")(clickOn({ "[data-power-reset]": resetButton(cards[0]) }));
  assert.equal(raw(storage, "power:presets:테스트"), undefined);
  assert.equal(cards[0].innerHTML, `그림:테스트:boss:${JSON.stringify(CONFIG)}:true`);
  assert.ok(raw(storage, "power:presets:다른캐릭")); // 다른 캐릭터는 그대로
  assert.ok(cards[1].innerHTML.startsWith("그림:다른캐릭"));
  // config가 없는 캐릭터는 모두 확인 안 함으로
  root.on("click")(clickOn({ "[data-power-reset]": resetButton(cards[1]) }));
  assert.equal(raw(storage, "power:presets:다른캐릭"), undefined);
  assert.equal(cards[1].innerHTML, `그림:다른캐릭:boss:${JSON.stringify(NONE)}:false`);
});

test("bindPower: 저장소를 쓸 수 없어도 메모리 상태로 동작", () => {
  const { root, cards } = setup(twoChars(), broken);
  root.on("change")(clickOn({ "[data-power-key]": selectEl("boss", "item", "3", cards[0]) }));
  assert.equal(cards[0].innerHTML, `그림:테스트:boss:${JSON.stringify({ item: 3, ability: 2, hyper_stat: 2 })}:true`);
  root.on("click")(clickOn({ "[data-power-view]": viewButton("hunt", cards[0]) }));
  assert.ok(cards[0].innerHTML.includes(":hunt:"));
  assert.ok(cards[1].innerHTML.includes(":hunt:"));
  root.on("click")(clickOn({ "[data-power-reset]": resetButton(cards[0]) }));
  assert.equal(cards[0].innerHTML, `그림:테스트:hunt:${JSON.stringify(CONFIG)}:true`);
});

test("bindPower: 실제 heroInnerHtml 로 다시 그리면 전환·선택이 헤드라인에 반영된다", () => {
  const chars = new Map([["c0", character(HISTORY, { boss_presets: CONFIG })]]);
  const card = fakeCard("c0", true);
  const root = fakeRoot([card]);
  bindPower(root, chars, (c, s) => heroInnerHtml(c, null, s), memStorage());
  root.on("click")(clickOn({ "[data-power-view]": viewButton("hunt", card) }));
  assert.deepEqual(head(card.innerHTML), ["4,100만", "12.13 측정"]);
  assert.match(card.innerHTML, /data-power-presets open>/);
  // 사냥을 장비 2로 지정해도 12-11·12-13 둘 다 장비 2라 최근 값은 그대로
  root.on("change")(clickOn({ "[data-power-key]": selectEl("hunt", "item", "2", card) }));
  assert.deepEqual(head(card.innerHTML), ["4,100만", "12.13 측정"]);
  // 하이퍼스탯을 3으로 지정하면 해당하는 날이 없어 세팅 미확인
  root.on("change")(clickOn({ "[data-power-key]": selectEl("hunt", "hyper_stat", "3", card) }));
  assert.deepEqual(head(card.innerHTML), ["4,540만", "세팅 미확인"]);
  root.on("click")(clickOn({ "[data-power-view]": viewButton("boss", card) }));
  assert.deepEqual(head(card.innerHTML), ["5,570만", "12.12 측정"]);
});

test("저장 키는 store 접두사를 쓰고 백업 내보내기 대상이다", async () => {
  const { exportAll } = await import("../web/js/store.js");
  const st = memStorage();
  saveView("hunt", st);
  saveSelection({ basic: { character_name: "테스트" } }, { boss: { item: 2 } }, st);
  assert.deepEqual(Object.keys(exportAll(st).data).sort(), ["power:presets:테스트", "power:view"]);
  assert.equal(load(VIEW_KEY, "boss", st), "hunt");
});
