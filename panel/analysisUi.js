// analysisUi.js — AI 분석 화면: 설정/동의, 상태줄, 스토리·관계도 탭, 등장인물 탭 분석 영역
// 분석 로직 없음 (analysisService 호출 + 저장 결과 렌더). 전부 textContent → AI 응답 HTML 실행 방지
// 의존: sidepanel.js(el, renderStory, renderRelations, MOCK_DATA, setStatus, getActiveTab, isZetaUrl), storage.js(ZetaStore), aiStore/analysisCore/analysisService/modelAdapter/geminiProvider/aiConfig

(() => {
  "use strict";

  const Core = window.AnalysisCore;
  const view = {
    roomId: null,
    status: null,
    conv: null,
    analysis: null,
    error: null,
    userProfile: null,
    charImages: new Map(),
    storyReal: false,
    relReal: false,
    settings: null,
    roles: {},
    lines: new Map(),
    roleTabs: {},
    query: "",
  };
  let service = null;

  const $ = (id) => document.getElementById(id);
  const nameKey = (s) => Core.nameKey(s);

  // ---------- 서비스 조립 (여기서만 구체 클래스들을 연결) ----------
  async function getProfiles(roomId) {
    try {
      const room = await ZetaStore.loadRoom(roomId);
      const list = Object.values(room.characters)
        .filter((c) => c.originalProfile?.description)
        .map((c) => ({ name: c.name, description: c.originalProfile.description }));
      const up = room.userProfile; // 주인공 설명도 분석에 전달 (이미 같은 이름이 있으면 중복 추가 안 함)
      if (up?.name && up.originalProfile?.description && !list.some((p) => nameKey(p.name) === nameKey(up.name)))
        list.push({ name: up.name, description: up.originalProfile.description });
      return list;
    } catch {
      return [];
    }
  }

  let lastRefreshAt = 0,
    trailingRefresh = null,
    analyzingSince = 0;
  function buildService() {
    return window.AnalysisService.createService({
      store: window.AiStore,
      core: Core,
      adapter: window.ModelAdapter,
      config: window.ZetaAIConfig,
      getProfiles,
      onChange: (roomId, st) => {
        // 분석 중 진행 알림은 1.5초에 한 번만 화면 갱신 (저장소 재조회 줄임), 상태가 바뀌는 순간은 즉시
        window.ZetaRoomJobs?.noteAi(
          roomId,
          st,
          roomId === view.roomId ? view.tabTitle : window.ZetaRoomJobs.titleOf(roomId)
        ); // 다른 방 작업도 기록 (표시는 roomJobs가 담당)
        if (roomId !== view.roomId) return;
        const wait = st?.state === "analyzing" ? 1500 - (Date.now() - lastRefreshAt) : 0;
        if (wait <= 0) {
          clearTimeout(trailingRefresh);
          trailingRefresh = null;
          lastRefreshAt = Date.now();
          refresh();
        } else if (!trailingRefresh)
          trailingRefresh = setTimeout(() => {
            trailingRefresh = null;
            lastRefreshAt = Date.now();
            refresh();
          }, wait);
      },
    });
  }

  async function currentRoomId() {
    try {
      const tab = await getActiveTab();
      const rid = tab && isZetaUrl(tab.url) ? ZetaStore.roomIdFromUrl(tab.url) : null;
      const J = window.ZetaRoomJobs;
      view.tabTitle = rid ? J?.titleOf(rid) || "" : ""; // 실제 채팅방 이름 (tab.title 은 사이트명이라 사용 안 함)
      if (rid)
        J?.ensureTitle(tab.id, rid, (t) => {
          if (view.roomId === rid || view.roomId == null) {
            view.tabTitle = t;
            renderRoomTitle();
          }
        });
      return rid;
    } catch {
      return null;
    }
  }

  // ---------- 상태 불러오기 + 다시 그리기 ----------
  let refreshing = false,
    again = false;
  async function refresh() {
    if (refreshing) {
      again = true;
      return;
    }
    refreshing = true;
    try {
      do {
        again = false;
        const roomId = await currentRoomId();
        if (roomId !== view.roomId) view.error = null;
        view.roomId = roomId;
        window.ZetaRoomJobs?.setCurrent(roomId); // 현재 방 기준으로 "다른 채팅방 작업" 갱신
        window.ZetaSnow?.setActive(!roomId); // 채팅방 밖일 때만 눈 효과
        view.settings = await window.AiStore.getSettings();
        if (roomId) {
          [view.conv, view.analysis, view.status] = await Promise.all([
            window.AiStore.loadConversation(roomId),
            window.AiStore.loadAnalysis(roomId),
            service.status(roomId),
          ]);
          if (view.status?.state === "analyzing") analyzingSince ||= Date.now();
          else analyzingSince = 0; // 시작 직후 연타가 곧바로 중단이 되지 않게
          view.userProfile = await loadUserProfile(roomId);
          view.charImages = await loadCharImages(roomId);
          view.roles = await window.AiStore.loadRoles(roomId); // 사용자 지정 주연/조연 (분석과 별도 저장)
          view.lines = new Map();
          for (const m of view.conv?.messages || [])
            if (m.type !== "narration" && m.speaker)
              view.lines.set(nameKey(m.speaker), (view.lines.get(nameKey(m.speaker)) || 0) + 1);
        } else {
          view.roles = {};
          view.lines = new Map();
          view.conv = view.analysis = null;
          view.status = null;
          view.userProfile = null;
          view.charImages = new Map();
        }
        view.roomsAnalyzed = await countAnalyzedRooms();
        renderAll();
      } while (again);
    } catch (err) {
      view.error = err?.message || "분석 데이터를 읽지 못했어요.";
      renderStatus();
    } finally {
      refreshing = false;
    }
  }

  // 분석한 대화 = 분석 결과가 저장된 전체 대화방 수 / 등장인물 = 현재 대화방 인물 카드 수 (실제 저장 데이터)
  let roomsCache = null;
  async function countAnalyzedRooms() {
    if (roomsCache != null && view.status?.state === "analyzing") return roomsCache; // 분석 중에는 전체 저장소를 다시 훑지 않음
    try {
      const all = await chrome.storage.local.get(null);
      let n = 0;
      for (const [k, v] of Object.entries(all || {}))
        if (k.startsWith("zc:analysis:") && v && ((v.characters || []).length || v.story?.summary)) n++;
      roomsCache = n;
      return n;
    } catch {
      return 0;
    }
  }
  // 분석 현황: 채팅방 밖 = 전체 대화방 기준(분석한 대화 수) / 채팅방 안 = 현재 방 기준(메시지·등장인물)
  function statsModel() {
    const inRoom = !!view.roomId;
    const cards = document.querySelectorAll("#panel-characters .char-card").length;
    if (!inRoom) return { a: { num: view.roomsAnalyzed || 0, label: "분석한 대화", sub: "전체 대화방 기준" }, b: null };
    const msgs = view.conv?.messages || [];
    const total = msgs.length;
    const done = msgs.filter((m) => m.analyzed).length;
    let a;
    if (state.loading) {
      const n = state.collectLoaded;
      a = { num: n == null ? "…" : n, label: "수집 중인 대화", sub: "현재 채팅방 · 불러오는 중" };
    } else if (!total) a = { num: 0, label: "수집한 대화", sub: "현재 채팅방 · 아직 불러오지 않았어요" };
    else if (done > 0)
      a = {
        num: done,
        label: "분석한 대화",
        sub: done < total ? `현재 채팅방 기준 · 전체 ${total}개 중` : "현재 채팅방 기준",
      };
    else a = { num: total, label: "수집한 대화", sub: "현재 채팅방 · 아직 분석 전이에요" };
    return { a, b: { num: cards, label: "등장인물", sub: "현재 채팅방 기준" } };
  }
  function renderStats() {
    const m = statsModel();
    const set = (id, t) => {
      const e = $(id);
      if (e) e.textContent = String(t);
    };
    set("stat-rooms", m.a.num);
    set("stat-rooms-label", m.a.label);
    set("stat-rooms-sub", m.a.sub);
    if (m.b) {
      set("stat-chars", m.b.num);
      set("stat-chars-label", m.b.label);
      set("stat-chars-sub", m.b.sub);
    }
    const tile = $("stat-chars-tile");
    if (tile) tile.hidden = !m.b; // 채팅방 밖: 현재 방 기준 값 없음 → 숨김
    document.querySelector(".stats")?.classList.toggle("single", !m.b);
  }
  const hasData = () => hasAnalysis() || (view.conv?.messages?.length || 0) > 0;

  const hasAnalysis = () => !!view.analysis && (view.analysis.characters.length > 0 || !!view.analysis.story?.summary);

  function renderAll() {
    renderSettingsChip();
    renderRoomTitle();
    renderStatus();
    updateMainButton();
    renderStoryTab();
    renderRelationsTab();
    if (window.ZetaCharacters?.rerender) window.ZetaCharacters.rerender();
    if (typeof refreshNotice === "function") refreshNotice();
  }

  // ---------- 근거(메시지 ID → 원문 일부) ----------
  const msgById = () => new Map((view.conv?.messages || []).map((m) => [m.id, m]));
  const snippet = (s, n = 70) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

  function evidenceNode(ids, label = "근거") {
    const list = (ids || []).map((id) => msgById().get(id)).filter(Boolean);
    if (!list.length) return null;
    const d = el("details", "evidence");
    d.append(
      el("summary", "", label === "근거" ? `관련 대화 ${list.length}개 보기` : `${label} ${list.length}개 보기`)
    );
    const ul = el("ul", "evidence-list");
    for (const m of list) {
      const li = el("li");
      li.append(
        el("span", "ev-who", m.type === "narration" ? "나레이션" : m.speaker || "?"),
        el("span", "ev-text", `“${snippet(m.content.replace(/\s+/g, " "))}”`)
      );
      ul.append(li);
    }
    d.append(ul);
    return d;
  }

  const reviewTag = () => el("span", "review-tag", "다시 확인 필요");

  // ---------- 상태줄 ----------
  const SETUP_TEXT = {
    DISABLED: "AI 분석이 꺼져 있어요. 설정에서 켜면 인물과 이야기를 자동으로 정리해 줘요.",
    NO_CONSENT: "AI 분석을 쓰려면 설정에서 데이터 사용 안내를 확인하고 동의해 주세요.",
    NO_KEY: "설정에서 Gemini API Key를 입력하면 AI 분석을 쓸 수 있어요.",
  };

  const reasonText = (r) => (typeof COLLECT_REASON !== "undefined" ? COLLECT_REASON[r] : null) || r || "원인 불명";

  function renderStatus() {
    const box = $("ai-status");
    if (!box) return;
    box.replaceChildren();
    const st = view.status,
      cp = view.cp;
    const S = typeof state !== "undefined" ? state : {};
    let chip = "",
      kind = "idle",
      text = "",
      tech = "";
    const paused = !!(
      cp &&
      window.ZetaCollectStore &&
      window.ZetaCollectStore.RESUMABLE.includes(cp.state) &&
      cp.count > 0
    );
    const setupNeeded = st?.state === "setup" && (st.pending > 0 || !hasAnalysis());
    if (view.error) {
      chip = "분석 실패";
      kind = "error";
      text = "분석이 중단됐어요. 기존 결과는 유지되어 있어요.";
      tech = view.error;
    } else if (S.loading) {
      chip = "수집 중";
      kind = "busy";
      text = "대화를 불러오고 있어요.";
    } else if (st?.state === "cancelling") {
      chip = "중단 중";
      kind = "busy";
      text = "분석을 멈추고 있어요.";
    } else if (st?.state === "analyzing") {
      const p = st.progress;
      chip = "분석 중";
      kind = "busy";
      text = p?.waitingMs
        ? `사용량 한도로 잠시 기다리는 중이에요. (${p.done}/${p.total})`
        : `AI가 대화를 분석하고 있어요.${p ? ` (${p.done}/${p.total})` : ""}`;
    } else if (st?.state === "new-messages" && st.cancelled) {
      chip = "분석 중단";
      kind = "warn";
      text = "분석이 중단되었습니다. 완료된 결과는 저장되어 있습니다.";
    } else if (paused || st?.state === "collection-incomplete") {
      chip = "수집 중단";
      kind = "warn";
      text = "수집이 일시 중단됐어요.";
      tech = cp?.reason || st?.sync?.reason || "";
    } else if (setupNeeded) {
      chip = "설정 필요";
      kind = "idle";
      text = "AI 분석을 사용하려면 설정이 필요해요.";
    } else if (st?.state === "failed") {
      chip = "분석 실패";
      kind = "error";
      text = `분석이 중단됐어요. 기존 결과는 유지되어 있어요.${st.checkpoint?.remaining ? ` 남은 ${st.checkpoint.remaining}개는 이어서 분석할 수 있어요.` : ""}`;
      tech = st.error?.message || "알 수 없는 오류";
    } else if (st?.state === "new-messages") {
      if (st.mode === "initial") {
        chip = "대화 수집 완료";
        kind = "ok";
        text = "AI 분석을 시작할 수 있어요.";
      } else {
        chip = "새 대화";
        kind = "warn";
        text = `새 대화 ${st.pending}개가 있어요.`;
      }
    } else if (st && (st.state === "done" || st.state === "setup")) {
      chip = "분석 완료";
      kind = "ok";
    }

    const sync = st?.sync || {};
    if (!chip) return; // 할 말 없는 상태는 표시 안 함

    if (chip) {
      const left = el("div", "ai-status-main");
      left.append(el("span", `status-chip is-${kind}`, chip));
      if (text) left.append(el("span", "ai-status-text", text));
      box.append(left);
    }
    if (tech) box.append(el("div", "ai-tech dev-only", tech));

    if (st?.counts?.total) {
      const c = st.counts;
      // 사용자용: 분석에서 뺀 것이 있을 때만 알림
      const notes = [];
      if (st.unplaced) notes.push(`순서를 확인하지 못한 대화 ${st.unplaced}개는 분석에서 뺐어요.`);
      if (st.reviewItems) notes.push(`수정된 대화에 기댄 분석 ${st.reviewItems}건은 다시 확인이 필요해요.`);
      if (st.warnings && (st.state === "done" || st.state === "new-messages"))
        notes.push(`근거를 찾지 못한 항목 ${st.warnings}개는 저장하지 않았어요.`);
      if (notes.length) {
        const coll = el("div", "ai-collect");
        for (const n of notes) coll.append(el("span", "warn", n));
        box.append(coll);
      }
      // 개발자용: 수치·수집 상태
      const line = el("div", "ai-counts dev-only");
      line.append(
        el("span", "", `수집 ${c.total}개`),
        el("span", "", `분석 완료 ${c.completed}`),
        el("span", "", `대기 ${c.pending}`)
      );
      if (c.needs_review) line.append(el("span", "warn", `재검토 ${c.needs_review}`));
      if (c.failed) line.append(el("span", "bad", `실패 ${c.failed}`));
      line.append(
        el(
          "span",
          sync.initialCollectionCompleted ? "ok" : "warn",
          sync.initialCollectionCompleted ? "전체 수집 완료" : `전체 수집 미확인 (${sync.reason || "-"})`
        )
      );
      box.append(line);
    }
  }

  // 현재 대화방 이름 (저장된 제목 → 탭 제목)
  function renderRoomTitle() {
    const t = $("room-title");
    if (!t) return;
    const name =
      window.ZetaRoomJobs?.cleanTitle(view.tabTitle) ||
      window.ZetaRoomJobs?.cleanTitle(view.conv?.title) ||
      (view.roomId ? "현재 대화방" : "");
    t.textContent = view.roomId ? name : "";
    t.hidden = !view.roomId;
    const es = $("empty-state");
    if (es)
      es.textContent = !view.roomId
        ? "제타 채팅방을 열면 대화를 불러올 수 있어요."
        : (view.conv?.messages?.length || 0) > 0 || state.loading
          ? ""
          : "대화를 불러와 주세요."; // 수집분이 있으면 상태 줄이 안내
  }

  async function retryFailed() {
    if (!view.roomId) return;
    await service.retryFailedMessages(view.roomId);
    await runNow();
  }

  const openSettings = () => {
    if (typeof showSettings === "function") showSettings();
  };

  async function runNow() {
    if (!view.roomId) return;
    const r = await service.run(view.roomId).catch((e) => ({ error: { message: e.message } }));
    if (r?.error && !["DISABLED", "NO_CONSENT", "NO_KEY"].includes(r.error.code)) view.error = null;
    await refresh();
  }

  // ---------- 메인 버튼: 수집·분석 상태에 따라 문구/동작 결정 (동작은 기존 함수 재사용) ----------
  // action: load(수집·runLoad) / analyze(runNow) / retry(retryFailed) / none
  function mainModel(cp) {
    const st = view.status;
    const S = typeof state !== "undefined" ? state : {};
    const cs = window.ZetaCollectStore;
    const fresh = (ms) => cp && Date.now() - (cp.updatedAt || 0) < ms;
    if (S.loading && S.collecting && S.loadRoom && S.loadRoom === view.roomId)
      return S.cancelCollect
        ? { label: "수집 중단 중...", action: "none", disabled: true }
        : { label: "수집 중단", action: "cancel-collect", disabled: false }; // 이 방의 수집만 (다른 방·AI 분석과 독립)
    if (S.loading) return { label: "대화 불러오는 중...", action: "none", disabled: true }; // B
    if (window.ZetaCharacters?.isBusy?.()) return { label: "인물 정보 정리 중...", action: "none", disabled: true };
    if (st?.state === "cancelling") return { label: "중단 중...", action: "none", disabled: true }; // 요청 취소·정리 중
    if (st?.state === "analyzing") return { label: "분석 중단", action: "cancel", disabled: false }; // AI 분석에만 적용 (대화 수집 중단과 별개)
    if (view.working) return { label: "AI 분석 중...", action: "none", disabled: true }; // 분석 시작 직전(서비스 실행 전)
    if (S.pipelineBusy) return { label: "인물 정보 정리 중...", action: "none", disabled: true }; // 프로필→분석 사이 틈
    // 패널이 없는 동안 진행·완료된 수집(복구 대기 중)도 불러오는 중으로 표시
    if (
      cp &&
      ((["running", "verifying"].includes(cp.state) && fresh(8000)) || (cp.state === "complete" && fresh(15000)))
    )
      return { label: "대화 불러오는 중...", action: "none", disabled: true };
    if (cp && cs && cs.RESUMABLE.includes(cp.state) && cp.count > 0)
      return { label: "대화 이어서 불러오기", action: "load", disabled: false }; // G (체크포인트)
    if (st?.state === "collection-incomplete") return { label: "대화 다시 불러오기", action: "load", disabled: false }; // G
    if (st?.state === "setup" && (st.pending > 0 || !hasAnalysis()))
      return { label: "AI 설정하기", action: "settings", disabled: false }; // 설정 필요 (분석 완료와 구분)
    if (st?.state === "failed" || (view.error && st?.pending > 0))
      return { label: "이어서 분석하기", action: "retry", disabled: false }; // H
    if (st?.state === "new-messages" && st.cancelled)
      return { label: "이어서 분석하기", action: "analyze", disabled: false }; // 중단한 분석 이어서
    if (st?.state === "new-messages")
      return st.mode === "initial"
        ? { label: "AI 분석하기", action: "analyze", disabled: false }
        : { label: "새 대화 분석하기", action: "analyze", disabled: false }; // D / E
    if (st && (st.state === "done" || st.state === "setup"))
      return { label: "대화 새로 불러오기", action: "load", disabled: false }; // F
    return { label: "대화 불러오기", action: "load", disabled: false }; // A
  }

  // ---------- 대화 및 분석 관리 (작은 텍스트 + 팝오버). 실행 함수는 기존 것을 그대로 재사용 ----------
  let manageBound = false;
  function setManageOpen(open) {
    const menu = $("manage-menu"),
      tg = $("manage-toggle");
    if (!menu || !tg) return;
    menu.hidden = !open;
    tg.setAttribute("aria-expanded", String(open));
  }
  function renderManage(m) {
    const wrap = $("manage"),
      menu = $("manage-menu");
    if (!wrap || !menu) return;
    const S = typeof state !== "undefined" ? state : {};
    wrap.hidden = !view.roomId;
    if (!view.roomId) {
      setManageOpen(false);
      return;
    }
    const st = view.status;
    const hasConv = (view.conv?.messages?.length || 0) > 0;
    const hasCp = !!(view.cp && view.cp.count > 0);
    const busy = !!(m && (m.disabled || m.action === "cancel")) || !!S.loading; // 분석 중(중단 버튼 표시)에도 관리 항목 비활성
    const items = [];
    if (m && m.action === "settings" && hasConv)
      // AI 설정이 필요한 동안에도 재수집 가능
      items.push({
        name: "대화 새로 불러오기",
        desc: "새 메시지를 확인하고 대화를 다시 불러와요.",
        off: busy,
        run: () => {
          const b = $("load-chat");
          if (b && !b.disabled) {
            b.dataset.action = "load";
            b.click();
          }
        },
      });
    items.push({
      name: "전체 다시 확인",
      desc: "저장된 대화를 처음부터 다시 확인하고 전체 수집 상태를 갱신해요.",
      off: busy || !hasConv,
      run: requestFullScan,
    });
    items.push({
      name: "처음부터 다시 불러오기",
      desc: "수집 중간 저장분을 지우고 대화를 처음부터 다시 불러와요.",
      off: busy || !(hasConv || hasCp),
      run: () => {
        if (
          window.confirm(
            "수집 중간 저장분을 지우고 대화를 처음부터 다시 불러올까요?\n(이미 저장된 대화와 AI 분석 결과는 지우지 않아요.)"
          )
        )
          requestFullScan();
      },
    });
    items.push({
      name: "분석 초기화",
      desc: "AI 분석 결과를 지워요. 불러온 대화는 그대로예요.",
      off: busy || !st?.hasAnalysis,
      danger: true,
      run: resetAnalysis,
    });
    menu.replaceChildren();
    for (const it of items) {
      const b = el("button", `manage-item${it.danger ? " is-danger" : ""}`);
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.disabled = !!it.off;
      b.append(el("span", "manage-name", it.name), el("span", "manage-desc", it.desc));
      b.addEventListener("click", () => {
        setManageOpen(false);
        it.run();
      });
      menu.append(b);
    }
    if (!manageBound) {
      manageBound = true;
      $("manage-toggle").addEventListener("click", (e) => {
        e.stopPropagation();
        setManageOpen($("manage-menu").hidden);
      });
      document.addEventListener("click", (e) => {
        if (!$("manage").contains(e.target)) setManageOpen(false);
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !$("manage-menu").hidden) {
          setManageOpen(false);
          $("manage-toggle").focus();
        }
      });
    }
  }

  let mainSeq = 0;
  async function updateMainButton() {
    const btn = $("load-chat");
    if (!btn) return;
    const seq = ++mainSeq;
    let cp = null;
    try {
      if (view.roomId && window.ZetaCollectStore) cp = await window.ZetaCollectStore.loadMeta(view.roomId);
    } catch {
      /* 체크포인트 못 읽음 → 없음으로 */
    }
    if (seq !== mainSeq) return; // 더 최신 갱신이 있음
    const prev = view.cp;
    view.cp = cp;
    if (
      (prev && prev.state) !== (cp && cp.state) ||
      (prev && prev.count) !== (cp && cp.count) ||
      (typeof state !== "undefined" && view.shownLoading !== !!state.loading)
    ) {
      view.shownLoading = typeof state !== "undefined" && !!state.loading;
      renderRoomTitle();
      renderStatus();
    } // 수집 상태가 바뀌면 상태 줄도 갱신
    const m = mainModel(cp);
    btn.textContent = m.label;
    btn.dataset.action = m.action;
    btn.disabled = m.disabled;
    btn.hidden = !view.roomId; // 채팅방 밖에서는 메인 버튼을 숨김 (불러올 대상이 없음)
    renderManage(m);
  }

  // 분석 시작·재시도 (연타해도 한 번만)
  async function analyzeNow() {
    if (view.working || view.status?.state === "analyzing") return;
    view.working = true;
    updateMainButton();
    try {
      await runNow();
    } finally {
      view.working = false;
      updateMainButton();
    }
  }
  async function retryNow() {
    if (view.working || view.status?.state === "analyzing") return;
    view.working = true;
    updateMainButton();
    try {
      await retryFailed();
    } finally {
      view.working = false;
      updateMainButton();
    }
  }

  // 분석 중단: 실행 중인 요청·재시도 대기를 취소 (결과 정리가 끝나면 서비스가 상태를 갱신)
  async function cancelNow() {
    if (!view.roomId) return;
    if (analyzingSince && Date.now() - analyzingSince < 800) return; // 분석 시작 직후 연속 클릭 무시
    if (service.cancel(view.roomId)) {
      try {
        view.status = await service.status(view.roomId);
      } catch {
        /* 다음 갱신에서 반영 */
      }
      updateMainButton();
      renderStatus();
    }
  }

  async function resetAnalysis() {
    if (!view.roomId) return;
    if (!window.confirm("이 대화방의 AI 분석 결과를 지울까요? (불러온 대화와 인물 기본 프로필은 그대로예요)")) return;
    try {
      await service.resetAnalysis(view.roomId);
    } catch (err) {
      view.error = err.message;
    }
    await refresh();
  }

  // ---------- 설정 ----------
  function renderSettingsChip() {
    const chip = $("ai-setting-chip");
    if (!chip) return;
    const s = view.settings;
    const g = s ? service.gate(s) : "NO_KEY";
    chip.textContent = g ? (g === "DISABLED" ? "꺼짐" : "설정 필요") : "켜짐";
    chip.className = `status-chip is-${g ? "idle" : "ok"}`;
    // API Key: 저장 여부만 명확히 (전체 키는 다시 보여주지 않음, 끝 4자리 마스킹)
    const has = !!s?.apiKey;
    const ks = $("ai-key-state");
    if (ks)
      ks.textContent = has ? `등록된 키: ${"•".repeat(10)}${s.apiKey.slice(-4)}` : "아직 등록된 API Key가 없어요.";
    const kb = $("ai-key-badge");
    if (kb) {
      kb.textContent = has ? "등록됨" : "등록 안 됨";
      kb.className = `status-chip is-${has ? "ok" : "idle"}`;
    }
    $("ai-key-save").textContent = has ? "수정" : "등록";
    $("ai-key").placeholder = has ? "새 API Key 붙여넣기 (수정)" : "API Key 붙여넣기";
    $("ai-key-delete").disabled = !has;
    $("ai-consent").checked = !!s && s.consentVersion === window.ZetaAIConfig.consentVersion;
    $("ai-enabled").checked = !!s?.enabled;
    $("ai-auto").checked = s?.autoAnalyze !== false;
    const hint = $("auto-hint");
    if (hint) hint.hidden = !(s && s.autoAnalyze === false);
    const ad = $("ai-auto-desc"); // 아직 쓸 수 없는 상태면 그대로 알림
    if (ad)
      ad.textContent =
        g === "DISABLED"
          ? "AI 분석 사용을 켜면 쓸 수 있어요."
          : g
            ? "API Key 등록과 동의를 마치면 쓸 수 있어요."
            : "켜면 대화를 불러온 뒤 바로 분석해요.";
  }

  const msg = (text, kind = "") => {
    const m = $("ai-settings-msg");
    m.textContent = text;
    m.className = `ai-msg${kind ? ` is-${kind}` : ""}`;
  };

  async function setupSettings() {
    const s = await window.AiStore.getSettings();
    $("ai-key").value = ""; // 저장된 키를 입력칸에 다시 채우지 않음 (화면 노출 최소화)

    $("ai-key-toggle").addEventListener("click", () => {
      const input = $("ai-key");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("ai-key-toggle").textContent = show ? "숨김" : "표시";
      $("ai-key-toggle").setAttribute("aria-pressed", String(show));
    });

    $("ai-key-save").addEventListener("click", async () => {
      const key = $("ai-key").value.trim();
      if (!key) {
        msg("새 API Key를 붙여넣어 주세요. (지우려면 '삭제'를 눌러요)", "error");
        return;
      }
      try {
        const had = !!(await window.AiStore.getSettings()).apiKey;
        await window.AiStore.saveSettings({ apiKey: key });
        $("ai-key").value = "";
        msg(had ? "API Key를 수정했어요." : "API Key를 등록했어요.", "ok");
      } catch (e) {
        msg(e.message, "error");
      }
      await refresh();
    });

    $("ai-key-delete").addEventListener("click", async () => {
      if (!window.confirm("저장된 API Key를 삭제할까요? AI 분석도 꺼져요.")) return;
      try {
        await window.AiStore.saveSettings({ apiKey: "", enabled: false });
        $("ai-key").value = "";
        msg("API Key를 삭제했어요.", "ok");
      } catch (e) {
        msg(e.message, "error");
      }
      await refresh();
    });

    $("ai-consent").addEventListener("change", async (ev) => {
      const on = ev.target.checked;
      try {
        await window.AiStore.saveSettings(
          on
            ? { consentVersion: window.ZetaAIConfig.consentVersion, consentAt: new Date().toISOString() }
            : { consentVersion: null, consentAt: null, enabled: false }
        );
        msg(on ? "동의가 저장됐어요." : "동의를 철회했어요. AI 분석은 꺼져요.", "ok");
      } catch (e) {
        msg(e.message, "error");
      }
      await refresh();
    });

    $("ai-auto").addEventListener("change", async (ev) => {
      try {
        await window.AiStore.saveSettings({ autoAnalyze: ev.target.checked });
        msg(
          ev.target.checked
            ? "자동 분석을 켰어요. 대화를 불러오면 바로 분석해요."
            : "자동 분석이 꺼졌어요. 대화를 불러온 뒤 메인 버튼의 'AI 분석하기'로 분석해요.",
          "ok"
        );
      } catch (e) {
        msg(e.message, "error");
      }
      await refresh();
    });

    $("ai-enabled").addEventListener("change", async (ev) => {
      const want = ev.target.checked;
      const cur = await window.AiStore.getSettings();
      if (want && cur.consentVersion !== window.ZetaAIConfig.consentVersion) {
        ev.target.checked = false;
        msg("먼저 위 안내를 확인하고 동의해 주세요.", "error");
        return;
      }
      if (want && !cur.apiKey) {
        ev.target.checked = false;
        msg("먼저 API Key를 저장해 주세요.", "error");
        return;
      }
      try {
        await window.AiStore.saveSettings({ enabled: want });
        msg(want ? "AI 분석을 켰어요." : "AI 분석을 껐어요. 외부 AI는 호출하지 않아요.", "ok");
      } catch (e) {
        msg(e.message, "error");
      }
      await refresh();
    });
  }

  // ---------- 주인공(사용자 역할) 프로필 이미지 ----------
  // 이미지 주소는 별도 메타(room.userProfile)에 저장 → 분석 저장·갱신해도 유지
  async function loadUserProfile(roomId) {
    try {
      return (await ZetaStore.loadRoom(roomId)).userProfile || null;
    } catch {
      return null;
    }
  }
  // 일반 인물 이미지: 캐릭터 탭이 쓰는 rec.profileImage 재사용 (새 수집·저장 없음). nameKey → 주소
  async function loadCharImages(roomId) {
    const map = new Map();
    try {
      const room = await ZetaStore.loadRoom(roomId);
      for (const rec of Object.values(room.characters || {}))
        if (rec?.profileImage) map.set(nameKey(rec.name), rec.profileImage);
    } catch {
      /* 이미지 없이 진행 */
    }
    return map;
  }
  async function saveUserProfile(roomId, messages) {
    const derived = ZetaStore.deriveUserProfile(messages);
    if (!derived) return; // 유효 이미지 없으면 기존 값 유지
    await ZetaStore.updateRoom(roomId, (room) => {
      room.userProfile = ZetaStore.mergeUserProfile(room.userProfile, derived, new Date().toISOString());
      return room;
    });
  }
  // 이 이름이 주인공 + 이미지 있으면 https 주소, 아니면 null
  function userImageFor(name, isUser) {
    const up = view.userProfile;
    if (!up?.image) return null;
    if (nameKey(up.name) !== nameKey(name)) return null; // 주인공 이름과 같은 인물만 (isUser 인자는 호출 의도 표시용)
    try {
      const u = new URL(up.image);
      return u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  }
  // 이름 첫 글자 아바타. 이미지는 로드 성공 시에만 교체 (실패 시 첫 글자 유지)
  function avatarWithImage(name, url) {
    const wrap = el("div", "avatar", name.charAt(0));
    if (url) {
      const img = document.createElement("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", () => wrap.replaceChildren(img));
      img.src = url;
    }
    return wrap;
  }

  // ---------- 5단계: 전체 수집 필요 여부 ----------
  // '처음까지 수집' 미확인 또는 '전체 다시 확인' 클릭 → 위로 스크롤해 전체 수집
  async function needsFullScan(conversation, force) {
    if (force) return true;
    const roomId = ZetaStore.roomIdFromUrl(conversation?.meta?.tabUrl);
    if (!roomId) return false;
    try {
      const conv = await window.AiStore.loadConversation(roomId);
      if (!conv?.sync?.initialCollectionCompleted) return true;
      // 화면 메시지와 저장분이 안 겹침(대화 많이 진행) → 순서 확정 불가, 저장분과 만날 때까지 위로 스크롤 수집
      if (
        conv.messages.length &&
        !(conversation.messages || []).some((m) => m.id && conv.messages.some((s) => s.sourceId === m.id))
      )
        return true;
      return false;
    } catch {
      return true;
    }
  }
  // 따라잡기 수집용 닻: 저장분이 있고(처음 전체 수집 완료) 강제 전체 확인이 아니면, 저장된 최신 메시지 id들을 돌려줌
  // → 위로 스크롤하다 이 중 하나를 만나면 멈추고 그 이후만 이어 붙임 (과거 전체를 다시 읽지 않음). 없으면 null = 기존 전체 수집
  async function catchupAnchors(conversation, force) {
    if (force) return null;
    const roomId = ZetaStore.roomIdFromUrl(conversation?.meta?.tabUrl);
    if (!roomId) return null;
    try {
      const conv = await window.AiStore.loadConversation(roomId);
      if (!conv?.sync?.initialCollectionCompleted || !conv.messages?.length) return null;
      const ids = conv.messages
        .map((m) => m.sourceId)
        .filter((id) => id && !/PENDING/i.test(id) && !/^(local-reply|wrapper#)/i.test(id)); // 임시 키는 닻으로 쓰지 않음
      return ids.length ? ids.slice(-400) : null;
    } catch {
      return null;
    }
  }
  function requestFullScan() {
    if (typeof state !== "undefined") state.forceFull = true;
    document.getElementById("load-chat").click();
  }

  // ---------- 대화 불러오기 후 ----------
  async function onConversationLoaded(conversation) {
    const roomId = ZetaStore.roomIdFromUrl(conversation?.meta?.tabUrl);
    if (!roomId) {
      view.error = "채팅방 주소(/rooms/…)를 확인하지 못해서 분석할 수 없어요.";
      renderStatus();
      return;
    }
    view.error = null;
    try {
      await saveUserProfile(roomId, conversation.messages);
    } catch {
      /* 이미지 저장 실패 무시 */
    }
    try {
      await window.ZetaCharacters?.collectChatProfile?.(conversation);
    } catch {
      /* 대화 프로필 메뉴 실패 → 기존 값 그대로 */
    }
    const myProfile = await loadUserProfile(roomId); // 이름을 숨긴 사용자 메시지에 실제 프로필 이름 부여 (AI가 'user persona'로 부르지 않게)
    try {
      await window.ZetaCharacters?.refresh?.();
    } catch {
      /* 등장인물 탭 새로고침 실패 무시 */
    } // 주인공 카드가 저장된 이미지를 바로 반영
    const messages = (conversation.messages || []).map((m) => ({
      id: m.id,
      type: m.type,
      speaker: m.type === "user" && !m.speaker && myProfile?.name ? myProfile.name : m.speaker,
      content: m.content,
    }));
    view.working = !!view.settings && view.settings.autoAnalyze !== false && !service.gate(view.settings); // 자동 분석 진행 중 표시
    updateMainButton();
    try {
      await service.onConversationLoaded(roomId, {
        title: conversation.meta?.tabTitle || "",
        messages,
        collection: conversation.meta?.fullCollect,
      });
    } catch (err) {
      view.error = err?.message || "분석 중 오류가 났어요.";
    }
    view.working = false;
    await refresh();
    mirrorToProfiles(roomId).catch(() => {}); // 기존 conversationAnalysis 구조와 호환되게 요약 복사 (실패 무시)
  }

  // 3단계 캐릭터 레코드의 conversationAnalysis(AI 영역)에 요약 복사. originalProfile은 안 건드림
  async function mirrorToProfiles(roomId) {
    const a = await window.AiStore.loadAnalysis(roomId);
    if (!a?.characters?.length) return;
    await ZetaStore.updateRoom(roomId, (room) => {
      for (const ch of a.characters) {
        const rec =
          room.characters[ch.id] || Object.values(room.characters).find((r) => nameKey(r.name) === nameKey(ch.name));
        if (!rec) continue;
        rec.conversationAnalysis = {
          traits: ch.traits.map((t) => t.text),
          observedActions: ch.observedActions.map((x) => x.text),
          currentState: ch.currentState ? [ch.currentState.text] : [],
          evidence: ch.evidence.slice(),
        };
      }
      return room;
    });
  }

  // ---------- 스토리 요약 탭 ----------
  // 분석 결과 없을 때의 자연스러운 빈 화면 (임의 예시 데이터 없음)
  function renderEmptyGuide(panel, title, desc) {
    panel.replaceChildren();
    const c = el("article", "card empty-card");
    c.append(el("h3", "empty-card-title", title), el("p", "hint-text", desc));
    panel.append(c);
  }

  function renderStoryTab() {
    const panel = $("panel-story");
    if (!panel) return;
    const real = hasAnalysis();
    if (!real) {
      view.storyReal = false;
      renderEmptyGuide(panel, "아직 정리된 이야기가 없어요", "대화를 분석하면 줄거리와 주요 사건이 여기에 정리돼요.");
      return;
    }
    view.storyReal = true;
    panel.replaceChildren();
    const s = view.analysis.story;
    // 사건은 근거 메시지의 현재 대화 순서로 정렬 (과거 메시지가 늦게 끼어도 시간순 유지)
    const ordNow = (e) => Math.max(-1, ...(e.evidence || []).map((id) => msgById().get(id)?.order ?? -1));
    const events = Core.pickMajorEvents(view.analysis.events)
      .slice()
      .sort((a, b) => ordNow(a) - ordNow(b) || String(a.createdAt).localeCompare(String(b.createdAt)));

    const summary = el("article", "card");
    summary.append(el("h3", "card-title", "지금까지의 이야기"));
    summary.append(el("p", "", s.summary || "아직 요약할 정보가 부족해요."));
    panel.append(summary);

    const evCard = el("article", "card");
    evCard.append(el("h3", "card-title", "주요 사건"));
    {
      const all = view.analysis.events.filter((e) => !e.hidden).length;
      if (all > events.length)
        evCard.append(el("p", "profile-meta dev-only", `핵심 ${events.length}개만 표시 (저장된 사건 ${all}개)`));
    }
    if (events.length) {
      const list = el("ol", "timeline");
      for (const e of events) {
        const li = el("li");
        const ttl = el("strong", "", e.title);
        if (e.status === "planned") ttl.append(el("span", "count-chip", "예정"));
        if (e.needsReview) ttl.append(reviewTag());
        li.append(ttl);
        if (e.description) li.append(el("span", "", e.description));
        const ev = evidenceNode(e.evidence);
        if (ev) {
          ev.classList.add("dev-only");
          li.append(ev);
        } // 관련 대화 보기는 개발자 모드에서만 (근거 데이터는 그대로)
        list.append(li);
      }
      evCard.append(list);
    } else evCard.append(el("p", "profile-empty", "아직 정리된 주요 사건이 없어요."));
    panel.append(evCard);

    const cur = el("article", "card current-card");
    cur.append(el("h3", "card-title", "현재 상황"));
    cur.append(el("p", "", s.currentSituation || "아직 정보가 부족해요."));
    const cev = evidenceNode(s.currentSituationEvidence);
    if (cev) {
      cev.classList.add("dev-only");
      cur.append(cev);
    } else if (s.currentSituation) cur.append(el("p", "profile-meta dev-only", "근거 메시지가 연결되지 않았어요."));
    panel.append(cur);

    const ch = el("article", "card");
    ch.append(el("h3", "card-title", "최근 달라진 점"));
    if (Core.displayChanges(view.analysis).length) {
      const ul = el("ul", "plain-list");
      for (const c of Core.displayChanges(view.analysis)) {
        // 의미 중복 통합·현재 상황과 겹치는 것 제외·중요한 변화 최대 3개 (나머지는 데이터에 보관)
        const li = el("li", "", c.text);
        const ev = evidenceNode(c.evidence);
        if (ev) {
          ev.classList.add("dev-only");
          li.append(ev);
        } // 관련 대화 보기는 개발자 모드에서만 (근거 데이터는 그대로)
        ul.append(li);
      }
      ch.append(ul);
    } else ch.append(el("p", "profile-empty", "최근 달라진 점이 아직 없어요."));
    panel.append(ch);
  }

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

  // ---------- 시작 ----------
  document.addEventListener("DOMContentLoaded", async () => {
    service = buildService();
    window.ZetaAnalysis = {
      onConversationLoaded,
      cancelNow,
      refresh,
      needsFullScan,
      catchupAnchors,
      requestFullScan,
      updateMainButton,
      analyzeNow,
      retryNow,
      hasAnalysis,
      hasData,
      renderStats,
      fillCharacterAnalysis,
      appendExtraCards,
      renderRelationsTab,
      renderStoryTab,
      dedupeRecs,
      displayNameOf,
      importanceRank: (rec) => {
        const ch = analysisCharFor(rec);
        return isKeyChar(ch) ? 1 : 0;
      },
      decorateCard,
      mountFilter,
      roleOfName,
      roleTabsOn,
      roleOf: (rec) => {
        const ch = analysisCharFor(rec);
        return ch ? roleInfo(ch).role : rec.isUser ? "main" : "supporting";
      },
      _view: view,
      _service: service,
    };
    await setupSettings();
    await refresh();
    try {
      chrome.storage.onChanged.addListener((ch, area) => {
        if (area === "local" && Object.keys(ch).some((k) => /^zc:collect:[^:]+$/.test(k))) updateMainButton();
      });
    } catch {
      /* 변경 감지 불가 → 다른 갱신 시점에 반영 */
    }
    try {
      chrome.tabs.onActivated.addListener(() => setTimeout(refresh, 150));
      chrome.tabs.onUpdated.addListener((_id, info) => {
        if (info.url) setTimeout(refresh, 150);
      });
    } catch {
      /* 탭 이벤트 불가 → 수동 새로고침만 */
    }
  });
})();
