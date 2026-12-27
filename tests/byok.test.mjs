import assert from "node:assert/strict";
import {
  buildTextTranslatePrompt,
  parseByokTextResponse,
  resolveGeminiThinkingConfig,
  resolveProviderConfig,
  runByokTextTranslate,
} from "../src/background/byok.js";
import { ENGINE_MODES, BYOK_PROVIDERS } from "../src/shared/consts.js";
import { liveRetryDelay, preferFullPrompt, useCompactPrompt } from "../src/background/live-llm-policy.js";
import { glossaryFingerprint, parseGlossary, selectRelevantGlossary } from "../src/shared/glossary.js";

// 1. Engine labels & 6 provider presets match specification.
assert.deepEqual(ENGINE_MODES, [
  ["local", "Google Translate"],
  ["byok", "LLM Translate"],
]);
assert.deepEqual(
  BYOK_PROVIDERS.map(([code]) => code),
  ["groq", "gemini", "openrouter", "ollama", "openai", "custom"],
);

// 2. Provider config resolution (Groq requires key, Ollama does not).
const groqCfg = resolveProviderConfig("groq", "", "");
assert.equal(groqCfg.code, "groq");
assert.equal(groqCfg.model, "openai/gpt-oss-20b");
assert.equal(groqCfg.baseUrl, "https://api.groq.com/openai/v1");
assert.equal(groqCfg.requiresKey, true);
assert.equal(resolveProviderConfig("groq", "llama-3.3-70b-versatile", "").model, "openai/gpt-oss-20b");
assert.equal(resolveProviderConfig("groq", "openai/gpt-oss-120b", "").model, "openai/gpt-oss-120b");

const ollamaCfg = resolveProviderConfig("ollama", "", "");
assert.equal(ollamaCfg.code, "ollama");
assert.equal(ollamaCfg.model, "qwen2.5:7b");
assert.equal(ollamaCfg.baseUrl, "http://localhost:11434/v1");
assert.equal(ollamaCfg.requiresKey, false);

// 3. Prompt builder includes tone instructions and previousContext read-only block.
const slangPrompt = buildTextTranslatePrompt({
  texts: ["TWO MORE BASKETS AND YOU'RE MINE!!", "LET'S GO!"],
  sourceLang: "en",
  targetLang: "id",
  tone: "slang",
  previousContext: [{ s: "Hanamichi!", t: "Hanamichi!" }],
});
assert.ok(slangPrompt.includes("gue/elo"), "Slang tone must mention gue/elo");
assert.ok(slangPrompt.includes('"prev"'), "Prompt must include prev context when provided");
assert.ok(slangPrompt.includes("Do NOT include \"prev\" in your output"));

// 4. Response parser handles fenced JSON, out-of-order indices, 1-based indices, and plain arrays.
assert.deepEqual(
  parseByokTextResponse('```json\n{"items":[{"i":1,"t":"Ayo!"},{"i":0,"t":"Dua poin lagi, kau habis!!"}]}\n```', 2),
  ["Dua poin lagi, kau habis!!", "Ayo!"],
);
assert.deepEqual(
  parseByokTextResponse('{"items":[{"i":1,"t":"Satu"},{"i":2,"t":"Dua"}]}', 2),
  ["Satu", "Dua"],
);
assert.deepEqual(parseByokTextResponse('["Halo","Dunia"]', 2), ["Halo", "Dunia"]);
assert.deepEqual(
  parseByokTextResponse('<think>reasoning here</think>\n{"items":[{"i":0,"t":"Mantap!"}]}', 1),
  ["Mantap!"],
);
assert.throws(() => parseByokTextResponse("not json at all", 2), /invalid JSON/i);

// 5. Strict error policy: missing API key for cloud providers throws immediately (never silent fallback).
await assert.rejects(
  () => runByokTextTranslate({ provider: "groq", apiKey: "", texts: ["Hello"] }),
  /API key is not configured/i,
);

