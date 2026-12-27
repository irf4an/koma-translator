import assert from "node:assert/strict";
import {
  extractChapterImagesFromDocument,
  extractChapterImagesFromScripts,
  extractMangaDexImageUrls,
  getDirectApiPlan,
  isChallengeHtml,
} from "../src/shared/headless-chapter-parser.js";
import { createHeadlessChapterRunner } from "../src/background/headless-downloader.js";
import { createBatchManager } from "../src/background/batch-downloader.js";
import { MESSAGE } from "../src/shared/consts.js";

// 1. Direct API plans (MangaDex & WeebCentral)
{
  const md = getDirectApiPlan("https://mangadex.org/chapter/11111111-2222-3333-4444-555555555555/1");
  assert.deepEqual(md, {
    kind: "mangadex",
    apiUrl: "https://api.mangadex.org/at-home/server/11111111-2222-3333-4444-555555555555",
    referer: "https://mangadex.org/chapter/11111111-2222-3333-4444-555555555555/1",
  });

  const wc = getDirectApiPlan("https://weebcentral.com/chapters/01J8XYZ123ABC");
  assert.deepEqual(wc, {
    kind: "weebcentral_htmx",
    htmxUrl: "https://weebcentral.com/chapters/01J8XYZ123ABC/images?is_prev=False&current_page=1&reading_style=long_strip",
    referer: "https://weebcentral.com/chapters/01J8XYZ123ABC",
  });

  assert.equal(getDirectApiPlan("https://mangafire.to/read/foo/en/chapter-1"), null);
}

// 2. MangaDex @home JSON parser
{
  const urls = extractMangaDexImageUrls({
    baseUrl: "https://uploads.mangadex.org/",
    chapter: { hash: "abc123", data: ["1.png", "2.png"] },
  });
  assert.deepEqual(urls, [
    "https://uploads.mangadex.org/data/abc123/1.png",
    "https://uploads.mangadex.org/data/abc123/2.png",
  ]);
}

// 3. Challenge / bot-interstitial detection
{
  assert.equal(isChallengeHtml("<html><title>Just a moment...</title><body>cf-browser-verification</body></html>"), true);
  assert.equal(isChallengeHtml(""), true);
  assert.equal(isChallengeHtml("<section><img src='https://cdn.ex/1.jpg'></section>"), false);
}

// 4. Embedded script extraction (MangaStream ts_reader.run & JS arrays)
{
  const tsScript = `ts_reader.run({"sources":[{"source":"Server 1","images":["https:\\/\\/cdn.ex\\/ch1\\/01.webp","https:\\/\\/cdn.ex\\/ch1\\/02.webp","https:\\/\\/cdn.ex\\/ch1\\/03.webp"]}]});`;
  assert.deepEqual(extractChapterImagesFromScripts([tsScript], "https://kiryuu.org/ch-1/"), [
    "https://cdn.ex/ch1/01.webp",
    "https://cdn.ex/ch1/02.webp",
    "https://cdn.ex/ch1/03.webp",
  ]);

  const arrScript = `const chapterImages = ["https://img.ex/p1.jpg", "https://img.ex/p2.jpg"];`;
  assert.deepEqual(extractChapterImagesFromScripts([arrScript], "https://ex.com/ch/1"), [
    "https://img.ex/p1.jpg",
    "https://img.ex/p2.jpg",
  ]);
}

