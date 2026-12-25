import assert from "node:assert/strict";
import {
  detectDominantSourceLang,
  buildContextualDocument,
  extractMarkedSegments,
  translateTexts,
} from "../src/content/translate.js";
import { inferDefaultTargetLang } from "../src/shared/storage.js";
import { startGooglePage } from "../src/shared/google-page-profile.js";
import { formatProfile, mergeProfile } from "../src/shared/batch-profile.js";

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

await test("Google health keeps retry order, delay and translations unchanged", async () => {
  const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  let now = 0;
  const events = [];
  try {
    globalThis.setTimeout = (fn, ms) => { events.push(ms); now += ms; fn(); };
    globalThis.fetch = async (url, options) => {
      events.push([String(url), options.method, String(options.body)]);
      now += 125;
      if (events.length === 1) return { ok: false, status: 503 };
      return { ok: true, status: 200, json: async () => ["Kembali"] };
    };
    const run = diagnostic => translateTexts([{ text: "Return", style: "normal" }],
      { from: "en", to: "id", diagnostic });
    const expected = await run();
    const baseline = events.splice(0);
    const profile = {};
    const diagnostic = startGooglePage(profile, 7, 21, () => now);
    diagnostic.mark("local");
    assert.deepEqual(await run(diagnostic), expected);
    diagnostic.finish();
    assert.deepEqual(events, baseline);
    assert.equal(events[1], 600);
    assert.equal(profile.gtBatch, 2);
    assert.equal(profile.gtFallback || 0, 0);
    assert.equal(profile.gt5xx, 1);
    assert.equal(profile.gtIssue_http503, 1);
    assert.equal(profile.gtIssues, 1);
    assert.equal(profile.gtBackoff, 600);
    assert.equal(profile.gtRetries, 1);
    assert.equal(profile.gtRequestMs, 250);
    assert.equal(profile.gtPeak, 125);
    assert.equal(profile.gtCharacters, 6);
    assert.equal(profile.googleSlow[0].total, 850);
    assert.equal(profile.googleSlow[0].local, 250);
    assert.doesNotMatch(JSON.stringify(profile), /Return|Kembali|googleapis/);
  } finally {
    Object.assign(globalThis, original);
  }
});

await test("Google errors preserve retry timing and classify JSON and fetch failures without logging content", async () => {
  const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  try {
    let now = 0;
    const events = [];
    globalThis.setTimeout = (fn, ms) => { events.push(ms); now += ms; fn(); };
    globalThis.fetch = async () => {
      events.push("request");
      now += 90;
      if (events.length === 1) throw new TypeError("Private network message");
      if (events.length === 3) return { ok: true, status: 200, json: async () => { throw new SyntaxError("Private body"); } };
      return { ok: true, status: 200, json: async () => ["Kembali"] };
    };
    const run = diagnostic => translateTexts([{text:"Return", style:"normal"}], {from:"en", to:"id", diagnostic});
    const expected = await run();
    const baseline = events.splice(0);
    const worker = {};
    const d = startGooglePage(worker, 1, 20, () => now);
    d.mark("local");
    assert.deepEqual(await run(d), expected);
    d.finish();
    assert.deepEqual(events, baseline);
    assert.deepEqual(events, ["request", 600, "request", 2400, "request"]);
    assert.equal(worker.gtIssue_json, 1);
    assert.equal(worker.gtIssue_network, 1);
    assert.equal(worker.gtIssueMs, 180);
    assert.equal(worker.gtRoute_gtBatch, 2);
    assert.doesNotMatch(JSON.stringify(worker), /Private|Return|Kembali|googleapis/);
  } finally {
    Object.assign(globalThis, original);
  }
});

