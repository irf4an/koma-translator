import assert from "node:assert/strict";
import { mergeEvidence } from "../src/shared/yomichi-auto-merge.js";
import { readingRecord } from "../src/shared/yomichi-history.js";

const title = "Dandadan";
const source = readingRecord({ title, chapterLabel: "Chapter 253",
  readerUrl: "https://mangafire.to/read/dandadan.a3c/en/chapter-253" }, 1000);
const site = "https://weebcentral.com";
const same = { label: "Ch. 253", url: site + "/chapters/01A" };
const next = { label: "Chapter 254", url: site + "/chapters/01B" };
const proof = (a = same, b = next, name = title, from = source) =>
  mergeEvidence(from, name, site, a, b);
assert.equal(proof().target.chapterKey, next.url);
assert.equal(proof(same, { ...next, label: "Chapter 253.5" }, "DANDADAN").anchor, same.url);
for (const label of ["Chapter 252", "Special", "Episode 253", "Season 2 Chapter 253", "Ch. 253 part 1"])
  assert.equal(proof({ ...same, label }), null, label);
for (const label of ["Chapter 255", "Chapter 253", "Chapter 254 extra", "Vol 2 Chapter 254"])
  assert.equal(proof(same, { ...next, label }), null, label);
for (const name of ["Dandadan 2", "Dandadan (Remake)", "Dandadan Official Edition"])
  assert.equal(proof(same, next, name), null, name);
for (const attrs of [{ language: "es" }, { edition: "new" }, { locked: true }])
  assert.equal(proof({ ...same, ...attrs }, { ...next, ...attrs }), null);
assert.equal(proof(same, { ...next, url: next.url + "?edition=other" }), null);
assert.equal(proof(same, { ...next, url: "https://mangadex.org/chapter/different" }), null);
assert.equal(proof(same, { ...next, url: same.url }), null);
assert.equal(proof(same, next, title, { ...source, sourceSeriesKey: "weebcentral.com|title|dandadan" }), null);
console.log("PASS Y8.1 exact pair, decimals, seasons, variants, language, locked and unrelated targets");

const wc = readingRecord({ title, readerUrl: next.url, chapterLabel: next.label }, 2000);
const custom = "https://v8.kiryuu.to";
const third = (older = source, extra = {}) => mergeEvidence(wc, title, custom,
  { label: "Chapter 254", url: custom + "/manga/dandadan/chapter-254.845692", ...extra },
  { label: "Chapter 255", url: custom + "/manga/dandadan/chapter-255.849781", ...extra },
  { group: { workId: "linked", members: [older.sourceSeriesKey, wc.sourceSeriesKey] },
    candidates: [{ row: older, revision: 3 }, { row: wc, revision: 5, selected: true }] });
assert.equal(third().previousSelection, wc.sourceSeriesKey);
assert.equal(third().target.chapterLabel, "Chapter 255");
assert.equal(third(source, { language: "es" }), null, "an unknown intermediate language cannot hide a conflict");
assert.equal(third({ ...source, readerUrl: source.readerUrl + "?edition=fan" }), null);
assert.equal(third({ ...source, title: "Dandadan Remake" }), null);
assert.equal(third({ ...source, chapterLabel: "Season 2 Chapter 253" }), null);
assert.equal(third({ ...source, sourceSeriesKey: "v8.kiryuu.to|slug|other" }), null);
console.log("PASS Y8.2 multi-site language, edition, title, season and duplicate host checks");
