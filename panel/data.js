// data.js — mock 데이터 (화면 구조 검증용)
// 다음 단계: 같은 모양의 AI 분석 결과로 교체 → sidepanel.js 수정 최소

const MOCK_DATA = {
  characters: [
    {
      name: "에드먼드",
      role: "주인공의 거래 상대 (악역 캐릭터)",
      traits: ["능글맞음", "조건을 중시함", "의외의 허술함"],
      relationToUser: "거래를 제안하는 협상 상대",
    },
    {
      name: "리아",
      role: "정보 브로커",
      traits: ["냉정함", "관찰력이 뛰어남", "속내를 잘 드러내지 않음"],
      relationToUser: "단서를 제공하는 조력자",
    },
    {
      name: "김민이",
      role: "이야기의 주인공 (사용자)",
      traits: ["즉흥적", "호기심 많음", "말수가 적음"],
      relationToUser: "본인",
    },
  ],

  story: {
    summary:
      "주인공은 우연히 한 악녀의 곁에서 로판 세계의 사건에 휘말린다. " +
      "상대와 서로 원하는 것을 교환하는 '거래'가 오가면서, 두 사람의 관계가 조금씩 달라지기 시작했다.",
    events: [
      { title: "첫 만남", desc: "서로의 정체를 모른 채 대화를 시작함" },
      { title: "거래 제안", desc: "상대가 조건부 부탁을 걸고 흥정을 시도함" },
      { title: "예상 밖의 반응", desc: "주인공의 즉흥적인 답변에 상대가 당황함" },
    ],
    current: "상대가 거래의 조건을 다시 따져 묻고 있으며, 주인공의 다음 선택을 기다리는 상황.",
  },

  relations: {
    nodes: [
      { id: "edmund", label: "에드먼드", x: 160, y: 62 },
      { id: "user", label: "김민이", x: 62, y: 232 },
      { id: "lia", label: "리아", x: 258, y: 232 },
    ],
    edges: [
      { from: "user", to: "edmund", label: "거래 상대", tone: "neutral" },
      { from: "edmund", to: "lia", label: "과거 동료", tone: "warm" },
      { from: "user", to: "lia", label: "정보 제공", tone: "cool" },
    ],
  },
};
