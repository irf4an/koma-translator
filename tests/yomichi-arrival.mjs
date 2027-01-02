import assert from "node:assert/strict";
import { buildCustomSite } from "../src/shared/sites.js";
import { customHost, withReaderFixture, waitUntil } from "./fixture/yomichi.mjs";

async function cardActions(context, page) {
  const cdp = await context.newCDPSession(page);
  const controls = async () => (await cdp.send("Accessibility.getFullAXTree")).nodes
    .filter(n => n.role.value === "button").map(n => n.name?.value);
  const click = async text => {
    const button = (await cdp.send("Accessibility.getFullAXTree")).nodes
      .find(n => n.role.value === "button" && n.name?.value.includes(text));
    assert.ok(button, JSON.stringify(await controls()));
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: button.backendDOMNodeId });
    await page.mouse.click((model.border[0]+model.border[4])/2, (model.border[1]+model.border[5])/2);
  };
  return { controls, click };
}

await withReaderFixture(async ({ context, driver, history, waitForReader }) => {
  const page = context.pages()[0];
  const series = "https://mangadex.org/title/123/dandadan";
  const url = "https://mangafire.to/read/dandadan.a3c/en/chapter-67";
  const next = "https://mangadex.org/chapter/abc68";
  await page.route(url, route => route.fulfill({ contentType: "text/html", body:
    '<title>Dandadan Chapter 67</title><main class="chapter-reader"><div class="reader-page" data-index="0">' +
    '<img class="reader-page__image" alt="Page 1" src="/page.svg" width="640" height="1000"></div></main>' }));
  await page.route(series, route => route.fulfill({ contentType: "text/html", body:
    '<title>Dandadan</title><h1>Dandadan</h1><div class="chapter-list">' +
    [68,67].map(n => '<a href="/chapter/abc' + n + '">Chapter ' + n + '</a>').join("") + '</div>' }));
  await page.route(next, route => route.fulfill({ contentType: "text/html", body:
    '<title>Dandadan Chapter 68</title><main class="chapter-reader"><img src="https://mangafire.to/page.svg"></main>' }));
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    const active = { translation: false, yomichi: true };
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": active, "mangadex.org": active } });
  });
  await page.bringToFront();
  await page.goto(url);
  await waitForReader(page, true);
  await waitUntil(async () => (await history()).length === 1, "MangaFire visit");
  // A later reread must not become the Y8 reference in place of the Y7 primary.
  await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Dandadan", chapterLabel: "Chapter 12",
      readerUrl: "https://mangafire.to/read/dandadan.a3c/en/chapter-12" },
      { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  await page.goto(series);
  await waitForReader(page, true);
  const card = page.locator(".koma-yomichi-arrival");
  await card.waitFor();
  const { controls, click } = await cardActions(context, page);
  assert.equal(await history().then(rows => rows.length), 2);
  assert.ok((await controls()).some(s => s.includes("Chapter 67")));
  await page.evaluate(() => document.querySelector(".chapter-list a").remove());
  await click("Chapter 68");
  await waitUntil(async () => !(await controls()).some(s => s.includes("68")), "stale next");
  assert.equal(page.url(), series);
  await click("Dismiss");
  await card.waitFor({ state: "hidden" });
  await page.reload();
  await card.waitFor();
  const snapshot = () => driver.evaluate(async () =>
    (await import("/tests/fixture/yomichi-history.js")).fullSnapshot({ includeMatches: true }));
  await click("Continue to Chapter 68");
  await page.waitForURL(next);
  assert.equal((await snapshot()).works.length, 0, "click alone merged the series");
  await waitUntil(async () => (await history()).length === 3, "MangaDex visit");
  await card.waitFor();
  assert.ok((await controls()).includes("Undo"), JSON.stringify(await controls()));
  assert.ok(!(await controls()).includes("Review history"));
  const linked = await snapshot();
  assert.equal(linked.works.length, 1);
  assert.equal(linked.matches.length, 0);
  assert.equal(linked.rows.length, 3);
  assert.equal(await page.evaluate(() => document.querySelector(".koma-yomichi-arrival").shadowRoot), null);
  await page.evaluate(() => history.pushState({}, "", "/search?q=dandadan"));
  await card.waitFor({ state: "hidden" });
  await driver.evaluate(() => chrome.storage.sync.set({ systemLanguage: "id" }));
  await page.goto(series);
  await card.waitFor();
  assert.ok((await controls()).includes("Lihat riwayat"));
  assert.ok(!(await controls()).some(s => s.includes("Chapter 67")));
  await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Dandadan", chapterLabel: "Chapter 69",
      readerUrl: "https://mangadex.org/chapter/abc69" }, { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  await page.reload();
  await card.waitFor();
  assert.ok((await controls()).includes("Pilih posisi"));
  const opened = context.waitForEvent("page");
  await click("Pilih posisi");
  const choice = await opened;
  await choice.waitForURL("**/reader.html#history");
  await choice.locator(".history-visit").first().waitFor();
  await choice.close();
  await page.bringToFront();
  await driver.evaluate(() => chrome.storage.local.set({ siteFeatures: {
    "mangadex.org": { translation: false, yomichi: false },
    "mangafire.to": { translation: false, yomichi: true },
  } }));
  await waitForReader(page, false);
  await card.waitFor({ state: "hidden" });
  assert.equal((await history()).length, 4);
  console.log("PASS Y8 MangaFire to MangaDex, no popup, stale links, dismissal, navigation and reader");
});

