import { groupGoogleOcr } from "../src/shared/google-resource-profile.js";
import { formatProfile, splitOcr, recordLookahead, mergeProfile } from "../src/shared/batch-profile.js";
import { recordOcrWork, mergeDeep } from "../src/shared/deep-profile.js";
import { startLlmPage } from "../src/shared/llm-page-profile.js";
import assert from "node:assert/strict";
import { isLikelySeriesPageUrl } from "../src/content/chapter-gate.js";
import {
  extractChapterNumber,
  formatScannedChapterLabel,
  parseChapterRangeSelection,
  scanAllSeriesChapters,
  scanSeriesChaptersFromDocument,
  mergeScannedChapterLists,
} from "../src/content/series-scanner.js";
import {
  TAB_CLOSED_ERROR_CODE,
  TAB_CLOSED_ERROR_MESSAGE,
  WORKER_TAB_GROUP_TITLE,
  createBatchManager,
} from "../src/background/batch-downloader.js";
import {
  formatBatchErrorText,
  formatBatchPhase,
  formatDownloadCta,
  formatRetryFailedCta,
} from "../src/content/batch-drawer.js";
import { BATCH_ERROR_CODE, MESSAGE } from "../src/shared/consts.js";
import { setUiLang, t } from "../src/shared/i18n.js";

// 1. isLikelySeriesPageUrl classification
{
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/title/pmk8q-kaze-machi-no-futari"), true);
  assert.equal(isLikelySeriesPageUrl("https://example.com/manga/hirayasumi/"), true);
  assert.equal(isLikelySeriesPageUrl("https://mangadex.org/title/cbbc6d71-592d-46f3-9fb7-8775f6fc2c3a/before-you-go-extinct"), true);
  assert.equal(isLikelySeriesPageUrl("https://www.webtoons.com/en/action/some-title/list?title_no=123"), true);

  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/"), false);
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/en/"), false);
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/browse"), false);
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/search?q=utopia"), false);
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/read/pmk8q-kaze-machi-no-futari/en/chapter-1"), false);
  assert.equal(isLikelySeriesPageUrl("https://mangafire.to/title/pmk8q-kaze-machi-no-futari/chapter/abc123"), false);
  assert.equal(isLikelySeriesPageUrl("chrome://extensions/"), false);
}

// 2. extractChapterNumber & formatScannedChapterLabel
{
  assert.equal(extractChapterNumber("Chapter 12.5: The Storm"), 12.5);
  assert.equal(extractChapterNumber("Ch. 0", "https://ex.com/manga/foo/ch-0"), 0);
  assert.equal(extractChapterNumber("Read", "https://ex.com/manga/foo/chapter-42"), 42);
  assert.equal(extractChapterNumber("Bab 7"), 7);
  assert.equal(extractChapterNumber("Hunt 106 Last Read", "https://weebcentral.com/chapters/01J8XYZ"), 106);
  assert.equal(extractChapterNumber("Hunt 111 Last Read 16h", "https://weebcentral.com/chapters/01J8ABC"), 111);
  assert.equal(extractChapterNumber("Extra Story", "https://ex.com/manga/foo/chapter/xyz"), null);

  assert.equal(formatScannedChapterLabel("Chapter 3 — 2 days ago", 3, 0), "Chapter 3");
  assert.equal(formatScannedChapterLabel("Hunt 1 Last Read", 1, 0), "Hunt 1");
  assert.equal(formatScannedChapterLabel("Hunt 111 Last Read 16h", 111, 0), "Hunt 111");
  assert.equal(
    formatScannedChapterLabel("Ch. 12.5 - The Wind Returns Dec 21, 2026", 12.5, 0),
    "Chapter 12.5 — The Wind Returns",
  );
  assert.equal(
    formatScannedChapterLabel("Ch. 9 - Vol 2 - New Jersey 3 years ago", 9, 0),
    "Chapter 9 — New Jersey",
  );
  assert.equal(
    formatScannedChapterLabel("Ch. 8 - Vol 2-Coney Island", 8, 0),
    "Chapter 8 — Coney Island",
  );
  assert.equal(formatScannedChapterLabel("Special", null, 4), "Special");
}

// 3. parseChapterRangeSelection
{
  const chapters = [
    { id: "c1", number: 1 },
    { id: "c2", number: 2 },
    { id: "c3", number: 3 },
    { id: "c3_5", number: 3.5 },
    { id: "c4", number: 4 },
    { id: "c10", number: 10 },
    { id: "c12", number: 12 },
  ];
  const sel = parseChapterRangeSelection("1-3, 3.5, 12", chapters);
  assert.deepEqual([...sel].sort(), ["c1", "c12", "c2", "c3", "c3_5"]);
  assert.equal(parseChapterRangeSelection("", chapters).size, 0);
  assert.equal(parseChapterRangeSelection("invalid", chapters).size, 0);
  assert.deepEqual([...parseChapterRangeSelection("99-100", chapters)], []);
}

// 4. scanSeriesChaptersFromDocument (mock MangaFire-like DOM)
{
  const makeAnchor = (href, text, { hidden = false, parent = null, title = "", dataNumber = "" } = {}) => {
    const attrs = { href, ...(title ? { title } : {}), ...(dataNumber ? { "data-number": dataNumber } : {}) };
    if (hidden) attrs.style = "display: none";
    return {
      nodeType: 1,
      tagName: "A",
      textContent: text,
      title,
      hidden,
      className: "",
      id: "",
      attributes: attrs,
      parentElement: parent,
      getAttribute: (n) => attrs[n] ?? "",
      hasAttribute: (n) => n in attrs,
    };
  };

  const makeContainer = (tagName, className = "", { hidden = false, parent = null } = {}) => {
    const attrs = hidden ? { style: "display: none" } : {};
    return {
      nodeType: 1,
      tagName,
      className,
      id: "",
      hidden,
      attributes: attrs,
      parentElement: parent,
      getAttribute: (n) => attrs[n] ?? "",
      hasAttribute: (n) => n in attrs,
    };
  };

  const enList = makeContainer("DIV", "chapter-list");
  const jpHiddenTab = makeContainer("DIV", "chapter-list", { hidden: true });
  const sidebar = makeContainer("ASIDE", "related-sidebar");

  const anchors = [
    // Descending order in visible list + duplicate URL for ch 2
    makeAnchor("/read/pmk8q-kaze-machi-no-futari/en/chapter-3", "Chapter 3  2 days ago", { parent: enList }),
    makeAnchor("/read/pmk8q-kaze-machi-no-futari/en/chapter-2", "2", { parent: enList }),
    makeAnchor("/read/pmk8q-kaze-machi-no-futari/en/chapter-2/", "Chapter 2 — Breeze", { parent: enList }),
    makeAnchor("/read/pmk8q-kaze-machi-no-futari/en/chapter-1", "Chapter 1  Dec 1, 2026", { parent: enList }),
    // Hidden language tab must be ignored
    makeAnchor("/read/pmk8q-kaze-machi-no-futari/ja/chapter-99", "Chapter 99", { parent: jpHiddenTab }),
    // Related sidebar must be ignored
    makeAnchor("/read/other-manga/en/chapter-50", "Chapter 50", { parent: sidebar }),
    // External origin must be ignored
    makeAnchor("https://other.example/read/foo/chapter-1", "Chapter 1", { parent: enList }),
  ];

  const h1 = {
    nodeType: 1,
    tagName: "H1",
    textContent: "In a Windy Town",
    hidden: false,
    className: "series-title",
    id: "",
    attributes: {},
    parentElement: null,
    getAttribute: () => "",
    hasAttribute: () => false,
  };

  const mockDoc = {
    title: "In a Windy Town - MangaFire",
    querySelectorAll(sel) {
      if (sel === "a[href]") return anchors;
      if (sel === "h1") return [h1];
      return [];
    },
    querySelector(sel) {
      if (sel === 'meta[property="og:image"]') {
        return { getAttribute: () => "https://mangafire.to/assets/cover.jpg" };
      }
      return null;
    },
  };

  const res = scanSeriesChaptersFromDocument(
    mockDoc,
    "https://mangafire.to/title/pmk8q-kaze-machi-no-futari",
  );
  assert.equal(res.seriesTitle, "In a Windy Town");
  assert.equal(res.siteHost, "mangafire.to");
  assert.equal(res.pageCoverUrl, "https://mangafire.to/assets/cover.jpg");
  assert.equal(res.chapters.length, 3);
  assert.deepEqual(
    res.chapters.map((c) => c.number),
    [1, 2, 3],
  );
  assert.equal(res.chapters[1].label, "Chapter 2 — Breeze");
  anchors.push(
    makeAnchor("/read/test/en/chapter-64-a", "Ch. 64Official-Vol 8", { parent: enList }),
    makeAnchor("/read/test/en/chapter-64-b", "Ch. 64", { parent: enList }),
  );
  const mixed = scanSeriesChaptersFromDocument(mockDoc, "https://mangafire.to/title/test");
  const copies = mergeScannedChapterLists([mixed.chapters]).filter(ch => ch.number === 64);
  assert.deepEqual(copies.map(ch => ch.version).sort(), ["Official", "Unofficial"]);
  assert.match(copies.find(ch => ch.version === "Official").label, /Chapter 64 — Official — Vol 8/);
}

