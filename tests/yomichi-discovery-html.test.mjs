import assert from "node:assert/strict";
import { discoverHtml, sharedHtml, DiscoveryError } from "../src/background/yomichi-discovery-html.js";
import { readingRecord } from "../src/shared/yomichi-history.js";

const base = "https://www.webtoons.com/en/action/horizon/";
const list = base + "list?title_no=123";
const row = readingRecord({ readerUrl: base + "ep-1/viewer?episode_no=1&title_no=123",
  title: "Horizon", chapterLabel: "Episode 1" }, 1);
const self = row.readerUrl;
const series = '<a href="../list?title_no=123">List</a>';
const episode = n => '<a href="ep-' + n + '/viewer?episode_no=' + n + '&amp;title_no=123">Episode ' + n + '</a>';
const page = (n, next) => '<ul id="_listUl"><li>' + episode(n) + '</li></ul>' +
  '<a href="?title_no=123&amp;page=' + next + '">Next</a>';
const html = body => new Response(body, { headers: { "Content-Type": "text/html; charset=UTF-8" } });
const requests = [];
const original = globalThis.fetch;
let responses;
globalThis.fetch = async (url, init) => {
  requests.push(url);
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "manual");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.equal(init.credentials, "omit");
  assert.ok(responses.length, "unexpected extra request");
  const next = responses.shift();
  return typeof next === "string" ? html(next) : next;
};
function run(sequence, check = () => {}) {
  requests.length = 0;
  responses = sequence;
  return discoverHtml(row, { url: self }, new AbortController().signal, check);
}
try {
  responses = [series, page(1, 2)];
  const read = scheduled => sharedHtml(row, { url: self }, new AbortController().signal, () => {}, scheduled);
  const [auto, manual] = await Promise.all([read(true), read(false)]);
  assert.deepEqual(requests, [self, list]);
  assert.deepEqual(auto, manual);
  assert.notEqual(auto.scan, manual.scan);
  const decoys = '<!--' + series + '--><script>' + series + '</script><template>' + series + '</template>' +
    '<a href="https://other.example/en/action/horizon/list?title_no=123">Other</a>' +
    '<a href="https://user@www.webtoons.com/en/action/horizon/list?title_no=123">Credentials</a>' +
    '<a href="../list?title_no=123&token=foo">Token</a>' +
    '<a href="../list?title_no=124">Wrong ID</a><img src="cover.png">';
  assert.equal((await run([decoys])).reason, "missing_list");
  assert.deepEqual(requests, [self]);
  const first = await run([decoys + series, page(1, 2) + episode(77)]);
  assert.equal(first.listUrl, list);
  assert.deepEqual(first.scan.entries.map(entry => entry.url), [self]);
  assert.equal(first.scan.complete, false);
  assert.deepEqual(requests, [self, list]);
  const nextControl = '<a class="pg_next _nextEpisode" href="../ep-2/viewer?title_no=123&amp;episode_no=2">Next</a>';
  const neighbor = await run([series + nextControl, page(22, 2),
    '<ul id="_listUl">' + episode(2) + episode(1) + '</ul>']);
  assert.equal(neighbor.listUrl, list + "&page=2");
  assert.equal(neighbor.scan.complete, false);
  assert.equal(neighbor.scan.order, "descending");
  assert.deepEqual(neighbor.navigation, { from: self, to: neighbor.scan.entries[0].url });
  assert.equal((await run([series + nextControl.replace("pg_next", "locked")])).status, "locked");
  assert.deepEqual(requests, [self]);
  const more = await run([series, page(20, 2), page(10, 3)]);
  assert.equal(more.scan.entries.length, 1);
  assert.equal(more.scan.complete, false);
  assert.deepEqual(requests, [self, list, list + "&page=2"]);
  assert.equal((await run([series, "<html></html>"])).reason, "needs_rendered_list");
  assert.equal((await run([series, page(20, 9)])).scan.entries.length, 1);
  assert.equal(requests.length, 2);
  let calls = 0;
  await assert.rejects(run([series], () => {
    if (++calls === 2) throw new DiscoveryError("access_disabled");
  }), /access_disabled/);
  assert.deepEqual(requests, [self]);
  await assert.rejects(run([Response.redirect("https://other.example")]), /redirect/);
  await assert.rejects(run([new Response(series)]), /not_html/);
  for (const status of [401, 403]) {
    await assert.rejects(run([new Response(null, { status })]), /access_required/);
  }
  await assert.rejects(run([new Response(null, { status: 503 })]), /http_error/);
  await assert.rejects(run(['<base href="https://other.example/">' + series]), /ambiguous_base/);
  let stopped = false;
  await assert.rejects(run([html(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { stopped = true; },
  }))]), /too_large/);
  assert.equal(stopped, true);
  await assert.rejects(run([new Response(null, { status: 429, headers: { "Retry-After": "60" } })]), /rate_limited/);
  await assert.rejects(run([]), /rate_limited/);
  assert.deepEqual(requests, []);
  console.log("PASS Y5.2 HTML scope, pagination, redirect, cancellation, streamed byte cap and rate limit");
} finally {
  globalThis.fetch = original;
}
