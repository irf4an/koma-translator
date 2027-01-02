import assert from "node:assert/strict";
import { endSample, sameEnd } from "../src/content/yomichi-end.js";
import { visitEnd } from "../src/shared/yomichi-matches.js";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { afterVisit, chooseContinuation, RESULT_AGE, resultFor, sameResult } from "../src/shared/yomichi-continue.js";

const row = (n, time = 1000, suffix = "", site = "a") => readingRecord({
  title: "Solo", chapterLabel: "Chapter " + n,
  readerUrl: "https://" + site + ".example/read/solo/en/chapter-" + n + suffix,
}, time);
const a = row(67), b = row(65, 999, "", "b"), next = row("67.5", 9000);
const key = a.sourceSeriesKey;
const state = afterVisit(null, null, null, a);
const follow = to => afterVisit(state, a, a, to, { from: a.chapterKey, to: to.chapterKey, stamp: 1000, at: 2000 });
for (const n of [68, "67.5"]) assert.equal(follow(row(n, 9000)).primary, row(n).chapterKey);
for (const to of [row(12, 9000), row(69, 9000), row(68, 9000, "?edition=extra"),
  { ...next, chapterLabel: "Special" }, { ...next, chapterLabel: "Season 2 Chapter 68" }]) {
  assert.equal(follow(to).primary, a.chapterKey);
  assert.equal(follow(to).alternate, to.chapterKey);
}
assert.equal(afterVisit(state, a, a, next).primary, a.chapterKey);
const point = { kind: "page", adapter: "fire", version: 1, page: 32, total: 32,
  sourceSeriesKey: key, chapterKey: a.chapterKey };
const end = { ...point, reachedEnd: true };
const enabled = new Set([key, b.sourceSeriesKey]);
const choose = (p, hint, now = 10000, allowed = enabled) =>
  chooseContinuation([{ state: { ...state, hint }, row: a, point: p }], null, [], allowed, now).action;
const scan = { origin: "https://a.example", complete: true, entries: [a, next].map(r => ({
  label: r.chapterLabel, url: r.chapterKey, language: "en", edition: null })) };
const reply = { chapterKey: a.chapterKey, sourceKey: key, scan, decision: { status: "ready", same: 0, next: 1 } };
const hint = resultFor(reply, 2000);
assert.equal(choose(null), "open");
assert.equal(choose(point, hint), "resume");
const optional = chooseContinuation([{ row: a, state: { ...state, hint } }], null, [], enabled, 10000);
assert.equal(optional.action, "open");
assert.equal(optional.hint.next.url, next.chapterKey);
assert.equal(choose(end), "find");
assert.equal(choose(end, hint), "next");
assert.equal(choose(end, hint, 2000 + RESULT_AGE), "find");
assert.equal(choose(end, hint, 10000, new Set()), "open");
assert.equal(choose({ ...point, chapterKey: next.chapterKey }), "open");
assert.equal(choose({ ...point, kind: "strip", imageId: "one", ratio: 0.4 }), "resume");
assert.equal(afterVisit({ ...state, hint }, a, a, next).primary, next.chapterKey);
assert.equal(sameResult(hint, { ...hint, checkedAt: 3000 }), true);
assert.equal(sameResult(hint, { ...hint, next: { ...hint.next, edition: "other" } }), false);
for (const status of ["locked", "incomplete", "choose_edition", "confirm_position"])
  assert.equal(resultFor({ ...reply, decision: { status, same: 0 } }, 2000), null);
const latest = { ...reply, decision: { status: "no_next_visible", same: 0 } };
assert.equal(choose(end, resultFor(latest, 2000)), "check");
assert.equal(resultFor({ ...latest, scan: { ...scan, generic: true } }, 2000), null);
const linked = [{ row: a, state }, { row: b }];
assert.equal(chooseContinuation(linked, "work", [], enabled, 10000).action, "choose");
const match = { ends: [a, b].map(visitEnd) };
const mismatch = { ends: [visitEnd(a), { ...visitEnd(b), edition: "other" }] };
assert.equal(chooseContinuation(linked, "work", [mismatch], enabled, 10000).action, "choose");
assert.equal(chooseContinuation(linked, "work", [match], enabled, 10000).row, a);
assert.equal(chooseContinuation(linked, "work", [match], enabled, 10000).action, "open");
assert.equal(chooseContinuation([linked[1]], null, [], enabled, 10000).row, b);
const tied = [{ row: row(66) }, linked[0]];
assert.equal(chooseContinuation(tied, "work", [], enabled, 10000).row, a);
const strip = { dataset: { imageIndex: "1", imageId: "a" }, src: "one",
  getBoundingClientRect: () => ({ width: 400, height: 800, top: 0, bottom: 800, left: 0 }) };
strip.parentElement = { id: "_imageList", dataset: {}, children: [{}, strip], childElementCount: 2 };
const sample = (height = 800) => endSample({ adapter: "webtoon", anchor: strip,
  view: { top: 0, height } }, () => true);
assert.equal(sample(), null);
strip.parentElement.dataset.imageCount = "2";
assert.equal(sample(600).end, false);
const seen = sample();
assert.equal(sameEnd(seen, sample()), true);
strip.src = "two";
assert.equal(sameEnd(seen, sample()), false);
strip.src = "one";
strip.dataset.imageId = "b";
assert.equal(sameEnd(seen, sample()), false);
console.log("PASS Y7.2 strip completeness, lower edge and recycled images");
console.log("PASS Y7.1 primary, alternate, navigation, variants, positions, linked sources and expiry");
