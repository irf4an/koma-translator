// Side Panel fallback UI (used on New Tab / browser pages): clean Comic Sites Hub.
import { PREFERENCE_KEY } from "../shared/consts.js";
import { getSettings, hostOf, setSettings } from "../shared/storage.js";
import {
  SITE_CATEGORIES,
  SITE_LANG_OPTIONS,
  buildCustomSite,
  filterAndSortSites,
  hostToMatchPattern,
  isKnownComicHost,
  mergeSites,
  prepareSiteOpen,
} from "../shared/sites.js";
import { setUiLang, t } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";

const VISIBLE_FILTERS = ["all", "manga", "manhwa", "manhua", "raw"];

const ICON = {
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`,
  plus: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  manga: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17.5H4.5A2.5 2.5 0 0 0 2 22z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17.5h7.5A2.5 2.5 0 0 1 22 22z"/></svg>`,
  manhwa: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="5.5" rx="1"/><rect x="6" y="10" width="12" height="5.5" rx="1"/><path d="M6 19.5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v2H6z"/></svg>`,
  manhua: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h11a2 2 0 0 1 0 4H8"/><path d="M8 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8"/><path d="M6 17H4.5a1.5 1.5 0 0 0 0 3H8"/><line x1="10" y1="11.5" x2="15.5" y2="11.5"/><line x1="10" y1="15" x2="14" y2="15"/></svg>`,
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

const state = {
  settings: {},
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
  root: null,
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

function applyTheme(theme) {
  document.documentElement.dataset.mtTheme = normalizeUiTheme(theme);
}

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) return tab;
    const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
    return current || null;
  } catch {
    return null;
  }
}

function getMergedState() {
  const customSites = Array.isArray(state.settings[PREFERENCE_KEY.CUSTOM_SITES])
    ? state.settings[PREFERENCE_KEY.CUSTOM_SITES]
    : [];
  return mergeSites({ customSites, pinnedIds: [], hiddenIds: [] });
}

function setFormError(message) {
  state.formError = message || "";
  if (dom.formErrorEl) dom.formErrorEl.textContent = state.formError;
}

function setAddFormOpen(open) {
  state.addFormOpen = Boolean(open);
  if (dom.addForm) dom.addForm.hidden = !state.addFormOpen;
  if (dom.addToggleBtn) dom.addToggleBtn.setAttribute("aria-expanded", String(state.addFormOpen));
  if (!state.addFormOpen) setFormError("");
  else dom.nameInput?.focus();
}

