// Measure the packaged history view, actual worker and isolated-world scanner.
// Only the destination HTML and the starting visit are fixtures.
import assert from "node:assert/strict";
import { MESSAGE } from "../src/shared/consts.js";
import { withReaderFixture } from "./fixture/yomichi.mjs";

async function heap(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  return (await cdp.send("Runtime.getHeapUsage")).usedSize;
}

async function measure(size) {
  let sample;
  await withReaderFixture(async ({ context, root, driver, waitForReader, history, requests }) => {
    await driver.evaluate(async () => {
      await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
      const db = await import("/src/shared/yomichi-db.js");
      const lastReadAt = Date.now();
      await db.saveReadingVisit({ title: "Series", chapterLabel: "Chapter 1",
        readerUrl: "https://other.example/read/series/en/chapter-1" }, { lastReadAt, startedAt: lastReadAt - 6000 });
    });
    const series = context.pages()[0];
    const url = "https://mangafire.to/title/a3c-series";
    const links = Array.from({ length: size }, (_, i) =>
      '<a href="/read/series.a3c/en/chapter-' + (i + 1) + '">Chapter ' + (i + 1) + '</a>');
    await series.route(url, route => route.fulfill({ contentType: "text/html",
      body: '<title>Series</title><h1>Series</h1><div class="chapter-list">' + links.join("") + '</div>' }));
    await series.goto(url);
    await series.bringToFront();
    await waitForReader(series, true);
    await driver.goto(root + "/src/reader/reader.html#history");
    await driver.click(".show-history");
    await driver.bringToFront();
    await driver.click(".history-series");
    await driver.click(".history-next");
    await driver.waitForSelector(".resume-option");
    const view = await context.newCDPSession(driver);
    const source = await context.newCDPSession(series);
    const viewStart = await heap(view);
    const sourceStart = await heap(source);
    sample = await driver.evaluate(async type => {
      const original = chrome.runtime.sendMessage;
      let scans = 0, result;
      chrome.runtime.sendMessage = function (...args) {
        const reply = original.apply(this, args);
        if (args[0]?.type === type) {
          scans++;
          reply.then(value => { result = value; });
        }
        return reply;
      };
      try {
        const start = performance.now();
        document.querySelector(".resume-option").click();
        for (;;) {
          await new Promise(requestAnimationFrame);
          const select = document.querySelector(".history-resume select");
          if (select?.offsetWidth && select.options.length > 1) {
            const clickMs = performance.now() - start;
            return { clickMs, scans, entries: result.entries.length, choices: select.options.length - 1,
              bytes: new TextEncoder().encode(JSON.stringify(result)).length, complete: result.complete };
          }
          if (performance.now() - start > 10000) throw Error("Missing resume choices");
        }
      } finally {
        chrome.runtime.sendMessage = original;
      }
    }, MESSAGE.YOMICHI_SCAN_LIST);
    assert.equal(sample.scans, 1);
    assert.equal(sample.entries, size);
    assert.equal(sample.choices, size);
    assert.equal(sample.complete, true);
    assert.ok(sample.bytes <= 256 * 1024);
    sample.viewDeltaKiB = (await heap(view) - viewStart) / 1024;
    sample.sourceDeltaKiB = (await heap(source) - sourceStart) / 1024;
    await driver.keyboard.press("Escape");
    assert.equal((await history()).length, 1);
    assert.deepEqual(requests, { documents: 0, images: 0, unexpected: 0 });
  });
  return sample;
}

for (const size of [2, 1000]) {
  const samples = [];
  for (let i = 0; i < 3; i++) samples.push(await measure(size));
  const report = { entries: size, scans: 1, runs: samples.length };
  for (const key of ["clickMs", "bytes", "viewDeltaKiB", "sourceDeltaKiB"]) {
    const values = samples.map(row => +row[key].toFixed(2)).sort((a, b) => a - b);
    report[key] = { min: values[0], median: values[1], max: values[2] };
  }
  console.log(JSON.stringify(report));
}
