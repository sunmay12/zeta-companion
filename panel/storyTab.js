// storyTab.js — 스토리 요약 탭(빈 화면 안내, renderStoryTab)
// analysisUi.js에서 이동(코드 변경 없음). 앞 파일(analysisUi) 필요
(() => {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const { $, Core, evidenceNode, hasAnalysis, msgById, reviewTag, view } = S.ui;

  // ---------- 스토리 요약 탭 ----------
  // 분석 결과 없을 때의 자연스러운 빈 화면 (임의 예시 데이터 없음)
  function renderEmptyGuide(panel, title, desc) {
    panel.replaceChildren();
    const c = el("article", "card empty-card");
    c.append(el("h3", "empty-card-title", title), el("p", "hint-text", desc));
    panel.append(c);
  }

  function renderStoryTab() {
    const panel = $("panel-story");
    if (!panel) return;
    const real = hasAnalysis();
    if (!real) {
      view.storyReal = false;
      renderEmptyGuide(panel, "아직 정리된 이야기가 없어요", "대화를 분석하면 줄거리와 주요 사건이 여기에 정리돼요.");
      return;
    }
    view.storyReal = true;
    panel.replaceChildren();
    const s = view.analysis.story;
    // 사건은 근거 메시지의 현재 대화 순서로 정렬 (과거 메시지가 늦게 끼어도 시간순 유지)
    const ordNow = (e) => Math.max(-1, ...(e.evidence || []).map((id) => msgById().get(id)?.order ?? -1));
    const events = Core.pickMajorEvents(view.analysis.events)
      .slice()
      .sort((a, b) => ordNow(a) - ordNow(b) || String(a.createdAt).localeCompare(String(b.createdAt)));

    const summary = el("article", "card");
    summary.append(el("h3", "card-title", "지금까지의 이야기"));
    summary.append(el("p", "", s.summary || "아직 요약할 정보가 부족해요."));
    panel.append(summary);

    const evCard = el("article", "card");
    evCard.append(el("h3", "card-title", "주요 사건"));
    {
      const all = view.analysis.events.filter((e) => !e.hidden).length;
      if (all > events.length)
        evCard.append(el("p", "profile-meta dev-only", `핵심 ${events.length}개만 표시 (저장된 사건 ${all}개)`));
    }
    if (events.length) {
      const list = el("ol", "timeline");
      for (const e of events) {
        const li = el("li");
        const ttl = el("strong", "", e.title);
        if (e.status === "planned") ttl.append(el("span", "count-chip", "예정"));
        if (e.needsReview) ttl.append(reviewTag());
        li.append(ttl);
        if (e.description) li.append(el("span", "", e.description));
        const ev = evidenceNode(e.evidence);
        if (ev) {
          ev.classList.add("dev-only");
          li.append(ev);
        } // 관련 대화 보기는 개발자 모드에서만 (근거 데이터는 그대로)
        list.append(li);
      }
      evCard.append(list);
    } else evCard.append(el("p", "profile-empty", "아직 정리된 주요 사건이 없어요."));
    panel.append(evCard);

    const cur = el("article", "card current-card");
    cur.append(el("h3", "card-title", "현재 상황"));
    cur.append(el("p", "", s.currentSituation || "아직 정보가 부족해요."));
    const cev = evidenceNode(s.currentSituationEvidence);
    if (cev) {
      cev.classList.add("dev-only");
      cur.append(cev);
    } else if (s.currentSituation) cur.append(el("p", "profile-meta dev-only", "근거 메시지가 연결되지 않았어요."));
    panel.append(cur);

    const ch = el("article", "card");
    ch.append(el("h3", "card-title", "최근 달라진 점"));
    if (Core.displayChanges(view.analysis).length) {
      const ul = el("ul", "plain-list");
      for (const c of Core.displayChanges(view.analysis)) {
        // 의미 중복 통합·현재 상황과 겹치는 것 제외·중요한 변화 최대 3개 (나머지는 데이터에 보관)
        const li = el("li", "", c.text);
        const ev = evidenceNode(c.evidence);
        if (ev) {
          ev.classList.add("dev-only");
          li.append(ev);
        } // 관련 대화 보기는 개발자 모드에서만 (근거 데이터는 그대로)
        ul.append(li);
      }
      ch.append(ul);
    } else ch.append(el("p", "profile-empty", "최근 달라진 점이 아직 없어요."));
    panel.append(ch);
  }

  Object.assign(S.ui, {
    renderEmptyGuide,
    renderStoryTab,
  });
})();
