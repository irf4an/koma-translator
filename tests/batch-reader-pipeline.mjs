import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// Real discovery, both tab schedulers, render and save bridge. All requests
// are local fixtures. Hold translation open until the next OCR has started.
const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 2100 } });
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/src/") && path.endsWith(".js")) {
      return route.fulfill({ path: "." + path, contentType: "text/javascript" });
    }
    return route.fulfill({ contentType: "text/html", body: "<main class='chapter-reader'></main>" });
  });
  await page.goto("https://reader.test/chapter/1");
  for (const scenario of ["byok", "local", "stale", "failure", "manifest", "retry", "single", "cancel"]) {
    const result = await page.evaluate(async scenario => {
      const { MESSAGE } = await import("/src/shared/consts.js");
      const { createChapterDownloader } = await import("/src/content/chapter-downloader.js");
      const engineMode = scenario === "local" || scenario === "failure" ? "local" : "byok";
      const load = async src => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      };
      const images = Array.from({ length: 5 }, (_, i) => {
        const canvas = document.createElement("canvas");
        canvas.width = 480 + i;
        canvas.height = 600;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL();
      });
      const root = document.querySelector("main");
      root.replaceChildren();
      const manifest = scenario === "manifest";
      const urls = images.slice(0, 4).map((_, i) => "https://cdn.test/" + i + ".png");
      if (!manifest) {
        for (const src of images.slice(0, 3)) {
          const img = await load(src);
          img.style.display = "block";
          root.append(img);
        }
      }
      const saves = [], calls = [], ocr = [], fetches = [], events = [];
      let context = [];
      let release;
      let timer;
      let refinements = 0;
      let failSave = scenario === "retry";
      const downloader = createChapterDownloader({
        getSettings: async () => ({ fromLang: "en", toLang: "id", engineMode, aiInpainting: true }),
        getOverlays: () => new Map(), getInFlightPromises: () => new Map(),
        getChapterContext: () => context, setChapterContext: value => { context = value; },
        loadImageElement: load, isRateLimitError: () => false,
      });
      chrome.i18n = { getUILanguage: () => "en" };
      chrome.runtime = { id: "fixture", sendMessage({ type, payload }, reply) {
        if (type === MESSAGE.CHAPTER_DB_GET_STATUS && manifest) {
          return reply({ ok: true, chapter: { pageCount: 4 }, savedIndices: [0, 2], resumeManifest: { pageUrls: urls } });
        }
        if (type === MESSAGE.FETCH_IMAGE) {
          const index = urls.indexOf(payload.imageUrl);
          fetches.push(index);
          return reply({ ok: true, dataUrl: images[index] });
        }
        if (type === MESSAGE.OFFSCREEN_OCR) {
          events.push("ocr" + payload.width);
          ocr.push([payload.width, payload.height, payload.aiInpainting, !!payload.googleConcurrent]);
          const finish = () => {
            if (ocr.length === 2 && scenario === "failure") return reply({ ok: false, error: "fixture failure" });
            reply({ ok: true, result: {
              bubbles: [{ text: "Hello " + payload.width, x: 30, y: 20, width: 140, height: 90 }],
              inpaintJobId: "refine" + payload.width,
            } });
          };
          if (ocr.length === 2 && release) {
            clearTimeout(timer);
            release();
            if (scenario === "cancel") downloader.cancelDownload();
            if (scenario === "stale") {
              const img = root.children[1];
              img.src = images[4];
              img.decode().then(finish);
              return;
            }
          }
          // In the proxy case cover the existing 120 ms request spacing.
          if (manifest && ocr.length === 1) setTimeout(finish, 160);
          else finish();
          return;
        }
        if (type === MESSAGE.OFFSCREEN_INPAINT_REFINE) {
          refinements++;
          return setTimeout(() => {
            events.push(payload.inpaintJobId);
            reply({ ok: true, inpaintDataUrl: null });
          }, 10);
        }
        if (type === MESSAGE.BYOK_TRANSLATE || type === MESSAGE.TRANSLATE_FETCH) {
          const byok = type === MESSAGE.BYOK_TRANSLATE;
          const text = byok ? payload.texts[0] : new URL(payload.url).searchParams.get("q");
          events.push("translate" + text.slice(-3));
          calls.push([text, payload.previousContext?.map(pair => pair.s), payload.batchTrace?.pageIndex]);
          const finish = () => {
            events.push("done" + text.slice(-3));
            reply(byok ? { ok: true, result: { translations: ["Halo"] } } : { ok: true, json: ["Halo"] });
          };
          if (calls.length === 1 && scenario !== "single") {
            release = finish;
            timer = setTimeout(finish, 1800);
          } else finish();
          return;
        }
        if (type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
          if (failSave && payload.pageIndex === 1) {
            failSave = false;
            return reply({ ok: false, error: "simulated save failure" });
          }
          events.push("save" + payload.pageIndex);
          saves.push([payload.pageIndex, payload.width, payload.height]);
        }
        reply({ ok: true });
      } };
      const res = await downloader.startDownload({ mode: "translated", silentUnload: scenario !== "single",
        resume: true, batchJobId: "test" });
      clearTimeout(timer);
      return { ok: res.ok, aborted: res.aborted, error: res.error, saves, calls, ocr, fetches, events,
        refinements, profile: res.profile };
    }, scenario);
    const { saves, calls, ocr, fetches, events, profile } = result;
    const manifest = scenario === "manifest";
    const local = scenario === "local" || scenario === "failure";
    const indexes = manifest ? [1, 3] : [0, 1, 2];
    const widths = indexes.map(i => i === 1 && scenario === "stale" ? 484 : 480 + i);
    if (scenario === "cancel") {
      assert.ok(result.aborted);
      assert.equal(calls.length, 1);
      assert.equal(saves.length, 0);
      continue;
    }
    assert.ok(result.ok, result.error);
    if (scenario === "retry") {
      assert.deepEqual(calls.map(c => c[2]), [0, 1, 1, 2]);
      assert.deepEqual(calls.map(c => c[1]), [[], ["Hello 480"], ["Hello 480"], ["Hello 481"]]);
      assert.deepEqual(saves.map(s => s[0]), [0, 1, 2]);
      assert.equal(profile.suspensions, 1);
      assert.equal(profile.recoveries, 1);
      continue;
    }
    assert.deepEqual(saves, indexes.map((i, pos) => [i, widths[pos], 600]));
    assert.deepEqual(fetches, manifest ? [1, 3] : []);
    assert.deepEqual(calls.map(c => c[0]), widths.map(w => "Hello " + w));
    assert.ok(ocr.every(([, h, lama, concurrent]) => h === 600 && lama && !concurrent));
    if (!local) {
      assert.deepEqual(calls.map(c => c[1]), widths.map((_, i) => i ? ["Hello " + widths[i - 1]] : []));
      if (scenario !== "single") assert.deepEqual(calls.map(c => c[2]), indexes);
    }
    if (scenario === "single") {
      assert.equal(profile.prefetchRequests, undefined);
      assert.ok(events.indexOf("ocr481") > events.indexOf("save0"));
      continue;
    }
    const second = events.indexOf(manifest ? "ocr483" : "ocr481");
    const first = widths[0];
    assert.ok(second > events.indexOf("translate" + first) && second > events.indexOf("refine" + first) &&
      second < events.indexOf("done" + first), events.join(" "));
    assert.ok(events.indexOf("save" + indexes[0]) < events.indexOf("translate" + widths[1]));
    assert.equal(result.refinements, scenario === "stale" ? 4 : indexes.length);
    if (scenario === "stale") assert.equal(profile.missStale, 1);
    if (scenario === "failure") assert.equal(profile.googleFailures, 1);
    if (["byok", "local", "manifest"].includes(scenario)) {
      assert.equal(local ? profile.googleUsed : profile.aheadPages, indexes.length - 1);
      assert.equal(profile.prefetchHits, indexes.length - 1);
      assert.equal(ocr.length, indexes.length);
    }
    console.log("PASS non-numbered batch reader", scenario, events.join(" "));
  }
  console.log("PASS ordered context on save retry, single-chapter isolation and cancellation");
} finally {
  await browser.close();
}
