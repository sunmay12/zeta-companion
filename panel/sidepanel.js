// sidepanel.js — 사이드 패널 화면 로직: 탭 전환·설정 화면·대화 불러오기 (렌더 함수는 분석/인물 모듈에서도 사용)
// 보안: 데이터는 innerHTML 아닌 textContent로 삽입 (HTML 실행 방지)

// ---------- 작은 DOM 도우미 ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ---------- 2) 스토리 요약 탭 ----------
function renderStory(container, story) {
  container.replaceChildren();

  const summary = el("article", "card");
  summary.append(el("h3", "card-title", "지금까지의 이야기"), el("p", "", story.summary));

  const events = el("article", "card");
  events.append(el("h3", "card-title", "주요 사건"));
  const list = el("ol", "timeline");
  for (const ev of story.events) {
    const li = el("li");
    li.append(el("strong", "", ev.title), el("span", "", ev.desc));
    list.append(li);
  }
  events.append(list);

  const current = el("article", "card current-card");
  current.append(el("h3", "card-title", "현재 상황"), el("p", "", story.current));

  container.append(summary, events, current);
}

// 인물 관계도 탭 → panel/relationGraph.js
// 화면 구성 갱신 (호출부 이름 유지): 실제 데이터 있으면 결과 탭, 없으면 시작 안내
function refreshNotice() {
  const real = !!(window.ZetaCharacters && window.ZetaCharacters.isReal());
  const ai = !!(window.ZetaAnalysis && window.ZetaAnalysis.hasAnalysis && window.ZetaAnalysis.hasAnalysis());
  const has = real || ai; // 메모리에 남은 다른 방 대화는 기준에서 제외
  document.getElementById("empty-state").hidden = has;
  document.getElementById("results").hidden = !has;
  window.ZetaAnalysis?.renderStats?.();
}

// ---------- 탭 전환 ----------
function setupTabs() {
  const tabs = Array.from(document.querySelectorAll(".tab"));

  function activate(name, focus = false) {
    for (const tab of tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      panel.hidden = !on;
      panel.classList.toggle("is-active", on);
      if (on && focus) tab.focus();
    }
    document.body.dataset.tab = name;
    refreshNotice();
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => activate(tab.dataset.tab));
    // 키보드: ← → 탭 이동
    tab.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      const dir = ev.key === "ArrowRight" ? 1 : -1;
      const vis = tabs.filter((t) => t.offsetParent !== null); // 숨김 탭(대화 기록) 건너뜀
      const next = vis[(vis.indexOf(tab) + dir + vis.length) % vis.length];
      activate(next.dataset.tab, true);
    });
  });

  return activate; // 대화 불러온 뒤 '대화' 탭 자동 이동용
}

// ---------- 4) 대화 탭: 실제 채팅 불러오기 (2단계) ----------
// content.js의 MSG_EXTRACT와 동일 문자열 필수
// (실행 환경이 달라 코드 공유 불가 → 문자열로 약속)
const MSG_EXTRACT = "zeta-companion/extract-messages";
// 폴백 content script 주입 파일 목록. manifest.json content_scripts js와 같은 순서
// (sidepanel.js·characters.js 두 곳 사용 — 추가/삭제 시 manifest와 함께 수정)
const CONTENT_SCRIPT_FILES = [
  "storage/collectStore.js",
  "content/contentDom.js",
  "content/contentExtract.js",
  "content/contentProfile.js",
  "content/contentScroll.js",
  "content/contentJob.js",
  "content/content.js",
];
const ZETA_ORIGIN = "https://zeta-ai.io";
const TYPE_LABEL = { user: "사용자", narration: "나레이션", character: "등장인물" };

// 불러온 대화는 메모리(이 객체)에만 보관. 저장·외부 전송 없음
const state = { conversation: null, error: null, loading: false };

class CompanionError extends Error {
  constructor(code, message, { hints = [], detail = null } = {}) {
    super(message);
    this.code = code;
    this.hints = hints;
    this.detail = detail;
  }
}

