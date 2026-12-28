// modelAdapter.js — AI 모델 공통 인터페이스 + Provider 등록소
// analysisService.js -> ModelAdapter.create(config) -> (GeminiProvider | 추후 Provider)
// 새 모델: ModelProvider 상속 클래스 → ModelAdapter.register("이름", 팩토리) → aiConfig.js provider 값 변경 (추출/저장/UI 수정 불필요)

(function (root) {
  "use strict";

  // Provider 표준 오류, code는 모델 무관 공통 값:
  //  NO_API_KEY / AUTH(키 오류) / RATE_LIMIT(사용량) / NETWORK / TIMEOUT / SERVER(5xx)
  //  MODEL_NOT_FOUND / BLOCKED(안전 차단) / TRUNCATED(응답 잘림) / INVALID_JSON / BAD_REQUEST / CANCELLED(사용자 취소) / UNKNOWN
  class ProviderError extends Error {
    constructor(code, message, { retryable = false, status = null, retryAfterMs = null } = {}) {
      super(message);
      this.name = "ProviderError";
      this.code = code;
      this.retryable = retryable;
      this.status = status;
      this.retryAfterMs = retryAfterMs; // 429 등 서버가 알려준 대기 시간(ms)
    }
  }

  // 공통 인터페이스
  //   request = {
  //     prompt:  { system, user },          // 모델 무관 지시문(analysisCore.buildPrompt)
  //     messages, previousAnalysis, profiles // 구조화 원본 입력 (프롬프트 대신 직접 쓰려는 Provider용)
  //   }
  //   options = { apiKey, signal }
  //   반환   = { data: <파싱된 JSON 객체>, usage?: { inputTokens, outputTokens }, model }
  //   실패   = ProviderError
  // 주의: data "검증"은 Provider가 아닌 analysisCore.validateResponse 담당 (모델 교체해도 동일)
  class ModelProvider {
    get id() {
      throw new Error("id getter must be implemented");
    }
    // eslint-disable-next-line no-unused-vars
    async analyze(request, options) {
      throw new Error("analyze() must be implemented");
    }
  }

  const registry = new Map();

  const ModelAdapter = {
    ProviderError,
    ModelProvider,
    // factory: (providerConfig) => ModelProvider
    register(id, factory) {
      registry.set(id, factory);
    },
    has: (id) => registry.has(id),
    list: () => [...registry.keys()],
    create(config) {
      const factory = registry.get(config.provider);
      if (!factory) {
        throw new ProviderError("UNKNOWN", `등록되지 않은 AI Provider예요: ${config.provider}`);
      }
      return factory(config.providers?.[config.provider] || {});
    },
  };

  if (typeof module !== "undefined" && module.exports) module.exports = ModelAdapter;
  else root.ModelAdapter = ModelAdapter;
})(typeof self !== "undefined" ? self : globalThis);
