import { thumbnail } from "../shared/yomichi-thumbnail.js";

// Only nominate images the series document itself identifies as its artwork.
// No chapter images, speculative URLs, catalogue searches or page mutations.
export function coverCandidate(doc, page, title) {
  const url = new URL(page);
  if (url.protocol !== "https:" || url.username || url.password ||
      /\/(?:chapters?|read|reader|viewer|episode|lector)(?:\/|[-_.]?\d)/i.test(url.pathname)) return;
  const clean = text => (typeof text === "string" ? text : "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase().replace(/\s+[·•]$/, "");
  const name = clean(title);
  if (!name || ![...doc.querySelectorAll("h1")].some(h => clean(h.textContent) === name)) return;
  const host = url.hostname.replace(/^www\./, "");
  const metadata = new Set();
  function add(raw) {
    if (typeof raw !== "string" || !raw || !URL.canParse(raw, page)) return;
    metadata.add(new URL(raw, page).href);
  }
  for (const meta of doc.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"]')) add(meta.content);
  const native = ["mangafire.to", "weebcentral.com", "comix.li", "v8.kiryuu.to"].includes(host);
  const scripts = native ? [] : doc.querySelectorAll('script[type="application/ld+json"]');
  for (let i = 0; i < Math.min(4, scripts.length); i++) {
    const script = scripts[i];
    const text = script.textContent;
    if (text.length > 65536) continue;
    try {
      const data = JSON.parse(text);
      for (const item of [data["@graph"] || data].flat().slice(0, 40)) {
        if (clean(item?.name) !== name) continue;
        for (const image of [item.image].flat()) add(image?.url || image?.contentUrl || image);
      }
    } catch { /* Ignore malformed metadata. */ }
  }
  const candidates = new Map();
  const images = doc.images;
  const limit = Math.min(120, images.length);
  for (let i = 0; i < limit; i++) {
    const img = images[i];
    if (img.closest("nav,footer,aside .related,.recommendations,.similar,.related," +
        "#chapter-list,.chapter-list,[data-chapter-number],a[href*='/chapter'],.reader-area,#readerarea")) continue;
    const src = img.currentSrc || img.src;
    if (!src || !URL.canParse(src)) continue;
    const image = new URL(src);
    if (image.protocol !== "https:" || image.username || image.password || image.hash ||
        /(?:logo|placeholder|banner|favicon|avatar|\/(?:pages?|chapter[s]?|panel[s]?)\/|\.svg$)/i.test(image.pathname)) continue;
    const alt = clean(img.alt);
    const labelled = alt === name || alt === name + " cover" || alt === "cover of " + name;
    if (alt && !labelled && alt !== "[cover]" && alt !== "cover") continue;
    const poster = img.closest(".poster,.cover,.series-cover,.manga-cover,.hero__poster,.portada,[itemprop=image]");
    if (host === "mangafire.to") {
      if (!labelled || !img.closest(".hero__poster,.poster,.manga-poster")) continue;
    } else if (host === "weebcentral.com") {
      const id = /^\/series\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1];
      if (!id || !labelled || !image.pathname.includes("/" + id + ".")) continue;
    } else if (host === "comix.li") {
      if (!labelled || !poster || image.origin !== url.origin || !image.pathname.startsWith("/images/covers/")) continue;
    } else if (host === "v8.kiryuu.to") {
      if (!labelled || !metadata.has(src) || image.origin !== url.origin || !image.pathname.startsWith("/wp-content/uploads/")) continue;
    } else if (!(metadata.has(src) && (labelled || poster || alt === "[cover]")) && !(labelled && poster)) continue;
    if (img.complete && !img.currentSrc) continue;
    if (img.complete && (img.naturalWidth < 100 || img.naturalHeight <= img.naturalWidth ||
        img.naturalHeight > 2 * img.naturalWidth)) continue;
    if (!candidates.has(src) || img.complete) candidates.set(src, img);
  }
  if (candidates.size !== 1) return;
  const [src, img] = candidates.entries().next().value;
  // Kiryuu may leave the portrait lazy after decoding the same backdrop.
  if (!img.complete && host === "v8.kiryuu.to") {
    for (let i = 0; i < limit; i++) {
      const copy = images[i];
      if (copy.currentSrc === src && copy.complete && copy.naturalWidth >= 100 &&
          copy.naturalHeight > copy.naturalWidth && copy.naturalHeight <= 2 * copy.naturalWidth &&
          !copy.closest("#chapter-list,[data-chapter-number]")) return { src, img: copy };
    }
  }
  return { src, img };
}

export async function seriesCover(doc, page, title) {
  let match = coverCandidate(doc, page, title);
  if (!match) return;
  if (!match.img.complete) {
    // Arrival may stop probing after showing a match. Wait only on the
    // nominated element, without starting a request or blocking the hint.
    const pending = match.img;
    await new Promise(resolve => {
      function done() {
        clearTimeout(timer);
        pending.removeEventListener("load", done);
        pending.removeEventListener("error", done);
        resolve();
      }
      const timer = setTimeout(done, 6500);
      pending.addEventListener("load", done);
      pending.addEventListener("error", done);
    });
    const ready = coverCandidate(doc, page, title);
    if (!ready?.img.complete || ready.src !== match.src) return;
    match = ready;
  }
  const { src, img } = match;
  if (new URL(src).origin !== new URL(page).origin && !img.crossOrigin) return { remote: src };
  const blob = await thumbnail(img, img.naturalWidth, img.naturalHeight);
  if (!blob || blob.type !== "image/webp" || blob.size > 65536 || (img.currentSrc || img.src) !== src) return;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { encoded: btoa(String.fromCharCode(...bytes)) };
}
