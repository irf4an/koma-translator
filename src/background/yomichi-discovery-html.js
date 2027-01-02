import { readFeed, validFeed } from "./yomichi-rss.js";
import { verifiedList } from "../shared/yomichi-scheduled.js";
import { inspectSeriesHtml } from "./yomichi-series-html.js";
import { DiscoveryError, inspectDiscoveryPage } from "./yomichi-discovery-list.js";
import { MAX_BYTES as MAX_RESULT, MAX_ROWS } from "../shared/yomichi-list.js";
import { discoveryLinks } from "../shared/yomichi-discovery.js";
import { manhuaPlusReader } from "../shared/yomichi-routes.js";
import { inspectManhuaPlus } from "./yomichi-manhua.js";

const MAX_BYTES = 2 * 1024 * 1024;
const cooldowns = new Map();

export { DiscoveryError };
export const cooldownUntil = origin => cooldowns.get(origin) || 0;

// Share only an in-flight read of the same verified reader and anchor.
// Each caller owns its authorization checks and cancellation.
const reads = new Map();
export function manualReading() {
  return [...reads.values()].some(job => [...job.clients].some(c => !c.background));
}

export function sharedHtml(row, anchor, signal, check, background = false, list, feed) {
  const identity = JSON.stringify([row.readerUrl, row.chapterLabel, anchor, list, feed]);
  // Independent history dialogs keep separate cancellation and timeout budgets.
  const key = !background && reads.has(identity) && !reads.get(identity).background ? Symbol() : identity;
  let job = reads.get(key);
  if (!job) {
    job = { background, clients: new Set(), controller: new AbortController() };
    reads.set(key, job);
  }
  const client = { check, background };
  job.clients.add(client);
  const detach = () => {
    job.clients.delete(client);
    if (!job.clients.size) {
      job.controller.abort();
      if (reads.get(key) === job) reads.delete(key);
    }
  };
  signal.addEventListener("abort", detach, { once: true });
  job.promise ??= discoverHtml(row, anchor, job.controller.signal, async () => {
    for (const c of job.clients) {
      try { await c.check(); }
      catch (error) { c.error = error; job.clients.delete(c); }
    }
    if (!job.clients.size) throw new DiscoveryError("stale");
  }, list, feed);
  return job.promise.then(reply => {
    signal.throwIfAborted();
    if (client.error) throw client.error;
    return structuredClone(reply);
  }).finally(() => {
    signal.removeEventListener("abort", detach);
    detach();
  });
}

function postpone(origin, header) {
  const now = Date.now();
  const until = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  cooldowns.set(origin, Number.isFinite(until) && until > now ? until : now + 60000);
}

async function getHtml(url, signal, rss = false) {
  const origin = new URL(url).origin;
  if (cooldowns.get(origin) > Date.now()) throw new DiscoveryError("rate_limited");
  const response = await fetch(url, {
    method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    redirect: "manual", signal, headers: { Accept: rss ? "application/rss+xml, application/xml, text/xml" : "text/html" },
  });
  const stream = response.body?.getReader();
  try {
    if (response.type === "opaqueredirect" || response.redirected ||
        (response.status >= 300 && response.status < 400)) throw new DiscoveryError("redirect");
    if (response.status === 429) {
      postpone(origin, response.headers.get("Retry-After"));
      throw new DiscoveryError("rate_limited");
    }
    if (response.status === 401 || response.status === 403) throw new DiscoveryError("access_required");
    if (!response.ok || !stream) throw new DiscoveryError("http_error");
    if (!(rss ? /^(?:application\/(?:rss\+)?xml|text\/xml)\s*(;|$)/i : /^text\/html\s*(;|$)/i).test(response.headers.get("Content-Type"))) throw new DiscoveryError("not_html");
    // The fetch stream contains decoded bytes. Content-Length can describe
    // the compressed transfer or be absent altogether.
    const decoder = new TextDecoder();
    let size = 0, html = "";
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await stream.read();
      if (done) return html + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BYTES) throw new DiscoveryError("too_large");
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    void stream?.cancel().catch(() => {});
  }
}

