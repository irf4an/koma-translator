// Opt-in Y11.7 audit. Temporary MV3 extension with the production list scanner.
// No account, translation, reading history, permissions or stored site settings from the user.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { Parser } from "htmlparser2";
import { BUILTIN_SITES } from "../src/shared/sites.js";
import { readingUrl } from "../src/shared/yomichi-history.js";
import { isResumePage } from "../src/shared/site-features.js";

const cases = {
  mangaplus: "/titles/100171",
  mangadex: "/title/68112dc1-2b80-4f20-beb8-2f2a8716a430/dandadan",
  mangafire: "/title/3r5x9-dandadann",
  weebcentral: "/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan",
  batoto: /^\/(?:series|title)\/\d+/,
  webtoon: "/en/fantasy/tower-of-god/list?title_no=95",
  tapas: "/series/tbate-comic/info",
  asura: /^\/series\/[^/]+\/?$/,
  "naver-webtoon": "/webtoon/list?titleId=183559",
  kakaopage: "/content/50866481",
  kuaikan: "/web/topic/22941/",
  manhuaplus: "/manga/tales-of-demons-and-gods01/",
  colamanga: "/manga-dc94027/",
  "pixiv-comic": "/works/11598",
  rawkuma: /^\/(?:manga|series)\/[^/]+\/?$/,
  "comic-walker": "/detail/KC_001014_S",
};
const extra = [
  ["kiryuu","v8.kiryuu.to","/manga/dandadan/"],
  ["oni","manga-oni.com","/manga/dandadan/"],
  ["oni-color","manga-oni.com","/manga/chainsaw-man-oficial-colored/"],
  ["katana-csm","mangakatana.com","/manga/chainsaw-man.21890"],
  ["katana","mangakatana.com","/manga/dandadan.25818"],
  ["komiku","komiku.org","/manga/dandadan/"],
  ["mangaread","www.mangaread.org","/manga/dandadan/"],
  ["mangapill","mangapill.com","/manga/5505/dandadan"],
  ["viz","www.viz.com","/shonenjump/chapters/dandadan"],
];
assert.deepEqual(Object.keys(cases).sort(), BUILTIN_SITES.map(s => s.id).sort());
const all = [...BUILTIN_SITES.map(({id,host}) => [id,host,cases[id]]), ...extra];
const ids = process.argv.slice(2);
for (const id of ids) assert.ok(all.some(s => s[0] === id), "Unknown sample " + id);
const samples = all.filter(([id]) => !ids.length || ids.includes(id));
const dir = await mkdtemp(join(tmpdir(), "y11-audit-"));
const workerScript = join(dir, "worker.js");
const chapter = /\/(?:chapters?|episodes?|viewer|ch|ep|lector|comic-next|view)(?:[-_.\/\d]|$)|-chapter-\d|\/c\d|\/webtoon\/detail|\/manga-[^/]+\/\d|\/(?:read|manga)\/.+\/\d+/i;

// Keep page data in memory. Never follow candidate links or links to feeds.
function parse(html, page, entries) {
  const origin = new URL(page).origin;
  const links = new Set(), feeds = new Set(), anchors = new Set();
  let ignored = 0, depth = 0, matched = 0;
  new Parser({
    onopentag(tag, attrs) {
      depth++;
      if (ignored) return;
      if (["script","template","noscript","style","iframe","svg"].includes(tag)) ignored = depth;
      if (!attrs.href || !["a","link"].includes(tag) || !URL.canParse(attrs.href,page)) return;
      const u = new URL(attrs.href,page);
      if (u.origin !== origin || u.username || u.password) return;
      if (/application\/(rss|atom)\+xml/i.test(attrs.type) || /\/(?:rss|feed)(?:[./]|$)/i.test(u.pathname))
        feeds.add(u.pathname);
      if (tag === "a") {
        const url = readingUrl(u.href) || u.href;
        anchors.add(url);
        if (entries[matched] === url) matched++;
        if (chapter.test(u.pathname)) links.add(url);
      }
    },
    onclosetag() { if (ignored === depth) ignored = 0; depth--; },
  }).end(html);
  return { ordered: entries.length > 0 && matched === entries.length, candidates: links.size, feeds: [...feeds].slice(0,4), overlap: entries.filter(u=>anchors.has(u)).length };
}

