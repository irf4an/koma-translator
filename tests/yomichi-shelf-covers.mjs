import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver: page, root, requests }) => {
  const png = await page.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const now = Date.now();
    for (const [i, title] of ["Idolatry ·", "Idolatry", "Spy × Family", "Missing", "Skip", "Blocked"].entries()) {
      const readerUrl = "https://mangafire.to/read/book." + i + "/en/chapter-254";
      if (!await saveReadingVisit({ readerUrl, title, chapterLabel: "Chapter 254" },
        { startedAt: now - 8000, lastReadAt: now - i })) throw Error("seed");
    }
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 600;
    canvas.getContext("2d").fillRect(0, 0, 400, 600);
    return canvas.toDataURL().split(",")[1];
  });
  const queries = [], images = [];
  const cdn = "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/";
  await page.route("https://graphql.anilist.co/**", async route => {
    const variables = route.request().postDataJSON().variables;
    queries.push(variables);
    const { search } = variables;
    const titles = search === "Missing" ? [] : search === "Spy × Family" ? ["Spy", "Family"] : [search];
    const media = titles.map(title => ({ title: { english: title }, startDate: { year: 2025 },
      coverImage: { large: title === "Blocked" ? "https://example.com/image.png" : cdn + title + ".png" } }));
    await route.fulfill({ json: { data: { Page: { media } } } });
  });
  await page.route(cdn + "**", route => {
    images.push(route.request().url());
    return route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") });
  });
  await page.goto(root + "/src/reader/reader.html#history");
  await page.click("[data-mode=grid]");
  const art = page.locator(".continue-title .shelf-art");
  assert.equal(await art.first().locator("span").first().textContent(), "ID");
  assert.equal(await art.nth(2).locator("span").first().textContent(), "SF");
  await page.click(".find-covers");
  const rows = page.locator(".shelf-cover-choice");
  const input = index => rows.nth(index).locator("input[type=search]");
  const check = index => rows.nth(index).locator("input[type=checkbox]");
  assert.equal(await rows.count(), 6);
  assert.equal(await input(0).inputValue(), "Idolatry");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".cover-finder", { state: "detached" });
  assert.ok(await page.locator(".find-covers").evaluate(node => node === document.activeElement));
  assert.deepEqual(queries, []);
  await page.click(".find-covers");
  await input(4).fill("");
  await page.click(".cover-query");
  await page.waitForSelector(".cover-save:enabled");
  assert.deepEqual(queries, ["Idolatry", "Spy × Family", "Missing", "Blocked"].map(search => ({ search })));
  assert.deepEqual(images, [cdn + "Idolatry.png", cdn + "Family.png"]);
  assert.equal(await page.locator(".shelf-art img").count(), 0);
  assert.ok(await check(0).isChecked() && await check(1).isChecked());
  assert.ok(!await check(2).isChecked());
  assert.match(await rows.nth(3).innerText(), /No results/);
  assert.ok(await check(5).isDisabled());
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 660 });
    assert.ok(await page.locator(".cover-finder").evaluate(d => d.scrollWidth <= d.clientWidth &&
      d.querySelector("footer").getBoundingClientRect().bottom <= innerHeight));
  }
  await check(1).uncheck();
  await rows.nth(2).locator("select").selectOption({ index: 1 });
  await page.waitForSelector(".cover-save:enabled");
  assert.ok(await check(2).isChecked());
  await input(3).fill("Alias");
  await input(5).fill("");
  await page.click(".cover-query");
  await page.waitForSelector(".cover-save:enabled");
  assert.ok(await check(3).isChecked());
  assert.deepEqual(queries.slice(4), [{ search: "Alias" }]);
  await page.click(".cover-save");
  await page.waitForFunction(() => document.querySelectorAll(".shelf-art img").length === 3);
  const count = queries.length;
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".shelf-art img").length === 3);
  assert.equal(queries.length, count);
  assert.ok(await art.nth(0).locator("img").isVisible());
  assert.equal(await art.nth(1).locator("img").count(), 0);
  assert.equal(await art.count(), 6);
  assert.equal(await page.locator(".shelf-identity strong").nth(3).textContent(), "Missing");

  // A local pick saved while the preview is open wins the race.
  await art.nth(1).click();
  await page.click(".focus-advanced summary");
  await page.click(".cover-search-one");
  assert.equal(await rows.count(), 1);
  await page.click(".cover-query");
  await page.waitForSelector(".cover-save:enabled");
  await page.evaluate(async () => {
    const { saveCover } = await import("/src/shared/yomichi-covers.js");
    const { readReadingSnapshot } = await import("/src/shared/yomichi-db.js");
    const row = (await readReadingSnapshot({ overview: true })).rows.find(r => r.title === "Idolatry");
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp"));
    if (!await saveCover(row.sourceSeriesKey, row.lastReadAt, blob)) throw Error("local cover");
  });
  await page.click(".cover-save");
  await page.waitForFunction(() => document.querySelector(".continue-details img")?.naturalWidth === 80);
  assert.match(await page.innerText(".history-status"), /Some covers/);
  await page.keyboard.press("Escape");
  await page.click(".find-covers");
  const started = page.waitForRequest("https://graphql.anilist.co/**");
  await page.route("https://graphql.anilist.co/**", async route => {
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.fulfill({ json: { data: { Page: { media: [] } } } });
  }, { times: 1 });
  const before = queries.length;
  await page.click(".cover-query");
  await started;
  await page.keyboard.press("Escape");
  await page.waitForSelector(".cover-finder", { state: "detached" });
  await page.waitForTimeout(950);
  assert.equal(queries.length, before);
  assert.equal(requests.unexpected, 0);
  console.log("PASS shelf cover privacy, deduplication, preview, aliases, small screens, offline reload and concurrent local pick");
});
