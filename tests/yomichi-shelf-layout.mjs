import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver: page, root, requests }) => {
  const route = root + "/src/reader/reader.html#history";
  await page.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    const db = await import("/src/shared/yomichi-db.js");
    const { withHistory } = await import("/src/shared/yomichi-store.js");
    const now = Date.now();
    for (let i = 0; i <= 52; i++) {
      const readerUrl = i === 52 ? "https://v8.kiryuu.to/manga/dandadan/chapter-253.845692" :
        "https://mangafire.to/read/book." + i + "/en/chapter-254";
      const title = i >= 51 ? "Dandadan" : "Series " + i;
      if (!await db.saveReadingVisit({ readerUrl, title, chapterLabel: "Chapter " + (i === 52 ? 253 : 254) },
        { startedAt: now - 8000, lastReadAt: now - i })) throw Error("seed");
    }
    const snap = await db.readReadingSnapshot({ overview: true });
    const keys = snap.rows.filter(r => r.title === "Dandadan").map(r => r.sourceSeriesKey);
    await db.linkReadingSources(db.previewReadingLink(snap, ...keys));
    await withHistory(["watches"], "readwrite", ({ watches }) => {
      for (const row of snap.rows) {
        const sourceKey = row.sourceSeriesKey;
        watches.put({ sourceKey, anchorKey: sourceKey, paused: true, revision: crypto.randomUUID(),
          unseen: Number(keys.includes(sourceKey)), releaseLabel: "Chapter 255" });
      }
    });
  });
  await page.goto(route);
  await page.waitForSelector(".continue-card");
  const count = mode => page.locator(".show-" + mode + " .shelf-count").textContent();
  assert.equal(await count("watched"), "52");
  assert.equal(await count("updates"), "1");
  assert.equal(await page.locator(".continue-card").count(), 50);
  const search = page.locator(".lib-search-input");
  await page.click("[data-mode=grid]");
  await page.click(".show-updates");
  await page.locator(".cover-release").waitFor();
  await search.fill("nothing");
  await page.waitForSelector(".history-message");
  assert.equal(await count("updates"), "1");
  await page.click(".history-message button");
  await page.locator(".cover-release").waitFor();
  const art = page.locator(".continue-title .shelf-art").first();
  await art.click();
  const panel = page.locator(".continue-details");
  await panel.locator(".focus-advanced summary").click();
  assert.ok(await panel.locator(".history-match").isVisible());
  assert.ok(await panel.locator(".history-manage").isVisible());
  const cover = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 600;
    const context = canvas.getContext("2d");
    context.fillStyle = "#ee8960";
    context.fillRect(0, 0, 400, 600);
    return canvas.toDataURL().split(",")[1];
  });
  await panel.locator("input[type=file]").setInputFiles({ name: "cover.png", mimeType: "image/png",
    buffer: Buffer.from(cover, "base64") });
  await panel.locator(".shelf-art img").waitFor();
  await panel.locator(".cover-remove").waitFor();
  await page.keyboard.press("Escape");
  await art.locator("img").waitFor();
  assert.equal(await count("updates"), "1");
  await page.reload();
  await page.waitForSelector('[data-mode=grid][aria-pressed=true]');
  await page.click(".show-watched");
  await page.waitForSelector(".history-load-more");
  await page.click(".history-load-more");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 52);
  await search.fill("dandadan");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 1);
  assert.equal(await count("watched"), "52");
  assert.match(await page.innerText(".history-stats"), /Search results · 1/);
  const image = art.locator("img");
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector(".shelf-art img")?.naturalWidth === 240);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
    await art.click();
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "dandadan");
    assert.ok(await page.locator(".continue-title").evaluate(b => document.activeElement === b));
  }
  // Move the cover to the other linked site's slot. The active source stays
  // unchanged and the borrowed art disappears from it when the work splits.
  const primary = await art.getAttribute("data-cover");
  const other = await page.evaluate(async primary => {
    const { readReadingSnapshot } = await import("/src/shared/yomichi-db.js");
    const { saveCover, readCover } = await import("/src/shared/yomichi-covers.js");
    const { notifyHistoryChanged } = await import("/src/shared/yomichi-store.js");
    const { rows, works } = await readReadingSnapshot();
    const key = works[0].members.find(member => member !== primary);
    const stamp = source => rows.find(r => r.sourceSeriesKey === source).lastReadAt;
    if (!await saveCover(key, stamp(key), await readCover(primary)) ||
        !await saveCover(primary, stamp(primary), null)) throw Error("Reassign test cover");
    notifyHistoryChanged("cover");
    return key;
  }, primary);
  await page.waitForFunction(key => document.querySelector(".continue-title .shelf-art img")?.parentElement.dataset.cover === key, other);
  await page.evaluate(async () => {
    const { splitReadingSource, readReadingSnapshot } = await import("/src/shared/yomichi-db.js");
    const { notifyHistoryChanged } = await import("/src/shared/yomichi-store.js");
    const [work] = (await readReadingSnapshot()).works;
    await splitReadingSource(work, work.members[1]);
    notifyHistoryChanged();
  });
  await page.click(".show-continue");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 2);
  assert.equal(await page.locator(".continue-card [data-cover]").count(), 1);
  await page.locator(".continue-card [data-cover]").click();
  await panel.locator(".focus-advanced summary").click();
  await panel.locator(".cover-remove").press("Enter");
  await page.waitForFunction(() => !document.querySelector("[data-cover]"));
  assert.ok(await panel.locator(".cover-pick").evaluate(node => document.activeElement === node));
  assert.equal(requests.documents + requests.images + requests.unexpected, 0);
  console.log("PASS Y12.4–6 unique counts beyond page one, focus, grid, persistence, split, cover, offline");
});
