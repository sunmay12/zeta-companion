// characterView.js — 등장인물 탭 화면: 요약·카드·아코디언, 저장된 정보 표시, 공개 객체 ZetaCharacters
// characters.js에서 이동(코드 변경 없음). 앞 파일(profileCollect) 필요
(() => {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  if (typeof module !== "undefined" && module.exports) {
    require("./profileCollect.js"); // Node: 앞 파일 먼저
  }
  const { $panel, abort, collect, collectChatProfile, isBusy, view } = S.chars;

  // ---------- 상단 상태줄에도 한 줄 ----------
  function summaryOf() {
    const run = view.run;
    if (isBusy())
      return {
        kind: "busy",
        label: "수집 중",
        detail: `${run.index}/${run.total}${run.current ? ` · ${run.current}` : ""}`,
      };
    const room = view.room;
    const recs = (room?.order || []).map((id) => room.characters[id]).filter(Boolean);
    if (!recs.length)
      return { kind: run?.fatal ? "error" : "idle", label: run?.fatal ? "수집 실패" : "수집 전", detail: "" };
    // 프로필 수집 대상(제타가 프로필 제공)만 수집 상태에 반영. 조연(unavailable)·확인불가(unknown)는 실패 아님
    const rel = recs.filter(
      (r) =>
        r.profileStatus !== "unavailable" && r.profileStatus !== "unknown" && r.collection?.status !== "not_available"
    );
    if (!rel.length)
      return { kind: "ok", label: "수집 완료", detail: `프로필 제공 인물 없음 · 등장인물 ${recs.length}명 등록` };
    const ok = rel.filter((r) => r.collection?.status === "ok").length;
    const failed = rel.filter((r) => r.collection?.status === "failed").length;
    const extra = recs.length - rel.length ? ` · 조연 등 ${recs.length - rel.length}명은 프로필 없음` : "";
    if (ok === rel.length) return { kind: "ok", label: "수집 완료", detail: `${ok}명${extra}` };
    if (ok > 0) return { kind: "warn", label: "일부 수집 실패", detail: `${ok}/${rel.length}명 완료${extra}` };
    if (failed > 0 || run?.fatal) return { kind: "error", label: "수집 실패", detail: "" };
    return { kind: "idle", label: "수집 전", detail: "" };
  }

  function reportToHeader(run) {
    const s = summaryOf();
    const kind = s.kind === "ok" ? "ok" : s.kind === "error" || s.kind === "warn" ? "error" : "";
    const tail =
      s.kind === "ok"
        ? " 인물 프로필도 가져왔어요."
        : s.kind === "warn"
          ? " 일부 인물 프로필은 가져오지 못했어요."
          : s.kind === "error"
            ? " 인물 프로필은 가져오지 못했어요."
            : "";
    setStatus(`대화 ${run.conversationSize}개를 불러왔어요.${tail}`, kind);
  }

  // ---------- 화면 ----------
  function safeHttps(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  }

  function avatarNode(rec) {
    const wrap = el("div", "avatar", (rec.name || "?").charAt(0));
    const url = safeHttps(rec.profileImage);
    if (url) {
      const img = document.createElement("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", () => wrap.replaceChildren(img));
      img.src = url;
    }
    return wrap;
  }

  function formatWhen(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  // 긴 설명: 일정 길이 넘으면 접어 두고 '더 보기'
  function longText(text) {
    const wrap = el("div", "desc-wrap");
    const p = el("p", "profile-desc", text);
    wrap.append(p);
    if (text.length > 140 || text.split("\n").length > 4) {
      p.classList.add("is-clamped");
      const more = el("button", "link-btn", "더 보기");
      more.type = "button";
      more.setAttribute("aria-expanded", "false");
      more.addEventListener("click", () => {
        const open = p.classList.toggle("is-clamped") === false;
        more.textContent = open ? "접기" : "더 보기";
        more.setAttribute("aria-expanded", String(open));
      });
      wrap.append(more);
    }
    return wrap;
  }

  function characterCard(rec, run) {
    // 친구 목록식 한 줄(이미지·이름·분류 태그·지위) + 클릭하면 바로 아래 펼쳐지는 본문
    const card = el("article", `char-card${rec.isUser ? " is-user" : ""}`);
    card.dataset.charId = rec.id;
    card.dataset.hasProfile = rec.originalProfile?.description ? "1" : "0"; // 제작자 프로필 유무(정렬에는 사용 안 함)
    const row = el("button", "char-row");
    row.type = "button";
    row.append(avatarNode(rec));
    const titles = el("span", "char-titles");
    const line = el("span", "char-line");
    line.append(el("span", "char-name", rec.name));
    const status = rec.collection?.status;
    const noProfile = rec.profileStatus === "unavailable" && !rec.originalProfile;
    const unknownProfile = rec.profileStatus === "unknown" && !rec.originalProfile;
    const active = run && !run.finished && run.current === rec.name;
    // 내부 상태(6상태)는 그대로 유지, 화면엔 사용자에게 의미 있는 것만: 못 가져옴·조연·진행 중
    const state = rec.collection?.state || "PENDING";
    const failedState = state === "NOT_FOUND" || state === "ACCESS_FAILED" || state === "EXTRACTION_FAILED";
    let chipText = "프로필 수집 완료",
      chipKind = "ok",
      showChip = false; // 정상은 칩 숨김(개발자 정보에만)
    if (state === "NOT_AVAILABLE") {
      chipText = rec.isUser ? "선택된 프로필 없음" : "프로필 없음";
      chipKind = "support";
      showChip = !rec.isUser;
    } else if (failedState) {
      chipText = "프로필을 못 가져왔어요";
      chipKind = "error";
      showChip = true;
    } else if (state === "PENDING") {
      chipText = "프로필 대기 중";
      chipKind = "idle";
      showChip = false;
    }
    if (noProfile) {
      chipText = "프로필 없음";
      chipKind = "support";
      showChip = true;
    } // 주연/조연 분류와 구분: 제타 기본 프로필이 없다는 뜻
    else if (unknownProfile) {
      chipText = "프로필 확인 필요";
      chipKind = "idle";
      showChip = true;
    }
    if (active) {
      chipText = "불러오는 중";
      chipKind = "busy";
      showChip = true;
    }
    // 헤더: 이름 · 분류(주연/조연, decorateCard가 채움) · 지위. 수집 상태 칩은 접힌 '기본 프로필' 제목줄로 이동
    const chipRow = el("span", "chip-row");
    if (rec.isUser) chipRow.append(el("span", "count-chip role-chip", "나(사용자)"));
    line.append(chipRow);
    titles.append(line);
    const statusChip = el("span", `status-chip is-${chipKind}${showChip ? "" : " dev-only"}`, chipText);
    row.append(titles, el("span", "char-chev"));
    card.append(row);
    const body = el("div", "char-body");
    card.append(body);

    // --- 기본 프로필 (제타에 적힌 설정) ---
    const original = el("details", "profile-section profile-original"); // 제작자가 준 원본: AI 분석과 분리, 기본은 접힘
    const osum = el("summary", "profile-btn", "제작자 기본 프로필"); // 버튼 모양(대사 횟수 문구 없음)
    osum.append(statusChip); // 정상일 땐 dev-only(숨김), 문제가 있을 때만 접힌 제목줄에 보임
    original.append(osum);
    if (rec.originalProfile?.description) {
      original.append(longText(rec.originalProfile.description));
      const when = formatWhen(rec.originalProfile.extractedAt);
      if (when) original.append(el("p", "profile-meta dev-only", `수집: ${when}`));
    } else {
      original.append(
        el(
          "p",
          "profile-empty",
          noProfile
            ? "제타에 등록된 기본 프로필이 없는 인물이에요."
            : unknownProfile
              ? "어떤 프로필인지 확실하지 않아 가져오지 않았어요."
              : state === "NOT_AVAILABLE"
                ? rec.isUser
                  ? "제타에서 고른 대화 프로필이 없어요."
                  : "제타에 등록된 기본 프로필이 없는 인물이에요."
                : failedState
                  ? "아직 가져오지 못했어요. 위의 '프로필 다시 가져오기'로 다시 시도해 보세요."
                  : "아직 가져오지 않았어요."
        )
      );
    }
    const shownErr = rec.collection?.refreshError || (failedState ? rec.collection?.error : null);
    if (shownErr) {
      if (rec.originalProfile)
        original.append(el("p", "profile-error", "최근 갱신에 실패했어요. 이전 정보는 그대로예요."));
      original.append(el("p", "profile-error dev-only", shownErr.message));
    }

    // --- AI가 파악한 모습 (기본 프로필과 분리하되 같은 카드 안에서 이어서 표시) ---
    const analysis = el("section", "profile-section profile-analysis");
    const filled = window.ZetaAnalysis ? window.ZetaAnalysis.fillCharacterAnalysis(analysis, rec) : false;
    if (!filled) {
      const a = rec.conversationAnalysis || {};
      const hasAnalysis = ["traits", "observedActions", "currentState"].some((k) => a[k]?.length);
      if (hasAnalysis) {
        for (const [key, title] of [
          ["traits", "성격·특징"],
          ["observedActions", "주요 행동"],
          ["currentState", "현재 상태"],
        ]) {
          if (!a[key]?.length) continue;
          analysis.append(el("p", "profile-meta", title));
          const chips = el("div", "chips");
          for (const t of a[key]) chips.append(el("span", "chip", String(t)));
          analysis.append(chips);
        }
      } else {
        analysis.append(el("p", "profile-empty", "대화를 AI로 분석하면 성격과 행동이 여기에 정리돼요."));
      }
    }
    original.open = !filled; // AI 분석 전엔 펼쳐서 보여주고, 분석되면 접음
    body.append(analysis, original); // 기본 프로필은 항상 맨 아래
    if (window.ZetaAnalysis?.decorateCard) window.ZetaAnalysis.decorateCard(card, rec);
    wireAccordion(card, rec.id);
    return card;
  }

  // ---------- 아코디언: 한 번에 한 인물만 펼침 / 같은 인물 다시 누르면 접힘 / 누른 줄의 화면 위치 유지 ----------
  const scrollerOf = (node) => {
    for (let n = node.parentElement; n; n = n.parentElement) {
      const o = getComputedStyle(n).overflowY;
      if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return n;
    }
    return document.scrollingElement || document.documentElement;
  };
  function setOpen(card, on) {
    const row = card.querySelector(".char-row"),
      body = card.querySelector(".char-body");
    if (!row || !body) return;
    body.hidden = !on;
    row.setAttribute("aria-expanded", String(on));
    card.classList.toggle("is-open", on);
  }
  function wireAccordion(card, id) {
    const row = card.querySelector(".char-row");
    if (!row) return;
    setOpen(card, view.openId === id);
    row.addEventListener("click", () => {
      const scroller = scrollerOf(card),
        before = row.getBoundingClientRect().top;
      const opening = view.openId !== id;
      if (view.openId && view.openId !== id)
        for (const c of document.querySelectorAll(".char-card.is-open")) if (c !== card) setOpen(c, false);
      view.openId = opening ? id : null;
      setOpen(card, opening);
      const delta = row.getBoundingClientRect().top - before; // 위쪽 항목이 접히면 내용이 당겨져 올라오므로 보정
      if (delta) scroller.scrollTop += delta;
    });
  }

  // 주인공(나) 카드용: room.userProfile → 일반 카드와 같은 모양의 보기용 객체 (저장 데이터는 그대로, 분석은 analysisUi가 이름으로 연결)
  function userRecOf(room) {
    const up = room?.userProfile;
    if (!up?.name || !(up.image || up.originalProfile || up.collection)) return null;
    return {
      id: `user:${up.nameKey || up.name}`,
      name: up.name,
      isUser: true,
      profileStatus: "available",
      profileImage: up.image || up.originalProfile?.image || null,
      imageKey: up.imageKey || null,
      originalProfile: up.originalProfile || null,
      conversationAnalysis: {},
      messageCount: 0,
      collection: up.collection,
    };
  }

  function render() {
    const panel = $panel();
    if (!panel) return;
    const room = view.room;
    const userRec = userRecOf(room);
    const hasData = !!room && (room.order.length > 0 || !!userRec);
    const real = hasData || isBusy() || !!view.run?.fatal || !!view.storageError;
    const wasReal = view.realMode;
    view.realMode = real;

    if (!real) {
      if (wasReal) panel.replaceChildren(); // 실제 데이터 없는 방 → 비움 (시작 안내는 sidepanel이 표시)
      updateNotice();
      return;
    }

    const refocus = document.activeElement?.id === "char-search"; // 다시 그려도 검색 입력 유지
    panel.replaceChildren();
    const run = view.run;
    const s = summaryOf();

    // 상태줄 + 버튼: 사용자에겐 인물 수 / 진행 중 / 문제 있을 때만 알림. 상세 상태는 개발자 정보
    const bar = el("div", "collect-bar");
    const left = el("div", "collect-status");
    const total = room?.order?.length || 0;
    left.append(el("span", "collect-count", total ? `등장인물 ${total}명` : "등장인물"));
    const noisy = s.kind === "busy" || s.kind === "warn" || s.kind === "error";
    const friendly =
      s.kind === "busy"
        ? { label: "프로필 불러오는 중", kind: "busy" }
        : s.kind === "warn"
          ? { label: "일부 프로필 못 가져옴", kind: "warn" }
          : s.kind === "error"
            ? { label: "프로필 못 가져옴", kind: "error" }
            : null;
    if (friendly) left.append(el("span", `status-chip is-${friendly.kind}`, friendly.label));
    if (s.kind === "busy" && s.detail) left.append(el("span", "collect-detail", s.detail));
    left.append(el("span", `status-chip is-${s.kind} dev-only`, s.label));
    if (s.detail && !noisy) left.append(el("span", "collect-detail dev-only", s.detail));
    bar.append(left);
    const actions = el("div", "collect-actions");
    if (isBusy()) {
      const stop = el("button", "btn btn-ghost btn-small", run.abort ? "중단 중…" : "중단");
      stop.type = "button";
      stop.disabled = !!run.abort;
      stop.addEventListener("click", abort);
      actions.append(stop);
    } else {
      const again = el("button", "btn btn-ghost btn-small", "프로필 다시 가져오기");
      again.type = "button";
      again.addEventListener("click", () => recollect(again));
      actions.append(again);
    }
    bar.append(actions);
    panel.append(bar);

    // 알림들
    if (view.storageError)
      panel.append(el("div", "collect-note is-error", `저장된 정보를 읽지 못했어요. (${view.storageError})`));
    if (run?.fatal) {
      const note = el("div", "collect-note is-error", run.fatal.message);
      if (run.fatal.detail?.titles?.length)
        note.append(
          el("span", "collect-note-detail dev-only", ` (열려 있는 제목: ${run.fatal.detail.titles.join(", ")})`)
        );
      panel.append(note);
    }
    if (run?.message && !run.fatal) panel.append(el("div", "collect-note", run.message));

    // 주인공(나) 카드: 맨 위. 일반 인물/'그 밖의 인물'과 중복 생성 안 함 (아래 appendExtraCards에 함께 넘겨 제외)
    if (userRec) panel.append(characterCard(userRec, run));

    // 캐릭터 카드
    const allRecs = (room?.order || []).map((id) => room.characters[id]).filter(Boolean);
    const recs = window.ZetaAnalysis?.dedupeRecs ? window.ZetaAnalysis.dedupeRecs(allRecs) : allRecs; // 통합된 인물(대공=에드워드)은 카드 1개
    recs.forEach((rec) => panel.append(characterCard(rec, run))); // 순서는 아래 sortCards가 정함

    // 4단계: 수집 기록 없지만 대화 분석에서 확인된 인물 (사용자 등)
    if (window.ZetaAnalysis) window.ZetaAnalysis.appendExtraCards(panel, userRec ? [...allRecs, userRec] : allRecs);

    sortCards(panel);

    // 검색창 + 전체/주연/조연 탭 (카드는 숨김/표시만)
    if (window.ZetaAnalysis?.mountFilter) {
      const input = window.ZetaAnalysis.mountFilter(panel);
      if (refocus && input) {
        input.focus();
        const n = input.value.length;
        try {
          input.setSelectionRange(n, n);
        } catch {
          /* search 입력 일부 환경 미지원 */
        }
      }
    }

    // 이름 모르는 말풍선은 인물화 불가 → 개수만 안내
    if (view.unnamed > 0)
      panel.append(
        el("div", "collect-note", `이름이 보이지 않는 말풍선 ${view.unnamed}개는 인물 목록에 넣지 않았어요.`)
      );
    // 상단 인물 수 = 실제 표시된 카드 수 (주인공·그 밖의 인물 포함, 메인 '등장인물' 현황과 동일)
    const cnt = panel.querySelector(".collect-count");
    const shown = panel.querySelectorAll(".char-card").length;
    if (cnt && shown) cnt.textContent = `등장인물 ${shown}명`;
    updateNotice();
  }

  // 정렬: 나(주연) → 주연 → 조연. 프로필 유무·AI 분석 여부와 무관, 같은 그룹은 처음 등장한 순서 유지 (사용자 지정 분류 반영)
  function sortCards(panel) {
    const cards = [...panel.querySelectorAll(".char-card")];
    const group = (c) => (c.dataset.role === "main" ? 0 : 1);
    cards
      .map((c, i) => ({ c, i, k: [c.classList.contains("is-user") ? 0 : 1, group(c)] }))
      .sort((x, y) => x.k[0] - y.k[0] || x.k[1] - y.k[1] || x.i - y.i)
      .forEach(({ c }) => panel.append(c));
  }

  function updateNotice() {
    if (typeof refreshNotice === "function") refreshNotice();
  }

  async function recollect(button) {
    const conv = state.conversation;
    if (!conv) {
      setStatus("먼저 '대화 불러오기'를 눌러 주세요.", "error");
      return;
    }
    button.disabled = true;
    await collect(conv, { force: true });
  }

  // ---------- 저장된 정보 표시 (패널을 열었을 때 / 탭·방이 바뀔 때) ----------
  let refreshTimer = null;
  async function refreshFromStorage() {
    if (isBusy()) return;
    let tab = null;
    try {
      tab = await getActiveTab();
    } catch {
      /* 탭 못 읽으면 임시 화면 */
    }
    const roomId = tab && isZetaUrl(tab.url) ? ZetaStore.roomIdFromUrl(tab.url) : null;
    if (roomId !== view.roomId) {
      view.run = null;
      view.unnamed = 0;
    } // 다른 방: 이전 방 진행 결과/안내 비움
    view.roomId = roomId;
    view.storageError = null;
    if (!roomId) {
      view.room = null;
    } else {
      try {
        view.room = await ZetaStore.loadRoom(roomId);
      } catch (err) {
        view.room = null;
        view.storageError = err.message;
      }
    }
    render();
  }
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshFromStorage, 120);
  };

  window.ZetaCharacters = {
    collect,
    collectChatProfile,
    isBusy,
    isReal: () => view.realMode,
    refresh: refreshFromStorage,
    rerender: render, // 4단계: 분석 결과 바뀌면 analysisUi.js가 호출
    wireAccordion,
    _view: view, // 디버깅/테스트용 (읽기 전용)
  };

  document.addEventListener("DOMContentLoaded", () => {
    refreshFromStorage();
    try {
      chrome.tabs.onActivated.addListener(scheduleRefresh);
      chrome.tabs.onUpdated.addListener((_id, info) => {
        if (info.url) scheduleRefresh();
      });
    } catch {
      /* 탭 이벤트 불가 → 수동 새로고침만 */
    }
  });

  Object.assign(S.chars, {
    render,
    reportToHeader,
  });
})();
