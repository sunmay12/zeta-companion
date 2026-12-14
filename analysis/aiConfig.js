// aiConfig.js — AI 분석 설정 단일 관리 지점 (모델명·주소·제한값 중복 금지, 모델 교체 시 여기만 수정)
// ⚠ API Key 금지 — 사용자가 사이드 패널 설정에서 입력, chrome.storage.local에만 저장
// 모델 근거: Gemini 공식 문서(ai.google.dev) "Stable" + 무료 등급 있는 Flash-Lite 계열 (2026-11 기준)
// 요청이 404(모델 없음)면 공식 문서에서 최신 안정 모델명 확인 후 여기만 수정

(function (root) {
  "use strict";

  const AI_CONFIG = Object.freeze({
    // 현재 Provider (modelAdapter.js 등록 id)
    provider: "gemini",

    // 결과 형식/프롬프트 버전 (바뀌면 "예전 버전 분석" 표시 가능)
    analysisVersion: "1",

    // 개인정보 안내/동의 문구 버전 (문구 변경 → 재동의 필요 시 올림)
    consentVersion: 1,

    // Provider별 설정 (각 Provider 파일은 자기 항목만 읽음)
    providers: Object.freeze({
      gemini: Object.freeze({
        model: "gemini-3.1-flash-lite",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        timeoutMs: 90000,
        maxOutputTokens: 8192,
        temperature: 0.2,
      }),
    }),

    // Provider 무관 분석 동작 설정
    analysis: Object.freeze({
      maxCharsPerChunk: 18000, // 한 번에 보내는 새 메시지 글자 수 상한 (초과 시 분할 순차 분석)
      maxMessagesPerChunk: 60,
      maxChunksPerRun: 12, // 한 실행 최대 요청 수 (무료 한도 보호), 나머지는 다음 분석에서
      maxRetries: 2, // 서버/네트워크 오류만 재시도
      retryBaseMs: 10000,
      requestGapMs: 1500, // 연속 요청 간격
      previousContextMaxChars: 12000, // 이전 분석 결과 프롬프트 삽입 상한
      maxProfileChars: 400, // 제타 기본 설정 참고용 삽입 시 인물당 상한
    }),
  });

  if (typeof module !== "undefined" && module.exports) module.exports = AI_CONFIG;
  else root.ZetaAIConfig = AI_CONFIG;
})(typeof self !== "undefined" ? self : globalThis);
