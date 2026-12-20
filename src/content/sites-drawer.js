// Floating right-edge Comic Sites drawer (Shadow DOM), mirroring the left MANGA drawer.
import { PREFERENCE_KEY } from "../shared/consts.js";
import { setSettings } from "../shared/storage.js";
import {
  SITE_CATEGORIES,
  SITE_LANG_OPTIONS,
  buildCustomSite,
  filterAndSortSites,
  mergeSites,
  prepareSiteOpen,
} from "../shared/sites.js";
import { setUiLang, t } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";

const HOST_ID = "mt-sites-drawer-host";
const VISIBLE_FILTERS = ["all", "manga", "manhwa", "manhua", "raw"];

const ICON = {
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`,
  plus: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  close: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  // Distinct semantic icons per comic format:
  // Manga: open two-page book spread
  manga: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17.5H4.5A2.5 2.5 0 0 0 2 22z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17.5h7.5A2.5 2.5 0 0 1 22 22z"/></svg>`,
  // Manhwa: stacked vertical webtoon strip panels
  manhwa: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="5.5" rx="1"/><rect x="6" y="10" width="12" height="5.5" rx="1"/><path d="M6 19.5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v2H6z"/></svg>`,
  // Manhua: classic rolled scroll
  manhua: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h11a2 2 0 0 1 0 4H8"/><path d="M8 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8"/><path d="M6 17H4.5a1.5 1.5 0 0 0 0 3H8"/><line x1="10" y1="11.5" x2="15.5" y2="11.5"/><line x1="10" y1="15" x2="14" y2="15"/></svg>`,
  // Raw: untranslated original language script page
  raw: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14"/><path d="M12 4v3"/><path d="M7.5 7c.5 4.2 2.8 7.6 7.5 10"/><path d="M16.5 7c-.8 4.4-3.7 7.8-9 10.5"/></svg>`,
};

const FILTER_LABEL_KEY = {
  all: "filterAll",
  manga: "filterManga",
  manhwa: "filterManhwa",
  manhua: "filterManhua",
  raw: "filterRaw",
};

const LANG_OPTION_LABEL_KEY = {
  auto: "siteLangAuto",
  en: "siteLangEn",
  ja: "siteLangJa",
  ko: "siteLangKo",
  "zh-CN": "siteLangZhCn",
};

const RAW_LANG_TAG = {
  ja: "JP",
  ko: "KR",
  "zh-CN": "CN",
  "zh-TW": "TW",
};

