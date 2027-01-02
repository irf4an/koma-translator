import assert from "node:assert/strict";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { positionIntent, samplePosition, positionUpdate, restorePosition } from "../src/shared/yomichi-position.js";

const url = "https://mangafire.to/read/solo.a3c/en/chapter-67";
const visitFor = readerUrl => readingRecord({ readerUrl, title: "Solo", chapterLabel: "Chapter 67" }, 1000);
const visit = visitFor(url);
assert.equal(positionIntent(url), "chapter");
for (const explicit of [url + "?page=7", url + "#page-7", url + "#7",
  "https://mangadex.org/chapter/abc/7", "https://mangadex.org/chapter/abc/7/"]) {
  assert.equal(positionIntent(explicit), "page");
}
for (const bad of [null, "invalid", "javascript:void(0)", url + "?token=test"]) {
  assert.equal(positionIntent(bad), "invalid");
}

const slot = page => ({ index: page - 1, labelPage: page, ready: true });
const numbered = page => ({ kind: "page", adapter: "fire", version: 1, stable: true,
  activePage: page, total: 32, slots: [slot(page)] });
const layout = numbered(18);
const saved = samplePosition(visit, layout);
assert.deepEqual(saved, { kind: "page", adapter: "fire", version: 1, page: 18, total: 32,
  chapterKey: url, sourceSeriesKey: visit.sourceSeriesKey });
assert.equal(samplePosition(visit, numbered(32)).page, 32);
assert.equal(samplePosition(visit, { ...layout, total: null }).total, null);
for (const changed of [{ activePage: 0 }, { activePage: 1.5 }, { total: 17 }, { total: NaN },
  { stable: false }, { slots: [] }, { slots: [slot(18), slot(18)] },
  { slots: [{ ...slot(18), ready: false }] }, { slots: [{ ...slot(18), labelPage: 19 }] }]) {
  assert.equal(samplePosition(visit, { ...layout, ...changed }), null);
}
const restore = changes => restorePosition({ visit, rawUrl: url, position: saved,
  layout: { ...layout, activePage: 1, slots: [slot(1), slot(18)] }, mode: "auto", autoEnabled: true, ...changes });
assert.deepEqual(restore(), { action: "restore", mode: "auto", page: 18, index: 17 });
assert.equal(restore({ mode: "manual", autoEnabled: false }).mode, "manual");
for (const guard of ["interacted", "siteRestored", "consumed", "cancelled", "expired"]) {
  assert.equal(restore({ [guard]: true }).action, "cancel");
}
assert.equal(restore({ rawUrl: url + "#page=7" }).action, "cancel");
assert.equal(restore({ mode: "start" }).action, "cancel");
for (const change of [{ autoEnabled: false }, { position: null }, { layout }, { layout: numbered(1) },
  { layout: { ...layout, total: 30, activePage: 1 } }, { position: { ...saved, page: -1 } },
  { position: { ...saved, version: 2 } }, { position: { ...saved, sourceSeriesKey: "other" } }]) {
  assert.equal(restore(change).action, "chapter");
}
for (const rawUrl of [url + "?edition=fan", url.replace("67", "65"), "https://other.example/read/solo/en/chapter-65"]) {
  assert.equal(restore({ rawUrl, visit: visitFor(rawUrl) }).action, "chapter");
}

const update = changes => positionUpdate({ visit, layout: numbered(9), previous: { ...saved, observedAt: 1000 },
  observedAt: 2000, stableSince: 1200, visitSaved: true, session: "active", activeSession: "active",
  revision: 3, expectedRevision: 3, cause: "reader", ...changes });
assert.equal(update().page, 9, "reread wins");
assert.equal(update({ cause: "initial", previous: null }).page, 9);
for (const change of [{ layout }, { cause: "initial", layout: numbered(1) }, { cause: "restore" },
  { restoring: true }, { stableSince: 1201 }, { visitSaved: false }, { session: "old-tab" },
  { expectedRevision: 2 }, { previous: { ...saved, observedAt: 2000 } }]) {
  assert.equal(update(change), null);
}

const image = (id, top, height) => ({ id, top, height, left: 10, width: 300, ready: true });
const strip = { kind: "strip", adapter: "strip", version: 1, stable: true,
  view: { top: 100, height: 600, left: 10, width: 300 }, scrollTop: 400, maxScrollTop: 2500,
  images: [image("first", -400, 510), { ...image("second", 110, 800), url: "private" }] };
const point = samplePosition(visit, strip);
assert.equal(point.imageId, "second");
assert.equal(point.ratio, 0.25);
assert.ok(!JSON.stringify(point).includes("private"));
const sample = images => samplePosition(visit, { ...strip, images });
assert.equal(sample([image("a", 100, 190), image("b", 350, 400)]).imageId, "b");
assert.equal(sample([image("a", 100, 190), image("b", 350, 400)]).ratio, 0);
assert.equal(sample([image("a", 100, 190)]).ratio, 1);
for (const images of [[], [image("a", 100, 0)], [image("a", 100, NaN)], [image("a", 100, 100), image("b", 400, 100)],
  [image("a", 100, 400), image("b", 300, 400)], [image("a", 100, 400), image("a", 800, 400)],
  [image("https://cdn.example/id", 100, 400)], [{ ...image("a", 100, 400), ready: false }]]) {
  assert.equal(sample(images), null);
}
const resized = { ...strip, images: [{ ...image("second", 500, 1600), width: 600 }] };
const jump = (changes, position = point) => restore({ position, layout: { ...resized, ...changes } });
assert.equal(jump().scrollTop, 990, "internal scroller, image resized and reader offset");
assert.equal(jump({ maxScrollTop: 700 }).scrollTop, 700);
assert.equal(jump({ images: [image("second", -600, 800)] }).scrollTop, 0);
assert.equal(jump({ images: [] }).action, "chapter");
assert.equal(jump({ images: [...resized.images, ...resized.images] }).action, "chapter");
assert.equal(jump({ view: null }).action, "chapter");
for (const ratio of [-0.01, 1.01, NaN, Infinity, null, "0.5"]) {
  assert.equal(jump({}, { ...point, ratio }).action, "chapter");
}
const prior = { ...point, observedAt: 1000 };
assert.equal(update({ layout: strip, previous: { ...prior, ratio: 0.26 } }), null);
assert.equal(update({ layout: strip, previous: { ...prior, ratio: 0.5 } }).ratio, 0.25);
console.log("PASS Y4 position intent, numbered pages, strip geometry, restore guards and competing sessions");
