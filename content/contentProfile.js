// contentProfile.js — 등장인물 프로필 수집의 화면 조작: 프로필 버튼 찾기(화면 전체/특정 메시지 행) → 클릭 → 팝업 읽기 → 닫기
// 흐름(사이드 패널 characters.js가 지휘): state → open → read → close. 과거 행 이동은 contentScroll.js

(() => {
  "use strict";

  // 파일 간 공유 네임스페이스 (같은 프레임 격리 환경, 로드 순서 = 의존 순서)
  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});
  const { SELECTORS, blockOf, collectRoots, extractParagraphs, fail, isHiddenSlide, isVisible, queryAll, readSpeaker } =
    Z;

  // =====================================================================
  // 3단계: 캐릭터 프로필(기본 설정) 수집
  // 흐름(사이드 패널 지휘): state(열린 패널 확인) → open(아바타 클릭) → read(이름·설명, 더보기 펼침) → close
  // 실제 제타 미확인 가정은 UNVERIFIED 표시
  //   - 프로필 팝업이 열리는 프레임(본문/채팅 iframe) → 모든 프레임에서 탐색 (가정 안 함)
  //   - 닫는 법 → 라벨 있는 닫기 버튼 → Escape 순 시도, 닫힘 미확인 시 즉시 중단
  // =====================================================================
  const MSG_PROFILE = {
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

  const norm = (s) =>
    String(s ?? "")
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const cancelled = new Set(); // 사이드 패널이 취소한 요청 id

  // 조건 참이 될 때까지 대기: MutationObserver(즉시 확인, 30ms 묶음) + 250ms 보조 확인 + 시간 제한
  // 고정 sleep 아님 → 충족 즉시 종료, 시간 초과/취소 시 null
  function waitFor(check, timeoutMs, token) {
    return new Promise((resolve) => {
      let done = false,
        pending = false,
        timer = null,
        poll = null;
      const observers = [];
      const finish = (v) => {
        if (done) return;
        done = true;
        observers.forEach((o) => o.disconnect());
        clearTimeout(timer);
        clearInterval(poll);
        resolve(v);
      };
      const run = () => {
        pending = false;
        if (done) return;
        if (token && cancelled.has(token)) return finish(null);
        let v = null;
        try {
          v = check();
        } catch {
          v = null;
        }
        if (v) finish(v);
      };
      const schedule = () => {
        if (!pending) {
          pending = true;
          setTimeout(run, 30);
        }
      };
      for (const r of collectRoots()) {
        try {
          const o = new MutationObserver(schedule);
          o.observe(r, { subtree: true, childList: true, attributes: true, characterData: true });
          observers.push(o);
        } catch {
          /* 관찰할 수 없는 뿌리는 보조 확인에 맡김 */
        }
      }
      poll = setInterval(run, 250);
      timer = setTimeout(() => finish(null), timeoutMs);
      run();
    });
  }

  // ---------- 프로필 패널 찾기 (클래스 이름에 기대지 않고 구조로) ----------
  // 구조(기존·새 형태 공통): 제목 h3 + 같은 패널 안의 '본문 컨테이너'(div, 직접 자식으로 p/blockquote/ul/ol 보유)
  //  - 기존: h3.title16 + div.body1…line-clamp-3 > p…
  //  - 새 형태: 본문(div.body1) 안에 소제목 h3(예: "🛡️ …에 대해")·목록·인용문이 함께 있음, dialog 역할 없음
  // 제목 h3 = 본문 컨테이너 '바깥'에 있는 h3. 본문 안의 h3는 소제목이라 제목 후보에서 제외 (가짜 패널 방지)
  const BODY_KIDS = new Set(["P", "BLOCKQUOTE", "UL", "OL"]);
  const hasBodyKid = (d) => [...d.children].some((c) => BODY_KIDS.has(c.tagName));

  // scope 안의 본문 컨테이너 후보 중 가장 바깥 것들 (다른 후보 안에 들어 있는 것 제외)
  function outerBodies(scope) {
    const all = [scope, ...scope.querySelectorAll("div")].filter(
      (d) => d.tagName === "DIV" && d.textContent.trim() && hasBodyKid(d)
    ); // scope 자신도 후보 (h3 바로 위가 본문일 때)
    return all.filter((d) => !all.some((o) => o !== d && o.contains(d)));
  }

  function findPanels(roots = collectRoots()) {
    const panels = [];
    for (const h3 of queryAll(roots, "h3")) {
      if (h3.closest(SELECTORS.body) || h3.closest(SELECTORS.row) || !isVisible(h3)) continue;
      const title = h3.textContent.trim();
      if (!title) continue;
      let scope = h3;
      let matched = false,
        isSubheading = false;
      for (let i = 0; i < 6 && scope.parentElement; i++) {
        scope = scope.parentElement;
        // 채팅 목록까지 올라갔으면 모호 → 중단
        if (scope.querySelector(SELECTORS.body)) break;
        const bodies = outerBodies(scope);
        // 이 h3가 본문 컨테이너 안에 있으면 '본문 소제목' → 패널 제목 아님
        if (bodies.some((d) => d.contains(h3))) {
          isSubheading = true;
          break;
        }
        const cands = bodies.filter((d) => !d.contains(h3));
        if (!cands.length) continue;
        // 본문 밖에 제목 h3가 둘 이상이면 모호 → 중단 (본문 안 소제목은 세지 않음)
        const outside = [...scope.querySelectorAll("h3")].filter((x) => !cands.some((d) => d.contains(x)));
        if (outside.length > 1) break;
        const desc = cands.find((d) => /\bbody1\b|whitespace-pre-wrap/.test(d.className)) || cands[0];
        panels.push({ title, h3, scope, desc });
        matched = true;
        break;
      }
      if (isSubheading) continue;
      // 제목은 있고 설명 영역 없음: dialog 안일 때만 '열렸지만 내용 빈 프로필'로 인식
      // (안 보면 팝업이 열려 있는데 '안 열림' 오판 + 닫지도 못함)
      if (!matched) {
        const dlg = h3.closest('[role="dialog"],[aria-modal="true"]');
        if (dlg && !dlg.querySelector(SELECTORS.body)) panels.push({ title, h3, scope: dlg, desc: null, loose: true });
      }
    }
    return panels;
  }

  // 팝업 제목 == 등장인물 이름? linked=true(그 인물 말풍선 옆 버튼으로 연 경우)면
  // '에드먼드' ↔ '에드먼드 휘트모어'처럼 한쪽이 다른 쪽의 앞 단어들이면 동일 인물 (정확히 같은 이름 우선)
  function titleMatches(title, name, linked) {
    const a = norm(title),
      b = norm(name);
    if (!a || !b) return false;
    if (a === b) return true;
    if (!linked) return false;
    return a.startsWith(b + " ") || b.startsWith(a + " ");
  }

  const findPanelByTitle = (title, linked = false) => {
    const all = findPanels();
    return (
      all.find((p) => norm(p.title) === norm(title)) ||
      (linked ? all.find((p) => titleMatches(p.title, title, true)) : null) ||
      null
    );
  };

  // '더보기/접기' 토글: 설명 근처(몇 단계 위까지) button[aria-expanded]
  function findToggle(panel) {
    if (!panel.desc) return null;
    let scope = panel.desc;
    for (let i = 0; i < 5 && scope; i++) {
      scope = scope.parentElement;
      if (
        !scope ||
        scope.querySelector(SELECTORS.body) ||
        (scope.contains(panel.h3) &&
          [...scope.querySelectorAll("h3")].filter((x) => !panel.desc.contains(x)).length > 1)
      )
        break;
      const btn = [...scope.querySelectorAll("button[aria-expanded]")].find((b) =>
        /더보기|접기|more|less/i.test(b.textContent)
      );
      if (btn) return btn;
    }
    return null;
  }

  // 목록 항목의 불릿(•)이 별도 문단으로 갈라지면 다음 문단과 합침 (프로필 본문 전용)
  function readDescription(panel) {
    const out = [];
    let bullet = false;
    for (const t of extractParagraphs(panel.desc)) {
      if (/^[•·▪◦‣\-*]$/.test(t)) {
        bullet = true;
        continue;
      }
      out.push(bullet ? `• ${t}` : t);
      bullet = false;
    }
    return out.join("\n\n");
  }

  // 닫기 버튼: dialog(또는 패널 범위) 안의 '라벨 분명한' 버튼만. 아이콘만 있는 버튼은 추측 안 함
  function findCloseButton(panel) {
    const scope = panel.h3.closest('[role="dialog"],[aria-modal="true"]') || panel.scope;
    const toggle = findToggle(panel);
    return (
      [...scope.querySelectorAll('button, [role="button"]')].find((b) => {
        if (b === toggle || !isVisible(b)) return false;
        const label = (b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent || "").trim();
        return /^(close|닫기|닫음|dismiss)$/i.test(label) || /닫기|close/i.test(b.getAttribute("aria-label") || "");
      }) || null
    );
  }

  function sendEscape(panel) {
    const doc = panel.h3.ownerDocument;
    const win = doc.defaultView;
    const init = { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true };
    const target = doc.activeElement || doc.body;
    for (const type of ["keydown", "keyup"]) {
      target.dispatchEvent(new win.KeyboardEvent(type, init));
      if (target !== doc) doc.dispatchEvent(new win.KeyboardEvent(type, init));
    }
  }

  // 채팅 아바타 버튼: alt == 이름 + 현재 보이는 것(숨은 슬라이드 제외)
  function findAvatarButton(name, imageKey) {
    const imgs = queryAll(collectRoots(), SELECTORS.avatar).filter((img) => {
      if (norm(img.getAttribute("alt")) !== norm(name) || isHiddenSlide(img)) return false;
      const btn = img.closest("button");
      return btn && isVisible(btn);
    });
    if (!imgs.length) return null;
    const keyOf = (img) => {
      try {
        const u = new URL(img.src);
        return u.origin + u.pathname;
      } catch {
        return null;
      }
    };
    const best = (imageKey && imgs.find((i) => keyOf(i) === imageKey)) || imgs[0];
    return best.closest("button");
  }

  function handleState() {
    return { ok: true, isTop: window === window.top, panels: findPanels().map((p) => ({ title: p.title })) };
  }

  // ---------- 특정 메시지 행 안에서 프로필 버튼 찾기 ----------
  // 화면 전체 alt만 보지 않고 '그 인물 말풍선이 있는 행' ↔ '그 말풍선 블록의 프로필 버튼'을 연결
  // 행은 data-key로 찾음 (확인: 안쪽 id와 같음)
  function findRowWrapper(rowKey) {
    if (!rowKey) return null;
    const roots = collectRoots();
    for (const el of queryAll(roots, "[data-key]")) if (el.getAttribute("data-key") === rowKey) return el;
    for (const el of queryAll(roots, SELECTORS.row)) if (el.id === rowKey) return el.closest("[data-index]") || el;
    return null;
  }

  // 반환: { btn, speakerFound } — speakerFound: 이 행에 그 이름의 말풍선 존재 여부
  function findAvatarInRow(wrapper, name, imageKey) {
    const row = wrapper.querySelector(SELECTORS.row) || wrapper;
    const chats = [...wrapper.querySelectorAll(SELECTORS.body)].filter(
      (c) => !c.parentElement?.closest(SELECTORS.body) && !isHiddenSlide(c)
    );
    const imgs = [];
    let speakerFound = false;
    for (const chat of chats) {
      let who = null;
      try {
        who = readSpeaker(chat, row);
      } catch {
        who = null;
      }
      if (!who || norm(who.name) !== norm(name)) continue;
      speakerFound = true;
      const img = blockOf(chat, row).querySelector(SELECTORS.avatar); // 이 말풍선 블록의 프로필 버튼
      if (img && isVisible(img.closest("button"))) imgs.push(img);
    }
    if (!imgs.length) {
      // 보조: 같은 행 안 alt == 이름인 버튼 (행 밖 제외)
      for (const img of wrapper.querySelectorAll(SELECTORS.avatar)) {
        if (norm(img.getAttribute("alt")) === norm(name) && !isHiddenSlide(img) && isVisible(img.closest("button")))
          imgs.push(img);
      }
    }
    const keyOf = (img) => {
      try {
        const u = new URL(img.src);
        return u.origin + u.pathname;
      } catch {
        return null;
      }
    };
    const best = (imageKey && imgs.find((i) => keyOf(i) === imageKey)) || imgs[0] || null;
    return { btn: best ? best.closest("button") : null, speakerFound };
  }

  function handleOpen({ name, imageKey, rowKey }) {
    const open = findPanels();
    if (open.length) {
      return fail("PANEL_ALREADY_OPEN", "이미 열려 있는 프로필 창이 있어요.", { titles: open.map((p) => p.title) });
    }
    if (rowKey) {
      // 지정 행 안에서만
      const wrapper = findRowWrapper(rowKey);
      if (!wrapper) return fail("ROW_NOT_RENDERED", "그 메시지 행이 지금 화면(DOM)에 없어요.", { rowKey });
      const { btn, speakerFound } = findAvatarInRow(wrapper, name, imageKey);
      if (!btn)
        return fail("AVATAR_NOT_IN_ROW", `이 메시지 행에서 '${name}'의 프로필 버튼을 찾지 못했어요.`, {
          rowKey,
          speakerFound,
        });
      btn.click();
      return { ok: true, scope: "row" };
    }
    const btn = findAvatarButton(name, imageKey);
    if (!btn) return fail("AVATAR_NOT_FOUND", `'${name}'의 프로필 버튼을 이 프레임에서 찾지 못했어요.`);
    btn.click();
    return { ok: true, scope: "screen" };
  }

  async function handleRead({ name, requestId, timeoutMs = 4000, linked = false }) {
    let exact = await waitFor(() => findPanelByTitle(name, linked), timeoutMs, requestId);
    if (!exact) {
      if (cancelled.has(requestId)) return { ok: true, status: "cancelled" };
      const others = findPanels();
      return others.length
        ? { ok: true, status: "mismatch", titles: others.map((p) => p.title) }
        : { ok: true, status: "none" };
    }
    if (exact.loose) {
      // 제목만 있고 설명 없음: 설명이 늦게 그려지는 중일 수 있어 잠깐 대기 후에도 없으면 '내용 빈 프로필'
      const strict = await waitFor(
        () => {
          const p = findPanelByTitle(name, linked);
          return p && !p.loose ? p : null;
        },
        Math.min(timeoutMs, 1500),
        requestId
      );
      if (!strict) return fail("EMPTY_DESCRIPTION", "프로필 설명이 비어 있어요.", { title: exact.title });
      exact = strict;
    }

    const before = readDescription(exact);
    const toggle = findToggle(exact);
    let expanded = false;
    let hadToggle = !!toggle;
    let panel = exact;

    if (toggle && toggle.getAttribute("aria-expanded") !== "true") {
      const beforeLen = before.length;
      toggle.click();
      // 펼침 확인: aria-expanded="true" / line-clamp 제거 / 글자 수 증가 중 하나
      const after = await waitFor(
        () => {
          const p = findPanelByTitle(name, linked);
          if (!p) return null;
          const t = findToggle(p);
          const ok =
            t?.getAttribute("aria-expanded") === "true" ||
            !/\bline-clamp-\d+\b/.test(p.desc.className) ||
            readDescription(p).length > beforeLen;
          return ok ? p : null;
        },
        Math.min(timeoutMs, 3000),
        requestId
      );
      if (!after) {
        return fail("EXPAND_FAILED", "더보기를 눌렀지만 펼쳐졌는지 확인하지 못했어요.", { title: exact.title });
      }
      panel = after;
      expanded = true;
    } else if (toggle) {
      expanded = true; // 이미 펼쳐짐
    }

    const finalText = readDescription(panel);
    const description = finalText.length >= before.length ? finalText : before; // 더 긴 쪽(안 잘린 쪽)
    if (!description) return fail("EMPTY_DESCRIPTION", "프로필 설명이 비어 있어요.", { title: exact.title });
    return {
      ok: true,
      status: "found",
      title: panel.title,
      matchedBy: norm(panel.title) === norm(name) ? "exact" : "prefix",
      description,
      hadToggle,
      expanded,
      isTop: window === window.top,
    };
  }

  async function handleClose({ title, timeoutMs = 1500 }) {
    const find = () => findPanelByTitle(title);
    const gone = () => (find() ? null : true);
    const panel = find();
    if (!panel) return { ok: true, status: "already-closed" };

    const btn = findCloseButton(panel);
    if (btn) {
      btn.click();
      if (await waitFor(gone, timeoutMs)) return { ok: true, status: "closed", method: "button" };
    }
    const again = find();
    if (!again) return { ok: true, status: "closed", method: "button" };
    sendEscape(again);
    if (await waitFor(gone, timeoutMs)) return { ok: true, status: "closed", method: "escape" };
    return fail("CLOSE_FAILED", "프로필 창이 닫혔는지 확인하지 못했어요.", { title, triedButton: !!btn });
  }

  function handleCancel({ requestId }) {
    cancelled.add(requestId);
    if (cancelled.size > 200) cancelled.delete(cancelled.values().next().value);
    return { ok: true };
  }

  // =====================================================================
  // 주인공(내) 프로필: 내 말풍선의 프로필 버튼(열기는 위 handleOpen 재사용) → 프로필 선택 화면 읽기 → 닫기
  // 화면 구조(사용자 제공 실제 DOM): 제목 "추천 대화 프로필" / "내 대화 프로필" 아래에 행(button > 이미지 + 이름 span + 설명 span)
  // 선택된 추천 프로필 = 추천 영역 + 비활성(disabled) 버튼 + 이미지 옆 체크 아이콘 (클래스 이름만으로 판단 안 함)
  // ⚠ 제목 요소 종류·화면 래퍼(dialog 여부)는 UNVERIFIED → 제목 텍스트로 찾고, 클릭은 열기/닫기 외 절대 안 함 (프로필 선택 변경 금지)
  // =====================================================================
  const USER_SECTION = { recommended: "추천 대화 프로필", mine: "내 대화 프로필" };
  const USER_DEFAULT_IMG = /\/default-profile|\/user-chat-profile-image\//i;

  const leafWithText = (roots, text) =>
    queryAll(roots, "h1,h2,h3,h4,h5,h6,p,span,div,strong,label,legend").filter(
      (e) => !e.children.length && norm(e.textContent) === norm(text) && !e.closest(SELECTORS.body) && isVisible(e)
    );

  // 프로필 행 후보: 이미지 + (이미지 래퍼 밖) 텍스트 span 이 있는 button
  function userRowInfo(btn) {
    const img = btn.querySelector("img");
    if (!img) return null;
    const wrap = img.parentElement;
    const spans = [...btn.querySelectorAll("span")].filter((x) => !wrap.contains(x) && x.textContent.trim());
    if (!spans.length) return null;
    return { btn, img, wrap, spans };
  }

  // 체크 표시: 이미지 래퍼 안에 이미지 말고 다른 요소(아이콘 svg 등)가 있음
  const hasCheckMark = (info) =>
    [...info.wrap.children].some(
      (c) =>
        c !== info.img &&
        (c.tagName.toLowerCase() === "svg" || c.querySelector("svg") || c.children.length || c.textContent.trim())
    );

  // 줄바꿈 보존 텍스트 (BR → 줄바꿈, 텍스트 노드 안 \n 유지) → 줄별 공백 정리
  function textWithBreaks(node) {
    let out = "";
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeType === 1) {
          if (c.tagName === "BR") out += "\n";
          else walk(c);
        }
      }
    };
    walk(node);
    return out
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // 이미지 주소: 원본 보존. 이중 이스케이프(&amp;)만 풀고 절대 주소화, https만
  function cleanImageUrl(img) {
    const raw = (img.getAttribute("src") || "").replace(/&amp;/g, "&").trim();
    if (!raw) return null;
    try {
      const u = new URL(raw, img.ownerDocument.baseURI);
      return u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  }

  // 화면 분석: { open, selected, rows, ambiguous }  — open: '추천 대화 프로필' 제목이 보임
  function findUserProfileScreen() {
    const roots = collectRoots();
    const rec = leafWithText(roots, USER_SECTION.recommended)[0];
    const mine = leafWithText(roots, USER_SECTION.mine)[0] || null;
    if (!rec && !mine) return { open: false };
    const anchor = rec || mine;
    // 제목에서 위로: 행이 있고 채팅 본문은 없는 가장 가까운 범위
    let scope = anchor,
      rows = [];
    for (let i = 0; i < 8 && scope.parentElement; i++) {
      scope = scope.parentElement;
      if (scope.querySelector(SELECTORS.body)) {
        rows = [];
        break;
      }
      rows = [...scope.querySelectorAll("button")].map(userRowInfo).filter(Boolean);
      if (rows.length && (!rec || !mine || (scope.contains(rec) && scope.contains(mine)))) break;
      rows = [];
    }
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    // 추천 영역 = '추천 대화 프로필' 제목 뒤 ~ '내 대화 프로필' 제목 앞 (문서 순서). 제목 없는 쪽은 경계 없음
    const inRecommended = (info) =>
      !!rec &&
      !!(rec.compareDocumentPosition(info.btn) & FOLLOWING) &&
      (!mine || !!(info.btn.compareDocumentPosition(mine) & FOLLOWING));
    const recRows = rows.filter(inRecommended).map((info) => {
      const disabled = info.btn.disabled || info.btn.getAttribute("aria-disabled") === "true";
      const check = hasCheckMark(info);
      const src = info.img.getAttribute("src") || "";
      return { info, disabled, check, isDefault: USER_DEFAULT_IMG.test(src) };
    });
    // 선택됨 판정: 체크 있는 행이 하나면 그것, 아니면 비활성 행이 하나면 그것, 둘 다 모호하면 null (추측 안 함)
    const checked = recRows.filter((r) => r.check);
    const disabledOnes = recRows.filter((r) => r.disabled);
    let selected =
      checked.length === 1 ? checked[0] : !checked.length && disabledOnes.length === 1 ? disabledOnes[0] : null;
    const ambiguous = !selected && (checked.length > 1 || disabledOnes.length > 1);
    return { open: true, hasRecommended: !!rec, selected, ambiguous, rowCount: recRows.length, anchor };
  }

  function readSelectedUserProfile() {
    const scr = findUserProfileScreen();
    if (!scr.open) return null;
    if (!scr.selected || scr.selected.isDefault) return { screen: scr, profile: null };
    const { info } = scr.selected;
    const title = info.spans[0].textContent.trim();
    const description = info.spans.slice(1).map(textWithBreaks).filter(Boolean).join("\n");
    return { screen: scr, profile: { title, description, image: cleanImageUrl(info.img) } };
  }

  function handleUserState() {
    return { ok: true, open: findUserProfileScreen().open, isTop: window === window.top };
  }

  // 반환 status: found(선택된 추천 프로필 읽음) / not_selected(화면은 열렸는데 선택된 추천 프로필 없음) / ambiguous / none(화면 안 열림)
  async function handleUserRead({ requestId, timeoutMs = 4000 }) {
    // 선택된 추천 프로필이 읽힐 때까지 대기 (화면·행이 늦게 그려질 수 있음). 시간 초과 시 아래에서 마지막 판단
    const hit = await waitFor(
      () => {
        const r = readSelectedUserProfile();
        return r?.profile ? r : null;
      },
      timeoutMs,
      requestId
    );
    if (cancelled.has(requestId)) return { ok: true, status: "cancelled" };
    if (hit?.profile) return { ok: true, status: "found", ...hit.profile, isTop: window === window.top };
    // 마지막으로 한 번 더 판단 (행이 늦게 그려지는 중일 수 있어 위 대기를 모두 소진한 뒤)
    const last = readSelectedUserProfile();
    if (!last) return { ok: true, status: "none" };
    if (last.profile) return { ok: true, status: "found", ...last.profile, isTop: window === window.top };
    if (last.screen.ambiguous) return { ok: true, status: "ambiguous" };
    return { ok: true, status: "not_selected", rowCount: last.screen.rowCount };
  }

  async function handleUserClose({ timeoutMs = 1500 }) {
    const gone = () => (findUserProfileScreen().open ? null : true);
    const scr = findUserProfileScreen();
    if (!scr.open) return { ok: true, status: "already-closed" };
    const doc = scr.anchor.ownerDocument;
    const dlg = scr.anchor.closest('[role="dialog"],[aria-modal="true"]');
    const btn =
      dlg &&
      [...dlg.querySelectorAll('button, [role="button"]')].find((b) => {
        if (!isVisible(b) || userRowInfo(b)) return false;
        const label = (b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent || "").trim();
        return /^(close|닫기|닫음|dismiss)$/i.test(label) || /닫기|close/i.test(b.getAttribute("aria-label") || "");
      });
    if (btn) {
      btn.click();
      if (await waitFor(gone, timeoutMs)) return { ok: true, status: "closed", method: "button" };
    }
    if (gone() === true) return { ok: true, status: "closed", method: "button" };
    const win = doc.defaultView;
    const init = { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true };
    const target = doc.activeElement || doc.body;
    for (const type of ["keydown", "keyup"]) {
      target.dispatchEvent(new win.KeyboardEvent(type, init));
      if (target !== doc) doc.dispatchEvent(new win.KeyboardEvent(type, init));
    }
    if (await waitFor(gone, timeoutMs)) return { ok: true, status: "closed", method: "escape" };
    return fail("CLOSE_FAILED", "프로필 창이 닫혔는지 확인하지 못했어요.", { triedButton: !!btn });
  }

  // =====================================================================
  // 대화 프로필 메뉴: [Open chat menu] → [대화 프로필] → 다이얼로그에서 '체크된' 프로필 읽기 → 닫기
  // 이름·프로필을 숨겨도 제타가 가진 '실제 선택된 대화 프로필'을 얻는 경로. 추천/내 대화 프로필 양쪽 지원
  // 규칙: 우리가 연 것만 닫음 · 이미 열린 메뉴/다이얼로그는 중복 열기 안 함 · 프로필 항목 클릭 절대 안 함(선택 변경 금지)
  // ⚠ UNVERIFIED(실제 Chrome): 메뉴 항목 요소 종류, 다이얼로그 닫기 방식, 체크 표시 위치(이미지 래퍼 안 가정 + 보조 판정)
  // =====================================================================
  const CHAT_MENU_BTN = 'button[aria-label="Open chat menu"]';
  const CHAT_DIALOG = 'section[role="dialog"][aria-label="대화 프로필"]';
  const CHAT_MENU_ITEM_TEXT = "대화 프로필";
  const INTERACTIVE = 'button,[role="button"],[role="radio"],[role="option"],[role="menuitem"],a,li';

  const findChatDialog = () => queryAll(collectRoots(), CHAT_DIALOG).find(isVisible) || null;
  const findChatMenuBtn = () => queryAll(collectRoots(), CHAT_MENU_BTN).find(isVisible) || null;
  // 메뉴 항목: '대화 프로필' 글자만 가진 요소(span)를 찾아 가장 가까운 버튼으로 올라감
  // (실제 DOM: 버튼 안에 [대화 프로필] + [현재 프로필 이름 + 화살표] 가 함께 있어 버튼 전체 텍스트는 '대화 프로필김민이' → 전체 텍스트 비교 금지)
  function findChatMenuItem() {
    const own = (e) =>
      norm(
        [...e.childNodes]
          .filter((n) => n.nodeType === 3)
          .map((n) => n.nodeValue)
          .join("")
      );
    for (const e of queryAll(collectRoots(), "span,p,div,button,a,li,[role=menuitem]")) {
      if (own(e) !== norm(CHAT_MENU_ITEM_TEXT) || e.closest(CHAT_DIALOG) || e.closest(SELECTORS.body)) continue;
      const item = e.closest('button,[role="menuitem"],[role="button"],a') || e;
      if (isVisible(item)) return item;
    }
    return null;
  }

  const ownText = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());

  // 다이얼로그 읽기: 이미지 단위로 항목 찾기 → 이름/설명/체크/영역
  function readChatProfileDialog(dlg) {
    const heads = [
      { type: "recommended", label: USER_SECTION.recommended, el: leafWithText([dlg], USER_SECTION.recommended)[0] },
      { type: "mine", label: USER_SECTION.mine, el: leafWithText([dlg], USER_SECTION.mine)[0] },
    ].filter((h) => h.el);
    const FOLLOW = Node.DOCUMENT_POSITION_FOLLOWING;
    const sectionOf = (node) => {
      let best = null;
      for (const h of heads)
        if (h.el.compareDocumentPosition(node) & FOLLOW)
          best = !best || best.el.compareDocumentPosition(h.el) & FOLLOW ? h : best;
      return best;
    };
    const seen = new Set();
    const items = [];
    for (const img of dlg.querySelectorAll("img")) {
      let item = img.closest(INTERACTIVE);
      if (!item || !dlg.contains(item) || item.querySelectorAll("img").length !== 1) {
        item = img.parentElement;
        while (item && item !== dlg && !(item.textContent.trim() && item.querySelectorAll("img").length === 1))
          item = item.parentElement;
        if (!item || item === dlg || item.querySelectorAll("img").length !== 1) continue;
      }
      if (seen.has(item)) continue;
      seen.add(item);
      const wrap = img.parentElement;
      const texts = [...item.querySelectorAll("*")].filter((e) => ownText(e) && !wrap.contains(e) && !e.closest("svg"));
      const leaves = texts.filter((e) => !texts.some((o) => o !== e && o.contains(e)));
      if (!leaves.length) continue;
      const inter = (n) => n.closest(INTERACTIVE);
      const svgs = [...item.querySelectorAll("svg")].filter((sv) => inter(sv) === inter(img)); // 항목 안 별도 버튼(수정 등)의 아이콘 제외
      const aria = (n) =>
        n &&
        (n.getAttribute("aria-checked") === "true" ||
          n.getAttribute("aria-selected") === "true" ||
          n.getAttribute("aria-pressed") === "true");
      const absIcon = svgs.some((sv) => {
        const box = sv.parentElement;
        return (
          box &&
          box !== item &&
          !box.contains(img) &&
          sv.ownerDocument.defaultView.getComputedStyle(box).position === "absolute" &&
          !box.textContent.trim()
        );
      });
      const check =
        aria(item) ||
        aria(img.closest("[aria-checked],[aria-selected],[aria-pressed]")) ||
        svgs.some((sv) => wrap.contains(sv)) ||
        absIcon;
      const sec = sectionOf(item);
      const src = img.getAttribute("src") || "";
      items.push({
        check,
        type: sec?.type || null,
        typeLabel: sec?.label || null,
        name: leaves[0].textContent.trim(),
        description: leaves.slice(1).map(textWithBreaks).filter(Boolean).join("\n"),
        image: USER_DEFAULT_IMG.test(src) ? null : cleanImageUrl(img),
      });
    }
    return { items, selected: items.filter((i) => i.check), hasHeads: heads.length };
  }

  const keyEsc = (doc) => {
    const win = doc.defaultView;
    const init = { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true };
    const target = doc.activeElement || doc.body;
    for (const type of ["keydown", "keyup"]) {
      target.dispatchEvent(new win.KeyboardEvent(type, init));
      if (target !== doc) doc.dispatchEvent(new win.KeyboardEvent(type, init));
    }
  };

  // 우리가 연 다이얼로그 닫기: 닫기 버튼 → Escape
  async function closeChatDialog(timeoutMs = 1500) {
    const dlg = findChatDialog();
    if (!dlg) return true;
    const btn = [...dlg.querySelectorAll('button,[role="button"]')].find(
      (b) =>
        isVisible(b) &&
        !b.querySelector("img") &&
        /^(close|닫기|닫음|dismiss)$/i.test(
          (b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent || "").trim()
        )
    );
    if (btn) {
      btn.click();
      if (await waitFor(() => !findChatDialog(), timeoutMs)) return true;
    }
    keyEsc(dlg.ownerDocument);
    return !!(await waitFor(() => !findChatDialog(), timeoutMs));
  }

  // 우리가 연 메뉴만 닫음: 다이얼로그를 열면 보통 메뉴는 자동으로 닫힘. 남아 있으면 Escape → 그래도 남으면 토글 버튼
  async function closeChatMenu(trigger, timeoutMs = 800) {
    const gone = () => !findChatMenuItem();
    if (gone()) return true;
    keyEsc((trigger || document.body).ownerDocument);
    if (await waitFor(gone, timeoutMs)) return true;
    const t = trigger && trigger.isConnected ? trigger : findChatMenuBtn();
    if (t) t.click();
    return !!(await waitFor(gone, timeoutMs));
  }

  // 반환 status: found / not_selected / ambiguous / no-menu(메뉴 버튼 없음) / no-item / no-dialog / error
  async function handleChatProfileRead({ requestId, timeoutMs = 4000 } = {}) {
    let openedMenu = false,
      openedDialog = false,
      trigger = null;
    try {
      let dlg = findChatDialog(); // 이미 열려 있으면 읽기만 (닫지도 않음)
      if (!dlg) {
        let item = findChatMenuItem(); // 이미 열린 메뉴면 다시 열지 않음
        if (!item) {
          trigger = findChatMenuBtn();
          if (!trigger) return { ok: true, status: "no-menu", isTop: window === window.top };
          trigger.click();
          openedMenu = true;
          item = await waitFor(findChatMenuItem, timeoutMs, requestId);
          if (!item) return { ok: true, status: "no-item" };
        }
        item.click();
        openedDialog = true;
        dlg = await waitFor(findChatDialog, timeoutMs, requestId);
        if (!dlg) return { ok: true, status: "no-dialog" };
      }
      // 체크가 늦게 그려질 수 있어 선택 항목이 보일 때까지 대기 (시간 초과 시 마지막 판단)
      const hit = await waitFor(
        () => {
          const r = readChatProfileDialog(dlg);
          return r.selected.length ? r : null;
        },
        Math.min(timeoutMs, 2500),
        requestId
      );
      if (cancelled.has(requestId)) return { ok: true, status: "cancelled" };
      const r = hit || readChatProfileDialog(dlg);
      if (r.selected.length === 1) {
        const { check, ...profile } = r.selected[0];
        return { ok: true, status: "found", profile, isTop: window === window.top };
      }
      return { ok: true, status: r.selected.length > 1 ? "ambiguous" : "not_selected", itemCount: r.items.length };
    } catch (err) {
      return fail("CHAT_PROFILE_ERROR", "대화 프로필 메뉴를 읽는 중 오류가 났어요.", String(err?.message || err));
    } finally {
      try {
        if (openedDialog) await closeChatDialog();
        if (openedMenu || openedDialog) await closeChatMenu(trigger);
      } catch {
        /* 닫기 실패는 읽은 결과를 버리지 않음 */
      }
    }
  }

  Object.assign(Z, {
    MSG_PROFILE,
    handleChatProfileRead,
    readChatProfileDialog,
    findRowWrapper,
    handleCancel,
    handleClose,
    handleOpen,
    handleRead,
    handleState,
    handleUserClose,
    handleUserRead,
    handleUserState,
  });
})();