// 5. Document extraction: WeebCentral fragment drops stray ad banner and keeps all comic pages
{
  const makeImg = (src, { cls = "", width = "" } = {}) => ({
    nodeType: 1,
    tagName: "IMG",
    className: cls,
    hidden: false,
    attributes: { src, ...(width ? { width } : {}) },
    parentElement: null,
    getAttribute: (n) => (n === "src" ? src : n === "width" ? width : n === "class" ? cls : ""),
  });

  const imgs = [
    makeImg("https://hot.planeptune.us/manga/Ichi-The-Witch/0001-001.png"),
    makeImg("https://hot.planeptune.us/manga/Ichi-The-Witch/0001-002.png"),
    makeImg("https://hot.planeptune.us/manga/Ichi-The-Witch/0001-003.png"),
    makeImg("https://hot.planeptune.us/manga/Ichi-The-Witch/0001-004.png"),
    makeImg("https://cdn.other.net/promo-card.jpg"),
    makeImg("https://hot.planeptune.us/static/logo.png"),
    makeImg("https://hot.planeptune.us/manga/Ichi-The-Witch/icon.png", { width: "48" }),
  ];
  const mockFragmentDoc = {
    querySelectorAll(sel) {
      if (sel === "img") return imgs;
      return [];
    },
    querySelector() {
      return null;
    },
  };

  const extracted = extractChapterImagesFromDocument(
    mockFragmentDoc,
    "https://weebcentral.com/chapters/01J8XYZ/images?is_prev=False&current_page=1&reading_style=long_strip",
  );
  assert.equal(extracted.pageUrls.length, 4);
  assert.equal(extracted.pageUrls[0], "https://hot.planeptune.us/manga/Ichi-The-Witch/0001-001.png");
  assert.equal(extracted.pageUrls[3], "https://hot.planeptune.us/manga/Ichi-The-Witch/0001-004.png");
}