const DRAWER_CSS = `
${UI_THEME_CSS}

:host {
  all: initial;
  position: fixed;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2147483647;
  pointer-events: none;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.mt-rdrawer-scope {
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  color-scheme: light;
}

.mt-rdrawer {
  display: flex;
  align-items: center;
  pointer-events: auto;
  transform: translateX(calc(100% - 30px));
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.mt-rdrawer[hidden] {
  display: none;
}

.mt-rdrawer[data-open="1"] {
  transform: translateX(0);
}

.mt-rdrawer-tab {
  all: unset;
  box-sizing: border-box;
  width: 30px;
  height: 80px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--mt-ui-accent);
  color: var(--mt-ui-surface);
  font: 800 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  -webkit-font-smoothing: antialiased;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  border: 2px solid var(--mt-ui-ink);
  border-right: 0;
  box-shadow: -3px 3px var(--mt-ui-ink);
  cursor: pointer;
  user-select: none;
  transition: filter 150ms ease-out;
}

.mt-rdrawer-tab:hover {
  filter: brightness(0.92);
}

.mt-rdrawer-tab:focus-visible {
  outline: 2px solid var(--mt-ui-surface);
  outline-offset: -4px;
}

.mt-rdrawer-card {
  width: 292px;
  max-width: calc(100vw - 38px);
  max-height: 78dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--mt-ui-paper);
  color: var(--mt-ui-ink);
  border: 2px solid var(--mt-ui-ink);
  border-right: 0;
  box-shadow: -3px 3px var(--mt-ui-ink);
}

.mt-rdrawer :focus-visible {
  outline: 2px solid var(--mt-ui-accent);
  outline-offset: 2px;
}

button, input, select {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
}

/* Header */
.rhead {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 12px;
  border-bottom: 1.5px solid var(--mt-ui-ink);
  background: var(--mt-ui-header);
}

.rhead-title {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 800;
  line-height: 1.2;
  text-wrap: balance;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rhead-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.add-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border: 1.5px solid var(--mt-ui-ink);
  border-radius: 4px;
  background: var(--mt-ui-surface);
  color: var(--mt-ui-ink);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  transition: background-color 140ms ease-out, color 140ms ease-out;
}

.add-toggle-btn:hover {
  background: var(--mt-ui-wash);
}

.add-toggle-btn[aria-expanded="true"] {
  background: var(--mt-ui-active);
  color: var(--mt-ui-surface);
}

.close-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--mt-ui-muted);
  transition: background-color 140ms ease-out, color 140ms ease-out;
}

.close-btn:hover {
  background: var(--mt-ui-wash);
  color: var(--mt-ui-ink);
}

/* Search & Connected Single-Row Category Tabs */
.toolbar {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 0;
  background: var(--mt-ui-paper);
  border-bottom: 1px solid color-mix(in srgb, var(--mt-ui-ink) 16%, transparent);
}

.search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.search-ico {
  position: absolute;
  left: 9px;
  display: inline-flex;
  align-items: center;
  color: var(--mt-ui-muted);
  pointer-events: none;
}

.input, .select {
  display: block;
  width: 100%;
  min-height: 32px;
  padding: 5px 9px;
  border: 1.5px solid color-mix(in srgb, var(--mt-ui-ink) 35%, transparent);
  border-radius: 4px;
  background: var(--mt-ui-surface);
  color: var(--mt-ui-ink);
  font-size: 12.5px;
  font-weight: 500;
  transition: border-color 140ms ease-out;
}

.input:focus, .select:focus {
  border-color: var(--mt-ui-ink);
}

.search-input {
  padding-left: 30px;
}

.select {
  cursor: pointer;
}

.filter-tabs {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 2px;
}

.filter-tab {
  position: relative;
  padding: 6px 2px 8px;
  border: 0;
  background: transparent;
  color: var(--mt-ui-muted);
  font-size: 11.5px;
  font-weight: 650;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 140ms ease-out;
}

.filter-tab:hover {
  color: var(--mt-ui-ink);
}

.filter-tab.is-active {
  color: var(--mt-ui-ink);
  font-weight: 800;
}

.filter-tab.is-active::after {
  content: "";
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 0;
  height: 2.5px;
  background: var(--mt-ui-accent);
  border-radius: 2px 2px 0 0;
}

/* Collapsible Add Site Form */
.add-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  margin-bottom: 2px;
  border: 1.5px solid var(--mt-ui-ink);
  border-radius: 4px;
  background: var(--mt-ui-surface);
}

.add-form[hidden] {
  display: none;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.field-label {
  font-size: 11.5px;
  color: var(--mt-ui-muted);
  font-weight: 700;
}

.field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.link-btn {
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 30%, transparent);
  border-radius: 3px;
  background: var(--mt-ui-wash);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}

.link-btn:hover {
  filter: brightness(0.95);
}

.form-error {
  margin: 0;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--mt-ui-accent);
  overflow-wrap: anywhere;
}

.form-error:empty {
  display: none;
}

.form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.btn-primary, .btn-secondary {
  min-height: 30px;
  padding: 4px 11px;
  border: 1.5px solid var(--mt-ui-ink);
  border-radius: 4px;
  font-size: 12px;
  font-weight: 700;
}

.btn-primary {
  background: var(--mt-ui-active);
  color: var(--mt-ui-surface);
}

.btn-secondary {
  background: var(--mt-ui-surface);
}

/* Clean Editorial Site List */
.site-list {
  flex: 1 1 auto;
  min-height: 120px;
  overflow-y: auto;
  scrollbar-width: thin;
  background: var(--mt-ui-surface);
}

.site-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  text-decoration: none;
  color: inherit;
  border-bottom: 1px solid color-mix(in srgb, var(--mt-ui-ink) 12%, transparent);
  transition: background-color 140ms ease-out;
}

.site-row:last-child {
  border-bottom: 0;
}

.site-row:hover {
  background: var(--mt-ui-wash);
}

.site-row:focus-visible {
  outline: 2px solid var(--mt-ui-accent);
  outline-offset: -2px;
}

/* Semantic Category Icon */
.cat-icon {
  width: 32px;
  height: 32px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
}

.cat-icon.is-manga {
  background: #fdecef;
  color: #9f1239;
}

.cat-icon.is-manhwa {
  background: #e8f0fe;
  color: #1d4ed8;
}

.cat-icon.is-manhua {
  background: #e6f6f2;
  color: #0f766e;
}

.cat-icon.is-raw {
  background: #fef3e2;
  color: #b45309;
}

.site-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.site-name {
  font-size: 13px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--mt-ui-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-host {
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.25;
  color: var(--mt-ui-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-format {
  flex: none;
  font-size: 11px;
  font-weight: 650;
  color: var(--mt-ui-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.custom-del-btn {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--mt-ui-muted);
  opacity: 0;
  transition: opacity 140ms ease-out, background-color 140ms ease-out, color 140ms ease-out;
}

.site-row:hover .custom-del-btn,
.site-row:focus-within .custom-del-btn,
.custom-del-btn:focus-visible {
  opacity: 1;
}

.custom-del-btn:hover {
  background: color-mix(in srgb, var(--mt-ui-accent) 14%, transparent);
  color: var(--mt-ui-accent);
}

.ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.empty-state {
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--mt-ui-muted);
  font-size: 12.5px;
  font-weight: 600;
  text-align: center;
}

.empty-reset-btn {
  min-height: 30px;
  padding: 4px 12px;
  border: 1.5px solid var(--mt-ui-ink);
  border-radius: 4px;
  background: var(--mt-ui-paper);
  color: var(--mt-ui-ink);
  font-size: 12px;
  font-weight: 700;
}

.empty-reset-btn:hover {
  background: var(--mt-ui-wash);
}

@media (prefers-reduced-motion: reduce) {
  .mt-rdrawer,
  .mt-rdrawer-tab,
  .site-row,
  .custom-del-btn,
  .filter-tab,
  .add-toggle-btn,
  .close-btn {
    transition: none;
  }
}
`;

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k.includes("-")) node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const child of [].concat(children)) {
    if (child != null) node.append(child);
  }
  return node;
};

