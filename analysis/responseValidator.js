// responseValidator.js — AI 응답 검증(validateResponse) + 값 귀속·장르·관계 표현 보정
// analysisResult.js에서 이동(코드 변경 없음). 앞 파일(analysisUtil) 필요
(function (root) {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { LIM, uniq, nameKey } = Core;
  if (typeof module !== "undefined" && module.exports) {
    require("./analysisUtil.js"); // Node: 앞 파일 먼저
  }
  const { ROLES, dice, isObj, maxImp, nameKeysOf, normQ, sameMeaning, sameNums, similar, str, unionCap } = S.res;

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
    tidyEvents,
    needsEventTidy,
    splitFact,
    splitAppearanceList,
    InvalidResponse,
    validateResponse,
  });

  Object.assign(S.res, {
    PF,
    adaptRelations,
    guardFor,
    guardReason,
    refreshGenre,
    relFix,
    sameEvent,
    splitAppearanceList,
  });
})(typeof self !== "undefined" ? self : globalThis);
