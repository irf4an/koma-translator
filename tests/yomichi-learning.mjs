import assert from "node:assert/strict";
import { buildCustomSite } from "../src/shared/sites.js";
import { MESSAGE } from "../src/shared/consts.js";
import { customHost, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, history, waitForReader }) => {
  const page = context.pages()[0];
  const origin = "https://" + customHost;
  const { site } = buildCustomSite({ name: "Fixture", url: origin });
  const secondOrigin = "https://lastation.us";
  const second = buildCustomSite({ name: "Second fixture", url: secondOrigin }).site;
  const key = "yomichi.pattern.v1." + origin;
  const pattern = () => driver.evaluate(async k => (await chrome.storage.local.get(k))[k], key);
  const cdp = await context.newCDPSession(page);
  const button = async name => (await cdp.send("Accessibility.getFullAXTree")).nodes
    .find(n => n.role.value === "button" && n.name?.value === name);
  const click = async name => {
    await waitUntil(() => button(name), name);
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: (await button(name)).backendDOMNodeId });
    await page.mouse.click((model.border[0] + model.border[4]) / 2, (model.border[1] + model.border[5]) / 2);
  };
  const popup = async selector => driver.evaluate(async selector => {
    await chrome.action.openPopup();
    for (let i = 0; i < 100; i++) {
      const [view] = chrome.extension.getViews({ type: "popup" });
      const control = view?.document.querySelector(selector);
      if (control?.offsetWidth) { control.click(); return; }
      await new Promise(r => setTimeout(r, 50));
    }
    throw Error("No popup control " + selector);
  }, selector);
  const scan = () => driver.evaluate(async ({ url, type }) => {
    const tab = (await chrome.tabs.query({})).find(t => t.url === url);
    return chrome.tabs.sendMessage(tab.id, { target: "content", type, payload: { url, version: 1 } });
  }, { url: page.url(), type: MESSAGE.YOMICHI_SCAN_LIST });
  const open = async (path, body, base = origin) => {
    await page.route(base + path, route => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
    await page.bringToFront();
    await page.goto(base + path);
    await waitForReader(page, true);
  };
  await driver.evaluate(async ({ site, second }) => {
    const active = { translation: false, yomichi: true };
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ customSites: [site, second], siteFeatures: { [site.host]: active, [second.host]: active, "mangafire.to": active } });
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Dandadan", chapterLabel: "Chapter 254",
      readerUrl: "https://mangafire.to/title/3r5x9-dandadann/chapter/opaque254" },
      { lastReadAt, startedAt: lastReadAt - 6000 });
  }, { site, second });
  const list = '<h1>Dandadan</h1><main><section class="strange">' +
    [256, 255, 254, 253.5].map((n, i) =>
      '<div><a href="/baca/dandadan-bab-' + n + '.' + (845692 - i) + '/">Bab ' + n + '</a></div>').join("") +
    '</section></main>';
  // Use the same title-index lookup as a normal arrival, even with a noisy SEO title.
  const cards = '<title>Dandadan Manhwa – Read Online Free | Example</title><h1>Dandadan</h1>' +
    '<main><a href="/latest">Latest chapter</a><section>' +
    [255, 254].map(n => '<a class="aqua-ch-item" data-num="' + n +
      '" href="/manga/dandadan/chapter-' + n + '"><span>Today</span>' +
      '<span class="aqua-ch-item__name">Chapter ' + n + '</span></a>').join("") +
    '</section><button class="aqua-ch-load-more">Show all 255 chapters</button></main>';
  await open("/manga/dandadan", cards);
  const partial = await scan();
  assert.equal(partial.complete, false);
  assert.equal(partial.paginated, true);
  await page.locator("button.aqua-ch-load-more").evaluate(el => el.onclick = () => el.remove());
  await page.locator("button.aqua-ch-load-more").click();
  await waitUntil(() => button("Continue to Chapter 255"), "template arrival");
  assert.equal((await scan()).title, "Dandadan");
  await page.locator("a.aqua-ch-item").first().evaluate(el => el.dataset.num = "777");
  assert.ok(!(await scan()).complete);
  assert.equal(await pattern(), undefined);

  const themes = '<h1 class="entry-title">Solo</h1><div id="chapterlist"><ul>' +
    [3, 2].map(n => '<li><div class="eph-num"><a href="/solo-chapter-' + n +
      '"><span class="chapternum">Bab ' + n + '</span><span>Yesterday</span></a></div></li>').join("") +
    '</ul></div>';
  await open("/komik/solo", themes);
  assert.equal((await scan()).entries[0].label, "Chapter 3");
  await page.locator("li a").last().evaluate(el => el.href = "/another-chapter-2");
  assert.ok(!(await scan()).complete);
  const madara = '<div class="post-title"><h1>Solo</h1></div><ul class="listing-chapters_wrap">' +
    [3, 2].map(n => '<li class="wp-manga-chapter"><a href="/comic/solo/chapter-' + n +
      '">Capítulo ' + n + '</a><span>Today</span></li>').join("") + '</ul>';
  await open("/comic/solo", madara);
  assert.equal((await scan()).complete, true);
  await page.locator("li").last().evaluate(el => el.classList.add("locked"));
  assert.ok(!(await scan()).complete);
  await page.locator("li").last().evaluate(el => {
    el.classList.remove("locked");
    el.querySelector("a").href = "https://unrelated.example/comic/solo/chapter-2";
  });
  assert.ok(!(await scan()).complete);
  await open("/comic/solo", madara, secondOrigin);
  const mirror = await scan();
  assert.equal(mirror.complete, true);
  assert.equal(mirror.entries[0].url, secondOrigin + "/comic/solo/chapter-3");
  assert.equal(await pattern(), undefined);
  await page.evaluate(() => document.body.append(document.querySelector("ul").cloneNode(true)));
  assert.ok(!(await scan()).complete, "two chapter lists are ambiguous");
  console.log("PASS Y8.4.2 template arrival, pagination, mixed series, locks and external links");

  const target = origin + "/baca/dandadan-bab-255.845691";
  await page.route(target, route => route.fulfill({ contentType: "text/html; charset=utf-8", body:
    '<title>Dandadan Bab 255</title><main class="chapter-reader"><img src="https://mangafire.to/page.svg"></main>' }));
  await open("/komik/dandadan", list);
  await waitUntil(() => button("Continue to Chapter 255"), "custom arrival");
  const found = await scan();
  assert.equal(found.complete, true);
  assert.equal(found.entries[3].label, "Chapter 253.5");
  assert.equal(found.entries[1].url, target);
  assert.equal((await pattern()).manual, false);
  assert.doesNotMatch(JSON.stringify(await pattern()), /dandadan|84569|https:/i);
  await click("Continue to Chapter 255");
  await page.waitForURL(target);
  await waitUntil(async () => (await history()).length === 2, "custom visit");
  assert.equal((await history())[0].chapterLabel, "Chapter 255");
  await waitUntil(() => button("Undo"), "custom merge");
  console.log("PASS Y8.3 custom URL, post ID, decimal, original reader and Y8.2 merge");

  await open("/judul/dandadan", list.replaceAll("/baca/dandadan-bab-", "/dandadan-")
    .replace(/\.(?=845\d{3}\/)/g, "-").replaceAll("Bab ", "Chap. "));
  assert.equal((await scan()).entries[1].url, origin + "/dandadan-255-845691");
  await open("/cerita/dandadan", list.replaceAll("/baca/dandadan-bab-", "/komik/dandadan/eps-")
    .replaceAll("Bab ", "Eps. "));
  assert.equal((await scan()).entries[1].label, "Episode 255");
  await page.evaluate(() => { document.querySelector("main a").href = "/komik/wrong/eps-256.845692"; });
  assert.ok(!(await scan()).complete);
  await page.evaluate(() => { document.querySelector("main a").href = "/komik/dandadan/eps-260.845692"; });
  assert.ok(!(await scan()).complete);
  await page.evaluate(() => { document.querySelector("main a").href = "https://external.example/eps-256.845692"; });
  assert.ok(!(await scan()).complete);
  console.log("PASS Y8.3 flat URLs, episodes, mixed series, conflicting numbers and external links");

  await open("/manga/dandadan/", '<h1>Dandadan</h1><main>' +
    '<a href="/lector/dandadan/843555/">Hace 8 días Capítulo 256</a>' +
    '<a href="/lector/dandadan/836222/">Hace 22 días Capítulo 255</a></main>');
  const spanish = await scan();
  assert.equal(spanish.entries[1].label, "Chapter 255");
  assert.equal(spanish.entries[1].url, origin + "/lector/dandadan/836222");
  await open("/serie/solo", '<h1>Solo</h1><main><a href="/serie/solo/c2">Chapitre 2</a>' +
    '<a href="/serie/solo/c1">Capítulo 1</a></main>');
  assert.equal((await scan()).entries[0].label, "Chapter 2");

  const oni = '<article><header class="entry-header"><h1><a href="/manga/dandadan/">Dandadan</a></h1></header>' +
    '<div class="hachikuji"><div>' + ["255", "254", "26.50", "26.5", "26"].map((n, i) =>
      '<a href="/lector/dandadan/' + (843555 - i) + '/"><span>Hace un mes</span>' +
      '<h3 class="entry-title-h2">Capítulo ' + n + '</h3></a>').join("") + '</div></div></article>';
  await open("/manga/dandadan/", oni);
  const revived = await scan();
  assert.equal(revived.complete, true);
  assert.equal(revived.entries.length, 5);
  assert.equal(revived.order, "descending");
  await open("/manga/solo/", '<h1>Solo</h1><section class="aqua-series-section">' +
    '<a class="aqua-ch-quick-btn" href="/manga/solo/chapter-3/">Latest chapter</a>' +
    ["3", "2.5", "2"].map(n => '<div class="aqua-ch-list"><a class="aqua-ch-item" data-num="' + n +
      '" href="/manga/solo/chapter-' + n.replace(".", "-") + '/"><span class="aqua-ch-item__name">Chapter ' + n +
      '</span></a></div>').join("") + '</section>');
  const blocks = await scan();
  assert.equal(blocks.complete, true);
  assert.equal(blocks.entries[1].label, "Chapter 2.5");
  await open("/manga/solo.123", '<h1>Solo</h1><div class="chapters"><table><tbody>' +
    ["3", "2", "1.5: Special"].map(n => '<tr><td><div class="chapter"><a href="/manga/solo.123/c' +
      n.split(":")[0] + '">Chapter ' + n + '</a></div></td></tr>').join("") + '</tbody></table></div>');
  assert.equal((await scan()).entries.length, 3);
  console.log("PASS Y8.4.4a series headers, decimal suffixes, split lists and numbered specials");

  const manual = name => '<main><h2>' + name + '</h2><div>' +
    '<a href="/xyz/847291/928371">Chapter 11</a> <a href="/xyz/847291/928370">Chapter 10</a></div></main>';
  await open("/judul/847291", manual("Unusual"));
  assert.notEqual((await scan()).status, "scanned");
  await popup(".teach-start");
  await page.locator(".koma-yomichi-teach").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".koma-yomichi-teach").waitFor({ state: "detached" });
  assert.equal((await pattern()).manual, false);
  await popup(".teach-start");
  await page.locator(".koma-yomichi-teach").waitFor();
  await page.locator("main h2").click();
  await page.locator("main a").first().click();
  await page.locator("main a").last().click();
  await waitUntil(() => button("Save pattern"), "manual preview");
  await page.evaluate(() => { document.querySelector("main a").href = "/xyz/847291/928379"; });
  await click("Save pattern");
  assert.equal((await pattern()).manual, false, "a stale preview cannot be saved");
  await page.locator("main h2").click();
  await page.locator("main a").first().click();
  await page.locator("main a").last().click();
  await click("Save pattern");
  await waitUntil(async () => (await pattern())?.manual, "save pattern");
  assert.doesNotMatch(JSON.stringify(await pattern()), /unusual|847291|92837/i);
  assert.equal((await scan()).title, "Unusual");
  await open("/judul/123456", manual("Another").replaceAll("847291", "123456").replaceAll("92837", "83027"));
  assert.equal((await scan()).title, "Another");
  assert.equal((await scan()).complete, true);
  await page.evaluate(() => document.querySelector("main a").classList.add("locked"));
  assert.ok(!(await scan()).complete);
  await popup(".teach-forget");
  await waitUntil(async () => !await pattern(), "forget pattern");
  await driver.evaluate(() => chrome.extension.getViews({ type: "popup" })[0]?.close());
  const source = (name, ids) => '<main><h2>' + name + '</h2><section>' +
    ids.map((id, i) => '<a href="/chapter/' + id + '"><time>2 days ago</time> ' +
      '<strong>Chapter ' + (58 - i) + '</strong> <small>20 views</small></a>').join("<br>") +
    '</section></main>';
  const message = async text => (await cdp.send("Accessibility.getFullAXTree")).nodes
    .some(n => n.role.value === "StaticText" && n.name?.value.includes(text));
  await open("/source/rgypn3", source("Unusual", ["zx4dok6", "jpkeom", "koz3onl"]));
  assert.ok(!(await scan()).complete, "opaque source pages require teaching");
  await popup(".teach-start");
  await page.locator(".koma-yomichi-teach").waitFor();
  await page.locator("main h2").click();
  const labels = page.locator("main strong");
  await labels.first().click();
  await labels.first().click();
  assert.ok(await message("unique number"));
  await click("Back");
  assert.ok(await message("2/3"));
  await page.locator("time").first().click();
  await page.locator("time").last().click();
  assert.ok(await message("Click the number"));
  assert.ok(!await button("Save pattern"));
  await labels.first().click();
  await labels.last().click();
  await waitUntil(() => button("Save pattern"), "nested labels preview");
  assert.ok(await message("3 chapters found"));
  await click("Back");
  assert.ok(!await button("Save pattern"));
  await labels.nth(1).click();
  await click("Save pattern");
  await waitUntil(async () => (await pattern())?.field, "save relative field");
  assert.doesNotMatch(JSON.stringify(await pattern()), /Unusual|rgypn3|zx4dok6|Chapter 58|views/i);
  await open("/source/new123", source("Another", ["zz4dok6", "xy5pw7b", "mn3onl"]).replace("Chapter 56", "Volume 1 Chapter 56"));
  const learned = await scan();
  assert.equal(learned.complete, true);
  assert.equal(learned.entries[0].url, origin + "/chapter/zz4dok6");
  assert.equal(learned.entries[2].label, "Volume 1 Chapter 56");
  await page.evaluate(() => document.querySelector("main").insertAdjacentHTML("beforeend",
    '<button class="show-more-chapters">Show more chapters</button>'));
  assert.equal((await scan()).complete, false);
  await page.locator(".show-more-chapters").evaluate(el => el.remove());
  await page.locator("main a").first().evaluate(el => el.dataset.num = "55");
  assert.ok(!(await scan()).complete);
  await page.locator("main a").first().evaluate(el => delete el.dataset.num);
  await page.locator("small").first().evaluate(el => el.textContent = "Special");
  assert.ok(!(await scan()).complete);
  await page.locator("small").first().evaluate(el => el.textContent = "Chapter 99");
  assert.ok(!(await scan()).complete);
  await page.locator("small").first().evaluate(el => el.textContent = "20 views");
  await labels.first().evaluate(el => el.hidden = true);
  assert.ok(!(await scan()).complete);
  await open("/source/bad123", source("Another", ["zz4dok6", "xy5pw7b", "mn3onl"])
    .replace("/chapter/xy5pw7b", "https://external.example/chapter/xy5pw7b"));
  assert.ok(!(await scan()).complete);
  await popup(".teach-forget");
  await waitUntil(async () => !await pattern(), "forget nested field");
  console.log("PASS Y8.4.3 Back, retry, label fields, opaque IDs, conflicting metadata and pattern reuse");
  assert.equal((await history()).length, 2);
  console.log("PASS Y8.3 Teach Yomichi, cancel, preview, opaque IDs, another series, locks and forget");
});
