import assert from "node:assert/strict";
import { popupHint } from "../src/popup/yomichi.js";
import { readingRecord } from "../src/shared/yomichi-history.js";
import {
  buildReadingIdentity, normalizeReadingTitle, summarizeReadingSources,
} from "../src/shared/yomichi-identity.js";

// Generate real Y1 keys. The slug and chapter number deliberately repeat
// across hosts, even for completely unrelated titles.
function visit(host, title, time, chapter = 67, edition = "") {
  const row = readingRecord({
    title, chapterLabel: "Chapter " + chapter,
    readerUrl: "https://" + host + "/read/series/en/chapter-" + chapter + edition,
  }, time);
  assert.ok(row);
  return Object.freeze(row);
}

for (const [a, b] of [
  ["  ＳＯＬＯ\t\u00a0Leveling  ", "solo leveling"],
  ["“The King’s Return”", '"The King\'s Return"'],
  ["Re‐Life", "RE‑LIFE"], ["A–B", "A-B"], ["A—B", "A-B"],
  ["Cafe\u0301", "CAFÉ"], ["ｶﾀｶﾅ", "カタカナ"], ["８６", "86"], ["X", "x"],
]) {
  const key = normalizeReadingTitle(a);
  assert.ok(key);
  assert.equal(key, normalizeReadingTitle(b));
  assert.equal(normalizeReadingTitle(key), key);
}
assert.equal(normalizeReadingTitle(" \t "), "");
assert.equal(normalizeReadingTitle(null), "");
for (const [a, b] of [
  ["Solo Leveling", "Solo Leveling: Ragnarok"], ["Solo Leveling", "Solo Levelling"],
  ["Solo Leveling", "나 혼자만 레벨업"], ["Season 1", "Season 2"], ["Part II", "Part III"],
  ["X", "XX"], ["86", "87"], ["C++", "C"], ["A×B", "A B"], ["Re:Zero", "Re Zero"],
  ["Hero!", "Hero?"], ["カレー", "カレ-"], ["Café", "Cafe"],
]) {
  const left = visit("a.test", a, 10);
  const right = visit("b.test", b, 20);
  assert.deepEqual(buildReadingIdentity([left, right]).candidatesFor(left.sourceSeriesKey), [], a);
}

const a = visit("mangafire.to", "Solo Leveling", 40);
const aOld = visit("mangafire.to", "Old title", 10, 68);
const aFan = visit("mangafire.to", "Solo Leveling", 30, 67, "?edition=fan");
const b = visit("b.test", "ＳＯＬＯ Leveling", 60);
const c = visit("c.test", "solo leveling", 50);
const d = visit("d.test", "나 혼자만 레벨업", 70);
const e = visit("e.test", "나 혼자만 레벨업", 20);
const [A, B, C, D, E] = [a, b, c, d, e].map(row => row.sourceSeriesKey);
const rows = Object.freeze([e, aFan, aOld, b, a, d, c]);
const sources = summarizeReadingSources(rows);
assert.deepEqual(sources.map(s => s.key), [D, B, C, A, E]);
const fire = sources.find(s => s.key === A);
assert.equal(fire.host, "mangafire.to");
assert.equal(fire.title, a.title);
assert.deepEqual(fire.chapters, [a, aFan, aOld], "editions stay distinct and reread wins");
assert.equal(fire.latest, a);
assert.deepEqual(summarizeReadingSources([...rows].reverse()), sources);

const pending = buildReadingIdentity(rows);
assert.ok(pending.hasCandidatesFor(A));
assert.equal(pending.hasCandidatesFor("absent"), false);
assert.equal(pending.groups.length, 5);
assert.equal(pending.groupFor(A).reason, "single_source");
assert.notEqual(pending.groupFor(A), pending.groupFor(C));
assert.deepEqual(pending.candidatesFor(A).map(m => [m.reason, m.to.key]),
  [["same_title", B], ["same_title", C]], "all candidates, newest first");
assert.equal(pending.groupFor(B).title, b.title, "display the original title");
assert.deepEqual(pending.candidatesFor("absent"), []);
assert.deepEqual(buildReadingIdentity([]).groups, []);
const sameHost = readingRecord({ ...a, readerUrl: a.readerUrl.replace("series/", "other/") }, 80);
assert.notEqual(sameHost.sourceSeriesKey, A);
assert.deepEqual(buildReadingIdentity([a, sameHost]).candidatesFor(A), []);
assert.deepEqual(buildReadingIdentity([a, aOld, visit("z.test", aOld.title, 11)]).candidatesFor(A), [],
  "a corrected title supersedes stale metadata");

