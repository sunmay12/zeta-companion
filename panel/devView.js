// devView.js — 개발자용 '대화 기록' 화면: 추출 결과 점검(collectIssues), 카드·메시지 렌더, 클립보드 복사
// sidepanel.js에서 이동(코드 변경 없음). 일반 스크립트라 전역 이름 그대로. sidepanel.js보다 먼저 로드
// 사용 전역: state, HINTS, TYPE_LABEL, el, formatTime, stringify, CompanionError (sidepanel.js)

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