// 5. createBatchManager: sequential execution, auto-skip saved, auto-continue on fail, cancel
{
  const createdTabs = [];
  const removedTabs = [];
  const broadcasts = [];
  let nextTabId = 100;
  const savedRecords = new Map([
    ["https://ex.com/ch/2", { id: "https://ex.com/ch/2", status: "complete", pageCount: 10, completedPages: 10 }],
  ]);

  let manager;
  const tabsApi = {
    async create({ url, active }) {
      assert.equal(active, false, "Batch worker tab must open in background");
      const id = nextTabId++;
      createdTabs.push({ id, url });
      return { id, url, status: "complete" };
    },
    async remove(id) {
      removedTabs.push(id);
    },
    async get(id) {
      return { id, status: "complete" };
    },
    async query() {
      return [];
    },
    onUpdated: {
      addListener() {},
      removeListener() {},
    },
    async sendMessage(tabId, msg) {
      if (msg.type === MESSAGE.BATCH_STATE_UPDATE) {
        broadcasts.push(msg.payload);
        return { ok: true };
      }
      if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
        const { jobId, chapterId } = msg.payload;
        queueMicrotask(() => {
          if (chapterId.endsWith("/3")) {
            manager.handleWorkerProgress(tabId, {
              jobId,
              chapterId,
              final: true,
              ok: false,
              status: "failed",
              error: "Rate limit",
            });
          } else {
            manager.handleWorkerProgress(tabId, {
              jobId,
              chapterId,
              phase: "downloading",
              profile: { tabPages: 5, image: 200, prefetchRequests: 4, prefetchHits: 3 },
              completedPages: 5,
              pageCount: 5,
            });
            manager.handleWorkerProgress(tabId, {
              jobId,
              chapterId,
              final: true,
              ok: true,
              status: "complete",
              profile: { tabPages: 5, image: 200, save: 15, prefetchRequests: 4, prefetchHits: 3 },
              completedPages: 5,
              pageCount: 5,
            });
          }
        });
        return { ok: true, accepted: true };
      }
      return { ok: true };
    },
  };

  manager = createBatchManager({
    getChapter: async (id) => savedRecords.get(id) || null,
    getStorageStats: async () => ({ chapterCount: 2, totalBytes: 1024 }),
    tabsApi,
    sleepFn: async () => {},
    interChapterDelayMs: 10,
  });

  await manager.startBatch({
    seriesTitle: "Test Series",
    seriesUrl: "https://ex.com/title/test",
    siteHost: "ex.com",
    sourceTabId: 1,
    chapters: [
      { id: "https://ex.com/ch/1", url: "https://ex.com/ch/1", number: 1, label: "Chapter 1" },
      { id: "https://ex.com/ch/2", url: "https://ex.com/ch/2", number: 2, label: "Chapter 2" },
      { id: "https://ex.com/ch/3", url: "https://ex.com/ch/3", number: 3, label: "Chapter 3" },
      { id: "https://ex.com/ch/4", url: "https://ex.com/ch/4", number: 4, label: "Chapter 4" },
    ],
  });
  await manager.waitForIdle();

  const finalState = manager.getState();
  assert.equal(finalState.status, "done");
  assert.equal(finalState.completedCount, 2);
  assert.equal(finalState.profile.tabPages, 10);
  assert.equal(finalState.profile.image, 400);
  assert.equal(finalState.profile.save, 30);
  assert.match(formatProfile(finalState.profile, 2000), /Prefetch used  6\/8/);
  assert.match(formatProfile(finalState.profile, 2000), /Page pacing\s+0\.00 s/);
  assert.equal(finalState.skippedCount, 1);
  assert.equal(finalState.failedCount, 1);
  assert.deepEqual(
    finalState.items.map((it) => it.status),
    ["done", "skipped", "failed", "done"],
  );
  // Ch 2 was skipped, so only 3 tabs should be opened & closed sequentially.
  assert.equal(createdTabs.length, 3);
  assert.equal(removedTabs.length, 3);
  assert.ok(broadcasts.length >= 4);

  // Cancel test: stop mid-queue and close active tab.
  let cancelTabId = null;
  let workerReady;
  const workerAccepted = new Promise((resolve) => { workerReady = resolve; });
  const cancelledIds = [];
  const cancelTabs = {
    async create({ url }) {
      cancelTabId = 200;
      return { id: cancelTabId, url, status: "complete" };
    },
    async remove(id) {
      assert.equal(id, 200);
    },
    async get(id) {
      return { id, status: "complete" };
    },
    async query() {
      return [];
    },
    onUpdated: { addListener() {}, removeListener() {} },
    async sendMessage(_tabId, msg) {
      if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
        workerReady();
        return { ok: true, accepted: true };
      }
      return { ok: true };
    },
  };
  const cancelManager = createBatchManager({
    deleteChapter: async (id) => { cancelledIds.push(id); return true; },
    getChapter: async () => null,
    getStorageStats: async () => ({ chapterCount: 0, totalBytes: 0 }),
    tabsApi: cancelTabs,
    sleepFn: async () => {},
  });
  await cancelManager.startBatch({
    seriesTitle: "Cancel Series",
    seriesUrl: "https://ex.com/title/cancel",
    siteHost: "ex.com",
    sourceTabId: 2,
    chapters: [
      { id: "https://ex.com/c/1", url: "https://ex.com/c/1", number: 1, label: "Chapter 1" },
      { id: "https://ex.com/c/2", url: "https://ex.com/c/2", number: 2, label: "Chapter 2" },
    ],
  });
  await workerAccepted;
  const llmCall = cancelManager.beginLlmCall(cancelTabId, { jobId: cancelManager.getState().jobId, pageIndex: 0 });
  assert.equal(llmCall.signal.aborted, false);
  const cancelledState = await cancelManager.cancelBatch();
  assert.equal(llmCall.signal.aborted, true);
  await cancelManager.waitForIdle();
  assert.deepEqual(cancelledIds, ["https://ex.com/c/1"]);
  assert.equal(cancelledState.status, "cancelled");
  assert.ok(cancelledState.finishedAt >= cancelledState.startedAt);
  assert.ok(cancelledState.items.every((it) => it.status === "cancelled"));
}

