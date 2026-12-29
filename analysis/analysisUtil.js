// analysisUtil.js — 분석 결과 공용 도우미: 유사도(similar), 중복 제거, 이름키, 문장 의미 비교(sameMeaning) 등
// analysisResult.js에서 이동(코드 변경 없음). 로드 순서: analysisCore → analysisPrompt → analysisUtil → responseValidator → analysisDisplay → analysisMigrate → analysisMerge
(function (root) {
  "use strict";
  const S = (globalThis.ZetaInternal = globalThis.ZetaInternal || {}); // 내부 공유용(공개 API 아님)
  const Core = typeof module !== "undefined" && module.exports ? require("./analysisCore.js") : root.AnalysisCore;
  const { clip, uniq, nameKey } = Core;
  S.res = S.res || {};

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

  // 비슷한 문장 판정: 글자 2-gram Dice (공백 제거) — 같은 뜻 반복 제거용
  const bigrams = (t) => {
    const k = nameKey(t);
    const m = new Map();
    for (let i = 0; i < k.length - 1; i++) {
      const g = k.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  function similar(a, b, th = 0.6) {
    const ka = nameKey(a),
      kb = nameKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const A = bigrams(a),
      B = bigrams(b);
    let inter = 0,
      na = 0,
      nb = 0;
    for (const [g, n] of A) {
      na += n;
      if (B.has(g)) inter += Math.min(n, B.get(g));
    }
    for (const n of B.values()) nb += n;
    return na + nb > 0 && (2 * inter) / (na + nb) >= th;
  }
  // 목록에서 같은 뜻 항목 제거(앞쪽 우선) + 개수 제한
  function dedupeItems(items, cap, against = []) {
    const out = [];
    for (const it of items) {
      if (!it?.text) continue;
      if (out.some((x) => similar(x.text, it.text)) || against.some((t) => similar(t, it.text))) continue;
      out.push(it);
      if (out.length >= cap) break;
    }
    return out;
  }
  const ROLES = new Set(["main", "supporting"]);
  const str = (v, n) => (typeof v === "string" ? clip(v, n) : "");

  // allowedIds: 이번 요청에 보낸 메시지 id 집합 (없는 id는 근거로 불인정)
  // 반환: { value, warnings: [{code, where}] } / 구조 자체가 틀리면 InvalidResponse 예외
  // 근거 문구 대조: 공백·문장부호 차이는 무시하고 원문에 그대로 들어 있는지 확인
  const normQ = (x) =>
    String(x || "")
      .replace(/[\s·・,.;:!?'"“”‘’「」『』()（）\[\]\-–—/|｜*•]/g, "")
      .toLowerCase();
  const quoteIn = (quote, text) => {
    const q = normQ(quote);
    return q.length >= 2 && normQ(text).includes(q);
  };

  const unionCap = (a, b, n) => uniq([...a, ...b]).slice(-n);

  // ---- 사건·변화 의미 중복 판단 (표현만 바뀐 같은 내용 통합, 서로 다른 사건은 유지) ----
  const bgOf = (t) => {
    const k = nameKey(t),
      m = new Map();
    for (let i = 0; i < k.length - 1; i++) {
      const g = k.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  function dice(a, b) {
    const A = bgOf(a),
      B = bgOf(b);
    let i = 0,
      na = 0,
      nb = 0;
    for (const [g, n] of A) {
      na += n;
      if (B.has(g)) i += Math.min(n, B.get(g));
    }
    for (const n of B.values()) nb += n;
    return na + nb ? (2 * i) / (na + nb) : 0;
  }
  const JOSA = /(에게서|에게|께서|에서|으로|한테|이|가|은|는|을|를|의|와|과|로|도|에)$/;
  const words = (t) =>
    String(t || "")
      .split(/[\s,.·"'“”]+/)
      .map((w) => w.replace(JOSA, ""))
      .filter((w) => w.length >= 2);
  function sameMeaning(x, y, names = []) {
    const nx = String(x).match(/\d+/g) || [],
      ny = String(y).match(/\d+/g) || [];
    if ((nx.length || ny.length) && nx.join(",") !== ny.join(",")) return false; // 숫자가 다르면 다른 내용 (사건 1 / 사건 2)
    const d = dice(x, y);
    if (d >= 0.6) return true;
    if (d < 0.5) return false;
    const kx = nameKey(x),
      ky = nameKey(y);
    const shared = names.filter((n) => n && kx.includes(n) && ky.includes(n));
    const wx = new Set(words(x).filter((w) => !names.includes(nameKey(w)))),
      wy = words(y).filter((w) => !names.includes(nameKey(w)));
    return shared.length >= 2 && wy.some((w) => wx.has(w)); // 같은 인물 2명 이상 + 같은 핵심어 + 표현 유사
  }
  const sameNums = (x, y) => (String(x).match(/\d+/g) || []).join(",") === (String(y).match(/\d+/g) || []).join(",");
  const nameKeysOf = (a) =>
    a.characters
      .flatMap((c) => [c.name, ...(c.aliases || []), c.realName?.text])
      .filter(Boolean)
      .map(nameKey);
  const IMP = { high: 3, medium: 2, low: 1 };
  const maxImp = (x, y) => ((IMP[x] || 2) >= (IMP[y] || 2) ? x : y) || "medium";

  Object.assign(Core, {
    sameMeaning,
    similar,
    dedupeItems,
  });

  Object.assign(S.res, {
    IMP,
    ROLES,
    dedupeItems,
    dice,
    isObj,
    maxImp,
    nameKeysOf,
    normQ,
    quoteIn,
    sameMeaning,
    sameNums,
    similar,
    str,
    unionCap,
  });
})(typeof self !== "undefined" ? self : globalThis);
