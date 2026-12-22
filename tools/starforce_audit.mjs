// 스타포스 증가표 점검 도구 (읽기 전용).
// 수집 데이터(data/characters/*/latest.json)의 장비마다 starforce_option(스타포스로 오른 누적값)을 표(web/rules/starforce_stats.json)로
// 0성부터 더한 값과 비교한다. 표에 없는 (구간, 성급)은 미지수로 두고, 여러 장비의 방정식을 풀어 새로 확정할 수 있는 값을 제안한다.
//   사용법: node tools/starforce_audit.mjs [data/characters 경로]
// 콘솔에만 출력하고 파일을 쓰지 않는다. 표를 고치는 일은 사람이 한다 (docs/rules-sources.md "스타포스 증가표").
// 이 파일은 사이트(web/)로 복사되지 않도록 tools/ 에 둔다.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { attackStep, bracketOf, starOf, statPerStar } from "../web/js/calc/upgrade.js";
import { pickJob } from "../web/js/calc/hyperstat.js";

// upgrade.js 의 NO_STARFORCE·STAT_KEYS·ATK_KEYS·LOW_MAX 와 같은 기준 (그쪽은 export 하지 않아 따로 둔다)
const NO_STARFORCE = new Set(["엠블렘", "뱃지", "훈장", "포켓 아이템", "보조무기"]);
const STAT_KEYS = ["str", "dex", "int", "luk"];
const ATK_KEYS = ["attack_power", "magic_power"];
const ATK_LABEL = { attack_power: "공격력", magic_power: "마력" };
const LOW_MAX = 15;
const FALLBACK_JOB = { main: "STR", sub: "DEX", atk: "공격력" }; // 장갑의 공마 종류를 장비에서 알 수 없을 때만 쓰인다

function toNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/,/g, "").trim();
  if (s === "") return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
const num0 = (v) => { const n = toNum(v); return Number.isNaN(n) ? 0 : n; };

const bracketKey = (table, level) => { const b = bracketOf(table, level); return b == null ? "lt130" : String(b); };
const refText = (r) => `${r.slot} 착용 레벨 ${r.level} ${r.star}성 (캐릭터 ${r.character}, ${r.name})`;

// ---------- 입력 모으기 ----------

/** 현재 장비와 프리셋 장비를 모아 같은 장비는 하나로 친다. */
function collect(characters) {
  const seen = new Set();
  const list = [];
  let duplicates = 0;
  for (const c of Array.isArray(characters) ? characters : []) {
    const character = c?.name ?? c?.basic?.character_name ?? "(이름 없음)";
    const job = pickJob(c?.basic?.character_class, c?.stat).job ?? FALLBACK_JOB;
    const presets = c?.item_presets;
    const presetLists = Array.isArray(presets) ? presets : presets && typeof presets === "object" ? Object.values(presets) : [];
    for (const items of [c?.item, ...presetLists]) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const key = JSON.stringify([character, item.item_equipment_slot, item.item_name, toNum(item.item_level), starOf(item), item.starforce_option ?? null]);
        if (seen.has(key)) { duplicates++; continue; }
        seen.add(key);
        list.push({ item, job, ref: { character, slot: item.item_equipment_slot, name: item.item_name, level: toNum(item.item_level), star: starOf(item) } });
      }
    }
  }
  return { list, duplicates };
}

/**
 * 장비 전체를 점검에서 빼는 이유. 점검 대상이면 null. 기존 analyzeUpgrades 의 제외 규칙(제네시스 무기·슈페리얼·NO_STARFORCE)과 맞추되 다음이 다르다.
 *  - 주문서: analyzeUpgrades 는 starforce_scroll_flag 가 "사용"일 때만 빼지만, 여기서는 "미사용"이 아니면(정보 없음 포함) 뺀다. 실측 근거는 보수적으로 고른다.
 *  - 제네시스 무기: 통째로 빼지 않고 공마만 뺀다(genesisReason). 스탯은 표와 비교한다.
 *  - 0성은 비교할 값이 없어 뺀다.
 */