// 6. Custom Glossary parsing & deterministic cache fingerprint.
{
  const parsed = parseGlossary(`
    # Soul Land terms
    Tang San = Tang San
    Spirit Ring -> Cincin Roh
    Senior Brother => Kakak Seperguruan
    Hyung : Bang
    // duplicate override (last wins)
    spirit ring = Gelang Roh
    Level: 99 = Level: 99
    invalid line without separator
  `);
  assert.equal(parsed.length, 5);
  assert.equal(parsed.find((e) => e.source.toLowerCase() === "spirit ring")?.target, "Gelang Roh");
  assert.equal(parsed.find((e) => e.source === "Level: 99")?.target, "Level: 99");

  assert.equal(glossaryFingerprint(""), "0");
  assert.equal(
    glossaryFingerprint("Tang San = Tang San\nSpirit Ring = Cincin Roh"),
    glossaryFingerprint("# comment\n\n  tang san -> Tang San \nSpirit Ring => Cincin Roh\n"),
    "Fingerprint should ignore formatting/comments",
  );
  assert.notEqual(
    glossaryFingerprint("Spirit Ring = Cincin Roh"),
    glossaryFingerprint("Spirit Ring = Gelang Roh"),
    "Fingerprint must change when translation changes",
  );
}

// 7. Token-efficient smart filter: small glossaries pass through, large glossaries filter with OCR typo tolerance.
{
  const smallRaw = "Tang San = Tang San\nSpirit Ring = Cincin Roh";
  const smallSelected = selectRelevantGlossary(smallRaw, ["UNRELATED TEXT"]);
  assert.equal(smallSelected.length, 2, "Small glossary (<= 15) should always be included in full");

  const largeEntries = [
    { source: "Tang San", target: "Tang San" },
    { source: "Spirit Ring", target: "Cincin Roh" },
    { source: "Hanamichi", target: "Hanamichi" },
    { source: "Senior Brother", target: "Kakak Seperguruan" },
    { source: "Dantian", target: "Dantian" },
    { source: "Rasengan", target: "Rasengan" },
    { source: "Bankai", target: "Bankai" },
    { source: "Sharingan", target: "Sharingan" },
    { source: "Domain Expansion", target: "Perluasan Wilayah" },
    { source: "Hunter Guild", target: "Serikat Pemburu" },
    { source: "Shadow Monarch", target: "Raja Bayangan" },
    { source: "Murim Alliance", target: "Aliansi Murim" },
    { source: "Heavenly Demon", target: "Iblis Surgawi" },
    { source: "Sect Master", target: "Ketua Sekte" },
    { source: "Elder Council", target: "Dewan Tetua" },
    { source: "Spirit Beast", target: "Hewan Roh" },
    { source: "Martial Soul", target: "Jiwa Bela Diri" },
    { source: "Soul Power", target: "Kekuatan Roh" },
  ];
  const filtered = selectRelevantGlossary(
    largeEntries,
    ["TANG S4N, USE YOUR SPIRT RING NOW!", "LET IT GO, HANA- MICHI!"],
    [{ s: "Senior Brother is here", t: "Kakak Seperguruan sudah tiba" }],
  );
  const sources = filtered.map((e) => e.source);
  assert.ok(sources.includes("Tang San"), "Homoglyph OCR typo 'TANG S4N' should match Tang San");
  assert.ok(sources.includes("Spirit Ring"), "1-char OCR typo 'SPIRT RING' should match Spirit Ring");
  assert.ok(sources.includes("Hanamichi"), "Hyphenated line break 'HANA- MICHI' should match Hanamichi");
  assert.ok(sources.includes("Senior Brother"), "Previous context term should be retained");
  assert.ok(!sources.includes("Rasengan"), "Unrelated terms must be filtered out to save tokens");
  assert.ok(!sources.includes("Bankai"), "Unrelated terms must be filtered out to save tokens");
  assert.equal(filtered.length, 4, `Expected exactly 4 relevant entries, got ${sources.join(", ")}`);
}

