// sidepanel.js — 사이드 패널 화면 로직: 탭 전환·설정 화면·대화 불러오기 (렌더 함수는 분석/인물 모듈에서도 사용)
// 보안: 데이터는 innerHTML 아닌 textContent로 삽입 (HTML 실행 방지)

// ---------- 작은 DOM 도우미 ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ---------- 1) 등장인물 탭 ----------
function renderCharacters(container, characters) {
  container.replaceChildren();
  for (const c of characters) {
    const card = el("article", "card");

    const head = el("div", "char-head");
    head.append(el("div", "avatar", c.name.charAt(0)));
    const titles = el("div");
    titles.append(el("h3", "char-name", c.name), el("p", "char-role", c.role));
    head.append(titles);

    const chips = el("div", "chips");
    for (const t of c.traits) chips.append(el("span", "chip", t));

    card.append(
      head,
      el("p", "field-label", "성격 및 특징"),
      chips,
      el("p", "field-label", "사용자와의 관계"),
      el("p", "field-value", c.relationToUser)
    );
    container.append(card);
  }
}

// ---------- 2) 스토리 요약 탭 ----------
function renderStory(container, story) {
  container.replaceChildren();

  const summary = el("article", "card");
  summary.append(el("h3", "card-title", "지금까지의 이야기"), el("p", "", story.summary));

  const events = el("article", "card");
  events.append(el("h3", "card-title", "주요 사건"));
  const list = el("ol", "timeline");
  for (const ev of story.events) {
    const li = el("li");
    li.append(el("strong", "", ev.title), el("span", "", ev.desc));
    list.append(li);
  }
  events.append(list);

  const current = el("article", "card current-card");
  current.append(el("h3", "card-title", "현재 상황"), el("p", "", story.current));

  container.append(summary, events, current);
}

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

// 화면 구성 갱신 (호출부 이름 유지): 실제 데이터 있으면 결과 탭, 없으면 시작 안내
function refreshNotice() {
  const real = !!(window.ZetaCharacters && window.ZetaCharacters.isReal());
  const ai = !!(window.ZetaAnalysis && window.ZetaAnalysis.hasAnalysis && window.ZetaAnalysis.hasAnalysis());
  const has = real || ai; // 메모리에 남은 다른 방 대화는 기준에서 제외
  document.getElementById("empty-state").hidden = has;
  document.getElementById("results").hidden = !has;
  window.ZetaAnalysis?.renderStats?.();
}

// ---------- 탭 전환 ----------
function setupTabs() {
  const tabs = Array.from(document.querySelectorAll(".tab"));

  function activate(name, focus = false) {
    for (const tab of tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      panel.hidden = !on;
      panel.classList.toggle("is-active", on);
      if (on && focus) tab.focus();
    }
    document.body.dataset.tab = name;
    refreshNotice();
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => activate(tab.dataset.tab));
    // 키보드: ← → 탭 이동
    tab.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      const dir = ev.key === "ArrowRight" ? 1 : -1;
      const vis = tabs.filter((t) => t.offsetParent !== null); // 숨김 탭(대화 기록) 건너뜀
      const next = vis[(vis.indexOf(tab) + dir + vis.length) % vis.length];
      activate(next.dataset.tab, true);
    });
  });

  return activate; // 대화 불러온 뒤 '대화' 탭 자동 이동용
}

// ---------- 4) 대화 탭: 실제 채팅 불러오기 (2단계) ----------
// content.js의 MSG_EXTRACT와 동일 문자열 필수
// (실행 환경이 달라 코드 공유 불가 → 문자열로 약속)
const MSG_EXTRACT = "zeta-companion/extract-messages";
// 폴백 content script 주입 파일 목록. manifest.json content_scripts js와 같은 순서
// (sidepanel.js·characters.js 두 곳 사용 — 추가/삭제 시 manifest와 함께 수정)
const CONTENT_SCRIPT_FILES = [
  "storage/collectStore.js",
  "content/contentDom.js",
  "content/contentExtract.js",
  "content/contentProfile.js",
  "content/contentScroll.js",
  "content/contentJob.js",
  "content/content.js",
];
const ZETA_ORIGIN = "https://zeta-ai.io";
const TYPE_LABEL = { user: "사용자", narration: "나레이션", character: "등장인물" };

// 불러온 대화는 메모리(이 객체)에만 보관. 저장·외부 전송 없음
const state = { conversation: null, error: null, loading: false };

class CompanionError extends Error {
  constructor(code, message, { hints = [], detail = null } = {}) {
    super(message);
    this.code = code;
    this.hints = hints;
    this.detail = detail;
  }
}

