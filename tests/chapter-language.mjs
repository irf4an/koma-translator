import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path.startsWith("/src/") && path.endsWith(".js")
      ? route.fulfill({ path: "." + path, contentType: "text/javascript" })
      : route.fulfill({ contentType: "text/html", body: "<main></main>" });
  });
  await page.goto("https://example.test/");
  const result = await page.evaluate(async () => {
    const url = "https://example.test/chapter-1";
    await new Promise((resolve, reject) => {
      const open = indexedDB.open("koma-offline-chapters", 2);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => {
        const chapters = open.result.createObjectStore("chapters", { keyPath: "id" });
        const pages = open.result.createObjectStore("pages", { keyPath: "key" });
        pages.createIndex("chapterId", "chapterId");
        chapters.add({ id: url, mode: "translated", toLang: "id", status: "complete", pageCount: 1, completedPages: 1 });
        pages.add({ key: url + "#0", chapterId: url, pageIndex: 0, blob: new Blob(["Indonesia"]) });
      };
      open.onsuccess = () => { open.result.close(); resolve(); };
    });
    const db = await import("/src/shared/chapter-db.js");
    const { createBatchManager } = await import("/src/background/batch-downloader.js");
    const { migrateLanguageProgress, saveReadingProgress, getChapterReadingProgress } = await import("/src/reader/progress.js");
    const id = db.buildChapterStorageId(url, "translated", "id");
    const ms = db.buildChapterStorageId(url, "translated", "ms");
    saveReadingProgress({ chapterId: url, seriesKey: "series", pageIndex: 0, totalPages: 1 });
    migrateLanguageProgress(await db.listChapters());
    const calls = [];
    const manager = createBatchManager({
      getChapter: db.getChapter,
      runHeadlessChapter: async ({ job, item }) => {
        const record = await db.saveChapterStart({ id: item.id, toLang: job.toLang, pageCount: 2 });
        calls.push([job.toLang, await db.getSavedPageIndices(record.id)]);
        await db.saveChapterPage({ chapterId: record.id, pageIndex: 0, blob: new Blob(["Melayu"]) });
        await db.finalizeChapter(record.id, { status: "partial", pageCount: 2 });
        return { ok: false, status: "partial", error: "interrupted" };
      },
    });
    for (const toLang of ["id", "ms", "ms", "id"]) {
      await manager.startBatch({ toLang, chapters: [{ id: url, url }] });
      await manager.waitForIdle();
    }
    const malay = await (await db.getChapterPage(ms, 0)).blob.text();
    await db.deleteChapter(ms);
    return { calls, malay, indonesia: await (await db.getChapterPage(id, 0)).blob.text(),
      progress: getChapterReadingProgress(id)?.totalPages, remaining: (await db.listChapters()).length };
  });
  assert.deepEqual(result, { calls: [["ms", []], ["ms", [0]]], malay: "Melayu",
    indonesia: "Indonesia", progress: 1, remaining: 1 });
  console.log("PASS legacy IndexedDB upgrade, language-specific skip, resume, progress and deletion");
} finally {
  await browser.close();
}
