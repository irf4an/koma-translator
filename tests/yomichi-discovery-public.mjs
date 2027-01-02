// Opt-in live adapter check. Only public URLs, no cookies, page content or
// URLs in the report. Keep this out of the offline test and benchmark suites.
import assert from "node:assert/strict";
import { Parser } from "htmlparser2";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { planDiscovery, verifyDiscovery } from "../src/shared/yomichi-discovery.js";
import { discoverHtml } from "../src/background/yomichi-discovery-html.js";

const original = globalThis.fetch;
const origin = "https://www.webtoons.com";
const fire = "https://mangafire.to";
const series = fire + "/title/qky25-katabami-to-ougon";
const reader = series + "/chapter/p7xw5m";
const enabledOrigins = new Set([origin, fire]);
const samples = [];
function plan(readerUrl, chapterLabel) {
  const row = readingRecord({ readerUrl, title: "Public sample", chapterLabel }, 1);
  const snapshot = { rows: [row], works: [], matches: [] };
  return { row, snapshot, request: planDiscovery({ snapshot, chapterKey: row.chapterKey, enabledOrigins }) };
}

async function probe(language, id, number, path, expected, target) {
  const readerUrl = origin + "/" + language + "/fantasy/tower-of-god/" + path +
    "/viewer?title_no=" + id + "&episode_no=" + number;
  const { row, snapshot, request } = plan(readerUrl, expected === "ready" ? "Episode 234" : "Episode 235");
  assert.equal(request.status, "reader_html");
  if (process.argv.includes("--chrome")) {
    samples.push({ readerUrl, language, expected, target });
    return;
  }
  let requests = 0, bytes = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    requests++;
    const response = await original(url, options);
    if (!response.ok) return response;
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) { bytes += chunk.byteLength; controller.enqueue(chunk); },
    }));
    return new Response(body, { headers: response.headers, status: response.status });
  };
  try {
    const start = performance.now();
    const result = await discoverHtml(row, request.anchor, AbortSignal.timeout(8000), () => {});
    const scan = result.scan;
    const decision = scan && verifyDiscovery(snapshot, request, scan, result.navigation);
    console.log(JSON.stringify({ adapter: "webtoon", language, expected, requests, bytes,
      ms: Math.round(performance.now() - start), status: decision?.status ?? result.status,
      reason: decision?.reason ?? result.reason, complete: scan?.complete }));
    assert.equal(decision?.status, expected);
    assert.equal(scan.entries[decision.same].url, row.chapterKey);
    if (target) {
      const next = scan.entries[decision.next];
      assert.equal(next.language, language);
      assert.equal(new URL(next.url).searchParams.get("episode_no"), String(target));
    } else assert.equal(decision.next, undefined);
  } finally {
    globalThis.fetch = original;
  }
}

// Refresh these fixed expectations if the publisher releases a new episode.
await probe("en", 95, 652, "season-3-ep-234", "ready", 653);
await probe("en", 95, 653, "season-3-ep-235-season-3-finale", "no_next_visible");
await probe("id", 749, 650, "season-3-ep234", "ready", 651);
await probe("id", 749, 651, "season-3-ep235-season-3-tamat", "no_next_visible");

// Exercise the Y3 fallback separately from tabless discovery. Allow only the
// public series document and the site's own scripts, styles and catalogue.
async function renderedList(context, driver) {
  await driver.evaluate(async () => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { translation: false, yomichi: true } },
  }));
  await context.route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    const allowed = [fire, "https://s.mfcdn.nl"].includes(url.origin) && request.method() === "GET" &&
      ["document", "stylesheet", "script", "xhr", "fetch"].includes(request.resourceType()) &&
      (request.resourceType() !== "document" || url.href === series);
    return allowed ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  await page.goto(series, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForSelector(".chapters a[href*='/chapter/'], .chapter-list a[href*='/read/']", { timeout: 15000 });
  const result = await driver.evaluate(async url => {
    const { MESSAGE } = await import("/src/shared/consts.js");
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === url);
    if (!tab) throw Error("Missing series tab");
    const scan = await chrome.runtime.sendMessage({ target: "background", type: MESSAGE.YOMICHI_SCAN_LIST,
      payload: { tabId: tab.id, url, version: 1 } });
    return { status: scan.status, count: scan.entries?.length, order: scan.order,
      skipped: scan.skipped, paginated: scan.paginated, complete: scan.complete };
  }, series);
  console.log(JSON.stringify({ adapter: "fire", kind: "rendered", ...result }));
  assert.equal(result.status, "scanned");
  assert.ok(result.count > 0);
  if (result.paginated) assert.equal(result.complete, false);
}

// Optional integration run with an empty profile, the packaged worker and
// real host permissions. Never navigate to a comic reader.
if (samples.length) {
  const { chromium } = await import("playwright-core");
  const context = await chromium.launchPersistentContext("", {
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true, args: ["--enable-unsafe-extension-debugging"], ignoreDefaultArgs: ["--disable-extensions"],
  });
  try {
    const session = await context.browser().newBrowserCDPSession();
    const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
    const driver = context.pages()[0];
    await driver.goto("chrome-extension://" + id + "/src/reader/reader.html#history");
    await driver.evaluate(async () => {
      await chrome.storage.local.set({ siteFeatures: { "webtoons.com": { translation: false, yomichi: true } } });
    });
    for (const sample of samples) {
      const result = await driver.evaluate(async ({ readerUrl, expected, language, target }) => {
        const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
        const { readingUrl } = await import("/src/shared/yomichi-history.js");
        const { createHistoryDiscovery } = await import("/src/reader/history-discovery.js");
        const lastReadAt = Date.now();
        const chapterLabel = expected === "ready" ? "Episode 234" : "Episode 235";
        if (!await saveReadingVisit({ readerUrl, title: "Public sample", chapterLabel },
          { lastReadAt, startedAt: lastReadAt - 6000 })) throw Error("seed");
        const client = createHistoryDiscovery();
        const start = performance.now();
        const reply = await client.check(readingUrl(readerUrl));
        client.cancel();
        const next = reply.scan?.entries[reply.decision?.next];
        return { language, expected, ms: Math.round(performance.now() - start),
          status: reply.decision?.status ?? reply.status, reason: reply.decision?.reason ?? reply.reason,
          match: target ? next?.language === language &&
            new URL(next.url).searchParams.get("episode_no") === String(target) : !next };
      }, sample);
      console.log(JSON.stringify(result));
      assert.equal(result.status, sample.expected);
      assert.equal(result.match, true);
    }
    assert.equal(context.pages().length, 1);
    await renderedList(context, driver);
  } finally {
    await context.close();
  }
}

const { request } = plan(reader, "Chapter 1");
assert.equal(request.status, "assisted");
for (const [kind, url] of [["series", series], ["reader", reader]]) {
  const res = await original(url, { credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(8000) });
  let anchors = 0, bytes = 0;
  const parser = new Parser({ onopentag(name, attrs) { if (name === "a" && attrs.href) anchors++; } });
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    assert.ok(bytes <= 2 * 1024 * 1024);
    parser.write(decoder.decode(chunk, { stream: true }));
  }
  parser.end(decoder.decode());
  console.log(JSON.stringify({ adapter: "fire", kind, status: request.status, http: res.status, anchors, bytes }));
}