const work = (workId, ...members) => Object.freeze({ workId, members: Object.freeze(members) });
const ab = work("ab", A, B);
const linked = buildReadingIdentity(rows, { works: [ab] });
assert.equal(linked.groups.length, 4);
assert.equal(linked.groupFor(A), linked.groupFor(B));
assert.equal(linked.groupFor(A).reason, "linked");
assert.equal(linked.groupFor(B).title, a.title, "primary title survives a newer visit on B");
assert.deepEqual(linked.groupFor(A).chapters, [b, a, aFan, aOld]);
assert.deepEqual(linked.candidatesFor(A).map(m => m.to.key), [C], "C still needs confirmation");
assert.deepEqual(linked.candidatesFor(C).map(m => m.group.workId), ["ab"], "one candidate per group");
assert.equal(linked.groupFor(C).workId, null);

// A manual link across scripts makes both current titles discoverable.
const works = [work("ad", A, D), work("bc", B, C)];
const manual = buildReadingIdentity(rows, { works });
assert.deepEqual(manual.groups.map(g => g.latest), [d, b, e]);
assert.deepEqual(manual.candidatesFor(A).map(m => [m.from.key, m.to.key]), [[A, B], [D, E]]);
assert.deepEqual(manual.candidatesFor(E).map(m => m.group.title), [a.title]);
const heads = buildReadingIdentity(sources.map(s => s.latest), { works });
assert.deepEqual(heads.candidatesFor(D).map(m => m.group.latest), [b, e], "popup and history agree");

for (const pair of [[C, D], [D, C]]) {
  const blocked = buildReadingIdentity(rows, { works, dismissals: [pair] });
  assert.deepEqual(blocked.candidatesFor(A).map(m => m.to.key), [E]);
  assert.deepEqual(blocked.candidatesFor(B), [], "one veto covers both groups symmetrically");
  assert.equal(blocked.hasCandidatesFor(B), false);
  assert.equal(blocked.hasCandidatesFor(A), true);
  assert.equal(blocked.groups.length, 3, "dismissal does not hide history");
}
const split = buildReadingIdentity(rows, { dismissals: [[A, B]] });
assert.deepEqual(split.candidatesFor(A).map(m => m.to.key), [C]);
assert.deepEqual(split.groupFor(A).chapters, fire.chapters);
assert.deepEqual(split.groupFor(B).chapters, [b]);

const tie = [a, { ...b, lastReadAt: 40 }, { ...c, lastReadAt: 40 }];
const reversed = buildReadingIdentity([...tie].reverse());
assert.deepEqual(reversed.groups, buildReadingIdentity(tie).groups);
assert.deepEqual(reversed.candidatesFor(A).map(m => m.to.key), [C, B]);
assert.equal(popupHint(null), null);
assert.equal(popupHint({ sourceKey: "missing", rows }), null);
assert.equal(popupHint({ sourceKey: A, rows: [a, b], dismissals: [[B, A]] }), null);
assert.deepEqual(popupHint({ sourceKey: A, rows }), { count: 2 });
assert.deepEqual(popupHint({ sourceKey: A, rows, works: [work("bc", B, C)] }),
  { linked: false, host: "b.test", chapterLabel: b.chapterLabel, lastReadAt: b.lastReadAt });
assert.deepEqual(popupHint({ sourceKey: D, rows, works }),
  { linked: true, host: "mangafire.to", chapterLabel: a.chapterLabel, lastReadAt: a.lastReadAt });
assert.equal(popupHint({ sourceKey: A, rows: [a, { ...b, lastReadAt: Number.MAX_SAFE_INTEGER }] }), null);
assert.equal(popupHint({ sourceKey: A, rows: tie, works: [work("abc", A, B, C)] }).host, "c.test");
assert.equal(popupHint({ sourceKey: A, rows: [...rows, sameHost], works: [work("same", A, sameHost.sourceSeriesKey, B)] }).host,
  "b.test", "a different source on the active host must not be presented as another site");
for (const inconsistent of [[ab, works[1]], [works[1], ab], [work("stale", A, B, "missing")]]) {
  const safe = buildReadingIdentity(rows, { works: inconsistent });
  assert.equal(safe.groups.length, 5, "inconsistent membership cannot silently join sources");
}
console.log("PASS Yomichi title matching, confirmed groups, editions, dismissal conflicts and stable ordering");