// 오류 코드별 확인 안내
const HINTS = {
  NOT_ZETA_TAB: ["제타(zeta-ai.io) 탭을 선택한 상태에서 다시 눌러 주세요."],
  NO_ROWS: [
    "채팅방 화면(대화가 보이는 화면)이 열려 있는지 확인해 주세요.",
    "페이지를 새로고침(F5)한 뒤 다시 시도해 보세요.",
  ],
  NO_MESSAGES: [
    "채팅방에 대화가 보이는지 확인하고, 새로고침(F5) 후 다시 시도해 주세요.",
    "제타 화면 구성이 바뀌었을 수 있어요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요.",
  ],
  CONTENT_SCRIPT_UNREACHABLE: [
    "제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요.",
    "확장 프로그램을 새로 고쳤다면 제타 탭도 새로고침해야 해요.",
  ],
  NO_RESPONSE: ["제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요."],
  EXTRACT_FAILED: ["제타 탭을 새로고침(F5)한 뒤 다시 시도해 주세요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요."],
  UNEXPECTED: ["잠시 후 다시 시도해 주세요. 계속 안 되면 '문제 정보 복사'를 눌러 알려 주세요."],
};

function isZetaUrl(url) {
  try {
    return new URL(url).origin === ZETA_ORIGIN;
  } catch {
    return false;
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// 탭 내 모든 프레임(본문 + 채팅 iframe)에 content.js 주입 → frameId 목록
// 중복 주입돼도 content.js가 이전 리스너 제거 후 재등록 → 중복 없음
// host_permissions 없는 프레임(광고 등)은 결과에서 자동 제외
async function injectIntoFrames(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: CONTENT_SCRIPT_FILES,
    });
    return results.map((r) => r.frameId);
  } catch (err) {
    throw new CompanionError("CONTENT_SCRIPT_UNREACHABLE", "제타 페이지와 연결하지 못했어요.", {
      hints: HINTS.CONTENT_SCRIPT_UNREACHABLE,
      detail: err?.message,
    });
  }
}

// 프레임 하나에 추출 메시지 전송. 실패해도 throw 없이 결과로 반환
async function requestFromFrame(tabId, frameId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: MSG_EXTRACT }, { frameId });
    return { frameId, response };
  } catch (err) {
    return { frameId, response: null, transportError: err?.message || String(err) };
  }
}

// 여러 프레임 오류 중 대표 선택 우선순위 (정보 많은 오류 우선)
const ERROR_PRIORITY = { NO_MESSAGES: 0, EXTRACT_FAILED: 1, NO_ROWS: 2 };

async function fetchConversation() {
  const tab = await getActiveTab();
  if (!tab?.id || !isZetaUrl(tab.url)) {
    throw new CompanionError("NOT_ZETA_TAB", "현재 탭이 제타가 아니에요.", { hints: HINTS.NOT_ZETA_TAB });
  }

  const frameIds = await injectIntoFrames(tab.id);
  const answers = await Promise.all(frameIds.map((id) => requestFromFrame(tab.id, id)));

  // 1) 메시지 읽은 프레임 중 메시지 최다 선택 (동점 → frameId 작은 쪽)
  const oks = answers
    .filter((a) => a.response?.ok)
    .sort((a, b) => b.response.messages.length - a.response.messages.length || a.frameId - b.frameId);
  if (oks.length) {
    const best = oks[0];
    best.response.meta.frameId = best.frameId;
    best.response.meta.framesChecked = answers.length;
    // 3단계: 프로필 수집용 탭 정보 (방 id는 탭 주소 /rooms/<id>)
    best.response.meta.tabId = tab.id;
    best.response.meta.tabUrl = tab.url;
    best.response.meta.tabTitle = (await window.ZetaRoomJobs?.titleFor(tab.id, ZetaStore.roomIdFromUrl(tab.url))) || ""; // 실제 채팅방 이름 (없으면 빈 값)
    return best.response;
  }

  // 2) 전부 실패: 프레임별 결과를 진단 정보로 표시
  const frames = answers.map((a) => ({
    frameId: a.frameId,
    code: a.response?.error?.code ?? "TRANSPORT_ERROR",
    message: a.response?.error?.message ?? a.transportError,
    detail: a.response?.error?.detail,
  }));
  const errors = answers
    .filter((a) => a.response && !a.response.ok)
    .sort((a, b) => (ERROR_PRIORITY[a.response.error.code] ?? 9) - (ERROR_PRIORITY[b.response.error.code] ?? 9));
  if (errors.length) {
    const { code, message } = errors[0].response.error;
    throw new CompanionError(code, message, { hints: HINTS[code] || [], detail: { frames } });
  }
  throw new CompanionError("NO_RESPONSE", "페이지에서 응답이 없어요.", {
    hints: HINTS.NO_RESPONSE,
    detail: { frames },
  });
}