// 오류 코드별 확인 안내
const HINTS = {
  NOT_ZETA_TAB: ["제타(zeta-ai.io) 탭을 선택한 상태에서 다시 눌러 주세요."],
  NO_ROWS: [
    "채팅방 화면(대화가 보이는 화면)이 열려 있는지 확인해 주세요.",
    "페이지를 새로고침(F5)한 뒤 다시 시도해 보세요.",
  ],
  NO_MESSAGES: [
    "채팅방에 대화가 보이는지 확인하고, 새로고침(F5) 후 다시 시도해 주세요.",
    "제타 화면 구성이 바뀌었을 수 있어요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요.",
  ],
  CONTENT_SCRIPT_UNREACHABLE: [
    "제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요.",
    "확장 프로그램을 새로 고쳤다면 제타 탭도 새로고침해야 해요.",
  ],
  NO_RESPONSE: ["제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요."],
  EXTRACT_FAILED: ["제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요."],
  UNEXPECTED: ["잠시 후 다시 시도해 주세요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요."],
};

function isZetaUrl(url) {
  try {
    return new URL(url).origin === ZETA_ORIGIN;
  } catch {
    return false;
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// 탭 내 모든 프레임(본문 + 채팅 iframe)에 content.js 주입 → frameId 목록
// 중복 주입돼도 content.js가 이전 리스너 제거 후 재등록 → 중복 없음
// host_permissions 없는 프레임(광고 등)은 결과에서 자동 제외
async function injectIntoFrames(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: CONTENT_SCRIPT_FILES,
    });
    return results.map((r) => r.frameId);
  } catch (err) {
    throw new CompanionError("CONTENT_SCRIPT_UNREACHABLE", "제타 페이지와 연결하지 못했어요.", {
      hints: HINTS.CONTENT_SCRIPT_UNREACHABLE,
      detail: err?.message,
    });
  }
}

// 프레임 하나에 추출 메시지 전송. 실패해도 throw 없이 결과로 반환
async function requestFromFrame(tabId, frameId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: MSG_EXTRACT }, { frameId });
    return { frameId, response };
  } catch (err) {
    return { frameId, response: null, transportError: err?.message || String(err) };
  }
}

// 여러 프레임 오류 중 대표 선택 우선순위 (정보 많은 오류 우선)
const ERROR_PRIORITY = { NO_MESSAGES: 0, EXTRACT_FAILED: 1, NO_ROWS: 2 };

async function fetchConversation() {
  const tab = await getActiveTab();
  if (!tab?.id || !isZetaUrl(tab.url)) {
    throw new CompanionError("NOT_ZETA_TAB", "현재 탭이 제타가 아니에요.", { hints: HINTS.NOT_ZETA_TAB });
  }

  const frameIds = await injectIntoFrames(tab.id);
  const answers = await Promise.all(frameIds.map((id) => requestFromFrame(tab.id, id)));

  // 1) 메시지 읽은 프레임 중 메시지 최다 선택 (동점 → frameId 작은 쪽)
  const oks = answers
    .filter((a) => a.response?.ok)
    .sort((a, b) => b.response.messages.length - a.response.messages.length || a.frameId - b.frameId);
  if (oks.length) {
    const best = oks[0];
    best.response.meta.frameId = best.frameId;
    best.response.meta.framesChecked = answers.length;
    // 3단계: 프로필 수집용 탭 정보 (방 id는 탭 주소 /rooms/<id>)
    best.response.meta.tabId = tab.id;
    best.response.meta.tabUrl = tab.url;
    best.response.meta.tabTitle = (await window.ZetaRoomJobs?.titleFor(tab.id, ZetaStore.roomIdFromUrl(tab.url))) || ""; // 실제 채팅방 이름 (없으면 빈 값)
    return best.response;
  }

  // 2) 전부 실패: 프레임별 결과를 진단 정보로 표시
  const frames = answers.map((a) => ({
    frameId: a.frameId,
    code: a.response?.error?.code ?? "TRANSPORT_ERROR",
    message: a.response?.error?.message ?? a.transportError,
    detail: a.response?.error?.detail,
  }));
  const errors = answers
    .filter((a) => a.response && !a.response.ok)
    .sort((a, b) => (ERROR_PRIORITY[a.response.error.code] ?? 9) - (ERROR_PRIORITY[b.response.error.code] ?? 9));
  if (errors.length) {
    const { code, message } = errors[0].response.error;
    throw new CompanionError(code, message, { hints: HINTS[code] || [], detail: { frames } });
  }
  throw new CompanionError("NO_RESPONSE", "페이지에서 응답이 없어요.", {
    hints: HINTS.NO_RESPONSE,
    detail: { frames },
  });
}

