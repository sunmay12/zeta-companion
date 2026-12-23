// analysisService.js — 분석 "흐름" 지휘 (화면·AI 회사 무관)
//   onConversationLoaded → 대화 병합·저장 → (설정/동의/키 확인) → 새 메시지 청크별: Provider 호출 → 응답 검증 → 누적 병합 → 대화·분석 함께 저장
// 의존성(store, core, adapter, config…)은 모두 외부 주입 → Node 테스트에서 가짜 저장소/Provider로 흐름 검증, 모델 교체 시 이 파일 수정 불필요
// 개인정보: 설정 꺼짐/동의·키 없음이면 어떤 경우에도 Provider 호출 안 함

(function (root) {
  "use strict";

  function createService(deps) {
    const store = deps.store;
    const core = deps.core;
    const adapter = deps.adapter;
    const config = deps.config;
    const area = deps.area; // 테스트용 (undefined면 chrome.storage.local)
    const getProfiles = deps.getProfiles || (async () => []);
    const now = deps.now || (() => new Date().toISOString());
    const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const onChange = deps.onChange || (() => {});
    const A = config.analysis;
    const ProviderError = adapter.ProviderError;

    const running = new Set();
    const rerun = new Set();
    const progress = new Map(); // roomId → { phase, done, total, chunk, chunks } (실행 중에만)
    const loadConv = async (roomId) => core.migrateConversation(await store.loadConversation(roomId, area));
    const loadAnalysis = async (roomId) => core.migrateAnalysis(await store.loadAnalysis(roomId, area));

    // 수집 완료 확인된 대화만 분석: 최초 전체 수집 검증 통과(initialCollectionCompleted) + 마지막 수집이 미완료로 표시되지 않음
    // 메시지 개수로 판단 금지 (부분 수집도 개수는 있음)
    const collectionGate = (conv) => (conv && conv.sync?.initialCollectionCompleted === true && conv.sync?.lastCollectionComplete !== false ? null : "COLLECTION_INCOMPLETE");

    // 분석 실행 가능 여부 (불가 시 이유 반환)
    function gate(settings) {
      if (!settings.enabled) return "DISABLED";
      if (settings.consentVersion !== config.consentVersion) return "NO_CONSENT";
      if (!String(settings.apiKey || "").trim()) return "NO_KEY";
      return null;
    }

    // ---------- 상태 ----------
    async function status(roomId) {
      const [settings, conv, analysis] = await Promise.all([
        store.getSettings(area), loadConv(roomId), loadAnalysis(roomId),
      ]);
      const pending = conv ? core.pendingMessages(conv).length : 0;
      const hasAnalysis = !!analysis && (analysis.characters.length > 0 || analysis.story?.summary);
      const st = analysis?.analysisState;
      const counts = core.countStatuses(conv);
      const base = {
        pending, hasAnalysis: !!hasAnalysis, skipped: st?.skippedMessages || 0, lastAnalyzedAt: st?.lastAnalyzedAt || null, warnings: st?.lastWarnings || 0,
        counts, sync: conv?.sync || null, unplaced: conv?.unplaced?.length || 0,
        reviewItems: analysis ? core.countReview(analysis) : 0,
        initialAnalysisCompleted: !!st?.initialAnalysisCompleted,
        mode: st?.initialAnalysisCompleted ? "incremental" : "initial", // 최초 전체 분석 / 이후 신규 대화 분석
      };
      if (running.has(roomId)) return { ...base, state: "analyzing", progress: progress.get(roomId) || null };
      if (!conv) return { ...base, state: "empty" };
      if (collectionGate(conv)) return { ...base, state: "collection-incomplete" }; // 수집 미완료 → 분석 안 함
      const g = gate(settings);
      if (g) return { ...base, state: "setup", reason: g };
      if (st?.status === "failed" && pending > 0) return { ...base, state: "failed", error: st.lastError };
      if (pending > 0) return { ...base, state: "new-messages" };
      return { ...base, state: hasAnalysis ? "done" : "empty" };
    }

    const emit = async (roomId) => {
      try { onChange(roomId, await status(roomId)); } catch { /* 화면 갱신 실패 무시 */ }
    };

    // ---------- 대화 병합(저장) ----------
    // collection: 전체 수집 결과 요약 { complete, reason, ... } (빠른 불러오기면 undefined)
    async function ingest(roomId, { title, messages, collection }) {
      const stored = await store.loadConversation(roomId, area);
      const { conversation, stats } = core.mergeConversation(stored, messages, { roomId, title, now: now() });
      const sync = conversation.sync;
      const prevSync = JSON.stringify(sync);
      if (collection) {
        sync.lastCollectionComplete = !!collection.complete;
        if (collection.mode !== "catchup") { // 따라잡기(새 메시지만)는 '처음까지 확인' 기록을 바꾸지 않음
          sync.reachedStart = !!collection.reachedStart;
          sync.lastFullScanAt = now();
        }
        sync.reason = collection.reason || null;
        if (collection.complete) sync.initialCollectionCompleted = true; // 한 번 확인되면 유지
      }
      sync.collectedCount = conversation.messages.length;
      sync.lastCollectedOrder = conversation.messages.length - 1;
      sync.lastCollectedAt = now();
      sync.orderUncertain = conversation.unplaced.length > 0;
      const changed = !stored || stats.added || stats.edited || stats.rekeyed || collection || stats.unplaced || stored.schema !== 2 || JSON.stringify({ ...sync, lastCollectedAt: null }) !== JSON.stringify({ ...JSON.parse(prevSync), lastCollectedAt: null });
      if (changed) await store.commit(roomId, { conversation }, area);
      // 과거 메시지 삽입으로 order 밀림 → 분석 순서 값도 근거 기준 재계산
      if (stats.added) {
        const analysis = await loadAnalysis(roomId);
        if (analysis && (analysis.events.length || analysis.relationships.length)) {
          const byId = new Map(conversation.messages.map((m) => [m.id, m.order]));
          const before = JSON.stringify(analysis);
          core.refreshOrders(analysis, (id) => byId.get(id) ?? -1);
          if (JSON.stringify(analysis) !== before) await store.commit(roomId, { analysis }, area);
        }
      }
      // 수정된 메시지 근거 항목 → "재검토 필요" 표시 (분석 결과는 삭제 안 함)
      if (stats.editedIds.length) {
        const analysis = await loadAnalysis(roomId);
        if (analysis && core.flagReview(analysis, stats.editedIds, now())) await store.commit(roomId, { analysis }, area);
      }
      return { conversation, stats };
    }

    // failed 메시지 → 대기 복귀
    async function retryFailedMessages(roomId) {
      const conv = await loadConv(roomId);
      if (!conv) return 0;
      const n = core.retryFailed(conv);
      if (n) await store.commit(roomId, { conversation: conv }, area);
      await emit(roomId);
      return n;
    }

    // ---------- 재시도 ----------
    async function withRetry(fn) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (err) {
          if (err instanceof ProviderError && err.retryable && attempt < A.maxRetries) {
            await sleep(A.retryBaseMs * 2 ** attempt);
            continue;
          }
          throw err;
        }
      }
    }

    const SOFT = new Set(["BLOCKED", "TRUNCATED", "INVALID_JSON", "INVALID_RESPONSE"]);

    // ---------- 분석 실행 ----------
    async function run(roomId) {
      if (running.has(roomId)) { rerun.add(roomId); return { skipped: "RUNNING" }; }
      running.add(roomId);
      const out = { calls: 0, chunks: 0, analyzed: 0, skipped: 0, warnings: 0, partial: false, error: null, changes: null };
      let analysis = null;
      try {
        const settings = await store.getSettings(area);
        const g = gate(settings);
        if (g) return { skipped: g };
        let conv = await loadConv(roomId);
        if (!conv) return { skipped: "NO_CONVERSATION" };
        if (collectionGate(conv)) return { skipped: "COLLECTION_INCOMPLETE" }; // Gemini 호출 전 차단 (자동·수동 공통)
        analysis = (await loadAnalysis(roomId)) || core.emptyAnalysis(roomId);
        const pending = core.pendingMessages(conv);
        if (!pending.length) {
          // 새 메시지 없으면 API 호출 안 함, 남은 "실패" 표시는 정리
          if (analysis.analysisState.status === "failed") {
            analysis.analysisState.status = "ok";
            analysis.analysisState.lastError = null;
            await store.commit(roomId, { analysis }, area);
          }
          return { skipped: "NO_NEW" };
        }

        await emit(roomId);
        const provider = adapter.create(config);
        const profiles = await getProfiles(roomId);
        const totalPending = pending.length;
        const initial = !analysis.analysisState.initialAnalysisCompleted;
        let doneCount = 0;
        const queue = core.chunkMessages(pending, { maxChars: A.maxCharsPerChunk, maxMessages: A.maxMessagesPerChunk });
        const byId = new Map(conv.messages.map((m) => [m.id, m]));
        const orderOf = (id) => byId.get(id)?.order ?? -1;
        const userKeys = () => new Set(conv.messages.filter((m) => m.type === "user" && m.speaker).map((m) => core.nameKey(m.speaker)));

        const commit = async () => {
          const analyzed = conv.messages.filter((m) => m.analyzed);
          const last = analyzed.reduce((a, m) => (!a || m.order > a.order ? m : a), null);
          const st = analysis.analysisState;
          st.lastAnalyzedMessageId = last?.id ?? null;
          st.lastAnalyzedOrder = last?.order ?? -1;
          st.lastAnalyzedAt = now();
          st.analysisVersion = config.analysisVersion;
          st.skippedMessages = conv.messages.filter((m) => m.skipped).length;
          // 최초 전체 분석 완료 = 전체 수집 확인 + 대기/재검토 없음 (수집 완료와 분석 완료는 별개 기록)
          if (conv.sync?.initialCollectionCompleted && core.pendingMessages(conv).length === 0) st.initialAnalysisCompleted = true;
          await store.commit(roomId, { conversation: conv, analysis }, area);
        };

        let gapNeeded = false;
        while (queue.length) {
          if (out.calls >= A.maxChunksPerRun) { out.partial = true; break; }
          const s2 = await store.getSettings(area); // 실행 중 비활성화/키 삭제 존중
          const g2 = gate(s2);
          if (g2) { out.error = { code: g2, message: "분석이 중단됐어요 (설정 변경)." }; break; }

          const chunk = queue.shift();
          progress.set(roomId, { phase: initial ? "initial" : "incremental", done: doneCount, total: totalPending, chunk: out.chunks + out.skipped + 1 });
          await emit(roomId);
          if (gapNeeded && A.requestGapMs) await sleep(A.requestGapMs);
          gapNeeded = true;

          const maxAnalyzed = conv.messages.reduce((mx, m) => (m.analyzed ? Math.max(mx, m.order) : mx), -1);
          const chronology = chunk.some((m) => m.order < maxAnalyzed) ? "backfill" : "append";
          const plain = chunk.map((m) => ({ id: m.id, type: m.type, speaker: m.speaker, content: m.content, order: m.order, edited: !!m.edited && core.statusOf(m) === "needs_review", revisions: m.revisions }));
          const lineCounts = new Map(); // 화자별 대사 수 (주연/조연 판단 참고용, 절대 기준 아님)
          for (const m of conv.messages) if (m.type !== "narration" && m.speaker) lineCounts.set(core.nameKey(m.speaker), (lineCounts.get(core.nameKey(m.speaker)) || 0) + 1);
          const prompt = core.buildPrompt({
            chunk: plain, analysis, profiles, chronology, lineCounts,
            maxContextChars: A.previousContextMaxChars, maxProfileChars: A.maxProfileChars,
          });

          let resp, validated;
          out.calls += 1; // 요청 묶음 수 (재시도 제외)
          try {
            resp = await withRetry(() => provider.analyze({ prompt, messages: plain, previousAnalysis: analysis, profiles }, { apiKey: s2.apiKey }));
            validated = core.validateResponse(resp.data, { allowedIds: new Set(chunk.map((m) => m.id)), texts: new Map(chunk.map((m) => [m.id, m.content || ""])) });
          } catch (err) {
            if (SOFT.has(err?.code)) {
              if (chunk.length > 1) {
                // 묶음 문제 가능 → 반으로 나눠 재시도 (앞쪽부터 순서대로)
                const mid = Math.ceil(chunk.length / 2);
                queue.unshift(chunk.slice(0, mid), chunk.slice(mid));
              } else {
                // 메시지 1개도 처리 불가 → 그것만 제외하고 계속
                core.setStatus(chunk[0], "failed");
                chunk[0].skipReason = err.code;
                doneCount += 1;
                out.skipped += 1;
                await commit();
              }
              continue;
            }
            throw err;
          }

          const merged = core.mergeAnalysis(analysis, validated.value, {
            now: now(), chunk: plain, userKeys: userKeys(), orderOf, backfill: chronology === "backfill",
          });
          analysis = merged.analysis;
          // 인물 통합 시 사용자 지정 주연/조연을 남는 인물로 옮김 (남는 쪽에 이미 지정이 있으면 그쪽 우선)
          for (const m of merged.changes.merged || []) {
            try {
              const roles = await store.loadRoles(roomId, area);
              if (roles[m.fromId]) { if (!roles[m.intoId]) await store.setRole(roomId, m.intoId, roles[m.fromId], area); await store.setRole(roomId, m.fromId, null, area); }
            } catch { /* 분류 이전 실패는 분석 진행에 영향 없음 */ }
          }
          chunk.forEach((m) => { core.setStatus(m, "completed"); });
          const editedIds = chunk.filter((m) => m.edited).map((m) => m.id);
          if (editedIds.length) core.clearReview(analysis, editedIds, now()); // 수정 메시지 재분석 완료 → 재검토 표시 해제
          analysis.analysisState.status = "ok";
          analysis.analysisState.lastError = null;
          analysis.analysisState.lastWarnings = validated.warnings.length;
          await commit();
          out.chunks += 1;
          out.analyzed += chunk.length;
          doneCount += chunk.length;
          out.warnings += validated.warnings.length;
          out.changes = merged.changes;
          await emit(roomId);
        }
        // 오류 없이 종료(건너뜀만 있던 경우 포함) 시 이전 실패 표시 정리
        if (!out.error && analysis.analysisState.status === "failed") {
          analysis.analysisState.status = "ok";
          analysis.analysisState.lastError = null;
          await commit();
        }
        return out;
      } catch (err) {
        const code = err?.code || "UNKNOWN";
        out.error = { code, message: err instanceof Error ? err.message : "알 수 없는 오류" };
        // 기존 분석은 두고 "상태"만 실패 표시 (저장 실패 시 무시)
        try {
          const cur = (await store.loadAnalysis(roomId, area)) || core.emptyAnalysis(roomId);
          cur.analysisState.status = "failed";
          cur.analysisState.lastError = { code, message: out.error.message, at: now() };
          await store.commit(roomId, { analysis: cur }, area);
        } catch { /* ignore */ }
        return out;
      } finally {
        running.delete(roomId);
        progress.delete(roomId);
        await emit(roomId);
        if (rerun.delete(roomId)) setTimeout(() => run(roomId), 0);
      }
    }

    // ---------- 대화를 불러온 뒤 ----------
    // 항상 대화 저장·비교, 분석 허용 시에만 AI 호출
    async function onConversationLoaded(roomId, { title, messages, collection }) {
      // 전체 수집이 미완료로 끝난 결과는 저장·분석 모두 하지 않음 (기존 완료 데이터 보존)
      if (collection && collection.complete !== true) return { skipped: "COLLECTION_INCOMPLETE" };
      const { stats } = await ingest(roomId, { title, messages, collection });
      const settings = await store.getSettings(area);
      const g = gate(settings);
      if (g) { await emit(roomId); return { ingest: stats, skipped: g }; }
      if (settings.autoAnalyze === false) { await emit(roomId); return { ingest: stats, skipped: "AUTO_OFF" }; } // 자동 분석 끔 → 저장만, 분석은 메인 버튼 'AI 분석하기'
      const result = await run(roomId);
      return { ingest: stats, ...result };
    }

    // 분석 결과만 삭제(원문 유지), 모든 메시지 "미분석"으로 복귀
    async function resetAnalysis(roomId) {
      if (running.has(roomId)) return false;
      const conv = await loadConv(roomId);
      if (conv) conv.messages.forEach((m) => { core.setStatus(m, "pending"); });
      await store.commit(roomId, { conversation: conv || undefined, analysis: core.emptyAnalysis(roomId) }, area);
      await emit(roomId);
      return true;
    }

    return { gate, status, ingest, run, onConversationLoaded, resetAnalysis, retryFailedMessages, isRunning: (id) => running.has(id) };
  }

  const api = { createService };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AnalysisService = api;
})(typeof self !== "undefined" ? self : globalThis);