function toUiError(err) {
  if (err instanceof CompanionError) return err;
  return new CompanionError("UNEXPECTED", err?.message || "알 수 없는 오류가 발생했어요.", { hints: HINTS.UNEXPECTED });
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function stringify(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

// 추출 결과에서 사용자에게 알릴 점 수집
function collectIssues(meta, messages) {
  const issues = [];
  if (meta.rowsLocation && meta.rowsLocation !== "document") {
    const where = meta.rowsLocation === "shadow-root" ? "Shadow DOM" : "iframe";
    issues.push(`채팅이 페이지 본문이 아니라 ${where} 안에서 발견됐어요.`);
  }
  if (meta.looseRows > 0)
    issues.push(
      `id가 message-MESSAGE-로 시작하지 않는 행 ${meta.looseRows}개는 data-index 래퍼 기준으로 읽었어요. (예: 스와이프로 넘기는 최신 답변)`
    );
  if (meta.inactiveSlides > 0)
    issues.push(`스와이프의 다른 답변 ${meta.inactiveSlides}개는 지금 보이는 답변이 아니라서 제외했어요.`);
  if (meta.duplicateRows > 0) issues.push(`중복된 메시지 행 ${meta.duplicateRows}개는 한 번만 담았어요.`);
  if (meta.orderAdjusted) issues.push("DOM 순서와 data-index가 달라 data-index 기준으로 정렬했어요.");
  if (meta.orderSource === "dom") issues.push("data-index를 확인하지 못해 DOM 순서를 그대로 사용했어요.");
  if (meta.missingIndexes.count > 0) {
    issues.push(
      `data-index 중간에 비어 있는 번호가 ${meta.missingIndexes.count}개 있어요 (예: ${meta.missingIndexes.sample.join(", ")}).`
    );
  }
  if (meta.skipped.length) {
    const byReason = {};
    for (const s of meta.skipped) byReason[s.reason] = (byReason[s.reason] || 0) + 1;
    const text = Object.entries(byReason)
      .map(([r, n]) => `${r} ${n}개`)
      .join(", ");
    issues.push(`읽지 못하고 건너뛴 항목 ${meta.skipped.length}개 (${text}).`);
  }
  if (meta.unclassified.length) {
    issues.push(
      `말풍선 유형(bg-bubble-user / bg-gray-sub1 / bg-gray-main)을 찾지 못한 항목 ${meta.unclassified.length}개.`
    );
  }
  if (meta.orphanChats.count > 0) {
    issues.push(
      `메시지 행(id가 message-MESSAGE-로 시작하는 요소) 밖에 .chat이 ${meta.orphanChats.count}개 더 있어요. 화면에는 보이는데 패널에 없는 메시지가 있는지 확인해 주세요. (내용 앞부분과 경로는 '자세한 진단 정보'에 있어요)`
    );
  }
  const avatarDiffers = messages.filter(
    (m) => m.type !== "narration" && m.avatar && m.speaker && m.avatar !== m.speaker
  ).length;
  if (avatarDiffers)
    issues.push(
      `이름 표시와 프로필 이미지 이름이 다른 메시지 ${avatarDiffers}개 (화면에 표시된 이름 기준으로 화자를 정했어요).`
    );
  const noSpeaker = messages.filter((m) => m.type !== "narration" && !m.speaker).length;
  if (noSpeaker) issues.push(`화자 이름을 읽지 못한 메시지 ${noSpeaker}개.`);
  return issues;
}

function renderEmptyChat() {
  const box = el("div", "empty");
  box.append(
    el("p", "", "아직 불러온 대화가 없어요."),
    el("p", "hint-text", "제타 채팅방에서 위의 '대화 불러오기'를 눌러 보세요.")
  );
  return box;
}

function renderErrorCard(error) {
  const card = el("article", "card error-card");
  card.append(el("p", "error-title", error.message));
  if (error.hints.length) {
    const ul = el("ul", "hint-list");
    for (const h of error.hints) ul.append(el("li", "", h));
    card.append(ul);
  }
  // 오류 코드·프레임 진단은 개발자 정보 (기본 숨김)
  const details = el("details", "dev-only");
  details.append(el("summary", "", `오류 정보 (${error.code})`));
  details.append(el("pre", "debug", error.detail ? stringify(error.detail) : "추가 정보 없음"));
  const copyBtn = el("button", "btn btn-ghost btn-small", "문제 정보 복사");
  copyBtn.type = "button";
  copyBtn.style.marginTop = "10px";
  copyBtn.addEventListener("click", () =>
    copyText(copyBtn, stringify({ code: error.code, message: error.message, detail: error.detail }), "문제 정보 복사")
  );
  card.append(details, copyBtn);
  return card;
}

function renderSummaryCard(messages, meta) {
  const card = el("article", "card");
  card.append(el("h3", "card-title", "불러온 대화"));

  const stat = el("div", "stat-row");
  stat.append(el("span", "stat-number", String(messages.length)), el("span", "stat-unit", "개의 메시지"));
  card.append(stat);

  const counts = el("div", "type-counts");
  for (const type of ["user", "narration", "character"]) {
    const n = messages.filter((m) => m.type === type).length;
    counts.append(el("span", `tag tag--${type}`, `${TYPE_LABEL[type]} ${n}`));
  }
  card.append(counts);

  // 범위 안내 (사용자용 한 줄). 번호 범위 등 상세는 개발자 정보
  const fc = meta.fullCollect;
  let note = "지금 제타 화면에 보이는 메시지만 불러왔어요. 처음부터 불러오려면 '전체 다시 확인'을 눌러 주세요.";
  if (fc) {
    note = fc.complete
      ? "처음 메시지부터 끝까지 순서대로 불러왔어요."
      : `일부만 불러왔을 수 있어요. ${COLLECT_REASON[fc.reason] || "다시 시도해 주세요."}`;
  }
  card.append(el("p", "hint-text", note));
  if (!fc && meta.indexRange)
    card.append(
      el(
        "p",
        "hint-text dev-only",
        `data-index ${meta.indexRange.first}–${meta.indexRange.last}${meta.indexRange.first > 0 ? " (이보다 위쪽 이전 메시지는 미포함)" : ""}`
      )
    );

  const foot = el("div", "summary-foot");
  foot.append(el("span", "", `${formatTime(meta.extractedAt)} 기준`));
  const copyBtn = el("button", "btn btn-ghost btn-small dev-only", "JSON 복사");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", () => copyJson(copyBtn));
  foot.append(copyBtn);
  card.append(foot);
  return card;
}

function renderSpeakersCard(messages) {
  const card = el("article", "card");
  card.append(el("h3", "card-title", "대화에 나온 인물"));

  // 같은 이름도 유형(사용자/등장인물) 다르면 따로 집계
  const map = new Map();
  for (const m of messages) {
    if (!m.speaker) continue;
    const key = `${m.type}:${m.speaker}`;
    const entry = map.get(key) || { name: m.speaker, type: m.type, count: 0 };
    entry.count++;
    map.set(key, entry);
  }

  if (map.size === 0) {
    card.append(el("p", "hint-text", "아직 이름을 확인한 인물이 없어요."));
    return card;
  }
  const wrap = el("div", "chips");
  for (const s of map.values()) {
    const chip = el("span", "speaker-chip");
    chip.append(
      el("span", `tag tag--${s.type}`, TYPE_LABEL[s.type]),
      el("b", "", s.name),
      el("span", "count", `${s.count}`)
    );
    wrap.append(chip);
  }
  card.append(wrap);
  if (messages.some((m) => m.type === "narration")) {
    card.append(el("p", "hint-text dev-only", "나레이션은 화자 이름을 확인할 수 없어 화자 없음(null)으로 처리해요."));
  }
  return card;
}

function renderIssuesCard(issues, meta) {
  const card = el("article", "card issue-card dev-only");
  card.append(el("h3", "card-title", "추출 진단 (개발자 정보)"));
  const ul = el("ul", "issue-list");
  for (const text of issues) ul.append(el("li", "", text));
  card.append(ul);

  const details = el("details");
  details.append(el("summary", "", "자세한 진단 정보"));
  const {
    skipped,
    unclassified,
    orphanChats,
    missingIndexes,
    indexRange,
    orderSource,
    orderAdjusted,
    rowCount,
    looseRows,
    inactiveSlides,
  } = meta;
  details.append(
    el(
      "pre",
      "debug",
      stringify({
        rowCount,
        looseRows,
        inactiveSlides,
        indexRange,
        orderSource,
        orderAdjusted,
        missingIndexes,
        skipped,
        unclassified,
        orphanChats,
      })
    )
  );
  card.append(details);
  return card;
}

function renderMessage(m) {
  const wrap = el("article", `msg msg--${m.type}`);
  const head = el("header", "msg-head");
  head.append(el("span", `tag tag--${m.type}`, TYPE_LABEL[m.type]));
  if (m.speaker) head.append(el("strong", "msg-speaker", m.speaker));
  // 표시 이름 ≠ 프로필 이미지 이름이면 참고용 병기
  if (m.type !== "narration" && m.avatar && m.speaker && m.avatar !== m.speaker) {
    head.append(el("span", "msg-avatar dev-only", `아바타: ${m.avatar}`));
  }
  head.append(el("span", "msg-order dev-only", `#${m.order}`));
  // textContent만 사용 → 메시지 속 HTML 태그는 글자 그대로 표시
  wrap.append(head, el("div", "msg-body", m.content));
  return wrap;
}

function renderChat() {
  const container = document.getElementById("panel-chat");
  container.replaceChildren();

  if (state.error) {
    container.append(renderErrorCard(state.error));
    return;
  }
  if (!state.conversation) {
    container.append(renderEmptyChat());
    return;
  }

  const { messages, meta } = state.conversation;
  container.append(renderSummaryCard(messages, meta), renderSpeakersCard(messages));
  const issues = collectIssues(meta, messages);
  if (issues.length) container.append(renderIssuesCard(issues, meta));

  const list = el("div", "msg-list");
  for (const m of messages) list.append(renderMessage(m));
  container.append(list);
}

// 클립보드 복사 (버튼 클릭 시에만, 외부 전송 없음)
async function copyText(button, text, label) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "복사됨";
  } catch (err) {
    console.error("[Zeta Companion] 복사 실패:", err);
    button.textContent = "복사 실패";
  }
  setTimeout(() => {
    button.textContent = label;
  }, 1500);
}

