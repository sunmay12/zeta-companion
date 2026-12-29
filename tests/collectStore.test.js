// 수집 체크포인트 저장(collectStore): 이어하기, 순서 보존, replaceAll 중단 안전성
const path = require("path");
const { assert, fakeArea, test, runAll } = require("./lib");
const S = require(path.join(process.env.ROOT || path.join(__dirname, ".."), "storage/collectStore.js"));

const msg = (n) => ({ id: "m" + n, index: n, speaker: "A", content: "내용 " + n });
const msgs = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));
const R = "room-1";
const base = { jobId: "j1", roomId: R };
const ids = (arr) => arr.map((m) => m.id);

test("저장 후 load가 메시지와 순서를 그대로 복원", async () => {
  const area = fakeArea();
  const w = S.createWriter(R, base, area);
  await w.flush(msgs(1, 450), { state: "running" }, true);
  const got = await S.load(R, area);
  assert.deepStrictEqual(ids(got.messages), ids(msgs(1, 450)));
  assert.strictEqual(got.nChunks, 3); // 200개씩
});

test("새로 본 메시지만 청크로 추가 (append-only)", async () => {
  const area = fakeArea();
  const w = S.createWriter(R, base, area);
  await w.flush(msgs(1, 200), {}, true);
  const before = area.mem[`zc:collect:${R}:c0`];
  await w.flush(msgs(1, 250), {});
  assert.strictEqual(area.mem[`zc:collect:${R}:c0`], before, "기존 청크는 다시 쓰지 않음");
  const got = await S.load(R, area);
  assert.strictEqual(got.messages.length, 250);
});

test("변화 없으면 저장 건너뜀", async () => {
  const area = fakeArea();
  const w = S.createWriter(R, base, area);
  await w.flush(msgs(1, 10), { state: "running" }, true);
  const n = area.nSet;
  assert.strictEqual(await w.flush(msgs(1, 10), { state: "running" }), false);
  assert.strictEqual(area.nSet, n);
});

test("이어하기: seeded 작성자는 이미 저장된 메시지를 다시 쓰지 않음", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 30), { state: "paused" }, true);
  const saved = await S.load(R, area);
  const w2 = S.createWriter(R, base, area, { ids: saved.ids, nChunks: saved.nChunks });
  await w2.flush(msgs(1, 45), { state: "running" }, true);
  const got = await S.load(R, area);
  assert.deepStrictEqual(ids(got.messages), ids(msgs(1, 45)));
  assert.strictEqual(got.nChunks, 2); // 새 15개만 청크 추가
});

test("개수·마지막이 같고 중간 순서만 바뀌어도 순서가 저장됨", async () => {
  const area = fakeArea();
  const w = S.createWriter(R, base, area);
  const a = msgs(1, 6);
  await w.flush(a, { state: "running" }, true);
  const re = [a[0], a[2], a[1], a[3], a[4], a[5]]; // 중간 두 개 교환
  await w.flush(re, { state: "running" });
  const got = await S.load(R, area);
  assert.deepStrictEqual(ids(got.messages), ids(re));
});

test("과거 메시지가 위에 끼어들어도 순서 유지", async () => {
  const area = fakeArea();
  const w = S.createWriter(R, base, area);
  await w.flush(msgs(5, 10), {}, true);
  await w.flush([...msgs(1, 4), ...msgs(5, 10)], {});
  const got = await S.load(R, area);
  assert.deepStrictEqual(ids(got.messages), ids(msgs(1, 10)));
});

test("replaceAll: 확정본으로 교체되고 남는 옛 청크는 정리", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 450), { state: "running" }, true); // 청크 3개
  await S.replaceAll(R, msgs(1, 100), base, { state: "complete" }, area); // 청크 1개
  const got = await S.load(R, area);
  assert.strictEqual(got.messages.length, 100);
  assert.strictEqual(got.meta.state, "complete");
  assert.ok(!(`zc:collect:${R}:c1` in area.mem) && !(`zc:collect:${R}:c2` in area.mem), "옛 청크 정리");
});

test("replaceAll: 순서가 다른 확정본이 기존 순서를 대체", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 20), {}, true);
  const fixed = [...msgs(11, 20), ...msgs(1, 10)];
  await S.replaceAll(R, fixed, base, { state: "complete" }, area);
  const got = await S.load(R, area);
  assert.deepStrictEqual(ids(got.messages), ids(fixed));
});

test("replaceAll 저장(set)이 실패해도 기존 체크포인트가 그대로 남음", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 450), { state: "running" }, true);
  const nBefore = area.nSet;
  area.hooks.failSet = (n) => n === nBefore + 1; // replaceAll의 set 실패
  await assert.rejects(S.replaceAll(R, msgs(1, 100), base, { state: "complete" }, area));
  area.hooks.failSet = null;
  const got = await S.load(R, area);
  assert.strictEqual(got.messages.length, 450, "기존 데이터 유실 없음");
});

test("replaceAll 뒤 정리(remove)가 실패해도 새 데이터는 온전", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 450), { state: "running" }, true);
  area.hooks.failRemove = () => true;
  await S.replaceAll(R, msgs(1, 100), base, { state: "complete" }, area); // 정리 실패해도 완료 처리는 성공
  const got = await S.load(R, area);
  assert.strictEqual(got.messages.length, 100);
  assert.strictEqual(got.meta.state, "complete");
});

test("clear: 메타·순서·청크·인덱스 모두 삭제", async () => {
  const area = fakeArea();
  await S.createWriter(R, base, area).flush(msgs(1, 250), {}, true);
  await S.clear(R, area);
  assert.deepStrictEqual(Object.keys(area.mem), []);
  assert.strictEqual(await S.load(R, area), null);
});

test("listMetas: 방 목록 인덱스", async () => {
  const area = fakeArea();
  await S.createWriter("r1", { roomId: "r1" }, area).flush(msgs(1, 3), {}, true);
  await S.createWriter("r2", { roomId: "r2" }, area).flush(msgs(1, 3), {}, true);
  assert.deepStrictEqual((await S.listMetas(area)).map((m) => m.roomId).sort(), ["r1", "r2"]);
});

test("roomIdFromUrl", () => {
  assert.strictEqual(S.roomIdFromUrl("https://zeta-ai.io/ko/rooms/ABC-1?x=1"), "abc-1");
  assert.strictEqual(S.roomIdFromUrl("https://zeta-ai.io/ko"), null);
});

runAll("collectStore").then((f) => process.exit(f ? 1 : 0));
