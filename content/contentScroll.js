// contentScroll.js — 채팅 목록 스크롤 도구: 컨테이너 탐색, flex-col-reverse 무관한 이동·측정, DOM 변화 확인(settle),
// 프로필 수집용 스크롤 위치 저장/복원 + 특정 메시지 행으로 이동. 전체 수집(runCollect)은 content.js가 사용

(() => {
  "use strict";

  // 파일 간 공유 네임스페이스 (같은 프레임 격리 환경, 로드 순서 = 의존 순서)
  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});
  const { LOADING_SEL, SELECTORS, collectRoots, fail, findRowWrapper, isVisible, queryAll, sleep } = Z;

  const parentOf = (el) => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;

  function findScroller() {
    const roots = collectRoots();
    const anchor = queryAll(roots, "[data-index]")[0] || queryAll(roots, SELECTORS.row)[0];
    for (let el = anchor && parentOf(anchor); el; el = parentOf(el)) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) return el;
    }
    const se = document.scrollingElement;
    return se && se.scrollHeight > se.clientHeight + 4 ? se : null;
  }

  // ---------- 방향에 의존하지 않는 스크롤 도우미 ----------
  // 제타 채팅 목록은 flex-col-reverse일 수 있음 → scrollTop은 맨 아래=0, 위로 갈수록 음수
  // → scrollTop 값/부호만으로 위치·방향 판단 금지
  //  (1) 위치: 스크롤 범위로 맨 위에서 얼마(fromTop)/맨 아래에서 얼마(fromBottom) 계산
  //  (2) 방향: 보이는 행의 화면 좌표(getBoundingClientRect)로 실제 이동 방향 확인
  function isReverse(sc) {
    let flex = "";
    try {
      flex = getComputedStyle(sc).flexDirection;
    } catch {
      /* 무시 */
    }
    return flex === "column-reverse" || sc.scrollTop < 0;
  }

  function metrics(sc) {
    const max = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const rev = isReverse(sc);
    const t = sc.scrollTop;
    return {
      rev,
      max,
      top: t,
      sh: sc.scrollHeight,
      fromTop: Math.max(0, rev ? max + t : t),
      fromBottom: Math.max(0, rev ? -t : max - t),
    };
  }

  const goTo = (sc, v) => {
    try {
      sc.scrollTo({ top: v, behavior: "instant" });
    } catch {
      sc.scrollTop = v;
    }
  };

  const scrollByDy = (sc, dy) => {
    try {
      sc.scrollBy({ top: dy, behavior: "instant" });
    } catch {
      sc.scrollTop += dy;
    }
  };

  function setFromBottom(sc, d) {
    const m = metrics(sc);
    goTo(sc, m.rev ? -d : m.max - d);
  }

  function setFromTop(sc, d) {
    const m = metrics(sc);
    goTo(sc, m.rev ? -(m.max - d) : d);
  }

  // 보이는 행 하나의 화면 좌표를 기억 → 스크롤 후 같은 행 위치와 비교
  function anchorOf(sc) {
    const sr = sc.getBoundingClientRect();
    for (const el of sc.querySelectorAll("[data-index]")) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.bottom > sr.top + 2 && r.top < sr.bottom - 2)
        return { key: el.getAttribute("data-key") || el.getAttribute("data-index"), top: r.top };
    }
    return null;
  }

  // 반환: "older"(과거 방향: 내용이 아래로 내려감) | "newer" | "none"
  function movement(a0, a1, m0, m1) {
    if (a0 && a1 && a0.key === a1.key) {
      const d = a1.top - a0.top;
      return d > 2 ? "older" : d < -2 ? "newer" : "none";
    }
    // 같은 행이 사라졌으면(크게 이동) 맨 위까지 남은 거리로 판단
    if (m1.fromTop < m0.fromTop - 2) return "older";
    if (m1.fromTop > m0.fromTop + 2) return "newer";
    return "none";
  }

  // 과거 로딩 표시(로딩 점)가 목록 위쪽에 보이는가 (맨 아래 '답변 생성 중'과 구분하려 위쪽 절반만)
  function loadingNearTop(sc) {
    const sr = sc.getBoundingClientRect();
    return queryAll(collectRoots(), LOADING_SEL).some((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom > sr.top - 40 && r.top < sr.top + sr.height * 0.5;
    });
  }

  // DOM이 가만해질 때까지 대기 (행 목록 + 스크롤 높이 두 번 연속 동일 = 안정). 로딩 표시 있으면 loadMs까지 더 대기
  async function settle(sc, maxMs = 2500, loadMs = 6000) {
    const sig = () => {
      const rows = queryAll(collectRoots(), "[data-index], " + SELECTORS.row);
      return `${rows.length}:${rows[0]?.id || rows[0]?.getAttribute("data-key") || ""}:${rows[rows.length - 1]?.id || rows[rows.length - 1]?.getAttribute("data-key") || ""}:${sc ? sc.scrollHeight : 0}`;
    };
    const t0 = Date.now();
    let last = sig(),
      same = 0;
    for (;;) {
      const loading = !!sc && loadingNearTop(sc);
      if (Date.now() - t0 >= (loading ? loadMs : maxMs)) return;
      await sleep(120);
      const now = sig();
      if (now === last) {
        if (++same >= 2 && !loading) return;
      } else {
        same = 0;
        last = now;
      }
    }
  }

  // ---------- 프로필 수집용: 특정 메시지 행이 렌더링되도록 채팅 영역 이동 ----------
  // 전체 수집 후엔 행 data-index가 고정 → 목표 번호가 렌더된 번호 범위의 위/아래 어느 쪽인지 보고 그쪽으로 이동
  // (행 높이 평균으로 거리 어림). 방향·위치 계산은 수집 때와 같은 도우미 사용
  let savedScroll = null;

  function handleScrollSave() {
    if (savedScroll) return { ok: true, already: true };
    const sc = findScroller();
    if (!sc) return { ok: true, scrollable: false };
    const m = metrics(sc);
    savedScroll = { sc, rev: m.rev, top: m.top, sh: m.sh, fromBottom: m.fromBottom, wasBottom: m.fromBottom < 80 };
    return { ok: true, scrollable: true };
  }

  async function handleScrollRestore() {
    const o = savedScroll;
    savedScroll = null;
    if (!o || !o.sc.isConnected) return { ok: true, restored: false };
    const sc = o.sc;
    if (o.wasBottom) setFromBottom(sc, 0);
    else if (o.rev) setFromBottom(sc, o.fromBottom);
    else goTo(sc, o.top + (sc.scrollHeight - o.sh));
    await settle(sc, 600);
    return { ok: true, restored: true };
  }

  async function handleGotoRow({ rowKey, rowIndex = null, maxSteps = 80 }) {
    if (!rowKey) return fail("ROW_NOT_RENDERED", "행 식별자가 없어요.");
    const sc = findScroller();
    const center = async (wrapper) => {
      if (sc) {
        const r = wrapper.getBoundingClientRect(),
          sr = sc.getBoundingClientRect();
        scrollByDy(sc, r.top - sr.top - (sc.clientHeight - r.height) / 2);
        await settle(sc, 800);
      }
      return findRowWrapper(rowKey);
    };
    let w = findRowWrapper(rowKey);
    if (w) {
      w = await center(w);
      if (w) return { ok: true, status: "rendered", steps: 0 };
    }
    if (!sc) return fail("ROW_NOT_RENDERED", "스크롤 컨테이너를 찾지 못했어요.", { rowKey });

    const indexes = () =>
      [...sc.querySelectorAll("[data-index]")]
        .filter((el) => !el.parentElement?.closest("[data-index]"))
        .map((el) => ({ n: Number(el.getAttribute("data-index")), h: el.getBoundingClientRect().height }))
        .filter((x) => Number.isFinite(x.n));
    let olderSign = -1,
      flips = 0,
      wrongStreak = 0,
      noMove = 0,
      inRange = 0;
    for (let step = 1; step <= maxSteps; step++) {
      const list = indexes();
      if (!list.length) {
        await settle(sc);
        continue;
      }
      const min = Math.min(...list.map((x) => x.n)),
        max = Math.max(...list.map((x) => x.n));
      let want = "older";
      if (Number.isInteger(rowIndex)) want = rowIndex < min ? "older" : rowIndex > max ? "newer" : null;
      if (want === null) {
        // 번호는 렌더 범위 안인데 행 없음 → 렌더 대기 후 재확인, 계속 없으면 포기
        if (++inRange >= 3)
          return fail("ROW_NOT_RENDERED", "번호 범위 안인데 그 행이 없어요.", { rowKey, rowIndex, min, max });
        await settle(sc);
        w = findRowWrapper(rowKey);
        if (w) {
          w = await center(w);
          if (w) return { ok: true, status: "rendered", steps: step };
        }
        continue;
      }
      const m0 = metrics(sc),
        a0 = anchorOf(sc);
      const edge = want === "older" ? m0.fromTop <= 1 : m0.fromBottom <= 2;
      if (edge) return fail("ROW_NOT_RENDERED", "끝까지 갔지만 그 행이 없어요.", { rowKey, rowIndex, min, max });
      const avgH = list.reduce((a, x) => a + x.h, 0) / list.length || sc.clientHeight / 5;
      const gap = Number.isInteger(rowIndex) ? (want === "older" ? min - rowIndex : rowIndex - max) : 4;
      const px = Math.min(Math.max(avgH * gap * 0.85, sc.clientHeight * 0.5), sc.clientHeight * 12);
      scrollByDy(sc, (want === "older" ? olderSign : -olderSign) * px);
      await sleep(60);
      const mv = movement(a0, anchorOf(sc), m0, metrics(sc));
      if (mv !== "none" && mv !== want) {
        // 반대로 움직임: 연속 2번일 때만 방향 부호 보정
        if (++wrongStreak >= 2) {
          wrongStreak = 0;
          if (++flips > 1) return fail("SCROLL_DIRECTION", "스크롤 방향을 확인하지 못했어요.");
          olderSign = -olderSign;
        }
        continue;
      }
      wrongStreak = 0;
      if (mv === "none") {
        if (++noMove >= 3) return fail("SCROLL_NOT_MOVING", "채팅 목록이 움직이지 않아요.", { rowKey });
      } else noMove = 0;
      await settle(sc);
      w = findRowWrapper(rowKey);
      if (w) {
        w = await center(w);
        if (w) return { ok: true, status: "rendered", steps: step };
      }
    }
    return fail("ROW_NOT_RENDERED", "이동 횟수 한도에 도달했어요.", { rowKey, rowIndex });
  }

  Object.assign(Z, {
    anchorOf,
    findScroller,
    goTo,
    handleGotoRow,
    handleScrollRestore,
    handleScrollSave,
    metrics,
    movement,
    scrollByDy,
    setFromBottom,
    setFromTop,
    settle,
  });
})();
