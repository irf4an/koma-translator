import { result, withHistory } from "../shared/yomichi-store.js";
import { t, setUiLang } from "../shared/i18n.js";
import { PREFERENCE_KEY } from "../shared/consts.js";

const id = "yomichi.releases";
let queue = Promise.resolve();

// Consume the intent transactionally before delivery. A restart or two
// simultaneous refreshes must never replay the same desktop alert.
async function sync() {
  const settings = await chrome.storage.local.get(["watchDesktop", "watchPrivate"]);
  const desktop = settings.watchDesktop === true &&
    await chrome.permissions.contains({ permissions: ["notifications"] });
  const { count, releases } = await withHistory(["watches", "summaries", "works"], "readwrite", async db => {
    const rows = await result(db.watches.index("unseen").getAll(1));
    const releases = [];
    const seen = new Set();
    const unique = new Set();
    for (const row of rows) {
      const key = row.conflict ? await result(db.works.index("members").getKey(row.sourceKey)) || row.sourceKey :
        row.groupId || row.sourceKey;
      unique.add(key);
      if (!row.pendingNotice) continue;
      db.watches.put({ ...row, pendingNotice: false });
      if (desktop && !row.paused && !row.failure && !seen.has(key)) {
        seen.add(key);
        releases.push(row);
      }
    }
    if (releases.length === 1 && settings.watchPrivate === false)
      releases[0].title = (await result(db.summaries.get(releases[0].sourceKey)))?.latest.title;
    return { count: unique.size, releases };
  });
  await chrome.action.setBadgeText({ text: count ? String(count) : "" });
  await chrome.storage.local.set({ "yomichi.badge": count });
  if (!chrome.notifications) return;
  if (!desktop) return chrome.notifications.clear(id);
  if (!count) return chrome.notifications.clear(id);
  if (!releases.length) return;
  const key = PREFERENCE_KEY.SYSTEM_LANGUAGE;
  setUiLang((await chrome.storage.sync.get(key))[key]);
  const message = releases.length === 1 && releases[0].title ?
    releases[0].title + " · " + t("watchRelease") + " " + (releases[0].releaseLabel || "") + " · " + releases[0].sourceKey.split("|")[0] :
    t("watchCount").replace("{n}", releases.length);
  await chrome.notifications.create(id, { type: "basic", title: "Yomichi",
    iconUrl: chrome.runtime.getURL("img/icon128.png"), message });
}

export function syncNotices() {
  queue = queue.then(sync).catch(() => {});
  return queue;
}

function openUpdates(key) {
  if (key !== id) return;
  void chrome.notifications.clear(id);
  void chrome.tabs.create({ url: chrome.runtime.getURL("src/reader/reader.html#history-updates") });
}
function registerClick() {
  if (chrome.notifications && !chrome.notifications.onClicked.hasListener(openUpdates))
    chrome.notifications.onClicked.addListener(openUpdates);
}
registerClick();
chrome.permissions?.onAdded?.addListener(registerClick);
chrome.permissions?.onRemoved?.addListener(change => {
  if (change.permissions?.includes("notifications")) void chrome.storage.local.set({ watchDesktop: false });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.watchDesktop?.newValue === false || changes.watchPrivate?.newValue === true))
    void chrome.notifications?.clear(id);
});
