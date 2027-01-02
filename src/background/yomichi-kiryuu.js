import { Parser } from "htmlparser2";
import { hidden, inert, locked, DiscoveryError } from "./yomichi-discovery-list.js";
import { series, parseListEntry, listOrder, MAX_ROWS, MAX_BYTES } from "../shared/yomichi-list.js";
import { kiryuuChapterNumber } from "../shared/yomichi-routes.js";

export function inspectKiryuu(html, url, sourceKey) {
  const page = new URL(url), adapter = series(page);
  const entries = [], positions = new Set(), ids = new Set();
  let advertised;
  let depth = 0, ignore = 0, list = 0, count = 0, row, link = 0, span = 0;
  const fail = () => { throw new DiscoveryError("changed_list"); };
  new Parser({
    onopentag(name, attrs) {
      if (++depth > 256) fail();
      if (ignore) return;
      if (inert.has(name)) { ignore = depth; return; }
      if (attrs.id === "chapter-list") {
        if (++count !== 1 || name !== "div") fail();
        list = depth;
      }
      if (!list) return;
      // The collapsed Chapters panel is outside the list. Thumbnail wrappers
      // can clip images and inactive controls without hiding a chapter.
      if (locked(attrs) || ((depth <= list + 2 || span || (name === "span" && !row?.text)) && hidden(attrs))) fail();
      if (depth === list + 1) {
        const number = attrs["data-chapter-number"];
        if (name !== "div" || !/^\d{1,7}(?:\.\d{1,5})?$/.test(number) ||
            positions.has(number) || entries.length >= MAX_ROWS) fail();
        positions.add(number);
        row = { number, text: "" };
      }
      if (name === "a") {
        if (!row || row.raw || !attrs.href || depth !== list + 2) fail();
        row.raw = attrs.href;
        link = depth;
      }
      if (link && name === "span" && !span && !row.text) span = depth;
    },
    ontext(text) {
      if (!ignore && !count) {
        const size = /Chapters\s*\((\d+)\)/.exec(text);
        if (size) advertised = Number(size[1]);
      }
      if (!ignore && span) {
        row.text += text;
        if (row.text.length > 100) fail();
      }
    },
    onclosetag(name, implied) {
      if (ignore === depth) ignore = 0;
      if (depth === span) span = 0;
      if (depth === link) link = 0;
      if (list && depth === list + 1) {
        if (implied || !row.raw?.startsWith(url) || /[?#]/.test(row.raw) ||
            row.text.trim() !== "Chapter " + row.number) fail();
        const entry = parseListEntry({ raw: row.raw, labelText: row.text }, page, adapter);
        if (!entry || entry.language || entry.edition || kiryuuChapterNumber(new URL(entry.url)) !== row.number) fail();
        const id = entry.url.split(".").at(-1);
        if (ids.has(id)) fail();
        ids.add(id);
        entries.push(entry);
        row = null;
      }
      if (depth === list) {
        if (implied) fail();
        list = 0;
      }
      depth--;
    },
  }).end(html);
  if (count !== 1 || advertised !== entries.length || entries.length < 2 || listOrder(entries) !== "descending" ||
      new TextEncoder().encode(JSON.stringify(entries)).length > MAX_BYTES) fail();
  return { status: "scanned", generic: true, sourceKey, origin: page.origin,
    order: "descending", complete: true, entries };
}