await withReaderFixture(async ({ context, driver, waitForReader, history }) => {
  const page = context.pages()[0];
  const url = "https://" + customHost + "/manga/dandadan/";
  const third = url + "chapter-255";
  const fourth = "https://mangadex.org/title/abc/dandadan";
  const next = "https://mangadex.org/chapter/abc256";
  await page.route(fourth, route => route.fulfill({ contentType: "text/html", body:
    '<h1>Dandadan</h1><div class="chapter-list"><a href="/chapter/abc256">Chapter 256</a>' +
    '<a href="/chapter/abc255">Chapter 255</a></div>' }));
  for (const [address, n] of [[third, 255], [next, 256]]) {
    await page.route(address, route => route.fulfill({ contentType: "text/html", body:
      '<title>Dandadan Chapter ' + n + '</title><main class="chapter-reader"><img src="https://mangafire.to/page.svg"></main>' }));
  }
  const { site } = buildCustomSite({ name: "Fixture", url });
  await page.route(url, route => route.fulfill({ contentType: "text/html", body:
    '<h1>DANDADAN</h1><button role="tab" data-key="chapters" ' +
    'onclick="document.getElementById(\'chapter-list\').hidden=false"><span>Chapters</span></button>' +
    '<div id="chapter-list" hidden>' + [255, 254, 253].map(n =>
      '<a href="chapter-' + n + '/">Chapter ' + n + '</a>').join("") + '</div>' }));
  await driver.evaluate(async site => {
    const active = { translation: false, yomichi: true };
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ customSites: [site], siteFeatures: {
      [site.host]: active, "mangafire.to": active, "weebcentral.com": active, "mangadex.org": active,
    } });
    const db = await import("/src/shared/yomichi-db.js");
    const { arrivalHint } = await import("/src/background/yomichi-arrival.js");
    for (const [n, readerUrl] of [[253, "https://mangafire.to/title/3r5x9-dandadann/chapter/opaque253"],
      [254, "https://weebcentral.com/chapters/01WC"]]) {
      const lastReadAt = Date.now() - (255 - n) * 1000;
      await db.saveReadingVisit({ title: "Dandadan", chapterLabel: "Chapter " + n, readerUrl },
        { lastReadAt, startedAt: lastReadAt - 6000 });
    }
    if (await arrivalHint("Dandadan", site.url)) throw Error("two unlinked works are ambiguous");
    const data = await db.readReadingSnapshot();
    const [latest, older] = data.rows;
    await db.linkReadingSources(db.previewReadingLink(data, older.sourceSeriesKey, latest.sourceSeriesKey));
  }, site);
  await page.bringToFront();
  await page.goto(url);
  await waitForReader(page, true);
  const { controls, click } = await cardActions(context, page);
  await page.locator(".koma-yomichi-arrival").waitFor();
  await page.waitForTimeout(4300); // Let the initial series-page retries expire.
  assert.ok(!(await controls()).some(s => s.includes("Chapter 255")));
  const chapters = page.getByRole("tab", { name: "Chapters" }).locator("span");
  await chapters.click();
  await waitUntil(async () => (await controls()).includes("Continue to Chapter 255"), "late chapter tab");
  assert.ok((await controls()).includes("Open Chapter 254"));
  await click("Dismiss");
  await chapters.click();
  await page.waitForTimeout(700);
  assert.equal(await page.locator(".koma-yomichi-arrival").count(), 0);
  assert.equal((await history()).length, 2);
  console.log("PASS Y8 linked work on a third custom site, delayed chapters and dismissal");

  const snapshot = () => driver.evaluate(async () => {
    const { fullSnapshot } = await import("/tests/fixture/yomichi-history.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { readShelf } = await import("/src/shared/yomichi-continue-db.js");
    const data = await fullSnapshot();
    const [group] = buildReadingIdentity(data.rows, data).groups.filter(g => g.workId);
    const [{ members }] = await readShelf([group]);
    return { hosts: group.sources.map(s => s.host), visits: data.rows.length, dismissed: data.dismissals.length,
      primary: members.find(m => m.state.selectedWork === group.workId)?.row.chapterLabel };
  });
  const merged = async (n, target, host, count) => {
    await waitUntil(async () => (await controls()).includes("Continue to Chapter " + n), "no next " + n);
    await click("Continue to Chapter " + n);
    await page.waitForURL(target);
    assert.equal((await snapshot()).hosts.length, count - 1, "navigation alone cannot join a work");
    await waitUntil(async () => (await controls()).includes("Undo"), "no merge on " + host);
    const cdp = await context.newCDPSession(page);
    const tree = await cdp.send("Accessibility.getFullAXTree");
    assert.ok(tree.nodes.some(n => n.name?.value === host + " added · " + count + " sites connected"));
    await cdp.detach();
    const data = await snapshot();
    assert.equal(data.hosts.length, count);
    assert.equal(data.hosts.at(-1), host);
    assert.equal(data.primary, "Chapter " + n);
    return data;
  };
  await page.reload();
  await chapters.click();
  const three = await merged(255, third, customHost, 3);
  await page.goto(fourth);
  await merged(256, next, "mangadex.org", 4);
  await click("Undo");
  await waitUntil(async () => (await snapshot()).hosts.length === 3, "fourth site still linked");
  assert.deepEqual(await snapshot(), { ...three, visits: 4, dismissed: 3 });
  console.log("PASS Y8.2 custom site 255, fourth site 256, Undo preserves the prior group, primary and visits");
});

