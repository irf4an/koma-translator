// Exercise the unseen index when multiple sources report the same release.
// The scheduler benchmark separately measures network and chapter reads.
import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver }) => {
  const results = await driver.evaluate(async () => {
    const { withHistory } = await import("/src/shared/yomichi-store.js");
    const { syncNotices } = await import("/src/background/yomichi-notices.js");
    const samples = [];
    for (const sources of [1, 2, 3]) {
      await withHistory(["watches"], "readwrite", ({ watches }) => {
        watches.clear();
        for (let n = 0; n < 100; n++) for (let i = 0; i < sources; i++) {
          watches.add({ sourceKey: n + "-" + i, groupId: String(n), unseen: 1 });
        }
      });
      const times = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        await syncNotices();
        times.push(Math.round((performance.now() - start) * 10) / 10);
      }
      const count = (await chrome.storage.local.get("yomichi.badge"))["yomichi.badge"];
      samples.push({ sources, count, ms: times.sort((a,b) => a-b) });
    }
    return samples;
  });
  assert.deepEqual(results.map(s => s.count), [100,100,100]);
  console.log(JSON.stringify(results));
});
