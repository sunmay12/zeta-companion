// aiStore.js — AI 분석 데이터 저장/불러오기 전용 (AI 호출·화면과 분리)
// chrome.storage.local 키
//   zc:settings           → { apiKey, enabled, consentVersion, consentAt }   (사용자 설정 + API Key)
//   zc:conv:<roomId>      → 방별 대화 원문(분석 여부 표시 포함)
//   zc:analysis:<roomId>  → 방별 누적 분석 결과
//   (기존) zc:room:<roomId> → 캐릭터 프로필 수집 데이터 (storage.js)
//
// API Key는 chrome.storage.local에 평문 저장 — 프로필/확장 데이터 열람 가능자는 읽을 수 있음.
// 완벽한 비밀 저장소 아님 -> 설정 화면에서 안내

(function (root) {
  "use strict";

  class AiStorageError extends Error {
    constructor(message, cause) {
      super(message);
      this.name = "AiStorageError";
      this.code = "STORAGE";
      this.cause = cause;
    }
  }

  const KEYS = {
    settings: "zc:settings",
    conv: (id) => `zc:conv:${id}`,
    analysis: (id) => `zc:analysis:${id}`,
  };

  const DEFAULT_SETTINGS = Object.freeze({ apiKey: "", enabled: false, consentVersion: null, consentAt: null });

  function defaultArea() {
    if (typeof chrome !== "undefined" && chrome.storage?.local) return chrome.storage.local;
    throw new AiStorageError("chrome.storage를 사용할 수 없어요. (manifest의 storage 권한 확인)");
  }

  // read-modify-write 겹침 방지 (직렬화)
  let chain = Promise.resolve();
  const enqueue = (fn) => {
    const run = chain.catch(() => {}).then(fn);
    chain = run;
    return run;
  };

  const wrap = (err, what) => (err instanceof AiStorageError ? err : new AiStorageError(`${what}: ${err?.message || err}`, err));

  async function read(key, area) {
    try {
      const got = await (area || defaultArea()).get(key);
      return got?.[key] ?? null;
    } catch (err) {
      throw wrap(err, "저장된 정보를 읽지 못했어요");
    }
  }

  async function write(obj, area) {
    try {
      await (area || defaultArea()).set(obj);
    } catch (err) {
      throw wrap(err, "저장에 실패했어요");
    }
  }

  const store = {
    AiStorageError, KEYS, DEFAULT_SETTINGS,

    async getSettings(area) {
      const s = await read(KEYS.settings, area);
      return { ...DEFAULT_SETTINGS, ...(s && typeof s === "object" ? s : {}) };
    },

    saveSettings(patch, area) {
      return enqueue(async () => {
        const next = { ...(await store.getSettings(area)), ...patch };
        await write({ [KEYS.settings]: next }, area);
        return next;
      });
    },

    loadConversation: (roomId, area) => read(KEYS.conv(roomId), area),
    loadAnalysis: (roomId, area) => read(KEYS.analysis(roomId), area),

    // 대화+분석 결과를 set 한 번으로 저장 (불일치 방지)
    commit(roomId, { conversation, analysis }, area) {
      return enqueue(async () => {
        const obj = {};
        if (conversation) obj[KEYS.conv(roomId)] = conversation;
        if (analysis) obj[KEYS.analysis(roomId)] = analysis;
        if (!Object.keys(obj).length) return;
        await write(obj, area);
      });
    },
  };

  if (typeof module !== "undefined" && module.exports) module.exports = store;
  else root.AiStore = store;
})(typeof self !== "undefined" ? self : globalThis);
