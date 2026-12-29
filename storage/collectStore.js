// collectStore.js — 수집 작업 체크포인트 저장 (content / background / 패널 공용, 외부 의존 없음)
// 키: zc:collect:<roomId>(메타) · :order(메시지 id 순서) · :c<N>(메시지 청크) · zc:collect-index(방 목록)
// zc:conv:<roomId>(확정 대화)는 건드리지 않음 — 완료 검증 통과 후 패널이 따로 반영
// 메시지 본문: 새로 본 메시지만 청크로 추가(append-only), 순서는 id 배열로 따로 저장 → 매번 전체 재저장 안 함

(function (root) {
  "use strict";

  const P = "zc:collect:";
  const INDEX = "zc:collect-index";
  const CHUNK = 200;
  const STATES = ["running", "verifying", "paused", "interrupted", "failed", "cancelled", "complete"];
  const RESUMABLE = ["paused", "interrupted", "failed", "cancelled"];

  const keys = (roomId) => ({ meta: P + roomId, order: `${P}${roomId}:order`, chunk: (n) => `${P}${roomId}:c${n}` });
  const idOf = (m) => m.id || `@${m.index}:${m.speaker}:${String(m.content).slice(0, 40)}`;
  const defArea = () => root.chrome?.storage?.local;
  // 순서 변경 감지용 가벼운 해시 (FNV-1a)
  const orderHash = (ids) => {
    let h = 2166136261;
    for (const id of ids) {
      for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
      h = Math.imul(h ^ 10, 16777619);
    }
    return (h >>> 0).toString(36);
  };

  async function loadMeta(roomId, area = defArea()) {
    const k = keys(roomId).meta;
    return (await area.get(k))[k] || null;
  }

  async function addIndex(roomId, area) {
    const idx = (await area.get(INDEX))[INDEX] || [];
    if (!idx.includes(roomId)) await area.set({ [INDEX]: [...idx, roomId] });
  }

  async function listMetas(area = defArea()) {
    const idx = (await area.get(INDEX))[INDEX] || [];
    if (!idx.length) return [];
    const got = await area.get(idx.map((r) => keys(r).meta));
    return idx.map((r) => got[keys(r).meta]).filter(Boolean);
  }

  // 작업 하나의 쓰기 담당. base = 메타 기본값 { jobId, roomId, tabId, frameId, startedAt, ... }
  // seeded = 이어하기 때 이미 저장된 { ids:Set, nChunks }
  function createWriter(roomId, base, area = defArea(), seeded = null) {
    const saved = new Set(seeded?.ids || []);
    let nChunks = seeded?.nChunks || 0;
    let lastSig = "";
    let lastOrder = null; // 마지막으로 저장한 순서 해시 (개수·마지막이 같아도 중간 순서 변경 감지)
    const K = keys(roomId);
    return {
      // 메시지(위→아래 순서) + 메타 패치 저장. 변화 없으면 건너뜀(force 제외)
      async flush(messages, patch = {}, force = false) {
        const fresh = [];
        const ids = [];
        for (const m of messages) {
          const id = idOf(m);
          ids.push(id);
          if (!saved.has(id)) fresh.push(m);
        }
        const last = messages.length ? idOf(messages[messages.length - 1]) : null;
        const oh = orderHash(ids);
        const sig = `${ids.length}:${last}:${oh}:${JSON.stringify(patch)}`;
        if (!force && !fresh.length && sig === lastSig) return false;
        const sets = {};
        for (let i = 0; i < fresh.length; i += CHUNK)
          sets[K.chunk(nChunks + Math.floor(i / CHUNK))] = fresh.slice(i, i + CHUNK);
        const addChunks = Math.ceil(fresh.length / CHUNK);
        if (fresh.length || force || ids.length !== saved.size || oh !== lastOrder) sets[K.order] = ids;
        sets[K.meta] = {
          v: 1,
          ...base,
          roomId,
          ...patch,
          count: ids.length,
          lastKey: last,
          nChunks: nChunks + addChunks,
          updatedAt: Date.now(),
        };
        await area.set(sets); // 한 번의 set → 메시지·순서·메타가 함께 반영
        for (const m of fresh) saved.add(idOf(m));
        nChunks += addChunks;
        lastSig = sig;
        lastOrder = oh;
        await addIndex(roomId, area);
        return true;
      },
      get nChunks() {
        return nChunks;
      },
    };
  }

  async function load(roomId, area = defArea()) {
    const K = keys(roomId);
    const meta = await loadMeta(roomId, area);
    if (!meta) return null;
    const n = meta.nChunks || 0;
    const want = [K.order, ...Array.from({ length: n }, (_, i) => K.chunk(i))];
    const got = await area.get(want);
    const byId = new Map();
    for (let i = 0; i < n; i++) for (const m of got[K.chunk(i)] || []) byId.set(idOf(m), m);
    const messages = (got[K.order] || []).map((id) => byId.get(id)).filter(Boolean);
    return { meta, messages, ids: new Set(byId.keys()), nChunks: n };
  }

  // 완료 확정본으로 통째 교체 (검증 순서 기준 메시지). 기존 청크 정리
  async function replaceAll(roomId, messages, base, patch, area = defArea()) {
    const K = keys(roomId);
    const old = await loadMeta(roomId, area);
    // 새 데이터를 set 한 번으로 먼저 덮어씀 → 중간에 끊겨도 기존/새 데이터 중 하나는 온전. 남는 옛 청크만 그 뒤에 정리
    const w = createWriter(roomId, base, area);
    await w.flush(messages, patch, true);
    const keep = w.nChunks;
    if (old?.nChunks > keep) {
      try {
        await area.remove(Array.from({ length: old.nChunks - keep }, (_, i) => K.chunk(keep + i)));
      } catch {
        /* 정리 실패는 무시: 새 데이터는 이미 완결, 남은 청크는 메타(nChunks) 기준으로 읽히지 않음 */
      }
    }
    return w;
  }

  async function patchMeta(roomId, patch, area = defArea(), onlyIf = null) {
    const cur = await loadMeta(roomId, area);
    if (!cur || (onlyIf && !onlyIf(cur))) return null;
    const next = { ...cur, ...patch, updatedAt: Date.now() };
    await area.set({ [keys(roomId).meta]: next });
    return next;
  }

  async function clear(roomId, area = defArea()) {
    const K = keys(roomId);
    const meta = await loadMeta(roomId, area);
    await area.remove([K.meta, K.order, ...Array.from({ length: meta?.nChunks || 0 }, (_, i) => K.chunk(i))]);
    const idx = (await area.get(INDEX))[INDEX] || [];
    if (idx.includes(roomId)) {
      const rest = idx.filter((r) => r !== roomId);
      if (rest.length) await area.set({ [INDEX]: rest });
      else await area.remove(INDEX);
    }
  }

  const roomIdFromUrl = (url) => {
    const m = /\/rooms\/([^/?#]+)/.exec(String(url ?? ""));
    return m ? m[1].toLowerCase() : null;
  };

  const api = {
    P,
    INDEX,
    CHUNK,
    STATES,
    RESUMABLE,
    idOf,
    keys,
    loadMeta,
    listMetas,
    createWriter,
    load,
    replaceAll,
    patchMeta,
    clear,
    roomIdFromUrl,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZetaCollectStore = api;
})(typeof self !== "undefined" ? self : globalThis);
