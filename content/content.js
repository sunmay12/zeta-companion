// content.js — Content Script 진입점 + 전체 대화 수집(mergeSnapshot, verifyPass) + 메시지 수신(onMessage). 제타 페이지·채팅 iframe(frame.pingpong.ai)에서 각각 실행
// 로드 순서(manifest content_scripts와 동일, 마지막): contentDom → contentExtract → contentProfile → contentScroll → content
// 선택자: 행 div[id^="message-MESSAGE-"](바깥 래퍼에 data-index/data-key) / 본문 .chat / 화자 span.caption1(보조 button>img alt) / 말풍선 bg-bubble-user·bg-gray-sub1·bg-gray-main

(() => {
  "use strict";

  // 파일 간 공유 네임스페이스 (같은 프레임 격리 환경, 로드 순서 = 의존 순서)
  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});
  const { MSG_EXTRACT, MSG_PROFILE, anchorOf, extractMessages, fail, findScroller, goTo, handleCancel, handleClose, handleGotoRow, handleOpen, handleRead, handleScrollRestore, handleScrollSave, handleState, handleUserClose, handleUserRead, handleUserState, metrics, movement, scrollByDy, setFromBottom, setFromTop, settle, sleep } = Z;

  // =====================================================================
  // 5단계: 전체 대화 수집 (위로 스크롤하며 과거 메시지 수집)
  // 가상 목록(화면 근처 행만 DOM) + 위로 올리면 과거 로딩 → 한 칸씩 올리며 DOM 변화 확인, 맨 위 도달 판정
  // ⚠ UNVERIFIED: 스크롤 컨테이너 위치, 과거 로딩 방식(무한 스크롤), data-index 0 시작 여부
  //   - 컨테이너: 행 조상 중 첫 overflow-y:auto/scroll 요소 (구조로 탐색)
  //   - 처음 도착 판정(엄격): 맨 위 + 여러 번 대기해도 새 메시지/높이 변화 없음 + 최소 data-index 0
  //     → 하나라도 미확인 시 complete=false (완료 표시 안 함)
  // =====================================================================
  const MSG_COLLECT = {
    start: "zeta-companion/collect-start",
    status: "zeta-companion/collect-status",
    cancel: "zeta-companion/collect-cancel",
  };

  let collectJob = null;

  const keyOfMsg = (m) => m.id || `@${m.index}:${m.speaker}:${String(m.content).slice(0, 40)}`;

  // 스냅샷(위→아래)을 누적 목록에 병합. 기존 메시지를 닻으로 위치 결정, 닻 없으면 false(순서 미확정)
  function mergeSnapshot(acc, snap) {
    const pos = new Map(acc.map((m, i) => [keyOfMsg(m), i]));
    const reindex = () => { pos.clear(); acc.forEach((m, i) => pos.set(keyOfMsg(m), i)); };
    const firstAnchor = snap.findIndex((m) => pos.has(keyOfMsg(m)));
    if (acc.length && firstAnchor === -1) return false;
    // 기존 메시지: 내용 바뀌면 최신으로 (수정 감지는 저장 단계)
    for (const m of snap) { const i = pos.get(keyOfMsg(m)); if (i !== undefined) acc[i] = { ...acc[i], content: m.content, speaker: m.speaker ?? acc[i].speaker }; }
    if (!acc.length) { acc.push(...snap); return true; }
    // 닻 위쪽 새 메시지 → 닻 바로 앞에 묶음
    if (firstAnchor > 0) {
      const at = pos.get(keyOfMsg(snap[firstAnchor]));
      acc.splice(at, 0, ...snap.slice(0, firstAnchor));
      reindex();
    }
    // 나머지 새 메시지 → 바로 앞 메시지 뒤
    for (let i = firstAnchor + 1; i < snap.length; i++) {
      const k = keyOfMsg(snap[i]);
      if (pos.has(k)) continue;
      const at = pos.get(keyOfMsg(snap[i - 1])) + 1;
      acc.splice(at, 0, snap[i]);
      reindex();
    }
    return true;
  }

  // ---------------------------------------------------------------------
  // 순서 검증 (순수 함수: DOM 무관, 테스트 가능하게 분리)
  // 확인된 구조: first-guide = data-index 0, 첫 메시지 = 1. 맨 처음까지 로딩 후엔 스크롤해도 행의 data-index 유지
  // → 맨 위 도달 후 아래로 훑으며 index→행 지도 작성·검증
  // 1..N 연속을 가정 않고 검사: 빈 번호 있으면 INDEX_GAP, 완료 처리 안 함
  // 비메시지 래퍼(로딩 표시·빈 영역)도 번호 차지 → 지도엔 포함, 메시지로는 읽지 않음
  // ---------------------------------------------------------------------
  const isVolatileKey = (k) => /PENDING/i.test(String(k || ""));

  const rowKeyOf = (m) => m.rowKey ?? String(m.id ?? "").replace(/#\d+$/, "");

  function createIndexMap() {
    return { byIndex: new Map(), byKey: new Map(), invalid: [], mismatch: [], dupIndex: [], dupKey: [], guide: null };
  }

  function addIndexItems(map, items) {
    for (const it of items || []) {
      if (!Number.isInteger(it.index) || it.index < 0) { map.invalid.push({ key: it.key ?? null, index: it.index ?? null, kind: it.kind }); continue; }
      if (it.mismatch) map.mismatch.push({ index: it.index, key: it.key, rowId: it.rowId });
      const label = it.key ?? `(no-key)@${it.index}`;
      const prev = map.byIndex.get(it.index);
      if (!prev) map.byIndex.set(it.index, { label, kind: it.kind });
      else if (prev.label !== label) map.dupIndex.push({ index: it.index, keys: [prev.label, label] });
      if (it.key) {
        const pi = map.byKey.get(it.key);
        if (pi === undefined) map.byKey.set(it.key, it.index);
        else if (pi !== it.index) map.dupKey.push({ key: it.key, indexes: [pi, it.index] });
      }
      if (it.kind === "guide") map.guide = it.index;
    }
  }

  // 반환: { ok:true, first, last, count } | { ok:false, reason, detail }
  function validateIndexMap(map) {
    const bad = (reason, detail) => ({ ok: false, reason, detail });
    if (map.invalid.length) return bad("INVALID_INDEX", { count: map.invalid.length, sample: map.invalid.slice(0, 5) });
    if (map.mismatch.length) return bad("ROW_ID_MISMATCH", { count: map.mismatch.length, sample: map.mismatch.slice(0, 5) });
    if (map.dupIndex.length) return bad("DUPLICATE_INDEX", { count: map.dupIndex.length, sample: map.dupIndex.slice(0, 5) });
    if (map.dupKey.length) return bad("DUPLICATE_ROW_KEY", { count: map.dupKey.length, sample: map.dupKey.slice(0, 5) });
    if (map.guide === null) return bad("START_MARKER_NOT_FOUND", { stage: "verify" });
    if (map.guide !== 0) return bad("INVALID_INDEX", { guideIndex: map.guide, note: "first-guide의 data-index가 0이 아니에요" });
    const last = Math.max(...map.byIndex.keys());
    const gaps = [];
    for (let i = 0; i <= last; i++) if (!map.byIndex.has(i)) gaps.push(i);
    if (gaps.length) return bad("INDEX_GAP", { count: gaps.length, sample: gaps.slice(0, 10), last });
    return { ok: true, first: 0, last, count: map.byIndex.size };
  }

  // 점진 병합 순서(acc) == 번호 확정 순서(verified)인지 (행 단위, PENDING 제외)
  function compareRowOrder(accMsgs, verifiedMsgs) {
    const seq = (msgs) => {
      const out = [];
      for (const m of msgs) {
        const k = rowKeyOf(m);
        if (isVolatileKey(k)) continue;
        if (out[out.length - 1] !== k) out.push(k);
      }
      return out;
    };
    const a = seq(accMsgs), v = seq(verifiedMsgs);
    const aSet = new Set(a), vSet = new Set(v);
    const extra = v.filter((k) => !aSet.has(k));
    if (extra.length) return { ok: false, reason: "UNSTABLE_LOADING", detail: { newRows: extra.length, sample: extra.slice(0, 3) } };
    const missing = a.filter((k) => !vSet.has(k));
    if (missing.length) return { ok: false, reason: "ORDER_MISMATCH", detail: { missingInVerified: missing.length, sample: missing.slice(0, 3) } };
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== v[i]) return { ok: false, reason: "ORDER_MISMATCH", detail: { at: i, merged: a[i], byIndex: v[i] } };
    }
    return { ok: true };
  }

  // 맨 위(first-guide 보이는 곳)→맨 아래 훑으며 index 지도 작성·검증. 통과 시 번호순 메시지 반환
  async function verifyPass(sc, job, acc, maxSteps) {
    const map = createIndexMap();
    const rowsByIndex = new Map();
    const take = (ex) => {
      const meta = ex?.meta;
      if (meta) addIndexItems(map, meta.indexItems);
      if (!ex?.ok) return;
      const byIdx = new Map();
      for (const m of ex.messages) {
        if (!Number.isInteger(m.index)) { map.invalid.push({ key: m.rowKey ?? null, index: m.index ?? null, kind: "message" }); continue; }
        if (!byIdx.has(m.index)) byIdx.set(m.index, []);
        byIdx.get(m.index).push(m);
      }
      for (const [i, arr] of byIdx) rowsByIndex.set(i, arr);
    };

    const progress = job.progress;
    progress.phase = "verify";
    const dir = job.dir ?? -1; // 과거 방향 scrollBy 부호 (수집 중 실제 이동으로 확인한 값)
    if (sc) { setFromTop(sc, 0); await settle(sc); }
    let ex = extractMessages();
    take(ex);
    if (!ex.meta?.guide?.present) return { ok: false, reason: "START_MARKER_NOT_FOUND", detail: { stage: "verify-top" } };

    let steps = 0;
    if (sc) {
      let stuck = 0;
      while (!job.cancel && steps < maxSteps && metrics(sc).fromBottom > 2) {
        steps++;
        const before = metrics(sc).fromBottom;
        scrollByDy(sc, -dir * Math.max(120, sc.clientHeight * 0.6)); // 최신 방향으로
        await settle(sc);
        const after = metrics(sc).fromBottom;
        if (after >= before - 2 && after > 2) { if (++stuck >= 3) return { ok: false, reason: "SCROLL_NOT_MOVING", detail: { stage: "verify", steps } }; } else stuck = 0;
        take(extractMessages());
        Object.assign(progress, { verifySteps: steps, verified: rowsByIndex.size });
      }
      if (job.cancel) return { ok: false, reason: "CANCELLED" };
      if (metrics(sc).fromBottom > 2) return { ok: false, reason: "STEP_LIMIT", detail: { stage: "verify", steps } };
      setFromBottom(sc, 0); // 맨 아래 한 번 더 (바닥에서 늘어난 행 포함)
      await settle(sc);
      take(extractMessages());
    }

    const v = validateIndexMap(map);
    if (!v.ok) return v;

    // 번호순(바깥 행) + 행 안 말풍선은 DOM 순서
    const accById = new Map(acc.map((m) => [m.id, m]));
    const messages = [];
    for (const i of [...rowsByIndex.keys()].sort((x, y) => x - y)) {
      for (const m of rowsByIndex.get(i)) {
        const old = accById.get(m.id);
        // 위로 읽을 때 얻은 화자/프로필 정보로 보완 (읽기 시점에 따라 비어 있을 수 있음)
        messages.push(old ? { ...m, speaker: m.speaker ?? old.speaker, avatar: m.avatar ?? old.avatar, avatarSrc: m.avatarSrc ?? old.avatarSrc } : { ...m });
      }
    }
    messages.forEach((m, i) => { m.order = i; });
    const cmp = compareRowOrder(acc, messages);
    if (!cmp.ok) return cmp;

    const nonMessage = [...map.byIndex.values()].filter((e) => e.kind !== "message" && e.kind !== "guide").length;
    return { ok: true, messages, info: { first: v.first, last: v.last, indexes: v.count, messageRows: rowsByIndex.size, nonMessageIndexes: nonMessage, verifySteps: steps } };
  }

  async function runCollect(job) {
    const MAX_STEPS = job.maxSteps;
    const first = extractMessages();
    if (!first.ok) { job.state = "error"; job.error = first.error; return; }
    const acc = [];
    const orphans = [];
    mergeSnapshot(acc, first.messages);
    let lastMeta = first.meta;
    let guideSeen = !!first.meta.guide?.present; // first-guide(시작점 표식)를 DOM에서 본 적 있는가
    const sc = findScroller();
    const progress = job.progress;
    progress.loaded = acc.length;
    progress.phase = "bottom";

    const T0 = Date.now(), TIME_LIMIT = job.timeLimitMs || 15 * 60 * 1000;
    let stagnant = 0, steps = 0, atTop = !sc, reason = null, scanEnd = null;
    let dir = -1, flips = 0, noMove = 0, recoveries = 0, newerStreak = 0, prevKeys = new Set();
    // 수집 전 스크롤 위치 저장(종료 후 복원). 방향(col-reverse) 무관하게 '맨 아래에서 얼마'로 저장
    const orig = sc ? metrics(sc) : null;
    const wasBottom = orig ? orig.fromBottom < 80 : true;
    const scInfo = sc ? { tag: sc.tagName.toLowerCase(), cls: [...sc.classList].slice(0, 3).join("."), reverse: orig.rev, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight } : null;

    if (sc) {
      // 중간/맨 위를 보던 중이어도 최신 메시지를 놓치지 않게: 먼저 맨 아래에서 읽고 위로 진행
      setFromBottom(sc, 0);
      await settle(sc);
      const bottom = extractMessages();
      if (bottom.ok && bottom.messages.length) {
        lastMeta = bottom.meta;
        if (!mergeSnapshot(acc, bottom.messages)) orphans.push(bottom.messages);
      }
      if (bottom.meta?.guide?.present) guideSeen = true;
      if (bottom.ok && bottom.messages.length) prevKeys = new Set(bottom.messages.map(keyOfMsg));
      progress.loaded = acc.length;
      progress.phase = "scan";
      const stepPx = () => Math.max(120, sc.clientHeight * 0.7);

      for (;;) {
        if (job.cancel) { scanEnd = "cancel"; break; }
        if (steps >= MAX_STEPS) { scanEnd = "step-limit"; break; }
        if (Date.now() - T0 > TIME_LIMIT) { scanEnd = "time-limit"; break; }
        steps++;
        const m0 = metrics(sc), a0 = anchorOf(sc), len0 = acc.length;

        // 1) 과거 방향 스크롤 (이미 맨 위면 생략) 2) 화면이 실제로 그 방향으로 움직였는지 확인
        if (m0.fromTop > 1) {
          scrollByDy(sc, dir * stepPx());
          await sleep(60);
          const m1 = metrics(sc);
          const mv = movement(a0, anchorOf(sc), m0, m1);
          if (mv === "newer") {
            // 반대로 움직임. 로딩 중 행 재렌더 순간 측정은 오판 가능 → 연속 2번 '반대'일 때만 부호 보정
            // (보정 최대 1번, 그래도 반대면 실패)
            if (++newerStreak >= 2) {
              newerStreak = 0;
              if (++flips > 1) { scanEnd = "direction"; break; }
              dir = -dir;
            }
            continue;
          }
          newerStreak = 0;
          if (mv === "none" && m1.fromTop > 1) { // 맨 위도 아닌데 안 움직임
            if (++noMove >= 3) { scanEnd = "no-move"; break; }
            scrollByDy(sc, dir * stepPx() * 2);
          } else if (mv !== "none") noMove = 0;
        }

        // 3) 새 메시지 로딩 대기(로딩 표시 보이면 더 오래) 4) 읽기 5) 병합
        progress.waiting = true;
        await settle(sc);
        progress.waiting = false;
        const ex = extractMessages();
        const absorb = (e) => { if (!mergeSnapshot(acc, e.messages)) orphans.push(e.messages); };
        const keysOf = (e) => new Set(e.messages.map(keyOfMsg));
        let hasMsgs = false;
        if (ex.ok && ex.messages.length) { lastMeta = ex.meta; absorb(ex); hasMsgs = true; }
        const guideNow = !!ex.meta?.guide?.present; // 메시지 읽힘 여부와 무관하게 first-guide 확인
        if (guideNow) guideSeen = true;
        // 직전 화면과 전혀 안 겹침 = 한 번에 너무 멀리 이동(과거 대화 붙으며 높이 변동 등).
        // → 최신 방향으로 되돌아가며 읽어 이어 붙임 (acc에 못 끼운 조각은 orphans 보관 후 재시도)
        if (hasMsgs && prevKeys.size && !ex.messages.some((m) => prevKeys.has(keyOfMsg(m)))) {
          recoveries++;
          let lastE = ex;
          for (let k = 0; k < 15 && !job.cancel; k++) {
            scrollByDy(sc, -dir * Math.max(80, sc.clientHeight * 0.5));
            await sleep(60);
            await settle(sc);
            const ex2 = extractMessages();
            if (ex2.meta?.guide?.present) guideSeen = true;
            if (!(ex2.ok && ex2.messages.length)) continue;
            lastMeta = ex2.meta;
            absorb(ex2);
            lastE = ex2;
            if (ex2.messages.some((m) => prevKeys.has(keyOfMsg(m)))) break; // 직전 화면과 다시 이어짐
          }
          prevKeys = keysOf(lastE);
        } else if (hasMsgs) prevKeys = keysOf(ex);
        const m2 = metrics(sc);
        atTop = m2.fromTop <= 1;
        // 6) 누적 수·data-index 범위 갱신
        Object.assign(progress, { loaded: acc.length, steps, atTop, guide: guideSeen, range: ex.meta?.indexRange || null });

        // 종료 조건: '새 메시지 안 늘었다'만으론 끝내지 않음 (맨 위 도달 + 로딩 멈춤일 때만 판단)
        const grew = acc.length > len0 || m2.sh !== m0.sh;
        if (atTop) {
          stagnant = grew ? 0 : stagnant + 1;
          if (guideNow && stagnant >= 2) { scanEnd = "found"; break; }       // 시작 표식 확인 + 로딩 안정
          if (!guideNow && stagnant >= 4) { scanEnd = "top-no-guide"; break; } // 맨 위인데 시작 표식 없음
          // 맨 위에선 스크롤 이벤트가 없어 '더 불러오기'가 안 될 수 있음 → 살짝 내렸다 올려 깨움
          scrollByDy(sc, -dir * 40);
          await sleep(80);
          scrollByDy(sc, dir * 120); // 상대 이동만 (절대 위치 점프는 로딩으로 늘어난 구간을 건너뜀)
          await sleep(700);
        } else stagnant = 0; // 진행 중(로딩 중 / 이동했으나 새 메시지 아직 없음): 계속
      }
    }
    job.dir = dir;
    // 못 끼운 스냅샷 재시도 (뒤늦게 닻 생겼을 수 있음)
    let unplaced = 0;
    for (let round = 0; round < 30 && orphans.length; round++) {
      const n0 = orphans.length;
      for (let i = orphans.length - 1; i >= 0; i--) if (mergeSnapshot(acc, orphans[i])) orphans.splice(i, 1);
      if (orphans.length === n0) break; // 진전 없음
    }
    unplaced = orphans.reduce((n, s) => n + s.length, 0);

    // 완료 조건(모두 충족): ① first-guide 확인 + 맨 위 로딩 안정 ② 아래로 훑은 index 검증 통과 ③ 번호순 == 병합 순서
    // 하나라도 미확인 → complete=false + 사유. 안전 제한(횟수·시간) 도달도 성공 처리 안 함
    const SCAN_REASON = { "step-limit": "STEP_LIMIT", "time-limit": "TIME_LIMIT", "no-move": "SCROLL_NOT_MOVING", direction: "SCROLL_DIRECTION", "top-no-guide": "START_MARKER_NOT_FOUND" };
    let complete = true, detail = null, verifiedInfo = null, finalMessages = acc;
    if (job.cancel) { complete = false; reason = "CANCELLED"; }
    else if (unplaced) { complete = false; reason = "ORDER_UNCERTAIN"; }
    else if (sc && scanEnd !== "found") {
      complete = false;
      reason = SCAN_REASON[scanEnd] || "TOP_NOT_REACHED";
      detail = { stage: "scan", scanEnd, steps, atTop, loaded: acc.length, seconds: Math.round((Date.now() - T0) / 1000) };
    }
    else if (!guideSeen) { complete = false; reason = "START_MARKER_NOT_FOUND"; detail = { stage: "scan" }; }
    else {
      const v = await verifyPass(sc, job, acc, MAX_STEPS);
      if (v.ok) { verifiedInfo = v.info; finalMessages = v.messages; }
      else { complete = false; reason = v.reason; detail = v.detail || null; }
    }

    // 수집 전 위치로 복원 (실패·중단해도 항상). col-reverse는 '맨 아래에서 얼마'가 과거 로딩에도 불변
    progress.phase = "restore";
    if (sc) {
      if (wasBottom) setFromBottom(sc, 0);
      else if (orig.rev) setFromBottom(sc, orig.fromBottom);
      else goTo(sc, orig.top + (sc.scrollHeight - orig.sh));
      await settle(sc, 600);
    }

    finalMessages.forEach((m, i) => { m.order = i; });
    job.result = {
      ok: true,
      messages: finalMessages,
      meta: {
        ...lastMeta,
        fullCollect: {
          complete, reachedStart: complete, verified: !!verifiedInfo, reason, detail,
          guideFound: guideSeen, indexInfo: verifiedInfo,
          steps, loaded: finalMessages.length, unplaced, scrollable: !!sc,
          scanEnd, scroller: scInfo, dirSign: dir, flips, recoveries, seconds: Math.round((Date.now() - T0) / 1000),
        },
      },
    };
    progress.phase = "done";
    job.state = job.cancel ? "cancelled" : "done";
  }

  function handleCollectStart({ maxSteps = 600, timeLimitMs } = {}) {
    if (collectJob && collectJob.state === "running") return { ok: true, jobId: collectJob.id, reused: true };
    const job = { id: `${Date.now()}`, state: "running", cancel: false, progress: { loaded: 0, steps: 0, atTop: false, phase: "bottom" }, result: null, error: null, maxSteps, timeLimitMs };
    collectJob = job;
    runCollect(job).catch((err) => { job.state = "error"; job.error = { code: "COLLECT_FAILED", message: err?.message || "알 수 없는 오류" }; });
    return { ok: true, jobId: job.id };
  }

  function handleCollectStatus() {
    const j = collectJob;
    if (!j) return fail("NO_JOB", "진행 중인 수집이 없어요.");
    return { ok: true, jobId: j.id, state: j.state, progress: j.progress, error: j.error, result: j.state === "running" ? null : j.result };
  }

  function handleCollectCancel() {
    if (collectJob && collectJob.state === "running") collectJob.cancel = true;
    return { ok: true };
  }

  const PROFILE_HANDLERS = {
    [MSG_PROFILE.goto]: handleGotoRow,
    [MSG_PROFILE.scrollSave]: handleScrollSave,
    [MSG_PROFILE.scrollRestore]: handleScrollRestore,
    [MSG_PROFILE.state]: handleState,
    [MSG_PROFILE.open]: handleOpen,
    [MSG_PROFILE.read]: handleRead,
    [MSG_PROFILE.close]: handleClose,
    [MSG_PROFILE.cancel]: handleCancel,
    [MSG_PROFILE.userState]: handleUserState,
    [MSG_PROFILE.userRead]: handleUserRead,
    [MSG_PROFILE.userClose]: handleUserClose,
    [MSG_COLLECT.start]: handleCollectStart,
    [MSG_COLLECT.status]: handleCollectStatus,
    [MSG_COLLECT.cancel]: handleCollectCancel,
  };

  // ---------- 사이드 패널과의 통신 ----------
  // 같은 탭 중복 주입 시 리스너 1개만 남게 이전 것 제거 후 재등록
  const onMessage = (message, _sender, sendResponse) => {
    const profileHandler = PROFILE_HANDLERS[message?.type];
    if (profileHandler) {
      Promise.resolve()
        .then(() => profileHandler(message))
        .then(sendResponse, (err) => sendResponse(fail("PROFILE_FAILED", err?.message || "알 수 없는 오류")));
      return true; // 비동기 응답
    }
    if (message?.type !== MSG_EXTRACT) return; // 우리 메시지 아님 → 무시
    try {
      sendResponse(extractMessages());
    } catch (err) {
      console.error("[Zeta Companion] 추출 실패:", err);
      sendResponse({
        ok: false,
        error: {
          code: "EXTRACT_FAILED",
          message: err.message || "알 수 없는 오류",
          detail: String(err.stack || "").split("\n").slice(0, 3).join("\n"),
        },
      });
    }
  };

  if (window.__zetaCompanionListener) {
    try { chrome.runtime.onMessage.removeListener(window.__zetaCompanionListener); } catch { /* 무효화된 컨텍스트면 무시 */ }
  }

  window.__zetaCompanionListener = onMessage;

  chrome.runtime.onMessage.addListener(onMessage);

  // Node 단위 테스트용 (브라우저엔 module 없어 미실행)
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { createIndexMap, addIndexItems, validateIndexMap, compareRowOrder, mergeSnapshot };
  }

})();
