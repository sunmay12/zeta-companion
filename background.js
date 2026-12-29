// background.js — Service Worker
// 사이드 패널 열림 규칙만 담당 (화면 그리기는 sidepanel.js)

importScripts("storage/collectStore.js"); // 체크포인트 저장소 공용 (상태는 chrome.storage에만, SW 메모리엔 안 둠)

const ZETA_ORIGIN = "https://zeta-ai.io";
const MSG_COLLECT_PAUSE = "zeta-companion/collect-pause";

// 주어진 URL이 제타인지 판별
function isZeta(url) {
  if (!url) return false; // host_permissions 밖 탭은 url undefined
  try {
    return new URL(url).origin === ZETA_ORIGIN;
  } catch {
    return false;
  }
}

// 탭별 패널 on/off (제타일 때만 enabled: true)
async function updatePanelForTab(tabId, url) {
  try {
    await chrome.sidePanel.setOptions({
      tabId,
      path: "sidepanel.html",
      enabled: isZeta(url),
    });
  } catch (e) {
    // 탭이 이미 닫힘 등 — 무시 OK
    console.debug("[Zeta Companion] setOptions skipped:", e.message);
  }
}

// 초기화: 아이콘 클릭 = 패널 열기, 기본 "전체 탭 비활성"
async function init() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await chrome.sidePanel.setOptions({ enabled: false });

  // 이미 열린 탭도 한 번 검사
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) await updatePanelForTab(tab.id, tab.url);
  }
}

// 설치/업데이트·브라우저 시작 시 각 1회 초기화
chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

// ---------- 수집 작업 조율 (상태는 전부 storage) ----------
const RUNNING = ["running", "verifying"];

async function runningJobsOfTab(tabId) {
  try {
    return (await self.ZetaCollectStore.listMetas()).filter((m) => m.tabId === tabId && RUNNING.includes(m.state));
  } catch {
    return [];
  }
}

// 대상 채팅방이 바뀌면(SPA 이동 포함) 해당 작업을 일시정지 + 페이지에 알림
async function onTabNavigated(tabId, url) {
  const room = self.ZetaCollectStore.roomIdFromUrl(url);
  for (const m of await runningJobsOfTab(tabId)) {
    if (m.roomId === room) continue;
    await self.ZetaCollectStore.patchMeta(m.roomId, { state: "paused", reason: "ROOM_CHANGED" }, undefined, (cur) =>
      RUNNING.includes(cur.state)
    );
    chrome.tabs
      .sendMessage(tabId, { type: MSG_COLLECT_PAUSE, reason: "ROOM_CHANGED", roomId: m.roomId })
      .catch(() => {}); // 모든 프레임
  }
}

// 새로고침·탭 종료: 페이지 스크립트가 사라짐 → 중단 표시 (살아 있으면 다음 하트비트가 running으로 바로잡음)
async function markInterrupted(tabId, reason) {
  for (const m of await runningJobsOfTab(tabId)) {
    await self.ZetaCollectStore.patchMeta(m.roomId, { state: "interrupted", reason }, undefined, (cur) =>
      RUNNING.includes(cur.state)
    );
  }
}

// 탭 주소 변경 시 (제타 → 타 사이트 등)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    updatePanelForTab(tabId, tab.url);
  }
  if (changeInfo.url) onTabNavigated(tabId, changeInfo.url).catch(() => {});
  else if (changeInfo.status === "loading") markInterrupted(tabId, "PAGE_RELOADED").catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  markInterrupted(tabId, "TAB_CLOSED").catch(() => {});
});

// 탭 전환 시
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    updatePanelForTab(tabId, tab.url);
  } catch (e) {
    console.debug("[Zeta Companion] tab lookup failed:", e.message);
  }
});
