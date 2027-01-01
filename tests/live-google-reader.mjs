import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
try {
  for (const scenario of ["naver", "llm:naver", "kuaikan", "llm:kuaikan", "byok", "llm:earlyPriority", "llm:earlyTimeout", "llm:earlyScroll", "llm:cached", "llm:rebind", "llm:lateCache", "llm:image429",
    "llm:pipeline", "llm:failure", "llm:direct", "llm:moving", "llm:guard", "llm:replaceDuring",
    "llm:shiftDuring", "llm:shiftPending", "llm:shiftReplaced", "llm:retryPacing", "llm:limitPacing",
    "llm:lateFailure", "llm:manual", "llm:early", "llm:foreground",
    "earlyPriority", "earlyTimeout", "earlyScroll", "recovery", "early", "earlyCached", "local", "cached", "extended", "lateCache", "rebind", "google429", "image429", "pipeline", "failure", "direct", "moving"]) {
    const mode = scenario.replace(/^llm:/, "");
    const byok = scenario === "byok" || scenario.startsWith("llm:");
    const startup = mode.startsWith("early");
    const competing = ["earlyPriority", "earlyTimeout", "earlyScroll"].includes(mode);
    const images = competing ? [1, 2] : startup ? [1] : ["local", "cached"].includes(mode) ? [1, 2, 3] : [1, 2, 3, 4, 5];
    const page = await browser.newPage();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    if (startup) await page.exposeFunction("releaseImage", () => release());
    await page.route("**/*", async route => {
      const { pathname, hostname } = new URL(route.request().url());
      if (startup && hostname === "cdn.test" && pathname === "/page-1.svg") await gate;
      if (hostname === "cdn.test" || pathname.endsWith(".svg")) return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="white"/></svg>',
      });
      if (pathname.startsWith("/src/")) {
        let body = fs.readFileSync("." + pathname, "utf8");
        if (pathname === "/src/content/main.js") {
          body = body.replace(/boot\(\)\.catch.*$/m, "export { pumpWindow, state, liveProfile, retranslateTarget };");
        }
        return route.fulfill({ body, contentType: "text/javascript" });
      }
      return route.fulfill({
        contentType: "text/html",
        body: '<main class="chapter-reader">' + images.map(i =>
          '<img style="display:block" width="800" height="1200" src="' + (mode === "direct" ? "" : "https://cdn.test") + '/page-' + i + '.svg">').join("") + "</main>",
      });
    });
    const reader = mode === "naver" ? "https://comic.naver.com/webtoon/detail?titleId=1&no=1" :
      mode === "kuaikan" ? "https://www.kuaikanmanhua.com/webs/comic-next/682699" :
      "https://mangafire.to/title/test-story/chapter/abc";
    await page.goto(reader, { waitUntil: startup ? "domcontentloaded" : "load" });
    const result = await page.evaluate(async ({ mode, byok }) => {
      const events = [];
      let restored = false;
      const cache = {};
      let afterIdle = false;
      const delayed = ["pipeline", "failure", "direct", "moving", "guard", "replaceDuring"].includes(mode) || mode.startsWith("shift");
      let translating = 0, maxTranslations = 0, overlaps = 0;
      const starts = [];
      let manual;
      let refining = 0, guardViolations = 0;
      const mask = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"/>');
      const bubble = { x: 50, y: 100, width: 190, height: 150, text: "Good day" };
      window.chrome = {
        i18n: { getUILanguage: () => "en" },
        runtime: {
          id: "test", getURL: p => location.origin + "/" + p, onMessage: { addListener() {} },
          sendMessage({ type, payload }, cb) {
            if (type === "fetch_image") {
              if (Boolean(payload.warmLlm) !== (byok && mode.startsWith("early") && payload.imageUrl.endsWith("page-1.svg"))) {
                throw Error("unexpected startup OCR warmup");
              }
              events.push(["prefetch", payload.imageUrl]);
              if (mode === "foreground") {
                // Image still pending when translation ends. Neither next
                // page has a speculative OCR slot that could mask pacing.
                return new Promise(resolve => setTimeout(() => resolve({
                  ok: true, dataUrl: "data:image/png;base64," + btoa(payload.imageUrl),
                }), 550));
              }
              if (mode === "image429") return Promise.resolve({ ok: false, imageFailure: "gnHttp429" });
              return Promise.resolve({ ok: true, dataUrl: "data:image/png;base64," + btoa(payload.imageUrl) });
            }
            if (type === "offscreen_ocr") {
              if (mode === "naver" && payload.sourceLang !== "ko") throw Error("expected Korean OCR");
              if (mode === "kuaikan" && payload.sourceLang !== "zh-CN") throw Error("expected Chinese OCR");
              if (Boolean(payload.liveGoogleRegionReadback) !== !byok) {
                throw Error("wrong live Google region canvas scope");
              }
              if (payload.googleConcurrent || Boolean(payload.liveGoogleResources) !== !byok ||
                  Boolean(payload.liveLlmRecognition) !== byok) {
                throw Error("wrong OCR diagnostics scope");
              }
              const source = mode === "direct" ? payload.dataUrl.split(",")[0] : payload.imageUrl || atob(payload.dataUrl.split(",")[1]);
              events.push(["ocr", source, payload.width, payload.height, payload.aiInpainting, payload.progressiveAiInpaint]);
              if (translating) {
                overlaps++;
                if (refining) guardViolations++;
                if (mode === "failure") return cb({ ok: false, error: "speculative failure" });
                if (mode === "lateFailure") return setTimeout(() => cb({ ok: false, error: "late failure" }), 115);
                if (mode === "replaceDuring" && source.endsWith("page-2.svg")) {
                  // The proxy can rebind these exact bytes. The OCR slot must
                  // still reject the detached page and keep the next one usable.
                  const old = document.querySelector('.chapter-reader > img[src$="page-2.svg"]');
                  old.replaceWith(old.cloneNode());
                }
                if (mode.startsWith("shift") && source.endsWith("page-3.svg")) {
                  // A previous page leaves the DOM. Same target, key, bytes and dimensions.
                  document.querySelector('.chapter-reader > img[src$="page-1.svg"]').remove();
                  if (mode === "shiftReplaced") {
                    const old = document.querySelector('.chapter-reader > img[src$="page-3.svg"]');
                    old.replaceWith(old.cloneNode());
                  }
                }
              }
              const job = mode === "pipeline" && source.endsWith("page-2.svg")
                ? { inpaintJobId: "test-job", inpaintDataUrl: mask }
                : mode === "guard" && !source.endsWith("page-3.svg")
                  ? { inpaintJobId: source.slice(-5), inpaintDataUrl: mask } : {};
              const deep = payload.liveGoogleResources ? {
                liveGoogle: true, ocrPages: 1, ocrWork: 220, google: {},
                liveRec: { primary: 1, english: 3, small: 3 }, recRuns: 3, recognition: 125,
              } : { ocrPages: 1, ocrWork: 220, liveLlmRecognition: true, recognition: 125, recRuns: 3,
                liveLlmBatch: { fixed: 3, exact3: 1, exactEn: 3, exactFixedSaved: 2, exactMs: 100 },
                recRun: 100, liveRec: { startTime: performance.timeOrigin + performance.now() + 50,
                  primary: 1, english: 3, englishMs: 100, small: 3, smallMs: 100 } };
              return setTimeout(() => cb({ ok: true, result: { bubbles: [bubble], deep, ...job },
                ...(byok && { liveTiming: { background: 232, rpc: 230 } }) }),
                mode === "shiftPending" && source.endsWith("page-3.svg") ? 1100 : 235);
            }
            if (type === "offscreen_inpaint_refine") {
              events.push(["refine", payload.inpaintJobId]);
              if (mode === "guard") {
                refining++;
                return setTimeout(() => {
                  refining--;
                  cb({ ok: true, inpaintDataUrl: mask });
                }, payload.inpaintJobId === "1.svg" ? 600 : 90);
              }
              return cb({ ok: true, inpaintDataUrl: mask, lamaDeep: {
                liveGoogle: { depth: 1, taskWait: 40, behindTask: 30, idleGate: 10 }, lamaTime: 80, lamaRun: 40,
              } });
            }
            if (type === "byok_translate" || (delayed && type === "translate_fetch")) {
              events.push([type]);
              const startedAt = performance.timeOrigin + performance.now();
              if (byok) starts.push(performance.now());
              const call = events.filter(e => e[0] === type).length;
              const firstContext = call === 1 || (mode === "limitPacing" && call === 2);
              if (byok && (!payload.liveReader || !payload.liveDiagnostics || payload.previousContext.length !== (firstContext ? 0 : 1) ||
                  (!firstContext && payload.previousContext[0].t !== "Selamat siang " + (call - 1)))) {
                throw Error("unexpected live LLM context or diagnostics");
              }
              maxTranslations = Math.max(maxTranslations, ++translating);
              if (mode === "manual" && call === 1) {
                const el = document.querySelector('.chapter-reader > img[src$="page-5.svg"]');
                manual = retranslateTarget({ kind: "img", el, url: el.currentSrc });
              }
              if (mode === "moving" && call === 3) {
                setTimeout(() => {
                  events.push(["scroll"]);
                  document.querySelector('.chapter-reader > img[src$="page-2.svg"]').scrollIntoView();
                  pumpWindow();
                }, 180);
              }
              return setTimeout(() => {
                translating--;
                if (mode === "limitPacing" && call === 1) {
                  return cb({ ok: false, error: "HTTP 429", liveRequests: [{ status: 429 }] });
                }
                if (byok) return cb({ ok: true, result: { translations: ["Selamat siang " + call] },
                  liveRequests: [...(mode === "retryPacing" && call === 1 ? [{ status: 503, backoff: 1500 }] : []),
                    { status: 200, headers: mode === "foreground" && call === 2 ? 3100 : 20, body: 1,
                      startedAt, bodyAt: startedAt + 20, input: 301, output: 12 }],
                  liveMetrics: { background: 23, texts: 1, chars: 8, promptChars: 70, context: payload.previousContext.length,
                    prompts: [{ first: 0, length: 70, dialogue: 8, instructions: 40, texts: 1 }] },
                });
                cb({ ok: true, status: 200, json: ["Selamat siang"] });
              // Allow the 120 ms image prefetch and 235 ms OCR to finish
              // during this request for the ready-rebind fixtures.
              }, mode === "manual" && call === 1 ? 650 :
                ["shiftDuring", "shiftReplaced"].includes(mode) && call === 2 ? 550 : delayed ? 350 : 25);
            }
            if (mode === "google429" && type === "translate_fetch") {
              const host = new URL(payload.url).hostname;
              events.push([type, host]);
              if (host === "translate.googleapis.com") return cb({ ok: false, status: 429 });
              return cb({ ok: true, status: 200, json: [[["Selamat siang"]]] });
            }
            events.push([type]);
            if (mode === "recovery" && !restored && type === "translate_fetch") {
              const memory = new URL(payload.url).hostname === "api.mymemory.translated.net";
              return cb({ ok: false, status: 429, retryAfterMs: memory && payload.liveRecovery ? 86400000 : 0 });
            }
            if (type === "translate_fetch") return cb({ ok: true, status: 200, json: ["Selamat siang"] });
            throw Error(type);
          },
        },
        storage: {
          onChanged: { addListener() {} },
          local: {
            async getKeys() {
              return mode === "earlyCached" ? ["mt-cache-v40:local:lama|en-v6-tiny|id|800x1200|https://cdn.test/page-1.svg"] : [];
            },
            async get(k) {
              const expected = mode === "naver" ? "ko-v6-tiny" : mode === "kuaikan" ? "zh-CN-rec-v6-small" : null;
              if (expected && k.includes("page-") && !k.includes("|" + expected + "|id|")) {
                return { [k]: { entries: [{ ...bubble, translated: "Stale" }] } };
              }
              if (mode === "earlyCached" && k.includes("page-1.svg")) return { [k]: { entries: [{ ...bubble, translated: "Hai" }] } };
              if (["cached", "recovery"].includes(mode) && k.includes("page-2.svg")) return { [k]: { entries: [{ ...bubble, translated: "Hai" }] } };
              if (mode === "lateCache" && afterIdle && k.includes("page-4.svg")) return { [k]: { entries: [{ ...bubble, translated: "Hai" }] } };
              return cache;
            },
            async set(values) { Object.assign(cache, values); },
          },
        },
      };
      const { pumpWindow, state, liveProfile, retranslateTarget } = await import("/src/content/main.js");
      const { injectStyles, ensureRoot } = await import("/src/content/overlay.js");
      injectStyles();
      Object.assign(state, {
        settings: { engineMode: byok ? "byok" : "local", fromLang: ["naver", "kuaikan"].includes(mode) ? "auto" : "en", toLang: "id", aiInpainting: true },
        active: true, root: ensureRoot(), badge: { show() {} }, drawer: { show() {}, sync() {} },
      });
      if (mode === "recovery") {
        const clock = Date.now;
        let offset = 0;
        Date.now = () => clock() + offset;
        let countdown;
        state.badge.show = ({ text }) => { if (/\d+:\d+/.test(text)) countdown = text; };
        await pumpWindow();
        await pumpWindow();
        const initial = events.slice(), cached = state.overlays.size;
        const until = async pattern => {
          for (let i = 0; i < 100; i++) {
            if (pattern.test(liveProfile.report()) && !state.pumping) return;
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          throw Error(liveProfile.report().slice(0, 500));
        };
        offset += 181000;
        await until(/Automatic pauses .*  2 \/ 0/);
        restored = true;
        offset += 361000;
        await until(/Automatic pauses .*  2 \/ 1/);
        return { initial, cached, events, countdown, report: liveProfile.report(), count: state.overlays.size };
      }
      const second = document.querySelectorAll(".chapter-reader img")[1];
      if (mode.startsWith("early") && second) await second.decode();
      await pumpWindow();
      if (manual) await manual;
      if (mode.startsWith("early")) await new Promise(resolve => setTimeout(resolve, 0));
      const initial = events.slice();
      if (mode.startsWith("early") && second) {
        await pumpWindow();
        if (mode === "earlyScroll") {
          second.scrollIntoView();
          await pumpWindow();
        }
        if (mode === "earlyTimeout") {
          await new Promise(resolve => setTimeout(resolve, 800));
          await pumpWindow();
          await new Promise(resolve => setTimeout(resolve, 900));
        }
        await window.releaseImage();
        await document.querySelector(".chapter-reader img").decode();
        if (mode !== "earlyPriority") await pumpWindow();
        for (let i = 0; i < 100 && (state.pumping || state.overlays.size < 2); i++)
          await new Promise(resolve => setTimeout(resolve, 40));
      } else if (mode.startsWith("early")) {
        await window.releaseImage();
        await document.querySelector(".chapter-reader img").decode();
        if (byok) {
          // No viewport notification or competing neighbour to wake the picker.
          for (let i = 0; i < 80 && (state.pumping || !state.overlays.size); i++)
            await new Promise(resolve => setTimeout(resolve, 40));
        } else await pumpWindow();
      }
      if (["extended", "lateCache", "rebind", "google429"].includes(mode)) {
        await pumpWindow(); // another viewport notification with the same anchor
        afterIdle = true;
        if (mode === "rebind") {
          // Virtualized scroll: page 1 disappears, pages 2 and 4 get new
          // elements. Cached page 2 is selected before prefetched page 4.
          const nodes = document.querySelectorAll(".chapter-reader > img");
          nodes[0].remove();
          for (const i of [1, 3]) {
            const replacement = nodes[i].cloneNode();
            nodes[i].replaceWith(replacement);
            await replacement.decode();
          }
        }
        document.querySelector('.chapter-reader > img[src$="page-2.svg"]').scrollIntoView();
        await pumpWindow();
        document.querySelector('.chapter-reader > img[src$="page-3.svg"]').scrollIntoView();
        await pumpWindow();
      }
      await Promise.all(Array.from(state.overlays.values(), entry => entry.refinePromise));
      return { initial, events, starts, report: liveProfile.report(), count: state.overlays.size, maxTranslations, overlaps, guardViolations };
    }, { mode, byok });
    if (byok) {
      assert.doesNotMatch(result.report, /Google|Adaptive fallback shadow/);
      assert.match(result.report, /LLM live image prefetch/);
      assert.match(result.report, /LLM live OCR pipeline · LaMa guard/);
      assert.match(result.report, /LLM fresh automatic latency/);
      assert.match(result.report, /LLM reading pace & headroom/);
      assert.match(result.report, /LLM request preparation/);
      assert.match(result.report, /LLM provider tokens/);
      assert.match(result.report, /LLM HTTP by workload/);
      assert.match(result.report, /LLM spike & retry diagnostics/);
      assert.match(result.report, /LLM deep text recognition/);
      assert.match(result.report, /LLM Paddle batching shadow/);
      assert.match(result.report, /unaligned passes  0/);
      assert.match(result.report, /Steady state \(later entries\)/);
      assert.doesNotMatch(result.report, /cdn\.test|Selamat siang|Good day|PRIVATE|NaN|undefined/);
      assert.equal(result.maxTranslations, 1);
      for (let i = 1; i < result.starts.length; i++) {
        assert.ok(result.starts[i] - result.starts[i - 1] >= 345, JSON.stringify(result.starts));
      }
      assert.equal(result.guardViolations, 0);
      const sequence = result.events.map(e => e[0]).filter(e => ["ocr", "byok_translate"].includes(e));
      if (!["failure", "replaceDuring", "shiftReplaced", "limitPacing", "lateFailure", "manual"].includes(mode)) {
        assert.deepEqual(sequence, Array(sequence.length / 2).fill(["ocr", "byok_translate"]).flat());
      }
      if (competing) assert.match(result.report, /LLM startup anchor priority/);
    }
    if (mode === "manual") {
      assert.equal(result.count, 4);
      assert.equal(result.starts.length, 4);
      assert.match(result.report, /manual \(1\)/);
      assert.match(result.report, /Translation opportunities .*  3 \//);
      assert.equal(result.events.filter(e => e[0] === "ocr").length, 4);
      assert.match(result.report, /Input texts .*  4 \/ 32 \/ 3/);
      await page.close();
      console.log("PASS live LLM manual serialization and context");
      continue;
    }
    if (mode === "recovery") {
      assert.equal(result.cached, 1);
      assert.equal(result.initial.filter(e => e[0] === "ocr").length, 1);
      assert.equal(result.initial.filter(e => e[0] === "translate_fetch").length, 3);
      assert.match(result.countdown, /\d+:\d+/);
      assert.match(result.report, /Recovery attempts .*  2 \/ 1/);
      assert.match(result.report, /MyMemory  1 \/ 86400\.00 s/);
      assert.match(result.report, /OCR reused .*  2 \/ 0/);
      assert.equal(result.events.filter(e => e[0] === "ocr").length, 2);
      assert.match(result.report, /OCR starts prevented  2/);
      assert.equal(result.count, 3);
      await page.close();
      console.log("PASS live reader recovery");
      continue;
    }
    if (competing) {
      assert.deepEqual(result.initial, [["prefetch", "https://cdn.test/page-1.svg"]]);
      const order = mode === "earlyPriority" ? [1, 2] : [2, 1];
      assert.deepEqual(result.events.filter(e => e[0] === "ocr").map(e => e[1]),
        order.map(i => "https://cdn.test/page-" + i + ".svg"), result.report.slice(-1400));
      assert.equal(result.count, 2);
      const outcome = mode === "earlyPriority" ? "1 / 1 / 0 / 0" : mode === "earlyTimeout" ? "1 / 0 / 1 / 0" : "1 / 0 / 0 / 1";
      assert.ok(result.report.includes("timed out / released  " + outcome), result.report.slice(-1800));
      await page.close();
      console.log("PASS live reader", scenario);
      continue;
    }
    if (startup) {
      const url = "https://cdn.test/page-1.svg";
      assert.deepEqual(result.initial, mode === "early" ? [["prefetch", url]] : [], result.report);
      assert.equal(result.count, 1, result.report);
      assert.match(result.report, byok ? /LLM early anchor image prefetch/ : /Google early anchor image prefetch/);
      if (byok) assert.match(result.report, /Early anchor load wakeups  1/);
      if (mode === "early") {
        assert.deepEqual(result.events, [["prefetch", url], ["ocr", url, 800, 1200, true, true],
          [byok ? "byok_translate" : "translate_fetch"]]);
        assert.match(result.report, /Started .*still loading at use  1 \/ 1 \/ 1 \/ 0/);
        assert.match(result.report, /Fetch ready before native image load  1/);
        assert.match(result.report, /Background image fetches inside OCR  0/);
      } else {
        assert.deepEqual(result.events, []);
        assert.match(result.report, /Translation cached  1/);
        assert.match(result.report, /Cache hits \(1\)/);
      }
      await page.close();
      console.log("PASS", mode);
      continue;
    }
    const scrolling = ["extended", "lateCache", "rebind", "google429"].includes(mode);
    assert.equal(result.count, ["moving", "rebind"].includes(mode) ? 4 : scrolling ? 5 : 3, JSON.stringify(result.events));
    const prefetch = result.events.filter(([kind]) => kind === "prefetch");
    const ocr = result.events.filter(([kind]) => kind === "ocr");
    const pages = mode === "lateCache" ? [1, 2, 3, 5] : scrolling ? images :
      ["cached", "image429"].includes(mode) ? [1, 3] : [1, 2, 3];
    const expected = ["failure", "replaceDuring", "limitPacing", "lateFailure"].includes(mode) ? [1, 2, 2, 3] :
      mode === "shiftReplaced" ? [1, 2, 3, 3, 4] : mode.startsWith("shift") || mode === "moving" ? [1, 2, 3, 4] : pages;
    assert.deepEqual(ocr, expected.map(i => ["ocr", mode === "direct" ? "data:image/webp;base64" : "https://cdn.test/page-" + i + ".svg", 800, 1200, true, true]));
    if (mode === "moving") {
      assert.equal(result.maxTranslations, 1);
      assert.equal(result.overlaps, 3, result.report);
      const scroll = result.events.findIndex(e => e[0] === "scroll");
      assert.ok(scroll > 0 && result.events.indexOf(ocr[3]) > scroll);
      assert.match(result.report, /Translation opportunities .*  4 \/ 3 \/ 3/);
    }
    if (mode === "replaceDuring" || mode === "shiftReplaced") {
      assert.match(result.report, /Same input, index or element only .*  1 \/ /);
      assert.match(result.report, /Lookahead discarded  1 \/ [\d.]+ s \/ 0\.01 s \/ 0\.01 s/);
      assert.match(result.report, /After discard \(subset\) \(1\)/);
      assert.match(result.report, /Ready .* still running at discard .*  1 \/ 0 \/ 0/);
    }
    if (mode === "shiftReplaced") {
      assert.match(result.report, /#2 · Index and element changed · /);
      assert.match(result.report, /Index changes .* rejected  1 \/ 0 \/ 1/);
      assert.match(result.report, /Recovered overlap with LLM  0\.00 s/);
      assert.match(result.report, /flags can overlap  1 \/ 1 \/ 0 \/ 0 \/ 0 \/ 0/);
      assert.match(result.report, /Translation opportunities .*  4 \/ 3 \/ 2/);
      assert.equal(result.events.filter(e => e[0] === "byok_translate").length, 4);
    }
    if (mode === "shiftDuring" || mode === "shiftPending") {
      assert.match(result.report, /Translation opportunities .*  4 \/ 3 \/ 3/);
      assert.match(result.report, /Discarded .* disabled  0 \/ 0 \/ 0 \/ 0/);
      assert.match(result.report, /Index changes .* rejected  1 \/ 1 \/ 0/);
      assert.match(result.report, mode === "shiftDuring" ?
        /Rebound OCR used .*  1 \/ 1 \/ 0/ : /Rebound OCR used .*  1 \/ 0 \/ 1/);
      assert.ok(Number(result.report.match(/Recovered overlap with LLM  ([\d.]+)/)[1]) > 0);
      assert.match(result.report, /Rebound OCR \(subset\) \(1\)/);
      assert.equal(result.events.filter(e => e[0] === "byok_translate").length, 4);
      assert.match(result.report, /Full delay .*  0 \/ 0 \/ 0/);
      assert.match(result.report, /Early selection · OCR used .*  3 \/ 0/);
      assert.ok(Number(result.report.match(/Background pacing  ([\d.]+)/)[1]) < .10);
    }
    if (mode === "replaceDuring") {
      assert.match(result.report, /#1 · Element replaced · /);
      assert.match(result.report, /flags can overlap  0 \/ 1 \/ 0 \/ 0 \/ 0 \/ 0/);
      assert.equal(result.overlaps, 2, result.report);
      assert.equal(result.events.filter(e => e[0] === "byok_translate").length, 3);
      assert.match(result.report, /Translation opportunities .*  3 \/ 2 \/ 1/);
      assert.match(result.report, /Discarded .* disabled  1 \/ 0 \/ 0 \/ 0/);
    }
    if (mode === "guard") {
      assert.equal(result.overlaps, 1, result.report);
      assert.match(result.report, /LaMa guard · held .*  2 \/ 1 \/ 1/);
      assert.match(result.report, /Closed calls .*  1 \/ 1 \/ 0 \/ 0 \/ 0/);
      assert.match(result.report, /Released calls .*  1 \/ 1 \/ 1/);
      assert.match(result.report, /Translation opportunities .*  3 \/ 1 \/ 1/);
      assert.match(result.report, /Jobs .* applied  2 \/ 0 \/ 2 \/ 2/);
    }
    if (["pipeline", "failure", "direct"].includes(mode)) {
      assert.equal(result.maxTranslations, 1);
      assert.equal(result.events.filter(e => e[0] === (byok ? "byok_translate" : "translate_fetch")).length, 3);
      assert.equal(result.overlaps, mode === "failure" ? 1 : 2, result.report);
      assert.equal(prefetch.length, mode === "direct" ? 0 : 3);
      if (mode === "failure") {
        assert.match(result.report, /Discarded .* disabled  0 \/ 1 \/ 1 \/ 2/);
      } else {
        assert.match(result.report, /Translation opportunities .*  3 \/ 2 \/ 2/);
        assert.ok(Number(result.report.match(/OCR during (?:translation|LLM)  ([\d.]+)/)[1]) > 0);
      }
      if (mode === "pipeline") {
        assert.deepEqual(result.events.filter(e => e[0] === "refine"), [["refine", "test-job"]]);
        assert.match(result.report, /Jobs .* applied  1 \/ 0 \/ 1 \/ 1/);
      }
      if (mode === "pipeline" && !byok) {
        assert.doesNotMatch(result.report, /LLM visible wait|LLM provider tokens|LLM request preparation|LLM what-if/);
        assert.doesNotMatch(result.report, /LLM deep text recognition|LLM recognition timing|Paddle batching shadow/);
        assert.doesNotMatch(result.report, /LLM OCR discards|LLM fresh automatic latency|LLM OCR bridge estimates|LLM LaMa guard|LLM OCR index rebinding|LLM adaptive pacing|LLM queue|LLM reading pace|Full-window idle/);
        assert.match(result.report, /Google startup selection/);
        assert.match(result.report, /First ready .*via detection/);
        assert.match(result.report, /Adaptive fallback shadow/);
        assert.match(result.report, /#2 · ahead · offset 1/);
        assert.match(result.report, /Google recognition fallback/);
        assert.match(result.report, /Google text recognition · 3 passes/);
        assert.match(result.report, /EN \/ multilingual calls  9 \/ 0/);
        assert.match(result.report, /Task wait split .*  0.03 s \/ 0.01 s \/ 0.00 s/);
        assert.match(result.report, /Slowest refinements .*\n#2  0.04 s \/ 0.04 s \/ 0.08 s/);
        assert.match(result.report, /Window covered .*  1 \/ 0 \/ 0/);
        assert.match(result.report, /Foreground  1 \/ 0.22 s/);
        assert.match(result.report, /Lookahead  2 \/ 0.22 s/);
      }
    }
    if (scrolling) {
      assert.deepEqual(result.initial.filter(e => e[0] === "prefetch").map(e => e[1]),
        [2, 3, 4].map(i => "https://cdn.test/page-" + i + ".svg"));
      assert.equal(result.initial.filter(e => e[0] === "ocr").length, 3);
      assert.equal(result.initial.filter(e => e[0] === (byok ? "byok_translate" : "translate_fetch")).length, mode === "google429" ? 4 : 3);
      assert.equal(prefetch.filter(e => e[1].endsWith("page-4.svg")).length, 1);
      if (mode !== "lateCache") {
        assert.match(result.report, /Used \/ started  4 \/ 4/);
        assert.match(result.report, /Beyond translation window · used \/ started  2 \/ 2/);
        assert.match(result.report, /Used after idle \/ expired  2 \/ 0/);
        assert.match(result.report, /Background image fetches inside OCR  1/);
        if (mode === "rebind") {
          assert.match(result.report, /Index changed \/ element replaced  1 \/ 1/);
          assert.match(result.report, /Successful rebinds \/ rebound images used  1 \/ 1/);
          assert.match(result.report, /Different target selected · slot kept  1/);
        }
        if (mode === "google429") {
          const hosts = result.events.filter(e => e[0] === "translate_fetch").map(e => e[1]);
          assert.deepEqual(hosts, ["translate.googleapis.com", ...Array(5).fill("translate.google.com")]);
          assert.match(result.report, /Translation \/ image cooldown active at check  4 \/ 0/);
          assert.match(result.report, /Prefetch started during translation cooldown  3/);
        }
      } else {
        assert.match(result.report, /Foreground cache hit  1/);
        assert.match(result.report, /Cache hits \(1\)/);
      }
    } else if (mode === "local") {
      assert.equal(prefetch.length, 2);
      assert.match(result.report, /Used \/ started  2 \/ 2/);
      assert.match(result.report, /Checked \/ started \/ pending  3 \/ 2 \/ 0/);
      assert.match(result.report, /No next detected target .*  1/);
      assert.match(result.report, /Background image fetches inside OCR  1/);
      assert.ok(result.events.findIndex(e => e[0] === "prefetch") < result.events.findIndex(e => e[0] === "translate_fetch"));
    } else if (mode === "cached") {
      assert.equal(prefetch.length, 0);
      assert.match(result.report, /Cache hits \(1\)/);
      assert.match(result.report, /Cache skips .*  1 \/ 0 \/ 0/);
      assert.match(result.report, /Checked \/ started \/ pending  2 \/ 0 \/ 0/);
      assert.match(result.report, /Next translation cached  1/);
    } else if (mode === "image429") {
      assert.equal(prefetch.length, 1);
      assert.equal(result.events.filter(e => e[0] === (byok ? "byok_translate" : "translate_fetch")).length, 2);
      assert.match(result.report, /Translation \/ image cooldown active at check  0 \/ 1/);
      assert.match(result.report, /Blocked by image cooldown  1/);
      assert.match(result.report, /Failed \/ rate limited  0 \/ 1/);
    } else if (mode === "lateFailure") {
      assert.match(result.report, /Early selection · OCR used .*  0 \/ 1/);
      assert.match(result.report, /Discarded .* disabled  0 \/ 1 \/ 1 \/ 2/);
      assert.ok(Number(result.report.match(/Background pacing  ([\d.]+)/)[1]) > .50);
    } else if (mode === "limitPacing" || mode === "retryPacing") {
      assert.match(result.report, mode === "limitPacing" ?
        /Full delay .*  0 \/ 0 \/ 2/ : /Full delay .*  0 \/ 2 \/ 0/);
      assert.match(result.report, /Early selection · OCR ready .*  0 \/ 0/);
      assert.ok(Number(result.report.match(/Background pacing  ([\d.]+)/)[1]) >= .68);
      if (mode === "limitPacing") assert.match(result.report, /Failed \/ rate limited  0 \/ 1/);
    } else if (mode === "foreground") {
      assert.equal(result.overlaps, 0);
      assert.match(result.report, /Early foreground · startup \/ after spike  1 \/ 1/);
      assert.match(result.report, /Slow \(≥3 s\) .*  1 \/ 3 \/ 1/);
    } else if (mode === "byok") {
      assert.equal(prefetch.length, 3);
      assert.match(result.report, /Full-window idle .*  1 \/ /);
      assert.match(result.report, /Adaptive pacing · used pages .*  2 \/ 0\.70 s \/ /);
      assert.match(result.report, /Used \/ started  2 \/ 3/);
      assert.match(result.report, /Beyond translation window .*  0 \/ 1/);
      assert.match(result.report, /Background image fetches inside OCR  1/);
      assert.match(result.report, /LLM startup selection/);
      assert.match(result.report, /Input texts .*  3 \/ 24 \/ 2/);
      assert.match(result.report, /Next attempt OCR match .*  2 \/ 0 \/ 0 \/ 0/);
      assert.match(result.report, /Window covered .*  1 \/ 0 \/ 0/);
      assert.equal(result.events.filter(e => e[0] === "byok_translate").length, 3);
      assert.match(result.report, /Early selection · OCR ready .*  0 \/ 2/);
      assert.match(result.report, /Early selection · OCR used .*  2 \/ 0/);
      assert.ok(Number(result.report.match(/Background pacing  ([\d.]+)/)[1]) < .10);
      assert.ok(Number(result.report.match(/LLM queue \+ pacing  ([\d.]+)/)[1]) > 0);
      assert.ok(Number(result.report.match(/Minimum live LLM start gap .*  (\d+) ms/)[1]) >= 350);
    }
    await page.close();
    console.log("PASS live reader", scenario);
  }
} finally {
  await browser.close();
}