// Provider totals belong to a job, not to individual progress events. A
// retried page contributes all usage but counts once, even across recovery.
{
  const model = "gemini-3.5-flash-lite";
  const metrics = { provider: "gemini", batchModel: model, prompts: [{ compact: 1 }] };
  let late;
  const manager = createBatchManager({
    getChapter: async () => null,
    interChapterDelayMs: 0,
    runHeadlessChapter: async ({ job, onProgress }) => {
      await Promise.resolve();
      const trace = { jobId: job.jobId, pageIndex: 0 };
      const start = () => manager.beginLlmCall(undefined, trace).record;
      if (job.currentIndex === 0) {
        start()([{ startedAt: 0, status: 200, input: 11, output: 9, total: 20, cached: 0, reportedModel: model },
          { startedAt: 1000, status: 200, input: 7, output: 3, total: 10, cached: 0, reportedModel: model }],
          { ...metrics, prompts: [{ compact: 1 }, { compact: 0 }], missing: 1 }, true);
        start()([{ startedAt: 59999, status: 200, input: 2, output: 0, cached: 0 }],
          { ...metrics, prompts: [{ compact: 0 }], invalid: 1 }, false);
      } else {
        // The request at time zero is outside this rolling minute.
        start()([{ startedAt: 60000, status: 200, input: 10, output: 2, total: 12, cached: 0 }], metrics, true);
        start()([{ startedAt: 70000, status: 200, reportedModel: "https://PRIVATE", input: -1, output: null }],
          { ...metrics, provider: "custom", batchModel: "PRIVATE", error: "PRIVATE" }, true);
        late = start();
      }
      onProgress({ completedPages: 1 });
      onProgress({ completedPages: 1 });
      return { ok: true, status: "complete", completedPages: 1, headless: true };
    },
  });
  await manager.startBatch({ mode: "translated", chapters: ["https://ex.com/c/1", "https://ex.com/c/2"].map(url => ({ id: url, url })) });
  await manager.waitForIdle();
  const { profile } = manager.getState();
  const [gemini, custom] = profile.llmProviders;
  assert.deepEqual([gemini.peakRpm, gemini.requests, gemini.calls, gemini.pages], [3, 4, 3, 2]);
  assert.deepEqual([gemini.compact, gemini.full, gemini.repairs, gemini.missing, gemini.invalid], [2, 1, 1, 1, 1]);
  assert.deepEqual([custom.model, custom.reportedModel, custom.inputCount, custom.outputCount], ["other", "other", 0, 0]);
  assert.doesNotMatch(JSON.stringify(profile), /PRIVATE|https:|startedAt/);
  const report = formatProfile(profile, 72000);
  assert.match(report, /Reported model  gemini-3\.5-flash-lite \(2\/4\)/);
  assert.ok(report.includes("Tokens · input / output / total  30 / 14 / 42 (3/4)"));
  assert.ok(report.includes("Cached input / reasoning  0 / —"));
  assert.ok(report.includes("Avg input / output / total per page (2)  15.0 / 7.0 / —"));
  assert.match(formatProfile(profile, 72000, true), /Penyedia  Gemini/);
  assert.doesNotMatch(formatProfile({ tabPages: 2 }, 500), /Batch LLM provider/);
  late([{ startedAt: 80000, status: 429 }], metrics, false);
  assert.deepEqual(manager.getState().profile, profile);
  gemini.calls = 0;
  assert.equal(manager.getState().profile.llmProviders[0].calls, 3);
}

// Cancel waits for in-flight writes and discards only the active chapter and mode.
for (const mode of ["translated", "original"]) {
  const events = [];
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const manager = createBatchManager({
    getChapter: async () => null,
    runHeadlessChapter: async ({ signal }) => {
      started();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      await Promise.resolve();
      events.push("last write");
      return { aborted: true };
    },
    deleteChapter: async (id, options) => {
      events.push([id, options]);
      return true;
    },
  });
  await manager.startBatch({
    mode,
    chapters: ["https://ex.com/c/1", "https://ex.com/c/2"].map((url) => ({ id: url, url })),
  });
  await ready;
  const trace = { jobId: manager.getState().jobId, pageIndex: 0 };
  assert.equal(manager.beginLlmCall(88, trace), undefined);
  assert.equal(manager.beginLlmCall(undefined, { ...trace, jobId: "stale" }), undefined);
  assert.equal(manager.beginLlmCall(undefined, { ...trace, pageIndex: -1 }), undefined);
  const complete = manager.beginLlmCall(undefined, trace);
  assert.equal(typeof complete?.record, mode === "original" ? "undefined" : "function");
  await manager.cancelBatch();
  await manager.waitForIdle();
  if (complete) assert.equal(complete.signal.aborted, true);
  complete?.record([{ startedAt: 0, status: 200 }], { provider: "groq" }, true);
  assert.equal(manager.getState().profile.llmProviders, undefined);
  const id = mode === "original" ? "https://ex.com/c/1::original" : "https://ex.com/c/1";
  assert.deepEqual(events, ["last write", [id, { incompleteOnly: true }]]);
}

// 6. scanAllSeriesChapters: MangaFire-style SPA pagination collects all pages & restores page 1
{
  let activePage = 1;
  const pageData = {
    1: [
      { href: "/read/qky25-katabami-to-ougon/en/chapter-10", text: "Ch. 10 - Vol 3 - Baltimore 1" },
      { href: "/read/qky25-katabami-to-ougon/en/chapter-9", text: "Ch. 9 - Vol 2 - New Jersey" },
      { href: "/read/qky25-katabami-to-ougon/en/chapter-8.5", text: "Ch. 8.5 - Vol 2 - Extras" },
      { href: "/read/qky25-katabami-to-ougon/en/chapter-8", text: "Ch. 8 - Vol 2 - Coney Island" },
    ],
    2: [
      { href: "/read/qky25-katabami-to-ougon/en/chapter-3", text: "Ch. 3 - Vol 1 - New York, Part 1" },
      { href: "/read/qky25-katabami-to-ougon/en/chapter-2", text: "Ch. 2 - Vol 1 - The Atlantic Ocean" },
      { href: "/read/qky25-katabami-to-ougon/en/chapter-1", text: "Ch. 1 - Vol 1 - Ireland" },
    ],
  };

  const makeBtn = (num) => {
    const attrs = activePage === num ? { "aria-current": "page" } : {};
    return {
      nodeType: 1,
      tagName: "BUTTON",
      textContent: String(num),
      disabled: false,
      className: activePage === num ? "pagination__page control--primary" : "pagination__page control--surface",
      attributes: attrs,
      getAttribute: (n) => attrs[n] ?? "",
      hasAttribute: (n) => n in attrs,
      click() {
        activePage = num;
      },
    };
  };

  const makePagNav = () => ({
    nodeType: 1,
    tagName: "NAV",
    className: "pagination",
    hidden: false,
    attributes: { "aria-label": "Pagination" },
    parentElement: null,
    getAttribute: (n) => (n === "aria-label" ? "Pagination" : ""),
    hasAttribute: (n) => n === "aria-label",
    querySelectorAll(sel) {
      if (sel.includes("button")) return [makeBtn(1), makeBtn(2)];
      return [];
    },
  });

  const makeAnchorsForPage = () =>
    pageData[activePage].map((it) => ({
      nodeType: 1,
      tagName: "A",
      textContent: it.text,
      title: "",
      hidden: false,
      className: "",
      id: "",
      attributes: { href: it.href },
      parentElement: null,
      getAttribute: (n) => (n === "href" ? it.href : ""),
      hasAttribute: (n) => n === "href",
    }));

  const mockSpaDoc = {
    title: "Katabami to Ougon - MangaFire",
    querySelectorAll(sel) {
      if (sel === "a[href]") return makeAnchorsForPage();
      if (sel === "h1") {
        return [{
          nodeType: 1,
          tagName: "H1",
          textContent: "Katabami to Ougon",
          hidden: false,
          className: "",
          id: "",
          attributes: {},
          parentElement: null,
          getAttribute: () => "",
          hasAttribute: () => false,
        }];
      }
      if (sel.includes("pagination") || sel.includes("pagin")) return [makePagNav()];
      return [];
    },
    querySelector() {
      return null;
    },
  };

  const progressTicks = [];
  const full = await scanAllSeriesChapters(
    mockSpaDoc,
    "https://mangafire.to/title/qky25-katabami-to-ougon",
    {
      onProgress: (p) => progressTicks.push(p),
      waitForDomChange: async () => true,
    },
  );

  assert.equal(full.chapters.length, 7, "Must merge chapters across page 1 and page 2");
  assert.deepEqual(
    full.chapters.map((c) => c.number),
    [1, 2, 3, 8, 8.5, 9, 10],
  );
  assert.equal(full.chapters[0].label, "Chapter 1 — Ireland");
  assert.equal(full.chapters[5].label, "Chapter 9 — New Jersey");
  assert.equal(activePage, 1, "Must restore user back to page 1 after scanning");
  assert.ok(progressTicks.length >= 2);
}

