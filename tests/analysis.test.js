// 분석: 응답 검증, 누적 병합, 서비스 흐름(게이트·분할·중단/이어하기·증분). 가짜 Provider/저장소 사용(실제 Gemini 아님)
const path = require("path");
const ROOT = process.env.ROOT || path.join(__dirname, "..");
const { assert, fakeArea, test, runAll } = require("./lib");
const Core = require(path.join(ROOT, "analysis/analysisCore.js"));
const Store = require(path.join(ROOT, "storage/aiStore.js"));
const Adapter = require(path.join(ROOT, "analysis/modelAdapter.js"));
const CFG = require(path.join(ROOT, "analysis/aiConfig.js"));
const Svc = require(path.join(ROOT, "analysis/analysisService.js"));
const { ProviderError } = Adapter;

const NAMES = ["김민서", "에드먼드", "리아"];
const mkMsgs = (n, from = 0) =>
  Array.from({ length: n }, (_, k) => {
    const i = from + k;
    const nar = i % 5 === 4;
    return {
      id: "m" + (i + 1),
      type: nar ? "narration" : i % 7 === 0 ? "user" : "character",
      speaker: nar ? null : i % 7 === 0 ? "김민이" : NAMES[1 + (i % 2)],
      content: `${i}번째 대사입니다. 그는 천천히 고개를 들었다.`,
    };
  });
const resp = (chunk) => {
  const ids = chunk.map((m) => m.id);
  const sp = [...new Set(chunk.filter((m) => m.speaker).map((m) => m.speaker))];
  return {
    characters: sp.map((n) => ({
      name: n,
      aliases: [],
      description: n + " 설명",
      traits: [{ text: "침착", basis: "observed", change: "new", evidence: [ids[0]] }],
      observedActions: [{ text: "행동", evidence: [ids[0]] }],
      currentState: { text: "상태", evidence: [ids[ids.length - 1]] },
    })),
    identityLinks: [],
    events: [
      {
        existingId: null,
        title: "사건@" + ids[0],
        description: "설명",
        participants: sp.slice(0, 2),
        importance: "high",
        status: "happened",
        followsUp: null,
        evidence: [ids[0]],
      },
    ],
    eventReview: { complete: true, missing: [] },
    relationships:
      sp.length > 1
        ? [
            {
              from: sp[0],
              to: sp[1],
              type: "동료",
              description: "신뢰",
              directed: true,
              correctsId: null,
              confidence: "high",
              tone: "warm",
              change: "new",
              evidence: [ids[0]],
            },
          ]
        : [],
    genre: null,
    story: { summary: "요약", currentSituation: "상황", situationEvidence: [ids[ids.length - 1]], recentChanges: [] },
  };
};

// 가짜 Provider: 호출 기록, 크기 제한(TRUNCATED), 지연+취소 신호 지원
let calls, behavior;
class Fake extends Adapter.ModelProvider {
  get id() {
    return "fake";
  }
  async analyze(req, { signal } = {}) {
    const n = calls.push(req.messages.length);
    if (behavior.delay) {
      await new Promise((res, rej) => {
        const t = setTimeout(res, behavior.delay);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            rej(new ProviderError("CANCELLED", "취소"));
          },
          { once: true }
        );
      });
    }
    if (behavior.maxMsgs && req.messages.length > behavior.maxMsgs) throw new ProviderError("TRUNCATED", "잘림");
    if (behavior.onCall) behavior.onCall(n);
    return { data: resp(req.messages), model: "fake" };
  }
}
Adapter.register("fake", () => new Fake());

async function setup({ n = 60, perChunk = 60, settings = {}, collectionDone = true } = {}) {
  calls = [];
  behavior = {};
  const area = fakeArea();
  const cfg = {
    ...CFG,
    provider: "fake",
    analysis: { ...CFG.analysis, requestGapMs: 0, maxMessagesPerChunk: perChunk },
  };
  await area.set({
    "zc:settings": {
      apiKey: "K",
      enabled: true,
      autoAnalyze: true,
      consentVersion: CFG.consentVersion,
      consentAt: "t",
      ...settings,
    },
  });
  const svc = Svc.createService({
    store: Store,
    core: Core,
    adapter: Adapter,
    config: cfg,
    area,
    sleep: async () => {},
    now: () => "T",
    getProfiles: async () => [],
  });
  const RID = "11111111-1111-4111-8111-111111111111";
  const { conversation } = Core.mergeConversation(null, mkMsgs(n), { roomId: RID, title: "t", now: "T0" });
  conversation.sync.initialCollectionCompleted = collectionDone;
  conversation.sync.lastCollectionComplete = collectionDone;
  await area.set({ ["zc:conv:" + RID]: conversation });
  const conv = async () => JSON.parse(area.mem["zc:conv:" + RID]);
  const ana = async () => JSON.parse(area.mem["zc:analysis:" + RID] || "null");
  return { svc, area, RID, conv, ana };
}
const done = (c) =>
  c.messages.filter((m) => (m.status || (m.analyzed ? "completed" : "pending")) === "completed").length;

