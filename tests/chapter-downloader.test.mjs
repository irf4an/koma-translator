import { imageFailure, measureImageStep, observeImageDecode } from "../src/shared/google-network-profile.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeBackoffDelayMs,
  computeMissingPageIndices,
  createChapterDownloader,
  createDiscoveredImageProbe,
  createPagePacer,
  extractChapterMetadata,
  extractLazyImageUrl,
  fetchChapterImage,
  formatBytesMb,
  mergeDiscoveredTargets,
  parseDataUrl,
  partitionTargetsForGridFilter,
} from "../src/content/chapter-downloader.js";
import { filterCardGridItems } from "../src/content/chapter-gate.js";
import { createLlmOcrPipeline } from "../src/content/llm-ocr-pipeline.js";
import { createGoogleLamaWindow } from "../src/offscreen/google-lama-window.js";
import { createGoogleOcrPipeline } from "../src/content/google-ocr-pipeline.js";
import {
  chaptersForReading,
  findAdjacentChapters,
  findIncompleteSource,
  groupChaptersBySeries,
  parseChapterNumber,
} from "../src/reader/series.js";
import {
  cleanSynopsisText,
  cleanTitleForCoverSearch,
  extractSlugSearchHint,
  isValidPageCoverUrl,
  normalizeAuthorName,
  pickBestCoverCandidate,
  pickBestMetadataCandidate,
} from "../src/shared/cover-fetcher.js";
import {
  buildChapterStorageId,
  deleteChapter,
  deleteSeriesMeta,
  finalizeChapter,
  getChapter,
  getChapterWithPages,
  getSeriesMeta,
  listChapters,
  normalizeChapterId,
  normalizeChapterMode,
  saveChapterPage,
  saveChapterStart,
  saveSeriesMeta,
  stripChapterModeSuffix,
} from "../src/shared/chapter-db.js";
import { BATCH_ERROR_CODE, MESSAGE } from "../src/shared/consts.js";
import { setUiLang, t } from "../src/shared/i18n.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readText = (relPath) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

{
  const partial = { status: "partial", sourceUrl: "https://comic.example/read/2?lang=id#page-4" };
  const complete = { status: "complete", sourceUrl: "https://comic.example/read/1" };
  const legacy = { status: "partial", id: "https://comic.example/read/3::original" };
  assert.deepEqual(findIncompleteSource([undefined, complete, partial, legacy]),
    { chapter: partial, href: partial.sourceUrl });
  assert.equal(findIncompleteSource([legacy]).href, "https://comic.example/read/3");
  assert.equal(findIncompleteSource([complete, { id: "local" }, { sourceUrl: "javascript:void(0)" }]), null);
}

// 1. extractChapterMetadata: headings, breadcrumbs, URL patterns, suffix stripping, fallbacks.
{
  const cases = [
    {
      name: "h1 with title and chapter",
      input: { h1Text: "Solo Leveling Chapter 110", titleTag: "Solo Leveling - Chapter 110 - Asura Scans" },
      expected: { title: "Solo Leveling", chapterLabel: "Chapter 110" },
    },
    {
      name: "Read prefix and site brand suffix stripped from titleTag",
      input: { titleTag: "Read Tower of God Chapter 10 - MangaDex" },
      expected: { title: "Tower of God", chapterLabel: "Chapter 10" },
    },
    {
      name: "decimal chapter in Ch. format with breadcrumbs and brand titleTag",
      input: {
        h1Text: "Ch. 15.5",
        breadcrumbTexts: ["Home", "Manga", "Chainsaw Man", "Ch. 15.5"],
        titleTag: "Ch. 15.5 | MangaDex",
      },
      expected: { title: "Chainsaw Man", chapterLabel: "Chapter 15.5" },
    },
    {
      name: "breadcrumbs fallback when h1 and titleTag only contain chapter",
      input: {
        h1Text: "Chapter 42",
        breadcrumbTexts: ["Home", "Series", "One Piece", "Chapter 42"],
        titleTag: "Chapter 42 - Manga Reader",
      },
      expected: { title: "One Piece", chapterLabel: "Chapter 42" },
    },
    {
      name: "episode URL pattern and title fallback from URL slug",
      input: {
        url: "https://www.webtoons.com/en/action/omniscient-reader/episode-4/viewer?title_no=1320",
      },
      expected: { title: "Omniscient Reader", chapterLabel: "Episode 4" },
    },
    {
      name: "chapter slug in URL path with trailing slash",
      input: {
        url: "https://example.org/manga/jujutsu-kaisen/chapter-12/",
      },
      expected: { title: "Jujutsu Kaisen", chapterLabel: "Chapter 12" },
    },
    {
      name: "query parameter chapter with hostname fallback",
      input: {
        url: "https://reader.example.net/read?chapter=7",
      },
      expected: { title: "reader.example.net", chapterLabel: "Chapter 7" },
    },
    {
      name: "hyphenated chapter label Ep. 4.2 in titleTag",
      input: {
        titleTag: "Omniscient Reader - Ep. 4.2 - Webtoons",
      },
      expected: { title: "Omniscient Reader", chapterLabel: "Episode 4.2" },
    },
    {
      name: "MANGA Plus viewer bracketed hash chapter prefix",
      input: {
        titleTag: "[#001] The Ura Files | MANGA Plus",
        url: "https://mangaplus.shueisha.co.jp/viewer/1030344",
      },
      expected: { title: "The Ura Files", chapterLabel: "Chapter 1" },
    },
    {
      name: "empty headings and empty URL fall back to Untitled",
      input: {},
      expected: { title: "Untitled", chapterLabel: "" },
    },
  ];

  for (const tc of cases) {
    assert.deepEqual(extractChapterMetadata(tc.input), tc.expected, tc.name);
  }
}

// 2. extractLazyImageUrl: attribute priority, getAttribute vs plain objects, placeholders, srcset, baseUrl.
{
  const makeAttrEl = (attrs, props = {}) => ({
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    ...props,
  });

  // Priority order via getAttribute: data-src > data-original > data-lazy-src > data-url > data-lazy > data-cfsrc > srcset > currentSrc > src
  assert.equal(
    extractLazyImageUrl(
      makeAttrEl(
        {
          "data-src": "https://cdn.example/1-data-src.webp",
          "data-original": "https://cdn.example/2-data-original.webp",
          "data-lazy-src": "https://cdn.example/3-data-lazy-src.webp",
          "data-url": "https://cdn.example/4-data-url.webp",
          "data-lazy": "https://cdn.example/5-data-lazy.webp",
          "data-cfsrc": "https://cdn.example/6-data-cfsrc.webp",
          srcset: "https://cdn.example/7-srcset.webp 1x",
          src: "https://cdn.example/9-src.webp",
        },
        { currentSrc: "https://cdn.example/8-currentSrc.webp" },
      ),
    ),
    "https://cdn.example/1-data-src.webp",
  );

  // Fallback chain through each priority slot via direct plain properties.
  const priorityChain = [
    ["data-src", "https://cdn.example/a.webp"],
    ["data-original", "https://cdn.example/b.webp"],
    ["data-lazy-src", "https://cdn.example/c.webp"],
    ["data-url", "https://cdn.example/d.webp"],
    ["data-lazy", "https://cdn.example/e.webp"],
    ["data-cfsrc", "https://cdn.example/f.webp"],
    ["srcset", "https://cdn.example/g.webp 2x"],
    ["currentSrc", "https://cdn.example/h.webp"],
    ["src", "https://cdn.example/i.webp"],
  ];

  for (let start = 0; start < priorityChain.length; start += 1) {
    const obj = {};
    for (let j = start; j < priorityChain.length; j += 1) {
      obj[priorityChain[j][0]] = priorityChain[j][1];
    }
    const expected = priorityChain[start][0] === "srcset"
      ? "https://cdn.example/g.webp"
      : priorityChain[start][1];
    assert.equal(extractLazyImageUrl(obj), expected, `Expected ${priorityChain[start][0]} to win`);
  }

  // Placeholders ignored in higher-priority attrs, falling back to real URL resolved against baseUrl.
  const placeholders = [
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>",
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "https://cdn.example/assets/blank.gif",
    "/static/spacer.gif?v=2",
    "https://cdn.example/img/loading.gif",
    "   ",
    "",
    "#",
    "about:blank",
    "javascript:void(0)",
  ];
  for (const ph of placeholders) {
    assert.equal(
      extractLazyImageUrl(
        makeAttrEl({
          "data-src": ph,
          "data-original": "../pages/002.webp",
        }),
        "https://reader.example/series/ch-1/",
      ),
      "https://reader.example/series/pages/002.webp",
      `Placeholder ${ph} should be skipped`,
    );
    assert.equal(extractLazyImageUrl({ src: ph }), null, `Standalone placeholder ${ph} must return null`);
  }

  // srcset picks highest resolution descriptor and ignores placeholder candidate.
  assert.equal(
    extractLazyImageUrl(
      makeAttrEl({
        srcset: "data:image/svg+xml,<svg/> 1x, /pages/low.webp 480w, /pages/high.webp 1280w",
      }),
      "https://reader.example/ch-10",
    ),
    "https://reader.example/pages/high.webp",
  );
  assert.equal(
    extractLazyImageUrl({
      srcset: "https://cdn.example/1x.jpg 1x, https://cdn.example/2x.jpg 2x",
    }),
    "https://cdn.example/2x.jpg",
  );

  // Relative src resolution and non-placeholder data URI preservation.
  assert.equal(
    extractLazyImageUrl({ src: "/uploads/p01.png" }, "https://manga.example/read/1"),
    "https://manga.example/uploads/p01.png",
  );
  const realDataUri = `data:image/gif;base64,${"A".repeat(260)}`;
  assert.equal(extractLazyImageUrl({ src: realDataUri }), realDataUri);
  assert.equal(extractLazyImageUrl(null), null);
}

// 3. computeMissingPageIndices: fresh, partial resume, duplicates/out-of-order/out-of-bounds, complete.
{
  assert.deepEqual(computeMissingPageIndices(5, []), [0, 1, 2, 3, 4]);
  assert.deepEqual(computeMissingPageIndices(6, [0, 2, 4]), [1, 3, 5]);
  assert.deepEqual(computeMissingPageIndices(5, [4, 2, 2, -1, 5, 99, 1.5, "0"]), [0, 1, 3]);
  assert.deepEqual(computeMissingPageIndices(4, [0, 1, 2, 3]), []);
  assert.deepEqual(computeMissingPageIndices(0, []), []);
  assert.deepEqual(computeMissingPageIndices(-3, [0]), []);
}

// 4. computeBackoffDelayMs & formatBytesMb.
{
  assert.equal(computeBackoffDelayMs(0), 1500);
  assert.equal(computeBackoffDelayMs(1), 3000);
  assert.equal(computeBackoffDelayMs(2), 6000);
  assert.equal(computeBackoffDelayMs(0, { isRateLimit: true }), 3000);
  assert.equal(computeBackoffDelayMs(1, { isRateLimit: true }), 6000);
  assert.equal(computeBackoffDelayMs(3, { isRateLimit: true }), 20000);
  assert.equal(computeBackoffDelayMs(4, { baseMs: 1000, maxMs: 5000 }), 5000);
  assert.equal(computeBackoffDelayMs(-2, { baseMs: 1000 }), 1000);

  assert.equal(formatBytesMb(0), "0 MB");
  assert.equal(formatBytesMb(-128), "0 MB");
  assert.equal(formatBytesMb(1024), "0.1 MB");
  assert.equal(formatBytesMb(Math.round(7.4 * 1024 * 1024)), "7.4 MB");
  assert.equal(formatBytesMb(10 * 1024 * 1024), "10.0 MB");
}