// 요청 형태(speaker, type, content, order)만 복사
async function copyJson(button) {
  if (!state.conversation) return;
  const data = state.conversation.messages.map(({ speaker, type, content, order }) => ({
    speaker,
    type,
    content,
    order,
  }));
  await copyText(button, JSON.stringify(data, null, 2), "JSON 복사");
}

let statusTimer = null;
const setStatus = (text, kind) => setStatusRaw(text, kind);
function setStatusRaw(text, kind = "") {
  const status = document.getElementById("load-status");
  status.textContent = text;
  status.className = `source-status${kind ? ` is-${kind}` : ""}`;
  // 완료 문구는 잠깐만 표시 (경고·오류는 유지)
  clearTimeout(statusTimer);
  if (kind === "ok")
    statusTimer = setTimeout(() => {
      if (status.textContent === text) {
        status.textContent = "";
        status.className = "source-status";
      }
    }, 4000);
}

// ---------- 5단계: 전체 대화 수집 (content.js 스크롤 수집, 여기선 시작/진행/취소) ----------
const MSG_COLLECT = {
  start: "zeta-companion/collect-start",
  status: "zeta-companion/collect-status",
  cancel: "zeta-companion/collect-cancel",
  pause: "zeta-companion/collect-pause",
};
const COLLECT_REASON = {
  TOP_NOT_REACHED: "맨 위까지 올라가지 못했어요",
  STEP_LIMIT: "대화가 너무 길어 중간에 멈췄어요",
  SCROLL_NOT_MOVING: "채팅 화면이 스크롤되지 않았어요",
  SCROLL_DIRECTION: "채팅 화면을 위로 올리지 못했어요",
  TIME_LIMIT: "시간이 오래 걸려 중간에 멈췄어요",
  START_MARKER_NOT_FOUND: "대화의 맨 처음까지 갔는지 확인하지 못했어요",
  UNSTABLE_LOADING: "불러오는 중에도 대화가 계속 바뀌어 확정하지 못했어요",
  INDEX_GAP: "빠진 메시지가 있을 수 있어요",
  DUPLICATE_INDEX: "메시지 순서를 확정하지 못했어요",
  DUPLICATE_ROW_KEY: "메시지 순서를 확정하지 못했어요",
  ORDER_MISMATCH: "메시지 순서를 확정하지 못했어요",
  INVALID_INDEX: "메시지 순서를 확정하지 못했어요",
  ROW_ID_MISMATCH: "메시지를 정확히 구분하지 못했어요",
  ORDER_UNCERTAIN: "일부 메시지의 순서를 확정하지 못했어요",
  CANCELLED: "중단했어요",
  ROOM_CHANGED: "다른 채팅방으로 이동해서 멈췄어요",
  TAB_HIDDEN: "제타 탭이 보이지 않는 동안 진행이 멈췄어요",
  PAGE_RELOADED: "페이지가 새로고침돼서 멈췄어요",
  TAB_CLOSED: "제타 탭이 닫혀서 멈췄어요",
  NO_ACTIVE_JOB: "진행 중인 수집을 찾지 못했어요",
  COLLECT_FAILED: "불러오는 중 문제가 생겼어요",
};
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
state.cancelCollect = false;
state.forceFull = false;

