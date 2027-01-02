import { t } from "../shared/i18n.js";
import { endSample, sameEnd } from "./yomichi-end.js";
import { MESSAGE } from "../shared/consts.js";
import { readingRecord, readingUrl } from "../shared/yomichi-history.js";
import { samplePosition, positionUpdate, restorePosition, POSITION_STABLE_MS } from "../shared/yomichi-position.js";
import { resolveReadingChapter } from "./yomichi-tracker.js";
import { readChapterMetadataInputs, isPlaceholderImageUrl } from "./chapter-downloader.js";

const slotSelector = ".reader-page[data-index]";
const stripSelector = "#_imageList img[data-image-id], #_imageList img[data-image-index]";
const ready = img => !!img?.isConnected && img.complete && img.naturalWidth > 80 && img.naturalHeight > 80 &&
  !isPlaceholderImageUrl(img.currentSrc || img.src);
const imageId = img => img.dataset.imageId || img.dataset.imageIndex;

function container(el) {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement;
}

// Hit testing stays bounded during reading. Only a restore looks up a remote
// slot in the mounted DOM. Never ask the downloader to materialize pages.
function measure(fire, target) {
  const selector = fire ? slotSelector : stripSelector;
  let anchor;
  for (const y of [0.35, 0.5, 0.7]) {
    anchor = document.elementsFromPoint(innerWidth / 2, innerHeight * y)
      .map(node => node.closest(selector)).find(Boolean);
    if (anchor) break;
  }
  if (!anchor) return null;
  const root = container(anchor);
  const box = root === document.scrollingElement ? { top: 0, bottom: innerHeight } : root.getBoundingClientRect();
  const top = Math.max(0, box.top);
  const view = { left: 0, width: innerWidth, top, height: Math.min(innerHeight, box.bottom) - top };
  if (view.height <= 0) return null;
  if (fire) {
    const slot = node => {
      const img = node.querySelector("img.reader-page__image");
      const label = /^Page (\d+)$/i.exec(img?.alt || "");
      return { index: /^\d+$/.test(node.dataset.index) ? Number(node.dataset.index) : -1,
        labelPage: label ? Number(label[1]) : null, ready: ready(img) };
    };
    const active = slot(anchor);
    if (!active.ready || active.index < 0 || (active.labelPage && active.labelPage !== active.index + 1)) return null;
    const nodes = target ? [...document.querySelectorAll(selector)].filter(n => n.dataset.index === String(target.page - 1)) : [anchor];
    const segment = document.querySelector('button.reader-progress__segment[aria-label^="Page 1 of "]');
    const count = /^Page 1 of (\d+)$/.exec(segment?.getAttribute("aria-label") || "")?.[1];
    const total = count ? Number(count) : null;
    const slots = nodes.map(slot);
    // A virtualized placeholder is usable only if its numbered control agrees.
    const control = target && total && document.querySelector(
      'button.reader-progress__segment[aria-label="Page ' + target.page + ' of ' + total + '"]');
    if (control && !control.disabled && !slots.length) slots.push({ index: target.page - 1, ready: true });
    if (control && !control.disabled && slots.length === 1 && !nodes[0]?.querySelector("img")) slots[0].ready = true;
    return { kind: "page", adapter: "fire", version: 1, stable: true, activePage: active.index + 1, total, slots, anchor, view,
      move() {
        if (control && !control.disabled) control.click();
        else if (nodes[0]?.getBoundingClientRect().height) nodes[0].scrollIntoView({ block: "start", behavior: "instant" });
      } };
  }
  const nodes = target ? [...document.querySelectorAll(stripSelector)].filter(img => imageId(img) === target.imageId)
    : [anchor, anchor.previousElementSibling, anchor.nextElementSibling].filter(img => img?.matches(stripSelector));
  const images = nodes.map(img => {
    const { top, left, width, height } = img.getBoundingClientRect();
    return { id: imageId(img), top, left, width, height, ready: ready(img) && container(img) === root };
  });
  return { kind: "strip", adapter: "webtoon", version: 1, stable: true, view, images, anchor,
    scrollTop: root.scrollTop, maxScrollTop: root.scrollHeight - root.clientHeight,
    move(value) { root.scrollTo({ top: value, behavior: "instant" }); } };
}