// 5. Structural & contract assertions (manifest, build entries, MESSAGE consts, popup, reader, i18n).
{
  const manifest = JSON.parse(readText("manifest.json"));
  for (const perm of [
    "storage",
    "unlimitedStorage",
    "contextMenus",
    "activeTab",
    "scripting",
    "offscreen",
    "declarativeNetRequest",
    "sidePanel",
  ]) {
    assert.ok(manifest.permissions.includes(perm), `manifest.json must include permission ${perm}`);
  }
  assert.deepEqual(manifest.side_panel, { default_path: "src/sidepanel/sidepanel.html" });
  assert.equal(manifest.action?.default_popup, "src/popup/popup.html");
  assert.ok(manifest.commands?.["toggle-translation"]);
  assert.ok(manifest.commands?.["open-sites-sidebar"]);
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0);
  assert.ok(Array.isArray(manifest.web_accessible_resources) && manifest.web_accessible_resources.length > 0);
  assert.ok(manifest.content_security_policy?.extension_pages);

  const buildScript = readText("scripts/build.mjs");
  for (const [name, entry] of [
    ["content", "src/content/main.js"],
    ["background", "src/background/main.js"],
    ["popup", "src/popup/main.js"],
    ["offscreen", "src/offscreen/ocr.js"],
    ["sidepanel", "src/sidepanel/main.js"],
    ["reader", "src/reader/main.js"],
  ]) {
    assert.ok(
      buildScript.includes(`"${name}"`) && buildScript.includes(`"${entry}"`),
      `scripts/build.mjs must include ${name} -> ${entry}`,
    );
  }

  for (const msgKey of [
    "CHAPTER_DB_SAVE_START",
    "CHAPTER_DB_SAVE_PAGE",
    "CHAPTER_DB_FINALIZE",
    "CHAPTER_DB_GET_STATUS",
    "CHAPTER_DB_GET_PAGE",
    "CHAPTER_DB_DELETE",
    "CHAPTER_DB_STATS",
    "OPEN_READER",
  ]) {
    assert.ok(typeof MESSAGE[msgKey] === "string" && MESSAGE[msgKey].length > 0, `Missing MESSAGE.${msgKey}`);
  }

  const popupMain = readText("src/popup/main.js");
  assert.ok(popupMain.includes("site-row"), "Popup must preserve Sites Sidebar row");
  assert.ok(popupMain.includes("showSitesSidebar"), "Popup must preserve showSitesSidebar toggle");
  assert.ok(!popupMain.includes("sitesButton"), "Popup header must not add a Sites button");

  for (const rel of ["src/reader/reader.html", "src/reader/reader.css", "src/reader/main.js"]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Expected reader file ${rel}`);
  }

  // Verify EN/ID parity and zero emoticons across all offline/reader i18n keys.
  const prevChrome = globalThis.chrome;
  globalThis.chrome = { i18n: { getUILanguage: () => "en" } };
  try {
    const requiredKeys = [
      "offlineChapter",
      "offlineDownload",
      "offlineDownloadOriginal",
      "offlineScanning",
      "offlineDownloading",
      "offlineCancel",
      "offlineResume",
      "offlineRead",
      "offlineExportCbz",
      "offlineClear",
      "offlineSavedShort",
      "offlineSavedBadge",
      "offlineLibrary",
      "offlineLibraryShort",
      "offlineLeaveWarning",
      "offlineNoPages",
      "offlineDownloadFailed",
      "readerLibraryTitle",
      "readerSearchPlaceholder",
      "readerClearAll",
      "readerClearAllConfirm",
      "readerEmptyLibrary",
      "readerEmptyHint",
      "readerBadgeComplete",
      "readerBadgePartial",
      "readerBadgeOriginal",
      "readerBadgeTranslated",
      "readerRename",
      "readerSave",
      "readerDelete",
      "readerBackToLibrary",
      "readerModeVertical",
      "readerModeSingle",
      "readerZoomFit",
      "readerZoomWide",
      "readerZoomOriginal",
      "readerPrevPage",
      "readerNextPage",
      "readerChaptersCount",
      "readerNotFound",
    ];
    const emoticonRe = /\p{Extended_Pictographic}/u;
    for (const key of requiredKeys) {
      setUiLang("en");
      const enVal = t(key);
      assert.ok(enVal && enVal !== key, `Missing EN i18n string for ${key}`);
      assert.equal(emoticonRe.test(enVal), false, `Emoticon found in EN string for ${key}`);

      setUiLang("id");
      const idVal = t(key);
      assert.ok(idVal && idVal !== key, `Missing ID i18n string for ${key}`);
      assert.equal(emoticonRe.test(idVal), false, `Emoticon found in ID string for ${key}`);
      if (key !== "offlineExportCbz") {
        assert.notEqual(idVal, enVal, `Expected distinct ID translation for ${key}`);
      }
    }

    // Check full STRINGS.en and STRINGS.id key parity in source.
    const i18nSrc = readText("src/shared/i18n.js").replace(/\r\n/g, "\n");
    const enBlockMatch = /en:\s*\{([\s\S]*?)\n\s*\},\n\s*id:/m.exec(i18nSrc);
    const idBlockMatch = /id:\s*\{([\s\S]*?)\n\s*\},\n\};/m.exec(i18nSrc);
    assert.ok(enBlockMatch && idBlockMatch, "Could not locate en/id tables in src/shared/i18n.js");
    const extractKeys = (block) => [...block.matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm)].map((m) => m[1]);
    assert.deepEqual(extractKeys(idBlockMatch[1]), extractKeys(enBlockMatch[1]), "EN and ID key tables must match");
  } finally {
    setUiLang("auto");
    globalThis.chrome = prevChrome;
  }
}

// 6. Gate 2 regression probes: metadata suffixes/numeric URL slugs, srcset commas, IDB resume preservation.
{
  const idMeta = extractChapterMetadata({
    titleTag: "Komik Solo Leveling Chapter 10 Bahasa Indonesia",
  });
  assert.equal(idMeta.chapterLabel, "Chapter 10");
  assert.equal(idMeta.title, "Komik Solo Leveling");

  const babMeta = extractChapterMetadata({
    titleTag: "Baca Komik Solo Leveling Bab 10 Bahasa Indonesia - Komiku",
  });
  assert.equal(babMeta.chapterLabel, "Chapter 10");
  assert.ok(!/\b(?:bab|chapter)\s*10\b/i.test(babMeta.title), `Expected chapter suffix stripped from title, got: ${babMeta.title}`);

  const numericTitleMeta = extractChapterMetadata({
    url: "https://example.com/manga/86/chapter-12/",
  });
  assert.deepEqual(numericTitleMeta, { title: "86", chapterLabel: "Chapter 12" });

  assert.equal(
    extractLazyImageUrl(
      {
        srcset: "https://ex.com/cdn-cgi/image/width=800,quality=85/page1.webp 800w",
      },
      "https://ex.com/ch1",
    ),
    "https://ex.com/cdn-cgi/image/width=800,quality=85/page1.webp",
  );
  assert.equal(
    extractLazyImageUrl(
      {
        srcset:
          "https://cdn.ex/img/w=600,q=80/1.webp 600w, https://cdn.ex/img/w=1200,q=80/1.webp 1200w",
      },
      "https://ex.com/ch1",
    ),
    "https://cdn.ex/img/w=1200,q=80/1.webp",
  );

  // Mock IndexedDB regression for saveChapterStart resume preservation & page overwrite without double-counting.
  const prevIndexedDb = globalThis.indexedDB;
  try {
    const dbs = new Map();
    const makeReq = () => ({
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    });
    const fire = (fn, ev) => {
      if (typeof fn === "function") fn(ev);
    };
    globalThis.indexedDB = {
      open(name, version) {
        const req = makeReq();
        queueMicrotask(() => {
          let dbState = dbs.get(name);
          const isNew = !dbState;
          if (!dbState) {
            dbState = { version, stores: new Map() };
            dbs.set(name, dbState);
          }
          const db = {
            name,
            version,
            onclose: null,
            onversionchange: null,
            objectStoreNames: { contains: (s) => dbState.stores.has(s) },
            createObjectStore(sName, opts) {
              const storeState = { keyPath: opts.keyPath, data: new Map(), indexes: new Map() };
              dbState.stores.set(sName, storeState);
              return {
                createIndex(idxName, keyPath, idxOpts) {
                  storeState.indexes.set(idxName, { keyPath, opts: idxOpts });
                },
              };
            },
            transaction(_storeNames, mode) {
              const tx = {
                mode,
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                _pending: 0,
                _doneScheduled: false,
              };
              const maybeComplete = () => {
                if (tx._pending === 0 && !tx._doneScheduled) {
                  tx._doneScheduled = true;
                  queueMicrotask(() => fire(tx.oncomplete, {}));
                }
              };
              const wrapOp = (fn) => {
                const opReq = makeReq();
                tx._pending += 1;
                queueMicrotask(() => {
                  try {
                    opReq.result = fn();
                    fire(opReq.onsuccess, { target: opReq });
                  } catch (err) {
                    opReq.error = err;
                    tx.error = err;
                    fire(opReq.onerror, { target: opReq });
                  } finally {
                    tx._pending -= 1;
                    maybeComplete();
                  }
                });
                return opReq;
              };
              tx.objectStore = (sName) => {
                const storeState = dbState.stores.get(sName);
                return {
                  get: (k) => wrapOp(() => storeState.data.get(k)),
                  put: (val) => wrapOp(() => {
                    const k = val[storeState.keyPath];
                    storeState.data.set(k, val);
                    return k;
                  }),
                  delete: (k) => wrapOp(() => { storeState.data.delete(k); }),
                  clear: () => wrapOp(() => { storeState.data.clear(); }),
                  getAll: () => wrapOp(() => Array.from(storeState.data.values())),
                  index: (idxName) => {
                    const idx = storeState.indexes.get(idxName);
                    return {
                      getAll: (key) => wrapOp(() => Array.from(storeState.data.values()).filter((v) => v[idx.keyPath] === key)),
                      getAllKeys: (key) => wrapOp(() => Array.from(storeState.data.values()).filter((v) => v[idx.keyPath] === key).map((v) => v[storeState.keyPath])),
                    };
                  },
                };
              };
              queueMicrotask(maybeComplete);
              return tx;
            },
            close() { fire(db.onclose, {}); },
          };
          req.result = db;
          if (isNew) fire(req.onupgradeneeded, { target: req });
          fire(req.onsuccess, { target: req });
        });
        return req;
      },
    };

    const cid = normalizeChapterId("https://EXAMPLE.com:8080/manga/solo/ch-1/#p=2");
    const started = await saveChapterStart({
      id: cid,
      title: "Solo Leveling",
      chapterLabel: "Chapter 1",
      pageCount: 3,
    });
    const cover = new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" });
    await saveChapterPage({
      chapterId: cid,
      pageIndex: 0,
      blob: new Blob([new Uint8Array(1000)], { type: "image/webp" }),
      coverBlob: cover,
    });
    await saveChapterPage({
      chapterId: cid,
      pageIndex: 2,
      blob: new Blob([new Uint8Array(2000)], { type: "image/webp" }),
    });
    const afterOverwrite = await saveChapterPage({
      chapterId: cid,
      pageIndex: 0,
      blob: new Blob([new Uint8Array(1500)], { type: "image/webp" }),
      coverBlob: null,
    });
    assert.equal(afterOverwrite.completedPages, 2);
    assert.equal(afterOverwrite.totalBytes, 3500);
    assert.equal(afterOverwrite.coverBlob?.size, 3);
    await assert.rejects(finalizeChapter(cid, { status: "complete", pageCount: 2 }), /missing page 2/);

    await finalizeChapter(cid, { status: "partial", pageCount: 3 });
    const resumed = await saveChapterStart({
      id: cid,
      title: "Solo Leveling",
      pageCount: 3,
    });
    assert.equal(resumed.createdAt, started.createdAt);
    assert.equal(resumed.completedPages, 2);
    assert.equal(resumed.totalBytes, 3500);
    assert.equal(resumed.coverBlob?.size, 3);
    assert.equal(resumed.chapterLabel, "Chapter 1", "Omitting chapterLabel on resume must preserve existing chapterLabel");

    const savedMeta = await saveSeriesMeta("mangafire.to::utopia", {
      format: "One-shot",
      year: 2025,
      status: "Finished",
      safe: true,
      storyAuthors: ["Yugureuchusen"],
      artAuthors: ["Yugureuchusen"],
      synopsis: "In 2045, extreme summer weather...",
    });
    assert.equal(savedMeta.key, "mangafire.to::utopia");
    assert.equal(savedMeta.year, 2025);
    const loadedMeta = await getSeriesMeta("mangafire.to::utopia");
    assert.equal(loadedMeta?.format, "One-shot");
    assert.deepEqual(loadedMeta?.storyAuthors, ["Yugureuchusen"]);
    await deleteSeriesMeta("mangafire.to::utopia");
    assert.equal(await getSeriesMeta("mangafire.to::utopia"), null);
  } finally {
    globalThis.indexedDB = prevIndexedDb;
  }
}

// 7. Regression tests for extended lazy attrs, unloaded stack exemption, and virtualized scroll merge.
{
  // Extended lazy attributes (placed after data-cfsrc and before srcset).
  assert.equal(
    extractLazyImageUrl({ "data-image": "https://cdn.example/data-image.webp" }),
    "https://cdn.example/data-image.webp",
  );
  assert.equal(
    extractLazyImageUrl({ "data-page-src": "https://cdn.example/data-page-src.webp" }),
    "https://cdn.example/data-page-src.webp",
  );
  assert.equal(
    extractLazyImageUrl({ "data-full-src": "https://cdn.example/data-full-src.webp" }),
    "https://cdn.example/data-full-src.webp",
  );
  // data-cfsrc still outranks extended attrs; extended attrs outrank srcset.
  assert.equal(
    extractLazyImageUrl({
      "data-cfsrc": "https://cdn.example/cfsrc.webp",
      "data-image": "https://cdn.example/data-image.webp",
    }),
    "https://cdn.example/cfsrc.webp",
  );
  assert.equal(
    extractLazyImageUrl({
      "data-page-src": "https://cdn.example/page-src.webp",
      srcset: "https://cdn.example/srcset.webp 1200w",
    }),
    "https://cdn.example/page-src.webp",
  );
  // <picture><source srcset / data-srcset> fallback when <img> has only placeholder src.
  const pictureParent = {
    tagName: "PICTURE",
    children: [
      { tagName: "SOURCE", "data-srcset": "/pages/01.avif 600w, /pages/01-hd.avif 1200w" },
      { tagName: "SOURCE", srcset: "/pages/01.webp 800w" },
    ],
  };
  assert.equal(
    extractLazyImageUrl(
      {
        src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        parentElement: pictureParent,
      },
      "https://reader.example/ch-5/",
    ),
    "https://reader.example/pages/01-hd.avif",
  );

  // Stacked unloaded lazy <img> placeholders (24x24) must NOT be dropped by filterCardGridItems,
  // while a decoded 4-column thumbnail row MUST still be dropped.
  const unloadedStack = Array.from({ length: 20 }, (_, i) => ({
    target: { kind: "img", el: { complete: false, naturalWidth: 0, naturalHeight: 0 }, url: `https://cdn.ex/p${i}.webp` },
    top: i * 24,
    left: 200,
    width: 24,
    height: 24,
    isDecoded: false,
  }));
  const decodedGridRow = Array.from({ length: 4 }, (_, i) => ({
    target: { kind: "img", el: { complete: true, naturalWidth: 300, naturalHeight: 420 }, url: `https://cdn.ex/thumb${i}.webp` },
    top: 1000,
    left: i * 240,
    width: 220,
    height: 300,
    isDecoded: true,
  }));
  const { decodedLaidOut, unloadedOrUnlaidOut } = partitionTargetsForGridFilter([
    ...unloadedStack,
    ...decodedGridRow,
  ]);
  const kept = [...filterCardGridItems(decodedLaidOut, 1280), ...unloadedOrUnlaidOut];
  assert.equal(unloadedOrUnlaidOut.length, 20, "All 20 unloaded placeholders must bypass grid filter");
  assert.equal(filterCardGridItems(decodedLaidOut, 1280).length, 0, "Decoded 4-col thumbnail grid must be dropped");
  assert.equal(kept.length, 20);

  // mergeDiscoveredTargets deduplicates by URL, keeps top-to-bottom order across snapshots,
  // preserves unmounted (virtualized) pages, and upgrades placeholder/disconnected entries.
  const elPlaceholder = { isConnected: true, complete: false, naturalWidth: 0, naturalHeight: 0 };
  const elPage1 = { isConnected: false, complete: false, naturalWidth: 0, naturalHeight: 0 };
  const elPage2Old = { isConnected: true, complete: false, naturalWidth: 0, naturalHeight: 0 };
  const elPage2Decoded = { isConnected: true, complete: true, naturalWidth: 800, naturalHeight: 1200 };
  const elPage3 = { isConnected: true, complete: true, naturalWidth: 800, naturalHeight: 1200 };

  const snap1 = mergeDiscoveredTargets([], [
    { target: { kind: "img", el: elPage1, url: "https://cdn.ex/1.webp" }, orderTop: 0, orderLeft: 0, seq: 0 },
    { target: { kind: "img", el: elPage2Old, url: "https://cdn.ex/2.webp" }, orderTop: 1200, orderLeft: 0, seq: 1 },
    { target: { kind: "img", el: elPlaceholder, url: "" }, orderTop: 2400, orderLeft: 0, seq: 2 },
  ]);
  // In snap2, page 1 scrolled out and unmounted, page 2 decoded, placeholder got real URL, page 3 appeared.
  const snap2 = mergeDiscoveredTargets(snap1, [
    { target: { kind: "img", el: elPage2Decoded, url: "https://cdn.ex/2.webp" }, orderTop: 1200, orderLeft: 0, seq: 0 },
    { target: { kind: "img", el: elPlaceholder, url: "https://cdn.ex/3.webp" }, orderTop: 2400, orderLeft: 0, seq: 1 },
    { target: { kind: "img", el: elPage3, url: "https://cdn.ex/4.webp" }, orderTop: 3600, orderLeft: 0, seq: 2 },
  ]);
  assert.deepEqual(
    snap2.map((entry) => entry.url),
    [
      "https://cdn.ex/1.webp",
      "https://cdn.ex/2.webp",
      "https://cdn.ex/3.webp",
      "https://cdn.ex/4.webp",
    ],
  );
  assert.equal(snap2[1].target.el, elPage2Decoded, "Should upgrade to decoded element for page 2");
  assert.equal(snap2[2].url, "https://cdn.ex/3.webp", "Should upgrade placeholder element with real URL");
}