await withReaderFixture(async ({ driver }) => {
  const results = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { arrivalHint } = await import("/src/background/yomichi-arrival.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { readShelf, selectPrimary } = await import("/src/shared/yomichi-continue-db.js");
    const { mergeEvidence, mergeVisitedPair } = await import("/src/shared/yomichi-auto-merge.js");
    let stamp = Date.now() - 5000;
    const title = "Dandadan";
    const origin = i => "https://site" + i + ".example";
    const item = (i, n) => ({ label: "Chapter " + n, url: origin(i) + "/manga/dandadan/chapter-" + n });
    async function visit(i) {
      const { label: chapterLabel, url: readerUrl } = item(i, i);
      const row = { title, chapterLabel, readerUrl };
      if (!await db.saveReadingVisit(row, { lastReadAt: ++stamp, startedAt: stamp - 6000 })) throw Error("visit");
      return row;
    }
    async function proof(i) {
      const capture = {};
      const sample = { readerUrl: item(i, i).url, chapterLabel: item(i, i).label };
      await arrivalHint(title, origin(i) + "/manga/dandadan", sample, capture);
      const evidence = mergeEvidence(capture.source, title, origin(i), item(i, i - 1), item(i, i), capture);
      if (!evidence) throw Error("missing merge evidence for site " + i);
      return evidence;
    }
    await visit(1);
    for (let i = 2; i <= 17; i++) {
      const evidence = await proof(i);
      const work = await mergeVisitedPair(evidence, await visit(i), stamp);
      if (work?.members.length !== i) throw Error("failed to append site " + i);
    }
    const pending = await proof(18);
    const data = await db.readReadingSnapshot();
    const [shelf] = await readShelf(buildReadingIdentity(data.rows, data).groups);
    await selectPrimary(shelf, shelf.members[0].row);
    const latest = await visit(18);
    const stale = await mergeVisitedPair(pending, latest, stamp);
    const changed = await db.readReadingSnapshot();
    const [current] = await readShelf(buildReadingIdentity(changed.rows, changed).groups.filter(g => g.workId));
    await selectPrimary(current, current.members.at(-1).row);
    const rejected = await proof(18);
    await db.dismissReadingLink(db.previewReadingLink(changed, changed.works[0].members[0], rejected.target.sourceSeriesKey));
    const blocked = await mergeVisitedPair(rejected, latest, stamp);
    const final = await (await import("/tests/fixture/yomichi-history.js")).fullSnapshot();
    return { stale, blocked, visits: final.rows.length, members: final.works[0].members.length };
  });
  assert.deepEqual(results, { stale: null, blocked: null, visits: 18, members: 17 });
  console.log("PASS Y8.2 beyond 16 sources, changed primary and dismissal against a non-primary member");
});

