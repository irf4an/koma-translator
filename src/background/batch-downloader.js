import { mergeProfile, timed } from "../shared/batch-profile.js";
import { createBatchLlmProfile } from "../shared/batch-llm-profile.js";
// Background sequential batch chapter downloader queue.
// Opens exactly one background tab (active: false) at a time, drives content-script chapter
// download, closes the tab on completion/failure/cancel, waits 2.5s between chapters, and
// auto-continues on per-chapter failures.
import { BATCH_ERROR_CODE, MESSAGE } from "../shared/consts.js";
import {
  buildChapterStorageId,
  normalizeChapterId,
  normalizeChapterMode,
} from "../shared/chapter-db.js";

export const INTER_CHAPTER_DELAY_MS = 2500;
export const WORKER_TAB_GROUP_TITLE = "Koma Downloads";
export const TAB_CLOSED_ERROR_CODE = BATCH_ERROR_CODE.TAB_CLOSED;
export const TAB_CLOSED_ERROR_MESSAGE =
  "Download interrupted because the temporary background tab was closed. This site needs a temporary tab to load chapter images — click Retry and leave the tab open until finished.";
const TAB_LOAD_TIMEOUT_MS = 15000;
const HANDSHAKE_RETRY_MS = 700;
const HANDSHAKE_MAX_MS = 18000;
const INACTIVITY_TIMEOUT_MS = 180000;
const MAX_RECOVERY_ATTEMPTS = 5;

