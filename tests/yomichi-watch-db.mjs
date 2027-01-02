import assert from "node:assert/strict";
import { chapterPath, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, root, driver, history }) => {
  driver.setDefaultTimeout(8000);
  driver.on("pageerror", e => console.error(e.message));
  const fire = "https://mangafire.to";
  const url = fire + chapterPath + "67";
  const initial = await driver.evaluate(async readerUrl => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const now = Date.now();
    await saveReadingVisit({ readerUrl, title: "Solo Leveling", chapterLabel: "Chapter 67" },
      { startedAt: now - 6500, lastReadAt: now });
    // Retain actual chapter and Y7 continuation data in a v6 database.
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const rows = await withHistory(["chapters", "continuations", "summaries"], "readonly", async db =>
      Promise.all(Object.values(db).map(s => result(s.getAll()))));
    await result(indexedDB.deleteDatabase("koma-yomichi"));
    const open = indexedDB.open("koma-yomichi", 6);
    open.onupgradeneeded = () => {
      const db = open.result;
      const add = (name, keyPath, indices = [], data = []) => {
        const s = db.createObjectStore(name, keyPath ? { keyPath } : {});
        for (const [key, path, options] of indices) s.createIndex(key, path, options);
        for (const row of data) s.put(row);
      };
      add("chapters", "chapterKey", [["series","sourceSeriesKey"],["recent","lastReadAt"],
        ["bySourceTime",["sourceSeriesKey","lastReadAt"]]], rows[0]);
      add("continuations","sourceSeriesKey",[["destination","hint.sourceKey"]],rows[1]);
      add("summaries","key",[["title","title"]],rows[2]);
      add("works","workId",[["members","members",{multiEntry:true,unique:true}]]);
      add("matches","id",["sources","urls"].map(k => [k,k,{multiEntry:true}]));
      add("positions",["sourceSeriesKey","chapterKey"],[["series","sourceSeriesKey"]]);
      add("dismissals",["left","right"],[["left","left"],["right","right"]]);
      add("deletions");
    };
    (await result(open)).close();
    return withHistory(["watches","continuations"], "readonly", async db =>
      [db.watches.transaction.db.version, await result(db.watches.count()), await result(db.continuations.count())]);
  }, url);
  assert.deepEqual(initial, [9,0,1]);
  const before = await history();
  const list = context.pages()[0];
  const series = fire + "/manga/solo-leveling.a3c";
  await list.route(series, route => route.fulfill({ contentType: "text/html",
    body: '<h1>Solo Leveling</h1><div class="chapter-list">' + [67,68].map(n =>
      '<a href="' + chapterPath + n + '">Chapter ' + n + '</a>').join("") + '</div>' }));
  await list.goto(series);
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.bringToFront();
  await driver.click(".show-continue");
  const panel = driver.locator(".watch-controls");
  const click = name => panel.getByRole("button", { name, exact: true }).click();
  await driver.click(".continue-title");
  await click("Start watching");
  await panel.getByText(/Chapter 68/).first().waitFor();
  // Reload an existing v8 label-only watch. The UI can show the label but
  // must never invent a URL. The next write drops the old metadata.
  const readWatch = () => driver.evaluate(async () => {
    const { result, withHistory } = await import("/src/shared/yomichi-store.js");
    return withHistory(["watches"], "readonly", async db => (await result(db.watches.getAll()))[0]);
  });
  const fresh = await readWatch();
  assert.equal(fresh.nextToRead.label, "Chapter 68");
  for (const field of ["mode", "lastAttempt", "nextLabel"]) assert.ok(!(field in fresh));
  await driver.evaluate(async () => {
    const { result, withHistory } = await import("/src/shared/yomichi-store.js");
    await withHistory(["watches"], "readwrite", async db => {
      const [{ nextToRead, ...rest }] = await result(db.watches.getAll());
      db.watches.put({ ...rest, nextLabel: "Chapter 68 (legacy)", mode: "manual", lastAttempt: 1 });
    });
  });
  await driver.reload();
  await driver.click(".continue-title");
  await panel.getByText(/Chapter 68 \(legacy\)/).first().waitFor();
  await click("Pause");
  await panel.getByText("Watching paused.").waitFor();
  const paused = await readWatch();
  assert.deepEqual(paused.nextToRead, { label: "Chapter 68 (legacy)" });
  for (const field of ["mode", "lastAttempt", "nextLabel"]) assert.ok(!(field in paused));
  assert.equal(paused.groupId, fresh.groupId);
  assert.equal(paused.automatic, fresh.automatic);
  await driver.reload();
  await driver.click(".continue-title");
  await click("Resume watching");
  await panel.getByText(/Chapter 68/).first().waitFor();
  await click("Check now");
  await panel.getByRole("button", { name: "Check now" }).waitFor();
  await click("Stop watching");
  await panel.getByRole("button", { name: "Start watching" }).waitFor();
  assert.deepEqual(await history(), before);
  // Two actual extension pages attempt to create the same watch from one snapshot.
  const other = await context.newPage();
  await other.goto(root + "/manifest.json");
  const tabs = [driver, other];
  await Promise.all(tabs.map(tab => tab.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { readShelf } = await import("/src/shared/yomichi-continue-db.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    window.shelf = async () => {
      const snapshot = await db.readReadingSnapshot({ overview: true });
      return readShelf(buildReadingIdentity(snapshot.rows, snapshot).groups);
    };
    window.item = (await window.shelf())[0];
    window.key = window.item.members[0].row.sourceSeriesKey;
    window.access = { enabled: new Set([window.key]), enabledOrigins: new Set(["https://mangafire.to"]) };
  })));
  const edits = await Promise.all(tabs.map(tab => tab.evaluate(async () => {
    const { controlWatch } = await import("/src/shared/yomichi-watch-db.js");
    try { await controlWatch(window.item, window.key, "start", window.access); return "ok"; }
    catch (e) { return e.name; }
  })));
  assert.deepEqual(edits.sort(), ["YomichiStalePreview", "ok"]);
  const results = await other.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { controlWatch, finishWatch } = await import("/src/shared/yomichi-watch-db.js");
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const { selectPrimary } = await import("/src/shared/yomichi-continue-db.js");
    const all = () => withHistory(["watches"], "readonly", s => result(s.watches.getAll()));
    const { shelf, key, access } = window;
    const [first] = await shelf();
    const ticket = first.members[0].watch;
    await controlWatch(first, key, "pause", access);
    const stale = await finishWatch(first.group, ticket, { status: "locked" }, access);
    await controlWatch((await shelf())[0], key, "resume", access);
    const now = Date.now();
    await db.saveReadingVisit({ readerUrl: "https://manhuaplus.com/manga/solo/chapter-67/",
      title: "Solo Leveling", chapterLabel: "Chapter 67" }, { startedAt: now - 6500, lastReadAt: now });
    const second = (await shelf()).find(i => i.members[0].row.sourceSeriesKey !== key);
    const secondKey = second.members[0].row.sourceSeriesKey;
    access.enabled.add(secondKey);
    access.enabledOrigins.add("https://manhuaplus.com");
    await controlWatch(second, secondKey, "start", access);
    const snapshot = await db.readReadingSnapshot({ overview: true });
    const { work } = await db.linkReadingSources(db.previewReadingLink(snapshot, key, secondKey));
    const paused = (await all()).map(w => w.paused && w.conflict);
    const [joined] = await shelf();
    await selectPrimary(joined, joined.members.find(m => m.row.sourceSeriesKey === key).row);
    const chosen = await controlWatch((await shelf())[0], key, "start", access);
    const unique = (await all()).length;
    await db.splitReadingSource(work, secondKey);
    const split = (await all()).map(w => w.sourceKey);
    const single = (await shelf()).find(i => i.members[0].row.sourceSeriesKey === key);
    const check = await controlWatch(single, key, "check", access);
    await db.deleteReadingSeries(key);
    const deleted = await finishWatch(single.group, check, { status: "locked" }, access)
      .catch(e => e.name);
    const remaining = (await all()).length;
    await controlWatch((await shelf())[0], secondKey, "start", access);
    await db.clearReadingHistory();
    return { stale, paused, unique, retained: split.length === 1 && split[0] === chosen.sourceKey,
      deleted, remaining, cleared: (await all()).length };
  });
  assert.deepEqual(results, { stale: false, paused: [true,true], unique: 1, retained: true,
    deleted: "YomichiStalePreview", remaining: 0, cleared: 0 });
  await other.evaluate(async () => {
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const { withHistory, sourceSummary } = await import("/src/shared/yomichi-store.js");
    await chrome.storage.local.set({ siteFeatures: { "webtoons.com": { translation: false, yomichi: true } } });
    const now = Date.now();
    const row = readingRecord({ readerUrl: "https://www.webtoons.com/en/action/story/ep-1/viewer?title_no=1&episode_no=1",
      title: "Story", chapterLabel: "Episode 1" }, now);
    await withHistory(["chapters", "summaries"], "readwrite", db => {
      db.chapters.add(row);
      db.summaries.add(sourceSummary(row, 1));
    });
  });
  const worker = context.serviceWorkers().find(w => w.url().startsWith(root));
  await worker.evaluate(() => {
    globalThis.watchRequests = 0;
    globalThis.episodes = [2, 1];
    globalThis.fetch = async (raw, init) => {
      const url = new URL(raw.url || raw);
      if (url.hostname !== "www.webtoons.com" || init.credentials !== "omit") throw Error("Unexpected request");
      globalThis.watchRequests++;
      const html = url.pathname.endsWith("/list") ? '<ul id="_listUl">' + globalThis.episodes.map(n =>
        '<li><a href="ep-' + n + '/viewer?title_no=1&amp;episode_no=' + n +
        '"><span class="subj">Episode ' + n + '</span></a></li>').join("") + '</ul>' :
        '<a href="../list?title_no=1">List</a>';
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    };
  });
  await driver.reload();
  await driver.click(".continue-title");
  await click("Start watching");
  await panel.getByText(/Episode 2/).first().waitFor();
  await driver.reload();
  await driver.click(".continue-title");
  await panel.getByText(/Episode 2/).first().waitFor();
  assert.equal(await worker.evaluate(() => globalThis.watchRequests), 2);
  const alarm = () => driver.evaluate(() => chrome.alarms.get("yomichi.watch"));
  assert.ok(!await alarm());
  await click("Enable automatic checks");
  await panel.getByRole("button", { name: "Turn off automatic checks" }).waitFor();
  await waitUntil(alarm, "alarm missing");
  assert.ok((await alarm()).scheduledTime > Date.now() + 11 * 3600000);
  const trigger = () => driver.evaluate(async () => {
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    await withHistory(["watches"], "readwrite", async ({ watches }) => {
      const [watch] = await result(watches.getAll());
      watches.put({ ...watch, nextCheckAt: Date.now() - 1000 });
    });
    await chrome.alarms.create("yomichi.watch", { when: Date.now() + 150 });
  });
  const waitScheduled = minimum => waitUntil(() => driver.evaluate(async minimum => {
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const [w] = await withHistory(["watches"], "readonly", db => result(db.watches.getAll()));
    const alarm = await chrome.alarms.get("yomichi.watch");
    return w.nextCheckAt > Date.now() + minimum && alarm && alarm.scheduledTime >= w.nextCheckAt;
  }, minimum), "alarm did not reschedule");
  await worker.evaluate(() => { globalThis.episodes = [3, 2, 1]; });
  await trigger();
  await waitUntil(async () => await worker.evaluate(() => globalThis.watchRequests) >= 4, "missing fetch");
  await waitScheduled(3600000);
  assert.equal(await worker.evaluate(() => globalThis.watchRequests), 4);
  await trigger();
  await waitScheduled(30000);
  assert.equal(await worker.evaluate(() => globalThis.watchRequests), 4);
  const badge = () => driver.evaluate(() => chrome.action.getBadgeText({}));
  await waitUntil(async () => await badge() === "1", "missing release badge");
  const popup = await context.newPage();
  await popup.goto(root + "/src/popup/popup.html");
  await popup.waitForSelector(".watch-count");
  assert.match(await popup.textContent(".watch-count"), /1/);
  const destination = context.waitForEvent("page");
  await popup.click(".watch-count");
  const updates = await destination;
  await updates.waitForSelector(".watch-badge");
  assert.equal(await updates.getAttribute(".show-updates", "aria-pressed"), "true");
  assert.equal(updates.url(), root + "/src/reader/reader.html#history");
  const visits = await history();
  await updates.getByRole("button", { name: "Mark as seen" }).click();
  await waitUntil(async () => !await badge(), "badge still visible");
  assert.deepEqual(await history(), visits);
  await updates.click(".show-watched");
  await updates.waitForSelector(".continue-card");
  await updates.close();
  await popup.close();
  await driver.bringToFront();
  console.log("PASS Y9.4 badge, popup, filters, seen without advancing history");
  await click("Pause");
  await waitUntil(async () => !await alarm(), "alarm still scheduled");
  await click("Resume watching");
  await waitUntil(alarm, "alarm missing");
  await panel.getByRole("button", { name: "Check now" }).waitFor();
  await driver.evaluate(() => chrome.storage.local.remove("yomichi.spacing.webtoons.com"));
  await worker.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  });
  const count = await worker.evaluate(() => globalThis.watchRequests);
  await trigger();
  await waitScheduled(500000);
  assert.equal(await worker.evaluate(() => globalThis.watchRequests), count);
  await worker.evaluate(() => {
    delete navigator.onLine;
    globalThis.fetch = async () => {
      globalThis.watchRequests++;
      return new Response(null, { status: 429, headers: { "Retry-After": "7200" } });
    };
  });
  await trigger();
  await waitScheduled(7100000);
  assert.equal(await worker.evaluate(() => globalThis.watchRequests), count + 1);
  await driver.evaluate(() => chrome.storage.local.set({ siteFeatures: {} }));
  await waitUntil(async () => !await alarm(), "alarm still scheduled");
  // Mock the optional OS boundary only, leaving the real IndexedDB transactions intact.
  const notices = await other.evaluate(async () => {
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const sent = [];
    let click, destination;
    const fake = {
      onClicked: { hasListener: () => !!click, addListener: fn => { click = fn; } },
      create: async (id, details) => sent.push(details.message), clear: async () => {},
    };
    Object.defineProperty(chrome, "notifications", { value: fake });
    chrome.permissions.contains = async () => true;
    chrome.tabs.create = async ({ url }) => { destination = url; };
    chrome.action.setBadgeText = async () => {};
    await chrome.storage.local.set({ watchDesktop: true, watchPrivate: true });
    const seed = async keys => withHistory(["watches"], "readwrite", db => {
      for (const key of keys) db.watches.put({ sourceKey: key, unseen: 1, pendingNotice: true,
        changeId: key, releaseLabel: "Secret chapter" });
    });
    const { syncNotices } = await import("/src/background/yomichi-notices.js");
    await seed(["one", "two"]);
    await Promise.all([syncNotices(), syncNotices()]);
    const restart = await import("/src/background/yomichi-notices.js?restart");
    await restart.syncNotices();
    await seed(["three"]);
    await syncNotices();
    click("yomichi.releases");
    chrome.permissions.contains = async () => false;
    await seed(["four"]);
    await syncNotices();
    return { sent, destination };
  });
  assert.equal(notices.sent.length, 2);
  assert.match(notices.sent[0], /2/);
  assert.doesNotMatch(notices.sent[1], /Secret/);
  assert.ok(notices.destination.endsWith("#history-updates"));
  console.log("PASS Y9.4 notification grouping, concurrent refresh, restart, privacy, click and denial");
  console.log("PASS Y9.3 opt-in, alarm, scheduled HTML, domain spacing, pause, offline, 429 and access removal");
  console.log("PASS Y9.2 HTML result persists without polling on reload");
  console.log("PASS Y9.2 concurrent tabs, stale checks, merge, conflict resolution, split and deletion");
  console.log("PASS Y9.2 v6 upgrade, watch controls, manual list, pause, reload and stop");
});