// 8. Offline Library series grouping & adjacent chapter navigation tests.
{
  assert.equal(parseChapterNumber("Chapter 2"), 2);
  assert.equal(parseChapterNumber("Ch. 12.5"), 12.5);
  assert.equal(parseChapterNumber("Episode 4"), 4);
  assert.equal(parseChapterNumber("", "https://mangafire.to/read/ato/chapter-10"), 10);

  const coverCh1 = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" });
  const coverCh2 = new Blob([new Uint8Array([9, 9])], { type: "image/webp" });
  const chapters = [
    {
      id: "https://mangafire.to/read/ato/ch-2",
      title: "Ato Ippo, Soba ni Kite",
      chapterLabel: "Chapter 2",
      siteHost: "mangafire.to",
      status: "complete",
      pageCount: 26,
      completedPages: 26,
      totalBytes: 5_300_000,
      coverBlob: coverCh2,
      updatedAt: 2000,
    },
    {
      id: "https://mangafire.to/read/ato/ch-1",
      title: "Ato Ippo, Soba ni Kite",
      chapterLabel: "Chapter 1",
      siteHost: "mangafire.to",
      status: "complete",
      pageCount: 84,
      completedPages: 84,
      totalBytes: 21_400_000,
      coverBlob: coverCh1,
      updatedAt: 1000,
    },
    {
      id: "https://mangafire.to/read/ato/ch-10",
      title: "Ato Ippo, Soba ni Kite",
      chapterLabel: "Chapter 10",
      siteHost: "mangafire.to",
      status: "partial",
      pageCount: 30,
      completedPages: 12,
      totalBytes: 2_100_000,
      coverBlob: null,
      updatedAt: 3000,
    },
    {
      id: "https://asuracomic.net/solo/ch-1",
      title: "Solo Leveling",
      chapterLabel: "Chapter 1",
      siteHost: "asuracomic.net",
      status: "complete",
      pageCount: 40,
      completedPages: 40,
      totalBytes: 8_000_000,
      coverBlob: coverCh2,
      updatedAt: 1500,
    },
  ];

  const grouped = groupChaptersBySeries(chapters);
  assert.equal(grouped.length, 2, "3 chapters of same title must collapse into 1 series card");
  assert.equal(grouped[0].title, "Ato Ippo, Soba ni Kite", "Most recently updated series first");
  assert.equal(grouped[0].chapterCount, 3);
  assert.equal(grouped[0].totalBytes, 28_800_000);
  assert.equal(grouped[0].hasPartial, true);
  assert.equal(grouped[0].coverBlob, coverCh1, "Series cover must prefer earliest chapter (Chapter 1)");
  assert.deepEqual(
    grouped[0].chapters.map((c) => c.chapterLabel),
    ["Chapter 1", "Chapter 2", "Chapter 10"],
    "Chapters inside series must sort numerically ascending",
  );

  const adjMid = findAdjacentChapters(chapters, "https://mangafire.to/read/ato/ch-2");
  assert.equal(adjMid.prevChapter?.chapterLabel, "Chapter 1");
  assert.equal(adjMid.nextChapter?.chapterLabel, "Chapter 10");
  assert.equal(adjMid.index, 1);
  assert.equal(adjMid.total, 3);
}

