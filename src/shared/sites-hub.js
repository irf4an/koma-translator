import { MESSAGE, PREFERENCE_KEY } from "./consts.js";
import { setSettings, hostOf } from "./storage.js";
import { SITE_CATEGORIES, SITE_LANG_OPTIONS, buildCustomSite, filterAndSortSites, mergeSites, normalizeHostKey } from "./sites.js";
import { t, uiLang } from "./i18n.js";
import { createDrawerSumi } from "./sumi.js";
import { KOMA_EMBLEM } from "./koma-emblem.js";

const VISIBLE_FILTERS = ["all", ...SITE_CATEGORIES];
const ICON = {
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`,
  plus: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  close: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  manga: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17.5H4.5A2.5 2.5 0 0 0 2 22z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17.5h7.5A2.5 2.5 0 0 1 22 22z"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M6 6h12v12"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m4 12 5 5L20 6"/></svg>`,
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


export function currentComicSite(sites, host) {
  const key = normalizeHostKey(host);
  let best = null;
  for (const site of sites) {
    const domain = normalizeHostKey(site.host);
    if (domain && (key === domain || key.endsWith("." + domain)) &&
        (!best || domain.length > normalizeHostKey(best.host).length)) best = site;
  }
  return best;
}

export function createSitesHub({ root, settings, getCurrentTab, openSite, requestAccess, close, host = "" }) {
  const state = {
    settings,
    host,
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
    root,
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
    dom.browse.hidden = state.addFormOpen;
    dom.addToggleBtn.hidden = state.addFormOpen;
    if (!open) setFormError("");
    (open ? dom.nameInput : dom.addToggleBtn).focus();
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
    const tab = await getCurrentTab();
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
      getMergedState().sites,
    );
    if (!result.ok) {
      if (result.error === "missing_name") setFormError(t("invalidSiteName"));
      else if (result.error === "duplicate_url") setFormError(t("duplicateSiteUrl"));
      else setFormError(t("invalidSiteUrl"));
      return;
    }
    if (requestAccess && !(await requestAccess(result.site.host))) {
      setFormError(t("sitePermissionDenied"));
      return;
    }
    const nextCustom = [...existingCustom, result.site];
    state.settings[PREFERENCE_KEY.CUSTOM_SITES] = nextCustom;
    resetDraft();
    state.query = dom.searchInput.value = "";
    state.filter = "all";
    patchTabStates();
    setAddFormOpen(false);
    patchSiteList();
    await setSettings({ [PREFERENCE_KEY.CUSTOM_SITES]: nextCustom });
  }

  function patchTabStates() {
    for (const [filterKey, btn] of dom.tabButtons.entries()) {
      const active = state.filter === filterKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }

  function buildSiteRow(site, current) {
    const initials = site.name.replace(/([a-z])([A-Z])/g, "$1 $2").trim().split(/\s+/)
      .map(word => Array.from(word)[0]).slice(0, 2).join("").toUpperCase();
    const link = el("a", {
      href: site.url,
      className: "site-row",
      "data-site-id": site.id,
      "aria-current": String(current),
      onclick: event => openSite(site, event),
    }, [
      el("span", { className: "monogram", "aria-hidden": "true" }, initials),
      el("span", { className: "site-text" }, [
        el("strong", { title: site.name }, site.name),
        el("span", { title: site.host }, site.host),
      ]),
      el("span", { className: "site-format", "data-raw": String(Boolean(RAW_LANG_TAG[site.lang])) }, formatMetaText(site)),
      svgIcon(current ? ICON.check : ICON.open, "site-arrow"),
    ]);
    const remove = site.builtin ? null : el("button", {
      type: "button",
      className: "custom-del-btn",
      title: t("deleteSite"),
      "aria-label": t("deleteSite") + " " + site.name,
      onclick: () => handleDeleteSite(site),
    }, svgIcon(ICON.trash));
    return el("div", { className: "site-entry" }, [link, remove]);
  }

  function patchSiteList() {
    if (!dom.siteList) return;
    const { sites } = getMergedState();
    const visibleSites = filterAndSortSites(sites, {
      category: state.filter,
      query: state.query,
    });

    const current = currentComicSite(sites, state.host);
    dom.current.hidden = !current;
    if (current && !dom.currentArt) {
      dom.currentArt = createDrawerSumi("sidebar");
      dom.current.append(dom.currentArt);
    }
    dom.currentName.textContent = current?.name || "";
    dom.currentHost.textContent = current?.host || "";
    dom.heading.textContent = state.query.trim() ? t("sitesResults")
      : state.filter === "all" ? t("sitesAll") : categoryLabel(state.filter);
    const count = visibleSites.length;
    dom.count.textContent = count + " " + t(count === 1 ? "sitesOne" : "sitesMany");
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
                dom.searchInput.focus();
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
      fragment.append(buildSiteRow(site, current === site));
    }
    dom.siteList.append(el("div", { className: "site-group" }, fragment));
  }

  function mountShell() {
    const root = dom.root;
    if (!root) return;

    const addToggleBtn = el(
      "button",
      {
        type: "button",
        className: "add-toggle-btn",
        "aria-label": t("addSiteToggle").replace(/^\+\s*/, ""),
        title: t("addSiteToggle").replace(/^\+\s*/, ""),
        "aria-expanded": String(state.addFormOpen),
        onclick: () => setAddFormOpen(!state.addFormOpen),
      },
      [svgIcon(ICON.plus), el("span", {}, t("addSiteToggle").replace(/^\+\s*/, ""))],
    );

    const header = el("header", { className: "head" }, [
      svgIcon(KOMA_EMBLEM, "brand"),
      el("h1", {}, t("sitesHubTitle")),
      addToggleBtn,
      close ? el("button", { type: "button", className: "close-btn", "aria-label": t("sitesClose"), onclick: close }, svgIcon(ICON.close)) : null,
    ]);
    dom.currentArt = null;
    dom.currentName = el("strong");
    dom.currentHost = el("span");
    dom.current = el("div", { className: "current-site" }, [
      el("div", { className: "current-label" }, t("sitesCurrent")),
      dom.currentName, dom.currentHost,
    ]);
    dom.heading = el("h2");
    dom.count = el("output", { "aria-live": "polite" });

    const searchInput = el("input", {
      type: "search",
      className: "input search-input",
      placeholder: t("searchSitesPlaceholder"),
      "aria-label": t("searchSitesPlaceholder"),
      value: state.query,
      oninput: (event) => {
        state.query = event.target.value;
        dom.siteList.scrollTop = 0;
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
        el("h2", {}, t("addSiteToggle").replace(/^\+\s*/, "")),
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
      { className: "filter-tabs", role: "group", "aria-label": t("siteCategoryLabel") },
      VISIBLE_FILTERS.map((filterKey) => {
        const btn = el(
          "button",
          {
            type: "button",
            className: `filter-tab${state.filter === filterKey ? " is-active" : ""}`,
            "aria-pressed": String(state.filter === filterKey),
            onclick: () => {
              state.filter = filterKey;
              dom.siteList.scrollTop = 0;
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

    const toolbar = el("div", { className: "toolbar" }, [
      dom.current,
      el("div", { className: "search-wrap" }, [svgIcon(ICON.search, "search-ico"), searchInput]),
      filterTabs,
      el("div", { className: "list-heading" }, [dom.heading, dom.count]),
    ]);
    const footer = el("footer", {}, [
      el("button", {
        type: "button", className: "open-library",
        onclick: () => chrome.runtime.sendMessage({ target: "background", type: MESSAGE.OPEN_READER, payload: {} }),
      }, [svgIcon(ICON.manga), t("offlineLibrary"), svgIcon(ICON.open)]),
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
    root.lang = uiLang();
    dom.browse = el("div", { className: "browse", hidden: state.addFormOpen }, [toolbar, siteList]);
    addToggleBtn.hidden = state.addFormOpen;
    root.append(header, dom.browse, addForm, footer);
    patchTabStates();
    patchSiteList();
  }

  mountShell();
  return {
    mountShell,
    refresh: patchSiteList,
    setHost(host) {
      if (state.host === host) return;
      state.host = host;
      patchSiteList();
    },
  };
}
