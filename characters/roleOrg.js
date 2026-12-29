// roleOrg.js — 소속·역할 판정·분리: 가문/직위/직업/소속 추출, roleKind·validRole, 서술형 파싱, 항목 분리(parseSections)
// profileFacts.js에서 이동(코드 변경 없음). 앞 파일(profileParse) 필요
(function (root) {
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  if (typeof module !== "undefined" && module.exports) {
    require("./profileParse.js"); // Node: 앞 파일 먼저
  }
  const {
    AGE_ONLY,
    AGE_RE,
    COLON_ONLY,
    DESC_CUE,
    GENDER,
    GROUP_ROLES,
    GROUP_ROLE_PAIR,
    H_RE,
    JOBS,
    JOB_RE,
    LABEL,
    ORG_SUFFIX,
    PARTICLE_END,
    RANKS,
    RANK_RE,
    SUF_FAM,
    SUF_FAM_PROSE,
    TERR_RE,
    W_RE,
    alt,
    isGenericValue,
    looksName,
    normNum,
    normText,
    parseGroups,
    similar,
    unq,
  } = S.facts;

  // 가문명 추출: "로젠베르크 가문", "바텐베르크 백작가"(그대로 허용) / 문장 속 "X 가문은 …" → X. 설명문은 null
  function pickFamily(text, { labeled = false } = {}) {
    const t = normText(text).trim().replace(/[.]+$/, "");
    if (!t) return null;
    const m = t.match(new RegExp(`^([가-힣A-Za-z]{2,12})\\s?${SUF_FAM}$`));
    if (m && looksName(m[1])) return t.replace(/\s+/g, m[2] === "가" ? "" : " ");
    if (labeled && /^[가-힣A-Za-z]{2,12}$/.test(t) && looksName(t) && !RANKS.includes(t) && !JOBS.includes(t)) return t; // "가문: 로젠베르크"
    if (m) return null; // 설명어 + 가문 접미 ("명문 백작가")
    const re = new RegExp(`(?<![가-힣A-Za-z])([가-힣A-Za-z]{2,12})\\s?${SUF_FAM_PROSE}(?![가-힣])`, "g"); // 문장 속 첫 고유명 + 접미
    let q;
    while ((q = re.exec(t))) {
      if (looksName(q[1]) && !RANKS.includes(q[1])) return q[1];
    }
    const re2 = new RegExp(
      `(?<![가-힣A-Za-z])([가-힣A-Za-z]{2,12})\\s?${SUF_FAM_PROSE}(?=[은는이가의을를로에과와도])`,
      "g"
    ); // "로젠베르크 가문은/백작가의"
    while ((q = re2.exec(t))) if (looksName(q[1]) && !RANKS.includes(q[1])) return q[1];
    return null;
  }
  function pickRank(text, { labeled = false } = {}) {
    const t = normText(text).trim().replace(/[.]+$/, "");
    if (!t) return null;
    const exact = t.match(
      new RegExp(`^(?:[가-힣A-Za-z]{2,12}\\s)?(${RANK_RE})(?:\\s?(?:부인|영애|영식|각하|전하|폐하))?$`)
    ); // "공작", "로젠베르크 공작"
    if (exact) return exact[1];
    if (labeled || /(?:현재|지금은|현)\s/.test(t)) {
      // 설명문 속 직위는 라벨이 있거나 "현재 백작이다"처럼 명시된 경우만
      const cur = t.match(new RegExp(`(?:현재|지금은|현)\\s*(${RANK_RE})(?:이다|이며|입니다|이고|으로|이야|\\b|$)`));
      if (cur) return cur[1];
      if (labeled) {
        const all = [
          ...t.matchAll(new RegExp(`(?<![가-힣])(${RANK_RE})(?![가-힣]*가\\b)(?=[이다며고으은는\\s,.]|$)`, "g")),
        ].map((x) => x[1]);
        const u = [...new Set(all)];
        if (u.length === 1) return u[0];
      }
    }
    return null;
  }
  function pickJob(text, { labeled = false } = {}) {
    const t = normText(text).trim().replace(/[.]+$/, "");
    if (!t) return null;
    if (new RegExp(`^(?:${JOB_RE})$`).test(t)) return t;
    if (labeled) {
      if (structRole(t)) return t;
      const m = t.match(new RegExp(`(${JOB_RE})(?:이다|입니다|이며|이고)?$`));
      if (m) return m[1];
    } // 항목명이 직업이면 값 전체를 구조 검증(성격·서술·관계 형태 제외)해 그대로 인정(목록으로 잘라내지 않음), 서술형일 때만 목록 끝말로 보정
    return null;
  }
  function pickAffiliation(text, { labeled = false } = {}) {
    const t = normText(text).trim().replace(/[.]+$/, "");
    if (!t) return null;
    if (FAMILY_LIKE.test(t)) return null; // 가문은 소속이 아님
    if (GROUP_ROLE_PAIR(t)) return null; // 그룹+역할은 group 항목으로
    if (["trait", "looks"].includes(roleKind(t, { org: true }))) return null; // 성격·외형 설명은 소속이 아님
    const shortName =
      /^[가-힣A-Za-z0-9]{2,14}(?:\s[A-Za-z0-9가-힣]{1,10})?$/.test(t) &&
      !PARTICLE_END.test(t) &&
      !DESC_CUE.test(t) &&
      !isGenericValue(t);
    if (shortName && (labeled || new RegExp(`${ORG_SUFFIX}$`).test(t))) return t;
    if (labeled) {
      const m = t.match(new RegExp(`([가-힣A-Za-z0-9]{0,10}${ORG_SUFFIX})(?:에\\s*소속|이다|입니다)?$`));
      if (m) return m[1];
    }
    return null;
  }

  // 항목별 값 검증·정규화: { value, extras:[{kind,text}], rejected } — value가 null이면 이 항목에는 넣을 수 없는 값
  function cleanFact(kind, raw, opts = {}) {
    const text = normText(raw).trim();
    const rej = () => ({ value: null, extras: [], rejected: true });
    if (kind === "age" || kind === "height" || kind === "weight") {
      const re = kind === "age" ? AGE_RE : kind === "height" ? H_RE : W_RE;
      const m = text.match(re);
      if (!m)
        return kind === "age" && AGE_ONLY.test(text)
          ? { value: /^\d{1,3}$/.test(text) ? `${text}세` : normNum(text, "age"), extras: [], rejected: false }
          : /\d/.test(text) && opts.strict
            ? rej()
            : null;
      const value = normNum(m[0], kind),
        rest = (text.slice(0, m.index) + " " + text.slice(m.index + m[0].length))
          .replace(/^[\s,.·()\-–]+|[\s,.·()]+$/g, "")
          .replace(/^(의|에|인|이며|이고|으로|로)\s+/, "")
          .trim();
      return { value, extras: rest ? [{ kind: kind === "age" ? "other" : "body", text: rest }] : [], rejected: false };
    }
    if (kind === "gender") {
      const first = text.replace(/[.]+$/, "");
      if (GENDER[first]) return { value: GENDER[first], extras: [], rejected: false };
      const m = first.match(/^(여성|여자|남성|남자|논바이너리)(?=$|[\s,.·)의인이며])/);
      if (m) {
        const rest = first
          .slice(m[0].length)
          .replace(/^[\s,.·()의인이며]+/, "")
          .trim();
        return { value: GENDER[m[1]], extras: rest ? [{ kind: "other", text: rest }] : [], rejected: false };
      }
      return /^(male|female|man|woman|non-?binary)$/i.test(first)
        ? { value: first, extras: [], rejected: false }
        : rej();
    }
    if (kind === "family") {
      const v = pickFamily(text, { labeled: true });
      return v ? { value: v, extras: [], rejected: false } : rej();
    }
    if (kind === "rank") {
      const v = pickRank(text, { labeled: true });
      return v ? { value: v, extras: [], rejected: false } : rej();
    }
    if (kind === "job") {
      const v = pickJob(text, { labeled: true });
      return v ? { value: v, extras: [], rejected: false } : rej();
    }
    if (kind === "affiliation") {
      const v = pickAffiliation(text, { labeled: true });
      return v ? { value: v, extras: [], rejected: false } : rej();
    }
    return null; // 그 밖의 항목은 검증하지 않음 (kin, species, 외모 등)
  }

  // ---- 제작자 기본 프로필 파싱 ----

  // ---- 소속·역할 공통 처리 (특정 어휘 목록이 아닌 문맥·형태 기준. 목록은 분류 보조용) ----
  const PEER = RANKS.slice(0, RANKS.indexOf("기사단장")); // 왕족·귀족 신분 (소속 내 역할이 아닌 신분)
  const PEER_RE = new RegExp(`(?:${alt(PEER)})`);
  const FAMILY_LIKE = /(?:가문|집안|[공후백자남대]작가|왕가|황가)$/;
  const PAST_RE = /(?:과거|예전|한때|이전에|전직|前|였다|이었다|였으며|맡았|활동했|근무했|소속이었|떠났)/;
  const NOMINAL_END = /(?:일|것|거|점|부분|역할|사람)$/;
  // '자'로 끝나는 직업(기자·편집자 등): 직업 목록이거나 3자 이상 행위자형. 상태·관계·참여자형 명사는 제외
  const headTok = (t) => String(t).trim().split(/\s+/)[0] || "";
  // 소속명 후보 검증: 글자 수로 자르지 않고 형태만 확인 (설명문·대명사·가문·직위 단독 제외)
  function validOrg(v, { strict = false } = {}) {
    const t = unq(
      String(v || "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.,]+$/, "")
    );
    if (["trait", "looks", "state"].includes(roleKind(t, { org: true }))) return false; // 성격·외형 설명은 소속명이 아님
    if (t.length < 2 || t.length > 40 || t.split(" ").length > 6 || /^\d+$/.test(t)) return false;
    if (
      DESC_CUE.test(t) ||
      isGenericValue(t) ||
      FAMILY_LIKE.test(t) ||
      RANKS.includes(t) ||
      GROUP_ROLES.includes(t) ||
      JOBS.includes(t)
    )
      return false;
    if (/[,;:!?()]/.test(t)) return false;
    if (strict) {
      const h = headTok(t).replace(/(?:은|는|이|가)$/, "");
      if (isGenericValue(h) || /(?:은|는)$/.test(headTok(t)) || /(?:을|를|에서|에게|으로|와|과)$/.test(t)) return false;
    }
    return true;
  }
  // 역할 의미 분류 (어휘 목록이 아닌 문장 구조 기준): "role"(조직 내 역할·직책·포지션) | "unsure"(짧은 명사구, 역할로 단정은 못 함) | "trait"(성격·특징 설명) | "looks"(외형 설명) | "empty"
  // 구조 신호: ①성격·외형 범주어로 끝남 ②서술 어미(다/요) ③주어·목적 조사가 낀 절 ④관형·연결 어미(~한/~하고/~적인/~있는) 수식어 ⑤길이·단어 수. 알려진 역할 목록(GROUP_ROLES·직업·비귀족 직위)은 근거로만 사용
  const STATUS_RE = /(?:^학생|학생|[대고중초]생|대학원생|취준생|재학생|졸업생|신입생|수험생)$/; // 신분만 나타내는 값 (학생회장처럼 직책이 이어지면 해당 없음)
  const CONJ_END = /(?:지만|는데|인데|으며|면서|하며|하고|해서|이라|라서|처럼|이지만|이나)$/; // 문장 일부 (연결 어미)
  const TITLE_TAIL = /[가-힣A-Za-z0-9](?:장|리더|대표|총재|이사|위원|감독|대장|수장|주임|실장|사령관|매니저)$/; // 직책 형태 (조직 내 직책으로 확정 가능한 구조)
  const TRAIT_HEAD =
    /(?:성격|성향|기질|태도|면모|매력|말투|버릇|습관|분위기|느낌|인상|특징|특성|타입|유형|스타일|캐릭터|사람)$/;
  const LOOK_HEAD = /(?:외모|외형|모습|생김새|체형|체격|복장|차림)$/;
  const PRED_END = /(?:다|요|죠)$/;
  const MOD_TOK =
    /(?:하고|하며|하면서|해서|스럽고|롭고|적인|스러운|로운|같은|듯한|있는|없는|많은|적은|이고|인데|한|운|은|는)$/;
  const CLAUSE_TOK = /[가-힣A-Za-z0-9](?:이|가|은|는|을|를)$/;
  function roleKind(v, { org = false } = {}) {
    const t = unq(
      String(v || "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.,]+$/, "")
    );
    if (!t) return "empty";
    const tk = t.split(" "),
      last = tk[tk.length - 1];
    if (tk.length === 1 && STATUS_RE.test(t)) return "role"; // 대학생·고등학생·학생 등 신분형 직업은 허용 (남성·25세 같은 인적 사항은 역할 아님)
    if (CONJ_END.test(last)) return "trait"; // "평소엔 …이지만" 같은 문장 일부
    if (
      tk.length > 1 &&
      (/^중$/.test(last) || tk.slice(0, -1).some((x) => /[가-힣A-Za-z0-9]{2,}(?:와|과|에게|한테|랑)$/.test(x)))
    )
      return "state"; // 관계·진행 상태 서술 ("A와 연애 중")
    if (GROUP_ROLES.includes(t) || JOBS.includes(t) || (RANKS.includes(t) && !PEER.includes(t))) return "role";
    if (TITLE_TAIL.test(last) && !tk.slice(0, -1).some((x) => MOD_TOK.test(x) || CLAUSE_TOK.test(x))) return "role"; // 학생회장·부회장·부단장 등 직책 구조
    if (LOOK_HEAD.test(last)) return "looks";
    if (TRAIT_HEAD.test(last) && !(org && tk.length === 1)) return "trait";
    if (!org && PRED_END.test(last) && !GROUP_ROLES.includes(last)) return "trait"; // "사납고 짜증이 많다" 같은 서술문
    if (tk.length > 1 && tk.slice(0, -1).some((x) => CLAUSE_TOK.test(x) && x.length >= 2)) return "trait"; // 주어·목적 조사가 낀 절
    if (!org) {
      if (tk.slice(0, -1).some((x) => MOD_TOK.test(x))) return "trait"; // "전형적인 …", "까칠하고 …"
      if (tk.length === 1 && /(?:하고|하며|스럽고|롭고|적인|스러운|로운|듯한|있는|없는|많은|적은|이고)$/.test(t))
        return "trait"; // 수식어만 있는 값
    }
    const known = (x) => GROUP_ROLES.includes(x) || JOBS.includes(x) || (RANKS.includes(x) && !PEER.includes(x));
    const sfx = (x) =>
      x.length >= 3 &&
      [...GROUP_ROLES, ...JOBS, ...RANKS].some(
        (r) => r.length >= 2 && x.length > r.length && x.endsWith(r) && known(r)
      ); // 합성어: 농구+선수, 피아노+강사
    if (!org && sfx(last) && last.length <= 8) return "role"; // 알려진 직업·역할로 끝나는 합성어 ("프로 농구선수" 포함)
    if (tk.length === 1 && t.length <= 8) return GROUP_ROLES.some((r) => t.endsWith(r)) ? "role" : "unsure";
    return tk.length <= 3 && !org ? "unsure" : "role";
  }
  // 역할 후보 검증: 미등록 단어도 명시된 자리에서는 허용하되 성격·외형 설명은 제외
  function validRole(v) {
    const t = unq(
      String(v || "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.,]+$/, "")
    );
    if (t.length < 1 || t.length > 16 || t.split(" ").length > 3 || /^\d+$/.test(t)) return false;
    if (
      DESC_CUE.test(t) ||
      isGenericValue(t) ||
      FAMILY_LIKE.test(t) ||
      NOMINAL_END.test(t) ||
      (PEER_RE.test(t) && PEER.includes(t)) ||
      /[,;:!?()]/.test(t)
    )
      return false;
    if (/(?:은|는|을|를|에서|에게|으로)$/.test(t)) return false;
    return ["role", "unsure"].includes(roleKind(t));
  }
  // 부제목용 확정 검증: roleKind가 "role"로 확정된 것만 (unsure·status·trait는 표시 후보 아님)
  const confirmedRole = (v) => validRole(v) && roleKind(v) === "role";
  // 구조 기반 역할 확정(어휘 목록 비의존): AI·항목명이 직업/직위/역할로 분류한 짧은 명사구는 목록에 없어도 인정. 성격·상태·서술·관계 형태만 구조로 차단
  const NOUN_TRAIT_END = /(?:함|움|음|됨|심|감|력|욕|성격|성향|스러움)$/; // 성격 명사형 (과묵함·인내심·책임감·집중력)
  // 안전장치(구조만 확인, 단어 목록 없음): 의미 판단은 AI가 하고, 코드는 잘못된 형태·중복·충돌만 막음
  // 허용: 짧은 명사구(≤16자·≤4어절). 차단: 문장·문장부호·숫자 정보(나이·키·몸무게 형태)·서술/수식 어미·명사형 성격 어미·같은 인물의 성격·외형 문구와 동일
  const NOUN_TRAIT_FORM = /(?:함|움|음|됨|심|감|력|욕|성격|성향|스러움)$/; // 명사형 어미(문법 형태): 과묵함·인내심 등 상태·성향 명사화
  function safeLabel(v, { exclude = [] } = {}) {
    const raw = String(v || "").trim();
    if (/[.。!?]\s*$/.test(raw)) return ""; // 마침표로 끝나면 문장 조각
    const t = unq(raw.replace(/\s+/g, " ").replace(/[.,]+$/, ""));
    if (!t || t.length > 16 || /[.。!?,;:()\/|｜]/.test(t) || /\d/.test(t)) return "";
    const tk = t.split(" ");
    if (tk.length > 4) return "";
    if (
      tk.some(
        (x, i) =>
          NOUN_TRAIT_FORM.test(x) ||
          CONJ_END.test(x) ||
          MOD_TOK.test(x) ||
          PRED_END.test(x) ||
          (i < tk.length - 1 && CLAUSE_TOK.test(x))
      )
    )
      return "";
    if (isGenericValue(t) || FAMILY_LIKE.test(t)) return "";
    if ((exclude || []).some((e) => e && (e === t || similar(e, t)))) return "";
    return t;
  }
  function structRole(v, opts) {
    const t = safeLabel(v, opts);
    if (!t) return false;
    const k = roleKind(t);
    return k !== "trait" && k !== "looks" && k !== "state";
  }
  const confirmedOrg = (v) => {
    const t = unq(
      String(v || "")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (!t || !validOrg(t, { strict: true })) return false;
    if (["trait", "looks", "status", "state"].includes(roleKind(t, { org: true }))) return false;
    const tk = t.split(" ");
    return tk.length <= 5 && !tk.slice(0, -1).some((x) => CLAUSE_TOK.test(x) || MOD_TOK.test(x));
  };
  // 역할 목록 분리: 역할로 인정되는 것(roles)과 아닌 것(moved: {text, kind:"trait"|"looks"|"review"})
  function partitionRoles(list) {
    const roles = [],
      moved = [];
    const flat = [];
    for (const r0 of list || []) for (const x of String(r0 || "").split(/\s*[+＋&]\s*/)) flat.push(x); // "메인댄서 + 리더" → 개별 역할
    for (const r0 of flat) {
      const r = String(r0 || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!r) continue;
      if (validRole(r)) {
        if (!roles.includes(r)) roles.push(r);
        continue;
      }
      const k = roleKind(r);
      moved.push({ text: r, kind: k === "trait" || k === "looks" ? k : "review" });
    }
    return { roles, moved };
  }
  const stripCop = (x) =>
    String(x || "")
      .replace(/\s*(?:이다|입니다|이며|이고|이야|으로서|로서)$/, "")
      .trim();
  const splitRoleText = (x) => [
    ...new Set(
      String(x || "")
        .split(/\s*(?:겸|및|이자|이며|이고|이면서|,|·|\/|&)\s*/)
        .map((y) =>
          stripCop(
            y
              .trim()
              .replace(/^(?:현재|지금은|현)\s*/, "")
              .replace(/(?:을|를)\s*맡.*$/, "")
          ).trim()
        )
        .filter(validRole)
    ),
  ];
  // 문장형·복합형·서술형: 소속과 역할의 관계를 문장 구조로 파악. 반환 { orgs:[{group,roles,period}], roleOnly:[{text,period}] }
  function parseOrgSentences(src, labelRe) {
    const orgs = [],
      roleOnly = [];
    const addOrg = (group, roles, period) => {
      group = unq(
        String(group || "")
          .replace(/\s+/g, " ")
          .trim()
      );
      if (!validOrg(group, { strict: true })) return false;
      const o = orgs.find((x) => x.group === group && x.period === period);
      if (o) o.roles = [...new Set([...o.roles, ...roles])];
      else orgs.push({ group, roles: [...roles], period });
      return true;
    };
    for (const raw of String(src || "")
      .split(/(?<![\d])\.(?!\d)|\n|;/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 4 && x.length <= 140)) {
      if (labelRe && new RegExp(`(?:${labelRe})\\s*:`).test(raw)) continue; // 항목형은 항목 파서가 처리
      const period = PAST_RE.test(raw) ? "past" : "current";
      const sent = raw.replace(/^(?:현재|지금은|과거에는?|예전에는?|한때|전직?)\s*/, "");
      let m,
        org = null,
        roles = [];
      if ((m = sent.match(/^(.{2,40}?)\s*소속(?:이며|이고|으로서|으로|인|의|이다|입니다)?\s*[,、]?\s*(.*)$/))) {
        org = m[1];
        roles = splitRoleText(m[2]);
      } // "OO 소속, OO 겸 OO"
      else if (
        (m = sent.match(
          /^(.{2,40}?)의\s+([가-힣A-Za-z0-9]{1,14})(?:이며|이자|이고|이다|입니다|으로서|로서|인)(.*)$/
        )) &&
        (/(?:맡|담당|소속|활동|재직|근무|이끌|속해|가입|입단|합류)/.test(sent) ||
          GROUP_ROLES.includes(m[2]) ||
          JOBS.includes(m[2]) ||
          (RANKS.includes(m[2]) && !PEER.includes(m[2]))) &&
        validRole(m[2])
      ) {
        // "OO의 멤버이며 현재 OO를 맡고 있다"
        org = m[1];
        roles = [m[2]];
      } else if ((m = sent.match(/^(.{2,40}?)(?:에서|에)\s*(?:[^.]{0,24}?)(?:활동|근무|재직)/))) {
        org = m[1];
        roles = [];
      } // "OO에서 활동하며 …": 소속만 확정, 이름 없는 역할은 추측하지 않음
      if (
        !org &&
        (m = sent.match(/^(.{2,40}?)의\s+([가-힣A-Za-z0-9]{1,14})$/)) &&
        (GROUP_ROLES.includes(m[2]) || JOBS.includes(m[2]) || (RANKS.includes(m[2]) && !PEER.includes(m[2]))) &&
        validRole(m[2])
      ) {
        org = m[1];
        roles = [m[2]];
      } // "OO의 서브보컬"
      if (!org) {
        // "프로 농구단 치어리더이자 …" : 알려진 직업·역할 + 서술 연결어("~이자/이며/이고/로서") — 앞 단어들이 소속명 구조면 소속+역할, 아니면 역할만
        const tks = sent.split(/\s+/);
        let done = false;
        for (let i = 0; i < tks.length && !done; i++) {
          const mm = tks[i].match(/^([가-힣A-Za-z0-9]{2,12}?)(?:이자|이며|이고|으로서|로서)$/);
          if (!mm) continue;
          const r = mm[1];
          if (roleKind(r) !== "role" || !validRole(r)) continue; // 목록 또는 직책 구조로 확정된 것만
          for (let k = Math.min(3, i); k >= 1 && !done; k--) {
            const pre = tks.slice(i - k, i).join(" ");
            if ((pre.length >= 3 || pre.includes(" ")) && addOrg(pre, [r], period)) done = true;
          } // 짧은 단독 수식어("프로" 등)는 소속 아님
          if (!done) {
            if (!roleOnly.some((x) => x.text === r)) roleOnly.push({ text: r, period });
            done = true;
          }
        }
        if (done) continue;
      }
      if (org) {
        const rc = (sent.match(/([가-힣A-Za-z0-9]+)(?:을|를)\s*맡(?:고 있|았|는|아)/) || [])[1];
        if (rc) roles = [...roles, ...splitRoleText(rc)];
      }
      if (org) {
        org = org.replace(/\s*의$/, "").replace(/^(?:현재|지금은|과거에는?|예전에는?|한때|전)\s*/, "");
        if (addOrg(org, roles.filter(validRole), period)) continue;
      }
      const rm = sent.match(/([가-힣A-Za-z0-9]+)(?:을|를)\s*맡(?:고 있|았|는|아)/); // 소속 없이 확인된 역할
      if (rm) {
        const r = stripCop(rm[1].replace(/^(?:현재|지금은|현)\s*/, ""));
        if (validRole(r) && !roleOnly.some((x) => x.text === r)) roleOnly.push({ text: r, period });
      }
    }
    return { orgs, roleOnly };
  }
  // 구분자(줄바꿈·|·/·,·;·마침표)로 조각낸 뒤 조각마다 "항목명 + 값" 또는 값 자체의 특징으로 분류. 반환: { facts:{kind:값}, groups:[{group,roles}], review:[{text,kind?,reason}] }
  function parseFactsDetailed(text) {
    const facts = {},
      review = [],
      groups = [],
      affs = [],
      roleList = [],
      carry = { kind: null, past: false };
    if (!text || typeof text !== "string") return { facts, groups, review, orgs: [], roleOnly: [] };
    const src = normText(text);
    const labelRe = Object.keys(LABEL)
      .sort((a, b) => b.length - a.length)
      .join("|");
    const put = (kind, val) => {
      if (val && !(kind in facts)) facts[kind] = val;
    };
    // 1) 항목명이 있는 조각: "나이: 25살" / "나이 25세" — 값은 다음 항목명이나 구분자 전까지
    const segs = [];
    const srcP = src
      .replace(new RegExp(`(?:과거|이전|예전|전)\\s+(?=(?:${labelRe})\\s*:)`, "g"), "\u0002")
      .replace(new RegExp(`현재\\s+(?=(?:${labelRe})\\s*:)`, "g"), ""); // 과거/현재 표시
    for (const line of srcP.split("\n")) {
      // 항목명 앞에서 한 번 더 자르기 (같은 줄에 "성별: 여자. 나이: 25살." 처럼 이어진 경우)
      const cut = line
        .replace(new RegExp(`(?<=[.,;|/·]\\s?|\\s)((?:${labelRe})\\s*:)`, "g"), "\u0001$1")
        .split("\u0001");
      for (const c of cut) segs.push(...splitSeg(c));
    }
    function splitSeg(chunk) {
      return chunk
        .split(/\s*[|;·]\s*|\s+\/\s+|(?<=\d)\s*\/\s*|\/(?=\s)|,\s+|,(?=[가-힣]{1,3}\s*:)|(?<![\d])\.(?!\d)\s*/)
        .map((x) => x.trim())
        .filter(Boolean);
    }
    // 공백으로만 이어 쓴 값 묶음("여성 24세", "176cm 52kg") → 값 조각으로 분리 (조각이 모두 순수한 값일 때만)
    const isVal = (x) =>
      (GENDER[x] && x.length >= 2) ||
      (AGE_RE.test(x) && /^(?:약\s*)?\d/.test(x) && !H_RE.test(x) && !W_RE.test(x)) ||
      (H_RE.test(x) && !W_RE.test(x)) ||
      (W_RE.test(x) && !H_RE.test(x));
    const expanded = [];
    for (const g of segs) {
      const tk = g.replace(/[.]+$/, "").split(/\s+/);
      if (tk.length >= 2 && tk.length <= 4 && tk.every(isVal) && !new RegExp(`^(${labelRe})`).test(g))
        expanded.push(...tk);
      else expanded.push(g);
    }
    for (const raw of expanded) {
      let past = false,
        rawL = raw;
      if (rawL.startsWith("\u0002")) {
        past = true;
        rawL = rawL.slice(1);
      }
      const pm = rawL.match(new RegExp(`^(?:과거|이전|예전|전)\\s*(?=(?:${labelRe})\\s*:)`));
      if (pm) {
        past = true;
        rawL = rawL.slice(pm[0].length);
      } // "과거 소속: …"
      let lab = rawL.match(new RegExp(`^(${labelRe})\\s*(:\\s*|\\s+)(.+)$`));
      if (lab && COLON_ONLY.has(lab[1]) && !lab[2].includes(":")) lab = null;
      if (lab) {
        const kind = LABEL[lab[1]],
          val = lab[3].trim().replace(/[.]+$/, "");
        carry.kind = null;
        if (!val) continue;
        if (kind === "role") {
          for (const r of splitRoleText(val)) roleList.push({ text: r, past });
          if (!splitRoleText(val).length) review.push({ text: val, kind: "role", reason: "해석 불가" });
          carry.kind = "role";
          carry.past = past;
          continue;
        } // 포지션·역할·직무·담당
        if (["age", "gender", "height", "weight", "family", "rank", "job", "affiliation"].includes(kind)) {
          if (kind === "affiliation" || kind === "job") {
            const gg = parseGroups(val);
            if (gg.length) {
              for (const g of gg) groups.push(g);
              continue;
            }
          } // "소속: 블랙핑크 메인래퍼" → 그룹+역할
          if (kind === "affiliation") {
            const v = unq(stripCop(val.replace(/\s*(?:에\s*)?소속$/, "")));
            if (validOrg(v)) {
              affs.push({ text: v, past });
              if (!past) put("affiliation", v);
              carry.kind = "affiliation";
              carry.past = past;
              continue;
            }
          } // 소속명은 글자 수로 자르지 않음
          if (kind === "rank" && !cleanFact("rank", val)?.value && validRole(val)) {
            put("rank", val);
            if (!PEER.includes(val)) roleList.push({ text: val, past, fromRank: true });
            carry.kind = "role";
            continue;
          } // 직책·직함: 미등록 단어도 보존
          const r = cleanFact(kind, val);
          if (r && r.value) {
            put(kind, r.value);
            if (kind === "rank" && !PEER.includes(r.value)) roleList.push({ text: r.value, past, fromRank: true });
          } else review.push({ text: val, kind, reason: r ? "항목 값이 아님(설명문)" : "해석 불가" });
        } else put(kind, kind === "age" && /^\d+$/.test(val) ? `${val}세` : val.slice(0, 30));
        continue;
      }
      // 2) 항목명 없는 조각: 값의 모양으로 분류 (짧은 조각만 — 긴 문장 속 숫자는 나이·키로 보지 않음)
      const seg = raw.replace(/[.]+$/, "").trim();
      if (!seg) continue;
      if (seg.length <= 22) {
        if (
          AGE_RE.test(seg) &&
          /^(?:약\s*)?\d/.test(seg) &&
          cleanFact("age", seg)?.value &&
          !H_RE.test(seg) &&
          !W_RE.test(seg)
        ) {
          put("age", cleanFact("age", seg).value);
          continue;
        }
        if (H_RE.test(seg) && !W_RE.test(seg)) {
          put("height", cleanFact("height", seg).value);
          continue;
        }
        if (W_RE.test(seg) && !H_RE.test(seg)) {
          put("weight", cleanFact("weight", seg).value);
          continue;
        }
        if (GENDER[seg] && seg.length >= 2) {
          put("gender", GENDER[seg]);
          continue;
        }
        const grp = parseGroups(seg);
        if (grp.length) {
          for (const g of grp) groups.push(g);
          continue;
        }
        const fam = seg.match(new RegExp(`^([가-힣A-Za-z]{2,12})\\s?${SUF_FAM}$`));
        if (fam && looksName(fam[1])) {
          put("family", pickFamily(seg));
          continue;
        }
        const trip = seg.match(new RegExp(`^([가-힣A-Za-z]{2,12})\\s([가-힣]{1,6})\\s(${RANK_RE})$`)); // "블랙우드 북부 대공" = 가문 + 영지 + 직위
        if (trip && looksName(trip[1]) && TERR_RE.test(trip[2])) {
          put("family", trip[1]);
          put("affiliation", trip[2]);
          put("rank", trip[3]);
          continue;
        }
        const both = seg.match(new RegExp(`^([가-힣A-Za-z]{2,12})\\s(${RANK_RE})$`)); // "로젠베르크 공작" = 가문 + 직위
        if (both && looksName(both[1]) && !TERR_RE.test(both[1])) {
          put("family", both[1]);
          put("rank", both[2]);
          continue;
        }
        if (
          TERR_RE.test(seg.split(" ")[0]) &&
          seg.split(" ").length === 2 &&
          new RegExp(`^(?:${RANK_RE})$`).test(seg.split(" ")[1])
        ) {
          put("affiliation", seg.split(" ")[0]);
          put("rank", seg.split(" ")[1]);
          continue;
        } // "북부 대공"
        if (new RegExp(`^(?:${RANK_RE})$`).test(seg)) {
          put("rank", seg);
          continue;
        }
        if (new RegExp(`^(?:${JOB_RE})$`).test(seg)) {
          put("job", seg);
          continue;
        }
        if (carry.kind === "affiliation" && validOrg(seg, { strict: true })) {
          affs.push({ text: unq(seg), past: carry.past });
          continue;
        } // "소속: A / B" 복수 소속
        if (carry.kind === "role" && validRole(seg)) {
          roleList.push({ text: seg, past: carry.past });
          continue;
        }
      }
    }
    // 3) 문장형 설정 속 가문·직위: "로젠베르크 가문은 … 명문 백작가로 …", "로젠베르크 백작가의 후계자이며 현재 백작이다"
    for (const sentence of src
      .split(/(?<![\d])\.(?!\d)|\n/)
      .map((x) => x.trim())
      .filter((x) => x.length > 12)) {
      if (!("family" in facts)) {
        const f = pickFamily(sentence);
        if (f) put("family", f);
        else if (new RegExp(SUF_FAM).test(sentence) && /(명문|가문|백작가|공작가|후작가)/.test(sentence))
          review.push({ text: sentence.slice(0, 60), kind: "family", reason: "가문명 없이 설명만 있음" });
      }
      if (!("rank" in facts)) {
        const r = pickRank(sentence);
        if (r && /(?:현재|지금은|현)\s/.test(sentence)) put("rank", r);
      }
    }
    // 4) 소속·역할 통합: 항목형 + 문장형(복합·서술) → orgs[{group,roles,period}] / roleOnly[{text,period}] (기존 facts·groups는 그대로 유지)
    const sent = parseOrgSentences(src, labelRe);
    const orgs = [],
      roleOnly = [];
    const addOrg = (group, roles, period) => {
      const o = orgs.find((x) => x.group === group && x.period === period);
      if (o) o.roles = [...new Set([...o.roles, ...roles])];
      else orgs.push({ group, roles: [...roles], period });
    };
    for (const g of groups) addOrg(g.group, g.roles, "current");
    for (const a of affs)
      if (!orgs.some((o) => o.group === a.text && o.period === (a.past ? "past" : "current")))
        addOrg(a.text, [], a.past ? "past" : "current");
    for (const o of sent.orgs) addOrg(o.group, o.roles, o.period);
    const cur = orgs.filter((o) => o.period === "current");
    for (const r of roleList) {
      if (orgs.some((o) => o.roles.includes(r.text))) continue;
      if (!r.past && cur.length === 1)
        cur[0].roles = [...new Set([...cur[0].roles, r.text])]; // 소속이 하나뿐일 때만 역할을 연결 (여러 개면 추측하지 않고 역할만 보존)
      else if (!roleOnly.some((x) => x.text === r.text))
        roleOnly.push({ text: r.text, period: r.past ? "past" : "current" });
    }
    for (const r of sent.roleOnly)
      if (!orgs.some((o) => o.roles.includes(r.text)) && !roleOnly.some((x) => x.text === r.text)) {
        if (r.period === "current" && cur.length === 1 && !sent.orgs.length)
          cur[0].roles = [...new Set([...cur[0].roles, r.text])];
        else roleOnly.push(r);
      }
    if (!("affiliation" in facts)) {
      const f = [
        ...affs.filter((a) => !a.past).map((a) => a.text),
        ...sent.orgs.filter((o) => o.period === "current").map((o) => o.group),
      ][0];
      if (f) facts.affiliation = f;
    }
    return { facts, groups, review, orgs, roleOnly };
  }
  function parseFacts(text) {
    const d = parseFactsDetailed(text),
      out = { ...d.facts };
    if (d.groups.length) Object.defineProperty(out, "groups", { value: d.groups, enumerable: false });
    Object.defineProperty(out, "orgs", { value: d.orgs, enumerable: false });
    Object.defineProperty(out, "roleOnly", { value: d.roleOnly, enumerable: false });
    if (d.review.length) Object.defineProperty(out, "review", { value: d.review, enumerable: false });
    return out;
  }
  // 목록 줄에 보일 짧은 설명용: 원문 첫 줄/문장을 잘라서
  const clip = (text, n = 30) => {
    const t =
      String(text || "")
        .split(/\n/)
        .map((x) => x.trim())
        .find(Boolean) || "";
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
  // ================= 제작자 프로필 항목 분리 (규칙 기반, 원문은 수정하지 않음) =================
  // 반환: { tagline, aliases[], looks[{text,kind}], likes[], dislikes[], personality[], relations[{target,text}], topics[{title,target,text}], description[], unsorted[{text,from}] }
  // 나이·키·성별·직위·소속 등은 parseFacts가 담당(중복 분리 안 함). 분류 근거가 불명확한 조각은 unsorted로만 두고 어느 항목에도 넣지 않음
  const HAIR_W =
    "금발|은발|백발|흑발|갈발|적발|은백발|단발머리|단발|장발|양갈래|포니테일|트윈테일|생머리|곱슬머리|곱슬";
  const HAIR_M =
    "[가-힣]{1,4}색|[가-힣]{1,3}빛|긴|짧은|굵은|풍성한|찰랑이는|곱슬|웨이브|검은|까만|흰|하얀|붉은|빨간|푸른|파란|분홍|핑크|보라|회|밤|황금|금|은|백|흑|갈";
  const HAIR_RE = new RegExp(`^(?:(?:${HAIR_M})\\s*){1,3}머리(?:카락)?$|^(?:${HAIR_W})(?:\\s+(?:${HAIR_W}))*$`);
  const EYES_RE = /^[가-힣]{1,6}\s*(?:눈|눈동자)$|^오드아이$/;
  const SKIN_RE = /^[가-힣]{1,6}\s*(?:피부|살결)$/;
  const BODY_RE = /^(?:[가-힣]{1,5}\s*)?(?:체격|체형|몸매)$|^(?:근육질|슬렌더|글래머)$/;
  const SEC_LABEL = {
    likes: "좋아함|좋아하는 것|좋아하는것|취향|호",
    dislikes: "싫어함|싫어하는 것|싫어하는것|불호",
    personality: "성격|성향",
    looks: "외형|외모|외관|생김새|겉모습",
    alias: "별명|별칭|애칭|이명|또 다른 이름|닉네임|호칭",
    relation: "관계|인간관계",
    tagline: "한줄소개|한 줄 소개|소개|캐치프레이즈",
  };
  const SEC_RE = Object.fromEntries(Object.entries(SEC_LABEL).map(([k, v]) => [k, new RegExp(`^(?:${v})$`)]));
  const segType = (s) => {
    s = String(s || "").trim();
    if (!s || s.length > 24) return null;
    if (s.length <= 12) {
      if (AGE_RE.test(s) && /^(?:약\s*)?\d/.test(s) && !H_RE.test(s) && !W_RE.test(s)) return "age";
      if (H_RE.test(s) && !W_RE.test(s)) return "height";
      if (W_RE.test(s) && !H_RE.test(s)) return "weight";
      if (GENDER[s] && s.length >= 2) return "gender";
    }
    if (EYES_RE.test(s)) return "eyes";
    if (HAIR_RE.test(s)) return "hair";
    if (SKIN_RE.test(s)) return "skin";
    if (BODY_RE.test(s)) return "body";
    return null;
  };
  const handledByFacts = (seg) => {
    const d = parseFactsDetailed(seg);
    return !!(Object.keys(d.facts).length || d.groups.length || d.orgs.length || d.roleOnly.length);
  };
  const BULLET = /^[•·▪●・\-*]\s*/;
  const SENT_END = /[다요죠까]\.?$|[.!?。]$/;
  function parseSections(text, { names = [] } = {}) {
    const out = {
      tagline: "",
      aliases: [],
      looks: [],
      likes: [],
      dislikes: [],
      personality: [],
      relations: [],
      topics: [],
      description: [],
      unsorted: [],
    };
    if (!text || typeof text !== "string") return out;
    const pushU = (arr, v) => {
      v = String(v || "").trim();
      if (v && !arr.some((x) => (x.text ?? x) === v)) arr.push(v);
    };
    const pushObj = (arr, o) => {
      if (o.text && !arr.some((x) => x.text === o.text)) arr.push(o);
    };
    const list = (v) =>
      String(v || "")
        .split(/\s*[,，、]\s*/)
        .map((x) => x.trim().replace(/[.]+$/, ""))
        .filter(Boolean);
    const nm = (names || []).map((x) => String(x || "").trim()).filter(Boolean);
    const isPerson = (t) => !!t && nm.some((n) => n === t || n.split(/\s+/).includes(t));
    const lines = normText(text)
      .replace(/\r/g, "")
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
    let head = null,
      seen = false; // head: 본문 소제목("OO에 대해") 구간
    const flush = () => {
      if (!head) return;
      const body = head.body.join("\n").trim();
      if (body) {
        out.topics.push({ title: head.title, target: head.target, text: body });
        if (isPerson(head.target)) pushObj(out.relations, { target: head.target, text: body });
      }
      head = null;
    };
    for (const line0 of lines) {
      const line = line0.replace(BULLET, "");
      const hm = line
        .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "")
        .match(/^(.{1,24}?)\s*에\s*대(?:해|하여)서?$/);
      if (hm && !/[.:]/.test(line)) {
        flush();
        head = {
          title: line.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "").trim(),
          target: hm[1].trim(),
          body: [],
        };
        seen = true;
        continue;
      } // 소제목: 이후 줄은 다음 소제목까지 그 소제목의 본문
      if (head) {
        head.body.push(line);
        continue;
      }
      const lab = line.match(/^([가-힣A-Za-z ]{1,10}?)\s*:\s*(.+)$/);
      if (lab) {
        const L = lab[1].trim(),
          V = lab[2].trim();
        seen = true;
        if (SEC_RE.likes.test(L)) {
          for (const x of list(V)) pushU(out.likes, x);
          continue;
        }
        if (SEC_RE.dislikes.test(L)) {
          for (const x of list(V)) pushU(out.dislikes, x);
          continue;
        }
        if (SEC_RE.personality.test(L)) {
          for (const x of list(V)) pushU(out.personality, x);
          continue;
        }
        if (SEC_RE.alias.test(L)) {
          for (const x of V.split(/\s*[,，、\/]\s*/)
            .map((y) => y.trim())
            .filter(Boolean))
            pushU(out.aliases, x);
          continue;
        }
        if (SEC_RE.tagline.test(L)) {
          if (!out.tagline) out.tagline = V;
          continue;
        }
        if (SEC_RE.relation.test(L)) {
          out.relations.push({ target: "", text: V });
          continue;
        }
        if (SEC_RE.looks.test(L)) {
          for (const x of list(V)) {
            const t = segType(x);
            pushObj(out.looks, {
              text: x,
              kind: t === "hair" || t === "eyes" || t === "skin" || t === "body" ? t : "other",
            });
          }
          continue;
        }
        if (
          new RegExp(
            `^(?:${Object.keys(LABEL)
              .sort((a, b) => b.length - a.length)
              .join("|")})$`
          ).test(L)
        )
          continue; // 나이·키·직업 등 항목명 줄은 parseFacts 담당
        pushObj(out.unsorted, { text: line, from: "항목명 미등록" });
        continue; // 알 수 없는 항목명: 임의 분류 안 함
      }
      const segs = line
        .split(/\s*[,|;·]\s+|\s*,\s*|\s+\/\s+/)
        .map((x) => x.trim().replace(/[.]+$/, ""))
        .filter(Boolean);
      const types = segs.map(segType),
        typed = types.filter(Boolean).length;
      if (segs.length >= 2 && line.length <= 120 && typed >= 2 && typed / segs.length >= 0.5 && !SENT_END.test(line)) {
        // 기본 정보 줄: 값 조각(나이·키·외형)이 절반 이상
        seen = true;
        segs.forEach((sg, i) => {
          const t = types[i];
          if (t === "hair" || t === "eyes" || t === "skin" || t === "body") pushObj(out.looks, { text: sg, kind: t });
          else if (t) {
            /* 나이·키·몸무게·성별: parseFacts가 항목으로 분리 */
          } else if (!handledByFacts(sg)) pushObj(out.unsorted, { text: sg, from: "기본 정보 줄" });
        });
        continue;
      }
      if (
        !seen &&
        !out.tagline &&
        line.length <= 30 &&
        !SENT_END.test(line) &&
        !segs.some(segType) &&
        !handledByFacts(line)
      ) {
        out.tagline = line;
        seen = true;
        continue;
      } // 맨 앞의 짧은 한 줄(수식어·소개 문구): 원문 그대로
      seen = true;
      if (line.length > 30 || SENT_END.test(line)) {
        out.description.push(line);
        continue;
      } // 설명문(문장): 성격·관계 등을 여기서 임의로 뽑지 않음
      if (!handledByFacts(line)) pushObj(out.unsorted, { text: line, from: "분류 불명" });
    }
    flush();
    return out;
  }

  Object.assign(S.facts, {
    PEER,
    PEER_RE,
    STATUS_RE,
    cleanFact,
    clip,
    confirmedOrg,
    confirmedRole,
    parseFacts,
    parseFactsDetailed,
    parseSections,
    partitionRoles,
    pickAffiliation,
    pickFamily,
    pickJob,
    pickRank,
    roleKind,
    safeLabel,
    stripCop,
    structRole,
    validOrg,
    validRole,
  });
})(typeof self !== "undefined" ? self : this);