function exclusionReason(item, table) {
  const slot = item.item_equipment_slot, level = toNum(item.item_level);
  if (NO_STARFORCE.has(slot)) return "스타포스가 없는 부위";
  if (starOf(item) === 0) return "0성";
  if (!(level > 0)) return "착용 레벨 정보 없음";
  const sf = item.starforce_option;
  if (sf == null || typeof sf !== "object" || Object.keys(sf).length === 0) return "starforce_option 없음";
  if (item.starforce_scroll_flag !== "미사용") return "놀라운 장비 강화 주문서 사용(또는 정보 없음)";
  if ((table?.superior_name_patterns ?? []).some((p) => String(item.item_name ?? "").includes(p))) return "슈페리얼 장비";
  return null;
}

/** 공마만 점검에서 빼는 이유(스탯은 점검한다). 해당 없으면 null. 제네시스 무기는 22성 고정이라 공마가 성급 증가표를 따르지 않는다. */
function atkSkipReason(item) {
  return item.item_equipment_slot === "무기" && String(item.item_name ?? "").includes("제네시스") ? "제네시스 무기 공마(22성 고정)" : null;
}

// ---------- 장비별 계산 ----------

/**
 * 16성 이상 장갑은 스타포스 공마에 1~15성 몫(한 종류에만 붙음)과 16성 이상 몫(두 종류에 같은 값)이 섞여 있어
 * starforce_option 만으로는 1~15성 몫의 종류를 알 수 없다. 공격력-마력 차이가 1~15성 몫과 같으면 그 종류로 본다.
 * 차이가 0이고 공격력이 있으면 두 종류 모두에 붙은 것으로 본다. 그 밖에는 종류를 정할 수 없어 null(판정 불가)을 돌려준다.
 * 종류를 정하면 attackStep 이 그 종류를 쓰도록 옵션의 공마 키만 바꾼 사본을 돌려준다.
 */
function gloveProbe(item, table, star, obs) {
  const low = (table?.attack?.glove?.stars ?? []).filter((s) => s <= Math.min(star, LOW_MAX)).length * (table?.attack?.glove?.per ?? 0);
  if (!(low > 0)) return { item };
  const diff = obs.attack_power - obs.magic_power;
  let kinds = null;
  if (diff === low) kinds = ["attack_power"];
  else if (diff === -low) kinds = ["magic_power"];
  else if (diff === 0 && obs.attack_power > 0) kinds = ATK_KEYS;
  if (!kinds) return null;
  const sf = { ...item.starforce_option, attack_power: kinds.includes("attack_power") ? 1 : 0, magic_power: kinds.includes("magic_power") ? 1 : 0 };
  return { item: { ...item, starforce_option: sf } };
}

