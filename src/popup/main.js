import {
  DEFAULT_VALUE, ENGINE_MODES, MESSAGE, PREFERENCE_KEY, SOURCE_LANGS, TARGET_LANGS,
  YOMICHI_HISTORY_CHANGED,
} from "../shared/consts.js";
import { getSettings, setSettings, hostOf } from "../shared/storage.js";
import { hostToMatchPattern, isKnownComicHost } from "../shared/sites.js";
import { customListCandidate, hasSiteAccess, isResumePage, resolveSiteFeatures } from "../shared/site-features.js";
import { getStorageStats } from "../shared/chapter-db.js";
import { setUiLang, t, uiLang } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEMES, UI_THEME_CSS } from "../shared/ui-theme.js";
import { el, engineInfo, fillSelect, ICON, setSelectValue } from "./ui.js";

const root = document.getElementById("root");
// The popup viewport measures the popup itself. Use the display's work area
// and allow about 80px for browser controls above an 800px desktop tab.
if (screen.availWidth < 1500 || screen.availHeight < 880) {
  document.documentElement.style.setProperty("--popup-scale", "0.85");
}
const find = (selector) => root.querySelector(selector);
const translate = find(".translate-panel");
const tabs = find(".tabs");
const from = find('[data-setting="fromLang"]');
const to = find('[data-setting="toLang"]');
const engine = find('[data-setting="engineMode"]');
const sidebar = find(".site-row input");
const featureSwitches = root.querySelectorAll("input[data-feature]");
const readingLabel = find(".current-reading");
const historyLink = find(".history-link");
const resumeStart = find(".resume-start");
const teachStart = find(".teach-start");
const teachForget = find(".teach-forget");
const teachNote = find(".teach-note");
const resumeDialog = find(".resume-dialog");
let resumeSession = 0;
const shortcut = find(".engine");
const closeButton = find(".close-popup");
const libraryMeta = find(".library-row-meta");
const cacheKey = "koma.popup.display.v1";
const displayKeys = [
  PREFERENCE_KEY.UI_THEME, PREFERENCE_KEY.SYSTEM_LANGUAGE,
  PREFERENCE_KEY.FROM_LANG, PREFERENCE_KEY.TO_LANG,
  PREFERENCE_KEY.ENGINE_MODE, PREFERENCE_KEY.SHOW_SITES_SIDEBAR,
];

// Cache only the visible controls. chrome.storage remains authoritative.
const initial = getSettings(displayKeys);
const display = {};
let cached = "";
try {
  cached = localStorage.getItem(cacheKey) || "";
  const values = JSON.parse(cached || "{}");
  for (const key of displayKeys) {
    if (typeof values[key] === typeof DEFAULT_VALUE[key]) display[key] = values[key];
  }
} catch {
  // A denied or invalid cache must not prevent opening the popup.
}

// Preserve newer sync events if they race the initial storage read.
let changedDuringLoad = {};
const saving = new Map();
let language;
let siteLabel = "";
let siteHost = "";
let siteVersion = 0;
let siteTab;
let currentReading;
let readingHint;
let missingOrigins = [];
let stats;
let needsKey = false;
let settingsVersion = 0;
let keyVersion = 0;

function cacheDisplay() {
  const json = JSON.stringify(display);
  if (cached === json) return;
  try {
    localStorage.setItem(cacheKey, json);
    cached = json;
  } catch {
    // Continue with synchronized preferences only.
  }
}

function applyTheme(value) {
  const theme = normalizeUiTheme(value);
  document.documentElement.dataset.mtTheme = theme;
  const option = find(`.theme-option input[value="${theme}"]`);
  if (option) option.checked = true;
}

