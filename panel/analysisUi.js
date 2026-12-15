// analysisUi.js — AI 분석 화면: 설정/동의, 상태줄, 스토리·관계도 탭, 등장인물 탭 분석 영역
// 분석 로직 없음 (analysisService 호출 + 저장 결과 렌더). 전부 textContent → AI 응답 HTML 실행 방지
// 의존: sidepanel.js(el, renderStory, renderRelations, MOCK_DATA, setStatus, getActiveTab, isZetaUrl), storage.js(ZetaStore), aiStore/analysisCore/analysisService/modelAdapter/geminiProvider/aiConfig

(() => {
  "use strict";

  const Core = window.AnalysisCore;
  const view = { roomId: null, status: null, conv: null, analysis: null, error: null, userProfile: null, charImages: new Map(), storyReal: false, relReal: false, settings: null };
  let service = null;

  const $ = (id) => document.getElementById(id);
  const nameKey = (s) => Core.nameKey(s);

  // ---------- 서비스 조립 (여기서만 구체 클래스들을 연결) ----------
  async function getProfiles(roomId) {
    try {
      const room = await ZetaStore.loadRoom(roomId);
      return Object.values(room.characters)
        .filter((c) => c.originalProfile?.description)
        .map((c) => ({ name: c.name, description: c.originalProfile.description }));
    } catch {
      return [];
    }
  }

  function buildService() {
    return window.AnalysisService.createService({
      store: window.AiStore, core: Core, adapter: window.ModelAdapter, config: window.ZetaAIConfig,
      getProfiles,
      onChange: (roomId) => { if (roomId === view.roomId) refresh(); },
    });
  }

  async function currentRoomId() {
    try {
      const tab = await getActiveTab();
      return tab && isZetaUrl(tab.url) ? ZetaStore.roomIdFromUrl(tab.url) : null;
    } catch {
      return null;
    }
  }

  // ---------- 상태 불러오기 + 다시 그리기 ----------
  let refreshing = false, again = false;
  async function refresh() {
    if (refreshing) { again = true; return; }
    refreshing = true;
    try {
      do {
        again = false;
        const roomId = await currentRoomId();
        if (roomId !== view.roomId) view.error = null;
        view.roomId = roomId;
        view.settings = await window.AiStore.getSettings();
        if (roomId) {
          [view.conv, view.analysis, view.status] = await Promise.all([
            window.AiStore.loadConversation(roomId), window.AiStore.loadAnalysis(roomId), service.status(roomId),
          ]);
          view.userProfile = await loadUserProfile(roomId);
          view.charImages = await loadCharImages(roomId);
        } else {
          view.conv = view.analysis = null;
          view.status = null;
          view.userProfile = null;
          view.charImages = new Map();
        }
        renderAll();
      } while (again);
    } catch (err) {
      view.error = err?.message || "분석 데이터를 읽지 못했어요.";
      renderStatus();
    } finally {
      refreshing = false;
    }
  }

  const hasAnalysis = () => !!view.analysis && (view.analysis.characters.length > 0 || !!view.analysis.story?.summary);

  function renderAll() {
    renderSettingsChip();
    renderStatus();
    renderStoryTab();
    renderRelationsTab();
    if (window.ZetaCharacters?.rerender) window.ZetaCharacters.rerender();
    if (typeof refreshNotice === "function") refreshNotice();
  }

  // ---------- 근거(메시지 ID → 원문 일부) ----------
  const msgById = () => new Map((view.conv?.messages || []).map((m) => [m.id, m]));
  const snippet = (s, n = 70) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

  function evidenceNode(ids, label = "근거") {
    const list = (ids || []).map((id) => msgById().get(id)).filter(Boolean);
    if (!list.length) return null;
    const d = el("details", "evidence");
    d.append(el("summary", "", `${label} ${list.length}개`));
    const ul = el("ul", "evidence-list");
    for (const m of list) {
      const li = el("li");
      li.append(el("span", "ev-who", m.type === "narration" ? "나레이션" : m.speaker || "?"), el("span", "ev-text", `“${snippet(m.content.replace(/\s+/g, " "))}”`));
      ul.append(li);
    }
    d.append(ul);
    return d;
  }

  const reviewTag = () => el("span", "review-tag", "재검토 필요");

  // ---------- 상태줄 ----------
  const SETUP_TEXT = {
    DISABLED: "AI 분석이 꺼져 있어요. 설정에서 켜면 새 대화를 자동으로 분석해요.",
    NO_CONSENT: "AI 분석을 쓰려면 설정에서 데이터 전송 안내를 확인하고 동의해 주세요.",
    NO_KEY: "설정에서 Gemini API Key를 입력해 주세요.",
  };

  const reasonText = (r) => (typeof COLLECT_REASON !== "undefined" ? COLLECT_REASON[r] : null) || r || "원인 불명";

  function renderStatus() {
    const box = $("ai-status");
    if (!box) return;
    box.replaceChildren();
    const st = view.status;
    const mode = st?.mode === "initial" ? "전체 대화" : "신규 대화";
    let chip = "분석 준비 중", kind = "idle", text = "제타 채팅방에서 대화를 불러오면 분석해요.";
    const actions = [];
    if (view.error) { chip = "분석 실패"; kind = "error"; text = view.error; }
    else if (st) {
      const pend = st.pending ? ` (대기 ${st.pending}개)` : "";
      if (st.state === "analyzing") {
        const p = st.progress;
        chip = "분석 중"; kind = "busy";
        text = p ? `${mode} 분석 중… ${p.done}/${p.total}개 완료` : `${mode}을 분석하고 있어요…`;
      }
      else if (st.state === "setup") { chip = st.pending ? "새로운 대화가 추가됨" : "분석 준비 중"; kind = "idle"; text = `${SETUP_TEXT[st.reason]}${pend}`; actions.push(["설정 열기", openSettings]); }
      else if (st.state === "failed") { chip = "분석 실패"; kind = "error"; text = `${st.error?.message || "알 수 없는 오류"}${pend} 저장된 분석과 완료한 구간은 그대로예요. 다시 시도하면 남은 부분부터 이어서 분석해요.`; actions.push(["이어서 분석", runNow]); }
      else if (st.state === "new-messages") { chip = "새로운 대화가 추가됨"; kind = "warn"; text = `${st.mode === "initial" ? "전체 대화 분석 대기" : "신규 대화"} ${st.pending}개.`; actions.push(["분석 실행", runNow]); }
      else if (st.state === "done") { chip = "분석 완료"; kind = "ok"; text = "추가 분석할 대화 없음."; }
      if (st.state === "done" || st.state === "new-messages") {
        if (st.warnings) text += ` 근거를 확인하지 못한 항목 ${st.warnings}개는 저장하지 않았어요.`;
      }
      if (st.counts?.failed && st.state !== "analyzing") actions.push([`분석 실패 ${st.counts.failed}개 다시 시도`, retryFailed]);
      if (st.hasAnalysis && st.state !== "analyzing") actions.push(["분석 초기화", resetAnalysis, true]);
    }
    const left = el("div", "ai-status-main");
    left.append(el("span", `status-chip is-${kind}`, chip), el("span", "ai-status-text", text));
    box.append(left);

    // 수집 상태(원본)와 분석 상태는 분리 표시
    if (st?.counts?.total) {
      const c = st.counts;
      const line = el("div", "ai-counts");
      line.append(
        el("span", "", `수집 ${c.total}개`),
        el("span", "", `분석 완료 ${c.completed}`),
        el("span", "", `대기 ${c.pending}`),
      );
      if (c.needs_review) line.append(el("span", "warn", `재검토 ${c.needs_review}`));
      if (c.failed) line.append(el("span", "bad", `실패 ${c.failed}`));
      box.append(line);
      const sync = st.sync || {};
      const coll = el("div", "ai-collect");
      if (sync.initialCollectionCompleted) coll.append(el("span", "ok", "✓ 전체 대화 수집 완료 (처음까지 확인)"));
      else coll.append(el("span", "warn", sync.lastCollectionComplete === false ? `전체 대화 수집 여부를 확인할 수 없음 (${reasonText(sync.reason)})` : "전체 대화 수집 전 — '대화 불러오기'를 누르면 처음까지 수집해요"));
      if (st.unplaced) coll.append(el("span", "bad", `순서를 확정하지 못한 메시지 ${st.unplaced}개는 분석에 넣지 않았어요`));
      if (st.reviewItems) coll.append(el("span", "warn", `수정된 메시지에 기반한 분석 ${st.reviewItems}건 재검토 필요`));
      box.append(coll);
      if (sync.initialCollectionCompleted) actions.push(["전체 다시 확인(수정 감지)", requestFullScan, true]);
      else if (sync.lastCollectionComplete === false) actions.push(["전체 수집 다시 시도", requestFullScan]);
    }
    if (actions.length) {
      const row = el("div", "ai-status-actions");
      for (const [label, fn, ghost] of actions) {
        const b = el("button", `btn btn-small${ghost ? " btn-ghost" : ""}`, label);
        b.type = "button";
        b.addEventListener("click", fn);
        row.append(b);
      }
      box.append(row);
    }
  }

  async function retryFailed() {
    if (!view.roomId) return;
    await service.retryFailedMessages(view.roomId);
    await runNow();
  }

  const openSettings = () => { const d = $("ai-settings"); d.open = true; d.scrollIntoView?.({ block: "nearest" }); };

  async function runNow() {
    if (!view.roomId) return;
    const r = await service.run(view.roomId).catch((e) => ({ error: { message: e.message } }));
    if (r?.error && !["DISABLED", "NO_CONSENT", "NO_KEY"].includes(r.error.code)) view.error = null;
    await refresh();
  }

  async function resetAnalysis() {
    if (!view.roomId) return;
    if (!window.confirm("이 대화방의 AI 분석 결과를 지울까요? (대화 원문과 캐릭터 프로필은 유지돼요)")) return;
    try { await service.resetAnalysis(view.roomId); } catch (err) { view.error = err.message; }
    await refresh();
  }

  // ---------- 설정 ----------
  function renderSettingsChip() {
    const chip = $("ai-setting-chip");
    if (!chip) return;
    const s = view.settings;
    const g = s ? service.gate(s) : "NO_KEY";
    chip.textContent = g ? (g === "DISABLED" ? "꺼짐" : "설정 필요") : "켜짐";
    chip.className = `status-chip is-${g ? "idle" : "ok"}`;
    $("ai-consent").checked = !!s && s.consentVersion === window.ZetaAIConfig.consentVersion;
    $("ai-enabled").checked = !!s?.enabled;
  }

  const msg = (text, kind = "") => { const m = $("ai-settings-msg"); m.textContent = text; m.className = `ai-msg${kind ? ` is-${kind}` : ""}`; };

  async function setupSettings() {
    const s = await window.AiStore.getSettings();
    $("ai-key").value = s.apiKey || "";

    $("ai-key-toggle").addEventListener("click", () => {
      const input = $("ai-key");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("ai-key-toggle").textContent = show ? "숨김" : "표시";
      $("ai-key-toggle").setAttribute("aria-pressed", String(show));
    });

    $("ai-key-save").addEventListener("click", async () => {
      const key = $("ai-key").value.trim();
      if (!key) { msg("API Key를 입력해 주세요. (지우려면 '삭제'를 눌러요)", "error"); return; }
      try { await window.AiStore.saveSettings({ apiKey: key }); msg("API Key를 저장했어요.", "ok"); } catch (e) { msg(e.message, "error"); }
      await refresh();
    });

    $("ai-key-delete").addEventListener("click", async () => {
      if (!window.confirm("저장된 API Key를 삭제할까요? AI 분석도 꺼져요.")) return;
      try {
        await window.AiStore.saveSettings({ apiKey: "", enabled: false });
        $("ai-key").value = "";
        msg("API Key를 삭제했어요.", "ok");
      } catch (e) { msg(e.message, "error"); }
      await refresh();
    });

    $("ai-consent").addEventListener("change", async (ev) => {
      const on = ev.target.checked;
      try {
        await window.AiStore.saveSettings(on
          ? { consentVersion: window.ZetaAIConfig.consentVersion, consentAt: new Date().toISOString() }
          : { consentVersion: null, consentAt: null, enabled: false });
        msg(on ? "동의가 저장됐어요." : "동의를 철회했어요. AI 분석은 꺼져요.", "ok");
      } catch (e) { msg(e.message, "error"); }
      await refresh();
    });

    $("ai-enabled").addEventListener("change", async (ev) => {
      const want = ev.target.checked;
      const cur = await window.AiStore.getSettings();
      if (want && cur.consentVersion !== window.ZetaAIConfig.consentVersion) { ev.target.checked = false; msg("먼저 위 안내를 확인하고 동의해 주세요.", "error"); return; }
      if (want && !cur.apiKey) { ev.target.checked = false; msg("먼저 API Key를 저장해 주세요.", "error"); return; }
      try { await window.AiStore.saveSettings({ enabled: want }); msg(want ? "AI 분석을 켰어요. 다음에 대화를 불러올 때 새 메시지를 분석해요." : "AI 분석을 껐어요. 외부 AI는 호출하지 않아요.", "ok"); } catch (e) { msg(e.message, "error"); }
      await refresh();
    });
  }

  // ---------- 주인공(사용자 역할) 프로필 이미지 ----------
  // 이미지 주소는 별도 메타(room.userProfile)에 저장 → 분석 저장·갱신해도 유지
  async function loadUserProfile(roomId) {
    try { return (await ZetaStore.loadRoom(roomId)).userProfile || null; } catch { return null; }
  }
  // 일반 인물 이미지: 캐릭터 탭이 쓰는 rec.profileImage 재사용 (새 수집·저장 없음). nameKey → 주소
  async function loadCharImages(roomId) {
    const map = new Map();
    try {
      const room = await ZetaStore.loadRoom(roomId);
      for (const rec of Object.values(room.characters || {})) if (rec?.profileImage) map.set(nameKey(rec.name), rec.profileImage);
    } catch { /* 이미지 없이 진행 */ }
    return map;
  }
  async function saveUserProfile(roomId, messages) {
    const derived = ZetaStore.deriveUserProfile(messages);
    if (!derived) return; // 유효 이미지 없으면 기존 값 유지
    await ZetaStore.updateRoom(roomId, (room) => {
      room.userProfile = ZetaStore.mergeUserProfile(room.userProfile, derived, new Date().toISOString());
      return room;
    });
  }
  // 이 이름이 주인공 + 이미지 있으면 https 주소, 아니면 null
  function userImageFor(name, isUser) {
    const up = view.userProfile;
    if (!up?.image) return null;
    if (nameKey(up.name) !== nameKey(name)) return null; // 주인공 이름과 같은 인물만 (isUser 인자는 호출 의도 표시용)
    try { const u = new URL(up.image); return u.protocol === "https:" ? u.href : null; } catch { return null; }
  }
  // 이름 첫 글자 아바타. 이미지는 로드 성공 시에만 교체 (실패 시 첫 글자 유지)
  function avatarWithImage(name, url) {
    const wrap = el("div", "avatar", name.charAt(0));
    if (url) {
      const img = document.createElement("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", () => wrap.replaceChildren(img));
      img.src = url;
    }
    return wrap;
  }

  // ---------- 5단계: 전체 수집 필요 여부 ----------
  // '처음까지 수집' 미확인 또는 '전체 다시 확인' 클릭 → 위로 스크롤해 전체 수집
  async function needsFullScan(conversation, force) {
    if (force) return true;
    const roomId = ZetaStore.roomIdFromUrl(conversation?.meta?.tabUrl);
    if (!roomId) return false;
    try {
      const conv = await window.AiStore.loadConversation(roomId);
      if (!conv?.sync?.initialCollectionCompleted) return true;
      // 화면 메시지와 저장분이 안 겹침(대화 많이 진행) → 순서 확정 불가, 저장분과 만날 때까지 위로 스크롤 수집
      if (conv.messages.length && !(conversation.messages || []).some((m) => m.id && conv.messages.some((s) => s.sourceId === m.id))) return true;
      return false;
    } catch {
      return true;
    }
  }
  function requestFullScan() {
    if (typeof state !== "undefined") state.forceFull = true;
    document.getElementById("load-chat").click();
  }

  // ---------- 대화 불러오기 후 ----------
  async function onConversationLoaded(conversation) {
    const roomId = ZetaStore.roomIdFromUrl(conversation?.meta?.tabUrl);
    if (!roomId) { view.error = "채팅방 주소(/rooms/…)를 확인하지 못해서 분석할 수 없어요."; renderStatus(); return; }
    view.error = null;
    try { await saveUserProfile(roomId, conversation.messages); } catch { /* 이미지 저장 실패 무시 */ }
    try { await window.ZetaCharacters?.refresh?.(); } catch { /* 등장인물 탭 새로고침 실패 무시 */ } // 주인공 카드가 저장된 이미지를 바로 반영
    const messages = (conversation.messages || []).map((m) => ({ id: m.id, type: m.type, speaker: m.speaker, content: m.content }));
    try {
      await service.onConversationLoaded(roomId, { title: conversation.meta?.tabTitle || "", messages, collection: conversation.meta?.fullCollect });
    } catch (err) {
      view.error = err?.message || "분석 중 오류가 났어요.";
    }
    await refresh();
    mirrorToProfiles(roomId).catch(() => {}); // 기존 conversationAnalysis 구조와 호환되게 요약 복사 (실패 무시)
  }

  // 3단계 캐릭터 레코드의 conversationAnalysis(AI 영역)에 요약 복사. originalProfile은 안 건드림
  async function mirrorToProfiles(roomId) {
    const a = await window.AiStore.loadAnalysis(roomId);
    if (!a?.characters?.length) return;
    await ZetaStore.updateRoom(roomId, (room) => {
      for (const ch of a.characters) {
        const rec = room.characters[ch.id] || Object.values(room.characters).find((r) => nameKey(r.name) === nameKey(ch.name));
        if (!rec) continue;
        rec.conversationAnalysis = {
          traits: ch.traits.map((t) => t.text),
          observedActions: ch.observedActions.map((x) => x.text),
          currentState: ch.currentState ? [ch.currentState.text] : [],
          evidence: ch.evidence.slice(),
        };
      }
      return room;
    });
  }

  // ---------- 스토리 요약 탭 ----------
  function renderStoryTab() {
    const panel = $("panel-story");
    if (!panel) return;
    const real = hasAnalysis();
    if (!real) {
      if (view.storyReal) renderStory(panel, MOCK_DATA.story); // 분석 없는 방 → 임시 화면 복귀
      view.storyReal = false;
      return;
    }
    view.storyReal = true;
    panel.replaceChildren();
    const s = view.analysis.story;
    // 사건은 근거 메시지의 현재 대화 순서로 정렬 (과거 메시지가 늦게 끼어도 시간순 유지)
    const ordNow = (e) => Math.max(-1, ...(e.evidence || []).map((id) => msgById().get(id)?.order ?? -1));
    const events = view.analysis.events.slice().sort((a, b) => ordNow(a) - ordNow(b) || String(a.createdAt).localeCompare(String(b.createdAt)));

    const summary = el("article", "card");
    summary.append(el("h3", "card-title", "지금까지의 이야기"));
    summary.append(el("p", "", s.summary || "아직 요약할 정보가 부족해요."));
    panel.append(summary);

    const evCard = el("article", "card");
    evCard.append(el("h3", "card-title", "주요 사건"));
    if (events.length) {
      const list = el("ol", "timeline");
      for (const e of events) {
        const li = el("li");
        const ttl = el("strong", "", e.title);
        if (e.needsReview) ttl.append(reviewTag());
        li.append(ttl);
        if (e.description) li.append(el("span", "", e.description));
        const ev = evidenceNode(e.evidence);
        if (ev) li.append(ev);
        list.append(li);
      }
      evCard.append(list);
    } else evCard.append(el("p", "profile-empty", "아직 확인된 주요 사건이 없어요."));
    panel.append(evCard);

    const cur = el("article", "card current-card");
    cur.append(el("h3", "card-title", "현재 상황"));
    cur.append(el("p", "", s.currentSituation || "아직 정보가 부족해요."));
    const cev = evidenceNode(s.currentSituationEvidence);
    if (cev) cur.append(cev); else if (s.currentSituation) cur.append(el("p", "profile-meta", "근거 메시지가 연결되지 않았어요."));
    panel.append(cur);

    const ch = el("article", "card");
    ch.append(el("h3", "card-title", "최근 대화에서 발생한 변화"));
    if (s.recentChanges.length) {
      const ul = el("ul", "plain-list");
      for (const c of s.recentChanges) {
        const li = el("li", "", c.text);
        const ev = evidenceNode(c.evidence);
        if (ev) li.append(ev);
        ul.append(li);
      }
      ch.append(ul);
    } else ch.append(el("p", "profile-empty", "최근 변화로 정리된 내용이 아직 없어요."));
    panel.append(ch);
  }

  // ---------- 인물 관계도 탭 ----------
  const TONES = [
    ["hostile", /적대|갈등|경쟁|원수|증오|대립|불신|혐오|라이벌/],
    ["warm", /호감|연인|사랑|애정|가족|친구|우호|친밀|부부|형제|자매|연모|짝사랑/],
    ["cool", /협력|동료|동맹|조력|상하|신뢰|고용|주종|스승|제자|보호|충성|집사|상관|부하/],
  ];
  const toneOf = (type) => (TONES.find(([, re]) => re.test(type)) || [null, null])[0] || "neutral";

  function renderRelationsTab() {
    const panel = $("panel-relations");
    if (!panel) return;
    const real = hasAnalysis();
    if (!real) {
      if (view.relReal) renderRelations(panel, MOCK_DATA.relations);
      view.relReal = false;
      return;
    }
    view.relReal = true;
    const rels = view.analysis.relationships;
    panel.replaceChildren();
    if (!rels.length) {
      const c = el("article", "card");
      c.append(el("h3", "card-title", "인물 관계"), el("p", "profile-empty", "아직 분석된 인물 관계가 없어요. 관계가 확실히 드러나는 대화가 쌓이면 여기에 표시돼요."));
      panel.append(c);
      return;
    }
    // 관계 있는 인물만 노드 (배치는 renderRelations)
    const names = [];
    for (const r of rels) for (const n of [r.from, r.to]) if (!names.some((x) => nameKey(x) === nameKey(n))) names.push(n);
    // 위치·라벨 줄바꿈은 renderRelations(graphLayout.js)가 계산. 이름·관계명은 줄이지 않고 전체 전달
    const nodes = names.map((n) => {
      const image = userImageFor(n, true) || view.charImages.get(nameKey(n)); // 주인공 → 일반 인물 순 (없으면 이름만)
      return image ? { id: nameKey(n), label: n, image } : { id: nameKey(n), label: n };
    });
    const edges = rels.map((r) => ({ from: nameKey(r.from), to: nameKey(r.to), label: r.type, tone: toneOf(r.type) }));
    renderRelations(panel, { nodes, edges });

    const list = el("article", "card");
    list.append(el("h3", "card-title", "관계 상세"));
    for (const r of rels) {
      const item = el("div", "rel-item");
      const head = el("div", "rel-head");
      head.append(el("strong", "", `${r.from} → ${r.to}`), el("span", `status-chip is-${toneOf(r.type) === "hostile" ? "error" : "idle"}`, r.type));
      head.append(el("span", "count-chip", r.confidence === "high" ? "확실" : "비교적 확실"));
      if (r.disputed) head.append(el("span", "status-chip is-warn", "충돌 있음"));
      if (r.needsReview) head.append(reviewTag());
      item.append(head);
      if (r.description) item.append(el("p", "rel-desc", r.description));
      const ev = evidenceNode(r.evidence);
      if (ev) item.append(ev);
      if (r.history.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `이전 관계 ${r.history.length}개 (변화 기록)`));
        const ul = el("ul", "evidence-list");
        for (const h of r.history) ul.append(el("li", "", `${h.type}${h.description ? ` — ${h.description}` : ""}`));
        d.append(ul);
        item.append(d);
      }
      if (r.conflicts.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `기존 분석과 충돌하는 내용 ${r.conflicts.length}건`));
        const ul = el("ul", "evidence-list");
        for (const c of r.conflicts) ul.append(el("li", "", `${c.type}${c.description ? ` — ${c.description}` : ""}`));
        d.append(ul);
        item.append(d);
      }
      list.append(item);
    }
    panel.append(list);
  }

  // ---------- 등장인물 탭에 끼워 넣기 (characters.js가 호출) ----------
  function analysisCharFor(rec) {
    const chars = view.analysis?.characters;
    if (!chars) return null;
    return chars.find((c) => c.id === rec.id) || chars.find((c) => nameKey(c.name) === nameKey(rec.name)) || null;
  }

  function renderCharacterAnalysis(container, ch) {
    const hasAny = ch.description || ch.traits.length || ch.observedActions.length || ch.currentState || ch.conflicts.length;
    if (!hasAny) {
      container.append(el("p", "profile-empty", "대화에서 확인된 정보가 아직 부족해요."));
      const ev = evidenceNode(ch.evidence, "등장한 메시지");
      if (ev) container.append(ev);
      return;
    }
    if (ch.description) container.append(el("p", "profile-desc", ch.description));
    if (ch.traits.length) {
      container.append(el("p", "profile-meta", "성격·특징"));
      const chips = el("div", "chips");
      for (const t of ch.traits) chips.append(el("span", `chip${t.basis === "inferred" ? " chip--inferred" : ""}`, (t.basis === "inferred" ? `${t.text} · 추론` : t.text) + (t.needsReview ? " · 재검토" : "")));
      container.append(chips);
      const ev = evidenceNode(ch.traits.flatMap((t) => t.evidence), "특징 근거");
      if (ev) container.append(ev);
    }
    if (ch.observedActions.length) {
      container.append(el("p", "profile-meta", "주요 행동"));
      const ul = el("ul", "plain-list");
      for (const a of ch.observedActions.slice(-5)) ul.append(el("li", "", a.text));
      container.append(ul);
      const ev = evidenceNode(ch.observedActions.slice(-5).flatMap((a) => a.evidence), "행동 근거");
      if (ev) container.append(ev);
    }
    if (ch.currentState) {
      container.append(el("p", "profile-meta", "현재 상태"));
      const stp = el("p", "", ch.currentState.text);
      if (ch.currentState.needsReview) stp.append(reviewTag());
      container.append(stp);
      const ev = evidenceNode(ch.currentState.evidence, "상태 근거");
      if (ev) container.append(ev);
      if (ch.stateHistory.length) {
        const d = el("details", "evidence");
        d.append(el("summary", "", `이전 상태 ${ch.stateHistory.length}개`));
        const ul = el("ul", "evidence-list");
        for (const h of ch.stateHistory.slice().reverse()) ul.append(el("li", "", h.text));
        d.append(ul);
        container.append(d);
      }
    }
    if (ch.conflicts.length) {
      const d = el("details", "evidence");
      d.append(el("summary", "", `기존 분석과 충돌하는 관찰 ${ch.conflicts.length}건`));
      const ul = el("ul", "evidence-list");
      for (const c of ch.conflicts) ul.append(el("li", "", c.text));
      d.append(ul);
      container.append(d);
    }
  }

  // true 반환 = 분석 그림 (characters.js는 기본 안내 문구 생략)
  function fillCharacterAnalysis(section, rec) {
    const ch = analysisCharFor(rec);
    if (!ch) return false;
    section.querySelectorAll(".profile-empty").forEach((n) => n.remove());
    renderCharacterAnalysis(section, ch);
    return true;
  }

  // 수집 기록 없지만 대화 분석에서 확인된 인물 (사용자 포함)
  function appendExtraCards(panel, recs) {
    const chars = view.analysis?.characters || [];
    const extra = chars.filter((c) => !recs.some((r) => r.id === c.id || nameKey(r.name) === nameKey(c.name)));
    if (!extra.length) return;
    panel.append(el("p", "field-label extra-label", "대화에서 확인된 그 밖의 인물"));
    for (const ch of extra) {
      const card = el("article", "card char-card");
      const head = el("div", "char-head");
      head.append(avatarWithImage(ch.name, userImageFor(ch.name, ch.isUser)));
      const titles = el("div", "char-titles");
      titles.append(el("h3", "char-name", ch.name));
      titles.append(el("span", "status-chip is-idle", ch.isUser ? "나(사용자)" : "프로필 없음"));
      head.append(titles);
      card.append(head);
      const sec = el("section", "profile-section profile-analysis");
      sec.append(el("p", "field-label", "대화 기반 분석"));
      renderCharacterAnalysis(sec, ch);
      card.append(sec);
      panel.append(card);
    }
  }

  // ---------- 시작 ----------
  document.addEventListener("DOMContentLoaded", async () => {
    service = buildService();
    window.ZetaAnalysis = {
      onConversationLoaded, refresh, needsFullScan, requestFullScan,
      hasAnalysis, fillCharacterAnalysis, appendExtraCards,
      _view: view, _service: service,
    };
    await setupSettings();
    await refresh();
    try {
      chrome.tabs.onActivated.addListener(() => setTimeout(refresh, 150));
      chrome.tabs.onUpdated.addListener((_id, info) => { if (info.url) setTimeout(refresh, 150); });
    } catch { /* 탭 이벤트 불가 → 수동 새로고침만 */ }
  });
})();
