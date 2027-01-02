// Y10.1 only. Public link patterns, synthetic observation times. No network.
import assert from "node:assert/strict";
import { series, parseListEntry, listOrder } from "../src/shared/yomichi-list.js";
import { adjacent, parseResumeLabel } from "../src/shared/yomichi-resume.js";
import { evaluateWatch } from "../src/shared/yomichi-watch.js";

const samples = [
  ["https://mangafire.to/title/3r5x9-dandadann", "en/official",
    ["r0612m2", "q0mqk7x", "k36jeok", "4n0z6mj"].map((id, i) =>
      ["Ch. " + (257 - i), "/title/3r5x9-dandadann/chapter/" + id]),
    ["Ch. 257", "/title/3r5x9-dandadann/chapter/6051v47"]],
  ["https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan", "default",
    ["01MAYJYWD9R2KGA088PQS7K1Z9", "01MACJ6103SQWA2S7TZS0XN49N",
      "01M98GKPR8RFHX2QSHPBYEHX5N", "01M84F1T0178JSKSEK8M3H99JS"].map((id, i) =>
      ["Chapter " + (257 - i), "/chapters/" + id]),
    ["Chapter 1", "/chapters/01J76XZ51JSWW72265ZDK1C42N"]],
  ["https://v8.kiryuu.to/manga/dandadan/", "id/default",
    ["854913", "853048", "849781", "845692"].map((id, i) =>
      ["Chapter " + (257 - i), "./chapter-" + (257 - i) + "." + id + "/"]),
    ["Chapter 1.1", "./chapter-1.1.147610/"]],
  ["https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95", "en/default",
    [235, 234, 233, 232].map((ep, i) => ["[Season 3] Ep. " + ep,
      "./season-3-ep-" + ep + (i ? "" : "-season-3-finale") +
      "/viewer?title_no=95&episode_no=" + (653 - i)]),
    ["[Season 3] Ep. 226", "./season-3-ep-226/viewer?title_no=95&episode_no=644"]],
];

// Hypothesis only. A trusted newest-first window and variant are external
// prerequisites. The visible rows alone never establish those facts.
function windowChain(rows, atHead) {
  if (!atHead || rows.length < 2 || listOrder(rows) !== "descending" ||
      new Set(rows.map(r => r.url)).size !== rows.length) return [];
  const chain = [];
  let prior;
  for (const row of [...rows].reverse()) {
    const p = parseResumeLabel(row.label);
    if (row.locked || !p.kind || p.special || (prior && !adjacent(prior, p))) return [];
    chain.push({ id: row.url, position: p.number });
    prior = p;
  }
  return chain;
}

for (const [url, variant, links, ambiguous] of samples) {
  const page = new URL(url);
  const adapter = series(page);
  const read = ([labelText, raw]) => {
    const row = parseListEntry({ raw, labelText }, page, adapter);
    assert.ok(row, url + " " + raw);
    return row;
  };
  const rows = links.map(read);
  const watch = { scope: url + variant, capability: { mode: "list" },
    plan: { sourceKey: url, anchor: { language: rows[0].language, edition: variant } } };
  function check(input, now, previous, atHead = true) {
    const chain = windowChain(input, atHead);
    return evaluateWatch({ watch, previous, now, evidence: {
      scope: watch.scope, checkedAt: now, chain, tip: chain.at(-1), reason: "unverified",
    } });
  }
  const initial = check(rows.slice(1), 1);
  assert.equal(initial.change, "baseline");
  assert.equal(initial.notifyEligible, false);
  const prior = initial.nextBaseline;
  const newer = check(rows.slice(0, 3), 2, prior);
  assert.equal(newer.change, "new-release");
  assert.equal(newer.notifyEligible, true);
  assert.equal(check(rows, 3, newer.nextBaseline).notifyEligible, false);
  assert.equal(check(rows, 2, prior, false).notifyEligible, false);
  for (const invalid of [[rows[0], read(ambiguous), ...rows.slice(1)],
    [rows[0], rows[2]], [rows[0], rows[0], rows[1]], [{ ...rows[0], locked: true }, rows[1]]]) {
    const result = check(invalid, 2, prior);
    assert.equal(result.availability, "incomplete");
    assert.equal(result.nextBaseline, prior);
    assert.equal(result.notifyEligible, false);
  }
  const replaced = { ...prior, tip: { ...prior.tip, id: "changed" } };
  assert.equal(check(rows, 2, replaced).reason, "disconnected_tip");
  console.log(page.host, "release audit OK");
}
