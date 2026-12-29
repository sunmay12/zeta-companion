// storage.js — 캐릭터 프로필 모델 + chrome.storage.local 도우미
// 브라우저는 전역 `ZetaStore`, Node 테스트는 require()
//
// 저장 구조 (채팅방마다 키 하나):
//   "zc:room:<roomId>" → {
//     schemaVersion, roomId, updatedAt,
//     characters: { "<characterId>": 캐릭터 레코드 }, order: ["<characterId>", …]
//   }
// 캐릭터 레코드:
//   { id, name, profileImage, imageKey,
//     profileStatus: "available" | "unavailable" | "unknown",   ← 프로필 제공 여부 (조연=unavailable)
//     originalProfile: { description, source: "zeta", extractedAt } | null,   ← 제타 원문, AI 수정 금지
//     conversationAnalysis: { traits, observedActions, currentState, evidence }, ← AI가 채울 영역
//     collection: { state: PENDING|SUCCESS|NOT_AVAILABLE|NOT_FOUND|ACCESS_FAILED|EXTRACTION_FAILED, status(옛 호환: pending|ok|failed|not_available), lastAttemptAt, error, attempts, triedRows },
//     messageCount (이번 불러온 대화 기준, 매번 재계산·비누적), lastSeenAt }
//
// 캐릭터 id: 제타 DOM에 id 속성 없음(확인됨) → 방 내 유일한 정규화 이름을 id로 사용
//   id = "char:" + 이름(NFC, 공백 정리, 소문자)
//   이미지 주소(쿼리 제외 = imageKey)는 id 아닌 변경 감지 신호로만 사용
//   (쿼리 ?w=64&q=75 등이 달라질 수 있음. 동명이인 구분은 방 단위 저장으로 충분)

