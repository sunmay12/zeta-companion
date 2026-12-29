// profileFacts.js — Node용 진입점: 분리된 profileParse → roleOrg → factsView를 불러 ZetaFacts(api)를 내보냄
// 브라우저는 sidepanel.html에서 세 파일을 직접 로드 (이 파일은 로드하지 않음)
if (typeof module !== "undefined" && module.exports) module.exports = require("./factsView.js");
