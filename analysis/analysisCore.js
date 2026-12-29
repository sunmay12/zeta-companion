// analysisCore.js — AI 분석 순수 로직 ①공용 도우미 ②대화 병합·메시지 분석 상태 (네트워크·저장소·화면 무관 → Node 테스트 가능)
// 공개 API: window.AnalysisCore / require("./analysisCore.js"), 아래 3개 파일이 같은 객체에 합쳐짐
// 로드 순서: 브라우저는 이 파일 먼저(sidepanel.html), Node는 이 파일 require 시 나머지 2개 자동 연결
// 구조: Core=도우미+mergeConversation / Prompt=chunkMessages+buildPrompt / Result=validateResponse+mergeAnalysis
// 원칙: AI는 새 메시지의 "변경분"만 반환, 이전 결과는 우리가 보존·병합
//       근거(메시지 ID) 확인 안 된 항목은 버림 / 대화 속 글은 명령이 아닌 분석 데이터(프롬프트에 명시)

(function (root) {
  "use strict";

  const LIM = {
    name: 40,
    alias: 40,
    aliases: 6,
    description: 400,
    trait: 120,
    action: 200,
    state: 70,
    conflict: 200,
    summary: 220,
    coreTrait: 24,
    keyAction: 60,
    roleReason: 100,
    coreTraits: 5,
    keyActions: 2,
    position: 30,
    title: 30,
    realName: 40,
    honorific: 20,
    honorifics: 6,
    nameCandidates: 3,
    appearText: 30,
    appearPerResponse: 14,
    appearPermanent: 26,
    appearTemporary: 6,
    appearHistory: 6,
    relStatus: 20,
    relReason: 120,
    protagHistory: 8,
    identityLinks: 5,
    linkReason: 120,
    eventTitle: 60,
    eventDesc: 300,
    participants: 8,
    relType: 30,
    relDesc: 200,
    storySummary: 1500,
    storySituation: 600,
    storyChange: 200,
    storyChanges: 8,
    shownChanges: 3,
    shownEvents: 8,
    evidencePerItem: 6,
    evidencePerCharacter: 12,
    traitsPerCharacter: 20,
    actionsPerCharacter: 30,
    stateHistory: 8,
    conflicts: 8,
    relHistory: 8,
    recentEvents: 5,
    recentChanges: 20,
  };

  // ---------- 작은 도우미 ----------
  const norm = (s) =>
    String(s ?? "")
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim();
  // 비교용 키: 공백 제거 + 소문자 ("귀족 A" == "귀족A")
  const nameKey = (s) => norm(s).replace(/\s+/g, "").toLowerCase();
  // storage.js characterIdFor와 같은 규칙 (인물 카드 ↔ 분석 결과 id 일치)
  const characterIdFor = (name) => {
    const n = norm(name).toLowerCase();
    return n ? `char:${n}` : null;
  };
  const clip = (s, n) => {
    const t = norm(s);
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const uniq = (arr) => [...new Set(arr)];

  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  // 보조 식별값: 유형+화자+본문 해시 (ID 변경 대비)
  const fingerprint = (m) => `${m.type}|${nameKey(m.speaker)}|${hash(norm(m.content))}`;
  // 제타 미확정 메시지는 ID가 나중에 바뀜: message-PENDING-35, 답변 직후 임시 키 local-reply-N, 키 없는 래퍼(wrapper#N)
  // (실제 확인: local-reply-N 은 새로고침 후 message-MESSAGE-… 로 바뀜 → 영구 ID로 취급 금지)
  const isTempKey = (id) => /^(local-reply|wrapper#)/i.test(String(id || ""));
  const isVolatileId = (id) => !id || /PENDING/i.test(id) || isTempKey(id);

  // =====================================================================
  // 1) 대화 병합
  // =====================================================================
  function emptyConversation(conversationId, title) {
    return { conversationId, title: title || "", messages: [], nextRef: 1, updatedAt: null };
  }

  // ---- 메시지 분석 상태 (수집 상태와 별개) ----
  //   pending 대기 / analyzing 진행 중(메모리만) / completed 완료 / needs_review 수정·과거추가 재검토 / failed 실패
  // 예전 analyzed/skipped 불리언도 같이 맞춰 호환 유지
  const STATUSES = ["pending", "analyzing", "completed", "needs_review", "failed"];
  function statusOf(m) {
    if (m.analysisStatus && STATUSES.includes(m.analysisStatus)) return m.analysisStatus;
    return m.skipped ? "failed" : m.analyzed ? "completed" : "pending";
  }
  function setStatus(m, st) {
    m.analysisStatus = st;
    m.analyzed = st === "completed";
    m.skipped = st === "failed";
    if (st !== "failed") delete m.skipReason;
  }

  // 4단계 이전 저장 데이터 → 새 구조로 승격 (이미 새 구조면 그대로, 데이터 삭제 없음)
  function migrateConversation(conv) {
    if (!conv) return conv;
    for (const m of conv.messages || []) {
      if (!m.analysisStatus) m.analysisStatus = m.skipped ? "failed" : m.analyzed ? "completed" : "pending";
      if (m.analysisStatus === "analyzing") m.analysisStatus = "pending"; // 중단된 분석 → 대기로 복귀
      m.analyzed = m.analysisStatus === "completed";
      m.skipped = m.analysisStatus === "failed";
      if (!Array.isArray(m.revisions)) m.revisions = [];
      m.edited = !!m.edited;
      if (!m.collectedAt) m.collectedAt = m.addedAt || null;
      if (!m.orderConfidence) m.orderConfidence = "confirmed";
    }
    if (!Array.isArray(conv.unplaced)) conv.unplaced = [];
    if (!conv.sync)
      conv.sync = {
        initialCollectionCompleted: false,
        lastCollectionComplete: null,
        lastCollectedOrder: -1,
        lastCollectedAt: null,
        collectedCount: 0,
        reachedStart: false,
        orderUncertain: false,
        reason: null,
      };
    conv.schema = 2;
    return conv;
  }

  // loaded(위→아래)를 conv에 삽입. 저장분과 하나도 안 겹치면(닻 없음) 위치 확정 불가 → false
  function placeLoaded(conv, loaded, now, stats) {
    const result = conv.messages;
    const bySource = new Map();
    for (const m of result) if (m.sourceId) bySource.set(m.sourceId, m);

    const used = new Set();
    const resolved = new Array(loaded.length).fill(null);
    loaded.forEach((lm, i) => {
      const s = lm.id ? bySource.get(lm.id) : null;
      if (s && !used.has(s.id)) {
        resolved[i] = s;
        used.add(s.id);
      }
    });

    // 보조 식별은 ID 불안정할 때만 (같은 "응" 반복 대화 오병합 방지)
    const pool = new Map();
    for (const s of result) {
      if (used.has(s.id)) continue;
      if (!pool.has(s.fp)) pool.set(s.fp, []);
      pool.get(s.fp).push(s);
    }
    loaded.forEach((lm, i) => {
      if (resolved[i]) return;
      const arr = pool.get(fingerprint(lm));
      if (!arr) return;
      const idx = arr.findIndex(
        (s) => !used.has(s.id) && (isVolatileId(s.sourceId) || (!isTempKey(lm.id) && isVolatileId(lm.id)))
      );
      if (idx === -1) return;
      const [s] = arr.splice(idx, 1);
      resolved[i] = s;
      used.add(s.id);
      if (lm.id && s.sourceId !== lm.id) {
        s.sourceId = lm.id;
        stats.rekeyed += 1;
      } // 임시 키 → 실제 ID 전환 (같은 메시지, 분석 상태 유지)
    });

    if (result.length && loaded.length && !resolved.some(Boolean)) return false; // 순서 기준 없음

    let cursor = -2; // -2: 앞선 이웃 없음
    loaded.forEach((lm, i) => {
      const s = resolved[i];
      if (s) {
        const fp = fingerprint(lm);
        if (fp !== s.fp) {
          // 수정 감지: 이전 내용은 revisions 보존, 분석 완료분은 재검토 대상
          s.revisions = [
            ...(s.revisions || []),
            { content: s.content, speaker: s.speaker ?? null, at: now, status: statusOf(s) },
          ].slice(-5);
          s.content = lm.content;
          s.speaker = lm.speaker ?? null;
          s.fp = fp;
          s.edited = true;
          s.editedAt = now;
          if (["completed", "failed"].includes(statusOf(s))) setStatus(s, "needs_review");
          stats.edited += 1;
          stats.editedIds.push(s.id);
        }
        cursor = result.indexOf(s);
        return;
      }
      const msg = {
        id: `m${conv.nextRef++}`,
        sourceId: lm.id || null,
        fp: fingerprint(lm),
        speaker: lm.speaker ?? null,
        type: lm.type,
        content: lm.content,
        order: 0,
        analysisStatus: "pending",
        analyzed: false,
        skipped: false,
        edited: false,
        revisions: [],
        orderConfidence: "confirmed",
        addedAt: now,
        collectedAt: now,
      };
      stats.added += 1;
      if (cursor !== -2) {
        result.splice(cursor + 1, 0, msg);
        cursor += 1;
      } else {
        const k = resolved.findIndex((r, j) => j > i && r);
        if (k === -1) {
          result.push(msg);
          cursor = result.length - 1;
        } else {
          const pos = result.indexOf(resolved[k]);
          result.splice(pos, 0, msg);
          cursor = pos;
        }
      }
      stats.addedIds.push(msg.id);
    });
    return true;
  }

  // 반환: { conversation, stats: { added, edited, editedIds, addedIds, unplaced, total, pending } }
  //  - 기존 메시지(같은 sourceId, ID 불안정 시에만 보조 식별값)는 새 메시지로 안 셈
  //  - 새 메시지는 앞뒤 이웃 기준 위치 삽입 (위 스크롤로 옛 대화 로드: C,D 뒤 A,B → A→B→C→D)
  //  - 겹침 없음 → 순서 확정 불가, 임의 부착 대신 conv.unplaced 보관 (사용자 안내)
  //  - 내용 변경 기존 메시지: 이전 내용 revisions 보존 + needs_review
  function mergeConversation(stored, loaded, { roomId, title, now }) {
    const conv = migrateConversation(stored ? clone(stored) : emptyConversation(roomId, title));
    if (title) conv.title = title;
    const stats = { added: 0, edited: 0, editedIds: [], addedIds: [], unplaced: 0, rekeyed: 0 };

    let placed = placeLoaded(conv, loaded, now, stats);
    if (!placed) {
      const have = new Set(conv.unplaced.map((u) => u.id || `${u.type}|${u.speaker}|${u.content}`));
      for (const lm of loaded) {
        const k = lm.id || `${lm.type}|${lm.speaker}|${lm.content}`;
        if (!have.has(k))
          conv.unplaced.push({ id: lm.id || null, type: lm.type, speaker: lm.speaker ?? null, content: lm.content });
      }
      conv.unplaced = conv.unplaced.slice(-3000);
      stats.unplaced = loaded.length;
    } else if (conv.unplaced.length) {
      // 위치 못 정했던 메시지, 닻 생기면 이어서 삽입
      if (placeLoaded(conv, conv.unplaced, now, stats)) conv.unplaced = [];
    }
    stats.unplaced = Math.max(stats.unplaced, conv.unplaced.length);

    conv.messages.forEach((m, i) => {
      m.order = i;
    });
    conv.updatedAt = now;
    return {
      conversation: conv,
      stats: { ...stats, total: conv.messages.length, pending: pendingMessages(conv).length },
    };
  }

  // 분석 대상: 대기 + 재검토 (실패는 사용자가 "다시 시도"할 때만)
  const pendingMessages = (conv) =>
    (conv?.messages || []).filter((m) => ["pending", "needs_review"].includes(statusOf(m)));

  // 상태별 개수
  function countStatuses(conv) {
    const c = { total: 0, pending: 0, analyzing: 0, completed: 0, needs_review: 0, failed: 0, edited: 0 };
    for (const m of conv?.messages || []) {
      c.total += 1;
      c[statusOf(m)] += 1;
      if (m.edited) c.edited += 1;
    }
    return c;
  }

  // 실패 → 대기 복귀
  function retryFailed(conv) {
    let n = 0;
    for (const m of conv.messages)
      if (statusOf(m) === "failed") {
        setStatus(m, "pending");
        m.failCount = 0;
        delete m.skipReason;
        n += 1;
      }
    return n;
  }

  // 자동 재처리 대상 실패 메시지: 응답 형식 오류(일시적일 수 있음)만, 안전 차단(BLOCKED)·횟수 초과는 사용자가 '다시 시도'할 때만
  const isAutoRetryable = (m, max) =>
    statusOf(m) === "failed" && m.skipReason !== "BLOCKED" && (m.failCount || 0) < max;
  const retryableFailed = (conv, max) => (conv?.messages || []).filter((m) => isAutoRetryable(m, max));
  function reviveFailed(conv, max) {
    let n = 0;
    for (const m of conv?.messages || [])
      if (isAutoRetryable(m, max)) {
        setStatus(m, "pending");
        n += 1;
      }
    return n;
  }

  const api = {
    LIM,
    isAutoRetryable,
    retryableFailed,
    reviveFailed,
    norm,
    clip,
    clone,
    uniq, // 분석 파일(analysisPrompt/analysisResult) 공유 도우미
    nameKey,
    characterIdFor,
    fingerprint,
    isVolatileId,
    isTempKey,
    emptyConversation,
    mergeConversation,
    migrateConversation,
    pendingMessages,
    countStatuses,
    retryFailed,
    statusOf,
    setStatus,
    STATUSES,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
    require("./analysisPrompt.js"); // 같은 api 객체에 chunk/prompt 함수 추가
    require("./analysisResult.js"); // 같은 api 객체에 검증/병합 함수 추가
  } else root.AnalysisCore = api;
})(typeof self !== "undefined" ? self : globalThis);
