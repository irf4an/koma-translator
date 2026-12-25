// Run with playwright-core and Chrome from the extension root.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
try {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1366, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/src/")) return route.fulfill({ path: "." + path });
    return route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/src/reader/reader.css"><div id="root"></div>',
    });
  });
  const id = "https://example.test/series/chapter-1::original";
  await page.goto("https://reader.test/?chapter=" + encodeURIComponent(id));
  await page.evaluate(async id => {
    chrome.i18n = { getUILanguage: () => "en" };
    chrome.storage = { sync: { get: async () => ({}) } };
    const { openChapterDb } = await import("/src/shared/chapter-db.js");
    const db = await openChapterDb();
    const tx = db.transaction(["chapters", "pages"], "readwrite");
    tx.objectStore("chapters").put({ id, title: "Example", mode: "original", pageCount: 41, status: "complete" });
    for (let i = 0; i < 41; i++) {
      const height = i === 40 ? 100 : i === 5 ? 600 : 1300;
      const blob = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${height}"/>`], { type: "image/svg+xml" });
      tx.objectStore("pages").put({ key: id + "#" + i, chapterId: id, pageIndex: i, width: 900, height, blob });
    }
    await import("/src/reader/main.js");
  }, id);

  const rail = page.locator(".reader-page-rail");
  const markers = rail.getByRole("button");
  const counter = page.locator(".reader-page-counter");
  const navbar = page.locator(".reader-topbar");
  const navbarHidden = () => navbar.evaluate(node => node.classList.contains("is-hidden"));
  async function checkPage(number) {
    await rail.locator(`[aria-current="page"][data-page="${number}"]`).waitFor();
    assert.equal(await rail.locator("[aria-current]").count(), 1);
    assert.equal(await counter.evaluate(node => node.selectedIndex + 1), number);
    assert.equal(await page.evaluate(id =>
      JSON.parse(localStorage.getItem("koma_reader_progress_v1")).chapters[id].pageIndex + 1, id), number);
  }
  await checkPage(1);
  assert.equal(await markers.count(), 41);
  const frame = page.locator(".reader-page-frame").nth(2);
  const before = await frame.boundingBox();
  const collapsed = await rail.boundingBox();
  await markers.nth(2).hover();
  assert.ok((await rail.boundingBox()).width > collapsed.width);
  assert.equal(await markers.nth(2).evaluate(node => getComputedStyle(node, "::after").content), '"3"');
  assert.deepEqual(await frame.boundingBox(), before);
  await markers.nth(2).click();
  await checkPage(3);
  assert.ok(Math.abs((await frame.boundingBox()).y - collapsed.y - 8) < 1);
  await page.mouse.move(300, 300);
  assert.equal((await rail.boundingBox()).width, collapsed.width);
  assert.equal(await navbarHidden(), false);
  await page.mouse.wheel(0, 1150);
  await checkPage(4);
  assert.equal(await navbarHidden(), true);
  await page.mouse.wheel(0, -1150);
  await checkPage(3);
  assert.equal(await navbarHidden(), true);
  await page.mouse.move(400, 10);
  assert.equal(await navbarHidden(), true);
  await page.mouse.click(683, 360);
  assert.equal(await navbarHidden(), false);
  await page.mouse.wheel(0, -1150);
  await checkPage(2);
  assert.equal(await navbarHidden(), true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await checkPage(1);
  assert.equal(await navbarHidden(), true);
  await counter.focus();
  assert.equal(await navbarHidden(), false);
  await page.mouse.click(683, 360);
  assert.equal(await navbarHidden(), true);
  console.log("PASS navbar stays hidden on scroll reversal, top edge and hover, reopens on tap or focus");
  await markers.last().click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkPage(41);
  await markers.first().click();
  await checkPage(1);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await checkPage(41);
  await page.mouse.click(683, 360);
  assert.equal(await navbarHidden(), false);
  await counter.selectOption({ index: 5 });
  await checkPage(6);
  const layout = page.locator(".layout-trigger");
  const panel = page.locator(".layout-panel");
  async function choose(value) {
    await panel.locator(`button[value="${value}"]`).click();
  }
  await layout.click();
  await choose("single");
  await page.keyboard.press("Escape");
  await markers.nth(8).click();
  await checkPage(9);
  assert.equal(await page.locator(".reader-single-canvas img").getAttribute("alt"), "Page 9");
  await page.keyboard.press("ArrowDown");
  await checkPage(10);
  await page.setViewportSize({ width: 375, height: 680 });
  await page.waitForFunction(() => Math.abs(document.querySelector(".reader-page-rail").getBoundingClientRect().top -
    document.querySelector(".reader-topbar").offsetHeight) < 1);
  await page.keyboard.press("Home");
  await checkPage(1);
  console.log("PASS reader page rail hover, scrolling, jumps, single page, keyboard and resize");

  const canvas = page.locator(".reader-single-canvas");
  async function checkSpread(...numbers) {
    const images = await canvas.locator("img").evaluateAll(nodes => nodes.map(img => img.alt));
    assert.deepEqual(images, numbers.map(n => "Page " + n));
    assert.equal(await counter.locator("option:checked").textContent(), numbers.join("–") + " / 41");
  }
  await layout.click();
  await choose("double");
  await checkSpread(1, 2);
  assert.equal(await canvas.getAttribute("dir"), "rtl");
  assert.ok(await panel.evaluate(node => node.getBoundingClientRect().right <= innerWidth));
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1366, height: 720 });
  await page.keyboard.press("ArrowLeft");
  await checkSpread(3, 4);
  assert.ok((await canvas.locator("img").first().boundingBox()).x > (await canvas.locator("img").last().boundingBox()).x);
  const zoom = page.locator(".reader-topbar .seg-btn");
  await zoom.nth(1).click();
  assert.ok(await canvas.evaluate(node => node.scrollWidth === node.clientWidth));
  await zoom.nth(2).click();
  assert.equal((await canvas.locator("img").first().boundingBox()).width, 900);
  await zoom.first().click();
  assert.ok(await canvas.evaluate(node => node.scrollWidth === node.clientWidth && node.scrollHeight === node.clientHeight));
  await page.locator(".page-next").click();
  await checkSpread(5);
  await page.locator(".page-next").click();
  await checkSpread(6);
  await page.locator(".page-prev").click();
  await checkSpread(5);
  await layout.click();
  await panel.getByRole("switch").first().click();
  await checkSpread(4, 5);
  await choose("ltr");
  await page.keyboard.press("Escape");
  await markers.first().click();
  await checkSpread(1);
  await page.keyboard.press("ArrowRight");
  await checkSpread(2, 3);
  const rect = await canvas.boundingBox();
  const y = rect.y + rect.height / 2;
  await page.mouse.click(rect.x + rect.width * 0.85, y);
  await checkSpread(4, 5);
  async function swipeRight() {
    await page.mouse.move(400, y);
    await page.mouse.down();
    await page.mouse.move(650, y, { steps: 5 });
    await page.mouse.up();
  }
  await swipeRight();
  await checkSpread(2, 3);
  await layout.click();
  await panel.getByRole("switch").last().click();
  await page.keyboard.press("Escape");
  await swipeRight();
  await checkSpread(2, 3);
  await markers.nth(4).click();
  await checkSpread(4, 5);
  await page.reload();
  await page.evaluate(async () => {
    chrome.i18n = { getUILanguage: () => "id" };
    chrome.storage = { sync: { get: async () => ({ systemLanguage: "id" }) } };
    await import("/src/reader/main.js");
  });
  await canvas.waitFor();
  assert.equal(await canvas.getAttribute("dir"), "ltr");
  assert.equal(await counter.locator("option:checked").textContent(), "4–5 / 41");
  await layout.click();
  assert.equal(await panel.getByRole("switch").first().isChecked(), true);
  assert.equal(await panel.getByRole("switch").last().isChecked(), false);
  await choose("single");
  assert.equal(await canvas.locator("img").getAttribute("alt"), "Halaman 5");
  await choose("vertical");
  await page.keyboard.press("Escape");
  await checkPage(5);
  console.log("PASS double spreads, offset, wide pages, reading order, taps, swipe and exact page selection");
} finally {
  await browser.close();
}