// 7. MANGA Plus SPA DOM scanner: extracts free web chapters & skips app-locked separator rows
{
  const makeMpRow = ({
    name,
    title,
    commentHref = "",
    thumbDataSrc = "",
    parent = null,
  }) => {
    const nameEl = { textContent: name };
    const titleEl = { textContent: title };
    const commentEl = commentHref
      ? {
          nodeType: 1,
          tagName: "A",
          attributes: { href: commentHref },
          getAttribute: (n) => (n === "href" ? commentHref : ""),
          hasAttribute: (n) => n === "href",
        }
      : null;
    const thumbEl = thumbDataSrc
      ? {
          nodeType: 1,
          tagName: "IMG",
          attributes: { "data-src": thumbDataSrc, src: "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" },
          getAttribute: (n) => (n === "data-src" ? thumbDataSrc : n === "src" ? "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" : ""),
          hasAttribute: (n) => n === "data-src" || n === "src",
        }
      : null;

    return {
      nodeType: 1,
      tagName: "DIV",
      className: "ChapterListItem-module_chapterListItem_ykICp",
      hidden: false,
      attributes: {},
      parentElement: parent,
      getAttribute: () => "",
      hasAttribute: () => false,
      querySelector(sel) {
        if (sel.includes("/comments/")) return commentEl;
        if (sel.includes("ChapterListItem-module_name")) return nameEl;
        if (sel.includes("ChapterListItem-module_title")) return titleEl;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "img") return thumbEl ? [thumbEl] : [];
        return [];
      },
    };
  };

  const appLockedAnchor = {
    nodeType: 1,
    tagName: "A",
    className: "ChapterList-module_separator_1Oam1",
    hidden: false,
    attributes: { href: "https://app.adjust.com/aln3b5x" },
    parentElement: null,
    getAttribute: (n) => (n === "href" ? "https://app.adjust.com/aln3b5x" : ""),
    hasAttribute: (n) => n === "href",
  };

  const mpRows = [
    // Descending/mixed order + thumbnail fallback on #016 without comment link
    makeMpRow({
      name: "#016",
      title: "Report 16: Ura's Friend's Dream",
      thumbDataSrc: "https://jumpg-assets.tokyo-cdn.com/secure/title/100816/chapter/1031484/chapter_thumbnail/634857.avif",
    }),
    makeMpRow({
      name: "#015",
      title: "Report 15: Ura's Horns",
      commentHref: "/comments/1031483",
    }),
    makeMpRow({
      name: "#014",
      title: "Report 14: Dealing with Ura Is a Breeze",
      commentHref: "/comments/1031482",
    }),
    makeMpRow({
      name: "#013",
      title: "Report 13: Ura's Notebook",
      commentHref: "/comments/1030855",
      parent: appLockedAnchor,
    }),
    makeMpRow({
      name: "#004",
      title: "Report 4: Ura's Groupies",
      commentHref: "/comments/1030347",
      parent: appLockedAnchor,
    }),
    makeMpRow({
      name: "#003",
      title: "Report 3: Ura at Karaoke",
      commentHref: "/comments/1030346",
    }),
    makeMpRow({
      name: "#002",
      title: "Report 2: Ura's Lunchtime",
      commentHref: "/comments/1030345",
    }),
    makeMpRow({
      name: "#001",
      title: "Report 1: Ura's School Commute",
      commentHref: "/comments/1030344",
    }),
  ];

  const mpCoverImg = {
    nodeType: 1,
    tagName: "IMG",
    className: "TitleDetailHeader-module_coverImage_abc",
    attributes: { src: "https://jumpg-assets.tokyo-cdn.com/secure/title/100816/title_thumbnail_portrait_list/448123.jpg" },
    getAttribute: (n) =>
      n === "src"
        ? "https://jumpg-assets.tokyo-cdn.com/secure/title/100816/title_thumbnail_portrait_list/448123.jpg"
        : "",
    hasAttribute: (n) => n === "src",
  };

  const mockMpDoc = {
    title: "The Ura Files | MANGA Plus by SHUEISHA",
    querySelectorAll(sel) {
      if (sel.includes("ChapterListItem-module_chapterListItem")) return mpRows;
      if (sel === "h1") {
        return [{
          nodeType: 1,
          tagName: "H1",
          textContent: "The Ura Files",
          hidden: false,
          className: "TitleDetailHeader-module_title_123",
          id: "",
          attributes: {},
          parentElement: null,
          getAttribute: () => "",
          hasAttribute: () => false,
        }];
      }
      return [];
    },
    querySelector(sel) {
      if (sel.includes("TitleDetailHeader-module_coverImage")) return mpCoverImg;
      return null;
    },
  };

  const mpScan = await scanAllSeriesChapters(
    mockMpDoc,
    "https://mangaplus.shueisha.co.jp/titles/100816",
  );
  assert.equal(mpScan.seriesTitle, "The Ura Files");
  assert.equal(mpScan.siteHost, "mangaplus.shueisha.co.jp");
  assert.equal(mpScan.lockedCount, 2, "Must count app-locked separator rows");
  assert.equal(mpScan.chapters.length, 6, "Must return all 6 free web-readable chapters");
  assert.deepEqual(
    mpScan.chapters.map((c) => c.number),
    [1, 2, 3, 14, 15, 16],
  );
  assert.equal(mpScan.chapters[0].url, "https://mangaplus.shueisha.co.jp/viewer/1030344");
  assert.equal(mpScan.chapters[0].label, "Chapter 1 — Report 1: Ura's School Commute");
  assert.equal(mpScan.chapters[5].url, "https://mangaplus.shueisha.co.jp/viewer/1031484");
  assert.equal(mpScan.chapters[5].label, "Chapter 16 — Report 16: Ura's Friend's Dream");
  assert.equal(
    mpScan.pageCoverUrl,
    "https://jumpg-assets.tokyo-cdn.com/secure/title/100816/title_thumbnail_portrait_list/448123.jpg",
  );
}