// ---------- 응답 검증 ----------
test("validateResponse: 객체가 아니면 InvalidResponse", () => {
  assert.throws(
    () => Core.validateResponse("x", { allowedIds: new Set() }),
    (e) => e.code === "INVALID_RESPONSE"
  );
  assert.throws(
    () => Core.validateResponse({}, { allowedIds: new Set() }),
    (e) => e.code === "INVALID_RESPONSE"
  );
});
test("validateResponse: 허용되지 않은 근거 id는 제거하고 경고", () => {
  const raw = {
    characters: [
      { name: "에드먼드", traits: [{ text: "용감", evidence: ["m1", "zzz"] }], observedActions: [], evidence: [] },
    ],
    events: [],
    relationships: [],
    story: null,
  };
  const v = Core.validateResponse(raw, { allowedIds: new Set(["m1"]) });
  const tr = v.value.characters[0].traits[0];
  assert.deepStrictEqual(tr.evidence, ["m1"]);
  assert.ok(v.warnings.some((w) => w.code === "UNKNOWN_EVIDENCE_ID"));
});
test("validateResponse: 근거 없는 항목은 버림", () => {
  const raw = {
    characters: [{ name: "에드먼드", traits: [{ text: "용감", evidence: ["nope"] }] }],
    events: [],
    relationships: [],
    story: null,
  };
  const v = Core.validateResponse(raw, { allowedIds: new Set(["m1"]) });
  assert.strictEqual(v.value.characters[0].traits.length, 0);
});

// ---------- 병합 ----------
test("mergeAnalysis: 입력(이전 분석)을 변경하지 않음", () => {
  const prev = Core.emptyAnalysis("c");
  const before = JSON.stringify(prev);
  const chunk = mkMsgs(5);
  const v = Core.validateResponse(resp(chunk), { allowedIds: new Set(chunk.map((m) => m.id)) });
  Core.mergeAnalysis(prev, v.value, {
    now: "T",
    chunk,
    userKeys: new Set(),
    orderOf: (id) => Number(id.slice(1)),
    profileTexts: [],
  });
  assert.strictEqual(JSON.stringify(prev), before);
});
test("mergeAnalysis: 두 번 병합해도 같은 인물·사건이 중복되지 않음", () => {
  let a = Core.emptyAnalysis("c");
  const ctx = (chunk) => ({
    now: "T",
    chunk,
    userKeys: new Set(),
    orderOf: (id) => Number(id.slice(1)),
    profileTexts: [],
  });
  for (const [x, y] of [
    [0, 8],
    [0, 8],
  ]) {
    const chunk = mkMsgs(y - x, x);
    const v = Core.validateResponse(resp(chunk), { allowedIds: new Set(chunk.map((m) => m.id)) });
    a = Core.mergeAnalysis(a, v.value, ctx(chunk)).analysis;
  }
  const names = a.characters.map((c) => c.name);
  assert.strictEqual(new Set(names).size, names.length, "인물 이름 중복 없음: " + names);
  assert.strictEqual(a.relationships.length, 1, "같은 관계는 하나로");
});
test("mergeAnalysis: 명단(knownKeys)에 없는 인물은 새로 만들지 않음", () => {
  const chunk = mkMsgs(8);
  const raw = resp(chunk);
  raw.characters.push({
    name: "유령인물",
    aliases: [],
    description: "x",
    traits: [],
    observedActions: [],
    currentState: null,
    evidence: [chunk[0].id],
  });
  const v = Core.validateResponse(raw, { allowedIds: new Set(chunk.map((m) => m.id)) });
  const known = new Set(["김민이", "에드먼드", "리아"].map((n) => Core.nameKey(n)));
  const a = Core.mergeAnalysis(Core.emptyAnalysis("c"), v.value, {
    now: "T",
    chunk,
    userKeys: new Set([Core.nameKey("김민이")]),
    knownKeys: known,
    orderOf: (id) => Number(id.slice(1)),
    profileTexts: [],
  }).analysis;
  assert.ok(!a.characters.some((c) => c.name === "유령인물"));
});

