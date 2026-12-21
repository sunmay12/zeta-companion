// analysisResult.js — AI 응답 처리: validateResponse(JSON 검증), mergeAnalysis(변경분 누적 병합), 재검토 표시·시간순 갱신
// 의존: analysisCore.js 먼저 로드 (도우미 사용, 함수를 같은 공개 객체에 추가)

(function (root) {
  "use strict";

  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { LIM, norm, clip, clone, uniq, nameKey, characterIdFor } = Core;

  // =====================================================================
  // 4) 응답 검증
  // =====================================================================
  class InvalidResponse extends Error {
    constructor(message) {
      super(message);
      this.name = "InvalidResponse";
      this.code = "INVALID_RESPONSE";
    }
  }

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const str = (v, n) => (typeof v === "string" ? clip(v, n) : "");

  // allowedIds: 이번 요청에 보낸 메시지 id 집합 (없는 id는 근거로 불인정)
  // 반환: { value, warnings: [{code, where}] } / 구조 자체가 틀리면 InvalidResponse 예외
  function validateResponse(raw, { allowedIds }) {
    if (!isObj(raw)) throw new InvalidResponse("응답이 JSON 객체가 아니에요.");
    const keys = ["characters", "events", "relationships", "story"];
    if (!keys.some((k) => k in raw)) throw new InvalidResponse("필요한 항목(characters/events/relationships/story)이 없어요.");
    for (const k of ["characters", "events", "relationships"]) {
      if (k in raw && !Array.isArray(raw[k])) throw new InvalidResponse(`${k} 형식이 올바르지 않아요.`);
    }
    if ("story" in raw && raw.story !== null && !isObj(raw.story)) throw new InvalidResponse("story 형식이 올바르지 않아요.");

    const warnings = [];
    const warn = (code, where) => warnings.push({ code, where });
    const evidence = (v, where) => {
      const ids = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
      const ok = uniq(ids.filter((x) => allowedIds.has(x))).slice(0, LIM.evidencePerItem);
      if (ids.length && ok.length < uniq(ids).length) warn("UNKNOWN_EVIDENCE_ID", where);
      return ok;
    };

    const characters = [];
    for (const c of raw.characters || []) {
      if (!isObj(c) || !str(c.name, LIM.name)) { warn("BAD_CHARACTER", "characters"); continue; }
      const where = `character:${str(c.name, 20)}`;
      const traits = [];
      for (const t of Array.isArray(c.traits) ? c.traits : []) {
        const text = isObj(t) ? str(t.text, LIM.trait) : "";
        const ev = isObj(t) ? evidence(t.evidence, where) : [];
        if (!text || !ev.length) { warn("NO_EVIDENCE", `${where}.trait`); continue; }
        traits.push({ text, basis: t.basis === "observed" ? "observed" : "inferred", change: t.change === "contradiction" ? "contradiction" : "new", evidence: ev });
      }
      const actions = [];
      for (const a of Array.isArray(c.observedActions) ? c.observedActions : []) {
        const text = isObj(a) ? str(a.text, LIM.action) : "";
        const ev = isObj(a) ? evidence(a.evidence, where) : [];
        if (!text || !ev.length) { warn("NO_EVIDENCE", `${where}.action`); continue; }
        actions.push({ text, evidence: ev });
      }
      let currentState = null;
      if (isObj(c.currentState)) {
        const text = str(c.currentState.text, LIM.state);
        const ev = evidence(c.currentState.evidence, where);
        if (text && ev.length) currentState = { text, evidence: ev };
        else if (text) warn("NO_EVIDENCE", `${where}.state`);
      }
      characters.push({
        name: str(c.name, LIM.name),
        aliases: (Array.isArray(c.aliases) ? c.aliases : []).map((a) => str(a, LIM.alias)).filter(Boolean).slice(0, LIM.aliases),
        description: str(c.description, LIM.description),
        traits, observedActions: actions, currentState,
      });
    }

    const events = [];
    for (const e of raw.events || []) {
      const title = isObj(e) ? str(e.title, LIM.eventTitle) : "";
      const ev = isObj(e) ? evidence(e.evidence, `event:${title.slice(0, 20)}`) : [];
      if (!title || !ev.length) { warn("NO_EVIDENCE", "event"); continue; }
      events.push({
        existingId: typeof e.existingId === "string" ? e.existingId : null,
        title,
        description: str(e.description, LIM.eventDesc),
        participants: (Array.isArray(e.participants) ? e.participants : []).map((p) => str(p, LIM.name)).filter(Boolean).slice(0, LIM.participants),
        evidence: ev,
      });
    }

    const relationships = [];
    for (const r of raw.relationships || []) {
      const from = isObj(r) ? str(r.from, LIM.name) : "";
      const to = isObj(r) ? str(r.to, LIM.name) : "";
      const type = isObj(r) ? str(r.type, LIM.relType) : "";
      const where = `relationship:${from.slice(0, 10)}-${to.slice(0, 10)}`;
      const ev = isObj(r) ? evidence(r.evidence, where) : [];
      if (!from || !to || !type || nameKey(from) === nameKey(to)) { warn("BAD_RELATIONSHIP", "relationships"); continue; }
      if (!ev.length) { warn("NO_EVIDENCE", where); continue; }
      if (r.confidence !== "high" && r.confidence !== "medium") { warn("LOW_CONFIDENCE", where); continue; }
      relationships.push({
        from, to, type, description: str(r.description, LIM.relDesc), confidence: r.confidence,
        change: r.change === "shifted" || r.change === "contradiction" ? r.change : "new", evidence: ev,
      });
    }

    let story = null;
    if (isObj(raw.story)) {
      const summary = str(raw.story.summary, LIM.storySummary);
      const currentSituation = str(raw.story.currentSituation, LIM.storySituation);
      const situationEvidence = evidence(raw.story.situationEvidence, "story");
      const recentChanges = [];
      for (const c of Array.isArray(raw.story.recentChanges) ? raw.story.recentChanges : []) {
        const text = isObj(c) ? str(c.text, LIM.storyChange) : "";
        const ev = isObj(c) ? evidence(c.evidence, "story.change") : [];
        if (!text || !ev.length) { if (text) warn("NO_EVIDENCE", "story.change"); continue; }
        recentChanges.push({ text, evidence: ev });
      }
      if (summary || currentSituation || recentChanges.length) {
        story = { summary, currentSituation, situationEvidence, recentChanges: recentChanges.slice(0, LIM.storyChanges) };
      }
    }
    return { value: { characters, events, relationships, story }, warnings };
  }

  // =====================================================================
  // 5) 누적 병합
  // =====================================================================
  function emptyAnalysis(conversationId) {
    return {
      conversationId,
      characters: [],
      events: [],
      relationships: [],
      story: { summary: "", currentSituation: "", currentSituationEvidence: [], recentChanges: [], recentEvents: [], updatedAt: null },
      counters: { event: 1, relationship: 1 },
      analysisState: {
        lastAnalyzedMessageId: null, lastAnalyzedOrder: -1, lastAnalyzedAt: null,
        analysisVersion: null, status: "none", lastError: null, lastWarnings: 0, skippedMessages: 0,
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
      if ((it.evidence || []).some((id) => set.has(id)) && !it.needsReview) { it.needsReview = true; it.reviewFlaggedAt = now; n += 1; }
    }
    const s = analysis.story;
    if ((s.currentSituationEvidence || []).some((id) => set.has(id)) && !s.currentSituationNeedsReview) { s.currentSituationNeedsReview = true; n += 1; }
    return n;
  }
  function clearReview(analysis, ids, now) {
    const set = new Set(ids);
    for (const it of reviewTargets(analysis)) {
      if (it.needsReview && (it.evidence || []).some((id) => set.has(id))) { it.needsReview = false; it.reviewedAt = now; }
    }
    const s = analysis.story;
    if (s.currentSituationNeedsReview && (s.currentSituationEvidence || []).some((id) => set.has(id))) s.currentSituationNeedsReview = false;
  }
  const countReview = (a) => reviewTargets(a).filter((x) => x.needsReview).length + (a.story.currentSituationNeedsReview ? 1 : 0);

  // 4단계 저장 분석 → 새 구조로 승격 (기존 내용 유지, 빠진 필드만 채움)
  function migrateAnalysis(a) {
    if (!a) return a;
    const st = a.analysisState || (a.analysisState = {});
    if (st.initialAnalysisCompleted === undefined) st.initialAnalysisCompleted = false;
    a.story = a.story || {};
    for (const k of ["recentChanges", "recentEvents", "currentSituationEvidence"]) if (!Array.isArray(a.story[k])) a.story[k] = [];
    a.schema = 2;
    return a;
  }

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
    return analysis.characters.find((c) => keys.has(nameKey(c.name)) || c.aliases.some((a) => keys.has(nameKey(a)))) || null;
  }

  function addCharacter(analysis, name, { isUser = false, evidence = [], now }) {
    const c = {
      id: characterIdFor(name), name: norm(name), aliases: [], isUser,
      description: "", traits: [], observedActions: [], currentState: null, stateHistory: [], conflicts: [],
      evidence: evidence.slice(0, LIM.evidencePerCharacter), updatedAt: now,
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

  const unionCap = (a, b, n) => uniq([...a, ...b]).slice(-n);

  // 말한 사람은 AI가 빠뜨려도 등장인물로 등록 (프로필 없는 조연 포함)
  function ensureSpeakers(analysis, chunk, ctx) {
    for (const m of chunk) {
      if (m.type === "narration" || !m.speaker) continue;
      const c = ensureCharacter(analysis, m.speaker, ctx, [m.id]);
      if (!c.evidence.includes(m.id)) c.evidence = unionCap(c.evidence, [m.id], LIM.evidencePerCharacter);
    }
  }

  // validated: validateResponse().value, ctx: { now, chunk, userKeys:Set, orderOf:(id)=>number }
  // 반환: 새 분석 객체(입력 불변) + changes 요약
  function mergeAnalysis(prev, validated, ctx) {
    const a = clone(prev);
    const ch = { newCharacters: 0, newEvents: 0, updatedEvents: 0, newRelationships: 0, shiftedRelationships: 0, conflicts: 0, olderRelationshipStates: 0, olderCharacterStates: 0, staleSituationIgnored: 0 };
    // 최신 여부는 근거 메시지의 실제 대화 순서 기준 (분석 실행 시각 아님)
    const ordOf = (ev) => (ev && ev.length ? Math.max(...ev.map((id) => ctx.orderOf(id))) : -1);
    refreshOrders(a, ctx.orderOf); // order 밀림 대비, 먼저 최신 순서로 맞춤
    const before = new Set(a.characters.map((c) => c.id));

    // --- 등장인물 ---
    for (const vc of validated.characters) {
      const c = ensureCharacter(a, vc.name, ctx, uniq([...vc.traits, ...vc.observedActions].flatMap((x) => x.evidence)).slice(0, 3));
      for (const al of vc.aliases) if (nameKey(al) !== nameKey(c.name) && !c.aliases.some((x) => nameKey(x) === nameKey(al))) c.aliases.push(al);
      // 설명은 최초값 유지 (변하는 정보는 상태/행동/충돌로 기록)
      if (!c.description && vc.description) c.description = vc.description;

      for (const t of vc.traits) {
        const existing = c.traits.find((x) => nameKey(x.text) === nameKey(t.text));
        if (t.change === "contradiction" && !existing) {
          // 기존 분석과 충돌 → 덮어쓰지 않고 "충돌"로 별도 보관
          c.conflicts = [...c.conflicts, { kind: "trait", text: t.text, evidence: t.evidence, at: ctx.now }].slice(-LIM.conflicts);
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
          c.stateHistory = [...c.stateHistory, entry].sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.stateHistory);
        };
        if (cur && nameKey(cur.text) === nameKey(vc.currentState.text)) {
          cur.evidence = unionCap(cur.evidence, vc.currentState.evidence, LIM.evidencePerItem);
          cur.order = Math.max(curOrd, newOrd);
        } else if (cur && newOrd < curOrd) {
          // 더 과거 대화의 상태 → 현재 상태 유지, 이력만 (최신이 과거로 회귀 금지)
          pushHistory({ text: vc.currentState.text, evidence: vc.currentState.evidence, order: newOrd, until: ctx.now });
          ch.olderCharacterStates += 1;
        } else {
          // 상태 변경 → 이전 상태 기록 후 현재 갱신
          if (cur) pushHistory({ text: cur.text, evidence: cur.evidence, order: curOrd, until: ctx.now });
          c.currentState = { text: vc.currentState.text, evidence: vc.currentState.evidence, order: newOrd, updatedAt: ctx.now };
        }
      }
      c.evidence = unionCap(c.evidence, uniq([...vc.traits, ...vc.observedActions].flatMap((x) => x.evidence)), LIM.evidencePerCharacter);
      c.updatedAt = ctx.now;
    }

    // --- 사건 ---
    for (const ve of validated.events) {
      let ev = ve.existingId ? a.events.find((e) => e.id === ve.existingId) : null;
      if (!ev) ev = a.events.find((e) => nameKey(e.title) === nameKey(ve.title)) || null;
      const order = Math.max(...ve.evidence.map((id) => ctx.orderOf(id)), -1);
      if (ev) {
        if (ve.description) ev.description = ve.description;
        ev.participants = uniq([...ev.participants, ...ve.participants]).slice(0, LIM.participants);
        ev.evidence = unionCap(ev.evidence, ve.evidence, 10);
        ev.order = Math.max(ev.order, order);
        ev.updatedAt = ctx.now;
        ch.updatedEvents += 1;
      } else {
        a.events.push({
          id: `e${a.counters.event++}`, title: ve.title, description: ve.description, participants: ve.participants,
          evidence: ve.evidence, order, createdAt: ctx.now, updatedAt: ctx.now,
        });
        ch.newEvents += 1;
      }
      for (const p of ve.participants) ensureCharacter(a, p, ctx, ve.evidence.slice(0, 1));
    }

    // --- 관계 ---
    const pairKey = (x, y) => [nameKey(x), nameKey(y)].sort().join("|");
    for (const vr of validated.relationships) {
      const fromC = ensureCharacter(a, vr.from, ctx, vr.evidence.slice(0, 1));
      const toC = ensureCharacter(a, vr.to, ctx, vr.evidence.slice(0, 1));
      const pk = pairKey(fromC.name, toC.name);
      const samePair = a.relationships.filter((r) => pairKey(r.from, r.to) === pk);
      const sameType = samePair.find((r) => nameKey(r.type) === nameKey(vr.type));
      const latest = samePair.slice().sort((x, y) => (y.asOfOrder ?? ordOf(y.evidence)) - (x.asOfOrder ?? ordOf(x.evidence)) || String(y.updatedAt).localeCompare(String(x.updatedAt)))[0];
      const ord = ordOf(vr.evidence);
      const mk = () => ({
        id: `r${a.counters.relationship++}`, from: fromC.name, to: toC.name, fromId: fromC.id, toId: toC.id,
        type: vr.type, description: vr.description, evidence: vr.evidence, confidence: vr.confidence, asOfOrder: ord,
        history: [], conflicts: [], disputed: false, createdAt: ctx.now, updatedAt: ctx.now,
      });
      // 같은 두 사람의 다른 유형 → (모순 아니면) 시간에 따른 "변화" (적대 → 화해)
      const isShift = latest && !sameType && vr.change !== "contradiction";

      if (isShift) {
        const latestOrd = latest.asOfOrder ?? ordOf(latest.evidence);
        const pushHist = (e) => { latest.history = [...latest.history, e].sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.relHistory); };
        if (ord >= latestOrd) {
          // 더 나중 관계가 현재 관계, 이전은 이력 보존
          pushHist({ type: latest.type, description: latest.description, confidence: latest.confidence, evidence: latest.evidence, order: latestOrd, until: ctx.now });
          Object.assign(latest, { type: vr.type, description: vr.description || latest.description, confidence: vr.confidence, evidence: vr.evidence, asOfOrder: ord, updatedAt: ctx.now });
          ch.shiftedRelationships += 1;
        } else {
          // 더 과거 관계 → 현재 유지, 이력에만 시간순 삽입
          pushHist({ type: vr.type, description: vr.description, confidence: vr.confidence, evidence: vr.evidence, order: ord, until: ctx.now });
          ch.olderRelationshipStates += 1;
        }
      } else if (vr.change === "contradiction" && (sameType || latest)) {
        // "모순" → 기존 관계 유지, 충돌 내용 별도 기록
        const target = sameType || latest;
        target.conflicts = [...target.conflicts, { type: vr.type, description: vr.description, evidence: vr.evidence, at: ctx.now }].slice(-LIM.conflicts);
        target.disputed = true;
        target.updatedAt = ctx.now;
        ch.conflicts += 1;
      } else if (sameType) {
        sameType.evidence = unionCap(sameType.evidence, vr.evidence, 10);
        if (vr.description) sameType.description = vr.description;
        if (vr.confidence === "high") sameType.confidence = "high";
        sameType.asOfOrder = Math.max(sameType.asOfOrder ?? -1, ord);
        sameType.updatedAt = ctx.now;
      } else {
        a.relationships.push(mk());
        ch.newRelationships += 1;
      }
    }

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
      const texts = new Set(s.recentChanges.map((c) => nameKey(c.text)));
      const fresh = validated.story.recentChanges.filter((c) => !texts.has(nameKey(c.text)));
      // 과거 대화의 변화는 "최근 변화" 앞이 아닌 뒤에 붙임
      s.recentChanges = (ctx.backfill ? [...s.recentChanges, ...fresh] : [...fresh, ...s.recentChanges]).slice(0, LIM.recentChanges);
      s.updatedAt = ctx.now;
    }
    a.story.recentEvents = a.events
      .slice().sort((x, y) => y.order - x.order || String(y.updatedAt).localeCompare(String(x.updatedAt)))
      .slice(0, LIM.recentEvents).map((e) => e.id);

    ensureSpeakers(a, ctx.chunk, ctx);
    ch.newCharacters = a.characters.filter((c) => !before.has(c.id)).length;
    return { analysis: a, changes: ch };
  }

  Object.assign(Core, { InvalidResponse, validateResponse, emptyAnalysis, migrateAnalysis, refreshOrders, findCharacter, mergeAnalysis, ensureSpeakers, flagReview, clearReview, countReview });
})(typeof self !== "undefined" ? self : globalThis);
