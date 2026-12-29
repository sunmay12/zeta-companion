// characterList.js — 등장인물 탭: 분석 연결, 이름·직책·관계 표시, 주연/조연, 필터, 카드 꾸미기
// analysisUi.js에서 이동(코드 변경 없음). 앞 파일(analysisUi) 필요
(() => {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const { Core, avatarWithImage, evidenceNode, hasAnalysis, nameKey, reviewTag, snippet, userImageFor, view } = S.ui;
  // 뒤 파일에 있는 함수는 호출 시점에 연결(서로 호출하는 구조)
  const renderRelationsTab = (...a) => S.ui.renderRelationsTab(...a);

  // ---------- 등장인물 탭에 끼워 넣기 (characters.js가 호출) ----------
  function analysisCharFor(rec) {
    const chars = view.analysis?.characters;
    if (!chars) return null;
    return (
      chars.find((c) => c.id === rec.id) ||
      chars.find((c) => nameKey(c.name) === nameKey(rec.name)) ||
      chars.find((c) => (c.aliases || []).some((a) => nameKey(a) === nameKey(rec.name))) ||
      null
    ); // 통합된 인물: 예전 호칭으로도 같은 인물
  }

  // ---------- 이름·직책 / 주인공과의 관계 표시 ----------
  const STAGE_LABEL = {
    acquaintance: "지인",
    friend: "친구",
    family: "가족",
    close: "친밀한 관계",
    crush: "호감",
    romantic_feeling: "연애 감정",
    lover: "연인",
    conflict: "갈등",
    reconciled: "관계 회복",
    ended: "관계 종료",
    none: "단순 등장",
  };
  const displayNameOf = (ch) => ch.realName?.text || ch.name; // 확인된 이름 우선, 없으면 기존 호칭
  const isKeyChar = (ch) => !!ch && !ch.isUser && ch.protagRel?.importance === "high";
  const relLabel = (ch) => (ch?.protagRel ? ch.protagRel.status || STAGE_LABEL[ch.protagRel.stage] || "" : "");
  function findChar(name) {
    const key = nameKey(name);
    return (
      view.analysis?.characters.find((c) => nameKey(c.name) === key) ||
      view.analysis?.characters.find((c) => (c.aliases || []).some((a) => nameKey(a) === key)) ||
      null
    );
  }
  const canonName = (n) => findChar(n)?.name || n; // 관계 데이터의 이름 → 대표 이름 (호칭/이름이 달라도 같은 노드)
  const dispName = (n) => {
    const c = findChar(n);
    return c ? displayNameOf(c) : n;
  };
  // 이름 줄 아래 칩: 직책 또는 "이름 미확인", 주인공과의 관계
  function identityChips(ch) {
    const out = [];
    if (ch.isUser) return out;
    if (ch.realName) {
      if (ch.title) out.push(el("span", "count-chip", ch.title));
    } else if (ch.nameStatus === "unconfirmed") out.push(el("span", "count-chip", "이름 미확인"));
    else if (ch.title) out.push(el("span", "count-chip", ch.title));
    const pr = ch.protagRel;
    if (pr && (pr.importance !== "low" || pr.stage !== "none")) {
      const chip = el(
        "span",
        `count-chip rel-chip${pr.importance === "high" ? " is-key" : ""}`,
        `주인공과: ${relLabel(ch)}`
      );
      chip.title = pr.reason || "주인공과의 관계";
      out.push(chip);
    }
    return out;
  }
  // 같은 인물이 여러 Zeta 프로필(호칭별)로 잡혀 있으면 카드 하나로 (표시만 합침, 저장된 프로필 데이터는 그대로)
  function dedupeRecs(recs) {
    const groups = new Map(),
      order = [];
    for (const rec of recs) {
      const ch = analysisCharFor(rec);
      const key = ch ? ch.id : `rec:${rec.id}`;
      if (!groups.has(key)) {
        groups.set(key, []);
        order.push(key);
      }
      groups.get(key).push({ rec, ch });
    }
    return order.map((k) => {
      const g = groups.get(k);
      if (g.length === 1) return g[0].rec;
      const ch = g[0].ch;
      const primary =
        g.find((x) => nameKey(x.rec.name) === nameKey(ch.name))?.rec ||
        g.slice().sort((x, y) => (y.rec.messageCount || 0) - (x.rec.messageCount || 0))[0].rec;
      return { ...primary, messageCount: g.reduce((n, x) => n + (x.rec.messageCount || 0), 0) };
    });
  }

  // ---------- 주연 / 조연 ----------
  const uniqKeys = (a) => [...new Set(a)];
  const ROLE_LABEL = { main: "주연", supporting: "조연" };
  const roleTabsOn = () => hasAnalysis(); // 분석 전에는 분류 근거가 없어 탭 숨김 (검색만)
  function roleInfo(ch) {
    return Core.effectiveRole(ch, view.analysis, {
      override: ch ? view.roles[ch.id] : null,
      lines: ch ? view.lines.get(nameKey(ch.name)) || 0 : 0,
    });
  }
  // 이름으로 분류 (관계도용). 분석에 없는 이름은 조연
  function roleOfName(name) {
    const ch = view.analysis?.characters.find(
      (c) => nameKey(c.name) === nameKey(name) || c.aliases.some((a) => nameKey(a) === nameKey(name))
    );
    return roleInfo(ch || null).role;
  }
  async function setRole(ch, role) {
    if (!view.roomId || !ch) return;
    try {
      view.roles = await window.AiStore.setRole(view.roomId, ch.id, role);
    } catch (err) {
      view.error = err?.message || "분류를 저장하지 못했어요.";
    }
    if (window.ZetaCharacters?.rerender) window.ZetaCharacters.rerender();
    renderRelationsTab();
  }
  // 카드의 이름 줄에 붙는 분류 선택 (AI/추정 + 사용자 지정, 지정 해제 버튼)
  function roleControl(ch) {
    const info = roleInfo(ch);
    const box = el("span", "role-ctl");
    const sel = el("select", "role-select");
    sel.setAttribute("aria-label", `${ch.name} 분류`);
    for (const r of ["main", "supporting"]) {
      const o = el("option", "", ROLE_LABEL[r]);
      o.value = r;
      sel.append(o);
    }
    sel.value = info.role;
    sel.title =
      info.source === "user"
        ? "직접 지정한 분류"
        : info.source === "ai"
          ? `AI 판단${ch.profile?.roleReason ? `: ${ch.profile.roleReason}` : ""}`
          : "AI 판단 전 추정 분류";
    sel.addEventListener("change", () => setRole(ch, sel.value));
    box.append(sel);
    if (info.source === "user") {
      const b = el("button", "link-btn role-reset", "AI 판단으로");
      b.type = "button";
      b.title = "직접 지정한 분류를 지우고 AI 판단에 맡겨요";
      b.addEventListener("click", () => setRole(ch, null));
      box.append(b);
    }
    return box;
  }
  // AI 분석 완료 판단 (메시지 수·제작자 기본 프로필 유무로 판단하지 않음): 대화 근거가 있는 분석 결과가 2종류 이상이고, 첫 분석이 끝난 뒤일 때만
  // 종류: 통합 프로필(요약+특징/행동), 개별 특징, 관찰 행동, 현재 상태, 대화에서 확인된 외형·기본 정보(제작자 설정 출처 제외), 주인공과의 관계
  function isAnalysisDone(ch) {
    if (!ch || !view.analysis?.analysisState?.initialAnalysisCompleted) return false;
    const p = ch.profile;
    const signals = [
      !!(p && p.summary && ((p.coreTraits || []).length || (p.keyActions || []).length)),
      (ch.traits || []).length > 0,
      (ch.observedActions || []).length > 0,
      !!ch.currentState,
      (ch.appearance || []).some((x) => x.source !== "profile"),
      !!ch.protagRel,
    ].filter(Boolean).length;
    return signals >= 2;
  }
  // 카드에 분류·검색용 정보 달기 (characters.js / 아래 extra 카드 공용)
  function decorateCard(card, rec) {
    const ch = analysisCharFor(rec);
    card.dataset.analyzed = isAnalysisDone(ch) ? "1" : "0"; // 정렬 최우선 기준
    const names = [
      rec.name,
      ...(ch ? [ch.name, ch.realName?.text, ch.title, ...(ch.aliases || []), ...(ch.honorifics || [])] : []),
    ]
      .map(nameKey)
      .filter(Boolean);
    card.dataset.names = uniqKeys(names).join("|");
    if (ch?.realName) {
      const h = card.querySelector(".char-name");
      if (h) h.textContent = displayNameOf(ch);
    } // 확인된 이름으로 표시
    // 목록 줄: 이름 · 분류 태그 · 대표 직위/신분 하나 (공통 정규화 함수 ZetaFacts.repTitle: 나이·성별·키·프로필 첫 줄 금지, 없으면 표시 안 함)
    const aiRanks = (ch?.appearance || []).filter((x) => x.kind === "rank").map((x) => x.text);
    const jobs = (ch?.appearance || []).filter((x) => x.kind === "job").map((x) => x.text);
    const gd = Core.guardFor && view.analysis ? Core.guardFor(view.analysis) : null;
    const posText = window.ZetaFacts?.repTitle
      ? window.ZetaFacts.repTitle({
          description: rec.originalProfile?.description || "",
          aiRanks,
          position: ch?.profile?.position || "",
          title: ch?.title || "",
          jobs,
          aiTitle: ch?.profile?.subtitle?.text || "",
          chatJobs: (ch?.appearance || []).filter((x) => x.kind === "job" && x.source !== "profile").map((x) => x.text),
          exclude: [
            ...(ch?.traits || []).map((t) => t.text),
            ...(ch?.profile?.coreTraits || []).map((t) => t.text),
            ...(ch?.appearance || [])
              .filter((x) => !["job", "rank", "group", "affiliation"].includes(x.kind))
              .map((x) => x.text),
          ],
          view: ch ? infoOrgView(ch, rec.originalProfile?.description || "", gd) : null,
        })
      : "";
    if (!card.querySelector(".char-position")) {
      // 모든 인물 행에 부제 줄을 둠: 확정 정보가 없으면 중립 문구(추측·생성 없음)
      const sp = el("span", `char-position${posText ? "" : " is-empty dev-only"}`, posText || "역할 미확인"); // 확인된 정보 없음 → 개발자 모드에서만 표시
      card.querySelector(".char-titles")?.append(sp);
    } else if (posText && card.querySelector(".char-position.is-empty")) {
      const sp = card.querySelector(".char-position.is-empty");
      sp.textContent = posText;
      sp.classList.remove("is-empty", "dev-only");
    }
    if (roleTabsOn()) {
      const info = roleInfo(ch);
      const role = ch ? info.role : rec.isUser ? "main" : "supporting";
      card.dataset.role = role;
      let row = card.querySelector(".chip-row");
      if (!row) {
        row = el("span", "chip-row");
        card.querySelector(".char-line")?.append(row);
      }
      row.prepend(el("span", "count-chip role-tag", ROLE_LABEL[role]));
      if (ch) {
        const ctl = el("div", "profile-ctl");
        ctl.append(roleControl(ch), ...identityChips(ch).filter((c) => c.classList.contains("rel-chip")));
        card.querySelector(".char-body")?.prepend(ctl);
      }
    }
    return card;
  }

  // ---------- 탭(전체/주연/조연) 공용 ----------
  function roleTabBar(counts, current, onPick) {
    const bar = el("div", "role-tabs");
    bar.setAttribute("role", "tablist");
    for (const [key, label] of [
      ["all", "전체"],
      ["main", "주연"],
      ["supporting", "조연"],
    ]) {
      const b = el("button", `role-tab${key === current ? " is-active" : ""}`, `${label} ${counts[key] ?? 0}`);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(key === current));
      b.dataset.role = key;
      b.addEventListener("click", () => onPick(key));
      bar.append(b);
    }
    return bar;
  }

  // 인물 목록 상단: 검색창 + 분류 탭. 카드는 숨김/표시만 바꿈(데이터·카드 삭제 없음), 입력 때마다 즉시 갱신
  function mountFilter(panel) {
    const cards = [...panel.querySelectorAll(".char-card")];
    if (!cards.length) return;
    const tabsOn = roleTabsOn();
    const counts = { all: cards.length, main: 0, supporting: 0 };
    for (const c of cards) if (c.dataset.role) counts[c.dataset.role] += 1;
    // 기본 진입: 주연·조연이 모두 있으면 주연 탭(주요 인물 먼저), 아니면 전체
    const roomKey = view.roomId || "";
    if (view.roleTabs[roomKey] === undefined)
      view.roleTabs[roomKey] = counts.main && counts.supporting ? "main" : "all";
    if (!tabsOn) view.roleTabs[roomKey] = "all";
    let tab = view.roleTabs[roomKey];

    const wrap = el("div", "char-filter");
    const input = el("input", "ai-input char-search");
    input.type = "search";
    input.id = "char-search";
    input.placeholder = "이름으로 검색";
    input.setAttribute("aria-label", "인물 이름 검색");
    input.autocomplete = "off";
    input.value = view.query;
    // 검색창 왼쪽 돋보기 아이콘 (입력 동작은 그대로, 아이콘은 클릭을 가로채지 않음)
    const box = el("div", "char-search-box");
    const NS = "http://www.w3.org/2000/svg",
      icon = document.createElementNS(NS, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("class", "search-icon");
    icon.setAttribute("aria-hidden", "true");
    const ring = document.createElementNS(NS, "circle");
    ring.setAttribute("cx", "11");
    ring.setAttribute("cy", "11");
    ring.setAttribute("r", "7");
    const handle = document.createElementNS(NS, "line");
    handle.setAttribute("x1", "16.5");
    handle.setAttribute("y1", "16.5");
    handle.setAttribute("x2", "21");
    handle.setAttribute("y2", "21");
    for (const n of [ring, handle]) {
      n.setAttribute("fill", "none");
      n.setAttribute("stroke", "currentColor");
      n.setAttribute("stroke-width", "2");
      n.setAttribute("stroke-linecap", "round");
    }
    icon.append(ring, handle);
    box.append(icon, input);
    wrap.append(box);
    let tabsHost = null;
    if (tabsOn) {
      tabsHost = el("div", "role-tabs-host");
      wrap.append(tabsHost);
    }
    const note = el("p", "profile-empty char-filter-note");
    note.hidden = true;
    wrap.append(note);
    const firstCard = cards[0];
    panel.insertBefore(wrap, firstCard);

    const apply = () => {
      const q = nameKey(view.query);
      let shown = 0;
      for (const c of cards) {
        const okTab = tab === "all" || c.dataset.role === tab;
        const okQ = !q || (c.dataset.names || "").split("|").some((n) => n.includes(q));
        c.hidden = !(okTab && okQ);
        if (!c.hidden) shown += 1;
      }
      panel.querySelectorAll(".extra-label").forEach((lab) => {
        let n = lab.nextElementSibling,
          any = false;
        while (n && n.classList.contains("char-card")) {
          if (!n.hidden) any = true;
          n = n.nextElementSibling;
        }
        lab.hidden = !any;
      });
      note.hidden = shown > 0 && !q;
      note.textContent = !shown
        ? q
          ? `“${view.query.trim()}”에 맞는 인물이 없어요.${tab !== "all" ? " 다른 분류 탭에도 찾아보세요." : ""}`
          : "이 분류에 해당하는 인물이 없어요."
        : q
          ? `검색 결과 ${shown}명`
          : "";
      if (tabsHost)
        tabsHost.replaceChildren(
          roleTabBar(counts, tab, (k) => {
            tab = view.roleTabs[roomKey] = k;
            apply();
          })
        );
    };
    input.addEventListener("input", () => {
      view.query = input.value;
      apply();
    });
    apply();
    return input;
  }

  // "자세히"에만 들어가는 신원·외모·관계 기록 (기본 화면은 간결 유지)
  const hasIdentityDetail = (ch) =>
    !!(
      (ch.honorifics || []).length ||
      (ch.nameCandidates || []).length ||
      ch.realName ||
      (ch.appearance || []).length ||
      (ch.appearanceConflicts || []).length ||
      (ch.appearanceHistory || []).length ||
      ch.protagRel
    );
  function renderIdentityDetail(det, ch, section) {
    const list = (items) => {
      const ul = el("ul", "evidence-list");
      for (const t of items) ul.append(el("li", "", t));
      det.append(ul);
    };
    if (ch.realName || (ch.honorifics || []).length || ch.title) {
      section("이름·호칭");
      list(
        [
          ch.realName ? `이름: ${ch.realName.text}` : "이름: 미확인",
          ch.title ? `직책: ${ch.title}` : null,
          (ch.honorifics || []).length ? `호칭: ${ch.honorifics.join(", ")}` : null,
          ch.name !== displayNameOf(ch) ? `기존 등록명: ${ch.name}` : null,
        ].filter(Boolean)
      );
      if (ch.realName) {
        const ev = evidenceNode(ch.realName.evidence, "이름 근거");
        if (ev) det.append(ev);
      }
    }
    if ((ch.nameCandidates || []).length) {
      section("이름·동일 인물 후보 (확인 필요)");
      list(ch.nameCandidates.map((x) => `${x.text}${x.reason ? ` — ${x.reason}` : ""}`));
    }
    const temp = (ch.appearance || []).filter((x) => x.persistence !== "permanent");
    if ((ch.appearance || []).length || (ch.appearanceConflicts || []).length || (ch.appearanceHistory || []).length) {
      section("외형·기본 정보 근거·기록");
      const rows = [
        ...temp.map((x) => `일시적: ${x.text}`),
        ...(ch.appearanceConflicts || []).map((x) => `다른 묘사(확인 필요): ${x.text}`),
        ...(ch.appearanceHistory || []).map((x) => `이전: ${x.text}`),
      ];
      if (rows.length) list(rows);
      const ev = evidenceNode(
        (ch.appearance || []).flatMap((x) => x.evidence),
        "외모 근거"
      );
      if (ev) det.append(ev);
    }
    if (ch.protagRel) {
      const pr = ch.protagRel;
      section("주인공과의 관계");
      list([
        `${STAGE_LABEL[pr.stage] || pr.stage}${pr.status && pr.status !== STAGE_LABEL[pr.stage] ? ` (${pr.status})` : ""} · 중요도 ${{ high: "높음", medium: "보통", low: "낮음" }[pr.importance] || pr.importance}${pr.reason ? ` — ${pr.reason}` : ""}`,
        ...(pr.history || [])
          .slice()
          .reverse()
          .map(
            (h) =>
              `이전: ${STAGE_LABEL[h.stage] || h.stage}${h.status && h.status !== STAGE_LABEL[h.stage] ? ` (${h.status})` : ""}`
          ),
      ]);
      const ev = evidenceNode(pr.evidence, "관계 근거");
      if (ev) det.append(ev);
    }
  }

  // 기본 화면: 요약 → 성격과 특징(3~5) → 대표 행동(≤3) → 현재 상태. 근거·개별 관찰·이전 상태는 "자세히" 안에 접어 둠 (데이터는 그대로)
  // 표시용 외형·기본 정보: 기본 정보(나이·키·몸무게·가문 등)는 2열 그리드, 외모는 문장형으로 그 아래, 일시적 묘사는 "이번 장면" 한 줄. AI 분석 데이터만 사용(제타 기본 프로필과 섞지 않음)
  // 기본 정보 칸(순서 고정). 값은 대화에서 확인된 것 → AI가 기본 프로필에서 옮긴 것 → 기본 프로필 원문의 "라벨: 값" 순으로 사용
  const FACT_ROWS = [
    ["age", "나이"],
    ["gender", "성별"],
    ["height", "키"],
    ["weight", "몸무게"],
    ["family", "가문"],
    ["rank", "직위"],
    ["job", "직업"],
    ["affiliation", "소속"],
    ["species", "종족"],
    ["kin", "가족 관계"],
  ];
  const LOOK_KINDS = ["hair_color", "hair_style", "eyes", "skin", "face", "outfit", "other"]; // 체격(body)은 기본 화면에서 제외 (상세에는 근거와 함께 보관)
  const PARSED_LOOK = { hair: "hair_color", eyes: "eyes", skin: "skin" };
  // 소속·역할 단일 조회 (상세 프로필·인물 목록 부제 공통): 귀속 검증(다른 인물 이름·일반 단어 제외) 포함
  function infoOrgView(ch, description, g) {
    const F = window.ZetaFacts;
    const ok = (kind, text) => !(Core.guardReason && g && Core.guardReason(kind, text, g, { source: "profile" }));
    // 같은 인물의 성격·특징·외형과 같은 문장은 역할로 쓰지 않음 (다른 항목으로 분류된 정보가 소속 및 역할로 새지 않게)
    const exclude = [
      ...(ch?.traits || []).map((t) => t.text),
      ...(ch?.profile?.coreTraits || []).map((t) => t.text),
      ...(ch?.appearance || []).filter((x) => x.kind !== "group" && x.kind !== "affiliation").map((x) => x.text),
    ];
    return F.orgView({
      description,
      items: (ch?.appearance || []).filter((x) => x.persistence !== "temporary"),
      held: ch?.heldFacts || [],
      ok,
      exclude,
    });
  }
  function infoOf(ch, description = "") {
    const F = window.ZetaFacts;
    const parsed = F ? F.parseFacts(description) : {};
    const g = Core.guardFor && view.analysis ? Core.guardFor(view.analysis) : null; // 가문·소속 귀속 검증 (다른 인물 이름·일반 단어 제외)
    const app = Core.splitAppearanceList ? Core.splitAppearanceList(ch.appearance || [], g).list : ch.appearance || [],
      perm = app.filter((x) => x.persistence !== "temporary"); // 화면에서도 항목별 값만 (저장 데이터는 그대로)
    const same = (a, b) => (F ? F.similar(a, b) : a === b);
    const facts = [],
      conflicts = [],
      sources = [];
    const fmt = (kind, v) => (F?.formatValue ? F.formatValue(kind, v) : v); // 단위 표기 통일 (표시 전용)
    for (const [kind, label] of FACT_ROWS) {
      const chat =
        kind === "family"
          ? []
          : perm.filter((x) => x.kind === kind && x.source !== "profile").map((x) => fmt(kind, x.text)); // 가문은 제작자 기본 프로필 값만 (대화·AI 값 사용 안 함)
      const prof =
        kind === "family"
          ? []
          : perm.filter((x) => x.kind === kind && x.source === "profile").map((x) => fmt(kind, x.text)); // 가문: 저장된 값 대신 제작자 프로필 원문 파싱만
      const sp = parsed[kind] ? Core.splitFact(kind, parsed[kind]) : null; // 제작자 프로필 값도 값만 (원문 불변)
      let setting = prof[0] || fmt(kind, sp ? sp.value || "" : parsed[kind] || "");
      if (setting && g && Core.guardReason(kind, setting, g, { source: "profile" })) setting = ""; // 제작자 프로필 값도 다른 인물 이름·일반 단어면 표시하지 않음
      const vals = chat.length ? chat : setting ? [setting] : [];
      if (!vals.length) continue;
      const cur = kind === "kin" ? vals.slice(0, 2).join(", ") : vals[vals.length - 1];
      facts.push({ label, value: cur, wide: kind === "kin" || cur.length > 14 });
      sources.push({ label, value: cur, from: chat.length ? "대화" : "기본 프로필" });
      if (chat.length && setting && !same(chat[chat.length - 1], setting) && kind !== "kin")
        conflicts.push({ label, setting, chat: chat[chat.length - 1] });
    }
    {
      // 소속 및 역할: 인물 목록 부제와 같은 단일 경로(ZetaFacts.orgView). 대화/AI 항목 + 제작자 프로필 + 보류된 역할을 합쳐 소속별로 역할을 묶음
      const ov = infoOrgView(ch, description, g);
      if (ov.orgs.length || ov.roleOnly.length) {
        const value = F.orgLine(ov);
        const cover = (t) =>
          ov.orgs.some((o) => same(o.group, t) || o.roles.some((r) => same(r, t))) ||
          ov.roleOnly.some((r) => same(r.text, t));
        for (let k = facts.length - 1; k >= 0; k--)
          if (["소속", "직위", "직업"].includes(facts[k].label) && cover(facts[k].value)) {
            const [rm] = facts.splice(k, 1);
            const si = sources.findIndex((x) => x.label === rm.label && x.value === rm.value);
            if (si >= 0) sources.splice(si, 1);
          } // 같은 소속·역할을 여러 칸에 반복 표시하지 않음
        const at =
          facts.findIndex((f) => f.label === "직업") + 1 ||
          facts.findIndex((f) => f.label === "직위") + 1 ||
          facts.findIndex((f) => f.label === "가문") + 1 ||
          facts.length;
        facts.splice(at, 0, { label: "소속 및 역할", value, wide: value.length > 14 }); // 다른 항목과 같은 규칙(긴 값만 한 줄 전체)
        sources.push({
          label: "소속 및 역할",
          value,
          from: ov.orgs.concat(ov.roleOnly).some((x) => x.source === "chat") ? "대화" : "기본 프로필",
        });
      }
    }
    const looks = [];
    for (const k of LOOK_KINDS) for (const x of perm) if (x.kind === k && !looks.includes(x.text)) looks.push(x.text);
    for (const [pk, kind] of Object.entries(PARSED_LOOK))
      if (parsed[pk] && !perm.some((x) => x.kind === kind) && !looks.some((t) => same(t, parsed[pk])))
        looks.push(parsed[pk]); // 대화에 없을 때만 기본 프로필 외모 사용
    for (const k of ["age", "height", "weight", "gender"]) {
      const r = parsed[k] ? Core.splitFact(k, parsed[k]) : null;
      for (const ex of r?.extras || []) if (!looks.some((t) => same(t, ex.text))) looks.push(ex.text);
    }
    // 제작자 프로필 원문에서 규칙으로 분리한 항목(원문은 그대로, AI 대화 분석과 별도). 외형은 대화에 같은 종류가 없을 때만 외모 줄에 반영
    const sec = F?.parseSections
      ? F.parseSections(description, { names: (view.analysis?.characters || []).map((c) => c.name) })
      : null;
    const SEC_KIND = { hair: "hair_color", eyes: "eyes", skin: "skin" };
    if (sec)
      for (const x of sec.looks) {
        const lk = SEC_KIND[x.kind];
        if (x.kind === "body") continue;
        if (lk && perm.some((y) => y.kind === lk)) continue;
        if (!looks.some((t) => same(t, x.text))) {
          looks.push(x.text);
          sources.push({ label: "외모", value: x.text, from: "기본 프로필(자동 분리)" });
        }
      }
    const setting = sec
      ? {
          tagline: sec.tagline,
          aliases: sec.aliases,
          likes: sec.likes,
          dislikes: sec.dislikes,
          personality: sec.personality,
          relations: sec.relations.filter((r) => r.target),
          relationNotes: sec.relations.filter((r) => !r.target).map((r) => r.text),
          unsorted: sec.unsorted,
        }
      : null;
    const temp = [];
    for (const x of app.filter((y) => y.persistence === "temporary").slice(-2))
      if (!temp.includes(x.text)) temp.push(x.text);
    return { facts, looks: looks.slice(0, 8), temp, conflicts, sources, setting };
  }

  // 기본 화면(순서 고정): 외형 및 기본 정보 → 성격 및 특징 → 대표 행동(≤2) → 현재 상태 → [상세 정보 및 근거]. 요약·근거·이전 기록은 접힌 상세 안에 (데이터는 그대로)
  function renderCharacterAnalysis(container, ch, description = "") {
    const dp = Core.displayProfile(ch);
    const info = infoOf(ch, description);
    const sim = window.ZetaFacts?.similar || (() => false);
    const actions = (dp.state ? dp.actionsPool.filter((a) => !sim(a.text, dp.state)) : dp.actionsPool).slice(0, 2); // 풀에서 현재 상태와 겹치는 것을 빼고 2개 채움
    const title = (t) => container.append(el("p", "profile-meta sec-title", t));
    const hasInfo = info.facts.length || info.looks.length || info.temp.length;
    const st = info.setting,
      hasSetting =
        !!st &&
        !!(
          st.tagline ||
          st.aliases.length ||
          st.likes.length ||
          st.dislikes.length ||
          st.personality.length ||
          st.relations.length ||
          st.relationNotes.length
        );
    const hasAny =
      hasInfo || hasSetting || dp.traits.length || actions.length || dp.state || ch.conflicts.length || dp.summary;
    if (!hasAny) {
      container.append(el("p", "profile-empty", "아직 파악할 만큼 대화가 쌓이지 않았어요."));
      const ev = evidenceNode(ch.evidence, "등장한 메시지");
      if (ev) container.append(ev);
      return;
    }
    if (hasInfo) {
      title("외형 및 기본 정보");
      // 짧은 정보는 2열 그리드("라벨: 값"), 긴 값(가족 관계 등)은 한 줄 전체 사용
      if (info.facts.length) {
        const grid = el("div", "info-grid");
        for (const f of info.facts) {
          const it = el("span", `info-item${f.wide ? " is-wide" : ""}`);
          it.append(el("span", "info-k", f.label), el("span", "info-v", f.value));
          grid.append(it);
        }
        container.append(grid);
      }
      if (info.looks.length) {
        const p = el("p", "info-looks");
        p.append(el("span", "info-k", "외모"), el("span", "info-v", info.looks.join(", ")));
        container.append(p);
      }
      if (info.temp.length) {
        const p = el("p", "info-temp");
        p.append(el("span", "info-k", "이번 장면"), el("span", "info-v", info.temp.join(", ")));
        container.append(p);
      }
    }
    if (dp.traits.length) {
      title("성격 및 특징");
      const ul = el("ul", "plain-list kw-list");
      for (const t of dp.traits) ul.append(el("li", "", t.text));
      container.append(ul);
    }
    if (actions.length) {
      title("대표 행동");
      const ul = el("ul", "plain-list bullet-list");
      for (const a of actions) ul.append(el("li", "", a.text));
      container.append(ul);
    }
    if (dp.state) {
      title("현재 상태");
      const stp = el("p", "state-text", dp.state);
      if (ch.currentState?.needsReview) stp.append(reviewTag());
      container.append(stp);
    }
    if (hasSetting) {
      // 제작자 기본 프로필에서 분리한 항목: 대화 분석(AI)과 구분해 접어 둠. 원문 전체는 '제작자 기본 프로필'에 그대로
      const d = el("details", "evidence profile-parsed");
      d.append(el("summary", "", "제작자 설정에서 분리한 정보"));
      const row = (k, v) => {
        const p = el("p", "info-looks");
        p.append(el("span", "info-k", k), el("span", "info-v", v));
        d.append(p);
      };
      if (st.tagline) row("소개 문구", st.tagline);
      if (st.aliases.length) row("별칭", st.aliases.join(", "));
      if (st.personality.length) row("성격(설정)", st.personality.join(", "));
      if (st.likes.length) row("좋아하는 것", st.likes.join(", "));
      if (st.dislikes.length) row("싫어하는 것", st.dislikes.join(", "));
      for (const r of st.relations) row(`관계: ${r.target}`, r.text);
      for (const t of st.relationNotes) row("관계", t);
      d.append(el("p", "profile-meta", "원문은 '제작자 기본 프로필'에 그대로 있어요."));
      container.append(d);
    }
    if (st?.unsorted.length) {
      const p = el("p", "profile-meta dev-only", `분류하지 않은 조각: ${st.unsorted.map((x) => x.text).join(" / ")}`);
      container.append(p);
    }

    // --- 자세히 (접힘) ---
    const hasDetail =
      dp.summary ||
      info.sources.length ||
      ch.traits.length ||
      ch.observedActions.length ||
      ch.currentState ||
      ch.stateHistory.length ||
      ch.conflicts.length ||
      hasIdentityDetail(ch);
    if (!hasDetail) return;
    const det = el("details", "evidence profile-detail dev-only"); // 일반 화면 숨김, 개발자 정보 표시 시에만 (데이터는 그대로)
    det.append(el("summary", "", "상세 정보 및 근거"));
    const section = (title) => {
      det.append(el("p", "profile-meta", title));
    };
    const list = (items) => {
      const ul = el("ul", "evidence-list");
      for (const t of items) ul.append(el("li", "", t));
      det.append(ul);
    };
    if (dp.summary) {
      section("인물 요약");
      det.append(el("p", "", dp.summary));
    } // 기본 화면과 중복돼 접어 둠
    if (info.sources.length) {
      section("기본 정보 출처");
      list(info.sources.map((x) => `${x.label}: ${x.value} · ${x.from}`));
    }
    if (info.conflicts.length) {
      section("기본 프로필과 대화 내용이 달라요");
      list(info.conflicts.map((x) => `${x.label} — 기본 프로필 ${x.setting} / 대화 ${x.chat} (화면엔 대화 내용 표시)`));
    }
    if (ch.traits.length || (ch.profile?.coreTraits || []).some((t) => t.evidence?.length)) {
      section("특징 근거");
      if (ch.profile?.coreTraits?.length)
        for (const t of ch.profile.coreTraits) {
          const ev = evidenceNode(t.evidence, `“${snippet(t.text, 24)}”`);
          if (ev) det.append(ev);
        }
      if (ch.traits.length) {
        const ul = el("ul", "evidence-list");
        for (const t of ch.traits)
          ul.append(
            el("li", "", (t.basis === "inferred" ? `${t.text} · 추정` : t.text) + (t.needsReview ? " · 확인 필요" : ""))
          );
        const d = el("details", "evidence");
        d.append(el("summary", "", `개별 관찰 ${ch.traits.length}개`));
        d.append(ul);
        const ev = evidenceNode(
          ch.traits.flatMap((t) => t.evidence),
          "관련 대화"
        );
        if (ev) d.append(ev);
        det.append(d);
      }
    }
    if (ch.observedActions.length || (ch.profile?.keyActions || []).some((t) => t.evidence?.length)) {
      section("행동 근거");
      if (ch.profile?.keyActions?.length)
        for (const t of ch.profile.keyActions) {
          const ev = evidenceNode(t.evidence, `“${snippet(t.text, 24)}”`);
          if (ev) det.append(ev);
        }
      if (ch.observedActions.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `관찰된 행동 ${ch.observedActions.length}개`));
        const ul = el("ul", "evidence-list");
        for (const a of ch.observedActions.slice().reverse()) ul.append(el("li", "", a.text));
        d.append(ul);
        const ev = evidenceNode(
          ch.observedActions.flatMap((a) => a.evidence),
          "관련 대화"
        );
        if (ev) d.append(ev);
        det.append(d);
      }
    }
    if (ch.currentState) {
      section("현재 상태 근거");
      const ev = evidenceNode(ch.currentState.evidence, "상태 근거");
      if (ev) det.append(ev);
    }
    if (ch.stateHistory.length) {
      section("이전 상태");
      const ul = el("ul", "evidence-list");
      for (const h of ch.stateHistory.slice().reverse()) ul.append(el("li", "", h.text));
      det.append(ul);
    }
    renderIdentityDetail(det, ch, section);
    if (ch.conflicts.length) {
      section(`다른 해석 ${ch.conflicts.length}건`);
      const ul = el("ul", "evidence-list");
      for (const c of ch.conflicts) ul.append(el("li", "", c.text));
      det.append(ul);
    }
    container.append(det);
  }

  // true 반환 = 분석 그림 (characters.js는 기본 안내 문구 생략)
  function fillCharacterAnalysis(section, rec) {
    const ch = analysisCharFor(rec);
    if (!ch) return false;
    section.querySelectorAll(".profile-empty").forEach((n) => n.remove());
    renderCharacterAnalysis(section, ch, rec.originalProfile?.description || "");
    return true;
  }

  // 수집 기록 없지만 대화 분석에서 확인된 인물 (사용자 포함)
  function appendExtraCards(panel, recs) {
    const chars = view.analysis?.characters || [];
    const matched = new Set(recs.map((r) => analysisCharFor(r)?.id).filter(Boolean));
    const extra = chars.filter(
      (c) =>
        !c.unlinked && !matched.has(c.id) && !recs.some((r) => r.id === c.id || nameKey(r.name) === nameKey(c.name))
    );
    if (!extra.length) return;
    for (const ch of extra) {
      // 목록과 같은 구조(한 줄 + 펼침 본문). 수집된 기본 프로필이 없는 인물이라 정렬에서 '없음' 그룹
      const card = el("article", `char-card${ch.isUser ? " is-user" : ""}`);
      card.dataset.charId = ch.id;
      card.dataset.hasProfile = "0";
      const row = el("button", "char-row");
      row.type = "button";
      row.append(avatarWithImage(displayNameOf(ch), userImageFor(ch.name, ch.isUser)));
      const titles = el("span", "char-titles"),
        line = el("span", "char-line");
      line.append(el("span", "char-name", displayNameOf(ch)));
      const chips = el("span", "chip-row");
      chips.append(el("span", "count-chip role-chip", ch.isUser ? "나(사용자)" : "프로필 없음"));
      line.append(chips);
      titles.append(line);
      row.append(titles, el("span", "char-chev"));
      const body = el("div", "char-body");
      const sec = el("section", "profile-section profile-analysis");
      renderCharacterAnalysis(sec, ch);
      body.append(sec);
      card.append(row, body);
      decorateCard(card, ch);
      window.ZetaCharacters?.wireAccordion?.(card, ch.id);
      panel.append(card);
    }
  }

  Object.assign(S.ui, {
    analysisCharFor,
    appendExtraCards,
    canonName,
    decorateCard,
    dedupeRecs,
    dispName,
    displayNameOf,
    fillCharacterAnalysis,
    findChar,
    isKeyChar,
    mountFilter,
    roleInfo,
    roleOfName,
    roleTabsOn,
  });
})();
