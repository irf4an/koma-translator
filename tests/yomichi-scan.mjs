// Run after bun run build. Both destination pages are locally fulfilled.
import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { MESSAGE } from "../src/shared/consts.js";
import { resolveResume } from "../src/shared/yomichi-resume.js";

const context = await launchYomichiBrowser();
context.setDefaultTimeout(15000);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const driver = await context.newPage();
  await driver.goto("chrome-extension://" + id + "/src/reader/reader.html#history");
  await driver.evaluate(() => {
    const enabled = { translation: false, yomichi: true };
    return chrome.storage.local.set({ siteFeatures: { "mangafire.to": enabled, "webtoons.com": enabled } });
  });
  const page = context.pages()[0];
  const fire = "https://mangafire.to/title/a3c-solo";
  const web = "https://www.webtoons.com/en/action/solo/list?title_no=123";
  const path = "/read/solo.a3c/en/chapter-";
  const requests = [];
  const errors = [];
  context.on("weberror", event => errors.push(event.error().name));
  await context.route(/^https?:/, route => {
    const url = route.request().url();
    requests.push(url);
    const list = url === fire ? `<div class="chapter-list">
      <a href="${path}69">Ch. 69</a>
      <a href="${path}68?edition=official">Chapter 68<span class="badge">Official</span></a>
      <a href="${path}68?edition=fan">Chapter 68</a>
      <a href="${path}67.5">Chapter 67.5</a>
      <a href="${path}67">Ch. 67</a>
      <a href="${path}67">Ch. 67</a>
      <aside><a href="${path}44">Chapter 44</a></aside>
      <div hidden><a href="${path}40">Chapter 40</a></div>
    </div>` : `<ul id="_listUl">${[67, 68].map(n =>
      `<li><a href="/en/action/solo/ep-${n}/viewer?title_no=123&episode_no=${n}">
      <span class="subj">Episode ${n} - spoiler text</span></a></li>`).join("")}</ul>`;
    return route.fulfill({ contentType: "text/html", body: "<h1>Solo Leveling</h1>" + list });
  });
  let tabId;
  async function open(url) {
    await page.goto(url);
    await page.bringToFront();
    tabId = await driver.evaluate(async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].id);
    await waitUntil(() => driver.evaluate(async ([tabId, type]) =>
      (await chrome.tabs.sendMessage(tabId, { target: "content", type }).catch(() => null))?.yomichi,
    [tabId, MESSAGE.GET_STATE]), "Yomichi not ready");
  }
  const scan = (url, version = 1) => driver.evaluate(payload => chrome.runtime.sendMessage({
    target: "background", type: payload.type, payload,
  }), { tabId, url, version, type: MESSAGE.YOMICHI_SCAN_LIST });
  await open(fire);
  await driver.evaluate(async ([tabId, type]) => {
    await chrome.scripting.executeScript({ target: { tabId }, args: [type], func: type => {
      globalThis.scans = 0;
      chrome.runtime.onMessage.addListener(message => { if (message.type === type) globalThis.scans++; });
    } });
    await chrome.action.openPopup();
    const [popup] = chrome.extension.getViews({ type: "popup" });
    const deadline = Date.now() + 8000;
    while (!popup.document.querySelector('[data-feature="yomichi"]:checked')) {
      if (Date.now() > deadline) throw Error("Popup did not activate");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    popup.close();
  }, [tabId, MESSAGE.YOMICHI_SCAN_LIST]);
  const scans = () => driver.evaluate(async tabId => (await chrome.scripting.executeScript({
    target: { tabId }, func: () => globalThis.scans,
  }))[0].result, tabId);
  assert.equal(await scans(), 0);
  const result = await scan(fire);
  assert.equal(result.status, "scanned");
  assert.equal(await scans(), 1);
  assert.equal(result.sourceKey, "mangafire.to|id|a3c");
  assert.equal(result.order, "descending");
  assert.equal(result.complete, true);
  assert.deepEqual(result.entries.map(item => item.label), ["Ch. 69", "Chapter 68", "Chapter 68", "Chapter 67.5", "Ch. 67"]);
  assert.deepEqual(result.entries.map(item => item.edition), [null, "official", "fan", null, null]);
  assert.ok(result.entries.every(item => item.language === "en"));
  const reference = { chapterLabel: "Chapter 67", readerUrl: "https://other.example/chapter/67" };
  assert.equal(resolveResume({ ...result, reference, confirmedUrl: result.entries.at(-1).url }).next.label, "Chapter 67.5");
  await page.evaluate(path => {
    document.querySelector('.chapter-list a[href$="-67.5"]').insertAdjacentHTML("afterend",
      '<a href="' + path + 'special">Special 1</a>');
  }, path);
  const special = await scan(fire);
  assert.equal(special.complete, true);
  assert.equal(resolveResume({ ...special, reference, confirmedUrl: result.entries.at(-1).url }).reason, "special");
  await page.locator('a[href$="-special"]').evaluate(node => node.remove());
  await page.evaluate(path => {
    document.querySelector(".chapter-list").insertAdjacentHTML("beforeend", `
      <a class="locked" href="${path}66">Chapter 66</a>
      <a href="/read/other.xx/en/chapter-20">Chapter 20</a>
      <a href="https://third.example${path}1">Chapter 1</a>
      <a href="https://user@mangafire.to${path}2">Chapter 2</a>
      <a href="javascript:void(0)">Chapter 3</a>
      <a href="${path}4?token=private">Chapter 4</a>
      <a href="${path}3?lang=id">Chapter 3</a>
      <a href="${path}10">Chapter 8</a>
      <a href="${path}6">Chapter 6-7</a>
      <a href="/read/a3c-other.zz/en/chapter-12">Chapter 12</a>
      <button class="load-more">Load more</button>`);
    document.querySelector("button.load-more").onclick = () => { window.clicked = true; };
  }, path);
  const partial = await scan(fire);
  assert.deepEqual(partial.entries, result.entries);
  assert.equal(partial.complete, false);
  assert.equal(partial.paginated, true);
  assert.equal(partial.lockedCount, 1);
  assert.equal(resolveResume({ ...partial, reference, confirmedUrl: result.entries.at(-1).url }).next, null);
  assert.ok(!await page.evaluate(() => window.clicked));
  await page.evaluate(path => {
    document.querySelector(".chapter-list").innerHTML = Array.from({length: 1001}, (_, i) =>
      `<a href="${path}${i}">Chapter ${i}</a>`).join("");
  }, path);
  const large = await scan(fire);
  assert.equal(large.truncated, true);
  assert.equal(large.complete, false);
  assert.equal(large.entries.length, 1000);
  assert.equal(resolveResume({ ...large, reference, confirmedUrl: large.entries[0].url }).next, null);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 256 * 1024);
  await page.evaluate(() => {
    for (const anchor of document.querySelectorAll(".chapter-list a")) {
      anchor.href += "?edition=" + "a".repeat(75) + "&team=" + "b".repeat(2);
    }
  });
  const capped = await scan(fire);
  assert.ok(capped.truncated && capped.entries.length > 0 && capped.entries.length < 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= 256 * 1024);
  await driver.evaluate(key => chrome.storage.session.set({ [key]: { jobId: "test" } }), "koma.download.worker." + tabId);
  assert.equal((await scan(fire)).status, "unavailable");
  await driver.evaluate(key => chrome.storage.session.remove(key), "koma.download.worker." + tabId);
  await open(web);
  const episodes = await scan(web, 5);
  assert.equal(episodes.version, 5);
  assert.equal(episodes.sourceKey, "webtoons.com|title_no|123");
  assert.equal(episodes.order, "ascending");
  assert.deepEqual(episodes.entries.map(item => item.label), ["Episode 67", "Episode 68"]);
  assert.equal(resolveResume({ ...episodes, reference, confirmedUrl: episodes.entries[0].url }).next.url,
    "https://www.webtoons.com/en/action/solo/ep-68/viewer?episode_no=68&title_no=123");
  assert.equal((await scan(fire)).status, "unavailable");
  assert.deepEqual(await driver.evaluate(async ({ tabId, url }) => {
    // Hold the worker's reply across a reload, a revoked permission, an
    // incorrect echoed version and overlapping requests in this test realm.
    const { requestResumeScan } = await import("/src/background/yomichi-resume.js");
    const sender = { id: chrome.runtime.id, url: location.href };
    const manager = { isWorkerTab: () => false };
    const run = version => requestResumeScan({ tabId, url, version }, sender, manager);
    const { executeScript } = chrome.scripting;
    const { sendMessage } = chrome.tabs;
    const { contains } = chrome.permissions;
    let documentId = "original", allowed = true;
    try {
      chrome.scripting.executeScript = async () => [{ result: true, documentId }];
      chrome.permissions.contains = async () => allowed;
      chrome.tabs.sendMessage = async (_, { payload }) => {
        if (payload.version === 1) documentId = "new";
        if (payload.version === 2) allowed = false;
        if (payload.version === 4) await run(5);
        return { status: "scanned", version: payload.version === 3 ? 0 : payload.version };
      };
      const results = [await run(1), await run(2)];
      allowed = true;
      results.push(await run(3), await run(4));
      return results.map(item => item.status);
    } finally {
      chrome.scripting.executeScript = executeScript;
      chrome.tabs.sendMessage = sendMessage;
      chrome.permissions.contains = contains;
    }
  }, { tabId, url: web }), Array(4).fill("stale"));
  await driver.evaluate(() => chrome.storage.local.set({ siteFeatures: {} }));
  assert.equal((await scan(web)).status, "unavailable");
  assert.equal(await driver.evaluate(async () =>
    (await (await import("/src/shared/yomichi-db.js")).listReadingHistory()).length), 0);
  assert.deepEqual(requests, [fire, web]);
  assert.deepEqual(errors, []);
  console.log("PASS on-demand Yomichi lists, original order, editions, locks, pagination, limits and access gates");
} finally {
  await context.close();
}
