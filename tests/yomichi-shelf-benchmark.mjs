// Run against the packaged extension. Seed source heads, chapters and real
// thumbnail blobs in one write, outside the measured navigation.
import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

for (const sources of [10, 1000]) await withReaderFixture(async ({ driver, context, root }) => {
  const available = await driver.evaluate(async count => {
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const { withHistory, sourceSummary } = await import("/src/shared/yomichi-store.js");
    const { COVER_LIMIT } = await import("/src/shared/yomichi-covers.js");
    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e59169";
    ctx.fillRect(0, 0, 240, 360);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", .8));
    const now = Date.now();
    await withHistory(["summaries", "covers", "chapters"], "readwrite", stores => {
      for (let i = 0; i < count; i++) {
        for (let chapter = 1; chapter <= 10; chapter++) {
          const row = readingRecord({ title: "Series " + i, chapterLabel: "Chapter " + chapter,
            readerUrl: "https://mangafire.to/read/book." + i + "/en/chapter-" + chapter },
            now - 100 * i - 10 + chapter);
          stores.chapters.add(row);
          if (chapter !== 10) continue;
          stores.summaries.add(sourceSummary(row, 10));
          if (i < COVER_LIMIT) stores.covers.add({ sourceKey: row.sourceSeriesKey, blob });
        }
      }
    });
    localStorage.setItem("yomichi.shelfLayout", "grid");
    return Math.min(count, COVER_LIMIT);
  }, sources);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1024, height: 620 });
  await page.addInitScript(() => {
    const probe = window.metrics = { transactions: 0, covers: 0, chapters: 0 };
    const tx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === "koma-yomichi") probe.transactions++;
      return tx.apply(this, args);
    };
    for (const name of ["get", "getAll"]) {
      const read = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (...args) {
        if (this.name === "covers") probe.covers += name === "get" ? 1 : Infinity;
        if (this.name === "chapters") probe.chapters++;
        return read.apply(this, args);
      };
    }
    requestAnimationFrame(function frame() {
      if (document.querySelector(".continue-card")?.offsetHeight) probe.readyMs = Math.round(performance.now());
      else requestAnimationFrame(frame);
    });
  });
  await page.goto(root + "/src/reader/reader.html#history");
  await page.waitForFunction(() => window.metrics.readyMs && window.metrics.covers &&
    [...document.querySelectorAll(".continue-card img")].filter(img => img.naturalWidth).length === window.metrics.covers);
  const initial = await page.evaluate(() => ({ ...window.metrics }));
  assert.equal(initial.chapters, 0);
  assert.ok(initial.covers < available, "the shelf should not read every thumbnail");
  assert.ok(initial.transactions <= 3, "batch visible cover reads");
  assert.equal(await page.locator(".continue-card").count(), Math.min(50, sources));
  const refresh = async changed => page.evaluate(async changed => {
    const { notifyHistoryChanged, result, withHistory } = await import("/src/shared/yomichi-store.js");
    const list = document.querySelector(".continue-list");
    const rows = [...list.children];
    const nodes = [...list.querySelectorAll("*")];
    const el = document.querySelector(".history-body");
    if (changed) {
      await withHistory(["summaries", "positions"], "readwrite", async db => {
        const { latest } = await result(db.summaries.get(rows[0].dataset.shelfKey));
        db.positions.put({ sourceSeriesKey: latest.sourceSeriesKey, chapterKey: latest.chapterKey, revision: 1,
          kind: "page", page: 8, total: 20, adapter: "fire", version: 1, observedAt: Date.now() });
      });
    }
    const before = { ...window.metrics };
    const start = performance.now();
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("refresh did not settle")), 8000);
      const observer = new MutationObserver(() => {
        if (el.hasAttribute("aria-busy")) return;
        observer.disconnect();
        const ready = () => {
          if (changed && !list.querySelector(".continue-card:first-child img")?.naturalWidth)
            return requestAnimationFrame(ready);
          clearTimeout(timeout);
          resolve();
        };
        requestAnimationFrame(() => requestAnimationFrame(ready));
      });
      observer.observe(el, { attributes: true, attributeFilter: ["aria-busy"] });
      notifyHistoryChanged("progress");
    });
    return { rowsReplaced: rows.filter(n => !n.isConnected).length,
      nodesRemoved: nodes.filter(n => !n.isConnected).length, covers: window.metrics.covers - before.covers,
      transactions: window.metrics.transactions - before.transactions, ms: Math.round(performance.now() - start) };
  }, changed);
  const same = await refresh(false);
  const one = await refresh(true);
  assert.equal(same.nodesRemoved + same.covers, 0);
  assert.equal(one.rowsReplaced, 1);
  assert.ok(one.covers <= 1);
  const target = page.locator(".continue-title").last();
  await target.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => window.scrollY);
  await target.press("Enter");
  await page.keyboard.press("Escape");
  const drift = Math.abs(scroll - await page.evaluate(() => window.scrollY));
  assert.ok(drift <= 2, "scroll drift " + drift);
  assert.ok(await target.evaluate(node => document.activeElement === node));
  await page.evaluate(() => {
    const input = document.querySelector("input[type=search]");
    for (const value of ["Series 1", "Series", "Series 2", "Series 3"]) {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
    document.querySelector(".show-watched").click();
    document.querySelector(".show-continue").click();
    input.value = "Series 0";
    input.dispatchEvent(new Event("input"));
  });
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 1);
  assert.equal(await page.textContent(".shelf-identity strong"), "Series 0");
  console.log(JSON.stringify({ sources, available, initial, same, one, drift }));
});
