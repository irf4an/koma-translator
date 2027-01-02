// Run after bun run build. Exercise Sites and competing readers in real Chrome tabs.
import assert from "node:assert/strict";
import { READING_DELAY_MS } from "../src/shared/yomichi-history.js";
import { buildCustomSite } from "../src/shared/sites.js";
import { chapterPath, customHost, pageCount, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, root, driver, history, waitForReader }) => {
  const { site } = buildCustomSite({ name: "Fixture", url: "https://" + customHost + "/" });
  const enabled = { translation: false, yomichi: true };
  await driver.evaluate(settings => chrome.storage.local.set(settings), {
    customSites: [site], siteFeatures: { "mangafire.to": enabled, [site.host]: enabled },
  });
  const hub = context.pages()[0];
  await hub.goto(root + "/src/sidepanel/sidepanel.html");
  const openSite = async id => {
    // Use an attached tab so the first navigation also goes through the fixture.
    const page = await context.newPage();
    await page.goto(root + "/src/sidepanel/sidepanel.html");
    await page.bringToFront();
    const link = page.locator('[data-site-id="' + id + '"]');
    const url = await link.getAttribute("href");
    await link.click();
    await page.waitForURL(url);
    assert.equal(await page.locator(".reader-page").count(), pageCount);
    await waitForReader(page, true);
    return page;
  };
  // Playwright forces focus in each new document, even in background tabs.
  const useRealFocus = async page => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  };
  const waitForCount = count => waitUntil(async () => (await history()).length === count,
    "expected " + count + " saved chapters");

  // Both the homepage and search fixture have a chapter title and full-sized
  // comic strip. The non-reader route must still win over the page content.
  const first = await openSite("mangafire");
  const base = "https://mangafire.to";
  await first.goto(base + "/search?chapter=67");
  await waitForReader(first, true);
  await first.waitForTimeout(READING_DELAY_MS + 600);
  assert.deepEqual(await history(), []);

  const second = await openSite("mangafire");
  const url = base + chapterPath + "67";
  await first.goto(url + "?edition=fan&page=2");
  await second.goto(url + "?edition=official");
  await useRealFocus(first);
  await useRealFocus(second);
  await first.bringToFront();
  await second.bringToFront();
  await waitForReader(first, true);
  await waitForReader(second, true);
  assert.equal(await first.evaluate(() => document.hasFocus()), false);
  await waitForCount(1);
  const [official] = await history();
  assert.equal(official.readerUrl, url + "?edition=official");
  await first.bringToFront();
  await first.evaluate(() => scrollTo(0, 3200));
  await first.waitForTimeout(2000);
  assert.deepEqual(await history(), [official], "hidden time does not count towards a visit");
  await waitForCount(2);
  const editions = await history();
  assert.equal(editions[0].readerUrl, url + "?edition=fan");
  assert.equal(editions[0].sourceSeriesKey, official.sourceSeriesKey);
  assert.deepEqual(editions[1], official);
  console.log("PASS Sites keeps original mode, search excluded, only the active edition advances");

  const custom = await openSite(site.id);
  await custom.goto("https://" + customHost + chapterPath + "68");
  await useRealFocus(custom);
  await waitForReader(custom, true);
  await waitForCount(3);
  const saved = await history();
  assert.equal(saved[0].chapterLabel, "Chapter 68");
  assert.notEqual(saved[0].sourceSeriesKey, official.sourceSeriesKey);
  await custom.evaluate(() => {
    history.pushState({}, "", "chapter-69");
    document.title = "Solo Leveling Chapter 69";
  });
  await custom.waitForTimeout(1200);
  // Click the actual Sites control without taking focus away from the reader.
  await hub.locator(".custom-del-btn").evaluate(button => button.click());
  await waitForReader(custom, false);
  assert.equal(await custom.evaluate(() => document.hasFocus()), true);
  await custom.waitForTimeout(READING_DELAY_MS + 200);
  assert.deepEqual(await history(), saved, "removal cancels pending reads and retains saved history");
  await waitUntil(() => driver.evaluate(async () =>
    !(await chrome.scripting.getRegisteredContentScripts()).some(s => s.id === "mt-custom-sites-content")),
    "custom content script still registered");
  console.log("PASS custom reader removal stops the open tab without deleting its history");
});
