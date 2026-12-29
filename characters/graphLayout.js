// graphLayout.js — 인물 관계도 배치 계산 전용 순수 로직 (DOM 무관 → Node 테스트 가능)
// 입력 nodes(id,label)·edges(from,to,label,tone) → 출력 노드 위치·반지름, 선 경로, 라벨 상자·줄바꿈
// opts.mode: (없음)=기존 힘 기반 / "all"=전체 관계도(힘 기반 + 교차 줄이기)
// 렌더(SVG)는 sidepanel.js renderRelations(). 원칙: 글자·내용 안 자름(라벨 줄바꿈·노드 확대) / 힘 기반 배치 / 겹치면 간격 넓혀 재배치, 남는 겹침은 overlaps

(function (root) {
  "use strict";

  const NODE_FONT = 12,
    LABEL_FONT = 11;
  const NODE_LH = 14,
    LABEL_LH = 14;
  const LABEL_PAD_X = 7,
    LABEL_PAD_Y = 4,
    LABEL_MAX_W = 104;
  const NODE_GAP = 26; // 노드 원 사이 최소 여백
  const MARGIN = 14; // 그림 바깥 여백
  const R_MIN = 30;

  // 글자 폭 추정 (브라우저: canvas 측정값을 measure 로 주입)
  function estimateWidth(text, size, bold) {
    let w = 0;
    for (const ch of String(text)) {
      const c = ch.codePointAt(0);
      w += c >= 0x1100 ? size : /[A-Z0-9]/.test(ch) ? size * 0.64 : /\s/.test(ch) ? size * 0.3 : size * 0.56;
    }
    return w * (bold ? 1.05 : 1);
  }

  // 공백 단위 줄바꿈, 긴 단어는 글자 단위 분할 (내용 안 자름)
  function wrapText(text, maxW, measure, size, bold) {
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = "";
    const fits = (s) => measure(s, size, bold) <= maxW;
    for (const word of words) {
      const trial = cur ? `${cur} ${word}` : word;
      if (fits(trial)) {
        cur = trial;
        continue;
      }
      if (cur) {
        lines.push(cur);
        cur = "";
      }
      if (fits(word)) {
        cur = word;
        continue;
      }
      for (const ch of word) {
        // 긴 단어 → 글자 단위
        if (fits(cur + ch) || !cur) cur += ch;
        else {
          lines.push(cur);
          cur = ch;
        }
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }

  // 이름이 1~2줄로 원 안에 들어가도록 반지름 결정 (자르지 않음)
  function nodeBox(label, measure) {
    let best = null;
    for (let r = R_MIN; r <= 64; r += 2) {
      const lines = wrapText(label, r * 1.7, measure, NODE_FONT, true);
      best = { r, lines };
      if (lines.every((l) => measure(l, NODE_FONT, true) <= r * 1.7) && lines.length * NODE_LH <= r * 1.4) return best;
    }
    return best;
  }

  function labelBox(text, measure) {
    const lines = wrapText(text, LABEL_MAX_W, measure, LABEL_FONT, false);
    const tw = Math.max(...lines.map((l) => measure(l, LABEL_FONT, false)));
    return { lines, w: Math.ceil(tw) + LABEL_PAD_X * 2, h: lines.length * LABEL_LH + LABEL_PAD_Y * 2 };
  }

  // ---- 기하 도우미 ----
  const bez = (p0, c, p2, t) => ({
    x: (1 - t) * (1 - t) * p0.x + 2 * (1 - t) * t * c.x + t * t * p2.x,
    y: (1 - t) * (1 - t) * p0.y + 2 * (1 - t) * t * c.y + t * t * p2.y,
  });
  const rectOf = (cx, cy, w, h) => ({ l: cx - w / 2, r: cx + w / 2, t: cy - h / 2, b: cy + h / 2 });
  function rectOverlapArea(a, b, pad = 0) {
    const w = Math.min(a.r + pad, b.r + pad) - Math.max(a.l - pad, b.l - pad);
    const h = Math.min(a.b + pad, b.b + pad) - Math.max(a.t - pad, b.t - pad);
    return w > 0 && h > 0 ? w * h : 0;
  }
  function circleRectGap(cx, cy, rad, rc) {
    // 원-사각형 거리 (겹치면 음수)
    const px = Math.max(rc.l, Math.min(cx, rc.r)),
      py = Math.max(rc.t, Math.min(cy, rc.b));
    return Math.hypot(cx - px, cy - py) - rad;
  }
  function segHitsRect(a, b, rc) {
    // 선분 ab ∩ 사각형 (Liang–Barsky)
    let t0 = 0,
      t1 = 1;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const p = [-dx, dx, -dy, dy],
      q = [a.x - rc.l, rc.r - a.x, a.y - rc.t, rc.b - a.y];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) {
        if (q[i] < 0) return false;
        continue;
      }
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
    return true;
  }
  const polyHitsRect = (pts, rc) => {
    for (let i = 0; i < pts.length - 1; i++) if (segHitsRect(pts[i], pts[i + 1], rc)) return true;
    return false;
  };

  function layoutGraph(input, opts = {}) {
    const measure = opts.measure || estimateWidth;
    let W = opts.width || 340;
    const mode = opts.mode === "all" ? opts.mode : "legacy";
    if (mode === "all") W = Math.min(720, W + Math.max(0, (input.nodes || []).length - 8) * 26); // 인물 많으면 가로도 넓게

    // ----- 인물 -----
    const nodes = input.nodes.map((n, i) => ({
      id: n.id,
      label: String(n.label ?? n.id),
      index: i,
      ...nodeBox(String(n.label ?? n.id), measure),
      x: 0,
      y: 0,
      deg: 0,
    }));
    const byId = new Map(nodes.map((n) => [n.id, n]));

    // ----- 관계(연결선) -----
    const edges = [];
    input.edges.forEach((e, index) => {
      const a = byId.get(e.from),
        b = byId.get(e.to);
      if (!a || !b || a === b) return; // 노드 없음/자기 자신 → 생략
      edges.push({
        index,
        a,
        b,
        tone: e.tone,
        text: String(e.label ?? ""),
        box: labelBox(String(e.label ?? ""), measure),
        label: null,
        pts: [],
        path: "",
      });
      a.deg += 1;
      b.deg += 1;
    });
    // 같은 두 인물 사이 관계 묶기 → 곡선 분리
    const groups = new Map();
    for (const e of edges) {
      const lo = Math.min(e.a.index, e.b.index),
        hi = Math.max(e.a.index, e.b.index);
      const key = `${lo}|${hi}`;
      if (!groups.has(key)) groups.set(key, { lo: nodes[lo], hi: nodes[hi], edges: [] });
      groups.get(key).edges.push(e);
    }
    const groupList = [...groups.values()];
    for (const g of groupList)
      g.edges.forEach((e, k) => {
        e.baseCurve = g.edges.length === 1 ? 0 : (k - (g.edges.length - 1) / 2) * 38;
      });

    if (!nodes.length) return { width: W, height: 40, nodes: [], edges: [], overlaps: 0 };

    // ----- 초기 위치: 타원 위에 균등 배치 (결정적) -----
    const maxR = Math.max(...nodes.map((n) => n.r));
    // 연결된 인물끼리 이웃하도록 BFS 순서 배열 (연결 많은 인물부터)
    const adj = new Map(nodes.map((n) => [n, []]));
    for (const e of edges) {
      adj.get(e.a).push(e.b);
      adj.get(e.b).push(e.a);
    }
    const order = [],
      seen = new Set();
    for (const start of [...nodes].sort((p, q) => q.deg - p.deg || p.index - q.index)) {
      if (seen.has(start)) continue;
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const cur = queue.shift();
        order.push(cur);
        for (const nb of adj.get(cur).sort((p, q) => q.deg - p.deg || p.index - q.index))
          if (!seen.has(nb)) {
            seen.add(nb);
            queue.push(nb);
          }
      }
    }
    const N = order.length;
    const avgD = nodes.reduce((s, n) => s + n.r * 2, 0) / N;
    const rx0 = Math.max(0, W / 2 - maxR - MARGIN);
    const ry0 = Math.max(rx0 * 0.9, (N * (avgD + 50)) / (2 * Math.PI));
    order.forEach((n, i) => {
      if (N === 1) {
        n.x = W / 2;
        n.y = ry0;
        return;
      }
      const ang = (Math.PI * 2 * i) / N - Math.PI / 2;
      n.x = W / 2 + rx0 * Math.cos(ang);
      n.y = ry0 + ry0 * Math.sin(ang);
    });

    // ----- 힘 기반 배치 -----
    function relax(iters, spread) {
      for (let it = 0; it < iters; it++) {
        const temp = 10 * (1 - it / iters) + 0.4;
        const fx = new Array(N).fill(0),
          fy = new Array(N).fill(0);
        for (let i = 0; i < N; i++) {
          for (let j = i + 1; j < N; j++) {
            const a = nodes[i],
              b = nodes[j];
            let dx = b.x - a.x,
              dy = b.y - a.y,
              d = Math.hypot(dx, dy);
            if (d < 0.01) {
              dx = 0.01 * (i + 1);
              dy = 0.01 * (j + 1);
              d = Math.hypot(dx, dy);
            }
            const ux = dx / d,
              uy = dy / d;
            const minD = a.r + b.r + NODE_GAP * spread;
            let push = 250 / d; // 원거리 약한 반발
            if (d < minD) push += (minD - d) * 1.2; // 최소 간격 보장
            fx[i] -= ux * push;
            fy[i] -= uy * push;
            fx[j] += ux * push;
            fy[j] += uy * push;
          }
        }
        for (const g of groupList) {
          // 관계 있는 쌍: 라벨 들어갈 거리로 당김
          const a = g.lo,
            b = g.hi;
          const dx = b.x - a.x,
            dy = b.y - a.y,
            d = Math.hypot(dx, dy) || 0.01;
          const ux = Math.abs(dx / d),
            uy = Math.abs(dy / d);
          let ext = 0;
          const exts = g.edges.map((e) => ux * e.box.w + uy * e.box.h);
          ext = Math.max(...exts) + 0.5 * (exts.reduce((q, v) => q + v, 0) - Math.max(...exts)); // 관계 여럿 → 라벨 나란히 앉을 자리 확보
          const ideal = (a.r + b.r + 16 + ext) * spread + (g.edges.length > 1 ? 20 : 0);
          const f = (d - ideal) * 0.14;
          const sx = (dx / d) * f,
            sy = (dy / d) * f;
          fx[a.index] += sx;
          fy[a.index] += sy;
          fx[b.index] -= sx;
          fy[b.index] -= sy;
        }
        for (const e of edges) {
          // 선이 다른 노드 위를 안 지나게: 노드는 선에서 밀고 선 양 끝은 반대로
          const a = e.a,
            b = e.b,
            vx = b.x - a.x,
            vy = b.y - a.y,
            len2 = vx * vx + vy * vy || 0.01;
          for (const c of nodes) {
            if (c === a || c === b) continue;
            const t = Math.max(0, Math.min(1, ((c.x - a.x) * vx + (c.y - a.y) * vy) / len2));
            const px = a.x + vx * t,
              py = a.y + vy * t;
            let dx = c.x - px,
              dy = c.y - py,
              d = Math.hypot(dx, dy);
            const need = c.r + 14 + Math.abs(e.baseCurve || 0) * 0.7; // 휘는 관계는 그만큼 더 비킴
            if (d >= need) continue;
            if (d < 0.01) {
              dx = -vy;
              dy = vx;
              d = Math.hypot(dx, dy) || 1;
            }
            const push = (need - d) * 0.5,
              ux = dx / d,
              uy = dy / d;
            fx[c.index] += ux * push;
            fy[c.index] += uy * push;
            fx[a.index] -= ux * push * 0.5 * (1 - t);
            fy[a.index] -= uy * push * 0.5 * (1 - t);
            fx[b.index] -= ux * push * 0.5 * t;
            fy[b.index] -= uy * push * 0.5 * t;
          }
        }
        const cx = nodes.reduce((s, n) => s + n.x, 0) / N,
          cy = nodes.reduce((s, n) => s + n.y, 0) / N;
        for (let i = 0; i < N; i++) {
          // 약한 중심 당김 (연결 적은 인물 이탈 방지)
          fx[i] += (cx - nodes[i].x) * 0.03;
          fy[i] += (cy - nodes[i].y) * 0.03;
        }
        for (let i = 0; i < N; i++) {
          const n = nodes[i];
          const m = Math.hypot(fx[i], fy[i]) || 1,
            s = Math.min(m, temp) / m;
          n.x += fx[i] * s;
          n.y += fy[i] * s;
          n.x = Math.max(n.r + MARGIN, Math.min(W - n.r - MARGIN, n.x));
        }
      }
    }

    // ----- 교차 줄이기 (관계 쌍 기준 직선 근사) -----
    const pairs = groupList.map((g) => [g.lo, g.hi]);
    const segX = (p, q, r, t) => {
      // 선분 pq, rt 진짜 교차
      const o = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      return o(p, q, r) * o(p, q, t) < 0 && o(r, t, p) * o(r, t, q) < 0;
    };
    function objective() {
      // 교차 + 노드 관통 + 길이
      let c = 0,
        h = 0,
        len = 0;
      for (let i = 0; i < pairs.length; i++) {
        const [a, b] = pairs[i];
        len += Math.hypot(a.x - b.x, a.y - b.y);
        for (let j = i + 1; j < pairs.length; j++) {
          const [u, v] = pairs[j];
          if (a === u || a === v || b === u || b === v) continue;
          if (segX(a, b, u, v)) c += 1;
        }
        const vx = b.x - a.x,
          vy = b.y - a.y,
          l2 = vx * vx + vy * vy || 0.01;
        for (const n of nodes) {
          if (n === a || n === b) continue;
          const t = Math.max(0, Math.min(1, ((n.x - a.x) * vx + (n.y - a.y) * vy) / l2));
          if (Math.hypot(n.x - (a.x + vx * t), n.y - (a.y + vy * t)) < n.r + 8) h += 1;
        }
      }
      return c * 10 + h * 14 + len * 0.002;
    }
    const spacedOk = (n) =>
      nodes.every((m) => m === n || Math.hypot(m.x - n.x, m.y - n.y) >= m.r + n.r + NODE_GAP * 0.6);
    let seed = 20240607;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    // 같은 묶음(링) 안에서 자리 맞바꾸기 → 목적함수 낮아지면 채택 (결정적 난수)
    function swapSearch(groups, iters) {
      iters = Math.round(iters * Math.min(1, 110 / Math.max(1, pairs.length))); // 관계 많으면 횟수 줄여 시간 제한
      const movable = groups.filter((g) => g.length > 1);
      if (!movable.length || pairs.length < 2) return;
      let cur = objective(),
        best = cur;
      let snap = nodes.map((n) => [n.x, n.y]);
      for (let it = 0; it < iters && best > 0; it++) {
        const T = 8 * (1 - it / iters); // 초반엔 조금 나빠지는 교환도 허용 (지역 최적 탈출), 점점 엄격하게
        const g = movable[Math.floor(rnd() * movable.length)];
        const i = Math.floor(rnd() * g.length);
        let j = Math.floor(rnd() * g.length);
        if (i === j) continue;
        const a = g[i],
          b = g[j];
        [a.x, b.x] = [b.x, a.x];
        [a.y, b.y] = [b.y, a.y];
        if (spacedOk(a) && spacedOk(b)) {
          const v = objective();
          if (v < cur - 1e-9 || (T > 0.5 && rnd() < Math.exp((cur - v) / T))) {
            cur = v;
            if (v < best - 1e-9) {
              best = v;
              snap = nodes.map((n) => [n.x, n.y]);
            }
            continue;
          }
        }
        [a.x, b.x] = [b.x, a.x];
        [a.y, b.y] = [b.y, a.y]; // 되돌리기
      }
      nodes.forEach((n, k) => {
        n.x = snap[k][0];
        n.y = snap[k][1];
      }); // 가장 좋았던 배치로 복원
    }
    // ----- 연결선 경로(노드 원 가장자리에서 시작) -----
    function geomOf(e, a, b, curve) {
      // a,b: 그룹 기준 방향 (작은 번호 → 큰 번호)
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy) || 0.01;
      const nx = -dy / d,
        ny = dx / d;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const c = { x: mid.x + nx * curve * 2, y: mid.y + ny * curve * 2 };
      const toward = (n, p) => {
        const vx = p.x - n.x,
          vy = p.y - n.y,
          m = Math.hypot(vx, vy) || 1;
        return { x: n.x + (vx / m) * n.r, y: n.y + (vy / m) * n.r };
      };
      const p0 = toward(a, c),
        p2 = toward(b, c);
      e.p0 = p0;
      e.c = c;
      e.p2 = p2;
      e.curve = curve;
      e.curved = curve !== 0;
      e.pts = [];
      for (let k = 0; k <= 16; k++)
        e.pts.push(
          e.curved ? bez(p0, c, p2, k / 16) : { x: p0.x + (p2.x - p0.x) * (k / 16), y: p0.y + (p2.y - p0.y) * (k / 16) }
        );
    }
    const hitsOtherNode = (e) =>
      nodes.some((n) => n !== e.a && n !== e.b && e.pts.some((p) => Math.hypot(p.x - n.x, p.y - n.y) < n.r + 2));
    function buildGeometry() {
      for (const g of groupList) {
        for (const e of g.edges) {
          geomOf(e, g.lo, g.hi, e.baseCurve);
          // 직선이 다른 노드를 지나면 피하는 쪽 곡선 (공간 부족 시 보조)
          if (hitsOtherNode(e)) {
            const sibs = g.edges.filter((o) => o !== e && o.curve !== undefined && o.pts.length).map((o) => o.curve);
            const dir = e.baseCurve >= 0 ? 1 : -1;
            let done = false;
            for (const extra of [45, 80, 115, 150])
              for (const sg of [dir, -dir]) {
                const cv = e.baseCurve + sg * extra;
                if (done || sibs.some((q) => Math.abs(q - cv) < 28)) continue; // 같은 두 인물의 다른 관계선과 안 겹치게
                geomOf(e, g.lo, g.hi, cv);
                if (!hitsOtherNode(e)) done = true;
              }
            if (!done) geomOf(e, g.lo, g.hi, e.baseCurve);
          }
        }
      }
    }

    // 선이 (양 끝 아닌) 다른 노드를 지나는 횟수
    function countLineNodeHits() {
      let hits = 0;
      for (const e of edges)
        for (const n of nodes) {
          if (n === e.a || n === e.b) continue;
          if (e.pts.some((p) => Math.hypot(p.x - n.x, p.y - n.y) < n.r)) hits += 1;
        }
      return hits;
    }

    // ----- 라벨 위치 -----
    function placeLabels() {
      const placed = [];
      let bad = 0,
        soft = 0;
      const sorted = [...edges].sort((p, q) => q.box.w * q.box.h - p.box.w * p.box.h || p.index - q.index);
      for (const e of sorted) {
        const { w, h } = e.box;
        const dir = { x: e.p2.x - e.p0.x, y: e.p2.y - e.p0.y };
        const dm = Math.hypot(dir.x, dir.y) || 1;
        const nrm = { x: -dir.y / dm, y: dir.x / dm };
        let best = null;
        for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82]) {
          const base = e.curved ? bez(e.p0, e.c, e.p2, t) : { x: e.p0.x + dir.x * t, y: e.p0.y + dir.y * t };
          for (const off of [0, h / 2 + 5, -(h / 2 + 5), h + 10, -(h + 10)]) {
            const cx = base.x + nrm.x * off,
              cy = base.y + nrm.y * off;
            const rc = rectOf(cx, cy, w, h);
            let cost = Math.abs(t - 0.5) * 30 + Math.abs(off) * 0.6;
            let hard = 0;
            for (const p of placed) {
              const ar = rectOverlapArea(rc, p.rc, 3);
              if (ar > 0) hard += 1000 + ar;
            }
            for (const n of nodes) {
              const gap = circleRectGap(n.x, n.y, n.r, rc);
              if (gap < 3) hard += 1000 + (3 - gap) * 20;
            }
            if (rc.l < 2 || rc.r > W - 2 || rc.t < 2) hard += 1000 + Math.max(0, 2 - rc.l, rc.r - (W - 2), 2 - rc.t);
            let softHits = 0;
            for (const o of edges)
              if (o !== e && polyHitsRect(o.pts, rc)) {
                cost += 260;
                softHits += 1;
              } // 다른 연결선 가림 → 감점
            for (const o of edges)
              for (const q of [o.p0, o.p2]) {
                // 화살촉(선 끝) 근처는 라벨로 가리지 않음
                const ddx = Math.max(rc.l - q.x, 0, q.x - rc.r),
                  ddy = Math.max(rc.t - q.y, 0, q.y - rc.b);
                if (Math.hypot(ddx, ddy) < 20) cost += 400;
              }
            const total = cost + hard;
            if (!best || total < best.total) best = { total, hard, soft: softHits, cx, cy, rc };
          }
        }
        if (best.hard > 0) bad += 1;
        else if (best.soft > 0) soft += 1;
        e.label = { x: best.cx, y: best.cy, w, h, lines: e.box.lines, rc: best.rc };
        placed.push({ rc: best.rc });
      }
      return { hard: bad, soft };
    }

    // ----- 실행: 겹치면 간격을 넓혀 다시 (가장 좋은 시도를 고름) -----
    // hard = 라벨-라벨/라벨-노드/선-노드 겹침(필수 해결), soft = 라벨이 다른 선 가림(초반 몇 번만 간격 확대로 시도)
    let spread = 1,
      overlaps = 0,
      attempts = 0;
    let best = null;
    {
      relax(260, spread);
      if (mode === "all") swapSearch([nodes], 2500);
      for (let attempt = 0; attempt < 10; attempt++) {
        const minY = Math.min(...nodes.map((n) => n.y - n.r));
        for (const n of nodes) n.y += MARGIN + 8 - minY; // 위쪽 여백 확보
        buildGeometry();
        const res = placeLabels();
        const hard = res.hard + countLineNodeHits(),
          soft = res.soft;
        attempts = attempt + 1;
        const score = hard * 1000 + soft * 10 + attempt * 0.1;
        if (!best || score < best.score) best = { score, hard, soft, W, pos: nodes.map((n) => [n.x, n.y]), spread };
        if (!hard && (!soft || attempt >= 3)) break;
        spread += 0.18;
        if (attempt >= 4) W += 40; // 세로 확장으로도 안 되면 가로 폭 조금씩 허용 (최대 약 +240)
        relax(160, spread);
        if (mode === "all") swapSearch([nodes], 1500);
      }
      if (
        best &&
        best.score < Infinity &&
        (best.pos.some(([x, y], i) => x !== nodes[i].x || y !== nodes[i].y) || best.W !== W)
      ) {
        nodes.forEach((n, i) => {
          n.x = best.pos[i][0];
          n.y = best.pos[i][1];
        });
        W = best.W;
        buildGeometry();
        placeLabels();
      }
      overlaps = best ? best.hard : 0;
    }

    // ----- 마무리: 경로 문자열, 전체 크기 -----
    let bottom = 0,
      right = W;
    for (const n of nodes) {
      bottom = Math.max(bottom, n.y + n.r);
      right = Math.max(right, n.x + n.r + MARGIN);
    }
    for (const e of edges) {
      const f = (v) => Math.round(v * 10) / 10;
      e.path = e.curved
        ? `M${f(e.p0.x)} ${f(e.p0.y)} Q${f(e.c.x)} ${f(e.c.y)} ${f(e.p2.x)} ${f(e.p2.y)}`
        : `M${f(e.p0.x)} ${f(e.p0.y)} L${f(e.p2.x)} ${f(e.p2.y)}`;
      bottom = Math.max(bottom, e.label.rc.b);
    }
    return {
      width: Math.ceil(Math.max(W, right)),
      height: Math.ceil(bottom + MARGIN),
      overlaps,
      attempts,
      mode,
      centerId: null,
      nodes: nodes.map((n) => ({ id: n.id, label: n.label, x: n.x, y: n.y, r: n.r, lines: n.lines, deg: n.deg })),
      edges: edges.map((e) => ({
        index: e.index,
        from: e.a.id,
        to: e.b.id,
        tone: e.tone,
        reversed: e.a.index > e.b.index,
        path: e.path,
        curved: e.curved,
        pts: e.pts,
        label: e.label,
      })),
    };
  }

  const api = {
    layoutGraph,
    wrapText,
    estimateWidth,
    NODE_LH,
    LABEL_LH,
    LABEL_PAD_X,
    LABEL_PAD_Y,
    NODE_FONT,
    LABEL_FONT,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZetaGraphLayout = api;
})(typeof self !== "undefined" ? self : globalThis);
