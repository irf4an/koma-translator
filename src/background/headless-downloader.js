import { timed, mergeProfile } from "../shared/batch-profile.js";
// Headless zero-tab chapter downloader orchestrator for the MV3 service worker.
// Fetches chapter image lists without opening any visible tab, processes each page inside
// the Offscreen Document (OCR + Translate + Inpaint + WebP render), saves directly into
// IndexedDB, and signals fallbackToTab when a site requires live JS/canvas/DRM rendering.
import { PREFERENCE_KEY } from "../shared/consts.js";
import { readerSourceLang } from "../shared/sites.js";
import {
  base64ToBlob,
  buildChapterStorageId,
  normalizeChapterMode,
} from "../shared/chapter-db.js";
import { normalizeSeriesKey } from "../reader/series.js";
import {
  extractMangaDexImageUrls,
  getDirectApiPlan,
  isChallengeHtml,
} from "../shared/headless-chapter-parser.js";

const DOWNLOAD_PACE_LOCAL_MS = 120;
const DOWNLOAD_PACE_LLM_MS = 350;
const PAGE_MAX_RETRIES = 2;
const LOCAL_PIPELINE_CONCURRENCY = 2;

function abortError() {
  return new DOMException("aborted", "AbortError");
}

function isRateLimitError(error) {
  const msg = String(error?.message || error || "");
  return /\b429\b|rate[\s-]*limit|quota/i.test(msg);
}

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function raceWithAbort(promise, signal) {
  if (!promise) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (val) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function parseDataUrl(dataUrl) {
  const raw = String(dataUrl || "");
  const match = /^data:([^;,]+)?;base64,(.+)$/i.exec(raw);
  if (!match) return null;
  const mimeType = String(match[1] || "image/png").trim().toLowerCase() || "image/png";
  return { mimeType, base64: match[2] };
}

async function extractOriginalMetaAndCover(pageBlob, needCover = false) {
  if (typeof createImageBitmap !== "function") {
    return { width: 0, height: 0, coverBlob: null };
  }
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(pageBlob);
    const width = bitmap.width || 0;
    const height = bitmap.height || 0;
    let coverBlob = null;
    if (needCover && width > 1 && height > 1 && typeof OffscreenCanvas === "function") {
      const outW = Math.min(360, width);
      const cropH = height > width * 2.2 ? Math.round(width * 1.5) : height;
      const outH = Math.max(1, Math.round(cropH * (outW / width)));
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, width, cropH, 0, 0, outW, outH);
      coverBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
    }
    return { width, height, coverBlob };
  } catch {
    return { width: 0, height: 0, coverBlob: null };
  } finally {
    bitmap?.close?.();
  }
}