// 9. Official cover title cleaning & candidate matching (MyAnimeList / AniList).
{
  assert.equal(
    cleanTitleForCoverSearch("The Stellar Swordmaster [Official] (Colored)"),
    "The Stellar Swordmaster",
  );
  assert.equal(
    cleanTitleForCoverSearch("Ato Ippo, Soba ni Kite - Chapter 1"),
    "Ato Ippo, Soba ni Kite",
  );

  const malCandidates = [
    {
      titles: ["Completely Unrelated Romance", "Other Manga"],
      coverUrl: "https://cdn.myanimelist.net/images/manga/1/wrong.jpg",
      source: "myanimelist",
    },
    {
      titles: ["Ato Ippo, Soba ni Kite", "Come One Step Closer", "あと一歩、そばに来て"],
      coverUrl: "https://cdn.myanimelist.net/images/manga/2/right.webp",
      source: "myanimelist",
    },
  ];
  const picked = pickBestCoverCandidate("Ato Ippo, Soba ni Kite", malCandidates);
  assert.equal(picked?.coverUrl, "https://cdn.myanimelist.net/images/manga/2/right.webp");
  assert.equal(picked?.source, "myanimelist");

  const noMatch = pickBestCoverCandidate("Totally Nonexistent Indie Comic 9999", malCandidates);
  assert.equal(noMatch, null, "Unrelated candidates must be rejected");

  assert.equal(isValidPageCoverUrl("https://cdn.mangafire.to/posters/utopia-cover.jpg"), true);
  assert.equal(isValidPageCoverUrl("/images/posters/123.webp", "https://mangafire.to/title/abc"), true);
  assert.equal(isValidPageCoverUrl("https://mangafire.to/assets/logo.png"), false);
  assert.equal(isValidPageCoverUrl("https://mangafire.to/favicon.ico"), false);
  assert.equal(isValidPageCoverUrl("https://mangafire.to/og-default.jpg"), false);
  assert.equal(isValidPageCoverUrl("https://mangafire.to/banner.svg"), false);

  assert.equal(
    cleanSynopsisText("In 2045,<br/> extreme <i>heat</i> &amp; A.I. [Written by MAL Rewrite] (Source: MAL)"),
    "In 2045, extreme heat & A.I.",
  );
  assert.equal(normalizeAuthorName("Takeda, Toriumon"), "Toriumon Takeda");
  assert.equal(normalizeAuthorName("Yugureuchusen"), "Yugureuchusen");
  assert.equal(
    extractSlugSearchHint("https://mangafire.to/title/0m3m3-utopia-yugureuchusen/chapter/v5ez5jz", "utopia"),
    "utopia yugureuchusen",
  );
  assert.equal(
    extractSlugSearchHint("https://mangafire.to/title/0m3m3-utopia/chapter/v5ez5jz", "utopia"),
    "",
  );

  // Multiple exact "utopia" matches: romanized author slug hint must pick the 2025 oneshot.
  const utopiaCands = [
    {
      title: "Utopia",
      titles: ["Utopia", "ゆーとぴあ"],
      year: 1982,
      coverUrl: "https://anilist.co/1982.jpg",
      meta: { storyAuthors: ["Hisao Maki"], artAuthors: ["Kazuo Kamimura"], popularityCount: 49, synopsis: "Set in Ginza." },
    },
    {
      title: "utopia",
      titles: ["utopia", "ユートピア"],
      year: 2025,
      coverUrl: "https://anilist.co/2025.jpg",
      meta: { storyAuthors: ["Yuugureuchuusen"], artAuthors: ["Yuugureuchuusen"], popularityCount: 136, synopsis: "In 2045..." },
    },
  ];
  const pickedUtopia = pickBestMetadataCandidate("utopia", utopiaCands, {
    sourceUrl: "https://mangafire.to/title/0m3m3-utopia-yugureuchusen/chapter/v5ez5jz",
  });
  assert.equal(pickedUtopia?.year, 2025, "Slug hint yugureuchusen must disambiguate Yuugureuchuusen");

  // Multiple exact matches without slug hint must pick the popular main series instead of null.
  const bleachCands = [
    {
      title: "Bleach",
      titles: ["Bleach"],
      year: 2020,
      coverUrl: "https://anilist.co/bleach-minor.jpg",
      meta: { storyAuthors: ["Other"], artAuthors: ["Other"], popularityCount: 20, synopsis: "" },
    },
    {
      title: "Bleach",
      titles: ["Bleach"],
      year: 2001,
      coverUrl: "https://anilist.co/bleach-main.jpg",
      meta: { storyAuthors: ["Tite Kubo"], artAuthors: ["Tite Kubo"], popularityCount: 120000, synopsis: "Ichigo Kurosaki..." },
    },
  ];
  const pickedBleach = pickBestMetadataCandidate("Bleach", bleachCands);
  assert.equal(pickedBleach?.year, 2001, "Popular main series must win when multiple exact matches exist");
}

// 9. Offline Reader progress persistence & Continue button helpers.
{
  const {
    formatShortChapterLabel,
    saveReadingProgress,
    getChapterReadingProgress,
    getSeriesReadingProgress,
    clearChapterReadingProgress,
    migrateSeriesReadingProgress,
    clearAllReadingProgress,
  } = await import("../src/reader/progress.js");

  assert.equal(formatShortChapterLabel("Chapter 1"), "Ch. 1");
  assert.equal(formatShortChapterLabel("Chapter 12.5"), "Ch. 12.5");
  assert.equal(formatShortChapterLabel("Episode 3"), "Ep. 3");
  assert.equal(formatShortChapterLabel("Prologue"), "Prologue");

  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  const series = {
    key: "mangafire.to::before you go extinct",
    chapters: [
      { id: "ch1", chapterLabel: "Chapter 1", pageCount: 37 },
      { id: "ch2", chapterLabel: "Chapter 2", pageCount: 24 },
    ],
  };

  assert.equal(getSeriesReadingProgress(series, mockStorage), null);

  saveReadingProgress(
    { seriesKey: series.key, chapterId: "ch1", pageIndex: 16, totalPages: 37 },
    mockStorage,
  );
  const chProg = getChapterReadingProgress("ch1", mockStorage);
  assert.equal(chProg?.pageIndex, 16);
  assert.equal(chProg?.totalPages, 37);

  const serProg = getSeriesReadingProgress(series, mockStorage);
  assert.equal(serProg?.chapter.id, "ch1");
  assert.equal(serProg?.pageIndex, 16);

  // Migrate progress on series rename.
  const nextKey = "mangafire.to::before you go extinct renamed";
  migrateSeriesReadingProgress(series.key, nextKey, mockStorage);
  assert.equal(getSeriesReadingProgress(series, mockStorage), null);
  assert.equal(
    getSeriesReadingProgress({ ...series, key: nextKey }, mockStorage)?.chapter.id,
    "ch1",
  );

  // Deleting chapter clears both chapter and series pointer.
  clearChapterReadingProgress("ch1", nextKey, mockStorage);
  assert.equal(getChapterReadingProgress("ch1", mockStorage), null);
  assert.equal(getSeriesReadingProgress({ ...series, key: nextKey }, mockStorage), null);

  saveReadingProgress(
    { seriesKey: nextKey, chapterId: "ch2", pageIndex: 5, totalPages: 24 },
    mockStorage,
  );
  clearAllReadingProgress(mockStorage);
  assert.equal(getChapterReadingProgress("ch2", mockStorage), null);
}