function resetDraft() {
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

async function handleDeleteSite(site) {
  const currentCustom = Array.isArray(state.settings[PREFERENCE_KEY.CUSTOM_SITES])
    ? state.settings[PREFERENCE_KEY.CUSTOM_SITES]
    : [];
  const nextCustom = currentCustom.filter((item) => item?.id !== site.id);
  state.settings[PREFERENCE_KEY.CUSTOM_SITES] = nextCustom;
  patchSiteList();
  await setSettings({ [PREFERENCE_KEY.CUSTOM_SITES]: nextCustom });
}

async function handleUseCurrentTab() {
  const tab = await getActiveTab();
  const host = hostOf(tab?.url || "");
  if (!host) {
    setFormError(t("invalidSiteUrl"));
    return;
  }
  setFormError("");
  state.draft.url = tab.url;
  if (dom.urlInput) dom.urlInput.value = tab.url;
  if (!dom.nameInput?.value.trim()) {
    const nextName = String(tab.title || host).trim().slice(0, 80);
    state.draft.name = nextName;
    if (dom.nameInput) dom.nameInput.value = nextName;
  }
}

async function handleSaveCustomSite(event) {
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
  const pattern = hostToMatchPattern(result.site.host);
  if (
    pattern &&
    !isKnownComicHost(result.site.host, []) &&
    typeof chrome.permissions?.request === "function"
  ) {
    const granted = await chrome.permissions.request({ origins: [pattern] }).catch(() => false);
    if (!granted) {
      setFormError(t("sitePermissionDenied"));
      return;
    }
  }
  const nextCustom = [...existingCustom, result.site];
  state.settings[PREFERENCE_KEY.CUSTOM_SITES] = nextCustom;
  resetDraft();
  setAddFormOpen(false);
  patchSiteList();
  await setSettings({ [PREFERENCE_KEY.CUSTOM_SITES]: nextCustom });
}

function patchTabStates() {
  for (const [filterKey, btn] of dom.tabButtons.entries()) {
    const active = state.filter === filterKey;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  }
}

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
            void handleDeleteSite(site);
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
        const newTab = Boolean(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1);
        event.preventDefault();
        void handleOpenSite(site, { newTab });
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

function mountShell() {
  const root = dom.root;
  if (!root) return;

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

  const header = el("header", { className: "head" }, [
    el("h1", {}, t("sitesHubTitle")),
    addToggleBtn,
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

  const urlInput = el("input", {
    id: "sp-site-url",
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

  const useTabBtn = el(
    "button",
    {
      type: "button",
      className: "link-btn",
      onclick: () => void handleUseCurrentTab(),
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

  const formErrorEl = el("p", { className: "form-error", role: "alert" }, state.formError);

  const addForm = el(
    "form",
    {
      className: "add-form",
      hidden: !state.addFormOpen,
      onsubmit: handleSaveCustomSite,
    },
    [
      el("label", { className: "field" }, [
        el("span", { className: "field-label" }, t("siteNameLabel")),
        nameInput,
      ]),
      el("div", { className: "field" }, [
        el("div", { className: "field-head" }, [
          el("label", { className: "field-label", htmlFor: "sp-site-url" }, t("siteUrlLabel")),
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

  dom.searchInput = searchInput;
  dom.addToggleBtn = addToggleBtn;
  dom.addForm = addForm;
  dom.nameInput = nameInput;
  dom.urlInput = urlInput;
  dom.categorySelect = categorySelect;
  dom.langSelect = langSelect;
  dom.formErrorEl = formErrorEl;
  dom.siteList = siteList;

  root.textContent = "";
  root.append(header, toolbar, siteList);
  patchTabStates();
  patchSiteList();
}

function handleStorageChanged(changes, areaName) {
  if (!changes) return;

  if (areaName === "sync") {
    let shouldRemount = false;

    if (PREFERENCE_KEY.UI_THEME in changes) {
      const nextTheme = changes[PREFERENCE_KEY.UI_THEME].newValue;
      state.settings[PREFERENCE_KEY.UI_THEME] = nextTheme;
      applyTheme(nextTheme);
    }

    if (PREFERENCE_KEY.SYSTEM_LANGUAGE in changes) {
      const nextLang = changes[PREFERENCE_KEY.SYSTEM_LANGUAGE].newValue;
      state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE] = nextLang;
      setUiLang(nextLang);
      shouldRemount = true;
    }

    if (shouldRemount) mountShell();
  }

  if (areaName === "local" && PREFERENCE_KEY.CUSTOM_SITES in changes) {
    const nextCustom = changes[PREFERENCE_KEY.CUSTOM_SITES].newValue;
    state.settings[PREFERENCE_KEY.CUSTOM_SITES] = Array.isArray(nextCustom) ? nextCustom : [];
    patchSiteList();
  }
}

async function init() {
  const style = document.createElement("style");
  style.textContent = UI_THEME_CSS;
  document.head.appendChild(style);

  dom.root = document.getElementById("root");
  state.settings = await getSettings();

  applyTheme(state.settings[PREFERENCE_KEY.UI_THEME]);
  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  mountShell();

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChanged);
  }
}

init().catch((error) => {
  const root = document.getElementById("root");
  if (root) root.textContent = String(error);
});
