// Opt-in release gate. Temporary Chrome profile, fixed public reader pages.
// Never store images or page content. Check the actual renderer's controls.
import { chromium } from "playwright-core";
import { endSample } from "../src/content/yomichi-end.js";
const browser = await chromium.launch({ headless: true,
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  for (const [adapter, url] of [
    ["fire", "https://mangafire.to/title/qky25-katabami-to-ougon/chapter/p7xw5m"],
    ["webtoon", "https://www.webtoons.com/en/fantasy/tower-of-god/season-3-ep-234/viewer?episode_no=652&title_no=95"],
  ]) {
    const page = await browser.newPage();
    await page.route(/^https?:/, route => {
      const r = route.request(), host = new URL(r.url()).hostname;
      const ok = r.method() === "GET" && (host === new URL(url).hostname ||
        /(^|\.)(mfcdn\.nl|pstatic\.net|webtoons\.com)$/.test(host));
      return ok ? route.continue() : route.abort();
    });
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      const selector = adapter === "fire" ? ".reader-page[data-index]" : "#_imageList img";
      await page.waitForSelector(selector, { timeout: 20000 });
      await page.addScriptTag({ content: endSample.toString() });
      const info = await page.evaluate(({ selector, adapter }) => {
        const nodes = document.querySelectorAll(selector);
        const counter = document.querySelector('button.reader-progress__segment[aria-label^="Page 1 of "]');
        const total = adapter === "fire" ? Number(counter?.ariaLabel?.split(" ").at(-1)) :
          Number(document.querySelector("#_imageList")?.dataset.imageCount);
        return { total: total || null, indexed: adapter === "fire" ||
          nodes[0]?.dataset.imageIndex !== undefined };
      }, { selector, adapter });
      const samples = [];
      if (info.total && info.indexed) {
        for (const n of [1, Math.ceil(info.total / 2), info.total, 1]) {
          const target = adapter === "fire" ? selector + '[data-index="' + (n-1) + '"]' :
            selector + '[data-image-index="' + (n-1) + '"]';
          const control = page.locator('button[aria-label="Page ' + n + ' of ' + info.total + '"]').first();
          if (adapter === "fire" && await control.count()) await control.click({ timeout: 3000 });
          const node = page.locator(target).first();
          await node.evaluate(el => el.scrollIntoView({ block: "end" }), null, { timeout: 4000 });
          await page.waitForTimeout(2200);
          samples.push(await node.evaluate((anchor, { n, adapter, total }) => {
            const sample = endSample({ anchor, activePage: n, total, adapter,
              view: { top: 0, height: innerHeight } }, img => img?.complete && img.naturalHeight > 80);
            return sample?.end ?? null;
          }, { n, adapter, total: info.total }));
        }
      }
      console.log(JSON.stringify({ adapter, ...info, samples, eligible:
        JSON.stringify(samples) === JSON.stringify([false, false, true, false]) }));
    } catch (error) { console.log(JSON.stringify({ adapter, unavailable: error.name })); }
    finally { await page.close(); }
  }
} finally { await browser.close(); }