// 10. VIEW-aware Original vs Translated chapter mode: ID keying, IDB coexistence, legacy default,
// adjacent navigation, parseDataUrl, and downloader zero-OCR/translate raw-byte path.
{
  assert.equal(normalizeChapterMode("original"), "original");
  assert.equal(normalizeChapterMode("translated"), "translated");
  assert.equal(normalizeChapterMode(undefined), "translated");
  assert.equal(normalizeChapterMode("other"), "translated");

  const rawUrl = "https://EXAMPLE.com/manga/solo/ch-1/#page=3";
  const transId = buildChapterStorageId(rawUrl, "translated", "en");
  const baseId = stripChapterModeSuffix(transId);
  const origId = buildChapterStorageId(rawUrl, "original");
  assert.equal(transId, "https://example.com/manga/solo/ch-1::translated:en");
  assert.equal(origId, "https://example.com/manga/solo/ch-1::original");
  assert.equal(normalizeChapterId("https://EXAMPLE.com/manga/solo/ch-1/::original"), origId);
  assert.equal(buildChapterStorageId(origId, "original"), origId);
  assert.equal(buildChapterStorageId(origId, "translated", "en"), transId);
  assert.equal(stripChapterModeSuffix(origId), baseId);

  const parsedData = parseDataUrl("data:image/jpeg;base64,aGVsbG8=");
  assert.deepEqual(parsedData, { mimeType: "image/jpeg", base64: "aGVsbG8=" });
  assert.equal(parseDataUrl("https://cdn.example/page.jpg"), null);

  // Coexistence in IndexedDB + legacy record without mode defaults to "translated".
  const prevIndexedDb = globalThis.indexedDB;
  try {
    const dbs = new Map();
    const makeReq = () => ({ result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null });
    const fire = (fn, ev) => { if (typeof fn === "function") fn(ev); };
    globalThis.indexedDB = {
      open(name, version) {
        const req = makeReq();
        queueMicrotask(() => {
          let dbState = dbs.get(name);
          const isNew = !dbState;
          if (!dbState) {
            dbState = { version, stores: new Map() };
            dbs.set(name, dbState);
          }
          const db = {
            name,
            version,
            onclose: null,
            onversionchange: null,
            objectStoreNames: { contains: (s) => dbState.stores.has(s) },
            createObjectStore(sName, opts) {
              const storeState = { keyPath: opts.keyPath, data: new Map(), indexes: new Map() };
              dbState.stores.set(sName, storeState);
              return {
                createIndex(idxName, keyPath, idxOpts) {
                  storeState.indexes.set(idxName, { keyPath, opts: idxOpts });
                },
              };
            },
            transaction(_storeNames, mode) {
              const tx = { mode, error: null, oncomplete: null, onerror: null, onabort: null, _pending: 0, _doneScheduled: false };
              const maybeComplete = () => {
                if (tx._pending === 0 && !tx._doneScheduled) {
                  tx._doneScheduled = true;
                  queueMicrotask(() => fire(tx.oncomplete, {}));
                }
              };
              const wrapOp = (fn) => {
                const opReq = makeReq();
                tx._pending += 1;
                queueMicrotask(() => {
                  try {
                    opReq.result = fn();
                    fire(opReq.onsuccess, { target: opReq });
                  } catch (err) {
                    opReq.error = err;
                    tx.error = err;
                    fire(opReq.onerror, { target: opReq });
                  } finally {
                    tx._pending -= 1;
                    maybeComplete();
                  }
                });
                return opReq;
              };
              tx.objectStore = (sName) => {
                const storeState = dbState.stores.get(sName);
                return {
                  get: (k) => wrapOp(() => storeState.data.get(k)),
                  put: (val) => wrapOp(() => {
                    const k = val[storeState.keyPath];
                    storeState.data.set(k, val);
                    return k;
                  }),
                  delete: (k) => wrapOp(() => { storeState.data.delete(k); }),
                  clear: () => wrapOp(() => { storeState.data.clear(); }),
                  getAll: () => wrapOp(() => Array.from(storeState.data.values())),
                  index: (idxName) => {
                    const idx = storeState.indexes.get(idxName);
                    return {
                      getAll: (key) => wrapOp(() => Array.from(storeState.data.values()).filter((v) => v[idx.keyPath] === key)),
                      getAllKeys: (key) => wrapOp(() => Array.from(storeState.data.values()).filter((v) => v[idx.keyPath] === key).map((v) => v[storeState.keyPath])),
                    };
                  },
                };
              };
              queueMicrotask(maybeComplete);
              return tx;
            },
            close() { fire(db.onclose, {}); },
          };
          req.result = db;
          if (isNew) fire(req.onupgradeneeded, { target: req });
          fire(req.onsuccess, { target: req });
        });
        return req;
      },
    };

    const transRec = await saveChapterStart({
      id: transId,
      mode: "translated",
      title: "Solo Leveling",
      chapterLabel: "Chapter 1",
      sourceUrl: transId,
      fromLang: "ko",
      toLang: "en",
      pageCount: 1,
    });
    const transBytes = new Uint8Array([1, 2, 3, 4]);
    await saveChapterPage({
      chapterId: transId,
      pageIndex: 0,
      blob: new Blob([transBytes], { type: "image/webp" }),
    });
    await finalizeChapter(transId, { status: "complete", pageCount: 1 });

    const origRec = await saveChapterStart({
      id: transId,
      mode: "original",
      title: "Solo Leveling",
      chapterLabel: "Chapter 1",
      sourceUrl: transId,
      pageCount: 1,
    });
    const origBytes = new Uint8Array([9, 8, 7, 6, 5]);
    await saveChapterPage({
      chapterId: origRec.id,
      pageIndex: 0,
      blob: new Blob([origBytes], { type: "image/jpeg" }),
    });
    await finalizeChapter(origRec.id, { status: "complete", pageCount: 1 });

    assert.equal(transRec.id, transId);
    assert.equal(origRec.id, origId);
    assert.equal(origRec.sourceUrl, baseId);
    assert.equal(origRec.fromLang, "");
    assert.equal(origRec.toLang, "");

    // Simulate legacy record without mode field.
    const legacyDb = dbs.get("koma-offline-chapters");
    legacyDb.stores.get("chapters").data.set("https://example.com/manga/solo/ch-2", {
      id: "https://example.com/manga/solo/ch-2",
      title: "Solo Leveling",
      toLang: "en",
      chapterLabel: "Chapter 2",
      siteHost: "example.com",
      status: "complete",
      pageCount: 1,
      completedPages: 1,
      totalBytes: 100,
      updatedAt: Date.now(),
    });

    const loadedTrans = await getChapterWithPages(transId);
    const loadedOrig = await getChapterWithPages(origId);
    const loadedLegacy = await getChapter("https://example.com/manga/solo/ch-2");
    assert.equal(loadedTrans.chapter.mode, "translated");
    assert.equal(loadedOrig.chapter.mode, "original");
    assert.equal(loadedLegacy.mode, "translated");
    assert.deepEqual(new Uint8Array(await loadedTrans.pages[0].blob.arrayBuffer()), transBytes);
    assert.deepEqual(new Uint8Array(await loadedOrig.pages[0].blob.arrayBuffer()), origBytes);

    const all = await listChapters();
    assert.equal(all.length, 3);
    const adjTrans = findAdjacentChapters(all, transId);
    assert.equal(adjTrans.prevChapter, null);
    assert.equal(adjTrans.nextChapter?.id, "https://example.com/manga/solo/ch-2");
    const adjOrig = findAdjacentChapters(all, origId);
    assert.equal(adjOrig.prevChapter, null);
    assert.equal(adjOrig.nextChapter, null);
    const editions = [loadedTrans.chapter, loadedOrig.chapter];
    const malay = { ...loadedTrans.chapter, id: buildChapterStorageId(baseId, "translated", "ms"), toLang: "ms" };
    assert.deepEqual(chaptersForReading([...editions, malay], "translated", "ms"), [malay]);
    assert.equal(findAdjacentChapters([...all, malay], malay.id).total, 1);
    assert.deepEqual(chaptersForReading(editions, "original"), [loadedOrig.chapter]);
    assert.deepEqual(chaptersForReading(editions, "translated"), [loadedTrans.chapter]);
    assert.deepEqual(chaptersForReading([loadedTrans.chapter], "original"), []);
    assert.deepEqual(chaptersForReading(editions, null), editions);
    assert.equal(await deleteChapter(transId, { incompleteOnly: true }), false);
    await finalizeChapter(origId, { status: "partial", pageCount: 2 });
    assert.equal(await deleteChapter(origId, { incompleteOnly: true }), true);
    assert.equal(await getChapter(origId), null);
    assert.equal((await getChapterWithPages(transId)).pages.length, 1);
    assert.equal(legacyDb.stores.get("pages").data.size, 1);
  } finally {
    globalThis.indexedDB = prevIndexedDb;
  }

  // Verify createChapterDownloader in "original" mode skips OCR/translate/inpaint and preserves raw bytes.
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevChrome = globalThis.chrome;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevNode = globalThis.Node;
  try {
    const rawBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const rawBase64 = Buffer.from(rawBytes).toString("base64");
    const sentMessages = [];
    const mockImg = {
      tagName: "IMG",
      isConnected: true,
      complete: true,
      naturalWidth: 900,
      naturalHeight: 1300,
      currentSrc: "https://cdn.example/raw-p1.jpg",
      src: "https://cdn.example/raw-p1.jpg",
      classList: { contains: () => false },
      parentElement: null,
      offsetParent: {},
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 900, height: 1300 }),
      getAttribute: (name) => (name === "src" ? "https://cdn.example/raw-p1.jpg" : ""),
      hasAttribute: (name) => name === "src",
      compareDocumentPosition: () => 0,
      closest: () => null,
    };

    const qsa = (sel) => (sel === "img" ? [mockImg] : []);
    globalThis.location = new URL("https://example.com/manga/raw-test/chapter-5");
    const mockGetComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", overflowY: "visible" });
    globalThis.getComputedStyle = mockGetComputedStyle;
    globalThis.Node = { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 };
    globalThis.window = {
      innerWidth: 1280,
      innerHeight: 900,
      scrollX: 0,
      scrollY: 0,
      scrollTo: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      getComputedStyle: mockGetComputedStyle,
    };
    globalThis.document = {
      title: "Raw Test Chapter 5",
      body: { scrollHeight: 1300, querySelector: () => null, querySelectorAll: qsa },
      scrollingElement: { scrollHeight: 1300 },
      documentElement: { scrollHeight: 1300, querySelector: () => null, querySelectorAll: qsa },
      querySelector: () => null,
      querySelectorAll: qsa,
      fonts: { ready: Promise.resolve() },
    };
    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sentMessages.push(msg);
          if (msg.type === MESSAGE.FETCH_IMAGE) {
            cb({ ok: true, dataUrl: `data:image/jpeg;base64,${rawBase64}` });
          } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_START) {
            cb({ ok: true, chapter: { ...msg.payload, completedPages: 0, totalBytes: 0 } });
          } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
            cb({ ok: true, chapter: { completedPages: 1, totalBytes: rawBytes.length }, stats: { chapterCount: 1, totalBytes: rawBytes.length } });
          } else if (msg.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
            cb({
              ok: true,
              chapter: { id: msg.payload.chapterId, mode: "original", status: "complete", pageCount: 1, completedPages: 1, totalBytes: rawBytes.length },
              savedIndices: [0],
              stats: { chapterCount: 1, totalBytes: rawBytes.length },
            });
          } else if (msg.type === MESSAGE.FETCH_MANGA_COVER) {
            cb({ ok: true, found: false });
          } else {
            cb({ ok: true });
          }
        },
      },
    };

    const states = [];
    const downloader = createChapterDownloader({
      getSettings: async () => {
        throw new Error("Original mode should not read translation settings");
      },
      getOverlays: () => new Map(),
      getInFlightPromises: () => new Map(),
      getChapterContext: () => [],
      setChapterContext: () => {},
      getViewMode: () => "original",
      buildPunchedInpaintCanvas: () => { throw new Error("Original mode must not build inpaint canvas"); },
      fetchCleanBaseImage: async () => { throw new Error("Original mode must prefer raw FETCH_IMAGE bytes"); },
      loadImageElement: async () => { throw new Error("Original mode does not require image decoding when dims are known"); },
      isRateLimitError: () => false,
      onStateChange: (st) => states.push(st),
    });

    const result = await downloader.startDownload({ resume: false, silentUnload: true });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.mode, "original");
    assert.equal(result.completedPages, 1);

    const msgTypes = sentMessages.map((m) => m.type);
    assert.equal(msgTypes.includes(MESSAGE.OFFSCREEN_OCR), false, "Must skip OCR");
    assert.equal(msgTypes.includes(MESSAGE.OFFSCREEN_INPAINT_REFINE), false, "Must skip inpaint refine");
    assert.equal(msgTypes.includes(MESSAGE.BYOK_TRANSLATE), false, "Must skip BYOK translate");
    assert.equal(msgTypes.includes(MESSAGE.TRANSLATE_FETCH), false, "Must skip translate fetch");

    const startMsg = sentMessages.find((m) => m.type === MESSAGE.CHAPTER_DB_SAVE_START);
    assert.equal(startMsg.payload.id, "https://example.com/manga/raw-test/chapter-5::original");
    assert.equal(startMsg.payload.mode, "original");
    const savePageMsg = sentMessages.find((m) => m.type === MESSAGE.CHAPTER_DB_SAVE_PAGE);
    assert.equal(savePageMsg.payload.chapterId, "https://example.com/manga/raw-test/chapter-5::original");
    assert.equal(savePageMsg.payload.mimeType, "image/jpeg");
    assert.equal(savePageMsg.payload.blobBase64, rawBase64);
    assert.equal(savePageMsg.payload.width, 900);
    assert.equal(savePageMsg.payload.height, 1300);
    assert.equal(states.at(-1)?.mode, "original");

    // A partial from before manifest support can resume from the current DOM.
    const images = Array.from({ length: 52 }, (_, i) => ({
      ...mockImg,
      src: `https://cdn.example/page-${i + 1}.jpg`,
      currentSrc: `https://cdn.example/page-${i + 1}.jpg`,
      getAttribute: (name) => name === "src" ? `https://cdn.example/page-${i + 1}.jpg` : "",
      getBoundingClientRect: () => ({ top: i * 1300, left: 0, width: 900, height: 1300 }),
    }));
    globalThis.document.querySelectorAll = (sel) => sel === "img" ? images : [];
    globalThis.document.body.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.documentElement.querySelectorAll = globalThis.document.querySelectorAll;
    let scrolls = 0;
    globalThis.window.scrollTo = () => { scrolls++; };
    const saved = Array.from({ length: 31 }, (_, i) => i);
    const originalSend = globalThis.chrome.runtime.sendMessage;
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
        cb({ ok: true, chapter: { pageCount: 52, completedPages: saved.length }, savedIndices: [...saved] });
      } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
        saved.push(msg.payload.pageIndex);
        cb({ ok: true, chapter: { completedPages: saved.length } });
      } else originalSend(msg, cb);
    };
    const phases = [];
    const resumed = await downloader.startDownload({
      resume: true, silentUnload: true, onProgress: (p) => phases.push(p.phase),
    });
    assert.equal(resumed.ok, true, resumed.error);
    assert.equal(scrolls, 0);
    assert.ok(!phases.includes("scanning"));
    assert.deepEqual(saved, Array.from({ length: 52 }, (_, i) => i));

    // 63/65 saved, reader exposes 64 slots. Save the known missing page now,
    // then resume the last page even if only that slot has mounted.
    const urls = Array.from({ length: 65 }, (_, i) => `https://cdn.example/page-${i + 1}.jpg`);
    const slots = urls.map((url, i) => ({
      ...mockImg, src: url, currentSrc: url,
      getAttribute: (key) => key === "src" ? url : "",
      closest: (selector) => selector === "[data-page]" ? { getAttribute: () => String(i + 1) } : null,
      getBoundingClientRect: () => ({ top: i * 1300, left: 0, width: 900, height: 1300 }),
    }));
    images.splice(0, images.length, ...slots.slice(0, 64));
    saved.splice(0, saved.length, ...Array.from({ length: 63 }, (_, i) => i));
    let resumeManifest = { pageUrls: urls };
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
        cb({ ok: true, chapter: { pageCount: 65, completedPages: saved.length },
          savedIndices: [...saved], resumeManifest });
      } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
        saved.push(msg.payload.pageIndex);
        cb({ ok: true, chapter: { completedPages: saved.length } });
      } else originalSend(msg, cb);
    };
    const retry = (overrideMeta) => downloader.startDownload({
      overrideMeta,
      resume: true, silentUnload: true, onProgress: (p) => phases.push(p.phase),
    });
    assert.equal((await retry()).ok, true);
    assert.deepEqual(saved.slice(63), [63, 64]);
    assert.equal(scrolls, 0);
    resumeManifest = null;
    saved.pop();
    saved.pop();
    const partial = await retry();
    assert.equal(partial.ok, false);
    assert.equal(partial.status, "partial");
    assert.match(partial.error, /65/);
    assert.deepEqual(saved.slice(63), [63]);
    images.splice(0, images.length, slots[64]);
    assert.equal((await retry()).ok, true);
    assert.equal(saved.at(-1), 64);
    assert.ok(!phases.includes("scanning"));

    // Live MangaFire exposes all 65 controls but only a few mounted images.
    globalThis.location = new URL("https://mangafire.to/title/17njv-suiheisen-no-nella/chapter/od099p1");
    saved.splice(0, saved.length, ...Array.from({ length: 65 }, (_, i) => i).filter(i => i !== 63));
    const clicks = [];
    const buttons = slots.map((_, i) => ({
      getAttribute: () => `Page ${i + 1} of 65`,
      click: () => clicks.push(i + 1),
    }));
    globalThis.document.querySelectorAll = (selector) =>
      selector === "button.reader-progress__segment" ? buttons : [];
    globalThis.document.querySelector = (selector) => {
      if (selector === 'button.reader-progress__segment[aria-label="Page 64 of 65"]') return buttons[63];
      if (selector === 'img.reader-page__image[alt="Page 64"]' && clicks.length) return slots[63];
      return null;
    };
    assert.equal((await retry()).ok, true);
    assert.deepEqual(clicks, [64]);
    assert.equal(saved.at(-1), 63);
    assert.ok(!phases.includes("scanning"));

    // Resume with a gap. Fetch the next missing page before committing this
    // one, without fetching page 64 again or navigating the reader.
    const sendResume = globalThis.chrome.runtime.sendMessage;
    const events = [];
    globalThis.document.querySelector = selector => {
      const number = selector.match(/alt="Page (\d+)"/)?.[1];
      return number ? slots[Number(number) - 1] : null;
    };
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === MESSAGE.FETCH_IMAGE) {
        const index = urls.indexOf(msg.payload.imageUrl);
        events.push("fetch:" + index);
        if (index === 62) return setTimeout(() => originalSend(msg, cb), 135);
      }
      if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) events.push("save:" + msg.payload.pageIndex);
      sendResume(msg, cb);
    };
    saved.splice(0, saved.length, ...Array.from({ length: 65 }, (_, i) => i).filter(i => i !== 62 && i !== 64));
    const prefetched = await retry();
    assert.equal(prefetched.ok, true, prefetched.error);
    assert.deepEqual(events, ["fetch:62", "fetch:64", "save:62", "save:64"]);
    assert.deepEqual(clicks, [64]);
    assert.equal(prefetched.profile.prefetchHits, 1);
    assert.equal(prefetched.profile.prefetchRequests, 1);
    assert.equal(prefetched.profile.pace ?? 0, 0);

    // Reproduce a numbered batch with 403s from the proxy and failed reader
    // fetches. Skip the retry delays without changing the retry decisions.
    const realFetch = globalThis.fetch;
    const realTimeout = globalThis.setTimeout;
    const requests = [];
    const statuses = new Map();
    try {
      globalThis.chrome.i18n = { getUILanguage: () => "en" };
      globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
      globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms >= 1500 ? 0 : ms, ...args);
      globalThis.chrome.runtime.sendMessage = (msg, cb) => {
        if (msg.type === MESSAGE.FETCH_IMAGE) {
          const page = urls.indexOf(msg.payload.imageUrl) + 1;
          requests.push(page);
          const status = statuses.get(page) ?? 403;
          if (status !== 200) return cb({ ok: false, error: `Image fetch HTTP ${status}`, imageFailure: "gnHttp" + status });
        }
        sendResume(msg, cb);
      };
      saved.length = 0;
      const translated = createChapterDownloader({
        getSettings: async () => ({}), getInFlightPromises: () => new Map(), getOverlays: () => new Map(),
      });
      const denied = await translated.startDownload({ resume: true, silentUnload: true });
      assert.equal(denied.errorCode, BATCH_ERROR_CODE.IMAGE_FORBIDDEN, denied.error);
      assert.match(denied.error, /HTTP 403/);
      assert.deepEqual(denied.deferredPages, [1, 2, 3]);
      assert.deepEqual(requests, [1, 1, 1, 2, 2, 2, 3, 3, 3]);
      assert.equal(denied.profile.gtImageRetries, 6);
      assert.equal(denied.completedPages, 0);

      // A save and a different failure each break the streak. Resume only
      // missing pages, trying untouched slots before the deferred ones.
      saved.push(...Array.from({ length: 54 }, (_, i) => i));
      statuses.set(57, 200);
      statuses.set(60, 503);
      requests.length = 0;
      const blocked = await retry();
      assert.equal(blocked.errorCode, BATCH_ERROR_CODE.IMAGE_FORBIDDEN, blocked.error);
      assert.equal(blocked.status, "partial");
      assert.equal(blocked.recoveryPage, 61);
      assert.equal(blocked.completedPages, 55);
      assert.deepEqual(blocked.deferredPages, [55, 56, 58, 59, 60, 61, 62, 63]);
      assert.equal(requests.at(-1), 63);
      assert.equal(saved.at(-1), 56);
      globalThis.chrome.runtime.sendMessage = sendResume;
      const restored = await retry({ deferredPages: blocked.deferredPages });
      assert.equal(restored.ok, true, restored.error);
      assert.deepEqual(saved.slice(55), [63, 64, 54, 55, 57, 58, 59, 60, 61, 62]);
    } finally {
      globalThis.fetch = realFetch;
      globalThis.setTimeout = realTimeout;
    }
    globalThis.chrome.runtime.sendMessage = sendResume;
    saved.splice(0, saved.length, 0, 1);
    globalThis.document.querySelector = () => null;
    const stalled = await retry();
    assert.equal(stalled.status, "partial");
    assert.match(stalled.error, /Reader stalled on pages 3, 4/);
    assert.equal(stalled.errorCode, "READER_STALLED");
    assert.deepEqual(stalled.deferredPages, [3, 4]);
    assert.equal(stalled.recoveryPage, 3);
    assert.ok(phases.includes("verifying"));
    const nextPass = await retry({deferredPages: stalled.deferredPages});
    assert.deepEqual(nextPass.deferredPages, [5, 6]);
    assert.deepEqual(saved, [0, 1]);

    // Foreground MangaFire resume (silentUnload: false, visible tab) must use numbered
    // page loading instead of tail-scanning and failing with "Reader found only X/Y pages".
    globalThis.location = new URL("https://mangafire.to/title/3xklr-mikotohako/chapter/2xdk3ep");
    globalThis.document.hidden = false;
    const mfTotal = 73;
    const mfSlots = Array.from({ length: mfTotal }, (_, i) => {
      const url = `https://cdn.mangafire.test/page-${i + 1}.jpg`;
      return {
        ...mockImg,
        src: url,
        currentSrc: url,
        getAttribute: (key) => (key === "src" ? url : ""),
        closest: () => null,
        getBoundingClientRect: () => ({ top: i * 1300, left: 0, width: 900, height: 1300 }),
      };
    });
    saved.splice(
      0,
      saved.length,
      ...Array.from({ length: mfTotal }, (_, i) => i).filter((i) => i < 27 || i >= 32),
    );
    const mfMounted = new Set([0, 1, 2]);
    const mfClicks = [];
    const mfButtons = mfSlots.map((_, i) => ({
      getAttribute: (attr) => (attr === "aria-label" ? `Page ${i + 1} of ${mfTotal}` : ""),
      click: () => {
        mfClicks.push(i + 1);
        mfMounted.clear();
        mfMounted.add(i);
      },
    }));
    const mfPhases = [];
    globalThis.document.querySelectorAll = (selector) => {
      if (selector === "button.reader-progress__segment") return mfButtons;
      if (selector === "img") return [...mfMounted].map((i) => mfSlots[i]);
      return [];
    };
    globalThis.document.body.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.documentElement.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.querySelector = (selector) => {
      const segMatch = /^button\.reader-progress__segment\[aria-label="Page (\d+) of 73"\]$/.exec(selector);
      if (segMatch) return mfButtons[Number(segMatch[1]) - 1] || null;
      const imgMatch = /^img\.reader-page__image\[alt="Page (\d+)"\]$/.exec(selector);
      if (imgMatch) {
        const idx = Number(imgMatch[1]) - 1;
        return mfMounted.has(idx) ? mfSlots[idx] : null;
      }
      return null;
    };
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
        cb({
          ok: true,
          chapter: { pageCount: mfTotal, completedPages: saved.length },
          savedIndices: [...saved],
          resumeManifest: { pageUrls: Array(mfTotal).fill("") },
        });
      } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
        saved.push(msg.payload.pageIndex);
        cb({ ok: true, chapter: { completedPages: saved.length } });
      } else originalSend(msg, cb);
    };
    const fgResumed = await downloader.startDownload({
      resume: true,
      silentUnload: false,
      onProgress: (p) => mfPhases.push(p.phase),
    });
    assert.equal(fgResumed.ok, true, fgResumed.error);
    assert.equal(saved.length, mfTotal);
    assert.deepEqual([...saved].sort((a, b) => a - b), Array.from({ length: mfTotal }, (_, i) => i));
    assert.deepEqual(mfClicks, [28, 29, 30, 31, 32], "Must resume directly at missing pages without rescanning saved pages");
    assert.ok(!mfPhases.includes("scanning"), "Foreground MangaFire resume must skip scanning");

    // Foreground MangaFire long-strip resume via .reader-page[data-index] even without progress bar buttons.
    saved.splice(0, saved.length, ...Array.from({ length: 71 }, (_, i) => i));
    mfMounted.clear();
    mfMounted.add(0);
    const scrolledIndices = [];
    const stripSlots = mfSlots.map((_, i) => ({
      isConnected: true,
      parentElement: null,
      getAttribute: (attr) => (attr === "data-index" ? String(i) : ""),
      scrollIntoView: () => {
        scrolledIndices.push(i);
        mfMounted.clear();
        mfMounted.add(i);
      },
      querySelector: () => null,
    }));
    globalThis.document.querySelectorAll = (selector) => {
      if (selector === ".reader-page[data-index]") return stripSlots;
      if (selector === "img") return [...mfMounted].map((i) => mfSlots[i]);
      return [];
    };
    globalThis.document.body.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.documentElement.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.querySelector = (selector) => {
      const slotMatch = /^\.reader-page\[data-index="(\d+)"\]$/.exec(selector);
      if (slotMatch) return stripSlots[Number(slotMatch[1])] || null;
      const imgMatch = /^img\.reader-page__image\[alt="Page (\d+)"\]$/.exec(selector);
      if (imgMatch) {
        const idx = Number(imgMatch[1]) - 1;
        return mfMounted.has(idx) ? mfSlots[idx] : null;
      }
      return null;
    };
    const fgStripResumed = await downloader.startDownload({ resume: true, silentUnload: false });
    assert.equal(fgStripResumed.ok, true, fgStripResumed.error);
    assert.deepEqual(scrolledIndices, [71, 72]);
    assert.equal(saved.length, mfTotal);

    // Non-MangaFire virtualized reader: if a resume tail-sweep skips unmounted pages above the
    // resume offset, discoverAllChapterTargets must fall back to a clean full top-to-bottom sweep
    // instead of failing with "Reader found only X/Y pages".
    globalThis.location = new URL("https://virtual-reader.example/series/ch-9");
    const virtTotal = 10;
    const virtPageHeight = 1000;
    const virtDocHeight = virtTotal * virtPageHeight;
    let virtScrollY = 0;
    const virtPages = Array.from({ length: virtTotal }, (_, i) => {
      const url = `https://cdn.virtual.example/p-${i + 1}.jpg`;
      return {
        ...mockImg,
        src: url,
        currentSrc: url,
        getAttribute: (key) => (key === "src" ? url : ""),
        closest: () => null,
        getBoundingClientRect: () => ({
          top: i * virtPageHeight - virtScrollY,
          left: 0,
          width: 900,
          height: virtPageHeight,
        }),
      };
    });
    const visibleVirtPages = () => {
      const centerIdx = Math.round(virtScrollY / virtPageHeight);
      return virtPages.filter((_, i) => Math.abs(i - centerIdx) <= 1);
    };
    globalThis.window.scrollY = 0;
    globalThis.window.innerHeight = 900;
    globalThis.window.scrollTo = (_x, y) => {
      virtScrollY = Math.max(0, Math.min(virtDocHeight - 900, y));
      globalThis.window.scrollY = virtScrollY;
    };
    globalThis.document.body.scrollHeight = virtDocHeight;
    globalThis.document.scrollingElement.scrollHeight = virtDocHeight;
    globalThis.document.documentElement.scrollHeight = virtDocHeight;
    globalThis.document.querySelector = () => null;
    globalThis.document.querySelectorAll = (selector) => (selector === "img" ? visibleVirtPages() : []);
    globalThis.document.body.querySelectorAll = globalThis.document.querySelectorAll;
    globalThis.document.documentElement.querySelectorAll = globalThis.document.querySelectorAll;
    saved.splice(0, saved.length, 0, 1, 2, 3, 4, 5);
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
        cb({
          ok: true,
          chapter: { pageCount: virtTotal, completedPages: saved.length },
          savedIndices: [...saved],
          resumeManifest: null,
        });
      } else if (msg.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
        saved.push(msg.payload.pageIndex);
        cb({ ok: true, chapter: { completedPages: saved.length } });
      } else originalSend(msg, cb);
    };
    const virtResumed = await downloader.startDownload({ resume: true, silentUnload: false });
    assert.equal(virtResumed.ok, true, virtResumed.error);
    assert.deepEqual(saved, Array.from({ length: virtTotal }, (_, i) => i));
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.chrome = prevChrome;
    globalThis.getComputedStyle = prevGetComputedStyle;
    globalThis.Node = prevNode;
  }
}

