// Offline. Time the complete extension message, including serialization.
import assert from "node:assert/strict";
import { MESSAGE } from "../src/shared/consts.js";
import { buildCustomSite } from "../src/shared/sites.js";
import { customHost, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

const origin = "https://" + customHost;
const cases = [
  ["lector", 261, n => `<a href="/lector/story/${90000+n}/"><span>Yesterday</span><h3 class="entry-title-h2">Capítulo ${n}</h3></a>`],
  ...[435, 1000].map(size => ["cards", size, n =>
    `<a class="aqua-ch-item" data-num="${n}" href="/manga/story/chapter-${n}/"><span><span class="aqua-ch-item__name">Chapter ${n}</span><span>Today</span></span></a>`]),
];
await withReaderFixture(async ({ context, driver, waitForReader, requests }) => {
  const page = context.pages()[0];
  const { site } = buildCustomSite({ name: "Benchmark", url: origin });
  await driver.evaluate(site => chrome.storage.local.set({ customSites: [site],
    siteFeatures: { [site.host]: { translation: false, yomichi: true } } }), site);
  await waitUntil(() => driver.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).some(script =>
      script.id === "mt-custom-sites-content")), "custom site registration");
  for (const [kind, size, row] of cases) {
    const url = origin + "/manga/story/?lang=en&utm_source=" + size;
    const rows = Array.from({ length: size }, (_, i) => row(size-i)).join("");
    const body = `<meta charset="utf-8"><h1>Story</h1><main><section class="${kind === "cards" ? "aqua-series-section" : "hachikuji"}"><div>${rows}</div></section></main>`;
    await page.route(url, route => route.fulfill({ contentType: "text/html", body }));
    await page.bringToFront();
    await page.goto(url);
    await waitForReader(page, true);
    await driver.bringToFront(); // Keep automatic foreground reminders out of timed scans.
    const measure = count => driver.evaluate(async ({ url, count, type, size }) => {
      const tab = (await chrome.tabs.query({})).find(t => t.url === url);
      const times = [];
      let scan;
      for (let i = 0; i < count; i++) {
        const start = performance.now();
        scan = await chrome.tabs.sendMessage(tab.id, { type, target: "content", payload: { url, version: 1 } });
        times.push(performance.now() - start);
        if (count > 1 && (!scan.complete || scan.entries.length !== size))
          throw Error("Unexpected scan result " + scan.status);
      }
      return { times, scan };
    }, { url, count, size, type: MESSAGE.YOMICHI_SCAN_LIST });
    await measure(3);
    const { times, scan } = await measure(15);
    assert.equal(scan.order, "descending");
    scan.entries.forEach((entry, i) => {
      const n = size-i;
      assert.equal(entry.label, "Chapter " + n);
      assert.equal(entry.url, origin + (kind === "cards" ? "/manga/story/chapter-" + n : "/lector/story/" + (90000+n)));
    });
    times.sort((a,b) => a-b);
    console.log(kind, size, "median ms", times[7].toFixed(1), "p90 ms", times[13].toFixed(1));
    const last = page.locator("section a").last();
    await last.evaluate(a => a.classList.add("locked"));
    assert.ok(!(await measure(1)).scan.complete);
    await last.evaluate(a => { a.classList.remove("locked"); a.parentElement.hidden = true; });
    assert.ok(!(await measure(1)).scan.complete);
    await last.evaluate(a => { a.parentElement.hidden = false; a.href = "https://other.example/invalid"; });
    assert.ok(!(await measure(1)).scan.complete);
  }
  assert.equal(requests.unexpected, 0);
});
