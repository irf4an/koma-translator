import assert from "node:assert/strict";
import { customHost, withReaderFixture, waitUntil } from "./fixture/yomichi.mjs";
import { buildCustomSite } from "../src/shared/sites.js";
import { trustedPoster } from "../src/background/yomichi-cover.js";
import { coverMatches } from "../src/shared/yomichi-covers.js";

const fire = "https://mangafire.to/title/3r5x9-dandadann";
const src = "https://s.mfcdn.nl/images/poster/1/86/186049ac54f97a8aaf0eb16857e998ae.webp";
const weeb = "https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan";
const remote = "https://temp.compsci88.com/cover/normal/01J76XYEMWA55C7XTZHP1HNARM.webp";
const chapter = "https://weebcentral.com/chapters/01MAYJYWD9R2KGA088PQS7K1Z9";
const title = "Dandadan";
assert.ok(trustedPoster(fire, src) && trustedPoster(weeb, remote));
assert.ok(!trustedPoster(fire, src + "?token=a") && !trustedPoster(weeb, src) &&
  !trustedPoster(weeb, remote.replace("ARM", "XYZ")));
assert.ok(!coverMatches(weeb, { title, readerUrl: chapter }, { title, links: [chapter + "other"] }));
assert.ok(!coverMatches(fire, { title, readerUrl: fire.replace("3r5x9", "3r5x8") + "/chapter/234" }, { title }));
assert.ok(coverMatches("https://comix.li/title/book", { title, readerUrl: "https://comix.li/title/book/123-chapter-41" }, { title }));

await withReaderFixture(async ({ context, driver, root, waitForReader, history }) => {
  const page = context.pages()[0];
  const checks = await driver.evaluate(async () => {
    const { seriesCover } = await import("/src/content/yomichi-cover.js");
    const page = "https://comix.li/title/book";
    const doc = new DOMParser().parseFromString(
      '<h1>Idolatry</h1><div class="poster"><img alt="Idolatry" src="https://comix.li/images/covers/a.jpg"></div>',
      "text/html");
    const img = doc.images[0];
    // DOMParser does not load subresources. Model a pending image explicitly.
    Object.defineProperty(img, "complete", { value: false });
    const waiting = seriesCover(doc, page, "Idolatry");
    img.src = "https://comix.li/images/covers/b.jpg";
    img.dispatchEvent(new Event("load"));
    const swapped = await waiting;
    const { coverCandidate } = await import("/src/content/yomichi-cover.js");
    const candidate = () => coverCandidate(doc, page, "Idolatry")?.src;
    const valid = candidate() === img.src;
    const duplicate = img.cloneNode();
    Object.defineProperty(duplicate, "complete", { value: false });
    duplicate.src = "https://comix.li/images/covers/c.jpg";
    img.after(duplicate);
    const ambiguous = candidate();
    duplicate.remove();
    img.parentNode.classList.add("chapter-list");
    return valid && !swapped && !ambiguous && !candidate();
  });
  assert.ok(checks, "reject changed, ambiguous and chapter-list images");
  const custom = "https://" + customHost + "/manga/dandadan/";
  const { site } = buildCustomSite({ name: "Auto Covers", url: custom });
  const seed = await driver.evaluate(async ({ site, custom, chapter, fire }) => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    const active = { translation: false, yomichi: true };
    await chrome.storage.local.set({ customSites: [site], siteFeatures: {
      [site.host]: active, "mangafire.to": active, "weebcentral.com": active,
    } });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const now = Date.now();
    for (const [i, readerUrl] of [chapter, fire + "/chapter/6051v47", custom + "chapter-257"].entries()) {
      if (!await saveReadingVisit({ readerUrl, chapterLabel: "Chapter 257", title: "Dandadan" },
        { startedAt: now - 7000, lastReadAt: now - i })) throw Error("seed");
    }
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 600;
    canvas.getContext("2d").fillRect(0, 0, 400, 600);
    return canvas.toDataURL("image/webp").split(",")[1];
  }, { site, custom, chapter, fire });
  const cdnCalls = [];
  const image = async route => {
    if (route.request().serviceWorker()) {
      cdnCalls.push(route.request().url());
      assert.equal(route.request().headers().referer, undefined);
    } else if (route.request().url() === src) {
      // The cross-site hint may settle before the original poster finishes loading.
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    return route.fulfill({ contentType: "image/webp", body: Buffer.from(seed, "base64") });
  };
  for (const url of [src, remote, "https://" + customHost + "/art.webp", "https://mangafire.to/art.webp"])
    await context.route(url, image);
  const saved = () => driver.evaluate(async () => {
    const { readReadingSnapshot } = await import("/src/shared/yomichi-db.js");
    return [...(await readReadingSnapshot({ overview: true, shelfOverview: true })).covers];
  });
  const visit = async (url, markup, name = title) => {
    await page.route(url, route => route.fulfill({ contentType: "text/html",
      body: "<title>" + name + "</title><h1>" + name + "</h1>" + markup }));
    await page.bringToFront();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await waitForReader(page, true);
  };
  await visit(fire, '<div class="hero__poster"><img src="' + src + '" alt="Dandadan"></div>');
  await waitUntil(async () => (await saved()).length === 1, "MangaFire cover failed");
  await page.reload();
  await page.waitForTimeout(1300);
  assert.deepEqual(cdnCalls, [src]);
  await visit(weeb, '<img alt="Dandadan cover" src="' + remote + '"><div id="chapter-list"><a href="' +
    chapter + 'other">Chapter 258</a></div><button>Show All Chapters</button>');
  await page.waitForTimeout(950);
  assert.equal((await saved()).length, 1);
  await page.evaluate(url => {
    document.querySelector("button").onclick = () => {
      document.querySelector("#chapter-list a").href = url;
    };
  }, chapter);
  await page.getByText("Show All Chapters").click();
  await waitUntil(async () => (await saved()).length === 2, "WeebCentral cover failed");
  assert.deepEqual(cdnCalls, [src, remote]);
  await visit(custom, '<script type="application/ld+json">{"name":"Dandadan","image":"/art.webp"}</script>' +
    '<img alt="Dandadan" src="/art.webp">');
  await waitUntil(async () => (await saved()).length === 3, "Custom JSON-LD cover failed");
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    chrome.runtime.onMessage.addListener(message => {
      if (message.payload?.cover?.title === "Solo Leveling") globalThis.pendingArtReceived = true;
    });
  });
  await visit("https://mangafire.to/manga/solo-leveling.a3c",
    '<div class="hero__poster"><img src="/art.webp" alt="Solo Leveling"></div>', "Solo Leveling");
  await waitUntil(() => worker.evaluate(() => globalThis.pendingArtReceived), "First cover not captured");
  assert.equal((await history()).length, 3);
  const reader = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-67";
  await page.route(reader, route => route.fulfill({ contentType: "text/html", body:
    '<title>Solo Leveling Chapter 67</title><main class="chapter-reader"><div class="reader-page" data-index="0">' +
    '<img class="reader-page__image" alt="Page 1" src="/page.svg" width="640" height="1000"></div></main>' }));
  await page.goto(reader);
  await page.bringToFront();
  await waitForReader(page, true);
  await waitUntil(async () => (await saved()).length === 4, "First read cover failed");
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.bringToFront();
  await driver.click(".show-continue");
  await driver.click("[data-mode=grid]");
  await driver.waitForFunction(() => document.querySelectorAll(".shelf-art img").length === 4);
  assert.deepEqual(cdnCalls, [src, remote]);
  console.log("PASS Y12.9 real extension, offline CDN, first read, existing history, JSON-LD and no repeated fetch");
});
