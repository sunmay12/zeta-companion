// factsView.js — 화면 표시용: 단위 표기, 소속·역할 통합 조회(orgView), 목록 부제(repTitle), 공개 객체 ZetaFacts
// profileFacts.js에서 이동(코드 변경 없음). 앞 파일(profileParse, roleOrg) 필요
(function (root) {
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  if (typeof module !== "undefined" && module.exports) {
    require("./roleOrg.js"); // Node: 앞 파일 먼저
  }
  const {
    DESC_CUE,
    GENERIC,
    GROUP_ROLES,
    JOBS,
    PEER,
    PEER_RE,
    RANKS,
    RANK_RE,
    STATUS_RE,
    TERR_RE,
    cleanFact,
    clip,
    confirmedOrg,
    confirmedRole,
    groupText,
    isGenericValue,
    parseFacts,
    parseFactsDetailed,
    parseGroups,
    parseSections,
    partitionRoles,
    pickAffiliation,
    pickFamily,
    pickJob,
    pickRank,
    roleKind,
    safeLabel,
    similar,
    stripCop,
    structRole,
    unq,
    validOrg,
    validRole,
  } = S.facts;

  // ---- 단위 표기 통일 (화면 표시 전용, 저장 데이터·제작자 원문은 수정하지 않음) ----
  // 항목별 표준 단위와 같은 뜻의 표기. 숫자에 단위가 없을 때 단위가 명확한 항목만 붙임 (그 외 항목은 추측하지 않음)
  const UNITS = {
    age: { unit: "세", alts: ["세", "살"] },
    height: { unit: "cm", alts: ["cm", "㎝", "센티미터", "센티"] },
    weight: { unit: "kg", alts: ["kg", "㎏", "킬로그램", "킬로", "키로"] },
    shoe: { unit: "mm", alts: ["mm", "㎜", "밀리미터", "밀리"] },
    distance: { unit: "km", alts: ["km", "㎞", "킬로미터"] },
    temp: { unit: "℃", alts: ["℃", "°C", "도C"] },
    ratio: { unit: "%", alts: ["%", "퍼센트"] },
  };
  const BARE_OK = /^(\s*(이상|이하|미만|초과|전후|정도|안팎|쯤|가량|내외)|\s*[~\-–]|\s*$|[,.)\]])/; // 단위 없는 숫자 뒤에 올 수 있는 말
  function formatValue(kind, raw) {
    const U = UNITS[kind];
    const text = String(raw ?? "").trim();
    if (!U || !/\d/.test(text)) return text; // 숫자 없는 값(작은 키, 스물다섯 등)은 그대로
    const alts = [...U.alts].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(\\d+(?:\\.\\d+)?)(?:\\s*(${alts.join("|")}))?`, "g");
    let out = "",
      last = 0,
      m;
    while ((m = re.exec(text))) {
      const end = m.index + m[0].length,
        rest = text.slice(end);
      out += text.slice(last, m.index);
      if (m[2])
        out += `${m[1]}${U.unit}`; // 이미 단위가 있으면 표준 표기로만 정리 (중복으로 붙이지 않음)
      else if (/^\s*[~\-–]\s*\d/.test(rest))
        out += m[1]; // 범위의 앞 숫자: 단위는 뒤 숫자에
      else if (BARE_OK.test(rest)) out += `${m[1]}${U.unit}`;
      else out += m[0]; // 20대, 25세기 같은 다른 표현은 건드리지 않음
      last = end;
    }
    out += text.slice(last);
    return out.replace(/\s*([~–])\s*(?=\d)/g, "$1");
  }

  // ---- 소속·역할 통합 조회: 인물 목록 부제와 상세 프로필이 같은 결과를 쓰도록 하는 단일 경로 ----
  // 입력: 제작자 프로필 원문(description) + AI 항목(appearance: group·affiliation) + 보류 항목(heldFacts). 출력: { orgs:[{group,roles,period,source}], roleOnly:[{text,period}] }
  // 우선순위: 대화(AI) 항목 → 제작자 프로필. 같은 소속은 합치고(역할 합집합), 충돌해도 어느 쪽도 지우지 않음. ok(kind,text)=false면 귀속 검증 실패로 제외
  function orgView({ description = "", items = [], held = [], ok = null, exclude = [] } = {}) {
    const okf = (k, t) => (ok ? ok(k, t) : true);
    const rejected = []; // 역할로 인정되지 않은 값 (개발자 확인용, 화면 비표시)
    const exTexts = (exclude || []).map((x) => String(x || "").trim()).filter(Boolean);
    const roleOk = (r) => {
      r = String(r || "").trim();
      if (!validRole(r)) {
        if (r) rejected.push({ text: r, reason: "역할 아님(" + roleKind(r) + ")" });
        return false;
      }
      if (exTexts.some((x) => similar(x, r))) {
        rejected.push({ text: r, reason: "성격·특징 등 다른 항목과 동일" });
        return false;
      }
      return true;
    }; // 병합·표시 단계 최종 검증
    const p = parseFactsDetailed(description || ""),
      orgs = [],
      roleOnly = [];
    const hasRole = (t) =>
      orgs.some((o) => o.roles.some((r) => similar(r, t))) || roleOnly.some((r) => similar(r.text, t));
    const addOrg = (group, roles, period, source) => {
      group = unq(String(group || "").trim());
      if (!group || ["trait", "looks", "state"].includes(roleKind(group, { org: true }))) return;
      roles = []
        .concat(...(roles || []).map((r) => String(r || "").split(/\s*[+＋&]\s*/)))
        .map((r) => r.trim())
        .filter(roleOk)
        .filter((r, i, a) => a.indexOf(r) === i);
      const o = orgs.find((x) => x.period === period && similar(x.group, group));
      if (o) {
        for (const r of roles) if (!o.roles.some((y) => similar(y, r))) o.roles.push(r);
      } else
        orgs.push({ group, roles: roles.filter((r, i, a) => a.findIndex((y) => similar(y, r)) === i), period, source });
    };
    const addRole = (text, period, source = "chat") => {
      text = String(text || "").trim();
      if (text && roleOk(text) && !hasRole(text)) roleOnly.push({ text, period, source });
    }; // source: profile(제작자 프로필 파싱) | chat(AI·대화)
    const per = (x) => (x.period === "past" ? "past" : "current");
    for (const x of items || []) {
      if (x.kind === "group") {
        if (x.group) {
          if (okf("affiliation", x.group))
            addOrg(x.group, x.roles || [], per(x), x.source === "profile" ? "profile" : "chat");
        } else
          for (const r of x.roles?.length ? x.roles : [x.text])
            addRole(r, per(x), x.source === "profile" ? "profile" : "chat");
      } else if (x.kind === "affiliation" && x.text && okf("affiliation", x.text))
        addOrg(x.text, [], per(x), x.source === "profile" ? "profile" : "chat");
    }
    for (const o of p.orgs) if (okf("affiliation", o.group)) addOrg(o.group, o.roles, o.period, "profile");
    for (const r of p.roleOnly) addRole(r.text, r.period, "profile");
    for (const h of held || [])
      if (
        ((h.kind === "group" || h.kind === "affiliation") && /그룹명 없는 역할/.test(h.reason || "")) ||
        (h.kind === "group" && !h.group)
      ) {
        const r = String(h.text || "").trim();
        addRole(r, per(h));
      } // 보류된 역할도 표시 (역할 검증 통과분만)
    const rank = (o) => (o.period === "past" ? 1 : 0);
    orgs.sort((a, b) => rank(a) - rank(b));
    return {
      orgs,
      roleOnly: roleOnly.sort((a, b) => (a.period === "past") - (b.period === "past")),
      parsed: p,
      rejected,
    };
  }
  const orgText = (o) => (o.roles.length ? `${o.group} ${o.roles.join(", ")}` : o.group);
  const orgLine = (v) =>
    [
      ...v.orgs.map((o) => (o.period === "past" ? `${orgText(o)} (과거)` : orgText(o))),
      ...v.roleOnly.map((r) => (r.period === "past" ? `${r.text} (과거)` : r.text)),
    ].join(", ");
  // ---- 목록 한 줄 부가 정보: 대표 직위/신분 하나만 (나이·성별·키·몸무게·프로필 첫 줄 사용 금지, 없으면 빈 문자열) ----
  const QUAL = "영애|영양|영식|공자|후계자|적자|서녀|서자";
  const TERR_PRE = "(?:북|남|동|서|중)부";
  const stripTail = (t) =>
    String(t || "")
      .replace(/[\s.,。·]+$/g, "")
      .trim();
  // 한 문구에서 대표 직위 추출. "세베루스 백작 영애"→그대로, "벨로아 백작가의 영애"→"백작 영애", "로젠베르크 공작"→"공작", "블랙우드 북부 대공"→"북부 대공", "바텐베르크 제국의 황후"→"황후"
  function titleOf(text) {
    const t = stripTail(text)
      .replace(/\([^)]*\)/g, "")
      .trim();
    if (!t) return "";
    const q = t.match(new RegExp(`(?:([가-힣A-Za-z]{2,10})\\s)?(${RANK_RE})(가문|가)?(?:의)?\\s?(${QUAL})(?![가-힣])`));
    if (q) return `${q[1] && !q[3] && !isGenericValue(q[1]) ? `${q[1]} ` : ""}${q[2]} ${q[4]}`;
    const r = t.match(new RegExp(`(?:^|[^가-힣])(?:${TERR_PRE}\\s)?(?:${RANK_RE})(?![가-힣])`));
    if (r) {
      const m = r[0].replace(/^[^가-힣]/, "");
      const terr = m.match(new RegExp(`^(${TERR_PRE})\\s`));
      const rank = m.match(new RegExp(`(${RANK_RE})$`));
      return `${terr ? `${terr[1]} ` : ""}${rank[1]}`;
    }
    return "";
  }
  // 대표 역할 선정: 응답·배열 순서와 무관하게 의미 계층으로 결정 (직책 > 포지션/직업 > 기타 > 단순 소속원). 같은 계층이면 긴 값 → 가나다순
  const MEMBER_ONLY = /^(?:멤버|구성원|일원|회원|단원|부원|팀원|사원|직원)$/;
  const TITLE_TIER = /(?:장|리더|대표|총재|이사|위원|감독|대장|수장|주임|실장|사령관|매니저)$/;
  function roleTier(r) {
    const t = String(r || "").trim();
    if (MEMBER_ONLY.test(t)) return 3;
    if (TITLE_TIER.test(t) || (RANKS.includes(t) && !PEER.includes(t))) return 0;
    if (GROUP_ROLES.includes(t) || JOBS.includes(t)) return 1;
    return 2;
  }
  const rankRoles = (roles) =>
    (roles || [])
      .filter(structRole)
      .filter((r, i, a) => a.indexOf(r) === i)
      .sort((a, b) => roleTier(a) - roleTier(b) || b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)); // 확정 역할만, 순서 비의존
  const pickRole = (roles) => rankRoles(roles)[0] || "";
  const orgScore = (o) => [o.roles.length ? roleTier(pickRole(o.roles)) : 9, o.source === "profile" ? 0 : 1];
  // 소개 문구(수식어·가족 순서가 붙은 한 줄)는 직위로 확정하지 않음: "철없는 막내 공주" → 공주 아님. 항목명 없는 줄에만 적용
  const FAM_ORDER = /^(?:막내|막내딸|막내아들|첫째|둘째|셋째|외동|맏이|맏딸|장녀|차녀|삼녀|장남|차남)$/;
  const STRONG_MOD = /(?:없는|있는|많은|적은|같은|하는|스러운|로운|적인|운|한|은|는)$/;
  const isTagline = (seg) => {
    const tk = String(seg || "")
      .trim()
      .split(/\s+/);
    return tk.length >= 2 && tk.slice(0, -1).some((x) => FAM_ORDER.test(x) || (x.length >= 3 && STRONG_MOD.test(x)));
  };
  // parts: { facts:{rank,affiliation,job} 제작자 프로필 파싱, description, aiRanks:[], position, title, job }. 우선순위: 제작자 프로필 직위 > AI 직위 > 직업(짧은 값)
  function repTitle({
    description = "",
    aiRanks = [],
    position = "",
    title = "",
    jobs = [],
    chatJobs = null,
    exclude = [],
    aiTitle = "",
    view = null,
  } = {}) {
    // chatJobs: 대화에서 확인한 직업만(제작자 프로필 유래 제외), 없으면 jobs 전체
    const f = parseFacts(description || "");
    const isPeer = (v) => PEER_RE.test(v) || new RegExp(`(?:${QUAL})$`).test(v); // 신분·작위는 그대로 대표 직위
    let roleCand = "";
    const consider = (v) => {
      if (!v) return false;
      if (isPeer(v)) return true;
      if (!roleCand) roleCand = v;
      return false;
    };
    for (const seg of String(description || "")
      .split(/[｜|\n/]/)
      .map((x) => x.trim())
      .filter((x) => x && x.length <= 24 && !/[다요]\.?$/.test(x) && !DESC_CUE.test(x))) {
      if (/^[^:]{1,8}:/.test(seg) && !/^(?:직위|직책|직함|신분)\s*:/.test(seg)) continue;
      if (!/^[^:]{1,8}:/.test(seg) && isTagline(seg)) continue;
      const v = titleOf(seg.replace(/^[^:]{1,8}:\s*/, ""));
      if (v && consider(v)) return v;
    }
    if (f.rank && isPeer(f.rank)) {
      const terr = f.affiliation && TERR_RE.test(f.affiliation) ? `${f.affiliation} ` : "";
      return `${terr}${f.rank}`;
    }
    for (const x of [...aiRanks, position, title]) {
      const v = titleOf(x);
      if (v && consider(v)) return v;
    }
    const at = safeLabel(aiTitle, { exclude });
    if (at) return at; // AI가 의미로 정한 대표 부제목(근거 문구 검증을 통과한 값): 코드는 형태·중복만 재확인
    const v = view || orgView({ description });
    // 부제목은 "확정된" 소속·역할만: roleKind가 role로 확정(unsure·status·trait 제외)된 값 + 소속명 구조 검증. 출처(group·roles·roleOnly·heldFacts·rank·job)와 무관하게 같은 기준
    const curs = v.orgs
      .filter((o) => o.period === "current" && confirmedOrg(o.group))
      .sort((a, b) => {
        const x = orgScore(a),
          y = orgScore(b);
        return x[0] - y[0] || x[1] - y[1] || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0);
      }); // 순서 비의존
    const cur = curs[0] || null,
      org = cur ? cur.group : "";
    let roles = rankRoles(cur ? cur.roles.filter((r) => !STATUS_RE.test(r)) : []); // 소속 내 역할에는 신분형(대학생 등)을 쓰지 않음
    if (!roles.length) roles = rankRoles(v.roleOnly.filter((r) => r.period === "current").map((r) => r.text));
    const notTrait = (x) => !(exclude || []).some((e) => e && similar(e, x)); // 같은 인물의 성격·특징·외형 문장은 역할 후보에서 제외
    if (!roles.length) roles = rankRoles([roleCand, f.rank].filter(notTrait));
    let fromJobs = false;
    if (!roles.length) {
      roles = rankRoles(
        [f.job, ...jobs]
          .map(stripCop)
          .filter(
            (x) =>
              x && x.length <= 14 && !/,/.test(x) && x.split(/\s+/).length <= 3 && !isGenericValue(x) && notTrait(x)
          )
      );
      fromJobs = roles.length > 0;
    }
    const shown = fromJobs
      ? roles.slice(0, 1)
      : roles.length && roleTier(roles[0]) < 3
        ? roles.filter((r) => roleTier(r) < 3).slice(0, 2)
        : roles.slice(0, 1); // 의미 있는 역할은 최대 2개, 단순 소속원은 단독일 때만
    const rtxt = shown.join(" + ");
    if (org && rtxt)
      return shown.length === 1 && org.includes(shown[0])
        ? org
        : shown.length === 1 && shown[0].includes(org)
          ? shown[0]
          : `${org} ${rtxt}`;
    if (org) return org;
    if (rtxt) return rtxt;
    const short = stripCop(position || title);
    return short &&
      short.length <= 14 &&
      !/,/.test(short) &&
      !isGenericValue(short) &&
      notTrait(short) &&
      structRole(short)
      ? short
      : "";
  }

  const api = {
    titleOf,
    repTitle,
    orgView,
    orgText,
    orgLine,
    validOrg,
    validRole,
    confirmedRole,
    confirmedOrg,
    roleKind,
    partitionRoles,
    similar,
    parseFacts,
    parseFactsDetailed,
    parseSections,
    safeLabel,
    structRole,
    parseGroups,
    groupText,
    cleanFact,
    pickFamily,
    pickRank,
    pickJob,
    pickAffiliation,
    GROUP_ROLES,
    GENERIC,
    isGenericValue,
    TERR_RE,
    clip,
    formatValue,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZetaFacts = api;
})(typeof self !== "undefined" ? self : this);
