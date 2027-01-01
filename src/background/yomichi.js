import { applyPendingCover } from "./yomichi-cover.js";
import { completeArrival } from "./yomichi-arrival.js";
import { MESSAGE, PREFERENCE_KEY, YOMICHI_SAVE_FAILURE } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { getSettings, hostOf } from "../shared/storage.js";
import { isCurrentVisit, readingUrl } from "../shared/yomichi-history.js";
import { saveReaderVisit } from "../shared/yomichi-db.js";

// A transient per-tab hint is consumed only by a confirmed visit. A worker
// restart simply falls back to offering both chapters.
const pendingNext = new Map();
export function followChapter(payload, sender) {
  const tab = sender.tab;
  if (!tab?.active || tab.incognito || sender.frameId !== 0 || !sender.documentId ||
      sender.documentLifecycle !== "active" || !payload?.from || readingUrl(tab.url) !== payload.from ||
      !payload.to || readingUrl(payload.to) !== payload.to || new URL(payload.to).origin !== sender.origin ||
      new URL(payload.from).origin !== sender.origin) return;
  const entry = { from: payload.from, to: payload.to, stamp: payload.stamp, at: Date.now() };
  pendingNext.set(tab.id, entry);
  setTimeout(() => { if (pendingNext.get(tab.id) === entry) pendingNext.delete(tab.id); }, 60000);
}

export async function recordReading(visit, sender, batchManager) {
  const tab = sender.tab;
  if (!isCurrentVisit(visit) || sender.frameId !== 0 || !sender.documentId ||
      sender.documentLifecycle !== "active" || !Number.isInteger(tab?.id) ||
      !tab.active || tab.incognito || tab.discarded || tab.pendingUrl) return false;

  // After pushState, sender.url can still describe the original document.
  // Only accept a reader in the sender's origin, using Chrome's current tab URL.
  const expected = readingUrl(tab.url);
  if (!expected || new URL(expected).origin !== sender.origin) return false;
  const host = hostOf(expected);
  const [worker, settings, access] = await Promise.all([
    batchManager.isWorkerTab(tab.id),
    getSettings([PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES]),
    hasSiteAccess(host),
  ]);
  if (worker || !resolveSiteFeatures(host, settings, access).yomichi) return false;

  // A reload can replace a document without changing its URL. Ask only the
  // exact document that started the dwell for its freshly checked metadata.
  const [chapter, current, win] = await Promise.all([
    chrome.tabs.sendMessage(tab.id, {
      target: "content", type: MESSAGE.YOMICHI_CONFIRM_READING, payload: visit,
    }, { documentId: sender.documentId }),
    chrome.tabs.get(tab.id),
    chrome.windows.get(tab.windowId),
  ]);
  if (!win.focused || current.windowId !== tab.windowId || !current.active || current.incognito ||
      current.discarded || current.pendingUrl || readingUrl(current.url) !== expected ||
      chapter?.readerUrl !== expected || !isCurrentVisit(visit)) return false;
  try {
    const click = pendingNext.get(tab.id);
    pendingNext.delete(tab.id);
    const saved = await saveReaderVisit(chapter, visit, click);
    if (!saved) return "ignored";
    void applyPendingCover(chapter, visit.lastReadAt)?.catch(() => {});
    const merged = await completeArrival(sender, chapter, visit).catch(() => null);
    if (merged) return { outcome: "saved", merged };
    return saved.announce ? { outcome: "saved", announce: true } : "saved";
  } catch {
    // Keep reader URLs, titles and IDB errors out of translation diagnostics.
    await chrome.storage.session?.set({ [YOMICHI_SAVE_FAILURE]: true }).catch(() => {});
    return "failed";
  }
}
