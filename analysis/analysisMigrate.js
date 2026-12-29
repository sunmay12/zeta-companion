// analysisMigrate.js — 기존 저장 분석 보정(migrateAnalysis): 값 재분류, 가족 정리, 직책 재배치
// analysisResult.js에서 이동(코드 변경 없음). 앞 파일(analysisUtil, responseValidator, analysisDisplay) 필요
(function (root) {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { nameKey } = Core;
  if (typeof module !== "undefined" && module.exports) {
    require("./analysisDisplay.js"); // Node: 앞 파일 먼저
  }
  const { PF, guardFor, guardReason, mergeChanges, similar, splitAppearanceList } = S.res;

  // 역할 칸에서 빠진 성격·외형 설명을 알맞은 영역으로: 같은 정보가 이미 있으면 연결만, 없고 근거가 있으면 성격/외형으로 이동, 근거 없으면 보류 (삭제 없음). 처리 개수 반환
  function routeMovedRoles(c, moved, now) {
    let n = 0;
    for (const m of moved || []) {
      const ev = m.from.evidence || [];
      if (m.heldRef) c.heldFacts = (c.heldFacts || []).filter((o) => o !== m.heldRef);
      const dupT = (c.traits || []).some((t) => similar(t.text, m.text, 0.8)),
        dupA = (c.appearance || []).some((x) => x.kind !== "group" && similar(x.text, m.text, 0.8));
      if ((m.kind === "trait" && dupT) || (m.kind === "looks" && dupA)) {
        n += 1;
        continue;
      }
      if (m.kind === "trait" && ev.length) {
        c.traits = [
          ...(c.traits || []),
          { text: m.text, basis: "inferred", evidence: ev, addedAt: now, movedFrom: "group.roles" },
        ];
        n += 1;
        continue;
      }
      if (m.kind === "looks" && ev.length) {
        c.appearance = [
          ...(c.appearance || []),
          {
            text: m.text,
            kind: "other",
            persistence: "permanent",
            evidence: ev,
            addedAt: now,
            movedFrom: "group.roles",
          },
        ];
        n += 1;
        continue;
      }
      if (!(c.heldFacts || []).some((o) => o.text === m.text && /역할 아님/.test(o.reason || "")))
        c.heldFacts = [
          ...(c.heldFacts || []),
          {
            kind: "group",
            group: "",
            roles: [],
            text: m.text,
            evidence: ev,
            movedFrom: m.from.group || m.from.movedFrom || "",
            reason: "역할 아님(성격·외형 설명, 근거 없음)",
            at: now,
          },
        ].slice(-20);
      n += 1;
    }
    return n;
  }
  // 저장된 분석 전체에 적용 (옛 데이터 정리). 바뀐 항목 수 반환
  function splitFactsInPlace(a) {
    let n = 0;
    const g = guardFor(a),
      pf = PF(),
      now = new Date().toISOString();
    for (const c of a?.characters || []) {
      const r = splitAppearanceList(c.appearance, g);
      if (r.changed) {
        c.appearance = r.list;
        n += r.changed;
        if (r.held.length)
          c.heldFacts = [
            ...(c.heldFacts || []),
            ...r.held.filter((h) => !(c.heldFacts || []).some((o) => o.text === h.text && o.kind === h.kind)),
          ].slice(-20);
      }
      // 역할 칸에 저장돼 있던 성격·외형 설명: 같은 성격이 이미 있으면 연결(중복 추가 안 함), 없고 근거가 있으면 성격/외형으로 이동, 아니면 보류 (삭제 없음)
      n += routeMovedRoles(
        c,
        [
          ...(r.moved || []),
          ...heldRoleMisfits(c).map((h) => ({
            kind: pf.roleKind(h.text) === "looks" ? "looks" : "trait",
            text: h.text,
            from: h,
            heldRef: h,
          })),
        ],
        now
      );
    }
    return n;
  }
  // 보류 목록에 남은 "역할"인데 실제로는 성격·외형 설명인 항목
  function heldRoleMisfits(c) {
    const pf = PF();
    if (!pf) return [];
    return (c.heldFacts || []).filter(
      (h) =>
        (h.kind === "group" || h.kind === "affiliation") &&
        /그룹명 없는 역할/.test(h.reason || "") &&
        ["trait", "looks"].includes(pf.roleKind(h.text))
    );
  }
  // step38: 가문은 제작자 기본 프로필에 명시된 것만 인정. 대화·AI 유래 가문 값(자기/상대/군더더기/다른 인물 이름 등)은 제거
  // 제작자 프로필 출처(source=profile) 값은 프로필 원문과 일치하거나(프로필 확인 불가 시) 유효하면 유지. 제거한 값은 다른 항목으로 옮기지 않음(백업은 서비스에서)
  function familyKeep(c, it, profiles, g) {
    if (it.source !== "profile") return false;
    if (guardReason("family", it.text, g, { source: "profile" })) return false;
    const pf = PF();
    const keys = [c.name, ...(c.aliases || [])].map(nameKey);
    const prof = (profiles || []).find((p) => keys.includes(nameKey(p.name)));
    if (!prof || !pf?.parseFacts) return true; // 프로필을 확인할 수 없으면 건드리지 않음
    const fam = pf.parseFacts(prof.description || "").family;
    return !!fam && (pf.similar ? pf.similar(fam, it.text) : fam === it.text); // 제작자 프로필에 실제로 적힌 가문과 같은 값만 유지
  }
  const familyItems = (a, profiles) => {
    const g = guardFor(a),
      out = [];
    for (const c of a?.characters || []) {
      for (const it of c.appearance || []) if (it.kind === "family" && !familyKeep(c, it, profiles, g)) out.push(it);
      for (const it of c.heldFacts || []) if (it.kind === "family") out.push(it); // 과거에 보류된 잘못된 가문 값도 정리
    }
    return out;
  };
  function needsFamilyPurge(a, profiles) {
    return familyItems(a, profiles).length > 0;
  }
  function purgeFamily(a, profiles) {
    const rm = new Set(familyItems(a, profiles));
    let n = 0;
    for (const c of a?.characters || [])
      for (const k of ["appearance", "heldFacts"])
        if (Array.isArray(c[k])) {
          const keep = c[k].filter((it) => !rm.has(it));
          n += c[k].length - keep.length;
          c[k] = keep;
        }
    return n;
  }
  function needsFactSplit(a) {
    const g = guardFor(a);
    return (a?.characters || []).some(
      (c) => splitAppearanceList(c.appearance, g).changed || heldRoleMisfits(c).length > 0
    );
  }
  function migrateAnalysis(a) {
    if (!a) return a;
    const st = a.analysisState || (a.analysisState = {});
    if (st.initialAnalysisCompleted === undefined) st.initialAnalysisCompleted = false;
    a.story = a.story || {};
    for (const k of ["recentChanges", "recentEvents", "currentSituationEvidence"])
      if (!Array.isArray(a.story[k])) a.story[k] = [];
    if (!Array.isArray(a.unlinked)) a.unlinked = [];
    a.counters = a.counters || { event: 1, relationship: 1 };
    if (a.story.recentChanges.length && typeof mergeChanges === "function")
      mergeChanges(a, [], { now: null, backfill: false }, {}, () => -1); // 옛 데이터의 의미 중복 정리 (근거 보존)
    a.schema = 2;
    return a;
  }

  Object.assign(Core, {
    needsFactSplit,
    needsFamilyPurge,
    purgeFamily,
    splitFactsInPlace,
    migrateAnalysis,
  });

  Object.assign(S.res, {
    routeMovedRoles,
    splitFactsInPlace,
  });
})(typeof self !== "undefined" ? self : globalThis);
