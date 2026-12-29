// profileParse.js — 제작자 프로필 기본 정보 파싱: 라벨·직위·직업 표, 값 정규화, 그룹명 파싱
// profileFacts.js에서 이동(코드 변경 없음). 로드 순서: profileParse → roleOrg → factsView
// 앞부분: 대표 행동·현재 상태 유사도 판정(similar)
(function (root) {
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  S.facts = S.facts || {};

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

  Object.assign(S.facts, {
    AGE_ONLY,
    AGE_RE,
    COLON_ONLY,
    DESC_CUE,
    GENDER,
    GENERIC,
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
    groupText,
    isGenericValue,
    looksName,
    normNum,
    normText,
    parseGroups,
    similar,
    unq,
  });
})(typeof self !== "undefined" ? self : this);
