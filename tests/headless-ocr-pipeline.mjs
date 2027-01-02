// Exercise the actual offscreen OCR and renderer with local fixture images.
// The only simulated provider returns deterministic replies without an API key.
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
try {
  const page = await browser.newPage();
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://127.0.0.1:4444") return route.abort();
    if (url.pathname === "/") return route.fulfill({
      contentType: "text/html",
      body: '<script src="/vendor/ort/ort.webgpu.min.js"></script><img src="/tests/fixture/manga.png">',
    });
    if (!/^\/(vendor\/|src\/|tests\/fixture\/manga.png$)/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: path.resolve("." + url.pathname) });
  });
  await page.goto("http://127.0.0.1:4444/");
  const result = await page.evaluate(async () => {
    let receive, requests;
    window.chrome = {
      i18n: { getUILanguage: () => "en" },
      runtime: {
        id: "local",
        getURL: p => location.origin + "/" + p,
        onMessage: { addListener(fn) { receive = fn; } },
        sendMessage({ type, payload }, reply) {
          if (type !== MESSAGE.BYOK_TRANSLATE) throw Error("Unexpected request " + type);
          requests.push([payload.texts, payload.previousContext, payload.batchTrace]);
          const translations = payload.texts.map((_, i) => "Halo " + i);
          setTimeout(() => reply({ ok: true, result: { translations } }), 60);
        },
      },
    };
    const { MESSAGE } = await import("/src/shared/consts.js");
    await import("/src/offscreen/ocr.js");
    const { createHeadlessChapterRunner } = await import("/src/background/headless-downloader.js");
    const send = (type, payload) => new Promise(resolve => {
      receive({ type, target: "offscreen", payload: structuredClone(payload) }, {}, resolve);
    });
    const img = document.querySelector("img");
    const pageUrls = ["/a", "/b"].map(p => location.origin + p);
    const images = pageUrls.map((_, i) => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight + i * 8;
      canvas.getContext("2d").drawImage(img, 0, 0);
      return canvas.toDataURL();
    });
    async function run(lookahead) {
      const profile = {};
      const pages = [];
      requests = [];
      const runner = createHeadlessChapterRunner({
        getSettings: async () => ({ engineMode: "byok", fromLang: "ja", toLang: "id", aiInpainting: false }),
        getSavedPageIndices: async () => [],
        saveChapterStart: async () => {},
        finalizeChapter: async () => {},
        deleteChapter: async () => {},
        sleepFn: async () => {},
        saveChapterPage: async ({ pageIndex, width, height, blob }) => {
          pages.push([pageIndex, width, height, await blob.bytes()]);
        },
        fetchImageAsDataUrl: async url => images[pageUrls.indexOf(url)],
        processOffscreenPage: p => send(MESSAGE.OFFSCREEN_PROCESS_PAGE, p),
        ...(lookahead && {
          prepareOffscreenPage: p => send(MESSAGE.OFFSCREEN_PREPARE_PAGE, p),
          dropOffscreenPage: ticket => send(MESSAGE.OFFSCREEN_DROP_PAGE, { ticket }),
        }),
      });
      const outcome = await runner.runChapter({
        job: { jobId: "local", profile },
        item: { url: location.href },
        expectedPageCount: 2,
        resumeManifest: { pageUrls },
      });
      if (!outcome.ok) throw Error(outcome.error);
      return { profile, pages, requests };
    }
    const serial = await run(false);
    const ahead = await run(true);
    return {
      pages: ahead.pages.length,
      calls: ahead.requests.length,
      context: ahead.requests[1]?.[1]?.length,
      sameCalls: JSON.stringify(ahead.requests) === JSON.stringify(serial.requests),
      sameOutput: JSON.stringify(ahead.pages) === JSON.stringify(serial.pages),
      reused: ahead.profile.headlessOcrUsed,
      deep: ahead.profile.deep,
    };
  });
  assert.equal(result.pages, 2);
  assert.equal(result.calls, 2);
  assert.ok(result.context > 0);
  assert.ok(result.sameCalls, "OCR text, previous context and page identity must match serial processing");
  assert.ok(result.sameOutput, "Page order, dimensions and WebP bytes must match serial processing");
  assert.equal(result.reused, 1);
  assert.equal(result.deep.ocrPages, 2);
  assert.equal(result.deep.aheadPages, 1);
  assert.equal(result.deep.renderPages, 2);
  console.log("PASS headless OCR lookahead matches serial WASM OCR, context and WebP output");
} finally {
  await browser.close();
}
