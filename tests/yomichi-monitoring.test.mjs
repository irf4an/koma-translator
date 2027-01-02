import assert from "node:assert/strict";
import { inspectSeriesHtml } from "../src/background/yomichi-series-html.js";
import { discoverHtml } from "../src/background/yomichi-discovery-html.js";
import { readFeed } from "../src/background/yomichi-rss.js";
import { monitoringSupport } from "../src/shared/yomichi-capabilities.js";
import { readingRecord, readingUrl } from "../src/shared/yomichi-history.js";
import { visitEnd } from "../src/shared/yomichi-matches.js";
import { discoveryLinks } from "../src/shared/yomichi-discovery.js";
import { chooseContinuation, RESULT_AGE } from "../src/shared/yomichi-continue.js";
import { verifiedList } from "../src/shared/yomichi-scheduled.js";
import { resolveWatch, watchEvidence, evaluateWatch } from "../src/shared/yomichi-watch.js";

for (const host of ["mangakatana.com","manga-oni.com","v8.kiryuu.to","www.webtoons.com"])
  assert.equal(monitoringSupport(host),"automatic");
assert.equal(monitoringSupport("mangakatana.com.fake"),"unknown");
assert.equal(monitoringSupport("manhuaplus.com"),"neighbor");
assert.equal(monitoringSupport("mangafire.to"),"visit");

for (const oni of [false,true]) {
  const host = oni ? "manga-oni.com" : "mangakatana.com";
  const origin = "https://" + host;
  const list = origin + (oni ? "/manga/story/" : "/manga/story.100");
  const href = n => oni ? origin + "/lector/story/" + (100000 + n*10) : list + "/c" + n;
  const item = n => oni ?
    '<a href="' + href(n) + '/"><span data-num="' + n + '"></span><h3 class="entry-title-h2">Capítulo ' + n + ' — Título</h3></a>' :
    '<tr><td><div class="chapter"><a href="' + href(n) + '">Chapter ' + n + '</a></div></td></tr>';
  const html = ns => oni ? '<div class="hachikuji"><div id="c_list">' + ns.map(item).join("") + '</div></div>' :
    '<div class="chapters"><table><tbody>' + ns.map(item).join("") + '</tbody></table></div>';
  const row = readingRecord({title:"Story",chapterLabel:"Chapter 254",readerUrl:href(254)},1);
  const key = row.sourceSeriesKey;
  const snapshot = {rows:[row],works:[],matches:[]};
  const opts = {snapshot,sourceKey:key,enabled:new Set([key]),enabledOrigins:new Set([origin]),customSites:[{host}]};
  const manual = resolveWatch({...opts,members:[{row}]});
  assert.equal(manual.capability.automatic,false);
  const seriesList = verifiedList(list,manual.plan);
  assert.ok(seriesList);
  for (const bad of [list+"?lang=en",list+"#x",list.replace("story","other"),list.replace("https:","http:")])
    assert.equal(verifiedList(bad,manual.plan),null);
  const watch = resolveWatch({...opts,members:[{row,watch:{seriesList}}]});
  assert.ok(watch.capability.automatic);
  const parse = s => inspectSeriesHtml(s,list,key);
  const body = html([257,256,255,254,19.5]);
  assert.equal(parse(item(900)+body).entries.length,5);
  for (const bad of [body+body,body.replace("</div>",'<div class="pagination"></div></div>'),html([257,257]),html([255,256]),body.replace("story","other"),
    body.replace("<a ","<a hidden "),body.replace("<a ",'<a class="locked" '),
    body.replace(oni ? 'data-num="257"' : "Chapter 257",oni ? 'data-num="259"' : "Chapter 259")])
    assert.throws(()=>parse(bad),/changed_list/);
  let gets = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url,list);
    assert.equal(options.credentials,"omit");
    return new Response(++gets===1 ? html([256,255,254]) : body,{headers:{"Content-Type":"text/html"}});
  };
  let previous;
  for (const now of [1,2,3]) {
    const reply = await discoverHtml(row,watch.plan.anchor,AbortSignal.timeout(8000),async()=>{},seriesList);
    assert.equal(watchEvidence(snapshot,watch,{...reply,listUrl:list+"?filter=x"},now).reason,"changed_list");
    const evidence = watchEvidence(snapshot,watch,{...reply,listUrl:list},now);
    const decision = evaluateWatch({watch,evidence,previous,now});
    assert.equal(decision.next?.label,"Chapter 255",decision.reason);
    assert.equal(decision.notifyEligible,now===2);
    previous = decision.nextBaseline;
  }
  assert.equal(gets,3);
}