await test("Google extension messaging errors stay distinct and never leak raw errors", async () => {
  const chrome = globalThis.chrome;
  const sleep = globalThis.setTimeout;
  const events = [];
  try {
    globalThis.setTimeout = (fn, ms) => { events.push(ms); fn(); };
    let n = 0;
    globalThis.chrome = {runtime: { id: "fixture", sendMessage(msg, respond) {
      events.push(msg.payload.googleDiagnostics);
      ++n;
      if (n === 1) this.lastError = {message:"Private port closed"};
      respond(n === 3 ? {ok:true, json:["Kembali"]} : undefined);
      delete this.lastError;
    }}};
    const profile = {};
    const diagnostic = startGooglePage(profile, 1, 20);
    diagnostic.mark("local");
    const result = await translateTexts([{text:"Return", style:"normal"}], {from:"en", to:"id", diagnostic});
    diagnostic.finish();
    assert.equal(result[0].translated, "Kembali");
    assert.deepEqual(events, [true, 600, true, 2400, true]);
    assert.equal(profile.gtIssue_bridge, 1);
    assert.equal(profile.gtIssue_missing, 1);
    assert.doesNotMatch(JSON.stringify(profile), /Private|Return|Kembali/);
  } finally {
    if (chrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = chrome;
    globalThis.setTimeout = sleep;
  }
});

await test("Google issue reports merge HTTP codes, rejected promises and bad payloads exactly once", async () => {
  const job = {};
  for (const number of [7, 8]) {
    const worker = {}, previous = {};
    let time = 0;
    const d = startGooglePage(worker, 1, 20, () => time);
    d.mark("local");
    const timeout = new DOMException("Private", "TimeoutError");
    const rejected = Promise.reject(timeout);
    assert.equal(d.request("gtContext", () => rejected), rejected);
    await assert.rejects(rejected, error => error === timeout);
    for (const res of [
      {ok:false, status:403}, {ok:false, googleError:"network"}, {ok:false, googleError:"Private"},
      {ok:true, json:{}}, {ok:true, json:[]}, {ok:true, json:["Private"]},
    ]) await d.request("gtBatch", async () => { time += 50; return res; });
    d.finish();
    for (let i=0; i<2; i++) mergeProfile(job, worker, previous, {number, position:number-6});
  }
  assert.equal(job.gtIssues, 12);
  assert.equal(job.gtIssue_http403, 2);
  assert.equal(job.gtIssue_timeout, 2);
  assert.equal(job.gtIssue_unknown, 2);
  assert.equal(job.gtIssue_empty, 2);
  assert.equal(job.gtIssue_shape, 2);
  assert.equal(job.googleErrorPages.length, 2);
  const report = formatProfile(job, 2000);
  assert.match(report, /HTTP 403 +2/);
  assert.match(report, /Ch\. 7 · Page 1\/20 · #2 · Batch · HTTP 403/);
  assert.match(formatProfile(job, 2000, true), /Diagnostik galat terjemahan Google/);
  assert.doesNotMatch(JSON.stringify(job), /Private/);
  assert.doesNotMatch(formatProfile({llm:1000}, 1000), /Google translation error diagnostics/);
});

await test("Google network percentiles merge samples across workers without replay or double counting", async () => {
  const job = {};
  for (const number of [7, 8]) {
    const worker = {}, previous = {};
    let now = 0;
    const durations = number === 7 ? [100, 100, 100, 200] : [1250, 7000];
    for (const [i, ms] of durations.entries()) {
      const d = startGooglePage(worker, i + 1, 20, () => now);
      d.mark("local");
      await d.request("gtBatch", async () => {
        now += ms;
        return ms === 7000 ? { ok: false, status: 503 } :
          { ok: true, json: ["Private response"], googleTiming: { headers: ms - 10, body: 5 } };
      });
      d.finish();
      for (let j = 0; j < 2; j++) mergeProfile(job, worker, previous, {number, position:number-6});
    }
  }
  assert.equal(job.gnApiSamples, 6);
  assert.equal(job.gnApiSlow, 2);
  assert.equal(job.gnApiSlowOk, 1);
  assert.equal(job.gnApiTimed, 5);
  assert.equal(job.gnApiBody, 25);
  assert.equal(job.gnApiHeaders, 1700);
  assert.equal(job.googleSlowApi.length, 2);
  const report = formatProfile(job, 12000);
  assert.match(report, /100 ms \/ 7000 ms/);
  assert.match(report, /Ch\. 8 · Page 1 · Batch · 1\.25 s · OK/);
  assert.match(report, /Ch\. 8 · Page 2 · Batch · 7\.00 s · issue/);
  assert.match(formatProfile(job, 12000, true), /Jaringan Google/);
  assert.doesNotMatch(JSON.stringify(job), /Private/);
  assert.doesNotMatch(formatProfile({llm:1000}, 1000), /Google network/);
});

await test("Google progress identifies stalled work without changing stage totals", async () => {
  const phases = [];
  const profile = {};
  let now = 0;
  const d = startGooglePage(profile, 1, 20, () => now, phase => phases.push(phase), 5);
  d.mark("ocr");
  await new Promise(resolve => setTimeout(resolve, 15));
  now = 4800;
  d.mark("local");
  await d.request("gtContext", async () => ({ok:false, status:403}));
  d.finish();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(phases, ["google:1:ocr", "google:1:local", "google:1:local:1:0", "google:1:local:1:0:http403", "downloading"]);
  assert.equal(profile.googleSlow[0].ocr, 4800);
});

await test("Google profile merges only new counters and retains the slowest five pages", () => {
  const job = {};
  for (const number of [7, 8]) {
    let now = 0;
    const worker = {}, previous = {};
    for (let i = 1; i <= 7; i++) {
      const d = startGooglePage(worker, i, 21, () => now);
      d.mark("wait");
      d.observeOcr({ deep: { ocrWork: (8 - i) * number * 100, localLines: 250, recRuns: 7,
        google: { regionCalls: 3, regionRead: 125, regionRun: 100 } },
        googleConcurrency: { overlap: 75 } });
      now += i * number * 100;
      d.mark("save");
      d.pageRetry();
      d.finish();
      d.finish();
      mergeProfile(job, worker, previous, { position: number - 6, number });
    }
    mergeProfile(job, worker, previous, { position: number - 6, number });
  }
  assert.equal(job.gtPageRetries, 14);
  assert.equal(job.googleSlow.length, 5);
  assert.equal(job.googleSlowOcr.length, 5);
  assert.equal(job.googleSlowOcr[0].page, 1);
  assert.equal(job.googleSlowOcr[0].number, 8);
  const report = formatProfile(job, 90000);
  assert.match(report, /Ch\. 8 · Page 7\/21 · 5\.60 s/);
  assert.match(report, /Page retry Save ×1/);
  assert.match(report, /Slowest Google OCR passes by page/);
  assert.match(report, /Ch\. 8 · Page 1\/21 · 5\.60 s · Overlap 0\.07 s/);
  assert.match(report, /Region calls \/ readback \/ inference +3 \/ 0\.13 s \/ 0\.10 s/);
  assert.match(formatProfile(job, 90000, true), /Statistik terjemahan Google/);
  assert.doesNotMatch(formatProfile({ tabPages: 2, llm: 1000 }, 2000), /Google translation health/);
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
    const profile = {};
    const diagnostic = startGooglePage(profile, 1, 2);
    diagnostic.mark("local");
    const out = await translateTexts(
      [
        { text: "Stay back!", style: "normal" },
        { text: "Watch out!", style: "normal" },
      ],
      { from: "en", to: "id", diagnostic },
    );
    diagnostic.finish();
    assert.equal(profile.gtRequests, 3);
    assert.equal(profile.gt429, 2);
    assert.equal(profile.gtIssue_http429, 2);
    assert.equal(profile.gtIssues, 2);
    assert.equal(profile.gtContext, 1);
    assert.equal(profile.gtAlt, 1);
    assert.equal(profile.gtMemory, 1);
    assert.equal(profile.gtFallback, 2);
    assert.equal(profile.gtEntries, 2);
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
