// Run after bun run build. All reader links are intercepted locally.
import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { YOMICHI_SAVE_FAILURE } from "../src/shared/consts.js";

const context = await launchYomichiBrowser();
context.setDefaultTimeout(6500);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const page = context.pages()[0];
  const errors = [];
  const requests = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.route(/^https?:/, route => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<title>Reader</title>" });
  });
  const shot = async name => {
    if (!process.env.YOMICHI_SHOTS) return;
    await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
    await page.screenshot({ path: process.env.YOMICHI_SHOTS + "/" + name + ".png", animations: "disabled" });
  };
  const failNextAccess = () => page.evaluate(() => {
    const open = indexedDB.open;
    indexedDB.open = function (...args) {
      indexedDB.open = open;
      throw Error("fixture failure");
    };
  });
  const reader = `chrome-extension://${id}/src/reader/reader.html`;
  const route = reader + "#history";
  await page.goto(`chrome-extension://${id}/manifest.json`);
  await page.evaluate(() => chrome.storage.sync.set({ systemLanguage: "id" }));
  await page.goto(route);
  await page.waitForSelector(".history-empty");
  await shot("empty");
  assert.equal(await page.locator(".history-empty a").getAttribute("href"),
    `chrome-extension://${id}/src/sidepanel/sidepanel.html`);
  assert.deepEqual(await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name)),
    ["koma-yomichi"], "opening history doesn't create or query an offline library");

  const series = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-";
  await page.evaluate(async series => {
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const rows = [
      ["Solo Leveling", "Chapter 67", series + "67"],
      ["Witch Hat Atelier", "Chapter 24.5", "https://mangadex.org/chapter/witch-hat"],
      ["Omniscient Reader’s Viewpoint", "Episode 192", "https://www.webtoons.com/en/action/reader/viewer?title_no=105&episode_no=192"],
      ["Solo Leveling", "Chapter 12", "https://removed.example/chapter/old"],
      ["The Fragrant Flower Blooms With Dignity", "Vol. 7 · Chapter 56", "https://mangafire.to/title/a7c-flower/chapter/flower56"],
      ["Solo Leveling", "Chapter 68", series + "68?edition=official"],
      ["Solo Leveling", "Chapter 68", series + "68?edition=fan"],
    ];
    for (const [index, [title, chapterLabel, readerUrl]] of rows.entries()) {
      const lastReadAt = Date.now() - (index + 1) * 1000;
      if (!await saveReadingVisit({ title, chapterLabel, readerUrl }, { startedAt: lastReadAt - 5500, lastReadAt })) {
        throw Error("Could not seed history");
      }
    }
  }, series);
  await page.reload();
  await page.click(".show-history");
  const items = page.locator(".history-item");
  const search = page.locator(".history-tools input");
  const first = items.first();
  const disclosure = first.locator(".history-series");
  await disclosure.waitFor();
  assert.equal(await items.count(), 5);
  assert.deepEqual((await items.locator(".history-series strong").allTextContents()).slice(0, 3),
    ["Solo Leveling", "Witch Hat Atelier", "Omniscient Reader’s Viewpoint"]);
  assert.match(await first.innerText(), /Chapter 67/);
  assert.equal(await first.locator(".history-open").getAttribute("href"), series + "67");
  assert.ok(await first.locator("time").getAttribute("datetime"));
  await shot("history");
  await disclosure.press("Enter");
  const older = first.locator(".history-chapter-link");
  await older.first().waitFor();
  assert.equal(await older.count(), 3);
  assert.match(await older.nth(1).innerText(), /official/);
  assert.match(await older.nth(2).innerText(), /fan/);
  assert.deepEqual(requests, [], "no cover, catalog, or site requests while viewing history");
  await shot("expanded");
  for (const [width, height] of [[1024, 640], [821, 640], [768, 720], [390, 844], [320, 700]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (width === 390) await shot("mobile");
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const opened = context.waitForEvent("page");
  await older.nth(2).click();
  const chapter = await opened;
  await chapter.waitForURL(series + "68?edition=fan");
  assert.equal(await chapter.evaluate(() => window.opener), null);
  await chapter.close();
  await page.bringToFront();
  assert.equal(page.url(), route);
  const resumed = context.waitForEvent("page");
  await first.locator(".history-open").click();
  const resumedTab = await resumed;
  await resumedTab.waitForURL(series + "67");
  await resumedTab.close();
  await page.bringToFront();
  await failNextAccess();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForSelector(".history-message [role=alert]");
  await page.getByText("Coba lagi", { exact: true }).click();
  await disclosure.waitFor();
  await older.first().waitFor();
  assert.equal(await older.count(), 3, "expansion preserved on refresh");
  await search.fill("REMOVED.EXAMPLE");
  assert.equal(await items.count(), 1);
  assert.match(await first.innerText(), /Chapter 12/);
  assert.equal(await page.locator(".history-clear").isVisible(), false);
  await search.fill("no matching title");
  await page.locator(".history-message button").click();
  assert.equal(await items.count(), 5);
  await page.evaluate(key => chrome.storage.session.set({ [key]: true }), YOMICHI_SAVE_FAILURE);
  await page.click(".history-warning button");
  await waitUntil(() => page.evaluate(async key => !(await chrome.storage.session.get(key))[key],
    YOMICHI_SAVE_FAILURE), "dismissed save warning still present");

  await page.evaluate(() => chrome.storage.sync.set({ uiTheme: "taro", systemLanguage: "en" }));
  await page.waitForSelector('html[lang="en"][data-mt-theme="taro"] .history-item');
  assert.equal(await page.locator("h1").textContent(), "Reading history");
  const dialog = page.locator("dialog[open]");
  const menu = page.locator(".history-menu:popover-open");
  const manage = async (row, label = "Manage sources") => {
    await row.locator(".history-more").click();
    await menu.getByRole("button", { name: label }).click();
  };
  const manual = async (row, host) => {
    await manage(row, "Link series");
    await dialog.getByRole("searchbox").fill(host);
    await dialog.locator(".history-option").filter({ hasText: host }).click();
  };
  const count = n => page.waitForFunction(n => document.querySelectorAll(".history-item").length === n, n);
  await manage(first, "Remove series");
  assert.match(await dialog.innerText(), /Solo Leveling · mangafire.to/);
  assert.equal(await dialog.locator(".history-counts").innerText(), "3 chapters");
  assert.equal(await dialog.locator(":focus").innerText(), "Cancel");
  await shot("confirm");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await items.count(), 5);

  const review = first.locator(".history-review");
  const accept = dialog.locator(".history-accept");
  const scope = dialog.getByLabel("Action", { exact: true });
  await review.click();
  assert.match(await dialog.innerText(), /mangafire.to/);
  assert.match(await dialog.innerText(), /removed.example/);
  await shot("compare");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await review.evaluate(button => button === document.activeElement));
  await review.press("Enter");
  await failNextAccess();
  await accept.click();
  await dialog.locator("[role=alert]").waitFor();
  assert.equal(await items.count(), 5);
  await accept.click();
  await count(4);
  assert.match(await first.innerText(), /2 sites · 4 entries/);
  assert.equal(await first.locator(".history-open").getAttribute("href"), series + "67");
  await page.getByRole("button", { name: "Undo" }).click();
  await count(5);
  await review.click();
  await dialog.getByRole("button", { name: "Keep separate" }).click();
  await review.waitFor({ state: "hidden" });
  assert.equal(await items.count(), 5);
  assert.equal(await page.locator(".history-review").count(), 0);
  await page.reload();
  await disclosure.waitFor();
  assert.equal(await page.locator(".history-review").count(), 0, "decision persisted");
  const relink = async () => {
    await manual(first, "removed.example");
    assert.equal(await accept.isDisabled(), true);
    await dialog.getByRole("checkbox").check();
    await accept.click();
    await count(4);
  };
  await relink();
  await disclosure.click();
  await older.first().waitFor();
  assert.equal(await older.count(), 4);
  const filter = first.locator(".history-filter");
  await filter.selectOption("removed.example");
  assert.equal(await older.count(), 1);
  assert.equal(await older.getAttribute("href"), "https://removed.example/chapter/old");
  await filter.selectOption("");
  await shot("linked");
  await first.locator(".history-manage").click();
  assert.equal(await scope.inputValue(), "split");
  await scope.selectOption("work");
  assert.match(await dialog.innerText(), /mangafire.to · 3 chapters/);
  assert.match(await dialog.innerText(), /removed.example · 1 chapter/);
  await page.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { works: [group] } = await db.readReadingSnapshot();
    await db.splitReadingSource(group, group.members[0]);
  });
  await dialog.locator(".btn-danger").click();
  await page.getByText(/history changed in another tab/).waitFor();
  await count(5);
  assert.equal(await items.filter({ hasText: "Solo Leveling" }).count(), 2, "stale dialog deleted nothing");
  await relink();
  await manage(first);
  await dialog.getByLabel("Source", { exact: true }).selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Separate source" }).click();
  await count(5);
  await relink();
  await manage(first);
  await scope.selectOption("source");
  await failNextAccess();
  await dialog.locator(".btn-danger").click();
  await dialog.locator("[role=alert]").waitFor();
  assert.equal(await items.count(), 4);
  assert.match(await first.innerText(), /2 sites · 4 entries/);
  await dialog.locator(".btn-danger").click();
  await dialog.waitFor({ state: "hidden" });
  await first.getByText("Witch Hat Atelier").waitFor();
  assert.equal(await items.count(), 4);
  assert.equal(await items.filter({ hasText: "Solo Leveling" }).count(), 1);
  await page.reload();
  await page.click(".history-clear");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await items.count(), 4);
  await manual(first, "webtoons.com");
  await accept.click();
  await count(3);
  await manage(first);
  await scope.selectOption("work");
  await dialog.locator(".btn-danger").click();
  await count(2);
  await page.click(".history-clear");
  assert.match(await dialog.innerText(), /removed.example · 1 chapter/);
  assert.match(await dialog.innerText(), /mangafire.to · 1 chapter/);
  await dialog.locator(".btn-danger").click();
  await page.waitForSelector(".history-empty");
  await page.reload();
  await page.waitForSelector(".history-empty");
  await page.click(".history-library");
  await page.waitForSelector(".library-welcome:not(.history-empty)");
  await page.goBack();
  await page.waitForSelector(".history-empty");
  // A previously supported URL may no longer be safe. Keep its label and
  // original site visible without creating an executable link or HTML.
  await page.evaluate(async () => {
    const { sourceSummary } = await import("/src/shared/yomichi-store.js");
    const open = indexedDB.open("koma-yomichi");
    await new Promise((resolve, reject) => {
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(["chapters", "summaries"], "readwrite");
        const chapters = tx.objectStore("chapters");
        const retired = "retired.example|title|first";
        const now = Date.now();
        for (const [sourceSeriesKey, chapterLabel, readerUrl, age] of [
          [retired, "Chapter 3", "https://other.example/chapter/3", 0],
          [retired, "Special 2", "javascript:alert(1)", 1000],
          ["other.example|title|first", "Chapter 1", "https://other.example/chapter/1", 2000],
        ]) {
          const record = {
            sourceSeriesKey, chapterLabel, readerUrl, chapterKey: readerUrl, lastReadAt: now - age,
            title: sourceSeriesKey === retired ? "<img src=x> Lost title" : "Lost title",
          };
          chapters.put(record);
          if (age !== 1000) tx.objectStore("summaries").put(sourceSummary(record, age ? 1 : 2));
        }
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await first.locator(".history-unavailable").waitFor();
  await disclosure.click();
  await first.getByText("Special 2", { exact: false }).last().waitFor();
  assert.equal(await first.locator("img, a").count(), 0);
  assert.match(await first.innerText(), /<img src=x> Lost title/);
  assert.match(await first.innerText(), /Special 2/);
  // Another member's host remains invalid for this source. Do not substitute
  // a valid older chapter as the latest link.
  await manual(first, "other.example");
  await accept.click();
  await count(1);
  assert.match(await first.locator(".history-latest").innerText(), /Chapter 3[\s\S]*retired.example/);
  assert.equal(await first.locator(".history-open").count(), 0);
  await older.first().waitFor();
  assert.equal(await first.locator(".history-unavailable").count(), 3);
  assert.equal(await older.getAttribute("href"), "https://other.example/chapter/1");
  assert.deepEqual(errors, []);
  console.log("PASS Yomichi history, editions, source links, search, keyboard, localization and delete controls");
} finally {
  await context.close();
}
