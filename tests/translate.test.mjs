import assert from "node:assert/strict";
import {
  detectDominantSourceLang,
  buildContextualDocument,
  extractMarkedSegments,
  translateTexts,
} from "../src/content/translate.js";
import { inferDefaultTargetLang } from "../src/shared/storage.js";

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`PASS ${name}`);
    })
    .catch((err) => {
      console.error(`FAIL ${name}:`, err);
      process.exitCode = 1;
    });
}

await test("detectDominantSourceLang identifies scripts from auto OCR output", () => {
  assert.equal(detectDominantSourceLang([{ text: "何してるの？" }], "auto"), "ja");
  assert.equal(detectDominantSourceLang([{ text: "뭐하는 거야?" }], "auto"), "ko");
  assert.equal(detectDominantSourceLang([{ text: "你在干什么" }], "auto"), "zh-CN");
  assert.equal(detectDominantSourceLang([{ text: "Wait for me!" }], "auto"), "en");
  assert.equal(detectDominantSourceLang([{ text: "Wait" }], "ja"), "ja");
});

await test("buildContextualDocument and extractMarkedSegments round-trip cleanly", () => {
  const doc = buildContextualDocument(["Wait...\nplease", "I'm sorry."]);
  assert.equal(doc, "[[0]] Wait... please\n[[1]] I'm sorry.");
  const ok = extractMarkedSegments("[[0]] Tunggu... tolong\n[[ 1 ]] Aku minta maaf.", 2);
  assert.deepEqual(ok, ["Tunggu... tolong", "Aku minta maaf."]);
  assert.equal(extractMarkedSegments("[[0]] Tunggu...", 2), null);
  assert.equal(extractMarkedSegments("[[1]] Salah urutan\n[[0]] Halo", 2), null);
});

await test("translateTexts sends 1 contextual POST and applies Indonesian casual rules", async () => {
  const origFetch = globalThis.fetch;
  let calls = 0;
  let postedBody = "";
  globalThis.fetch = async (url, init = {}) => {
    calls += 1;
    postedBody = init.body ? String(init.body) : "";
    return {
      ok: true,
      json: async () => [
        [
          ["[[0]] Apakah Anda masih marah padaku?\n", "orig0"],
          ["[[1]] Namun saya tidak peduli.\n", "orig1"],
          ["[[2]] Oh, begitukah...", "orig2"],
        ],
      ],
    };
  };
  try {
    const out = await translateTexts(
      [
        { text: "ARE YOU STILL MAD AT ME?", style: "normal" },
        { text: "HOWEVER I DON'T CARE.", style: "normal" },
        { text: "I SEE...", style: "normal" },
      ],
      { from: "auto", to: "id" },
    );
    assert.equal(calls, 1);
    assert.match(postedBody, /sl=en/);
    assert.match(postedBody, /tl=id/);
    assert.deepEqual(
      out.map((b) => b.translated),
      ["APA KAMU MASIH MARAH PADAKU?", "TAPI AKU TIDAK PEDULI.", "BEGITU YA..."],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test("translateTexts falls back to translate_a/t batch if contextual markers are dropped", async () => {
  const origFetch = globalThis.fetch;
  const seenUrls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes("translate_a/single")) {
      return { ok: true, json: async () => [[["Teks tanpa marker yang hilang"]]] };
    }
    return {
      ok: true,
      json: async () => ["Tunggu.", "Baiklah."],
    };
  };
  try {
    const out = await translateTexts(
      [
        { text: "Wait.", style: "normal" },
        { text: "Alright.", style: "normal" },
      ],
      { from: "en", to: "id" },
    );
    assert.equal(seenUrls.length, 2);
    assert.match(seenUrls[0], /translate_a\/single/);
    assert.match(seenUrls[1], /translate_a\/t/);
    assert.deepEqual(
      out.map((b) => b.translated),
      ["Tunggu.", "Baiklah."],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test("inferDefaultTargetLang returns a valid language code", () => {
  const lang = inferDefaultTargetLang();
  assert.ok(lang === "id" || lang === "en");
});

await test("translateTexts falls back across gtx 429 -> client=at 429 -> MyMemory 200", async () => {
  const origFetch = globalThis.fetch;
  const seenUrls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes("translate.googleapis.com") || u.includes("translate.google.com")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (u.includes("api.mymemory.translated.net")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          responseStatus: 200,
          quotaFinished: false,
          responseData: { translatedText: "[[0]] Mundur!\n[[1]] Hati-hati!" },
        }),
      };
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };
  try {
    const out = await translateTexts(
      [
        { text: "Stay back!", style: "normal" },
        { text: "Watch out!", style: "normal" },
      ],
      { from: "en", to: "id" },
    );
    assert.ok(seenUrls.some((u) => u.includes("translate.googleapis.com")));
    assert.ok(seenUrls.some((u) => u.includes("translate.google.com")));
    assert.ok(seenUrls.some((u) => u.includes("api.mymemory.translated.net")));
    assert.deepEqual(
      out.map((b) => b.translated),
      ["Mundur!", "Hati-hati!"],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
