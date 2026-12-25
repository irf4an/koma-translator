import { PREFERENCE_KEY } from "../shared/consts.js";
import { getSettings, hostOf } from "../shared/storage.js";
import { hostToMatchPattern, isKnownComicHost, prepareSiteOpen } from "../shared/sites.js";
import { setUiLang } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";
import { createSitesHub } from "../shared/sites-hub.js";
import { SITES_CSS } from "../shared/sites-style.js";

function applyTheme(theme) {
  document.documentElement.dataset.mtTheme = normalizeUiTheme(theme);
}

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch {
    return null;
  }
}

async function handleOpenSite(site, { newTab = false } = {}) {
  const { url } = await prepareSiteOpen(site);
  if (newTab) {
    await chrome.tabs.create({ url });
    return;
  }
  const activeTab = await getActiveTab();
  if (activeTab?.id != null) {
    try {
      await chrome.tabs.update(activeTab.id, { url });
      return;
    } catch {}
  }
  await chrome.tabs.create({ url });
}

async function requestAccess(host) {
  const pattern = hostToMatchPattern(host);
  if (!pattern || isKnownComicHost(host, [])) return true;
  return chrome.permissions.request({ origins: [pattern] }).catch(() => false);
}

async function init() {
  const style = document.createElement("style");
  style.textContent = UI_THEME_CSS + SITES_CSS;
  document.head.appendChild(style);
  const settings = await getSettings();
  applyTheme(settings[PREFERENCE_KEY.UI_THEME]);
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  const root = document.getElementById("root");
  root.className = "sites-hub";
  const hub = createSitesHub({
    root,
    settings,
    getCurrentTab: getActiveTab,
    requestAccess,
    openSite(site, event) {
      event.preventDefault();
      const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1;
      return handleOpenSite(site, { newTab });
    },
  });

  let revision = 0;
  async function refreshHost() {
    const id = ++revision;
    const active = await getActiveTab();
    if (id === revision) hub.setHost(hostOf(active?.url || "") || "");
  }
  chrome.tabs.onActivated?.addListener(refreshHost);
  chrome.tabs.onUpdated?.addListener((id, change, tab) => {
    if (tab.active && (change.url || change.status === "complete")) void refreshHost();
  });
  void refreshHost();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync") {
      if (PREFERENCE_KEY.UI_THEME in changes) applyTheme(changes[PREFERENCE_KEY.UI_THEME].newValue);
      if (PREFERENCE_KEY.SYSTEM_LANGUAGE in changes) {
        setUiLang(changes[PREFERENCE_KEY.SYSTEM_LANGUAGE].newValue);
        hub.mountShell();
      }
    }
    if (area === "local" && PREFERENCE_KEY.CUSTOM_SITES in changes) {
      settings[PREFERENCE_KEY.CUSTOM_SITES] = changes[PREFERENCE_KEY.CUSTOM_SITES].newValue || [];
      hub.refresh();
    }
  });
}

init().catch((error) => {
  const root = document.getElementById("root");
  if (root) root.textContent = String(error);
});
