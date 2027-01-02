import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { launchYomichiBrowser } from "./fixture/yomichi.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "koma-watch-"));
const extension = path.join(dir, "extension");
async function open(profile, run) {
  const context = await launchYomichiBrowser(profile);
  try {
    const session = await context.browser().newBrowserCDPSession();
    const pending = context.waitForEvent("serviceworker");
    const { id } = await session.send("Extensions.loadUnpacked", { path: extension });
    const worker = await pending;
    const page = context.pages()[0];
    await page.goto("chrome-extension://" + id + "/manifest.json");
    await run(worker, page);
  } finally { await context.close(); }
}
try {
  await mkdir(extension);
  await writeFile(path.join(extension, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "Yomichi offline test", version: "1", action: {},
    background: { service_worker: "worker.js" },
    permissions: ["storage", "alarms", "notifications"], host_permissions: ["*://*.webtoons.com/*"],
  }));
  execFileSync("bun", ["build", "tests/fixture/yomichi-watch-worker.js", "--target=browser",
    "--format=iife", "--outfile=" + path.join(extension, "worker.js")]);
  for (const count of [0, 1, 20, 100]) {
    const profile = path.join(dir, String(count));
    await open(profile, async worker => {
      await worker.evaluate(n => globalThis.seed(n), count);
      for (let dayIndex = 0; dayIndex < 3; dayIndex++) {
        const stats = await worker.evaluate(args => globalThis.runDay(args), { dayIndex, count });
        assert.equal(stats.gets, count * 2 * (dayIndex + 1));
        assert.equal(stats.bulk, 0);
        assert.equal(stats.notices, dayIndex ? count : 0);
        if (dayIndex === 2) console.log(JSON.stringify({ count, ...stats }));
      }
    });
    if (count === 100) await open(profile, async (worker, page) => {
      // The reopened profile has been asleep for a simulated week. Even
      // overdue entries must wait for the next bounded alarm before reading.
      assert.equal(await page.evaluate(() => chrome.runtime.sendMessage("restore")), true);
      assert.equal(await page.evaluate(() => chrome.action.getBadgeText({})), "100");
      assert.deepEqual(await worker.evaluate(() => [stats.gets, stats.notices]), [0, 0]);
      console.log("PASS restart with persistent overdue watches, no burst or repeated notifications");
    });
  }
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
