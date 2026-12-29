// analysisResult.js — 분리됨: 브라우저는 sidepanel.html이 아래 파일을 순서대로 직접 로드
// analysisUtil → responseValidator → analysisDisplay → analysisMigrate → analysisMerge
// Node(테스트)에서는 analysisCore.js가 이 파일을 require → 뒤 파일부터 거슬러 올라가며 전부 로드
if (typeof module !== "undefined" && module.exports) {
  require("./analysisMerge.js");
}