function toUiError(err) {
  if (err instanceof CompanionError) return err;
  return new CompanionError("UNEXPECTED", err?.message || "알 수 없는 오류가 발생했어요.", { hints: HINTS.UNEXPECTED });
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function stringify(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

// 개발자 대화 기록 화면 → panel/devView.js

let statusTimer = null;
const setStatus = (text, kind) => setStatusRaw(text, kind);
function setStatusRaw(text, kind = "") {
  const status = document.getElementById("load-status");
  status.textContent = text;
  status.className = `source-status${kind ? ` is-${kind}` : ""}`;
  // 완료 문구는 잠깐만 표시 (경고·오류는 유지)
  clearTimeout(statusTimer);
  if (kind === "ok")
    statusTimer = setTimeout(() => {
      if (status.textContent === text) {
        status.textContent = "";
        status.className = "source-status";
      }
    }, 4000);
}

// ---------- 5단계: 전체 대화 수집 (content.js 스크롤 수집, 여기선 시작/진행/취소) ----------
const MSG_COLLECT = {
  start: "zeta-companion/collect-start",
  status: "zeta-companion/collect-status",
  cancel: "zeta-companion/collect-cancel",
  pause: "zeta-companion/collect-pause",
};
const COLLECT_REASON = {
  TOP_NOT_REACHED: "맨 위까지 올라가지 못했어요",
  STEP_LIMIT: "대화가 너무 길어 중간에 멈췄어요",
  SCROLL_NOT_MOVING: "채팅 화면이 스크롤되지 않았어요",
  SCROLL_DIRECTION: "채팅 화면을 위로 올리지 못했어요",
  TIME_LIMIT: "시간이 오래 걸려 중간에 멈췄어요",
  START_MARKER_NOT_FOUND: "대화의 맨 처음까지 갔는지 확인하지 못했어요",
  UNSTABLE_LOADING: "불러오는 중에도 대화가 계속 바뀌어 확정하지 못했어요",
  INDEX_GAP: "빠진 메시지가 있을 수 있어요",
  DUPLICATE_INDEX: "메시지 순서를 확정하지 못했어요",
  DUPLICATE_ROW_KEY: "메시지 순서를 확정하지 못했어요",
  ORDER_MISMATCH: "메시지 순서를 확정하지 못했어요",
  INVALID_INDEX: "메시지 순서를 확정하지 못했어요",
  ROW_ID_MISMATCH: "메시지를 정확히 구분하지 못했어요",
  ORDER_UNCERTAIN: "일부 메시지의 순서를 확정하지 못했어요",
  CANCELLED: "중단했어요",
  ROOM_CHANGED: "다른 채팅방으로 이동해서 멈췄어요",
  TAB_HIDDEN: "제타 탭이 보이지 않는 동안 진행이 멈췄어요",
  PAGE_RELOADED: "페이지가 새로고침돼서 멈췄어요",
  TAB_CLOSED: "제타 탭이 닫혀서 멈췄어요",
  NO_ACTIVE_JOB: "진행 중인 수집을 찾지 못했어요",
  COLLECT_FAILED: "불러오는 중 문제가 생겼어요",
};
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
state.cancelCollect = false;
state.forceFull = false;

// 실패 사유 + 어느 단계에서 멈췄는지 (순서 확인 단계 사유는 따로 표시)
const VERIFY_REASONS = [
  "INVALID_INDEX",
  "DUPLICATE_INDEX",
  "DUPLICATE_ROW_KEY",
  "INDEX_GAP",
  "ORDER_MISMATCH",
  "UNSTABLE_LOADING",
];
function collectFailText(reason, detail) {
  const why = COLLECT_REASON[reason] || "원인 불명";
  const verify = VERIFY_REASONS.includes(reason) || detail?.stage === "verify" || detail?.stage === "verify-top";
  const text = verify ? `대화 순서 확인 단계: ${why}` : detail?.stage === "scan" ? `이전 대화 확인 단계: ${why}` : why;
  // 개발자 모드: 정확한 사유 코드와 상세값(번호·개수 등 메타 정보만, 대화 내용 없음)을 함께 표시
  if (document.body.classList.contains("dev-mode") && reason) {
    let d = "";
    try {
      d = detail ? JSON.stringify(detail).slice(0, 220) : "";
    } catch (_) {}
    return `${text} [${reason}${d ? " " + d : ""}]`;
  }
  return text;
}

// 수집 단계 문구 (content.js progress.phase: bottom → scan → verify → restore → done)
function collectProgressText(p) {
  state.collectLoaded = p.loaded;
  window.ZetaAnalysis?.renderStats?.(); // 현황 '수집 중' 갱신
  if (p.phase === "bottom") return "최신 대화 확인 중…";
  if (p.phase === "verify") return "대화 순서 확인 중…";
  if (p.phase === "restore") return "화면 위치 되돌리는 중…";
  if (p.phase === "done") return "마무리하는 중…";
  const head = p.atTop ? "처음 부분 확인 중" : p.waiting ? "이전 대화 불러오는 중" : "대화 불러오는 중";
  return `${head}… (${p.loaded}개)`;
}

// 수집 시작(또는 진행 중인 작업에 붙기) + 진행 폴링. 작업은 content script가 실행하고 패널은 보여주기만 함
// opts.attach: 이미 진행 중인 작업에 붙기만 / opts.resume: 저장된 체크포인트에서 이어서
async function fullCollectConversation(base, onProgress, { attach = false, resume = false, anchors = null } = {}) {
  const { tabId, frameId } = base.meta;
  const roomId = ZetaStore.roomIdFromUrl(base.meta.tabUrl);
  const send = (type, extra = {}) => chrome.tabs.sendMessage(tabId, { type, ...extra }, { frameId });
  if (!attach) {
    const start = await send(MSG_COLLECT.start, {
      roomId,
      roomTitle: (await window.ZetaRoomJobs?.titleFor(tabId, roomId)) || "",
      tabId,
      frameId,
      resume,
      ...(anchors ? { anchors, noCheckpoint: true } : {}),
    }); // 따라잡기: 기존 체크포인트 보존 위해 체크포인트 없이
    if (!start?.ok) throw new Error(start?.error?.message || "전체 수집을 시작하지 못했어요.");
    if (start.reused && start.sameRoom === false)
      throw new Error("다른 채팅방의 수집이 아직 진행 중이에요. 끝난 뒤 다시 눌러 주세요.");
  }
  let cancelSent = false;
  for (;;) {
    await sleepMs(350);
    if (state.cancelCollect && !cancelSent) {
      cancelSent = true;
      await send(MSG_COLLECT.cancel).catch(() => {});
    }
    const st = await send(MSG_COLLECT.status);
    if (!st?.ok) throw new Error(st?.error?.message || "수집 상태를 확인하지 못했어요.");
    onProgress(st.progress, st);
    if (st.state === "running") continue;
    if (st.state === "error") throw new Error(st.error?.message || "수집 중 오류가 났어요.");
    const r = st.result;
    r.meta = {
      ...r.meta,
      jobId: st.jobId,
      frameId,
      tabId,
      tabUrl: base.meta.tabUrl,
      tabTitle: base.meta.tabTitle,
      framesChecked: base.meta.framesChecked,
      indexRange: base.meta.indexRange,
    };
    return r;
  }
}

function setupChatLoader(activateTab) {
  const button = document.getElementById("load-chat");
  // 수집 중단: 별도 버튼 없이 메인 버튼이 "수집 중단"으로 전환됨 (analysisUi.mainModel)
  const cancelCollect = () => {
    state.cancelCollect = true;
    setStatusRaw("수집을 중단하는 중…", "");
    window.ZetaAnalysis?.updateMainButton?.();
  };
  const CS = () => window.ZetaCollectStore;
  const handledJobs = new Set();
  // opts.attach: 진행 중인 작업에 붙기 / opts.adopt: 패널이 없는 동안 끝난 작업 결과 가져오기
  async function runLoad(opts = {}) {
    if (state.loading || window.ZetaCharacters?.isBusy()) return;
    state.loading = true;
    const startTab = await getActiveTab().catch(() => null);
    const runRoom = startTab && isZetaUrl(startTab.url) ? ZetaStore.roomIdFromUrl(startTab.url) : null;
    state.loadRoom = runRoom; // 이 작업이 속한 방 (다른 방으로 이동해도 바뀌지 않음)
    const inRoom = () =>
      !runRoom ||
      !window.ZetaRoomJobs ||
      window.ZetaRoomJobs._current() === runRoom ||
      window.ZetaRoomJobs._current() === null;
    const setStatus = (text, kind) => {
      if (inRoom()) setStatusRaw(text, kind);
    }; // 다른 방에서는 이 작업의 안내 문구를 현재 화면에 쓰지 않음 (다른 채팅방 작업 영역이 대신 표시)
    state.collectLoaded = null;
    window.ZetaAnalysis?.renderStats?.();
    button.disabled = true;
    window.ZetaAnalysis?.updateMainButton?.();
    setStatus(opts.attach ? "진행 중인 수집을 이어서 보여드릴게요…" : "불러오는 중…");
    let completedRoom = null;
    try {
      let data = opts.adopt || (await fetchConversation());
      const roomId = ZetaStore.roomIdFromUrl(data.meta?.tabUrl);
      // 5단계: 처음/"전체 다시 확인"이면 위로 스크롤해 처음까지 수집, 이후엔 현재 화면의 새 메시지만
      if (
        !opts.adopt &&
        window.ZetaAnalysis &&
        (opts.attach || (await window.ZetaAnalysis.needsFullScan(data, state.forceFull)))
      ) {
        state.cancelCollect = false;
        state.collecting = true;
        window.ZetaAnalysis?.updateMainButton?.(); // 메인 버튼 → 수집 중단
        let resume = false,
          anchors = null;
        if (!opts.attach && roomId && CS()) {
          anchors = (await window.ZetaAnalysis?.catchupAnchors?.(data, state.forceFull)) || null; // 저장분이 있으면 새 메시지만 따라잡기
          const m = await CS()
            .loadMeta(roomId)
            .catch(() => null);
          resume = !anchors && !state.forceFull && !!m && CS().RESUMABLE.includes(m.state) && m.count > 0; // 중단된 체크포인트 있으면 이어서
          if (!resume && !anchors && m)
            await CS()
              .clear(roomId)
              .catch(() => {}); // 처음부터 다시: 이전 체크포인트 정리 (따라잡기는 기존 체크포인트를 건드리지 않음)
        }
        setStatus(
          anchors
            ? "새 대화만 이어서 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
            : resume
              ? "저장된 수집분에서 이어서 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
              : "처음부터 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
        );
        try {
          data = await fullCollectConversation(data, (p) => setStatus(collectProgressText(p)), {
            attach: !!opts.attach,
            resume,
            anchors,
          });
        } catch (err) {
          console.error("[Zeta Companion] 전체 수집 실패:", err?.message);
          data.meta.fullCollect = {
            complete: false,
            reason: "COLLECT_FAILED",
            loaded: data.messages.length,
            message: err?.message,
          };
        } finally {
          state.collecting = false;
          state.forceFull = false;
        }
      }
      state.conversation = data;
      state.error = null;
      const fc = data.meta.fullCollect;
      if (fc?.complete) completedRoom = roomId;
      if (fc?.complete && data.meta?.jobId) handledJobs.add(data.meta.jobId); // 완료 처리한 작업은 복구 때 다시 가져오지 않음 (중단된 작업은 같은 id로 재개되므로 제외)
      setStatus(
        fc
          ? fc.complete
            ? fc.mode === "catchup"
              ? `새 대화를 이어서 불러왔어요. (이어 붙인 구간 ${data.messages.length}개 확인)`
              : `대화 ${data.messages.length}개를 처음부터 끝까지 불러왔어요.`
            : `모은 ${data.messages.length}개는 저장돼 있어요. (${collectFailText(fc.reason, fc.detail)})`
          : `대화 ${data.messages.length}개를 불러왔어요.`,
        fc && !fc.complete ? "error" : "ok"
      );
    } catch (err) {
      console.error("[Zeta Companion]", err);
      state.conversation = null; // 다른 방 오래된 데이터 오해 방지
      state.error = toUiError(err);
      setStatus(state.error.message, "error");
    } finally {
      state.loading = false;
      state.loadRoom = null;
      state.collectLoaded = null;
      button.disabled = false;
      state.collecting = false;
      renderChat();
      refreshNotice(); // 탭은 그대로 유지 (대화 기록은 개발자용)
      // 3단계: 대화 로드 후 프로필 자동 수집 (백그라운드, 대기 안 함)
      // 4단계: 수집 끝난 뒤(팝업 충돌 방지) AI 분석. 동의·키 없으면 API 호출 없이 안내만 갱신
      const fcDone = state.conversation?.meta?.fullCollect;
      if (state.conversation && !(fcDone && fcDone.complete !== true)) {
        // 수집 완료(또는 빠른 불러오기)일 때만 프로필·분석
        const conv = state.conversation;
        state.pipelineBusy = true; // 프로필·분석이 끝날 때까지 메인 버튼 잠금
        const collecting = window.ZetaCharacters
          ? Promise.resolve(window.ZetaCharacters.collect(conv)).catch(() => {})
          : Promise.resolve();
        collecting
          .then(() => (window.ZetaAnalysis ? window.ZetaAnalysis.onConversationLoaded(conv) : null))
          .then(() => finishCheckpoint(completedRoom))
          .catch(() => {})
          .then(() => {
            state.pipelineBusy = false;
            window.ZetaAnalysis?.updateMainButton?.();
          });
      }
      window.ZetaAnalysis?.updateMainButton?.();
    }
  }

  // 완료된 체크포인트는 zc:conv에 반영된 것을 확인한 뒤에만 정리 (반영 실패 시 남겨서 다음에 다시 가져옴)
  async function finishCheckpoint(roomId) {
    if (!roomId || !CS()) return;
    const conv = await window.AiStore?.loadConversation(roomId).catch(() => null);
    if (conv?.sync?.initialCollectionCompleted)
      await CS()
        .clear(roomId)
        .catch(() => {});
  }

  // 패널을 열었을 때/탭·방이 바뀌었을 때: 진행 중 작업에 붙기, 끝난 작업 가져오기, 중단된 작업 안내
  let restoring = false;
  async function restoreCollect() {
    if (state.loading || restoring || !CS()) return;
    restoring = true;
    try {
      const tab = await getActiveTab();
      const roomId = tab?.id && isZetaUrl(tab.url) ? ZetaStore.roomIdFromUrl(tab.url) : null;
      if (!roomId) return;
      const meta = await CS().loadMeta(roomId);
      if (!meta) return;
      if (meta.state === "running" || meta.state === "verifying") {
        const alive = await probeJob(tab.id);
        if (alive) {
          await runLoad({ attach: true });
          return;
        }
        if (Date.now() - (meta.updatedAt || 0) > 8000)
          await CS().patchMeta(roomId, { state: "interrupted", reason: "NO_ACTIVE_JOB" });
        else return;
      }
      const cur = await CS().loadMeta(roomId);
      if (cur.state === "complete") {
        if (handledJobs.has(cur.jobId)) return;
        handledJobs.add(cur.jobId);
        const saved = await CS().load(roomId);
        if (saved?.messages.length) {
          const base = {
            ok: true,
            messages: saved.messages,
            meta: {
              ...(cur.contentMeta || {}),
              jobId: cur.jobId,
              fullCollect: cur.fullCollect,
              tabId: tab.id,
              frameId: cur.frameId,
              tabUrl: tab.url,
              tabTitle: window.ZetaRoomJobs?.titleOf(roomId) || "",
            },
          };
          await runLoad({ adopt: base });
        }
      } else if (CS().RESUMABLE.includes(cur.state)) {
        // 안내 문구는 지금 화면의 방과 작업의 방이 같을 때만
        const nowTab = await getActiveTab();
        const nowRoom = nowTab?.id && isZetaUrl(nowTab.url) ? ZetaStore.roomIdFromUrl(nowTab.url) : null;
        if (nowRoom !== roomId || (cur.roomId && cur.roomId !== roomId)) return;
        setStatus(`모은 ${cur.count}개는 저장돼 있어요. (${collectFailText(cur.reason, cur.detail)})`, "error");
      }
    } catch (err) {
      console.debug("[Zeta Companion] 수집 상태 복구 실패:", err?.message);
    } finally {
      restoring = false;
    }
  }

  // 진행 중인 content job이 실제로 살아 있는지 (재주입해도 job은 유지됨)
  async function probeJob(tabId) {
    try {
      const frameIds = await injectIntoFrames(tabId);
      for (const frameId of frameIds) {
        const st = await chrome.tabs.sendMessage(tabId, { type: MSG_COLLECT.status }, { frameId }).catch(() => null);
        if (st?.ok && st.state === "running") return true;
      }
    } catch {
      /* 연결 실패 = 없음 */
    }
    return false;
  }

  // 메인 버튼: 상태에 따라 분석/재시도/불러오기 (문구·action은 analysisUi.updateMainButton이 결정)
  button.addEventListener("click", () => {
    const act = state.forceFull ? "load" : button.dataset.action;
    if (act === "analyze") window.ZetaAnalysis?.analyzeNow();
    else if (act === "retry") window.ZetaAnalysis?.retryNow();
    else if (act === "cancel")
      window.ZetaAnalysis?.cancelNow(); // AI 분석 중단 (수집 중단과 별개)
    else if (act === "cancel-collect")
      cancelCollect(); // 대화 수집 중단
    else if (act === "settings") showSettings();
    else if (act !== "none") runLoad();
  });
  window.ZetaRoomJobs?.onRoomChange((room) => {
    // 방이 바뀌면 이전 방의 상태 문구·수집 중단 버튼이 남지 않게 정리 (새 방의 상태는 아래 복구가 다시 채움)
    if (state.loadRoom && state.loadRoom === room) return; // 작업 중이던 방으로 돌아옴 → 그대로
    setStatusRaw("", "");
    window.ZetaAnalysis?.updateMainButton?.();
  });
  restoreCollect();
  let restoreTimer = null;
  const scheduleRestore = () => {
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(restoreCollect, 400);
  };
  chrome.tabs.onActivated.addListener(scheduleRestore);
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.url) scheduleRestore();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(changes).some((k) => /^zc:collect:[^:]+$/.test(k))) scheduleRestore();
  });
}

