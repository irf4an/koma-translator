import assert from "node:assert/strict";
import { inspectDiscoveryPage } from "../src/background/yomichi-discovery-list.js";
import { discoveryLinks, planDiscovery, verifyDiscovery } from "../src/shared/yomichi-discovery.js";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { visitEnd } from "../src/shared/yomichi-matches.js";

const origin = "https://www.webtoons.com";
const base = origin + "/en/action/series/";
const list = base + "list?title_no=123";
const url = n => base + "ep-" + n + "/viewer?episode_no=" + n + "&title_no=123";
const visit = n => readingRecord({ readerUrl: url(n), title: "Series", chapterLabel: "Episode " + n }, 1);
const first = visit(1);
const links = discoveryLinks(first);
const snapshot = { rows: [first], works: [], matches: [] };
const plan = planDiscovery({ snapshot, chapterKey: first.chapterKey, enabledOrigins: new Set([origin]) });
const item = (id, label = id, query = "", attrs = "") =>
  '<li ' + attrs + '><a href="' + url(id) + query + '"><span class="subj">Episode ' + label +
  ' - title</span><span class="date">2025</span></a></li>';
const one = item(1), two = item(2);
const wrap = rows => '<ul id="_listUl">' + rows + '</ul>';
const page = rows => {
  const { scan } = inspectDiscoveryPage(wrap(rows), list, links, false);
  return { ...scan, sourceKey: first.sourceSeriesKey };
};
const decide = rows => verifyDiscovery(snapshot, plan, page(rows));
const next = rows => {
  const scan = page(rows);
  const decision = verifyDiscovery(snapshot, plan, scan);
  assert.equal(decision.status, "ready", JSON.stringify(decision));
  return scan.entries[decision.next];
};

assert.equal(next(one + two).url, url(2));
assert.equal(next(two + one).url, url(2));
assert.equal(next(one + item(17, "1.5") + two).url, url(17));
assert.equal(next(item(17, "1.5") + one).url, url(17));
assert.equal(next(two + item(17, "1.5") + one).label, "Episode 1.5");
assert.equal(next((one + two).replaceAll("Episode ", "[Season 3] Ep. ")).label, "Season 3 Ep. 2");
assert.equal(next((two + one).replaceAll("Episode ", "(Season 3) Ep.")).label, "Season 3 Ep.2");
assert.equal(decide(one.replace("Episode ", "(Season 3) Ep.") +
  two.replace("Episode ", "(Season 4) Ep.")).status, "incomplete");
assert.equal(decide(one + two + item(3, 2, "&edition=fan")).status, "choose_edition");
assert.equal(decide(item(1, 1, "&edition=fan") + one + two).status, "choose_edition");
assert.equal(decide(one + item(2, 2, "&edition=fan")).status, "choose_edition");
assert.equal(decide(one + item(3, 3)).status, "incomplete");
assert.equal(decide(one + item(3).replace("Episode 3", "Special 1") + two).reason, "special");
assert.equal(decide(one + two.replace("Episode 2", "Season 2 Episode 2")).status, "incomplete");
assert.equal(decide(one + item(2, 2, "", 'class="locked"')).status, "locked");
assert.equal(decide(one + two.replace("</li>", '<i class="icon-lock"></i></li>')).status, "locked");
for (const uncertain of [
  item(3, 2, "&lang=id"), item(3, 2, "", "hidden"), item(3, 2, "", 'style="display:none"'),
  item(3, 2, "", 'data-episode-no="4"'), item(3, "1-2"), item(3, "2a"), item(3, "2 (Special)"),
  item(3, 2, "&token=x"),
  '<li>Coming soon</li>', '<button>Load more</button>', item(3, 2).replace("title_no=123", "title_no=777"),
]) assert.equal(decide(one + uncertain + two).next, undefined, uncertain);

const lastSnapshot = { ...snapshot, rows: [visit(2)] };
const last = { ...plan, chapterKey: url(2), readerUrl: url(2) };
assert.equal(verifyDiscovery(lastSnapshot, last, page(two + one)).status, "no_next_visible");
assert.equal(decide(two + item(3)).reason, "missing_anchor");
assert.equal(decide(one).status, "incomplete");