// 8. Prompt includes Smart OCR Typo Correction rules & conditional glossary block.
{
  const withGlossary = buildTextTranslatePrompt({
    texts: ["1'm gonna activate my Spirt Ring!"],
    sourceLang: "en",
    targetLang: "id",
    tone: "casual",
    glossary: "Spirit Ring = Cincin Roh",
  });
  assert.ok(withGlossary.includes("l/I/1"), "Prompt must include visual homoglyph OCR fix rules");
  assert.ok(withGlossary.includes("HANA- MICHI"), "Prompt must include line-break hyphen OCR fix rules");
  assert.ok(withGlossary.includes('"glossary":{"Spirit Ring":"Cincin Roh"}'), "Prompt must inject matched glossary");
  assert.ok(withGlossary.includes('Do NOT include "glossary" in your output'));

  const noGlossary = buildTextTranslatePrompt({
    texts: ["Hello there!"],
    sourceLang: "en",
    targetLang: "id",
    tone: "casual",
    glossary: "",
  });
  assert.ok(!noGlossary.includes('"glossary"'), "Empty glossary must not bloat prompt");
}

// 9. Gemini 3.x & 2.5 thinkingConfig, index-map parser, and missing-item retry / strict completeness guard.
{
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-3.5-flash-lite"), { thinkingLevel: "MINIMAL" });
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-3-flash-preview"), { thinkingLevel: "MINIMAL" });
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-2.5-flash"), { thinkingBudget: 0 });
  assert.equal(resolveGeminiThinkingConfig("gemini-2.0-flash"), null);

  assert.deepEqual(parseByokTextResponse('{"0":"Halo","1":"Dunia"}', 2), ["Halo", "Dunia"]);
  assert.deepEqual(parseByokTextResponse('{"items":[{"i":0,"translation":"Mantap"}]}', 1), ["Mantap"]);

  // Mock Gemini returning only 1/3 items on first call, then returning the missing 2 on targeted retry.
  const prevFetch = globalThis.fetch;
  try {
    const sentBodies = [];
    let callCount = 0;
    globalThis.fetch = async (_url, opts) => {
      callCount += 1;
      sentBodies.push(JSON.parse(opts.body));
      const payload =
        callCount === 1
          ? { candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ i: 0, t: "Pertama" }] }) }] } }] }
          : {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          items: [
                            { i: 0, t: "Kedua" },
                            { i: 1, t: "Ketiga" },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            };
      payload.modelVersion = "gemini-3.5-flash-lite";
      payload.usageMetadata = { promptTokenCount: 420, candidatesTokenCount: 100 + callCount, totalTokenCount: 528 + callCount,
        cachedContentTokenCount: 0, thoughtsTokenCount: 8, extra: "PRIVATE" };
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
    };

    const liveRequests = [];
    const liveMetrics = {};
    const res = await runByokTextTranslate({
      liveReader: true,
      liveRequests,
      liveMetrics,
      provider: "gemini",
      apiKey: "test-key",
      model: "gemini-3.5-flash-lite",
      texts: ["First", "Second", "Third"],
      sourceLang: "en",
      targetLang: "id",
    });
    assert.equal(callCount, 2, "Should automatically retry only the missing bubble indices");
    assert.equal(liveMetrics.missing, 2);
    assert.equal(liveMetrics.unresolved, 0);
    assert.deepEqual(liveMetrics.prompts.map(p => p.compact), [1, 0]);
    assert.equal(useCompactPrompt("gemini"), false);
    assert.equal(useCompactPrompt("groq"), true);
    assert.equal(liveMetrics.texts, 3);
    assert.deepEqual(liveMetrics.prompts.map(p => [p.first, p.texts, p.dialogue]), [[0, 3, 16], [1, 2, 11]]);
    assert.equal(liveMetrics.promptChars, liveMetrics.prompts.reduce((n, p) => n + p.length, 0));
    assert.deepEqual(liveRequests.map(q => [q.input, q.output, q.cached, q.reasoning]), [[420, 101, 0, 8], [420, 102, 0, 8]]);
    assert.doesNotMatch(JSON.stringify(liveRequests), /PRIVATE|First|Second|test-key/);
    assert.doesNotMatch(JSON.stringify(liveMetrics), /First|Second|test-key/);
    assert.deepEqual(liveRequests.map(r => r.status), [200, 200]);
    for (const r of liveRequests) {
      assert.deepEqual(Object.keys(r).sort(), ["body", "bodyAt", "cached", "headers", "input", "output", "reasoning", "startedAt", "status"]);
      assert.ok(r.startedAt <= r.bodyAt);
      assert.ok(r.headers >= 0 && r.body >= 0);
    }
    assert.deepEqual(res.translations, ["Pertama", "Kedua", "Ketiga"]);
    assert.deepEqual(sentBodies[0].generationConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
    assert.equal(sentBodies[0].generationConfig.maxOutputTokens, 8192);
    assert.ok(sentBodies[0].generationConfig.responseSchema, "Should send structured responseSchema to Gemini");

    // The live partial response above forced full prompts for live Gemini.
    // Batch should still start compact, with the same full missing-item repair.
    callCount = 0;
    const batchOptions = {
      batchDownload: true, provider: "gemini", apiKey: "test-key", model: "gemini-3.5-flash-lite",
      sourceLang: "en", targetLang: "id", tone: "neutral", texts: ["First", "Second", "Third"],
      previousContext: Array.from({length: 7}, (_, i) => ({s: "Chapter " + i, t: "Bab " + i})),
      glossary: "First = Pertama",
    };
    const batchRequests = [], batchMetrics = {};
    let batch = await runByokTextTranslate({ ...batchOptions, liveRequests: batchRequests, liveMetrics: batchMetrics });
    assert.equal(batchMetrics.batchModel, batchOptions.model);
    assert.deepEqual(batchMetrics.prompts.map(p => p.compact), [1, 0]);
    assert.equal(batchMetrics.missing, 2);
    assert.equal(batchMetrics.unresolved, 0);
    assert.deepEqual(batchRequests.map(q => [q.reportedModel, q.input, q.output, q.total, q.cached, q.reasoning]),
      [[batchOptions.model, 420, 101, 529, 0, 8], [batchOptions.model, 420, 102, 530, 0, 8]]);
    assert.doesNotMatch(JSON.stringify([batchRequests, batchMetrics]), /PRIVATE|First|Chapter|test-key/);
    assert.deepEqual(batch.translations, res.translations);
    assert.equal(callCount, 2);
    const promptAt = i => sentBodies[i].contents[0].parts[0].text;
    assert.equal(promptAt(2), buildTextTranslatePrompt(batchOptions, null, true));
    assert.equal(promptAt(3), buildTextTranslatePrompt({ ...batchOptions, texts: ["Second", "Third"] }));
    assert.deepEqual(sentBodies[2].generationConfig, sentBodies[0].generationConfig);
    assert.deepEqual(sentBodies[2].safetySettings, sentBodies[0].safetySettings);
    batch = await runByokTextTranslate({ ...batchOptions, texts: ["First", "Second"] });
    assert.equal(callCount, 3);
    assert.equal(promptAt(4), buildTextTranslatePrompt({ ...batchOptions, texts: ["First", "Second"] }));
    assert.equal(batch.translations.length, 2);

    // If retry also returns only 1/4 bubbles, strict guard must throw instead of silently keeping English.
    callCount = 0;
    globalThis.fetch = async () => {
      callCount += 1;
      const payload = {
        candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ i: 0, t: "Satu" }] }) }] } }],
      };
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
    };
    await assert.rejects(
      () =>
        runByokTextTranslate({
          provider: "gemini",
          apiKey: "test-key",
          model: "gemini-3.5-flash-lite",
          texts: ["One", "Two", "Three", "Four"],
          sourceLang: "en",
          targetLang: "id",
        }),
      /incomplete translations/i,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
}

