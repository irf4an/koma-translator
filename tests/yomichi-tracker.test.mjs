import assert from "node:assert/strict";
import { mock } from "node:test";
import { createReadingDwell, resolveReadingChapter } from "../src/content/yomichi-tracker.js";
import { isCurrentVisit } from "../src/shared/yomichi-history.js";

const url = "https://mangafire.to/read/solo-leveling.abc/en/chapter-67";
const titleTag = "Read Solo Leveling Chapter 67 | MangaFire";
const chapter = { title: "Solo Leveling", chapterLabel: "Chapter 67", readerUrl: url };
assert.deepEqual(resolveReadingChapter({ url, titleTag }), chapter);
assert.deepEqual(resolveReadingChapter({ url, h1Text: "Solo Leveling" }), chapter);
assert.deepEqual(resolveReadingChapter({
  url, titleTag: "Chapter 67 | MangaFire", breadcrumbTexts: ["Home", "Solo Leveling", "Chapter 67"],
}), chapter);
const opaque = "https://mangafire.to/title/abc-solo-leveling/chapter/xyz7";
const opaqueChapter = resolveReadingChapter({ url: opaque, titleTag });
assert.deepEqual(opaqueChapter, { ...chapter, readerUrl: opaque });
for (const [label, expected] of [
  ["Vol. 2 Ch. 67.5", "Vol. 2 · Chapter 67.5"],
  ["Chapter 67.5 (Extra)", "Chapter 67.5 · Extra"],
  ["Special 1", "Special 1"], ["Epilogue", "Epilogue"], ["Vol. 3", "Vol. 3"],
]) {
  assert.deepEqual(resolveReadingChapter({ url: opaque, titleTag: "Read Solo Leveling " + label + " | MangaFire" }),
    { ...opaqueChapter, chapterLabel: expected });
}
assert.equal(resolveReadingChapter({ url: opaque, h1Text: "Vol. 1 Ch. 1", titleTag: "Solo Leveling Vol. 2 Ch. 1" }), null);
assert.deepEqual(resolveReadingChapter({ url: opaque + "?page=4", titleTag }, opaqueChapter), opaqueChapter);
assert.equal(resolveReadingChapter({ url: opaque + "a", titleTag }, opaqueChapter), null);
assert.equal(resolveReadingChapter({ url: opaque + "a", titleTag: "Solo Leveling Chapter 68" },
  opaqueChapter).chapterLabel, "Chapter 68");
assert.equal(resolveReadingChapter({ url: "invalid", titleTag }), null);
assert.deepEqual(resolveReadingChapter({
  url, h1Text: "Chapter 67", breadcrumbTexts: ["Home", "Solo Leveling", "Chapter 67"],
}), chapter);
assert.deepEqual(resolveReadingChapter({ url: url + "?page=9#page-9", titleTag }), chapter);
assert.equal(resolveReadingChapter({ url: url + "?lang=ja&page=2&edition=2", titleTag }).readerUrl,
  url + "?edition=2&lang=ja");
assert.deepEqual(resolveReadingChapter({ url: url + ".5", titleTag: "Solo Leveling Ch. 67.5" }), {
  ...chapter, chapterLabel: "Chapter 67.5", readerUrl: url + ".5",
});
const episode = "https://www.webtoons.com/en/action/solo/viewer?title_no=12&episode_no=67";
assert.deepEqual(resolveReadingChapter({ url: episode, h1Text: "Solo Leveling" }),
  { ...chapter, readerUrl: "https://www.webtoons.com/en/action/solo/viewer?episode_no=67&title_no=12", chapterLabel: "Episode 67" });
for (const titleTag of ["", "Loading…", "Chapter 67", "MangaFire", "mangafire.to", "www.mangafire.to",
  "Just a moment...", "[Koma Downloading] Solo Leveling Chapter 67", "Solo Leveling Chapter 68"]) {
  assert.equal(resolveReadingChapter({ url, titleTag }), null, titleTag);
}
for (const path of ["/", "/search?chapter=67", "/en/browse", "/manga/solo-leveling", "/catalog"]) {
  assert.equal(resolveReadingChapter({ url: new URL(path, url).href, titleTag }), null, path);
}
for (const input of [
  { h1Text: "Chapter 68" }, { h1Text: "Other Series Chapter 67" },
  { breadcrumbTexts: ["Solo Leveling", "Ch. 68"] }, { url: url.replace("67", "68") },
  { url: "https://mangadex.org/chapter/opaque-id", titleTag: "Solo Leveling" },
]) assert.equal(resolveReadingChapter({ url, titleTag, ...input }), null);

// Drive the exact deadline, including a late reply for a cancelled visit.
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
const tick = async ms => {
  mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
};
try {
  const events = [];
  let current = chapter;
  const visits = [];
  let verify = async visit => {
    visits.push(visit);
    return isCurrentVisit(visit);
  };
  const dwell = createReadingDwell(() => current, visit => verify(visit), value => events.push(value));
  dwell.update();
  await tick(2500);
  current = { ...chapter };
  dwell.update();
  await tick(2499);
  assert.deepEqual(events, []);
  assert.deepEqual(visits, [], "short reads must not reach the worker");
  await tick(1);
  assert.deepEqual(events, [chapter]);
  assert.deepEqual(visits, [{ startedAt: 100000, lastReadAt: 105000 }]);

  dwell.update();
  await tick(4999);
  current = null;
  dwell.update();
  current = chapter;
  dwell.update();
  await tick(4999);
  assert.equal(events.length, 1);
  dwell.cancel();
  dwell.cancel();
  await tick(5000);
  assert.equal(events.length, 1);

  const next = { ...chapter, readerUrl: url.replace("67", "68"), chapterLabel: "Chapter 68" };
  dwell.update();
  current = next;
  await tick(5000);
  assert.equal(events.length, 1, "metadata changed just before deadline");
  await tick(5000);
  assert.deepEqual(events, [chapter, next]);
  assert.equal(visits.length, 2, "cancelled and stale chapters never sent");

  for (const reason of ["stop", "route"]) {
    let reply, sent;
    verify = visit => new Promise(resolve => { reply = resolve; sent = visit; });
    dwell.update();
    await tick(5000);
    assert.deepEqual(dwell.confirm(sent), current);
    assert.equal(dwell.confirm({ ...sent, lastReadAt: sent.lastReadAt - 1 }), null);
    if (reason === "stop") {
      dwell.cancel();
      dwell.update();
    } else current = chapter;
    assert.equal(dwell.confirm(sent), null, "cannot confirm an expired reading event");
    reply(true);
    await tick(0);
    assert.equal(events.length, 2, "stale worker response after " + reason);
    dwell.cancel();
  }
  for (verify of [async () => false, async () => { throw Error("worker offline"); }]) {
    dwell.update();
    await tick(5000);
    assert.equal(events.length, 2);
  }
} finally {
  mock.timers.reset();
}
console.log("Yomichi metadata, dwell, cancellation and stale replies passed");
