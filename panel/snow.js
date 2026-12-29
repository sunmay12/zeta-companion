// snow.js — 채팅방 밖 화면 배경: 눈이 내려 쌓임 → 졸라맨이 눈덩이를 굴려 눈사람(최대 3개) / 삽으로 눈을 밀어 화면 밖으로 치움 (반복)
// 순수 canvas, 외부 의존 없음. 엔진(createSnow)은 DOM 무관 → Node 단위 테스트 가능
// 켜짐 조건: 채팅방 밖 + 메인 화면 (setActive는 analysisUi refresh에서 호출)

(function (root) {
  "use strict";

  const CFG = {
    flakes: 42, // 동시에 내리는 눈송이 수
    col: 4, // 쌓인 눈 높이 샘플 간격(px)
    maxH: 20, // 쌓이는 최대 높이
    dep: 11, // 눈송이 1개가 떨어진 자리에 쌓는 양(큰 눈송이는 1.8배)
    appearAt: 2.2, // 평균 높이 ≥ 이 값이면 졸라맨 등장
    smScale: 1.4, // 눈사람만 추가 확대(졸라맨 대비)
    scale: 1.12, // 졸라맨·눈사람 크기
    buildAt: 4.5, // 첫 눈사람: 평균 높이 ≥ 이 값이면 만들기 가능
    rebuildGap: 2.2, // 다음 눈사람: 직전 제작 후 눈이 이만큼 다시 쌓여야 함
    plowMin: 8, // 눈사람을 만든 뒤 '치우기 차례'일 때 이 높이면 삽질
    plowAt: 13, // 평균 높이 ≥ 이 값이면 무조건 삽으로 밀어 치우기
    maxSnowmen: 3, // 동시에 서 있을 수 있는 눈사람 수
    snowmanLife: 90, // 눈사람 유지 시간(초)
    walkSpeed: 34,
    rollSpeed: 24,
    plowSpeed: 30,
    fps: 30,
  };
  const SCARF = "#e5484d",
    PLOW_SCARF = "#4a8fe7",
    FIG = "#ffffff",
    WOOD = "#a9743f";

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);

  function createSnow(W, H, rng) {
    rng = rng || Math.random;
    const rnd = (a, b) => a + (b - a) * rng();
    const n = Math.max(8, Math.ceil(W / CFG.col));
    const h = new Float32Array(n); // 처음엔 0 = 아무것도 안 쌓임
    const ground = H - 1;
    const flakes = [];
    const stats = { snowmen: 0, plows: 0, melts: 0, time: 0 };
    const snowmen = []; // { x, parts:[{r}], age, melt, deco }
    let ball = null; // 굴리거나 밀고 있는 눈덩이 { x, r, cy }
    const pend = []; // 눈송이가 닿은 자리에 푹 쌓이는 중인 눈 { x, left }
    let actor = { x: W + 28, dir: -1, mode: "wait", t: 0, phase: 0, pose: "idle", target: 0, next: null, st: {} };
    let asleep = false; // 사용자가 가만히 있음: 눈 그치고 쌓인 눈·눈사람이 녹음
    let smoothT = 0,
      needPlow = false,
      nextBuildAt = CFG.buildAt,
      builtSincePlow = 0,
      plowAfter = 2 + Math.floor(rng() * 2); // 눈사람 2~3개 만든 뒤엔 삽질 차례
    const colOf = (x) => clamp(Math.floor(x / CFG.col), 0, n - 1);
    const hAt = (x) => {
      const f = clamp(x / CFG.col - 0.5, 0, n - 1),
        i = Math.floor(f),
        j = Math.min(n - 1, i + 1);
      return lerp(h[i], h[j], f - i);
    };
    const avg = () => {
      let s = 0;
      for (let i = 0; i < n; i++) s += h[i];
      return s / n;
    };
    const surfaceY = (x) => ground - hAt(x);
    const sMax = () => Math.max(1, Math.min(CFG.maxSnowmen, Math.floor((W - 40) / 80)));
    const protectedAt = (x) => snowmen.some((s) => Math.abs(x - s.x) < s.parts[0].r + 3); // 눈사람 발밑은 안 깎음

    // 구간의 눈을 keep 비율만 남기고 걷어냄 → 걷어낸 부피(px²) 반환
    function sweep(xc, half, keep) {
      let vol = 0;
      const c0 = colOf(xc - half),
        c1 = colOf(xc + half);
      for (let i = c0; i <= c1; i++) {
        const x = (i + 0.5) * CFG.col;
        if (protectedAt(x)) continue;
        const d = Math.abs(x - xc) / Math.max(1, half);
        if (d > 1) continue;
        const k = lerp(keep, 1, ease(d * d)); // 가장자리는 부드럽게
        const nh = h[i] * k;
        vol += (h[i] - nh) * CFG.col;
        h[i] = nh;
      }
      return vol;
    }
    function addSnow(x, amount) {
      const c = colOf(x),
        w = [0.03, 0.06, 0.1, 0.16, 0.3, 0.16, 0.1, 0.06, 0.03];
      for (let k = -4; k <= 4; k++) {
        const i = clamp(c + k, 0, n - 1);
        h[i] = Math.min(CFG.maxH, h[i] + amount * w[k + 4]);
      }
    }
    function relax() {
      // 봉우리·도랑을 완만하게
      const c = Float32Array.from(h);
      for (let i = 0; i < n; i++) h[i] = c[i] * 0.8 + (c[Math.max(0, i - 1)] + c[Math.min(n - 1, i + 1)]) * 0.1;
    }

    function newFlake(anywhere) {
      const big = rng() < 0.12; // 가끔 크고 흐릿한 눈송이
      return {
        off: false,
        x: rnd(0, W),
        y: anywhere ? rnd(-10, H) : rnd(-20, -2),
        r: big ? rnd(3, 4.6) : rnd(0.8, 2.1),
        big,
        vy: big ? rnd(30, 46) : rnd(20, 50),
        ph: rnd(0, 6.28),
        sw: rnd(6, 16),
      };
    }
    for (let i = 0; i < CFG.flakes; i++) flakes.push(newFlake(true));

    // ----- 행동 선택 -----
    function startWalk(x, next, free) {
      actor.mode = "walk";
      actor.target = free ? x : clamp(x, 14, W - 14);
      actor.next = next;
      actor.dir = actor.target >= actor.x ? 1 : -1;
    }
    function leave() {
      startWalk(actor.x < W / 2 ? -28 : W + 28, "away", true);
    } // 화면 밖으로 나감
    function findSpot() {
      // 화면 어디든 랜덤, 다른 눈사람과 겹치지 않고 굴릴 길이 있는 자리
      const full = clamp(W * 0.28, 46, 100);
      for (let k = 0; k < 24; k++) {
        const sx = rnd(30, W - 30);
        for (const dir of rng() < 0.5 ? [1, -1] : [-1, 1]) {
          const avail = dir > 0 ? sx - 12 : W - 12 - sx,
            dist = Math.min(full, avail);
          if (dist < 38) continue;
          const from = sx - dir * dist,
            xa = Math.min(from, sx) - 14,
            xb = Math.max(from, sx) + 14;
          if (snowmen.some((s) => s.x > xa - 34 && s.x < xb + 34)) continue;
          return { sx, dir, dist };
        }
      }
      return null;
    }
    function goPlow() {
      const edge = rng() < 0.5 ? -28 : W + 28; // 화면 밖에서 들어와 건너가며 밀어냄
      startWalk(edge, "plow", true);
    }
    function task() {
      // 삽질·눈사람 할 일이 있으면 시작하고 true
      const a = avg(),
        live = snowmen.filter((s) => s.melt < 1).length;
      if (a >= CFG.plowAt || (needPlow && a >= CFG.plowMin)) {
        goPlow();
        return true;
      }
      if (!needPlow && live < sMax() && a >= nextBuildAt) {
        const spot = findSpot();
        if (spot) {
          beginSnowman(spot);
          return true;
        }
      }
      return false;
    }
    function decide() {
      if (!task()) leave();
    } // 할 일 없으면 바로 화면 밖으로
    function enter() {
      // 화면 밖에서 할 일이 생겼을 때만 등장
      const x0 = actor.x;
      actor.x = rng() < 0.5 ? -28 : W + 28;
      if (!task()) actor.x = x0;
    }
    function beginSnowman(spot) {
      actor.st = { sx: spot.sx, dir: spot.dir, dist: spot.dist };
      startWalk(spot.sx - spot.dir * spot.dist, "roll1");
    }
    function startRoll(which) {
      const s = actor.st,
        dist = which === 1 ? s.dist : s.dist * 0.7;
      actor.mode = "roll";
      actor.dir = s.dir;
      actor.stage = which;
      const end = which === 1 ? s.sx : s.touchX; // 머리 눈덩이는 몸통에 닿는 자리까지 굴림
      s.roll = {
        from: end - s.dir * dist,
        dist,
        p: 0,
        r0: 2.5,
        r1: which === 1 ? 10.5 * CFG.scale * CFG.smScale : 7 * CFG.scale * CFG.smScale,
      };
      ball = { x: s.roll.from + s.dir * 8, r: 2.5, cy: null };
      actor.x = ball.x - s.dir * (ball.r + 10);
    }

    // ----- 갱신 -----
    function update(dt) {
      dt = Math.min(dt, 0.1);
      stats.time += dt;
      for (const f of flakes) {
        if (f.off) continue;
        f.ph += dt * 1.6;
        f.y += f.vy * dt;
        f.x += Math.sin(f.ph) * f.sw * dt;
        if (f.x < -4) f.x += W + 8;
        else if (f.x > W + 4) f.x -= W + 8;
        if (f.y >= surfaceY(f.x) - 0.5) {
          if (asleep) {
            f.off = true;
            continue;
          }
          pend.push({ x: f.x, left: CFG.dep * (f.big ? 1.8 : 0.6 + f.r * 0.4) });
          Object.assign(f, newFlake(false));
        } // 닿은 자리에 쌓임
      }
      if (asleep) {
        // 눈이 그치고 바닥의 눈이 녹아 사라짐
        pend.length = 0;
        for (let i = 0; i < n; i++) h[i] = Math.max(0, h[i] - (h[i] * 0.45 + 0.12) * dt);
      }
      for (let k = pend.length - 1; k >= 0; k--) {
        // 닿은 자리에 0.35초 동안 푹 쌓임
        const q = pend[k],
          d = Math.min(q.left, q.left * (dt / 0.35) + 1e-3);
        addSnow(q.x, d);
        q.left -= d;
        if (q.left <= 0.01) pend.splice(k, 1);
      }
      smoothT += dt;
      if (smoothT > 0.6) {
        smoothT = 0;
        relax();
      }
      // 눈사람 수명 → 녹으며 눈으로 돌아감 / 꾸밈 진행
      for (let k = snowmen.length - 1; k >= 0; k--) {
        const sm = snowmen[k];
        if (sm.deco >= 0) sm.deco += dt;
        if (asleep) sm.melt += dt / 6;
        else if (sm.done) {
          sm.age += dt;
          if (sm.age > CFG.snowmanLife) sm.melt += dt / 4;
        }
        if (!asleep && sm.melt > 0 && sm.melt < 1) addSnow(sm.x, 0.6 * dt * 4);
        if (sm.melt >= 1) {
          snowmen.splice(k, 1);
          stats.melts++;
        }
      }
      actorUpdate(dt);
    }

    function actorUpdate(dt) {
      const A = actor;
      A.phase += dt * 9;
      if (A.mode === "wait") {
        // 눈이 어느 정도 쌓일 때까지 화면 밖에서 대기
        A.pose = "idle";
        if (!asleep && avg() >= CFG.appearAt) enter();
      } else if (A.mode === "idle") {
        A.pose = "idle";
        A.t -= dt;
        if (A.t <= 0) decide();
      } else if (A.mode === "walk") {
        A.pose = "walk";
        const step = CFG.walkSpeed * dt,
          d = A.target - A.x;
        if (Math.abs(d) <= step) {
          A.x = A.target;
          const nx = A.next;
          A.next = null;
          if (nx === "roll1") startRoll(1);
          else if (nx === "roll2") startRoll(2);
          else if (nx === "sleep") {
            A.mode = "wait";
          } else if (nx === "away") {
            A.mode = "away";
            A.t = rnd(0.5, 1.5);
          } else if (nx === "plow") {
            A.mode = "plow";
            A.dir = A.x < W / 2 ? 1 : -1;
            A.st = { vol: 0 };
            stats.plows++;
            needPlow = false;
            builtSincePlow = 0;
            plowAfter = 2 + Math.floor(rng() * 2);
            nextBuildAt = CFG.buildAt;
          } else decide(); // 멈추지 않고 바로 다음 행동
        } else A.x += Math.sign(d) * step;
      } else if (A.mode === "roll") {
        A.pose = "push";
        const s = A.st,
          r = s.roll;
        r.p = Math.min(1, r.p + (CFG.rollSpeed * dt) / r.dist);
        ball.x = r.from + s.dir * (8 + (r.dist - 8) * r.p);
        ball.r = lerp(r.r0, r.r1, ease(r.p));
        sweep(ball.x, ball.r + 2, 0.55 ** (dt * 30)); // 굴러간 자리의 눈이 그대로 지워짐
        A.x = ball.x - s.dir * (ball.r + 10);
        if (r.p >= 1) {
          if (A.stage === 1) {
            // 아래 눈덩이 자리 확정
            const sm = { x: s.sx, parts: [{ r: ball.r }], age: 0, melt: 0, deco: -1, done: false };
            snowmen.push(sm);
            s.sm = sm;
            const r1 = ball.r,
              r2 = 7 * CFG.scale * CFG.smScale,
              R = r1 + r2,
              beta = Math.asin((r1 - r2) / R);
            Object.assign(s, { r1, r2, R, beta, touchX: s.sx - s.dir * R * Math.cos(beta) });
            ball = null;
            startWalk(s.touchX - s.dir * s.dist * 0.7 - s.dir * 3, "roll2");
          } else {
            A.mode = "lift";
            s.lift = 0;
            A.dir = s.dir;
          } // 머리가 몸통에 닿음 → 몸통 위로 굴려 올림
        }
      } else if (A.mode === "lift") {
        A.pose = "lift";
        const S = A.st;
        S.lift = Math.min(1, S.lift + dt / 1.8);
        const e = ease(S.lift),
          th = lerp(-S.beta, Math.PI / 2, e),
          Rt = lerp(S.R, S.r1 + 0.6 * S.r2, e);
        const cy1 = surfaceY(S.sx) - S.r1 + 1;
        ball.x = S.sx - S.dir * Rt * Math.cos(th);
        ball.cy = cy1 - Rt * Math.sin(th);
        ball.r = S.r2;
        if (S.lift >= 1) {
          S.sm.parts.push({ r: S.r2 });
          S.sm.deco = 0;
          ball = null;
          A.mode = "deco";
          A.t = 3.6;
          A.dir = S.sx >= A.x ? 1 : -1;
        }
      } else if (A.mode === "deco") {
        // 눈 → 코 → 팔 → 단추 순서로 생김 (그동안 지켜봄)
        A.pose = "idle";
        A.t -= dt;
        if (A.t <= 0) {
          A.mode = "wave";
          A.t = 2.2;
        }
      } else if (A.mode === "wave") {
        A.pose = "wave";
        A.t -= dt;
        if (A.t <= 0) {
          if (A.st.sm) {
            A.st.sm.done = true;
            A.st.sm.age = 0;
            stats.snowmen++;
            builtSincePlow++;
            nextBuildAt = avg() + CFG.rebuildGap;
            if (builtSincePlow >= plowAfter) needPlow = true;
          }
          A.st = {};
          A.mode = "idle";
          A.t = rnd(0.2, 0.5);
        }
      } else if (A.mode === "plow") {
        // 삽을 앞에 들고 걸으며 눈을 굴려 화면 밖으로 밀어냄
        A.pose = "plow";
        const S = A.st,
          d = A.dir;
        A.x += d * CFG.plowSpeed * dt;
        const px = A.x + d * 17;
        if (!ball) ball = { x: px + d * 3, r: 2.5, cy: null };
        ball.r = clamp(Math.sqrt(S.vol / 3.14 + 6), 2.5, 12.5);
        ball.x = px + d * (ball.r + 1);
        S.vol += sweep(ball.x, ball.r * 0.9 + 3, 0.5 ** (dt * 30)); // 눈덩이가 지나가며 눈을 모아 커짐
        if (ball.x < -ball.r - 4 || ball.x > W + ball.r + 4) ball = null; // 화면 밖으로 사라짐
        if ((d > 0 && A.x > W + 32) || (d < 0 && A.x < -32)) {
          ball = null;
          A.mode = "away";
          A.t = rnd(1.5, 3.5);
          A.st = {};
        }
      } else if (A.mode === "away") {
        // 화면 밖에서 잠시 쉬었다가 다시 들어옴
        A.pose = "idle";
        A.t -= dt;
        if (asleep) A.mode = "wait";
        else if (A.t <= 0) enter(); // 할 일이 생기면 등장
      }
    }

    // ----- 그리기 -----
    function draw(ctx) {
      ctx.clearRect(0, 0, W, H);
      // 쌓인 눈: 완만한 언덕 + 위쪽 밝고 아래쪽 푸르스름한 그라데이션
      const g = ctx.createLinearGradient(0, H - CFG.maxH - 4, 0, H);
      g.addColorStop(0, "#f3f6fb");
      g.addColorStop(1, "#c9d2e2");
      ctx.beginPath();
      ctx.moveTo(0, H);
      ctx.lineTo(0, ground - h[0]);
      for (let i = 0; i < n - 1; i++) {
        const x0 = (i + 0.5) * CFG.col,
          x1 = (i + 1.5) * CFG.col;
        ctx.quadraticCurveTo(x0, ground - h[i], (x0 + x1) / 2, ground - (h[i] + h[i + 1]) / 2);
      }
      ctx.lineTo(W, ground - h[n - 1]);
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      for (const sm of snowmen) drawSnowman(ctx, sm);
      if (ball) {
        ctx.beginPath();
        ctx.arc(ball.x, ball.cy != null ? ball.cy : surfaceY(ball.x) - ball.r + 1, ball.r, 0, 6.2832);
        ctx.fillStyle = "#f7f9ff";
        ctx.fill();
      }
      if (actor.x > -20 && actor.x < W + 20) drawActor(ctx);
      for (const f of flakes) {
        if (f.off) continue; // 작은 것은 또렷, 큰 것은 은은하게 번짐
        if (f.big) {
          const rg = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 1.6);
          rg.addColorStop(0, "rgba(255,255,255,0.55)");
          rg.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r * 1.6, 0, 6.2832);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(255,255,255,0.78)";
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, 6.2832);
          ctx.fill();
        }
      }
    }
    function drawSnowman(ctx, sm) {
      // 몸통 + 머리, 꾸밈은 머리 완성 후 눈 → 코 → 팔 → 단추 순서로 생김
      const sc = 1 - ease(Math.min(1, sm.melt));
      if (sc <= 0.01) return;
      const gy = surfaceY(sm.x),
        r1 = sm.parts[0].r * sc,
        cy1 = gy - r1 + 1;
      const al = (th) => (sm.deco < 0 ? 0 : clamp((sm.deco - th) / 0.35, 0, 1));
      const hd = sm.parts[1],
        r2 = hd ? hd.r * sc : 0,
        cy2 = cy1 - (r1 + 0.6 * r2);
      const aA = al(1.7);
      if (aA > 0) {
        ctx.strokeStyle = WOOD;
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.globalAlpha = aA * sc;
        for (const sgn of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(sm.x + sgn * r1 * 0.8, cy1 - r1 * 0.25);
          ctx.lineTo(sm.x + sgn * (r1 + 9 * aA), cy1 - r1 * 0.25 - 6 * aA);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = "#fbfcff";
      ctx.beginPath();
      ctx.arc(sm.x, cy1, r1, 0, 6.2832);
      ctx.fill();
      if (hd) {
        ctx.beginPath();
        ctx.arc(sm.x, cy2, r2, 0, 6.2832);
        ctx.fill();
      }
      if (!hd) return;
      const aE = al(0.2),
        aN = al(1.0);
      if (aE > 0) {
        ctx.fillStyle = "#2a2a30";
        ctx.globalAlpha = aE;
        for (const sgn of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(sm.x + sgn * r2 * 0.36, cy2 - r2 * 0.22, Math.max(0.5, r2 * 0.11) * aE, 0, 6.2832);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      if (aN > 0) {
        ctx.fillStyle = "#f08a24";
        ctx.globalAlpha = aN;
        ctx.beginPath();
        ctx.moveTo(sm.x - 1, cy2 + r2 * 0.02);
        ctx.lineTo(sm.x - 1 + r2 * 1.25 * aN, cy2 + r2 * 0.14);
        ctx.lineTo(sm.x - 1, cy2 + r2 * 0.3);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      [
        [2.4, -0.18],
        [2.9, 0.28],
      ].forEach(([th, k]) => {
        // 단추: 위에서 아래로
        const a = al(th);
        if (a <= 0) return;
        ctx.fillStyle = "#2a2a30";
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(sm.x, cy1 + r1 * k, Math.max(0.6, r1 * 0.09) * a, 0, 6.2832);
        ctx.fill();
        ctx.globalAlpha = 1;
      });
    }
    function drawActor(ctx) {
      // 졸라맨: 흰색 둥근 머리 + 굵은 선 + 목도리(평소 빨강, 눈 밀 때 파랑)
      const A = actor,
        d = A.dir,
        fy = surfaceY(A.x),
        x = A.x;
      ctx.save();
      ctx.translate(x, fy);
      ctx.scale(CFG.scale, CFG.scale);
      ctx.translate(-x, -fy); // 발 기준 확대
      const legLen = 11.5,
        hipY = fy - legLen + 1,
        shY = hipY - 10,
        headY = shY - 5.8;
      const lean = A.pose === "push" ? 3.5 : A.pose === "plow" ? 3 : 0;
      const shX = x + d * lean;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = FIG;
      ctx.fillStyle = FIG;
      ctx.lineWidth = 2.5;
      const line = (x1, y1, x2, y2) => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };
      const swing = A.pose === "walk" ? 0.6 : A.pose === "push" || A.pose === "plow" ? 0.3 : 0.08;
      const sa = Math.sin(A.phase) * swing;
      line(x, hipY, x + d * Math.sin(0.1 + sa) * legLen, hipY + Math.cos(sa) * legLen);
      line(x, hipY, x + d * Math.sin(-0.1 - sa) * legLen, hipY + Math.cos(sa) * legLen);
      line(x, hipY, shX, shY);
      ctx.beginPath();
      ctx.arc(shX, headY, 4.6, 0, 6.2832);
      ctx.fill();
      const arm = (ang, len) => line(shX, shY + 1, shX + d * Math.sin(ang) * len, shY + 1 + Math.cos(ang) * len);
      if (A.pose === "walk") {
        arm(Math.sin(A.phase + 3.14) * 0.6, 9.5);
        arm(Math.sin(A.phase) * 0.6, 9.5);
      } else if (A.pose === "idle") {
        arm(0.22, 9.5);
        arm(-0.18, 9.5);
      } else if (A.pose === "push") {
        arm(1.35, 10);
        arm(1.5, 10);
      } else if (A.pose === "lift") {
        arm(2.35, 10);
        arm(2.1, 10);
      } else if (A.pose === "wave") {
        arm(0.22, 9.5);
        arm(2.6 + Math.sin(A.t * 9) * 0.45, 9.5);
      } else if (A.pose === "plow") {
        // 삽을 앞으로 낮게 들고 밂
        const px = shX + d * 7,
          py = shY + 8,
          tx = x + d * 15,
          ty = surfaceY(x + d * 15) - 1.5;
        line(shX, shY + 1, px, py);
        ctx.strokeStyle = WOOD;
        ctx.lineWidth = 1.4;
        line(px - d * 3, py - 1.5, tx, ty);
        ctx.lineWidth = 4;
        line(tx, ty, tx + d * 1.5, ty - 4);
        ctx.strokeStyle = FIG;
        ctx.lineWidth = 2.5;
      }
      ctx.strokeStyle = A.pose === "plow" ? PLOW_SCARF : SCARF;
      ctx.lineWidth = 2.4;
      line(shX - 3.4, shY - 0.6, shX + 3.4, shY - 0.6);
      ctx.lineWidth = 2;
      const t = stats.time * 6;
      ctx.beginPath();
      ctx.moveTo(shX - d * 2.5, shY);
      ctx.quadraticCurveTo(shX - d * 7, shY + 1 + Math.sin(t) * 1.4, shX - d * 10.5, shY + 3 + Math.sin(t + 1) * 2);
      ctx.stroke();
      ctx.restore();
    }

    return {
      update,
      draw,
      W,
      H,
      state: () => ({
        avg: avg(),
        max: Math.max(...h),
        mode: actor.mode,
        snowmen: snowmen.filter((s) => s.melt < 1).length,
        sx: snowmen.map((s) => s.x),
        stats: { ...stats },
        asleep,
        flakesOn: flakes.filter((f) => !f.off).length,
        ax: actor.x,
        ball: ball ? { x: ball.x, r: ball.r } : null,
      }),
      setIdle(on) {
        if (on === asleep) return;
        asleep = on;
        if (on) {
          ball = null;
          pend.length = 0;
          actor.st = {};
          actor.next = null;
          if (actor.x > -20 && actor.x < W + 20 && actor.mode !== "wait")
            startWalk(actor.x < W / 2 ? -28 : W + 28, "sleep", true);
          else actor.mode = "wait";
        } else
          for (const f of flakes)
            if (f.off) {
              Object.assign(f, newFlake(false));
              f.y = rnd(-H * 0.8, 0);
            } // 눈이 다시 내림
      },
      settled: () =>
        asleep &&
        actor.mode === "wait" &&
        snowmen.length === 0 &&
        h.every((v) => v < 0.02) &&
        flakes.every((f) => f.off),
      _seed: (v) => {
        for (let i = 0; i < n; i++) h[i] = v;
      },
      _h: () => Array.from(h),
      _hAt: hAt,
    };
  }

  // ---------- 브라우저 연결 (캔버스·활성 제어) ----------
  function mount(doc, win) {
    const cv = doc.getElementById("snow-canvas");
    if (!cv) return null;
    const ctx = cv.getContext("2d");
    const reduce = !!(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
    let idleNow = false,
      eng = null,
      active = false,
      raf = 0,
      last = 0,
      acc = 0,
      w = 0,
      hgt = 0,
      dpr = 1;
    const settings = () => doc.getElementById("settings-view");
    const visible = () => active && !doc.hidden && !(settings() && !settings().hidden);

    function size() {
      const W = Math.max(200, Math.round(win.innerWidth)),
        H = Math.max(200, Math.round(win.innerHeight));
      if (eng && W === w && H === hgt) return;
      w = W;
      hgt = H;
      dpr = Math.min(2, win.devicePixelRatio || 1);
      cv.width = W * dpr;
      cv.height = H * dpr;
      cv.style.width = W + "px";
      cv.style.height = H + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      eng = createSnow(W, H);
      eng.setIdle(idleNow);
      if (reduce) {
        eng._seed(5);
        eng.update(0.01);
        eng.draw(ctx);
      } // 움직임 줄이기: 정지 화면 1장
    }
    function frame(ts) {
      raf = 0;
      if (!visible()) return;
      const dt = last ? (ts - last) / 1000 : 0;
      last = ts;
      acc += dt;
      if (acc >= 1 / CFG.fps) {
        eng.update(acc);
        eng.draw(ctx);
        acc = 0;
        if (eng.settled()) {
          raf = 0;
          return;
        }
      } // 다 녹으면 그리기 중단
      raf = win.requestAnimationFrame(frame);
    }
    function sync() {
      const on = visible();
      cv.hidden = !(active && !(settings() && !settings().hidden));
      if (on && !reduce) {
        if (!raf) {
          last = 0;
          raf = win.requestAnimationFrame(frame);
        }
      } else if (raf) {
        win.cancelAnimationFrame(raf);
        raf = 0;
      }
    }
    function setIdle(on) {
      idleNow = !!on;
      if (eng) eng.setIdle(idleNow);
      sync();
    }
    // 5분간 입력이 없으면(운영체제 전체 기준, chrome.idle) 눈이 그치고 녹음. chrome.idle이 없으면 패널 안 입력으로 대체
    const IDLE_SEC = 300;
    try {
      const ci = win.chrome && win.chrome.idle;
      if (ci) {
        ci.setDetectionInterval(IDLE_SEC);
        ci.queryState(IDLE_SEC, (st) => setIdle(st !== "active"));
        ci.onStateChanged.addListener((st) => setIdle(st !== "active"));
      } else {
        let tm = 0;
        const bump = () => {
          if (idleNow) setIdle(false);
          win.clearTimeout(tm);
          tm = win.setTimeout(() => setIdle(true), IDLE_SEC * 1000);
        };
        for (const ev of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"])
          doc.addEventListener(ev, bump, { passive: true });
        bump();
      }
    } catch (_) {
      /* 감지 실패 시 계속 내림 */
    }
    size();
    win.addEventListener("resize", () => {
      size();
      sync();
    });
    doc.addEventListener("visibilitychange", sync);
    const sv = settings();
    if (sv && win.MutationObserver)
      new win.MutationObserver(sync).observe(sv, { attributes: true, attributeFilter: ["hidden"] });
    cv.hidden = true;
    return {
      _setIdle: setIdle,
      setActive(on) {
        active = !!on;
        if (reduce && active && eng) eng.draw(ctx);
        sync();
      },
    };
  }

  const api = { createSnow, CFG, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.document) {
    const m = mount(root.document, root);
    root.ZetaSnow = {
      setActive: (on) => m && m.setActive(on),
      _create: createSnow,
      _setIdle: (on) => m && m._setIdle(on),
    };
  }
})(typeof window !== "undefined" ? window : null);
