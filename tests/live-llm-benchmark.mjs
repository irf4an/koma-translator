// Real reader + bundled OCR. Route every asset locally and replay a fixed
// provider script. Network times and Indonesian replies are fixtures.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
const count = 6;
const image = "data:image/png;base64," + fs.readFileSync("tests/fixture/manga.png").toString("base64");
async function run(root) {
  const page = await browser.newPage({ viewport: { width: 1040, height: 900 } });
  try {
    const origin = "https://mangafire.to";
    let release;
    const images = new Promise(resolve => { release = resolve; });
    await page.exposeFunction("releaseImages", () => release());
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      const p = url.pathname;
      if (url.origin === "https://images.example.test" && /^\/page-\d+\.png$/.test(p)) {
        await images;
        return route.fulfill({ path: path.resolve("tests/fixture/manga.png") });
      }
      if (url.origin !== origin) return route.abort();
      if (p.startsWith("/src/") && p.endsWith(".js")) {
        let body = fs.readFileSync(path.resolve(root, "." + p), "utf8");
        if (p === "/src/content/main.js") body = body.replace(/boot\(\)\.catch.*$/m,
          "export { pumpWindow, startObserving, state, liveProfile };");
        return route.fulfill({ body, contentType: "text/javascript" });
      }
      if (p.startsWith("/vendor/")) return route.fulfill({ path: path.resolve("." + p) });
      if (!p.startsWith("/title/")) return route.abort();
      return route.fulfill({ contentType: "text/html", body: '<script src="/vendor/ort/ort.webgpu.min.js"></script><main class="chapter-reader">' +
        Array.from({length: count}, (_, i) =>
          '<img style="display:block" width="900" height="1250" src="https://images.example.test/page-' + i + '.png">').join("") + "</main>" });
    });
    await page.goto(origin + "/title/fixture/chapter/abc", { waitUntil: "domcontentloaded" });
    return await page.evaluate(async ({count, image}) => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const handlers = [], cache = {}, calls = [], contexts = [];
      const { runByokTextTranslate } = await import("/src/background/byok.js");
      const original = window.fetch.bind(window);
      const delays = [1000, 900, 3300, 700, 1050, 800, 900];
      let requests = 0, pending = 0, ocr = 0, refined = 0;
      window.fetch = async (url, opts) => {
        if (typeof url !== "string" || !url.startsWith("https://generativelanguage.googleapis.com/")) {
          return original(url, opts);
        }
        const i = requests++;
        const prompt = JSON.parse(opts.body).contents[0].parts[0].text;
        const input = JSON.parse(prompt.split("INPUT:\n").at(-1));
        await sleep(delays[i] ?? 100);
        if (i === 3) return new Response("", {status: 503});
        const items = Object.keys(input.items).map((key, index) => ({ i: Number(key), t: "Halo " + (index + 1) }));
        return Response.json({ candidates: [{content: {parts: [{text: JSON.stringify({items})}]}}] });
      };
      const errors = [];
      let offscreen, warmups = 0;
      const ready = () => offscreen ??= import("/src/offscreen/ocr.js");
      window.chrome = {
        i18n: { getUILanguage: () => "en" },
        runtime: {
          id: "fixture", getURL: p => location.origin + "/" + p,
          onMessage: { addListener(fn) { handlers.push(fn); } },
          sendMessage({type, payload}, cb) {
            if (type === "fetch_image") {
              if (payload.warmLlm) {
                warmups++;
                ready();
              }
              return sleep(150).then(() => ({ok:true, dataUrl:image}));
            }
            if (type === "byok_translate") {
              const start = performance.now(), liveRequests = [], liveMetrics = {};
              contexts.push(payload.previousContext.length);
              calls.push(start);
              runByokTextTranslate({ ...payload, liveRequests, liveMetrics, provider: "gemini",
                apiKey: "fixture", tone: "neutral" }).then(result => {
                liveMetrics.background = performance.now() - start;
                cb({ok: true, result, liveRequests, liveMetrics});
              }, e => { errors.push(e.name); cb({ok: false, error: "fixture"}); });
              return;
            }
            if (type === "offscreen_ocr") ocr++;
            else if (type === "offscreen_inpaint_refine") refined++;
            else throw Error(type);
            pending++;
            ready().then(() => {
              const handled = handlers.some(handler => handler({target:"offscreen",type,payload}, {}, res => {
                pending--;
                if (!res.ok) errors.push("worker");
                cb(res);
              }) === true);
              if (!handled) errors.push("dispatch");
            }).catch(() => errors.push("offscreen"));
          },
        },
        storage: { onChanged: {addListener() {}}, local: {
          async getKeys() {return Object.keys(cache);}, async get() {return cache;},
          async set(obj) {Object.assign(cache, obj);},
        }},
      };
      const { pumpWindow, state, liveProfile, startObserving } = await import("/src/content/main.js");
      const { injectStyles, ensureRoot } = await import("/src/content/overlay.js");
      injectStyles();
      Object.assign(state, {settings: {engineMode: "byok", fromLang: "ja", toLang: "id", aiInpainting: true},
        available: true, active: true, root: ensureRoot(), badge: {show() {}}, drawer: {show() {}, sync() {}}});
      const imgs = [...document.querySelectorAll("main img")];
      await startObserving();
      const start = performance.now();
      const overlayTimes = [];
      const store = state.overlays.set.bind(state.overlays);
      state.overlays.set = (el, value) => {
        if (!state.overlays.has(el)) overlayTimes.push(Math.round(performance.now() - start));
        return store(el, value);
      };
      setTimeout(() => window.releaseImages(), 650);
      pumpWindow();
      const entries = [0, 3500, 7400, 13200, 17500, 21600];
      for (let i = 1; i < count; i++) {
        await sleep(Math.max(0, start + entries[i] - performance.now()));
        // Keep the next entry in order even on a machine with very slow OCR.
        while (calls.length < i && !errors.length && performance.now() - start < 60000) await sleep(25);
        imgs[i].scrollIntoView();
      }
      const expires = start + 60000;
      while ((state.pumping || pending || state.overlays.size < count) && performance.now() < expires && !errors.length) await sleep(50);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      state.stopObserver();
      return { overlayTimes, contexts, requests, ocr, refined, warmups,
        minGap: Math.round(Math.min(...calls.slice(1).map((v, i) => v - calls[i]))),
        errors, profile: liveProfile.report() };
    }, { count, image });
  } finally { await page.close(); }
}

