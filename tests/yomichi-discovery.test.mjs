import assert from "node:assert/strict";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { visitEnd } from "../src/shared/yomichi-matches.js";
import { isDiscoveryList, planDiscovery } from "../src/shared/yomichi-discovery.js";

const fire = "https://mangafire.to";
const web = "https://www.webtoons.com";
const list = web + "/en/action/horizon/list?title_no=123";
const series = fire + "/title/a3c-horizon";
const visit = (readerUrl, n = 1) => {
  const row = readingRecord({ readerUrl, title: "HORIZON", chapterLabel: "Chapter " + n }, n);
  assert.ok(row);
  return row;
};
const first = visit(web + "/en/action/horizon/ep-1/viewer?title_no=123&episode_no=1");
const latest = visit(web + "/en/action/horizon/viewer?title_no=123&episode_no=20", 20);
const old = visit(fire + "/read/horizon.a3c/en/chapter-1?edition=official");
const modern = visit(series + "/chapter/p7xw5m", 4);
const enabledOrigins = new Set([fire, web]);
function plan(row, tabs = [], overrides = {}) {
  return planDiscovery({ snapshot: { rows: [row], works: [], matches: [] },
    chapterKey: row.chapterKey, enabledOrigins,
    eligibleTabs: tabs.map((url, id) => ({ id, url })), ...overrides });
}

// Explicit history entry beats the latest summary. Never search other sites
// because they have the same title or the only available series tab.
const snapshot = { rows: [latest, first, modern, old], works: [], matches: [] };
const initial = structuredClone(snapshot);
assert.deepEqual(plan(first, [series], { snapshot }), {
  status: "reader_html", chapterKey: first.chapterKey, readerUrl: first.readerUrl,
  sourceKey: first.sourceSeriesKey, anchor: visitEnd(first),
});
assert.equal(plan(first, [], { chapterKey: latest.chapterKey }).reason, "missing_visit");
assert.equal(plan(first, [list], { enabledOrigins: new Set([fire]) }).reason, "access_disabled");
assert.equal(plan(visit("https://example.org/read/horizon/en/chapter-1")).reason, "unsupported_site");
assert.equal(plan(first, [list]).status, "scan_tab");
assert.equal(plan(latest, [list]).status, "scan_tab");
for (const wrong of [
  list.replace("123", "124"), list.replace("/en/", "/id/"), list.replace("action", "drama"),
  list.replace("horizon", "different"), list.replace("https:", "http:"), list.replace("www.", "u@www."),
  list + "&title_no=123", list + "&lang=id", list + "&redirect=other", list + "&episode_no=2",
  list + "#login", first.readerUrl, series,
]) {
  assert.equal(isDiscoveryList(first, wrong), false, wrong);
  assert.equal(plan(first, [wrong]).status, "reader_html", wrong);
}
assert.equal(plan(first, [list, list + "&page=2"]).status, "choose_tab");
assert.deepEqual(plan(first, [series, list, list + "&page=2"]).choices, [
  { tabId: 1, listUrl: list }, { tabId: 2, listUrl: list + "&page=2" },
]);
assert.equal(plan(first, [list + "&sort=oldest"]).status, "scan_tab");
const tabs = [{ id: 1, url: list }, { id: 2, url: list, active: true }];
assert.equal(plan(first, [], { eligibleTabs: tabs }).tabId, 2);
for (const patch of [{ incognito: true }, { pendingUrl: list }, { discarded: true }, { id: -1 }]) {
  assert.equal(plan(first, [], { eligibleTabs: [{ ...tabs[0], ...patch }] }).status, "reader_html");
}

assert.equal(old.sourceSeriesKey, modern.sourceSeriesKey);
for (const row of [old, modern]) {
  assert.equal(plan(row).status, "assisted");
  assert.equal(plan(row, [series, series.replace("a3c", "a4c")]).listUrl, series);
  assert.equal(plan(row, [fire + "/manga/renamed.a3c"]).status, "scan_tab");
  assert.equal(plan(row, [old.readerUrl, modern.readerUrl]).status, "assisted");
}
const official = series + "?edition=official";
const fan = series + "?edition=fan";
assert.equal(plan(old, [fan, official]).listUrl, official);
assert.equal(plan(old, [fan, series + "?lang=id"]).status, "assisted");
assert.equal(plan(modern, [fan, official]).status, "assisted");
for (const bad of [
  { ...first, readerUrl: latest.readerUrl }, { ...first, sourceSeriesKey: old.sourceSeriesKey },
  { ...first, lastReadAt: 0 }, visit(first.readerUrl + "&title_no=123"),
  visit(first.readerUrl + "&episode_no=2"), visit(first.readerUrl + "&lang=id"),
  visit(first.readerUrl.replace("https:", "http:")), visit(first.readerUrl.replace(".com/", ".com:8080/")),
  visit(old.readerUrl + "&version=other"), visit(old.readerUrl + "&lang=id"),
  visit(fire + "/read/horizon/en/chapter-1"),
]) assert.equal(plan(bad).reason, "ambiguous_identity");

const sourceKey = old.sourceSeriesKey;
const work = { workId: "joined", members: [first.sourceSeriesKey, sourceKey] };
const pair = { ends: [visitEnd(old), visitEnd(first)] };
const linked = { ...snapshot, works: [work], matches: [pair] };
const choose = (data, row = first) => plan(row, [series], { snapshot: data, sourceKey });
assert.equal(plan(first, [series], { snapshot: linked }).status, "reader_html");
assert.equal(plan(first, [series], { snapshot: linked, sourceKey,
  enabledOrigins: new Set([web]) }).reason, "access_disabled");
assert.equal(choose(linked).readerUrl, old.readerUrl);
assert.deepEqual(choose(linked).anchor, visitEnd(old));
assert.equal(choose(linked, latest).anchor, null);
assert.equal(choose({ ...linked, works: [] }).reason, "unlinked_source");
assert.equal(choose({ ...linked, matches: [pair, pair] }).reason, "ambiguous_match");
assert.equal(choose({ ...linked, works: [work, { ...work, workId: "other" }] }).reason, "unlinked_source");
const scanned = choose({ ...linked, rows: [first, modern] });
assert.equal(scanned.readerUrl, modern.readerUrl);
assert.equal(scanned.anchor.url, old.readerUrl);
const reverse = plan(old, [], { snapshot: linked, sourceKey: first.sourceSeriesKey });
assert.equal(reverse.status, "reader_html");
assert.equal(reverse.readerUrl, first.readerUrl);
assert.deepEqual(reverse.anchor, visitEnd(first));
assert.equal(isDiscoveryList(null, list), false);
assert.deepEqual(snapshot, initial);
console.log("PASS Y5.1 exact history, site eligibility, series URLs, variants and explicit linked sources");