// 6. Headless runner + createBatchManager: 0 tabs on headless-capable chapter, auto-fallback tab on SPA chapter
{
  const savedPages = new Map();
  const savedChapters = new Map();
  const createdTabs = [];
  const progressEvents = [];
  let manager;

  const runner = createHeadlessChapterRunner({
    fetchHtml: async (url) => {
      if (url.includes("weebcentral.com/chapters/01WC/images")) {
        return `<section><img src="https://cdn.wc/1.png"><img src="https://cdn.wc/2.png"><img src="https://cdn.wc/3.png"></section>`;
      }
      if (url.includes("mangafire.to")) {
        return `<html><body><div id="app"></div></body></html>`;
      }
      return "";
    },
    fetchJson: async () => null,
    fetchImageAsDataUrl: async (url) => `data:image/png;base64,${Buffer.from(url).toString("base64")}`,
    parseChapterHtml: async (html) => {
      const matches = [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
      return { pageUrls: matches, htmxUrls: [], fromReaderContainer: matches.length > 0 };
    },
    processOffscreenPage: async ({ pageIndex }) => ({
      ok: true,
      blobBase64: Buffer.from(`rendered-${pageIndex}`).toString("base64"),
      mimeType: "image/webp",
      width: 800,
      height: 1200,
      coverBase64: pageIndex === 0 ? Buffer.from("cover").toString("base64") : null,
      coverMimeType: "image/webp",
      nextContext: [],
    }),
    getSettings: async () => ({ fromLang: "auto", toLang: "id", engineMode: "local" }),
    getSavedPageIndices: async (id) => (id.includes("01WC") ? [0] : []), // Resume test: page 0 already saved
    saveChapterStart: async (rec) => {
      savedChapters.set(rec.id, { ...rec, completedPages: savedPages.get(rec.id)?.size || 0 });
    },
    saveChapterPage: async ({ chapterId, pageIndex }) => {
      if (!savedPages.has(chapterId)) savedPages.set(chapterId, new Set([0]));
      savedPages.get(chapterId).add(pageIndex);
      const count = savedPages.get(chapterId).size;
      const cur = savedChapters.get(chapterId) || {};
      savedChapters.set(chapterId, { ...cur, completedPages: count });
      return { completedPages: count };
    },
    finalizeChapter: async (chapterId, { status, pageCount }) => {
      const cur = savedChapters.get(chapterId) || {};
      savedChapters.set(chapterId, { ...cur, status, pageCount });
    },
    deleteChapter: async (chapterId) => {
      savedChapters.delete(chapterId);
    },
    saveSeriesMeta: async () => {},
    fetchOfficialMangaCoverBlob: async () => null,
    sleepFn: async () => {},
  });

  const tabsApi = {
    async create({ url, active }) {
      assert.equal(active, false);
      createdTabs.push(url);
      return { id: 500, url, status: "complete" };
    },
    async remove() {},
    async get(id) {
      return { id, status: "complete" };
    },
    async query() {
      return [];
    },
    onUpdated: { addListener() {}, removeListener() {} },
    async sendMessage(tabId, msg) {
      if (msg.type === MESSAGE.BATCH_STATE_UPDATE) {
        progressEvents.push(msg.payload);
        return { ok: true };
      }
      if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
        const { jobId, chapterId } = msg.payload;
        queueMicrotask(() => {
          manager.handleWorkerProgress(tabId, {
            jobId,
            chapterId,
            final: true,
            ok: true,
            status: "complete",
            completedPages: 4,
            pageCount: 4,
          });
        });
        return { ok: true, accepted: true };
      }
      return { ok: true };
    },
  };

  manager = createBatchManager({
    getChapter: async () => null,
    getStorageStats: async () => ({ chapterCount: savedChapters.size, totalBytes: 2048 }),
    runHeadlessChapter: runner.runChapter,
    tabsApi,
    sleepFn: async () => {},
    interChapterDelayMs: 0,
  });

  await manager.startBatch({
    seriesTitle: "Ichi the Witch",
    seriesUrl: "https://weebcentral.com/series/01J8",
    siteHost: "weebcentral.com",
    sourceTabId: 7,
    chapters: [
      { id: "https://weebcentral.com/chapters/01WC", url: "https://weebcentral.com/chapters/01WC", number: 1, label: "Hunt 1" },
      { id: "https://mangafire.to/read/foo/en/chapter-2", url: "https://mangafire.to/read/foo/en/chapter-2", number: 2, label: "Chapter 2" },
    ],
  });
  await manager.waitForIdle();

  const finalState = manager.getState();
  assert.equal(finalState.status, "done");
  assert.equal(finalState.completedCount, 2);
  assert.equal(finalState.failedCount, 0);
  // Headless chapter (WeebCentral) MUST NOT open a tab; only SPA fallback (MangaFire) opens 1 tab.
  assert.deepEqual(createdTabs, ["https://mangafire.to/read/foo/en/chapter-2"]);
  // Verify page-by-page progress updates were broadcast for the headless chapter (2/3, 3/3).
  const wcUpdates = progressEvents
    .map((ev) => ev.items?.[0])
    .filter((it) => it && it.pageCount === 3)
    .map((it) => it.completedPages);
  assert.ok(wcUpdates.includes(2) && wcUpdates.includes(3), `Expected incremental page updates, got ${JSON.stringify(wcUpdates)}`);
}

