// Use only an isolated Chrome profile. No public requests, even on failure.
import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";

const benchmark = process.argv.includes("--benchmark");
const context = await launchYomichiBrowser();
context.setDefaultTimeout(15000);

async function seed(sources) {
  const { readingRecord } = await import("/src/shared/yomichi-history.js");
  const { withHistory, sourceSummary } = await import("/src/shared/yomichi-store.js");
  const now = Date.now();
  await chrome.storage.sync.set({ systemLanguage: "en" });
  await chrome.storage.local.set({ siteFeatures: { "webtoons.com": { translation: false, yomichi: true } } });
  await withHistory(["chapters", "summaries"], "readwrite", async ({ chapters, summaries }) => {
    if (chapters.transaction.db.version !== 9) throw Error("update the v9 fixture before changing schema");
    for (let id = 1; id <= sources; id++) {
      for (let n = 1; n <= 10; n++) {
        const readerUrl = "https://www.webtoons.com/en/action/story-" + id + "/ep-" + n +
          "/viewer?title_no=" + id + "&episode_no=" + n;
        const row = readingRecord({ title: "Series " + id, chapterLabel: "Episode " + n, readerUrl },
          now - id * 10000 + n);
        chapters.add(row);
        if (n === 10) summaries.add(sourceSummary(row, 10));
      }
    }
  });
}

function instrument() {
  const counters = globalThis.discoveryCounters = { calls: 0, bytes: 0, points: 0, bulk: 0, aborted: 0 };
  const original = globalThis.fetch;
  globalThis.fetch = async (raw, init) => {
    const url = new URL(raw.url || raw, location.href);
    if (url.origin === location.origin) return original(raw, init);
    counters.calls++;
    if (url.hostname !== "www.webtoons.com") throw Error("Unexpected host");
    const mode = globalThis.fixtureMode;
    if (mode === "offline") throw new TypeError("offline");
    if (mode === "login") return new Response(null, { status: 401 });
    if (mode === "limit") return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
    if (mode === "pause") {
      globalThis.fixtureMode = "";
      await new Promise((resolve, reject) => {
        globalThis.releaseResponse = resolve;
        init.signal.addEventListener("abort", () => { counters.aborted++; reject(init.signal.reason); });
      });
    }
    const list = url.pathname.endsWith("/list");
    const html = list ? '<ul id="_listUl">' + Array.from({ length: 10 }, (_, index) => {
      const n = 11 - index;
      return '<li><a href="ep-' + n + '/viewer?title_no=1&amp;episode_no=' + n +
        '"><span class="subj">Episode ' + n + '</span></a></li>';
    }).join("") + '</ul>' : '<a href="../list?title_no=1">List</a>';
    counters.bytes += new TextEncoder().encode(html).length;
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  };
  for (const prototype of [IDBObjectStore.prototype, IDBIndex.prototype]) {
    for (const name of ["get", "getAll", "getAllKeys", "openCursor", "openKeyCursor"]) {
      const method = prototype[name];
      prototype[name] = function (...args) {
        if ((this.objectStore || this).name === "chapters") counters[name === "get" ? "points" : "bulk"]++;
        return method.apply(this, args);
      };
    }
  }
}

async function measure(page, stats) {
  const before = await stats();
  const searchMs = await page.evaluate(async () => {
    // Measure through DOM presentation. Stop recheck at the call that
    // would open the verified reader so the replay never navigates away.
    chrome.tabs.create = async ({ url }) => {
      const end = performance.now();
      if (new URL(url).searchParams.get("episode_no") !== "11") throw Error("Wrong episode");
      globalThis.recheckMs = end - globalThis.started;
      return { id: 42 };
    };
    const start = performance.now();
    document.querySelector(".history-next").click();
    while (!document.querySelector(".discovery-dialog .resume-action.primary")) {
      if (performance.now() - start > 10000) throw Error("No verified result");
      await new Promise(requestAnimationFrame);
    }
    return performance.now() - start;
  });
  const mid = await stats();
  await page.evaluate(() => {
    globalThis.started = performance.now();
    document.querySelector(".discovery-dialog .resume-action.primary").click();
  });
  await page.waitForSelector("dialog[open]", { state: "hidden" });
  const recheckMs = await page.evaluate(() => globalThis.recheckMs);
  const after = await stats();
  const delta = (a, b, ms) => {
    assert.equal(b.bulk, 0);
    assert.equal(b.calls - a.calls, 2);
    assert.ok(b.points - a.points > 0 && b.points - a.points <= 4);
    return { ms: +ms.toFixed(1), requests: b.calls - a.calls, bytes: b.bytes - a.bytes, reads: b.points - a.points };
  };
  return { search: delta(before, mid, searchMs), recheck: delta(mid, after, recheckMs) };
}

try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const root = "chrome-extension://" + id;
  const driver = context.pages()[0];
  await driver.goto(root + "/manifest.json");
  const sources = benchmark ? 1000 : 1;
  await driver.evaluate(seed, sources);
  const worker = context.serviceWorkers().find(item => item.url().startsWith(root));
  await worker.evaluate(instrument);
  const stats = () => worker.evaluate(() => globalThis.discoveryCounters);
  const mode = value => worker.evaluate(value => { globalThis.fixtureMode = value; }, value);
  const history = async () => {
    const page = await context.newPage();
    await page.goto(root + "/src/reader/reader.html#history");
    await page.click(".show-history");
    await page.locator(".history-series").first().click();
    await page.locator(".history-next").first().waitFor();
    return page;
  };
  const first = await history();
  const find = page => page.locator(".history-next").first().click();
  const next = page => page.locator("dialog[open] .resume-action.primary");
  const close = async page => {
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog[open]", { state: "hidden" });
  };
  await first.waitForTimeout(500);
  assert.equal((await stats()).calls, 0, "no checks on startup, history, expand or idle");
  if (benchmark) {
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await measure(first, stats));
    console.log(JSON.stringify({ sources, chapters: sources * 10, runs, bulkReads: (await stats()).bulk }));
  } else {
    for (const [state, label] of [["offline", /connection/], ["login", /sign in/]]) {
      await mode(state);
      await find(first);
      await first.getByText(label).waitFor();
      assert.equal(await next(first).count(), 0);
      await close(first);
    }
    const second = await history();
    await mode("pause");
    await find(first);
    await waitUntil(() => worker.evaluate(() => !!globalThis.releaseResponse), "first dialog not pending");
    await find(second);
    await next(second).waitFor();
    await driver.evaluate(async () => (await import("/src/shared/yomichi-db.js")).clearReadingHistory());
    const beforeDelete = await stats();
    await worker.evaluate(() => globalThis.releaseResponse());
    await first.locator("dialog[open]").getByText(/history changed/).waitFor();
    await next(second).click();
    await second.locator("dialog[open]").getByText(/history changed/).waitFor();
    assert.equal((await stats()).calls, beforeDelete.calls, "deleted reference must stop subsequent requests");
    assert.equal(context.pages().length, 3);
    await close(second);
    await driver.evaluate(seed, sources);
    await second.reload();
    await second.locator(".history-series").first().click();
    await mode("limit");
    await find(second);
    await second.getByText(/limiting requests/).waitFor();
    const limited = await stats();
    await second.getByText("Check again").click();
    await second.getByText(/limiting requests/).waitFor();
    assert.equal((await stats()).calls, limited.calls);
    assert.equal(limited.bulk, 0);
    console.log("PASS Y5.5 v9 history, offline, login, two dialogs, concurrent deletion and 429 cooldown");
  }
} finally {
  await context.close();
}
