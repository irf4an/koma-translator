import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const profile = await mkdtemp(join(tmpdir(), "koma-test-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--remote-debugging-port=0", "--user-data-dir="+profile, "--no-first-run","--no-default-browser-check","about:blank"],{windowsHide:true});
const watchdog = setTimeout(() => chrome.kill(), 50000);
try {
  const endpoint = await new Promise((resolve,reject)=>{
    chrome.on("error",reject);
    chrome.stderr.on("data",buf=>{
      const url = buf.toString().match(/DevTools listening on (ws:\/\/\S+)/);
      if(url) resolve(url[1]);
    });
  });
  // Playwright's default focus emulation makes even inactive tabs report visible.
  const browser = await chromium.connectOverCDP(endpoint,{noDefaults:true,timeout:6000});
  const context = browser.contexts()[0];
  const worker = context.pages()[0] || await context.newPage();
  worker.on("console", msg=>console.log(msg.text().slice(0,90)));
  worker.on("pageerror", err=>console.error(err.message));
  const front = await context.newPage();
  await front.bringToFront();
  // Local fixture only. No requests reach MangaFire or a translation provider.
  await worker.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/src/") && path.endsWith(".js")) {
      return route.fulfill({path:"."+path,contentType:"text/javascript"});
    }
    return route.fulfill({contentType:"text/html",body:"<main></main>"});
  });
  await worker.goto("https://mangafire.to/title/fixture/chapter/test");
  assert.equal(await worker.evaluate(()=>document.visibilityState),"hidden");
  const result = await worker.evaluate(async () => {
    window.chrome.runtime = {sendMessage(message, reply) {
      const {type, payload} = message;
      console.log(type);
      if (type === MESSAGE.FETCH_IMAGE) return reply({ok:true,dataUrl});
      if (type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
        saved.push([payload.pageIndex, document.visibilityState]);
        return reply({ok:true,chapter:{completedPages:saved.length}});
      }
      if (type === MESSAGE.OFFSCREEN_OCR) return reply({ok:true,result:{bubbles:[]}});
      reply({ok:true});
    }};
    window.chrome.i18n = {getUILanguage:()=>"en"};
    const { MESSAGE } = await import("/src/shared/consts.js");
    const { createChapterDownloader } = await import("/src/content/chapter-downloader.js");
    const { enableHiddenReaderFrames } = await import("/src/background/batch-downloader.js");
    const canvas=document.createElement("canvas");
    canvas.width=400;
    canvas.height=600;
    const dataUrl=canvas.toDataURL();
    const saved=[];
    const main=document.querySelector("main");
    for(let n=1;n<=4;n++) {
      const button=document.createElement("button");
      button.className="reader-progress__segment";
      button.setAttribute("aria-label","Page "+n+" of 4");
      button.onclick=()=>requestAnimationFrame(()=>{
        const img=new Image();
        img.className="reader-page__image";
        img.alt="Page "+n;
        img.dataset.src="https://example.test/"+n+".jpg";
        main.replaceChildren(img);
      });
      document.body.append(button);
    }
    enableHiddenReaderFrames();
    Object.defineProperty(document.fonts,"ready",{value:new Promise(()=>{})});
    const downloader=createChapterDownloader({
      getSettings:async()=>({fromLang:"en",toLang:"id"}),getOverlays:()=>new Map(),
      getInFlightPromises:()=>new Map(),getChapterContext:()=>[],setChapterContext:()=>{},
      loadImageElement:src=>new Promise((resolve,reject)=>{
        const img=new Image();
        img.onload=()=>resolve(img);
        img.onerror=reject;
        img.src=src;
      }),
      isRateLimitError:()=>false,onStateChange:()=>{},
    });
    for(const mode of ["translated","original"]) {
      main.replaceChildren();
      if(mode==="original") {
        // Long strip keeps empty slots. Clicking a segment alone doesn't mount an image.
        main.style.cssText="height:300px;overflow:auto";
        const buttons=[...document.querySelectorAll(".reader-progress__segment")];
        buttons.forEach((button,index)=>{
          button.onclick=null;
          const slot=document.createElement("div");
          slot.className="reader-page";
          slot.dataset.index=index;
          slot.style.height="300px";
          main.append(slot);
        });
        main.onscroll=()=>{
          const index=Math.round(main.scrollTop/300);
          const img=new Image();
          img.className="reader-page__image";
          img.alt="Page "+(index+1);
          img.dataset.src="https://example.test/"+(index+1)+".jpg";
          main.children[index].replaceChildren(img);
        };
      }
      const res=await downloader.startDownload({mode,silentUnload:true,resume:true,
        onProgress:p=>console.log(mode,p.phase,p.completedPages)});
      if(!res.ok) throw new Error(res.error);
    }
    return saved;
  });
  assert.deepEqual(result,Array.from({length:8},(_,i)=>[i%4,"hidden"]));
  console.log("PASS translated and original, 8 page saves, worker hidden throughout");
  await browser.close();
} finally {
  clearTimeout(watchdog);
  chrome.kill();
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
