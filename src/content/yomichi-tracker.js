import { createArrival } from "./yomichi-arrival.js";
import { createSiteDetector } from "./yomichi-site.js";
import { chapterWords, learnedNumber } from "./yomichi-pattern.js";
import { isKnownComicHost } from "../shared/sites.js";
import { kiryuuChapterNumber } from "../shared/yomichi-routes.js";
import { MESSAGE } from "../shared/consts.js";
import { readingUrl, READING_DELAY_MS } from "../shared/yomichi-history.js";
import { extractChapterMetadata, isPlaceholderImageUrl, readChapterMetadataInputs } from "./chapter-downloader.js";
import { isReadingPage } from "./detect.js";

const MANGAFIRE = /(^|\.)mangafire\.to$/i;
const HEADER = "title, h1, .breadcrumb, .breadcrumbs, nav[aria-label*='breadcrumb' i]";
const MEDIA = "img, canvas";
const PLACEHOLDER = /^(?:untitled|loading[.\s…]*|please wait.*|just a moment.*|reader|manga(?:fire|dex)?|webtoons?|chapter|episode|home|search|error|not found|404)$/i;

// Keep volume and special labels out of the series title. The downloader's
// parser still supplies the series and any numbered chapter or episode.
function splitLabels(text, volumes, specials) {
  return text.replace(/\bvol(?:ume)?\.?\s*#?(\d+(?:\.\d+)?)\b\s*[-:–—]?/i, (_, volume) => {
    volumes.add(volume);
    return " ";
  }).replace(/(?:^|[\s:–—-])[(\[]?(special|extra|bonus|one[- ]shot|prologue|epilogue|side story)(?:\s*#?(\d+(?:\.\d+)?))?[)\]]?(?=\s*(?:$|\||–|—|-))/i,
    (_, kind, number) => {
      specials.add(kind[0].toUpperCase() + kind.slice(1).toLowerCase() + (number ? " " + number : ""));
      return "";
    }).replace(/[-:–—]\s*$/, "").trim();
}

export function resolveReadingChapter({ url, titleTag = "", h1Text = "", breadcrumbTexts = [] }, previous, pattern) {
  const readerUrl = readingUrl(url);
  if (!readerUrl || /^\[Koma Downloading\b/i.test(titleTag)) return null;
  const page = new URL(url);
  const host = page.hostname.replace(/^www\./, "");
  const kiryuu = kiryuuChapterNumber(page);
  if (!isKnownComicHost(host)) {
    titleTag = chapterWords(titleTag);
    h1Text = chapterWords(h1Text);
    // Some readers render both the series and the full chapter title in h1.
    const repeated = /^(.+?) - \1 - ((?:chapter|episode) \d+(?:\.\d+)?)$/i.exec(h1Text.trim());
    if (repeated && extractChapterMetadata({ titleTag }).title === repeated[1])
      h1Text = repeated[1] + " - " + repeated[2];
    breadcrumbTexts = breadcrumbTexts.map(chapterWords);
  }
  if (kiryuu) {
    const unwrap = text => text.trim().replace(/^Baca\s+(.+)\s+Bahasa Indonesia(?:\s*[-|]\s*Kiryuu(?: ID)?)?$/i, "$1");
    titleTag = unwrap(titleTag);
    h1Text = unwrap(h1Text);
  }
  const volumes = new Set(), specials = new Set();
  const clean = text => splitLabels(text
    .replace(/第\s*(\d+(?:\.\d+)?)\s*[話话章](?!\s*その)/, " Chapter $1 ")
    .replace(/(?:^|\s)(\d+(?:\.\d+)?)\s*화(?=\s|$)/, " Episode $1 "), volumes, specials);
  titleTag = clean(titleTag);
  h1Text = clean(h1Text);
  breadcrumbTexts = breadcrumbTexts.map(clean);
  if (volumes.size > 1 || specials.size > 1) return null;
  // A slug alone may be an opaque chapter ID. Require a real series name in
  // the document, then use the URL as an independent check on the number.
  const header = extractChapterMetadata({ titleTag, h1Text, breadcrumbTexts });
  const learned = learnedNumber(page, pattern);
  if ((kiryuu || learned) && !header.chapterLabel) return null;
  const fromUrl = kiryuu || learned ? { chapterLabel: "Chapter " + (kiryuu || learned) } : extractChapterMetadata({ url });
  const isPlaceholder = name => PLACEHOLDER.test(name) ||
    [host, host.split(".")[0]].includes(name.toLowerCase().replace(/^www\./, ""));
  const title = isPlaceholder(header.title) && breadcrumbTexts.length
    ? extractChapterMetadata({ breadcrumbTexts }).title : header.title;
  if (isPlaceholder(title) || title.length > 300) return null;
  const baseLabel = header.chapterLabel || fromUrl.chapterLabel;
  const [volume] = volumes, [special] = specials;
  const chapterLabel = [volume && "Vol. " + volume, baseLabel, special].filter(Boolean).join(" · ");
  if (!chapterLabel) return null;
  const number = label => Number(label.split(" ")[1].replace("-", "."));
  const heading = extractChapterMetadata({ h1Text });
  const documentTitle = extractChapterMetadata({ titleTag });
  if (heading.chapterLabel && documentTitle.chapterLabel &&
      !isPlaceholder(heading.title) && !isPlaceholder(documentTitle.title) &&
      heading.title.toLowerCase() !== documentTitle.title.toLowerCase()) return null;
  const sources = [fromUrl, heading, documentTitle,
    ...breadcrumbTexts.map(text => extractChapterMetadata({ titleTag: text }))];
  if (sources.some(item => item.chapterLabel && (!baseLabel || number(item.chapterLabel) !== number(baseLabel)))) return null;
  // MangaFire also uses /title/<series>/chapter/<opaque-id>. The old title
  // can remain visible long after the URL changes, even for a full dwell.
  if (!fromUrl.chapterLabel && previous && previous.readerUrl !== readerUrl &&
      previous.title === title && previous.chapterLabel === chapterLabel) return null;
  return { title, chapterLabel, readerUrl };
}

function isMangaFirePage(el) {
  const slot = el.closest(".reader-page[data-index]");
  const label = /^Page (\d+)$/i.exec(el.alt || "");
  if (!slot) return el.matches("img.reader-page__image") && Number(label?.[1]) > 0;
  const index = slot.getAttribute("data-index");
  return /^\d+$/.test(index) && (!label || Number(label[1]) === Number(index) + 1);
}

function sameChapter(a, b) {
  return a && b && a.readerUrl === b.readerUrl && a.title === b.title && a.chapterLabel === b.chapterLabel;
}

// Keep the same deadline across page turns. Recheck both before and after the
// asynchronous worker check, including when the same URL was reopened.
export function createReadingDwell(read, verify, onRead) {
  let pending = null;
  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }
  function update() {
    const chapter = read();
    if (sameChapter(chapter, pending?.chapter)) return;
    cancel();
    if (!chapter) return;
    const ticket = { chapter, startedAt: Date.now() };
    pending = ticket;
    ticket.timer = setTimeout(async () => {
      if (pending !== ticket) return;
      if (!sameChapter(chapter, read(true))) return update();
      ticket.visit = { startedAt: ticket.startedAt, lastReadAt: Date.now() };
      let outcome = false;
      try { outcome = await verify(ticket.visit); } catch { /* Extension context closed. */ }
      if (pending !== ticket) return;
      pending = null;
      if (!outcome) return;
      if (!sameChapter(chapter, read(true))) return update();
      onRead(chapter, outcome, ticket.visit.lastReadAt);
    }, READING_DELAY_MS);
  }
  function confirm(visit) {
    const sent = pending?.visit;
    if (!sent || sent.startedAt !== visit?.startedAt || sent.lastReadAt !== visit.lastReadAt) return null;
    return sameChapter(pending.chapter, read(true)) ? pending.chapter : null;
  }
  return { update, cancel, confirm };
}

export function createYomichiTracker({ isDownloading, position, theme }) {
  let listeners = null;
  let route = null;
  let confirmed = null;
  let lastSeen = null;
  let metadata;
  let skipped = false;
  let frame = 0;
  let intersections, mutations;
  const visible = new Set();
  const mangaFire = MANGAFIRE.test(location.hostname);

  function foreground() {
    return document.visibilityState === "visible" && !document.prerendering && document.hasFocus();
  }

  const site = createSiteDetector();
  const arrival = createArrival(() => !!listeners && foreground() && !skipped && !isDownloading() && !site.picking(), site);

  position?.onRestoreFailure?.(arrival.cancelSaved);

  function read(fresh = false) {
    if (!listeners || !foreground() || skipped || isDownloading() || route !== readingUrl(location.href)) return null;
    for (const el of visible) {
      if (mangaFire && !isMangaFirePage(el)) continue;
      if (el.tagName === "IMG" && isPlaceholderImageUrl(el.currentSrc || el.src)) continue;
      if (isReadingPage(el)) {
        if (fresh || metadata === undefined) {
          metadata = resolveReadingChapter(readChapterMetadataInputs(), lastSeen, site.pattern());
          if (metadata) lastSeen = metadata;
        }
        return metadata;
      }
    }
    return null;
  }

  const dwell = createReadingDwell(read, visit => chrome.runtime.sendMessage({
    target: "background", type: MESSAGE.YOMICHI_RECORD_READING, payload: visit,
  }), (chapter, reply, stamp) => {
    const outcome = reply.outcome ?? reply;
    if (outcome === "saved") position?.confirm(chapter, stamp);
    if (outcome === "ignored") skipped = true;
    else confirmed = { ...chapter, stamp, saveFailed: outcome === "failed" };
    disconnect();
    if (reply?.merged) position?.dismissOffer?.();
    if (outcome === "saved" && (reply.merged || reply.announce && !position?.hasNotice?.()))
      arrival.reader(chapter, reply.merged, theme?.());
  });

  function disconnect() {
    dwell.cancel();
    cancelAnimationFrame(frame);
    frame = 0;
    intersections?.disconnect();
    mutations?.disconnect();
    intersections = mutations = null;
    metadata = undefined;
    visible.clear();
    document.removeEventListener("load", imageLoaded, true);
  }

  function schedule() {
    if (!intersections || frame) return;
    // Allow IntersectionObserver to report a new slot when a virtual reader
    // replaces the visible page in the same frame.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (route !== readingUrl(location.href)) navigate();
        else dwell.update();
      });
    });
  }

  function imageLoaded(event) {
    if (visible.has(event.target)) schedule();
  }

  function observePages() {
    const observer = new IntersectionObserver(entries => {
      if (observer !== intersections) return;
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      schedule();
    }, { threshold: [0, 0.001] });
    intersections = observer;

    function visit(node, added) {
      if (node.nodeType !== Node.ELEMENT_NODE || node.closest(".mt-root, .mt-layer")) return;
      const track = el => {
        if (added) observer.observe(el);
        else {
          observer.unobserve(el);
          if (visible.delete(el)) schedule();
        }
      };
      if (node.matches(MEDIA)) track(node);
      else for (const el of node.querySelectorAll(MEDIA)) track(el);
      if (node.matches(HEADER) || node.querySelector(HEADER)) {
        metadata = undefined;
        schedule();
      }
    }

    // Discover only newly mounted subtrees after the initial pass. No scroll
    // listener, polling, image fetch or traversal of all pages on scroll.
    mutations = new MutationObserver(records => {
      for (const record of records) {
        const el = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
        if (!el || el.closest(".mt-root, .mt-layer")) continue;
        if (el.closest(HEADER)) {
          metadata = undefined;
          schedule();
        } else if (visible.has(el) || el.matches(".reader-page")) schedule();
        for (const node of record.removedNodes) visit(node, false);
        for (const node of record.addedNodes) visit(node, true);
      }
    });
    mutations.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["src", "srcset", "alt", "data-index", "hidden", "class", "style"],
    });
    document.addEventListener("load", imageLoaded, true);
    for (const el of document.querySelectorAll(MEDIA)) {
      if (!el.closest(".mt-root, .mt-layer")) observer.observe(el);
    }
  }

  function navigate() {
    if (!listeners) return;
    site.navigate();
    const next = readingUrl(location.href);
    position?.navigate(next, foreground());
    if (route !== next) {
      disconnect();
      route = next;
      confirmed = null;
      skipped = false;
      if (!route) lastSeen = null;
    }
    arrival.navigate();
    if (!foreground()) return disconnect();
    if (route && !confirmed && !skipped && !intersections) observePages();
  }

  function start() {
    if (listeners || chrome.extension?.inIncognitoContext || window.top !== window) return;
    listeners = new AbortController();
    const { signal } = listeners;
    site.start(signal);
    site.ready()?.then(() => {
      if (signal.aborted) return;
      metadata = undefined;
      schedule();
    });
    const pause = () => { disconnect(); position?.pause(); arrival.pause(); };
    window.addEventListener("click", event => {
      if (!event.isTrusted || !foreground() || isDownloading() ||
          event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
      if (site.picking()) return;
      const tab = event.target.closest?.('button, [role="tab"], summary, a[href^="#"]');
      if (event.target.closest?.('[role="tab"][data-key="chapters"], [aria-controls="chapter-list"]') ||
          (tab && (site.eligible(location.href) || location.hostname === "weebcentral.com") &&
            /^(?:(?:show|all|lihat|daftar|semua|load more)\s+)*(?:\d+\s+)?(?:chapters?|episodes?|bab|cap[ií]tulos?)\b/i.test(tab.textContent.trim())))
        arrival.recheck();
      if (!confirmed || confirmed.saveFailed) return;
      const link = event.target.closest?.("a[href]");
      if (!link || link.download || (link.target && link.target !== "_self") ||
          !link.matches('a[rel~=next], .next-chapter, .chapter-next, ._nextEpisode, .nav-next a.next_page, [data-next-chapter]') ||
          link.closest('.locked, [aria-disabled=true], [data-locked=true], .related, aside')) return;
      const to = readingUrl(link.href);
      if (!to || to === route || new URL(to).origin !== location.origin || readingUrl(location.href) !== route) return;
      void chrome.runtime.sendMessage({ target: "background", type: MESSAGE.YOMICHI_FOLLOW,
        payload: { from: route, to, stamp: confirmed.stamp } }).catch(() => {});
    }, { signal, capture: true, passive: true });
    window.addEventListener("blur", pause, { signal });
    window.addEventListener("pagehide", pause, { signal });
    window.addEventListener("focus", navigate, { signal });
    window.addEventListener("pageshow", navigate, { signal });
    document.addEventListener("visibilitychange", navigate, { signal });
    document.addEventListener("prerenderingchange", navigate, { signal });
    navigate();
  }

  function stop() {
    site.stop();
    arrival.reset();
    position?.stop();
    listeners?.abort();
    listeners = null;
    disconnect();
    route = null;
    confirmed = null;
    lastSeen = null;
    skipped = false;
  }

  function skipDownload() {
    site.cancel();
    arrival.reset();
    position?.stop();
    skipped = true;
    disconnect();
  }

  function current() {
    if (!confirmed || route !== readingUrl(location.href) ||
        !sameChapter(confirmed, resolveReadingChapter(readChapterMetadataInputs(), null, site.pattern()))) return null;
    const { title, chapterLabel } = confirmed;
    return { title, chapterLabel, ...(confirmed.saveFailed && { saveFailed: true }) };
  }

  async function teach(url, forget) {
    if (!listeners || skipped || isDownloading() || url !== location.href) return false;
    const started = await site.teach(url, forget, () => { arrival.reset(); navigate(); });
    if (started && !forget) arrival.pause();
    return started;
  }
  async function scan(url) {
    const session = listeners;
    await site.ready();
    if (!session || listeners !== session || location.href !== url || site.picking() || isDownloading())
      return { status: "unavailable" };
    return site.scan(url);
  }
  return { start, stop, navigate, skipDownload, current, scan, teach, changed: site.changed, confirm: dwell.confirm };
}
