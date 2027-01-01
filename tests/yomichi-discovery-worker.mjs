import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { readingUrl } from "../src/shared/yomichi-history.js";

const context = await launchYomichiBrowser();
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const root = "chrome-extension://" + id;
  const page = context.pages()[0];
  const base = "https://www.webtoons.com/en/action/horizon/";
  const reader = readingUrl(base + "ep-1/viewer?title_no=123&episode_no=1");
  const list = base + "list?title_no=123";
  const html = '<ul id="_listUl"><li><a href="ep-1/viewer?episode_no=1&amp;title_no=123">Episode 1</a></li>' +
    '<li><a href="ep-2/viewer?episode_no=2&amp;title_no=123">Episode 2</a></li></ul>';
  await page.goto(root + "/src/reader/reader.html#history");
  await page.evaluate(async reader => {
    globalThis.settings = active => chrome.storage.local.set({ siteFeatures: {
      "webtoons.com": { translation: false, yomichi: active },
    } });
    await settings(true);
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    if (!await db.saveReadingVisit({ title: "Horizon", chapterLabel: "Episode 1", readerUrl: reader },
      { lastReadAt, startedAt: lastReadAt - 6500 })) throw Error("seed");
    const { createHistoryDiscovery } = await import("/src/reader/history-discovery.js");
    globalThis.client = createHistoryDiscovery();
    globalThis.check = () => client.check(reader);
  }, reader);
  const worker = context.serviceWorkers().find(item => item.url().startsWith(root));
  // No public network access. Intercept at the MV3 worker boundary so we can
  // inspect fetch options and the cancellation signal on delayed responses.
  await worker.evaluate(({ reader, list, html }) => {
    globalThis.calls = [];
    globalThis.aborted = 0;
    globalThis.fetch = async (url, init) => {
      calls.push([url, init.method, init.credentials, init.referrerPolicy, init.redirect]);
      if (globalThis.delay) await new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => { globalThis.aborted++; reject(init.signal.reason); });
      });
      if (url !== list && url !== reader) throw Error("unexpected URL");
      return new Response(url === list ? html :
        '<script>throw Error()</script><img src="unwanted"><a href="/other/list?title_no=4">Other</a>' +
        '<a href="../list?title_no=123">Series</a>', { headers: { "Content-Type": "text/html" } });
    };
  }, { reader, list, html });
  const count = () => worker.evaluate(() => calls.length);
  const first = await page.evaluate(async () => {
    const request = check();
    if (request !== check()) throw Error("duplicate request");
    return request;
  });
  assert.equal(first.status, "scanned", JSON.stringify(first));
  assert.equal(first.decision.status, "ready");
  assert.ok(!("sourceVisitedAt" in first));
  assert.ok(Number.isSafeInteger(first.visitedAt));
  assert.equal(first.scan.entries[first.decision.same].url, reader);
  assert.equal(first.scan.entries[first.decision.next].label, "Episode 2");
  assert.deepEqual(await worker.evaluate(() => calls),
    [reader, list].map(url => [url, "GET", "omit", "no-referrer", "manual"]));
  assert.equal(context.pages().length, 1);
  assert.equal(await page.evaluate(async () => (await client.check("https://other.example/")).reason), "missing_visit");
  await page.evaluate(() => settings(false));
  assert.equal(await page.evaluate(async () => (await check()).reason), "access_disabled");
  assert.equal(await count(), 2);
  await page.evaluate(() => settings(true));
  await worker.evaluate(() => { globalThis.delay = true; });
  async function startSlow() {
    const before = await count();
    await page.evaluate(() => { globalThis.running = check(); });
    await waitUntil(async () => await count() > before, "expected reader request");
  }
  await startSlow();
  await page.evaluate(() => client.cancel());
  assert.equal(await page.evaluate(async () => (await running).reason), "cancelled");
  await waitUntil(() => worker.evaluate(() => aborted === 1), "request not aborted");
  await startSlow();
  await page.evaluate(() => settings(false));
  assert.equal(await page.evaluate(async () => (await running).reason), "access_changed");
  await waitUntil(() => worker.evaluate(() => aborted === 2), "revocation not observed");
  await page.evaluate(() => settings(true));
  await startSlow();
  assert.equal(await page.evaluate(async () => (await client.check("https://other.example/")).reason), "missing_visit");
  assert.equal(await page.evaluate(async () => (await running).reason), "stale");
  await waitUntil(() => worker.evaluate(() => aborted === 3), "previous choice not aborted");
  await startSlow();
  assert.equal(await page.evaluate(async () => (await running).reason), "timeout");
  await waitUntil(() => worker.evaluate(() => aborted === 4), "deadline not enforced");
  await worker.evaluate(() => { globalThis.delay = false; });
  const before = await count();
  await context.route(list, route => route.fulfill({ contentType: "text/html",
    body: "<h1>Horizon</h1>" + html }));
  const series = await context.newPage();
  await series.goto(list);
  await waitUntil(() => page.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "*://*.webtoons.com/*" });
    const { MESSAGE } = await import("/src/shared/consts.js");
    return tab && (await chrome.tabs.sendMessage(tab.id, { target: "content", type: MESSAGE.GET_STATE })
      .catch(() => null))?.yomichi;
  }), "tab not ready");
  const scan = await page.evaluate(() => check());
  assert.equal(scan.status, "scanned", JSON.stringify(scan));
  assert.equal(scan.scan.entries[0].url, reader);
  assert.deepEqual(scan.decision, first.decision);
  assert.equal(await count(), before);
  await series.close();
  await page.goto(root + "/src/reader/reader.html");
  const offRoute = await page.evaluate(async reader => {
    const { createHistoryDiscovery } = await import("/src/reader/history-discovery.js");
    return createHistoryDiscovery().check(reader);
  }, reader);
  assert.equal(offRoute.status, "unavailable");
  assert.equal(await count(), before);
  console.log("PASS Y5.2/Y5.3 history port, cancellation, access changes and identical HTML/tab decisions");
} finally {
  await context.close();
}
