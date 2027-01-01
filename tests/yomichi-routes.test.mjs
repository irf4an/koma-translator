import assert from "node:assert/strict";
import { BUILTIN_SITES } from "../src/shared/sites.js";
import { customListCandidate, isResumePage } from "../src/shared/site-features.js";
import { readingRecord, readingUrl } from "../src/shared/yomichi-history.js";
import { planDiscovery, isDiscoveryList } from "../src/shared/yomichi-discovery.js";
import { series, parseListEntry } from "../src/shared/yomichi-list.js";
import { resolveReadingChapter } from "../src/content/yomichi-tracker.js";

// Contract examples, not claims about a site's current public DOM.
const routes = {
  mangaplus: ["/titles/1003", "/viewer/9003"],
  mangadex: ["/title/abcd/solo", "/chapter/abcd-efgh/1"],
  mangafire: ["/title/ab3-solo", "/title/ab3-solo/chapter/opaque", "assisted"],
  weebcentral: ["/series/ABC/Solo", "/chapters/DEF"],
  batoto: ["/series/12", "/chapter/34"],
  webtoon: ["/en/action/solo/list?title_no=12", "/en/action/solo/viewer?title_no=12&episode_no=67", "reader_html"],
  tapas: ["/series/solo/info", "/episode/99999"],
  asura: ["/series/solo", "/series/solo/chapter/67"],
  "naver-webtoon": ["/webtoon/list?titleId=123", "/webtoon/detail?titleId=123&no=888", null, "67화"],
  kakaopage: ["/content/987", "/content/987/viewer/12345", null, "67화"],
  kuaikan: ["/web/topic/1234/", "/webs/comic-next/67890", null, "第67话"],
  manhuaplus: ["/manga/solo/", "/manga/solo/chapter-67-5/", "reader_html", "Chapter 67.5"],
  colamanga: ["/manga-aa123/", "/manga-aa123/opaque.html", null, "第67话"],
  "pixiv-comic": ["/works/123", "/episodes/456", null, "第67話"],
  rawkuma: ["/manga/solo", "/solo-chapter-67"],
  "comic-walker": ["/detail/KC_12_S", "/detail/KC_12_S/episodes/KC_222_E?co=true", null, "第67話その1"],
};
function plan(row, tabs = [], enabledOrigins = new Set([new URL(row.readerUrl).origin])) {
  return planDiscovery({ snapshot: { rows: [row] }, chapterKey: row.chapterKey, enabledOrigins,
    eligibleTabs: tabs.map((url, id) => ({ id, url })) });
}
function visit(readerUrl) {
  const row = readingRecord({ readerUrl, title: "Solo", chapterLabel: "Chapter 67" }, 1);
  assert.ok(row, readerUrl);
  return row;
}
for (const site of BUILTIN_SITES) {
  const [list, chapter, dedicated, labelText = "Chapter 67"] = routes[site.id];
  const origin = new URL(site.url).origin;
  const row = visit(origin + chapter);
  const url = origin + list, page = new URL(url);
  assert.equal(isResumePage(site.url), false);
  assert.equal(isResumePage(url), true, site.id);
  assert.equal(isResumePage(row.readerUrl), false, site.id);
  assert.equal(isDiscoveryList(row, url), true, site.id);
  assert.equal(plan(row, [url]).status, "scan_tab", site.id);
  assert.equal(plan(row, [url], new Set()).reason, "access_disabled", site.id);
  const item = parseListEntry({ raw: chapter, labelText }, page, series(page));
  assert.equal(item?.url, row.readerUrl, site.id);
  if (dedicated) assert.equal(plan(row).status, dedicated);
  else {
    assert.equal(plan(row).reason, "open_reader");
    assert.equal(plan(row, [origin + chapter]).readerTab, true, site.id);
  }
}
const kiryuu = new URL("https://v8.kiryuu.to/manga/dandadan/");
for (const [number, id] of [["254", "845692"], ["255", "849781"], ["19.5", "304367"]]) {
  const raw = kiryuu.href + "chapter-" + number + "." + id + "/";
  const label = "Chapter " + number;
  const readerUrl = raw.slice(0, -1);
  const entry = parseListEntry({ raw, labelText: label + " 1 month ago" }, kiryuu, series(kiryuu));
  assert.equal(entry?.url, readerUrl);
  assert.equal(entry.label, label);
  assert.equal(parseListEntry({ raw, labelText: "Chapter 253" }, kiryuu, series(kiryuu)), null);
  const h1Text = "Baca DANDADAN " + label + " Bahasa Indonesia";
  assert.deepEqual(resolveReadingChapter({ url: raw, h1Text, titleTag: h1Text + " - Kiryuu ID" }),
    { readerUrl, title: "DANDADAN", chapterLabel: label });
  assert.equal(resolveReadingChapter({ url: raw, titleTag: "DANDADAN Chapter 253" }), null);
  assert.equal(resolveReadingChapter({ url: raw, titleTag: "DANDADAN" }), null);
}
const other = new URL("https://notkiryuu.to/manga/dandadan/");
const decimal = other.href + "chapter-254.845692/";
assert.equal(parseListEntry({ raw: decimal, labelText: "Chapter 254" }, other, series(other)), null);
assert.equal(parseListEntry({ raw: decimal, labelText: "Chapter 254.845692" }, other, series(other)).label,
  "Chapter 254.845692");
