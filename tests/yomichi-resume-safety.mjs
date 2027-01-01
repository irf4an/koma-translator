// Drive two real history views against one locally served chapter list.
import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, root, history, waitForReader }) => {
  let series = context.pages()[0];
  const url = "https://mangafire.to/title/a3c-solo-leveling";
  const path = "/read/solo-leveling.a3c/en/chapter-";
  const chapters = [68, 67].flatMap(n => ["fan", "official"].map(edition =>
    '<a href="' + path + n + '?edition=' + edition + '">Chapter ' + n + '</a>')).join("");
  await context.route(url, route => route.fulfill({ contentType: "text/html", body:
    '<title>Solo Leveling</title><h1>Solo Leveling</h1><div class="chapter-list">' + chapters + '</div>' }));
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "나 혼자만 레벨업", chapterLabel: "Chapter 67",
      readerUrl: "https://other.example/read/solo/en/chapter-67" }, { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  async function load() {
    await series.goto(url);
    await series.bringToFront();
    await waitForReader(series, true);
  }
  await load();
  const initial = await history();
  const second = await context.newPage();
  for (const view of [driver, second]) {
    await view.goto(root + "/src/reader/reader.html#history");
    await view.click(".show-history");
    await view.click(".history-series");
  }
  const opened = [];
  context.on("page", page => opened.push(page));
  async function choose(view, edition = "official") {
    await view.bringToFront();
    await view.click(".history-next");
    await view.click(".resume-option");
    await view.locator(".history-resume select").selectOption({ label: "Chapter 67 · EN · " + edition });
    await view.click(".resume-action.primary");
    await view.getByRole("button", { name: "Continue to Chapter 68 · EN · " + edition }).waitFor();
    assert.equal(await view.locator(".history-resume .resume-text").count(), 0, "unlinked source is temporary");
  }
  async function rejectOpen(view) {
    await view.bringToFront();
    await view.click(".resume-action.primary");
    await view.locator(".history-resume .resume-note").filter({ hasText: /changed|check this list/i }).waitFor();
    await view.keyboard.press("Escape");
    assert.equal(opened.length, 0);
  }

  await choose(driver);
  await driver.keyboard.press("Escape");
  assert.deepEqual(await history(), initial);
  await choose(driver);
  await series.evaluate(() => window.history.pushState({}, "", "/title/other.123"));
  await rejectOpen(driver);
  await load();
  await choose(driver);
  await series.close();
  await rejectOpen(driver);
  assert.deepEqual(await history(), initial);
  series = await context.newPage();
  opened.length = 0;
  await load();
  await choose(driver);
  await choose(second, "fan");
  await driver.bringToFront();
  const created = context.waitForEvent("page");
  await driver.click(".resume-action.primary");
  const next = await created;
  await next.waitForURL("https://mangafire.to" + path + "68?edition=official");
  await driver.waitForSelector("dialog[open]", { state: "hidden" });
  await next.close();
  assert.equal(opened.length, 1, "one click opens one tab in the selected edition");
  opened.length = 0;
  assert.deepEqual(await history(), initial, "opening alone is not a visit");
  await driver.evaluate(async () => (await import("/src/shared/yomichi-db.js")).clearReadingHistory());
  await rejectOpen(second);
  assert.deepEqual(await history(), []);
  console.log("PASS Y3 competing views, precise edition, close, SPA, missing destination and deleted history");
});
