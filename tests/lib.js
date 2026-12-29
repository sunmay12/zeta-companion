// 테스트 공용: 가짜 chrome.storage.local, 아주 작은 러너 (외부 패키지 없음)
const assert = require("assert");

// 저장소 모사: JSON 직렬화로 복사(실제와 동일), hooks로 중간 실패 흉내
function fakeArea() {
  const mem = {};
  const hooks = { failSet: null, failRemove: null }; // 함수(n) → true면 그 호출에서 실패
  let nSet = 0,
    nRemove = 0;
  const area = {
    mem,
    hooks,
    get nSet() {
      return nSet;
    },
    async get(k) {
      const keys = k == null ? Object.keys(mem) : Array.isArray(k) ? k : [k];
      const o = {};
      for (const x of keys) if (x in mem) o[x] = JSON.parse(mem[x]);
      return o;
    },
    async set(o) {
      nSet += 1;
      if (hooks.failSet?.(nSet)) throw new Error("set 실패(모의)");
      for (const [k, v] of Object.entries(o)) mem[k] = JSON.stringify(v);
    },
    async remove(k) {
      nRemove += 1;
      if (hooks.failRemove?.(nRemove)) throw new Error("remove 실패(모의)");
      for (const x of Array.isArray(k) ? k : [k]) delete mem[x];
    },
  };
  return area;
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
async function runAll(label) {
  let fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  PASS  ${t.name}`);
    } catch (e) {
      fail += 1;
      console.log(`  FAIL  ${t.name}\n        ${String(e.message).split("\n").slice(0, 4).join("\n        ")}`);
    }
  }
  console.log(`${label}: ${tests.length - fail}/${tests.length} 통과`);
  return fail;
}
module.exports = { assert, fakeArea, test, runAll };
