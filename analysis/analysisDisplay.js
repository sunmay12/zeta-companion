// analysisDisplay.js — 화면용 표시: 주연/조연 추정, 간소화 프로필, 변경 요약·주요 사건
// analysisResult.js에서 이동(코드 변경 없음). 앞 파일(analysisUtil) 필요
(function (root) {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { LIM } = Core;
  if (typeof module !== "undefined" && module.exports) {
    require("./responseValidator.js"); // Node: 앞 파일 먼저
  }
  const { IMP, ROLES, dedupeItems, dice, maxImp, nameKeysOf, sameMeaning, unionCap } = S.res;

  // ---------- 화면용: 주연/조연, 간소화된 프로필 ----------
  // 대사 수는 참고만. AI 판단(profile.role)이 없는 예전 데이터용 추정치
  // 분류 근거가 없을 때의 임시 분류: 대사 수·관계 수·사건 수로는 주연을 만들지 않음 (주인공만 주연, 나머지는 AI 판단 전까지 조연)
  // 주연·조연 판단 근거에 제작자 기본 프로필(존재·분량·설정상 지위)을 든 경우를 걸러냄 (프롬프트 P4a의 보조 안전장치)
  const PROFILE_CITE =
    /제작자|기본\s*프로필|프로필(?:상|에|이|의|을|은|에서)|설정상|공식\s*설정|원작\s*설정|캐릭터\s*설정|기본\s*설정|설정(?:에|이)\s*(?:따르면|상세|구체)/;
  const roleCitesProfile = (reason) => PROFILE_CITE.test(String(reason || ""));
  function estimateRole(c) {
    return c.isUser ? "main" : "supporting";
  }
  const ROLE_CRITERIA = 2;
  const needsRoleReview = (a) =>
    !!a && a.roleCriteria !== ROLE_CRITERIA && (a.characters || []).some((c) => c.profile?.role);
  // 우선순위: 사용자 지정 > AI 판단 > 추정. 반환 { role, source: "user"|"ai"|"estimate" }
  function effectiveRole(c, analysis, { override = null, lines = 0 } = {}) {
    if (ROLES.has(override)) return { role: override, source: "user" };
    if (c?.profile?.role && ROLES.has(c.profile.role)) return { role: c.profile.role, source: "ai" };
    if (!c) return { role: "supporting", source: "estimate" };
    return { role: estimateRole(c, analysis, lines), source: "estimate" };
  }
  // 기본 프로필 표시값: 통합 프로필 우선, 없으면(예전 분석) 원본에서 짧게 추림. 원본 데이터는 그대로
  function displayProfile(c) {
    const p = c.profile;
    const legacyTraits = () =>
      c.traits
        .slice()
        .map((t, i) => ({ t, i }))
        .sort((a, b) => (b.t.evidence?.length || 0) - (a.t.evidence?.length || 0) || b.i - a.i)
        .map((x) => ({ text: x.t.text, evidence: x.t.evidence }));
    const traits = p?.coreTraits?.length ? p.coreTraits : dedupeItems(legacyTraits(), LIM.coreTraits);
    const actionsSrc = p?.keyActions?.length ? p.keyActions : c.observedActions.slice().reverse();
    const actions = dedupeItems(
      actionsSrc,
      LIM.keyActions,
      traits.map((t) => t.text)
    );
    // 대표 행동이 1개뿐이어도 2개가 기본으로 나오도록, 근거 있는 관찰 행동(최근순)에서 보충할 후보 풀 (저장 데이터는 그대로)
    const pool = dedupeItems(
      [...(p?.keyActions || []), ...c.observedActions.slice().reverse()],
      6,
      traits.map((t) => t.text)
    );
    return {
      summary: p?.summary || c.description || "",
      position: p?.position || "",
      traits: traits.slice(0, LIM.coreTraits),
      actions: actions.slice(0, LIM.keyActions),
      actionsPool: pool,
      state: c.currentState?.text || "",
      consolidated: !!p,
    };
  }

  // 최근 달라진 점: 같은 내용은 하나로(근거 모두 보존), 다른 변화는 별도 항목. 저장된 옛 항목과도 비교
  function mergeChanges(a, fresh, ctx, ch, ordOf) {
    const s = a.story,
      names = nameKeysOf(a);
    a.counters.change = a.counters.change || 1;
    for (const c of s.recentChanges) {
      if (!c.id) c.id = `c${a.counters.change++}`;
      if (!c.importance) c.importance = "medium";
    }
    const ensureOrder = (c) => {
      c.order = c.evidence?.length ? ordOf(c.evidence) : -1;
    };
    let list = s.recentChanges;
    for (const f of fresh) {
      const target =
        (f.mergesInto && list.find((x) => x.id === f.mergesInto)) ||
        list.find((x) => sameMeaning(x.text, f.text, names));
      if (target) {
        target.evidence = unionCap(target.evidence, f.evidence, LIM.evidencePerItem + 6); // 관련 대화는 모두 보존
        target.importance = maxImp(target.importance, f.importance);
        if (f.text.length > target.text.length && dice(f.text, target.text) >= 0.6) target.text = f.text; // 더 구체적인 표현 유지
        ensureOrder(target);
        ch.changesMerged = (ch.changesMerged || 0) + 1;
      } else {
        const c = {
          id: `c${a.counters.change++}`,
          text: f.text,
          evidence: f.evidence,
          importance: f.importance || "medium",
          addedAt: ctx.now,
        };
        ensureOrder(c);
        list = ctx.backfill ? [...list, c] : [c, ...list];
      }
    }
    // 저장된 항목끼리 남아 있는 의미 중복 정리 (앞쪽 = 더 최근 우선)
    const out = [];
    for (const c of list) {
      const dup = out.find((x) => sameMeaning(x.text, c.text, names));
      if (dup) {
        dup.evidence = unionCap(dup.evidence, c.evidence, LIM.evidencePerItem + 6);
        dup.importance = maxImp(dup.importance, c.importance);
      } else out.push(c);
    }
    s.recentChanges = out.slice(0, LIM.recentChanges);
  }
  // 화면용: 현재 상황과 겹치는 것·중요도 낮은 것 제외, 중요도 → 최근 순, 최대 5개 (저장 데이터는 그대로)
  function displayChanges(a, limit = LIM.shownChanges) {
    const s = a.story,
      names = nameKeysOf(a);
    return (s.recentChanges || [])
      .filter(
        (c) =>
          (c.importance || "medium") !== "low" &&
          !(s.currentSituation && sameMeaning(c.text, s.currentSituation, names))
      )
      .map((c, i) => ({ c, i }))
      .sort(
        (x, y) =>
          (IMP[y.c.importance] || 2) - (IMP[x.c.importance] || 2) || (y.c.order ?? -1) - (x.c.order ?? -1) || x.i - y.i
      )
      .slice(0, limit)
      .map((x) => x.c);
  }

  // 화면용 주요 사건: 굵직한 것만 (중요도 → 근거 수·참가자·후속 연결 순 점수, 최대 shownEvents개), 보여줄 때는 시간순 유지. 저장 데이터는 그대로
  function pickMajorEvents(events, limit = LIM.shownEvents) {
    const list = (events || []).filter(
      (e) => !e.hidden && e.status !== "speculation" && (e.importance || "high") !== "low"
    );
    if (list.length <= limit) return list;
    const follow = new Map();
    for (const e of list) if (e.followsUp) follow.set(e.followsUp, (follow.get(e.followsUp) || 0) + 1);
    const score = (e) =>
      (IMP[e.importance] || 3) * 100 +
      Math.min((e.evidence || []).length, 14) * 3 +
      (e.participants || []).length * 2 +
      (follow.get(e.id) || 0) * 4 +
      (e.status === "planned" ? -5 : 0);
    const top = new Set(
      list
        .map((e, i) => ({ e, i }))
        .sort((x, y) => score(y.e) - score(x.e) || x.i - y.i)
        .slice(0, limit)
        .map((x) => x.e)
    );
    return list.filter((e) => top.has(e));
  }

  Object.assign(Core, {
    needsRoleReview,
    roleCitesProfile,
    ROLE_CRITERIA,
    displayChanges,
    pickMajorEvents,
    estimateRole,
    effectiveRole,
    displayProfile,
  });

  Object.assign(S.res, {
    mergeChanges,
    roleCitesProfile,
  });
})(typeof self !== "undefined" ? self : globalThis);
