// Opt-in inspection of public series metadata. No extension data or catalogue API.
import assert from "node:assert/strict";
import { coverCandidate, seriesCover } from "../src/content/yomichi-cover.js";
import { thumbnail } from "../src/shared/yomichi-thumbnail.js";
import { chromium } from "playwright-core";

import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCustomSite } from "../src/shared/sites.js";
import { waitUntil } from "./fixture/yomichi.mjs";

const temp = await mkdtemp(join(tmpdir(), "y12-covers-"));
const ext = join(temp, "extension");
let browser;
try {
  for (const name of ["src", "dist", "img"]) await cp(name, join(ext, name), { recursive: true });
  const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
  manifest.host_permissions.push("*://*.v8.kiryuu.to/*");
  await writeFile(join(ext, "manifest.json"), JSON.stringify(manifest));
  browser = await chromium.launchPersistentContext(join(temp, "profile"), {
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    args: ["--enable-unsafe-extension-debugging"], ignoreDefaultArgs: ["--disable-extensions"], headless: true,
  });
  const session = await browser.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: ext });
  const driver = await browser.newPage();
  const root = "chrome-extension://" + id;
  await driver.goto(root + "/manifest.json");
  const { site } = buildCustomSite({ name: "Kiryuu", url: "https://v8.kiryuu.to/manga/dandadan/" });
  await driver.evaluate(async site => {
    await chrome.storage.local.set({ customSites: [site], siteFeatures: {
      [site.host]: { translation: false, yomichi: true },
    } });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const now = Date.now();
    if (!await saveReadingVisit({ title: "Dandadan", chapterLabel: "Chapter 253",
      readerUrl: "https://v8.kiryuu.to/manga/dandadan/chapter-253.845692" },
      { startedAt: now - 6500, lastReadAt: now })) throw Error("Seed failed");
  }, site);
  let verified = 0;
  for (const url of ["https://mangakatana.com/manga/dandadan.25818", "https://manga-oni.com/manga/dandadan/",
    "https://v8.kiryuu.to/manga/dandadan/"]) {
    const page = await browser.newPage();
    await page.route("**/*", async route => {
      const req = route.request();
      if (req.resourceType() === "document" && req.url() === url) {
        const response = await route.fetch({ maxRedirects: 0, timeout: 12000 });
        return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "script-src 'none'" } });
      }
      const allow = req.resourceType() === "image" && new URL(req.url()).origin === new URL(url).origin &&
          url.includes("kiryuu") && req.url().includes("/wp-content/uploads/");
      return allow ? route.continue() : route.abort();
    });
    try {
      const response = await page.goto(url, { waitUntil: "load", timeout: 16000 });
      console.log(new URL(url).host, response.status(), await page.evaluate(() => {
        const og = document.querySelector('meta[property="og:image"]')?.content;
        const images = [...document.images].filter(img => img.src === og || og && img.dataset.src === og);
        return { title: document.title.slice(0, 60), og: !!og, sameOrigin: !!og &&
          new URL(og, location.href).origin === location.origin, matches: images.length,
          cover: images.filter(img => img.alt.toLowerCase() === "dandadan" && !img.closest("#chapter-list"))
            .map(img => [img.naturalWidth, img.naturalHeight, img.alt]),
          loaded: images.filter(img => img.complete && img.naturalWidth && img.currentSrc === og).length,
          h1: document.querySelector("h1")?.textContent.trim() };
      }));
      if (url.includes("kiryuu")) {
        const data = await page.evaluate(`(async () => {
          ${thumbnail}
          ${coverCandidate}
          ${seriesCover}
          const encoded = await seriesCover(document, location.href, "Dandadan");
          return [encoded?.encoded?.length, !!await seriesCover(document, location.href, "Other"),
            !!await seriesCover(document, location.href + "chapter-1.12345", "Dandadan")];
        })()`);
        assert.ok(data[0] > 0 && data[0] <= 87400 && !data[1] && !data[2]);
        await waitUntil(() => driver.evaluate(async () => {
          const { readCover } = await import("/src/shared/yomichi-covers.js");
          return !!await readCover("v8.kiryuu.to|slug|dandadan");
        }), "Automatic cover did not reach IndexedDB");
        await driver.goto(root + "/src/reader/reader.html#history");
        await driver.bringToFront();
        await driver.click("[data-mode=grid]");
        await driver.waitForFunction(() => document.querySelector(".shelf-art img")?.naturalHeight > 0,
          null, { timeout: 6000 });
        verified++;
      }
    }
    finally { await page.close(); }
  }
  assert.equal(verified, 1);
  console.log("PASS Kiryuu public series cover, mismatch and chapter exclusion");
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
