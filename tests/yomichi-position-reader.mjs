import assert from "node:assert/strict";
import { withReaderFixture, waitUntil, chapterPath } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, root, history, waitForReader }) => {
  const page = context.pages()[0];
  const url = "https://mangafire.to" + chapterPath + "67";
  const state = () => driver.evaluate(async url =>
    (await import("/src/shared/yomichi-position-db.js")).positionState(url), url);
  await driver.evaluate(() => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { translation: false, yomichi: true } },
    "yomichi.auto.mangafire.to": true,
  }));
  await page.goto(url);
  await page.bringToFront();
  await waitForReader(page, true);
  await page.mouse.move(500, 300);
  await page.mouse.wheel(0, 17000);
  await waitUntil(async () => (await state())?.position?.page === 18, "page 18 not saved");
  const initial = await state();
  assert.equal((await history()).length, 1);
  await page.goto("about:blank");
  await page.goto(url);
  await page.waitForFunction(() => scrollY === 17000);
  await page.mouse.wheel(0, -9000);
  await waitUntil(async () => (await state())?.position?.page === 9, "reread not saved");
  const current = await state();
  assert.ok(current.revision > initial.revision);
  await page.goto("about:blank");
  await page.goto(url + "#page-7");
  await waitForReader(page, true);
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => scrollY), 0);
  const retry = request => driver.evaluate(async ({ request, position }) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const { MESSAGE } = await import("/src/shared/consts.js");
    return chrome.tabs.sendMessage(tab.id, { target: "content", type: MESSAGE.YOMICHI_POSITION,
      payload: { request, position } });
  }, { request, position: current.position });
  assert.equal(await retry("check"), false);
  await driver.evaluate(() => chrome.storage.local.set({ "yomichi.auto.mangafire.to": false }));
  await page.goto("about:blank");
  const agePosition = (restore = false) => driver.evaluate(async ({ url, original }) => {
    const { result, withHistory } = await import("/src/shared/yomichi-store.js");
    await withHistory(["chapters", "positions", "summaries"], "readwrite", async db => {
      const visit = await result(db.chapters.get(url));
      const key = visit.sourceSeriesKey;
      const summary = await result(db.summaries.get(key));
      const position = await result(db.positions.get([key, url]));
      const past = Date.now() - 8 * 86400000;
      visit.lastReadAt = original?.visit.lastReadAt ?? past;
      position.observedAt = original?.position.observedAt ?? past;
      db.chapters.put(visit);
      db.summaries.put({ ...summary, latest: visit });
      db.positions.put(position);
    });
  }, { url, original: restore ? current : null });
  await agePosition();
  const offer = page.locator(".koma-yomichi-resume");
  await page.goto(url + "#page-7");
  await waitForReader(page, true);
  await page.waitForTimeout(1100);
  assert.equal(await offer.count(), 0);
  await page.goto("about:blank");
  await agePosition();
  await page.goto(url);
  await offer.waitFor();
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.mouse.wheel(0, 200);
  await offer.waitFor({ state: "detached" });
  await page.goto("about:blank");
  await agePosition();
  await page.goto(url);
  await offer.waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => scrollY === 8000);
  await page.goto("about:blank");
  await agePosition(true);
  await page.goto(url);
  await waitForReader(page, true);
  await waitUntil(() => retry("check"), "manual resume unavailable");
  assert.equal(await retry("resume"), true);
  await page.waitForFunction(() => scrollY === 8000);
  assert.equal(await retry("check"), false);
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.click(".show-history");
  await driver.bringToFront();
  await driver.click(".history-series");
  const opened = context.waitForEvent("page");
  await driver.click(".history-visit .position-open");
  const resumed = await opened;
  await resumed.waitForURL(url);
  await resumed.bringToFront();
  await waitForReader(resumed, true);
  await resumed.waitForFunction(() => document.querySelector('[data-index="8"]').getBoundingClientRect().top === 0);
  await resumed.close();
  await driver.bringToFront();
  const skipped = context.waitForEvent("page");
  await driver.click(".history-visit .position-skip");
  const start = await skipped;
  await start.waitForURL(url);
  await start.bringToFront();
  await waitForReader(start, true);
  await start.waitForTimeout(1000);
  assert.equal(await start.evaluate(() => scrollY), 0);
  await start.close();
  await driver.bringToFront();
  await driver.click(".history-visit .position-forget");
  await waitUntil(async () => !(await state()).position, "forget failed");
  assert.equal(await driver.evaluate(async old =>
    (await import("/src/shared/yomichi-position-db.js")).changePosition(old.visit, old.revision,
      { ...old.position, observedAt: Date.now() }), current), false);
  assert.deepEqual((await state()).visit, current.visit);
  console.log("PASS Y4 save, restore, reread, explicit link, forget and stale write");
});
