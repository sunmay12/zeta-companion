// 전체 테스트 실행: node tests/run.js  (Chrome 불필요, 외부 패키지 없음)
const { spawnSync } = require("child_process");
const path = require("path");
let fail = 0;
for (const f of ["collectStore.test.js", "analysis.test.js"]) {
  console.log(`\n== ${f}`);
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: "inherit" });
  if (r.status) fail += 1;
}
console.log(fail ? `\n실패한 파일 ${fail}개` : "\n전체 통과");
process.exit(fail ? 1 : 0);
