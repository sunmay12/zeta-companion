// relationGraph.js — 인물 관계도 탭(순수 SVG): 색·라벨, 글자 폭 측정, renderRelations
// sidepanel.js에서 이동(코드 변경 없음). 일반 스크립트라 전역 이름 그대로. sidepanel.js보다 먼저 로드

// ---------- 3) 인물 관계도 탭 (순수 SVG) ----------
const TONE_COLOR = {
  warm: "var(--warm)",
  cool: "var(--cool)",
  neutral: "var(--neutral)",
  hostile: "var(--hostile)",
};
const TONE_LABEL = { warm: "우호", cool: "협력", neutral: "중립", hostile: "적대" };

// 글자 폭 측정(canvas) → 줄바꿈·라벨 상자 크기. 실패 시 graphLayout.js 추정치
function makeTextMeasure() {
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    const family = getComputedStyle(document.body).fontFamily || "sans-serif";
    return (text, size, bold) => {
      ctx.font = `${bold ? 700 : 400} ${size}px ${family}`;
      return ctx.measureText(text).width;
    };
  } catch {
    return undefined;
  }
}

// 관계도 보기 상태 (탭을 다시 그려도 유지)
const relState = { selected: null }; // 전체 그래프 하나만 사용, 선택 인물만 기억