{
  const profile = {};
  const options = { texts: ["Spirit Ring", "A\nB"], glossary: "Spirit Ring = Cincin Roh\nUnused = PRIVATE",
    previousContext: Array.from({ length: 8 }, () => ({ s: "a".repeat(150), t: "b" })) };
  const prompt = buildTextTranslatePrompt(options, profile);
  assert.equal(prompt, buildTextTranslatePrompt(options));
  assert.equal(profile.length, prompt.length);
  assert.equal(profile.previous, 6 * 121);
  assert.equal(profile.dialogue, 14);
  // Small glossaries are sent in full, including unmatched entries.
  assert.equal(profile.glossary, "Spirit RingCincin RohUnusedPRIVATE".length);
  assert.equal(profile.instructions, prompt.indexOf("INPUT:\n") + 7);
  assert.ok(Object.values(profile).every(n => Number.isFinite(n) && n >= 0));
}
// Compare decoded input and required output, including indices >9,
// repeated dialogue, escaping and the exact history/glossary selection.
for (const tone of ["slang", "casual", "neutral"]) {
  for (const targetLang of ["id", "en"]) {
    for (const history of [false, true]) {
      const texts = ["龍", "Sora", "Sora", "釧路\nA", '"0"', "\\", "?", "", "…", "1", "10", "A"];
      const options = { texts, tone, targetLang, sourceLang: "ja", glossary: history ? "Sora = Langit" : "",
        previousContext: history ? Array.from({ length: 9 }, (_, i) => ({ s: i + "龍".repeat(150), t: "t" + i })) : [] };
      const decode = prompt => JSON.parse(prompt.split("INPUT:\n").at(-1));
      const full = buildTextTranslatePrompt(options);
      const compact = buildTextTranslatePrompt(options, {}, true);
      assert.ok(compact.length < full.length);
      const input = decode(compact);
      assert.deepEqual({ ...input, items: Object.entries(input.items).map(([i,s]) => ({i: +i,s})) }, decode(full));
      assert.equal(input.prev?.length ?? 0, history ? 6 : 0);
      assert.equal(input.glossary?.Sora, history ? "Langit" : undefined);
      assert.match(compact, /original indices/);
      assert.match(compact, /Translate all 12 once each/);
      assert.ok(compact.includes('{"items":[{"i":0,"t":"translation"}]}'));
      if (targetLang === "id") assert.match(compact, /Indonesian/);
      if (tone === "neutral") assert.match(compact, /semi-formal/);
      if (tone === "slang" && targetLang === "id") assert.match(compact, /gue\/elo/);
    }
  }
}

{
  const sample = { headers: 900 };
  assert.equal(liveRetryDelay("groq", sample, null, 0), 750);
  assert.equal(liveRetryDelay("groq", { headers: 900 }, null, 100), 1500);
  assert.equal(liveRetryDelay("groq", { headers: 900 }, null, 300), 3000);
  assert.equal(liveRetryDelay("gemini", { headers: 700 }, null, 300), 800);
  assert.equal(liveRetryDelay("groq", { headers: 400 }, null, 60300), 1100);
  assert.equal(liveRetryDelay("custom", { headers: 40 }, null, 0), 1500);
  assert.equal(liveRetryDelay("ollama", { headers: 800 }, "5", 0), 5000);
  const long = { headers: 13 };
  assert.equal(liveRetryDelay("ollama", long, "600", 1), null);
  assert.equal(long.suppressed, 1);
  assert.equal(long.serverWait, 600000);
  preferFullPrompt("custom", 100);
  assert.equal(useCompactPrompt("custom", 300099), false);
  assert.equal(useCompactPrompt("custom", 300100), true);
}
console.log("PASS byok LLM text-translate, compact prompt parity and live retry policy");