// Original download resumes at page 36. A persistent block must hand off to the
// worker without racing ahead, and a new run must discover fresh signed URLs.
{
  const saved = new Set(Array.from({ length: 35 }, (_, i) => i));
  const requests = [];
  const waits = [];
  let token = "expired";
  let finalized;
  const runner = createHeadlessChapterRunner({
    fetchHtml: async () => "<section>reader</section>",
    parseChapterHtml: async () => ({
      pageUrls: Array.from({ length: 51 }, (_, i) => `https://cdn.ex/${i + 1}.jpg?${token}`),
      fromReaderContainer: true,
    }),
    fetchImageAsDataUrl: async (url) => {
      requests.push(url);
      if (url.endsWith("?expired")) throw new Error("Image fetch HTTP 403");
      if (requests.length === 4) throw new Error("Image fetch HTTP 429");
      return "data:image/jpeg;base64,YQ==";
    },
    getSavedPageIndices: async () => [...saved],
    saveChapterStart: async () => {},
    saveChapterPage: async ({ pageIndex }) => {
      assert.ok(!saved.has(pageIndex));
      saved.add(pageIndex);
      return { completedPages: saved.size };
    },
    finalizeChapter: async (_, record) => { finalized = record; },
    sleepFn: async (ms) => { waits.push(ms); },
  });
  const profile = {};
  const run = () => runner.runChapter({
    job: { mode: "original", profile },
    item: { url: "https://weebcentral.com/chapters/01TEST" },
    signal: new AbortController().signal,
  });
  const failed = await run();
  assert.equal(failed.fallbackToTab, true);
  assert.match(failed.error, /Page 36\/51: Image fetch HTTP 403/);
  assert.deepEqual(finalized, { status: "partial", pageCount: 51 });
  assert.equal(saved.size, 35);
  assert.equal(profile.headlessPages ?? 0, 0);
  assert.deepEqual(requests, Array(3).fill("https://cdn.ex/36.jpg?expired"));
  assert.deepEqual(waits, [1000, 2000]);
  token = "fresh";
  assert.equal((await run()).ok, true);
  assert.equal(profile.headlessPages, 16);
  assert.equal(requests[3], "https://cdn.ex/36.jpg?fresh");
  assert.equal(waits[2], 3000);
  assert.deepEqual(waits.slice(3), Array(15).fill(120));
  assert.equal(saved.size, 51);
  assert.deepEqual(finalized, { status: "complete", pageCount: 51 });

  // A saved manifest skips discovery, including when a gap precedes saved pages.
  saved.delete(35);
  const pageUrls = Array.from({ length: 51 }, (_, i) => `https://cdn.ex/${i + 1}.jpg?cached`);
  const resume = () => runner.runChapter({
    job: { mode: "original" }, item: { url: "https://weebcentral.com/chapters/01TEST" },
    expectedPageCount: 51, resumeManifest: { pageUrls }, signal: new AbortController().signal,
  });
  assert.equal((await resume()).ok, true);
  assert.equal(requests.at(-1), "https://cdn.ex/36.jpg?cached");
  saved.delete(35);
  pageUrls[35] = "https://cdn.ex/36.jpg?expired";
  assert.equal((await resume()).ok, true);
  assert.deepEqual(requests.slice(-2), [pageUrls[35], "https://cdn.ex/36.jpg?fresh"]);
}

