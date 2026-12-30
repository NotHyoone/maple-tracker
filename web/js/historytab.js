// 강화 탭의 내 기록: 스타포스·잠재능력 사용 기록을 기댓값과 비교 ("내 운")
import { esc, fmtNum, fmtInt, fmtSmall } from "./format.js";
import { fold, foldState } from "./fold.js";
import { starforceLuck, potentialLuck, luckText } from "./calc/luck.js";

function luckBar(p) {
  if (p == null) return "";
  const w = Math.round(p * 100);
  return `<div class="luckbar" title="${w}"><i style="left:${w}%"></i><span>운 나쁨</span><span>운 좋음</span></div>`;
}

function statusCard(state, history) {
  const days = Object.keys(history || {}).sort();
  if (!state?.oldest) {
    return '<div class="card"><h2>사용 기록</h2><p class="muted">아직 수집된 기록이 없습니다. 다음 자동 수집 때부터 스타포스·큐브·메소 재설정 기록을 모읍니다.</p></div>';
  }
  return `<div class="card"><h2>사용 기록</h2><p class="muted">${esc(state.oldest)}부터 집계됨${state.complete ? " (조회 가능한 기간 완료)" : " — 과거 기록은 수집할 때마다 남은 하루 API 호출 예산만큼 더 채웁니다"}. ` +
    `기록이 있는 날 ${fmtInt(days.length)}일. 공개 저장소라 원본 기록이 아닌 집계 숫자만 저장합니다.</p></div>`;
}

function starforceCard(r, since, alwaysFrom) {
  if (!r.total.n) {
    return `<div class="card"><h2>스타포스 운</h2><p class="muted">${esc(since)} 이후 비교할 수 있는 스타포스 기록이 없습니다.` +
      (r.excluded ? ` (이벤트·찬스타임·슈페리얼·개편 전 기록 ${fmtInt(r.excluded)}회는 제외)` : "") + "</p></div>";
  }
  const t = r.total;
  const catchPeriod = alwaysFrom ? `${esc(alwaysFrom)} 이전 기록 중 ` : "";
  const catchNote = alwaysFrom ? ` ${esc(alwaysFrom)}부터는 스타캐치 보너스가 항상 적용되어 그대로 반영했습니다.` : "";
  const rows = r.rows.filter((x) => x.n > 0).map((x) => `<tr><td>${x.star}→${x.star + 1}</td><td class="r">${fmtInt(x.n)}</td>` +
    `<td class="r">${fmtInt(x.success)} <span class="sub">/ ${fmtSmall(x.expSuccess, 1)}</span></td>` +
    `<td class="r">${fmtInt(x.destroy)} <span class="sub">/ ${fmtSmall(x.expDestroy, 1)}</span></td></tr>`).join("");
  const stepsId = "hist:sf-steps";
  const notes = (t.unknownCatch ? `<p class="muted">${catchPeriod}넥슨 API가 스타캐치 결과를 주지 않은 ${fmtInt(t.unknownCatch)}회는 <b>스타캐치를 매번 성공했다고 가정</b>했습니다. 스타캐치를 안 했다면 기대 성공 ${fmtSmall(t.expSuccessB, 1)}회 · 파괴 ${fmtSmall(t.expDestroyB, 1)}회로, 성공은 ${esc(luckText(r.successLuckB))}, 파괴는 ${esc(luckText(r.destroyLuckB))}입니다.</p>` : "") +
    `<p class="muted">총 ${fmtInt(t.n)}회 비교. 스타캐치 성공 여부와 파괴 방지를 시도마다 반영한 기대값입니다. 이벤트·찬스타임·슈페리얼·강화권·개편 전 기록 ${fmtInt(r.excluded)}회는 확률이 달라 제외했습니다.${catchNote}</p>`;
  return `<div class="card"><h2>스타포스 운 <span class="sub">${esc(since)} 이후</span></h2>
<div class="kv">
<div><span>성공 (실제 / 기대)</span><b>${fmtInt(t.success)} / ${fmtSmall(t.expSuccess, 1)}</b></div>
<div><span>파괴 (실제 / 기대)</span><b>${fmtInt(t.destroy)} / ${fmtSmall(t.expDestroy, 1)}</b></div>
</div>
<p><b>성공:</b> ${esc(luckText(r.successLuck))}</p>${luckBar(r.successLuck)}
<p><b>파괴:</b> ${esc(luckText(r.destroyLuck))}</p>${luckBar(r.destroyLuck)}
<details class="steps" data-fold="${stepsId}"${foldState(stepsId, false) ? " open" : ""}><summary>성급별 (시도 · 성공 실제/기대 · 파괴 실제/기대)</summary>
<table><thead><tr><th scope="col">성급</th><th scope="col" class="r">시도</th><th scope="col" class="r">성공</th><th scope="col" class="r">파괴</th></tr></thead><tbody>${rows}</tbody></table></details>
${fold({ id: "hist:sf-notes", title: "계산 방법·제외한 기록", body: notes })}</div>`;
}

