// relationsTab.js — 인물 관계도 탭(톤 분류, renderRelationsTab)
// analysisUi.js에서 이동(코드 변경 없음). 앞 파일(analysisUi, storyTab, characterList) 필요
(() => {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const {
    $,
    Core,
    canonName,
    dispName,
    evidenceNode,
    findChar,
    hasAnalysis,
    isKeyChar,
    nameKey,
    renderEmptyGuide,
    reviewTag,
    userImageFor,
    view,
  } = S.ui;

  // ---------- 인물 관계도 탭 ----------
  const TONES = [
    ["hostile", /적대|갈등|경쟁|원수|증오|대립|불신|혐오|라이벌/],
    ["warm", /호감|연인|사랑|애정|가족|친구|우호|친밀|부부|형제|자매|연모|짝사랑/],
    ["cool", /협력|동료|동맹|조력|상하|신뢰|고용|주종|스승|제자|보호|충성|집사|상관|부하/],
  ];
  // AI가 정한 tone 우선, 없으면(옛 데이터) 단어 목록으로 예비 판정
  const toneOf = (r) => {
    if (r && ["warm", "cool", "neutral", "hostile"].includes(r.tone)) return r.tone;
    const type = typeof r === "string" ? r : r?.type || "";
    return (TONES.find(([, re]) => re.test(type)) || [null, null])[0] || "neutral";
  };

  function renderRelationsTab() {
    const panel = $("panel-relations");
    if (!panel) return;
    const real = hasAnalysis();
    if (!real) {
      view.relReal = false;
      renderEmptyGuide(
        panel,
        "아직 파악한 관계가 없어요",
        "대화를 분석하면 인물 사이의 관계와 방향이 여기에 그려져요."
      );
      return;
    }
    view.relReal = true;
    // 같은 인물이 이름/호칭 어느 쪽으로 적혀 있어도 대표 이름으로 맞춤 (표시용 복사본, 저장 데이터는 그대로)
    const rels = view.analysis.relationships
      .map((r) => ({ ...r, from: canonName(r.from), to: canonName(r.to) }))
      .filter((r) => nameKey(r.from) !== nameKey(r.to));
    panel.replaceChildren();
    if (!rels.length) {
      const c = el("article", "card");
      c.append(
        el("h3", "card-title", "인물 관계"),
        el(
          "p",
          "profile-empty",
          "아직 분석된 인물 관계가 없어요. 관계가 확실히 드러나는 대화가 쌓이면 여기에 표시돼요."
        )
      );
      panel.append(c);
      return;
    }
    // 하나의 전체 관계도: 주연·조연 구분 없이 모든 인물·관계 표시 (분류 필터 없음)
    // 주인공과 중요도 높은 관계는 분류와 무관하게 굵은 선·강조 노드로 표시
    const isKeyEdge = (r) => {
      const a = findChar(r.from),
        b = findChar(r.to);
      return (a?.isUser && isKeyChar(b)) || (b?.isUser && isKeyChar(a));
    };
    const shownRels = rels;
    // 관계 있는 인물만 노드 (배치는 renderRelations)
    const names = [];
    for (const r of shownRels)
      for (const n of [r.from, r.to]) if (!names.some((x) => nameKey(x) === nameKey(n))) names.push(n);
    // 위치·라벨 줄바꿈은 renderRelations(graphLayout.js)가 계산. 이름·관계명은 줄이지 않고 전체 전달
    const nodes = names.map((n) => {
      const c = findChar(n);
      const image =
        userImageFor(n, true) ||
        view.charImages.get(nameKey(n)) ||
        (c
          ? [c.realName?.text, ...(c.aliases || [])].map((a) => a && view.charImages.get(nameKey(a))).find(Boolean)
          : null); // 주인공 → 일반 인물 순 (없으면 이름만)
      const base = { id: nameKey(n), label: dispName(n), ...(isKeyChar(c) ? { key: true } : {}) };
      return image ? { ...base, image } : base;
    });
    const edges = shownRels.map((r) => ({
      from: nameKey(r.from),
      to: nameKey(r.to),
      label: Core.relTypeFor ? Core.relTypeFor(r, view.analysis) : r.type,
      tone: toneOf(r),
      desc: r.description || "",
      ...(r.directed === false ? { mutual: true } : {}),
      ...(isKeyEdge(r) ? { strong: true } : {}),
    }));
    const protoId = view.userProfile?.name ? nameKey(view.userProfile.name) : null; // 주인공
    const centerId = protoId && nodes.some((n) => n.id === protoId) ? protoId : null;
    renderRelations(panel, { nodes, edges, centerId });

    const list = el("article", "card");
    list.append(el("h3", "card-title", "관계 자세히"));
    for (const r of shownRels) {
      const item = el("div", "rel-item");
      const head = el("div", "rel-head");
      head.append(
        el("strong", "", `${dispName(r.from)} ${r.directed === false ? "↔" : "→"} ${dispName(r.to)}`),
        el(
          "span",
          `status-chip is-${toneOf(r) === "hostile" ? "error" : "idle"}`,
          Core.relTypeFor ? Core.relTypeFor(r, view.analysis) : r.type
        )
      );
      head.append(el("span", "count-chip dev-only", r.confidence === "high" ? "확실" : "비교적 확실"));
      if (r.disputed) head.append(el("span", "status-chip is-warn", "엇갈린 해석 있음"));
      if (r.dirReview) head.append(el("span", "status-chip is-warn dev-only", "방향 확인 필요")); // 옛 데이터: 반대 방향 주장 있음, 자동 변경 안 함
      if (r.needsReview) head.append(reviewTag());
      item.append(head);
      if (r.description) item.append(el("p", "rel-desc", r.description));
      const ev = evidenceNode(r.evidence);
      if (ev) item.append(ev);
      if (r.history.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `관계가 바뀐 기록 ${r.history.length}개`));
        const ul = el("ul", "evidence-list");
        for (const h of r.history) ul.append(el("li", "", `${h.type}${h.description ? ` — ${h.description}` : ""}`));
        d.append(ul);
        item.append(d);
      }
      if (r.conflicts.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `다른 해석 ${r.conflicts.length}건`));
        const ul = el("ul", "evidence-list");
        for (const c of r.conflicts) ul.append(el("li", "", `${c.type}${c.description ? ` — ${c.description}` : ""}`));
        d.append(ul);
        item.append(d);
      }
      list.append(item);
    }
    panel.append(list);
  }

  Object.assign(S.ui, {
    renderRelationsTab,
  });
})();
