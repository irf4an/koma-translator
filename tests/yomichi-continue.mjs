import assert from "node:assert/strict";
import { chapterPath, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, root, driver, waitForReader, history, requests }) => {
  const page = context.pages()[0];
  const fire = "https://mangafire.to", url = fire + chapterPath + "67";
  const historyUrl = root + "/src/reader/reader.html#history";
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } },
      "yomichi.end.mangafire.to": true });
  });
  const state = () => driver.evaluate(async url =>
    (await import("/src/shared/yomichi-position-db.js")).positionState(url), url);
  await page.goto(url);
  await page.bringToFront();
  await waitForReader(page, true);
  await page.evaluate(() => {
    const controls = document.createElement("div");
    controls.innerHTML = [1, 24].map(n => '<button class="reader-progress__segment" aria-label="Page ' +
      n + ' of 24"></button>').join("") + '<a rel="next" href="chapter-68">Next</a>';
    controls.style.cssText = "position:fixed;top:0;left:0";
    document.body.append(controls);
  });
  await waitUntil(async () => !!(await state())?.visit, "reader visit not saved");
  await page.mouse.move(500, 300);
  await page.mouse.wheel(0, 25000);
  await waitUntil(async () => (await state())?.position?.page === 24, "missing last page");
  await page.waitForTimeout(2500);
  assert.ok(!(await state()).position.reachedEnd, "jump to footer marked complete");
  await page.mouse.wheel(0, -1000);
  await page.waitForTimeout(1200);
  await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(1200);
  await page.mouse.wheel(0, -1000);
  await page.waitForTimeout(2200);
  assert.ok(!(await state()).position.reachedEnd, "cancelled dwell marked complete");
  await page.mouse.wheel(0, 1000);
  await waitUntil(async () => (await state()).position.reachedEnd, "stable last page not detected");
  const saved = await state();
  await page.waitForTimeout(3000);
  assert.deepEqual(await state(), saved);
  const docs = requests.documents;
  await driver.goto(historyUrl);
  await driver.bringToFront();
  await driver.click(".show-continue");
  const primary = driver.locator(".continue-primary").first();
  await primary.waitFor();
  assert.equal(await primary.textContent(), "Find next chapter");
  assert.equal(requests.documents, docs);
  const list = await context.newPage();
  await list.route(fire + "/manga/solo-leveling.a3c", route => route.fulfill({ contentType: "text/html",
    body: '<h1>Solo Leveling</h1><div class="chapter-list">' + [67,68].map(n =>
      '<a href="' + chapterPath + n + '">Chapter ' + n + '</a>').join("") + '</div>' }));
  await list.goto(fire + "/manga/solo-leveling.a3c");
  await driver.bringToFront();
  await primary.click();
  await driver.locator("dialog .resume-action.primary").waitFor();
  await driver.keyboard.press("Escape");
  await driver.locator(".continue-primary").filter({ hasText: "Chapter 68" }).waitFor();
  assert.deepEqual(await state(), saved);
  await driver.reload();
  await driver.waitForSelector(".history-modes");
  await primary.waitFor();
  assert.match(await primary.textContent(), /Chapter 68/);
  await list.evaluate(() => document.querySelector(".chapter-list a:last-child").remove());
  await primary.click();
  await driver.locator("dialog[open] .discovery-tools").waitFor();
  assert.equal(context.pages().length, 3, "stale result opened");
  await driver.keyboard.press("Escape");
  await list.close();
  await page.bringToFront();
  await page.mouse.wheel(0, -5000);
  await waitUntil(async () => (await state()).position.page === 19, "position did not return to middle");
  assert.ok(!(await state()).position.reachedEnd);
  await page.click("a[rel=next]");
  await waitUntil(async () => (await history()).length === 2, "next visit not recorded");
  await driver.bringToFront();
  await driver.reload();
  await driver.locator(".continue-info strong").filter({ hasText: "Chapter 68" }).waitFor();
  console.log("PASS Y7 end, jump, cancellation, idle, cached next, changed list, middle and site Next");
  await driver.evaluate(async url => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Solo Leveling", readerUrl: url.replace("-67", "-12"),
      chapterLabel: "Chapter 12" }, { lastReadAt, startedAt: lastReadAt - 6000 });
  }, url);
  // New activity refreshes the open shelf even without a focus change.
  await driver.locator(".continue-info").filter({ hasText: "Chapter 12" }).waitFor();
  assert.match(await driver.locator(".continue-info strong").textContent(), /Chapter 68/);
  await driver.click(".continue-title");
  await driver.click(".continue-select");
  await driver.locator(".continue-info strong").filter({ hasText: "Chapter 12" }).waitFor();
  assert.equal(await driver.locator(".continue-details").isVisible(), true);
  await driver.setViewportSize({ width: 360, height: 620 });
  assert.ok(await driver.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await driver.click(".show-history");
  await driver.locator(".history-series").waitFor();
  assert.equal((await history()).length, 3);
  await driver.evaluate(async () => {
    await (await import("/src/shared/yomichi-db.js")).clearReadingHistory();
    const { result, withHistory } = await import("/src/shared/yomichi-store.js");
    if (await withHistory(["continuations"], "readonly", db => result(db.continuations.count()))) throw Error("stale shelf");
  });
  console.log("PASS Y7 alternate, user correction, narrow layout, original history and deletion");
});

await withReaderFixture(async ({ context, driver, waitForReader }) => {
  const page = context.pages()[0];
  const url = "https://www.webtoons.com/en/action/solo/ep-67/viewer?title_no=123&episode_no=67";
  await page.route(url, route => route.fulfill({ contentType: "text/html", body:
    "<title>Solo Leveling Episode 67</title><style>body{margin:0}img{display:block;margin:auto}</style>" +
    '<main id="_imageList" data-image-count="4">' + [0,1,2,3].map(n =>
      '<img data-image-index="' + n + '" src="/strip.svg">').join("") + "</main>" }));
  await page.route("**/strip.svg", route => route.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="1000"><rect width="640" height="1000"/></svg>' }));
  await driver.evaluate(() => chrome.storage.local.set({ siteFeatures: {
    "webtoons.com": { translation: false, yomichi: true } }, "yomichi.end.webtoons.com": true }));
  await page.goto(url);
  await page.bringToFront();
  await waitForReader(page, true);
  const state = () => driver.evaluate(async url =>
    (await import("/src/shared/yomichi-position-db.js")).positionState(url), url);
  await waitUntil(async () => !!(await state())?.visit, "reader visit not saved");
  await page.mouse.move(500, 300);
  await page.mouse.wheel(0, 2200);
  await waitUntil(async () => (await state())?.position?.imageId === "2", "missing strip sample");
  await page.mouse.wheel(0, 1000);
  await waitUntil(async () => (await state())?.position?.reachedEnd, "missing strip end");
  const { visit, revision } = await state();
  await driver.evaluate(async ({ visit, revision }) =>
    (await import("/src/shared/yomichi-position-db.js")).changePosition(visit, revision), { visit, revision });
  assert.equal((await state()).position, null);
  console.log("PASS Y7 verified strip and forget");
});