/** 한 장비를 점검한다. 방정식(미지수가 있는 비교)과 불일치(미지수 없이 어긋난 비교)를 돌려준다. */
function analyzeItem(item, ref, table, job, id) {
  const star = ref.star, level = ref.level, sf = item.starforce_option;
  const bk = bracketKey(table, level);
  const out = { equations: [], mismatches: [], compared: 0, unknown: false, note: null, undetermined: null, partial: null };
  const compare = (part, known, unknowns, observed) => {
    if (unknowns.length === 0) {
      out.compared++;
      if (observed !== known) out.mismatches.push({ ...ref, part, predicted: known, observed });
    } else {
      out.unknown = true;
      out.equations.push({ part, unknowns, value: observed - known, evidence: [ref] });
    }
  };

  // 스탯: 장비가 주는 스탯 종류마다 같은 값이다. 다만 1~15성은 직업 스탯에만, 16성 이상은 네 스탯에 붙는 장비가 있어,
  // 네 스탯이 모두 있고 값이 두 종류이며 그 차이가 1~15성 합과 같으면 큰 값은 1성부터, 작은 값은 16성부터 더한 것으로 비교한다.
  const statVals = [...new Set(STAT_KEYS.map((k) => num0(sf[k])).filter((v) => v > 0))];
  const compareStat = (part, from, observed) => {
    let known = 0;
    const unknowns = [];
    for (let s = from; s <= star; s++) {
      const v = statPerStar(table, level, s);
      if (v == null) unknowns.push(`stat:${bk}:${s}`);
      else known += v;
    }
    compare(part, known, unknowns, observed);
  };
  const lowStats = Array.from({ length: LOW_MAX }, (_, i) => statPerStar(table, level, i + 1));
  const split = statVals.length === 2 && STAT_KEYS.every((k) => num0(sf[k]) > 0) && star > LOW_MAX && lowStats.every((v) => v != null)
    && Math.abs(statVals[0] - statVals[1]) === lowStats.reduce((sum, v) => sum + v, 0);
  if (split) {
    compareStat("스탯", 1, Math.max(...statVals));
    compareStat("스탯(16성 이상 몫)", LOW_MAX + 1, Math.min(...statVals));
  } else if (statVals.length > 1) {
    out.compared++;
    out.mismatches.push({ ...ref, part: "스탯", note: `스탯 종류마다 값이 다름 (${statVals.join(", ")})` });
  } else if (statVals.length === 1) {
    compareStat("스탯", 1, statVals[0]);
  }

  // 공격력/마력
  const skip = atkSkipReason(item);
  if (skip) { out.partial = skip; return out; }
  const obs = { attack_power: num0(sf.attack_power), magic_power: num0(sf.magic_power) };
  if (ref.slot === "무기") {
    if (item.base_attack == null || item.etc_attack == null) { out.note = "기본·주문서 공격력 정보가 없어 공격력/마력을 비교하지 않음"; return out; }
    const kinds = ATK_KEYS.filter((k) => num0(item.base_attack[k]) + num0(item.etc_attack[k]) > 0 || obs[k] > 0);
    const prior = { attack_power: 0, magic_power: 0 };
    let firstUnknown = null;
    for (let s = 1; s <= star; s++) {
      const step = attackStep(table, item, s, prior, job);
      if (step.reason) { firstUnknown = s; break; } // 이후 성급은 앞 성급의 누적에 의존하므로 모두 미확인으로 묶는다
      for (const k of ATK_KEYS) prior[k] += step.attack[k];
    }
    for (const k of kinds) {
      const unknowns = [];
      // 무기 증가량은 그 무기의 기본·주문서 공마에 따라 달라 장비마다 미지수를 따로 둔다
      if (firstUnknown != null) for (let s = firstUnknown; s <= star; s++) unknowns.push(`weapon_atk:${bk}:${s}:${k === "attack_power" ? "ap" : "mp"}#${id}`);
      compare(ATK_LABEL[k], prior[k], unknowns, obs[k]);
    }
    return out;
  }

  const isGlove = ref.slot === "장갑";
  const cat = isGlove ? "glove_atk" : "armor_atk";
  let stepItem = item;
  if (isGlove && star > LOW_MAX) {
    const probe = gloveProbe(item, table, star, obs);
    if (!probe) {
      out.undetermined = `공격력-마력 차이(${obs.attack_power - obs.magic_power})가 1~15성 몫과 맞지 않아 1~15성 공마가 붙은 종류를 정할 수 없음`;
      return out;
    }
    stepItem = probe.item;
  }
  const known = { attack_power: 0, magic_power: 0 };
  const unknowns = [];
  for (let s = 1; s <= star; s++) {
    const step = attackStep(table, stepItem, s, null, job);
    if (step.reason) unknowns.push(`${cat}:${bk}:${s}`); // 장갑·방어구 16성 이상 값은 두 종류에 같게 붙는다
    else for (const k of ATK_KEYS) known[k] += step.attack[k];
  }
  for (const k of ATK_KEYS) compare(ATK_LABEL[k], known[k], unknowns, obs[k]);
  return out;
}

// ---------- 방정식 풀기 ----------

const uniqueRefs = (refs) => {
  const seen = new Set();
  return refs.filter((r) => { const t = refText(r); if (seen.has(t)) return false; seen.add(t); return true; });
};

