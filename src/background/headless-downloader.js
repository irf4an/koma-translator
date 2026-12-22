// Headless zero-tab chapter downloader orchestrator for the MV3 service worker.
// Fetches chapter image lists without opening any visible tab, processes each page inside
// the Offscreen Document (OCR + Translate + Inpaint + WebP render), saves directly into
// IndexedDB, and signals fallbackToTab when a site requires live JS/canvas/DRM rendering.
import { PREFERENCE_KEY } from "../shared/consts.js";
import { base64ToBlob, normalizeChapterId } from "../shared/chapter-db.js";
import { normalizeSeriesKey } from "../reader/series.js";
import {
  extractMangaDexImageUrls,
  getDirectApiPlan,
  isChallengeHtml,
} from "../shared/headless-chapter-parser.js";

const DOWNLOAD_PACE_LOCAL_MS = 120;
const DOWNLOAD_PACE_LLM_MS = 350;
const PAGE_MAX_RETRIES = 2;
const PREFETCH_AHEAD = 2;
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

export function createHeadlessChapterRunner({
  fetchHtml,
  fetchJson,
  fetchImageAsDataUrl,
  parseChapterHtml,
  processOffscreenPage,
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

  async function runChapter({ job, item, signal, onProgress = () => {} }) {
    if (signal?.aborted) return { ok: false, aborted: true };

    const discovery = await discoverPageUrls(item.url, signal);
    if (!discovery.ok) {
      return { ok: false, fallbackToTab: true };
    }

    const pageUrls = discovery.pageUrls;
    const totalPages = pageUrls.length;
    const chapterId = normalizeChapterId(item.id || item.url);
    const settings = await getSettings();
    const fromLang = settings?.[PREFERENCE_KEY.FROM_LANG] || "auto";
    const toLang = settings?.[PREFERENCE_KEY.TO_LANG] || "en";
    const useLlm = (settings?.[PREFERENCE_KEY.ENGINE_MODE] || "local") === "byok";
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
      id: chapterId,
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

    // Prefetch up to PREFETCH_AHEAD upcoming page images so network download overlaps OCR/translate.
    const prefetchedImages = new Map();
    const queuePrefetch = (fromPos) => {
      if (runSignal.aborted) return;
      const limit = Math.min(missingIndices.length, fromPos + 1 + PREFETCH_AHEAD);
      for (let k = fromPos; k < limit; k += 1) {
        const idx = missingIndices[k];
        if (prefetchedImages.has(idx)) continue;
        const pUrl = pageUrls[idx];
        const task = Promise.resolve()
          .then(() => fetchImageAsDataUrl(pUrl, discovery.referer || item.url))
          .catch((err) => ({ __prefetchError: err }));
        prefetchedImages.set(idx, task);
      }
    };

    const fetchPageDataUrl = async (pageIndex, pageUrl, forceFresh = false) => {
      if (!forceFresh && prefetchedImages.has(pageIndex)) {
        const cached = prefetchedImages.get(pageIndex);
        prefetchedImages.delete(pageIndex);
        const val = await raceWithAbort(cached, runSignal);
        if (val && typeof val === "object" && "__prefetchError" in val) {
          throw val.__prefetchError;
        }
        return val;
      }
      return raceWithAbort(fetchImageAsDataUrl(pageUrl, discovery.referer || item.url), runSignal);
    };

    const runSinglePage = async (pos) => {
      if (runSignal.aborted) throw abortError();
      const pageIndex = missingIndices[pos];
      const pageUrl = pageUrls[pageIndex];
      queuePrefetch(pos + 1);

      let pageResult = null;
      let pageErr = null;
      const pageStartedAt = Date.now();
      for (let attempt = 0; attempt <= PAGE_MAX_RETRIES; attempt += 1) {
        if (runSignal.aborted) throw abortError();
        try {
          const dataUrl = await fetchPageDataUrl(pageIndex, pageUrl, attempt > 0);
          if (runSignal.aborted) throw abortError();

          const processed = await raceWithAbort(
            processOffscreenPage({
              dataUrl,
              pageIndex,
              needFallbackCover: pageIndex === 0,
              settings,
              previousContext: useLlm ? chapterContext : [],
            }),
            runSignal,
          );
          if (!processed?.ok || !processed.blobBase64) {
            throw new Error(processed?.error || "Headless page render failed");
          }
          pageResult = processed;
          pageErr = null;
          break;
        } catch (err) {
          if (err?.name === "AbortError" || runSignal.aborted) throw err;
          pageErr = err;
          if (attempt >= PAGE_MAX_RETRIES) break;
          const waitMs = isRateLimitError(err)
            ? 3000 * (attempt + 1)
            : 1000 * (attempt + 1);
          await sleepFn(waitMs, runSignal);
        }
      }

      if (pageErr || !pageResult) {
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
        } else if (pageResult.coverBase64) {
          coverBlob = base64ToBlob(pageResult.coverBase64, pageResult.coverMimeType || "image/webp");
        }
      }

      const pageBlob = base64ToBlob(pageResult.blobBase64, pageResult.mimeType || "image/webp");
      const chapterRec = await saveChapterPage({
        chapterId,
        pageIndex,
        sourceUrl: pageUrl,
        width: pageResult.width,
        height: pageResult.height,
        blob: pageBlob,
        coverBlob,
      });

      savedCount = Math.max(savedCount + 1, Number(chapterRec?.completedPages) || 0);
      onProgress({
        phase: "downloading",
        completedPages: savedCount,
        pageCount: totalPages,
        includeStats: true,
      });

      return {
        usedTranslate: pageResult.usedTranslate !== false,
        elapsedMs: Date.now() - pageStartedAt,
      };
    };

    try {
      queuePrefetch(0);
      if (useLlm || missingIndices.length <= 1) {
        // LLM mode stays strictly sequential so dialogue context flows cleanly page-to-page,
        // while image prefetching still overlaps network fetches ahead of OCR.
        for (let pos = 0; pos < missingIndices.length; pos += 1) {
          const outcome = await runSinglePage(pos);
          if (outcome.usedTranslate && pos + 1 < missingIndices.length) {
            const paceTarget = useLlm ? DOWNLOAD_PACE_LLM_MS : DOWNLOAD_PACE_LOCAL_MS;
            const remainingPace = Math.max(0, paceTarget - Math.min(paceTarget, outcome.elapsedMs));
            if (remainingPace > 0) {
              await sleepFn(remainingPace, runSignal);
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

      await finalizeChapter(chapterId, { status: "complete", pageCount: totalPages });
      return {
        ok: true,
        status: "complete",
        completedPages: totalPages,
        pageCount: totalPages,
        headless: true,
      };
    } catch (err) {
      const isAbort = err?.name === "AbortError" || signal?.aborted;
      try {
        if (savedCount >= 1) {
          await finalizeChapter(chapterId, { status: "partial", pageCount: totalPages || savedCount });
        } else {
          await deleteChapter(chapterId);
        }
      } catch {
        // Ignore cleanup errors.
      }
      return {
        ok: false,
        aborted: isAbort,
        status: savedCount >= 1 ? "partial" : "failed",
        completedPages: savedCount,
        pageCount: totalPages,
        error: isAbort ? "" : String(err?.message || err || "Headless download failed"),
        headless: true,
      };
    } finally {
      prefetchedImages.clear();
      signal?.removeEventListener("abort", onParentAbort);
    }
  }

  return {
    discoverPageUrls,
    runChapter,
  };
}