export async function discoverHtml(row, anchor, signal, check, list, feed) {
  if (list) {
    const verified = verifiedList(list.url, { anchor, sourceKey: row.sourceSeriesKey });
    if (!verified || verified.sourceKey !== list.sourceKey || verified.version !== list.version)
      throw new DiscoveryError("invalid_target");
    await check();
    const html = await getHtml(list.url, signal);
    signal.throwIfAborted();
    return { status: "scanned", scan: inspectSeriesHtml(html, list.url, list.sourceKey) };
  }
  const reader = manhuaPlusReader(new URL(row.readerUrl));
  if (reader) {
    await check();
    signal.throwIfAborted();
    const html = await getHtml(reader, signal);
    signal.throwIfAborted();
    return inspectManhuaPlus(html, row);
  }
  const links = discoveryLinks(row);
  if (!links) throw new DiscoveryError("unsupported_site");
  let remaining = 3;
  async function read(url, reader = false) {
    if (!remaining || (reader ? url !== row.readerUrl : !links.list(url))) throw new DiscoveryError("invalid_target");
    remaining--;
    await check();
    signal.throwIfAborted();
    const html = await getHtml(url, signal);
    signal.throwIfAborted();
    return inspectDiscoveryPage(html, url, links, reader);
  }
  if (validFeed(feed, links) && anchor?.url === row.readerUrl) {
    await check();
    remaining--;
    let entries;
    try {
      entries = readFeed(await getHtml(feed.url, signal, true), feed, links, anchor);
    } catch (error) {
      if (!["http_error","not_html","too_large"].includes(error.message)) throw error;
    }
    // RSS can confirm a previously verified head cheaply. Never promote a new
    // release until the HTML list independently agrees and shows no locks.
    if (entries && entries[0].url === anchor.url && feed.tip === anchor.url &&
        Date.now() - feed.checkedAt < 86400000 && Date.now() >= feed.checkedAt) {
      return { status:"scanned", listUrl:feed.listUrl, scan:{ status:"scanned", entries:[entries[0]],
        complete:true, order:"descending", origin:new URL(feed.url).origin, sourceKey:row.sourceSeriesKey } };
    }
    if (entries) {
      const { scan, feedUrl } = await read(feed.listUrl);
      const i = entries.findIndex(e => e.url === anchor.url);
      if (!scan.hasLocks && !scan.skipped && !scan.dynamic && scan.order === "descending" &&
          feedUrl === feed.url && entries.slice(0,i+1).every((entry,n) =>
            scan.entries[n]?.url === entry.url && scan.entries[n].label === entry.label)) {
        return { status:"scanned", listUrl:feed.listUrl, feedUrl, scan:{ ...scan, sourceKey:row.sourceSeriesKey,
          entries:scan.entries.slice(0,i+1), complete:true, paginated:false } };
      }
      return { status:"assisted", reason:"feed_mismatch", forgetFeed:true };
    }
  }
  const { lists, next, hasLocks, lastAfter } = await read(row.readerUrl, true);
  if (hasLocks && row.readerUrl === anchor?.url) return { status: "locked", reason: "locked_navigation" };
  const primary = [...lists].filter(raw => {
    const params = new URL(raw).searchParams;
    return !params.has("sort") && !params.has("page");
  });
  const choices = primary.length ? primary : [...lists];
  if (choices.length !== 1) return { status: "assisted", reason: choices.length ? "multiple_lists" : "missing_list" };
  const [listUrl] = choices;
  let url = listUrl, size = 0, count = 0, selected;
  while (remaining) {
    const { scan, bytes, adjacent, feedUrl } = await read(url);
    count += scan.entries.length;
    size += bytes;
    if (count > MAX_ROWS || size > MAX_RESULT) throw new DiscoveryError("too_many_links");
    const found = scan.entries.some(item => item.url === anchor?.url);
    // Never stitch a pair across page boundaries. Keep the page containing
    // the exact anchor, or the first page for manual position selection.
    if (!selected || found) selected = { scan, listUrl: url, ...(feedUrl ? { feedUrl } : {}) };
    if (found || !anchor || adjacent.size !== 1 || scan.dynamic || scan.hasLocks || scan.skipped) break;
    [url] = adjacent;
  }
  const { scan } = selected;
  if (!scan.entries.length) return scan.hasLocks ? { status: "locked", listUrl } :
    { status: "assisted", listUrl, reason: "needs_rendered_list" };
  scan.sourceKey = row.sourceSeriesKey;
  const firstPage = new URL(selected.listUrl).searchParams;
  const navigation = next.size === 1 ? { from: row.readerUrl, to: [...next][0] } :
    lastAfter && !firstPage.has("page") && !firstPage.has("sort") ? { from: row.readerUrl, lastAfter } : null;
  if (next.size > 1 && row.readerUrl === anchor?.url) {
    return { status: "incomplete", listUrl, reason: "conflicting_navigation" };
  }
  return { status: "scanned", ...selected, navigation };
}
