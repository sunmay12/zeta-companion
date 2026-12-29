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
    const onPerf = deps.onPerf || (() => {}); // 계측 결과 수신(숫자만, 대화 내용 없음)
    const tick = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const ms = (t) => Math.round((tick() - t) * 10) / 10;
    const A0 = config.analysis;
    const A = {
      ...A0,
      timeoutRetries: A0.timeoutRetries ?? 1,
      rateLimitRetries: A0.rateLimitRetries ?? 3,
      maxRetryWaitMs: A0.maxRetryWaitMs ?? 65000,
      failedAutoRetries: A0.failedAutoRetries ?? 2,
      maxRetries: A0.maxRetries ?? 2,
      retryBaseMs: A0.retryBaseMs ?? 1500,
      maxChunksPerRun: A0.maxChunksPerRun ?? 0,
    }; // 설정 누락 시 안전한 기본값
    const ProviderError = adapter.ProviderError;

    const running = new Set();
    const rerun = new Set();
    const ctrls = new Map(); // roomId → AbortController (실행 중 분석 취소)
    const cancelling = new Set(); // 중단 요청 후 정리 중인 방
    const baseCache = new Map(); // roomId → 실행 중 상태 기본값 (진행 알림마다 저장소를 다시 읽지 않기 위함)
    const progress = new Map(); // roomId → { phase, done, total, chunk, chunks } (실행 중에만)
    const loadConv = async (roomId) => core.migrateConversation(await store.loadConversation(roomId, area));
    const loadAnalysis = async (roomId) => core.migrateAnalysis(await store.loadAnalysis(roomId, area));

    // 수집 완료 확인된 대화만 분석: 최초 전체 수집 검증 통과(initialCollectionCompleted) + 마지막 수집이 미완료로 표시되지 않음
    // 메시지 개수로 판단 금지 (부분 수집도 개수는 있음)
    const collectionGate = (conv) =>
      conv && conv.sync?.initialCollectionCompleted === true && conv.sync?.lastCollectionComplete !== false
        ? null
        : "COLLECTION_INCOMPLETE";

    // 분석 실행 가능 여부 (불가 시 이유 반환)
    function gate(settings) {
      if (!settings.enabled) return "DISABLED";
      if (settings.consentVersion !== config.consentVersion) return "NO_CONSENT";
      if (!String(settings.apiKey || "").trim()) return "NO_KEY";
      return null;
    }

    // ---------- 상태 ----------
    async function status(roomId) {
      if (running.has(roomId) && baseCache.has(roomId)) {
        // 실행 중: 저장소 조회 없이 메모리 값으로 (진행 알림이 잦음)
        const pr = progress.get(roomId) || null;
        return {
          ...baseCache.get(roomId),
          pending: pr ? Math.max(0, pr.total - pr.done) : baseCache.get(roomId).pending,
          state: cancelling.has(roomId) ? "cancelling" : "analyzing",
          progress: pr,
        };
      }
      const [settings, conv, analysis] = await Promise.all([
        store.getSettings(area),
        loadConv(roomId),
        loadAnalysis(roomId),
      ]);
      const pending = conv
        ? core.pendingMessages(conv).length + core.retryableFailed(conv, A.failedAutoRetries).length
        : 0; // 자동 재처리 대상 실패 메시지 포함
      const hasAnalysis = !!analysis && (analysis.characters.length > 0 || analysis.story?.summary);
      const st = analysis?.analysisState;
      const counts = core.countStatuses(conv);
      const base = {
        pending,
        hasAnalysis: !!hasAnalysis,
        skipped: st?.skippedMessages || 0,
        lastAnalyzedAt: st?.lastAnalyzedAt || null,
        warnings: st?.lastWarnings || 0,
        counts,
        sync: conv?.sync || null,
        unplaced: conv?.unplaced?.length || 0,
        reviewItems: analysis ? core.countReview(analysis) : 0,
        initialAnalysisCompleted: !!st?.initialAnalysisCompleted,
        mode: st?.initialAnalysisCompleted ? "incremental" : "initial", // 최초 전체 분석 / 이후 신규 대화 분석
        cancelled: pending > 0 && st?.cancelled ? st.cancelled : null, // 사용자가 중단한 분석 (이어서 분석 가능)
        checkpoint: pending > 0 && st?.checkpoint ? st.checkpoint : null,
      };
      if (running.has(roomId)) {
        baseCache.set(roomId, base);
        return {
          ...base,
          state: cancelling.has(roomId) ? "cancelling" : "analyzing",
          progress: progress.get(roomId) || null,
        };
      }
      if (!conv) return { ...base, state: "empty" };
      if (collectionGate(conv)) return { ...base, state: "collection-incomplete" }; // 수집 미완료 → 분석 안 함
      const g = gate(settings);
      if (g) return { ...base, state: "setup", reason: g };
      if (st?.status === "failed" && pending > 0) return { ...base, state: "failed", error: st.lastError };
      if (pending > 0) return { ...base, state: "new-messages" };
      return { ...base, state: hasAnalysis ? "done" : "empty" };
    }

    const emit = async (roomId) => {
      try {
        onChange(roomId, await status(roomId));
      } catch {
        /* 화면 갱신 실패 무시 */
      }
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
        if (collection.mode !== "catchup") {
          // 따라잡기(새 메시지만)는 '처음까지 확인' 기록을 바꾸지 않음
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
      const changed =
        !stored ||
        stats.added ||
        stats.edited ||
        stats.rekeyed ||
        collection ||
        stats.unplaced ||
        stored.schema !== 2 ||
        JSON.stringify({ ...sync, lastCollectedAt: null }) !==
          JSON.stringify({ ...JSON.parse(prevSync), lastCollectedAt: null });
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
        if (analysis && core.flagReview(analysis, stats.editedIds, now()))
          await store.commit(roomId, { analysis }, area);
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
    // 오류 종류별 횟수: TIMEOUT(응답 지연)은 적게, 429는 Retry-After를 우선 / 취소·재시도 불가 오류는 즉시 중단
    const cancelErr = () => new ProviderError("CANCELLED", "분석이 취소됐어요.");
    function abortableSleep(ms, signal) {
      // 대기 중에도 취소 가능
      if (!signal) return sleep(ms);
      if (signal.aborted) return Promise.reject(cancelErr());
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(cancelErr());
        signal.addEventListener("abort", onAbort, { once: true });
        sleep(ms).then(
          () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
          (e) => {
            signal.removeEventListener("abort", onAbort);
            reject(e);
          }
        );
      });
    }
    async function withRetry(fn, signal, roomId) {
      const tries = {};
      for (;;) {
        if (signal?.aborted) throw cancelErr();
        try {
          return await fn();
        } catch (err) {
          if (signal?.aborted && !(err instanceof ProviderError && err.code !== "CANCELLED")) throw cancelErr();
          if (!(err instanceof ProviderError) || !err.retryable) throw err;
          const code = err.code;
          const max = code === "TIMEOUT" ? A.timeoutRetries : code === "RATE_LIMIT" ? A.rateLimitRetries : A.maxRetries;
          const n = (tries[code] = (tries[code] || 0) + 1);
          if (n > max) throw err;
          const wait =
            code === "RATE_LIMIT"
              ? err.retryAfterMs != null
                ? err.retryAfterMs
                : 5000 * 2 ** (n - 1)
              : A.retryBaseMs * 2 ** (n - 1);
          if (wait > A.maxRetryWaitMs) {
            err.waitTooLong = true;
            throw err;
          } // 너무 오래 기다려야 하면 멈추고 체크포인트로
          const pr = roomId && progress.get(roomId);
          if (pr) {
            pr.waitingMs = wait;
            pr.waitingFor = code;
          }
          try {
            await abortableSleep(wait, signal);
          } finally {
            if (pr) {
              pr.waitingMs = 0;
              pr.waitingFor = null;
            }
          }
        }
      }
    }

    const SOFT = new Set(["BLOCKED", "TRUNCATED", "INVALID_JSON", "INVALID_RESPONSE"]);

    // ---------- 분석 실행 ----------
    async function run(roomId) {
      if (running.has(roomId)) {
        rerun.add(roomId);
        return { skipped: "RUNNING" };
      }
      running.add(roomId);
      const ctrl = new AbortController();
      ctrls.set(roomId, ctrl);
      const signal = ctrl.signal;
      const out = {
        calls: 0,
        chunks: 0,
        analyzed: 0,
        skipped: 0,
        warnings: 0,
        partial: false,
        cancelled: false,
        error: null,
        changes: null,
      };
      const perf = { startedAt: now(), prepMs: 0, totalMs: 0, initial: null, messages: 0, calls: [] }; // 구간별 소요(ms)
      const tRun = tick();
      out.perf = perf;
      let analysis = null,
        conv = null;
      // 남은 작업 기록(체크포인트): 완료된 청크는 메시지 상태(completed)로 이미 저장돼 있고, 남은 메시지는 pending → 다음 실행이 이어서 처리
      const remainingNow = () => (conv ? core.pendingMessages(conv).length : 0);
      try {
        const settings = await store.getSettings(area);
        const g = gate(settings);
        if (g) return { skipped: g };
        // 대화·분석·인물 기본 프로필을 동시에 읽음 (순차 대기 제거)
        let profiles;
        [conv, analysis, profiles] = await Promise.all([
          loadConv(roomId),
          loadAnalysis(roomId),
          getProfiles(roomId).catch(() => []),
        ]);
        if (!conv) return { skipped: "NO_CONVERSATION" };
        if (collectionGate(conv)) return { skipped: "COLLECTION_INCOMPLETE" }; // Gemini 호출 전 차단 (자동·수동 공통)
        analysis = analysis || core.emptyAnalysis(roomId);
        // 인물 명단 = 수집된 화자(말풍선 이름) + 사용자. 분석은 이 명단의 인물만 갱신 (새 프로필 생성 금지)
        const userKeys0 = new Set(
          conv.messages.filter((m) => m.type === "user" && m.speaker).map((m) => core.nameKey(m.speaker))
        );
        const knownKeys = new Set(
          conv.messages.filter((m) => m.type !== "narration" && m.speaker).map((m) => core.nameKey(m.speaker))
        );
        const rosterNames = [
          ...new Map(
            conv.messages
              .filter((m) => m.type !== "narration" && m.speaker)
              .map((m) => [core.nameKey(m.speaker), m.speaker])
          ).values(),
        ];
        // ---- 실행 전 데이터 정리 (백업은 병렬, 변경은 메모리에서 한 번에, 저장은 1회) ----
        const backed = new Set();
        const ensureBackups = async (reasons) => {
          // 필요한 백업만 동시에 (이미 한 것은 건너뜀). 실패한 이유는 반환 → 해당 정리 생략
          const todo = reasons.filter((r) => !backed.has(r));
          const res = await Promise.all(
            todo.map((r) =>
              store.backupAnalysisOnce(roomId, analysis, r, area).then(
                () => r,
                () => null
              )
            )
          );
          res.filter(Boolean).forEach((r) => backed.add(r));
          return new Set(reasons.filter((r) => backed.has(r)));
        };
        let dirty = false;
        try {
          core.refreshGenre(
            analysis,
            profiles.map((p) => p.description || "")
          );
        } catch {
          /* 장르 판단 실패 시 unknown 유지 */
        }
        const flags = () =>
          [
            core.rosterOrphans(analysis, { knownKeys, userKeys: userKeys0 }).length ? "roster-reconcile" : null,
            core.needsRelAdapt(analysis) ? "rel-genre" : null,
            core.needsFamilyPurge(analysis, profiles) ? "family-purge" : null,
            core.needsFactSplit(analysis) ? "fact-split" : null,
            core.needsEventTidy(analysis) ? "event-tidy" : null,
          ].filter(Boolean);
        let ok = await ensureBackups(flags());
        if (ok.has("roster-reconcile")) {
          const rc = core.reconcileRoster(analysis, { knownKeys, userKeys: userKeys0, now: now() });
          if (rc.merged.length) out.rosterMerged = rc.merged;
          dirty = true;
        }
        ok = await ensureBackups(flags()); // 인물 정리 뒤 새로 필요해진 것도 (백업 후에만 변경)
        if (ok.has("rel-genre") && core.needsRelAdapt(analysis)) {
          out.relationsAdapted = core.adaptRelations(analysis);
          dirty = true;
        } // 원표현은 rawType 보존
        if (ok.has("family-purge") && core.needsFamilyPurge(analysis, profiles)) {
          out.familyPurged = core.purgeFamily(analysis, profiles);
          dirty = true;
        } // 대화·AI 유래 가문 제거 (제작자 프로필 값 유지, 백업 후)
        if (ok.has("fact-split") && core.needsFactSplit(analysis)) {
          out.factsSplit = core.splitFactsInPlace(analysis);
          dirty = true;
        } // 원문은 rawText/heldFacts에 보관
        if (ok.has("event-tidy") && core.needsEventTidy(analysis)) {
          out.eventsTidied = core.tidyEvents(analysis);
          dirty = true;
        } // 근거·ID 보존
        // 응답 형식 오류로 실패한 메시지 중 자동 재처리 대상(안전 차단·횟수 초과 제외)을 대기로 되돌림
        const revived = core.reviveFailed(conv, A.failedAutoRetries);
        if (revived) out.revived = revived;
        if (analysis.analysisState.cancelled || analysis.analysisState.checkpoint) {
          analysis.analysisState.cancelled = null;
          analysis.analysisState.checkpoint = null;
          dirty = true;
        } // 새 실행 시작 → 이전 중단 표시 정리
        if (dirty || revived)
          await store.commit(roomId, { ...(revived ? { conversation: conv } : {}), analysis }, area);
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
        // 시도마다 걸린 시간·토큰 기록 (재시도 포함). 동작은 provider.analyze 그대로
        const timedAnalyze = async (rec, req, opts) => {
          const t = tick();
          try {
            const r = await provider.analyze(req, opts);
            rec.attempts.push({ ms: ms(t), ok: true, ...(provider.lastMeta || {}) });
            return r;
          } catch (e) {
            rec.attempts.push({ ms: ms(t), err: e?.code || "UNKNOWN", ...(provider.lastMeta || {}) });
            throw e;
          }
        };
        const totalPending = pending.length;
        const initial = !analysis.analysisState.initialAnalysisCompleted;
        let doneCount = 0;
        const queue = core.chunkMessages(pending, { maxChars: A.maxCharsPerChunk, maxMessages: A.maxMessagesPerChunk });
        const byId = new Map(conv.messages.map((m) => [m.id, m]));
        const orderOf = (id) => byId.get(id)?.order ?? -1;
        const userKeys = () =>
          new Set(conv.messages.filter((m) => m.type === "user" && m.speaker).map((m) => core.nameKey(m.speaker)));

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
          if (conv.sync?.initialCollectionCompleted && core.pendingMessages(conv).length === 0)
            st.initialAnalysisCompleted = true;
          await store.commit(roomId, { conversation: conv, analysis }, area);
        };

        perf.prepMs = ms(tRun); // 데이터 준비(저장소 읽기·정리·백업·청크 나누기)
        perf.initial = initial;
        perf.messages = totalPending;
        perf.chunks = queue.length;
        let gapNeeded = false;
        let roleReviewPending = core.needsRoleReview(analysis); // 분류 기준 버전이 다른 기존 분석 → 이번 실행에서 재평가
        while (queue.length) {
          if (signal.aborted) {
            out.cancelled = true;
            break;
          } // 중단 요청 후에는 다음 청크·새 요청을 시작하지 않음
          if (A.maxChunksPerRun > 0 && out.calls >= A.maxChunksPerRun) {
            out.partial = true;
            break;
          } // 0 = 제한 없음
          const s2 = await store.getSettings(area); // 실행 중 비활성화/키 삭제 존중
          const g2 = gate(s2);
          if (g2) {
            out.error = { code: g2, message: "분석이 중단됐어요 (설정 변경)." };
            break;
          }

          const chunk = queue.shift();
          progress.set(roomId, {
            phase: initial ? "initial" : "incremental",
            done: doneCount,
            total: totalPending,
            chunk: out.chunks + out.skipped + 1,
          });
          await emit(roomId);
          const tGap = tick();
          if (gapNeeded && A.requestGapMs) await abortableSleep(A.requestGapMs, signal);
          gapNeeded = true;
          const gapMs = ms(tGap);
          if (signal.aborted) {
            out.cancelled = true;
            break;
          }

          const maxAnalyzed = conv.messages.reduce((mx, m) => (m.analyzed ? Math.max(mx, m.order) : mx), -1);
          const chronology = chunk.some((m) => m.order < maxAnalyzed) ? "backfill" : "append";
          const plain = chunk.map((m) => ({
            id: m.id,
            type: m.type,
            speaker: m.speaker,
            content: m.content,
            order: m.order,
            edited: !!m.edited && core.statusOf(m) === "needs_review",
            revisions: m.revisions,
          }));
          const lineCounts = new Map(); // 화자별 대사 수 (주연/조연 판단 참고용, 절대 기준 아님)
          for (const m of conv.messages)
            if (m.type !== "narration" && m.speaker)
              lineCounts.set(core.nameKey(m.speaker), (lineCounts.get(core.nameKey(m.speaker)) || 0) + 1);
          const roleReviewNow = roleReviewPending && chronology !== "backfill";
          const rec = {
            kind: "main",
            msgs: chunk.length,
            gapMs: 0,
            promptMs: 0,
            apiMs: 0,
            attempts: [],
            validateMs: 0,
            mergeMs: 0,
            commitMs: 0,
          };
          perf.calls.push(rec);
          rec.gapMs = gapMs;
          const tPrompt = tick();
          const prompt = core.buildPrompt({
            chunk: plain,
            analysis,
            profiles,
            chronology,
            lineCounts,
            roster: rosterNames,
            roleReview: roleReviewNow, // 구 기준(횟수 중심)으로 분류된 AI 분류를 새 기준(서사적 중요도)으로 재평가 — 첫 요청에만 포함
            maxContextChars: A.previousContextMaxChars,
            maxProfileChars: A.maxProfileChars,
          });
          rec.promptMs = ms(tPrompt);
          rec.promptChars = { system: prompt.system.length, user: prompt.user.length };

          let resp, validated;
          out.calls += 1; // 요청 묶음 수 (재시도 제외)
          const tApi = tick();
          try {
            resp = await withRetry(
              () =>
                timedAnalyze(
                  rec,
                  { prompt, messages: plain, previousAnalysis: analysis, profiles },
                  { apiKey: s2.apiKey, signal }
                ),
              signal,
              roomId
            );
            rec.apiMs = ms(tApi); // 재시도 대기 포함 총 시간
            const tVal = tick();
            validated = core.validateResponse(resp.data, {
              allowedIds: new Set(chunk.map((m) => m.id)),
              texts: new Map(chunk.map((m) => [m.id, m.content || ""])),
            });
            rec.validateMs = ms(tVal);
          } catch (err) {
            rec.apiMs = rec.apiMs || ms(tApi);
            rec.error = err?.code || "UNKNOWN";
            if (SOFT.has(err?.code)) {
              if (chunk.length > 1) {
                // 묶음 문제 가능 → 반으로 나눠 재시도 (앞쪽부터 순서대로)
                const mid = Math.ceil(chunk.length / 2);
                queue.unshift(chunk.slice(0, mid), chunk.slice(mid));
              } else {
                // 메시지 1개도 처리 불가 → 그것만 제외하고 계속
                core.setStatus(chunk[0], "failed");
                chunk[0].skipReason = err.code;
                chunk[0].failCount = (chunk[0].failCount || 0) + 1; // 자동 재처리 횟수 제한용
                doneCount += 1;
                out.skipped += 1;
                await commit();
              }
              continue;
            }
            throw err;
          }

          // 사건 누락 검토(2차): 1차 응답이 스스로 "빠진 사건이 있을 수 있음"이라고 한 경우에만 한 번 더 확인 (호출 낭비 방지, 실패해도 1차 결과 유지)
          const er = validated.value.eventReview;
          if (er && er.complete === false && A.eventReviewPass !== false && !signal.aborted) {
            const rec2 = {
              kind: "review",
              msgs: chunk.length,
              gapMs: 0,
              promptMs: 0,
              apiMs: 0,
              attempts: [],
              validateMs: 0,
              mergeMs: 0,
              commitMs: 0,
            };
            perf.calls.push(rec2);
            const tApi2 = tick();
            try {
              out.calls += 1;
              const p2 = core.buildPrompt({
                chunk: plain,
                analysis,
                profiles,
                chronology,
                lineCounts,
                roster: rosterNames,
                maxContextChars: A.previousContextMaxChars,
                maxProfileChars: A.maxProfileChars,
                review: { missing: er.missing, extracted: validated.value.events },
              });
              rec2.promptChars = { system: p2.system.length, user: p2.user.length };
              const r2 = await withRetry(
                () =>
                  timedAnalyze(
                    rec2,
                    { prompt: p2, messages: plain, previousAnalysis: analysis, profiles },
                    { apiKey: s2.apiKey, signal }
                  ),
                signal,
                roomId
              );
              rec2.apiMs = ms(tApi2);
              const v2 = core.validateResponse(r2.data, {
                allowedIds: new Set(chunk.map((m) => m.id)),
                texts: new Map(chunk.map((m) => [m.id, m.content || ""])),
              });
              validated.value.events = [...validated.value.events, ...v2.value.events]; // 중복은 병합 단계에서 같은 사건으로 통합
              out.eventReviewAdded = v2.value.events.length;
            } catch (e2) {
              rec2.apiMs = rec2.apiMs || ms(tApi2);
              rec2.error = e2?.code || "UNKNOWN";
              /* 검토 실패는 무시 */
            }
          }
          const tMerge = tick();
          const merged = core.mergeAnalysis(analysis, validated.value, {
            now: now(),
            chunk: plain,
            userKeys: userKeys(),
            knownKeys,
            orderOf,
            backfill: chronology === "backfill",
            profileTexts: profiles.map((p) => p.description || ""),
            profiles,
          });
          rec.mergeMs = ms(tMerge);
          analysis = merged.analysis;
          if (roleReviewNow) {
            analysis.roleCriteria = core.ROLE_CRITERIA;
            roleReviewPending = false;
            out.roleReviewed = true;
          } // 재평가 요청이 반영됨
          // 인물 통합 시 사용자 지정 주연/조연을 남는 인물로 옮김 (남는 쪽에 이미 지정이 있으면 그쪽 우선)
          for (const m of merged.changes.merged || []) {
            try {
              const roles = await store.loadRoles(roomId, area);
              if (roles[m.fromId]) {
                if (!roles[m.intoId]) await store.setRole(roomId, m.intoId, roles[m.fromId], area);
                await store.setRole(roomId, m.fromId, null, area);
              }
            } catch {
              /* 분류 이전 실패는 분석 진행에 영향 없음 */
            }
          }
          chunk.forEach((m) => {
            core.setStatus(m, "completed");
          });
          const editedIds = chunk.filter((m) => m.edited).map((m) => m.id);
          if (editedIds.length) core.clearReview(analysis, editedIds, now()); // 수정 메시지 재분석 완료 → 재검토 표시 해제
          analysis.analysisState.status = "ok";
          analysis.analysisState.lastError = null;
          analysis.analysisState.lastWarnings = validated.warnings.length;
          const tCommit = tick();
          await commit();
          rec.commitMs = ms(tCommit);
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
        // 사용자 중단 / 개수 제한 / 설정 변경으로 남은 작업이 있으면 체크포인트 기록 (남은 메시지는 pending 그대로 → 이어서 분석)
        if (out.cancelled || out.partial || out.error) {
          const left = remainingNow();
          analysis.analysisState.checkpoint = left
            ? {
                at: now(),
                reason: out.cancelled ? "USER_CANCEL" : out.error?.code || "LIMIT",
                remaining: left,
                total: totalPending,
              }
            : null;
          analysis.analysisState.cancelled = out.cancelled && left ? { at: now(), remaining: left } : null;
          await commit();
        }
        return out;
      } catch (err) {
        const code = err?.code || "UNKNOWN";
        if (code === "CANCELLED" || signal.aborted) {
          // 사용자 취소: 오류 아님. 진행 중이던 청크는 완료 처리하지 않음(pending 유지), 완료된 청크 결과는 이미 저장됨
          out.cancelled = true;
          out.error = null;
          try {
            const cur = (await store.loadAnalysis(roomId, area)) || core.emptyAnalysis(roomId);
            const left = remainingNow();
            cur.analysisState.cancelled = left ? { at: now(), remaining: left } : null;
            cur.analysisState.checkpoint = left ? { at: now(), reason: "USER_CANCEL", remaining: left } : null;
            await store.commit(roomId, { analysis: cur }, area);
          } catch {
            /* ignore */
          }
          return out;
        }
        out.error = { code, message: err instanceof Error ? err.message : "알 수 없는 오류" };
        if (err?.waitTooLong || code === "RATE_LIMIT") out.error.retryAfterMs = err.retryAfterMs ?? null;
        // 기존 분석은 두고 "상태"만 실패 표시 + 남은 작업 체크포인트 (저장 실패 시 무시)
        try {
          const cur = (await store.loadAnalysis(roomId, area)) || core.emptyAnalysis(roomId);
          cur.analysisState.status = "failed";
          cur.analysisState.lastError = { code, message: out.error.message, at: now() };
          const left = remainingNow();
          cur.analysisState.checkpoint = left ? { at: now(), reason: code, remaining: left } : null;
          await store.commit(roomId, { analysis: cur }, area);
        } catch {
          /* ignore */
        }
        return out;
      } finally {
        perf.totalMs = ms(tRun);
        if (perf.calls.length) {
          try {
            onPerf(roomId, perf);
          } catch {
            /* 계측 실패 무시 */
          }
        }
        running.delete(roomId);
        ctrls.delete(roomId);
        cancelling.delete(roomId);
        baseCache.delete(roomId);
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
      if (g) {
        await emit(roomId);
        return { ingest: stats, skipped: g };
      }
      if (settings.autoAnalyze === false) {
        await emit(roomId);
        return { ingest: stats, skipped: "AUTO_OFF" };
      } // 자동 분석 끔 → 저장만, 분석은 메인 버튼 'AI 분석하기'
      const result = await run(roomId);
      return { ingest: stats, ...result };
    }

    // 분석 결과만 삭제(원문 유지), 모든 메시지 "미분석"으로 복귀
    async function resetAnalysis(roomId) {
      if (running.has(roomId)) return false;
      const conv = await loadConv(roomId);
      if (conv)
        conv.messages.forEach((m) => {
          core.setStatus(m, "pending");
          m.failCount = 0;
          delete m.skipReason;
        });
      await store.commit(roomId, { conversation: conv || undefined, analysis: core.emptyAnalysis(roomId) }, area);
      await emit(roomId);
      return true;
    }

    // 분석 중단: 실행 중인 Gemini 요청·429 대기·청크 사이 대기를 모두 취소 (AI 분석에만 적용, 대화 수집과 별개)
    function cancel(roomId) {
      const c = ctrls.get(roomId);
      if (!c || !running.has(roomId) || c.signal.aborted) return false;
      cancelling.add(roomId);
      c.abort();
      emit(roomId);
      return true;
    }
    return {
      gate,
      status,
      ingest,
      run,
      cancel,
      onConversationLoaded,
      resetAnalysis,
      retryFailedMessages,
      isRunning: (id) => running.has(id),
      isCancelling: (id) => cancelling.has(id),
    };
  }

  const api = { createService };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AnalysisService = api;
})(typeof self !== "undefined" ? self : globalThis);