async function fetchPage({url, feed = false}) {
  const start = performance.now();
  const r = await fetch(url, { credentials:"omit", referrerPolicy:"no-referrer", cache:"no-store",
    redirect:"manual", headers:{Accept:feed ? "*/*" : "text/html"}, signal:AbortSignal.timeout(8000) });
  const reader = r.body?.getReader();
  const meta = { worker: r.type === "opaqueredirect" ? "redirect" : r.status };
  if (feed) meta.format = /xml/i.test(r.headers.get("Content-Type")) ? "xml" :
    /json/i.test(r.headers.get("Content-Type")) ? "json" : "other";
  try {
    if (!r.ok || !reader || r.url !== url || !(feed ? /xml|json/i : /^text\/html\b/i).test(r.headers.get("Content-Type"))) return meta;
    let html = "", bytes = 0;
    const decoder = new TextDecoder();
    while (true) {
      const {done,value} = await reader.read();
      if (done) return {...meta, html:html+decoder.decode(), bytes, ms:Math.round(performance.now()-start)};
      bytes += value.length;
      if (bytes > 2097152) return {...meta, limit:true};
      html += decoder.decode(value,{stream:true});
    }
  } finally { await reader?.cancel().catch(()=>{}); }
}

async function audit(context, worker, [id,host,path]) {
  const info = {id};
  const page = await context.newPage();
  let target = "https://" + host + "/";
  try {
    await page.route("**/*", route => {
      const req = route.request(), u = new URL(req.url());
      if (req.isNavigationRequest() && (req.frame() !== page.mainFrame() || u.origin !== "https://" + host))
        return route.abort();
      return ["document","script","stylesheet","fetch","xhr"].includes(req.resourceType()) &&
        u.protocol === "https:" && ["GET","HEAD"].includes(req.method()) ? route.continue() : route.abort();
    });
    async function visit() {
      const r = await page.goto(target,{waitUntil:"commit",timeout:15000}).catch(()=>null);
      info.tab = r?.status() ?? "failed";
      if (!r?.ok()) return false;
      await page.waitForLoadState("domcontentloaded",{timeout:10000}).catch(()=>{});
      await page.waitForTimeout(1800);
      return true;
    }
    if (path instanceof RegExp) {
      const links = await visit() ? await page.locator("a[href]").evaluateAll(as=>as.map(a=>a.href)) : [];
      const link = links.find(raw => {
        if (!URL.canParse(raw)) return false;
        const u = new URL(raw);
        return u.origin === "https://" + host && !u.username && !u.password && !u.search && !u.hash && path.test(u.pathname);
      });
      if (!link) return {...info, noSeries:true};
      target = link;
    } else target = new URL(path,target).href;
    info.path = new URL(target).pathname;
    let entries = [];
    const loaded = await visit();
    // Some SPAs add a query string or a trailing slash after the initial GET.
    const current = new URL(page.url());
    if (loaded && current.origin === new URL(target).origin &&
        current.pathname.replace(/\/$/,"") === new URL(target).pathname.replace(/\/$/,"")) {
      if (page.url() !== target) info.canonicalized = true;
      info.route = isResumePage(target);
      if (id === "kiryuu") {
        const tab = page.locator('[role="tab"][data-key="chapters"], [aria-controls="chapter-list"]').first();
        if (await tab.isVisible()) await tab.click({timeout:4000}).catch(()=>{});
        await page.waitForTimeout(2000);
      }
      const result = await worker.evaluate(async url => {
        const tab = (await chrome.tabs.query({})).find(t=>t.url===url);
        if (!tab) return null;
        const [frame] = await chrome.scripting.executeScript({target:{tabId:tab.id},injectImmediately:true,files:["scan.js"]});
        return frame?.result;
      },page.url()).catch(()=>null);
      info.scan = result?.status ?? "failed";
      entries = result?.links ?? [];
      info.rows = entries.length;
      info.complete = !!result?.complete;
    } else if (loaded && page.url() !== target) info.moved = true;
    if (id === "webtoon") info.firstPage = entries.map(raw=>new URL(raw).searchParams.get("episode_no"));
    await page.close();
    const {html,...stats} = await worker.evaluate(fetchPage,{url:target}).catch(()=>({worker:"failed"}));
    return {...info,...stats,...(html ? parse(html,target,entries) : {})};
  } finally { if (!page.isClosed()) await page.close(); }
}

