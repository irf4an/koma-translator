import assert from "node:assert/strict";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { planDiscovery, verifyDiscovery } from "../src/shared/yomichi-discovery.js";
import { discoverHtml } from "../src/background/yomichi-discovery-html.js";
import { inspectManhuaPlus } from "../src/background/yomichi-manhua.js";

const origin = "https://manhuaplus.com";
const enabledOrigins = new Set([origin]);
const visit = (path, chapterLabel) =>
  readingRecord({ readerUrl: origin + path, title: "Public sample", chapterLabel }, 1);
const request = row => planDiscovery({ snapshot: { rows: [row] }, chapterKey: row.chapterKey, enabledOrigins });
const decide = (row, result) => verifyDiscovery({ rows: [row] }, request(row), result.scan, result.navigation);
const current = "/manga/solo/chapter-361-1/";
const next = "/manga/solo/chapter-361-5/";
const row = visit(current, "Chapter 361.1");
const select = '<select class="single-chapter-select">' +
  '<option data-redirect="' + next + '">Chapter 361.5</option>' +
  '<option data-redirect="' + current + '" selected>Chapter 361.1 - title</option></select>';
const control = '<div class="nav-next"><a class="btn next_page" href="' + next +
  '" title="Chapter 361.5">Next</a></div>';
const sample = select + control;
const parse = html => inspectManhuaPlus(html, row);
const verified = parse(sample + sample);
assert.equal(request(row).status, "reader_html");
assert.equal(request(visit(current + "?edition=other", "Chapter 361.1")).reason, "open_reader");
assert.equal(verified.scan.complete, false);
assert.equal(decide(row, verified).status, "ready");
assert.equal(decide({ ...row, chapterLabel: "Chapter 361" }, verified).status, "incomplete");
assert.equal(decide(row, { ...verified, navigation: undefined }).status, "incomplete");
assert.equal(parse(select + control.replace("nav-next", "nav-next locked")).status, "locked");
assert.throws(() => parse('<base href="https://example.org/">' + sample), /ambiguous_base/);
for (const bad of [select, control, select + "<template>" + control + "</template>",
  sample.replace(next, "/manga/wrong/chapter-361-5/"), sample.replace("selected", ""),
  sample.replace(next, "https://other.example" + next), sample.replace("Chapter 361.5", "Chapter 362"),
  sample + control.replace("361-5", "361-7"), sample + select.replace(current, next),
  sample.replace(next, next + "?edition=other"), sample.replace(next, "javascript:alert(1)")]) {
  assert.equal(parse(bad).reason, "open_reader", bad);
}
const original = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, options) => {
  calls++;
  assert.equal(url, origin + current);
  assert.equal(options.method, "GET");
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.redirect, "manual");
  return new Response(sample, { headers: { "Content-Type": "text/html" } });
};
try {
  const result = await discoverHtml(row, request(row).anchor, AbortSignal.timeout(5000), () => {});
  assert.equal(decide(row, result).status, "ready");
  assert.equal(calls, 1);
} finally {
  globalThis.fetch = original;
}
console.log("PASS Y6 ManhuaPlus picker, Next, repeated controls, edition and network limits");

// Explicit opt-in only. No cookies, page scripts, images or personal history.
if (process.argv.includes("--public")) {
  for (const n of [361, 365]) {
    const example = visit("/manga/tales-of-demons-and-gods01/chapter-" + n + "-1/", "Chapter " + n + ".1");
    const result = await discoverHtml(example, request(example).anchor, AbortSignal.timeout(8000), () => {});
    assert.equal(result.status, "scanned");
    const decision = decide(example, result);
    assert.equal(decision.status, "ready");
    assert.equal(result.scan.entries[decision.next].label, "Chapter " + n + ".5");
    console.log("PASS public ManhuaPlus", n + ".1 to " + n + ".5");
  }
}
