import assert from "node:assert/strict";
import { isLikelySeriesPageUrl } from "../src/content/chapter-gate.js";
import {
  extractChapterNumber,
  formatScannedChapterLabel,
  parseChapterRangeSelection,
  scanAllSeriesChapters,
  scanSeriesChaptersFromDocument,
} from "../src/content/series-scanner.js";
import {
  TAB_CLOSED_ERROR_CODE,
  TAB_CLOSED_ERROR_MESSAGE,
  WORKER_TAB_GROUP_TITLE,
  createBatchManager,
} from "../src/background/batch-downloader.js";
import {
  formatBatchErrorText,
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
    seriesTitle: "Mode Test",
    seriesUrl: "https://ex.com/title/mode",
    siteHost: "ex.com",
    mode: "original",
    chapters: [{ id: "https://ex.com/ch/9", url: "https://ex.com/ch/9", number: 9, label: "Chapter 9" }],
  });
  await origManager.waitForIdle();
  assert.equal(origManager.getState().mode, "original");
  assert.deepEqual(checkedIds, ["https://ex.com/ch/9::original"]);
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

    setUiLang("id");
    assert.equal(formatDownloadCta(0, "translated"), "Unduh (0)");
    assert.equal(formatDownloadCta(1, "translated"), "Unduh 1 chapter");
    assert.equal(formatDownloadCta(5, "translated"), "Unduh 5 chapter");
    assert.equal(formatDownloadCta(1, "original"), "Unduh 1 asli");
    assert.equal(formatDownloadCta(5, "original"), "Unduh 5 asli");
  } finally {
    setUiLang("auto");
  }
}

// 10. Single-tab reuse, collapsed "Koma Downloads" tab group, and clean close at batch end.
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
    collapsed: true,
  });
  assert.deepEqual(removedTabs, [700], "Single worker tab must be closed once at batch end");
  assert.ok(
    broadcasts.some((b) => b.usingBackgroundTab === true),
    "Must broadcast usingBackgroundTab: true while running on a tab",
  );
  assert.equal(broadcasts[broadcasts.length - 1].usingBackgroundTab, false);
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
  const startedAt = Date.now();

  const tabsApi = {
    async create({ url }) {
      workerTabId = 901;
      // Trigger tab removal right after tab enters loading state.
      setTimeout(() => manager.handleTabRemoved(workerTabId), 15);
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
    assert.equal(formatRetryFailedCta(1), "Retry 1 failed");
    assert.equal(formatRetryFailedCta(3), "Retry 3 failed");
    assert.equal(formatRetryFailedCta(0), "Retry failed");

    setUiLang("id");
    assert.equal(
      formatBatchErrorText({ errorCode: BATCH_ERROR_CODE.TAB_CLOSED, error: "raw" }),
      t("batchErrorTabClosed"),
    );
    assert.equal(formatRetryFailedCta(1), "Coba lagi 1 gagal");
    assert.equal(formatRetryFailedCta(3), "Coba lagi 3 gagal");
    assert.equal(formatRetryFailedCta(0), "Coba lagi yang gagal");
  } finally {
    setUiLang("auto");
  }
}

console.log(
  "PASS batch-downloader unit tests (series URL gate, range parser, DOM scanner, pagination, MANGA Plus, sequential queue, tab reuse/grouping, cancel race, closed-tab UX)",
);
