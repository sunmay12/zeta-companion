// aiConfig.js — AI 분석 설정 단일 관리 지점 (모델명·주소·제한값 중복 금지, 모델 교체 시 여기만 수정)
// API Key 금지 — 사용자가 사이드 패널 설정에서 입력, chrome.storage.local에만 저장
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
        timeoutMs: 90000, // 요청 시작 ~ 응답 본문 파싱 끝까지
        maxOutputTokens: 8192,
        temperature: 0.2,
      }),
    }),

    // Provider 무관 분석 동작 설정
    analysis: Object.freeze({
      maxCharsPerChunk: 18000, // 한 번에 보내는 새 메시지 글자 수 상한 (초과 시 분할 순차 분석) — 작게 나눠 응답 지연·타임아웃 줄임
      maxMessagesPerChunk: 60,
      maxChunksPerRun: 0, // 0 = 제한 없음 (끝까지 분석). 한도·오류로 멈추면 남은 메시지는 대기 상태로 남아 이어서 분석
      maxRetries: 2, // 서버/네트워크 오류 재시도 횟수
      timeoutRetries: 1, // 응답 지연(TIMEOUT) 재시도 횟수 (오래 걸리는 요청을 여러 번 반복하지 않음)
      rateLimitRetries: 3, // 429 재시도 횟수 (Retry-After 우선)
      maxRetryWaitMs: 65000, // 이보다 오래 기다려야 하면 재시도 대신 멈추고 체크포인트 저장
      retryBaseMs: 10000,
      requestGapMs: 1500, // 연속 요청 간격
      failedAutoRetries: 2, // 응답 형식 오류로 실패 처리된 메시지를 자동으로 다시 시도하는 최대 횟수
      previousContextMaxChars: 7000, // 이전 분석 결과 프롬프트 삽입 상한 (이번 청크와 관련된 인물·사건·관계만)
      maxProfileChars: 400, // 제타 기본 설정 참고용 삽입 시 인물당 상한
    }),
  });

  if (typeof module !== "undefined" && module.exports) module.exports = AI_CONFIG;
  else root.ZetaAIConfig = AI_CONFIG;
})(typeof self !== "undefined" ? self : globalThis);
