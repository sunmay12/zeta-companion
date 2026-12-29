// analysisMerge.js — 누적 병합(mergeAnalysis), 인물 통합·명단 보정, 검토 표시
// analysisResult.js에서 이동(코드 변경 없음). 앞 파일 전부 필요
(function (root) {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { LIM, norm, clone, uniq, nameKey, characterIdFor } = Core;
  if (typeof module !== "undefined" && module.exports) {
    require("./analysisMigrate.js"); // Node: 앞 파일 먼저
  }
  const {
    PF,
    adaptRelations,
    dedupeItems,
    guardFor,
    maxImp,
    mergeChanges,
    nameKeysOf,
    quoteIn,
    refreshGenre,
    relFix,
    roleCitesProfile,
    routeMovedRoles,
    sameEvent,
    similar,
    splitAppearanceList,
    splitFactsInPlace,
    unionCap,
  } = S.res;

  // =====================================================================
  // 5) 누적 병합
  // =====================================================================
  function emptyAnalysis(conversationId) {
    return {
      conversationId,
      characters: [],
      roleCriteria: 2, // 주연/조연 판단 기준 버전 (서사적 중요도 기준, 이전 버전은 다음 분석에서 재평가)
      unlinked: [], // 분석 중 발견됐지만 기존 인물과 연결 못 한 이름 (인물 목록에는 표시 안 함)
      events: [],
      relationships: [],
      story: {
        summary: "",
        currentSituation: "",
        currentSituationEvidence: [],
        recentChanges: [],
        recentEvents: [],
        updatedAt: null,
      },
      counters: { event: 1, relationship: 1 },
      analysisState: {
        lastAnalyzedMessageId: null,
        lastAnalyzedOrder: -1,
        lastAnalyzedAt: null,
        analysisVersion: null,
        status: "none",
        lastError: null,
        lastWarnings: 0,
        skippedMessages: 0,
        initialAnalysisCompleted: false,
      },
    };
  }

  // =====================================================================
  // 분석 결과 재검토 표시: 수정된 메시지 근거 항목에 needsReview (선택적 재검토용)
  // =====================================================================
  function reviewTargets(a) {
    const out = [];
    for (const c of a.characters) {
      for (const t of c.traits) out.push(t);
      for (const x of c.observedActions) out.push(x);
      if (c.currentState) out.push(c.currentState);
      for (const h of c.stateHistory) out.push(h);
    }
    for (const e of a.events) out.push(e);
    for (const r of a.relationships) out.push(r);
    for (const x of a.story.recentChanges) out.push(x);
    return out;
  }
  function flagReview(analysis, ids, now) {
    const set = new Set(ids);
    let n = 0;
    for (const it of reviewTargets(analysis)) {
      if ((it.evidence || []).some((id) => set.has(id)) && !it.needsReview) {
        it.needsReview = true;
        it.reviewFlaggedAt = now;
        n += 1;
      }
    }
    const s = analysis.story;
    if ((s.currentSituationEvidence || []).some((id) => set.has(id)) && !s.currentSituationNeedsReview) {
      s.currentSituationNeedsReview = true;
      n += 1;
    }
    return n;
  }
  function clearReview(analysis, ids, now) {
    const set = new Set(ids);
    for (const it of reviewTargets(analysis)) {
      if (it.needsReview && (it.evidence || []).some((id) => set.has(id))) {
        it.needsReview = false;
        it.reviewedAt = now;
      }
    }
    const s = analysis.story;
    if (s.currentSituationNeedsReview && (s.currentSituationEvidence || []).some((id) => set.has(id)))
      s.currentSituationNeedsReview = false;
  }
  const countReview = (a) =>
    reviewTargets(a).filter((x) => x.needsReview).length + (a.story.currentSituationNeedsReview ? 1 : 0);

  // 근거 메시지의 현재 대화 순서(order)로 순서 값 재계산
  // order는 대화 내 위치 → 과거 메시지가 앞에 끼면 밀림 → 저장값 불신, 매번 근거에서 계산
  function refreshOrders(a, orderOf) {
    const ord = (ev) => (ev && ev.length ? Math.max(...ev.map((id) => orderOf(id))) : -1);
    for (const e of a.events) e.order = ord(e.evidence);
    for (const r of a.relationships) {
      r.asOfOrder = ord(r.evidence);
      for (const h of r.history || []) if (h.evidence) h.order = ord(h.evidence);
    }
    for (const c of a.characters) {
      if (c.currentState) c.currentState.order = ord(c.currentState.evidence);
      for (const h of c.stateHistory || []) if (h.evidence) h.order = ord(h.evidence);
    }
    a.story.currentSituationOrder = ord(a.story.currentSituationEvidence);
    return a;
  }

  function findCharacter(analysis, name, aliases = []) {
    const keys = new Set([nameKey(name), ...aliases.map(nameKey)].filter(Boolean));
    return (
      analysis.characters.find(
        (c) =>
          keys.has(nameKey(c.name)) ||
          c.aliases.some((a) => keys.has(nameKey(a))) ||
          (c.realName && keys.has(nameKey(c.realName.text)))
      ) || null
    );
  }

  function addCharacter(analysis, name, { isUser = false, evidence = [], now }) {
    const c = {
      id: characterIdFor(name),
      name: norm(name),
      aliases: [],
      isUser,
      description: "",
      traits: [],
      observedActions: [],
      currentState: null,
      stateHistory: [],
      conflicts: [],
      evidence: evidence.slice(0, LIM.evidencePerCharacter),
      updatedAt: now,
    };
    analysis.characters.push(c);
    return c;
  }

  function ensureCharacter(analysis, name, ctx, evidence = []) {
    let c = findCharacter(analysis, name);
    if (!c) c = addCharacter(analysis, name, { isUser: ctx.userKeys.has(nameKey(name)), evidence, now: ctx.now });
    else if (ctx.userKeys.has(nameKey(c.name))) c.isUser = true;
    return c;
  }

  // ---- 인물 명단 규칙: 분석은 수집 단계에서 만든 인물(ctx.knownKeys)만 갱신, 새 프로필은 만들지 않음 ----
  function noteUnlinked(a, name, kind, evidence, now) {
    const key = nameKey(name);
    if (!key) return;
    a.unlinked = a.unlinked || [];
    const ex = a.unlinked.find((u) => nameKey(u.name) === key);
    if (ex) {
      ex.mentions = (ex.mentions || 1) + 1;
      ex.kinds = uniq([...(ex.kinds || []), kind]);
      ex.evidence = unionCap(ex.evidence || [], evidence || [], 6);
      ex.lastAt = now;
    } else
      a.unlinked.push({
        name: norm(name),
        kinds: [kind],
        evidence: (evidence || []).slice(0, 6),
        mentions: 1,
        firstAt: now,
        lastAt: now,
        status: "unlinked",
        reason: "기존 인물과 연결할 수 없음(확인 필요)",
      });
    a.unlinked = a.unlinked.slice(-60);
  }
  // 반환 null = 미연결(기록만 하고 건너뜀). knownKeys 없으면(예전 호출) 기존처럼 생성
  function resolveCharacter(a, name, ctx, evidence = [], kind = "mention") {
    const c = findCharacter(a, name);
    if (c) {
      if (ctx.userKeys.has(nameKey(c.name))) c.isUser = true;
      return c;
    }
    const k = nameKey(name);
    if (!ctx.knownKeys || ctx.userKeys.has(k) || ctx.knownKeys.has(k))
      return addCharacter(a, name, { isUser: ctx.userKeys.has(k), evidence, now: ctx.now });
    noteUnlinked(a, name, kind, evidence, ctx.now);
    return null;
  }

  // 말한 사람은 AI가 빠뜨려도 등장인물로 등록 (프로필 없는 조연 포함)
  function ensureSpeakers(analysis, chunk, ctx) {
    for (const m of chunk) {
      if (m.type === "narration" || !m.speaker) continue;
      const c = ensureCharacter(analysis, m.speaker, ctx, [m.id]);
      if (!c.evidence.includes(m.id)) c.evidence = unionCap(c.evidence, [m.id], LIM.evidencePerCharacter);
    }
  }

  // 통합 프로필 병합: 원본 traits/observedActions/stateHistory는 건드리지 않고 "표시용 요약"만 갱신
  //  - 목록은 AI가 이전 프로필과 합쳐 다시 쓴 것을 받되, 코드에서 같은 뜻 제거·개수 제한 (대화가 늘어도 길어지지 않음)
  //  - 비어 있는 응답은 기존 유지, 과거(backfill) 대화만 추가된 경우 요약 덮어쓰지 않음
  function mergeProfile(c, vp, ctx) {
    const prev = c.profile || { summary: "", role: null, roleReason: "", coreTraits: [], keyActions: [] };
    const next = { ...prev, coreTraits: prev.coreTraits || [], keyActions: prev.keyActions || [] };
    if (vp.summary && !(ctx.backfill && prev.summary)) next.summary = vp.summary;
    if (vp.position && !(ctx.backfill && prev.position)) next.position = vp.position;
    if (vp.subtitle && !(ctx.backfill && prev.subtitle)) {
      // 대표 부제목: 근거 문구가 원문에 있어야 반영, 같은 인물의 성격·외형 문구와 같으면 제외
      const pfm = PF(),
        keys = [c.name, ...(c.aliases || [])].map(nameKey),
        prof = (ctx.profiles || []).find((p) => keys.includes(nameKey(p.name)));
      const ok = vp.subtitle.source === "chat" || (prof && quoteIn(vp.subtitle.quote, prof.description));
      const excl = [
        ...(c.traits || []).map((x) => x.text),
        ...(prev.coreTraits || []).map((x) => x.text),
        ...(c.appearance || [])
          .filter(
            (x) =>
              !["group", "affiliation", "rank", "job", "age", "gender", "height", "weight", "kin", "species"].includes(
                x.kind
              )
          )
          .map((x) => x.text),
      ];
      const t = ok && pfm?.safeLabel ? pfm.safeLabel(vp.subtitle.text, { exclude: excl }) : "";
      if (t) next.subtitle = { ...vp.subtitle, text: t, at: ctx.now };
      else ctx.ch && (ctx.ch.subtitleDropped = (ctx.ch.subtitleDropped || 0) + 1);
    }
    const withEvidence = (items, olds) =>
      items.map((it) => {
        const old = olds.find((o) => similar(o.text, it.text));
        return { text: it.text, evidence: unionCap(old?.evidence || [], it.evidence || [], LIM.evidencePerItem) };
      });
    if (vp.coreTraits.length && !(ctx.backfill && prev.coreTraits.length)) {
      next.coreTraits = withEvidence(dedupeItems(vp.coreTraits, LIM.coreTraits), prev.coreTraits);
    }
    if (vp.keyActions.length && !(ctx.backfill && prev.keyActions.length)) {
      // 대표 행동은 특징과 같은 말이면 제외 (역할 분리)
      next.keyActions = withEvidence(
        dedupeItems(
          vp.keyActions,
          LIM.keyActions,
          next.coreTraits.map((t) => t.text)
        ),
        prev.keyActions
      );
    }
    if (vp.role && roleCitesProfile(vp.roleReason)) {
      /* 제작자 프로필을 근거로 든 분류는 반영하지 않음 (기존 분류 유지, 다음 대화 근거로 다시 판단) */ ctx.ch &&
        (ctx.ch.roleIgnored = (ctx.ch.roleIgnored || 0) + 1);
    } else if (vp.role) {
      // AI 분류 갱신: 바뀔 때는 변경 근거(roleReason) 필수, 같은 분류면 이유만 보강 (새 근거 없이 뒤집지 않음)
      if (!prev.role || prev.role === vp.role) {
        next.role = vp.role;
        next.roleReason = vp.roleReason || prev.roleReason || "";
        next.roleAt = ctx.now;
      } else if (vp.roleReason && !(ctx.backfill && prev.role)) {
        next.roleHistory = [
          ...(prev.roleHistory || []),
          { role: prev.role, reason: prev.roleReason || "", until: ctx.now },
        ].slice(-6);
        next.role = vp.role;
        next.roleReason = vp.roleReason;
        next.roleAt = ctx.now;
        ctx.ch && (ctx.ch.roleChanges = (ctx.ch.roleChanges || 0) + 1);
      }
    }
    next.updatedAt = ctx.now;
    c.profile = next;
  }

  // ---------- 이름·직책·호칭 / 외적 특징 / 주인공과의 관계 / 동일 인물 통합 ----------
  const SINGLE_APPEAR = new Set([
    "hair_color",
    "eyes",
    "skin",
    "height",
    "age",
    "weight",
    "affiliation",
    "species",
    "gender",
    "rank",
    "job",
  ]); // 하나만 가능한 지속 특징 → 충돌 시 덮어쓰지 않고 보관
  const hasName = (o, key) => nameKey(o.name) === key || (o.aliases || []).some((x) => nameKey(x) === key);
  const addCandidate = (c, text, reason, evidence, now) => {
    const key = nameKey(text);
    if (!key || nameKey(c.name) === key || (c.realName && nameKey(c.realName.text) === key)) return;
    c.nameCandidates = c.nameCandidates || [];
    const ex = c.nameCandidates.find((x) => nameKey(x.text) === key);
    if (ex) {
      ex.evidence = unionCap(ex.evidence || [], evidence || [], LIM.evidencePerItem);
      return;
    }
    c.nameCandidates = [
      ...c.nameCandidates,
      { text: norm(text), reason: reason || "", evidence: (evidence || []).slice(0, LIM.evidencePerItem), at: now },
    ].slice(-LIM.nameCandidates);
  };

  // 이름 보완: 확정 이름은 별도 필드(realName)에 저장, 기존 name(식별자)·직책·호칭은 그대로
  function mergeIdentity(a, c, vi, ctx, ch) {
    if (vi.title) {
      if (!c.title) c.title = vi.title;
      else if (!similar(c.title, vi.title) && !(c.honorifics || []).some((h) => nameKey(h) === nameKey(vi.title)))
        c.honorifics = [...(c.honorifics || []), vi.title];
    }
    for (const h of vi.honorifics) {
      if (nameKey(h) === nameKey(c.name) || nameKey(h) === nameKey(c.title || "")) continue;
      c.honorifics = c.honorifics || [];
      if (!c.honorifics.some((x) => nameKey(x) === nameKey(h))) c.honorifics.push(h);
    }
    if (c.honorifics) c.honorifics = c.honorifics.slice(0, LIM.honorifics);
    if (vi.realName) {
      const key = nameKey(vi.realName);
      const other = a.characters.find((o) => o !== c && hasName(o, key));
      if (key === nameKey(c.name)) c.nameStatus = "confirmed";
      else if (other) {
        addCandidate(c, vi.realName, `같은 이름의 다른 프로필(${other.name})이 있어 확인 필요`, vi.evidence, ctx.now);
        ch.nameConflicts += 1;
      } else if (c.realName && nameKey(c.realName.text) !== key) {
        addCandidate(c, vi.realName, "이미 확인된 이름과 달라 확인 필요", vi.evidence, ctx.now);
        ch.nameConflicts += 1;
      } else if (!c.realName) {
        c.realName = { text: vi.realName, evidence: vi.evidence, at: ctx.now };
        if (!c.aliases.some((x) => nameKey(x) === key))
          c.aliases = [...c.aliases, vi.realName].slice(-(LIM.aliases + 2)); // 이름으로 불려도 같은 인물로 찾아지게
        c.nameStatus = "confirmed";
        c.nameCandidates = (c.nameCandidates || []).filter((x) => nameKey(x.text) !== key);
        ch.namesFound += 1;
      } else c.realName.evidence = unionCap(c.realName.evidence || [], vi.evidence, LIM.evidencePerItem);
    }
    for (const x of vi.nameCandidates) addCandidate(c, x.text, x.reason, [], ctx.now);
    if (!c.realName && c.nameStatus !== "confirmed") {
      if (vi.nameKnown === true) c.nameStatus = "confirmed";
      else if (vi.nameKnown === false) c.nameStatus = "unconfirmed";
    }
  }

  // 외적 특징: 같은 특징은 합치고, 지속 특징 충돌은 덮어쓰지 않고 보관, 일시적 묘사는 따로
  // 그룹 소속·역할: 그룹명과 역할을 하나의 항목으로 유지. 같은 그룹이면 역할 합침, 과거/현재 변화·역할 변경은 이력으로 (출처·근거 보존)
  function mergeGroup(c, it, ctx, ch) {
    const pf = PF(),
      key = nameKey(it.group),
      period = it.period === "past" ? "past" : "current";
    if (pf?.partitionRoles && Array.isArray(it.roles)) {
      const pr = pf.partitionRoles(it.roles);
      if (pr.moved.length) {
        routeMovedRoles(
          c,
          pr.moved.map((m) => ({ kind: m.kind, text: m.text, from: it })),
          ctx.now
        );
        it = { ...it, roles: pr.roles };
      }
    } // 병합 단계에서도 역할 의미 재검증 (성격·외형은 해당 영역으로, 불명은 보류)
    const cur = c.appearance.find((x) => x.kind === "group" && nameKey(x.group) === key);
    const mk = (roles) => pf.groupText({ group: cur?.group || it.group, roles });
    if (!cur) {
      c.appearance.push({
        text: pf.groupText({ group: it.group, roles: it.roles }),
        kind: "group",
        group: it.group,
        roles: it.roles,
        period,
        persistence: "permanent",
        evidence: it.evidence,
        addedAt: ctx.now,
        ...(it.source === "profile" ? { source: "profile" } : {}),
      });
      return;
    }
    cur.evidence = unionCap(cur.evidence, it.evidence, LIM.evidencePerItem);
    if (cur.source === "profile" && it.source !== "profile") delete cur.source; // 대화로도 확인됨
    const rolesNow = cur.roles || [],
      union = [...new Set([...rolesNow, ...it.roles])];
    const changedPeriod = (cur.period || "current") !== period,
      newRole = it.roles.some((r) => !rolesNow.includes(r));
    if (!changedPeriod && !newRole) return;
    if (ctx.backfill) {
      if (newRole) {
        cur.roles = union;
        cur.text = mk(union);
      }
      return;
    } // 과거 대화 추가분은 현재 상태를 뒤집지 않음
    if (changedPeriod || it.supersedes) {
      // 소속 변경(현재↔과거)·역할 교체 → 이전 상태를 이력으로 남김
      c.appearanceHistory = [
        ...(c.appearanceHistory || []),
        {
          text: cur.text,
          kind: "group",
          group: cur.group,
          roles: rolesNow,
          period: cur.period || "current",
          evidence: cur.evidence,
          until: ctx.now,
        },
      ].slice(-LIM.appearHistory);
      cur.period = period;
      cur.roles = it.supersedes ? it.roles : union;
      cur.text = mk(cur.roles);
      cur.evidence = it.evidence;
      cur.addedAt = ctx.now;
    } else {
      cur.roles = union;
      cur.text = mk(union);
    }
    ch.groupChanges = (ch.groupChanges || 0) + 1;
  }
  // 그룹명 없이 역할만 나온 항목(heldFacts): 현재 소속 그룹이 정확히 하나이고 근거가 있을 때만 그 그룹에 연결, 아니면 보류 (그룹명 추측 금지)
  function attachHeldRoles(c, held, ctx, ch) {
    const pf = PF();
    c.heldFacts = c.heldFacts || [];
    for (const h of held || []) {
      const role = String(h.text || "").trim(),
        isRole = pf && pf.GROUP_ROLES.includes(role);
      const currents = (c.appearance || []).filter((x) => x.kind === "group" && (x.period || "current") === "current");
      if (isRole && h.evidence?.length && currents.length === 1) {
        mergeGroup(
          c,
          {
            kind: "group",
            group: currents[0].group,
            roles: [role],
            period: "current",
            evidence: h.evidence,
            supersedes: false,
          },
          ctx,
          ch
        );
        continue;
      }
      if (!c.heldFacts.some((o) => o.text === h.text && o.kind === h.kind))
        c.heldFacts = [...c.heldFacts, { ...h, at: ctx.now }].slice(-20);
    }
  }
  function mergeAppearance(c, items, ctx, ch) {
    c.appearance = c.appearance || [];
    c.appearanceHistory = c.appearanceHistory || [];
    c.appearanceConflicts = c.appearanceConflicts || [];
    for (const it of items) {
      if (it.kind === "group" && it.group) {
        mergeGroup(c, it, ctx, ch);
        continue;
      } // 그룹명+역할은 그룹 단위로 묶어 병합
      const same = c.appearance.find((x) => x.kind === it.kind && similar(x.text, it.text, 0.7));
      if (same) {
        same.evidence = unionCap(same.evidence, it.evidence, LIM.evidencePerItem);
        if (same.source === "profile" && it.source !== "profile") delete same.source; // 대화로도 확인됨
        if (same.persistence === "temporary" && it.persistence === "permanent") same.persistence = "permanent";
        continue;
      }
      if (it.persistence === "permanent" && SINGLE_APPEAR.has(it.kind)) {
        // 설정(profile)과 대화(chat) 값은 서로 덮어쓰지 않고 각각 보관 (충돌은 같은 출처끼리만 판단)
        const cur = c.appearance.find(
          (x) =>
            x.kind === it.kind &&
            x.persistence === "permanent" &&
            (x.source === "profile") === (it.source === "profile")
        );
        if (cur) {
          if (it.supersedes && !ctx.backfill) {
            c.appearanceHistory = [
              ...c.appearanceHistory,
              { text: cur.text, kind: cur.kind, evidence: cur.evidence, until: ctx.now },
            ].slice(-LIM.appearHistory);
            Object.assign(cur, { text: it.text, evidence: it.evidence, addedAt: ctx.now });
          } else {
            if (!c.appearanceConflicts.some((x) => nameKey(x.text) === nameKey(it.text)))
              c.appearanceConflicts = [
                ...c.appearanceConflicts,
                { kind: it.kind, text: it.text, evidence: it.evidence, at: ctx.now },
              ].slice(-LIM.conflicts);
            ch.appearanceConflicts += 1;
          }
          continue;
        }
      }
      c.appearance.push({
        text: it.text,
        kind: it.kind,
        persistence: it.persistence,
        evidence: it.evidence,
        addedAt: ctx.now,
        ...(it.source === "profile" ? { source: "profile" } : {}),
      });
    }
    const perm = c.appearance.filter((x) => x.persistence === "permanent").slice(-LIM.appearPermanent);
    const temp = c.appearance.filter((x) => x.persistence !== "permanent").slice(-LIM.appearTemporary);
    c.appearance = c.appearance.filter((x) => perm.includes(x) || temp.includes(x));
  }

  // 주인공과의 관계 중요도 (주연/조연과 별도 저장). 변화는 시간순 이력으로, 현재는 가장 최근 근거 기준
  function mergeProtagRel(c, vr, ctx, ordOf, ch) {
    if (c.isUser) return;
    const cur = c.protagRel;
    const ord = ordOf(vr.evidence);
    const fresh = {
      status: vr.status,
      stage: vr.stage,
      importance: vr.importance,
      reason: vr.reason,
      evidence: vr.evidence,
      order: ord,
      updatedAt: ctx.now,
    };
    if (!cur) {
      c.protagRel = { ...fresh, history: [] };
      ch.protagRelChanges += 1;
      return;
    }
    const curOrd = cur.order ?? ordOf(cur.evidence);
    const push = (e) => {
      cur.history = [...(cur.history || []), e]
        .sort((x, y) => (x.order ?? -1) - (y.order ?? -1))
        .slice(-LIM.protagHistory);
    };
    if (cur.stage === vr.stage && nameKey(cur.status) === nameKey(vr.status)) {
      cur.evidence = unionCap(cur.evidence, vr.evidence, LIM.evidencePerItem);
      if (ord >= curOrd) {
        cur.importance = vr.importance;
        cur.reason = vr.reason || cur.reason;
        cur.order = ord;
        cur.updatedAt = ctx.now;
      }
      return;
    }
    if (ord >= curOrd && !(ctx.backfill && ord < 0)) {
      push({
        status: cur.status,
        stage: cur.stage,
        importance: cur.importance,
        evidence: cur.evidence,
        order: curOrd,
        until: ctx.now,
      });
      Object.assign(cur, fresh);
      ch.protagRelChanges += 1;
    } else
      push({
        status: vr.status,
        stage: vr.stage,
        importance: vr.importance,
        evidence: vr.evidence,
        order: ord,
        until: ctx.now,
      }); // 더 과거 상태는 이력에만
  }

  // 같은 두 사람 관계가 여러 개로 남으면 가장 최근 것을 현재로, 나머지는 이력으로
  // 관계 묶음 키: 방향 있는 관계(기본)는 from→to 순서 포함, 대칭 관계(directed:false)만 순서 무시
  function relKey(r) {
    const f = nameKey(r.from),
      t = nameKey(r.to);
    return r.directed === false ? [f, t].sort().join("|") : `${f}>${t}`;
  }
  function dedupeRelationships(a) {
    const pk = relKey;
    const groups = new Map();
    for (const r of a.relationships) {
      const k = pk(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const keep = [];
    for (const list of groups.values()) {
      if (list.length === 1) {
        keep.push(list[0]);
        continue;
      }
      list.sort(
        (x, y) => (y.asOfOrder ?? -1) - (x.asOfOrder ?? -1) || String(y.updatedAt).localeCompare(String(x.updatedAt))
      );
      const main = list[0];
      for (const o of list.slice(1)) {
        if (nameKey(o.type) === nameKey(main.type)) main.evidence = unionCap(main.evidence, o.evidence, 10);
        else
          main.history = [
            ...(main.history || []),
            {
              type: o.type,
              description: o.description,
              confidence: o.confidence,
              evidence: o.evidence,
              order: o.asOfOrder ?? -1,
              until: o.updatedAt,
            },
          ];
        main.history = [...(main.history || []), ...(o.history || [])];
        main.conflicts = [...(main.conflicts || []), ...(o.conflicts || [])].slice(-LIM.conflicts);
        if (o.disputed) main.disputed = true;
      }
      main.history = (main.history || []).sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.relHistory);
      keep.push(main);
    }
    a.relationships = a.relationships.filter((r) => keep.includes(r));
  }

  // 같은 인물로 확인된 두 프로필 통합. into가 남고 from의 이름은 별칭으로. 데이터는 합치고 버리지 않음
  function mergeCharacters(a, into, from, ctx, ch) {
    const fromKeys = [from.name, ...(from.aliases || [])].map(nameKey);
    // 이름
    if (!into.title) into.title = from.title || (from.nameStatus !== "confirmed" ? from.name : ""); // 직책만 있던 쪽의 이름은 직책으로 보존
    if (!into.title) delete into.title;
    into.aliases = uniq(
      [...(into.aliases || []), from.name, ...(from.aliases || [])].filter((x) => nameKey(x) !== nameKey(into.name))
    );
    if (!into.realName && from.realName) into.realName = from.realName;
    if (into.realName && nameKey(into.realName.text) === nameKey(into.name)) into.realName = null;
    into.honorifics = uniq(
      [...(into.honorifics || []), ...(from.honorifics || [])].filter((h) => nameKey(h) !== nameKey(into.title || ""))
    ).slice(0, LIM.honorifics);
    into.nameCandidates = [...(into.nameCandidates || []), ...(from.nameCandidates || [])]
      .filter((x) => !fromKeys.includes(nameKey(x.text)) && !hasName(into, nameKey(x.text)))
      .slice(-LIM.nameCandidates);
    if (into.nameStatus !== "confirmed" && (from.nameStatus === "confirmed" || into.realName))
      into.nameStatus = "confirmed";
    if (!into.nameStatus && from.nameStatus) into.nameStatus = from.nameStatus;
    if (!into.description) into.description = from.description || "";
    // 성격·행동·충돌·근거
    const byText = (list) => {
      const out = [];
      for (const x of list) {
        const ex = out.find((y) => nameKey(y.text) === nameKey(x.text));
        if (ex) ex.evidence = unionCap(ex.evidence || [], x.evidence || [], LIM.evidencePerItem);
        else out.push({ ...x });
      }
      return out;
    };
    into.traits = byText([...(into.traits || []), ...(from.traits || [])]).slice(-LIM.traitsPerCharacter);
    into.observedActions = byText([...(into.observedActions || []), ...(from.observedActions || [])]).slice(
      -LIM.actionsPerCharacter
    );
    into.conflicts = [...(into.conflicts || []), ...(from.conflicts || [])].slice(-LIM.conflicts);
    into.evidence = unionCap(into.evidence || [], from.evidence || [], LIM.evidencePerCharacter);
    // 현재/이전 상태: 근거 순서가 더 나중인 쪽이 현재, 다른 쪽은 이력
    const ordC = (st) => (st ? (st.order ?? -1) : -2);
    let hist = [...(into.stateHistory || []), ...(from.stateHistory || [])];
    if (from.currentState && (!into.currentState || ordC(from.currentState) > ordC(into.currentState))) {
      if (into.currentState)
        hist.push({
          text: into.currentState.text,
          evidence: into.currentState.evidence,
          order: into.currentState.order,
          until: ctx.now,
        });
      into.currentState = from.currentState;
    } else if (from.currentState)
      hist.push({
        text: from.currentState.text,
        evidence: from.currentState.evidence,
        order: from.currentState.order,
        until: ctx.now,
      });
    const seen = new Set();
    into.stateHistory = hist
      .filter((h) => !seen.has(nameKey(h.text)) && seen.add(nameKey(h.text)))
      .sort((x, y) => (x.order ?? -1) - (y.order ?? -1))
      .slice(-LIM.stateHistory);
    // 통합 프로필(표시용): 있는 쪽 유지, 목록은 합쳐 같은 뜻 제거 후 제한
    if (from.profile) {
      if (!into.profile) into.profile = from.profile;
      else {
        const p = into.profile,
          q = from.profile;
        if (!p.summary) p.summary = q.summary;
        if (!p.position && q.position) p.position = q.position;
        if (!p.subtitle && q.subtitle) p.subtitle = q.subtitle; // 인물 병합 시 대표 부제목 보존
        p.coreTraits = dedupeItems([...(p.coreTraits || []), ...(q.coreTraits || [])], LIM.coreTraits);
        p.keyActions = dedupeItems(
          [...(p.keyActions || []), ...(q.keyActions || [])],
          LIM.keyActions,
          p.coreTraits.map((t) => t.text)
        );
        if (!p.role) {
          p.role = q.role;
          p.roleReason = q.roleReason;
        }
      }
    }
    // 외적 특징
    mergeAppearance(
      into,
      [...(from.appearance || [])].map((x) => ({ ...x, supersedes: false })),
      ctx,
      ch
    );
    into.appearanceHistory = [...(into.appearanceHistory || []), ...(from.appearanceHistory || [])].slice(
      -LIM.appearHistory
    );
    into.appearanceConflicts = [...(into.appearanceConflicts || []), ...(from.appearanceConflicts || [])].slice(
      -LIM.conflicts
    );
    // 주인공과의 관계: 더 최근 근거 쪽이 현재, 나머지는 이력
    if (from.protagRel) {
      if (!into.protagRel) into.protagRel = from.protagRel;
      else {
        const a1 = into.protagRel,
          b1 = from.protagRel;
        const newer = (b1.order ?? -1) > (a1.order ?? -1) ? b1 : a1,
          older = newer === a1 ? b1 : a1;
        const merged = {
          ...newer,
          history: [
            ...(newer.history || []),
            ...(older.history || []),
            ...(older.stage !== newer.stage || older.status !== newer.status
              ? [
                  {
                    status: older.status,
                    stage: older.stage,
                    importance: older.importance,
                    evidence: older.evidence,
                    order: older.order,
                    until: ctx.now,
                  },
                ]
              : []),
          ]
            .sort((x, y) => (x.order ?? -1) - (y.order ?? -1))
            .slice(-LIM.protagHistory),
        };
        into.protagRel = merged;
      }
    }
    into.updatedAt = ctx.now;
    // 관계·사건의 이름 재연결 (관계 근거·이력은 그대로, 자기 자신과의 관계만 제거)
    for (const r of a.relationships) {
      if (fromKeys.includes(nameKey(r.from))) {
        r.from = into.name;
        r.fromId = into.id;
      }
      if (fromKeys.includes(nameKey(r.to))) {
        r.to = into.name;
        r.toId = into.id;
      }
    }
    a.relationships = a.relationships.filter((r) => nameKey(r.from) !== nameKey(r.to));
    dedupeRelationships(a);
    for (const e of a.events)
      e.participants = uniq(e.participants.map((p) => (fromKeys.includes(nameKey(p)) ? into.name : p)));
    a.characters = a.characters.filter((c) => c !== from);
    ch.merged = ch.merged || [];
    ch.merged.push({ fromId: from.id, intoId: into.id, from: from.name, into: into.name });
  }

  // AI의 동일 인물 제안: 확신 high + 근거 + 서로 다른 프로필 + 주인공 아님 + 확정된 이름이 서로 다르지 않을 때만 통합. 아니면 후보로만 기록
  function applyIdentityLink(a, link, ctx, ch) {
    const from = findCharacter(a, link.from),
      into = findCharacter(a, link.into);
    if (!from || !into || from === into) return;
    const conflictingNames =
      from.realName && into.realName && nameKey(from.realName.text) !== nameKey(into.realName.text);
    const bothNamed =
      from.nameStatus === "confirmed" &&
      into.nameStatus === "confirmed" &&
      nameKey(from.realName?.text || from.name) !== nameKey(into.realName?.text || into.name);
    const safe =
      link.confidence === "high" &&
      link.evidence.length > 0 &&
      !from.isUser &&
      !into.isUser &&
      !conflictingNames &&
      !bothNamed;
    if (!safe) {
      addCandidate(
        from,
        into.name,
        `동일 인물 후보(확인 필요)${link.reason ? `: ${link.reason}` : ""}`,
        link.evidence,
        ctx.now
      );
      ch.linksPending += 1;
      return;
    }
    mergeCharacters(a, into, from, ctx, ch);
    ch.linksApplied += 1;
  }

  // ---- 이름·호칭 연결: 연결(identityLinks)의 한쪽이 등록 인물, 다른 쪽이 미등록 이름이면 등록 인물에 붙임 (새 프로필 X) ----
  // 근거(메시지)에 그 이름이 실제로 적혀 있고 confidence high일 때만. 이미 다른 실명이 확인된 인물이면 후보로만.
  function attachUnregisteredNames(a, links, ctx, ch) {
    if (!ctx.knownKeys) return;
    const text = (ids) =>
      (ctx.chunk || [])
        .filter((m) => ids.includes(m.id))
        .map((m) => m.content || "")
        .join("\n");
    for (const l of links || []) {
      const f = findCharacter(a, l.from),
        t = findCharacter(a, l.into);
      if (!!f === !!t) continue; // 둘 다 있으면 기존 통합 로직, 둘 다 없으면 무시
      const R = f || t,
        U = f ? l.into : l.from;
      if (ctx.knownKeys.has(nameKey(U)) || ctx.userKeys.has(nameKey(U)) || R.isUser) continue;
      if (l.confidence !== "high" || !l.evidence.length) {
        addCandidate(R, U, `동일 인물 후보(확인 필요)${l.reason ? `: ${l.reason}` : ""}`, l.evidence, ctx.now);
        ch.linksPending = (ch.linksPending || 0) + 1;
        continue;
      }
      if (!text(l.evidence).includes(U)) {
        addCandidate(R, U, "근거 메시지에 이름이 없어 확인 필요", l.evidence, ctx.now);
        continue;
      }
      const key = nameKey(U);
      if (R.nameStatus === "confirmed" || R.realName) {
        // 이미 이름이 있는 인물 → 새 이름은 호칭/별칭 (다른 실명이면 후보)
        if (
          R.realName &&
          nameKey(R.realName.text) !== key &&
          R.nameStatus === "confirmed" &&
          !R.aliases.some((x) => nameKey(x) === key)
        ) {
          addCandidate(R, U, "이미 확인된 이름과 달라 확인 필요", l.evidence, ctx.now);
          ch.nameConflicts = (ch.nameConflicts || 0) + 1;
          continue;
        }
        if (!R.aliases.some((x) => nameKey(x) === key)) R.aliases = [...R.aliases, U].slice(-(LIM.aliases + 2));
        continue;
      }
      // 호칭/직위로만 등록된 인물 → 실명으로 연결, 기존 이름은 직위/호칭으로 보존
      if (!R.title) R.title = R.name;
      R.realName = { text: U, evidence: l.evidence.slice(0, LIM.evidencePerItem), at: ctx.now };
      if (!R.aliases.some((x) => nameKey(x) === key)) R.aliases = [...R.aliases, U].slice(-(LIM.aliases + 2));
      R.nameStatus = "confirmed";
      R.nameCandidates = (R.nameCandidates || []).filter((x) => nameKey(x.text) !== key);
      ch.namesFound = (ch.namesFound || 0) + 1;
      ch.linkedNames = (ch.linkedNames || 0) + 1;
    }
  }

  // ---- 기존 데이터 보정: 수집된 인물이 아닌 분석 레코드(예: AI가 만든 "카를리엔")를 근거가 확실하면 기존 인물에 병합, 아니면 숨김 표시 ----
  // 병합 기준(하나만 맞을 때): 기존 인물이 그 이름을 실명/별칭으로 이미 갖고 있음 | 그 레코드가 기존 인물 이름을 별칭/직위/호칭으로 가짐
  function rosterOrphans(a, ctx) {
    if (!ctx.knownKeys) return [];
    return a.characters.filter(
      (c) => !c.isUser && !ctx.userKeys.has(nameKey(c.name)) && !ctx.knownKeys.has(nameKey(c.name))
    );
  }
  function reconcileRoster(a, ctx, ch = {}) {
    const res = { merged: [], hidden: [], kept: [] };
    if (!ctx.knownKeys) return res;
    ch.merged = ch.merged || [];
    ch.appearanceConflicts = ch.appearanceConflicts || 0;
    for (const o of rosterOrphans(a, ctx)) {
      if (!a.characters.includes(o)) continue;
      const known = a.characters.filter((t) => t !== o && ctx.knownKeys.has(nameKey(t.name)));
      const okey = nameKey(o.name);
      const ofields = [...(o.aliases || []), o.title, ...(o.honorifics || [])].filter(Boolean).map(nameKey);
      const strong = known.filter((t) => hasName(t, okey) || (t.realName && nameKey(t.realName.text) === okey));
      const medium = known.filter((t) => ofields.includes(nameKey(t.name)));
      const pool = strong.length ? strong : medium;
      const conflict = (t) =>
        (t.realName && o.realName && nameKey(t.realName.text) !== nameKey(o.realName.text)) ||
        (t.realName && nameKey(t.realName.text) !== okey && o.nameStatus === "confirmed" && !strong.includes(t));
      if (pool.length === 1 && !conflict(pool[0])) {
        const into = pool[0];
        mergeCharacters(a, into, o, ctx, ch);
        if (!into.realName && o.nameStatus === "confirmed") {
          into.realName = { text: o.name, evidence: (o.evidence || []).slice(0, LIM.evidencePerItem), at: ctx.now };
          into.nameStatus = "confirmed";
        } else if (!into.realName && strong.length === 0) {
          into.realName = { text: o.name, evidence: (o.evidence || []).slice(0, LIM.evidencePerItem), at: ctx.now };
          into.nameStatus = "confirmed";
        }
        res.merged.push({ from: o.name, into: into.name });
      } else if (pool.length > 1 || (pool.length === 1 && conflict(pool[0]))) {
        // 후보가 여럿(동일 직위 다른 인물 등)이거나 충돌 → 병합하지 않고 보류(숨김), 후보만 기록
        o.unlinked = { at: ctx.now, reason: "동일 인물 후보가 여러 명이거나 정보가 충돌해 보류(확인 필요)" };
        for (const t of pool) addCandidate(o, t.name, "동일 인물 후보(확인 필요)", [], ctx.now);
        res.hidden.push(o.name);
      } else {
        o.unlinked = o.unlinked || { at: ctx.now, reason: "수집된 인물과 연결할 수 없음(확인 필요)" };
        res.hidden.push(o.name);
      }
    }
    // 이미 연결된 인물은 숨김 해제
    for (const c of a.characters)
      if (c.unlinked && (ctx.knownKeys.has(nameKey(c.name)) || ctx.userKeys.has(nameKey(c.name)))) delete c.unlinked;
    return res;
  }

  // validated: validateResponse().value, ctx: { now, chunk, userKeys:Set, orderOf:(id)=>number }
  // 반환: 새 분석 객체(입력 불변) + changes 요약
  function mergeAnalysis(prev, validated, ctx) {
    const a = clone(prev);
    const ch = {
      newCharacters: 0,
      newEvents: 0,
      updatedEvents: 0,
      newRelationships: 0,
      shiftedRelationships: 0,
      conflicts: 0,
      olderRelationshipStates: 0,
      olderCharacterStates: 0,
      staleSituationIgnored: 0,
      namesFound: 0,
      nameConflicts: 0,
      appearanceConflicts: 0,
      protagRelChanges: 0,
      linksApplied: 0,
      linksPending: 0,
    };
    // 최신 여부는 근거 메시지의 실제 대화 순서 기준 (분석 실행 시각 아님)
    const ordOf = (ev) => (ev && ev.length ? Math.max(...ev.map((id) => ctx.orderOf(id))) : -1);
    refreshOrders(a, ctx.orderOf); // order 밀림 대비, 먼저 최신 순서로 맞춤
    const before = new Set(a.characters.map((c) => c.id));
    if (ctx.knownKeys) {
      // 인물 명단 규칙: 실명/호칭 연결 → 기존 중복 보정 → (이후) 기존 인물만 갱신
      ensureSpeakers(a, ctx.chunk, ctx); // 이번에 말한 인물은 먼저 등록 (연결 대상이 되도록)
      attachUnregisteredNames(a, validated.identityLinks, ctx, ch);
      const rr = reconcileRoster(a, ctx, ch);
      if (rr.merged.length) ch.rosterMerged = rr.merged;
    }

    // 장르(배경) 판단 → 값 검증·관계 표현에 사용. 확신 없으면 unknown(필터 없음)
    refreshGenre(a, ctx.profileTexts, validated.genre);
    ctx.guard = guardFor(a);
    // --- 등장인물 ---
    for (const vc of validated.characters) {
      const c = resolveCharacter(
        a,
        vc.name,
        ctx,
        uniq([...vc.traits, ...vc.observedActions].flatMap((x) => x.evidence)).slice(0, 3),
        "character"
      );
      if (!c) continue; // 수집된 인물이 아님 → 새 프로필 만들지 않음
      for (const al of vc.aliases)
        if (nameKey(al) !== nameKey(c.name) && !c.aliases.some((x) => nameKey(x) === nameKey(al))) c.aliases.push(al);
      // 설명은 최초값 유지 (변하는 정보는 상태/행동/충돌로 기록)
      if (!c.description && vc.description) c.description = vc.description;

      for (const t of vc.traits) {
        const existing = c.traits.find((x) => nameKey(x.text) === nameKey(t.text));
        if (t.change === "contradiction" && !existing) {
          // 기존 분석과 충돌 → 덮어쓰지 않고 "충돌"로 별도 보관
          c.conflicts = [...c.conflicts, { kind: "trait", text: t.text, evidence: t.evidence, at: ctx.now }].slice(
            -LIM.conflicts
          );
          ch.conflicts += 1;
        } else if (existing) {
          existing.evidence = unionCap(existing.evidence, t.evidence, LIM.evidencePerItem);
          if (t.basis === "observed") existing.basis = "observed";
        } else {
          c.traits.push({ text: t.text, basis: t.basis, evidence: t.evidence, addedAt: ctx.now });
        }
      }
      c.traits = c.traits.slice(-LIM.traitsPerCharacter);

      for (const act of vc.observedActions) {
        const existing = c.observedActions.find((x) => nameKey(x.text) === nameKey(act.text));
        if (existing) existing.evidence = unionCap(existing.evidence, act.evidence, LIM.evidencePerItem);
        else c.observedActions.push({ text: act.text, evidence: act.evidence, addedAt: ctx.now });
      }
      c.observedActions = c.observedActions.slice(-LIM.actionsPerCharacter);

      if (vc.currentState) {
        const cur = c.currentState;
        const newOrd = ordOf(vc.currentState.evidence);
        const curOrd = cur ? (cur.order ?? ordOf(cur.evidence)) : -1;
        const pushHistory = (entry) => {
          if (c.stateHistory.some((h) => nameKey(h.text) === nameKey(entry.text))) return;
          c.stateHistory = [...c.stateHistory, entry]
            .sort((x, y) => (x.order ?? -1) - (y.order ?? -1))
            .slice(-LIM.stateHistory);
        };
        if (cur && nameKey(cur.text) === nameKey(vc.currentState.text)) {
          cur.evidence = unionCap(cur.evidence, vc.currentState.evidence, LIM.evidencePerItem);
          cur.order = Math.max(curOrd, newOrd);
        } else if (cur && newOrd < curOrd) {
          // 더 과거 대화의 상태 → 현재 상태 유지, 이력만 (최신이 과거로 회귀 금지)
          pushHistory({
            text: vc.currentState.text,
            evidence: vc.currentState.evidence,
            order: newOrd,
            until: ctx.now,
          });
          ch.olderCharacterStates += 1;
        } else {
          // 상태 변경 → 이전 상태 기록 후 현재 갱신
          if (cur) pushHistory({ text: cur.text, evidence: cur.evidence, order: curOrd, until: ctx.now });
          c.currentState = {
            text: vc.currentState.text,
            evidence: vc.currentState.evidence,
            order: newOrd,
            updatedAt: ctx.now,
          };
        }
      }
      if (vc.profile) mergeProfile(c, vc.profile, { ...ctx, ch });
      if (vc.identity) mergeIdentity(a, c, vc.identity, ctx, ch);
      if (vc.appearance?.length && Array.isArray(ctx.profiles)) {
        // 제작자 프로필 유래 값은 원문 인용(quote)이 프로필에 실제로 있을 때만 반영
        const keys = [c.name, ...(c.aliases || [])].map(nameKey),
          prof = ctx.profiles.find((p) => keys.includes(nameKey(p.name)));
        const before = vc.appearance.length;
        vc.appearance = vc.appearance.filter(
          (it) => it.source !== "profile" || (prof && quoteIn(it.quote, prof.description))
        );
        if (vc.appearance.length < before)
          ch.profileQuoteDropped = (ch.profileQuoteDropped || 0) + (before - vc.appearance.length);
      }
      if (vc.appearance?.length) {
        const fl = splitAppearanceList(vc.appearance, ctx.guard); // 가문·소속 귀속 검증: 다른 인물 이름·일반 단어·현대 배경 근거 없는 값은 보류
        if (fl.held.length)
          c.heldFacts = [
            ...(c.heldFacts || []),
            ...fl.held.filter((h) => !(c.heldFacts || []).some((o) => o.text === h.text && o.kind === h.kind)),
          ].slice(-20);
        if (fl.moved?.length) routeMovedRoles(c, fl.moved, ctx.now); // 우회 입력도 성격/외형으로 이동 (병합 단계 재검증)
        mergeAppearance(c, fl.list, ctx, ch);
      }
      if (vc.heldFacts?.length) attachHeldRoles(c, vc.heldFacts, ctx, ch);
      if (vc.protagRel) mergeProtagRel(c, vc.protagRel, ctx, ordOf, ch);
      c.evidence = unionCap(
        c.evidence,
        uniq([...vc.traits, ...vc.observedActions].flatMap((x) => x.evidence)),
        LIM.evidencePerCharacter
      );
      c.updatedAt = ctx.now;
    }

    // --- 사건 ---
    for (const ve0 of validated.events) {
      const ve = {
        ...ve0,
        participants: ve0.participants.filter((p) =>
          resolveCharacter(a, p, ctx, ve0.evidence.slice(0, 1), "event-participant")
        ),
      }; // 미연결 참가자는 제외(이름만 기록)
      let ev = ve.existingId ? a.events.find((e) => e.id === ve.existingId) : null;
      if (!ev) ev = a.events.find((e) => nameKey(e.title) === nameKey(ve.title)) || null;
      // 표현만 다른 같은 사건: 제목이 비슷하고(참가자 겹침 또는 근거 메시지가 크게 겹침) 같은 사건으로 통합. 서로 다른 사건은 합치지 않음
      if (!ev) {
        const names = nameKeysOf(a);
        ev = a.events.find((e) => sameEvent(e, ve, names)) || null;
      }
      // 추측·사소한 사건은 새로 기록하지 않음 (기존 사건의 갱신은 허용)
      if (!ev && (ve.status === "speculation" || ve.importance === "low" || ve.importance === "medium")) {
        /* 새 사건은 중요도 high만 */ ch.eventsSkipped = (ch.eventsSkipped || 0) + 1;
        continue;
      }
      const order = Math.max(...ve.evidence.map((id) => ctx.orderOf(id)), -1);
      if (ev) {
        if (ve.description) ev.description = ve.description;
        ev.participants = uniq([...ev.participants, ...ve.participants]).slice(0, LIM.participants);
        if (ev.status === "planned" && ve.status === "happened") ev.status = "happened"; // 예정 → 실제 발생
        ev.importance = maxImp(ev.importance, ve.importance);
        if (ve.followsUp && !ev.followsUp && a.events.some((x) => x.id === ve.followsUp && x !== ev))
          ev.followsUp = ve.followsUp;
        ev.evidence = unionCap(ev.evidence, ve.evidence, 10);
        ev.order = Math.max(ev.order, order);
        ev.updatedAt = ctx.now;
        ch.updatedEvents += 1;
      } else {
        a.events.push({
          id: `e${a.counters.event++}`,
          title: ve.title,
          description: ve.description,
          participants: ve.participants,
          evidence: ve.evidence,
          order,
          createdAt: ctx.now,
          updatedAt: ctx.now,
          importance: ve.importance,
          status: ve.status === "planned" ? "planned" : "happened",
          ...(ve.followsUp && a.events.some((x) => x.id === ve.followsUp) ? { followsUp: ve.followsUp } : {}), // 이전 사건의 후속
        });
        ch.newEvents += 1;
      }
    }

    // --- 관계 ---
    for (const vr of validated.relationships) {
      {
        const f = relFix(vr, a.genre?.setting);
        if (f) {
          vr.rawType = f.rawType;
          vr.type = f.type;
        }
      } // 장르에 맞는 관계 표현 + 보호만으로 연애 단정 금지
      const fromC = resolveCharacter(a, vr.from, ctx, vr.evidence.slice(0, 1), "relationship");
      const toC = resolveCharacter(a, vr.to, ctx, vr.evidence.slice(0, 1), "relationship");
      if (!fromC || !toC) continue; // 미연결 인물이 낀 관계는 저장하지 않음 (이름은 unlinked에 기록)
      // 방향 정정: AI가 저장된 관계의 방향이 반대라고 근거와 함께 알려온 경우만 from/to 교체 (기존 근거·이력 보존)
      const fixTarget = vr.correctsId ? a.relationships.find((r) => r.id === vr.correctsId) : null;
      if (
        fixTarget &&
        nameKey(fixTarget.from) === nameKey(toC.name) &&
        nameKey(fixTarget.to) === nameKey(fromC.name) &&
        nameKey(fixTarget.type) === nameKey(vr.type)
      ) {
        const wasFrom = fixTarget.from,
          wasTo = fixTarget.to;
        Object.assign(fixTarget, {
          from: fromC.name,
          to: toC.name,
          fromId: fromC.id,
          toId: toC.id,
          directed: true,
          dirReview: false,
          updatedAt: ctx.now,
        });
        fixTarget.dirFixes = [
          ...(fixTarget.dirFixes || []),
          { was: `${wasFrom}→${wasTo}`, evidence: vr.evidence, at: ctx.now },
        ].slice(-5);
        fixTarget.evidence = unionCap(fixTarget.evidence, vr.evidence, 10);
        if (vr.description) fixTarget.description = vr.description;
        ch.directionFixed = (ch.directionFixed || 0) + 1;
        continue;
      }
      // 같은 사람 쌍: 방향 있는 관계는 같은 방향끼리만 묶음 (반대 방향은 별도 관계), 대칭 관계는 방향 무시
      const fk = nameKey(fromC.name),
        tk = nameKey(toC.name);
      const sameDir = (r) => nameKey(r.from) === fk && nameKey(r.to) === tk;
      const reverse = (r) => nameKey(r.from) === tk && nameKey(r.to) === fk;
      const samePair = a.relationships.filter((r) =>
        vr.directed === false || r.directed === false ? sameDir(r) || reverse(r) : sameDir(r)
      );
      const sameType = samePair.find((r) => nameKey(r.type) === nameKey(vr.type));
      const latest = samePair
        .slice()
        .sort(
          (x, y) =>
            (y.asOfOrder ?? ordOf(y.evidence)) - (x.asOfOrder ?? ordOf(x.evidence)) ||
            String(y.updatedAt).localeCompare(String(x.updatedAt))
        )[0];
      const ord = ordOf(vr.evidence);
      const mk = () => ({
        id: `r${a.counters.relationship++}`,
        from: fromC.name,
        to: toC.name,
        fromId: fromC.id,
        toId: toC.id,
        type: vr.type,
        ...(vr.rawType ? { rawType: vr.rawType } : {}),
        description: vr.description,
        evidence: vr.evidence,
        confidence: vr.confidence,
        asOfOrder: ord,
        directed: vr.directed === false ? false : true,
        ...(vr.tone ? { tone: vr.tone } : {}),
        history: [],
        conflicts: [],
        disputed: false,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
      // 같은 두 사람의 다른 유형 → (모순 아니면) 시간에 따른 "변화" (적대 → 화해)
      const isShift = latest && !sameType && vr.change !== "contradiction";

      if (isShift) {
        const latestOrd = latest.asOfOrder ?? ordOf(latest.evidence);
        const pushHist = (e) => {
          latest.history = [...latest.history, e]
            .sort((x, y) => (x.order ?? -1) - (y.order ?? -1))
            .slice(-LIM.relHistory);
        };
        if (ord >= latestOrd) {
          // 더 나중 관계가 현재 관계, 이전은 이력 보존
          pushHist({
            type: latest.type,
            description: latest.description,
            confidence: latest.confidence,
            evidence: latest.evidence,
            order: latestOrd,
            until: ctx.now,
          });
          Object.assign(latest, {
            type: vr.type,
            tone: vr.tone || null,
            description: vr.description || latest.description,
            confidence: vr.confidence,
            evidence: vr.evidence,
            asOfOrder: ord,
            updatedAt: ctx.now,
          });
          ch.shiftedRelationships += 1;
        } else {
          // 더 과거 관계 → 현재 유지, 이력에만 시간순 삽입
          pushHist({
            type: vr.type,
            description: vr.description,
            confidence: vr.confidence,
            evidence: vr.evidence,
            order: ord,
            until: ctx.now,
          });
          ch.olderRelationshipStates += 1;
        }
      } else if (vr.change === "contradiction" && (sameType || latest)) {
        // "모순" → 기존 관계 유지, 충돌 내용 별도 기록
        const target = sameType || latest;
        target.conflicts = [
          ...target.conflicts,
          { type: vr.type, description: vr.description, evidence: vr.evidence, at: ctx.now },
        ].slice(-LIM.conflicts);
        target.disputed = true;
        target.updatedAt = ctx.now;
        ch.conflicts += 1;
      } else if (sameType) {
        sameType.evidence = unionCap(sameType.evidence, vr.evidence, 10);
        if (vr.description) sameType.description = vr.description;
        if (vr.tone) sameType.tone = vr.tone;
        if (vr.confidence === "high") sameType.confidence = "high";
        sameType.asOfOrder = Math.max(sameType.asOfOrder ?? -1, ord);
        sameType.updatedAt = ctx.now;
      } else {
        const rec = mk();
        if (vr.directed !== false)
          for (const r of a.relationships)
            if (r.directed === undefined && reverse(r) && nameKey(r.type) === nameKey(vr.type)) r.dirReview = true; // 옛 데이터와 반대 방향 주장 → 자동 변경 없이 확인 표시만
        a.relationships.push(rec);
        ch.newRelationships += 1;
      }
    }

    splitFactsInPlace(a);
    adaptRelations(a); // 기존 저장값도 같은 기준으로 정리 (원값은 heldFacts/rawType에 보존)
    // --- 동일 인물 통합 (등장인물·관계 반영 후) ---
    for (const link of validated.identityLinks || []) applyIdentityLink(a, link, ctx, ch);

    // --- 스토리 ---
    if (validated.story) {
      const s = a.story;
      if (validated.story.summary) s.summary = validated.story.summary; // 전체 요약: AI가 "이전 요약 + 새 내용"으로 재작성한 것
      if (validated.story.currentSituation) {
        // 현재 상황은 "가장 최근 대화" 기준 → 과거(backfill)만 추가되면 과거로 되돌리지 않음
        const so = ordOf(validated.story.situationEvidence);
        const curOrd = s.currentSituationOrder ?? ordOf(s.currentSituationEvidence);
        const accept = !s.currentSituation || (so >= 0 ? so >= curOrd : !ctx.backfill);
        if (accept) {
          s.currentSituation = validated.story.currentSituation;
          s.currentSituationEvidence = validated.story.situationEvidence;
          s.currentSituationOrder = so;
        } else ch.staleSituationIgnored += 1;
      }
      mergeChanges(a, validated.story.recentChanges, ctx, ch, ordOf); // 의미 중복 통합 (과거 대화의 변화는 뒤에 붙임)
      s.updatedAt = ctx.now;
    }
    a.story.recentEvents = a.events
      .slice()
      .sort((x, y) => y.order - x.order || String(y.updatedAt).localeCompare(String(x.updatedAt)))
      .slice(0, LIM.recentEvents)
      .map((e) => e.id);

    ensureSpeakers(a, ctx.chunk, ctx);
    ch.newCharacters = a.characters.filter((c) => !before.has(c.id)).length;
    return { analysis: a, changes: ch };
  }

  Object.assign(Core, {
    ensureCharacter,
    rosterOrphans,
    reconcileRoster,
    resolveCharacter,
    mergeCharacters,
    applyIdentityLink,
    emptyAnalysis,
    refreshOrders,
    findCharacter,
    mergeAnalysis,
    ensureSpeakers,
    flagReview,
    clearReview,
    countReview,
  });
})(typeof self !== "undefined" ? self : globalThis);
