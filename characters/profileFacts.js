// 표시 단계 보조: 대표 행동과 현재 상태가 같은 뜻인지 판정 (순수 함수, 데이터는 바꾸지 않음)
(function (root) {
  const norm = (s) =>
    String(s || "")
      .replace(/[\s·,.]/g, "")
      .toLowerCase();
  // 포함 관계이거나 글자쌍(bigram) 겹침 ≥ 50%
  const grams = (x) => {
    const g = new Set();
    for (let i = 0; i < x.length - 1; i++) g.add(x.slice(i, i + 2));
    return g;
  };
  const similar = (a, b) => {
    const x = norm(a),
      y = norm(b);
    if (x.length < 4 || y.length < 4) return !!x && x === y;
    if (x === y || x.includes(y) || y.includes(x)) return true;
    const gx = grams(x),
      gy = grams(y);
    let hit = 0;
    for (const g of gx) if (gy.has(g)) hit++;
    return (2 * hit) / (gx.size + gy.size) >= 0.5;
  };
  // ================= 기본 정보 파싱·검증 (제작자 프로필 / AI 추출 공통) =================
  // 원문은 바꾸지 않음. 값 자체의 특징(단위·사전)과 항목명을 함께 보고 판단, 애매하면 추출하지 않고 review로 남김
  const LABEL = {
    나이: "age",
    연령: "age",
    성별: "gender",
    키: "height",
    신장: "height",
    몸무게: "weight",
    체중: "weight",
    가문: "family",
    직위: "rank",
    직책: "rank",
    직업: "job",
    소속: "affiliation",
    가족관계: "kin",
    가족: "kin",
    종족: "species",
    머리색: "hair",
    머리: "hair",
    헤어: "hair",
    눈색: "eyes",
    눈: "eyes",
    피부색: "skin",
    피부: "skin",
    포지션: "role",
    역할: "role",
    직무: "role",
    담당: "role",
    담당업무: "role",
    파트: "role",
    직함: "rank",
    직급: "rank",
    소속팀: "affiliation",
    소속사: "affiliation",
    부서: "affiliation",
    조직: "affiliation",
    단체: "affiliation",
    팀: "affiliation",
  };
  const COLON_ONLY = new Set([
    "포지션",
    "역할",
    "직무",
    "담당",
    "담당업무",
    "파트",
    "직함",
    "직급",
    "소속팀",
    "소속사",
    "부서",
    "조직",
    "단체",
    "팀",
  ]); // 새 항목명은 "라벨:" 형태만 (문장 속 단어 오인 방지)
  const RANKS = [
    "황태자비",
    "황태자",
    "대공비",
    "대공",
    "공작부인",
    "공작",
    "후작",
    "백작",
    "자작",
    "남작",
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
    "기사단장",
    "부단장",
    "단장",
    "총리",
    "재상",
    "영주",
    "대주교",
    "교황",
    "성녀",
    "성자",
    "대장군",
    "장군",
    "원수",
    "사령관",
    "총사령관",
    "마탑주",
    "대마법사",
    "길드장",
    "회장",
    "사장",
    "대표",
    "이사",
    "팀장",
    "부장",
    "과장",
    "교수",
    "원장",
    "대통령",
  ];
  const JOBS = [
    "기사",
    "의사",
    "교사",
    "선생님",
    "마법사",
    "상인",
    "하녀",
    "시녀",
    "집사",
    "요리사",
    "사제",
    "신관",
    "검사",
    "학자",
    "약사",
    "경비병",
    "경비원",
    "용병",
    "암살자",
    "사서",
    "대장장이",
    "작가",
    "배우",
    "가수",
    "아이돌",
    "연습생",
    "프로듀서",
    "작곡가",
    "연예인",
    "모델",
    "변호사",
    "경찰",
    "형사",
    "간호사",
    "군인",
    "병사",
    "농부",
    "어부",
    "사냥꾼",
    "연금술사",
    "점술사",
    "무당",
    "음유시인",
    "화가",
    "작가",
    "기자",
    "개발자",
    "학생",
    "대학생",
    "대학원생",
    "고등학생",
    "중학생",
    "초등학생",
    "취준생",
    "회사원",
    "직장인",
    "직원",
    "공무원",
    "프리랜서",
    "선수",
    "감독",
    "코치",
    "아나운서",
    "유튜버",
    "스트리머",
    "디자이너",
    "엔지니어",
    "연구원",
    "셰프",
    "아르바이트생",
    "알바생",
    "바리스타",
    "비서",
    "호위기사",
    "근위기사",
    "황실 기사",
    "메이드",
    "정원사",
    "마부",
    "궁정 의사",
    "주치의",
    "판사",
    "강사",
    "점원",
    "조교",
    "의원",
    "선생",
    "투수",
    "타자",
    "포수",
    "심판",
    "탐정",
    "닥터",
    "골키퍼",
  ];
  const ORG_SUFFIX =
    "(?:기사단|근위대|근위단|황실|왕실|왕궁|황궁|궁정|길드|마탑|신전|교단|학원|학교|대학|회사|상단|연합|동맹|조직|협회|연구소|병원|군단|부대|소속사|엔터테인먼트|엔터|기획사|사무소|상회|가문)";
  const GROUP_ROLES = [
    "메인보컬",
    "리드보컬",
    "서브보컬",
    "메인댄서",
    "리드댄서",
    "서브댄서",
    "메인래퍼",
    "리드래퍼",
    "서브래퍼",
    "프로듀서",
    "작곡가",
    "작사가",
    "안무가",
    "비주얼",
    "센터",
    "맏언니",
    "막내",
    "리더",
    "부리더",
    "멤버",
    "연습생",
    "보컬",
    "댄서",
    "래퍼",
    "기타리스트",
    "베이시스트",
    "드러머",
    "키보디스트",
    "피아니스트",
    "서브리더",
  ];
  const GENERIC =
    "잔소리 눈치 걱정 고민 말투 자기 상대 상대방 군더더기 그냥 사람 누구 아무 서로 너 당신 자신 본인 우리 둘 남 타인 모두 애인 연인 친구 동료 가족 부모 아빠 엄마 오빠 언니 형 누나 동생 남편 아내 주인 손님 상사 부하 선배 후배 그 그녀 그이 이 저".split(
      " "
    );
  const isGenericValue = (v) =>
    GENERIC.includes(
      String(v || "")
        .replace(/(가문|집안|가)$/, "")
        .trim()
    ) || GENERIC.includes(String(v || "").trim());
  const STOP_NAME = new Set(
    GENERIC.concat(
      "명문 유서 오랜 오래된 귀족 대귀족 제국 최고 유명 강력 부유 왕국 황실 이 그 저 한 어느 어떤 해당 모든 각 대표 큰 작은 유구한 전통 평범 몰락 신흥 가진 지닌 대대로 위대한 고귀한 부와 권력 이름 있는 없는 또 다른 같은 우리 그녀 그의 그녀의 자신 본인 현재 과거 한때 이전".split(
        " "
      )
    )
  );
  const DESC_CUE =
    /(자랑|보유|영지|(?<![가-힣])역사|명문|유서|오랜|곳곳|지닌|가진|갖춘|뛰어난|최고|강력|부유|수호|충성|권력|재산|하는|있는|이다|입니다|이며|으로서|로서|한다|했다|된다)/;
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alt = (arr) =>
    [...arr]
      .sort((a, b) => b.length - a.length)
      .map(esc)
      .join("|");
  const RANK_RE = alt(RANKS),
    JOB_RE = alt(JOBS),
    ROLE_RE = alt(GROUP_ROLES);
  const PARTICLE_END =
    /(?:는|은|의|이|가|을|를|에|에서|으로|로|와|과|도|만|까지|부터|라고|하고|이며|이고|이다|한|인|던|하는|있는|이자)$/;
  const SUF_FAM = "(가문|공작가|대공가|백작가|후작가|자작가|남작가|왕가|황가|가)";
  const SUF_FAM_PROSE = "(가문|공작가|대공가|백작가|후작가|자작가|남작가|왕가|황가)"; // 문장 속에서는 단독 '가'(조사) 제외: "잔소리가 …"

  // 전각·변형 표기를 일반 표기로 (판단용 사본, 원문은 그대로)
  const normText = (t) =>
    String(t || "")
      .replace(/㎝/g, "cm")
      .replace(/㎏/g, "kg")
      .replace(/[：]/g, ":")
      .replace(/[｜│¦∣]/g, "|")
      .replace(/[／]/g, "/")
      .replace(/[，、]/g, ",")
      .replace(/[；]/g, ";")
      .replace(/[·•▪●・]/g, "·")
      .replace(/。/g, ".")
      .replace(/\r/g, "")
      .replace(/[ \t\u00a0\u3000]+/g, " ");
  const num = "\\d{1,3}(?:\\.\\d+)?";
  const rng = `(?:약\\s*)?${num}(?:\\s*[~\\-–]\\s*${num})?`;
  const AGE_RE = new RegExp(
    `${rng}\\s*(?:세|살)(?![기대계상가-힣]*?(?:기|대|계))(?:\\s*(?:이상|이하|미만|전후|안팎))?`
  );
  const AGE_ONLY = new RegExp(
    `^(?:${rng}\\s*(?:세|살)|\\d{1,3})(?:\\s*(?:이상|이하|미만|전후|안팎))?$|^\\d{2}대(?:\\s*(?:초반|중반|후반))?$`
  );
  const H_RE = new RegExp(`${rng}\\s*(?:cm|센티미터|센티)(?:\\s*(?:이상|이하|미만|전후|안팎))?`, "i");
  const W_RE = new RegExp(`${rng}\\s*(?:kg|킬로그램|키로)(?:\\s*(?:이상|이하|미만|전후|안팎))?`, "i");
  const GENDER = {
    여성: "여성",
    여자: "여성",
    여: "여성",
    남성: "남성",
    남자: "남성",
    남: "남성",
    논바이너리: "논바이너리",
  };
  const normNum = (v, kind) => {
    let t = String(v)
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\s*([~\-–])\s*/g, "~");
    if (kind === "age") t = t.replace(/살/g, "세");
    if (kind === "height") t = t.replace(/센티미터|센티/g, "cm").replace(/\s*cm/i, "cm");
    if (kind === "weight") t = t.replace(/킬로그램|키로/g, "kg").replace(/\s*kg/i, "kg");
    return t.replace(/^(약)\s+/, "$1 ").replace(/\s*(이상|이하|미만|전후|안팎)$/, " $1");
  };

  const TERR_RE = /^(?:[북남동서중]부|[가-힣]{1,6}(?:영지|공국|변경|변방|령))$/; // 영지·지방 표기 (가문명 아님)
  const looksName = (n) =>
    n &&
    n.length >= 2 &&
    n.length <= 12 &&
    !STOP_NAME.has(n) &&
    !PARTICLE_END.test(n) &&
    !/\d/.test(n) &&
    !DESC_CUE.test(n);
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
  // 그룹명 + 역할: "블랙핑크 멤버", "그룹 B의 리더이자 메인댄서", "그룹 A의 메인보컬이자 그룹 B의 프로듀서" → [{group, roles}]
  const ROLE_LIST = `(?:${ROLE_RE})(?:\\s*(?:이자|이며|이고|,|·|및|와|과|/|&)\\s*(?:${ROLE_RE}))*`;
  const unq = (x) =>
    String(x || "")
      .trim()
      .replace(/^['"“‘「『《]\s*([^'"“”‘’」』》]+?)\s*['"”’」』》]$/, "$1"); // 전체를 감싼 따옴표만 제거 (내부 공백·문자는 그대로)
  const QUOTED = "(?:['\"“‘「『《][^'\"“”‘’」』》\\n]{1,40}['\"”’」』》])"; // 따옴표로 감싼 이름(공백 포함)
  const GROUP_NAME = `(?:${QUOTED}|그룹\\s?[A-Za-z0-9가-힣]|[가-힣A-Za-z0-9]{2,14}(?:\\s[A-Z0-9])?)`;
  const GROUP_BAD = new Set(
    "그 이 저 해당 우리 그룹 팀 멤버 리더 본인 자신 그녀 그의 모든 각 한 다른 같은 새로운 기존 어느".split(" ")
  );
  function splitRoles(s) {
    return [
      ...new Set(
        String(s)
          .split(/\s*(?:이자|이며|이고|,|·|및|와|과|\/|&)\s*/)
          .map((x) => x.trim())
          .filter((x) => GROUP_ROLES.includes(x))
      ),
    ];
  }
  function GROUP_ROLE_PAIR(text) {
    return parseGroups(text).length > 0;
  }
  function parseGroups(text) {
    const t = normText(text).replace(/\s+/g, " ");
    const out = [];
    const re = new RegExp(`(?<![가-힣A-Za-z0-9])(${GROUP_NAME})\\s?(?:의\\s?)?(${ROLE_LIST})(?![가-힣])`, "g");
    let m;
    while ((m = re.exec(t))) {
      if (GROUP_ROLES.includes(m[0].replace(/\s+/g, "").trim())) continue; // "서브리더"를 "서브"+"리더"로 쪼개지 않음 (역할만 있는 경우)
      const quoted = new RegExp(`^${QUOTED}$`).test(m[1].trim()),
        group = unq(m[1].replace(/\s+/g, " ").trim()),
        roles = splitRoles(m[2]);
      if (
        !roles.length ||
        GROUP_BAD.has(group) ||
        GROUP_ROLES.includes(group) ||
        RANKS.includes(group) ||
        JOBS.includes(group) ||
        (!quoted && PARTICLE_END.test(group) && !/^그룹/.test(group)) ||
        /^(?:그룹|팀)$/.test(group)
      )
        continue;
      const prev = out.find((x) => x.group === group);
      if (prev) prev.roles = [...new Set([...prev.roles, ...roles])];
      else out.push({ group, roles });
    }
    return out;
  }
  const groupText = (g) => `${g.group} ${g.roles.join(", ")}`;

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