// The official reader control must independently identify the same pair on
// a partial page. It cannot bless a gap, lock, stale match or an ending.
const partial = rows => ({ ...page(rows), complete: false, paginated: true });
const control = '<a class="pg_next _nextEpisode" href="' + url(2) + '">next</a>';
const found = inspectDiscoveryPage(control, url(1), links, true).next;
assert.deepEqual([...found], [url(2)]);
const proof = { from: url(1), to: [...found][0] };
const paged = (rows, evidence) => verifyDiscovery(snapshot, plan, partial(rows), evidence);
assert.equal(paged(two + one).status, "incomplete");
assert.equal(paged(two + one, proof).status, "ready");
assert.equal(paged(two + one, { ...proof, from: url(7) }).status, "incomplete");
assert.equal(paged(two + one, { ...proof, to: url(7) }).reason, "conflicting_navigation");
assert.equal(paged(item(3) + one, { ...proof, to: url(3) }).status, "incomplete");
assert.equal(paged(one + item(2, 2, "&edition=fan"), proof).status, "choose_edition");
assert.equal(paged(one + item(2, 2, "", "aria-disabled=true"), proof).status, "locked");
assert.equal(verifyDiscovery(lastSnapshot, last, partial(two + one)).status, "incomplete");
const previous = '<a class="_prevEpisode pg_prev" href="' + url(1) + '">Previous</a>';
const disabled = '<span class="pg_next dim"></span>';
const latest = markup => inspectDiscoveryPage(markup, url(2), links, true).lastAfter;
assert.equal(latest(previous + disabled), null, "carousel controls are not proof");
assert.equal(latest('<div id="toolbar">' + previous + disabled + control + '</div>'), null);
const lastAfter = latest('<div id="toolbar">' + previous + disabled + '</div>');
assert.equal(lastAfter, url(1));
const end = { from: url(2), lastAfter };
assert.equal(verifyDiscovery(lastSnapshot, last, partial(two + one), end).reason, "verified_latest");
for (const evidence of [{ ...end, from: url(1) }, { ...end, lastAfter: url(3) }]) {
  assert.equal(verifyDiscovery(lastSnapshot, last, partial(two + one), evidence).status, "incomplete");
}
assert.equal(verifyDiscovery(lastSnapshot, last, partial(item(3) + two + one), end).status, "incomplete");
assert.equal(verifyDiscovery(lastSnapshot, last, partial(one + two), end).status, "incomplete");
assert.equal(verifyDiscovery(lastSnapshot, last, partial(two + item(1, 1, "&edition=fan")), end).status, "incomplete");

const a = readingRecord({ title: "Series", chapterLabel: "Chapter 67",
  readerUrl: "https://mangafire.to/read/series.a3c/en/chapter-67" }, 2);
const b = visit(65);
const linked = { rows: [a, b], works: [{ workId: "linked", members: [a.sourceSeriesKey, b.sourceSeriesKey] }],
  matches: [{ ends: [visitEnd(a), visitEnd(b)] }] };
const other = planDiscovery({ snapshot: linked, chapterKey: a.chapterKey,
  sourceKey: b.sourceSeriesKey, enabledOrigins: new Set([origin]) });
const destination = page(item(65) + item(66) + item(67));
const match = verifyDiscovery(linked, other, destination);
assert.equal(destination.entries[match.next].url, url(66));
for (const changed of [{ matches: [] }, { works: [] }]) {
  assert.equal(verifyDiscovery({ ...linked, ...changed }, other, destination).status, "confirm_position");
}
assert.equal(verifyDiscovery(linked, other, page(item(67) + item(68))).status, "confirm_position");
assert.throws(() => page(Array.from({ length: 1001 }, (_, i) => item(i)).join("")), /too_many_links/);
assert.throws(() => page(Array.from({ length: 650 }, (_, i) =>
  item(i, i, "&edition=" + "界".repeat(72))).join("")), /too_many_links/);
console.log("PASS Y5.3 shared parsing, verified neighbors, partial boundaries, locks, variants and exact saved matches");
