import { MESSAGE, PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { normalizeHostKey } from "../shared/sites.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { changePosition, positionState } from "../shared/yomichi-position-db.js";

export async function handlePosition(payload, sender, manager) {
  const tab = sender.tab;
  const url = readingUrl(tab?.url);
  if (!url || url !== payload.url || !sender.documentId || sender.frameId !== 0 ||
      sender.origin !== new URL(url).origin || sender.documentLifecycle !== "active" || tab.incognito) return null;
  const host = normalizeHostKey(new URL(url).host);
  const intentKey = "yomichi.open." + tab.id;
  const endKey = "yomichi.end." + host;
  const autoKey = "yomichi.auto." + host;
  const state = await positionState(url, !payload.point);
  const [settings, access, worker, current, win, intent, verified] = await Promise.all([
    chrome.storage.local.get([PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES, autoKey, endKey]),
    hasSiteAccess(host), manager.isWorkerTab(tab.id), chrome.tabs.get(tab.id), chrome.windows.get(tab.windowId),
    chrome.storage.session.get(intentKey),
    chrome.tabs.sendMessage(tab.id, { target: "content", type: MESSAGE.YOMICHI_POSITION,
      payload: { session: payload.session, writing: !!payload.point, end: payload.end === true } }, { documentId: sender.documentId }),
  ]);
  if (!verified || worker || !win.focused || !current.active || current.pendingUrl || current.discarded ||
      current.windowId !== tab.windowId || current.url !== tab.url ||
      !resolveSiteFeatures(host, settings, access).yomichi) return null;
  if (payload.point) {
    if (!state || verified.savedAt !== state.visit.lastReadAt || payload.revision !== state.revision) return null;
    const end = payload.end === true;
    if (end && (settings[endKey] !== true ||
        !(host === "mangafire.to" && payload.point.kind === "page" && payload.point.page === payload.point.total ||
          host === "webtoons.com" && payload.point.kind === "strip"))) return null;
    return await changePosition(state.visit, payload.revision, payload.point, end) ? { saved: true } : null;
  }
  const entry = intent[intentKey];
  if (entry) await chrome.storage.session.remove(intentKey);
  const mode = entry?.url === url && entry.until > Date.now() ? entry.mode : "auto";
  return { ...state, mode, endEnabled: settings[endKey] === true, autoEnabled: settings[autoKey] === true };
}
