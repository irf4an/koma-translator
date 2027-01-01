// Explicit opt-in. Use the same bounded, cookie-free HTML discovery as Y5.
import assert from "node:assert/strict";
import { discoverHtml } from "../src/background/yomichi-discovery-html.js";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { resolveWatch, watchEvidence, evaluateWatch } from "../src/shared/yomichi-watch.js";

const base = "https://www.webtoons.com/en/fantasy/tower-of-god/";
for (const [readerUrl, chapterLabel, expected] of [
  [base + "season-3-ep-234/viewer?title_no=95&episode_no=652", "Episode 234", "available"],
  [base + "season-3-ep-235-season-3-finale/viewer?title_no=95&episode_no=653", "Episode 235", "up-to-date"],
  ["https://manhuaplus.com/manga/tales-of-demons-and-gods01/chapter-361-1/", "Chapter 361.1", "available"],
]) {
  const row = readingRecord({ readerUrl, chapterLabel, title: "Public sample" }, 1);
  const snapshot = { rows: [row], works: [], matches: [] };
  const watch = resolveWatch({ snapshot, members: [{ row }], enabled: new Set([row.sourceSeriesKey]),
    enabledOrigins: new Set([new URL(readerUrl).origin]), now: 1 });
  try {
    const reply = await discoverHtml(row, watch.plan.anchor, AbortSignal.timeout(8000), () => {});
    const evidence = watchEvidence(snapshot, watch, reply, 2);
    const result = evaluateWatch({ watch, evidence, now: 2 });
    assert.equal(result.availability, expected, result.reason);
    assert.equal(result.notifyEligible, false);
    if (watch.capability.mode === "next") assert.equal(result.checkPolicy, "until-anchor-changes");
    if (watch.capability.mode === "list") {
      assert.ok(reply.feedUrl);
      let requests = 0;
      const feed = { url: reply.feedUrl, listUrl: reply.listUrl, checkedAt: Date.now(),
        tip: result.nextBaseline.tip?.url };
      const repeat = await discoverHtml(row, watch.plan.anchor, AbortSignal.timeout(10000),
        () => { requests++; }, null, feed);
      const follow = evaluateWatch({ watch, previous: result.nextBaseline,
        evidence: watchEvidence(snapshot, watch, repeat, 3), now: 3 });
      assert.equal(follow.availability, expected, follow.reason);
      assert.equal(follow.notifyEligible, false);
      assert.equal(follow.next?.url, result.next?.url);
      assert.equal(requests, expected === "up-to-date" ? 1 : 2);
      console.log("PASS WEBTOON RSS", chapterLabel, requests, "GET");
    }
    console.log("PASS", watch.capability.mode, expected);
  } catch (error) {
    console.error("FAIL", watch.capability.mode, expected, error.name, error.code ?? error.message);
    process.exitCode = 1;
  }
}
