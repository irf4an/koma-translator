import assert from "node:assert/strict";
import {
  buildTextTranslatePrompt,
  parseByokTextResponse,
  resolveProviderConfig,
  runByokTextTranslate,
} from "../src/background/byok.js";
import { ENGINE_MODES, BYOK_PROVIDERS } from "../src/shared/consts.js";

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

console.log("PASS byok LLM text-translate unit tests");
