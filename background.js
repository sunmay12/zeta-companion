// background.js — Service Worker
// 사이드 패널 열림 규칙만 담당 (화면 그리기는 sidepanel.js)

const ZETA_ORIGIN = "https://zeta-ai.io";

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

// 탭 주소 변경 시 (제타 → 타 사이트 등)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    updatePanelForTab(tabId, tab.url);
  }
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