// Non-numbered workers use the missing page index and the discovered URL.
// Recycled slots, overlays, non-images and ambiguous sources are not safe.
{
  const previous = globalThis.location;
  try {
    globalThis.location = { href: "https://reader.test/ch/1", origin: "https://reader.test" };
    const url = "https://reader.test/page-4.png";
    const lazyUrl = "https://cdn.test/page-2.png";
    const slot = { index: "3", getAttribute(name) { return name === "data-index" ? this.index : null; } };
    const el = { complete: true, isConnected: true, naturalWidth: 800, naturalHeight: 1300,
      currentSrc: url, closest: () => slot };
    const lazy = { isConnected: true, getAttribute: name => name === "data-src" ? lazyUrl : null };
    const targets = [null, { kind: "img", url: lazyUrl, el: lazy }, { kind: "canvas", el: {} }, { kind: "img", el, url }];
    const overlays = new Map(), active = new Map();
    const probe = (list = targets) => createDiscoveredImageProbe(list, () => overlays, () => active);
    const select = probe();
    assert.equal(select(0), "missSkipped");
    assert.equal(select(2), "missCanvas");
    assert.equal(select(3, url), "missStale");
    assert.equal(probe([...targets, { kind: "img", url, el: null }])(3), "missStale");
    assert.equal(probe([...targets, { kind: "img", url: url + "?new", el }])(3), "missStale");
    const loaded = select(3, lazyUrl);
    assert.equal(loaded.direct, el);
    assert.equal(loaded.valid(), true);
    for (const [obj, key, value] of [
      [slot, "index", "1"], [el, "currentSrc", url + "?new"], [el, "isConnected", false],
      [el, "naturalWidth", 900], [targets, 3, { ...targets[3] }], [location, "href", location.href + "/other"],
    ]) {
      const saved = obj[key];
      obj[key] = value;
      assert.equal(loaded.valid(), false, key);
      obj[key] = saved;
    }
    for (const map of [overlays, active]) {
      map.set(el, {});
      assert.equal(loaded.valid(), false);
      assert.equal(select(3), "missStale");
      map.clear();
    }
    const pending = select(1);
    assert.equal(pending.url, lazyUrl);
    assert.equal(pending.direct, null);
    assert.equal(pending.valid(), true);
    lazy.getAttribute = () => null;
    assert.equal(pending.valid(), false);
    assert.equal(loaded.valid(), true);
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location = previous;
  }
}