// 배치(위치·줄바꿈·겹침 방지)는 graphLayout.js, 여기선 SVG 그리기 + 선택·확대/이동
// relations: { nodes: [{id, label, image?}], edges: [{from, to, label, tone, desc?}], centerId? } (x, y 있어도 무시, 재배치)
// centerId = 주인공 id (테두리·색으로 구분)
function renderRelations(container, relations) {
  if (container._relCleanup) container._relCleanup();
  container.replaceChildren();
  const L = window.ZetaGraphLayout;
  const measure = makeTextMeasure();
  const nodesIn = relations.nodes || [];
  const labelOf = new Map(nodesIn.map((n) => [n.id, n.label]));
  const centerId = nodesIn.some((n) => n.id === relations.centerId) ? relations.centerId : null;
  const lay = L.layoutGraph(relations, { measure, width: 340, mode: "all", centerId }); // 전체 그래프 배치 (한 번만 계산)
  if (relState.selected && !labelOf.has(relState.selected)) relState.selected = null;
  // 노드별 프로필 이미지 주소(https만). 그리기 전용, 배치엔 미사용
  const imageOf = new Map();
  for (const n of nodesIn) {
    try {
      const u = new URL(n.image);
      if (u.protocol === "https:") imageOf.set(n.id, u.href);
    } catch {
      /* 이미지 없음 */
    }
  }

  const wrap = el("div", "card graph-wrap");
  // 상단: 전체 보기 + 확대/축소
  const bar = el("div", "graph-bar");
  const tools = el("div", "graph-tools");
  const toolBtn = (label, text, cls = "") => {
    const b = el("button", `tool-btn ${cls}`.trim(), text);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    tools.append(b);
    return b;
  };
  const zoomOutBtn = toolBtn("축소", "−"),
    zoomInBtn = toolBtn("확대", "+"),
    fitBtn = toolBtn("전체 보기: 선택을 풀고 모든 인물이 보이게", "전체 보기", "tool-fit");
  bar.append(tools);

  const viewport = el("div", "graph-view");
  const info = el("div", "graph-info");
  info.setAttribute("aria-live", "polite");
  wrap.append(bar, viewport, info);

  const legend = el("div", "legend");
  for (const tone of Object.keys(TONE_LABEL)) {
    const item = el("span");
    const dot = el("i");
    dot.style.background = TONE_COLOR[tone];
    item.append(dot, document.createTextNode(TONE_LABEL[tone]));
    legend.append(item);
  }
  wrap.append(legend);
  wrap.append(
    el(
      "p",
      "graph-hint",
      "화살표는 관계의 방향이에요. 인물을 누르면 연결된 관계만 강조돼요. 끌어서 이동하고 +/−로 확대·축소해요. 마우스 휠은 페이지 스크롤이에요."
    )
  );
  container.append(wrap);

  // ----- 화면 상태 -----
  let svg = null,
    nodeEls = new Map(),
    edgeEls = [];
  const EDGE_PX = 3; // 모든 관계선 굵기(px)
  const ARROW_PX = 11; // 모든 화살촉 크기(px) 동일
  const v = { cx: 0, cy: 0, w: 340, fitW: 340, auto: true };
  let anim = null,
    vpH = 320;
  const vpSize = () => {
    const r = viewport.getBoundingClientRect();
    return { W: r.width || 340, H: r.height || vpH };
  };
  const applyView = () => {
    if (!svg) return;
    const { W, H } = vpSize(),
      h = (v.w * H) / W;
    svg.setAttribute("viewBox", `${v.cx - v.w / 2} ${v.cy - h / 2} ${v.w} ${h}`);
    svg.style.setProperty("--ew", ((EDGE_PX * v.w) / W).toFixed(3)); // 선 굵기 화면 기준 고정(줌·그래프 크기 무관)
    const ap = ((ARROW_PX * v.w) / W).toFixed(3); // 화살촉도 화면 기준 고정 크기 (줌·그래프 크기 무관)
    for (const m of svg.querySelectorAll("marker.edge-arrow")) {
      m.setAttribute("markerWidth", ap);
      m.setAttribute("markerHeight", ap);
    }
  };
  const fitTarget = () => {
    const { W, H } = vpSize();
    const w = Math.max(lay.width, (lay.height * W) / H, W / 1.25); // 작은 그래프는 너무 커지지 않게
    return { cx: lay.width / 2, cy: lay.height / 2, w };
  };
  const clampW = (w) => Math.max(v.fitW / 5, Math.min(v.fitW * 1.6, w));
  const reduceMotion = () => {
    try {
      return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  };
  function animateTo(t, auto) {
    if (anim) cancelAnimationFrame(anim);
    const from = { cx: v.cx, cy: v.cy, w: v.w },
      t0 = performance.now(),
      dur = 380;
    v.auto = !!auto;
    if (reduceMotion() || !viewport.getBoundingClientRect().width) {
      Object.assign(v, t);
      applyView();
      return;
    }
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur),
        e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // ease-in-out
      v.cx = from.cx + (t.cx - from.cx) * e;
      v.cy = from.cy + (t.cy - from.cy) * e;
      v.w = from.w + (t.w - from.w) * e;
      applyView();
      anim = k < 1 ? requestAnimationFrame(step) : null;
    };
    anim = requestAnimationFrame(step);
  }
  // 기본 배율: 전체 그래프 맞춤 기준 하나만 사용 (인물 선택해도 영역·기본 규격 동일)
  const baseW = () => {
    const { W, H } = vpSize();
    return Math.max(lay.width, (lay.height * W) / H, W / 1.25);
  };
  const initialTarget = () => {
    const t = fitTarget(),
      bw = baseW();
    v.fitW = Math.max(t.w, bw);
    return { cx: lay.width / 2, cy: lay.height / 2, w: bw };
  };
  // 인물 선택 배율: 모든 인물에 같은 기준. 연결 인물이 들어오는 배율을 구하되 [기본의 0.85배 ~ 1.2배] 범위로 제한 (글자 1.25배 초과 확대 없음)
  const SEL_MIN = 0.85,
    SEL_MAX = 1.2,
    SEL_PAD = 44;
  const selectTarget = (id) => {
    const n = lay.nodes.find((q) => q.id === id);
    if (!n) return null;
    const { W, H } = vpSize(),
      sBase = W / baseW(),
      nb = new Set();
    for (const e of edgeEls) {
      if (e.from === id) nb.add(e.to);
      if (e.to === id) nb.add(e.from);
    }
    let hx = n.r + SEL_PAD,
      hy = n.r + SEL_PAD; // 선택 인물을 중앙에 둘 때 필요한 반 폭/반 높이
    let x0 = n.x - n.r,
      x1 = n.x + n.r,
      y0 = n.y - n.r,
      y1 = n.y + n.r;
    for (const m of lay.nodes)
      if (nb.has(m.id)) {
        hx = Math.max(hx, Math.abs(m.x - n.x) + m.r + SEL_PAD);
        hy = Math.max(hy, Math.abs(m.y - n.y) + m.r + SEL_PAD);
        x0 = Math.min(x0, m.x - m.r);
        x1 = Math.max(x1, m.x + m.r);
        y0 = Math.min(y0, m.y - m.r);
        y1 = Math.max(y1, m.y + m.r);
      }
    const need = Math.min(W / (2 * hx), H / (2 * hy)); // 연결 인물이 다 들어오는 배율
    const sc = Math.min(1.25, Math.max(sBase * SEL_MIN, Math.min(sBase * SEL_MAX, need))),
      w = W / sc;
    if (need >= sc - 1e-9) return { cx: n.x, cy: n.y, w }; // 다 들어옴 → 선택 인물 중앙
    // 너무 멀리 퍼진 경우: 연결 인물 쪽으로 중심을 옮기되 선택 인물은 화면 안에 유지
    const hw = w / 2 - n.r - 16,
      hh = (w * H) / W / 2 - n.r - 16;
    return {
      cx: Math.max(n.x - hw, Math.min(n.x + hw, (x0 + x1) / 2)),
      cy: Math.max(n.y - hh, Math.min(n.y + hh, (y0 + y1) / 2)),
      w,
    };
  };
  const doFit = (animate) => {
    const t = initialTarget();
    animate ? animateTo(t, true) : (Object.assign(v, t, { auto: true }), applyView());
  };
  const zoomBy = (factor, px, py) => {
    // 화면 좌표(px,py) 고정 확대/축소
    if (anim) {
      cancelAnimationFrame(anim);
      anim = null;
    }
    const { W, H } = vpSize(),
      r = viewport.getBoundingClientRect();
    const fx = px == null ? 0.5 : (px - r.left) / W,
      fy = py == null ? 0.5 : (py - r.top) / H;
    const nw = clampW(v.w * factor),
      oh = (v.w * H) / W,
      nh = (nw * H) / W;
    v.cx += (fx - 0.5) * (v.w - nw);
    v.cy += (fy - 0.5) * (oh - nh);
    v.w = nw;
    v.auto = false;
    applyView();
  };

  // ----- 선택 강조 -----
  function applyHighlight() {
    const sel = relState.selected;
    svg.classList.toggle("has-selection", !!sel);
    const near = new Set();
    if (sel)
      for (const e of edgeEls) {
        if (e.from === sel) near.add(e.to);
        if (e.to === sel) near.add(e.from);
      }
    for (const [id, g] of nodeEls) {
      g.classList.toggle("is-selected", id === sel);
      g.classList.toggle("is-near", !!sel && near.has(id));
      g.classList.toggle("is-dim", !!sel && id !== sel && !near.has(id));
      g.setAttribute("aria-pressed", id === sel ? "true" : "false");
    }
    for (const e of edgeEls) {
      const hl = !!sel && (e.from === sel || e.to === sel);
      e.g.classList.toggle("is-hl", hl);
      e.g.classList.toggle("is-dim", !!sel && !hl);
      e.lg.classList.toggle("is-show", hl);
      e.lg.classList.toggle("is-dim", !!sel && !hl);
    }
  }
  const tonePill = (tone) => {
    const s = el("span", `tone-dot is-${tone}`);
    s.style.background = TONE_COLOR[tone] || TONE_COLOR.neutral;
    return s;
  };
  function renderInfo() {
    info.replaceChildren();
    const sel = relState.selected;
    if (!sel) {
      info.append(el("p", "graph-info-empty", "인물을 누르면 그 인물의 관계가 여기에 나와요."));
      return;
    }
    const head = el("div", "graph-info-head");
    head.append(el("strong", "", labelOf.get(sel) || sel));
    if (sel === centerId) head.append(el("span", "count-chip role-chip", "주인공"));
    const clear = el("button", "link-btn", "선택 해제");
    clear.type = "button";
    clear.addEventListener("click", () => select(null));
    head.append(clear);
    info.append(head);
    const list = el("ul", "graph-info-list");
    for (const e of relations.edges || []) {
      if (e.from !== sel && e.to !== sel) continue;
      const li = el("li");
      const t = el("div", "gi-line");
      t.append(
        tonePill(TONE_COLOR[e.tone] ? e.tone : "neutral"),
        el("span", "gi-who", `${labelOf.get(e.from) || e.from} ${e.mutual ? "↔" : "→"} ${labelOf.get(e.to) || e.to}`),
        el("span", "gi-type", e.label || "")
      );
      li.append(t);
      if (e.desc) li.append(el("p", "gi-desc", e.desc));
      list.append(li);
    }
    if (!list.children.length) list.append(el("li", "gi-desc", "이 인물과 이어진 관계가 아직 없어요."));
    info.append(list);
  }
  function select(id) {
    relState.selected = relState.selected === id ? null : id;
    for (const e of edgeEls) e.lg.classList.remove("is-pinned");
    applyHighlight();
    renderInfo();
    const sel = relState.selected;
    if (sel) {
      const t = selectTarget(sel);
      if (t) animateTo(t, false);
    } else doFit(true);
  }

  // ----- 그리기 -----
  function drawGraph() {
    vpH = Math.max(340, Math.min(520, Math.round(1.12 * (lay.height * Math.min(1.25, 340 / lay.width) + 24)))); // 세로 영역: 직전보다 낮춤, 선택해도 불변
    viewport.style.height = `${vpH}px`;
    viewport.style.minHeight = `${vpH}px`;
    viewport.replaceChildren();
    nodeEls = new Map();
    edgeEls = [];
    let nodeSeq = 0;
    svg = svgEl("svg", {
      class: "graph",
      role: "group",
      "aria-label": "등장인물 관계도",
      preserveAspectRatio: "xMidYMid meet",
    });

    // 관계 방향 화살표 (from → to). 톤별 색 마커
    const defs = svgEl("defs");
    for (const [tone, color] of Object.entries(TONE_COLOR)) {
      const mk = svgEl("marker", {
        id: `edge-arrow-${tone}`,
        class: "edge-arrow",
        viewBox: "0 0 10 10",
        refX: 10,
        refY: 5,
        markerUnits: "userSpaceOnUse",
        markerWidth: ARROW_PX,
        markerHeight: ARROW_PX,
        orient: "auto-start-reverse",
      }); // 선 굵기와 무관한 고정 크기, 끝점=화살촉 끝
      mk.append(svgEl("path", { d: "M0 0 L10 5 L0 10 z", fill: color }));
      defs.append(mk);
    }
    svg.append(defs);

    // 순서: 선 → 노드 → 라벨 (라벨 배경이 선 위, 노드가 선 위)
    const lineLayer = svgEl("g", { class: "layer-edges" }),
      nodeLayer = svgEl("g", { class: "layer-nodes" }),
      labelLayer = svgEl("g", { class: "layer-labels" });
    const pending = [];
    for (const e of lay.edges) {
      const tone = TONE_COLOR[e.tone] ? e.tone : "neutral";
      const g = svgEl("g", {
        class: `edge${relations.edges[e.index]?.strong ? " is-strong" : ""}`,
        "data-from": e.from,
        "data-to": e.to,
      }); // 주인공과 중요한 관계는 굵게
      g.append(
        svgEl("path", {
          d: e.path,
          class: "edge-line",
          stroke: TONE_COLOR[tone],
          ...(relations.edges[e.index]?.mutual
            ? { "marker-start": `url(#edge-arrow-${tone})`, "marker-end": `url(#edge-arrow-${tone})` }
            : { [e.reversed ? "marker-start" : "marker-end"]: `url(#edge-arrow-${tone})` }),
        })
      ); // 대칭 관계는 양쪽 화살표
      g.append(svgEl("path", { d: e.path, class: "edge-hit" })); // 넓은 투명 선: 호버·탭 영역
      lineLayer.append(g);
      pending.push({ e, g, tone });
    }
    for (const n of lay.nodes) {
      const g = svgEl("g", {
        class: `node${n.id === centerId ? " is-center" : ""}${nodesIn.find((x) => x.id === n.id)?.key ? " is-key" : ""}`,
        "data-id": n.id,
        tabindex: 0,
        role: "button",
        "aria-label": `${n.label} 선택`,
        "aria-pressed": "false",
      });
      g.append(svgEl("circle", { cx: n.x, cy: n.y, r: n.r, class: "node-circle" }));
      const imgUrl = imageOf.get(n.id);
      if (imgUrl) {
        // 프로필 이미지: 기존 원 안 clip. 로드 실패 시 제거 → 기존 모양 유지
        const cid = `node-clip-${nodeSeq++}`;
        const cp = svgEl("clipPath", { id: cid });
        cp.append(svgEl("circle", { cx: n.x, cy: n.y, r: n.r }));
        const im = svgEl("image", {
          x: n.x - n.r,
          y: n.y - n.r,
          width: n.r * 2,
          height: n.r * 2,
          href: imgUrl,
          preserveAspectRatio: "xMidYMid slice",
          "clip-path": `url(#${cid})`,
          class: "node-image",
          referrerpolicy: "no-referrer",
        });
        im.addEventListener("load", () => im.classList.add("is-loaded"));
        im.addEventListener("error", () => {
          im.remove();
          cp.remove();
        });
        g.append(cp, im);
      }
      const t = svgEl("text", { class: imgUrl ? "node-text on-image" : "node-text" });
      n.lines.forEach((line, i) => {
        const ts = svgEl("tspan", { x: n.x, y: n.y + (i - (n.lines.length - 1) / 2) * L.NODE_LH });
        ts.textContent = line;
        t.append(ts);
      });
      g.append(t);
      g.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          select(n.id);
        }
      });
      nodeEls.set(n.id, g);
      nodeLayer.append(g);
    }
    for (const { e, g, tone } of pending) {
      const lb = e.label;
      const lg = svgEl("g", { class: "edge-label-group" });
      lg.append(
        svgEl("rect", {
          x: lb.x - lb.w / 2,
          y: lb.y - lb.h / 2,
          width: lb.w,
          height: lb.h,
          rx: 6,
          class: "edge-label-bg",
          stroke: TONE_COLOR[tone],
        })
      );
      const t = svgEl("text", { class: "edge-label" });
      lb.lines.forEach((line, i) => {
        const ts = svgEl("tspan", { x: lb.x, y: lb.y - lb.h / 2 + L.LABEL_PAD_Y + L.LABEL_LH * (i + 0.5) });
        ts.textContent = line;
        t.append(ts);
      });
      lg.append(t);
      labelLayer.append(lg);
      const entry = { from: e.from, to: e.to, g, lg };
      const hit = g.querySelector(".edge-hit");
      hit.addEventListener("mouseenter", () => lg.classList.add("is-hover"));
      hit.addEventListener("mouseleave", () => lg.classList.remove("is-hover"));
      edgeEls.push(entry);
    }
    svg.append(lineLayer, nodeLayer, labelLayer);
    viewport.append(svg);
    bindPointer();
    applyHighlight();
  }

  // ----- 끌어서 이동 / 휠·핀치 확대 / 탭 선택 -----
  function bindPointer() {
    const ptrs = new Map();
    let drag = null,
      pinch = null;
    svg.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      try {
        svg.setPointerCapture(ev.pointerId);
      } catch {
        /* 캡처 실패 무시 */
      }
      if (anim) {
        cancelAnimationFrame(anim);
        anim = null;
      }
      if (ptrs.size === 1)
        drag = { sx: ev.clientX, sy: ev.clientY, cx: v.cx, cy: v.cy, moved: false, target: ev.target };
      else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, w: v.w };
        if (drag) drag.moved = true;
      }
    });
    svg.addEventListener("pointermove", (ev) => {
      if (!ptrs.has(ev.pointerId)) return;
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size >= 2 && pinch) {
        const [a, b] = [...ptrs.values()];
        v.w = clampW(pinch.w * (pinch.d / (Math.hypot(a.x - b.x, a.y - b.y) || 1)));
        v.auto = false;
        applyView();
        return;
      }
      if (!drag) return;
      const dx = ev.clientX - drag.sx,
        dy = ev.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      v.auto = false;
      const k = v.w / vpSize().W;
      v.cx = Math.max(0, Math.min(lay.width, drag.cx - dx * k));
      v.cy = Math.max(0, Math.min(lay.height, drag.cy - dy * k));
      applyView();
    });
    const end = (ev, cancelled) => {
      if (!ptrs.delete(ev.pointerId)) return;
      if (ptrs.size < 2) pinch = null;
      if (ptrs.size === 0 && drag) {
        const d = drag;
        drag = null;
        if (!d.moved && !cancelled) tap(d.target);
      }
    };
    svg.addEventListener("pointerup", (ev) => end(ev, false));
    svg.addEventListener("pointercancel", (ev) => end(ev, true));
    // 휠은 가로채지 않음 → 페이지 스크롤 그대로 (확대·축소는 버튼/핀치)
  }
  function tap(target) {
    const nodeG = target?.closest?.(".node");
    if (nodeG) {
      select(nodeG.getAttribute("data-id"));
      return;
    }
    const edgeG = target?.closest?.(".edge");
    if (edgeG) {
      // 터치: 탭하면 관계명 고정 표시/숨김
      const entry = edgeEls.find((q) => q.g === edgeG);
      if (entry) entry.lg.classList.toggle("is-pinned");
      return;
    }
    for (const q of edgeEls) q.lg.classList.remove("is-pinned");
    if (relState.selected) select(null); // 빈 곳 → 선택 해제
  }

  zoomInBtn.addEventListener("click", () => zoomBy(1 / 1.35));
  zoomOutBtn.addEventListener("click", () => zoomBy(1.35));
  fitBtn.addEventListener("click", () => {
    if (relState.selected) select(null);
    else doFit(true);
  }); // 전체 보기

  // 탭이 숨겨졌다가 보이거나 패널 폭이 바뀌면 다시 맞춤 (사용자가 조작 전일 때만)
  let ro = null;
  try {
    ro = new ResizeObserver(() => {
      if (v.auto) doFit(false);
      else applyView();
    });
    ro.observe(viewport);
  } catch {
    /* 미지원 */
  }
  container._relCleanup = () => {
    if (anim) cancelAnimationFrame(anim);
    if (ro) ro.disconnect();
    container._relCleanup = null;
  };

  drawGraph();
  doFit(false);
  renderInfo();
  if (relState.selected) {
    const t = selectTarget(relState.selected);
    if (t) {
      Object.assign(v, t, { auto: false });
      applyView();
    }
  }
}