export function createPositionTracker(busy) {
  const fire = /(^|\.)mangafire\.to$/i.test(location.hostname);
  const web = /(^|\.)webtoons\.com$/i.test(location.hostname);
  let route, run, savedAt, attempted, interacted, retry, onNotice, lastWrite = 0;
  const active = state => state === run && !!state && document.hasFocus() && !document.hidden &&
    !busy() && readingUrl(location.href) === route;
  const metadata = () => resolveReadingChapter(readChapterMetadataInputs());
  function pause() {
    run?.controller.abort();
    run?.notice?.remove();
    if (run?.frame) cancelAnimationFrame(run.frame);
    clearTimeout(run?.save);
    clearTimeout(run?.endTimer);
    clearTimeout(run?.restore);
    clearTimeout(run?.loadTimer);
    run = null;
  }
  function stop() {
    pause();
    route = savedAt = null;
    retry = null;
    attempted = interacted = false;
    lastWrite = 0;
  }
  function send(state, extra = {}) {
    return chrome.runtime.sendMessage({ target: "background", type: MESSAGE.YOMICHI_POSITION,
      payload: { url: route, session: state.session, ...extra } }).catch(() => null);
  }
  function verify({ session, writing, request, position, end }) {
    if (request === "check" || request === "resume") {
      if (!route || busy() || document.hidden || readingUrl(location.href) !== route ||
          !position || position.chapterKey !== route) return false;
      const visit = readingRecord(metadata(), 1);
      const layout = measure(fire, position);
      if (!layout || restorePosition({ visit, position, layout, rawUrl: location.href, mode: "manual",
        siteRestored: fire ? layout.activePage !== 1 : layout.scrollTop > 2 }).action !== "restore") return false;
      if (request === "resume") {
        // The popup can hold focus. Re-read the worker state once focus returns.
        retry = { observedAt: position.observedAt, until: Date.now() + 3000 };
        pause();
        if (document.hasFocus()) navigate(route, true);
      }
      return true;
    }
    if (!active(run) || session !== run.session || (writing && !savedAt)) return null;
    if (writing && metadata()?.readerUrl !== route) return null;
    if (end && (!run.candidate || !sameEnd(run.candidate, sampleEnd()) ||
        performance.now() - run.candidate.since < 2000)) return null;
    return { savedAt };
  }
  function confirm(chapter, stamp) {
    if (chapter.readerUrl !== route) return;
    savedAt = stamp;
    if (run) schedule(run);
  }
  function sampleEnd() {
    const layout = measure(fire);
    return layout && endSample(layout, ready);
  }
  function watchEnd(state) {
    const sample = sampleEnd();
    if (!sample || sample.index < sample.total - 1) {
      state.previous = null;
      return;
    }
    if (sample.index === sample.total - 1) {
      state.previous = { total: sample.total, input: state.input };
      return;
    }
    if (!sample.end || state.previous?.total !== sample.total ||
        state.input === state.previous.input || state.position?.reachedEnd) return;
    state.candidate = { ...sample, since: performance.now() };
    state.endTimer = setTimeout(async () => {
      if (!active(state) || state.writing || !sameEnd(state.candidate, sampleEnd())) return;
      const visit = readingRecord(metadata(), savedAt);
      if (visit?.chapterKey !== route) return;
      const point = samplePosition(visit, measure(fire));
      if (!point) return;
      point.observedAt = Date.now();
      state.writing = true;
      const saved = await send(state, { point, revision: state.revision, end: true });
      state.writing = false;
      if (!active(state) || !saved?.saved) return;
      if (state.candidate) clearTimeout(state.save);
      state.position = { ...point, reachedEnd: true };
      state.revision++;
      state.previous = null;
      lastWrite = Date.now();
    }, 2010);
  }
  function schedule(state) {
    if (!savedAt || !state.loaded || !active(state) || (state.forgotten && !interacted)) return;
    clearTimeout(state.save);
    clearTimeout(state.endTimer);
    state.candidate = null;
    if (state.endEnabled && state.input) {
      state.endTimer = setTimeout(() => {
        if (active(state)) watchEnd(state);
      }, POSITION_STABLE_MS);
    }
    const since = Date.now();
    state.save = setTimeout(async () => {
      if (!active(state)) return;
      if (state.writing) return schedule(state);
      const visit = readingRecord(metadata(), savedAt);
      if (visit?.chapterKey !== route) return;
      const layout = measure(fire);
      const point = positionUpdate({ visit, layout, previous: state.position, observedAt: Date.now(),
        stableSince: since, visitSaved: true, session: state.session, activeSession: run.session,
        revision: state.revision, expectedRevision: state.revision, cause: interacted ? "reader" : "initial" });
      if (!point) return;
      state.writing = true;
      const result = await send(state, { point, revision: state.revision });
      state.writing = false;
      if (!active(state)) return;
      if (result?.saved) {
        state.position = point;
        state.revision++;
        lastWrite = Date.now();
      } else {
        const fresh = await send(state);
        if (!active(state) || !fresh) return;
        state.position = fresh.position;
        state.forgotten = !fresh.position && !!fresh.revision;
        state.revision = fresh.revision;
        interacted = false;
      }
    }, Math.max(POSITION_STABLE_MS, lastWrite + 5000 - since));
  }
  function dismissOffer() {
    if (run?.offer) {
      run.notice.remove();
      run.offer = false;
    }
  }
  function offerResume(state, position) {
    const host = state.notice = document.createElement("div");
    host.className = "koma-yomichi-resume";
    state.offer = true;
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial!important;position:fixed!important;inset:auto 16px 18px auto!important;
        z-index:2147483646!important;max-width:calc(100vw - 32px)!important}
      div{display:flex;background:#fffdf6;border:2px solid #201e19;border-radius:12px;box-shadow:3px 3px #201e19}
      button{background:none;border:0;color:#201e19;font:600 14px system-ui;padding:12px;cursor:pointer}
      button:focus-visible{outline:3px solid #386ae8;outline-offset:-4px}`;
    const panel = document.createElement("div");
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Yomichi");
    const resume = document.createElement("button"), close = document.createElement("button");
    resume.textContent = position.kind === "page" ? t("shelfResumePage") + " " + position.page : t("positionResume");
    close.textContent = "×";
    close.setAttribute("aria-label", t("arrivalDismiss"));
    close.onclick = dismissOffer;
    resume.onclick = event => {
      if (!event.isTrusted || !active(state) || !state.offer || interacted) return;
      dismissOffer();
      // Reuse the popup path, including a fresh worker read before moving.
      verify({ request: "resume", position });
    };
    panel.append(resume, close);
    root.append(style, panel);
    onNotice?.();
    document.body.append(host);
  }
  function unavailable(state, info) {
    if (info.offer) return;
    if (info.mode !== "manual" || !active(state) || interacted || state.notice) return;
    const notice = state.notice = document.createElement("div");
    notice.setAttribute("role", "status");
    notice.textContent = t("shelfRestoreFailed");
    notice.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
      "font:14px system-ui;padding:10px 16px;border-radius:8px;color:white;background:#242427;pointer-events:none";
    onNotice?.();
    document.body.append(notice);
    setTimeout(() => notice.remove(), 4500);
  }
  function attempt(state, info) {
    if (!active(state) || interacted || attempted) return;
    if (info.offer && state.scrolled) return;
    if (Date.now() > state.deadline) return unavailable(state, info);
    const chapter = metadata();
    const position = info.position;
    const layout = measure(fire, position);
    if (!layout || chapter?.readerUrl !== route || (fire && !layout.slots.some(slot => slot.ready)) ||
        (!fire && !layout.images.some(img => img.ready))) {
      state.restore = setTimeout(() => attempt(state, info), 300);
      return;
    }
    attempted = true;
    if (chapter.title !== info.visit.title || chapter.chapterLabel !== info.visit.chapterLabel) return unavailable(state, info);
    const decision = restorePosition({ ...info, rawUrl: location.href, layout,
      siteRestored: fire ? layout.activePage !== 1 : layout.scrollTop > 2 });
    if (decision.action === "restore" && info.offer) return offerResume(state, position);
    if (decision.action === "restore") layout.move(decision.scrollTop);
    else if (decision.action === "chapter" && decision.reason !== "already_there") unavailable(state, info);
  }
  function navigate(next, foreground) {
    if (!fire && !web) return;
    if (next !== route) { stop(); route = next; }
    if (!next || !foreground || busy() || (fire && !/^\/(read\/|title\/[^/]+\/chapter\/)/.test(location.pathname))) return pause();
    if (run || (web && !/\/viewer\/?$/.test(location.pathname))) return;
    const state = run = { controller: new AbortController(), session: crypto.randomUUID(), deadline: Date.now() + 4500 };
    const pending = retry;
    retry = null;
    if (pending && pending.until > Date.now()) attempted = interacted = false;
    const options = { signal: state.controller.signal, capture: true, passive: true };
    function input(event) {
      if (state.offer && event.key === "Escape") return dismissOffer();
      if (state.offer && event.composedPath().includes(state.notice)) return;
      if (!event.isTrusted || event.type === "keydown" && !/^(Arrow\w+|PageUp|PageDown|Home|End| )$/.test(event.key)) return;
      dismissOffer();
      interacted = true;
      state.input = (state.input || 0) + 1;
      schedule(state);
    }
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(type, input, options);
    window.addEventListener("scroll", () => {
      dismissOffer();
      state.scrolled = true;
      if (!state.frame && savedAt && state.loaded) state.frame = requestAnimationFrame(() => {
        state.frame = null;
        schedule(state);
      });
    }, options);
    async function loadPosition(retryOnce) {
      const info = await send(state);
      if (!active(state)) return;
      // The initial request may race activation of a new Chrome tab.
      // Recheck once, with the same document, session and access checks.
      if (!info) {
        if (retryOnce) state.loadTimer = setTimeout(() => {
          if (active(state)) void loadPosition(false);
        }, 350);
        return;
      }
      state.loaded = true;
      state.endEnabled = info.endEnabled;
      if (savedAt && info.visit?.lastReadAt > savedAt) {
        // Another tab revisited this exact edition. Require fresh input here.
        savedAt = info.visit.lastReadAt;
        interacted = false;
        attempted = true;
      }
      state.position = info.position;
      state.revision = info.revision ?? 0;
      if (state.revision && !state.position) {
        state.forgotten = true;
        interacted = false;
      }
      if (pending) {
        if (pending.until > Date.now() && info.position?.observedAt === pending.observedAt) {
          attempt(state, { ...info, mode: "manual" });
        } else attempted = true;
      } else if (info.longBreak && info.position && info.mode === "auto" && !info.autoEnabled) {
        state.restore = setTimeout(() => attempt(state, { ...info, mode: "manual", offer: true }), 350);
      } else if (info.position && (info.mode === "manual" || info.autoEnabled && info.mode === "auto")) {
        state.restore = setTimeout(() => attempt(state, info), 350);
      } else attempted = true;
      schedule(state);
    }
    void loadPosition(true);
  }
  return { navigate, pause, stop, confirm, verify, dismissOffer,
    onRestoreFailure: handler => { onNotice = handler; },
    hasNotice: () => !!run?.notice?.isConnected };

}
