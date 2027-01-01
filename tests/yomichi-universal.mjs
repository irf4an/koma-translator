// Packaged extension, isolated temporary profile. All site responses are local.
import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil, customHost } from "./fixture/yomichi.mjs";
import { BUILTIN_SITES, buildCustomSite, normalizeHostKey } from "../src/shared/sites.js";
import { readingUrl } from "../src/shared/yomichi-history.js";
import { MESSAGE } from "../src/shared/consts.js";

const context = await launchYomichiBrowser();
context.setDefaultTimeout(10000);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const root = "chrome-extension://" + id;
  const driver = context.pages()[0];
  const errors = [], requests = [], pages = new Map();
  context.on("weberror", event => errors.push(event.error().message));
  await context.route(/^https?:/, route => {
    const url = route.request().url();
    requests.push(url);
    return pages.has(url) ? route.fulfill({ contentType: "text/html; charset=utf-8", body: pages.get(url) }) : route.abort();
  });
  const custom = "https://" + customHost, dex = "https://mangadex.org";
  const asura = "https://asuracomic.net", plus = "https://manhuaplus.com";
  const { site } = buildCustomSite({ name: "Fixture", url: custom + "/" });
  const saved = custom + "/manga/solo/chapter-67";
  const list = custom + "/manga/solo", next = custom + "/manga/solo/chapter-68";
  const wrap = body => "<h1>Solo</h1><div class='chapter-list'>" + body + "</div>";
  const link = (n, url) => '<a href="' + url + '">Chapter ' + n + '</a>';
  const pair = link(68, next) + link(67, saved);
  pages.set(saved, '<nav class="breadcrumb"><a href="/manga/solo">Solo</a></nav>');
  pages.set(list, wrap(pair));
  pages.set(next, "<h1>Solo Chapter 68</h1>");
  await driver.goto(root + "/manifest.json");
  await driver.evaluate(async ({ site, saved, hosts }) => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ customSites: [site], siteFeatures:
      Object.fromEntries(hosts.map(host => [host, { translation: false, yomichi: true }])) });
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    if (!await db.saveReadingVisit({ title: "Solo", chapterLabel: "Chapter 67", readerUrl: saved },
      { lastReadAt, startedAt: lastReadAt - 6000 })) throw Error("seed");
  }, { site, saved, hosts: [customHost, ...BUILTIN_SITES.map(site => normalizeHostKey(site.host))] });
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.click(".show-history");
  await driver.evaluate(async () => {
    const { createHistoryDiscovery } = await import("/src/reader/history-discovery.js");
    globalThis.client = createHistoryDiscovery();
    // Attach the fixture before navigating a newly created Chrome target.
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async ({ url, ...options }) => {
      const tab = await create({ ...options, url: "about:blank" });
      await new Promise(resolve => setTimeout(resolve, 180));
      return chrome.tabs.update(tab.id, { url });
    };
  });
  const check = key => driver.evaluate(key => client.check(key), key);
  const add = async (readerUrl, chapterLabel = "Chapter 67") => driver.evaluate(async input => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    if (!await db.saveReadingVisit(input, { lastReadAt, startedAt: lastReadAt - 6000 })) throw Error("seed");
  }, { title: "Solo", readerUrl, chapterLabel });
  const dialog = driver.locator("dialog.discovery-dialog[open]");
  await driver.locator(".history-series").click();
  await driver.locator(".history-next").click();
  const assist = dialog.getByText("Open saved chapter and check");
  await assist.waitFor();
  assert.equal(context.pages().length, 1);
  assert.deepEqual(requests, []);
  await assist.click();
  await dialog.getByText("Open list and check").click();
  const button = dialog.getByText(/Continue to Chapter 68/);
  await button.waitFor();
  assert.deepEqual(requests, [saved, list]);
  const series = context.pages().find(page => page.url() === list);
  await series.evaluate(() => document.querySelector(".chapter-list a").remove());
  await button.click();
  await dialog.getByText(/history changed/).waitFor();
  assert.equal(context.pages().length, 3);
  await driver.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  for (const page of context.pages().filter(page => page !== driver)) await page.close();
  console.log("PASS Y6 original mode, custom site, explicit reader and breadcrumb tabs, revalidation");

  const tab = await context.newPage();
  async function open(url, body) {
    pages.set(url, body);
    await tab.goto(url);
    await waitUntil(() => driver.evaluate(async ({ url, type }) => {
      const current = (await chrome.tabs.query({})).find(tab => tab.url === url);
      return current && (await chrome.tabs.sendMessage(current.id, { target: "content", type })
        .catch(() => null))?.yomichi;
    }, { url, type: MESSAGE.GET_STATE }), "Yomichi not ready");
  }
  const set = body => tab.evaluate(body => { document.body.innerHTML = body; }, body);
  function ready(reply, url) {
    assert.equal(reply.decision?.status, "ready", new URL(url).host + " " + JSON.stringify(reply));
    assert.equal(reply.scan.entries[reply.decision.next].url, url);
  }
  await open(saved, '<a rel="prev" href="chapter-66">Prev</a><a rel="next" href="chapter-68">Next</a>');
  ready(await check(saved), next);
  await set('<a rel="next" href="chapter-68">Next</a><a rel="next" href="chapter-69">Next</a>');
  assert.notEqual((await check(saved)).decision?.status, "ready");
  await set('<a rel="next" href="/manga/wrong/chapter-68">Chapter 68</a>');
  assert.notEqual((await check(saved)).decision?.status, "ready");
  const options = '<select id="chapter"><option value="' + saved + '">Chapter 67</option>' +
    '<option value="' + next + '">Chapter 68</option></select>';
  await set("<nav>" + options + "</nav>");
  ready(await check(saved), next);
  await set(options + '<a rel="next" href="chapter-69">Next</a>');
  assert.equal((await check(saved)).decision.status, "incomplete");
  await open(list, wrap(pair));
  ready(await check(saved), next);
  for (const body of [wrap(pair) + '<button class="load-more">More</button>',
    wrap(pair + link(69, "https://other.example/manga/solo/chapter-69")),
    wrap(pair + link(68, next + "?edition=two")), wrap(pair + '<span class="locked"></span>'),
    wrap(link(67, saved) + link(69, next)), wrap(pair.replace(next, next + "?lang=id")),
    wrap(pair.replace("href", 'hreflang="id" href')),
    wrap(pair.replace("</a>", '</a><a hidden href="/manga/solo/chapter-67.5">Chapter 67.5</a>'))]) {
    await set(body);
    assert.notEqual((await check(saved)).decision?.status, "ready", body);
  }
  const asuraReader = asura + "/series/solo/chapter/67";
  await add(asuraReader);
  await open(asura + "/series/solo", "<main>" + link(67, asuraReader) +
    link(68, "/series/solo/chapter/68") + link(3, "/series/other/chapter/3") + "</main>");
  ready(await check(asuraReader), asura + "/series/solo/chapter/68");
  const opaque = dex + "/chapter/curr-id";
  await add(opaque);
  await open(dex + "/title/abc/solo", wrap(link(67, "/chapter/unrelated") + link(68, "/chapter/next-id")));
  assert.equal((await check(opaque)).reason, "ambiguous_identity");
  await set(wrap(link(67, opaque + "/1") + link(68, "/chapter/next-id/1")));
  ready(await check(opaque), dex + "/chapter/next-id");
  await set(wrap(link(67, opaque)) + wrap(link(68, "/chapter/other-id")));
  assert.notEqual((await check(opaque)).decision?.status, "ready");
  // Additional offline examples exercise the actual host permissions,
  // content registration and Y1 keys for each remaining generic source.
  for (const [siteId, listPath, from, to, label = "Chapter #"] of [
    ["mangaplus", "/titles/123", "/viewer/111", "/viewer/555"],
    ["weebcentral", "/series/XYZ/Solo", "/chapters/AAA", "/chapters/BBB"],
    ["batoto", "/series/12", "/chapter/112", "/chapter/565"],
    ["tapas", "/series/solo/info", "/episode/556", "/episode/987", "Episode #"],
    ["naver-webtoon", "/webtoon/list?titleId=123", "/webtoon/detail?titleId=123&no=885",
      "/webtoon/detail?titleId=123&no=886", "#화"],
    ["kakaopage", "/content/123", "/content/123/viewer/255", "/content/123/viewer/658", "#화"],
    ["kuaikan", "/web/topic/222/", "/webs/comic-next/567", "/webs/comic-next/681", "第#话"],
    ["colamanga", "/manga-aa123/", "/manga-aa123/p1.html", "/manga-aa123/p2.html", "第#话"],
    ["pixiv-comic", "/works/111", "/episodes/212", "/episodes/213", "第#話"],
    ["rawkuma", "/manga/solo", "/solo-chapter-67", "/solo-chapter-68"],
    ["comic-walker", "/detail/KC_1_S", "/detail/KC_1_S/episodes/KC_11_E?co=true",
      "/detail/KC_1_S/episodes/KC_22_E?co=true", "第#話"],
  ]) {
    const origin = new URL(BUILTIN_SITES.find(site => site.id === siteId).url).origin;
    const current = readingUrl(origin + from);
    await add(current, label.includes("화") || label.startsWith("Episode") ? "Episode 67" : "Chapter 67");
    const item = (href, n) => '<a href="' + href + '">' + label.replace("#", n) + '</a>';
    await open(origin + listPath, wrap(item(from, 67) + item(to, 68)));
    ready(await check(current), readingUrl(origin + to));
  }
  const decimal = plus + "/manga/solo/chapter-361-1";
  await add(decimal, "Chapter 361.1");
  const pick = '<select class="single-chapter-select"><option data-redirect="/manga/solo/chapter-361-5/">Chapter 361.5</option>' +
    '<option selected data-redirect="/manga/solo/chapter-361-1/">Chapter 361.1 - subtitle</option></select>';
  const toolbar = '<div class="nav-next"><a class="next_page" title="Chapter 361.5" href="/manga/solo/chapter-361-5/">Next</a></div>';
  const worker = context.serviceWorkers().find(item => item.url().startsWith(root));
  await worker.evaluate(({ url, html }) => {
    globalThis.requests = [];
    globalThis.fetch = async (target, init) => {
      requests.push([target, init.credentials, init.redirect]);
      if (target !== url) throw Error("Unexpected origin");
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    };
  }, { url: decimal + "/", html: pick + toolbar });
  ready(await check(decimal), plus + "/manga/solo/chapter-361-5");
  // On readers without end proof the verified successor is secondary.
  await driver.bringToFront();
  await driver.reload();
  await driver.evaluate(async () => {
    const { createHistoryDiscovery } = await import("/src/reader/history-discovery.js");
    globalThis.client = createHistoryDiscovery();
    globalThis.opened = [];
    chrome.tabs.create = async args => { opened.push(args.url); return { id: 321 }; };
  });
  await driver.click(".show-continue");
  const card = driver.locator(".continue-card").filter({ hasText: "manhuaplus.com" });
  await card.locator(".continue-next").waitFor();
  assert.equal(await card.locator(".continue-primary").textContent(), "Open chapter");
  assert.equal(await worker.evaluate(() => requests.length), 1);
  await card.locator(".continue-next").click();
  await waitUntil(() => driver.evaluate(() => opened.length > 0), "expected verified next URL");
  assert.deepEqual(await driver.evaluate(() => opened), [plus + "/manga/solo/chapter-361-5"]);
  assert.equal(await worker.evaluate(() => requests.length), 2);
  await open(decimal + "/", pick + toolbar + pick);
  ready(await check(decimal), plus + "/manga/solo/chapter-361-5");
  assert.deepEqual(await worker.evaluate(() => requests), Array(2).fill([decimal + "/", "omit", "manual"]));
  await set(pick + toolbar.replace("361-5", "361-6"));
  assert.notEqual((await check(decimal)).decision?.status, "ready");
  await driver.evaluate(() => chrome.storage.local.set({ siteFeatures: {} }));
  assert.equal((await check(decimal)).reason, "access_disabled");
  assert.deepEqual(errors, []);
  console.log("PASS Y6 navigation, dropdown, mixed series, opaque ID, decimal, locks, versions and access");
} finally {
  await context.close();
}