let context;
try {
  const hosts = [...new Set(samples.map(([,host])=>"https://"+host+"/*"))];
  if (samples.some(([id])=>id==="mangadex")) hosts.push("https://api.mangadex.org/*");
  await writeFile(join(dir,"manifest.json"),JSON.stringify({name:"Yomichi audit",version:"1",manifest_version:3,
    permissions:["scripting"],host_permissions:hosts,
    background:{service_worker:"worker.js"}}));
  await writeFile(workerScript, "chrome.runtime.onInstalled.addListener(()=>{});");
  const entry = join(dir,"entry.js");
  await writeFile(entry, 'import {createSiteDetector} from '+JSON.stringify(join(process.cwd(),"src/content/yomichi-site.js"))+
    '; const scan=createSiteDetector().scan(location.href);globalThis.audit={status:scan.status,complete:scan.complete,links:scan.entries?.map(e=>e.url)};');
  const bundle = execFileSync("bun",["build",entry,"--target=browser","--format=iife"]);
  await writeFile(join(dir,"scan.js"),bundle.toString()+"\nglobalThis.audit;");
  context = await chromium.launchPersistentContext("",{headless:true,acceptDownloads:false,
    executablePath:process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    args:["--enable-unsafe-extension-debugging"],ignoreDefaultArgs:["--disable-extensions"]});
  context.on("page", p => void p.opener().then(opener => opener && p.close()).catch(()=>{}));
  const session = await context.browser().newBrowserCDPSession();
  const ready = context.waitForEvent("serviceworker");
  await session.send("Extensions.loadUnpacked",{path:dir});
  const worker = await ready;
  // Only explicitly reviewed public endpoints. No crawling links found at runtime.
  const feeds = {
    webtoon: "https://www.webtoons.com/en/fantasy/tower-of-god/rss?title_no=95",
    kiryuu: "https://v8.kiryuu.to/manga/dandadan/feed/",
    manhuaplus: "https://manhuaplus.com/manga/tales-of-demons-and-gods01/feed/",
    mangadex: "https://api.mangadex.org/manga/68112dc1-2b80-4f20-beb8-2f2a8716a430/feed?limit=10&translatedLanguage%5B%5D=en&order%5Bchapter%5D=desc",
  };
  for (const sample of samples) {
    try {
      const info = await audit(context,worker,sample);
      const url = feeds[info.id];
      if (url && (info.id === "mangadex" || info.feeds?.includes(new URL(url).pathname))) {
        const {html,...stats} = await worker.evaluate(fetchPage,{url,feed:true}).catch(()=>({worker:"failed"}));
        info.feedCheck = stats;
        if (html && info.id === "mangadex") {
          const rows = JSON.parse(html).data;
          stats.chapters = rows?.filter(e=>e.type==="chapter" && e.attributes?.translatedLanguage==="en").length;
        } else if (html) {
          stats.items = (html.match(/<item\b/gi)||[]).length;
          const episodes = [...html.matchAll(/<link>([^<]*?episode_no=(\d+)[^<]*)<\/link>/gi)];
          stats.episodes = new Set(episodes.map(m=>m[2])).size;
          if (info.firstPage?.length) {
            stats.samePage = info.firstPage.every((n,i)=>episodes[i]?.[2]===n);
            stats.sameSeries = episodes.length > 0 && episodes.every(m=>{
              const link = new URL(m[1].replaceAll("&amp;","&"));
              return link.hostname === "www.webtoons.com" && link.searchParams.get("title_no")==="95";
            });
          }
          stats.comments = /<title>[^<]*(?:comments|komentar)|#comment-/i.test(html);
        }
      }
      delete info.firstPage;
      console.log(JSON.stringify(info));
    }
    catch (e) { console.log(JSON.stringify({id:sample[0],error:e.name})); process.exitCode = 1; }
  }
} finally {
  await context?.close();
  await rm(dir,{recursive:true,force:true,maxRetries:5});
}
