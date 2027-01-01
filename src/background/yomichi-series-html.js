import { Parser } from "htmlparser2";
import { hidden, inert, locked, DiscoveryError } from "./yomichi-discovery-list.js";
import { listOrder, MAX_ROWS, MAX_BYTES } from "../shared/yomichi-list.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { verifiedList } from "../shared/yomichi-scheduled.js";
import { inspectKiryuu } from "./yomichi-kiryuu.js";

const has = (attrs, cls) => attrs.class?.split(/\s+/).includes(cls);
const fail = () => { throw new DiscoveryError("changed_list"); };

export function inspectSeriesHtml(html, url, sourceKey) {
  const { origin, hostname } = new URL(url);
  if (hostname === "v8.kiryuu.to") return inspectKiryuu(html, url, sourceKey);
  const oni = hostname === "manga-oni.com";
  const entries = [], numbers = new Set(), urls = new Set();
  let depth = 0, ignored = 0, container = 0, list = 0, count = 0, row, chapter = 0, label = 0;
  function finish() {
    const entryUrl = readingUrl(row.raw);
    const parsed = (oni ? /^Cap[ií]tulo\s+(\d+(?:\.\d+)?)(?:\s+—\s+.*)?$/iu :
      /^Chapter\s+(\d+(?:\.\d+)?)(?:\s*:\s*.*|\s+\[END\])?$/i).exec(row.text.trim());
    const number = parsed?.[1];
    const anchor = { url: entryUrl, language: null, edition: null };
    if (!number || !verifiedList(url, { anchor, sourceKey }) || ![entryUrl,entryUrl+"/"].includes(row.raw) ||
        (oni ? row.declared !== number : !entryUrl.endsWith("/c"+number)) ||
        numbers.has(number) || urls.has(entryUrl) || entries.length >= MAX_ROWS) fail();
    numbers.add(number);
    urls.add(entryUrl);
    const special = !oni && /:\s*(?:special|extra|bonus)\b/i.test(row.text);
    entries.push({ ...anchor, label: "Chapter " + number + (special ? " Special" : "") });
    row = null;
  }
  new Parser({
    onopentag(name, attrs) {
      if (++depth > 256) fail();
      if (ignored) return;
      if (inert.has(name)) { ignored = depth; return; }
      if (name === "base") fail();
      if (name === "div" && has(attrs, oni ? "hachikuji" : "chapters")) {
        if (container) fail();
        container = depth;
      }
      if (!container) return;
      if (locked(attrs) || hidden(attrs) ||
          /\b(?:pagination|paginate|load-more)\b/i.test([attrs.class, attrs.id].join(" "))) fail();
      if (oni ? attrs.id === "c_list" : name === "tbody") {
        if (++count !== 1) fail();
        list = depth;
        return;
      }
      if (!list) return;
      if (depth === list + 1) {
        if (name !== (oni ? "a" : "tr")) fail();
        row = { text: "" };
      }
      if (!row) fail();
      if (!oni && has(attrs,"chapter")) chapter = depth;
      if (name === "a") {
        if (row.raw || !attrs.href || (!oni && !chapter)) fail();
        row.raw = attrs.href;
        if (!oni) label = depth;
      }
      if (oni && attrs["data-num"] !== undefined) {
        if (row.declared !== undefined) fail();
        row.declared = attrs["data-num"];
      }
      if (oni && has(attrs,"entry-title-h2")) {
        if (label || row.text) fail();
        label = depth;
      }
    },
    ontext(text) {
      if (label && !ignored) {
        row.text += text;
        if (row.text.length > 512) fail();
      }
    },
    onclosetag(name, implied) {
      if (depth === ignored) ignored = 0;
      if (depth === chapter) chapter = 0;
      if (depth === label) label = 0;
      if (list && depth === list + 1) {
        if (implied) fail();
        finish();
      }
      if (depth === list) {
        if (implied) fail();
        list = 0;
      }
      if (depth === container) container = 0;
      depth--;
    },
  }).end(html);
  if (count !== 1 || entries.length < 2 || listOrder(entries) !== "descending" ||
      new TextEncoder().encode(JSON.stringify(entries)).length > MAX_BYTES) fail();
  return { status:"scanned", generic:true, sourceKey, origin, order:"descending", complete:true, entries };
}
