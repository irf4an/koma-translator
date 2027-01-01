import assert from "node:assert/strict";
import { inspectSeriesHtml } from "../src/background/yomichi-series-html.js";
import { listAdapter } from "../src/shared/yomichi-capabilities.js";
import { chromium } from "playwright-core";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = await mkdtemp(join(tmpdir(),"y11-live-"));
const ext = join(root,"ext");
const extensions = {
  katana: ["https://mangakatana.com/manga/dandadan.25818", "https://mangakatana.com/manga/chainsaw-man.21890"],
  oni: ["https://manga-oni.com/manga/dandadan/", "https://manga-oni.com/manga/chainsaw-man-oficial-colored/"],
};
const selected = process.argv[2];
if (selected) assert.ok(Object.hasOwn(extensions,selected));
const urls = selected ? extensions[selected] : ["https://v8.kiryuu.to/manga/solo-leveling/","https://weebcentral.com/series/01J76XY7E9FNDZ1DBBM6PBJPFK/One-Piece","https://v8.kiryuu.to/manga/dandadan/","https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan","https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95"];
try {
  for (const name of ["src","dist","img"]) await cp(name,join(ext,name),{recursive:true});
  const manifest = JSON.parse(await readFile("manifest.json","utf8"));
  // The isolated profile models the optional grant made through Add Site.
  const custom = new URL(urls[0]).hostname;
  manifest.host_permissions.push("*://*."+custom+"/*");
  await writeFile(join(ext,"manifest.json"), JSON.stringify(manifest));
  for(let pass=0; pass<2;pass++){
    const context = await chromium.launchPersistentContext(join(root,"profile"),{
      executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
      args:["--enable-unsafe-extension-debugging"],ignoreDefaultArgs:["--disable-extensions"],headless:true});
    try {
      const session=await context.browser().newBrowserCDPSession();
      const {id}=await session.send("Extensions.loadUnpacked",{path:ext});
      const worker=context.serviceWorkers().find(w=>w.url().includes(id)) || await context.waitForEvent("serviceworker");
      await worker.evaluate(custom => chrome.storage.local.set({ siteFeatures: Object.fromEntries(
        [custom,"weebcentral.com","webtoons.com"].map(host=>[host,{translation:false,yomichi:false}])) }),custom);
      for(const url of urls){
        const page = await context.newPage();
        const host = new URL(url).hostname;
        const selector = selected === "katana" ? ".chapters tbody .chapter a[href]" :
          selected === "oni" ? ".hachikuji #c_list > a[href]" : host === "v8.kiryuu.to" ? "#chapter-list > [data-chapter-number] > a" :
          host === "weebcentral.com" ? 'a[href*="/chapters/"]' : '#_listUl a[href*="/viewer"]';
        await page.route("**/*", route => {
          const r = route.request();
          return ["document","script","stylesheet"].includes(r.resourceType()) &&
            new URL(r.url()).hostname === host ? route.continue() : route.abort();
        });
        const response = await page.goto(url,{waitUntil:"domcontentloaded",timeout:16000}).catch(()=>null);
        const target = page.url();
        const active = await page.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.href.replace(/\/$/,""))).catch(()=>[]);
        await page.close();
        const info = {pass,sample:urls.indexOf(url),host,tab:response?.status(),active:active.length};
        if(target !== url) { if (selected) assert.fail("unexpected navigation"); console.log({...info,reason:"redirect or failed navigation"}); continue; }
        const result = await worker.evaluate(async url=>{
          const start=performance.now();
          const r=await fetch(url,{credentials:"omit",redirect:"manual",cache:"no-store",referrerPolicy:"no-referrer",
            headers:{Accept:"text/html"},signal:AbortSignal.timeout(8000)});
          const reader=r.body?.getReader();
          const decoder=new TextDecoder();
          let bytes=0,html="";
          try {
            while(reader){
              const {value,done}=await reader.read();
              if(done) break;
              bytes+=value.length;
              if(bytes>2097152) throw Error("too_large");
              html+=decoder.decode(value,{stream:true});
            }
            return {html:html+decoder.decode(),status:r.status,bytes,ms:Math.round(performance.now()-start),same:r.url===url};
          } finally {await reader?.cancel()}
        },target).catch(e=>({reason:e.name}));
        const {html,...stats}=result;
        Object.assign(info,stats);
        if(stats.status===200 && stats.same){
          try {
            const rows=listAdapter(host) ? inspectSeriesHtml(html,url,"sample").entries.map(e=>e.url) :
              [...(host==="www.webtoons.com" ? html.split('id="_listUl"').at(-1).split("</ul>")[0] : html).matchAll(/href="([^"]*(?:\/viewer\?|\/chapters\/)[^"]*)"/g)].map(m=>new URL(m[1].replaceAll("&amp;","&"),url).href);
            info.rows=rows.length;
            info.equal=rows.length>0 && JSON.stringify(active)===JSON.stringify(rows);
          }catch(e){info.reason=e.message}
        }
        console.log(JSON.stringify(info));
        if (selected || (listAdapter(host) && stats.status === 200 && response?.ok())) assert.ok(info.equal);
        if (pass === 0 && url === urls[selected ? 0 : 2] && info.equal) {
          const scan = inspectSeriesHtml(html, url, "");
          const driver = await context.newPage();
          await driver.goto("chrome-extension://" + id + "/manifest.json");
          const ticket = await driver.evaluate(async ({ scan, url, host }) => {
            const { saveReadingVisit, readReadingSnapshot } = await import("/src/shared/yomichi-db.js");
            const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
            const { readShelf } = await import("/src/shared/yomichi-continue-db.js");
            const { controlWatch, finishWatch } = await import("/src/shared/yomichi-watch-db.js");
            const customSites = [{ host, url, name:host }];
            const { siteFeatures } = await chrome.storage.local.get("siteFeatures");
            siteFeatures[host].yomichi = true;
            await chrome.storage.local.set({customSites,siteFeatures});
            const anchor = scan.entries.find(e=>e.label==="Chapter 254") || scan.entries[2];
            const now = Date.now();
            await saveReadingVisit({readerUrl:anchor.url,chapterLabel:anchor.label,title:"Dandadan"},
              {startedAt:now-6500,lastReadAt:now});
            const snapshot = await readReadingSnapshot({overview:true});
            const groups = buildReadingIdentity(snapshot.rows,snapshot).groups;
            const key = scan.sourceKey = snapshot.rows[0].sourceSeriesKey;
            const access = {customSites,enabled:new Set([key]),enabledOrigins:new Set([scan.origin])};
            const item = async () => (await readShelf(groups))[0];
            const record = await controlWatch(await item(),key,"start",access);
            await finishWatch(groups[0],record,{scan,listUrl:url,status:"scanned"},access,false,{url});
            const ready = await item();
            const watch = ready.members[0].watch;
            if (!watch.seriesList || watch.automatic || watch.nextCheckAt) throw Error(watch.failure || "consent");
            await controlWatch(ready,key,"automatic",access);
            const {withHistory,result} = await import("/src/shared/yomichi-store.js");
            window.current = () => withHistory(["watches"],"readonly",db=>result(db.watches.get(key)));
            const current = await window.current();
            // Let the queue finish installing the real alarm before advancing it.
            const deadline = Date.now()+10000;
            while ((await chrome.alarms.get("yomichi.watch"))?.scheduledTime !== current.nextCheckAt) {
              if(Date.now()>deadline) throw Error("initial alarm missing");
              await new Promise(resolve=>setTimeout(resolve,100));
            }
            await withHistory(["watches"],"readwrite",db=>result(db.watches.put({...current,nextCheckAt:Date.now()-1})));
            await chrome.alarms.create("yomichi.watch",{when:Date.now()+250});
            return current.revision;
          },{scan,url,host});
          let watch;
          for(let n=0;n<40;n++){
            await driver.waitForTimeout(400);
            watch=await driver.evaluate(()=>window.current());
            if(watch.revision!==ticket) break;
          }
          assert.notEqual(watch.revision,ticket);
          assert.ok(!watch.failure && watch.automatic && watch.nextCheckAt>Date.now() && !watch.unseen);
          assert.equal(watch.nextToRead?.url,scan.entries[scan.entries.findIndex(e=>e.url===watch.chapterKey)-1]?.url);
          assert.equal(watch.latestVerified?.url,scan.entries[0].url);
          console.log("Alarm verified",watch.nextToRead?.label,watch.latestVerified.label);
          await driver.close();
        }
      }
    } finally {await context.close()}
  }
} finally {await rm(root,{recursive:true,force:true,maxRetries:5})}