// 8. batch-downloader mode parameter passthrough (default "translated", explicit "original").
{
  const checkedIds = [];
  const runPayloads = [];
  let origManager;
  origManager = createBatchManager({
    getChapter: async (id) => {
      checkedIds.push(id);
      return null;
    },
    getStorageStats: async () => ({ chapterCount: 0, totalBytes: 0 }),
    tabsApi: {
      async create({ url }) { return { id: 300, url, status: "complete" }; },
      async remove() {},
      async get(id) { return { id, status: "complete" }; },
      async query() { return []; },
      onUpdated: { addListener() {}, removeListener() {} },
      async sendMessage(tabId, msg) {
        if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
          runPayloads.push(msg.payload);
          queueMicrotask(() => {
            origManager.handleWorkerProgress(tabId, {
              jobId: msg.payload.jobId,
              chapterId: msg.payload.chapterId,
              final: true,
              ok: true,
              status: "complete",
              completedPages: 2,
              pageCount: 2,
            });
          });
          return { ok: true, accepted: true };
        }
        return { ok: true };
      },
    },
    sleepFn: async () => {},
    interChapterDelayMs: 0,
  });

  await origManager.startBatch({
    startedAt: 123456,
    seriesTitle: "Mode Test",
    seriesUrl: "https://ex.com/title/mode",
    siteHost: "ex.com",
    mode: "original",
    chapters: [{ id: "https://ex.com/ch/9", url: "https://ex.com/ch/9", number: 9, label: "Chapter 9" }],
  });
  await origManager.waitForIdle();
  assert.equal(origManager.getState().startedAt, 123456);
  assert.ok(origManager.getState().finishedAt >= 123456);
  assert.equal(origManager.getState().mode, "original");
  assert.deepEqual(checkedIds, ["https://ex.com/ch/9::original", "https://ex.com/ch/9::original"]);
  assert.equal(origManager.getState().failedCount, 1);
  assert.match(origManager.getState().items[0].error, /Original download could not be verified/);
  assert.equal(runPayloads[0].chapterId, "https://ex.com/ch/9");
  assert.equal(runPayloads[0].mode, "original");

  const defaultManager = createBatchManager({ getChapter: async () => null });
  assert.equal(defaultManager.getState().mode, "translated");
}

// 9. formatDownloadCta localization for translated vs original batch modes.
{
  try {
    setUiLang("en");
    assert.equal(formatDownloadCta(0, "translated"), "Select chapters");
    assert.equal(formatDownloadCta(0, "original"), "Select chapters");
    assert.equal(formatDownloadCta(1, "translated"), "Download 1 chapter");
    assert.equal(formatDownloadCta(5, "translated"), "Download 5 chapters");
    assert.equal(formatDownloadCta(1, "original"), "Download 1 original");
    assert.equal(formatDownloadCta(5, "original"), "Download 5 originals");
    assert.equal(formatDownloadCta(1, "translated", 1), "Resume 1 chapter");
    assert.equal(formatDownloadCta(2, "original", 2), "Resume 2 originals");
    assert.equal(formatDownloadCta(3, "translated", 1), "Resume 1 + Download 2");

    setUiLang("id");
    assert.equal(formatDownloadCta(0, "translated"), "Unduh (0)");
    assert.equal(formatDownloadCta(1, "translated"), "Unduh 1 chapter");
    assert.equal(formatDownloadCta(5, "translated"), "Unduh 5 chapter");
    assert.equal(formatDownloadCta(1, "original"), "Unduh 1 asli");
    assert.equal(formatDownloadCta(5, "original"), "Unduh 5 asli");
    assert.equal(formatDownloadCta(1, "translated", 1), "Lanjutkan 1 chapter");
    assert.equal(formatDownloadCta(1, "original", 1), "Lanjutkan 1 asli");
  } finally {
    setUiLang("auto");
  }
}

// Recover two abandoned workers without removing a normal tab in the same group.
{
  const removed = [];
  let busy = true;
  const manager = createBatchManager({
    tabGroupsApi: { query: async () => [1, 2].map((id) => ({ id, title: "Koma Downloads" })) },
    tabsApi: {
      query: async ({ groupId }) => [
        { id: groupId * 10, groupId, title: "[Koma Downloading · Chapter 3] Test" },
        { id: 99, groupId, title: "My reader" },
      ],
      remove: async (id) => {
        if (busy) { busy = false; throw new Error("Tabs cannot be edited right now"); }
        removed.push(id);
      },
    },
    sleepFn: async () => {},
  });
  await manager.cleanupOrphanWorkers();
  assert.deepEqual(removed, [10, 20]);
}

// A new MV3 worker must honor a late completion only for its registered tab.
{
  const removed = [];
  const records = {};
  const session = {
    async set(values) { Object.assign(records, values); },
    async get(key) { return { [key]: records[key] }; },
    async remove(key) { delete records[key]; },
  };
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const tabsApi = {
    async create() { return { id: 765 }; },
    async remove(id) { removed.push(id); },
    async sendMessage(id, msg) {
      if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) ready(msg.payload);
      return { ok: true, accepted: true };
    },
  };
  const options = { tabsApi, session, getChapter: async () => null };
  const original = createBatchManager(options);
  const url = "https://mangafire.to/read/test/en/ch-3";
  await original.startBatch({ sourceTabId: 12, chapters: [{ id: url, url }] });
  const final = { ...await started, final: true, ok: true, status: "complete" };
  const restarted = createBatchManager(options);
  assert.equal(await restarted.isWorkerTab(765), true);
  assert.equal(await restarted.isWorkerTab(12), false);
  await restarted.finishWorker(12, final);
  await restarted.finishWorker(765, { ...final, jobId: "different" });
  assert.deepEqual(removed, []);
  await restarted.finishWorker(765, final);
  await restarted.finishWorker(765, final);
  assert.deepEqual(removed, [765]);
  assert.equal(await restarted.isWorkerTab(765), false);
  assert.deepEqual(records, {});
  original.handleTabRemoved(765);
  await original.waitForIdle();
}

// A stalled virtual reader restarts from saved pages, never with two workers.
for (const results of [[55, 66], [55, 55, 55, 55, 55, 55], [55, 60, 61, 66], [65, 66]]) {
  const url = "https://mangafire.to/title/fixture/chapter/ireland";
  const events = [];
  const waits = [];
  let saved = 0;
  let runs = 0;
  const manager = createBatchManager({
    getChapter: async () => saved ? { completedPages: saved, pageCount: 66, status: "partial" } : null,
    sleepFn: async ms => {
      const item = manager.getState().items[0];
      assert.equal(item.phase, "recovering");
      assert.equal(item.recovery.attempt, waits.length + 1);
      assert.equal(item.recovery.timedOut, results[0] === 65);
      if (!item.recovery.timedOut) assert.equal(item.recovery.page, 8);
      waits.push(ms);
    },
    inactivityTimeoutMs: 20,
    tabsApi: {
      async create({active}) {
        assert.equal(active, false);
        events.push("open");
        return {id: ++runs, status: "complete"};
      },
      async get(id) { return {id, status: "complete"}; },
      async remove() { events.push("close"); },
      async query() { return []; },
      async sendMessage(id, msg) {
        if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
          events.push(manager.getState().items[0].completedPages);
          saved = results[id - 1] || 66;
          if (results[0] === 65 && id === 1) return {ok:true, accepted:true};
          manager.handleWorkerProgress(id, {
            ...msg.payload, final: true, ok: saved === 66, completedPages: saved, pageCount: 66,
            status: saved === 66 ? "complete" : "partial",
            errorCode: saved === 66 ? "" : "READER_STALLED",
            recoveryPage: 8,
          });
        }
        return {ok: true, accepted: true};
      },
    },
  });
  await manager.startBatch({seriesUrl: url, sourceTabId: 100, chapters: [{id:url, url, label:"Ireland"}]});
  await manager.waitForIdle();
  assert.deepEqual(events, results.flatMap((_,i)=>["open", results[i-1] || 0, "close"]));
  assert.deepEqual(waits, [1000,2000,4000,8000,16000].slice(0,results.length-1));
  assert.equal(manager.getState().failedCount, saved === 66 ? 0 : 1);
  assert.equal(manager.getState().completedCount, saved === 66 ? 1 : 0);
}

