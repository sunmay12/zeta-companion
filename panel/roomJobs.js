// roomJobs.js — 채팅방별 작업 상태: 현재 방과 "다른 채팅방 작업"(수집·AI 분석) 분리 표시
// 수집 작업은 zc:collect:<roomId> 메타(storage), AI 분석은 zc:aijobs(방별 기록)에 저장 → 패널을 닫았다 열어도 복원
(function () {
  "use strict";
  const KEY = "zc:aijobs";
  const STALE_MS = 20000; // 하트비트 없는 진행 중 작업은 일시 중단으로 표시
  let current = null,
    listeners = [],
    timer = null;
  const area = () => chrome?.storage?.local;
  const CS = () => window.ZetaCollectStore;

  // 채팅방 이름: 제타 헤더 DOM (tab.title 은 사이트명이라 사용 안 함)
  const TITLE_SEL = '[data-testid="chat-header-profile"] span';
  const SITE_NAME = "제타";
  const titles = new Map(); // roomId → 마지막으로 읽은 이름
  const pending = new Set();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cleanTitle = (t) => {
    const v = String(t || "")
      .trim()
      .slice(0, 80);
    return v && v !== SITE_NAME ? v : "";
  };
  const titleOf = (roomId) => titles.get(roomId) || "";

  async function readOnce(tabId) {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: (sel) => document.querySelector(sel)?.textContent?.trim() || "",
        args: [TITLE_SEL],
      });
      for (const r of res || []) {
        const t = cleanTitle(r?.result);
        if (t) return t;
      }
    } catch {
      /* 탭 없음·접근 불가 → 빈 값 */
    }
    return "";
  }
  // DOM 아직 안 뜨면 재시도, 방 이동 직후 이전 방 제목이 남아 있으면 avoid 와 달라질 때까지 대기
  async function readTitle(tabId, roomId, { tries = 6, gap = 400, avoid = "" } = {}) {
    for (let i = 0; i < tries; i++) {
      const t = await readOnce(tabId);
      if (t && (t !== avoid || i === tries - 1)) {
        titles.set(roomId, t);
        return t;
      }
      if (i < tries - 1) await sleep(gap);
    }
    return titleOf(roomId);
  }
  // 비동기 갱신: 화면은 막지 않음. 읽으면 onTitle(title) 호출
  function ensureTitle(tabId, roomId, onTitle) {
    if (!tabId || !roomId || pending.has(roomId)) return;
    pending.add(roomId);
    const avoid = current && current !== roomId ? titleOf(current) : ""; // 아직 이전 방 화면 제목일 수 있음
    readTitle(tabId, roomId, { avoid: titles.has(roomId) ? "" : avoid })
      .then(async (t) => {
        if (!t) return;
        try {
          onTitle?.(t);
        } catch {
          /* 무시 */
        }
        render();
      })
      .finally(() => {
        pending.delete(roomId);
      });
  }
  // 작업 시작 시점용: 읽을 때까지 잠깐 기다림
  const titleFor = (tabId, roomId) =>
    titleOf(roomId) ? Promise.resolve(titleOf(roomId)) : readTitle(tabId, roomId, { tries: 3, gap: 300 });

  async function readAi() {
    try {
      return (await area().get(KEY))[KEY] || {};
    } catch {
      return {};
    }
  }
  async function writeAi(map) {
    try {
      await area().set({ [KEY]: map });
    } catch {
      /* 저장 실패 → 표시만 누락 */
    }
  }

  // AI 분석 상태 기록 (서비스 onChange에서 모든 방에 대해 호출). 저장은 상태 변화·진행률 변화 때만
  const lastSig = new Map();
  async function noteAi(roomId, st, title) {
    if (!roomId || !area()) return;
    const analyzing = st?.state === "analyzing" || st?.state === "cancelling";
    const pr = st?.progress || null;
    const done = pr ? pr.done : 0,
      total = pr ? pr.total : 0;
    const sig = `${st?.state}:${total ? Math.floor((done / total) * 50) : 0}`;
    if (sig === lastSig.get(roomId)) return;
    lastSig.set(roomId, sig);
    const map = await readAi(),
      prev = map[roomId];
    let state = null;
    if (analyzing) state = "running";
    else if (st?.state === "failed") state = "failed";
    else if (prev && prev.state === "running") state = st?.checkpoint ? "stopped" : "done"; // 진행 중이던 작업이 끝남
    if (!state) return;
    if (state === "done") {
      delete map[roomId];
      await writeAi(map);
      render();
      return;
    } // 완료는 목록에서 제거
    map[roomId] = {
      roomId,
      title: cleanTitle(title) || prev?.title || "",
      state,
      done: analyzing ? done : prev?.done || 0,
      total: analyzing ? total : prev?.total || 0,
      updatedAt: Date.now(),
    };
    await writeAi(map);
    render();
  }

  function setCurrent(roomId) {
    if (roomId === current) return;
    current = roomId;
    listeners.forEach((fn) => {
      try {
        fn(roomId);
      } catch {
        /* 무시 */
      }
    });
    if (roomId)
      readAi().then((m) => {
        if (m[roomId] && m[roomId].state !== "running") {
          delete m[roomId];
          writeAi(m);
        }
      }); // 돌아온 방의 지난 알림은 정리 (진행 중이면 유지)
    render();
  }
  const onRoomChange = (fn) => listeners.push(fn);

  // 표시용 행 만들기 (현재 방 제외). 상태: running / paused / done / failed
  async function collectRows(now) {
    const out = [];
    let metas = [];
    try {
      metas = CS() ? await CS().listMetas() : [];
    } catch {
      /* 없음 */
    }
    for (const m of metas) {
      if (!m.roomId || m.roomId === current || m.state === "cancelled") continue;
      let state =
        m.state === "complete"
          ? "done"
          : m.state === "failed"
            ? "failed"
            : m.state === "paused" || m.state === "interrupted"
              ? "paused"
              : "running";
      if (state === "running" && now - (m.updatedAt || 0) > STALE_MS) state = "paused";
      if (state === "done") continue; // 완료는 숨김
      out.push({
        roomId: m.roomId,
        title: cleanTitle(m.roomTitle),
        kind: "collect",
        state,
        count: m.count || 0,
        at: m.updatedAt || 0,
      });
    }
    return out;
  }
  async function aiRows(now) {
    const map = await readAi(),
      out = [];
    for (const r of Object.values(map)) {
      if (!r || r.roomId === current) continue;
      let state =
        r.state === "done" ? "done" : r.state === "failed" ? "failed" : r.state === "stopped" ? "paused" : "running";
      if (state === "running" && now - (r.updatedAt || 0) > STALE_MS * 3) state = "paused"; // 패널이 닫혀 분석이 멈춘 경우
      if (state === "done") continue; // 완료는 숨김
      out.push({
        roomId: r.roomId,
        title: r.title || "",
        kind: "ai",
        state,
        pct: r.total ? Math.round((r.done / r.total) * 100) : null,
        at: r.updatedAt || 0,
      });
    }
    return out;
  }

  const KIND = { collect: "대화 수집", ai: "AI 분석" };
  // 아이콘(lucide): 대화 수집=messages-square, AI 분석=sparkles. 회색 단색 장식용 SVG
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PATHS = {
    collect: [
      "M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z",
      "M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1",
    ],
    ai: [
      "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z",
      "M20 3v4",
      "M22 5h-4",
      "M4 17v2",
      "M5 18H3",
    ],
  };
  function iconEl(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const d of ICON_PATHS[kind]) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }
  // 상태 배지: 채팅 모음 화면(카드)은 '일시 중단', 방 안(미니)은 '중단됨'
  const BADGE = { running: { collect: "수집 중", ai: "분석 중" }, paused: "일시 중단", failed: "실패", done: "완료" };
  const subText = (r, mini) => {
    const parts = [KIND[r.kind]];
    if (r.kind === "collect" && r.count) parts.push(`${r.count}개 저장`);
    if (r.kind === "ai" && r.pct != null && !mini) parts.push(`${r.pct}%`);
    if (r.state === "paused") parts.push("일시 중단");
    if (r.state === "failed") parts.push(r.reason || "오류");
    return parts.join(" · ");
  };
  let rendering = false,
    again = false;
  async function render() {
    const box = document.getElementById("other-jobs"),
      list = document.getElementById("other-jobs-list");
    if (!box || !list) return;
    if (rendering) {
      again = true;
      return;
    }
    rendering = true;
    try {
      do {
        again = false;
        const now = Date.now();
        const rows = [...(await collectRows(now)), ...(await aiRows(now))];
        // 이름 비어 있으면 저장된 대화 제목으로 보충
        for (const r of rows)
          if (!(r.title = titleOf(r.roomId) || r.title)) {
            try {
              r.title = cleanTitle((await window.AiStore?.loadConversation(r.roomId))?.title);
            } catch {
              /* 이름 없음 */
            }
            r.title ||= "이름 없는 채팅방";
          }
        rows.sort((a, b) => (a.state === "running" ? 0 : 1) - (b.state === "running" ? 0 : 1) || b.at - a.at);
        const mini = !!current; // 방 안: 한 줄 미니 / 채팅 모음 화면: 상세 카드
        box.classList.toggle("is-mini", mini);
        box.classList.toggle("is-list", !mini);
        list.textContent = "";
        for (const r of rows) {
          const li = document.createElement("li");
          li.className = `oj-item is-${r.state}`;
          li.dataset.room = r.roomId;
          li.dataset.kind = r.kind;
          const ico = document.createElement("span");
          ico.className = "oj-ico";
          ico.append(iconEl(r.kind));
          ico.setAttribute("aria-hidden", "true");
          const body = document.createElement("div");
          body.className = "oj-body";
          const name = document.createElement("span");
          name.className = "oj-name";
          name.textContent = r.title;
          name.title = r.title;
          const sub = document.createElement("span");
          sub.className = "oj-sub";
          sub.textContent = subText(r, mini);
          body.append(name, sub);
          if (!mini && r.pct != null && r.state === "running") {
            const bar = document.createElement("div");
            bar.className = "oj-bar";
            const fill = document.createElement("i");
            fill.style.width = `${Math.min(100, r.pct)}%`;
            bar.append(fill);
            body.append(bar);
          }
          const st = document.createElement("span");
          st.className = "oj-state";
          st.textContent =
            r.state === "running" ? BADGE.running[r.kind] : r.state === "paused" && mini ? "중단됨" : BADGE[r.state];
          li.append(ico, body, st);
          list.append(li); // textContent로만 채움 (대화 이름·내용을 HTML로 해석하지 않음)
        }
        box.hidden = rows.length === 0; // 작업 없으면 영역 전체 숨김
      } while (again);
    } finally {
      rendering = false;
    }
  }

  function start() {
    try {
      chrome.storage.onChanged.addListener((ch, a) => {
        if (
          a === "local" &&
          Object.keys(ch).some((k) => k === KEY || /^zc:collect:[^:]+$/.test(k) || k === "zc:collect-index")
        )
          render();
      });
    } catch {
      /* 변경 감지 불가 → 타이머 갱신만 */
    }
    timer = setInterval(render, 5000); // 오래된 진행 중 → 일시 중단 판정 갱신
    render();
  }
  document.addEventListener("DOMContentLoaded", start);
  window.ZetaRoomJobs = {
    noteAi,
    setCurrent,
    onRoomChange,
    render,
    ensureTitle,
    titleFor,
    titleOf,
    cleanTitle,
    _current: () => current,
  };
})();
