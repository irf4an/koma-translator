// Lightweight launcher injected on all http(s) pages: only mounts the floating right-edge SITES drawer.
import { MESSAGE, PREFERENCE_KEY } from "../shared/consts.js";
import { hostOf } from "../shared/storage.js";
import { setUiLang } from "../shared/i18n.js";
import { createSitesDrawer } from "./sites-drawer.js";

// This launcher runs on every page. Only read preferences used by the sites hub.
const { SHOW_SITES_SIDEBAR, SYSTEM_LANGUAGE, UI_THEME, CUSTOM_SITES } = PREFERENCE_KEY;
let drawer;
const ready = Promise.all([
  chrome.storage.sync.get([SHOW_SITES_SIDEBAR, SYSTEM_LANGUAGE, UI_THEME]),
  chrome.storage.local.get([CUSTOM_SITES]),
]).then(([sync, local]) => {
  const settings = { ...sync, ...local };
  setUiLang(settings[SYSTEM_LANGUAGE]);
  if (hostOf(location.href) && settings[SHOW_SITES_SIDEBAR] !== false) {
    drawer = createSitesDrawer(settings);
  }
  return settings;
});

function showDrawer(settings) {
  drawer ??= createSitesDrawer(settings);
  drawer.show();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "content" || message.type !== MESSAGE.TOGGLE_SITES_DRAWER) return false;
  ready
    .then((settings) => {
      showDrawer(settings);
      drawer.toggle();
      sendResponse({ ok: true, open: drawer.isOpen() });
    })
    .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  const settings = await ready;
  if (area === "local" && changes[CUSTOM_SITES]) {
    settings[CUSTOM_SITES] = changes[CUSTOM_SITES].newValue ?? [];
    drawer?.sync({ settings });
  }
  if (area !== "sync") return;
  if (changes[UI_THEME]) {
    settings[UI_THEME] = changes[UI_THEME].newValue;
    drawer?.setTheme(settings[UI_THEME]);
  }
  if (changes[SYSTEM_LANGUAGE]) {
    settings[SYSTEM_LANGUAGE] = changes[SYSTEM_LANGUAGE].newValue;
    setUiLang(settings[SYSTEM_LANGUAGE]);
    drawer?.refreshLabels();
  }
  if (changes[SHOW_SITES_SIDEBAR]) {
    settings[SHOW_SITES_SIDEBAR] = changes[SHOW_SITES_SIDEBAR].newValue;
    if (settings[SHOW_SITES_SIDEBAR] === false) drawer?.hide();
    else showDrawer(settings);
  }
});