// A repeated image denial fails just that chapter. The next chapter gets its
// own fresh tab retry, even if an unrelated stall occurred in the first one.
for (const interveningStall of [false, true]) {
  const urls = [1, 2].map(n => `https://mangafire.to/read/fixture/en/ch-${n}`);
  const forbidden = BATCH_ERROR_CODE.IMAGE_FORBIDDEN;
  const outcomes = [[forbidden, ...(interveningStall ? ["READER_STALLED"] : []), forbidden], [forbidden, ""]];
  const opened = [];
  const closed = [];
  const waits = [];
  const runs = [];
  const manager = createBatchManager({
    getChapter: async () => null,
    interChapterDelayMs: 0,
    sleepFn: async ms => { waits.push(ms); },
    tabsApi: {
      async create({ url }) {
        opened.push(url);
        return { id: opened.length, status: "complete" };
      },
      async get(id) { return { id, status: "complete" }; },
      async remove(id) { closed.push(id); },
      async query() { return []; },
      async sendMessage(id, msg) {
        if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) {
          const { chapterId, overrideMeta } = msg.payload;
          const errorCode = outcomes[urls.indexOf(chapterId)].shift();
          runs.push([chapterId, overrideMeta.expectedPageCount, overrideMeta.deferredPages]);
          manager.handleWorkerProgress(id, {
            ...msg.payload, final: true, ok: !errorCode, status: errorCode ? "idle" : "complete",
            pageCount: 45, completedPages: errorCode ? 0 : 45, errorCode,
            recoveryPage: 1, deferredPages: [1, 2, 3], error: errorCode ? "HTTP 403" : "",
          });
        }
        return { ok: true, accepted: true };
      },
    },
  });
  await manager.startBatch({
    seriesUrl: urls[0], sourceTabId: 100, chapters: urls.map(url => ({ id: url, url, label: url })),
  });
  await manager.waitForIdle();
  const state = manager.getState();
  assert.equal(state.failedCount, 1);
  assert.equal(state.items[0].errorCode, forbidden);
  assert.equal(state.completedCount, 1);
  assert.equal(state.items[1].status, "done");
  assert.deepEqual(waits, interveningStall ? [1000, 2000, 1000] : [1000, 1000]);
  assert.deepEqual(opened, [urls[0], urls[0], ...(interveningStall ? [urls[0]] : []), urls[1], urls[1]]);
  assert.deepEqual(closed, opened.map((_, i) => i + 1));
  assert.deepEqual(runs, opened.map((url, i) =>
    opened[i - 1] === url ? [url, 45, [1, 2, 3]] : [url, 0, undefined]));
}

