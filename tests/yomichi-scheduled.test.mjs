import assert from "node:assert/strict";
import { inspectKiryuu } from "../src/background/yomichi-kiryuu.js";
import { verifiedList } from "../src/shared/yomichi-scheduled.js";
import { readingRecord } from "../src/shared/yomichi-history.js";
import { evaluateWatch, watchEvidence } from "../src/shared/yomichi-watch.js";
import { discoverHtml } from "../src/background/yomichi-discovery-html.js";

const url = "https://v8.kiryuu.to/manga/dandadan/";
const ids = {257:854913,256:853048,255:849781,254:845692,1.1:147610};
const href = n => url + "chapter-" + n + "." + ids[n] + "/";
const row = readingRecord({ readerUrl: href(254), chapterLabel: "Chapter 254", title: "Dandadan" }, 1);
const snapshot = { rows:[row], matches:[], works:[] };
const plan = { readerUrl:row.readerUrl, chapterKey:row.chapterKey, sourceKey:row.sourceSeriesKey,
  anchor:{url:row.readerUrl,language:null,edition:null,label:row.chapterLabel} };
const list = verifiedList(url,plan);
assert.ok(list);
for(const bad of [url+"?utm_source=test",url+"#x",url.replace("https","http"),url.replace("dandadan","other"),
  url.replace("v8","user@v8"),url.replace("v8","v9"),url.replace("v8.kiryuu.to","weebcentral.com")])
  assert.equal(verifiedList(bad,plan),null);
const watch = {scope:"fixture",plan,capability:{mode:"kiryuu",automatic:true,list}};
const item = n => '<div data-chapter-number="'+n+'"><a href="'+href(n)+'"><span>Chapter '+n+'</span></a></div>';
const html = numbers => item(1.1)+'<section hidden>Chapters ('+numbers.length+')<div id="chapter-list">'+numbers.map(item).join("")+'</div></section>';
const sample = html([257,256,255,254,1.1]);
const parse = body => inspectKiryuu(body,url,row.sourceSeriesKey);
assert.equal(parse(sample).entries.at(-1).label,"Chapter 1.1");
for(const body of [html([256,257,255]),html([257,256,256]),sample+sample,sample.replace("Chapters (5)","Chapters (6)"),sample.replace("Chapter 257","Chapter 256"),
  sample.replace("854913","853048"),sample.replace("chapter-257","chapter-255"),sample.replace(href(257),href(257)+"?lang=en"),
  sample.replace(href(257),href(257).replace("dandadan","other")),sample.replace('data-chapter-number="257"','hidden data-chapter-number="257"'),
  sample.replace("Chapter 257","Chapter 257 Special"),sample.replace("Chapter 257",'<b class="locked">Chapter 257</b>'),
  sample.slice(0,-20)]) assert.throws(()=>parse(body));
let calls=0;
globalThis.fetch=async (target,options)=>{
  assert.equal(target,url);
  assert.equal(options.credentials,"omit");
  assert.equal(options.redirect,"manual");
  return new Response(++calls===1 ? html([256,255,254]) : sample,{headers:{"Content-Type":"text/html"}});
};
async function check(now,previous) {
  const reply=await discoverHtml(row,plan.anchor,AbortSignal.timeout(8000),async()=>{},list);
  const evidence=watchEvidence(snapshot,watch,reply,now);
  return evaluateWatch({watch,previous,evidence,now});
}
await assert.rejects(discoverHtml(row,plan.anchor,AbortSignal.timeout(8000),async()=>{},
  {...list,url:"https://weebcentral.com/series/other"}),/invalid_target/);
assert.equal(calls,0);
const first=await check(1);
assert.equal(first.notifyEligible,false);
assert.equal(first.latestVerified?.label,"Chapter 256",first.reason);
const next=await check(2,first.nextBaseline);
assert.equal(next.next.label,"Chapter 255");
assert.equal(next.latestVerified.label,"Chapter 257");
assert.equal(next.notifyEligible,true);
assert.equal((await check(3,next.nextBaseline)).notifyEligible,false);
assert.equal(calls,3);
console.log("PASS Kiryuu bounded list, locked/changed rows, baseline, 255 vs 257, deduplication");