// 실패 사유 + 어느 단계에서 멈췄는지 (순서 확인 단계 사유는 따로 표시)
const VERIFY_REASONS = [
  "INVALID_INDEX",
  "DUPLICATE_INDEX",
  "DUPLICATE_ROW_KEY",
  "INDEX_GAP",
  "ORDER_MISMATCH",
  "UNSTABLE_LOADING",
];
function collectFailText(reason, detail) {
  const why = COLLECT_REASON[reason] || "원인 불명";
  const verify = VERIFY_REASONS.includes(reason) || detail?.stage === "verify" || detail?.stage === "verify-top";
  const text = verify ? `대화 순서 확인 단계: ${why}` : detail?.stage === "scan" ? `이전 대화 확인 단계: ${why}` : why;
  // 개발자 모드: 정확한 사유 코드와 상세값(번호·개수 등 메타 정보만, 대화 내용 없음)을 함께 표시
  if (document.body.classList.contains("dev-mode") && reason) {
    let d = "";
    try {
      d = detail ? JSON.stringify(detail).slice(0, 220) : "";
    } catch (_) {}
    return `${text} [${reason}${d ? " " + d : ""}]`;
  }
  return text;
}

// 수집 단계 문구 (content.js progress.phase: bottom → scan → verify → restore → done)
function collectProgressText(p) {
  state.collectLoaded = p.loaded;
  window.ZetaAnalysis?.renderStats?.(); // 현황 '수집 중' 갱신
  if (p.phase === "bottom") return "최신 대화 확인 중…";
  if (p.phase === "verify") return "대화 순서 확인 중…";
  if (p.phase === "restore") return "화면 위치 되돌리는 중…";
  if (p.phase === "done") return "마무리하는 중…";
  const head = p.atTop ? "처음 부분 확인 중" : p.waiting ? "이전 대화 불러오는 중" : "대화 불러오는 중";
  return `${head}… (${p.loaded}개)`;
}