// ---------- 서비스 흐름 ----------
test("게이트: 설정 꺼짐/동의·키 없음이면 Provider를 호출하지 않음", async () => {
  for (const settings of [{ enabled: false }, { apiKey: "" }, { consentVersion: null }]) {
    const t = await setup({ settings });
    const r = await t.svc.run(t.RID);
    assert.ok(r.skipped, "건너뜀 이유 반환");
    assert.strictEqual(calls.length, 0);
  }
});
test("게이트: 수집 미완료 대화는 분석하지 않음", async () => {
  const t = await setup({ collectionDone: false });
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.skipped, "COLLECTION_INCOMPLETE");
  assert.strictEqual(calls.length, 0);
});
test("최초 분석: 60개를 1번 호출로 처리하고 완료 표시", async () => {
  const t = await setup();
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.error, null);
  assert.deepStrictEqual([r.calls, r.chunks, r.analyzed], [1, 1, 60]);
  assert.strictEqual(done(await t.conv()), 60);
  const a = await t.ana();
  assert.strictEqual(a.analysisState.initialAnalysisCompleted, true);
  assert.ok(a.characters.length >= 2 && a.events.length >= 1);
});
test("출력 초과(TRUNCATED)면 반으로 나눠 재시도하고 전부 분석", async () => {
  const t = await setup();
  behavior.maxMsgs = 30;
  const r = await t.svc.run(t.RID);
  assert.deepStrictEqual(calls, [60, 30, 30]);
  assert.strictEqual(r.analyzed, 60);
});
test("메시지 1개도 처리 불가면 그것만 건너뛰고 계속", async () => {
  const t = await setup({ n: 3, perChunk: 1 });
  behavior.onCall = (n) => {
    if (n === 2) throw new ProviderError("INVALID_JSON", "깨짐");
  };
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.skipped, 1);
  assert.strictEqual(r.analyzed, 2);
});
test("중단: 진행 중 요청을 취소하고 남은 메시지는 대기로 유지, 이어서 분석하면 나머지 완료", async () => {
  const t = await setup({ n: 60, perChunk: 20 });
  behavior.delay = 40;
  const p = t.svc.run(t.RID);
  await new Promise((r) => setTimeout(r, 55)); // 1청크 끝나고 2청크 요청 중
  assert.strictEqual(t.svc.cancel(t.RID), true);
  const r1 = await p;
  assert.strictEqual(r1.cancelled, true);
  const c1 = await t.conv();
  assert.strictEqual(done(c1), 20, "끝난 청크만 완료");
  const a1 = await t.ana();
  assert.ok(a1.analysisState.cancelled && a1.analysisState.cancelled.remaining === 40, "중단 기록(남은 개수)");
  calls.length = 0;
  behavior.delay = 0;
  const r2 = await t.svc.run(t.RID);
  assert.strictEqual(r2.analyzed, 40);
  assert.strictEqual(done(await t.conv()), 60);
  assert.strictEqual((await t.ana()).analysisState.cancelled, null);
});
test("취소 후 같은 방 재실행이 가능 (실행 상태가 남지 않음)", async () => {
  const t = await setup({ n: 20, perChunk: 20 });
  behavior.delay = 30;
  const p = t.svc.run(t.RID);
  await new Promise((r) => setTimeout(r, 5));
  t.svc.cancel(t.RID);
  await p;
  assert.strictEqual(t.svc.isRunning(t.RID), false);
  behavior.delay = 0;
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.analyzed, 20);
});
test("증분 분석: 새 메시지만 분석 (이미 분석한 것은 다시 보내지 않음)", async () => {
  const t = await setup({ n: 30 });
  await t.svc.run(t.RID);
  calls.length = 0;
  const all = mkMsgs(40);
  const r = await t.svc.onConversationLoaded(t.RID, {
    title: "t",
    messages: all,
    collection: { complete: true, reachedStart: true, mode: "full" },
  });
  assert.strictEqual(r.analyzed, 10);
  assert.deepStrictEqual(calls, [10]);
  assert.strictEqual(done(await t.conv()), 40);
});
test("새 메시지가 없으면 호출하지 않음", async () => {
  const t = await setup({ n: 10 });
  await t.svc.run(t.RID);
  calls.length = 0;
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.skipped, "NO_NEW");
  assert.strictEqual(calls.length, 0);
});
test("분석 결과 초기화 후 전부 다시 대기 상태", async () => {
  const t = await setup({ n: 10 });
  await t.svc.run(t.RID);
  assert.strictEqual(await t.svc.resetAnalysis(t.RID), true);
  assert.strictEqual(done(await t.conv()), 0);
  assert.strictEqual((await t.ana()).characters.length, 0);
});
test("계측: 호출·시도 기록이 out.perf에 남음 (대화 내용 없음)", async () => {
  const t = await setup({ n: 10 });
  const r = await t.svc.run(t.RID);
  assert.strictEqual(r.perf.calls.length, 1);
  assert.ok(r.perf.calls[0].attempts[0].ok);
  assert.ok(!JSON.stringify(r.perf).includes("대사입니다"), "대화 원문이 계측에 없음");
});

runAll("analysis").then((f) => process.exit(f ? 1 : 0));