/** 미지수가 하나뿐인 방정식으로 값을 확정하고, 대입하며 더 확정할 게 없을 때까지 반복한다. */
function solve(equations) {
  const merged = new Map();
  for (const eq of equations) {
    const unknowns = [...new Set(eq.unknowns)].sort();
    const id = `${unknowns.join("+")}=${eq.value}`;
    const hit = merged.get(id);
    if (hit) hit.evidence.push(...eq.evidence);
    else merged.set(id, { unknowns, value: eq.value, evidence: [...eq.evidence] });
  }
  const eqs = [...merged.values()];
  const solved = new Map(); // key → { value, evidence }
  const conflictKeys = new Set(); // 충돌하거나 표 오류가 의심되어 더는 풀지 않는 미지수
  const conflicts = [];
  const suspectMap = new Map();
  const suspect = (unknowns, sum, evidence) => {
    const id = `${unknowns.join("+")}=${sum}`;
    const hit = suspectMap.get(id);
    if (hit) hit.evidence.push(...evidence);
    else suspectMap.set(id, { unknowns, sum, evidence: [...evidence] });
  };
  const dead = new Set();

  const reduce = (eq) => {
    let value = eq.value;
    const rest = [], evidence = [...eq.evidence];
    for (const k of eq.unknowns) {
      if (solved.has(k)) { value -= solved.get(k).value; evidence.push(...solved.get(k).evidence); } else rest.push(k);
    }
    return { value, rest, evidence };
  };

  for (;;) {
    const proposals = new Map();
    for (const eq of eqs) {
      if (dead.has(eq) || eq.unknowns.some((k) => conflictKeys.has(k))) continue;
      const r = reduce(eq);
      if (r.rest.length === 0) {
        dead.add(eq);
        if (r.value !== 0) conflicts.push({ type: "모순", unknowns: eq.unknowns, value: eq.value, residual: r.value, evidence: uniqueRefs(r.evidence) });
      } else if (r.rest.length === 1) {
        const list = proposals.get(r.rest[0]) ?? [];
        list.push({ value: r.value, evidence: r.evidence });
        proposals.set(r.rest[0], list);
      }
    }
    if (proposals.size === 0) break;
    for (const [key, list] of proposals) {
      const values = [...new Set(list.map((p) => p.value))];
      if (values.length > 1) {
        conflictKeys.add(key);
        conflicts.push({ type: "충돌", key, candidates: list.map((p) => ({ value: p.value, evidence: uniqueRefs(p.evidence) })) });
      } else if (values[0] < 1) {
        // 성급마다 증가량은 1 이상이므로 1 미만이면 표 오류(또는 장비 정보 오류)를 의심한다
        conflictKeys.add(key);
        suspect([key], values[0], list.flatMap((p) => p.evidence));
      } else {
        solved.set(key, { value: values[0], evidence: uniqueRefs(list.flatMap((p) => p.evidence)) });
      }
    }
  }

  const unsolvedMap = new Map();
  for (const eq of eqs) {
    if (dead.has(eq) || eq.unknowns.some((k) => conflictKeys.has(k))) continue;
    const r = reduce(eq);
    if (r.rest.length < 2) continue;
    if (r.value < r.rest.length) { suspect(r.rest, r.value, r.evidence); continue; } // 미지수 N개의 합은 최소 N
    const id = `${r.rest.join("+")}=${r.value}`;
    const hit = unsolvedMap.get(id);
    if (hit) hit.evidence.push(...r.evidence);
    else unsolvedMap.set(id, { unknowns: r.rest, sum: r.value, average: r.value % r.rest.length === 0 ? r.value / r.rest.length : null, evidence: [...r.evidence] });
  }
  const unsolved = [...unsolvedMap.values()].map((u) => ({ ...u, evidence: uniqueRefs(u.evidence) }));
  const suspects = [...suspectMap.values()].map((u) => ({ ...u, evidence: uniqueRefs(u.evidence) }));
  return { solved, conflicts, unsolved, suspects };
}

