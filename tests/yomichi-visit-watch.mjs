import assert from "node:assert/strict";
import { chapterPath, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver, context, history }) => {
  const origin = "https://mangafire.to";
  const series = origin + "/manga/solo-leveling.a3c";
  await driver.evaluate(async readerUrl => {
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
    const db = await import("/src/shared/yomichi-db.js");
    const { readShelf } = await import("/src/shared/yomichi-continue-db.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { controlWatch } = await import("/src/shared/yomichi-watch-db.js");
    const now = Date.now();
    await db.saveReadingVisit({ readerUrl, title: "Solo Leveling", chapterLabel: "Chapter 67" },
      { startedAt: now - 6500, lastReadAt: now });
    window.shelf = async () => {
      const snapshot = await db.readReadingSnapshot({ overview: true });
      return (await readShelf(buildReadingIdentity(snapshot.rows, snapshot).groups))[0];
    };
    const item = await window.shelf();
    const key = item.members[0].row.sourceSeriesKey;
    await controlWatch(item, key, "start", { enabled: new Set([key]), enabledOrigins: new Set([new URL(readerUrl).origin]) });
  }, origin + chapterPath + "67");
  const page = context.pages()[0];
  await page.route(series, route => route.fulfill({ contentType: "text/html",
    body: '<h1>Solo Leveling</h1><div class="chapter-list"></div>' }));
  await page.bringToFront();
  await page.goto(series);
  const before = await history();
  const watch = () => driver.evaluate(async () => (await window.shelf()).members[0].watch);
  await page.waitForTimeout(4600);
  await page.evaluate(path => {
    document.querySelector(".chapter-list").innerHTML = [67,68].map(n =>
      '<a href="' + path + n + '">Chapter ' + n + '</a>').join("");
  }, chapterPath);
  await waitUntil(async () => (await watch()).nextToRead?.label === "Chapter 68", "late list not observed");
  const revision = (await watch()).revision;
  await page.evaluate(() => { for (let i = 0; i < 50; i++) dispatchEvent(new Event("scroll")); });
  await page.waitForTimeout(700);
  assert.equal((await watch()).revision, revision);
  assert.deepEqual(await history(), before);
  console.log("PASS Y10 late same-site visit, stable on scroll, history unchanged");
});