// 수집 시작(또는 진행 중인 작업에 붙기) + 진행 폴링. 작업은 content script가 실행하고 패널은 보여주기만 함
// opts.attach: 이미 진행 중인 작업에 붙기만 / opts.resume: 저장된 체크포인트에서 이어서
async function fullCollectConversation(base, onProgress, { attach = false, resume = false, anchors = null } = {}) {
  const { tabId, frameId } = base.meta;
  const roomId = ZetaStore.roomIdFromUrl(base.meta.tabUrl);
  const send = (type, extra = {}) => chrome.tabs.sendMessage(tabId, { type, ...extra }, { frameId });
  if (!attach) {
    const start = await send(MSG_COLLECT.start, {
      roomId,
      roomTitle: (await window.ZetaRoomJobs?.titleFor(tabId, roomId)) || "",
      tabId,
      frameId,
      resume,
      ...(anchors ? { anchors, noCheckpoint: true } : {}),
    }); // 따라잡기: 기존 체크포인트 보존 위해 체크포인트 없이
    if (!start?.ok) throw new Error(start?.error?.message || "전체 수집을 시작하지 못했어요.");
    if (start.reused && start.sameRoom === false)
      throw new Error("다른 채팅방의 수집이 아직 진행 중이에요. 끝난 뒤 다시 눌러 주세요.");
  }
  let cancelSent = false;
  for (;;) {
    await sleepMs(350);
    if (state.cancelCollect && !cancelSent) {
      cancelSent = true;
      await send(MSG_COLLECT.cancel).catch(() => {});
    }
    const st = await send(MSG_COLLECT.status);
    if (!st?.ok) throw new Error(st?.error?.message || "수집 상태를 확인하지 못했어요.");
    onProgress(st.progress, st);
    if (st.state === "running") continue;
    if (st.state === "error") throw new Error(st.error?.message || "수집 중 오류가 났어요.");
    const r = st.result;
    r.meta = {
      ...r.meta,
      jobId: st.jobId,
      frameId,
      tabId,
      tabUrl: base.meta.tabUrl,
      tabTitle: base.meta.tabTitle,
      framesChecked: base.meta.framesChecked,
      indexRange: base.meta.indexRange,
    };
    return r;
  }
}