function potentialCard(r, meta) {
  const ko = meta.grade_names;
  const months = Object.entries(r.mesoByMonth).sort().reverse().slice(0, 6);
  const meso = months.length ? fold({ id: "hist:pot-meso", title: `메소 재설정에 쓴 메소 (최근 ${months.length}개월)`,
    body: '<ul class="list">' + months.map(([m, v]) => `<li><span>${esc(m)}</span><span class="r">${fmtNum(v)} 메소</span></li>`).join("") + "</ul>",
  }) : "";
  if (!r.total.n) {
    return `<div class="card"><h2>잠재능력 운</h2><p class="muted">비교할 수 있는 큐브·재설정 기록이 없습니다.</p>${meso}</div>`;
  }
  const cubes = r.rows.filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  const count = new Set(cubes.map((x) => `${x.kind}|${x.name}`)).size;
  const rows = cubes.map((x) =>
    `<li><span>${esc(x.name)} · ${esc(ko[x.grade])}${x.kind === "additional" && !/에디셔널/.test(x.name) ? " (에디)" : ""}<br>` +
    `<span class="sub">${fmtInt(x.n)}회 · 등급 상승 ${fmtInt(x.up)} / 기대 ${fmtSmall(x.expUp, 1)}${x.guaranteed ? ` · 천장 ${x.guaranteed}회` : ""}</span></span>` +
    `<span class="r">${esc(luckText(x.luck))}</span></li>`).join("");
  const notes = `<p class="muted">천장으로 확정된 등급 상승은 확률 비교에서 뺐고, 레전드리 옵션 재설정(더 오를 등급 없음)·미라클 타임·비교할 확률표가 없는 큐브 ${fmtInt(r.excluded)}회도 제외했습니다. 메소는 공식 재설정 비용표로 계산한 값입니다(에디셔널은 출처 1곳).</p>`;
  return `<div class="card"><h2>잠재능력 운 <span class="sub">등급 상승 기준</span></h2>
<div class="kv"><div><span>등급 상승 (실제 / 기대)</span><b>${fmtInt(r.total.up)} / ${fmtSmall(r.total.expUp, 1)}</b></div>
<div><span>비교한 재설정</span><b>${fmtInt(r.total.n)}회</b></div></div>
<p><b>종합:</b> ${esc(luckText(r.total.luck))}</p>${luckBar(r.total.luck)}
${fold({ id: "hist:pot-rows", title: `큐브별 (${count}종)`, body: `<ul class="list">${rows}</ul>` })}${meso}
${fold({ id: "hist:pot-notes", title: "계산 방법·제외한 기록", body: notes })}</div>`;
}

export function renderHistoryTab(root, d) {
  const rules = d.rules.starforce;
  const since = rules.compare_since;
  const sf = starforceLuck(d.history, rules, { since });
  const pot = potentialLuck(d.history, d.rules.potentialMeta);
  root.innerHTML = statusCard(d.history_state, d.history) + starforceCard(sf, since, rules.starcatch?.always_from) + potentialCard(pot, d.rules.potentialMeta);
}
