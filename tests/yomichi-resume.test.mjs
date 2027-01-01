import assert from "node:assert/strict";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { chooseResumeReference, parseResumeLabel, resolveResume } from "../src/shared/yomichi-resume.js";

const origin = "https://b.test";
const visit = (host, n, time) => readingRecord({
  title: "Solo Leveling", chapterLabel: "Chapter " + n, readerUrl: host + "/read/solo/en/chapter-" + n,
}, time);
const a = visit("https://a.test", 67, 10);
const reread = visit("https://a.test", 12, 20);
const b = visit(origin, 1, 30);
const c = visit("https://c.test", 23, 20);
const sourceKey = b.sourceSeriesKey;
const target = { origin, sourceKey, title: b.title };
const rows = [b, reread, a];
const work = { workId: "linked", members: [a.sourceSeriesKey, sourceKey] };
const snapshot = { rows, works: [work] };
const choose = (data, options = target) => chooseResumeReference(data, options);
assert.equal(choose(snapshot).reference, reread);
assert.deepEqual(choose(snapshot, { origin: "https://c.test", sourceKey: c.sourceSeriesKey,
  title: c.title }).candidates, [b], "use the latest matching member on a third site");
const localized = { ...reread, title: "나 혼자만 레벨업" };
assert.equal(choose({ rows: [localized, b], works: [work] }).reference, localized);
assert.deepEqual(choose({ rows: [localized] }).candidates, [], "different titles need explicit selection");
assert.equal(choose(snapshot, { ...target, chapterKey: a.chapterKey }).reference, a);
assert.equal(choose(snapshot, { ...target, chapterKey: "deleted" }).reason, "missing_visit");
assert.equal(choose({ rows: [b] }).reference, b);
assert.deepEqual(choose({ rows }).candidates, [reread]);
assert.equal(choose({ rows, dismissals: [[sourceKey, a.sourceSeriesKey]] }).reference, b);
assert.deepEqual(choose({ rows: [a] }, { origin, title: "SOLO LEVELING" }).candidates, [a]);
assert.deepEqual(choose({ rows: [a] }, { origin, title: "Solo Leveling: Ragnarok" }).candidates, []);
assert.equal(choose({ rows: [] }).reason, "empty_history");
assert.equal(choose({ rows: [a] }, { origin: "javascript:bad" }).status, "unsupported");
const works = [{ ...work, members: [...work.members, c.sourceSeriesKey] }];
for (const order of [[...rows, c], [c, ...rows]]) assert.equal(choose({ rows: order, works }).reference, c);

const raw = "Season 2 · Vol. 03 · Ch. 067.10 · Part 1";
assert.deepEqual(parseResumeLabel(raw), {
  raw, kind: "chapter", season: "2", volume: "3", number: "67.10", part: "1", special: null,
});
assert.equal(parseResumeLabel("Ep. 67").kind, "episode");
assert.equal(parseResumeLabel("Special 2").special, "special 2");
assert.equal(parseResumeLabel("Chapter 67-68").kind, null);

const entry = (n, query = "") => ({ label: "Chapter " + n, url: origin + "/read/solo/en/chapter-" + n + query });
const anchor = entry(67);
const next = entry(68);
const resume = (entries, options = {}) => resolveResume({
  origin, reference: a, complete: true, order: "ascending", confirmedUrl: anchor.url, entries, ...options,
});
const pending = (entries, options) => resume(entries, { confirmedUrl: null, ...options });
const list = Object.freeze([anchor, next, entry(69)]);
assert.equal(pending(list).status, "confirm_position");
assert.equal(pending(list).candidate.url, anchor.url);
assert.equal(pending(list).next, null);
assert.equal(pending([next]).reason, "manual_position");
assert.equal(pending([next]).choices[0].url, next.url);
assert.equal(pending(list, { reference: visit(origin, 67, 1) }).next.url, next.url);
assert.equal(resume(list).same.url, anchor.url);
assert.equal(resume(list).next.url, next.url);
assert.equal(resume([...list].reverse(), { order: "descending" }).next.url, next.url);
assert.equal(resume([anchor, anchor, next]).status, "ready");
assert.equal(resume([anchor, entry("67.5"), next]).next.label, "Chapter 67.5");
assert.equal(resume([anchor, next, entry("67.5")]).reason, "conflicting_order");
assert.equal(resume([next, anchor]).reason, "conflicting_order");
assert.equal(resume([entry("26.5"), entry("26.50"), anchor, next]).next.url, next.url);
assert.equal(resume([anchor, entry("67.5"), entry("67.50"), next]).next, null);
assert.equal(resume([entry(65), entry(66)], { confirmedUrl: entry(65).url }).next.url, entry(66).url);
assert.equal(resume([anchor]).status, "no_next_visible");
assert.equal(resume([]).status, "unsupported");
assert.equal(resume(list, { reference: null }).status, "choose_series");
assert.equal(resume([next]).reason, "missing_confirmation");
for (const label of ["Episode 67", "Season 2 Chapter 67", "Vol. 2 Chapter 67", "Chapter 67 Part 1",
  "Chapter 67.10", "Extra 67", "Chapter 67 Bonus"]) {
  assert.equal(pending([{ ...anchor, label }]).candidate, null);
}
assert.equal(pending([entry("67.1")], { reference: { ...a, chapterLabel: "Ch. 67.10" } }).candidate, null);
for (const options of [{ order: "unknown" }, { complete: false }, { order: "descending" }]) {
  assert.equal(resume(list, options).next, null);
}
const special = { label: "Special", url: origin + "/chapter/special" };
assert.deepEqual(resume([anchor, special, next]).choices.map(item => item.label), ["Special", next.label]);
for (const item of [special, entry(70), entry(66), { ...next, label: "Episode 68" },
  { ...next, label: "Volume 2 Ch. 68" }, { ...next, label: "Chapter 68 Part 1" }]) {
  assert.equal(resume([anchor, item]).status, "incomplete");
}
const fan = entry(68, "?edition=fan");
const official = entry(68, "?edition=official");
const officialAnchor = entry(67, "?edition=official");
const editions = [entry(67, "?edition=fan"), officialAnchor, fan, official];
assert.equal(resume(editions, { confirmedUrl: officialAnchor.url, edition: "official" }).next.url, official.url);
assert.equal(resume(editions, { confirmedUrl: officialAnchor.url, edition: "fan" }).next, null);
assert.equal(resume([anchor, fan, official]).status, "choose_edition");
assert.equal(resume([anchor, fan, official], { edition: "official" }).next.url, official.url);
assert.equal(pending([anchor, entry(67, "?edition=fan")]).status, "choose_edition");
assert.equal(resume([anchor, entry(68, "?lang=id"), entry(68, "?lang=en")]).status, "choose_edition");
for (const bad of ["javascript:alert(1)", "https://user@b.test/chapter/2", "https://evil.test/chapter/2",
  "http://b.test/chapter/2", origin + "/chapter/2?token=x", origin + "/search"]) {
  const result = resume([anchor, { label: "Chapter 68", url: bad }, entry(69)]);
  assert.equal(result.next, null);
  assert.ok(result.choices.every(item => item.url !== bad));
}
assert.equal(resume([anchor, { ...next, locked: true }, entry(69)]).reason, "partial_list");
console.log("PASS Yomichi resume references, manual mapping, ordering, editions, gaps and unsafe links");
