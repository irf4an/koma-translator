import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver, root, history }) => {
  const checks = await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    const db = await import("/src/shared/yomichi-db.js");
    const { lookupHint } = await import("/src/popup/yomichi.js");
    const now = Date.now() - 10000;
    const write = async (host, title, n, offset) => {
      const readerUrl = "https://" + host + "/read/solo/en/chapter-" + n;
      const lastReadAt = now + offset;
      const row = { title, readerUrl, chapterLabel: "Chapter " + n };
      if (!await db.saveReadingVisit(row, { lastReadAt, startedAt: lastReadAt - 6000 })) throw Error("Save failed");
      return row;
    };
    for (let n = 1; n <= 53; n++) await write("one.example", "Solo", n, n);
    const current = await write("one.example", "Solo", 2, 100);
    await write("one.example", "Old title", 54, 54); // a later delivery with an earlier timestamp
    await write("two.example", "SOLO", 5, 2);
    await write("three.example", "다른 제목", 8, 1);
    const { rows } = await db.readReadingSnapshot();
    const [a, b, c] = rows.map(row => row.sourceSeriesKey);
    const plan = async (x, y) => db.previewReadingLink(await db.readReadingSnapshot(), x, y);
    await db.dismissReadingLink(await plan(a, c));
    const before = await lookupHint(current.readerUrl, current);
    await db.linkReadingSources(await plan(b, c));
    const after = await lookupHint(current.readerUrl, current);
    return [before.host, after, rows[0].chapterLabel];
  });
  assert.deepEqual(checks, ["two.example", null, "Chapter 2"], "dismissed alias vetoes a whole work");
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.click(".show-history");
  const first = driver.locator(".history-item").first();
  await first.locator(".history-series").click();
  const chapters = first.locator(".history-chapter-link");
  await chapters.first().waitFor();
  assert.equal(await chapters.count(), 50);
  assert.match(await chapters.first().innerText(), /Chapter 2 /);
  assert.match(await first.innerText(), /54 chapters/);
  await first.locator(".history-load-more").click();
  assert.equal(await chapters.count(), 54);
  assert.match(await chapters.last().innerText(), /Chapter 1 /);
  await first.locator(".history-series").click();
  await driver.click(".history-clear");
  const dialog = driver.locator("dialog[open]");
  await dialog.locator(".btn-danger").waitFor();
  await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Solo", chapterLabel: "Chapter 55",
      readerUrl: "https://one.example/read/solo/en/chapter-55" }, { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  await dialog.locator(".btn-danger").click();
  await driver.getByText(/history changed in another tab/).waitFor();
  assert.equal((await history()).length, 57);
  console.log("PASS summary ordering, alias dismissal, paged chapters and stale clear");
});