// Google can decode during LaMa, including when translation ends first.
// OCR remains single-slot, and both stale results and failed attempts fall back.
{
  const controller = new AbortController();
  const profile = {};
  const entry = { index: 3, url: "p4", result: Promise.resolve({ dataUrl: "bytes" }) };
  const events = [];
  let fail = false;
  let release;
  const lama = new Promise(resolve => { release = resolve; });
  const pipeline = createGoogleOcrPipeline({
    signal: controller.signal, profile, peek: () => entry,
    decode: async data => { events.push("decode"); return data; },
    recognize: async (data, url, timings) => {
      events.push("ocr");
      assert.equal(data, "bytes");
      assert.equal(url, "p4");
      if (fail) throw new Error("Mock OCR failure");
      timings.ocr = 5;
      return { ocr: { bubbles: [] } };
    },
    refine: () => null,
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  pipeline.start(lama);
  pipeline.start(lama);
  await tick();
  assert.deepEqual(events, ["decode"]);
  const next = pipeline.take(3, "p4");
  release();
  assert.deepEqual((await next).ocr.bubbles, []);
  assert.deepEqual(events, ["decode", "ocr"]);
  assert.equal(profile.googleStarted, 1);
  assert.equal(await pipeline.take(3, "p4"), null);
  pipeline.start(null);
  assert.equal(await pipeline.take(3, "changed"), null);
  pipeline.start(null);
  assert.equal(await pipeline.take(4, "p4"), null);
  pipeline.start(null);
  await pipeline.drain();
  assert.equal(await pipeline.take(3, "p4"), null);
  fail = true;
  pipeline.start(null);
  assert.equal(await pipeline.take(3, "p4"), null);
  assert.equal(profile.googleFailures, 1);
  fail = false;
  pipeline.start(null);
  assert.ok(await pipeline.take(3, "p4"));
  fail = true;
  for (let i = 0; i < 4; i++) {
    pipeline.start(null);
    assert.equal(await pipeline.take(3, "p4"), null);
  }
  assert.equal(profile.googleFailures, 4);
  const cancelled = createGoogleOcrPipeline({
    signal: controller.signal, profile, peek: () => entry,
    decode: async () => controller.abort(),
    recognize: async () => assert.fail("OCR after cancellation"),
  });
  cancelled.start(null);
  assert.equal(await cancelled.take(3, "p4"), null);
  assert.equal(profile.googleFailures, 4);
}

// A Google job can release one OCR on submission of its last crop. Fallback
// paths with no submitted inference must still release the waiting page.
{
  const skipped = createGoogleLamaWindow();
  skipped.settled();
  await skipped.ready;
  skipped.observeOcr(performance.now());
  assert.equal(skipped.hadOverlap, false);
  assert.equal(skipped.overlap(0, performance.now()), 0);
  const window = createGoogleLamaWindow();
  const start = performance.now();
  let ready = false;
  window.ready.then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false);
  window.submitted();
  await window.ready;
  assert.equal(ready, true);
  const during = performance.now();
  assert.equal(window.overlap(during, during + 5), 5);
  window.settled();
  const after = performance.now();
  assert.equal(window.overlap(after, after + 10), 0);
  assert.ok(window.overlap(start, after) <= after - start);
}

{
  const profile = {};
  const calls = [];
  const entry = { index: 1, url: "next", result: Promise.resolve({ dataUrl: "bytes" }) };
  const pipeline = createGoogleOcrPipeline({
    profile, signal: new AbortController().signal, peek: () => entry,
    decode: async value => value,
    recognize: async (_, url, timings, id) => {
      calls.push(id);
      if (id === "broken") throw new Error("Concurrent OCR failed");
      timings.ocr = 100;
      return { ocr: id ? { googleConcurrency: { wait: 10, overlap: 75 } } : {} };
    },
    refine: () => null,
  });
  let done;
  const lama = new Promise(r => { done = r; });
  pipeline.start(lama, "first");
  pipeline.start(lama, "duplicate");
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, ["first"]);
  done();
  assert.ok(await pipeline.take(1, "next"));
  assert.equal(profile.googleLamaOverlap, 75);
  assert.equal(profile.googleGateWait, 10);
  assert.equal(profile.googleConcurrentPages, 1);
  pipeline.start(lama, "broken");
  assert.equal(await pipeline.take(1, "next"), null);
  assert.equal(profile.googleSerial, 1);
  const retry = new Promise(r => { done = r; });
  pipeline.start(retry, "serial");
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, ["first", "broken"]);
  done();
  assert.ok(await pipeline.take(1, "next"));
  assert.deepEqual(calls, ["first", "broken", undefined]);
  assert.equal(profile.googleCandidates, 2);
  assert.equal(profile.gtPrepFailed, 1);
  const stats = {};
  const empty = createGoogleOcrPipeline({
    profile: stats, signal: new AbortController().signal, peek: () => entry,
    decode: async value => value, recognize: async () => ({ ocr: {} }), refine: () => null,
  });
  const info = {};
  empty.start(lama, "empty", info);
  info.miss = "gtEmptyMask";
  await empty.take(1, "next");
  await empty.drain();
  assert.equal(stats.gtEmptyMask, 1);
  empty.start(lama, "late", { miss: "gtLamaEnded" });
  await empty.drain();
  assert.equal(stats.gtLamaEnded, 1);
}