const svgIcon = (markup, className = "ico") => {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = markup;
  return span;
};

const stopHostKeyLeak = (node) => {
  for (const evt of ["keydown", "keyup", "keypress"]) {
    node.addEventListener(evt, (event) => {
      if (evt === "keydown" && event.key === "Escape") return;
      event.stopPropagation();
    });
  }
};

function categoryLabel(category) {
  return t(FILTER_LABEL_KEY[category] || "filterManga");
}

function langOptionLabel(code, fallback) {
  const key = LANG_OPTION_LABEL_KEY[code];
  return key ? t(key) : fallback;
}

function formatMetaText(site) {
  const rawTag = RAW_LANG_TAG[site.lang];
  if (site.category === "raw") {
    return rawTag ? `Raw ${rawTag}` : categoryLabel("raw");
  }
  return rawTag ? `${categoryLabel(site.category)} · ${rawTag}` : categoryLabel(site.category);
}

export function createSitesDrawer(initialSettings = {}, initialAllowList = []) {
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all:initial;position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:2147483647;pointer-events:none;";

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = DRAWER_CSS;
  shadow.appendChild(style);

  const scope = document.createElement("div");
  scope.className = "mt-rdrawer-scope";
  shadow.appendChild(scope);

  const drawer = document.createElement("aside");
  drawer.className = "mt-rdrawer";
  drawer.dataset.open = "0";
  drawer.setAttribute("aria-label", t("sitesHubTitle"));
  scope.appendChild(drawer);

  const state = {
    settings: { ...initialSettings },
    allowList: Array.isArray(initialAllowList) ? [...initialAllowList] : [],
    filter: "all",
    query: "",
    addFormOpen: false,
    formError: "",
    draft: {
      name: "",
      url: "",
      category: SITE_CATEGORIES[0] || "manga",
      lang: SITE_LANG_OPTIONS[0]?.[0] || "auto",
    },
  };

  const dom = {
    tab: null,
    card: null,
    searchInput: null,
    addToggleBtn: null,
    addForm: null,
    nameInput: null,
    urlInput: null,
    categorySelect: null,
    langSelect: null,
    formErrorEl: null,
    tabButtons: new Map(),
    siteList: null,
  };

  const applyTheme = (theme) => {
    scope.dataset.mtTheme = normalizeUiTheme(theme);
  };

  const getMergedState = () => {
    const customSites = Array.isArray(state.settings[PREFERENCE_KEY.CUSTOM_SITES])
      ? state.settings[PREFERENCE_KEY.CUSTOM_SITES]
      : [];
    return mergeSites({ customSites, pinnedIds: [], hiddenIds: [] });
  };

  const setFormError = (message) => {
    state.formError = message || "";
    if (dom.formErrorEl) dom.formErrorEl.textContent = state.formError;
  };

  const setAddFormOpen = (open) => {
    state.addFormOpen = Boolean(open);
    if (dom.addForm) dom.addForm.hidden = !state.addFormOpen;
    if (dom.addToggleBtn) dom.addToggleBtn.setAttribute("aria-expanded", String(state.addFormOpen));
    if (!state.addFormOpen) setFormError("");
    else dom.nameInput?.focus();
  };

  const resetDraft = () => {
    state.draft = {
      name: "",
      url: "",
      category: SITE_CATEGORIES[0] || "manga",
      lang: SITE_LANG_OPTIONS[0]?.[0] || "auto",
    };
    if (dom.nameInput) dom.nameInput.value = "";
    if (dom.urlInput) dom.urlInput.value = "";
    if (dom.categorySelect) dom.categorySelect.value = state.draft.category;
    if (dom.langSelect) dom.langSelect.value = state.draft.lang;
    setFormError("");
  };

  const setOpen = (nextOpen) => {
    const open = Boolean(nextOpen);
    drawer.dataset.open = open ? "1" : "0";
    if (dom.card) dom.card.inert = !open;
    if (dom.tab) dom.tab.setAttribute("aria-expanded", String(open));
  };

  const patchTabStates = () => {
    for (const [filterKey, btn] of dom.tabButtons.entries()) {
      const active = state.filter === filterKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
  };

  const handleOpenSite = async (site) => {
    const { url } = await prepareSiteOpen(site);
    window.location.assign(url);
  };

  const handleDeleteCustomSite = async (site) => {
    const currentCustom = Array.isArray(state.settings[PREFERENCE_KEY.CUSTOM_SITES])
      ? state.settings[PREFERENCE_KEY.CUSTOM_SITES]
      : [];
    const nextCustom = currentCustom.filter((item) => item?.id !== site.id);
    state.settings[PREFERENCE_KEY.CUSTOM_SITES] = nextCustom;
    patchSiteList();
    await setSettings({ [PREFERENCE_KEY.CUSTOM_SITES]: nextCustom });
  };

  const handleUseCurrentPage = () => {
    if (!/^https?:\/\//i.test(window.location.href)) {
      setFormError(t("invalidSiteUrl"));
      return;
    }
    setFormError("");
    state.draft.url = window.location.href;
    if (dom.urlInput) dom.urlInput.value = window.location.href;
    if (!dom.nameInput?.value.trim()) {
      const nextName = String(document.title || window.location.hostname).trim().slice(0, 80);
      state.draft.name = nextName;
      if (dom.nameInput) dom.nameInput.value = nextName;
    }
  };

  const handleSaveCustomSite = async (event) => {
    event.preventDefault();
    const existingCustom = Array.isArray(state.settings[PREFERENCE_KEY.CUSTOM_SITES])
      ? state.settings[PREFERENCE_KEY.CUSTOM_SITES]
      : [];
    const result = buildCustomSite(
      {
        name: dom.nameInput ? dom.nameInput.value : state.draft.name,
        url: dom.urlInput ? dom.urlInput.value : state.draft.url,
        category: dom.categorySelect ? dom.categorySelect.value : state.draft.category,
        lang: dom.langSelect ? dom.langSelect.value : state.draft.lang,
      },
      existingCustom,
    );
    if (!result.ok) {
      if (result.error === "missing_name") setFormError(t("invalidSiteName"));
      else if (result.error === "duplicate_url") setFormError(t("duplicateSiteUrl"));
      else setFormError(t("invalidSiteUrl"));
      return;
    }
    const nextCustom = [...existingCustom, result.site];
    state.settings[PREFERENCE_KEY.CUSTOM_SITES] = nextCustom;
    resetDraft();
    setAddFormOpen(false);
    patchSiteList();
    await setSettings({ [PREFERENCE_KEY.CUSTOM_SITES]: nextCustom });
  };

  function buildSiteRow(site) {
    const cat = SITE_CATEGORIES.includes(site.category) ? site.category : "manga";
    const catIconEl = svgIcon(ICON[cat] || ICON.manga, `cat-icon is-${cat}`);
    catIconEl.title = categoryLabel(cat);

    const textCol = el("div", { className: "site-text" }, [
      el("span", { className: "site-name", title: site.name }, site.name),
      el("span", { className: "site-host", title: site.host }, site.host),
    ]);

    const formatEl = el("span", { className: "site-format" }, formatMetaText(site));

    const deleteBtn = !site.builtin
      ? el(
          "button",
          {
            type: "button",
            className: "custom-del-btn",
            title: t("deleteSite"),
            "aria-label": t("deleteSite"),
            onclick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              void handleDeleteCustomSite(site);
            },
          },
          svgIcon(ICON.trash),
        )
      : null;

    return el(
      "a",
      {
        href: site.url,
        className: "site-row",
        "data-site-id": site.id,
        onclick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
            void prepareSiteOpen(site);
            return;
          }
          event.preventDefault();
          void handleOpenSite(site);
        },
      },
      [catIconEl, textCol, formatEl, deleteBtn],
    );
  }

  function patchSiteList() {
    if (!dom.siteList) return;
    const { sites } = getMergedState();
    const visibleSites = filterAndSortSites(sites, {
      category: state.filter,
      query: state.query,
    });

    dom.siteList.textContent = "";
    if (visibleSites.length === 0) {
      dom.siteList.append(
        el("div", { className: "empty-state" }, [
          el("span", {}, t("noSitesMatch")),
          el(
            "button",
            {
              type: "button",
              className: "empty-reset-btn",
              onclick: () => {
                state.filter = "all";
                state.query = "";
                if (dom.searchInput) dom.searchInput.value = "";
                patchTabStates();
                patchSiteList();
              },
            },
            t("resetFilter"),
          ),
        ]),
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const site of visibleSites) {
      fragment.append(buildSiteRow(site));
    }
    dom.siteList.append(fragment);
  }

  function buildShell() {
    const wasOpen = drawer.dataset.open === "1";

    const addToggleBtn = el(
      "button",
      {
        type: "button",
        className: "add-toggle-btn",
        "aria-expanded": String(state.addFormOpen),
        onclick: () => setAddFormOpen(!state.addFormOpen),
      },
      [svgIcon(ICON.plus), el("span", {}, t("addSiteToggle").replace(/^\+\s*/, ""))],
    );

    const closeBtn = el(
      "button",
      {
        type: "button",
        className: "close-btn",
        title: t("cancel"),
        "aria-label": t("cancel"),
        onclick: () => {
          setOpen(false);
          dom.tab?.focus();
        },
      },
      svgIcon(ICON.close),
    );

    const header = el("header", { className: "rhead" }, [
      el("h2", { className: "rhead-title" }, t("sitesHubTitle")),
      el("div", { className: "rhead-actions" }, [addToggleBtn, closeBtn]),
    ]);

    const searchInput = el("input", {
      type: "search",
      className: "input search-input",
      placeholder: t("searchSitesPlaceholder"),
      "aria-label": t("searchSitesPlaceholder"),
      value: state.query,
      oninput: (event) => {
        state.query = event.target.value;
        patchSiteList();
      },
    });
    stopHostKeyLeak(searchInput);

    const nameInput = el("input", {
      type: "text",
      className: "input",
      maxLength: 80,
      placeholder: t("siteNamePlaceholder"),
      "aria-label": t("siteNameLabel"),
      value: state.draft.name,
      oninput: (event) => {
        state.draft.name = event.target.value;
        if (state.formError) setFormError("");
      },
    });
    stopHostKeyLeak(nameInput);

    const urlInput = el("input", {
      id: "mt-rdrawer-site-url",
      type: "text",
      className: "input",
      placeholder: t("siteUrlPlaceholder"),
      "aria-label": t("siteUrlLabel"),
      value: state.draft.url,
      oninput: (event) => {
        state.draft.url = event.target.value;
        if (state.formError) setFormError("");
      },
    });
    stopHostKeyLeak(urlInput);

    const useTabBtn = el(
      "button",
      {
        type: "button",
        className: "link-btn",
        onclick: handleUseCurrentPage,
      },
      t("useCurrentTab"),
    );

    const categorySelect = el(
      "select",
      {
        className: "select",
        "aria-label": t("siteCategoryLabel"),
        onchange: (event) => {
          state.draft.category = event.target.value;
        },
      },
      SITE_CATEGORIES.map((cat) =>
        el("option", { value: cat, selected: cat === state.draft.category }, categoryLabel(cat)),
      ),
    );
    categorySelect.value = state.draft.category;
    stopHostKeyLeak(categorySelect);

    const langSelect = el(
      "select",
      {
        className: "select",
        "aria-label": t("siteLangLabel"),
        onchange: (event) => {
          state.draft.lang = event.target.value;
        },
      },
      SITE_LANG_OPTIONS.map(([code, fallback]) =>
        el(
          "option",
          { value: code, selected: code === state.draft.lang },
          langOptionLabel(code, fallback),
        ),
      ),
    );
    langSelect.value = state.draft.lang;
    stopHostKeyLeak(langSelect);

    const formErrorEl = el("p", { className: "form-error", role: "alert" }, state.formError);

    const addForm = el(
      "form",
      {
        className: "add-form",
        hidden: !state.addFormOpen,
        onsubmit: (event) => void handleSaveCustomSite(event),
      },
      [
        el("label", { className: "field" }, [
          el("span", { className: "field-label" }, t("siteNameLabel")),
          nameInput,
        ]),
        el("div", { className: "field" }, [
          el("div", { className: "field-head" }, [
            el("label", { className: "field-label", htmlFor: "mt-rdrawer-site-url" }, t("siteUrlLabel")),
            useTabBtn,
          ]),
          urlInput,
        ]),
        el("div", { className: "field-grid" }, [
          el("label", { className: "field" }, [
            el("span", { className: "field-label" }, t("siteCategoryLabel")),
            categorySelect,
          ]),
          el("label", { className: "field" }, [
            el("span", { className: "field-label" }, t("siteLangLabel")),
            langSelect,
          ]),
        ]),
        formErrorEl,
        el("div", { className: "form-actions" }, [
          el(
            "button",
            {
              type: "button",
              className: "btn-secondary",
              onclick: () => {
                resetDraft();
                setAddFormOpen(false);
              },
            },
            t("cancel"),
          ),
          el("button", { type: "submit", className: "btn-primary" }, t("saveSite")),
        ]),
      ],
    );

    dom.tabButtons.clear();
    const filterTabs = el(
      "div",
      { className: "filter-tabs", role: "tablist", "aria-label": t("siteCategoryLabel") },
      VISIBLE_FILTERS.map((filterKey) => {
        const btn = el(
          "button",
          {
            type: "button",
            role: "tab",
            className: `filter-tab${state.filter === filterKey ? " is-active" : ""}`,
            "aria-selected": String(state.filter === filterKey),
            onclick: () => {
              state.filter = filterKey;
              patchTabStates();
              patchSiteList();
            },
          },
          categoryLabel(filterKey),
        );
        dom.tabButtons.set(filterKey, btn);
        return btn;
      }),
    );

    const toolbar = el("section", { className: "toolbar" }, [
      el("div", { className: "search-wrap" }, [svgIcon(ICON.search, "search-ico"), searchInput]),
      addForm,
      filterTabs,
    ]);

    const siteList = el("nav", { className: "site-list", "aria-label": t("sitesHubTitle") });

    const card = el(
      "div",
      {
        id: "mt-sites-drawer-card",
        className: "mt-rdrawer-card",
      },
      [header, toolbar, siteList],
    );
    card.inert = !wasOpen;

    const tab = el(
      "button",
      {
        type: "button",
        className: "mt-rdrawer-tab",
        title: t("openSitesSidebar"),
        "aria-controls": "mt-sites-drawer-card",
        "aria-expanded": String(wasOpen),
        onclick: () => setOpen(drawer.dataset.open !== "1"),
      },
      "SITES",
    );

    dom.tab = tab;
    dom.card = card;
    dom.searchInput = searchInput;
    dom.addToggleBtn = addToggleBtn;
    dom.addForm = addForm;
    dom.nameInput = nameInput;
    dom.urlInput = urlInput;
    dom.categorySelect = categorySelect;
    dom.langSelect = langSelect;
    dom.formErrorEl = formErrorEl;
    dom.siteList = siteList;

    drawer.textContent = "";
    drawer.setAttribute("aria-label", t("sitesHubTitle"));
    drawer.append(tab, card);
    patchTabStates();
    patchSiteList();
  }

  drawer.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || drawer.dataset.open !== "1") return;
    event.stopPropagation();
    setOpen(false);
    dom.tab?.focus();
  });

  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  applyTheme(state.settings[PREFERENCE_KEY.UI_THEME]);
  buildShell();
  document.documentElement.appendChild(host);

  return {
    open() {
      drawer.hidden = false;
      setOpen(true);
    },
    close() {
      setOpen(false);
    },
    toggle() {
      if (drawer.hidden) {
        drawer.hidden = false;
        setOpen(true);
      } else {
        setOpen(drawer.dataset.open !== "1");
      }
    },
    isOpen() {
      return drawer.dataset.open === "1";
    },
    show() {
      drawer.hidden = false;
    },
    hide() {
      setOpen(false);
      drawer.hidden = true;
    },
    setTheme(theme) {
      state.settings[PREFERENCE_KEY.UI_THEME] = theme;
      applyTheme(theme);
    },
    sync({ settings, allowList } = {}) {
      if (settings) {
        state.settings = { ...state.settings, ...settings };
        applyTheme(state.settings[PREFERENCE_KEY.UI_THEME]);
      }
      if (Array.isArray(allowList)) {
        state.allowList = [...allowList];
      }
      patchSiteList();
    },
    refreshLabels() {
      buildShell();
    },
    destroy() {
      host.remove();
    },
  };
}