const site = "https://custom.example";
const learned = { route: { depth: 3, marker: "bab", delimiter: "-", separator: "." } };
const bab = site + "/baca/solo-bab-67.5.380201";
assert.equal(resolveReadingChapter({ url: bab, titleTag: "Solo Bab 67.5" }, null, learned).chapterLabel, "Chapter 67.5");
assert.equal(resolveReadingChapter({ url: bab, titleTag: "Solo Bab 66" }, null, learned), null);
assert.equal(resolveReadingChapter({ url: bab, titleTag: "Solo" }, null, learned), null);
assert.equal(resolveReadingChapter({ url: site + "/komik/solo/eps-25", titleTag: "Solo Eps. 25" }).chapterLabel,
  "Episode 25");
assert.equal(customListCandidate(site + "/komik/solo"), true);
assert.equal(customListCandidate("https://w1.fireforcemanga.org/"), true);
for (const slug of ["fireforce-chapter-3", "fire-force-chapter-303"]) {
  const row = readingRecord({ title: "Fire Force", chapterLabel: "Chapter 3",
    readerUrl: "https://w1.fireforcemanga.org/manga/" + slug + "/" }, 1);
  assert.equal(row.sourceSeriesKey, "w1.fireforcemanga.org|slug|fire-force");
}
assert.equal(customListCandidate("https://w1.fireforcemanga.org/?page=3"), false);
for (const raw of [bab, site, site + "/search/solo", site + "/login", site + "/komik/solo?token=xy",
  site + "/komik/solo/eps-255", "https://mangadex.org/komik/solo", "javascript:void(0)"])
  assert.equal(customListCandidate(raw), false, raw);
const customVisit = visit(site + "/baca/solo-bab-67.380201");
const customPlan = tabs => planDiscovery({ snapshot: { rows: [customVisit] }, chapterKey: customVisit.chapterKey,
  customSites: [{ host: "custom.example" }], enabledOrigins: new Set([site]),
  eligibleTabs: tabs.map((url, id) => ({ url, id })) });
assert.equal(customPlan([site + "/komik/solo"]).status, "scan_tab");
assert.equal(customPlan([site + "/search/solo"]).status, "unavailable");
assert.equal(customPlan([]).status, "unavailable");
const url = site + "/manga/solo/chapter-67";
const row = visit(url);
const list = site + "/manga/solo";
assert.equal(plan(row, [list]).listUrl, list);
assert.equal(plan(row, [list, list + "?page=2"]).status, "choose_tab");
assert.equal(plan(row, [url + "?page=2"]).readerTab, true);
assert.equal(plan(row, [url, list]).listUrl, list);
for (const wrong of [site + "/manga/other", site + "/search", list + "?lang=id", list + "?token=abc",
  list + "?page=-1", site + "/manga/x%2Fsolo", list + "#comments", list.replace("custom", "other"),
  site + "/manga/solo/chapter-68", list.replace("https:", "http:")]) {
  assert.equal(plan(row, [wrong]).reason, "open_reader", wrong);
}
const page = new URL(list);
for (const raw of ["javascript:void(0)", "#", "67", "/manga/other/chapter-67", url + "?token=abc",
  url + "?lang=id&language=en", url.replace("67", "68"), url.replace("custom", "other")])
  assert.equal(parseListEntry({ raw, labelText: "Chapter 67" }, page, series(page)), null, raw);
assert.equal(readingUrl(url + "?no=4"), null);
assert.equal(readingUrl(url + "?co=true"), null);
const naver = "https://comic.naver.com/webtoon/detail?titleId=123&no=888";
assert.equal(readingUrl(naver + "&no=2"), null);
assert.equal(resolveReadingChapter({ url: naver, titleTag: "Solo 67화" })?.chapterLabel, "Episode 67");
assert.equal(resolveReadingChapter({ url: "https://comic.pixiv.net/episodes/456",
  titleTag: "Solo 第67話" })?.chapterLabel, "Chapter 67");
console.log("PASS Y6 Sites Bar route contracts, opaque IDs, custom host and variant isolation");

const lector = "https://manga-oni.com/lector/dandadan/836222";
assert.deepEqual(resolveReadingChapter({ url: lector + "/p1", h1Text: "Dandadan",
  titleTag: "Dandadan capítulo 255 — Manga en línea | MangaOni" }),
  { title: "Dandadan", chapterLabel: "Chapter 255", readerUrl: lector });
assert.equal(resolveReadingChapter({ url: lector, titleTag: "Dandadan" }), null);

const repeatedHeading = { url: "https://custom.example/manga/eleceed/chapter-1/",
  titleTag: "Eleceed Chapter 1 – Read Online Free | Aqua Manga", h1Text: "Eleceed - Eleceed - Chapter 1" };
assert.equal(resolveReadingChapter(repeatedHeading)?.title, "Eleceed");
assert.equal(resolveReadingChapter({ ...repeatedHeading, h1Text: "Eleceed - Eleceed - Chapter 2" }), null);
assert.equal(resolveReadingChapter({ ...repeatedHeading, h1Text: "Eleceed - Another - Chapter 1" }), null);
