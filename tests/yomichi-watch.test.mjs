import assert from "node:assert/strict";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { visitEnd } from "../src/shared/yomichi-matches.js";
import { resolveWatch, watchEvidence, evaluateWatch } from "../src/shared/yomichi-watch.js";

import { compactWatch } from "../src/shared/yomichi-store.js";

const legacy = Object.freeze({ mode: "list", lastAttempt: 1, nextLabel: "Chapter 9",
  unseen: 1, releaseLabel: "Chapter 12", paused: true });
const clean = { unseen: 1, releaseLabel: "Chapter 12", paused: true };
assert.deepEqual(compactWatch(legacy), { ...clean, nextToRead: { label: "Chapter 9" } });
for (const nextToRead of [null, { label: "Chapter 10", url: "https://example.org/10" }]) {
  const normalized = compactWatch({ ...legacy, nextToRead });
  assert.deepEqual(normalized, { ...clean, nextToRead });
  assert.deepEqual(compactWatch(normalized), normalized);
}

const origin = "https://www.webtoons.com";
const url = id => origin + "/en/action/horizon/ep-" + id + "/viewer?episode_no=" + id + "&title_no=123";
const row = readingRecord({ readerUrl: url(67), title: "Horizon", chapterLabel: "Episode 67" }, 1);
const sourceKey = row.sourceSeriesKey;
const snapshot = { rows: [row], matches: [], works: [] };
const input = { snapshot, members: [{ row }], enabled: new Set([sourceKey]), now: 1,
  enabledOrigins: new Set([origin]) };
const watch = resolveWatch(input);
assert.equal(watch.capability.mode, "list");
const entry = (n, id = n) => ({ label: "Episode " + n, url: url(id), language: "en", edition: null });
const a = entry(67), b = entry(67.5, 68), c = entry(68, 69), d = entry(69, 70);
const scan = { origin, sourceKey, complete: true, order: "ascending" };
function check(entries, previous, extra = {}, now = 2) {
  const reply = { scan: { ...scan, entries, ...extra } };
  const before = structuredClone({ reply, previous });
  const evidence = watchEvidence(snapshot, watch, reply, now);
  const args = { watch, previous, evidence, now };
  const result = evaluateWatch(args);
  assert.deepEqual(result, evaluateWatch(args));
  assert.deepEqual({ reply, previous }, before);
  return result;
}
const initial = check([a], null, {}, 1);
assert.equal(initial.availability, "up-to-date");
const old = initial.nextBaseline;
const backlog = check([a,b,c]);
assert.equal(backlog.change, "baseline");
assert.equal(backlog.notifyEligible, false);
const release = check([a,b,c], old);
assert.equal(release.change, "new-release");
assert.equal(release.notifyEligible, true);
assert.equal(release.next.label, b.label);
assert.equal(check([c,b,a], old, { order: "descending" }).changeId, release.changeId);
const latest = release.nextBaseline;
assert.equal(check([a,b,c], latest, {}, 3).change, "unchanged");
assert.equal(check([a,b,{ ...c, url: c.url.replace("ep-69", "other") }], latest, {}, 3).change, "unchanged");
const later = check([a,b,c,d], latest, {}, 3);
assert.equal(later.change, "new-release");
assert.equal(later.next.label, b.label);
assert.equal(check([a,b,c], latest).reason, "stale");
for (const [entries, extra] of [
  [[a,b,b]], [[a,d]], [[a,b,{ ...c, edition: "other" }]], [[a,b,{ ...c, language: "id" }]],
  [[a,b,{ ...c, label: "Season 2 Episode 68" }]], [[a,b], { complete: false }],
  [[a,b], { truncated: true }], [[a,b], { hasLocks: true }], [[a,b], { dynamic: true }],
]) {
  const r = check(entries, old, extra);
  assert.equal(r.notifyEligible, false);
  assert.ok(["blocked", "incomplete"].includes(r.availability));
}
const blocked = check([a,b], old, { hasLocks: true });
assert.equal(check([a,b], blocked.nextBaseline, {}, 3).change, "baseline");
assert.equal(check([a,b], { ...old, scope: "other" }).change, "baseline");
const evidence = watchEvidence(snapshot, watch, { scan: { ...scan, entries: [a,b] } }, 2);
assert.equal(evaluateWatch({ watch, previous: old, evidence, now: 90000000 }).reason, "stale");

const fire = readingRecord({ readerUrl: "https://mangafire.to/read/horizon.a3c/en/chapter-67",
  title: "Horizon", chapterLabel: "Chapter 67" }, 2);
const key = fire.sourceSeriesKey;
const linked = { ...input, workId: "joined", sourceKey, members: [{ row: fire }, { row }],
  enabledOrigins: new Set([origin, "https://mangafire.to"]), enabled: new Set([key, sourceKey]),
  snapshot: { rows: [fire, row], works: [{ workId: "joined", members: [key, sourceKey] }], matches: [] } };
assert.equal(resolveWatch(linked).status, "needs-selection");
linked.snapshot.matches.push({ ends: [visitEnd(fire), visitEnd(row)] });
assert.equal(resolveWatch(linked).plan.anchor.url, row.readerUrl);
assert.equal(resolveWatch({ ...linked, sourceKey: key }).capability.mode, "manual");
const unavailable = watchEvidence(snapshot, watch, { reason: "access_required" }, 2);
assert.equal(evaluateWatch({ watch, previous: old, evidence: unavailable, now: 2 }).checkPolicy, "pause");
const partial = watchEvidence(snapshot, watch, {
  scan: { ...scan, entries: [a,b], paginated: true, complete: false },
  navigation: { from: a.url, to: b.url },
}, 2);
const neighbor = evaluateWatch({ watch, previous: old, evidence: partial, now: 2 });
assert.equal(neighbor.availability, "available");
assert.equal(neighbor.notifyEligible, false);
assert.equal(neighbor.nextBaseline.tip.id, "67");
const seasonal = [a,b,c].map(item => ({ ...item, label: "Season 3 " + item.label }));
assert.equal(check(seasonal, old).notifyEligible, false);
const selected = { ...linked, members: [{ row: fire, state: { selectedWork: "joined" } }, { row }] };
assert.equal(resolveWatch({ ...selected, snapshot: { ...linked.snapshot, matches: [] } }).status, "needs-selection");
console.log("PASS Y9.1 watch baseline, releases, variants, recovery and linked sources");