/** 확정한 값을 표의 어느 칸에 넣을지 */
function locationOf(key, value) {
  const [kind, bk, star, extra] = key.split(":");
  const range = bk === "lt130" ? "착용 레벨 130 미만" : `${bk} 구간`;
  if (kind === "stat") return bk === "lt130" ? `stat (${range} ${star}성 +${value}, 표에 해당 구간이 없음)` : `stat.by_bracket["${bk}"] ${star}성 +${value}`;
  if (kind === "armor_atk") return `attack.armor_by_bracket["${bk}"]["${star}"] = ${value}`;
  if (kind === "glove_atk") return `장갑 ${range} ${star}성 공격력/마력 +${value} (현재 표에 장갑 16성 이상 칸이 없어 구조 추가가 필요)`;
  const [atk] = String(extra).split("#");
  return `무기 ${range} ${star}성 ${atk === "ap" ? "공격력" : "마력"} +${value} (이 무기 한정 값, attack.weapon 식으로 확인할 참고 자료)`;
}

const keyText = (key) => {
  const [kind, bk, star, extra] = key.split(":");
  const range = bk === "lt130" ? "130 미만" : `${bk} 구간`;
  const name = { stat: "스탯", armor_atk: "방어구 공마", glove_atk: "장갑 공마", weapon_atk: "무기 공마" }[kind] ?? kind;
  const atk = extra ? ` ${String(extra).split("#")[0] === "ap" ? "공격력" : "마력"}` : "";
  return `${name} ${range} ${star}성${atk}`;
};

// ---------- 점검 ----------

/**
 * characters: latest.json 내용의 배열 ({ basic, stat, item, item_presets }, 이름은 name 또는 basic.character_name).
 * table: starforce_stats.json.
 * 반환 { summary, mismatches, confirmed, conflicts, unsolved, suspects, undetermined, notes } (콘솔 출력은 formatAudit).
 */
export function auditStarforce(characters, table) {
  const { list, duplicates } = collect(characters);
  const excludedMap = new Map();
  const partialMap = new Map();
  const undetermined = [];
  const equations = [];
  const mismatches = [];
  const notes = [];
  const summary = { checked: 0, duplicates, matched: 0, mismatched: 0, withUnknown: 0, undetermined: 0, noInfo: 0 };
  let id = 0;
  for (const { item, job, ref } of list) {
    const reason = exclusionReason(item, table);
    if (reason) { excludedMap.set(reason, (excludedMap.get(reason) ?? 0) + 1); continue; }
    summary.checked++;
    const r = analyzeItem(item, ref, table, job, id++);
    equations.push(...r.equations);
    mismatches.push(...r.mismatches);
    if (r.note) notes.push(`${refText(ref)}: ${r.note}`);
    if (r.partial) partialMap.set(r.partial, (partialMap.get(r.partial) ?? 0) + 1);
    if (r.undetermined) undetermined.push({ ...ref, reason: r.undetermined });
    if (r.mismatches.length) summary.mismatched++;
    else if (r.undetermined) summary.undetermined++;
    else if (r.unknown) summary.withUnknown++;
    else if (r.compared > 0) summary.matched++;
    else summary.noInfo++;
  }
  const { solved, conflicts, unsolved, suspects } = solve(equations);
  const confirmed = [...solved].map(([key, s]) => ({ key, value: s.value, location: locationOf(key, s.value), evidence: s.evidence }));
  summary.excluded = [...excludedMap].map(([reason, count]) => ({ reason, count }));
  summary.partial = [...partialMap].map(([reason, count]) => ({ reason, count }));
  summary.confirmed = confirmed.length;
  summary.conflicts = conflicts.length;
  summary.unsolved = unsolved.length;
  summary.suspects = suspects.length;
  return { summary, mismatches, confirmed, conflicts, unsolved, suspects, undetermined, notes };
}

// ---------- 출력 ----------

