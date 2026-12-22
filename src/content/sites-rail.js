// Lightweight launcher injected on all http(s) pages: only mounts the floating right-edge SITES drawer.
import { MESSAGE, PREFERENCE_KEY } from "../shared/consts.js";
import { getAllowList, getSettings, hostOf } from "../shared/storage.js";
import { setUiLang } from "../shared/i18n.js";
import { createSitesDrawer } from "./sites-drawer.js";

const state = {
  settings: null,
  drawer: null,
};

async function ensureDrawer({ autoShow = true } = {}) {
  const [settings, allowList] = await Promise.all([
    state.settings ? Promise.resolve(state.settings) : getSettings(),
    getAllowList(),
  ]);
  state.settings = settings;
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  if (!state.drawer) {
    state.drawer = createSitesDrawer(settings, allowList);
  } else {
    state.drawer.sync({ settings, allowList });
  }
  if (autoShow) state.drawer.show();
}

async function boot() {
  if (!hostOf(location.href)) return;
  const settings = await getSettings();
  state.settings = settings;
  if (settings[PREFERENCE_KEY.SHOW_SITES_SIDEBAR] !== false) {
    await ensureDrawer({ autoShow: true });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "content" || message.type !== MESSAGE.TOGGLE_SITES_DRAWER) return false;
  ensureDrawer({ autoShow: true })
    .then(() => {
      state.drawer.toggle();
      sendResponse({ ok: true, open: state.drawer.isOpen() });
    })
    .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === "local") {
    if (changes[PREFERENCE_KEY.CUSTOM_SITES]) {
      const fresh = await getSettings();
      state.settings = fresh;
      state.drawer?.sync({ settings: fresh });
    }
    return;
  }
  if (area !== "sync") return;
  if (changes[PREFERENCE_KEY.SHOW_SITES_SIDEBAR]) {
    const showSidebar = changes[PREFERENCE_KEY.SHOW_SITES_SIDEBAR].newValue !== false;
    if (state.settings) state.settings[PREFERENCE_KEY.SHOW_SITES_SIDEBAR] = showSidebar;
    if (showSidebar) {
      await ensureDrawer({ autoShow: true });
    } else {
      state.drawer?.hide();
    }
  }
  if (changes[PREFERENCE_KEY.UI_THEME]) {
    const theme = changes[PREFERENCE_KEY.UI_THEME].newValue;
    if (state.settings) state.settings[PREFERENCE_KEY.UI_THEME] = theme;
    state.drawer?.setTheme(theme);
  }
  if (
    changes[PREFERENCE_KEY.ALLOW_LIST] ||
    changes[PREFERENCE_KEY.PINNED_SITES] ||
    changes[PREFERENCE_KEY.HIDDEN_SITES]
  ) {
    if (state.drawer) {
      const [fresh, allowList] = await Promise.all([getSettings(), getAllowList()]);
      state.settings = fresh;
      state.drawer.sync({ settings: fresh, allowList });
    }
  }
  if (changes[PREFERENCE_KEY.SYSTEM_LANGUAGE]) {
    const fresh = await getSettings();
    state.settings = fresh;
    setUiLang(fresh[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
    state.drawer?.refreshLabels();
  }
});

void boot();