function setupChatLoader(activateTab) {
  const button = document.getElementById("load-chat");
  // 수집 중단: 별도 버튼 없이 메인 버튼이 "수집 중단"으로 전환됨 (analysisUi.mainModel)
  const cancelCollect = () => {
    state.cancelCollect = true;
    setStatusRaw("수집을 중단하는 중…", "");
    window.ZetaAnalysis?.updateMainButton?.();
  };
  const CS = () => window.ZetaCollectStore;
  const handledJobs = new Set();
  // opts.attach: 진행 중인 작업에 붙기 / opts.adopt: 패널이 없는 동안 끝난 작업 결과 가져오기
  async function runLoad(opts = {}) {
    if (state.loading || window.ZetaCharacters?.isBusy()) return;
    state.loading = true;
    const startTab = await getActiveTab().catch(() => null);
    const runRoom = startTab && isZetaUrl(startTab.url) ? ZetaStore.roomIdFromUrl(startTab.url) : null;
    state.loadRoom = runRoom; // 이 작업이 속한 방 (다른 방으로 이동해도 바뀌지 않음)
    const inRoom = () =>
      !runRoom ||
      !window.ZetaRoomJobs ||
      window.ZetaRoomJobs._current() === runRoom ||
      window.ZetaRoomJobs._current() === null;
    const setStatus = (text, kind) => {
      if (inRoom()) setStatusRaw(text, kind);
    }; // 다른 방에서는 이 작업의 안내 문구를 현재 화면에 쓰지 않음 (다른 채팅방 작업 영역이 대신 표시)
    state.collectLoaded = null;
    window.ZetaAnalysis?.renderStats?.();
    button.disabled = true;
    window.ZetaAnalysis?.updateMainButton?.();
    setStatus(opts.attach ? "진행 중인 수집을 이어서 보여드릴게요…" : "불러오는 중…");
    let completedRoom = null;
    try {
      let data = opts.adopt || (await fetchConversation());
      const roomId = ZetaStore.roomIdFromUrl(data.meta?.tabUrl);
      // 5단계: 처음/"전체 다시 확인"이면 위로 스크롤해 처음까지 수집, 이후엔 현재 화면의 새 메시지만
      if (
        !opts.adopt &&
        window.ZetaAnalysis &&
        (opts.attach || (await window.ZetaAnalysis.needsFullScan(data, state.forceFull)))
      ) {
        state.cancelCollect = false;
        state.collecting = true;
        window.ZetaAnalysis?.updateMainButton?.(); // 메인 버튼 → 수집 중단
        let resume = false,
          anchors = null;
        if (!opts.attach && roomId && CS()) {
          anchors = (await window.ZetaAnalysis?.catchupAnchors?.(data, state.forceFull)) || null; // 저장분이 있으면 새 메시지만 따라잡기
          const m = await CS()
            .loadMeta(roomId)
            .catch(() => null);
          resume = !anchors && !state.forceFull && !!m && CS().RESUMABLE.includes(m.state) && m.count > 0; // 중단된 체크포인트 있으면 이어서
          if (!resume && !anchors && m)
            await CS()
              .clear(roomId)
              .catch(() => {}); // 처음부터 다시: 이전 체크포인트 정리 (따라잡기는 기존 체크포인트를 건드리지 않음)
        }
        setStatus(
          anchors
            ? "새 대화만 이어서 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
            : resume
              ? "저장된 수집분에서 이어서 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
              : "처음부터 불러오는 중이에요. 채팅 화면이 위아래로 움직일 수 있어요."
        );
        try {
          data = await fullCollectConversation(data, (p) => setStatus(collectProgressText(p)), {
            attach: !!opts.attach,
            resume,
            anchors,
          });
        } catch (err) {
          console.error("[Zeta Companion] 전체 수집 실패:", err?.message);
          data.meta.fullCollect = {
            complete: false,
            reason: "COLLECT_FAILED",
            loaded: data.messages.length,
            message: err?.message,
          };
        } finally {
          state.collecting = false;
          state.forceFull = false;
        }
      }
      state.conversation = data;
      state.error = null;
      const fc = data.meta.fullCollect;
      if (fc?.complete) completedRoom = roomId;
      if (fc?.complete && data.meta?.jobId) handledJobs.add(data.meta.jobId); // 완료 처리한 작업은 복구 때 다시 가져오지 않음 (중단된 작업은 같은 id로 재개되므로 제외)
      setStatus(
        fc
          ? fc.complete
            ? fc.mode === "catchup"
              ? `새 대화를 이어서 불러왔어요. (이어 붙인 구간 ${data.messages.length}개 확인)`
              : `대화 ${data.messages.length}개를 처음부터 끝까지 불러왔어요.`
            : `모은 ${data.messages.length}개는 저장돼 있어요. (${collectFailText(fc.reason, fc.detail)})`
          : `대화 ${data.messages.length}개를 불러왔어요.`,
        fc && !fc.complete ? "error" : "ok"
      );
    } catch (err) {
      console.error("[Zeta Companion]", err);
      state.conversation = null; // 다른 방 오래된 데이터 오해 방지
      state.error = toUiError(err);
      setStatus(state.error.message, "error");
    } finally {
      state.loading = false;
      state.loadRoom = null;
      state.collectLoaded = null;
      button.disabled = false;
      state.collecting = false;
      renderChat();
      refreshNotice(); // 탭은 그대로 유지 (대화 기록은 개발자용)
      // 3단계: 대화 로드 후 프로필 자동 수집 (백그라운드, 대기 안 함)
      // 4단계: 수집 끝난 뒤(팝업 충돌 방지) AI 분석. 동의·키 없으면 API 호출 없이 안내만 갱신
      const fcDone = state.conversation?.meta?.fullCollect;
      if (state.conversation && !(fcDone && fcDone.complete !== true)) {
        // 수집 완료(또는 빠른 불러오기)일 때만 프로필·분석
        const conv = state.conversation;
        state.pipelineBusy = true; // 프로필·분석이 끝날 때까지 메인 버튼 잠금
        const collecting = window.ZetaCharacters
          ? Promise.resolve(window.ZetaCharacters.collect(conv)).catch(() => {})
          : Promise.resolve();
        collecting
          .then(() => (window.ZetaAnalysis ? window.ZetaAnalysis.onConversationLoaded(conv) : null))
          .then(() => finishCheckpoint(completedRoom))
          .catch(() => {})
          .then(() => {
            state.pipelineBusy = false;
            window.ZetaAnalysis?.updateMainButton?.();
          });
      }
      window.ZetaAnalysis?.updateMainButton?.();
    }
  }

  // 완료된 체크포인트는 zc:conv에 반영된 것을 확인한 뒤에만 정리 (반영 실패 시 남겨서 다음에 다시 가져옴)
  async function finishCheckpoint(roomId) {
    if (!roomId || !CS()) return;
    const conv = await window.AiStore?.loadConversation(roomId).catch(() => null);
    if (conv?.sync?.initialCollectionCompleted)
      await CS()
        .clear(roomId)
        .catch(() => {});
  }

  // 패널을 열었을 때/탭·방이 바뀌었을 때: 진행 중 작업에 붙기, 끝난 작업 가져오기, 중단된 작업 안내
  let restoring = false;
  async function restoreCollect() {
    if (state.loading || restoring || !CS()) return;
    restoring = true;
    try {
      const tab = await getActiveTab();
      const roomId = tab?.id && isZetaUrl(tab.url) ? ZetaStore.roomIdFromUrl(tab.url) : null;
      if (!roomId) return;
      const meta = await CS().loadMeta(roomId);
      if (!meta) return;
      if (meta.state === "running" || meta.state === "verifying") {
        const alive = await probeJob(tab.id);
        if (alive) {
          await runLoad({ attach: true });
          return;
        }
        if (Date.now() - (meta.updatedAt || 0) > 8000)
          await CS().patchMeta(roomId, { state: "interrupted", reason: "NO_ACTIVE_JOB" });
        else return;
      }
      const cur = await CS().loadMeta(roomId);
      if (cur.state === "complete") {
        if (handledJobs.has(cur.jobId)) return;
        handledJobs.add(cur.jobId);
        const saved = await CS().load(roomId);
        if (saved?.messages.length) {
          const base = {
            ok: true,
            messages: saved.messages,
            meta: {
              ...(cur.contentMeta || {}),
              jobId: cur.jobId,
              fullCollect: cur.fullCollect,
              tabId: tab.id,
              frameId: cur.frameId,
              tabUrl: tab.url,
              tabTitle: window.ZetaRoomJobs?.titleOf(roomId) || "",
            },
          };
          await runLoad({ adopt: base });
        }
      } else if (CS().RESUMABLE.includes(cur.state)) {
        // 안내 문구는 지금 화면의 방과 작업의 방이 같을 때만
        const nowTab = await getActiveTab();
        const nowRoom = nowTab?.id && isZetaUrl(nowTab.url) ? ZetaStore.roomIdFromUrl(nowTab.url) : null;
        if (nowRoom !== roomId || (cur.roomId && cur.roomId !== roomId)) return;
        setStatus(`모은 ${cur.count}개는 저장돼 있어요. (${collectFailText(cur.reason, cur.detail)})`, "error");
      }
    } catch (err) {
      console.debug("[Zeta Companion] 수집 상태 복구 실패:", err?.message);
    } finally {
      restoring = false;
    }
  }

  // 진행 중인 content job이 실제로 살아 있는지 (재주입해도 job은 유지됨)
  async function probeJob(tabId) {
    try {
      const frameIds = await injectIntoFrames(tabId);
      for (const frameId of frameIds) {
        const st = await chrome.tabs.sendMessage(tabId, { type: MSG_COLLECT.status }, { frameId }).catch(() => null);
        if (st?.ok && st.state === "running") return true;
      }
    } catch {
      /* 연결 실패 = 없음 */
    }
    return false;
  }

  // 메인 버튼: 상태에 따라 분석/재시도/불러오기 (문구·action은 analysisUi.updateMainButton이 결정)
  button.addEventListener("click", () => {
    const act = state.forceFull ? "load" : button.dataset.action;
    if (act === "analyze") window.ZetaAnalysis?.analyzeNow();
    else if (act === "retry") window.ZetaAnalysis?.retryNow();
    else if (act === "cancel")
      window.ZetaAnalysis?.cancelNow(); // AI 분석 중단 (수집 중단과 별개)
    else if (act === "cancel-collect")
      cancelCollect(); // 대화 수집 중단
    else if (act === "settings") showSettings();
    else if (act !== "none") runLoad();
  });
  window.ZetaRoomJobs?.onRoomChange((room) => {
    // 방이 바뀌면 이전 방의 상태 문구·수집 중단 버튼이 남지 않게 정리 (새 방의 상태는 아래 복구가 다시 채움)
    if (state.loadRoom && state.loadRoom === room) return; // 작업 중이던 방으로 돌아옴 → 그대로
    setStatusRaw("", "");
    window.ZetaAnalysis?.updateMainButton?.();
  });
  restoreCollect();
  let restoreTimer = null;
  const scheduleRestore = () => {
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(restoreCollect, 400);
  };
  chrome.tabs.onActivated.addListener(scheduleRestore);
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.url) scheduleRestore();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(changes).some((k) => /^zc:collect:[^:]+$/.test(k))) scheduleRestore();
  });
}

