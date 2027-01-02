import { kiryuuChapterNumber } from "./yomichi-routes.js";
import { listAdapter } from "./yomichi-capabilities.js";

// Only accept an observed, canonical list and an exact chapter of that slug.
export function verifiedList(url, plan) {
  const { anchor, sourceKey } = plan;
  if (typeof url !== "string" || !anchor?.url || anchor.language || anchor.edition ||
      !URL.canParse(url) || !URL.canParse(anchor.url)) return null;
  const page = new URL(url), reader = new URL(anchor.url);
  const adapter = listAdapter(page.host);
  if (!adapter || page.protocol !== "https:" || url !== page.origin + page.pathname ||
      reader.origin !== page.origin || anchor.url !== page.origin + reader.pathname) return null;
  if (adapter === "kiryuu") {
    if (!/^\/manga\/[\w-]+\/$/.test(page.pathname) || !anchor.url.startsWith(url) || !kiryuuChapterNumber(reader)) return null;
  } else if (adapter === "katana") {
    if (!/^\/manga\/[\w-]+\.\d+$/.test(page.pathname) || !anchor.url.startsWith(url + "/") ||
        !/^\/c\d+(?:\.\d+)?$/.test(anchor.url.slice(url.length))) return null;
  } else {
    const slug = /^\/manga\/([\w-]+)\/$/.exec(page.pathname)?.[1];
    if (!slug || /^\/lector\/([\w-]+)\/\d+$/.exec(reader.pathname)?.[1] !== slug) return null;
  }
  return { url, version: 1, sourceKey };
}
