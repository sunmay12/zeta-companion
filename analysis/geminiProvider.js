// geminiProvider.js — Google Gemini API 어댑터 (Gemini 종속 코드는 이 파일에만)
// 호출: REST POST {baseUrl}/models/{model}:generateContent
//   - API Key는 URL 아닌 헤더(x-goog-api-key) (주소가 로그/오류에 남아도 키 유출 방지)
//   - 응답 JSON: generationConfig.responseMimeType = "application/json"
//   - 시스템 지시문 → systemInstruction, 입력 → contents

(function (root) {
  "use strict";

  const Adapter = typeof module !== "undefined" && module.exports ? require("./modelAdapter.js") : root.ModelAdapter;
  const { ModelProvider, ProviderError } = Adapter;

  class GeminiProvider extends ModelProvider {
    constructor(cfg) {
      super();
      this.cfg = cfg;
    }

    get id() {
      return "gemini";
    }

    async analyze(request, { apiKey, signal } = {}) {
      if (!apiKey) throw new ProviderError("NO_API_KEY", "Gemini API Key가 없어요.");
      this.lastMeta = null; // 이번 요청의 토큰 수(계측용)
      const { model, baseUrl, timeoutMs, maxOutputTokens, temperature } = this.cfg;
      const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

      const body = {
        systemInstruction: { parts: [{ text: request.prompt.system }] },
        contents: [{ role: "user", parts: [{ text: request.prompt.user }] }],
        generationConfig: { temperature, maxOutputTokens, responseMimeType: "application/json" },
      };

      // 시간 제한(요청 시작 ~ 응답 본문 파싱 끝까지) + 외부 취소 신호 통합
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs);
      const onAbort = () => ctrl.abort();
      if (signal) signal.aborted ? ctrl.abort() : signal.addEventListener("abort", onAbort, { once: true });
      const cancelled = () => !!signal?.aborted && !timedOut;

      let res,
        json = null;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        // 본문 수신도 같은 타이머·취소 신호 아래에서 읽음 (헤더만 오고 본문이 멈추는 경우 방지)
        try {
          json = await res.json();
        } catch (e) {
          if (ctrl.signal.aborted) throw e; /* JSON 아닐 수 있음 */
        }
      } catch (err) {
        if (cancelled()) throw new ProviderError("CANCELLED", "분석이 취소됐어요.");
        if (timedOut) throw new ProviderError("TIMEOUT", "AI 응답이 너무 오래 걸려요.", { retryable: true });
        if (err?.name === "AbortError") throw new ProviderError("CANCELLED", "요청이 취소됐어요.");
        throw new ProviderError("NETWORK", "네트워크 오류로 AI에 연결하지 못했어요.", { retryable: true });
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
      }

      if (!res.ok) throw this.#httpError(res.status, json, res.headers);
      return this.#parse(json, model);
    }

    // Retry-After(초 또는 HTTP 날짜) / Gemini RetryInfo(retryDelay: "12s") → ms
    #retryAfter(json, headers) {
      const h = headers?.get?.("retry-after");
      if (h) {
        const n = Number(h);
        if (Number.isFinite(n)) return Math.max(0, Math.round(n * 1000));
        const d = Date.parse(h);
        if (Number.isFinite(d)) return Math.max(0, d - Date.now());
      }
      for (const d of json?.error?.details || []) {
        const m = /^(\d+(?:\.\d+)?)s$/.exec(String(d?.retryDelay || ""));
        if (m) return Math.round(Number(m[1]) * 1000);
      }
      return null;
    }

    // HTTP 오류 → 공통 오류 코드 (본문 메시지는 안내에 안 쓰고 코드로만 분류: 키/대화 노출 가능성)
    #httpError(status, json, headers) {
      const msg = String(json?.error?.message || "");
      const reasons = (json?.error?.details || []).map((d) => d?.reason).filter(Boolean);
      if (
        reasons.includes("API_KEY_INVALID") ||
        /API key not valid|API key expired/i.test(msg) ||
        status === 401 ||
        status === 403
      ) {
        return new ProviderError("AUTH", "Gemini API Key가 올바르지 않거나 권한이 없어요.", { status });
      }
      if (status === 429) {
        // 일 단위 한도 소진은 재시도해도 소용없음 → 재시도 불가 / 분 단위 한도는 Retry-After만큼 기다린 뒤 재시도
        const daily =
          reasons.includes("QUOTA_EXHAUSTED") &&
          /per ?day|daily/i.test(msg + JSON.stringify(json?.error?.details || []));
        return new ProviderError("RATE_LIMIT", "Gemini 사용량 한도에 걸렸어요. 잠시 뒤 다시 시도해 주세요.", {
          status,
          retryable: !daily,
          retryAfterMs: this.#retryAfter(json, headers),
        });
      }
      if (status === 404)
        return new ProviderError(
          "MODEL_NOT_FOUND",
          "설정된 Gemini 모델을 찾을 수 없어요. (aiConfig.js의 모델명 확인)",
          { status }
        );
      if (status >= 500)
        return new ProviderError("SERVER", "Gemini 서버가 일시적으로 응답하지 못했어요.", { status, retryable: true });
      return new ProviderError("BAD_REQUEST", `Gemini가 요청을 받아들이지 않았어요 (HTTP ${status}).`, { status });
    }

    #parse(json, model) {
      const um = json?.usageMetadata; // 계측용 토큰 수(숫자만)
      this.lastMeta = {
        finish: json?.candidates?.[0]?.finishReason ?? null,
        inTok: um?.promptTokenCount ?? null,
        outTok: um?.candidatesTokenCount ?? null,
        thoughtTok: um?.thoughtsTokenCount ?? null,
      };
      const block = json?.promptFeedback?.blockReason;
      if (block) throw new ProviderError("BLOCKED", "AI가 이 대화를 처리하지 않았어요 (안전 정책).");

      const cand = json?.candidates?.[0];
      const reason = cand?.finishReason;
      if (
        reason &&
        ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"].includes(reason)
      ) {
        throw new ProviderError("BLOCKED", "AI가 이 대화를 처리하지 않았어요 (안전 정책).");
      }
      if (reason === "MAX_TOKENS") throw new ProviderError("TRUNCATED", "AI 응답이 길어서 잘렸어요.");

      // thought 파트 제외, 본문 텍스트만 합침
      const text = (cand?.content?.parts || [])
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
      if (!text.trim()) throw new ProviderError("INVALID_JSON", "AI 응답이 비어 있어요.");

      let data;
      try {
        data = JSON.parse(stripFence(text));
      } catch {
        throw new ProviderError("INVALID_JSON", "AI 응답을 JSON으로 읽지 못했어요.");
      }
      const u = json?.usageMetadata;
      return {
        data,
        model,
        usage: u
          ? { inputTokens: u.promptTokenCount ?? null, outputTokens: u.candidatesTokenCount ?? null }
          : undefined,
      };
    }
  }

  // ```json … ``` 감싸기 대비
  function stripFence(s) {
    const t = s.trim();
    const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
    return m ? m[1] : t;
  }

  Adapter.register("gemini", (cfg) => new GeminiProvider(cfg));

  if (typeof module !== "undefined" && module.exports) module.exports = { GeminiProvider };
  else root.GeminiProvider = GeminiProvider;
})(typeof self !== "undefined" ? self : globalThis);