// 7. Pipeline concurrency: Local mode runs 2 pages in flight; BYOK LLM mode stays sequential for context
{
  const runModeTest = async (engineMode) => {
    let inFlight = 0;
    let maxInFlight = 0;
    const seenContexts = [];
    const saved = new Set();

    const runner = createHeadlessChapterRunner({
      fetchHtml: async () =>
        `<section><img src="https://cdn.ex/1.png"><img src="https://cdn.ex/2.png"><img src="https://cdn.ex/3.png"><img src="https://cdn.ex/4.png"></section>`,
      fetchJson: async () => null,
      fetchImageAsDataUrl: async (url) => `data:image/png;base64,${Buffer.from(url).toString("base64")}`,
      parseChapterHtml: async (html) => {
        const matches = [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
        return { pageUrls: matches, htmxUrls: [], fromReaderContainer: true };
      },
      processOffscreenPage: async ({ pageIndex, previousContext, settings, batchTrace }) => {
        assert.equal(settings.toLang, "ms", "Batch language survives a popup change to Indonesian");
        assert.deepEqual(batchTrace, engineMode === "byok" ? { jobId: "fixture", pageIndex } : undefined);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        seenContexts.push({ pageIndex, prevLen: (previousContext || []).length });
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return {
          ok: true,
          blobBase64: Buffer.from(`p-${pageIndex}`).toString("base64"),
          mimeType: "image/webp",
          width: 800,
          height: 1200,
          usedTranslate: true,
          nextContext: [{ s: `src-${pageIndex}`, t: `dst-${pageIndex}` }],
        };
      },
      getSettings: async () => ({ fromLang: "auto", toLang: "id", engineMode }),
      getSavedPageIndices: async () => [],
      saveChapterStart: async () => {},
      saveChapterPage: async ({ pageIndex }) => {
        saved.add(pageIndex);
        return { completedPages: saved.size };
      },
      finalizeChapter: async () => {},
      deleteChapter: async () => {},
      saveSeriesMeta: async () => {},
      fetchOfficialMangaCoverBlob: async () => null,
      sleepFn: async () => {},
    });

    const res = await runner.runChapter({
      job: { jobId: "fixture", toLang: "ms", seriesTitle: "Speed Test", seriesUrl: "https://weebcentral.com/series/s1", siteHost: "weebcentral.com" },
      item: { id: "https://weebcentral.com/chapters/01SPD", url: "https://weebcentral.com/chapters/01SPD", label: "Chapter 1" },
      signal: new AbortController().signal,
    });
    return { res, maxInFlight, seenContexts, savedCount: saved.size };
  };

  const localOut = await runModeTest("local");
  assert.equal(localOut.res.ok, true);
  assert.equal(localOut.savedCount, 4);
  assert.equal(localOut.maxInFlight, 2, "Local mode must pipeline 2 pages concurrently");

  const llmOut = await runModeTest("byok");
  assert.equal(llmOut.res.ok, true);
  assert.equal(llmOut.savedCount, 4);
  assert.equal(llmOut.maxInFlight, 1, "BYOK LLM mode must keep pages sequential for dialogue context");
  assert.deepEqual(
    llmOut.seenContexts.map((c) => c.prevLen),
    [0, 1, 2, 3],
    "BYOK LLM mode must accumulate previousContext in page order",
  );
}

// 8. Original mode in headless runner + batch manager: bypasses processOffscreenPage, preserves raw bytes,
// and does not overwrite or skip based on an existing translated chapter.
{
  const savedChapters = new Map([
    [
      "https://weebcentral.com/chapters/01ORIG",
      { id: "https://weebcentral.com/chapters/01ORIG", mode: "translated", status: "complete", pageCount: 2, completedPages: 2 },
    ],
  ]);
  const savedBlobs = new Map();
  let offscreenCalls = 0;

  const runner = createHeadlessChapterRunner({
    fetchHtml: async () =>
      `<section><img src="https://cdn.ex/o1.jpg"><img src="https://cdn.ex/o2.png"></section>`,
    fetchJson: async () => null,
    fetchImageAsDataUrl: async (url) => {
      const mime = url.endsWith(".png") ? "image/png" : "image/jpeg";
      return `data:${mime};base64,${Buffer.from(`raw:${url}`).toString("base64")}`;
    },
    parseChapterHtml: async (html) => {
      const matches = [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
      return { pageUrls: matches, htmxUrls: [], fromReaderContainer: true };
    },
    processOffscreenPage: async () => {
      offscreenCalls += 1;
      throw new Error("Original mode must never invoke processOffscreenPage");
    },
    getSettings: async () => {
      throw new Error("Original mode must not read translation settings");
    },
    getSavedPageIndices: async () => [],
    saveChapterStart: async (rec) => {
      savedChapters.set(rec.id, { ...rec, completedPages: 0 });
    },
    saveChapterPage: async ({ chapterId, pageIndex, blob }) => {
      savedBlobs.set(`${chapterId}#${pageIndex}`, blob);
      const cur = savedChapters.get(chapterId) || {};
      const nextCount = (cur.completedPages || 0) + 1;
      savedChapters.set(chapterId, { ...cur, completedPages: nextCount });
      return { completedPages: nextCount };
    },
    finalizeChapter: async (chapterId, { status, pageCount }) => {
      const cur = savedChapters.get(chapterId) || {};
      savedChapters.set(chapterId, { ...cur, status, pageCount });
    },
    deleteChapter: async (chapterId) => {
      savedChapters.delete(chapterId);
    },
    saveSeriesMeta: async () => {},
    fetchOfficialMangaCoverBlob: async () => null,
    sleepFn: async () => {},
  });

  const manager = createBatchManager({
    getChapter: async (id) => savedChapters.get(id) || null,
    getStorageStats: async () => ({ chapterCount: savedChapters.size, totalBytes: 100 }),
    runHeadlessChapter: runner.runChapter,
    tabsApi: {
      async create() { throw new Error("Must not open fallback tab"); },
      async sendMessage() { return { ok: true }; },
      async query() { return []; },
    },
    sleepFn: async () => {},
    interChapterDelayMs: 0,
  });

  await manager.startBatch({
    seriesTitle: "Orig Series",
    seriesUrl: "https://weebcentral.com/series/orig",
    siteHost: "weebcentral.com",
    mode: "original",
    chapters: [
      { id: "https://weebcentral.com/chapters/01ORIG", url: "https://weebcentral.com/chapters/01ORIG", number: 1, label: "Chapter 1" },
    ],
  });
  await manager.waitForIdle();

  const st = manager.getState();
  assert.equal(st.mode, "original");
  assert.equal(st.completedCount, 1);
  assert.equal(st.skippedCount, 0, "Existing translated chapter must not skip original download");
  assert.equal(offscreenCalls, 0);
  assert.equal(savedChapters.get("https://weebcentral.com/chapters/01ORIG")?.mode, "translated");
  assert.equal(savedChapters.get("https://weebcentral.com/chapters/01ORIG::original")?.mode, "original");
  const blob0 = savedBlobs.get("https://weebcentral.com/chapters/01ORIG::original#0");
  const blob1 = savedBlobs.get("https://weebcentral.com/chapters/01ORIG::original#1");
  assert.equal(blob0.type, "image/jpeg");
  assert.equal(blob1.type, "image/png");
  assert.equal(Buffer.from(await blob0.arrayBuffer()).toString(), "raw:https://cdn.ex/o1.jpg");
  assert.equal(Buffer.from(await blob1.arrayBuffer()).toString(), "raw:https://cdn.ex/o2.png");
}

// 9. Static/SSR reader containers for Naver Webtoon (.wt_viewer) and Tapas (.viewer__body).
{
  const makeContainerDoc = (selector, urls) => {
    const imgs = urls.map((src) => ({
      nodeType: 1,
      tagName: "IMG",
      className: "",
      hidden: false,
      attributes: { src },
      parentElement: null,
      getAttribute: (n) => (n === "src" ? src : ""),
    }));
    const container = {
      nodeType: 1,
      tagName: "DIV",
      className: selector.slice(1),
      hidden: false,
      attributes: {},
      parentElement: null,
      getAttribute: () => "",
      querySelectorAll: (s) => (s === "img" ? imgs : []),
    };
    return {
      querySelectorAll: (s) => (s === selector ? [container] : []),
      querySelector: () => null,
    };
  };

  const naverDoc = makeContainerDoc(".wt_viewer", [
    "https://image-comic.pstatic.net/webtoon/1/1/001.jpg",
    "https://image-comic.pstatic.net/webtoon/1/1/002.jpg",
  ]);
  const naverRes = extractChapterImagesFromDocument(naverDoc, "https://comic.naver.com/webtoon/detail?titleId=1&no=1");
  assert.equal(naverRes.source, "reader_dom");
  assert.equal(naverRes.fromReaderContainer, true);
  assert.equal(naverRes.pageUrls.length, 2);

  const tapasDoc = makeContainerDoc(".viewer__body", [
    "https://us-a.tapas.io/sa/1/p1.png",
    "https://us-a.tapas.io/sa/1/p2.png",
  ]);
  const tapasRes = extractChapterImagesFromDocument(tapasDoc, "https://tapas.io/episode/123");
  assert.equal(tapasRes.source, "reader_dom");
  assert.equal(tapasRes.fromReaderContainer, true);
  assert.equal(tapasRes.pageUrls.length, 2);
}

console.log("PASS headless-downloader unit tests (API plans, script/DOM parser, zero-tab runner, SPA tab fallback, pipeline)");
