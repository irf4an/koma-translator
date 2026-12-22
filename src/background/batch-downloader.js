// Background sequential batch chapter downloader queue.
// Opens exactly one background tab (active: false) at a time, drives content-script chapter
// download, closes the tab on completion/failure/cancel, waits 2.5s between chapters, and
// auto-continues on per-chapter failures.
import { MESSAGE } from "../shared/consts.js";
import { normalizeChapterId } from "../shared/chapter-db.js";

export const INTER_CHAPTER_DELAY_MS = 2500;
const TAB_LOAD_TIMEOUT_MS = 15000;
const HANDSHAKE_RETRY_MS = 700;
const HANDSHAKE_MAX_MS = 18000;
const INACTIVITY_TIMEOUT_MS = 180000;

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isChapterAlreadyComplete(record) {
  if (!record) return false;
  const pageCount = Number(record.pageCount) || 0;
  const completed = Number(record.completedPages) || 0;
  return record.status === "complete" && pageCount > 0 && completed >= pageCount;
}

export function createBatchManager({
  getChapter,
  getStorageStats = async () => ({ chapterCount: 0, totalBytes: 0 }),
  runHeadlessChapter = null,
  tabsApi = globalThis.chrome?.tabs,
  sleepFn = defaultSleep,
  interChapterDelayMs = INTER_CHAPTER_DELAY_MS,
  tabLoadTimeoutMs = TAB_LOAD_TIMEOUT_MS,
  handshakeRetryMs = HANDSHAKE_RETRY_MS,
  handshakeMaxMs = HANDSHAKE_MAX_MS,
  inactivityTimeoutMs = INACTIVITY_TIMEOUT_MS,
} = {}) {
  let activeJob = null;
  let currentWaiter = null;
  let jobCounter = 0;

  function snapshotJob(job = activeJob, stats = null) {
    if (!job) {
      return {
        status: "idle",
        jobId: "",
        seriesTitle: "",
        seriesUrl: "",
        siteHost: "",
        currentIndex: -1,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        phase: "",
        items: [],
        stats,
      };
    }
    return {
      jobId: job.jobId,
      status: job.status,
      seriesTitle: job.seriesTitle,
      seriesUrl: job.seriesUrl,
      siteHost: job.siteHost,
      currentIndex: job.currentIndex,
      completedCount: job.completedCount,
      failedCount: job.failedCount,
      skippedCount: job.skippedCount,
      phase: job.phase || "",
      items: job.items.map((item) => ({ ...item })),
      stats: stats || job.lastStats || null,
    };
  }

  async function broadcast(job, { includeStats = false } = {}) {
    if (!job || !tabsApi) return;
    const payload = snapshotJob(job);
    if (includeStats) {
      try {
        job.lastStats = await getStorageStats();
        payload.stats = job.lastStats;
      } catch {
        // Keep lastStats.
      }
    }
    const targetIds = new Set();
    if (typeof job.sourceTabId === "number") targetIds.add(job.sourceTabId);

    if (typeof tabsApi.query === "function" && job.seriesUrl) {
      try {
        const tabs = await tabsApi.query({});
        for (const tab of tabs || []) {
          if (typeof tab?.id !== "number") continue;
          if (tab.url && normalizeChapterId(tab.url) === job.seriesUrl) {
            targetIds.add(tab.id);
          }
        }
      } catch {
        // Ignore query errors in restricted environments.
      }
    }

    for (const tabId of targetIds) {
      try {
        const maybePromise = tabsApi.sendMessage(tabId, {
          target: "content",
          type: MESSAGE.BATCH_STATE_UPDATE,
          payload,
        });
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
      } catch {
        // Ignore closed tabs.
      }
    }
  }

  function waitForTabComplete(tabId, signal) {
    if (!tabsApi?.onUpdated?.addListener || !tabsApi?.get) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        try {
          tabsApi.onUpdated.removeListener(onUpdated);
        } catch {}
        resolve();
      };
      const onUpdated = (updatedTabId, info) => {
        if (updatedTabId === tabId && info?.status === "complete") {
          done();
        }
      };
      const timer = setTimeout(done, tabLoadTimeoutMs);
      signal?.addEventListener("abort", done, { once: true });
      tabsApi.onUpdated.addListener(onUpdated);

      Promise.resolve(tabsApi.get(tabId))
        .then((tab) => {
          if (tab?.status === "complete") done();
        })
        .catch(() => done());
    });
  }

  async function sendRunChapterWithRetry(job, tabId, item, signal) {
    const deadline = Date.now() + handshakeMaxMs;
    const message = {
      target: "content",
      type: MESSAGE.BATCH_RUN_CHAPTER,
      payload: {
        jobId: job.jobId,
        chapterId: item.id,
        overrideMeta: {
          title: job.seriesTitle,
          chapterLabel: item.label,
          pageCoverUrl: job.seriesCoverUrl || "",
          seriesSourceUrl: job.seriesUrl || "",
        },
      },
    };

    while (!signal.aborted && Date.now() < deadline) {
      try {
        const res = await tabsApi.sendMessage(tabId, message);
        if (res && res.ok && res.accepted) {
          return { ok: true };
        }
        if (res && res.ok === false) {
          return { ok: false, error: res.error || "Worker rejected chapter" };
        }
      } catch {
        // Content script may still be booting.
      }
      await sleepFn(handshakeRetryMs, signal);
    }
    if (signal.aborted) return { ok: false, aborted: true };
    return { ok: false, error: "Chapter tab did not respond" };
  }

  function createChapterWaiter(job, tabId, item) {
    let settleFn = null;
    let inactivityTimer = null;

    const resetTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        if (currentWaiter?.tabId === tabId && currentWaiter?.jobId === job.jobId) {
          settleFn?.({ ok: false, error: "Chapter timed out" });
        }
      }, inactivityTimeoutMs);
    };

    const promise = new Promise((resolve) => {
      settleFn = (result) => {
        if (inactivityTimer) {
          clearTimeout(inactivityTimer);
          inactivityTimer = null;
        }
        if (currentWaiter?.jobId === job.jobId && currentWaiter?.chapterId === item.id) {
          currentWaiter = null;
        }
        resolve(result);
      };
      resetTimer();
    });

    currentWaiter = {
      jobId: job.jobId,
      tabId,
      chapterId: item.id,
      resetTimer,
      resolve: settleFn,
    };

    return promise;
  }

  async function closeWorkerTab(job, tabId) {
    if (typeof tabId !== "number" || !tabsApi?.remove) return;
    if (job.workerTabId === tabId) job.workerTabId = null;
    try {
      await tabsApi.remove(tabId);
    } catch {
      // Tab may already be closed.
    }
  }

  async function processQueue(job) {
    try {
      for (let i = 0; i < job.items.length; i += 1) {
        if (job.abortController.signal.aborted || job.cancelled) break;

        const item = job.items[i];
        job.currentIndex = i;
        job.phase = "checking";

        // Auto-skip already complete chapters in IndexedDB.
        let existing = null;
        try {
          existing = await getChapter(item.id);
        } catch {
          existing = null;
        }
        if (isChapterAlreadyComplete(existing)) {
          item.status = "skipped";
          item.completedPages = Number(existing.completedPages) || Number(existing.pageCount) || 0;
          item.pageCount = Number(existing.pageCount) || item.completedPages;
          item.phase = "";
          job.skippedCount += 1;
          await broadcast(job);
          continue;
        }

        item.status = "downloading";
        item.phase = "scanning";
        item.error = "";
        await broadcast(job);

        let workerTabId = null;
        let chapterResult = { ok: false, error: "Unknown error" };
        let handledHeadless = false;

        // Fast path: download and translate headlessly in background + offscreen with zero tabs.
        if (typeof runHeadlessChapter === "function") {
          try {
            const headlessRes = await runHeadlessChapter({
              job,
              item,
              signal: job.abortController.signal,
              onProgress: (p = {}) => {
                if (job.cancelled || job.abortController.signal.aborted) return;
                item.status = "downloading";
                if (p.phase) item.phase = String(p.phase);
                if (typeof p.completedPages === "number") item.completedPages = p.completedPages;
                if (typeof p.pageCount === "number") item.pageCount = p.pageCount;
                if (p.error) item.error = String(p.error);
                void broadcast(job, { includeStats: Boolean(p.includeStats) });
              },
            });
            if (headlessRes && !headlessRes.fallbackToTab) {
              chapterResult = headlessRes;
              handledHeadless = true;
            }
          } catch (err) {
            if (err?.name === "AbortError" || job.cancelled || job.abortController.signal.aborted) {
              chapterResult = { ok: false, aborted: true };
              handledHeadless = true;
            }
            // Otherwise fall through seamlessly to background tab worker.
          }
        }

        // Automatic fallback: open 1 background tab for JS/canvas/XOR SPA readers (e.g. MangaFire, MANGA Plus).
        if (!handledHeadless) {
          item.phase = "opening";
          await broadcast(job);
          try {
            const tab = await tabsApi.create({ url: item.url, active: false });
            workerTabId = tab?.id;
            if (typeof workerTabId !== "number") {
              throw new Error("Could not open background tab");
            }
            job.workerTabId = workerTabId;

            const waiterPromise = createChapterWaiter(job, workerTabId, item);
            await waitForTabComplete(workerTabId, job.abortController.signal);
            if (job.abortController.signal.aborted || job.cancelled) {
              currentWaiter?.resolve({ ok: false, aborted: true });
              break;
            }

            item.phase = "scanning";
            await broadcast(job);

            const ack = await sendRunChapterWithRetry(job, workerTabId, item, job.abortController.signal);
            if (!ack.ok) {
              currentWaiter?.resolve({ ok: false, error: ack.error, aborted: ack.aborted });
            }

            chapterResult = await waiterPromise;
          } catch (err) {
            chapterResult = {
              ok: false,
              error: String(err?.message || "Failed to download chapter"),
              aborted: Boolean(job.cancelled),
            };
          } finally {
            if (currentWaiter?.jobId === job.jobId && currentWaiter?.chapterId === item.id) {
              currentWaiter.resolve({ ok: false, aborted: true });
            }
            await closeWorkerTab(job, workerTabId);
          }
        }

        if (job.cancelled || chapterResult.aborted) {
          item.status = "cancelled";
          item.phase = "";
          break;
        }

        if (chapterResult.ok && chapterResult.status === "complete") {
          item.status = "done";
          item.completedPages = Number(chapterResult.completedPages) || item.completedPages || 0;
          item.pageCount = Number(chapterResult.pageCount) || item.completedPages || 0;
          item.phase = "";
          item.error = "";
          job.completedCount += 1;
        } else {
          item.status = "failed";
          item.completedPages = Number(chapterResult.completedPages) || item.completedPages || 0;
          item.pageCount = Number(chapterResult.pageCount) || item.pageCount || 0;
          item.phase = "";
          item.error = String(chapterResult.error || "Download failed");
          job.failedCount += 1;
        }

        await broadcast(job, { includeStats: true });

        // Pause safely between chapters when more work remains (shorter polite pause for 0-tab headless).
        const hasMore = job.items.slice(i + 1).some((next) => next.status === "queued");
        const pauseMs = chapterResult.headless
          ? Math.min(interChapterDelayMs, 1000)
          : interChapterDelayMs;
        if (hasMore && !job.cancelled && pauseMs > 0) {
          job.phase = "waiting";
          await broadcast(job);
          await sleepFn(pauseMs, job.abortController.signal);
        }
      }

      if (job.cancelled) {
        for (const item of job.items) {
          if (item.status === "queued" || item.status === "downloading") {
            item.status = "cancelled";
            item.phase = "";
          }
        }
        job.status = "cancelled";
      } else {
        job.status = "done";
      }
      job.phase = "";
      job.currentIndex = -1;
      await broadcast(job, { includeStats: true });
    } finally {
      if (job.workerTabId !== null) {
        await closeWorkerTab(job, job.workerTabId);
      }
    }
  }

  async function cancelBatch() {
    const job = activeJob;
    if (!job || job.status !== "running") {
      return snapshotJob(job);
    }
    job.cancelled = true;
    job.status = "cancelled";
    job.phase = "";
    job.abortController.abort();

    if (typeof job.workerTabId === "number" && tabsApi?.sendMessage) {
      try {
        const p = tabsApi.sendMessage(job.workerTabId, {
          target: "content",
          type: MESSAGE.CANCEL_ALL,
        });
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {}
    }

    if (currentWaiter?.jobId === job.jobId) {
      currentWaiter.resolve({ ok: false, aborted: true });
    }

    for (const item of job.items) {
      if (item.status === "queued" || item.status === "downloading") {
        item.status = "cancelled";
        item.phase = "";
      }
    }

    const tabToClose = job.workerTabId;
    job.workerTabId = null;
    if (typeof tabToClose === "number" && tabsApi?.remove) {
      try {
        await tabsApi.remove(tabToClose);
      } catch {}
    }

    await broadcast(job, { includeStats: true });
    return snapshotJob(job);
  }

  async function startBatch({
    seriesTitle = "",
    seriesUrl = "",
    seriesCoverUrl = "",
    siteHost = "",
    chapters = [],
    sourceTabId = null,
  } = {}) {
    if (activeJob && activeJob.status === "running") {
      await cancelBatch();
    }

    const normalizedChapters = Array.isArray(chapters)
      ? chapters
          .filter((ch) => ch?.id && ch?.url)
          .map((ch) => ({
            id: normalizeChapterId(ch.id || ch.url),
            url: String(ch.url),
            number: typeof ch.number === "number" && Number.isFinite(ch.number) ? ch.number : null,
            label: String(ch.label || "Chapter"),
            status: "queued",
            phase: "",
            completedPages: 0,
            pageCount: 0,
            error: "",
          }))
      : [];

    if (!normalizedChapters.length) {
      return snapshotJob(null);
    }

    jobCounter += 1;
    const job = {
      jobId: `batch-${Date.now()}-${jobCounter}`,
      status: "running",
      seriesTitle: String(seriesTitle || "Untitled").trim(),
      seriesUrl: normalizeChapterId(seriesUrl),
      seriesCoverUrl: String(seriesCoverUrl || ""),
      siteHost: String(siteHost || ""),
      sourceTabId,
      currentIndex: -1,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      phase: "starting",
      items: normalizedChapters,
      workerTabId: null,
      cancelled: false,
      abortController: new AbortController(),
      lastStats: null,
    };

    activeJob = job;
    await broadcast(job, { includeStats: true });
    job.promise = processQueue(job);
    return snapshotJob(job);
  }

  function handleWorkerProgress(tabId, payload = {}) {
    const job = activeJob;
    if (!job || job.status !== "running") return false;
    if (payload.jobId && payload.jobId !== job.jobId) return false;
    if (currentWaiter && typeof tabId === "number" && currentWaiter.tabId !== tabId) return false;

    const item = job.items.find((it) => it.id === payload.chapterId);
    if (!item) return false;

    if (currentWaiter && currentWaiter.chapterId === item.id) {
      currentWaiter.resetTimer();
    }

    if (payload.final) {
      if (currentWaiter && currentWaiter.chapterId === item.id) {
        currentWaiter.resolve({
          ok: Boolean(payload.ok),
          status: payload.status || (payload.ok ? "complete" : "failed"),
          completedPages: Number(payload.completedPages) || 0,
          pageCount: Number(payload.pageCount) || 0,
          error: payload.error || "",
          aborted: Boolean(payload.aborted),
        });
      }
      return true;
    }

    item.status = "downloading";
    if (payload.phase) item.phase = String(payload.phase);
    if (typeof payload.completedPages === "number") item.completedPages = payload.completedPages;
    if (typeof payload.pageCount === "number") item.pageCount = payload.pageCount;
    if (payload.error) item.error = String(payload.error);
    void broadcast(job);
    return true;
  }

  function handleTabRemoved(tabId) {
    if (!activeJob || activeJob.status !== "running") return;
    if (currentWaiter && currentWaiter.tabId === tabId) {
      currentWaiter.resolve({
        ok: false,
        status: "failed",
        error: "Background tab was closed",
      });
    }
  }

  function touchWorkerActivity(tabId) {
    if (!activeJob || activeJob.status !== "running") return;
    if (currentWaiter && typeof tabId === "number" && currentWaiter.tabId === tabId) {
      currentWaiter.resetTimer();
    }
  }

  return {
    startBatch,
    cancelBatch,
    getState: () => snapshotJob(activeJob),
    handleWorkerProgress,
    handleTabRemoved,
    touchWorkerActivity,
    waitForIdle: () => activeJob?.promise || Promise.resolve(),
  };
}
