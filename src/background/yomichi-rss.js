import { DomUtils, parseDocument } from "htmlparser2";
import { series, parseListEntry } from "../shared/yomichi-list.js";
import { adjacent, parseResumeLabel } from "../shared/yomichi-resume.js";

// Accept only the feed advertised by this series' unfiltered first page.
export function validFeed(feed, links) {
  if (!feed?.url || !feed.listUrl || !links.list(feed.listUrl)) return false;
  const list = new URL(feed.listUrl);
  return list.hostname === "www.webtoons.com" && list.pathname.endsWith("/list") &&
    list.searchParams.size === 1 && feed.url === list.href.replace("/list?", "/rss?");
}

export function readFeed(xml, feed, links, anchor) {
  if (!validFeed(feed, links) || !xml || xml.length > 524288 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return null;
  const children = (node, tag) => node?.children?.filter(n=>n.name === tag) || [];
  const one = (node, tag) => {
    const found = children(node, tag);
    return found.length === 1 ? found[0] : null;
  };
  const doc = parseDocument(xml,{xmlMode:true});
  const channel = one(one(doc,"rss"),"channel");
  const items = children(channel,"item");
  if (items.length < 2 || items.length > 50) return null;
  const page = new URL(feed.listUrl), adapter = series(page);
  const entries = [];
  let prior, priorId;
  for (const item of items) {
    const title = one(item,"title"), link = one(item,"link");
    if (!title || !link) return null;
    const raw = DomUtils.textContent(link).trim();
    const labelText = DomUtils.textContent(title).trim();
    const url = links.episode(raw);
    if (!url || /locked|fast pass|preview|premium/i.test(labelText)) return null;
    const entry = parseListEntry({raw:url, labelText},page,adapter);
    const id = new URL(url).searchParams.get("episode_no");
    const p = parseResumeLabel(entry?.label);
    if (!entry || entry.edition || !p.kind || p.special || !/^\d+$/.test(id) ||
        (prior && (!adjacent(p,prior) || BigInt(id) >= BigInt(priorId)))) return null;
    entries.push(entry);
    prior = p;
    priorId = id;
  }
  return entries.some(e=>e.url===anchor.url) ? entries : null;
}