export function createHeadlessChapterRunner({
  fetchHtml,
  fetchJson,
  fetchImageAsDataUrl,
  parseChapterHtml,
  processOffscreenPage,
  prepareOffscreenPage,
  dropOffscreenPage,
  getSettings,
  getSavedPageIndices,
  saveChapterStart,
  saveChapterPage,
  finalizeChapter,
  deleteChapter,
  saveSeriesMeta,
  fetchOfficialMangaCoverBlob,
  sleepFn = sleepWithAbort,
}) {
  async function discoverPageUrls(chapterUrl, signal) {
    const plan = getDirectApiPlan(chapterUrl);

    // 1. MangaDex official JSON API.
    if (plan?.kind === "mangadex") {
      try {
        const json = await raceWithAbort(fetchJson(plan.apiUrl, signal), signal);
        const urls = extractMangaDexImageUrls(json);
        if (urls.length >= 1) {
          return { ok: true, pageUrls: urls, referer: plan.referer };
        }
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
        // Fall through to HTML/tab fallback if MangaDex API is unreachable.
      }
    }

    // 2. WeebCentral direct HTMX images fragment endpoint.
    if (plan?.kind === "weebcentral_htmx") {
      try {
        const fragHtml = await raceWithAbort(
          fetchHtml(plan.htmxUrl, { referer: plan.referer, htmx: true, signal }),
          signal,
        );
        if (fragHtml && !isChallengeHtml(fragHtml)) {
          const parsed = await raceWithAbort(parseChapterHtml(fragHtml, plan.htmxUrl), signal);
          if (Array.isArray(parsed?.pageUrls) && parsed.pageUrls.length >= 1) {
            return { ok: true, pageUrls: parsed.pageUrls, referer: plan.referer };
          }
        }
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
        // Fall through to full chapter HTML probe.
      }
    }

    // 3. Generic chapter HTML fetch + Offscreen DOMParser extraction.
    let html = "";
    try {
      html = await raceWithAbort(fetchHtml(chapterUrl, { referer: chapterUrl, signal }), signal);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) throw err;
      return { ok: false, fallbackToTab: true };
    }
    if (!html || isChallengeHtml(html)) {
      return { ok: false, fallbackToTab: true };
    }

    const parsed = await raceWithAbort(parseChapterHtml(html, chapterUrl), signal);
    if (Array.isArray(parsed?.pageUrls) && parsed.pageUrls.length >= 2) {
      return { ok: true, pageUrls: parsed.pageUrls, referer: chapterUrl };
    }

    // Follow discovered HTMX image fragment URLs (generalized for HTMX-based readers).
    const htmxUrls = Array.isArray(parsed?.htmxUrls) ? parsed.htmxUrls.slice(0, 3) : [];
    for (const htmxUrl of htmxUrls) {
      if (signal?.aborted) throw abortError();
      try {
        const fragHtml = await raceWithAbort(
          fetchHtml(htmxUrl, { referer: chapterUrl, htmx: true, signal }),
          signal,
        );
        if (!fragHtml || isChallengeHtml(fragHtml)) continue;
        const fragParsed = await raceWithAbort(parseChapterHtml(fragHtml, htmxUrl), signal);
        if (Array.isArray(fragParsed?.pageUrls) && fragParsed.pageUrls.length >= 2) {
          return { ok: true, pageUrls: fragParsed.pageUrls, referer: chapterUrl };
        }
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
      }
    }

    if (Array.isArray(parsed?.pageUrls) && parsed.pageUrls.length === 1 && parsed.fromReaderContainer) {
      return { ok: true, pageUrls: parsed.pageUrls, referer: chapterUrl };
    }

    return { ok: false, fallbackToTab: true };
  }

  async function runChapter(options) {
    const { job, item, mode, signal, expectedPageCount = 0, resumeManifest, onProgress = () => {} } = options;
    if (signal?.aborted) return { ok: false, aborted: true };

    const readerHost = new URL(item.url).hostname;
    const liveReader = /(^|\.)mangafire\.to$/i.test(readerHost);
    if (liveReader && expectedPageCount) return { ok: false, fallbackToTab: true };
    const cached = expectedPageCount > 0 && Array.isArray(resumeManifest?.pageUrls) &&
      resumeManifest.pageUrls.length === expectedPageCount &&
      resumeManifest.pageUrls.every((url) => /^https?:\/\//i.test(url)) &&
      new Set(resumeManifest.pageUrls).size === expectedPageCount;
    const discovery = cached ? { ...resumeManifest, ok: true } : await discoverPageUrls(item.url, signal);
    if (!discovery.ok) {
      return { ok: false, fallbackToTab: true };
    }

    const profile = job?.profile ?? {};
    const resolvedMode = normalizeChapterMode(mode ?? job?.mode);
    const isOriginal = resolvedMode === "original";
    const pageUrls = discovery.pageUrls;
    const totalPages = pageUrls.length;
    if (totalPages < expectedPageCount) return { ok: false, fallbackToTab: true };
    const settings = isOriginal ? null : { ...await getSettings() };
    if (settings) settings[PREFERENCE_KEY.FROM_LANG] = readerSourceLang(settings[PREFERENCE_KEY.FROM_LANG], readerHost);
    if (settings && job.toLang) settings[PREFERENCE_KEY.TO_LANG] = job.toLang;
    const fromLang = isOriginal ? "" : settings?.[PREFERENCE_KEY.FROM_LANG] || "auto";
    const toLang = isOriginal ? "" : settings?.[PREFERENCE_KEY.TO_LANG] || "en";
    const chapterId = buildChapterStorageId(item.id || item.url, resolvedMode, toLang);
    const useLlm = !isOriginal && (settings?.[PREFERENCE_KEY.ENGINE_MODE] || "local") === "byok";
    const siteHost = job.siteHost || (() => {
      try {
        return new URL(item.url).hostname.toLowerCase();
      } catch {
        return "";
      }
    })();

    let savedIndices = [];
    try {
      savedIndices = (await getSavedPageIndices(chapterId)) || [];
    } catch {
      savedIndices = [];
    }
    const savedSet = new Set(savedIndices.filter((idx) => Number.isInteger(idx) && idx >= 0));
    const missingIndices = [];
    for (let i = 0; i < totalPages; i += 1) {
      if (!savedSet.has(i)) missingIndices.push(i);
    }

    let savedCount = savedSet.size;
    await saveChapterStart({
      resumeManifest: { pageUrls, referer: discovery.referer || item.url },
      id: chapterId,
      mode: resolvedMode,
      title: job.seriesTitle || "Untitled",
      chapterLabel: item.label || "",
      siteHost,
      sourceUrl: item.url,
      fromLang,
      toLang,
      pageCount: totalPages,
    });

    onProgress({
      phase: "downloading",
      completedPages: savedCount,
      pageCount: totalPages,
    });

    const seriesKey = normalizeSeriesKey({ title: job.seriesTitle || "Untitled", siteHost });
    const officialCoverPromise = missingIndices.includes(0) && typeof fetchOfficialMangaCoverBlob === "function"
      ? fetchOfficialMangaCoverBlob(job.seriesTitle || "", {
          pageCoverUrl: job.seriesCoverUrl || "",
          sourceUrl: job.seriesUrl || item.url,
        })
          .then(async (hit) => {
            if (seriesKey && hit?.meta && typeof saveSeriesMeta === "function") {
              await saveSeriesMeta(seriesKey, hit.meta).catch(() => {});
            }
            return hit?.blob || null;
          })
          .catch(() => null)
      : null;

    let chapterContext = [];
    const chapterAbort = new AbortController();
    const runSignal = chapterAbort.signal;
    const onParentAbort = () => chapterAbort.abort();
    signal?.addEventListener("abort", onParentAbort, { once: true });
    if (signal?.aborted) chapterAbort.abort();

    // Keep CDN requests and cooldowns serial even when processing overlaps.
    let imageQueue = Promise.resolve();
    let firstImage = true;
    const fetchPageDataUrl = (pageUrl, pageIndex, timings = profile) => {
      imageQueue = imageQueue.then(async () => {
        if (!firstImage) await timed(timings, "pace", () => sleepFn(DOWNLOAD_PACE_LOCAL_MS, runSignal));
        firstImage = false;
        for (let attempt = 0; ; attempt += 1) {
          if (runSignal.aborted) throw abortError();
          try {
            return await timed(timings, "image", () =>
              raceWithAbort(fetchImageAsDataUrl(pageUrl, discovery.referer || item.url, runSignal), runSignal));
          } catch (err) {
            if (err?.name === "AbortError" || runSignal.aborted) throw err;
            if (attempt >= PAGE_MAX_RETRIES || (cached && !isRateLimitError(err))) {
              const failure = new Error(`Page ${pageIndex + 1}/${totalPages}: ${err.message || err}`);
              failure.fallbackToTab = true;
              throw failure;
            }
            await timed(timings, "retry", () => sleepFn((isRateLimitError(err) ? 3000 : 1000) * 2 ** attempt, runSignal));
          }
        }
      });
      return imageQueue;
    };

    // BYOK has a single foreground translator. Only the next missing image
    // may enter the normal CDN queue while that translator is busy.
    let ahead;
    const drop = async ticket => {
      if (!ticket) return;
      try {
        const cleanup = dropOffscreenPage(ticket);
        if (runSignal.aborted) await cleanup;
        else await raceWithAbort(cleanup, runSignal);
      } catch { /* The offscreen document closed or this chapter was cancelled. */ }
    };
    const stopPreparation = async entry => {
      if (!entry?.ticket) return;
      const ticket = entry.ticket;
      entry.ticket = null;
      await drop(ticket);
    };
    const prefetch = pos => {
      const pageIndex = missingIndices[pos];
      if (pageIndex == null || runSignal.aborted) return;
      const url = pageUrls[pageIndex];
      if (!/^https?:\/\//i.test(url)) return;
      const timings = {};
      const ticket = prepareOffscreenPage && dropOffscreenPage ? { id: crypto.randomUUID(), pageIndex } : null;
      const entry = { pageIndex, url, ticket, timings };
      profile.headlessPrefetch = (profile.headlessPrefetch || 0) + 1;
      // Observe rejections immediately, but surface a CDN failure only at
      // its own position, after the previous page is durably saved.
      entry.image = fetchPageDataUrl(url, pageIndex, timings).then(
        dataUrl => ({ dataUrl }), error => ({ error }),
      );
      entry.ready = entry.image.then(async ({ dataUrl }) => {
        if (!dataUrl || !entry.ticket || runSignal.aborted || pageUrls[pageIndex] !== url) return false;
        profile.headlessOcrStarted = (profile.headlessOcrStarted || 0) + 1;
        const result = await prepareOffscreenPage({ ticket, dataUrl });
        return !!result?.ok;
      }).catch(() => false);
      return entry;
    };

    const take = async pageIndex => {
      const entry = ahead;
      const image = await timed(profile, "headlessImageWait", () => raceWithAbort(entry.image, runSignal));
      profile.headlessImageWork = (profile.headlessImageWork || 0) + (entry.timings.image || 0);
      profile.headlessImageRetry = (profile.headlessImageRetry || 0) + (entry.timings.retry || 0);
      if (image.error) throw image.error;
      const ready = entry.ticket && await timed(profile, "headlessOcrWait", () => raceWithAbort(entry.ready, runSignal));
      if (runSignal.aborted) throw abortError();
      const matches = entry.pageIndex === pageIndex && entry.url === pageUrls[pageIndex];
      if (matches && entry.ticket && !ready) {
        profile.headlessOcrFallbacks = (profile.headlessOcrFallbacks || 0) + 1;
      }
      if (!matches || !ready) await stopPreparation(entry);
      ahead = null;
      if (!matches || entry.url !== pageUrls[pageIndex]) return {};
      profile.headlessHits = (profile.headlessHits || 0) + 1;
      return { dataUrl: image.dataUrl, preparedTicket: entry.ticket };
    };

    let lastSave = Promise.resolve();
    const runSinglePage = async (pos) => {
      if (runSignal.aborted) throw abortError();
      const pageIndex = missingIndices[pos];
      // Two Google workers may finish out of order. Hold the second save
      // until its predecessor commits, bounding the lead to one page.
      const previousSave = lastSave;
      let releaseSave;
      if (!useLlm && !isOriginal) lastSave = new Promise(resolve => { releaseSave = resolve; });
      const cachedPage = ahead ? await take(pageIndex) : {};
      const pageUrl = pageUrls[pageIndex];
      const dataUrl = cachedPage.dataUrl ?? await fetchPageDataUrl(pageUrl, pageIndex);
      let preparedTicket = cachedPage.preparedTicket;
      if (useLlm) ahead = prefetch(pos + 1);

      let pageResult = null;
      let pageBlob = null;
      let pageWidth = 0;
      let pageHeight = 0;
      let fallbackCoverBlob = null;
      let pageErr = null;
      const pageStartedAt = Date.now();
      for (let attempt = 0; attempt <= PAGE_MAX_RETRIES; attempt += 1) {
        try {
          if (runSignal.aborted) throw abortError();

          if (isOriginal) {
            const parsed = parseDataUrl(dataUrl);
            if (!parsed) {
              throw new Error("Original image fetch returned invalid data URL");
            }
            pageBlob = base64ToBlob(parsed.base64, parsed.mimeType);
            const meta = await extractOriginalMetaAndCover(pageBlob, pageIndex === 0);
            pageWidth = meta.width;
            pageHeight = meta.height;
            fallbackCoverBlob = meta.coverBlob;
            pageResult = { usedTranslate: false, nextContext: [] };
          } else {
            const process = ticket => raceWithAbort(processOffscreenPage({
              ...(ticket ? { preparedTicket: ticket } : { dataUrl }),
              ...(ahead?.ticket && { nextTicket: ahead.ticket }),
              pageIndex,
              ...(useLlm && job.jobId && { batchTrace: { jobId: job.jobId, pageIndex } }),
              needFallbackCover: pageIndex === 0,
              settings,
              previousContext: useLlm ? chapterContext : [],
              mode: resolvedMode,
            }, runSignal), runSignal);
            let processed = await process(preparedTicket);
            // Lost offscreen document or expired ticket. No translation was
            // issued, so use the retained bytes without spending a retry.
            if (preparedTicket && processed?.preparationMiss) {
              profile.headlessOcrFallbacks = (profile.headlessOcrFallbacks || 0) + 1;
              await drop(preparedTicket);
              runSignal.throwIfAborted();
              preparedTicket = null;
              processed = await process(null);
            }
            if (!processed?.ok || !processed.blobBase64) {
              throw new Error(processed?.error || "Headless page render failed");
            }
            mergeProfile(profile, processed.profile);
            if (preparedTicket) profile.headlessOcrUsed = (profile.headlessOcrUsed || 0) + 1;
            pageResult = processed;
            pageBlob = base64ToBlob(processed.blobBase64, processed.mimeType || "image/webp");
            pageWidth = processed.width;
            pageHeight = processed.height;
            if (pageIndex === 0 && processed.coverBase64) {
              fallbackCoverBlob = base64ToBlob(
                processed.coverBase64,
                processed.coverMimeType || "image/webp",
              );
            }
          }
          pageErr = null;
          break;
        } catch (err) {
          if (err?.name === "AbortError" || runSignal.aborted) {
            if (preparedTicket) void drop(preparedTicket);
            throw err;
          }
          if (preparedTicket) await drop(preparedTicket);
          preparedTicket = null;
          if (ahead) await stopPreparation(ahead);
          pageErr = err;
          if (attempt >= PAGE_MAX_RETRIES) break;
          const waitMs = isRateLimitError(err)
            ? 3000 * (attempt + 1)
            : 1000 * (attempt + 1);
          await timed(profile, "retry", () => sleepFn(waitMs, runSignal));
        }
      }

      if (pageErr || !pageResult || !pageBlob) {
        throw new Error(
          `Page ${pageIndex + 1}/${totalPages}: ${String(pageErr?.message || pageErr || "Failed")}`,
        );
      }

      if (useLlm && Array.isArray(pageResult.nextContext) && pageResult.nextContext.length) {
        chapterContext = [...chapterContext, ...pageResult.nextContext].slice(-6);
      }

      let coverBlob = null;
      if (pageIndex === 0) {
        const officialBlob = officialCoverPromise
          ? await raceWithAbort(officialCoverPromise, runSignal).catch((err) => {
              if (err?.name === "AbortError") throw err;
              return null;
            })
          : null;
        if (officialBlob) {
          coverBlob = officialBlob;
        } else if (fallbackCoverBlob) {
          coverBlob = fallbackCoverBlob;
        }
      }

      if (releaseSave) await raceWithAbort(previousSave, runSignal);
      if (runSignal.aborted) throw abortError();
      const chapterRec = await timed(profile, "save", () => saveChapterPage({
        chapterId,
        pageIndex,
        sourceUrl: pageUrl,
        width: pageWidth,
        height: pageHeight,
        blob: pageBlob,
        coverBlob,
      }));

      profile.headlessPages = (profile.headlessPages || 0) + 1;
      releaseSave?.();
      savedCount = Math.max(savedCount + 1, Number(chapterRec?.completedPages) || 0);
      onProgress({
        phase: "downloading",
        completedPages: savedCount,
        pageCount: totalPages,
        includeStats: true,
      });

      return {
        usedTranslate: !isOriginal && pageResult.usedTranslate !== false,
        elapsedMs: Date.now() - pageStartedAt,
      };
    };

    try {
      if (useLlm || missingIndices.length <= 1) {
        // Preserve dialogue context in LLM mode.
        for (let pos = 0; pos < missingIndices.length; pos += 1) {
          const outcome = await runSinglePage(pos);
          if (outcome.usedTranslate && pos + 1 < missingIndices.length) {
            const paceTarget = useLlm ? DOWNLOAD_PACE_LLM_MS : DOWNLOAD_PACE_LOCAL_MS;
            const remainingPace = Math.max(0, paceTarget - Math.min(paceTarget, outcome.elapsedMs));
            if (remainingPace > 0) {
              await timed(profile, "pace", () => sleepFn(remainingPace, runSignal));
            }
          }
        }
      } else {
        // Local mode overlaps Page N+1 ONNX OCR with Page N Google Translate + WebP rendering.
        // Offscreen runOcrExclusive guarantees ONNX never races while cutting wall-clock time nearly in half.
        let nextPos = 0;
        let firstError = null;
        const workerCount = Math.min(LOCAL_PIPELINE_CONCURRENCY, missingIndices.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (!runSignal.aborted) {
            const pos = nextPos;
            if (pos >= missingIndices.length) break;
            nextPos += 1;
            try {
              await runSinglePage(pos);
            } catch (err) {
              if (!firstError) firstError = err;
              chapterAbort.abort();
              break;
            }
          }
        });
        await Promise.all(workers);
        if (firstError) throw firstError;
      }

      if (runSignal.aborted) throw abortError();
      onProgress({ phase: "verifying", completedPages: savedCount, pageCount: totalPages });
      await finalizeChapter(chapterId, { status: "complete", pageCount: totalPages });
      return {
        ok: true,
        status: "complete",
        mode: resolvedMode,
        completedPages: totalPages,
        pageCount: totalPages,
        headless: true,
      };
    } catch (err) {
      const isAbort = err?.name === "AbortError" || signal?.aborted;
      chapterAbort.abort();
      if (ahead) void stopPreparation(ahead);
      try {
        if (savedCount >= 1) {
          await finalizeChapter(chapterId, { status: "partial", pageCount: totalPages || savedCount });
        } else {
          await deleteChapter(chapterId);
        }
      } catch {
        // Ignore cleanup errors.
      }
      if (cached && !isAbort && err?.fallbackToTab) {
        await sleepFn(1000, signal);
        return runChapter({ ...options, resumeManifest: null });
      }
      return {
        ok: false,
        aborted: isAbort,
        fallbackToTab: !isAbort && Boolean(err?.fallbackToTab),
        errorCode: err?.message?.includes("Verification failed: missing page") ? "READER_STALLED" : "",
        status: savedCount >= 1 ? "partial" : "failed",
        mode: resolvedMode,
        completedPages: savedCount,
        pageCount: totalPages,
        error: isAbort ? "" : String(err?.message || err || "Headless download failed"),
        headless: true,
      };
    } finally {
      chapterAbort.abort();
      signal?.removeEventListener("abort", onParentAbort);
    }
  }

  return {
    discoverPageUrls,
    runChapter,
  };
}