// Only a prefetched page can enter OCR, after the previous LaMa and before
// translation completes. Do not let failed speculative work reject the translation.
{
  const controller = new AbortController();
  const profile = {};
  const entry = { index: 4, url: "page5", result: Promise.resolve({ dataUrl: "image5" }) };
  let calls = 0;
  let releaseRefinement;
  const refinement = new Promise(resolve => { releaseRefinement = resolve; });
  let fail = false;
  const pipeline = createLlmOcrPipeline({
    profile, signal: controller.signal, peek: () => entry,
    prepare: async (data, url, timings) => {
      calls++;
      if (fail) throw new Error("OCR unavailable");
      timings.ocr = 1;
      return { data, url, refinePromise: Promise.resolve() };
    },
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const translated = await pipeline.translate(refinement, async () => {
    await tick();
    assert.equal(calls, 0);
    releaseRefinement();
    await tick();
    assert.equal(calls, 1);
    return "translation";
  });
  assert.equal(translated, "translation");
  assert.equal(profile.ocrOverlap, 1);
  assert.equal((await pipeline.take(4, "page5")).data, "image5");
  assert.equal(await pipeline.take(4, "page5"), null);
  const stale = {};
  await pipeline.translate(null, tick, stale);
  assert.equal(await pipeline.take(4, "updated-url"), null);
  assert.equal(stale.reason, "missStale");
  await pipeline.translate(null, tick);
  assert.equal(await pipeline.take(6, "page5"), null);
  fail = true;
  const failed = {};
  await pipeline.translate(null, tick, failed);
  assert.equal(await pipeline.take(4, "page5"), null);
  assert.equal(failed.reason, "missFailure");
  assert.equal(profile.pipelineFailures, 1);
  fail = false;
  await pipeline.translate(null, tick);
  assert.equal((await pipeline.take(4, "page5")).data, "image5");
  await pipeline.translate(null, tick);
  await pipeline.suspend();
  await pipeline.suspend();
  assert.equal(await pipeline.take(4, "page5"), null);
  const retry = {};
  await pipeline.translate(null, tick, retry);
  assert.equal(retry.reason, "missRetry");
  pipeline.resume();
  pipeline.resume();
  assert.equal(profile.suspensions, 1);
  assert.equal(profile.recoveries, 1);
  await pipeline.translate(null, tick);
  assert.equal((await pipeline.take(4, "page5")).data, "image5");
  fail = true;
  for (let i = 0; i < 3; i++) {
    await pipeline.translate(null, tick);
    assert.equal(await pipeline.take(4, "page5"), null);
    assert.equal(profile.pipelineTrips || 0, i === 2 ? 1 : 0);
  }
  pipeline.resume();
  const disabled = {};
  await pipeline.translate(null, tick, disabled);
  assert.equal(disabled.reason, "missDisabled");
  assert.equal(calls, 10);
  const cancelled = createLlmOcrPipeline({
    profile, signal: controller.signal, peek: () => entry, prepare: () => { calls++; },
  });
  await cancelled.translate(null, async () => controller.abort());
  assert.equal(await cancelled.take(4, "page5"), null);
  assert.equal(calls, 10);
}

// Distinguish blockers at translation completion even when both resolve later.
for (const reason of ["missImage", "missLama", "missBoth", "missFetch", "missUnmounted", "missEarly"]) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const image = { dataUrl: "image" };
  const entry = {
    index: 1, url: "p2",
    result: ["missImage", "missBoth"].includes(reason) ? gate.then(() => image)
      : Promise.resolve(reason === "missFetch" ? { error: new Error("403") } : image),
  };
  const pipeline = createLlmOcrPipeline({
    signal: new AbortController().signal, profile: {},
    peek: () => reason === "missUnmounted" ? null : entry,
    prepare: () => assert.fail("Should not start OCR after the translation window"),
  });
  const transition = { prefetch: "missUnmounted" };
  const lama = ["missLama", "missBoth"].includes(reason) ? gate : null;
  const translate = reason === "missEarly" ? () => "done" : () => new Promise(resolve => setImmediate(resolve));
  await pipeline.translate(lama, translate, transition);
  release();
  assert.equal(await pipeline.take(1, "p2"), null);
  assert.equal(transition.reason, reason);
}

// A late image must use the existing one-page slot without extending the LLM
// request, starting OCR before LaMa, or leaving an observer across retries.
{
  const savedObserver = globalThis.MutationObserver;
  const savedDocument = globalThis.document;
  let notify, observing;
  globalThis.document = { documentElement: {} };
  globalThis.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe() { observing = true; }
    disconnect() { observing = false; }
  };
  try {
    for (const scenario of ["late", "absent", "retry", "abort", "lateDecode", "error"]) {
      const controller = new AbortController();
      let entry, mounted = false, requests = 0, preparations = 0, release;
      const gate = new Promise(resolve => { release = resolve; });
      const transition = { prefetch: "missUnmounted" };
      const pipeline = createLlmOcrPipeline({
        profile: {}, signal: controller.signal, peek: () => entry,
        prepare: async (data, url, timings, canStart) => {
          if (scenario === "lateDecode") await gate;
          if (!canStart()) return null;
          preparations++;
          timings.ocr = 1;
          return { data };
        },
      });
      const probe = () => {
        if (!mounted) return;
        requests++;
        entry = { index: 3, url: "p4", result: Promise.resolve({ dataUrl: "bytes" }) };
      };
      const task = pipeline.translate(scenario === "late" ? gate : null, async () => {
        assert.equal(observing, true);
        if (scenario === "abort") controller.abort();
        if (scenario === "retry") pipeline.stopReaderWatch();
        if (scenario === "error") throw new Error("mock LLM failed");
        if (scenario !== "absent") mounted = true;
        notify();
        notify();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(preparations, 0);
        if (scenario === "late") {
          release();
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(preparations, 1);
        }
        return "translated";
      }, transition, probe);
      if (scenario === "error") await assert.rejects(task, /mock LLM failed/);
      else assert.equal(await task, "translated");
      assert.equal(observing, false);
      release();
      mounted = true;
      notify();
      const page = await pipeline.take(3, "p4");
      assert.equal(requests, ["late", "lateDecode"].includes(scenario) ? 1 : 0);
      assert.equal(page?.data, scenario === "late" ? "bytes" : undefined);
      if (scenario === "absent") assert.equal(transition.reason, "missUnmounted");
      if (scenario === "lateDecode") assert.equal(transition.reason, "missEarly");
    }
  } finally {
    globalThis.document = savedDocument;
    globalThis.MutationObserver = savedObserver;
  }
}

// Only the remaining interval is slept. Image and translation starts are independent.
{
  const controller = new AbortController();
  let now = 0;
  const waits = [];
  const sleep = async ms => { waits.push(ms); now += ms; };
  const image = createPagePacer({}, controller.signal, () => now, sleep);
  const llm = createPagePacer({}, controller.signal, () => now, sleep);
  await image.start(120);
  await llm.start(350);
  now = 80;
  assert.equal(image.tryStart(120), false);
  await image.start(120);
  now = 250;
  assert.equal(image.tryStart(120), true);
  await llm.start(350);
  now = 1100;
  await llm.start(350);
  assert.deepEqual(waits, [40, 100]);
  controller.abort();
  assert.equal(image.tryStart(120), false);
  await assert.rejects(image.start(120), { name: "AbortError" });
}

// Image diagnostics keep the exact fetch and decode promises and count failures once.
{
  const pending = Promise.resolve("bytes");
  const trace = {}, profile = {};
  assert.equal(measureImageStep(trace, "headers", pending), pending);
  await pending;
  assert.equal(trace.attempts, 1);
  assert.ok(trace.headers >= 0);
  const rejected = Promise.reject(new Error("bad image"));
  assert.equal(observeImageDecode(profile, rejected), rejected);
  await assert.rejects(rejected, /bad image/);
  assert.equal(profile.gnDecodeError, 1);
  assert.equal(imageFailure(new Error("Image fetch HTTP 429")), "gnHttp429");
  assert.equal(imageFailure(new DOMException("timeout", "TimeoutError")), "gnTimeout");
  assert.equal(imageFailure(new DOMException("cancel", "AbortError")), "gnAbort");
  assert.equal(imageFailure(new TypeError("Failed to fetch")), "gnNetwork");
  assert.equal(imageFailure(new Error("Invalid reader image")), "gnInvalid");
}

// Reader refresh wins over both the discovery snapshot and a stale lazy attribute.
{
  const { window, chrome, fetch, document } = globalThis;
  const stale = "https://cdn.ex/36.jpg?old";
  const fresh = "https://cdn.ex/36.jpg?new";
  const waits = [];
  const proxyUrls = [];
  const restores = [];
  const img = {
    isConnected: true, complete: true, naturalWidth: 900, naturalHeight: 1300,
    currentSrc: stale, getAttribute: (name) => name === "data-src" ? stale : null,
    scrollIntoView() { this.currentSrc = fresh; },
  };
  const load = () => fetchChapterImage({ kind: "img", el: img, url: stale }, {
    signal: new AbortController().signal,
    sleepFn: async (ms) => { waits.push(ms); },
  });
  try {
    globalThis.window = { scrollX: 4, scrollY: 500, scrollTo: (...args) => restores.push(args) };
    globalThis.chrome = { runtime: { sendMessage(message, cb) {
      proxyUrls.push(message.payload.imageUrl);
      cb({ ok: false, error: "Image fetch HTTP 403" });
    } } };
    const readerRequests = [];
    globalThis.fetch = async (url, options) => {
      readerRequests.push([url, options.credentials]);
      return new Response("raw", { headers: { "Content-Type": "image/jpeg" } });
    };
    assert.equal(await load(), "data:image/jpeg;base64,cmF3");
    assert.deepEqual(readerRequests, [[fresh, "include"]]);
    assert.deepEqual(proxyUrls, [stale]);
    assert.deepEqual(restores, [[4, 500]]);

    const profile = {};
    const readPrefetch = (prefetched) => fetchChapterImage({ kind: "img", el: img, url: fresh, prefetched }, {
      signal: new AbortController().signal,
      sleepFn: async ms => { waits.push(ms); },
    });
    await readPrefetch({ url: fresh, error: new Error("HTTP 429"), profile });
    assert.equal(waits.pop(), 3000);
    assert.deepEqual(proxyUrls, [stale]);
    assert.equal(await readPrefetch({ url: stale, dataUrl: "data:image/jpeg;base64,YmFk", profile }),
      "data:image/jpeg;base64,cmF3");
    assert.equal(waits.pop(), 1500);
    assert.equal(profile.prefetchHits, undefined);
    assert.equal(proxyUrls.pop(), fresh);

    globalThis.fetch = async () => new Response(null, { status: 403 });
    let tainted = true;
    globalThis.document = { createElement: () => ({
      getContext: () => ({
        drawImage() {},
        getImageData() { if (tainted) throw new DOMException("tainted", "SecurityError"); },
      }),
      toDataURL: () => "data:image/png;base64,cmF3",
    }) };
    await assert.rejects(load(), /HTTP 403.*reader refresh.*retry later/i);
    assert.deepEqual(waits, [1500, 1500, 3000]);
    assert.deepEqual(proxyUrls.slice(1), [fresh, fresh, fresh]);
    tainted = false;
    assert.equal(await load(), "data:image/png;base64,cmF3");

    const observed = {};
    globalThis.chrome.runtime.sendMessage = (msg, cb) => {
      assert.equal(msg.payload.googleImageDiagnostics, true);
      cb({ ok: false, error: "Image fetch HTTP 403", imageFailure: "gnHttp403",
        imageTrace: { attempts: 2, headers: 350 } });
    };
    globalThis.fetch = async () => new Response("raw", {headers: {"Content-Type":"image/jpeg"}});
    const data = await fetchChapterImage({ kind: "img", el: img, url: fresh }, {
      signal: new AbortController().signal, sleepFn: async () => {},
      diagnostic: { imageInfo: { profile: observed, page: 36, source: "foreground" }, retry() {} },
    });
    assert.equal(data, "data:image/jpeg;base64,cmF3");
    assert.equal(observed.gnImages, 2);
    assert.equal(observed.gnReader, 1);
    assert.equal(observed.gnAttempts, 3);
    assert.equal(observed.gnBytes, 3);
    assert.equal(observed.gnHttp403, 1);
    assert.ok(observed.gnHeaders >= 350);
    assert.doesNotMatch(JSON.stringify(observed), /cdn\.ex|cmF3/);
  } finally {
    Object.assign(globalThis, { window, chrome, fetch, document });
  }
}

console.log(
  "PASS chapter-downloader unit tests (metadata, lazy URLs, missing indices, backoff, MB format, and contracts)",
);
