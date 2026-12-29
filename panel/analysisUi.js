// analysisUi.js — AI 분석 화면 본체: 서비스 조립, 상태 갱신·다시 그리기, 상태줄, 메인 버튼, 관리·설정, 전체 수집, 시작(window.ZetaAnalysis)
// 분석 로직 없음 (analysisService 호출 + 저장 결과 렌더). 전부 textContent → AI 응답 HTML 실행 방지
// 의존: sidepanel.js(el, renderStory, renderRelations, MOCK_DATA, setStatus, getActiveTab, isZetaUrl), storage.js(ZetaStore), aiStore/analysisService
// 탭 화면은 뒤 파일로 이동(코드 변경 없음): storyTab → characterList → relationsTab. 이 파일을 먼저 로드(호출 시점에 연결)
(() => {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  S.ui = S.ui || {};
  // 뒤 파일에 있는 함수는 호출 시점에 연결(서로 호출하는 구조)
  const analysisCharFor = (...a) => S.ui.analysisCharFor(...a);
  const appendExtraCards = (...a) => S.ui.appendExtraCards(...a);
  const decorateCard = (...a) => S.ui.decorateCard(...a);
  const dedupeRecs = (...a) => S.ui.dedupeRecs(...a);
  const displayNameOf = (...a) => S.ui.displayNameOf(...a);
  const fillCharacterAnalysis = (...a) => S.ui.fillCharacterAnalysis(...a);
  const isKeyChar = (...a) => S.ui.isKeyChar(...a);
  const mountFilter = (...a) => S.ui.mountFilter(...a);
  const renderRelationsTab = (...a) => S.ui.renderRelationsTab(...a);
  const renderStoryTab = (...a) => S.ui.renderStoryTab(...a);
  const roleInfo = (...a) => S.ui.roleInfo(...a);
  const roleOfName = (...a) => S.ui.roleOfName(...a);
  const roleTabsOn = (...a) => S.ui.roleTabsOn(...a);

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
      onPerf: (roomId, perf) => {
        // 구간별 소요 시간(숫자만). 콘솔에서 __zcPerf 로도 확인
        window.__zcPerf = perf;
        console.info("[zc-perf]", JSON.stringify(perf));
      },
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

  Object.assign(S.ui, {
    $,
    Core,
    avatarWithImage,
    evidenceNode,
    hasAnalysis,
    msgById,
    nameKey,
    reviewTag,
    snippet,
    userImageFor,
    view,
  });
})();
