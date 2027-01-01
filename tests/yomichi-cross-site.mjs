// Run after bun run build. Both tabs use the unpacked extension and a fresh
// local database. No reader site or catalog is contacted to compare sources.
import assert from "node:assert/strict";
import { launchYomichiBrowser } from "./fixture/yomichi.mjs";

const context = await launchYomichiBrowser();
context.setDefaultTimeout(7000);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const base = "chrome-extension://" + id;
  const page = context.pages()[0];
  const other = await context.newPage();
  const errors = [];
  const requests = [];
  context.on("weberror", event => errors.push(event.error().message));
  await context.route(/^https?:/, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await other.goto(base + "/manifest.json");
  await other.evaluate(() => chrome.storage.sync.set({ systemLanguage: "id" }));
  const save = async (title, chapterLabel, readerUrl, age = 0) => {
    const saved = await other.evaluate(async ({ visit, age }) => {
      const db = await import("/src/shared/yomichi-db.js");
      const lastReadAt = Date.now() - age;
      return db.saveReadingVisit(visit, { startedAt: lastReadAt - 5500, lastReadAt });
    }, { visit: { title, chapterLabel, readerUrl }, age });
    assert.ok(saved);
  };
  const korean = "나 혼자만 레벨업";
  const english = "Solo Leveling";
  const original = "https://original.example/read/solo/ko/chapter-";
  const translated = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-";
  await save(korean, "Chapter 12", original + "12", 20000);
  await save(korean, "Chapter 67", original + "67", 15000);
  await save(english, "Chapter 67", translated + "67?edition=official", 12000);
  await save(english, "Chapter 67", translated + "67?edition=fan", 5000);
  await save("SOLO LEVELING", "Chapter 67.5", "https://third.example/series/solo/chapter-67.5", 8000);
  await save(english, "Special 2", "https://fourth.example/read/solo/en/chapter-2?edition=special", 11000);
  await page.bringToFront();
  await page.goto(base + "/src/reader/reader.html#history");
  await page.click(".show-history");
  const items = page.locator(".history-item");
  const rows = count => page.waitForFunction(n => document.querySelectorAll(".history-item").length === n, count);
  const aliases = items.filter({ hasText: korean });
  const review = aliases.locator(".history-review");
  const search = page.locator(".history-tools input");
  const filter = aliases.locator(".history-filter");
  const links = aliases.locator(".history-chapter-link");
  const dialog = page.locator("dialog[open]");
  const options = dialog.locator(".history-option");
  const accept = dialog.locator(".history-accept");
  const menu = page.locator(".history-menu:popover-open");
  const refresh = async () => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".history-body[aria-busy]").waitFor({ state: "hidden" });
  };
  const fit = async () => {
    assert.equal(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog[open]")]
      .every(el => el.scrollWidth <= el.clientWidth)), true, "narrow view should not require horizontal scrolling");
  };
  const manual = async query => {
    await aliases.locator(".history-more").press("Enter");
    await menu.locator("button:focus").waitFor();
    await page.keyboard.press("Enter");
    await dialog.getByRole("searchbox").fill(query);
    assert.equal(await options.count(), 1);
    await options.press("Enter");
  };
  await rows(4);
  assert.equal(await review.count(), 0, "cross-language match requires a manual choice");
  await items.first().locator(".history-review").click();
  assert.equal(await options.count(), 2);
  assert.match(await options.first().innerText(), /third.example/);
  await dialog.getByRole("searchbox").fill("fourth");
  await options.click();
  assert.match(await dialog.innerText(), /Special 2/);
  await dialog.locator(".history-back").click();
  assert.equal(await dialog.getByRole("searchbox").inputValue(), "fourth");
  assert.ok(await options.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 320, height: 690 });
  await manual("MANGAFIRE.TO");
  await fit();
  await accept.click();
  await rows(3);
  assert.equal(await aliases.locator(".history-series strong").innerText(), korean);
  assert.match(await aliases.locator(".history-latest").innerText(), /Chapter 67 · EN · fan[\s\S]*mangafire.to/);
  assert.equal(await aliases.locator(".history-open").getAttribute("href"), translated + "67?edition=fan");
  await aliases.locator(".history-series").click();
  await links.first().waitFor();
  assert.deepEqual(await links.evaluateAll(list => list.map(link => link.href)),
    [translated + "67?edition=fan", translated + "67?edition=official", original + "67", original + "12"]);
  await fit();
  await search.fill(english);
  assert.equal(await aliases.count(), 1);
  await search.fill(korean);
  assert.equal(await items.count(), 1);
  await search.fill("");

  // Another group can match a non-primary alias. Linking the two groups
  // must show every member, even when a dismissal suppresses the suggestion.
  await items.filter({ hasText: "third.example" }).locator(".history-review").click();
  await options.filter({ hasText: "fourth.example" }).click();
  await accept.click();
  await rows(2);
  await review.waitFor();
  await other.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const snapshot = await db.readReadingSnapshot();
    const key = host => snapshot.rows.find(row => new URL(row.readerUrl).host === host).sourceSeriesKey;
    await db.dismissReadingLink(db.previewReadingLink(snapshot, key("mangafire.to"), key("third.example")));
  });
  await refresh();
  assert.equal(await page.locator(".history-review").count(), 0, "decision-only changes refresh both groups");
  await manual("fourth.example");
  assert.equal(await dialog.locator(".history-comparison-row").count(), 4);
  assert.match(await dialog.locator(".history-conflicts").innerText(), /mangafire.to/);
  assert.ok(await accept.isDisabled());
  await fit();
  await dialog.getByRole("checkbox").check();
  await accept.click();
  await rows(1);
  await search.fill("third.example");
  await filter.selectOption("mangafire.to");
  await filter.focus();
  await save(english, "Chapter 68", translated + "68");
  await refresh();
  assert.equal(await aliases.locator(".history-open").getAttribute("href"), translated + "68");
  await links.first().waitFor();
  assert.equal(await links.count(), 3);
  assert.equal(await filter.inputValue(), "mangafire.to");
  assert.ok(await filter.evaluate(el => el === document.activeElement));
  await save(korean, "Chapter 12", original + "12");
  await refresh();
  assert.equal(await aliases.locator(".history-open").getAttribute("href"), original + "12");
  assert.equal(await search.inputValue(), "third.example");
  await search.fill("");
  await other.evaluate(() => chrome.storage.sync.set({ systemLanguage: "en" }));
  await page.waitForSelector('html[lang="en"] .history-filter');
  assert.equal(await filter.inputValue(), "mangafire.to");
  await page.getByRole("button", { name: "Undo" }).click();
  await rows(2);
  assert.equal(await page.locator(".history-review").count(), 0, "undo restores the previous dismissal");
  assert.equal(await aliases.locator(".history-open").getAttribute("href"), original + "12");
  assert.equal(await links.first().getAttribute("href"), translated + "68", "new visits survive undo");

  await page.reload();
  await rows(2);
  assert.equal(await page.locator(".history-undo").count(), 0);
  await aliases.locator(".history-series").click();
  await aliases.locator(".history-manage").click();
  await dialog.getByRole("button", { name: "Separate source" }).click();
  await rows(3);
  assert.equal(await page.locator(".history-review").count(), 0, "split does not suggest the same link again");
  const remaining = items.filter({ hasText: "third.example" });
  await remaining.locator(".history-series").click();
  await remaining.locator(".history-manage").click();
  await dialog.getByLabel("Source", { exact: true }).selectOption({ index: 1 });
  await dialog.getByLabel("Action", { exact: true }).selectOption("source");
  await dialog.locator(".btn-danger").click();
  await dialog.waitFor({ state: "hidden" });
  await remaining.locator(".history-manage").waitFor({ state: "hidden" });
  const kept = await other.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    return (await db.listReadingHistory()).map(row => row.readerUrl);
  });
  assert.deepEqual(kept.sort(), [
    original + "12", original + "67", translated + "67?edition=fan", translated + "67?edition=official",
    translated + "68", "https://third.example/series/solo/chapter-67.5",
  ].sort(), "removing one linked site preserves both editions and the other sources");
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log("PASS Yomichi cross-site review, aliases, two-tab refresh, rereads, grouped override, undo and split");
} finally {
  await context.close();
}