const base = "https://www.webtoons.com/en/fantasy/story/";
const episode = n => base+"ep-"+n+"/viewer?title_no=95&episode_no="+n;
const row = readingRecord({readerUrl:episode(2),title:"Story",chapterLabel:"Episode 2"},1);
const anchor = visitEnd(row);
const feed = {url:base+"rss?title_no=95",listUrl:base+"list?title_no=95",tip:row.chapterKey,checkedAt:Date.now()};
const xml = ns => "<rss><channel>"+ns.map(n=>"<item><title><![CDATA[Ep. "+n+"]]></title><link>"+
  episode(n).replace("&","&amp;")+"</link></item>").join("")+"</channel></rss>";
const links = discoveryLinks(row);
for (const invalid of [xml([3,3,2]), xml([5,2]), xml([3,2]).replace("95","96"),
  xml([3,2]).replace("Ep. 3","Locked Ep. 3"),xml([5,4]),"<rss/>"])
  assert.equal(readFeed(invalid,feed,links,anchor),null);
let requests = [], numbers = [2,1];
globalThis.fetch = async url => {
  requests.push(url);
  if (url===feed.url) return new Response(xml(numbers),{headers:{"Content-Type":"application/rss+xml"}});
  assert.equal(url,feed.listUrl);
  return new Response('<a href="'+feed.url+'">RSS</a><ul id="_listUl">'+[3,2,1].map(n=>
    '<li><a href="'+episode(n)+'"><span class="subj">Ep. '+n+'</span></a></li>').join("")+
    '</ul><div class="pagination"></div>',{headers:{"Content-Type":"text/html"}});
};
const check = () => discoverHtml(row,anchor,AbortSignal.timeout(8000),async()=>{},null,feed);
assert.equal((await check()).scan.entries[0].url,anchor.url);
assert.deepEqual(requests,[feed.url]);
numbers=[3,2,1];
assert.equal((await check()).scan.entries[0].url,readingUrl(episode(3)));
assert.deepEqual(requests,[feed.url,feed.url,feed.listUrl]);

const [a,b] = ["a","b"].map(site=>readingRecord({title:"Story",chapterLabel:"Chapter 1",
  readerUrl:"https://"+site+".example/read/story/en/chapter-1"},1));
const peer = {primarySource:false,scope:"test",groupId:"group",sourceKey:b.sourceSeriesKey,
  anchorKey:a.sourceSeriesKey,chapterKey:a.chapterKey,verifiedAnchor:b.chapterKey,lastSuccess:10,
  language:"en",edition:null,nextToRead:{url:b.chapterKey.replace("-1","-2"),label:"Chapter 2"}};
const choose = (changes={},now=11,access=true) => chooseContinuation([
  {row:a,state:{selectedWork:"work"},watch:{primarySource:true,groupId:"group",failure:"offline"}},
  {row:b,watch:{...peer,...changes}}],"work",[{ends:[visitEnd(a),visitEnd(b)]}],
  new Set([a.sourceSeriesKey,access && b.sourceSeriesKey]),now);
assert.equal(choose().hint.sourceKey,b.sourceSeriesKey);
assert.equal(choose().action,"open");
for (const invalid of [{groupId:"other"},{paused:true},{conflict:true},{failure:"offline"},{language:"id"},{edition:"other"},
  {verifiedAnchor:a.chapterKey},{chapterKey:b.chapterKey},{nextToRead:{url:a.chapterKey}}])
  assert.ok(!choose(invalid).fallback);
assert.ok(!choose({},11,false).fallback);
assert.ok(!choose({},10+RESULT_AGE).fallback);
console.log("PASS verified series, release deduplication, RSS checks, linked fallback and support levels");