(function (root) {
  "use strict";

  const SCHEMA_VERSION = 2;
  const KEY_PREFIX = "zc:room:";

  class StorageError extends Error {
    constructor(message, cause) {
      super(message);
      this.name = "StorageError";
      this.cause = cause;
    }
  }

  // ---------- 이름/id/이미지 ----------
  function normalizeName(name) {
    return String(name ?? "")
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function characterIdFor(name) {
    const n = normalizeName(name);
    return n ? `char:${n}` : null;
  }

  function imageKeyOf(src) {
    if (!src) return null;
    try {
      const u = new URL(src);
      return u.origin + u.pathname;
    } catch {
      return String(src).split(/[?#]/)[0] || null;
    }
  }

  // 방 id: 탭 주소 https://zeta-ai.io/ko/rooms/<uuid>에서 추출 (iframe run= 값은 매번 바뀌어 사용 안 함)
  function roomIdFromUrl(url) {
    const m = /\/rooms\/([^/?#]+)/.exec(String(url ?? ""));
    return m ? m[1].toLowerCase() : null;
  }

  // ---------- 대화 → 등장인물 후보 ----------
  // character 메시지의 화자 이름 기준으로 모든 등장인물 후보 생성 (프로필 없는 조연 포함)
  // profileStatus는 프로필 이미지로 판별:
  //   unavailable : 이미지 없음/제타 기본 이미지(default-profile…) → 조연, 수집 시도 안 함
  //   available   : 전용 이미지 + alt == 화자 이름 → 아바타 클릭해 수집
  //   unknown     : 전용 이미지지만 alt 다르거나 없음 → 프로필 확정 불가, 클릭 안 함
  // (alt는 보조 정보일 뿐 — 이름이 달라도 등장인물에서 제외 안 함)
  const DEFAULT_IMAGE_RE = /\/default-profile[^/]*$|\/user-chat-profile-image\//i;

  function isDefaultImage(src) {
    let p = String(src ?? "");
    try {
      p = new URL(p).pathname;
    } catch {
      p = p.split(/[?#]/)[0];
    }
    return DEFAULT_IMAGE_RE.test(p);
  }

  function classifyProfile(m, name) {
    if (!m.avatarSrc) return { profileStatus: "unavailable", reason: "NO_IMAGE" };
    if (isDefaultImage(m.avatarSrc)) return { profileStatus: "unavailable", reason: "DEFAULT_IMAGE" };
    if (!m.avatar) return { profileStatus: "unknown", reason: "NO_ALT" };
    if (normalizeName(m.avatar) !== normalizeName(name))
      return { profileStatus: "unknown", reason: "AVATAR_NAME_MISMATCH" };
    return { profileStatus: "available", reason: null };
  }

  const STATUS_RANK = { available: 3, unknown: 2, unavailable: 1 };

  // 반환: { all: 후보 전부, linked: 수집 대상(available), unnamed: 이름 불명 말풍선 수 }
  // messageCount는 넘겨받은 목록 기준 매번 재계산 (반복 불러오기해도 안 부풂)
  function deriveCandidates(messages) {
    const byId = new Map();
    let unnamed = 0;
    for (const m of messages || []) {
      if (m?.type !== "character") continue;
      const name = (m.speaker ?? "").trim();
      const id = characterIdFor(name);
      if (!id) {
        unnamed += 1;
        continue;
      }
      const cls = classifyProfile(m, name);
      const cur = byId.get(id);
      if (!cur) {
        byId.set(id, {
          id,
          name,
          avatarAlt: m.avatar ?? null,
          reason: cls.reason,
          profileStatus: cls.profileStatus,
          profileImage: cls.profileStatus === "available" ? m.avatarSrc : null,
          imageKey: cls.profileStatus === "available" ? imageKeyOf(m.avatarSrc) : null,
          messageCount: 1,
        });
      } else {
        cur.messageCount += 1;
        // 동명 말풍선 중 프로필 연결 가능한 쪽 우선
        if (STATUS_RANK[cls.profileStatus] > STATUS_RANK[cur.profileStatus]) {
          Object.assign(cur, {
            avatarAlt: m.avatar ?? null,
            reason: cls.reason,
            profileStatus: cls.profileStatus,
            profileImage: cls.profileStatus === "available" ? m.avatarSrc : null,
            imageKey: cls.profileStatus === "available" ? imageKeyOf(m.avatarSrc) : null,
          });
        }
      }
    }
    const all = [...byId.values()];
    return { all, linked: all.filter((c) => c.profileStatus === "available"), unnamed };
  }

  // ---------- 주인공(사용자 역할) 프로필 이미지 ----------
  // 사용자 말풍선(type:"user") avatarSrc는 메시지 DOM에 이미 있음 (클릭·팝업 불필요)
  // AI 분석(analysis)과 분리된 메타데이터: room.userProfile = { name, nameKey, image, imageKey, updatedAt }
  // 대표 이미지 = 현재 대화에서 가장 최근 확인된 유효 https 주소. 주소 없음/기본 이미지 말풍선은 건너뜀
  function deriveUserProfile(messages) {
    let best = null;
    for (const m of messages || []) {
      if (m?.type !== "user") continue;
      const src = m.avatarSrc;
      if (!src || isDefaultImage(src)) continue;
      let url = null;
      try {
        const u = new URL(src);
        if (u.protocol === "https:") url = u.href;
      } catch {
        url = null;
      }
      if (!url) continue;
      const name = String(m.speaker ?? m.avatar ?? "").trim();
      if (!name) continue;
      best = { name, image: url, imageKey: imageKeyOf(url) }; // 뒤쪽이 더 최근 → 계속 덮어씀
    }
    return best;
  }

  // 새 값 없음 → 기존 값 유지 (이미지 없는 말풍선이 기존 이미지 안 지움)
  function mergeUserProfile(existing, derived, now) {
    if (!derived) return existing || null;
    if (existing && existing.image === derived.image && existing.name === derived.name) return existing;
    // 이미지·이름만 갱신, 수집한 기본 설정(originalProfile)·수집 상태(collection)는 보존
    return {
      ...(existing || {}),
      name: derived.name,
      nameKey: normalizeName(derived.name),
      image: derived.image,
      imageKey: derived.imageKey,
      updatedAt: now,
    };
  }

  // ---------- 주인공 기본 프로필(제타 '추천 대화 프로필') ----------
  // room.userProfile에 추가 필드: originalProfile { description, title, image, source, extractedAt }, collection (캐릭터와 같은 6상태)
  // 분석 결과와 분리 · 수집 실패/미선택이어도 기존 originalProfile·image 안 지움
  function applyUserProfile(existing, { name, title, description, image }, now) {
    const prev = existing?.collection || {};
    const nm = existing?.name || name;
    const imgKey = image ? imageKeyOf(image) : null;
    return {
      ...(existing || {}),
      name: nm,
      nameKey: normalizeName(nm),
      image: existing?.image ?? image ?? null,
      imageKey: existing?.imageKey ?? imgKey ?? null,
      updatedAt: existing?.updatedAt ?? now,
      originalProfile: {
        description,
        source: "zeta",
        extractedAt: now,
        ...(title ? { title } : {}),
        ...(image ? { image } : {}),
      },
      collection: makeCollection(STATES.SUCCESS, {
        lastAttemptAt: now,
        attempts: (prev.attempts || 0) + 1,
        triedRows: [],
      }),
    };
  }

  // 실패: 기존 originalProfile 있으면 성공 상태 유지 + refreshError만 기록 (캐릭터 applyFailure와 동일 규칙)
  // opts.state: 직접 지정(NOT_AVAILABLE = 화면은 열렸는데 선택된 추천 프로필 없음)
  function applyUserFailure(existing, name, error, now, opts = {}) {
    const prev = existing?.collection || {};
    const state = opts.state || stateForErrorCode(error?.code);
    const tried = [...(prev.triedRows || []), ...(opts.triedRows || [])]
      .filter((k, i, a) => k && a.indexOf(k) === i)
      .slice(-TRIED_ROWS_MAX);
    const err = { code: error?.code || "UNKNOWN", message: error?.message || "수집 실패" };
    const attempts = (prev.attempts || 0) + (opts.attempts || 1);
    const base = existing || { name, nameKey: normalizeName(name), image: null, imageKey: null, updatedAt: now };
    if (base.originalProfile) {
      return {
        ...base,
        collection: makeCollection(STATES.SUCCESS, {
          lastAttemptAt: now,
          attempts,
          triedRows: tried,
          error: err,
          refreshError: err,
        }),
      };
    }
    return {
      ...base,
      collection: makeCollection(state, {
        lastAttemptAt: now,
        error: opts.state === STATES.NOT_AVAILABLE ? null : err,
        attempts,
        triedRows: tried,
      }),
    };
  }

  // ---------- 대화 프로필 메뉴에서 읽은 '실제 선택된 프로필' ----------
  // 이름·설명·유형은 이 값이 기준 (이름을 숨겨 말풍선에 이름이 없어도 확정). 이미지는 말풍선에서 이미 확인된 같은 이름 이미지가 있으면 유지(기존 주인공 이미지 로직과 충돌 방지)
  // 빈 이름이면 변경 없음. 설명이 비면 같은 이름의 기존 설명 유지
  function applyChatProfile(existing, { name, description, image, type, typeLabel }, now) {
    const nm = String(name || "").trim();
    if (!nm) return existing || null;
    const sameName = !!existing?.name && normalizeName(existing.name) === normalizeName(nm);
    const prev = existing?.collection || {};
    const keepImg = sameName && existing.image ? existing.image : null;
    const img = keepImg || image || null;
    const desc = String(description || "").trim() || (sameName ? existing.originalProfile?.description : "") || "";
    return {
      ...(existing || {}),
      name: nm,
      nameKey: normalizeName(nm),
      image: img,
      imageKey: keepImg ? (existing.imageKey ?? imageKeyOf(keepImg)) : image ? imageKeyOf(image) : null,
      updatedAt: now,
      originalProfile: {
        description: desc,
        title: nm,
        source: "zeta-chat-profile",
        extractedAt: now,
        ...(type ? { profileType: type } : {}),
        ...(typeLabel ? { profileTypeLabel: typeLabel } : {}),
        ...(image ? { image } : {}),
      },
      collection: makeCollection(STATES.SUCCESS, {
        lastAttemptAt: now,
        attempts: (prev.attempts || 0) + 1,
        triedRows: [],
      }),
    };
  }

  // 수집 필요? force / 처음 / 실패(재시도 가능) / 갱신 실패 기록. NOT_AVAILABLE(미선택 확인)·성공은 자동 재시도 안 함
  function needsUserCollection(up, force) {
    if (force) return true;
    const st = up?.collection?.state;
    if (!up || !st) return true;
    if (up.originalProfile) return !!up.collection?.refreshError;
    return st !== STATES.NOT_AVAILABLE;
  }

  // ---------- 프로필 수집 상태 (6가지) ----------
  // 원칙: NOT_AVAILABLE은 제타에서 확인된 경우만. 못 찾음/접근 실패/추출 실패는 모두 재시도 가능 상태
  const STATES = {
    PENDING: "PENDING",
    SUCCESS: "SUCCESS",
    NOT_AVAILABLE: "NOT_AVAILABLE",
    NOT_FOUND: "NOT_FOUND",
    ACCESS_FAILED: "ACCESS_FAILED",
    EXTRACTION_FAILED: "EXTRACTION_FAILED",
  };
  const RETRYABLE = new Set([STATES.PENDING, STATES.NOT_FOUND, STATES.ACCESS_FAILED, STATES.EXTRACTION_FAILED]);
  const LEGACY_STATUS = {
    SUCCESS: "ok",
    PENDING: "pending",
    NOT_AVAILABLE: "not_available",
    NOT_FOUND: "failed",
    ACCESS_FAILED: "failed",
    EXTRACTION_FAILED: "failed",
  };
  const TRIED_ROWS_MAX = 12;
  // 오류 코드 → 상태. 모르는 코드는 NOT_AVAILABLE 아닌 "접근 실패"(재시도 가능)
  function stateForErrorCode(code) {
    switch (code) {
      case "AVATAR_NOT_FOUND":
      case "AVATAR_NOT_IN_ROW":
      case "ROW_NOT_RENDERED":
      case "NO_CANDIDATE_ROW":
        return STATES.NOT_FOUND;
      case "NAME_MISMATCH":
      case "EXPAND_FAILED":
      case "EMPTY_DESCRIPTION":
      case "PROFILE_FAILED":
        return STATES.EXTRACTION_FAILED;
      default:
        return STATES.ACCESS_FAILED;
    }
  }
  function makeCollection(state, extra = {}) {
    // 원문 있는데 갱신만 실패(refreshError) → 옛 status를 "failed"로 표시해 상단 요약에 "일부 실패" 노출
    return {
      state,
      status: extra.refreshError ? "failed" : LEGACY_STATUS[state],
      lastAttemptAt: null,
      error: null,
      attempts: 0,
      triedRows: [],
      ...extra,
    };
  }

  // ---------- 레코드 만들기/병합 ----------
  function emptyAnalysis() {
    return { traits: [], observedActions: [], currentState: [], evidence: [] };
  }

  function newRecord(c, now) {
    const status = c.profileStatus || "available";
    return {
      id: c.id,
      name: c.name,
      profileStatus: status,
      profileImage: status === "available" ? (c.profileImage ?? null) : null,
      imageKey: status === "available" ? (c.imageKey ?? null) : null,
      originalProfile: null,
      conversationAnalysis: emptyAnalysis(),
      messageCount: c.messageCount ?? 0,
      collection: makeCollection(status === "unavailable" ? STATES.NOT_AVAILABLE : STATES.PENDING),
      lastSeenAt: now,
    };
  }

  // 대화에서 재등장한 캐릭터 → 기존 레코드 갱신 (신규 생성 안 함). 원문/분석 불변
  function touchCharacter(existing, c, now) {
    if (!existing) return newRecord(c, now);
    // 원문 받은 인물은 "프로필 없음"으로 되돌리지 않음
    const profileStatus = existing.originalProfile
      ? "available"
      : c.profileStatus || existing.profileStatus || "available";
    let collection = existing.collection || makeCollection(STATES.PENDING);
    if (profileStatus === "unavailable")
      collection = { ...collection, state: STATES.NOT_AVAILABLE, status: "not_available", error: null };
    else if (collection.state === STATES.NOT_AVAILABLE)
      collection = { ...collection, state: STATES.PENDING, status: "pending" }; // 이전엔 없다고 봤으나 이제 아님
    const useNew = c.profileStatus === "available";
    return {
      ...existing,
      name: c.name,
      profileStatus,
      profileImage:
        profileStatus === "unavailable"
          ? null
          : useNew
            ? (c.profileImage ?? existing.profileImage)
            : existing.profileImage,
      imageKey: profileStatus === "unavailable" ? null : useNew ? (c.imageKey ?? existing.imageKey) : existing.imageKey,
      messageCount: c.messageCount ?? existing.messageCount ?? 0,
      collection,
      lastSeenAt: now,
    };
  }

  // 수집 성공: originalProfile만 교체, conversationAnalysis 보존
  function applyProfile(record, { description, profileImage, imageKey, title }, now) {
    const prev = record.collection || {};
    return {
      ...record,
      profileStatus: "available",
      profileImage: profileImage ?? record.profileImage,
      imageKey: imageKey ?? record.imageKey,
      originalProfile: { description, source: "zeta", extractedAt: now, ...(title ? { title } : {}) },
      collection: makeCollection(STATES.SUCCESS, {
        lastAttemptAt: now,
        attempts: (prev.attempts || 0) + 1,
        triedRows: [],
      }),
    };
  }

  // 수집 실패: 기존 originalProfile 유지, 상태만 기록 (not_available과 구분)
  // opts: { state(직접 지정), triedRows(이번 시도 행), attempts(이번 시도 수) }
  function applyFailure(record, error, now, opts = {}) {
    const prev = record.collection || {};
    const state = opts.state || stateForErrorCode(error?.code);
    const tried = [...(prev.triedRows || []), ...(opts.triedRows || [])]
      .filter((k, i, a) => k && a.indexOf(k) === i)
      .slice(-TRIED_ROWS_MAX);
    const err = { code: error?.code || "UNKNOWN", message: error?.message || "수집 실패" };
    // 원문 이미 있으면 성공 상태 유지, 갱신 실패만 기록
    if (record.originalProfile) {
      return {
        ...record,
        collection: makeCollection(STATES.SUCCESS, {
          lastAttemptAt: now,
          attempts: (prev.attempts || 0) + (opts.attempts || 1),
          triedRows: tried,
          error: err,
          refreshError: err,
        }),
      };
    }
    return {
      ...record,
      collection: makeCollection(state, {
        lastAttemptAt: now,
        error: err,
        attempts: (prev.attempts || 0) + (opts.attempts || 1),
        triedRows: tried,
      }),
    };
  }

  // 재수집 필요? (자동 모드) — 제공 인물 중 없음/실패/이미지 변경일 때만 true
  function needsCollection(record, candidate) {
    if (candidate && candidate.profileStatus && candidate.profileStatus !== "available") return false;
    if (record && record.profileStatus === "unavailable") return false;
    if (!record || !record.originalProfile) return !record || record.collection?.state !== STATES.NOT_AVAILABLE; // NOT_AVAILABLE은 자동 재시도 안 함
    if (record.collection?.refreshError) return true; // 갱신 실패 기록 있으면 다음에 재시도
    if (
      record.collection?.state &&
      RETRYABLE.has(record.collection.state) &&
      record.collection.state !== STATES.PENDING
    )
      return true;
    if (candidate?.imageKey && record.imageKey && candidate.imageKey !== record.imageKey) return true;
    return false;
  }

  // 구버전(2단계) 레코드에 새 필드 채움 — 기존 값 유지
  // 옛 collection.status → 새 state. 원인 불명 실패는 NOT_AVAILABLE 아닌 재시도 가능 상태
  function migrateCollection(r) {
    const c = r.collection;
    if (!c) return makeCollection(r.originalProfile ? STATES.SUCCESS : STATES.PENDING);
    const extra = {
      lastAttemptAt: c.lastAttemptAt ?? null,
      error: c.error ?? null,
      attempts: c.attempts || 0,
      triedRows: Array.isArray(c.triedRows) ? c.triedRows : [],
      ...(c.refreshError ? { refreshError: c.refreshError } : {}),
    };
    if (c.state && STATES[c.state]) return makeCollection(c.state, extra);
    let state;
    switch (c.status) {
      case "ok":
        state = STATES.SUCCESS;
        break;
      case "not_available":
        state = STATES.NOT_AVAILABLE;
        break;
      case "failed":
        state = r.originalProfile ? STATES.SUCCESS : c.error?.code ? stateForErrorCode(c.error.code) : STATES.PENDING;
        break;
      default:
        state = r.originalProfile ? STATES.SUCCESS : STATES.PENDING;
    }
    // 원인 불명 옛 실패(코드 없음/인식 불가) → PENDING, NOT_AVAILABLE 금지
    if (
      c.status === "failed" &&
      !r.originalProfile &&
      c.error?.code &&
      stateForErrorCode(c.error.code) === STATES.ACCESS_FAILED &&
      c.error.code !== "OPEN_TIMEOUT" &&
      !/^(TRANSPORT|NO_REPLY|CLICK)/.test(c.error.code)
    )
      state = STATES.PENDING;
    return makeCollection(state, extra);
  }
  function migrateRecord(r) {
    return {
      ...r,
      profileStatus: r.profileStatus || "available", // 예전엔 제공 인물만 저장
      messageCount: r.messageCount ?? 0,
      conversationAnalysis: { ...emptyAnalysis(), ...(r.conversationAnalysis || {}) },
      collection: migrateCollection(r),
    };
  }

  function emptyRoom(roomId) {
    return { schemaVersion: SCHEMA_VERSION, roomId, updatedAt: null, characters: {}, order: [] };
  }

  // ---------- 저장소 접근 ----------
  // area: chrome.storage.local과 같은 {get,set} 모양이면 무엇이든 (테스트용 가짜 가능)
  function defaultArea() {
    if (typeof chrome !== "undefined" && chrome.storage?.local) return chrome.storage.local;
    throw new StorageError("chrome.storage를 사용할 수 없어요. (manifest의 storage 권한 확인)");
  }

  const roomKey = (roomId) => `${KEY_PREFIX}${roomId}`;

  async function loadRoom(roomId, area) {
    if (!roomId) throw new StorageError("채팅방 id를 알 수 없어요.");
    try {
      const a = area || defaultArea();
      const key = roomKey(roomId);
      const got = await a.get(key);
      const data = got?.[key];
      if (!data || typeof data !== "object") return emptyRoom(roomId);
      const room = { ...emptyRoom(roomId), ...data, roomId, schemaVersion: SCHEMA_VERSION };
      room.characters = Object.fromEntries(
        Object.entries(room.characters || {}).map(([k, v]) => [k, migrateRecord(v)])
      );
      return room;
    } catch (err) {
      throw err instanceof StorageError
        ? err
        : new StorageError(`저장된 정보를 읽지 못했어요: ${err?.message || err}`, err);
    }
  }

  // 방 단위 read-modify-write 직렬화 → 동시 쓰기 덮어쓰기 방지
  const queues = new Map();
  function updateRoom(roomId, mutate, area) {
    const prev = queues.get(roomId) || Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        const room = await loadRoom(roomId, area);
        const next = mutate(structuredCloneSafe(room)) || room;
        next.updatedAt = new Date().toISOString();
        try {
          const a = area || defaultArea();
          await a.set({ [roomKey(roomId)]: next });
        } catch (err) {
          throw new StorageError(`저장에 실패했어요: ${err?.message || err}`, err);
        }
        return next;
      });
    queues.set(roomId, run);
    return run;
  }

  function structuredCloneSafe(v) {
    return JSON.parse(JSON.stringify(v));
  }

  const api = {
    SCHEMA_VERSION,
    KEY_PREFIX,
    StorageError,
    STATES,
    RETRYABLE,
    TRIED_ROWS_MAX,
    stateForErrorCode,
    makeCollection,
    normalizeName,
    characterIdFor,
    imageKeyOf,
    roomIdFromUrl,
    isDefaultImage,
    deriveCandidates,
    deriveUserProfile,
    mergeUserProfile,
    applyUserProfile,
    applyUserFailure,
    applyChatProfile,
    needsUserCollection,
    emptyAnalysis,
    newRecord,
    touchCharacter,
    applyProfile,
    applyFailure,
    needsCollection,
    migrateRecord,
    emptyRoom,
    roomKey,
    loadRoom,
    updateRoom,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZetaStore = api;
})(typeof self !== "undefined" ? self : globalThis);
