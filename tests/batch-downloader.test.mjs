import assert from "node:assert/strict";
import { isLikelySeriesPageUrl } from "../src/content/chapter-gate.js";
import {
  extractChapterNumber,
  formatScannedChapterLabel,
  parseChapterRangeSelection,
  scanSeriesChaptersFromDocument,
} from "../src/content/series-scanner.js";
import { createBatchManager } from "../src/background/batch-downloader.js";
import { MESSAGE } from "../src/shared/consts.js";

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
  assert.equal(extractChapterNumber("Extra Story", "https://ex.com/manga/foo/chapter/xyz"), null);

  assert.equal(formatScannedChapterLabel("Chapter 3 — 2 days ago", 3, 0), "Chapter 3");
  assert.equal(
    formatScannedChapterLabel("Ch. 12.5 - The Wind Returns Dec 21, 2026", 12.5, 0),
    "Chapter 12.5 — The Wind Returns",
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
              completedPages: 5,
              pageCount: 5,
            });
            manager.handleWorkerProgress(tabId, {
              jobId,
              chapterId,
              final: true,
              ok: true,
              status: "complete",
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
      if (msg.type === MESSAGE.BATCH_RUN_CHAPTER) return { ok: true, accepted: true };
      return { ok: true };
    },
  };
  const cancelManager = createBatchManager({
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
  const cancelledState = await cancelManager.cancelBatch();
  await cancelManager.waitForIdle();
  assert.equal(cancelledState.status, "cancelled");
  assert.ok(cancelledState.items.every((it) => it.status === "cancelled"));
}

console.log(
  "PASS batch-downloader unit tests (series URL gate, range parser, DOM scanner, sequential queue)",
);
