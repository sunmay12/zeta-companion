// contentExtract.js — 렌더된 채팅 메시지를 읽어 사용자/나레이션/등장인물로 분류. 공개: extractMessages()
// 사이드 패널 MSG_EXTRACT → content.js가 1회 실행 (전체 수집도 스냅샷마다 사용). 행 미발견 진단 probePage 포함

(() => {
  "use strict";

  // 파일 간 공유 네임스페이스 (같은 프레임 격리 환경, 로드 순서 = 의존 순서)
  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});
  const { LOADING_SEL, SELECTORS, collectRoots, extractParagraphs, isHiddenSlide, queryAll, readSpeaker } = Z;

  // sidepanel.js의 MSG_EXTRACT와 같은 문자열 필수 (코드 공유 불가 → 문자열로 약속)
  const MSG_EXTRACT = "zeta-companion/extract-messages";

  // 메시지 아닌 요소 (수집·미분류 목록에서 제외)
  //  - first-guide: 대화 맨 위 안내(data-index=0). 전체 수집의 '시작점 표식'으로만 사용 (문구/클래스 비의존)
  //  - chat-bottom-dock / composer-input-box: 입력창·전송 버튼
  //  - message-loading / loading-dots: 로딩 표시
  const GUIDE_KEY = "first-guide";
  const PENDING_USER_KEY = "pending-user-message"; // 사용자 다음 입력 대기 칸 (data-key) — 메시지 아님

  const NON_MESSAGE =
    '[data-key="first-guide"], [data-testid="chat-bottom-dock"], [data-testid="composer-input-box"], [data-testid="message-loading"], [data-testid="loading-dots"]';

  // 채팅 목록 컨테이너 (확인된 DOM). 있으면 index 검증은 이 안의 래퍼만 대상
  const LOG_SEL = '[role="log"]';

  // 말풍선 클래스 → 메시지 유형
  const BUBBLES = [
    { cls: "bg-bubble-user", type: "user" },
    { cls: "bg-gray-sub1", type: "character" },
    { cls: "bg-gray-main", type: "narration" },
  ];

  // ---------- 디버깅용: 요소를 "div#id.class1.class2" 형태로 표현 ----------
  function describe(el) {
    const id = el.id ? `#${el.id}` : "";
    const cls = [...el.classList]
      .slice(0, 3)
      .map((c) => `.${c}`)
      .join("");
    const di = el.hasAttribute("data-index") ? `[data-index=${el.getAttribute("data-index")}]` : "";
    const dk = el.hasAttribute("data-key") ? `[data-key=${el.getAttribute("data-key")}]` : "";
    return el.tagName.toLowerCase() + id + cls + di + dk;
  }

  function pathOf(el, depth = 4) {
    const parts = [];
    for (let n = el; n && parts.length < depth; n = n.parentElement) parts.push(describe(n));
    return parts.join(" < ");
  }

  // 요소 발견 위치: 본문 / Shadow DOM / iframe
  function locationOf(el) {
    if (!el) return null;
    const root = el.getRootNode();
    if (root === document) return "document";
    return root.nodeType === 11 ? "shadow-root" : "iframe-document";
  }

  // ---------- 말풍선 유형 찾기 ----------
  // 주의: .chat에서 위로 올라가되 '메시지 행 안쪽'까지만 탐색
  // 행 밖 래퍼의 bg-gray-main 등 배경 클래스 오인 방지
  function findBubble(chat, row) {
    for (let el = chat; el; el = el.parentElement) {
      const hits = BUBBLES.filter((b) => el.classList.contains(b.cls));
      if (hits.length) return hits;
      if (el === row) break;
    }
    return null;
  }

  // ---------- 가상 스크롤 목록의 순번(data-index) ----------
  // 행 하나만 감싸는 가장 가까운 [data-index] 래퍼일 때만 신뢰
  function readIndex(row) {
    const item = row.closest("[data-index]");
    if (!item || item.querySelectorAll(SELECTORS.row).length !== 1) return null;
    const n = Number(item.getAttribute("data-index"));
    return Number.isInteger(n) ? n : null;
  }

  // ---------- 메시지 행을 못 찾았을 때: 원인을 좁히기 위한 환경 점검 ----------
  // iframe 안/Shadow DOM/읽기 불가(교차 출처) iframe 여부 등을 숫자로 표시
  function probePage() {
    const roots = collectRoots();
    const iframes = [...document.querySelectorAll("iframe")];
    const blocked = iframes.filter((f) => {
      try {
        return !f.contentDocument;
      } catch {
        return true;
      }
    });
    const rootInfo = roots.slice(0, 10).map((r) => ({
      kind: r === document ? "document" : r.nodeType === 11 ? "shadow-root" : "iframe-document",
      host: r.host ? describe(r.host) : r.defaultView?.frameElement ? describe(r.defaultView.frameElement) : "",
      chat: r.querySelectorAll(SELECTORS.body).length,
      dataIndex: r.querySelectorAll("[data-index]").length,
    }));
    const idsWithMessage = queryAll(roots, "[id]")
      .filter((e) => e.id.toLowerCase().includes("message"))
      .slice(0, 5)
      .map((e) => e.id);
    const chatLike = queryAll(roots, '[class*="chat"]')
      .slice(0, 5)
      .map((e) => {
        const hits = [...e.classList]
          .filter((c) => c.includes("chat"))
          .map((c) => `.${c}`)
          .join("");
        return `${e.tagName.toLowerCase()}${hits}`;
      });
    return {
      url: location.href,
      isTopFrame: window === window.top,
      readyState: document.readyState,
      viewport: `${innerWidth}x${innerHeight}`,
      searchedRoots: roots.length,
      roots: rootInfo,
      iframes: iframes.length,
      unreadableIframes: blocked.slice(0, 4).map((f) => f.src || "(src 없음)"),
      idsWithMessage,
      chatLikeClasses: chatLike,
    };
  }

  // ---------- 추출 본체 ----------
  function extractMessages() {
    // 1) 메시지 행 수집 (중첩·id 중복 제거)
    const roots = collectRoots();
    const rows = [];
    const seenIds = new Set();
    let duplicateRows = 0;
    for (const row of queryAll(roots, SELECTORS.row)) {
      if (row.closest(NON_MESSAGE)) continue; // 안내/입력창/로딩 요소 안쪽은 제외
      if (row.parentElement?.closest(SELECTORS.row)) continue; // 다른 행 안에 중첩
      if (seenIds.has(row.id)) {
        duplicateRows++;
        continue;
      }
      seenIds.add(row.id);
      rows.push(row);
    }

    // 1-2) id 없는 행: .chat이 message-MESSAGE- 행 밖이어도 data-index 래퍼 안이면 그 래퍼를 행으로 취급
    //      (예: 최신 답변이 Swiper 슬라이드 안이라 id 행으로 안 잡힘)
    const allChats = queryAll(roots, SELECTORS.body).filter((c) => !c.closest(NON_MESSAGE));
    const looseWrappers = [];
    for (const chat of allChats) {
      if (chat.closest(SELECTORS.row)) continue;
      const wrapper = chat.closest("[data-index]");
      if (wrapper && wrapper.getAttribute("data-key") === PENDING_USER_KEY) continue; // 다음 사용자 입력 대기 칸: 실제 메시지 아님
      if (wrapper && !looseWrappers.includes(wrapper)) looseWrappers.push(wrapper);
    }

    // 2) 순서: 모든 행에 data-index 있으면 그 순서, 아니면 DOM 순서
    const units = [
      ...rows.map((el) => ({ el, kind: "row", index: readIndex(el), key: el.id })),
      ...looseWrappers.map((el) => {
        const n = Number(el.getAttribute("data-index"));
        const index = Number.isInteger(n) ? n : null;
        return { el, kind: "wrapper", index, key: el.getAttribute("data-key") || `wrapper#${index}` };
      }),
    ];
    units.sort((a, b) => {
      const pos = a.el.compareDocumentPosition(b.el);
      if (pos & Node.DOCUMENT_POSITION_DISCONNECTED) return 0;
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : pos & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
    });
    const items = units.map((u, domPos) => ({ ...u, domPos }));
    const allIndexed = items.length > 0 && items.every((it) => it.index !== null);
    const ordered = allIndexed ? [...items].sort((a, b) => a.index - b.index || a.domPos - b.domPos) : items;
    const orderAdjusted = allIndexed && ordered.some((it, i) => it !== items[i]);

    // data-index 범위와 빠진 번호
    const indexes = items.map((it) => it.index).filter((n) => n !== null);
    const indexRange = indexes.length ? { first: Math.min(...indexes), last: Math.max(...indexes) } : null;
    const missing = [];
    if (indexRange && indexRange.last - indexRange.first < 5000) {
      const have = new Set(indexes);
      for (let i = indexRange.first; i <= indexRange.last; i++) if (!have.has(i)) missing.push(i);
    }

    // 3) 행마다 메시지 읽기
    const messages = [];
    const skipped = [];
    const unclassified = [];
    let inactiveSlides = 0;

    for (const { el: row, kind, index, key } of ordered) {
      try {
        // 한 행에 말풍선 여러 개면 DOM 등장 순서 (querySelectorAll = 문서 순서)
        let chats = [...row.querySelectorAll(SELECTORS.body)].filter(
          (c) => !c.parentElement?.closest(SELECTORS.body) && !c.closest(NON_MESSAGE) // .chat 안의 .chat, 비메시지 요소 안쪽 제외
        );
        if (kind === "wrapper") chats = chats.filter((c) => !c.closest(SELECTORS.row)); // id 행으로 읽은 것 제외
        if (!chats.length) {
          skipped.push({ id: key, index, reason: "no-chat-body" });
          continue;
        }
        // 스와이프(캐러셀)는 현재 보이는 슬라이드 말풍선만
        const visible = chats.filter((c) => !isHiddenSlide(c));
        inactiveSlides += chats.length - visible.length;
        chats = visible;
        if (!chats.length) continue;

        chats.forEach((chat, n) => {
          const id = chats.length > 1 ? `${key}#${n}` : key;

          const hits = findBubble(chat, row);
          if (!hits || hits.length !== 1) {
            unclassified.push({
              id,
              index,
              reason: hits ? "ambiguous-bubble" : "no-bubble-class",
              path: pathOf(chat),
            });
            return;
          }

          const type = hits[0].type;
          const content = extractParagraphs(chat).join("\n\n");
          if (!content) {
            skipped.push({ id, index, reason: "empty-content" });
            return;
          }

          // 나레이션은 화자 추측 없이 null
          const who = type === "narration" ? { name: null, avatar: null, avatarSrc: null } : readSpeaker(chat, row);
          messages.push({
            speaker: who.name,
            type,
            content,
            order: messages.length,
            avatar: who.avatar, // 프로필 이미지 alt (이름 표시와 다를 수 있어 참고용)
            avatarSrc: who.avatarSrc, // 프로필 이미지 주소 (3단계)
            id, // 디버깅/중복 병합용
            index, // data-index (바깥 행 순번, 한 행 내 말풍선은 모두 같은 값)
            rowKey: key, // 바깥 행 식별자 (id 행이면 row.id, 아니면 data-key) — 전체 수집 순서 검증용
          });
        });
      } catch (err) {
        skipped.push({ id: key, index, reason: `error: ${err.message}` });
      }
    }

    // 4) 메시지 행 밖 .chat (나레이션이 다른 컨테이너에 있는지 단서)
    const orphans = allChats.filter((c) => !c.closest(SELECTORS.row) && !c.closest("[data-index]"));

    // 5) 전체 수집 순서 검증용: 채팅 목록 안 '바깥 래퍼([data-index])' 전부 (비메시지 포함)
    const guideEl = queryAll(roots, `[data-key="${GUIDE_KEY}"]`)[0] || null;
    const guideIdx = guideEl ? Number(guideEl.getAttribute("data-index")) : null;
    const guide = {
      present: !!guideEl,
      index: guideEl && guideEl.getAttribute("data-index") !== "" && Number.isInteger(guideIdx) ? guideIdx : null,
    };
    const logs = queryAll(roots, LOG_SEL);
    const indexItems = queryAll(roots, "[data-index]")
      .filter((el) => !el.parentElement?.closest("[data-index]")) // 가장 바깥 래퍼만
      .filter((el) => !logs.length || logs.some((lg) => lg.contains(el)))
      .map((el) => {
        const raw = el.getAttribute("data-index");
        const n = Number(raw);
        const dk = el.getAttribute("data-key");
        const innerRow = el.querySelector(SELECTORS.row);
        const rowIds = [
          ...new Set(
            queryAll([el], SELECTORS.row)
              .map((r) => r.id)
              .filter(Boolean)
          ),
        ]; // 한 래퍼 안 모든 메시지 행 id (슬라이드 변형 등)
        let kind = "other";
        if (dk === GUIDE_KEY) kind = "guide";
        else if (dk === PENDING_USER_KEY)
          kind = "pending"; // 번호 칸은 있지만 메시지 아님
        else if (el.closest(NON_MESSAGE)) kind = "loading";
        else if (innerRow || el.querySelector(SELECTORS.body)) kind = "message";
        else if (el.querySelector(LOADING_SEL)) kind = "loading";
        return {
          index: raw !== null && raw !== "" && Number.isInteger(n) ? n : null,
          key: dk || innerRow?.id || null,
          kind,
          rowId: innerRow?.id || null,
          rowIds,
          // 참고용: 바깥 data-key와 안쪽 row.id는 서로 다른 식별자일 수 있어 실패 사유가 아님 (진단 기록만)
          mismatch: !!(dk && innerRow && !rowIds.includes(dk)),
        };
      });

    const meta = {
      guide,
      indexItems,
      nonMessageElements: queryAll(roots, NON_MESSAGE).length,
      extractedAt: new Date().toISOString(),
      url: location.href,
      isTopFrame: window === window.top,
      rowCount: rows.length,
      looseRows: looseWrappers.length, // id 없어 data-index 래퍼 기준으로 읽은 행
      inactiveSlides, // 제외한 비가시 스와이프 슬라이드의 말풍선 수
      rowsLocation: locationOf(items[0]?.el),
      searchedRoots: roots.length,
      messageCount: messages.length,
      duplicateRows,
      indexRange,
      missingIndexes: { count: missing.length, sample: missing.slice(0, 10) },
      orderSource: allIndexed ? "data-index" : "dom",
      orderAdjusted,
      skipped,
      unclassified,
      orphanChats: {
        count: orphans.length,
        samples: orphans.slice(0, 3).map((c) => {
          const wrapper = c.closest("[data-index]");
          return {
            text: c.textContent.trim().slice(0, 40), // 메시지 식별용 앞부분
            path: pathOf(c, 8),
            wrapper: wrapper
              ? { index: wrapper.getAttribute("data-index"), hasRow: !!wrapper.querySelector(SELECTORS.row) }
              : null,
          };
        }),
      },
    };

    if (items.length === 0) {
      return {
        ok: false,
        error: {
          code: "NO_ROWS",
          message: "화면에서 메시지 요소(message-MESSAGE-…)를 찾지 못했어요.",
          detail: probePage(),
        },
        meta, // 전체 수집이 first-guide/번호 정보를 읽게 (오류여도 제공)
      };
    }
    if (messages.length === 0) {
      return {
        ok: false,
        error: {
          code: "NO_MESSAGES",
          message: `메시지 행 ${items.length}개를 찾았지만 읽을 수 있는 메시지가 없어요.`,
          detail: { skipped, unclassified, orphanChats: meta.orphanChats },
        },
        meta,
      };
    }
    return { ok: true, messages, meta };
  }

  Object.assign(Z, { MSG_EXTRACT, extractMessages });
})();