// ---------- 개발자 정보 표시 / 설정 열기 ----------
// .dev-only 요소는 기본 숨김. 체크 시 body.dev-mode (보기 설정만 localStorage에 기억)
function setupDevMode() {
  const box = document.getElementById("dev-mode");
  let on = false;
  try {
    on = localStorage.getItem("zc:dev") === "1";
  } catch {
    /* 저장소 불가 → 기본 숨김 */
  }
  const apply = (v) => {
    document.body.classList.toggle("dev-mode", v);
    if (box) box.checked = v;
  };
  apply(on);
  box?.addEventListener("change", () => {
    apply(box.checked);
    try {
      localStorage.setItem("zc:dev", box.checked ? "1" : "0");
    } catch {
      /* 무시 */
    }
  });
}

// ---------- 설정 화면 (메인과 별도 화면) ----------
// 메인 DOM은 숨기기만 함 → 선택 탭·분석 결과·상태 그대로 유지. 이벤트는 한 번만 등록
function showSettings() {
  document.getElementById("main-view").hidden = true;
  document.getElementById("settings-view").hidden = false;
  window.scrollTo?.(0, 0);
  document.getElementById("settings-back")?.focus();
}
function hideSettings() {
  document.getElementById("settings-view").hidden = true;
  document.getElementById("main-view").hidden = false;
  document.getElementById("open-settings")?.focus();
}
function setupSettingsView() {
  document.getElementById("open-settings")?.addEventListener("click", showSettings);
  document.getElementById("settings-back")?.addEventListener("click", hideSettings);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !document.getElementById("settings-view").hidden) hideSettings();
  });
}

// ---------- 시작 ----------
document.addEventListener("DOMContentLoaded", () => {
  setupDevMode();
  setupSettingsView();
  const activate = setupTabs();
  renderChat();
  setupChatLoader(activate);
});
