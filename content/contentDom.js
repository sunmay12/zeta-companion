// contentDom.js — 제타 DOM 공용 도구 (content script 중 가장 먼저 로드)
// SELECTORS, 문서+열린 Shadow DOM+같은 출처 iframe 탐색, 말풍선 본문·화자 읽기, 가시성 판별, sleep/fail. 추출 흐름은 contentExtract.js

(() => {
  "use strict";

  // 파일 간 공유 네임스페이스 (같은 프레임 격리 환경, 로드 순서 = 의존 순서)
  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});

  const SELECTORS = {
    row: 'div[id^="message-MESSAGE-"]',
    body: ".chat",
    speaker: "span.caption1",
    avatar: "button > img[alt]",
  };

  const LOADING_SEL = '[data-testid="message-loading"], [data-testid="loading-dots"]';

  // 문단 취급 블록 태그
  const BLOCK_TAGS = new Set([
    "P",
    "DIV",
    "LI",
    "UL",
    "OL",
    "BLOCKQUOTE",
    "PRE",
    "HR",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "TABLE",
    "TR",
  ]);

  // ---------- 탐색 범위: 문서 + 열린 Shadow DOM + 같은 출처 iframe ----------
  // document.querySelectorAll은 Shadow DOM·iframe 안을 못 봄 → 탐색 root 목록을 먼저 모은 뒤 각 root에서 선택자 검색
  // (교차 출처 iframe, 닫힌 Shadow DOM은 브라우저가 막아 읽기 불가)
  function collectRoots(startRoot = document, out = [], depth = 0) {
    out.push(startRoot);
    if (depth >= 5) return out;
    for (const el of startRoot.querySelectorAll("*")) {
      if (el.shadowRoot) collectRoots(el.shadowRoot, out, depth + 1);
      if (el.tagName === "IFRAME") {
        let doc = null;
        try {
          doc = el.contentDocument;
        } catch {
          /* 교차 출처: 접근 불가 */
        }
        if (doc) collectRoots(doc, out, depth + 1);
      }
    }
    return out;
  }

  function queryAll(roots, selector) {
    const found = [];
    for (const root of roots) found.push(...root.querySelectorAll(selector));
    return found;
  }

  // Swiper 캐러셀: 말풍선이 '현재 보이는 슬라이드'에 있는지. 비활성(다른 후보 답변)·복제 슬라이드는 제외
  function isHiddenSlide(chat) {
    const slide = chat.closest(".swiper-slide");
    return (
      !!slide &&
      (!slide.classList.contains("swiper-slide-active") || slide.classList.contains("swiper-slide-duplicate"))
    );
  }

  // ---------- 본문 텍스트: 문단 구분을 보존하며 읽기 ----------
  // 블록(<p>,<div>) → 문단, <br> → 줄바꿈, 인라인(<em> 등) → 그대로 이어붙임
  // (textContent만 쓰면 <p><em>A</em></p><p>B</p> 가 'AB'로 붙어 문단 소실)
  function extractParagraphs(root) {
    const paragraphs = [];
    let inline = "";

    const flush = () => {
      const text = inline
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n[ \t]+/g, "\n")
        .trim();
      if (text) paragraphs.push(text);
      inline = "";
    };

    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          inline += child.nodeValue;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const tag = child.tagName;
          if (tag === "BR") inline += "\n";
          else if (tag === "SCRIPT" || tag === "STYLE") continue;
          else if (BLOCK_TAGS.has(tag)) {
            flush();
            walk(child);
            flush();
          } else walk(child);
        }
      }
    };

    walk(root);
    flush();
    return paragraphs;
  }

  // ---------- 화자 이름 ----------
  // 한 행(message-MESSAGE-…)에 여러 화자 말풍선이 있을 수 있음 (귀족A, 레일라, 나레이션, 귀족C)
  // 행의 첫 이름을 쓰면 전부 첫 화자로 뭉개짐
  // → 말풍선(.chat)별로 소속 '블록'을 찾아 그 안의 이름을 읽음

  // 이 .chat만 포함하는 가장 큰 조상 = 말풍선 블록 (프로필 이미지+이름+말풍선)
  function blockOf(chat, row) {
    let block = chat;
    for (let el = chat.parentElement; el; el = el.parentElement) {
      if (el.querySelectorAll(SELECTORS.body).length !== 1) break; // 다른 말풍선 포함되면 중단
      block = el;
      if (el === row) break;
    }
    return block;
  }

  // 후보(문서 순서) 중 chat보다 앞의 마지막 것
  function lastBefore(candidates, chat) {
    let found = null;
    for (const c of candidates) {
      if (c.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING) found = c;
    }
    return found;
  }

  function readSpeaker(chat, row) {
    // 스와이프 슬라이드 안이면 그 슬라이드까지만 (옆 슬라이드 이름 방지)
    const slide = chat.closest(".swiper-slide");
    const scope = slide && row.contains(slide) ? slide : row;
    const block = blockOf(chat, scope);
    const captions = [...scope.querySelectorAll(SELECTORS.speaker)].filter((s) => !s.closest(SELECTORS.body));
    // 1순위: 같은 블록 안 이름. 없으면(이름 하나에 말풍선 여러 개) 바로 앞 이름
    const captionEl = captions.find((s) => block.contains(s)) || lastBefore(captions, chat);
    const caption = captionEl?.textContent.trim() || null;
    // 프로필 이미지 alt는 같은 블록 것만 (이름 표시와 다를 수 있어 참고용 보관)
    // 프로필 버튼(button > img) 우선. 조연은 버튼 없이 img만 있는 경우 있음(확인된 DOM) → .chat 밖 alt 있는 img도 허용
    const avatarImg =
      block.querySelector(SELECTORS.avatar) ||
      [...block.querySelectorAll("img[alt]")].find((i) => i.getAttribute("alt").trim() && !i.closest(SELECTORS.body)) ||
      null;
    const avatar = avatarImg?.getAttribute("alt")?.trim() || null;
    // 3단계: 프로필 이미지 주소 (캐릭터 프로필 수집·이미지 표시용)
    const avatarSrc = avatarImg?.getAttribute("src") ? avatarImg.src : null;
    return { name: caption || avatar, avatar, avatarSrc };
  }

  function isVisible(el) {
    if (!el?.isConnected || el.getClientRects().length === 0) return false;
    const cs = el.ownerDocument.defaultView?.getComputedStyle(el);
    return !cs || (cs.visibility !== "hidden" && cs.display !== "none");
  }

  const fail = (code, message, detail) => ({ ok: false, error: { code, message, detail } });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  Object.assign(Z, {
    LOADING_SEL,
    SELECTORS,
    blockOf,
    collectRoots,
    extractParagraphs,
    fail,
    isHiddenSlide,
    isVisible,
    queryAll,
    readSpeaker,
    sleep,
  });
})();
