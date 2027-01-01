import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { readingUrl } from "../src/shared/yomichi-history.js";

// Exercise the actual packaged reader, service worker and content scripts.
const context = await launchYomichiBrowser("", { width: 360, height: 520 });
context.setDefaultTimeout(9000);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const root = "chrome-extension://" + id;
  const page = context.pages()[0];
  const base = "https://www.webtoons.com/en/action/horizon/";
  const episode = n => readingUrl(base + "ep-" + n + "/viewer?title_no=123&episode_no=" + n);
  const list = base + "list?title_no=123";
  const fire = "https://mangafire.to/read/horizon.a3c/en/chapter-67";
  const listHtml = n => '<ul id="_listUl"><li><a href="' + episode(1) + '">Episode 1</a></li>' +
    '<li><a href="' + episode(n) + '">Episode 2</a></li></ul>';
  const errors = [];
  context.on("weberror", event => errors.push(event.error().message));
  await page.goto(root + "/manifest.json");
  await page.evaluate(async reader => {
    await chrome.storage.sync.set({ systemLanguage: "en", uiTheme: "taro" });
    await chrome.storage.local.set({ siteFeatures: {
      "webtoons.com": { translation: false, yomichi: true },
      "mangafire.to": { translation: false, yomichi: true },
    } });
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    if (!await db.saveReadingVisit({ title: "HORIZON", chapterLabel: "Episode 1", readerUrl: reader },
      { lastReadAt, startedAt: lastReadAt - 6000 })) throw Error("seed");
  }, episode(1));
  const worker = context.serviceWorkers().find(item => item.url().startsWith(root));
  await worker.evaluate(({ reader, list, html }) => {
    globalThis.html = html;
    globalThis.calls = 0;
    const localFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (new URL(url?.url || url, location.href).origin === location.origin) return localFetch(url, init);
      globalThis.calls++;
      if (globalThis.delay) await new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => { globalThis.aborted = true; reject(init.signal.reason); });
      });
      if (url !== list && url !== reader) throw Error("unexpected URL");
      return new Response(url === list ? globalThis.html : '<a href="../list?title_no=123">Series</a>',
        { headers: { "Content-Type": "text/html" } });
    };
  }, { reader: episode(1), list, html: listHtml(2) });
  await context.route(base + "**", route => route.fulfill({ contentType: "text/html",
    body: route.request().url() === list ? "<h1>HORIZON</h1>" + listHtml(2) : "<h1>Episode</h1>" }));
  const dialog = page.locator("dialog.discovery-dialog[open]");
  const next = dialog.locator(".resume-action.primary");
  const find = page.locator(".history-next").first();
  const count = () => worker.evaluate(() => calls);
  const setList = html => worker.evaluate(value => { globalThis.html = value; }, html);
  await page.goto(root + "/src/reader/reader.html#history");
  await page.click(".show-history");
  // Chrome may start a new tab's initial request before Playwright attaches
  // its fixture route. Navigate the same tab once the target is attached.
  await page.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async ({ url, ...options }) => {
      const tab = await create({ ...options, url: "about:blank" });
      await new Promise(resolve => setTimeout(resolve, 150));
      return chrome.tabs.update(tab.id, { url });
    };
  });
  await page.locator('html[data-mt-theme="taro"] .history-series').click();
  await find.waitFor();
  assert.equal(await count(), 0);
  await find.press("Enter");
  await next.waitFor();
  assert.match(await next.textContent(), /Continue to Episode 2/);
  assert.equal(await count(), 2);
  assert.equal(context.pages().length, 1);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth &&
    node.getBoundingClientRect().bottom <= innerHeight && node.contains(document.activeElement)));
  await setList(listHtml(22));
  await next.click();
  await dialog.getByText(/history changed/).waitFor();
  assert.equal(context.pages().length, 1);
  await next.waitFor();
  const opened = context.waitForEvent("page");
  await next.click();
  const destination = await opened;
  await destination.waitForURL(episode(22));
  await dialog.waitFor({ state: "hidden" });
  assert.equal(context.pages().length, 2);
  await destination.close();
  await page.bringToFront();
  await setList(listHtml(2).replace('<li>', '<li class="locked">'));
  await find.click();
  await dialog.getByText(/locked chapters/).waitFor();
  assert.equal(await next.count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.evaluate(() => chrome.storage.local.set({ siteFeatures: {
    "webtoons.com": { translation: false, yomichi: false },
  } }));
  const beforeDisabled = await count();
  await find.click();
  await dialog.getByText(/Check site access/).waitFor();
  assert.equal(await count(), beforeDisabled);
  await page.evaluate(() => chrome.storage.local.set({ siteFeatures: {
    "webtoons.com": { translation: false, yomichi: true },
    "mangafire.to": { translation: false, yomichi: true },
  } }));
  await setList("<html></html>");
  await dialog.getByText("Check again").click();
  await dialog.getByText("Open list and check").click();
  await dialog.getByText(/Continue to Episode 2/).waitFor().catch(async error => {
    console.error(await dialog.innerText(), context.pages().map(p => p.url()), errors);
    throw error;
  });
  assert.equal(context.pages().length, 2);
  const before = await count();
  await dialog.getByText("Check again").click();
  await next.waitFor();
  assert.equal(await count(), before, "reuses opened tab");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await context.pages().find(item => item !== page).close();
  await worker.evaluate(() => { globalThis.delay = true; });
  await find.click();
  await waitUntil(async () => await count() > before, "no request to cancel");
  await page.keyboard.press("Escape");
  await waitUntil(() => worker.evaluate(() => globalThis.aborted), "Escape did not cancel");
  await worker.evaluate(() => { globalThis.delay = false; });
  await page.evaluate(async fire => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "HORIZON", chapterLabel: "Chapter 67", readerUrl: fire },
      { lastReadAt, startedAt: lastReadAt - 6000 });
    const { rows, works, dismissals } = await db.readReadingSnapshot();
    const [a,b] = rows.map(row => row.sourceSeriesKey);
    const preview = db.previewReadingLink({ rows, works, dismissals }, a, b);
    await db.linkReadingSources(preview);
    await chrome.storage.sync.set({ systemLanguage: "id" });
  }, fire);
  await page.reload();
  await page.locator('html[lang="id"] .history-series').first().click();
  await page.locator(".history-visit").filter({ hasText: "Chapter 67" }).locator(".history-next").click();
  await dialog.getByText(/memerlukan tab daftar/).waitFor();
  await setList(listHtml(2));
  await dialog.getByText("Cek sumber lain").click();
  await dialog.locator(".resume-option").click();
  await dialog.locator("select").selectOption({ index: 1 });
  await next.click();
  await dialog.getByText("Lanjut Episode 2", { exact: false }).waitFor();
  await dialog.getByText("Simpan padanan").click();
  await dialog.getByText("Lanjut Episode 2", { exact: false }).waitFor();
  const matches = await page.evaluate(async () =>
    (await (await import("/src/shared/yomichi-db.js")).readReadingSnapshot({ includeMatches: true })).matches.length);
  assert.equal(matches, 1);
  await dialog.getByText(/Menggunakan padanan|Memakai padanan/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await page.evaluate(async () => {
    const { siteFeatures } = await chrome.storage.local.get("siteFeatures");
    return Object.values(siteFeatures).every(site => site.translation === false && site.yomichi);
  }));
  assert.deepEqual(errors, []);
  console.log("PASS Y5.4 history search, keyboard, narrow dialog, recheck, assisted tab, cancel and linked match");
} finally {
  await context.close();
}
