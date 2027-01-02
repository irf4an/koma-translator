import { MESSAGE, PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { hostOf } from "../shared/storage.js";

const pending = new Map();

async function eligible(tabId, url, batchManager) {
  const host = hostOf(url);
  if (!host) return false;
  const [tab, settings, access, worker] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.storage.local.get([PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES]),
    hasSiteAccess(host),
    batchManager.isWorkerTab(tabId),
  ]);
  return tab.url === url && !tab.pendingUrl && !tab.incognito && !tab.discarded && !worker &&
    resolveSiteFeatures(host, settings, access).yomichi;
}

// Bind the request to a document, not just a tab URL (reloads reuse URLs).
async function documentAt(tabId, url) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] }, args: [url],
    func: expected => location.href === expected && !document.prerendering,
  });
  return frame?.result && frame.documentId;
}

export async function requestResumeScan(payload, sender, batchManager) {
  const { tabId, url, version } = payload ?? {};
  const view = sender.url?.split("#")[0];
  if (sender.id !== chrome.runtime.id || sender.tab?.incognito || sender.frameId > 0 ||
      !["src/popup/popup.html", "src/reader/reader.html"].some(path => view === chrome.runtime.getURL(path)) ||
      !Number.isInteger(tabId) || !Number.isSafeInteger(version) || typeof url !== "string") {
    return { status: "unavailable" };
  }
  const token = {};
  pending.set(tabId, token);
  const current = () => pending.get(tabId) === token;
  try {
    if (!await eligible(tabId, url, batchManager)) return { status: "unavailable", version };
    const documentId = await documentAt(tabId, url);
    if (!current() || !documentId) return { status: "stale", version };
    const result = await chrome.tabs.sendMessage(tabId, {
      target: "content", type: MESSAGE.YOMICHI_SCAN_LIST, payload: { url, version },
    }, { documentId });
    if (!current() || result?.version !== version || !await eligible(tabId, url, batchManager) ||
        await documentAt(tabId, url) !== documentId || !current()) return { status: "stale", version };
    return result;
  } catch {
    return { status: "unavailable", version };
  } finally {
    if (current()) pending.delete(tabId);
  }
}
