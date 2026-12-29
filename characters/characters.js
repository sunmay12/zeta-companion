// characters.js — 3단계: 캐릭터 프로필 자동 수집 + 등장인물 탭 표시 (content.js: 클릭·읽기·닫기 수행 / storage.js: 데이터 모양·병합·저장)
// 안전: 한 번에 한 캐릭터(열기→읽기→닫기). 시작 전 열린 패널 있으면 중단(사용자 것 안 닫음), CLOSE_FAILED면 클릭 중단
// 실패해도 originalProfile/conversationAnalysis 유지. 대화 내용은 전송 안 함 (chrome.storage.local만)

(() => {
  "use strict";

  // content.js MSG_PROFILE과 동일 문자열 필수
  const MSG = {
    state: "zeta-companion/profile-state",
    open: "zeta-companion/profile-open",
    read: "zeta-companion/profile-read",
    close: "zeta-companion/profile-close",
    cancel: "zeta-companion/profile-cancel",
    goto: "zeta-companion/profile-goto",
    scrollSave: "zeta-companion/profile-scroll-save",
    scrollRestore: "zeta-companion/profile-scroll-restore",
    userState: "zeta-companion/user-profile-state",
    userRead: "zeta-companion/user-profile-read",
    userClose: "zeta-companion/user-profile-close",
    chatRead: "zeta-companion/chat-profile-read",
  };

  const READ_TIMEOUT_MS = 4000;
  const ROW_TRIES = 4; // 1회 수집당 인물 1명의 시도 행 수 (다음 수집은 다른 행부터)

  const ERROR_TEXT = {
    ROOM_UNKNOWN: "채팅방 주소(/rooms/…)를 확인하지 못해서 저장할 수 없어요.",
    ROOM_CHANGED: "채팅방이 바뀌어서 수집을 멈췄어요.",
    PANEL_ALREADY_OPEN:
      "이미 열려 있는 프로필/패널이 있어서 건드리지 않고 멈췄어요. 닫은 뒤 '다시 수집'을 눌러 주세요.",
    AVATAR_NOT_FOUND: "프로필 버튼을 찾지 못했어요. 다른 대화 위치에서 다시 확인할 수 있어요.",
    AVATAR_NOT_IN_ROW: "프로필 버튼을 찾지 못했어요. 다른 대화 위치에서 다시 확인할 수 있어요.",
    ROW_NOT_RENDERED: "프로필 버튼을 찾지 못했어요. 다른 대화 위치에서 다시 확인할 수 있어요.",
    NO_CANDIDATE_ROW: "프로필 버튼을 찾지 못했어요. 다른 대화 위치에서 다시 확인할 수 있어요.",
    SCROLL_NOT_MOVING: "채팅 목록이 움직이지 않아 해당 대화 위치로 이동하지 못했어요.",
    SCROLLER_NOT_FOUND: "채팅 목록(스크롤 영역)을 찾지 못했어요.",
    OPEN_TIMEOUT: "프로필 버튼을 찾았지만 팝업이 열리지 않았어요.",
    NAME_MISMATCH: "열린 프로필의 이름이 달라서 연결하지 않았어요.",
    EXPAND_FAILED: "더보기를 눌렀지만 펼쳐졌는지 확인하지 못했어요.",
    EMPTY_DESCRIPTION: "프로필은 열렸지만 내용을 가져오지 못했어요.",
    CLOSE_FAILED: "프로필 창을 닫지 못해서 수집을 멈췄어요. 직접 닫아 주세요.",
    TRANSPORT: "제타 페이지와 통신하지 못했어요.",
    NO_REPLY: "제타 페이지가 응답하지 않았어요.",
    PROFILE_FAILED: "프로필을 읽는 중 오류가 났어요.",
    CONTENT_SCRIPT_UNREACHABLE: "제타 페이지와 연결하지 못했어요.",
  };
  const errText = (e) => ERROR_TEXT[e?.code] || e?.message || "알 수 없는 오류";

  class RunError extends Error {
    constructor(code, message, detail) {
      super(message || ERROR_TEXT[code] || code);
      this.code = code;
      this.detail = detail;
    }
  }

  // 화면이 그리는 전부: roomId, room(저장 데이터), run(진행/마지막 수집), 저장 오류, 이번 대화에서 연결 못한 인물
  const view = { roomId: null, room: null, run: null, storageError: null, unnamed: 0, realMode: false, openId: null }; // openId: 지금 펼쳐진 인물(한 번에 하나)

  const $panel = () => document.getElementById("panel-characters");
  const isBusy = () => !!view.run && !view.run.finished;

  // ---------- 프레임과의 통신 ----------
  function sendToFrame(tabId, frameId, msg, margin = 2000) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, error: { code: "NO_REPLY", message: ERROR_TEXT.NO_REPLY } }),
        (msg.timeoutMs || 0) + margin
      );
    });
    const call = chrome.tabs
      .sendMessage(tabId, msg, { frameId })
      .then((r) => r ?? { ok: false, error: { code: "TRANSPORT", message: ERROR_TEXT.TRANSPORT } })
      .catch((e) => ({ ok: false, error: { code: "TRANSPORT", message: e?.message || ERROR_TEXT.TRANSPORT } }));
    return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
  }

  // 열린 프로필 패널 제목들 (프레임별)
  async function openPanels(run, frameIds) {
    const answers = await Promise.all(
      frameIds.map(async (frameId) => ({ frameId, r: await sendToFrame(run.tabId, frameId, { type: MSG.state }) }))
    );
    return answers.flatMap((a) => (a.r.ok ? a.r.panels.map((p) => ({ frameId: a.frameId, title: p.title })) : []));
  }

  // 결정적 답(found/mismatch/내용 오류)을 먼저 준 프레임 채택, 없으면 null
  function firstDecisive(promises, isDecisive) {
    return new Promise((resolve) => {
      let left = promises.length;
      if (!left) return resolve(null);
      promises.forEach((p) =>
        p.then((v) => {
          if (isDecisive(v)) resolve(v);
          else if (--left === 0) resolve(null);
        })
      );
    });
  }

  const TRANSPORT_CODES = new Set(["TRANSPORT", "NO_REPLY"]);

  async function readFromAnyFrame(run, frameIds, name, linked = false) {
    const requestId = crypto.randomUUID();
    run.requestId = requestId;
    const calls = frameIds.map((frameId) =>
      sendToFrame(run.tabId, frameId, { type: MSG.read, name, requestId, timeoutMs: READ_TIMEOUT_MS, linked }).then(
        (r) => ({ frameId, r })
      )
    );
    const hit = await firstDecisive(calls, ({ r }) => {
      if (r.ok) return r.status === "found" || r.status === "mismatch";
      return !TRANSPORT_CODES.has(r.error?.code); // 내용 오류 (EXPAND_FAILED, EMPTY_DESCRIPTION 등)
    });
    // 나머지 프레임 대기는 종료
    for (const frameId of frameIds) sendToFrame(run.tabId, frameId, { type: MSG.cancel, requestId }).catch(() => {});
    run.requestId = null;
    return hit; // { frameId, r } | null
  }

  // 열린 패널 전부 닫고 닫힘 확인 (시작 전 열린 패널 없음을 확인했으므로 지금 열린 건 우리가 연 것)
  async function closeOpened(run, frameIds, hintTitle) {
    const panels = await openPanels(run, frameIds);
    for (const p of panels) {
      const res = await sendToFrame(
        run.tabId,
        p.frameId,
        { type: MSG.close, title: p.title || hintTitle, timeoutMs: 1500 },
        3500
      );
      if (!res.ok) throw new RunError("CLOSE_FAILED", ERROR_TEXT.CLOSE_FAILED, { title: p.title, error: res.error });
    }
    const left = await openPanels(run, frameIds);
    if (left.length) throw new RunError("CLOSE_FAILED", ERROR_TEXT.CLOSE_FAILED, { titles: left.map((l) => l.title) });
  }

  async function assertSameRoom(run) {
    let tab;
    try {
      tab = await chrome.tabs.get(run.tabId);
    } catch {
      throw new RunError("ROOM_CHANGED");
    }
    if (ZetaStore.roomIdFromUrl(tab.url) !== run.roomId) throw new RunError("ROOM_CHANGED");
  }

  // ---------- 한 번의 시도: (지정한 행에서) 열기 → 읽기 → 닫기 ----------
  // opts.rowKey: 그 메시지 행 안에서만 프로필 버튼 탐색. opts.linked: 팝업 이름이 말풍선 이름으로 시작해도('에드먼드' ↔ '에드먼드 휘트모어') 같은 인물 인정 (버튼이 그 말풍선 블록에서 눌렸으므로)
  // 반환 { ok:true, profile } | { ok:false, error } — 닫기 실패 등 치명 문제는 RunError throw (호출측이 저장 후 중단)
  async function attemptOnce(run, c, frameIds, opts = {}) {
    const { rowKey = null, linked = false } = opts;
    const pre = await openPanels(run, frameIds);
    if (pre.length) throw new RunError("PANEL_ALREADY_OPEN", null, { titles: pre.map((p) => p.title) });

    let outcome;
    let closeError = null;
    let clicked = false; // 우리가 클릭했을 때만 닫기 (사용자가 연 창은 절대 안 닫음)
    try {
      const open = await sendToFrame(run.tabId, run.frameId, {
        type: MSG.open,
        name: c.name,
        imageKey: c.imageKey,
        rowKey,
      });
      if (!open.ok) {
        if (open.error?.code === "PANEL_ALREADY_OPEN")
          throw new RunError("PANEL_ALREADY_OPEN", null, open.error.detail);
        return { ok: false, error: open.error };
      }
      clicked = true;

      let hit = await readFromAnyFrame(run, frameIds, c.name, linked);
      if (!hit && !run.abort) {
        // 안 열렸으면(열린 패널 0) 한 번만 재클릭, 열려 있기만 하면 재읽기만
        const now = await openPanels(run, frameIds);
        if (!now.length) {
          const again = await sendToFrame(run.tabId, run.frameId, {
            type: MSG.open,
            name: c.name,
            imageKey: c.imageKey,
            rowKey,
          });
          if (again.ok) hit = await readFromAnyFrame(run, frameIds, c.name, linked);
        } else {
          hit = await readFromAnyFrame(run, frameIds, c.name, linked);
        }
      }

      if (!hit && run.abort) outcome = { aborted: true };
      else if (!hit) outcome = { ok: false, error: { code: "OPEN_TIMEOUT", message: ERROR_TEXT.OPEN_TIMEOUT } };
      else if (!hit.r.ok) outcome = { ok: false, error: hit.r.error };
      else if (hit.r.status === "mismatch") {
        outcome = {
          ok: false,
          error: {
            code: "NAME_MISMATCH",
            message: `${ERROR_TEXT.NAME_MISMATCH} (열린 이름: ${hit.r.titles.join(", ")})`,
          },
        };
      } else
        outcome = {
          ok: true,
          profile: {
            description: hit.r.description,
            title: hit.r.title,
            expanded: hit.r.expanded,
            hadToggle: hit.r.hadToggle,
          },
        };
    } finally {
      if (clicked) {
        try {
          await closeOpened(run, frameIds, c.name); // 열린 게 없으면 no-op
          // 중단 직전 클릭 후 창 미표시(느린 팝업)면 잠깐 기다렸다 닫음 (우리가 연 창만)
          if (run.abort && !outcome?.ok) {
            for (const t0 = Date.now(); Date.now() - t0 < 2000; ) {
              if ((await openPanels(run, frameIds)).length) {
                await closeOpened(run, frameIds, c.name);
                break;
              }
              await new Promise((r) => setTimeout(r, 150));
            }
          }
        } catch (e) {
          closeError = e;
        }
      }
    }
    if (closeError) {
      // 읽은 내용도 같이 전달 (호출측이 먼저 저장 가능)
      closeError.outcome = outcome;
      throw closeError;
    }
    return outcome;
  }

  // ---------- 인물 한 명 수집 (현재 화면 → 수집된 대화의 메시지 행 순서로) ----------
  // 이 인물 말풍선이 있는 행 목록: 최신순, 시도한 행(triedRows)은 뒤로
  function candidateRows(run, c, tried) {
    const msgs = run.conversation?.messages || [];
    const byRow = new Map();
    msgs.forEach((m, i) => {
      if (m?.type !== "character" || !m.rowKey) return;
      if (ZetaStore.characterIdFor((m.speaker ?? "").trim()) !== c.id) return;
      // '프로필 버튼 있는 형태'(전용 이미지 + alt==이름)의 행만
      if (!ZetaStore.deriveCandidates([m]).linked.length) return;
      byRow.set(m.rowKey, { rowKey: m.rowKey, rowIndex: Number.isInteger(m.index) ? m.index : null, pos: i });
    });
    const rows = [...byRow.values()].sort((a, b) => b.pos - a.pos); // 최신 → 과거
    return [...rows.filter((r) => !tried.has(r.rowKey)), ...rows.filter((r) => tried.has(r.rowKey))];
  }

  async function scrollSave(run) {
    if (run.scrollSaved) return;
    const r = await sendToFrame(run.tabId, run.frameId, { type: MSG.scrollSave });
    run.scrollSaved = !!r?.ok; // 저장 실패해도 수집 계속 (복원만 불가)
  }
  async function scrollRestore(run) {
    if (!run.scrollSaved) return;
    run.scrollSaved = false;
    await sendToFrame(run.tabId, run.frameId, { type: MSG.scrollRestore, timeoutMs: 4000 }, 4000);
  }

  // 반환: { ok:true, profile } | { ok:false, error, state, triedRows, attempts } | { aborted:true }
  async function collectOne(run, c, frameIds) {
    const rec = view.room?.characters?.[c.id];
    const tried = new Set(rec?.collection?.triedRows || []);
    const triedNow = [];
    let attempts = 0;
    let last = null;
    const done = (o) => ({ ...o, triedRows: triedNow, attempts });
    try {
      // A) 현재 화면에 프로필 버튼 있으면 바로 (기존 방식, 화면 전체 탐색)
      attempts += 1;
      const first = await attemptOnce(run, c, frameIds);
      if (first.aborted) return first;
      if (first.ok) return done(first);
      last = first.error;
      if (ZetaStore.stateForErrorCode(last?.code) === "EXTRACTION_FAILED" || last?.code === "PANEL_ALREADY_OPEN")
        return done({ ok: false, error: last });

      // B) 못 찾음/안 열림 → 수집된 대화에서 이 인물 메시지 행으로 이동해 그 행 안에서 탐색
      const rows = candidateRows(run, c, tried).slice(0, ROW_TRIES);
      if (!rows.length && ZetaStore.stateForErrorCode(last?.code) === "NOT_FOUND") {
        last = { code: "NO_CANDIDATE_ROW", message: ERROR_TEXT.NO_CANDIDATE_ROW };
      }
      const verified = !!run.conversation?.meta?.fullCollect?.verified;
      for (const row of rows) {
        if (run.abort) return { aborted: true };
        await scrollSave(run);
        const g = await sendToFrame(
          run.tabId,
          run.frameId,
          { type: MSG.goto, rowKey: row.rowKey, rowIndex: verified ? row.rowIndex : null, timeoutMs: 60000 },
          15000
        );
        triedNow.push(row.rowKey);
        if (!g.ok) {
          last =
            g.error?.code === "TRANSPORT" || g.error?.code === "NO_REPLY"
              ? g.error
              : { code: "ROW_NOT_RENDERED", message: ERROR_TEXT.ROW_NOT_RENDERED };
          continue;
        }
        attempts += 1;
        const r = await attemptOnce(run, c, frameIds, { rowKey: row.rowKey, linked: true });
        if (r.aborted) return r;
        if (r.ok) return done(r);
        last = r.error;
        if (r.error?.code === "PANEL_ALREADY_OPEN") break;
        // 팝업은 열렸으나 내용 비었거나 이름 다름: 다른 행도 같을 가능성 큼 → 여기서 멈추고 '추출 실패'로 기록
        if (ZetaStore.stateForErrorCode(r.error?.code) === "EXTRACTION_FAILED") break;
        // 그 외(NOT_FOUND / ACCESS_FAILED)는 다른 행에서 재시도
      }
      return done({ ok: false, error: last || { code: "AVATAR_NOT_FOUND", message: ERROR_TEXT.AVATAR_NOT_FOUND } });
    } finally {
      await scrollRestore(run).catch(() => {}); // 오류·중단이어도 사용자 스크롤 위치 복원
    }
  }

  // ---------- 주인공(나) 프로필: 내 말풍선 프로필 버튼 → '추천 대화 프로필' 선택 화면 읽기 → 닫기 ----------
  // 읽기 전용: 화면 안의 어떤 프로필도 클릭하지 않음 (선택 변경 금지). 열기/닫기만. 캐릭터 수집과 같은 안전 규칙(열린 창 있으면 중단, 닫기 실패 시 중단)
  async function userScreens(run, frameIds) {
    const answers = await Promise.all(
      frameIds.map(async (frameId) => ({ frameId, r: await sendToFrame(run.tabId, frameId, { type: MSG.userState }) }))
    );
    return answers.filter((a) => a.r.ok && a.r.open).map((a) => a.frameId);
  }

  async function readUserFromAnyFrame(run, frameIds) {
    const requestId = crypto.randomUUID();
    run.requestId = requestId;
    const calls = frameIds.map((frameId) =>
      sendToFrame(run.tabId, frameId, { type: MSG.userRead, requestId, timeoutMs: READ_TIMEOUT_MS }).then((r) => ({
        frameId,
        r,
      }))
    );
    const hit = await firstDecisive(calls, ({ r }) =>
      r.ok ? ["found", "not_selected", "ambiguous"].includes(r.status) : !TRANSPORT_CODES.has(r.error?.code)
    );
    for (const frameId of frameIds) sendToFrame(run.tabId, frameId, { type: MSG.cancel, requestId }).catch(() => {});
    run.requestId = null;
    return hit;
  }

  async function closeUserScreens(run, frameIds) {
    for (const frameId of await userScreens(run, frameIds)) {
      const res = await sendToFrame(run.tabId, frameId, { type: MSG.userClose, timeoutMs: 1500 }, 3500);
      if (!res.ok) throw new RunError("CLOSE_FAILED", ERROR_TEXT.CLOSE_FAILED, { error: res.error });
    }
    if ((await userScreens(run, frameIds)).length) throw new RunError("CLOSE_FAILED", ERROR_TEXT.CLOSE_FAILED);
  }

  // 반환 { ok:true, profile } | { ok:false, error } | { ok:false, notSelected:true } | { aborted:true }
  async function attemptUserOnce(run, u, frameIds, rowKey = null) {
    if ((await userScreens(run, frameIds)).length || (await openPanels(run, frameIds)).length)
      throw new RunError("PANEL_ALREADY_OPEN", null, { titles: ["내 프로필"] });
    let outcome,
      closeError = null,
      clicked = false;
    try {
      const openMsg = { type: MSG.open, name: u.name, imageKey: u.imageKey, rowKey };
      const open = await sendToFrame(run.tabId, run.frameId, openMsg);
      if (!open.ok) {
        if (open.error?.code === "PANEL_ALREADY_OPEN")
          throw new RunError("PANEL_ALREADY_OPEN", null, open.error.detail);
        return { ok: false, error: open.error };
      }
      clicked = true;
      let hit = await readUserFromAnyFrame(run, frameIds);
      if (!hit && !run.abort) {
        // 안 열렸으면 한 번만 재클릭 (열려 있으면 재읽기)
        if (!(await userScreens(run, frameIds)).length) {
          const again = await sendToFrame(run.tabId, run.frameId, openMsg);
          if (again.ok) hit = await readUserFromAnyFrame(run, frameIds);
        } else hit = await readUserFromAnyFrame(run, frameIds);
      }
      if (!hit && run.abort) outcome = { aborted: true };
      else if (!hit) outcome = { ok: false, error: { code: "OPEN_TIMEOUT", message: ERROR_TEXT.OPEN_TIMEOUT } };
      else if (!hit.r.ok) outcome = { ok: false, error: hit.r.error };
      else if (hit.r.status === "found")
        outcome = { ok: true, profile: { title: hit.r.title, description: hit.r.description, image: hit.r.image } };
      else if (hit.r.status === "not_selected") outcome = { ok: false, notSelected: true };
      else
        outcome = {
          ok: false,
          error: { code: "PROFILE_FAILED", message: "선택된 추천 대화 프로필을 하나로 특정하지 못했어요." },
        };
    } finally {
      if (clicked) {
        try {
          await closeUserScreens(run, frameIds);
          await closeOpened(run, frameIds, u.name); // 선택 화면이 아닌 다른 팝업이 열렸어도(우리가 클릭한 결과) 닫음. 열린 게 없으면 no-op
        } catch (e) {
          closeError = e;
        }
      }
    }
    if (closeError) {
      closeError.outcome = outcome;
      throw closeError;
    }
    return outcome;
  }

  // 내 말풍선 정보: 가장 최근 사용자 메시지의 이름 + 프로필 버튼이 있는 행들 (최신순)
  function userTarget(run) {
    const msgs = run.conversation?.messages || [];
    let name = null;
    const rows = [];
    msgs.forEach((m, i) => {
      if (m?.type !== "user") return;
      const nm = String(m.speaker ?? m.avatar ?? "").trim();
      if (nm) name = nm;
      if (m.rowKey && m.avatarSrc)
        rows.push({ rowKey: m.rowKey, rowIndex: Number.isInteger(m.index) ? m.index : null, pos: i });
    });
    if (!name) return null;
    const seen = new Set();
    const uniq = rows.sort((a, b) => b.pos - a.pos).filter((r) => (seen.has(r.rowKey) ? false : seen.add(r.rowKey)));
    return { name, imageKey: ZetaStore.deriveUserProfile(msgs)?.imageKey || null, rows: uniq };
  }

  async function collectUserOnce(run, u, frameIds) {
    const tried = new Set(view.room?.userProfile?.collection?.triedRows || []);
    const triedNow = [];
    let attempts = 0,
      last = null;
    const done = (o) => ({ ...o, triedRows: triedNow, attempts });
    try {
      attempts += 1;
      const first = await attemptUserOnce(run, u, frameIds);
      if (first.aborted || first.ok || first.notSelected) return done(first);
      last = first.error;
      if (ZetaStore.stateForErrorCode(last?.code) === "EXTRACTION_FAILED" || last?.code === "PANEL_ALREADY_OPEN")
        return done({ ok: false, error: last });
      const rows = [...u.rows.filter((r) => !tried.has(r.rowKey)), ...u.rows.filter((r) => tried.has(r.rowKey))].slice(
        0,
        ROW_TRIES
      );
      if (!rows.length)
        return done({ ok: false, error: { code: "NO_CANDIDATE_ROW", message: ERROR_TEXT.NO_CANDIDATE_ROW } });
      const verified = !!run.conversation?.meta?.fullCollect?.verified;
      for (const row of rows) {
        if (run.abort) return { aborted: true };
        await scrollSave(run);
        const g = await sendToFrame(
          run.tabId,
          run.frameId,
          { type: MSG.goto, rowKey: row.rowKey, rowIndex: verified ? row.rowIndex : null, timeoutMs: 60000 },
          15000
        );
        triedNow.push(row.rowKey);
        if (!g.ok) {
          last =
            g.error?.code === "TRANSPORT" || g.error?.code === "NO_REPLY"
              ? g.error
              : { code: "ROW_NOT_RENDERED", message: ERROR_TEXT.ROW_NOT_RENDERED };
          continue;
        }
        attempts += 1;
        const r = await attemptUserOnce(run, u, frameIds, row.rowKey);
        if (r.aborted || r.ok || r.notSelected) return done(r);
        last = r.error;
        if (
          r.error?.code === "PANEL_ALREADY_OPEN" ||
          ZetaStore.stateForErrorCode(r.error?.code) === "EXTRACTION_FAILED"
        )
          break;
      }
      return done({ ok: false, error: last || { code: "AVATAR_NOT_FOUND", message: ERROR_TEXT.AVATAR_NOT_FOUND } });
    } finally {
      await scrollRestore(run).catch(() => {});
    }
  }

  // collect() 끝에서 호출. 실패해도 캐릭터 수집 결과·기존 주인공 데이터는 그대로 (실패 상태만 기록)
  async function collectUserProfile(run) {
    const roomId = run.roomId;
    const u = userTarget(run);
    if (!u || !roomId) return;
    const room = await ZetaStore.loadRoom(roomId);
    if (!ZetaStore.needsUserCollection(room.userProfile, run.force)) return;
    run.current = u.name;
    render();
    await assertSameRoom(run);
    const frameIds = run.frameIds || (run.frameIds = await injectProfileFrames(run.tabId));
    const saveOutcome = (out) =>
      persist(roomId, (r) => {
        const now = nowIso();
        if (out.ok) r.userProfile = ZetaStore.applyUserProfile(r.userProfile, { name: u.name, ...out.profile }, now);
        else if (out.notSelected)
          r.userProfile = ZetaStore.applyUserFailure(r.userProfile, u.name, null, now, {
            state: ZetaStore.STATES.NOT_AVAILABLE,
          });
        else
          r.userProfile = ZetaStore.applyUserFailure(r.userProfile, u.name, out.error, now, {
            triedRows: out.triedRows,
            attempts: out.attempts || 1,
          });
        return r;
      });
    let out;
    try {
      out = await collectUserOnce(run, u, frameIds);
    } catch (err) {
      if (err instanceof RunError && err.code === "CLOSE_FAILED" && err.outcome && !err.outcome.aborted)
        await saveOutcome(err.outcome); // 읽은 내용 보존 후 중단
      throw err;
    }
    if (out.aborted) return;
    await saveOutcome(out);
  }

  // ---------- 대화 프로필 메뉴로 '실제 선택된' 내 프로필 확인 (이름 숨김 대응) ----------
  // 대화 불러오기 직후 한 번 (analysisUi.onConversationLoaded). 실패·미선택이면 아무것도 안 바꿈 = 기존 로직 그대로(fallback)
  // 반환 { status } — found / not_selected / ambiguous / no-menu / skipped / error ...
  const CHAT_PROFILE_TIMEOUT_MS = 4000;
  const CHAT_PROFILE_MIN_GAP_MS = 20000; // 같은 방 연속 호출 간격 (메뉴 반복 열기 방지)
  const chatProfileLast = new Map();
  async function collectChatProfile(conversation) {
    try {
      const meta = conversation?.meta || {};
      const roomId = ZetaStore.roomIdFromUrl(meta.tabUrl);
      if (!roomId || !Number.isInteger(meta.tabId) || isBusy()) return { status: "skipped" };
      if (Date.now() - (chatProfileLast.get(roomId) || 0) < CHAT_PROFILE_MIN_GAP_MS) return { status: "skipped" };
      chatProfileLast.set(roomId, Date.now());
      const tab = await chrome.tabs.get(meta.tabId).catch(() => null);
      if (!tab || ZetaStore.roomIdFromUrl(tab.url) !== roomId) return { status: "skipped" }; // 방이 바뀜
      const frameIds = await injectProfileFrames(meta.tabId);
      const order = [meta.frameId, ...frameIds.filter((f) => f !== meta.frameId)].filter((f) => Number.isInteger(f));
      let res = null;
      for (const frameId of order) {
        const r = await sendToFrame(
          meta.tabId,
          frameId,
          { type: MSG.chatRead, requestId: crypto.randomUUID(), timeoutMs: CHAT_PROFILE_TIMEOUT_MS },
          CHAT_PROFILE_TIMEOUT_MS + 4000
        );
        if (r.ok && r.status === "no-menu") continue; // 이 프레임엔 채팅 메뉴 없음 → 다음 프레임
        res = r;
        break;
      }
      if (!res?.ok || res.status !== "found" || !res.profile?.name) return { status: res?.ok ? res.status : "error" };
      const cur = await chrome.tabs.get(meta.tabId).catch(() => null);
      if (!cur || ZetaStore.roomIdFromUrl(cur.url) !== roomId) return { status: "skipped" };
      view.room = await ZetaStore.updateRoom(roomId, (r) => {
        r.userProfile = ZetaStore.applyChatProfile(r.userProfile, res.profile, nowIso());
        return r;
      });
      view.roomId = roomId;
      return { status: "found", name: res.profile.name };
    } catch {
      return { status: "error" };
    }
  }

  // ---------- 저장 도우미 ----------
  async function persist(roomId, mutate) {
    try {
      view.room = await ZetaStore.updateRoom(roomId, mutate);
      view.storageError = null;
    } catch (err) {
      view.storageError = err.message;
      throw err;
    }
  }

  const nowIso = () => new Date().toISOString();

  function saveSuccess(roomId, c, profile) {
    return persist(roomId, (room) => {
      const base = ZetaStore.touchCharacter(room.characters[c.id], c, nowIso());
      room.characters[c.id] = ZetaStore.applyProfile(
        base,
        { description: profile.description, title: profile.title, profileImage: c.profileImage, imageKey: c.imageKey },
        nowIso()
      );
      if (!room.order.includes(c.id)) room.order.push(c.id);
      return room;
    });
  }

  function saveFailure(roomId, c, error, extra = {}) {
    return persist(roomId, (room) => {
      const base = ZetaStore.touchCharacter(room.characters[c.id], c, nowIso());
      room.characters[c.id] = ZetaStore.applyFailure(base, { code: error?.code, message: errText(error) }, nowIso(), {
        triedRows: extra.triedRows,
        attempts: extra.attempts || 1,
      });
      if (!room.order.includes(c.id)) room.order.push(c.id);
      return room;
    });
  }

  // ---------- 수집 전체 ----------
  async function collect(conversation, { force = false } = {}) {
    if (isBusy()) return;
    const meta = conversation?.meta || {};
    if (meta.fullCollect && meta.fullCollect.complete !== true) return; // 수집 미완료 → 프로필 수집 안 함
    const roomId = ZetaStore.roomIdFromUrl(meta.tabUrl);
    // all: 대화에 나온 전 인물(프로필 없는 조연 포함) / linked: 그중 프로필 자동 수집 대상
    const { all, linked, unnamed } = ZetaStore.deriveCandidates(conversation?.messages);
    const run = {
      roomId,
      tabId: meta.tabId,
      frameId: meta.frameId,
      force,
      total: 0,
      index: 0,
      current: null,
      abort: false,
      finished: false,
      ok: 0,
      failed: 0,
      message: null,
      fatal: null,
      requestId: null,
      conversationSize: conversation?.messages?.length ?? 0,
      conversation,
      scrollSaved: false,
    };
    view.run = run;
    view.roomId = roomId;
    view.unnamed = unnamed;
    setLoadButton(true);
    render();

    try {
      if (!roomId) throw new RunError("ROOM_UNKNOWN");
      if (!all.length) {
        run.message = "이 대화에는 등장인물 메시지가 없어요.";
        view.room = await ZetaStore.loadRoom(roomId);
        return;
      }

      // 1) 이번 대화의 모든 인물을 방 데이터에 등록 (프로필 유무 무관, 기존이면 같은 레코드 갱신 → 중복 없음)
      //   messageCount는 이번 불러온 대화 기준 덮어쓰기 (누적 X)
      await persist(roomId, (room) => {
        for (const c of all) {
          room.characters[c.id] = ZetaStore.touchCharacter(room.characters[c.id], c, nowIso());
          if (!room.order.includes(c.id)) room.order.push(c.id);
        }
        return room;
      });

      // 2) 수집 대상: 처음 / 실패 / 이미지 변경 캐릭터 (force면 전부)
      const targets = linked.filter((c) => force || ZetaStore.needsCollection(view.room.characters[c.id], c));
      run.total = targets.length;
      if (!targets.length) {
        run.message = linked.length
          ? "이미 수집된 정보를 사용해요. 다시 읽으려면 '다시 수집'을 눌러 주세요."
          : `프로필을 제공하는 인물이 없어서 수집할 것이 없어요. (등장인물 ${all.length}명 등록)`;
        return;
      }

      const frameIds = await injectProfileFrames(run.tabId);
      run.frameIds = frameIds;

      for (const c of targets) {
        if (run.abort) break;
        run.index += 1;
        run.current = c.name;
        render();
        await assertSameRoom(run);

        let outcome;
        try {
          outcome = await collectOne(run, c, frameIds);
        } catch (err) {
          if (err instanceof RunError && err.code === "CLOSE_FAILED" && err.outcome) {
            // 읽은 내용 보존 후 중단
            if (err.outcome.aborted) {
              /* 저장할 것 없음 */
            } else if (err.outcome.ok) {
              await saveSuccess(roomId, c, err.outcome.profile);
              run.ok += 1;
            } else {
              await saveFailure(roomId, c, err.outcome.error, err.outcome);
              run.failed += 1;
            }
          }
          throw err;
        }

        if (outcome.aborted) break;
        if (outcome.ok) {
          await saveSuccess(roomId, c, outcome.profile);
          run.ok += 1;
        } else {
          await saveFailure(roomId, c, outcome.error, outcome);
          run.failed += 1;
        }
        render();
      }
      if (run.abort) run.message = "수집을 중단했어요. 이미 저장된 정보는 그대로예요.";
    } catch (err) {
      const code = err?.code || (err instanceof ZetaStore.StorageError ? "STORAGE" : "UNEXPECTED");
      run.fatal = { code, message: code === "STORAGE" ? err.message : errText(err), detail: err?.detail };
      if (!(err instanceof RunError) && code === "UNEXPECTED") console.error("[Zeta Companion] 프로필 수집 오류", err);
    } finally {
      // 주인공 프로필: 캐릭터 수집이 정상 종료됐을 때만, 별도 단계로 (실패해도 위 결과 유지)
      if (roomId && !run.fatal && !run.abort) {
        try {
          await collectUserProfile(run);
        } catch (err) {
          const code = err?.code || (err instanceof ZetaStore.StorageError ? "STORAGE" : "UNEXPECTED");
          run.fatal = { code, message: code === "STORAGE" ? err.message : errText(err), detail: err?.detail };
          if (!(err instanceof RunError) && code === "UNEXPECTED")
            console.error("[Zeta Companion] 주인공 프로필 수집 오류", err);
        }
      }
      run.finished = true;
      run.current = null;
      setLoadButton(false);
      try {
        if (roomId && !view.storageError) view.room = await ZetaStore.loadRoom(roomId);
      } catch (e) {
        view.storageError = e.message;
      }
      render();
      reportToHeader(run);
    }
  }

  async function injectProfileFrames(tabId) {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: CONTENT_SCRIPT_FILES,
      });
      return res.map((r) => r.frameId);
    } catch (err) {
      throw new RunError("CONTENT_SCRIPT_UNREACHABLE", null, err?.message);
    }
  }

  function abort() {
    const run = view.run;
    if (!run || run.finished) return;
    run.abort = true;
    // 진행 중인 읽기 대기 끊기
    if (run.requestId && run.frameIds) {
      for (const frameId of run.frameIds)
        sendToFrame(run.tabId, frameId, { type: MSG.cancel, requestId: run.requestId }).catch(() => {});
    }
    render();
  }

  function setLoadButton(disabled) {
    const b = document.getElementById("load-chat");
    if (b) b.disabled = disabled;
    window.ZetaAnalysis?.updateMainButton?.(); // 문구·활성 상태는 메인 버튼 모델이 결정
  }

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
})();