await withReaderFixture(async ({ context, driver, waitForReader }) => {
  const page = context.pages()[0];
  const series = "https://weebcentral.com/series/01DANDADAN/Dandadan";
  const next = "https://weebcentral.com/chapters/01NEXT";
  await page.route(series, route => route.fulfill({ contentType: "text/html", body:
    '<h1>Dandadan</h1><div id="chapter-list">' +
    '<a href="/chapters/01NEXT">Chapter 254</a><a href="/chapters/01SAME">Chapter 253</a></div>' }));
  await page.route(next, route => route.fulfill({ contentType: "text/html", body:
    '<title>Dandadan Chapter 254</title><main class="chapter-reader"><img src="https://mangafire.to/page.svg"></main>' }));
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "id" });
    const active = { translation: false, yomichi: true };
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": active, "weebcentral.com": active } });
    const lastReadAt = Date.now();
    await (await import("/src/shared/yomichi-db.js")).saveReadingVisit({
      title: "Dandadan", chapterLabel: "Chapter 253",
      readerUrl: "https://mangafire.to/title/3r5x9-dandadann/chapter/opaque253",
    }, { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  const snapshot = () => driver.evaluate(async () => {
    const { fullSnapshot } = await import("/tests/fixture/yomichi-history.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { readShelf } = await import("/src/shared/yomichi-continue-db.js");
    const { chooseContinuation } = await import("/src/shared/yomichi-continue.js");
    const data = await fullSnapshot();
    const groups = buildReadingIdentity(data.rows, data).groups;
    const [item] = await readShelf(groups);
    const decision = chooseContinuation(item.members, item.group.workId, item.matches, new Set(), Date.now());
    return { rows: data.rows, groups: groups.length, dismissed: data.dismissals.length,
      chapter: decision.row.chapterLabel, action: decision.action };
  });
  const card = page.locator(".koma-yomichi-arrival");
  const { controls, click } = await cardActions(context, page);
  await page.bringToFront();
  await page.goto(next);
  await waitForReader(page, true);
  const toast = page.locator(".koma-yomichi-saved");
  await toast.waitFor();
  assert.equal(await toast.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  assert.equal(await card.count(), 0);
  const before = await snapshot();
  assert.equal(before.groups, 2, "independent visit must remain unlinked");
  assert.ok(!(await controls()).includes("Lihat riwayat"));
  await toast.waitFor({ state: "detached", timeout: 5000 });
  await page.goto(series);
  await card.waitFor();
  await click("Lanjut Chapter 254");
  await page.waitForURL(next);
  await card.waitFor();
  assert.ok((await controls()).includes("Batalkan"), JSON.stringify(await controls()));
  assert.ok(!(await controls()).includes("Lihat riwayat"));
  const merged = await snapshot();
  assert.equal(merged.groups, 1);
  assert.equal(merged.chapter, "Chapter 254");
  assert.notEqual(merged.action, "choose");
  const local = await driver.evaluate(async url => {
    const { arrivalHint } = await import("/src/background/yomichi-arrival.js");
    return arrivalHint("Dandadan", url, { readerUrl: url, chapterLabel: "Chapter 254" });
  }, next);
  assert.equal(local.anchor.url, next);
  assert.equal(local.label, "Chapter 254");
  await card.hover();
  await page.waitForTimeout(10200);
  assert.ok((await controls()).includes("Batalkan"));
  await click("Batalkan");
  await waitUntil(async () => (await snapshot()).groups === 2, "undo failed");
  const split = await snapshot();
  assert.deepEqual(split.rows, merged.rows);
  assert.equal(split.dismissed, 1);
  const blocked = await driver.evaluate(async rows => {
    const { mergeEvidence, mergeVisitedPair } = await import("/src/shared/yomichi-auto-merge.js");
    const [target, source] = rows;
    const origin = new URL(target.readerUrl).origin;
    const proof = mergeEvidence(source, source.title, origin,
      { label: source.chapterLabel, url: origin + "/chapters/01SAME" },
      { label: target.chapterLabel, url: target.readerUrl });
    return mergeVisitedPair(proof, target, target.lastReadAt);
  }, split.rows);
  assert.equal(blocked, null, "a rejected pair cannot be auto-linked again");
  console.log("PASS Y8.1 Weeb Central 253 → 254, manual visit, automatic link, shelf and Undo");
});
