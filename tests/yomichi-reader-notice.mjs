import assert from "node:assert/strict";
import { readerNotice } from "../src/shared/yomichi-reader-notice.js";
import { withReaderFixture } from "./fixture/yomichi.mjs";

const row = (host, lastReadAt) => ({ sourceSeriesKey: host + "|slug|dandadan", lastReadAt });
const current = row("mangafire.to", 256);
const old = row("weebcentral.com", 254);
const recent = row("mangafire.to", 255);
assert.equal(readerNotice(current, []), true);
assert.equal(readerNotice(current, [old, recent]), false);
assert.equal(readerNotice(current, [recent, old]), false);
assert.equal(readerNotice(current, [old]), true);
assert.equal(readerNotice(current, [old, null]), false);
assert.equal(readerNotice(current, [row("other", 257)]), false);

await withReaderFixture(async ({ driver }) => {
  const actual = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const outcomes = [];
    let stamp = Date.now() - 2000;
    async function visit(site, n) {
      const readerUrl = site === "fire" ? "https://mangafire.to/read/dandadan.a3c/en/chapter-" + n :
        "https://weebcentral.com/chapters/ch" + n;
      const answer = await db.saveReaderVisit({ readerUrl, title: "Dandadan", chapterLabel: "Chapter " + n },
        { startedAt: stamp - 6500, lastReadAt: ++stamp });
      outcomes.push(answer.announce);
    }
    await visit("weeb", 254);
    await visit("fire", 255);
    const snapshot = await db.readReadingSnapshot();
    await db.linkReadingSources(db.previewReadingLink(snapshot, ...snapshot.rows.map(r => r.sourceSeriesKey)));
    await visit("fire", 256);
    await visit("fire", 256);
    await visit("fire", 255);
    await visit("weeb", 257);
    await visit("weeb", 258);
    await visit("fire", 256);
    return outcomes;
  });
  assert.deepEqual(actual, [true, true, false, false, false, true, false, false]);
  console.log("PASS Y13 first visit, linked switch, same-site continuation, reload and reread");
});

await withReaderFixture(async ({ context, driver, history, waitForReader }) => {
  const page = context.pages()[0];
  const base = "https://mangafire.to/read/dandadan.a3c/en/chapter-";
  await page.setViewportSize({ width: 640, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await driver.evaluate(() => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { translation: false, yomichi: true } },
  }));
  await page.bringToFront();
  await page.goto(base + "255");
  await waitForReader(page, true);
  await page.goto(base + "256");
  await page.evaluate(() => { document.title = "Dandadan " + "A".repeat(110) + " Chapter 256"; });
  await waitForReader(page, true);
  await driver.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.setZoom(tab.id, 2);
  });
  const toast = page.locator(".koma-yomichi-saved");
  await toast.waitFor();
  assert.equal(await toast.count(), 1);
  assert.ok(await toast.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
      document.activeElement !== el && getComputedStyle(el).pointerEvents === "none";
  }));
  const rows = await history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chapterLabel, "Chapter 256");
  await toast.waitFor({ state: "detached" });
  await page.reload();
  await waitForReader(page, true);
  await page.waitForTimeout(6000);
  assert.equal(await toast.count(), 0);
  console.log("PASS Y13 rapid navigation, narrow viewport, 200% zoom, reduced motion and repeat visit");
});
