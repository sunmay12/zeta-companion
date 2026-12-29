// contentJob.js — 수집 작업 관리: 재주입에도 유지되는 job, 체크포인트 저장, 방 이동·비활성 탭 감시, 일시정지/재개
// 스크롤·DOM 수집(runCollect)은 content.js 그대로. 여기선 시작/상태/취소/일시정지와 저장만 담당
// job은 ZetaContent.collectJob(전역 네임스페이스)에 둠 → 스크립트 재주입돼도 같은 job 조회 가능 (클로저 변수 X)

(() => {
  "use strict";

  const Z = (globalThis.ZetaContent = globalThis.ZetaContent || {});
  const { fail } = Z;

  const TICK_MS = 1000; // 감시 주기
  const SAVE_EVERY_MS = 2000; // 체크포인트 최소 간격
  const HB_MS = 3000; // 상태만 갱신(하트비트)
  const HIDDEN_STALL_MS = 25000; // 숨김 탭 + 이 시간 진전 없음 → TAB_HIDDEN 일시정지

  const store = () => globalThis.ZetaCollectStore;
  const roomFromLocation = () => store()?.roomIdFromUrl(location.href) || null;
  const isTop = () => {
    try {
      return window.top === window;
    } catch {
      return false;
    }
  };

  const HIDDEN_SUSPECT = ["START_MARKER_NOT_FOUND", "TOP_NOT_REACHED", "SCROLL_NOT_MOVING", "TIME_LIMIT", "STEP_LIMIT"]; // 숨김 탭에서 흔히 나는 종료 사유

  const isRunning = (j) => !!j && j.state === "running";

  // ---------- 상태 ----------
  function status() {
    const j = Z.collectJob;
    if (!j) return fail("NO_JOB", "진행 중인 수집이 없어요.");
    return {
      ok: true,
      jobId: j.id,
      roomId: j.roomId,
      state: j.state,
      progress: j.progress,
      error: j.error,
      pauseReason: j.pauseReason || null,
      diag: j.diag || null,
      attempt: j.attempt || 1,
      result: isRunning(j) ? null : j.result,
    };
  }

  function cancel() {
    const j = Z.collectJob;
    if (isRunning(j)) {
      j.userCancel = true;
      j.cancel = true;
    }
    return { ok: true };
  }

  // 일시정지: 그때까지 모은 메시지를 복사해 고정(이후 다른 방 DOM이 들어와도 섞이지 않게) → runCollect는 기존 취소 경로로 정리
  function pause({ reason = "PAUSED", roomId = null } = {}) {
    const j = Z.collectJob;
    if (!isRunning(j)) return { ok: true, paused: false };
    if (roomId && j.roomId && roomId !== j.roomId) return { ok: true, paused: false }; // 다른 방 작업엔 무관
    if (!j.pauseReason) {
      j.pauseReason = reason;
      j.frozen = j.acc ? j.acc.slice() : [];
      j.cancel = true;
    }
    return { ok: true, paused: true };
  }

  // ---------- 시작 ----------
  async function start(opts, runCollect) {
    const cur = Z.collectJob;
    if (isRunning(cur)) {
      // 이미 진행 중: 새로 시작하지 않고 기존 작업 상태 반환
      return {
        ok: true,
        jobId: cur.id,
        reused: true,
        roomId: cur.roomId,
        sameRoom: !opts.roomId || !cur.roomId || opts.roomId === cur.roomId,
        progress: cur.progress,
      };
    }
    const {
      maxSteps = 600,
      timeLimitMs,
      roomId = null,
      tabId = null,
      frameId = null,
      resume = false,
      jobId = null,
      anchors = null,
      noCheckpoint = false,
      roomTitle = "",
    } = opts;
    const job = {
      id: jobId || `${Date.now()}`,
      roomId,
      tabId,
      frameId,
      state: "running",
      cancel: false,
      attempt: 1,
      progress: { loaded: 0, steps: 0, atTop: false, phase: "bottom" },
      result: null,
      error: null,
      maxSteps,
      timeLimitMs,
      seed: null,
      anchors: Array.isArray(anchors) && anchors.length ? anchors : null,
      acc: null,
      frozen: null,
      pauseReason: null,
      userCancel: false,
      diag: { visibility: document.visibilityState, hiddenMs: 0, stepMs: null, stallMs: 0, stalledHidden: false },
    };
    Z.collectJob = job; // 먼저 등록 (동시 시작 요청 차단)

    let writer = null;
    const S = store();
    if (roomId && S && !noCheckpoint && globalThis.chrome?.storage?.local) {
      // 따라잡기 수집은 기존 체크포인트를 덮어쓰지 않으려 체크포인트 없이 실행
      try {
        let seeded = null;
        if (resume) {
          const saved = await S.load(roomId);
          if (saved && saved.meta.state !== "complete" && saved.messages.length) {
            job.seed = saved.messages;
            job.id = saved.meta.jobId || job.id;
            job.attempt = (saved.meta.attempt || 1) + 1;
            seeded = { ids: saved.ids, nChunks: saved.nChunks };
          }
        }
        writer = S.createWriter(
          roomId,
          {
            jobId: job.id,
            roomId,
            roomTitle: String(roomTitle || "").slice(0, 80),
            tabId,
            frameId,
            startedAt: Date.now(),
            attempt: job.attempt,
          },
          undefined,
          seeded
        );
        await writer.flush(job.seed || [], { state: "running", reason: null, phase: "bottom" }, true);
      } catch (err) {
        console.debug("[Zeta Companion] 체크포인트 준비 실패:", err?.message);
        writer = null;
      }
    }
    job.writer = writer;
    monitor(job);
    runCollect(job)
      .catch((err) => {
        job.state = "error";
        job.error = { code: "COLLECT_FAILED", message: err?.message || "알 수 없는 오류" };
      })
      .then(() => finalize(job));
    return {
      ok: true,
      jobId: job.id,
      roomId,
      resumed: !!job.seed,
      seeded: job.seed ? job.seed.length : 0,
      attempt: job.attempt,
    };
  }

  // ---------- 감시 (진행·숨김 탭·방 이동) + 체크포인트 ----------
  function monitor(job) {
    let lastSig = "",
      lastProgressAt = Date.now(),
      lastStepAt = Date.now(),
      lastSave = 0,
      lastHb = 0,
      lastTick = Date.now(),
      lastSteps = 0;
    const stepTimes = [];
    job.timer = setInterval(() => {
      const now = Date.now(),
        dt = now - lastTick;
      lastTick = now;
      const d = job.diag,
        p = job.progress;
      d.visibility = document.visibilityState;
      if (d.visibility === "hidden") {
        d.hiddenMs += dt;
        job.lastHiddenAt = now;
      }
      const sig = `${p.loaded}:${p.phase}:${p.verified ?? ""}:${p.verifySteps ?? ""}`; // 단계 수가 아닌 실제 진전(메시지 수·검증 수)으로 정체 판단
      if (sig !== lastSig) {
        lastSig = sig;
        lastProgressAt = now;
      }
      if (p.steps > lastSteps) {
        stepTimes.push((now - lastStepAt) / (p.steps - lastSteps));
        if (stepTimes.length > 20) stepTimes.shift();
        lastSteps = p.steps;
        lastStepAt = now;
      }
      d.stepMs = stepTimes.length ? Math.round(stepTimes.reduce((a, b) => a + b, 0) / stepTimes.length) : null;
      d.stallMs = now - lastProgressAt;
      if (!isRunning(job) || job.cancel) return;

      // 방 이동 (최상위 프레임만 주소로 확인, iframe은 서비스 워커가 보내는 pause로 처리)
      if (isTop() && job.roomId) {
        const cur = roomFromLocation();
        if (cur && cur !== job.roomId) {
          pause({ reason: "ROOM_CHANGED" });
          return;
        }
      }
      // 숨김 탭에서 진전 없음 → 지연 원인 기록 + 일시정지 (보이면 체크포인트에서 이어서)
      if (d.visibility === "hidden" && d.stallMs > HIDDEN_STALL_MS) {
        d.stalledHidden = true;
        pause({ reason: "TAB_HIDDEN" });
        return;
      }

      // 체크포인트: 새 메시지 있으면 SAVE_EVERY_MS마다, 아니면 하트비트
      if (job.writer && job.acc) {
        if (now - lastSave >= SAVE_EVERY_MS) {
          lastSave = now;
          lastHb = now;
          job.writer.flush(job.acc, ckpt(job, "running")).catch(() => {});
        } else if (now - lastHb >= HB_MS) {
          lastHb = now;
          job.writer.flush(job.acc, { ...ckpt(job, "running"), hb: Math.floor(now / HB_MS) }).catch(() => {});
        }
      }
    }, TICK_MS);
  }

  const ckpt = (job, state, extra = {}) => ({
    state,
    reason: null,
    phase: job.progress.phase,
    loaded: job.progress.loaded,
    steps: job.progress.steps,
    atTop: !!job.progress.atTop,
    seeded: job.seed ? job.seed.length : 0,
    diag: { ...job.diag },
    ...extra,
  });

  // ---------- 종료 처리 ----------
  async function finalize(job) {
    clearInterval(job.timer);
    const w = job.writer;
    // 숨김 탭에서 과거 로딩이 안 일어나 끝까지 못 간 경우(맨 위인데 시작 표식 없음 등) → 실패가 아니라 TAB_HIDDEN 일시정지로 분류 (보이면 이어서)
    const fc0 = job.result?.meta?.fullCollect;
    if (
      !job.pauseReason &&
      fc0 &&
      !fc0.complete &&
      !job.userCancel &&
      HIDDEN_SUSPECT.includes(fc0.reason) &&
      Date.now() - (job.lastHiddenAt || 0) < 10000
    ) {
      job.pauseReason = "TAB_HIDDEN";
      job.diag.stalledHidden = true;
      job.frozen = (job.result.messages || job.acc || []).slice();
    }
    try {
      if (job.pauseReason) {
        if (job.result?.meta?.fullCollect)
          Object.assign(job.result.meta.fullCollect, { complete: false, reason: job.pauseReason, paused: true });
        if (w) await w.flush(job.frozen || [], ckpt(job, "paused", { reason: job.pauseReason }), true);
      } else if (job.error) {
        if (w) await w.flush(job.acc || [], ckpt(job, "failed", { reason: job.error.code }), true);
      } else if (job.result) {
        const fc = job.result.meta?.fullCollect;
        if (fc?.complete && !job.cancel) {
          // 검증 통과: 번호순 확정 메시지로 통째 교체. 패널이 읽어 zc:conv로 반영
          if (w && job.roomId)
            await store().replaceAll(
              job.roomId,
              job.result.messages,
              {
                jobId: job.id,
                roomId: job.roomId,
                tabId: job.tabId,
                frameId: job.frameId,
                startedAt: Date.now(),
                attempt: job.attempt,
              },
              ckpt(job, "complete", { complete: true, fullCollect: fc, contentMeta: job.result.meta })
            );
        } else if (w) {
          const st = job.userCancel ? "cancelled" : "failed";
          await w.flush(
            job.result.messages || job.acc || [],
            ckpt(job, st, { reason: fc?.reason || null, detail: fc?.detail || null }),
            true
          );
        }
      }
    } catch (err) {
      console.debug("[Zeta Companion] 체크포인트 저장 실패:", err?.message);
    }
    if (job.pauseReason === "TAB_HIDDEN") waitVisible(job);
  }

  // TAB_HIDDEN으로 멈췄으면 탭이 다시 보일 때 체크포인트에서 자동 재개
  function waitVisible(job) {
    const go = async () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", go);
      const S = store();
      const meta = job.roomId && S ? await S.loadMeta(job.roomId).catch(() => null) : null;
      if (!meta || meta.state !== "paused" || meta.reason !== "TAB_HIDDEN") return; // 그사이 방 이동 등으로 바뀜 → 자동 재개 안 함
      if (isTop() && roomFromLocation() && roomFromLocation() !== job.roomId) return;
      if (isRunning(Z.collectJob)) return;
      Z.JobKit.start(
        {
          roomId: job.roomId,
          tabId: job.tabId,
          frameId: job.frameId,
          maxSteps: job.maxSteps,
          timeLimitMs: job.timeLimitMs,
          resume: true,
        },
        Z.runCollect
      );
    };
    document.addEventListener("visibilitychange", go);
    go();
  }

  Z.JobKit = { start, status, cancel, pause };
})();
