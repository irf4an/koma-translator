import {
  DEFAULT_VALUE, ENGINE_MODES, MESSAGE, PREFERENCE_KEY, SOURCE_LANGS, TARGET_LANGS,
} from "../shared/consts.js";
import { getSettings, setSettings, hostOf } from "../shared/storage.js";
import { hostToMatchPattern, isKnownComicHost } from "../shared/sites.js";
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

function refreshLabels() {
  setUiLang(display[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  if (language === uiLang()) return;
  language = uiLang();
  document.documentElement.lang = language;
  for (const node of root.querySelectorAll("[data-label]")) node.textContent = t(node.dataset.label);
  find(".site-label").textContent = t("showSitesSidebar");
  closeButton.title = t("popupClose");
  closeButton.setAttribute("aria-label", closeButton.title);
  engine.setAttribute("aria-label", t("engineMode"));
  updateEngineNote();
  updateSite();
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

async function loadSite() {
  const [[tab], local] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    chrome.storage.local.get([PREFERENCE_KEY.CUSTOM_SITES]).catch(() => ({})),
  ]);
  const host = hostOf(tab?.url || "");
  const domain = find(".domain");
  domain.textContent = domain.title = host || "";
  domain.hidden = !host;
  const registered = Boolean(host && isKnownComicHost(host, local[PREFERENCE_KEY.CUSTOM_SITES]));
  if (!registered) {
    siteLabel = "siteInactive";
    updateSite();
  }
  missingOrigins = await fetchMissingPermissions(host, registered);
  if (registered) siteLabel = missingOrigins.length ? "popupAccess" : "popupActive";
  updateSite();
}

function formatBytesMb(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 MB";
  const mb = value / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

async function fetchMissingPermissions(host, isRegisteredHost) {
  if (typeof chrome.permissions?.contains !== "function") return [];
  const origins = new Set();
  if (isRegisteredHost && host) {
    const pattern = hostToMatchPattern(host);
    if (pattern) origins.add(pattern);
  }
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
find(".library-row").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("src/reader/reader.html") });
shortcut.onclick = () => showSettings(true);
find('[data-tab="translate"]').onclick = showTranslate;
find('[data-tab="settings"]').onclick = () => showSettings();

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

// Start the three independent tasks once the native controls have had a frame.
requestAnimationFrame(() => setTimeout(() => {
  document.documentElement.dataset.artReady = "";
  void loadSite();
  void getStorageStats().then(result => {
    stats = result;
    updateLibrary();
  }).catch(() => { libraryMeta.textContent = "—"; });
}, 0));
