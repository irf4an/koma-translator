// Opt-in Chrome checks against public sites. Run after bun run build.
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCustomSite, isKnownComicHost, hostToMatchPattern, normalizeHostKey } from "../src/shared/sites.js";
import { MESSAGE } from "../src/shared/consts.js";

const samples = `mangakatana.com/manga/dandadan.25818
v8.kiryuu.to/manga/dandadan/
manga-oni.com/manga/dandadan/
aquamanga.io/manga/eleceed/
rinkocomics.com/comic/i-didnt-particularly-want-to-farm/
xcomic.me/source/rgypn3
w1.fireforcemanga.org/
komiku.org/manga/dandadan/
komiku.id/manga/dandadan/
komikindo.ch/komik/dandadan/
komikcast.li/komik/dandadan/
komikstation.co/manga/dandadan/
westmanga.me/manga/dandadan/
kiryuu.id/manga/dandadan/
www.mangago.me/read-manga/dandadan/
mangabuddy.com/dandadan
www.mangaread.org/manga/dandadan/
mangapill.com/manga/5505/dandadan
www.viz.com/shonenjump/chapters/dandadan
mangafire.to/title/qky25-katabami-to-ougon
www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95
www.mangahere.cc/manga/dandadan/
mangadex.org/title/68112dc1-2b80-4f20-beb8-2f2a8716a430/dandadan
mangaplus.shueisha.co.jp/titles/100171
mangakakalot.com/manga/dandadan
mangakatana.com/manga/dandadan.25818/c254`.split("\n").map(s => "https://" + s);
const hosts = [...new Set(samples.map(s => new URL(s).hostname))];
const custom = hosts.filter(h => !isKnownComicHost(h));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "yomichi-public-"));
const ctx = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, acceptDownloads: false, args: ["--enable-unsafe-extension-debugging"],
  ignoreDefaultArgs: ["--disable-extensions"],
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const manifest = JSON.parse(fs.readFileSync("manifest.json"));
  manifest.host_permissions.push(...custom.map(hostToMatchPattern));
  for (const part of ["dist", "src", "img"]) fs.cpSync(part, path.join(folder, part), { recursive: true });
  fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify(manifest));
  const session = await ctx.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: folder });
  const driver = ctx.pages()[0];
  await driver.goto("chrome-extension://" + id + "/src/sidepanel/sidepanel.html");
  await driver.evaluate(async data => {
    await chrome.storage.sync.set({ systemLanguage: "en" });
    await chrome.storage.local.set(data);
  }, {
    customSites: custom.map(host => buildCustomSite({ name: host, url: "https://" + host }).site),
    siteFeatures: Object.fromEntries(hosts.map(h => [normalizeHostKey(h), { translation: false, yomichi: true }])),
  });
  await sleep(2000);
  console.log("registration", await driver.evaluate(async () => [(await chrome.scripting.getRegisteredContentScripts()).map(s => s.matches.length), (await chrome.storage.local.get("customSites")).customSites?.length]));
  const send = (p, type) => driver.evaluate(async ({ url, type }) => {
    const tab = (await chrome.tabs.query({})).find(t => t.url === url);
    if (tab) return chrome.tabs.sendMessage(tab.id, { type, target: "content", payload: { url, version: 1 } }).catch(() => null);
  }, { url: p.url(), type });
  async function visit(url, reader = false) {
    const p = await ctx.newPage();
    p.on("popup", tab => tab.close().catch(() => {}));
    const host = new URL(url).hostname;
    try {
      const res = await p.goto(url, { waitUntil: "commit", timeout: 26000 });
      let state;
      for (let i = 0; i < 180; i++) {
        await sleep(500);
        state = await send(p, MESSAGE.GET_STATE);
        if (state?.yomichi || res?.status() !== 200 || new URL(p.url()).hostname !== host) break;
      }
      await sleep(2300);
      const row = { host, http: res?.status(), landed: new URL(p.url()).hostname, title: (await p.title()).slice(0,85),
        connected: !!state, on: state?.yomichi === true && state.active === false };
      if (!row.on || row.landed !== host || row.http !== 200) return console.log(JSON.stringify(row));
      if (reader) {
        await p.bringToFront();
        row.image = await p.waitForFunction(() => {
          const img = [...document.images].find(i => i.complete && i.width >= 350 && i.naturalHeight >= 650 && i.naturalHeight > i.naturalWidth);
          if (!img) return false;
          img.scrollIntoView({ block: "center" });
          return true;
        }, null, { timeout: 60000 }).then(() => true, () => false);
        await p.bringToFront();
        const img = await p.evaluate(() => {
          const imgs = [...document.images].filter(i => i.complete && i.width >= 350 && i.naturalHeight >= 650 && i.naturalHeight > i.naturalWidth);
          const chosen = imgs[1] || imgs[0];
          chosen?.scrollIntoView({block:"center"});
          return [document.hasFocus(), document.visibilityState, imgs.length, chosen?.width, chosen?.naturalHeight];
        });
        console.log("focus",img);
        // Layout dimensions alone can appear long before the reader image loads.
        for (let n = 0; n < 30; n++) {
          await sleep(650);
          if ((await send(p, MESSAGE.GET_STATE))?.reading) break;
        }
        row.reading = (await send(p, MESSAGE.GET_STATE))?.reading;
        row.history = await driver.evaluate(async () => {
          const db = await import("/src/shared/yomichi-db.js");
          return (await db.listReadingHistory()).map(r => [new URL(r.readerUrl).hostname, r.title, r.chapterLabel]);
        });
      } else {
        async function scan() {
          const r = await send(p, MESSAGE.YOMICHI_SCAN_LIST);
          return [r?.status, r?.entries?.length || 0, r?.complete, r?.lockedCount, r?.entries?.[0]?.label];
        }
        row.scan = await scan();
        row.links = await p.evaluate(() => [...document.links].filter(a => /(?:chapter|capítulo|episode|ch\.|bab)\s*\d/i.test(a.innerText)).length);
        if (host === "v8.kiryuu.to") {
          const tab = p.locator('[role="tab"][data-key="chapters"], [aria-controls="chapter-list"]').first();
          if (await tab.isVisible()) {
            await tab.click({timeout:5000});
            await sleep(3500);
            row.expanded = await scan();
          }
        }
        if (host === "aquamanga.io" && await p.locator("#aqua-ch-load-more").isVisible()) {
          await p.locator("#aqua-ch-load-more").click({timeout:4000});
          await sleep(2500);
          row.expanded = await scan();
        }
        const cdp = await ctx.newCDPSession(p);
        row.card = (await cdp.send("Accessibility.getFullAXTree")).nodes.filter(n => n.role.value === "button" &&
          /Continue to|Review history|Open Chapter/.test(n.name?.value)).map(n => n.name.value);
        if (process.argv.includes("--teach") && ["manga-oni.com", "xcomic.me"].includes(host)) {
          await p.bringToFront();
          const heading = host === "manga-oni.com" ? p.locator("h1").first() :
            p.getByText("Tonari no Kurokawa-san", {exact:true}).first();
          const links = host === "manga-oni.com" ? p.locator('a[href*="/lector/dandadan/"]') :
            p.locator('a[href*="/chapter/"]').filter({hasText:/Chapter [0-9]/});
          console.log("teach targets", host, await heading.count(), await links.count());
          if (await heading.isVisible() && await links.count() >= 3) {
            await driver.evaluate(async () => {
              await chrome.action.openPopup();
              for (let n = 0; n < 80; n++) {
                const el = chrome.extension.getViews({type:"popup"})[0]?.document.querySelector(".teach-start");
                if (el?.offsetWidth) { el.click(); return; }
                await new Promise(resolve => setTimeout(resolve, 80));
              }
              throw Error("Teach unavailable");
            });
            await p.locator(".koma-yomichi-teach").waitFor({state:"attached",timeout:5000});
            await heading.click({timeout:5000,position:{x:12,y:12}});
            console.log("label check", await heading.evaluate(n => [n.innerText,n.tagName,n.parentElement.className]), await links.evaluateAll(nodes => {
              const ids = nodes.map(n => n.pathname.split("/").filter(Boolean).at(-1));
              return {count: nodes.length, letters: ids.filter(id => /^[a-z]+$/i.test(id)).length,
                formats: [...new Set(nodes.map(n => n.pathname.split("/")[1]))].slice(0,4)};
            }));
            for (const n of [1,2]) {
              const link = links.nth(n);
              const label = link.getByText(/^(Capítulo|Chapter) \d+/i).first();
              if (!await p.locator(".koma-yomichi-teach").count()) throw Error("Picker closed");
              await (await label.isVisible() ? label : link).click({timeout:5000});
            }
            await sleep(500);
            row.teach = (await cdp.send("Accessibility.getFullAXTree")).nodes
              .filter(n => n.role.value === "StaticText" && /chapters found|2\/3|3\/3|1\/3/.test(n.name?.value))
              .map(n => n.name.value.slice(0,160)).slice(-2);
            await p.keyboard.press("Escape");
          }
        }
      }
      console.log(JSON.stringify(row));
    } catch (e) { console.log(host, e.message.split("\n")[0].slice(0,100)); }
    finally { await p.close(); }
  }
  const seed = samples.pop();
  if (process.argv.includes("--oni")) {
    await visit("https://manga-oni.com/lector/dandadan/836222/", true);
    await visit(samples[1]);
    await visit(samples[0]);
  } else if (process.argv.includes("--kiryuu")) {
    const p = await ctx.newPage();
    try {
      await p.goto(samples[1], {waitUntil:"domcontentloaded",timeout:85000});
      const link = p.locator('a[href*="/chapter-254."]').first();
      await link.waitFor({state:"attached",timeout:12000});
      const target = new URL(await link.evaluate(a=>a.href));
      if (target.origin !== new URL(samples[1]).origin) throw Error("Unexpected reader origin");
      await visit(target.href, true);
      await visit(samples[2]);
      await visit(samples[0]);
    } finally { await p.close(); }
  } else if (!process.argv.includes("--lists-only")) {
    await visit(seed, true);
    await visit(samples[1]);
    await visit(samples[2]);
    if (!process.argv.includes("--cross")) for (const url of [
      "https://manga-oni.com/lector/dandadan/836222/",
      "https://aquamanga.io/manga/eleceed/chapter-1/",
      "https://rinkocomics.com/chapter/i-didnt-particularly-want-to-farm-chapter-3/",
      "https://w1.fireforcemanga.org/manga/fire-force-chapter-303/",
      "https://xcomic.me/chapter/zx4dok6",
    ]) await visit(url, true);
  }
  if (process.argv.includes("--readers-only") || process.argv.includes("--kiryuu") || process.argv.includes("--oni")) samples.length = 0;
  const chosen = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
  const lists = samples.filter(url => !chosen.length || chosen.includes(new URL(url).hostname));
  const step = process.argv.includes("--teach") ? 1 : 2;
  for (let i = 0; i < lists.length; i += step) await Promise.all(lists.slice(i, i+step).map(url => visit(url)));
} finally {
  await ctx.close();
  fs.rmSync(folder, { recursive: true, force: true });
}