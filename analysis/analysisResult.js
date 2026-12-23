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

  // 비슷한 문장 판정: 글자 2-gram Dice (공백 제거) — 같은 뜻 반복 제거용
  const bigrams = (t) => { const k = nameKey(t); const m = new Map(); for (let i = 0; i < k.length - 1; i++) { const g = k.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  function similar(a, b, th = 0.6) {
    const ka = nameKey(a), kb = nameKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const A = bigrams(a), B = bigrams(b);
    let inter = 0, na = 0, nb = 0;
    for (const [g, n] of A) { na += n; if (B.has(g)) inter += Math.min(n, B.get(g)); }
    for (const n of B.values()) nb += n;
    return na + nb > 0 && (2 * inter) / (na + nb) >= th;
  }
  // 목록에서 같은 뜻 항목 제거(앞쪽 우선) + 개수 제한
  function dedupeItems(items, cap, against = []) {
    const out = [];
    for (const it of items) {
      if (!it?.text) continue;
      if (out.some((x) => similar(x.text, it.text)) || against.some((t) => similar(t, it.text))) continue;
      out.push(it);
      if (out.length >= cap) break;
    }
    return out;
  }
  const ROLES = new Set(["main", "supporting"]);
  const str = (v, n) => (typeof v === "string" ? clip(v, n) : "");

  // allowedIds: 이번 요청에 보낸 메시지 id 집합 (없는 id는 근거로 불인정)
  // 반환: { value, warnings: [{code, where}] } / 구조 자체가 틀리면 InvalidResponse 예외
  function validateResponse(raw, { allowedIds, texts = null }) {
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
      // 통합 프로필 (선택): 근거는 있으면 검증, 없어도 허용(이전 분석을 합친 문장일 수 있음)
      let profile = null;
      if (isObj(c.profile)) {
        const items = (list, lim, n) => {
          const out = [];
          for (const t of Array.isArray(list) ? list : []) {
            const text = isObj(t) ? str(t.text, lim) : typeof t === "string" ? str(t, lim) : "";
            if (text) out.push({ text, evidence: isObj(t) ? evidence(t.evidence, `${where}.profile`) : [] });
          }
          return out.slice(0, n * 2);
        };
        const role = ROLES.has(c.profile.role) ? c.profile.role : null;
        profile = {
          summary: str(c.profile.summary, LIM.summary),
          role, roleReason: role ? str(c.profile.roleReason, LIM.roleReason) : "",
          coreTraits: items(c.profile.coreTraits, LIM.coreTrait, LIM.coreTraits),
          keyActions: items(c.profile.keyActions, LIM.keyAction, LIM.keyActions),
        };
        if (!profile.summary && !profile.role && !profile.coreTraits.length && !profile.keyActions.length) profile = null;
      }
      // 이름·직책·호칭: 실제 이름은 "근거 메시지에 그 이름이 실제로 적힌 경우"만 확정, 아니면 후보(확인 필요)
      let identity = null;
      if (isObj(c.identity)) {
        const idv = c.identity;
        const ev = evidence(idv.evidence, `${where}.identity`);
        const candidates = [];
        for (const x of Array.isArray(idv.nameCandidates) ? idv.nameCandidates : []) {
          const text = isObj(x) ? str(x.text, LIM.realName) : typeof x === "string" ? str(x, LIM.realName) : "";
          if (text) candidates.push({ text, reason: isObj(x) ? str(x.reason, LIM.linkReason) : "" });
        }
        let realName = str(idv.realName, LIM.realName);
        let nameRejected = false;
        if (realName) {
          const inEvidence = !texts || ev.some((id) => nameKey(texts.get(id) || "").includes(nameKey(realName)));
          if (!ev.length || !inEvidence) { warn(ev.length ? "NAME_NOT_IN_EVIDENCE" : "NAME_NO_EVIDENCE", where); candidates.push({ text: realName, reason: "대화에서 직접 확인하지 못함" }); realName = ""; nameRejected = true; }
        }
        identity = {
          realName, evidence: realName ? ev : [],
          nameKnown: nameRejected ? null : typeof idv.nameKnown === "boolean" ? idv.nameKnown : null, // 이름 검증 실패 시 "확인됨" 주장도 무시
          title: str(idv.title, LIM.title),
          honorifics: uniq((Array.isArray(idv.honorifics) ? idv.honorifics : []).map((h) => str(h, LIM.honorific)).filter(Boolean)).slice(0, 4),
          nameCandidates: candidates.slice(0, LIM.nameCandidates),
        };
        if (!identity.realName && !identity.title && !identity.honorifics.length && !identity.nameCandidates.length && identity.nameKnown === null) identity = null;
      }
      // 외적 특징: 근거 필수, 짧은 키워드
      const BODY_KINDS = new Set(["hair_color", "eyes", "skin", "height", "body", "face"]);
      const APPEAR_KINDS = new Set(["hair_color", "hair_style", "eyes", "skin", "height", "body", "face", "outfit", "other"]);
      const appearance = [];
      for (const x of Array.isArray(c.appearance) ? c.appearance : []) {
        const text = isObj(x) ? str(x.text, LIM.appearText) : "";
        const ev = isObj(x) ? evidence(x.evidence, `${where}.appearance`) : [];
        if (!text || !ev.length) { if (text) warn("NO_EVIDENCE", `${where}.appearance`); continue; }
        appearance.push({
          text, evidence: ev, kind: APPEAR_KINDS.has(x.kind) ? x.kind : "other",
          // 몸의 특징(머리색·눈·피부·키·체형·얼굴)은 한 장면에서만 나와도 지속 특징. 일시적일 수 있는 건 머리 모양·복장·기타뿐
          persistence: x.persistence === "temporary" && !BODY_KINDS.has(x.kind) ? "temporary" : "permanent", supersedes: x.supersedes === true,
        });
      }
      // 주인공과의 관계 중요도 (주연/조연과 별도)
      const STAGES = new Set(["acquaintance", "friend", "family", "close", "crush", "romantic_feeling", "lover", "conflict", "reconciled", "ended", "none"]);
      let protagRel = null;
      if (isObj(c.protagonistRelation)) {
        const pr = c.protagonistRelation;
        const ev = evidence(pr.evidence, `${where}.protagonistRelation`);
        const stage = STAGES.has(pr.stage) ? pr.stage : null;
        const importance = ["high", "medium", "low"].includes(pr.importance) ? pr.importance : null;
        if (stage && importance && ev.length) protagRel = { status: str(pr.status, LIM.relStatus), stage, importance, reason: str(pr.reason, LIM.relReason), evidence: ev };
        else warn("BAD_PROTAG_RELATION", where);
      }
      characters.push({
        name: str(c.name, LIM.name),
        aliases: (Array.isArray(c.aliases) ? c.aliases : []).map((a) => str(a, LIM.alias)).filter(Boolean).slice(0, LIM.aliases),
        description: str(c.description, LIM.description),
        traits, observedActions: actions, currentState, profile, identity, appearance: appearance.slice(0, LIM.appearPerResponse), protagRel,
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
    const identityLinks = [];
    for (const l of Array.isArray(raw.identityLinks) ? raw.identityLinks : []) {
      if (!isObj(l)) continue;
      const from = str(l.from, LIM.name), into = str(l.into, LIM.name);
      if (!from || !into || nameKey(from) === nameKey(into)) continue;
      identityLinks.push({ from, into, confidence: ["high", "medium", "low"].includes(l.confidence) ? l.confidence : "low", reason: str(l.reason, LIM.linkReason), evidence: evidence(l.evidence, "identityLink") });
    }
    return { value: { characters, events, relationships, story, identityLinks: identityLinks.slice(0, LIM.identityLinks) }, warnings };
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

  // 통합 프로필 병합: 원본 traits/observedActions/stateHistory는 건드리지 않고 "표시용 요약"만 갱신
  //  - 목록은 AI가 이전 프로필과 합쳐 다시 쓴 것을 받되, 코드에서 같은 뜻 제거·개수 제한 (대화가 늘어도 길어지지 않음)
  //  - 비어 있는 응답은 기존 유지, 과거(backfill) 대화만 추가된 경우 요약 덮어쓰지 않음
  function mergeProfile(c, vp, ctx) {
    const prev = c.profile || { summary: "", role: null, roleReason: "", coreTraits: [], keyActions: [] };
    const next = { ...prev, coreTraits: prev.coreTraits || [], keyActions: prev.keyActions || [] };
    if (vp.summary && !(ctx.backfill && prev.summary)) next.summary = vp.summary;
    const withEvidence = (items, olds) => items.map((it) => {
      const old = olds.find((o) => similar(o.text, it.text));
      return { text: it.text, evidence: unionCap(old?.evidence || [], it.evidence || [], LIM.evidencePerItem) };
    });
    if (vp.coreTraits.length && !(ctx.backfill && prev.coreTraits.length)) {
      next.coreTraits = withEvidence(dedupeItems(vp.coreTraits, LIM.coreTraits), prev.coreTraits);
    }
    if (vp.keyActions.length && !(ctx.backfill && prev.keyActions.length)) {
      // 대표 행동은 특징과 같은 말이면 제외 (역할 분리)
      next.keyActions = withEvidence(dedupeItems(vp.keyActions, LIM.keyActions, next.coreTraits.map((t) => t.text)), prev.keyActions);
    }
    if (vp.role) { next.role = vp.role; next.roleReason = vp.roleReason || ""; next.roleAt = ctx.now; }
    next.updatedAt = ctx.now;
    c.profile = next;
  }

  // ---------- 이름·직책·호칭 / 외적 특징 / 주인공과의 관계 / 동일 인물 통합 ----------
  const SINGLE_APPEAR = new Set(["hair_color", "eyes", "skin", "height"]); // 하나만 가능한 지속 특징 → 충돌 시 덮어쓰지 않고 보관
  const hasName = (o, key) => nameKey(o.name) === key || (o.aliases || []).some((x) => nameKey(x) === key);
  const addCandidate = (c, text, reason, evidence, now) => {
    const key = nameKey(text);
    if (!key || nameKey(c.name) === key || (c.realName && nameKey(c.realName.text) === key)) return;
    c.nameCandidates = c.nameCandidates || [];
    const ex = c.nameCandidates.find((x) => nameKey(x.text) === key);
    if (ex) { ex.evidence = unionCap(ex.evidence || [], evidence || [], LIM.evidencePerItem); return; }
    c.nameCandidates = [...c.nameCandidates, { text: norm(text), reason: reason || "", evidence: (evidence || []).slice(0, LIM.evidencePerItem), at: now }].slice(-LIM.nameCandidates);
  };

  // 이름 보완: 확정 이름은 별도 필드(realName)에 저장, 기존 name(식별자)·직책·호칭은 그대로
  function mergeIdentity(a, c, vi, ctx, ch) {
    if (vi.title) {
      if (!c.title) c.title = vi.title;
      else if (!similar(c.title, vi.title) && !(c.honorifics || []).some((h) => nameKey(h) === nameKey(vi.title))) c.honorifics = [...(c.honorifics || []), vi.title];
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
      else if (other) { addCandidate(c, vi.realName, `같은 이름의 다른 프로필(${other.name})이 있어 확인 필요`, vi.evidence, ctx.now); ch.nameConflicts += 1; }
      else if (c.realName && nameKey(c.realName.text) !== key) { addCandidate(c, vi.realName, "이미 확인된 이름과 달라 확인 필요", vi.evidence, ctx.now); ch.nameConflicts += 1; }
      else if (!c.realName) {
        c.realName = { text: vi.realName, evidence: vi.evidence, at: ctx.now };
        if (!c.aliases.some((x) => nameKey(x) === key)) c.aliases = [...c.aliases, vi.realName].slice(-(LIM.aliases + 2)); // 이름으로 불려도 같은 인물로 찾아지게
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
  function mergeAppearance(c, items, ctx, ch) {
    c.appearance = c.appearance || []; c.appearanceHistory = c.appearanceHistory || []; c.appearanceConflicts = c.appearanceConflicts || [];
    for (const it of items) {
      const same = c.appearance.find((x) => x.kind === it.kind && similar(x.text, it.text, 0.7));
      if (same) {
        same.evidence = unionCap(same.evidence, it.evidence, LIM.evidencePerItem);
        if (same.persistence === "temporary" && it.persistence === "permanent") same.persistence = "permanent";
        continue;
      }
      if (it.persistence === "permanent" && SINGLE_APPEAR.has(it.kind)) {
        const cur = c.appearance.find((x) => x.kind === it.kind && x.persistence === "permanent");
        if (cur) {
          if (it.supersedes && !ctx.backfill) {
            c.appearanceHistory = [...c.appearanceHistory, { text: cur.text, kind: cur.kind, evidence: cur.evidence, until: ctx.now }].slice(-LIM.appearHistory);
            Object.assign(cur, { text: it.text, evidence: it.evidence, addedAt: ctx.now });
          } else {
            if (!c.appearanceConflicts.some((x) => nameKey(x.text) === nameKey(it.text))) c.appearanceConflicts = [...c.appearanceConflicts, { kind: it.kind, text: it.text, evidence: it.evidence, at: ctx.now }].slice(-LIM.conflicts);
            ch.appearanceConflicts += 1;
          }
          continue;
        }
      }
      c.appearance.push({ text: it.text, kind: it.kind, persistence: it.persistence, evidence: it.evidence, addedAt: ctx.now });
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
    const fresh = { status: vr.status, stage: vr.stage, importance: vr.importance, reason: vr.reason, evidence: vr.evidence, order: ord, updatedAt: ctx.now };
    if (!cur) { c.protagRel = { ...fresh, history: [] }; ch.protagRelChanges += 1; return; }
    const curOrd = cur.order ?? ordOf(cur.evidence);
    const push = (e) => { cur.history = [...(cur.history || []), e].sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.protagHistory); };
    if (cur.stage === vr.stage && nameKey(cur.status) === nameKey(vr.status)) {
      cur.evidence = unionCap(cur.evidence, vr.evidence, LIM.evidencePerItem);
      if (ord >= curOrd) { cur.importance = vr.importance; cur.reason = vr.reason || cur.reason; cur.order = ord; cur.updatedAt = ctx.now; }
      return;
    }
    if (ord >= curOrd && !(ctx.backfill && ord < 0)) {
      push({ status: cur.status, stage: cur.stage, importance: cur.importance, evidence: cur.evidence, order: curOrd, until: ctx.now });
      Object.assign(cur, fresh);
      ch.protagRelChanges += 1;
    } else push({ status: vr.status, stage: vr.stage, importance: vr.importance, evidence: vr.evidence, order: ord, until: ctx.now }); // 더 과거 상태는 이력에만
  }

  // 같은 두 사람 관계가 여러 개로 남으면 가장 최근 것을 현재로, 나머지는 이력으로
  function dedupeRelationships(a) {
    const pk = (r) => [nameKey(r.from), nameKey(r.to)].sort().join("|");
    const groups = new Map();
    for (const r of a.relationships) { const k = pk(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const keep = [];
    for (const list of groups.values()) {
      if (list.length === 1) { keep.push(list[0]); continue; }
      list.sort((x, y) => (y.asOfOrder ?? -1) - (x.asOfOrder ?? -1) || String(y.updatedAt).localeCompare(String(x.updatedAt)));
      const main = list[0];
      for (const o of list.slice(1)) {
        if (nameKey(o.type) === nameKey(main.type)) main.evidence = unionCap(main.evidence, o.evidence, 10);
        else main.history = [...(main.history || []), { type: o.type, description: o.description, confidence: o.confidence, evidence: o.evidence, order: o.asOfOrder ?? -1, until: o.updatedAt }];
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
    into.aliases = uniq([...(into.aliases || []), from.name, ...(from.aliases || [])].filter((x) => nameKey(x) !== nameKey(into.name)));
    if (!into.realName && from.realName) into.realName = from.realName;
    if (into.realName && nameKey(into.realName.text) === nameKey(into.name)) into.realName = null;
    into.honorifics = uniq([...(into.honorifics || []), ...(from.honorifics || [])].filter((h) => nameKey(h) !== nameKey(into.title || ""))).slice(0, LIM.honorifics);
    into.nameCandidates = [...(into.nameCandidates || []), ...(from.nameCandidates || [])].filter((x) => !fromKeys.includes(nameKey(x.text)) && !hasName(into, nameKey(x.text))).slice(-LIM.nameCandidates);
    if (into.nameStatus !== "confirmed" && (from.nameStatus === "confirmed" || into.realName)) into.nameStatus = "confirmed";
    if (!into.nameStatus && from.nameStatus) into.nameStatus = from.nameStatus;
    if (!into.description) into.description = from.description || "";
    // 성격·행동·충돌·근거
    const byText = (list) => { const out = []; for (const x of list) { const ex = out.find((y) => nameKey(y.text) === nameKey(x.text)); if (ex) ex.evidence = unionCap(ex.evidence || [], x.evidence || [], LIM.evidencePerItem); else out.push({ ...x }); } return out; };
    into.traits = byText([...(into.traits || []), ...(from.traits || [])]).slice(-LIM.traitsPerCharacter);
    into.observedActions = byText([...(into.observedActions || []), ...(from.observedActions || [])]).slice(-LIM.actionsPerCharacter);
    into.conflicts = [...(into.conflicts || []), ...(from.conflicts || [])].slice(-LIM.conflicts);
    into.evidence = unionCap(into.evidence || [], from.evidence || [], LIM.evidencePerCharacter);
    // 현재/이전 상태: 근거 순서가 더 나중인 쪽이 현재, 다른 쪽은 이력
    const ordC = (st) => (st ? st.order ?? -1 : -2);
    let hist = [...(into.stateHistory || []), ...(from.stateHistory || [])];
    if (from.currentState && (!into.currentState || ordC(from.currentState) > ordC(into.currentState))) { if (into.currentState) hist.push({ text: into.currentState.text, evidence: into.currentState.evidence, order: into.currentState.order, until: ctx.now }); into.currentState = from.currentState; }
    else if (from.currentState) hist.push({ text: from.currentState.text, evidence: from.currentState.evidence, order: from.currentState.order, until: ctx.now });
    const seen = new Set(); into.stateHistory = hist.filter((h) => !seen.has(nameKey(h.text)) && seen.add(nameKey(h.text))).sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.stateHistory);
    // 통합 프로필(표시용): 있는 쪽 유지, 목록은 합쳐 같은 뜻 제거 후 제한
    if (from.profile) {
      if (!into.profile) into.profile = from.profile;
      else {
        const p = into.profile, q = from.profile;
        if (!p.summary) p.summary = q.summary;
        p.coreTraits = dedupeItems([...(p.coreTraits || []), ...(q.coreTraits || [])], LIM.coreTraits);
        p.keyActions = dedupeItems([...(p.keyActions || []), ...(q.keyActions || [])], LIM.keyActions, p.coreTraits.map((t) => t.text));
        if (!p.role) { p.role = q.role; p.roleReason = q.roleReason; }
      }
    }
    // 외적 특징
    mergeAppearance(into, [...(from.appearance || [])].map((x) => ({ ...x, supersedes: false })), ctx, ch);
    into.appearanceHistory = [...(into.appearanceHistory || []), ...(from.appearanceHistory || [])].slice(-LIM.appearHistory);
    into.appearanceConflicts = [...(into.appearanceConflicts || []), ...(from.appearanceConflicts || [])].slice(-LIM.conflicts);
    // 주인공과의 관계: 더 최근 근거 쪽이 현재, 나머지는 이력
    if (from.protagRel) {
      if (!into.protagRel) into.protagRel = from.protagRel;
      else {
        const a1 = into.protagRel, b1 = from.protagRel;
        const newer = (b1.order ?? -1) > (a1.order ?? -1) ? b1 : a1, older = newer === a1 ? b1 : a1;
        const merged = { ...newer, history: [...(newer.history || []), ...(older.history || []), ...(older.stage !== newer.stage || older.status !== newer.status ? [{ status: older.status, stage: older.stage, importance: older.importance, evidence: older.evidence, order: older.order, until: ctx.now }] : [])].sort((x, y) => (x.order ?? -1) - (y.order ?? -1)).slice(-LIM.protagHistory) };
        into.protagRel = merged;
      }
    }
    into.updatedAt = ctx.now;
    // 관계·사건의 이름 재연결 (관계 근거·이력은 그대로, 자기 자신과의 관계만 제거)
    for (const r of a.relationships) {
      if (fromKeys.includes(nameKey(r.from))) { r.from = into.name; r.fromId = into.id; }
      if (fromKeys.includes(nameKey(r.to))) { r.to = into.name; r.toId = into.id; }
    }
    a.relationships = a.relationships.filter((r) => nameKey(r.from) !== nameKey(r.to));
    dedupeRelationships(a);
    for (const e of a.events) e.participants = uniq(e.participants.map((p) => (fromKeys.includes(nameKey(p)) ? into.name : p)));
    a.characters = a.characters.filter((c) => c !== from);
    ch.merged = ch.merged || [];
    ch.merged.push({ fromId: from.id, intoId: into.id, from: from.name, into: into.name });
  }

  // AI의 동일 인물 제안: 확신 high + 근거 + 서로 다른 프로필 + 주인공 아님 + 확정된 이름이 서로 다르지 않을 때만 통합. 아니면 후보로만 기록
  function applyIdentityLink(a, link, ctx, ch) {
    const from = findCharacter(a, link.from), into = findCharacter(a, link.into);
    if (!from || !into || from === into) return;
    const conflictingNames = from.realName && into.realName && nameKey(from.realName.text) !== nameKey(into.realName.text);
    const bothNamed = from.nameStatus === "confirmed" && into.nameStatus === "confirmed" && nameKey(from.realName?.text || from.name) !== nameKey(into.realName?.text || into.name);
    const safe = link.confidence === "high" && link.evidence.length > 0 && !from.isUser && !into.isUser && !conflictingNames && !bothNamed;
    if (!safe) {
      addCandidate(from, into.name, `동일 인물 후보(확인 필요)${link.reason ? `: ${link.reason}` : ""}`, link.evidence, ctx.now);
      ch.linksPending += 1;
      return;
    }
    mergeCharacters(a, into, from, ctx, ch);
    ch.linksApplied += 1;
  }

  // ---------- 화면용: 주연/조연, 간소화된 프로필 ----------
  // 대사 수는 참고만. AI 판단(profile.role)이 없는 예전 데이터용 추정치
  function estimateRole(c, analysis, lines = 0) {
    if (c.isUser) return "main";
    const key = nameKey(c.name);
    const events = (analysis?.events || []).filter((e) => (e.participants || []).some((p) => nameKey(p) === key)).length;
    const rels = (analysis?.relationships || []).filter((r) => nameKey(r.from) === key || nameKey(r.to) === key).length;
    return 2 * events + 1.5 * rels + Math.min(lines / 10, 2) >= 3 ? "main" : "supporting";
  }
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
    const legacyTraits = () => c.traits.slice().map((t, i) => ({ t, i })).sort((a, b) => (b.t.evidence?.length || 0) - (a.t.evidence?.length || 0) || b.i - a.i).map((x) => ({ text: x.t.text, evidence: x.t.evidence }));
    const traits = p?.coreTraits?.length ? p.coreTraits : dedupeItems(legacyTraits(), LIM.coreTraits);
    const actionsSrc = p?.keyActions?.length ? p.keyActions : c.observedActions.slice().reverse();
    const actions = dedupeItems(actionsSrc, LIM.keyActions, traits.map((t) => t.text));
    return {
      summary: p?.summary || c.description || "",
      traits: traits.slice(0, LIM.coreTraits),
      actions: actions.slice(0, LIM.keyActions),
      state: c.currentState?.text || "",
      consolidated: !!p,
    };
  }

  // validated: validateResponse().value, ctx: { now, chunk, userKeys:Set, orderOf:(id)=>number }
  // 반환: 새 분석 객체(입력 불변) + changes 요약
  function mergeAnalysis(prev, validated, ctx) {
    const a = clone(prev);
    const ch = { newCharacters: 0, newEvents: 0, updatedEvents: 0, newRelationships: 0, shiftedRelationships: 0, conflicts: 0, olderRelationshipStates: 0, olderCharacterStates: 0, staleSituationIgnored: 0, namesFound: 0, nameConflicts: 0, appearanceConflicts: 0, protagRelChanges: 0, linksApplied: 0, linksPending: 0 };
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
      if (vc.profile) mergeProfile(c, vc.profile, ctx);
      if (vc.identity) mergeIdentity(a, c, vc.identity, ctx, ch);
      if (vc.appearance?.length) mergeAppearance(c, vc.appearance, ctx, ch);
      if (vc.protagRel) mergeProtagRel(c, vc.protagRel, ctx, ordOf, ch);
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

  Object.assign(Core, { mergeCharacters, applyIdentityLink, similar, dedupeItems, estimateRole, effectiveRole, displayProfile, InvalidResponse, validateResponse, emptyAnalysis, migrateAnalysis, refreshOrders, findCharacter, mergeAnalysis, ensureSpeakers, flagReview, clearReview, countReview });
})(typeof self !== "undefined" ? self : globalThis);
