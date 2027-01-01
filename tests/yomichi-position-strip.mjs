import assert from "node:assert/strict";
import { withReaderFixture, waitUntil } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, waitForReader }) => {
  const page = context.pages()[0];
  const url = "https://www.webtoons.com/en/action/solo/ep-67/viewer?title_no=123&episode_no=67";
  await page.route(url, route => route.fulfill({ contentType: "text/html", body:
    "<title>Solo Leveling Chapter 67</title><style>body{margin:0}img{width:50vw;display:block;margin:auto}</style>" +
    '<main id="_imageList">' + Array.from({ length: 8 }, (_, i) =>
      '<img data-image-id="img' + i + '" src="/page.svg">').join("") + "</main>" }));
  await page.route("**/page.svg", route => route.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="1000"><rect width="640" height="1000"/></svg>' }));
  await driver.evaluate(() => chrome.storage.local.set({
    siteFeatures: { "webtoons.com": { translation: false, yomichi: true } }, "yomichi.auto.webtoons.com": true,
  }));
  const state = () => driver.evaluate(async url =>
    (await import("/src/shared/yomichi-position-db.js")).positionState(url), url);
  await page.goto(url);
  await page.bringToFront();
  await waitForReader(page, true);
  await page.mouse.wheel(0, 3200);
  await waitUntil(async () => (await state())?.position?.imageId === "img3", "strip position missing");
  const saved = await state();
  assert.equal(saved.position.ratio, 0.48);
  await page.goto("about:blank");
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto(url);
  await page.waitForFunction(() => Math.abs(scrollY - 2504) < 2);
  await page.goto("about:blank");
  await page.goto(url);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => scrollY), 200);
  await driver.evaluate(async () => (await import("/src/shared/yomichi-db.js")).clearReadingHistory());
  assert.equal(await state(), null);
  assert.equal(await driver.evaluate(async row =>
    !!(await (await import("/src/shared/yomichi-position-db.js")).readPositions([row]))[0], saved.visit), false);
  console.log("PASS WEBTOON strip resize, manual cancellation and position cleanup");
});