// 10. Single-tab reuse, expanded "Koma Downloads" tab group, and clean close at batch end.
{
  const createdTabs = [];
  const navigatedUrls = [];
  const removedTabs = [];
  const groupCalls = [];
  const groupUpdates = [];
  const broadcasts = [];
  let nextTabId = 700;
  let nextGroupId = 40;
  const savedRecords = new Map([
    ["https://mangafire.to/read/s/en/ch-2", { id: "https://mangafire.to/read/s/en/ch-2", status: "complete", pageCount: 3, completedPages: 3 }],
  ]);

  let manager;
  const tabsApi = {
    async create({ url, active, windowId }) {
      assert.equal(active, false, "Worker tab must open in background");
      assert.equal(windowId, 9, "Worker tab should match source tab window");
      const id = nextTabId++;
      createdTabs.push({ id, url, windowId });
      return { id, url, status: "complete" };
    },
    async update(id, props = {}) {
      if (props.url) navigatedUrls.push({ id, url: props.url });
      return { id, url: props.url || "", status: "complete" };
    },
    async group(opts) {
      groupCalls.push(opts);
      if (typeof opts.groupId === "number") return opts.groupId;
      return nextGroupId++;
    },
    async remove(id) {
      removedTabs.push(id);
    },
    async get(id) {
      if (id === 12) return { id: 12, windowId: 9, status: "complete" };
      return { id, status: "complete" };
    },
    async query() {
      return [];
    },
    onUpdated: { addListener() {}, removeListener() {} },
    async sendMessage(tabId, msg) {
      if (msg.type === MESSAGE.BATCH_STATE_UPDATE) {
        broadcasts.push(msg.payload);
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
  const tabGroupsApi = {
    async update(groupId, props) {
      groupUpdates.push({ groupId, ...props });
    },
  };

  manager = createBatchManager({
    getChapter: async (id) => savedRecords.get(id) || null,
    getStorageStats: async () => ({ chapterCount: 1, totalBytes: 512 }),
    tabsApi,
    tabGroupsApi,
    sleepFn: async () => {},
    interChapterDelayMs: 0,
  });

  await manager.startBatch({
    seriesTitle: "Reuse Test",
    seriesUrl: "https://mangafire.to/title/reuse",
    siteHost: "mangafire.to",
    sourceTabId: 12,
    chapters: [
      { id: "https://mangafire.to/read/s/en/ch-1", url: "https://mangafire.to/read/s/en/ch-1", number: 1, label: "Chapter 1" },
      { id: "https://mangafire.to/read/s/en/ch-2", url: "https://mangafire.to/read/s/en/ch-2", number: 2, label: "Chapter 2" },
      { id: "https://mangafire.to/read/s/en/ch-3", url: "https://mangafire.to/read/s/en/ch-3", number: 3, label: "Chapter 3" },
    ],
  });
  await manager.waitForIdle();

  const st = manager.getState();
  assert.equal(st.status, "done");
  assert.equal(st.completedCount, 2);
  assert.equal(st.skippedCount, 1);
  assert.equal(st.usingBackgroundTab, false);
  assert.equal(createdTabs.length, 1, "Batch must reuse a single dedicated background tab");
  assert.deepEqual(navigatedUrls, [{ id: 700, url: "https://mangafire.to/read/s/en/ch-3" }]);
  assert.deepEqual(groupCalls[0], { tabIds: [700] });
  assert.deepEqual(groupCalls[1], { tabIds: [700], groupId: 40 });
  assert.deepEqual(groupUpdates[0], {
    groupId: 40,
    title: WORKER_TAB_GROUP_TITLE,
    color: "grey",
    collapsed: false,
  });
  assert.deepEqual(removedTabs, [700], "Single worker tab must be closed once at batch end");
  assert.ok(
    broadcasts.some((b) => b.usingBackgroundTab === true),
    "Must broadcast usingBackgroundTab: true while running on a tab",
  );
  assert.equal(broadcasts[broadcasts.length - 1].usingBackgroundTab, false);

  const events = [];
  const create = tabsApi.create;
  tabsApi.create = async (opts) => {
    const tab = await create(opts);
    events.push("open " + tab.id);
    return tab;
  };
  tabsApi.update = async (id, opts) => {
    if (opts.url) throw new Error("Navigation interrupted");
    return { id };
  };
  tabsApi.remove = async (id) => events.push("close " + id);
  await manager.startBatch({
    sourceTabId: 12, seriesUrl: "https://mangafire.to/title/reuse",
    chapters: st.items.filter((item) => item.status === "done"),
  });
  await manager.waitForIdle();
  assert.deepEqual(events, ["open 701", "close 701", "open 702", "close 702"]);
}

// 11. Orphan-tab guard: cancelling while tabsApi.create is in-flight immediately closes the late tab.
{
  const removedTabs = [];
  let resolveCreate;
  let markCreateStarted;
  const createStarted = new Promise((resolve) => {
    markCreateStarted = resolve;
  });
  const createPromise = new Promise((resolve) => {
    resolveCreate = resolve;
  });

  const manager = createBatchManager({
    getChapter: async () => null,
    getStorageStats: async () => ({ chapterCount: 0, totalBytes: 0 }),
    tabsApi: {
      async create() {
        markCreateStarted();
        return createPromise;
      },
      async remove(id) {
        removedTabs.push(id);
      },
      async get(id) {
        return { id, status: "complete" };
      },
      async query() {
        return [];
      },
      onUpdated: { addListener() {}, removeListener() {} },
      async sendMessage() {
        return { ok: true };
      },
    },
    sleepFn: async () => {},
  });

  await manager.startBatch({
    seriesTitle: "Cancel Race",
    seriesUrl: "https://mangafire.to/title/race",
    siteHost: "mangafire.to",
    sourceTabId: 5,
    chapters: [
      { id: "https://mangafire.to/read/r/en/ch-1", url: "https://mangafire.to/read/r/en/ch-1", number: 1, label: "Chapter 1" },
    ],
  });
  await createStarted;
  await manager.cancelBatch();
  resolveCreate({ id: 888, url: "https://mangafire.to/read/r/en/ch-1", status: "loading" });
  await manager.waitForIdle();

  assert.deepEqual(removedTabs, [888], "Late-created tab after cancel must be auto-closed");
  assert.equal(manager.getState().usingBackgroundTab, false);
}

// 12. Closing the background tab mid-download fails immediately with actionable error code & message.
{
  let manager;
  let workerTabId = null;
  const updatedListeners = new Set();
  let workerDuringLoad;
  const startedAt = Date.now();

  const tabsApi = {
    async create({ url }) {
      workerTabId = 901;
      // Trigger tab removal right after tab enters loading state.
      setTimeout(async () => {
        workerDuringLoad = await manager.isWorkerTab(workerTabId);
        manager.handleTabRemoved(workerTabId);
      }, 15);
      return { id: workerTabId, url, status: "loading" };
    },
    async update(id) {
      return { id, status: "loading" };
    },
    async remove() {},
    async get(id) {
      return { id, status: "loading" };
    },
    async query() {
      return [];
    },
    onUpdated: {
      addListener(fn) { updatedListeners.add(fn); },
      removeListener(fn) { updatedListeners.delete(fn); },
    },
    async sendMessage() {
      return { ok: true, accepted: true };
    },
  };

  manager = createBatchManager({
    getChapter: async () => null,
    getStorageStats: async () => ({ chapterCount: 0, totalBytes: 0 }),
    tabsApi,
    sleepFn: async () => {},
    tabLoadTimeoutMs: 5000,
    interChapterDelayMs: 0,
  });

  await manager.startBatch({
    seriesTitle: "Closed Tab Series",
    seriesUrl: "https://mangafire.to/title/closed",
    siteHost: "mangafire.to",
    mode: "original",
    chapters: [
      { id: "https://mangafire.to/read/c/en/ch-1", url: "https://mangafire.to/read/c/en/ch-1", number: 1, label: "Chapter 1" },
    ],
  });
  await manager.waitForIdle();
  const elapsedMs = Date.now() - startedAt;

  const st = manager.getState();
  assert.equal(workerDuringLoad, true, "tab is a worker before BATCH_RUN_CHAPTER");
  assert.ok(elapsedMs < 1500, `Closed tab must settle immediately, took ${elapsedMs}ms`);
  assert.equal(st.status, "done");
  assert.equal(st.mode, "original");
  assert.equal(st.failedCount, 1);
  assert.equal(st.usingBackgroundTab, false);
  assert.equal(st.items[0].status, "failed");
  assert.equal(st.items[0].errorCode, TAB_CLOSED_ERROR_CODE);
  assert.equal(st.items[0].errorCode, BATCH_ERROR_CODE.TAB_CLOSED);
  assert.equal(st.items[0].error, TAB_CLOSED_ERROR_MESSAGE);
  assert.ok(!/^Background tab was closed$/i.test(st.items[0].error));
  assert.equal(updatedListeners.size, 0, "onUpdated listener must be cleaned up");
}

// 13. UI error & retry CTA formatting helpers (EN & ID).
{
  try {
    setUiLang("en");
    assert.equal(
      formatBatchErrorText({ errorCode: BATCH_ERROR_CODE.TAB_CLOSED, error: "raw" }),
      t("batchErrorTabClosed"),
    );
    assert.equal(formatBatchErrorText({ error: "Rate limit" }), "Rate limit");
    assert.equal(formatBatchPhase({recovery:{page:8,attempt:2,limit:5}}), "Recovering page 8 · Attempt 2/5");
    assert.equal(formatBatchPhase({phase:"verifying"}), "Verifying pages");
    assert.equal(formatBatchPhase({phase:"google:1:ocr"}), "Page 1 · OCR");
    assert.match(formatBatchPhase({phase:"google:1:local:16:6:http403"}), /Last error HTTP 403/);
    assert.equal(formatBatchPhase({phase:"google:1:local:16:6"}), "Page 1 · Translation · API ×16 · Retry ×6");
    assert.equal(formatRetryFailedCta(1), "Retry 1 failed");
    assert.equal(formatRetryFailedCta(3), "Retry 3 failed");
    assert.equal(formatRetryFailedCta(0), "Retry failed");

    setUiLang("id");
    assert.equal(
      formatBatchErrorText({ errorCode: BATCH_ERROR_CODE.TAB_CLOSED, error: "raw" }),
      t("batchErrorTabClosed"),
    );
    assert.equal(formatRetryFailedCta(1), "Coba lagi 1 gagal");
    assert.equal(formatBatchPhase({recovery:{page:8,attempt:2,limit:5}}), "Memulihkan halaman 8 · Percobaan 2/5");
    assert.equal(formatRetryFailedCta(3), "Coba lagi 3 gagal");
    assert.equal(formatRetryFailedCta(0), "Coba lagi yang gagal");
  } finally {
    setUiLang("auto");
  }
}

{
  const profile = { tabPages: 2, ocr: 1500, llm: 2200, lama: 1800, refine: 100 };
  splitOcr(profile, { lines: 200, bubbles: 350, recognition: 700, mask: 50 });
  assert.equal(profile.ocr, 200);
  const report = formatProfile(profile, 4000);
  assert.match(report, /2\.00 s\/page/);
  assert.match(report, /Other time\s+0\.20 s/);
  assert.match(report, /LaMa parallel \(total\)\s+1\.80 s/);
  assert.ok(report.indexOf("LLM translation") < report.indexOf("Text detection"));
  assert.match(formatProfile({ headlessPages: 2, image: 5000 }, 4000), /overlap/);
  assert.doesNotMatch(formatProfile({}, 0), /NaN|Infinity/);
  const parallel = formatProfile({
    tabPages: 3, llm: 4000, pipelineWait: 500, aheadPages: 2, aheadOcr: 3500, ocrOverlap: 3000,
  }, 5000);
  assert.match(parallel, /Other time\s+0\.50 s/);
  assert.match(parallel, /Wait for next OCR\s+0\.50 s/);
  assert.match(parallel, /OCR during LLM\s+3\.00 s/);
  assert.doesNotMatch(report, /Lookahead/);
  assert.doesNotMatch(report, /Slowest pages/);
  const job = {};
  for (const number of [7, 8]) {
    const worker = {};
    const previous = {};
    let now = 0;
    for (let i = 1; i <= 7; i++) {
      const page = startLlmPage(worker, i, 21, () => now);
      page.mark("wait");
      now += number === 8 && i === 7 ? 60000 : i * 10;
      page.mark("llm");
      if (i === 7) page.retry(new Error("HTTP 503 private dialogue"));
      now += 1500;
      page.finish();
      page.finish();
      mergeProfile(job, worker, previous, { number, position: number - 6 });
    }
    mergeProfile(job, worker, previous, { number, position: number - 6 });
  }
  assert.equal(job.slowPages.length, 5);
  assert.equal(job.retry_llm, 2);
  assert.equal(job.maxOcrWait, 60000);
  assert.equal(job.maxLlmRequest, 1500);
  const slow = formatProfile(job, 100000);
  assert.match(slow, /Ch\. 8 · Page 7\/21 · 61\.50 s/);
  assert.match(slow, /OCR wait 60\.00 s/);
  assert.match(slow, /LLM \(5xx\)/);
  assert.doesNotMatch(slow, /private dialogue/);
  const combined = {};
  for (const pages of [20, 21]) {
    const chapter = {};
    const previous = {};
    recordLookahead(chapter, undefined);
    for (let i = 1; i < pages; i++) {
      recordLookahead(chapter, { used: i <= 15, reason: i === 16 ? "missBoth" : "missUnmounted" });
      mergeProfile(combined, chapter, previous);
    }
    mergeProfile(combined, chapter, previous);
  }
  const diagnostics = formatProfile(combined, 273320);
  assert.match(diagnostics, /Eligible transitions +39/);
  assert.match(diagnostics, /Lookahead pages used +30/);
  assert.match(diagnostics, /Missed opportunities +9/);
  assert.match(diagnostics, /Next image not mounted +7/);
  assert.match(diagnostics, /Image and LaMa pending +2/);
  assert.match(formatProfile({ missTextless: 3 }, 1000, true), /Peluang terlewat +3/);
  const late = {}, aggregate = {}, previousWatch = {};
  recordLookahead(late, { watched: true, late: true, used: true });
  recordLookahead(late, { watched: true, late: true, reason: "missImage" });
  recordLookahead(late, { watched: true, reason: "missUnmounted" });
  mergeProfile(aggregate, late, previousWatch);
  mergeProfile(aggregate, late, previousWatch);
  const watchReport = formatProfile(aggregate, 3000);
  assert.match(watchReport, /Eligible transitions +3/);
  assert.match(watchReport, /Reader watches +3/);
  assert.match(watchReport, /Late prefetch started +2/);
  assert.match(watchReport, /Late lookahead used +1/);
  assert.match(watchReport, /No late prefetch +1/);
  assert.doesNotMatch(report, /Reader watches/);
  const google = {}, snapshot = {};
  const local = { googlePages: 3, googleStarted: 2, googleUsed: 2, googleOcr: 3000,
    googleOverlap: 2500, googleWait: 500, local: 1200,
    googleCandidates: 2, googleConcurrentPages: 1, googleLamaOverlap: 850, googleGateWait: 20, googleSerial: 1 };
  mergeProfile(google, local, snapshot);
  mergeProfile(google, local, snapshot);
  const googleReport = formatProfile(google, 2000);
  assert.match(googleReport, /Lookahead used \/ started +2\/2/);
  assert.match(googleReport, /Concurrent OCR pages \/ candidates +1\/2/);
  assert.match(googleReport, /OCR during LaMa inference +0\.85 s/);
  assert.match(googleReport, /LaMa start wait +0\.02 s/);
  assert.match(googleReport, /Workers reverted to serial +1/);
  assert.match(googleReport, /Google lookahead wait +0\.50 s/);
  assert.match(googleReport, /Other time +0\.30 s/);
  assert.doesNotMatch(googleReport, /OCR during LLM|LLM pipeline/);
  assert.doesNotMatch(report, /Google Translate pipeline/);
}

// Split page and crop cohorts independently. Replayed snapshots must not double count.
{
  const batch = {}, worker = { googlePages: 2, deep: {}, gtEmptyMask: 1 }, snapshot = {};
  const a = { ocrWork: 2000, ocrPages: 1, localLines: 400, google: { regionRead: 200, regionCalls: 2 } };
  const b = { ocrWork: 1000, ocrPages: 1, localLines: 200, google: { regionRead: 10, regionCalls: 1 } };
  groupGoogleOcr(a, 750);
  groupGoogleOcr(b, 0);
  mergeDeep(worker.deep, a);
  mergeProfile(batch, worker, snapshot);
  mergeDeep(worker.deep, b);
  mergeDeep(worker.deep, { parallelCrops: 1, parallelInference: 3100 });
  mergeProfile(batch, worker, snapshot);
  mergeProfile(batch, worker, snapshot);
  assert.equal(batch.deep.parallelPasses, 1);
  assert.equal(batch.deep.serialPasses, 1);
  assert.equal(batch.deep.parallelRegionRead, 200);
  assert.equal(batch.deep.serialRegionRead, 10);
  const report = formatProfile(batch, 5000);
  assert.match(report, /Region per call \(ms\) +0\.0 \/ 100\.0/);
  assert.match(report, /Empty LaMa mask +1/);
  assert.match(report, /1 \/ 3\.10 s \/ 3\.10 s/);
  assert.match(formatProfile(batch, 5000, true), /Tanpa overlap/);
  assert.doesNotMatch(report, /NaN|Infinity/);
  assert.doesNotMatch(formatProfile({ deep: { ocrPages: 1 }, llm: 1000 }, 5000), /Google resource/);
}

// Nested work can exceed wall time. Repeated worker snapshots must be idempotent.
{
  const batch = { tabPages: 3, render: 500 };
  const previous = {};
  const pass = { ocrWork: 1200, recRuns: 6, recRun: 400 };
  recordOcrWork(pass, { bubbles: [{}, {}], timings: { recognition: 800 } });
  const worker = { deep: { ...pass } };
  mergeProfile(batch, worker, previous);
  const first = batch.deep;
  mergeDeep(worker.deep, { ...pass, aheadPages: 1, lamaJobs: 1, lamaTime: 2200, peakLama: 2200 });
  mergeProfile(batch, worker, previous);
  mergeProfile(batch, worker, previous);
  mergeProfile(batch, { deep: { ocrPages: 1, ocrWork: 300, peakOcr: 300, peakLama: 40 } });
  assert.equal(first.ocrPages, 1);
  assert.equal(batch.deep.ocrWork, 2700);
  assert.equal(batch.deep.bubbleCount, 4);
  assert.equal(batch.deep.recognition, 1600);
  assert.equal(batch.deep.peakOcr, 1200);
  assert.equal(batch.deep.peakLama, 2200);
  const report = formatProfile(batch, 1000);
  assert.match(report, /Passes \/ lookahead +3 \/ 1/);
  assert.match(report, /Paddle rec +0\.80 s \(12 calls\)/);
  assert.match(report, /Other time +0\.50 s/);
  assert.match(formatProfile(batch, 1000, true), /Profil detail/);
  assert.doesNotMatch(report, /Infinity|NaN/);
  assert.doesNotMatch(formatProfile({ tabPages: 1 }, 1000), /Deep profile/);
}

console.log(
  "PASS batch-downloader unit tests (series URL gate, range parser, DOM scanner, pagination, MANGA Plus, sequential queue, tab reuse/grouping, cancel race, closed-tab UX)",
);
