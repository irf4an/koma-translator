import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver: page, root, requests }) => {
  const route = root + "/src/reader/reader.html#history";
  await page.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "id", uiTheme: "matcha" });
    await chrome.storage.local.set({siteFeatures: { "mangafire.to": { translation: false, yomichi: true } }});
    const db = await import("/src/shared/yomichi-db.js");
    const { withHistory } = await import("/src/shared/yomichi-store.js");
    let now = Date.now();
    for (const [title, slug, n, other] of [
      ["Dandadan", "dandadan", 254], ["Dandadan", "dandadan", 253, true],
      ["Chainsaw Man", "chainsaw", 182], ["Sakamoto Days", "sakamoto", 207],
      ["Frieren: Beyond Journey’s End", "frieren", 137], ["Spy × Family", "spy", 108],
      ["She's Likely Aiming for My Older Brother", "brother", 1],
    ]) {
      const readerUrl = other ? "https://v8.kiryuu.to/manga/dandadan/chapter-253.845692" :
        "https://mangafire.to/read/" + slug + "." + slug + "/en/chapter-" + n;
      if (!await db.saveReadingVisit({ readerUrl, title, chapterLabel: "Chapter " + n },
        { startedAt: now - 6500, lastReadAt: now })) throw Error("Seed failed");
      now -= 100;
    }
    const snap = await db.readReadingSnapshot({ overview: true });
    const keys = snap.rows.filter(r => r.readerUrl.includes("dandadan")).map(r => r.sourceSeriesKey);
    const row = snap.rows.find(r => r.readerUrl.includes("chainsaw"));
    await withHistory(["positions"], "readwrite", db => {
      db.positions.put({ sourceSeriesKey: row.sourceSeriesKey, chapterKey: row.chapterKey, revision: 1,
        kind: "page", page: 10, total: 26, adapter: "fire", version: 1, observedAt: Date.now() });
    });
    await db.linkReadingSources(db.previewReadingLink(snap, ...keys));
  });
  const shot = async name => {
    if (process.env.YOMICHI_SHOTS) await page.screenshot({ path: process.env.YOMICHI_SHOTS + "/" + name + ".png" });
  };
  await page.goto(route);
  const cards = page.locator(".continue-card");
  const first = cards.first();
  const focus = page.locator(".continue-details");
  const search = page.locator(".history-tools input");
  await first.waitFor();
  assert.equal(await cards.count(), 6);
  assert.equal(await page.locator(".watch-controls").count(), 0);
  assert.equal(await cards.nth(1).locator("progress").getAttribute("value"), "10");
  assert.match(await cards.nth(1).locator(".continue-primary").innerText(), /10/);
  await shot("list");
  await page.click("[data-mode=grid]");
  await shot("grid");
  await page.click("[data-mode=list]");
  await page.click(".watch-settings summary");
  await page.waitForSelector(".notice-options");
  await page.keyboard.press("Escape");
  assert.ok(!await page.locator(".notice-options").isVisible());
  await search.fill("Dandadan");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 1);
  await first.locator(".continue-primary").press("Enter");
  await focus.waitFor();
  await shot("focus");
  assert.ok(await focus.locator(".continue-select").first().evaluate(b => b === document.activeElement));
  await page.keyboard.press("Escape");
  assert.equal(await search.inputValue(), "Dandadan");
  assert.ok(await first.locator(".continue-primary").evaluate(b => b === document.activeElement));
  await search.fill("");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 6);
  await first.locator(".continue-title").click();
  await shot("split");
  const select = focus.locator(".watch-controls select");
  const key = await select.locator("option").last().getAttribute("value");
  await select.selectOption(key);
  await select.focus();
  const old = await select.elementHandle();
  await page.evaluate(async () => {
    const { notifyHistoryChanged } = await import("/src/shared/yomichi-store.js");
    const body = document.querySelector(".history-body");
    await new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (body.hasAttribute("aria-busy")) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(body, { attributes: true, attributeFilter: ["aria-busy"] });
      notifyHistoryChanged("progress");
    });
  });
  assert.ok(await old.evaluate(node => node.isConnected), "an unchanged source keeps the original control");
  assert.equal(await select.inputValue(), key);
  assert.ok(await select.evaluate(b => b === document.activeElement));
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator(".focus-back").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "list " + width);
    if (width === 390) await shot("phone");
    await first.locator(".continue-primary").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "focus " + width);
    if (width === 390) await shot("phone-focus");
  }
  await focus.locator(".continue-choice").filter({ hasText: "253" }).locator(".continue-select").click();
  await first.locator(".continue-info strong").filter({ hasText: "253" }).waitFor();
  assert.equal(await focus.locator("[data-chapter]").count(), 2);
  assert.ok(await page.evaluate(() => document.activeElement.closest("[data-chapter]")?.textContent.includes("253")),
    "after saving, focus stays on the selected chapter");
  await page.click(".focus-back");
  await page.click(".show-history");
  await page.reload();
  await page.waitForSelector(".history-item");
  assert.equal(await page.locator(".history-item").count(), 6);
  await page.click(".show-continue");
  await page.waitForSelector(".continue-card");
  await page.setViewportSize({ width: 1024, height: 520 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    requestAnimationFrame(resolve);
  })));
  const scroll = await page.evaluate(() => scrollY);
  await cards.last().locator(".continue-title").click();
  await first.locator(".continue-title").click();
  await page.locator(".focus-back").click();
  assert.ok(await cards.last().locator(".continue-title").evaluate(b => b === document.activeElement));
  const after = await page.evaluate(() => scrollY);
  assert.ok(Math.abs(scroll - after) < 3, "Restored scroll " + after + " from " + scroll);
  await page.click(".show-updates");
  await page.waitForSelector(".history-message");
  await search.fill("Dandadan");
  await page.click(".history-message button");
  assert.equal(await page.locator(".show-updates").getAttribute("aria-pressed"), "true");
  assert.equal(requests.unexpected, 0);
  console.log("PASS Y12 list, cross-site focus, keyboard, live updates, narrow and saved view");
});