// ---------- 개발자 정보 표시 / 설정 열기 ----------
// .dev-only 요소는 기본 숨김. 체크 시 body.dev-mode (보기 설정만 localStorage에 기억)
function setupDevMode() {
  const box = document.getElementById("dev-mode");
  let on = false;
  try {
    on = localStorage.getItem("zc:dev") === "1";
  } catch {
    /* 저장소 불가 → 기본 숨김 */
  }
  const apply = (v) => {
    document.body.classList.toggle("dev-mode", v);
    if (box) box.checked = v;
  };
  apply(on);
  box?.addEventListener("change", () => {
    apply(box.checked);
    try {
      localStorage.setItem("zc:dev", box.checked ? "1" : "0");
    } catch {
      /* 무시 */
    }
  });
}

// ---------- 설정 화면 (메인과 별도 화면) ----------
// 메인 DOM은 숨기기만 함 → 선택 탭·분석 결과·상태 그대로 유지. 이벤트는 한 번만 등록
function showSettings() {
  document.getElementById("main-view").hidden = true;
  document.getElementById("settings-view").hidden = false;
  window.scrollTo?.(0, 0);
  document.getElementById("settings-back")?.focus();
}
function hideSettings() {
  document.getElementById("settings-view").hidden = true;
  document.getElementById("main-view").hidden = false;
  document.getElementById("open-settings")?.focus();
}
function setupSettingsView() {
  document.getElementById("open-settings")?.addEventListener("click", showSettings);
  document.getElementById("settings-back")?.addEventListener("click", hideSettings);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !document.getElementById("settings-view").hidden) hideSettings();
  });
}

// ---------- 시작 ----------
document.addEventListener("DOMContentLoaded", () => {
  setupDevMode();
  setupSettingsView();
  const activate = setupTabs();
  renderChat();
  setupChatLoader(activate);
});