async function updateWatchCount() {
  const button = find(".watch-count");
  const count = await chrome.action.getBadgeText({});
  button.hidden = !count;
  button.textContent = t("watchCount").replace("{n}", count) + " ↗";
}
find(".watch-count").onclick = () => chrome.tabs.create({
  url: chrome.runtime.getURL("src/reader/reader.html#history-updates"),
});
function refreshLabels() {
  setUiLang(display[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  if (language === uiLang()) return;
  language = uiLang();
  void updateWatchCount();
  if (resumeDialog.open) resumeDialog.close();
  document.documentElement.lang = language;
  for (const node of root.querySelectorAll("[data-label]")) node.textContent = t(node.dataset.label);
  find(".site-label").textContent = t("showSitesSidebar");
  for (const control of featureSwitches) {
    const label = t(control.dataset.feature === "translation" ? "toggleSite" : "toggleYomichi");
    control.setAttribute("aria-label", label);
    control.title = control.dataset.feature === "yomichi" ? t("historyHint") : label;
  }
  closeButton.title = t("popupClose");
  closeButton.setAttribute("aria-label", closeButton.title);
  engine.setAttribute("aria-label", t("engineMode"));
  updateEngineNote();
  updateSite();
  updateReading();
  updateLibrary();
}

function updateEngineNote() {
  shortcut.querySelector(".engine-key").hidden = !needsKey;
  shortcut.title = t(needsKey ? "byokMissingKey" : "sectionByok");
  shortcut.setAttribute("aria-label", t(needsKey ? "byokAddKey" : "sectionByok"));
}

async function checkKey() {
  const version = ++keyVersion;
  needsKey = false;
  updateEngineNote();
  if (engine.value !== "byok") return;
  const keys = await chrome.storage.sync.get([PREFERENCE_KEY.BYOK_PROVIDER, PREFERENCE_KEY.BYOK_API_KEY]).catch(() => null);
  if (!keys || version !== keyVersion) return;
  needsKey = engineInfo({ ...keys, [PREFERENCE_KEY.ENGINE_MODE]: "byok" }).missingRequiredKey;
  updateEngineNote();
}

function syncControls() {
  applyTheme(display[PREFERENCE_KEY.UI_THEME]);
  refreshLabels();
  for (const node of [from, to, engine, sidebar]) {
    const key = node.dataset.setting;
    const value = saving.get(key) ?? display[key] ?? DEFAULT_VALUE[key];
    if (node === sidebar) node.checked = value;
    else setSelectValue(node, value);
  }
}

function updateLibrary() {
  if (!stats) return;
  const { chapterCount, totalBytes } = stats;
  const label = chapterCount === 1 ? "chapter" : t("readerChaptersCount");
  libraryMeta.textContent = chapterCount + " " + label + " · " + formatBytesMb(totalBytes);
}

function updateSite() {
  find("#site-status").textContent = siteLabel ? t(siteLabel) : "…";
  find(".host").classList.toggle("active", siteLabel === "popupActive");
  find(".perm-banner")?.remove();
  if (missingOrigins.length) translate.prepend(createPermissionBanner(missingOrigins));
}

function readingTime(stamp) {
  const minutes = Math.floor(Math.max(0, Date.now() - stamp) / 60000);
  const relative = new Intl.RelativeTimeFormat(uiLang(), { numeric: "auto", style: "short" });
  if (!minutes) return relative.format(0, "second");
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
  if (minutes < 43200) return relative.format(-Math.floor(minutes / 1440), "day");
  return new Intl.DateTimeFormat(uiLang(), { dateStyle: "medium" }).format(stamp);
}

function updateReading() {
  const hint = readingHint;
  const review = hint && !hint.linked;
  readingLabel.hidden = !currentReading;
  readingLabel.textContent = readingLabel.title = !currentReading ? "" : currentReading.saveFailed
    ? t("historySaveFailed") : currentReading.chapterLabel + " · " + currentReading.title;
  historyLink.querySelector("[data-label]").textContent = t(review ? "historyReviewShort" : "readingHistory");
  historyLink.title = t(review ? "historyReviewHere" : "readingHistory");
  historyLink.setAttribute("aria-label", historyLink.title);
  const heading = find(".reading-hint");
  const detail = find(".reading-detail");
  heading.hidden = !hint;
  heading.textContent = !hint ? "" : hint.count ? t("historyPossibleMany").replace("{n}", hint.count)
    : t(hint.linked ? "historyElsewhere" : "historyPossible");
  detail.hidden = !hint?.host;
  find(".reading-host").textContent = hint?.host || "";
  find(".reading-chapter").textContent = hint?.chapterLabel || "";
  const time = detail.querySelector("time");
  time.textContent = hint?.host ? readingTime(hint.lastReadAt) : "";
  time.dateTime = hint?.host ? new Date(hint.lastReadAt).toISOString() : "";
  detail.title = hint?.host ? [hint.host, hint.chapterLabel, time.textContent].join(" · ") : "";
}

function resetReading() {
  find(".position-setting").hidden = true;
  find(".position-retry").hidden = true;
  find(".position-label").textContent = "";
  ++siteVersion;
  if (resumeDialog.open) resumeDialog.close();
  resumeStart.hidden = true;
  teachStart.hidden = teachForget.hidden = teachNote.hidden = true;
  if (!currentReading) return;
  currentReading = readingHint = null;
  updateReading();
}

async function stillActive(tab, version) {
  if (version !== siteVersion) return false;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (version !== siteVersion) return false;
  if (active?.id === tab.id && active.url === tab.url && !active.incognito) return true;
  resetReading();
  return false;
}

async function loadSite() {
  resetReading();
  const version = siteVersion;
  // The optional banner can involve waking a cold service worker. Only the
  // active host grant is required before querying the reader.
  const prefs = chrome.storage.local.get([PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES,
    "yomichi.auto.mangafire.to", "yomichi.auto.webtoons.com"]).catch(() => ({}));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (version !== siteVersion) return;
  const host = hostOf(tab?.url || "");
  const domain = find(".domain");
  domain.textContent = domain.title = host || "";
  domain.hidden = !host;
  // Built-in hosts need no custom registry lookup to start the permission check.
  const builtin = host && isKnownComicHost(host);
  const grant = builtin && hasSiteAccess(host);
  const local = await prefs;
  const registered = Boolean(builtin || (host && isKnownComicHost(host, local[PREFERENCE_KEY.CUSTOM_SITES])));
  const access = registered && await (grant || hasSiteAccess(host));
  if (version !== siteVersion) return;
  siteTab = tab;
  siteHost = host;
  const features = resolveSiteFeatures(host, local, access);
  for (const control of featureSwitches) {
    control.checked = features[control.dataset.feature];
    control.disabled = !features.available;
  }
  missingOrigins = registered && !access ? [hostToMatchPattern(host)] : [];
  void fetchMissingPermissions().then(origins => {
    if (version !== siteVersion || !origins.length) return;
    missingOrigins = [...new Set([...missingOrigins, ...origins])];
    updateSite();
  });
  siteLabel = !registered ? "siteInactive" : !access ? "popupAccess" : "popupActive";
  updateSite();
  if (features.yomichi && !tab.incognito) {
    const custom = customListCandidate(tab.url);
    resumeStart.hidden = !isResumePage(tab.url) && !custom;
    if (custom) {
      const key = "yomichi.pattern.v1." + new URL(tab.url).origin;
      chrome.storage.local.get(key).then(saved => {
        if (version !== siteVersion) return;
        teachStart.hidden = false;
        teachForget.hidden = !saved[key];
      }).catch(() => {});
    }
    const result = await chrome.tabs.sendMessage(tab.id, {
      target: "content", type: MESSAGE.GET_STATE,
    }).catch(() => null);
    const reading = result?.reading;
    if (!result?.ok || !result.yomichi || !reading?.title || !reading.chapterLabel || version !== siteVersion) return;
    // Fetch code alongside tab validation only for a confirmed, saved reading.
    const lookup = !reading.saveFailed && import(chrome.runtime.getURL("dist/popup-yomichi.bundle.js")).catch(() => null);
    if (!await stillActive(tab, version)) return;
    currentReading = reading;
    updateReading();
    if (reading.saveFailed) return;
    let onPosition;
    if (/(^|\.)(mangafire\.to|webtoons\.com)$/i.test(host)) {
      const setting = find(".position-setting");
      const toggle = setting.querySelector("input");
      const key = "yomichi.auto." + host.replace(/^www\./, "");
      toggle.checked = local[key] === true;
      toggle.onchange = () => chrome.storage.local.set({ [key]: toggle.checked });
      setting.hidden = false;
      find(".position-label").textContent = "";
      onPosition = pos => {
        if (version !== siteVersion) return;
        find(".position-label").textContent = pos.page ? t("positionPage") + " " + pos.page : t("positionSaved");
        const retry = find(".position-retry");
        const request = action => chrome.tabs.sendMessage(tab.id, {
          target: "content", type: MESSAGE.YOMICHI_POSITION, payload: { request: action, position: pos },
        }, { frameId: 0 }).catch(() => false);
        request("check").then(ok => {
          if (!ok || version !== siteVersion) return;
          retry.hidden = false;
          retry.onclick = async () => {
            retry.hidden = true;
            if (await stillActive(tab, version) && await request("resume")) window.close();
          };
        });
      };
    }
    // The active label and ordinary history link work independently of the
    // optional lookup. Keep the matching code off the popup's startup path.
    const hint = await lookup
      .then(module => version === siteVersion && module?.lookupHint(tab.url, reading, onPosition))
      .catch(() => null);
    if (!hint || !await stillActive(tab, version)) return;
    readingHint = hint;
    updateReading();
  }
}

function formatBytesMb(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 MB";
  const mb = value / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

async function fetchMissingPermissions() {
  if (typeof chrome.permissions?.contains !== "function") return [];
  const origins = new Set();
  try {
    const res = await chrome.runtime.sendMessage({
      target: "background",
      type: MESSAGE.GET_MISSING_PERMISSIONS,
    });
    for (const origin of res?.origins || []) origins.add(origin);
  } catch {}
  const checks = await Promise.all([...origins].map(async (origin) => {
    const granted = await chrome.permissions.contains({ origins: [origin] }).catch(() => true);
    return granted ? null : origin;
  }));
  return checks.filter(Boolean);
}

function createPermissionBanner(missingOrigins) {
  return el("div", { className: "perm-banner" }, [
    el("span", { className: "perm-text" }, t("sitePermissionNeeded")),
    el("button", {
      type: "button",
      className: "perm-btn",
      onclick: async () => {
        const granted = await chrome.permissions.request({ origins: missingOrigins }).catch(() => false);
        if (!granted) return;
        try {
          await chrome.runtime.sendMessage({
            target: "background",
            type: MESSAGE.CLEAR_MISSING_PERMISSION,
            payload: { origins: missingOrigins },
          });
        } catch {}
        await loadSite();
      },
    }, t("sitePermissionGrant")),
  ]);
}

function setTab(tab) {
  translate.hidden = tab !== "translate";
  for (const button of tabs.children) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function showTranslate() {
  ++settingsVersion;
  find(".settings-panel")?.remove();
  setTab("translate");
}

async function showSettings(openEngine = false) {
  const version = ++settingsVersion;
  const result = await Promise.all([import("./settings.js"), getSettings()]).catch(() => null);
  if (version !== settingsVersion) return;
  find(".save-error").hidden = Boolean(result);
  if (!result) return;
  const [{ createSettingsPanel }, settings] = result;
  const previous = find(".settings-panel");
  const focused = document.activeElement;
  const label = focused?.matches("select") && focused.getAttribute("aria-label");
  const panel = createSettingsPanel(settings, {
    applyTheme, openEngine,
    refresh: () => {
      if (panel.isConnected) void showSettings();
    },
  });
  previous?.remove();
  setTab("settings");
  tabs.before(panel);
  const section = panel.querySelector(".acc-head.is-open");
  section?.parentElement.scrollIntoView({ block: "nearest" });
  if (openEngine) {
    const keyInput = needsKey && panel.querySelector('#engine input[type="password"]');
    (keyInput || section)?.focus();
  } else if (label) {
    const match = [...panel.querySelectorAll("select")].find(node => node.getAttribute("aria-label") === label);
    (match || panel.querySelector(".sys-row select"))?.focus();
  }
}

// Let Chrome resolve tab state and site access while native controls are built.
const firstSite = loadSite();
const style = document.createElement("style");
style.textContent = UI_THEME_CSS + UI_THEMES.map(({ id }) =>
  `html[data-art-ready][data-mt-theme="${id}"] { --popup-sumi: url("../../img/sumi-popup-${id}.webp"); }`
).join("");
document.head.appendChild(style);

for (const node of root.querySelectorAll("[data-icon]")) node.innerHTML = ICON[node.dataset.icon];
fillSelect(from, SOURCE_LANGS);
fillSelect(to, TARGET_LANGS);
fillSelect(engine, ENGINE_MODES);
syncControls();

closeButton.onclick = () => window.close();
find(".resume-close").onclick = closeButton.onclick;
find(".resume-history").onclick = () => historyLink.click();
async function teach(forget) {
  const tab = siteTab, version = siteVersion;
  if (!await stillActive(tab, version)) return;
  const reply = await chrome.tabs.sendMessage(tab.id, { target: "content", type: MESSAGE.YOMICHI_TEACH,
    payload: { url: tab.url, forget } }, { frameId: 0 }).catch(() => null);
  if (version !== siteVersion) return;
  if (reply?.ok && !forget) return window.close();
  if (reply?.ok) teachForget.hidden = true;
  teachNote.textContent = t(reply?.ok ? "teachForgot" : "teachError");
  teachNote.hidden = false;
}
teachStart.onclick = () => teach(false);
teachForget.onclick = () => teach(true);
resumeDialog.onclose = () => {
  if (resumeDialog.open) return;
  ++resumeSession;
  find(".resume-back").onclick = null;
  find(".resume-body").replaceChildren();
  if (!resumeStart.hidden) resumeStart.focus();
};
resumeStart.onclick = async () => {
  const session = ++resumeSession;
  const version = siteVersion;
  const tab = siteTab;
  const body = find(".resume-body");
  const back = find(".resume-back");
  back.onclick = () => resumeDialog.close();
  body.textContent = t("historyLoading");
  resumeDialog.showModal();
  const current = () => session === resumeSession && resumeDialog.open && version === siteVersion;
  try {
    const module = await import(chrome.runtime.getURL("dist/popup-resume.bundle.js"));
    if (current()) module.mountResume({ tab, body, back, current, t, close: () => resumeDialog.close() });
  } catch {
    if (current()) body.textContent = t("resumeFailed");
  }
};
find(".library-row").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("src/reader/reader.html") });
historyLink.onclick = () => {
  const url = chrome.runtime.getURL("src/reader/reader.html#history");
  // Use Chrome's tab relationship to locate the row. No identifiers or
  // reading data are written to the address, storage or the manga page.
  if (readingHint) return chrome.tabs.create({ url, openerTabId: siteTab.id })
    .catch(() => chrome.tabs.create({ url }));
  return chrome.tabs.create({ url });
};
shortcut.onclick = () => showSettings(true);
find('[data-tab="translate"]').onclick = showTranslate;
find('[data-tab="settings"]').onclick = () => showSettings();

for (const control of featureSwitches) {
  control.onchange = async () => {
    control.disabled = true;
    if (control.dataset.feature === "yomichi") resetReading();
    const version = siteVersion;
    const result = await chrome.runtime.sendMessage({
      target: "background", type: MESSAGE.SET_SITE_FEATURE,
      payload: { host: siteHost, feature: control.dataset.feature, value: control.checked },
    }).catch(() => null);
    find(".save-error").hidden = Boolean(result?.ok);
    if (!result?.ok || version === siteVersion) await loadSite();
  };
}

for (const control of [from, to, engine, sidebar]) {
  control.onchange = async () => {
    const key = control.dataset.setting;
    const value = control === sidebar ? control.checked : control.value;
    saving.set(key, value);
    try {
      await setSettings({ [key]: value });
    } catch {
      find(".save-error").hidden = false;
    } finally {
      if (saving.get(key) === value) {
        saving.delete(key);
        if (display[key] !== value) syncControls();
      }
    }
  };
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[PREFERENCE_KEY.SITE_FEATURES] || changes[PREFERENCE_KEY.CUSTOM_SITES])) {
    void loadSite();
  }
  if (area === "local" && changes["yomichi.badge"]) void updateWatchCount();
  if (area !== "sync") return;
  for (const key of displayKeys) {
    if (!changes[key]) continue;
    display[key] = changes[key].newValue ?? DEFAULT_VALUE[key];
    if (changedDuringLoad) changedDuringLoad[key] = display[key];
  }
  if (displayKeys.some(key => changes[key])) {
    syncControls();
    cacheDisplay();
    find(".save-error").hidden = true;
  }
  if (changes[PREFERENCE_KEY.ENGINE_MODE] || changes[PREFERENCE_KEY.BYOK_PROVIDER] || changes[PREFERENCE_KEY.BYOK_API_KEY]) {
    void checkKey();
  }
});
chrome.permissions.onAdded.addListener(() => void loadSite());
chrome.permissions.onRemoved.addListener(() => void loadSite());
chrome.tabs.onActivated.addListener(({ windowId }) => {
  if (!siteTab || windowId === siteTab.windowId) void loadSite();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id !== siteTab?.id) return;
  if (change.url && (hostOf(change.url) !== siteHost || !resumeStart.hidden || isResumePage(change.url) ||
      customListCandidate(change.url))) return void loadSite();
  if (change.status === "complete" && isResumePage(siteTab.url)) return void loadSite();
  // Invalidate a pending result on SPA navigation without re-querying the
  // history index on page turns or scroll-driven URL changes.
  if (change.url || change.status === "loading") resetReading();
});
const historyChanges = new BroadcastChannel(YOMICHI_HISTORY_CHANGED);
historyChanges.onmessage = ({ data }) => {
  // Automatic progress updates refresh the shelf. Keep an open chapter
  // picker intact until its own recheck, even if a visit arrives meanwhile.
  if (data === "progress") return;
  if (resumeDialog.open) resumeDialog.close();
  if (currentReading && !currentReading.saveFailed) void loadSite();
};

performance.mark("koma-popup-controls-ready");

initial.then(settings => {
  for (const key of displayKeys) display[key] = changedDuringLoad[key] ?? settings[key];
  changedDuringLoad = null;
  syncControls();
  cacheDisplay();
  performance.mark("koma-popup-preferences-ready");
  void checkKey();
}).catch(() => {
  changedDuringLoad = null;
  find(".save-error").hidden = false;
});

// Keep image decoding and the offline library scan out of the reading
// lookup. A slow or unresponsive tab must not block the library footer.
function loadExtras() {
  requestAnimationFrame(() => setTimeout(() => {
    document.documentElement.dataset.artReady = "";
    void getStorageStats().then(result => {
      stats = result;
      updateLibrary();
    }).catch(() => { libraryMeta.textContent = "—"; });
  }, 0));
}
const fallback = new Promise(resolve => setTimeout(resolve, 350));
Promise.race([firstSite, fallback]).then(loadExtras, loadExtras);