// Runs only in the temporary MangaFire reader. Chrome suspends animation
// frames in hidden tabs, including frames used to mount the next reader page.
export function enableHiddenReaderFrames() {
  if (!document.hidden || !/(^|\.)mangafire\.to$/i.test(location.hostname)) return;
  const request = window.requestAnimationFrame;
  const cancel = window.cancelAnimationFrame;
  const timers = new Map();
  let nextId = -1;
  window.requestAnimationFrame = (callback) => {
    if (!document.hidden) return request.call(window, callback);
    const id = nextId--;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      callback(performance.now());
    }, 32));
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (!timers.has(id)) return cancel.call(window, id);
    clearTimeout(timers.get(id));
    timers.delete(id);
  };
  document.addEventListener("visibilitychange", () => {
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
  }, { once: true });
}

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
  deleteChapter,
  getStorageStats = async () => ({ chapterCount: 0, totalBytes: 0 }),
  runHeadlessChapter = null,
  tabsApi = globalThis.chrome?.tabs,
  tabGroupsApi = globalThis.chrome?.tabGroups,
  session = globalThis.chrome?.storage?.session,
  scripting = globalThis.chrome?.scripting,
  sleepFn = defaultSleep,
  interChapterDelayMs = INTER_CHAPTER_DELAY_MS,
  tabLoadTimeoutMs = TAB_LOAD_TIMEOUT_MS,
  handshakeRetryMs = HANDSHAKE_RETRY_MS,
  handshakeMaxMs = HANDSHAKE_MAX_MS,
  inactivityTimeoutMs = INACTIVITY_TIMEOUT_MS,
} = {}) {
  let activeJob = null;
  let startQueue = Promise.resolve();

  // A service worker restart loses activeJob. Require both extension-specific
  // markers, never remove an entire group or unrelated tabs moved into it.
  async function cleanupOrphanWorkers() {
    if (!tabGroupsApi?.query || !tabsApi?.query || !tabsApi?.remove) return;
    const groups = await tabGroupsApi.query({ title: WORKER_TAB_GROUP_TITLE }).catch(() => []);
    for (const group of groups) {
      if (group.title !== WORKER_TAB_GROUP_TITLE) continue;
      const tabs = await tabsApi.query({ groupId: group.id }).catch(() => []);
      for (const tab of tabs) {
        if (tab.id === activeJob?.workerTabId || tab.groupId !== group.id ||
            !/^\[Koma Downloading(?: · .*?)?\]/.test(tab.title || "")) continue;
        await closeWorkerTab({}, tab.id);
      }
    }
  }
  let currentWaiter = null;
  let jobCounter = 0;
  const closingTabIds = new Set();
  const workerKey = (id) => `koma.download.worker.${id}`;

  // The tab belongs to the batch as soon as it is created, even while its
  // document is loading. The session marker survives a service worker restart.
  async function isWorkerTab(tabId) {
    const owned = () => activeJob?.workerTabId === tabId || closingTabIds.has(tabId);
    if (owned()) return true;
    const key = workerKey(tabId);
    const stored = await session?.get?.(key);
    return owned() || Boolean(stored?.[key]);
  }

  // The content script can outlive the MV3 service worker that opened its tab.
  async function finishWorker(tabId, payload) {
    const job = activeJob;
    if (handleWorkerProgress(tabId, payload)) {
      // Keep the final message alive through tab removal and the last broadcast.
      if (job.currentIndex === job.items.length - 1) await job.promise;
      return;
    }
    if (!Number.isInteger(tabId) || !payload.jobId || !payload.chapterId) return;
    const key = workerKey(tabId);
    const owner = (await session?.get(key).catch(() => null))?.[key];
    if (owner?.jobId !== payload.jobId || owner.chapterId !== payload.chapterId ||
        activeJob?.workerTabId === tabId) return;
    await closeWorkerTab({}, tabId);
  }

  function snapshotJob(job = activeJob, stats = null) {
    if (!job) {
      return {
        status: "idle",
        jobId: "",
        seriesTitle: "",
        seriesUrl: "",
        siteHost: "",
        mode: "translated",
        currentIndex: -1,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        phase: "",
        usingBackgroundTab: false,
        items: [],
        stats,
      };
    }
    return {
      jobId: job.jobId,
      startedAt: job.startedAt,
      profile: { ...job.profile, ...(job.llmProfile && { llmProviders: job.llmProfile.snapshot() }) },
      finishedAt: job.finishedAt,
      status: job.status,
      seriesTitle: job.seriesTitle,
      seriesUrl: job.seriesUrl,
      siteHost: job.siteHost,
      mode: job.mode || "translated",
      toLang: job.toLang,
      currentIndex: job.currentIndex,
      completedCount: job.completedCount,
      failedCount: job.failedCount,
      skippedCount: job.skippedCount,
      phase: job.phase || "",
      usingBackgroundTab: Boolean(job.usingBackgroundTab),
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
    if (signal?.aborted) {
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

  async function navigateAndWaitTab(tabId, url, previousUrl, signal) {
    if (signal?.aborted) return { ok: false, aborted: true };
    const prevNormalized = previousUrl ? normalizeChapterId(previousUrl) : "";
    const canListen = Boolean(tabsApi?.onUpdated?.addListener);

    let sawNavigation = false;
    let settled = false;
    let timer = null;
    let resolveLoad = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
      if (canListen) {
        try {
          tabsApi.onUpdated.removeListener(onUpdated);
        } catch {}
      }
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveLoad?.();
    };

    const onAbort = () => done();

    const onUpdated = (updatedTabId, info, tab) => {
      if (updatedTabId !== tabId) return;
      const nextUrl = tab?.url ? normalizeChapterId(tab.url) : "";
      if (info?.status === "loading" || info?.url || (nextUrl && nextUrl !== prevNormalized)) {
        sawNavigation = true;
      }
      if (
        info?.status === "complete" &&
        (!prevNormalized || sawNavigation || (nextUrl && nextUrl !== prevNormalized))
      ) {
        done();
      }
    };

    const loadPromise = new Promise((resolve) => {
      resolveLoad = resolve;
      timer = setTimeout(done, tabLoadTimeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (canListen) tabsApi.onUpdated.addListener(onUpdated);
    });

    let updatedTab = null;
    try {
      updatedTab = await tabsApi.update(tabId, { url });
    } catch (err) {
      done();
      return { ok: false, error: err };
    }

    if (signal?.aborted) {
      done();
      return { ok: true, aborted: true };
    }

    if (!canListen) {
      done();
      return { ok: true };
    }

    const updatedUrl = updatedTab?.url ? normalizeChapterId(updatedTab.url) : "";
    if (updatedTab?.status === "loading" || updatedTab?.pendingUrl) {
      sawNavigation = true;
    } else if (
      updatedTab?.status === "complete" &&
      (!prevNormalized || !updatedUrl || updatedUrl !== prevNormalized)
    ) {
      done();
    }

    await loadPromise;
    return { ok: true, aborted: Boolean(signal?.aborted) };
  }

  async function groupWorkerTab(job, tabId) {
    if (typeof tabId !== "number" || typeof tabsApi?.group !== "function") return;
    try {
      const groupOpts =
        typeof job.workerGroupId === "number"
          ? { tabIds: [tabId], groupId: job.workerGroupId }
          : { tabIds: [tabId] };
      const groupId = await tabsApi.group(groupOpts);
      if (typeof groupId === "number") {
        job.workerGroupId = groupId;
        if (typeof tabGroupsApi?.update === "function") {
          await tabGroupsApi.update(groupId, {
            title: WORKER_TAB_GROUP_TITLE,
            color: "grey",
            // Keep the inactive reader runnable in browsers that freeze collapsed groups.
            collapsed: false,
          });
        }
      }
    } catch {
      // Grouping is optional enhancement; ignore unsupported browsers/windows.
    }
  }

  async function sendRunChapterWithRetry(job, tabId, item, signal) {
    const deadline = Date.now() + handshakeMaxMs;
    const message = {
      target: "content",
      type: MESSAGE.BATCH_RUN_CHAPTER,
      payload: {
        jobId: job.jobId,
        chapterId: item.id,
        mode: job.mode || "translated",
        toLang: job.toLang,
        overrideMeta: {
          expectedPageCount: item.pageCount || 0,
          deferredPages: item.recovery?.deferredPages,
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

  function createChapterWaiter(job, tabId, item, tabAbortController = null) {
    let llmController;
    let settleFn = null;
    let inactivityTimer = null;
    let progressTimer = null;
    let highWater = item.completedPages;
    const timeout = () => {
      if (currentWaiter?.resolve === settleFn) {
        settleFn({ ok: false, errorCode: "WORKER_TIMEOUT", error: "Chapter timed out" });
      }
    };
    // Messages from a looping reader must not keep the chapter alive forever.
    const trackProgress = (completed) => {
      if (progressTimer && !(completed > highWater)) return;
      highWater = completed;
      clearTimeout(progressTimer);
      progressTimer = setTimeout(timeout, inactivityTimeoutMs * 2);
    };
    // An MV3 worker can go idle before the chapter timeout or a slow OCR reply.
    // Check the tab without activating it. This does not reset the progress deadline.
    const tabCheck = setInterval(() => {
      tabsApi.get?.(tabId)?.catch(() => {
        if (currentWaiter?.resolve === settleFn) {
          settleFn({ ok: false, error: "Chapter tab closed" });
        }
      });
    }, 20000);

    const resetTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(timeout, inactivityTimeoutMs);
    };

    const promise = new Promise((resolve) => {
      settleFn = (result) => {
        // A request awaiting a Gemini slot must not outlive its worker tab.
        llmController?.abort();
        clearInterval(tabCheck);
        clearTimeout(progressTimer);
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
      trackProgress(highWater);
    });

    currentWaiter = {
      profile: {},
      get llmSignal() {
        llmController ??= new AbortController();
        return llmController.signal;
      },
      jobId: job.jobId,
      tabId,
      chapterId: item.id,
      tabClosed: false,
      onTabClosed: () => tabAbortController?.abort(),
      resetTimer,
      trackProgress,
      resolve: settleFn,
    };

    return promise;
  }

  async function closeWorkerTab(job, tabId) {
    if (typeof tabId !== "number") return;
    if (job.workerTabId === tabId) {
      job.workerTabId = null;
      job.workerGroupId = null;
      job.workerLastUrl = "";
      job.usingBackgroundTab = false;
    }
    if (!tabsApi?.remove) return;
    closingTabIds.add(tabId);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await tabsApi.remove(tabId);
          await session?.remove(workerKey(tabId)).catch(() => {});
          break;
        } catch (err) {
          if (/no tab with id|invalid tab id/i.test(err?.message || "")) break;
          if (attempt < 2) await sleepFn(150 * (attempt + 1));
        }
      }
    } finally {
      closingTabIds.delete(tabId);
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
          existing = await getChapter(buildChapterStorageId(item.id, job.mode, job.toLang));
        } catch {
          existing = null;
        }
        if (job.cancelled) break;
        if (isChapterAlreadyComplete(existing) && (job.mode !== "original" || existing.mode === "original")) {
          item.status = "skipped";
          item.completedPages = Number(existing.completedPages) || Number(existing.pageCount) || 0;
          item.pageCount = Number(existing.pageCount) || item.completedPages;
          item.phase = "";
          job.skippedCount += 1;
          await broadcast(job);
          continue;
        }

        item.status = "downloading";
        item.pageCount = Number(existing?.pageCount) || (item.recovery ? item.pageCount : 0);
        item.completedPages = Number(existing?.completedPages) || 0;
        item.phase = item.completedPages ? "resuming" : "scanning";
        item.error = "";
        item.errorCode = "";
        await broadcast(job);
        if (job.cancelled) break;

        let workerTabId = null;
        let chapterResult = { ok: false, error: "Unknown error" };
        let handledHeadless = false;

        // Fast path: download and translate headlessly in background + offscreen with zero tabs.
        if (!item.recovery && typeof runHeadlessChapter === "function") {
          const deadline = new AbortController();
          const signal = AbortSignal.any([job.abortController.signal, deadline.signal]);
          let timer;
          const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(() => deadline.abort(), inactivityTimeoutMs);
          };
          arm();
          try {
            job.headlessSignal = signal;
            job.headlessTask = runHeadlessChapter({
              resumeManifest: existing?.completedPages ? existing.resumeManifest : null,
              expectedPageCount: item.pageCount,
              job,
              item,
              mode: job.mode,
              signal,
              onProgress: (p = {}) => {
                if (signal.aborted) return;
                if (p.completedPages > item.completedPages) arm();
                item.status = "downloading";
                if (p.phase) item.phase = String(p.phase);
                if (typeof p.completedPages === "number") item.completedPages = p.completedPages;
                if (typeof p.pageCount === "number") item.pageCount = p.pageCount;
                if (p.error) item.error = String(p.error);
                void broadcast(job, { includeStats: Boolean(p.includeStats) });
              },
            });
            const headlessRes = await job.headlessTask;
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
          } finally {
            clearTimeout(timer);
            if (deadline.signal.aborted && !job.cancelled) {
              chapterResult = { ok: false, errorCode: "WORKER_TIMEOUT", error: "Chapter timed out" };
              handledHeadless = true;
            }
            job.headlessTask = null;
            job.headlessSignal = null;
          }
        }

        if (job.cancelled) break;
        // Automatic fallback: reuse 1 grouped background tab for JS/canvas/XOR SPA readers (e.g. MangaFire, MANGA Plus).
        if (handledHeadless) {
          job.usingBackgroundTab = false;
        } else {
          const canReuseTab = typeof tabsApi?.update === "function";
          let tabAbortController = new AbortController();
          const onParentAbort = () => tabAbortController.abort();
          job.abortController.signal.addEventListener("abort", onParentAbort, { once: true });
          if (job.abortController.signal.aborted) tabAbortController.abort();

          let waiterPromise = null;
          let shouldRecycleTab = !canReuseTab;

          job.usingBackgroundTab = true;
          item.phase = "opening";
          await broadcast(job);

          try {
            let reused = false;
            if (canReuseTab && typeof job.workerTabId === "number") {
              const candidateId = job.workerTabId;
              const prevUrl = job.workerLastUrl;
              waiterPromise = createChapterWaiter(job, candidateId, item, tabAbortController);
              const nav = await navigateAndWaitTab(
                candidateId,
                item.url,
                prevUrl,
                tabAbortController.signal,
              );
              if (nav.ok) {
                workerTabId = candidateId;
                reused = true;
                if (!nav.aborted) {
                  job.workerLastUrl = item.url;
                  await groupWorkerTab(job, workerTabId);
                }
              } else {
                const closedByUser = Boolean(currentWaiter?.tabClosed);
                if (closedByUser) {
                  chapterResult = await waiterPromise;
                  waiterPromise = null;
                } else {
                  if (currentWaiter?.jobId === job.jobId && currentWaiter?.chapterId === item.id) {
                    currentWaiter.resolve({ ok: false, aborted: true });
                  }
                  waiterPromise = null;
                  if (job.workerTabId === candidateId) {
                    await closeWorkerTab(job, candidateId);
                  }
                }
              }
            }

            if (!reused && !waiterPromise && chapterResult.errorCode !== TAB_CLOSED_ERROR_CODE) {
              if (job.abortController.signal.aborted || job.cancelled) {
                chapterResult = { ok: false, aborted: true };
              } else {
                let sourceWindowId = null;
                if (typeof job.sourceTabId === "number" && typeof tabsApi?.get === "function") {
                  try {
                    const sourceTab = await tabsApi.get(job.sourceTabId);
                    if (typeof sourceTab?.windowId === "number") sourceWindowId = sourceTab.windowId;
                  } catch {
                    // Ignore missing source tab.
                  }
                }

                const createOpts = {
                  url: item.url,
                  active: false,
                  ...(typeof sourceWindowId === "number" ? { windowId: sourceWindowId } : {}),
                };
                const tab = await tabsApi.create(createOpts);
                workerTabId = tab?.id;
                if (typeof workerTabId !== "number") {
                  throw new Error("Could not open background tab");
                }
                job.workerTabId = workerTabId;
                job.workerLastUrl = item.url;

                if (job.abortController.signal.aborted || job.cancelled) {
                  await closeWorkerTab(job, workerTabId);
                  workerTabId = null;
                  chapterResult = { ok: false, aborted: true };
                } else {
                  if (canReuseTab) {
                    try {
                      await tabsApi.update(workerTabId, { autoDiscardable: false });
                    } catch {
                      // Ignore unsupported tab update properties.
                    }
                  }
                  await groupWorkerTab(job, workerTabId);
                  waiterPromise = createChapterWaiter(job, workerTabId, item, tabAbortController);
                  await waitForTabComplete(workerTabId, tabAbortController.signal);
                }
              }
            }

            if (waiterPromise) {
              const tabClosedDuringLoad = Boolean(
                tabAbortController.signal.aborted &&
                !job.abortController.signal.aborted &&
                !job.cancelled,
              );
              if (job.abortController.signal.aborted || job.cancelled) {
                currentWaiter?.resolve({ ok: false, aborted: true });
                chapterResult = await waiterPromise;
              } else if (tabClosedDuringLoad) {
                chapterResult = await waiterPromise;
              } else {
                item.phase = item.completedPages ? "resuming" : "scanning";
                await broadcast(job);

                await session?.set({
                  [workerKey(workerTabId)]: { jobId: job.jobId, chapterId: item.id },
                }).catch(() => {});
                if (scripting?.executeScript && /^https:\/\/(?:[a-z0-9-]+\.)*mangafire\.to\//i.test(item.url)) {
                  await scripting.executeScript({
                    target: { tabId: workerTabId },
                    world: "MAIN",
                    func: enableHiddenReaderFrames,
                  }).catch(() => {});
                }
                const ack = await sendRunChapterWithRetry(
                  job,
                  workerTabId,
                  item,
                  tabAbortController.signal,
                );
                if (!ack.ok && currentWaiter?.jobId === job.jobId && currentWaiter?.chapterId === item.id) {
                  if (!currentWaiter.tabClosed) {
                    shouldRecycleTab = true;
                    currentWaiter.resolve({ ok: false, error: ack.error, aborted: ack.aborted });
                  }
                }

                chapterResult = await waiterPromise;
              }
            }
          } catch (err) {
            shouldRecycleTab = true;
            chapterResult = {
              ok: false,
              error: String(err?.message || "Failed to download chapter"),
              aborted: Boolean(job.cancelled),
            };
          } finally {
            job.abortController.signal.removeEventListener("abort", onParentAbort);
            if (currentWaiter?.jobId === job.jobId && currentWaiter?.chapterId === item.id) {
              currentWaiter.resolve({ ok: false, aborted: true });
            }
            if (
              !chapterResult.ok &&
              !chapterResult.aborted &&
              chapterResult.errorCode !== TAB_CLOSED_ERROR_CODE &&
              (chapterResult.error === "Chapter timed out" || chapterResult.error === "Chapter tab did not respond")
            ) {
              shouldRecycleTab = true;
            }
            if (
              typeof workerTabId === "number" &&
              (shouldRecycleTab || !chapterResult.ok || i === job.items.length - 1 ||
                job.cancelled || job.abortController.signal.aborted)
            ) {
              await closeWorkerTab(job, workerTabId);
            }
          }
        }

        // A worker may be running an older content script. Its success response
        // alone cannot establish that it saved the requested original.
        if (!job.cancelled && job.mode === "original" && chapterResult.ok) {
          const id = buildChapterStorageId(item.id, job.mode, job.toLang);
          const stored = await getChapter(id).catch(() => null);
          if (stored?.id !== id || stored.mode !== "original" || !isChapterAlreadyComplete(stored)) {
            chapterResult = {
              ok: false,
              error: "Original download could not be verified in the library. Refresh the chapter and retry Original.",
            };
          }
        }
        if (job.cancelled || chapterResult.aborted) {
          item.status = "cancelled";
          item.phase = "";
          break;
        }

        // The old worker has finalized its partial and closed. Re-read IndexedDB
        // on the same queue item so gaps are filled even for non-contiguous saves.
        const attempt = (item.recovery?.attempt || 0) + 1;
        // A fresh tab may refresh image URLs. Allow only one such restart per
        // chapter, even if a reader stall or timeout intervenes.
        const forbidden = chapterResult.errorCode === BATCH_ERROR_CODE.IMAGE_FORBIDDEN;
        const canRecover = forbidden
          ? !item.recovery?.imageRestarted
          : ["READER_STALLED", "WORKER_TIMEOUT"].includes(chapterResult.errorCode);
        if (!chapterResult.ok && canRecover && attempt <= MAX_RECOVERY_ATTEMPTS) {
          item.completedPages = chapterResult.completedPages || item.completedPages;
          item.pageCount = chapterResult.pageCount || item.pageCount;
          item.recovery = {
            attempt, limit: forbidden ? attempt : MAX_RECOVERY_ATTEMPTS, page: chapterResult.recoveryPage || 0,
            imageRestarted: forbidden || Boolean(item.recovery?.imageRestarted),
            timedOut: chapterResult.errorCode === "WORKER_TIMEOUT",
            deferredPages: chapterResult.deferredPages,
          };
          item.phase = "recovering";
          await broadcast(job);
          await sleepFn(1000 * 2 ** (attempt - 1), job.abortController.signal);
          i -= 1;
          continue;
        }
        item.recovery = null;

        if (chapterResult.ok && chapterResult.status === "complete") {
          item.status = "done";
          item.completedPages = Number(chapterResult.completedPages) || item.completedPages || 0;
          item.pageCount = Number(chapterResult.pageCount) || item.completedPages || 0;
          item.phase = "";
          item.error = "";
          item.errorCode = "";
          job.completedCount += 1;
        } else {
          item.status = "failed";
          item.completedPages = Number(chapterResult.completedPages) || item.completedPages || 0;
          item.pageCount = Number(chapterResult.pageCount) || item.pageCount || 0;
          item.phase = "";
          item.error = String(chapterResult.error || "Download failed");
          item.errorCode = String(chapterResult.errorCode || "");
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
          await timed(job.profile, "pause", () => sleepFn(pauseMs, job.abortController.signal));
        }
      }

      job.finishedAt ??= Date.now();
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
      job.usingBackgroundTab = false;
      if (job.workerTabId !== null) {
        await closeWorkerTab(job, job.workerTabId);
      }
      await broadcast(job, { includeStats: true });
    } finally {
      job.usingBackgroundTab = false;
      if (job.workerTabId !== null) {
        await closeWorkerTab(job, job.workerTabId);
      }
    }
  }

  async function cancelBatch({ discard = true } = {}) {
    const job = activeJob;
    if (job?.cancelling) return job.cancelling;
    if (!job || job.status !== "running") {
      return snapshotJob(job);
    }
    job.cancelling = stopBatch(job, discard).finally(() => { job.cancelling = null; });
    return job.cancelling;
  }

  async function stopBatch(job, discard) {
    const current = job.items[job.currentIndex];
    const discardId = discard && current?.status === "downloading"
      ? buildChapterStorageId(current.id, job.mode, job.toLang)
      : null;
    job.cancelled = true;
    job.finishedAt = Date.now();
    job.status = "cancelled";
    job.phase = "";
    job.usingBackgroundTab = false;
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
    if (typeof tabToClose === "number") {
      await closeWorkerTab(job, tabToClose);
    }

    // The headless runner can still be committing the last page or finalizing
    // partial progress. A worker tab, in contrast, may already have been closed.
    if (discardId && deleteChapter) {
      await job.headlessTask?.catch(() => {});
      const removed = await deleteChapter(discardId, { incompleteOnly: true });
      if (removed) current.completedPages = 0;
    }
    await broadcast(job, { includeStats: true });
    return snapshotJob(job);
  }

  function startBatch(options) {
    const pending = startQueue.then(() => beginBatch(options));
    startQueue = pending.catch(() => {});
    return pending;
  }

  async function beginBatch({
    startedAt = Date.now(),
    seriesTitle = "",
    seriesUrl = "",
    seriesCoverUrl = "",
    siteHost = "",
    chapters = [],
    mode = "translated",
    toLang = "",
    sourceTabId = null,
  } = {}) {
    if (activeJob?.cancelling) {
      await activeJob.cancelling;
    } else if (activeJob?.status === "running") {
      await cancelBatch({ discard: false });
    }
    await activeJob?.promise?.catch(() => {});
    await cleanupOrphanWorkers();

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
            errorCode: "",
          }))
      : [];

    if (!normalizedChapters.length) {
      return snapshotJob(null);
    }

    jobCounter += 1;
    const job = {
      jobId: `batch-${Date.now()}-${jobCounter}`,
      profile: {},
      startedAt: Number.isFinite(startedAt) && startedAt > 0 ? Math.min(startedAt, Date.now()) : Date.now(),
      finishedAt: null,
      status: "running",
      seriesTitle: String(seriesTitle || "Untitled").trim(),
      seriesUrl: normalizeChapterId(seriesUrl),
      seriesCoverUrl: String(seriesCoverUrl || ""),
      siteHost: String(siteHost || ""),
      mode: normalizeChapterMode(mode),
      toLang: mode === "original" ? "" : toLang,
      sourceTabId,
      currentIndex: -1,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      phase: "starting",
      items: normalizedChapters,
      workerTabId: null,
      workerGroupId: null,
      workerLastUrl: "",
      usingBackgroundTab: false,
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
      mergeProfile(job.profile, payload.profile, currentWaiter.profile, {
        number: item.number, position: job.currentIndex + 1,
      });
      currentWaiter.resetTimer();
      currentWaiter.trackProgress(payload.completedPages);
    }

    if (payload.final) {
      if (currentWaiter && currentWaiter.chapterId === item.id) {
        currentWaiter.resolve({
          ok: Boolean(payload.ok),
          status: payload.status || (payload.ok ? "complete" : "failed"),
          completedPages: Number(payload.completedPages) || 0,
          pageCount: Number(payload.pageCount) || 0,
          error: payload.error || "",
          errorCode: payload.errorCode || "",
          recoveryPage: Number(payload.recoveryPage) || 0,
          deferredPages: payload.deferredPages,
          aborted: Boolean(payload.aborted),
        });
      }
      return true;
    }

    item.status = "downloading";
    if (payload.phase) item.phase = String(payload.phase);
    if (item.recovery && payload.completedPages > item.completedPages) {
      item.recovery = { ...item.recovery, resumed: true };
    }
    if (typeof payload.completedPages === "number") item.completedPages = payload.completedPages;
    if (typeof payload.pageCount === "number") item.pageCount = payload.pageCount;
    if (payload.error) item.error = String(payload.error);
    void broadcast(job);
    return true;
  }

  function handleTabRemoved(tabId) {
    if (closingTabIds.has(tabId)) return;
    if (!activeJob || activeJob.status !== "running") return;
    if (activeJob.workerTabId === tabId) {
      activeJob.workerTabId = null;
      activeJob.workerGroupId = null;
      activeJob.workerLastUrl = "";
      activeJob.usingBackgroundTab = false;
    }
    if (currentWaiter && currentWaiter.tabId === tabId) {
      currentWaiter.tabClosed = true;
      currentWaiter.onTabClosed?.();
      currentWaiter.resolve({
        ok: false,
        status: "failed",
        errorCode: TAB_CLOSED_ERROR_CODE,
        error: TAB_CLOSED_ERROR_MESSAGE,
      });
    }
  }

  // Capture ownership at dispatch so late responses cannot affect another
  // job. Tab progress and headless page results never merge these counters.
  function beginLlmCall(tabId, trace) {
    const job = activeJob;
    if (!job || job.status !== "running" || job.cancelled || job.mode === "original" ||
        !trace || trace.jobId !== job.jobId || !Number.isSafeInteger(trace.pageIndex) || trace.pageIndex < 0) return;
    const chapter = job.currentIndex;
    if (chapter < 0) return;
    if (Number.isInteger(tabId)) {
      if (currentWaiter?.tabId !== tabId || currentWaiter.jobId !== job.jobId ||
          currentWaiter.chapterId !== job.items[chapter].id) return;
    } else if (!job.headlessTask) return;
    return {
      signal: Number.isInteger(tabId) ? currentWaiter.llmSignal : job.headlessSignal,
      record(requests, metrics, success) {
        if (activeJob !== job || job.status !== "running" || job.cancelled || !requests.length) return;
        job.llmProfile ??= createBatchLlmProfile();
        job.llmProfile.record(chapter, trace.pageIndex, requests, metrics, success);
      },
    };
  }

  function touchWorkerActivity(tabId) {
    if (!activeJob || activeJob.status !== "running") return;
    if (currentWaiter && typeof tabId === "number" && currentWaiter.tabId === tabId) {
      currentWaiter.resetTimer();
    }
  }

  return {
    startBatch,
    isWorkerTab,
    cleanupOrphanWorkers,
    cancelBatch,
    getState: () => snapshotJob(activeJob),
    handleWorkerProgress,
    finishWorker,
    handleTabRemoved,
    beginLlmCall,
    touchWorkerActivity,
    waitForIdle: () => activeJob?.promise || Promise.resolve(),
  };
}