/** auditStarforce 결과를 콘솔에 찍을 문장 목록으로 만든다. */
export function formatAudit(result) {
  const { summary: s } = result;
  const lines = [];
  lines.push("== 스타포스 증가표 점검 ==");
  lines.push(`검사한 장비 ${s.checked}개 (중복 ${s.duplicates}개는 하나로 침)`);
  lines.push(`  표와 일치 ${s.matched}개 / 불일치 ${s.mismatched}개 / 미확인 성급 포함 ${s.withUnknown}개${s.undetermined ? ` / 판정 불가 ${s.undetermined}개` : ""}${s.noInfo ? ` / 비교할 정보 없음 ${s.noInfo}개` : ""}`);
  lines.push(`  새로 확정한 값 ${s.confirmed}개 / 충돌 ${s.conflicts}개 / 표 오류 의심 ${s.suspects}개 / 풀리지 않은 방정식 ${s.unsolved}개`);
  if (s.excluded.length) lines.push(`제외: ${s.excluded.map((e) => `${e.reason} ${e.count}개`).join(", ")}`);
  if (s.partial.length) lines.push(`일부만 제외(스탯은 점검): ${s.partial.map((e) => `${e.reason} ${e.count}개`).join(", ")}`);

  const section = (title, rows, render) => {
    if (!rows.length) return;
    lines.push("", `-- ${title} (${rows.length}) --`);
    for (const row of rows) lines.push(...render(row));
  };
  const evidenceLines = (refs) => refs.map((r) => `    근거: ${refText(r)}`);

  section("불일치 (표 오류 가능성)", result.mismatches, (m) => [
    `  ${refText(m)} ${m.part}: ${m.note ?? `표 합계 ${m.predicted} / 관측 ${m.observed}`}`,
  ]);
  section("새로 확정한 값 (표에 넣을 곳)", result.confirmed, (c) => [`  ${c.location}`, ...evidenceLines(c.evidence)]);
  section("충돌", result.conflicts, (c) => {
    if (c.type === "모순") return [`  확정값과 모순: ${c.unknowns.map(keyText).join(" + ")} = ${c.value} 인데 확정값을 대입하면 ${c.residual} 남음`, ...evidenceLines(c.evidence)];
    const head = `  ${keyText(c.key)}: 서로 다른 값 ${c.candidates.map((x) => x.value).join(" / ")}`;
    return [head, ...c.candidates.flatMap((x) => [`    값 ${x.value} 의 근거`, ...evidenceLines(x.evidence).map((l) => `  ${l}`)])];
  });
  section("표 오류 의심 (성급마다 증가량은 1 이상인데 합이 모자람)", result.suspects, (u) => [
    `  미확인 ${u.unknowns.length}개의 합 = ${u.sum} (최소 ${u.unknowns.length}여야 함)`,
    `    미확인: ${u.unknowns.map(keyText).join(", ")}`,
    ...evidenceLines(u.evidence),
  ]);
  section("판정 불가 장비", result.undetermined, (u) => [`  ${refText(u)}: ${u.reason}`]);
  section("풀리지 않음", result.unsolved, (u) => [
    `  미확인 ${u.unknowns.length}개의 합 = ${u.sum}${u.average == null ? "" : ` (모두 같다면 평균 ${u.average})`}`,
    `    미확인: ${u.unknowns.map(keyText).join(", ")}`,
    ...evidenceLines(u.evidence),
  ]);
  if (result.notes.length) lines.push("", "-- 참고 --", ...result.notes.map((n) => `  ${n}`));
  return lines;
}

// ---------- CLI ----------

function loadCharacters(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, "latest.json");
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    try {
      out.push({ name, ...JSON.parse(readFileSync(file, "utf8")) });
    } catch (e) {
      console.error(`${file} 를 읽지 못해 건너뜀: ${e.message}`);
    }
  }
  return out;
}

function main(argv) {
  const dir = resolve(argv[0] ?? fileURLToPath(new URL("../data/characters", import.meta.url)));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`캐릭터 폴더를 찾을 수 없음: ${dir}`);
    return 1;
  }
  const tableFile = fileURLToPath(new URL("../web/rules/starforce_stats.json", import.meta.url));
  const table = JSON.parse(readFileSync(tableFile, "utf8"));
  const characters = loadCharacters(dir).map((c) => ({ ...c, name: c.basic?.character_name ?? c.name }));
  if (characters.length === 0) { console.error(`latest.json 이 있는 캐릭터 폴더가 없음: ${dir}`); return 1; }
  console.log(formatAudit(auditStarforce(characters, table)).join("\n"));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
