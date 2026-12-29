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
  const bigrams = (t) => {
    const k = nameKey(t);
    const m = new Map();
    for (let i = 0; i < k.length - 1; i++) {
      const g = k.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  function similar(a, b, th = 0.6) {
    const ka = nameKey(a),
      kb = nameKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const A = bigrams(a),
      B = bigrams(b);
    let inter = 0,
      na = 0,
      nb = 0;
    for (const [g, n] of A) {
      na += n;
      if (B.has(g)) inter += Math.min(n, B.get(g));
    }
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
  // 근거 문구 대조: 공백·문장부호 차이는 무시하고 원문에 그대로 들어 있는지 확인
  const normQ = (x) =>
    String(x || "")
      .replace(/[\s·・,.;:!?'"“”‘’「」『』()（）\[\]\-–—/|｜*•]/g, "")
      .toLowerCase();
  const quoteIn = (quote, text) => {
    const q = normQ(quote);
    return q.length >= 2 && normQ(text).includes(q);
  };
  function validateResponse(raw, { allowedIds, texts = null }) {
    if (!isObj(raw)) throw new InvalidResponse("응답이 JSON 객체가 아니에요.");
    const keys = ["characters", "events", "relationships", "story"];
    if (!keys.some((k) => k in raw))
      throw new InvalidResponse("필요한 항목(characters/events/relationships/story)이 없어요.");
    for (const k of ["characters", "events", "relationships"]) {
      if (k in raw && !Array.isArray(raw[k])) throw new InvalidResponse(`${k} 형식이 올바르지 않아요.`);
    }
    if ("story" in raw && raw.story !== null && !isObj(raw.story))
      throw new InvalidResponse("story 형식이 올바르지 않아요.");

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
      if (!isObj(c) || !str(c.name, LIM.name)) {
        warn("BAD_CHARACTER", "characters");
        continue;
      }
      const where = `character:${str(c.name, 20)}`;
      const traits = [];
      for (const t of Array.isArray(c.traits) ? c.traits : []) {
        const text = isObj(t) ? str(t.text, LIM.trait) : "";
        const ev = isObj(t) ? evidence(t.evidence, where) : [];
        if (!text || !ev.length) {
          warn("NO_EVIDENCE", `${where}.trait`);
          continue;
        }
        traits.push({
          text,
          basis: t.basis === "observed" ? "observed" : "inferred",
          change: t.change === "contradiction" ? "contradiction" : "new",
          evidence: ev,
        });
      }
      const actions = [];
      for (const a of Array.isArray(c.observedActions) ? c.observedActions : []) {
        const text = isObj(a) ? str(a.text, LIM.action) : "";
        const ev = isObj(a) ? evidence(a.evidence, where) : [];
        if (!text || !ev.length) {
          warn("NO_EVIDENCE", `${where}.action`);
          continue;
        }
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
        const role = ROLES.has(c.profile.role) ? c.profile.role : null; // "undetermined"(근거 부족)은 null → 기존 분류 유지
        // 대표 부제목(AI 의미 판단): 형태 안전장치 + 근거 문구(원문 그대로 인용) 필수. 대화 출처는 여기서, 프로필 출처는 병합 단계에서 원문 대조
        let subtitle = null;
        if (isObj(c.profile.subtitle)) {
          const sb = c.profile.subtitle,
            pfm = PF();
          const text = pfm?.safeLabel ? pfm.safeLabel(str(sb.text, 24)) : str(sb.text, 16),
            quote = str(sb.quote, 80),
            source = sb.source === "chat" ? "chat" : "profile";
          const ev = source === "chat" ? evidence(sb.evidence, `${where}.profile.subtitle`) : [];
          const grounded =
            source === "profile" ||
            (ev.length && (!texts || ev.some((id) => normQ(texts.get(id) || "").includes(normQ(quote)))));
          if (text && quote && grounded) subtitle = { text, quote, source, evidence: ev };
          else
            warn(
              !text ? "SUBTITLE_SHAPE" : !quote ? "SUBTITLE_NO_QUOTE" : "SUBTITLE_QUOTE_NOT_FOUND",
              `${where}.profile.subtitle`
            );
        }
        profile = {
          ...(subtitle ? { subtitle } : {}),
          summary: str(c.profile.summary, LIM.summary),
          position: str(c.profile.position, LIM.position), // 이야기 속 지위·역할(헤더 표시용, 한 구절)
          role,
          roleReason: role ? str(c.profile.roleReason, LIM.roleReason) : "",
          coreTraits: items(c.profile.coreTraits, LIM.coreTrait, LIM.coreTraits),
          keyActions: items(c.profile.keyActions, LIM.keyAction, LIM.keyActions),
        };
        if (
          !profile.subtitle &&
          !profile.summary &&
          !profile.position &&
          !profile.role &&
          !profile.coreTraits.length &&
          !profile.keyActions.length
        )
          profile = null;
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
          if (!ev.length || !inEvidence) {
            warn(ev.length ? "NAME_NOT_IN_EVIDENCE" : "NAME_NO_EVIDENCE", where);
            candidates.push({ text: realName, reason: "대화에서 직접 확인하지 못함" });
            realName = "";
            nameRejected = true;
          }
        }
        identity = {
          realName,
          evidence: realName ? ev : [],
          nameKnown: nameRejected ? null : typeof idv.nameKnown === "boolean" ? idv.nameKnown : null, // 이름 검증 실패 시 "확인됨" 주장도 무시
          title: str(idv.title, LIM.title),
          honorifics: uniq(
            (Array.isArray(idv.honorifics) ? idv.honorifics : []).map((h) => str(h, LIM.honorific)).filter(Boolean)
          ).slice(0, 4),
          nameCandidates: candidates.slice(0, LIM.nameCandidates),
        };
        if (
          !identity.realName &&
          !identity.title &&
          !identity.honorifics.length &&
          !identity.nameCandidates.length &&
          identity.nameKnown === null
        )
          identity = null;
      }
      // 외적 특징: 근거 필수, 짧은 키워드
      // 기본 정보(나이·몸무게·가문·소속·종족·성별)도 같은 구조로 저장: 근거·충돌·이력·동일 인물 통합을 그대로 재사용
      const BODY_KINDS = new Set([
        "group",
        "hair_color",
        "eyes",
        "skin",
        "height",
        "body",
        "face",
        "age",
        "weight",
        "affiliation",
        "species",
        "gender",
        "rank",
        "job",
        "kin",
      ]);
      const FACT_KINDS = new Set([
        "group",
        "age",
        "weight",
        "affiliation",
        "species",
        "gender",
        "rank",
        "job",
        "kin",
        "height",
      ]);
      const APPEAR_KINDS = new Set([
        "group",
        "hair_color",
        "hair_style",
        "eyes",
        "skin",
        "height",
        "body",
        "face",
        "outfit",
        "other",
        "age",
        "weight",
        "affiliation",
        "species",
        "gender",
        "rank",
        "job",
        "kin",
      ]);
      const appearance = [];
      for (const x of Array.isArray(c.appearance) ? c.appearance : []) {
        if (isObj(x) && x.kind === "family") {
          warn("FAMILY_IGNORED", `${where}.appearance`);
          continue;
        } // step38: 가문은 AI가 추출하지 않음 (제작자 기본 프로필에서만 사용)
        const text = isObj(x) ? str(x.text, LIM.appearText) : "";
        const ev = isObj(x) ? evidence(x.evidence, `${where}.appearance`) : [];
        // 제작자 기본 프로필에 적힌 기본 정보는 메시지 근거가 없어도 source="profile"로 허용 (대화 근거가 생기면 chat으로 승격)
        const fromProfile = isObj(x) && x.source === "profile" && FACT_KINDS.has(x.kind);
        if (!text || (!ev.length && !fromProfile)) {
          if (text) warn("NO_EVIDENCE", `${where}.appearance`);
          continue;
        }
        appearance.push({
          text,
          evidence: ev,
          ...(fromProfile && !ev.length ? { source: "profile", quote: str(x.quote, 80) } : {}),
          kind: APPEAR_KINDS.has(x.kind) ? x.kind : "other",
          // 몸의 특징(머리색·눈·피부·키·체형·얼굴)은 한 장면에서만 나와도 지속 특징. 일시적일 수 있는 건 머리 모양·복장·기타뿐
          persistence: x.persistence === "temporary" && !BODY_KINDS.has(x.kind) ? "temporary" : "permanent",
          supersedes: x.supersedes === true,
          ...(x.kind === "group"
            ? {
                group: str(x.group, 60),
                roles: (Array.isArray(x.roles) ? x.roles : [])
                  .map((r) => str(r, 30))
                  .filter(Boolean)
                  .slice(0, 6),
                period: x.period === "past" ? "past" : "current",
              }
            : {}),
        });
      }
      const sp0 = splitAppearanceList(appearance); // 항목별 값 분리 (키에 체격이 섞이지 않게), 설명문은 held로
      appearance.splice(0, appearance.length, ...sp0.list);
      const heldFacts = sp0.held;
      for (const m of sp0.moved || []) {
        // 역할 칸에 들어온 성격·외형 설명 → 해당 영역으로 이동 (근거 유지), 근거 없으면 보류
        const ev = m.from.evidence || [],
          dup = (arr) => arr.some((y) => similar(y.text, m.text, 0.8));
        warn("ROLE_REROUTED", `${where}.appearance`);
        if (m.kind === "trait" && ev.length) {
          if (!dup(traits))
            traits.push({
              text: str(m.text, LIM.trait),
              basis: "inferred",
              change: "new",
              evidence: ev,
              movedFrom: "group.roles",
            });
        } else if (m.kind === "looks" && ev.length) {
          if (!dup(appearance))
            appearance.push({
              text: str(m.text, LIM.appearText),
              evidence: ev,
              kind: "other",
              persistence: "permanent",
              supersedes: false,
              movedFrom: "group.roles",
            });
        } else
          heldFacts.push({
            ...m.from,
            kind: "group",
            group: "",
            roles: [],
            text: m.text,
            movedFrom: m.from.group,
            reason: "역할 아님(성격·외형 설명, 근거 없음)",
          });
      }
      // 주인공과의 관계 중요도 (주연/조연과 별도)
      const STAGES = new Set([
        "acquaintance",
        "friend",
        "family",
        "close",
        "crush",
        "romantic_feeling",
        "lover",
        "conflict",
        "reconciled",
        "ended",
        "none",
      ]);
      let protagRel = null;
      if (isObj(c.protagonistRelation)) {
        const pr = c.protagonistRelation;
        const ev = evidence(pr.evidence, `${where}.protagonistRelation`);
        const stage = STAGES.has(pr.stage) ? pr.stage : null;
        const importance = ["high", "medium", "low"].includes(pr.importance) ? pr.importance : null;
        const reason0 = str(pr.reason, LIM.relReason);
        const stage2 =
          ["crush", "romantic_feeling", "lover"].includes(stage) &&
          reason0 &&
          !ROMANCE_CUE.test(reason0) &&
          PROTECT_CUE.test(reason0)
            ? "close"
            : stage; // 걱정·보호만으로 연애 단계 금지
        if (stage && importance && ev.length)
          protagRel = {
            status: str(pr.status, LIM.relStatus),
            stage: stage2,
            importance,
            reason: reason0,
            evidence: ev,
          };
        else warn("BAD_PROTAG_RELATION", where);
      }
      characters.push({
        name: str(c.name, LIM.name),
        aliases: (Array.isArray(c.aliases) ? c.aliases : [])
          .map((a) => str(a, LIM.alias))
          .filter(Boolean)
          .slice(0, LIM.aliases),
        description: str(c.description, LIM.description),
        traits,
        observedActions: actions,
        currentState,
        profile,
        identity,
        appearance: appearance.slice(0, LIM.appearPerResponse),
        heldFacts,
        protagRel,
      });
    }

    const events = [];
    for (const e of raw.events || []) {
      const title = isObj(e) ? str(e.title, LIM.eventTitle) : "";
      const ev = isObj(e) ? evidence(e.evidence, `event:${title.slice(0, 20)}`) : [];
      if (!title || !ev.length) {
        warn("NO_EVIDENCE", "event");
        continue;
      }
      const importance = ["high", "medium", "low"].includes(e.importance) ? e.importance : "high"; // 생략 시 high(예전 응답 호환), AI는 명시해야 함
      const status = ["happened", "planned", "speculation"].includes(e.status) ? e.status : "happened";
      events.push({
        existingId: typeof e.existingId === "string" ? e.existingId : null,
        importance,
        status,
        followsUp: typeof e.followsUp === "string" && e.followsUp ? e.followsUp.slice(0, 20) : null,
        title,
        description: str(e.description, LIM.eventDesc),
        participants: (Array.isArray(e.participants) ? e.participants : [])
          .map((p) => str(p, LIM.name))
          .filter(Boolean)
          .slice(0, LIM.participants),
        evidence: ev,
      });
    }

    const TONES = new Set(["warm", "cool", "neutral", "hostile"]); // 관계 색 분류 (AI 판단, 형식만 검증)
    const relationships = [];
    for (const r of raw.relationships || []) {
      const from = isObj(r) ? str(r.from, LIM.name) : "";
      const to = isObj(r) ? str(r.to, LIM.name) : "";
      const type = isObj(r) ? str(r.type, LIM.relType) : "";
      const where = `relationship:${from.slice(0, 10)}-${to.slice(0, 10)}`;
      const ev = isObj(r) ? evidence(r.evidence, where) : [];
      if (!from || !to || !type || nameKey(from) === nameKey(to)) {
        warn("BAD_RELATIONSHIP", "relationships");
        continue;
      }
      if (!ev.length) {
        warn("NO_EVIDENCE", where);
        continue;
      }
      if (r.confidence !== "high" && r.confidence !== "medium") {
        warn("LOW_CONFIDENCE", where);
        continue;
      }
      relationships.push({
        from,
        to,
        type,
        description: str(r.description, LIM.relDesc),
        confidence: r.confidence,
        tone: TONES.has(r.tone) ? r.tone : null,
        directed: r.directed === false ? false : true,
        correctsId: typeof r.correctsId === "string" && r.correctsId ? r.correctsId.slice(0, 20) : null,
        change: r.change === "shifted" || r.change === "contradiction" ? r.change : "new",
        evidence: ev,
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
        if (!text || !ev.length) {
          if (text) warn("NO_EVIDENCE", "story.change");
          continue;
        }
        recentChanges.push({
          text,
          evidence: ev,
          importance: ["high", "medium", "low"].includes(c.importance) ? c.importance : "medium",
          mergesInto: typeof c.mergesInto === "string" && c.mergesInto ? c.mergesInto.slice(0, 20) : null,
        });
      }
      if (summary || currentSituation || recentChanges.length) {
        story = {
          summary,
          currentSituation,
          situationEvidence,
          recentChanges: recentChanges.slice(0, LIM.storyChanges),
        };
      }
    }
    const identityLinks = [];
    for (const l of Array.isArray(raw.identityLinks) ? raw.identityLinks : []) {
      if (!isObj(l)) continue;
      const from = str(l.from, LIM.name),
        into = str(l.into, LIM.name);
      if (!from || !into || nameKey(from) === nameKey(into)) continue;
      identityLinks.push({
        from,
        into,
        confidence: ["high", "medium", "low"].includes(l.confidence) ? l.confidence : "low",
        reason: str(l.reason, LIM.linkReason),
        evidence: evidence(l.evidence, "identityLink"),
      });
    }
    const er = isObj(raw.eventReview) ? raw.eventReview : null;
    const eventReview = er
      ? {
          complete: er.complete !== false,
          missing: (Array.isArray(er.missing) ? er.missing : [])
            .map((x) => str(x, LIM.eventTitle))
            .filter(Boolean)
            .slice(0, 6),
        }
      : null;
    const gr = isObj(raw.genre)
      ? {
          setting: ["modern", "fantasy", "wuxia", "sf", "other"].includes(raw.genre.setting) ? raw.genre.setting : null,
        }
      : null;
    return {
      value: {
        characters,
        events,
        relationships,
        story,
        eventReview,
        genre: gr && gr.setting ? gr : null,
        identityLinks: identityLinks.slice(0, LIM.identityLinks),
      },
      warnings,
    };
  }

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

  // 4단계 저장 분석 → 새 구조로 승격 (기존 내용 유지, 빠진 필드만 채움)

  // ----- 기본 정보 항목별 값 분리: 나이·키·몸무게·성별에는 해당 값만, 나머지 설명은 외모(body/other)로 -----
  // 항목별 값 검증은 ZetaFacts(characters/profileFacts.js)와 공통 사용 (브라우저: 전역, Node: require)
  const PF = () =>
    (typeof self !== "undefined" && self.ZetaFacts) ||
    (typeof require === "function" ? require("../characters/profileFacts.js") : null);
  const VALUE_KINDS = new Set(["age", "height", "weight", "gender", "family", "rank", "job", "affiliation"]);
  const GROUPISH = new Set(["affiliation", "rank", "job", "group"]);
  // → { value, extras:[{kind,text}], held? } | null(바꿀 것 없음). 값이 아닌 설명문(가문·직위·직업·소속)은 held = 항목에서 빼서 따로 보관
  function splitFact(kind, raw) {
    const pf = PF(),
      text = String(raw ?? "").trim();
    if (!pf || !VALUE_KINDS.has(kind)) return null;
    const r = pf.cleanFact(kind, text);
    if (!r) return null;
    if (r.rejected)
      return kind === "gender"
        ? { value: null, extras: [{ kind: "other", text }] }
        : { value: null, extras: [], held: true };
    if (r.value === text && !r.extras.length) return null;
    return { value: r.value, extras: r.extras };
  }
  const groupItem = (x, g, text) => ({
    ...x,
    kind: "group",
    text: pf1().groupText(g),
    group: g.group,
    roles: g.roles,
    ...(x.rawText ? {} : { rawText: x.text }),
  });
  const pf1 = () => PF();

  // =====================================================================
  // step37: 값 귀속 검증(가문·소속에 다른 인물 이름/일반 단어 금지) + 장르 감지 + 장르별 관계 표현
  // =====================================================================
  const NOBLE = new Set([
    "대공",
    "대공비",
    "공작",
    "공작부인",
    "후작",
    "백작",
    "자작",
    "남작",
    "황태자",
    "황태자비",
    "황제",
    "황후",
    "황녀",
    "황자",
    "황족",
    "왕세자",
    "왕비",
    "국왕",
    "여왕",
    "왕",
    "왕자",
    "공주",
    "영주",
  ]);
  const FANTASY_RE =
    /공작|대공|후작|백작|자작|남작|황태자|황제|황후|황녀|왕국|제국|영지|기사단|마법|마탑|마력|용사|던전|귀족|영애|공녀|폐하|전하|검술|가문|성녀|신전/g;
  const WUXIA_RE = /문파|사문|무림|내공|강호|장문인|무공|사부님|협객/g;
  const SF_RE = /우주선|행성|안드로이드|사이버|은하|우주 정거장|함선|외계/g;
  const MODERN_RE =
    /대학|학교|학과|학년|동아리|회사|팀장|대리|사무실|직장|출근|퇴근|아이돌|소속사|데뷔|연습생|콘서트|팬|카페|아파트|지하철|스마트폰|핸드폰|카톡|알바|학원|수업|시험|캠퍼스|드라마|배우|가수|방송|촬영|매니저|술집|자취/g;
  const IDOL_RE = /아이돌|소속사|데뷔|연습생|메인보컬|메인래퍼|메인댄서|콘서트|팬싸|컴백|그룹 활동/g;
  const SCHOOL_RE = /학교|학과|학년|동아리|캠퍼스|학원|수업|시험|학생회/g;
  const OFFICE_RE = /회사|팀장|대리|사무실|직장|출근|퇴근|상사|부장|과장/g;
  const SPORTS_RE = /선수|감독|경기|리그|훈련|올림픽|코치/g;
  const cnt = (re, t) => (t.match(re) || []).length;
  // 장르 판단: AI가 준 setting + 코드의 어휘 점수를 함께 보고, 확신 없으면 unknown(= 어떤 필터도 적용 안 함)
  function detectGenre(texts, ai) {
    const t = (texts || []).filter(Boolean).join("\n");
    const sc = { fantasy: cnt(FANTASY_RE, t), wuxia: cnt(WUXIA_RE, t), sf: cnt(SF_RE, t), modern: cnt(MODERN_RE, t) };
    let setting = "unknown";
    const aiSet = ai && ["modern", "fantasy", "wuxia", "sf", "other"].includes(ai.setting) ? ai.setting : null;
    if (sc.wuxia >= 2) setting = "wuxia";
    else if (sc.sf >= 2) setting = "sf";
    else if (sc.fantasy >= 2 && sc.fantasy >= sc.modern) setting = "fantasy";
    else if (sc.modern >= 2 && sc.fantasy === 0 && sc.wuxia === 0 && sc.sf === 0 && (!aiSet || aiSet === "modern"))
      setting = "modern";
    else if (aiSet === "modern" && sc.fantasy === 0 && sc.wuxia === 0 && sc.sf === 0) setting = "modern";
    else if (aiSet && aiSet !== "modern" && aiSet !== "other" && sc.modern < 2) setting = aiSet;
    const genres = [];
    if (setting === "modern") {
      genres.push("현대");
      if (cnt(IDOL_RE, t) >= 2) genres.push("아이돌·연예계");
      if (cnt(SCHOOL_RE, t) >= 2) genres.push("학교·학원");
      if (cnt(OFFICE_RE, t) >= 2) genres.push("직장");
      if (cnt(SPORTS_RE, t) >= 2) genres.push("스포츠");
    } else if (setting === "fantasy") genres.push("판타지");
    else if (setting === "wuxia") genres.push("무협");
    else if (setting === "sf") genres.push("SF");
    return { setting, genres, scores: sc };
  }
  function genreTexts(a, profileTexts) {
    const out = [...(profileTexts || [])];
    for (const c of a.characters || []) {
      out.push(c.description || "", c.profile?.summary || "", c.profile?.position || "");
      for (const x of c.appearance || [])
        if (x.source === "profile" || !["family", "rank", "affiliation"].includes(x.kind)) out.push(x.text);
    }
    for (const e of a.events || []) out.push(e.title || "");
    out.push(a.story?.summary || "", a.story?.currentSituation || "");
    return out;
  }
  function refreshGenre(a, profileTexts, ai) {
    let g = detectGenre(genreTexts(a, profileTexts), ai);
    const prev = a.genre?.setting;
    if (g.setting === "unknown" && prev && prev !== "unknown" && !Object.values(g.scores).some((n) => n > 0))
      g = { ...g, setting: prev, genres: a.genre.genres || [] }; // 판단 재료가 전혀 없으면 이전 판단 유지
    a.genre = { setting: g.setting, genres: g.genres, at: a.genre?.at || null };
    return prev !== g.setting;
  }
  // 값 검증 컨텍스트: 다른 인물 이름(실명·별칭·미연결 이름 포함) + 장르
  function guardFor(a) {
    const names = new Set();
    for (const c of a?.characters || []) {
      names.add(nameKey(c.name));
      for (const x of c.aliases || []) names.add(nameKey(x));
      if (c.identity?.realName) names.add(nameKey(c.identity.realName));
    }
    for (const u of a?.unlinked || []) if (u?.name) names.add(nameKey(u.name));
    names.delete("");
    return { names, setting: a?.genre?.setting || "unknown" };
  }
  // 거부 사유(없으면 null). 가문·소속은 인물 이름/일반 단어 금지, 현대 배경의 대화 유래 가문·작위는 근거 부족으로 보류
  function guardReason(kind, value, g, x) {
    if (!g || !value || !["family", "affiliation", "job", "rank"].includes(kind)) return null;
    const pf = PF(),
      v = String(value).trim();
    if (pf?.isGenericValue?.(v)) return "일반 단어는 값이 아님";
    if (
      (kind === "family" || kind === "affiliation") &&
      g.names.has(nameKey(v.split(/\s/)[0].replace(/(가문|집안|백작가|공작가|후작가|대공가|자작가|남작가)$/, "")))
    )
      return "다른 인물의 이름은 가문·소속이 아님";
    if (
      g.setting === "modern" &&
      x &&
      x.source !== "profile" &&
      (kind === "family" || (kind === "rank" && NOBLE.has(v)))
    )
      return "현대 배경에서 근거 없는 가문·작위";
    return null;
  }
  // 관계 표현: 현대 배경에서는 시대극풍 표현을 쓰지 않음 (원문은 rawType에 보존)
  const MODERN_REL_MAP = [
    [/연모|흠모|연정|사모/, "호감"],
    [/충성/, "신뢰"],
    [/주종/, "상하 관계"],
  ];
  function adaptRelType(type, setting) {
    if (setting !== "modern") return type;
    for (const [re, to] of MODERN_REL_MAP) if (re.test(type)) return to;
    return type;
  }
  const ROMANCE_TYPE = /연모|흠모|연정|사랑|연애|연인|애정|짝사랑|호감|좋아/;
  const ROMANCE_CUE = /좋아|사랑|연애|고백|호감|설레|설렘|키스|입맞|짝사랑|연인|애정|마음이 있|연모|흠모|반해|이성으로/;
  const PROTECT_CUE = /걱정|보호|도와|돕|곁|챙기|지키|염려|신경|감싸|편에|질투/;
  // 걱정·보호·도움만으로 연애 감정을 단정하지 않음: 설명에 연애 단서가 전혀 없고 보호 단서만 있으면 낮춤
  function downgradeRomance(type, text) {
    const t = String(text || "");
    if (!t || !ROMANCE_TYPE.test(type) || ROMANCE_CUE.test(t) || !PROTECT_CUE.test(t)) return null;
    return /걱정|보호|도와|돕|지키|챙기|감싸|편에/.test(t) ? "보호 관계" : "관심";
  }
  function relFix(r, setting) {
    let type = r.type;
    const raw = r.rawType || r.type;
    const down = downgradeRomance(type, r.description);
    if (down) type = down;
    type = adaptRelType(type, setting);
    return type === r.type ? null : { type, rawType: raw };
  }
  function needsRelAdapt(a) {
    const st = a?.genre?.setting;
    return (a?.relationships || []).some((r) => relFix(r, st));
  }
  function adaptRelations(a) {
    let n = 0;
    const st = a?.genre?.setting;
    for (const r of a?.relationships || []) {
      const f = relFix(r, st);
      if (f) {
        r.rawType = f.rawType;
        r.type = f.type;
        n += 1;
      }
    }
    return n;
  }
  const relTypeFor = (r, a) => {
    const f = relFix(r, a?.genre?.setting);
    return f ? f.type : r.type;
  };

  // 목록 정규화: 값 항목은 값만, 분리된 설명은 외모 항목으로, 설명문은 held로 (근거·지속성 그대로). 그룹+역할은 group 항목으로
  function splitAppearanceList(list, g) {
    const out = [],
      held = [],
      moved = [];
    let changed = 0;
    const pf = PF();
    for (const x of list || []) {
      if (!x || !x.kind) {
        out.push(x);
        continue;
      }
      if (pf && x.kind === "group" && x.group && Array.isArray(x.roles) && x.roles.length) {
        // 역할 의미 검증: 성격·외형 설명은 역할이 아님 → 성격/외형으로 이동, 불명은 보류 (원본 보존)
        const pr = pf.partitionRoles(x.roles);
        if (pr.moved.length || pr.roles.length !== x.roles.length) {
          changed += 1;
          for (const m of pr.moved) {
            if (m.kind === "review")
              held.push({
                ...x,
                kind: "group",
                group: "",
                roles: [],
                text: m.text,
                movedFrom: x.group,
                reason: "역할 여부 불명(검토 필요)",
              });
            else moved.push({ kind: m.kind, text: m.text, from: x });
          }
          out.push({
            ...x,
            roles: pr.roles,
            text: pf.groupText({ group: x.group, roles: pr.roles }).trim(),
            rawRoles: x.rawRoles || x.roles,
          });
          continue;
        }
      }
      if (pf && GROUPISH.has(x.kind) && !(x.kind === "group" && x.group)) {
        const gs = pf.parseGroups(x.text);
        if (gs.length) {
          changed += x.kind === "group" ? 0 : 1;
          for (const g of gs) out.push(groupItem(x, g));
          continue;
        }
        if (x.kind === "group") {
          held.push({ ...x, reason: "그룹명 없는 역할" });
          changed += 1;
          continue;
        } // 역할만 단독 → 보류
      }
      if (pf && x.kind === "affiliation" && pf.GROUP_ROLES.includes(String(x.text || "").trim())) {
        held.push({ ...x, reason: "그룹명 없는 역할" });
        changed += 1;
        continue;
      } // 역할만 소속으로 저장 금지
      const r = splitFact(x.kind, x.text);
      if (!r) {
        const gr0 = guardReason(x.kind, x.text, g, x);
        if (gr0) {
          held.push({ ...x, reason: gr0 });
          changed += 1;
        } else out.push(x);
        continue;
      }
      changed += 1;
      if (r.held) {
        held.push({ ...x, reason: "항목 값이 아닌 설명문" });
        continue;
      }
      if (r.value) {
        const gr = guardReason(x.kind, r.value, g, x);
        if (gr) {
          held.push({ ...x, reason: gr });
          continue;
        }
        out.push({ ...x, text: r.value, ...(x.rawText ? {} : { rawText: x.text }) });
      }
      for (const ex of r.extras)
        out.push({ ...x, kind: ex.kind, text: ex.text, source: x.source, ...(x.rawText ? {} : { rawText: x.text }) });
    }
    return { list: out, changed, held, moved };
  }
  // 같은 사건인지 (표현만 다른 중복): 참가자 겹침 또는 근거 겹침 + 제목 의미 유사. 서로 다른 사건은 합치지 않음
  function sameEvent(e, ve, names) {
    const shareP = (e.participants || []).some((p) => (ve.participants || []).some((q) => nameKey(q) === nameKey(p)));
    const small = Math.min(e.evidence.length, ve.evidence.length) || 1;
    const overlap = e.evidence.filter((x) => ve.evidence.includes(x)).length / small;
    return (
      (shareP || overlap >= 0.5) &&
      (sameMeaning(e.title, ve.title, names) ||
        (overlap >= 0.7 && dice(e.title, ve.title) >= 0.4) ||
        (String(e.description || "").length >= 12 &&
          dice(e.description, ve.description) >= 0.75 &&
          sameNums(e.title, ve.title)))
    );
  }
  // 저장된 옛 사건 정리: 중복 통합(근거·참가자 합침, 후속 연결 갱신) + 중요도 낮음은 목록에서 숨김(hidden, 삭제 안 함)
  function tidyEvents(a, apply = true) {
    const names = nameKeysOf(a),
      kept = [],
      res = { merged: 0, hidden: 0 };
    const idMap = new Map();
    for (const e of a.events || []) {
      const t = kept.find((k) => !k.__dropped && sameEvent(k, e, names));
      if (!t) {
        kept.push(e);
        continue;
      }
      res.merged += 1;
      if (!apply) continue;
      idMap.set(e.id, t.id);
      t.evidence = unionCap(t.evidence, e.evidence, 14);
      t.participants = uniq([...(t.participants || []), ...(e.participants || [])]).slice(0, LIM.participants);
      if (String(e.description || "").length > String(t.description || "").length) t.description = e.description;
      t.importance = maxImp(t.importance, e.importance);
      if (e.status === "happened") t.status = "happened";
      t.mergedFrom = [...(t.mergedFrom || []), e.id, ...(e.mergedFrom || [])];
      t.order = Math.max(t.order ?? -1, e.order ?? -1);
      e.__dropped = true;
    }
    if (!apply) return res;
    a.events = a.events
      .filter((e) => !e.__dropped)
      .map((e) => {
        if (e.followsUp && idMap.has(e.followsUp)) e.followsUp = idMap.get(e.followsUp);
        if (e.followsUp === e.id) delete e.followsUp;
        return e;
      });
    for (const e of a.events)
      if (e.importance === "low" && !e.hidden) {
        e.hidden = true;
        res.hidden += 1;
      }
    return res;
  }
  const needsEventTidy = (a) => {
    const c = JSON.parse(JSON.stringify({ events: a?.events || [], characters: a?.characters || [] }));
    return (
      tidyEvents({ ...c, story: {} }, false).merged > 0 ||
      (a?.events || []).some((e) => e.importance === "low" && !e.hidden)
    );
  };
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

  const unionCap = (a, b, n) => uniq([...a, ...b]).slice(-n);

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

  // ---- 사건·변화 의미 중복 판단 (표현만 바뀐 같은 내용 통합, 서로 다른 사건은 유지) ----
  const bgOf = (t) => {
    const k = nameKey(t),
      m = new Map();
    for (let i = 0; i < k.length - 1; i++) {
      const g = k.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  function dice(a, b) {
    const A = bgOf(a),
      B = bgOf(b);
    let i = 0,
      na = 0,
      nb = 0;
    for (const [g, n] of A) {
      na += n;
      if (B.has(g)) i += Math.min(n, B.get(g));
    }
    for (const n of B.values()) nb += n;
    return na + nb ? (2 * i) / (na + nb) : 0;
  }
  const JOSA = /(에게서|에게|께서|에서|으로|한테|이|가|은|는|을|를|의|와|과|로|도|에)$/;
  const words = (t) =>
    String(t || "")
      .split(/[\s,.·"'“”]+/)
      .map((w) => w.replace(JOSA, ""))
      .filter((w) => w.length >= 2);
  function sameMeaning(x, y, names = []) {
    const nx = String(x).match(/\d+/g) || [],
      ny = String(y).match(/\d+/g) || [];
    if ((nx.length || ny.length) && nx.join(",") !== ny.join(",")) return false; // 숫자가 다르면 다른 내용 (사건 1 / 사건 2)
    const d = dice(x, y);
    if (d >= 0.6) return true;
    if (d < 0.5) return false;
    const kx = nameKey(x),
      ky = nameKey(y);
    const shared = names.filter((n) => n && kx.includes(n) && ky.includes(n));
    const wx = new Set(words(x).filter((w) => !names.includes(nameKey(w)))),
      wy = words(y).filter((w) => !names.includes(nameKey(w)));
    return shared.length >= 2 && wy.some((w) => wx.has(w)); // 같은 인물 2명 이상 + 같은 핵심어 + 표현 유사
  }
  const sameNums = (x, y) => (String(x).match(/\d+/g) || []).join(",") === (String(y).match(/\d+/g) || []).join(",");
  const nameKeysOf = (a) =>
    a.characters
      .flatMap((c) => [c.name, ...(c.aliases || []), c.realName?.text])
      .filter(Boolean)
      .map(nameKey);
  const IMP = { high: 3, medium: 2, low: 1 };
  const maxImp = (x, y) => ((IMP[x] || 2) >= (IMP[y] || 2) ? x : y) || "medium";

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
    detectGenre,
    refreshGenre,
    guardFor,
    guardReason,
    adaptRelType,
    adaptRelations,
    needsRelAdapt,
    relTypeFor,
    downgradeRomance,
    NOBLE,
    needsRoleReview,
    roleCitesProfile,
    ROLE_CRITERIA,
    tidyEvents,
    needsEventTidy,
    needsFactSplit,
    needsFamilyPurge,
    purgeFamily,
    splitFact,
    splitAppearanceList,
    splitFactsInPlace,
    displayChanges,
    pickMajorEvents,
    sameMeaning,
    ensureCharacter,
    rosterOrphans,
    reconcileRoster,
    resolveCharacter,
    mergeCharacters,
    applyIdentityLink,
    similar,
    dedupeItems,
    estimateRole,
    effectiveRole,
    displayProfile,
    InvalidResponse,
    validateResponse,
    emptyAnalysis,
    migrateAnalysis,
    refreshOrders,
    findCharacter,
    mergeAnalysis,
    ensureSpeakers,
    flagReview,
    clearReview,
    countReview,
  });
})(typeof self !== "undefined" ? self : globalThis);