try {
  const runs = Number(process.env.KOMA_RUNS || 1);
  for (let i = 0; i < runs; i++) {
    const roots = process.env.KOMA_BASELINE ? [process.env.KOMA_BASELINE, "."] : ["."];
    if (i % 2) roots.reverse();
    for (const root of roots) {
      const {profile, ...result} = await run(root);
      const label = root === "." ? "current" : "baseline";
      console.log(label, JSON.stringify(result));
      const metrics = profile.split("\n").filter(line =>
        /^(Fresh \(|Startup \(|Ready on entry |Visible wait · total  |Prompt characters|HTTP work|LLM startup bottlenecks|LLM spike|Live retry|Translation opportunities|Foreground  |Lookahead  |Jobs \/ pending|Translated \/ cached|Skipped \/|Failed \/)/.test(line));
      console.log(metrics.join("\n"));
      assert.deepEqual(result.errors, []);
      assert.equal(result.requests, count + 1);
      assert.equal(result.ocr, count);
      assert.equal(result.warmups, label === "current" ? 1 : 0);
      assert.equal(result.contexts.length, count);
      assert.ok(result.contexts[0] === 0 && result.contexts.slice(1).every(n => n > 0 && n <= 6));
      assert.ok(result.minGap >= 345);
      assert.match(profile, /Translated \/ cached \/ no text  6 \/ 0 \/ 0/);
      assert.match(profile, /Seen \/ unseen or unobserved  6 \/ 0/);
      assert.doesNotMatch(profile, /In progress|Visible pending|NaN|undefined|fixture/);
    }
  }
} finally { await browser.close(); }
