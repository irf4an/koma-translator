import assert from "node:assert/strict";
import {
  buildTextTranslatePrompt,
  parseByokTextResponse,
  resolveProviderConfig,
  runByokTextTranslate,
} from "../src/background/byok.js";
import { ENGINE_MODES, BYOK_PROVIDERS } from "../src/shared/consts.js";
import { glossaryFingerprint, parseGlossary, selectRelevantGlossary } from "../src/shared/glossary.js";

// 1. Engine labels & 6 provider presets match specification.
assert.deepEqual(ENGINE_MODES, [
  ["local", "Local OCR + Google Translate"],
  ["byok", "Local OCR + LLM Translate"],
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

console.log("PASS byok LLM text-translate unit tests");
