// Popup UI: two-tab layout (Translate & Settings) with collapsible Text & Reader Tools sections.
import {
  BYOK_PROVIDERS,
  ENGINE_MODES,
  FONT_FAMILIES,
  GROQ_MODELS,
  MESSAGE,
  PREFERENCE_KEY,
  SOURCE_LANGS,
  SYSTEM_LANGS,
  TARGET_LANGS,
  TRANSLATION_TONES,
} from "../shared/consts.js";
import { getSettings, setSettings, hostOf, isAllowed, toggleAllowed } from "../shared/storage.js";
import { hostToMatchPattern, isKnownComicHost } from "../shared/sites.js";
import { getStorageStats } from "../shared/chapter-db.js";
import { parseGlossary } from "../shared/glossary.js";
import { setUiLang, t } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEMES, UI_THEME_CSS } from "../shared/ui-theme.js";

const uiState = {
  tab: "translate",
  textOpen: true,
  toolsOpen: true,
  byokOpen: true,
  cacheNote: "",
  byokTestState: "", // "", "testing", "ok", "fail"
  byokTestMsg: "",
};

const ICON = {
  translate: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`,
  settings: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  text: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>`,
  sliders: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/></svg>`,
  sparkles: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>`,
  globe: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
  chevron: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  info: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V3h8v3m3 0-1 15H6L5 6m5 4v7m4-7v7"/></svg>`,
  library: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
};

function formatBytesMb(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 MB";
  const mb = value / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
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

function select(options, value, onChange, label) {
  const valid = options.some(([code]) => code === value) ? value : options[0][0];
  const node = el(
    "select",
    {
      className: "select",
      onchange: (event) => onChange(event.target.value),
    },
    options.map(([code, name]) => el("option", { value: code, selected: code === valid }, name)),
  );
  node.value = valid;
  if (options === TARGET_LANGS) node.dataset.setting = PREFERENCE_KEY.TO_LANG;
  if (label) node.setAttribute("aria-label", label);
  return node;
}

function toggleSwitch(checked, { disabled = false, label, onChange }) {
  const input = el("input", {
    type: "checkbox",
    role: "switch",
    "aria-label": label,
    checked: Boolean(checked),
    disabled,
    onchange: (event) => onChange(event.target.checked),
  });
  return el("label", { className: `switch${disabled ? " is-disabled" : ""}` }, [
    input,
    el("span", { className: "slider" }),
  ]);
}

function settingRow(labelNode, controlNode, selectedLabel) {
  if (controlNode.matches("input, select")) {
    controlNode.setAttribute("aria-label", labelNode.textContent);
  }
  return el("div", { className: "row" }, [
    el("div", { className: "row-label" }, labelNode),
    el("div", { className: selectedLabel ? "row-ctrl has-wrapped-select" : "row-ctrl" }, [
      selectedLabel ? el("span", { className: "wrapped-select", "aria-hidden": "true" }, [
        el("span", {}, selectedLabel),
        svgIcon(ICON.chevron),
      ]) : null,
      controlNode,
    ]),
  ]);
}

function accordion({ icon, title, open, onToggle, body }) {
  const head = el(
    "button",
    {
      type: "button",
      className: `acc-head${open ? " is-open" : ""}`,
      "aria-expanded": String(open),
      onclick: onToggle,
    },
    [
      el("span", { className: "acc-title" }, [svgIcon(icon), el("span", {}, title)]),
      svgIcon(ICON.chevron, "chev"),
    ],
  );
  const content = el("div", { className: "acc-body", hidden: !open }, body);
  return el("section", { className: "acc" }, [head, content]);
}

function themePicker(theme) {
  const status = el("p", { className: "theme-status", role: "status" });
  const choices = el("div", { className: "theme-options" });
  for (const { id, label } of UI_THEMES) {
    const input = el("input", {
      type: "radio",
      name: "theme",
      value: id,
      checked: id === theme,
      onchange: async () => {
        if (!input.checked) return;
        document.documentElement.dataset.mtTheme = id;
        status.textContent = "";
        try {
          await setSettings({ [PREFERENCE_KEY.UI_THEME]: id });
        } catch {
          if (!input.checked) return;
          const saved = normalizeUiTheme((await getSettings().catch(() => ({})))[PREFERENCE_KEY.UI_THEME]);
          if (!input.checked) return;
          document.documentElement.dataset.mtTheme = saved;
          choices.querySelector(`input[value="${saved}"]`).checked = true;
          status.textContent = t("themeSaveFailed");
        }
      },
    });
    choices.append(el("label", { className: "theme-option" }, [
      input,
      el("span", { className: "theme-swatch", "data-mt-theme-option": id, "aria-hidden": "true" }),
      el("span", {}, label),
    ]));
  }
  return el("fieldset", { className: "theme-picker" }, [
    el("legend", { className: "theme-title" }, t("theme")),
    choices,
    status,
  ]);
}

async function fetchMissingPermissions(host, isRegisteredHost) {
  const missing = new Set();
  if (typeof chrome.permissions?.contains === "function") {
    if (isRegisteredHost && host) {
      const pattern = hostToMatchPattern(host);
      if (pattern) {
        const has = await chrome.permissions.contains({ origins: [pattern] }).catch(() => true);
        if (!has) missing.add(pattern);
      }
    }
    try {
      const res = await chrome.runtime.sendMessage({
        target: "background",
        type: MESSAGE.GET_MISSING_PERMISSIONS,
      });
      for (const origin of res?.origins || []) {
        const has = await chrome.permissions.contains({ origins: [origin] }).catch(() => true);
        if (!has) missing.add(origin);
      }
    } catch {}
  }
  return [...missing];
}

async function render(root) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const host = hostOf(tab?.url || "");
  const settings = await getSettings();
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  const theme = normalizeUiTheme(settings[PREFERENCE_KEY.UI_THEME]);
  document.documentElement.dataset.mtTheme = theme;
  const sidebarEnabled = settings[PREFERENCE_KEY.SHOW_SITES_SIDEBAR] !== false;
  const isRegisteredHost = Boolean(host && isKnownComicHost(host, settings[PREFERENCE_KEY.CUSTOM_SITES]));
  const missingOrigins = await fetchMissingPermissions(host, isRegisteredHost);

  const header = el("header", { className: "head" }, [
    el("div", { className: "brand" }, [
      el("div", { className: "brand-text" }, [
        el("h1", {}, t("popupTitle")),
        el("p", { className: "host" }, host || "—"),
        host && !isRegisteredHost ? el("p", { className: "host-inactive" }, t("siteInactive")) : null,
      ]),
    ]),
    el("span", { className: "emblem", "aria-hidden": "true" }, el("span", { className: "emblem-front" })),
  ]);

  let main;
  if (uiState.tab === "translate") {
    const libraryStats = await getStorageStats().catch(() => ({ chapterCount: 0, totalBytes: 0 }));
    const chapterCount = Number(libraryStats?.chapterCount) || 0;
    const totalBytes = Number(libraryStats?.totalBytes) || 0;
    const permBanner = missingOrigins.length
      ? el("div", { className: "perm-banner" }, [
          el("span", { className: "perm-text" }, t("sitePermissionNeeded")),
          el(
            "button",
            {
              type: "button",
              className: "perm-btn",
              onclick: async () => {
                const granted = await chrome.permissions
                  .request({ origins: missingOrigins })
                  .catch(() => false);
                if (granted) {
                  try {
                    await chrome.runtime.sendMessage({
                      target: "background",
                      type: MESSAGE.CLEAR_MISSING_PERMISSION,
                      payload: { origins: missingOrigins },
                    });
                  } catch {}
                  render(root);
                }
              },
            },
            t("sitePermissionGrant"),
          ),
        ])
      : null;

    main = el("main", { className: "panel" }, [
      permBanner,
      el("div", { className: "site-row" }, [
        el("span", { className: "site-label" }, t("showSitesSidebar")),
        el("div", { className: "site-state" }, [
          el("span", { "aria-hidden": "true" }, t(sidebarEnabled ? "switchOn" : "switchOff")),
          toggleSwitch(sidebarEnabled, {
            label: t("showSitesSidebar"),
            onChange: async () => {
              await setSettings({ [PREFERENCE_KEY.SHOW_SITES_SIDEBAR]: !sidebarEnabled });
              render(root);
            },
          }),
        ]),
      ]),
      el("div", { className: "stack" }, [
        el("label", { className: "field" }, [
          el("span", { className: "field-label" }, t("from")),
          select(SOURCE_LANGS, settings[PREFERENCE_KEY.FROM_LANG], (value) =>
            setSettings({ [PREFERENCE_KEY.FROM_LANG]: value }),
          ),
        ]),
        el("label", { className: "field" }, [
          el("span", { className: "field-label" }, t("to")),
          select(TARGET_LANGS, settings[PREFERENCE_KEY.TO_LANG], (value) =>
            setSettings({ [PREFERENCE_KEY.TO_LANG]: value }),
          ),
        ]),
      ]),
      el(
        "button",
        {
          type: "button",
          className: "library-row",
          onclick: () => {
            const url = chrome.runtime.getURL("src/reader/reader.html");
            chrome.tabs.create({ url });
          },
        },
        [
          el("span", { className: "library-row-main" }, [
            svgIcon(ICON.library),
            el("span", { className: "library-row-label" }, t("offlineLibrary")),
          ]),
          el("span", { className: "library-row-meta" }, `${chapterCount} · ${formatBytesMb(totalBytes)}`),
        ],
      ),
      el(
        "button",
        {
          type: "button",
          className: "secondary",
          onclick: async () => {
            const all = await chrome.storage.local.get(null);
            const keys = Object.keys(all).filter((key) => key.startsWith("mt-cache"));
            await chrome.storage.local.remove(keys);
            uiState.cacheNote = t("cacheCleared");
            const status = root.querySelector(".status");
            if (status) status.textContent = uiState.cacheNote;
          },
        },
        [svgIcon(ICON.trash), t("clearCache")],
      ),
      el("p", { className: "status", role: "status" }, uiState.cacheNote),
      el(
        "p",
        { className: "note" },
        (() => {
          if (settings[PREFERENCE_KEY.ENGINE_MODE] !== "byok") return t("quotaNote");
          const prov =
            BYOK_PROVIDERS.find(([c]) => c === (settings[PREFERENCE_KEY.BYOK_PROVIDER] || "groq")) ||
            BYOK_PROVIDERS[0];
          const ready = !prov[5] || Boolean(settings[PREFERENCE_KEY.BYOK_API_KEY]?.trim());
          return ready ? t("quotaNoteByok") : t("byokMissingKey");
        })(),
      ),
    ]);
  } else {
    const tooltipLabel = el("span", { className: "label-with-info" }, [
      el("span", {}, t("tooltipsLabel")),
      el("span", { className: "info-btn", title: t("tooltipsHint") }, svgIcon(ICON.info)),
    ]);
    const bubblesOnlyLabel = el("span", { className: "label-with-info" }, [
      el("span", {}, t("bubblesOnly")),
      el("span", { className: "info-btn", title: t("bubblesOnlyHint") }, svgIcon(ICON.info)),
    ]);
    const aiInpaintLabel = el("span", { className: "label-with-info" }, [
      el("span", {}, t("aiInpainting")),
      el("span", { className: "info-btn", title: t("aiInpaintingHint") }, svgIcon(ICON.info)),
    ]);

    const isByok = settings[PREFERENCE_KEY.ENGINE_MODE] === "byok";
    const engineMode = isByok ? "byok" : "local";
    const providerKey = settings[PREFERENCE_KEY.BYOK_PROVIDER] || "groq";
    const providerEntry = BYOK_PROVIDERS.find(([code]) => code === providerKey) || BYOK_PROVIDERS[0];
    const requiresKey = Boolean(providerEntry[5]);
    const defaultBaseUrl = providerEntry[4] || "";

    const byokBody = [
      settingRow(
        el("span", {}, t("engineMode")),
        select(ENGINE_MODES, engineMode, async (value) => {
          await setSettings({ [PREFERENCE_KEY.ENGINE_MODE]: value });
          render(root);
        }),
        ENGINE_MODES.find(([code]) => code === engineMode)?.[1],
      ),
    ];

    if (isByok) {
      const apiKeyUrl = providerEntry[3] || "";
      const isOllama = providerKey === "ollama";
      const showBaseUrl = providerKey === "custom" || isOllama;
      const toneValue = settings[PREFERENCE_KEY.BYOK_TONE] || "casual";
      const toneOptions = TRANSLATION_TONES.map(([code]) => [
        code,
        t(code === "slang" ? "byokToneSlang" : code === "neutral" ? "byokToneNeutral" : "byokToneCasual"),
      ]);
      const apiKeyInput = el("input", {
        type: "password",
        className: "input",
        placeholder: requiresKey ? "gsk_... / AIza... / sk-..." : isOllama ? "Optional (local)" : "Optional / sk-...",
        value: settings[PREFERENCE_KEY.BYOK_API_KEY] || "",
        oninput: (event) => {
          uiState.byokTestState = "";
          uiState.byokTestMsg = "";
          setSettings({ [PREFERENCE_KEY.BYOK_API_KEY]: event.target.value.trim() });
        },
        onchange: (event) => setSettings({ [PREFERENCE_KEY.BYOK_API_KEY]: event.target.value.trim() }),
      });
      const isGroq = providerKey === "groq";
      const groqModelVal = GROQ_MODELS.some(([code]) => code === settings[PREFERENCE_KEY.BYOK_MODEL])
        ? settings[PREFERENCE_KEY.BYOK_MODEL]
        : GROQ_MODELS[0][0];
      const modelInput = isGroq
        ? select(GROQ_MODELS, groqModelVal, (value) => {
            uiState.byokTestState = "";
            uiState.byokTestMsg = "";
            setSettings({ [PREFERENCE_KEY.BYOK_MODEL]: value });
          })
        : el("input", {
            type: "text",
            className: "input",
            placeholder: providerEntry[2],
            value: settings[PREFERENCE_KEY.BYOK_MODEL] || providerEntry[2],
            onchange: (event) =>
              setSettings({ [PREFERENCE_KEY.BYOK_MODEL]: event.target.value.trim() || providerEntry[2] }),
          });
      let baseUrlInput = null;

      byokBody.push(
        settingRow(
          el("span", {}, t("byokProvider")),
          select(
            BYOK_PROVIDERS.map(([code, label]) => [code, label]),
            providerKey,
            async (value) => {
              const nextProv = BYOK_PROVIDERS.find(([c]) => c === value) || BYOK_PROVIDERS[0];
              uiState.byokTestState = "";
              uiState.byokTestMsg = "";
              const patch = {
                [PREFERENCE_KEY.BYOK_PROVIDER]: value,
                [PREFERENCE_KEY.BYOK_MODEL]: nextProv[2],
              };
              if (value === "ollama" || value === "custom") {
                patch[PREFERENCE_KEY.BYOK_BASE_URL] = nextProv[4] || "";
              }
              await setSettings(patch);
              render(root);
            },
          ),
        ),
        settingRow(
          el("span", {}, t("byokTone")),
          select(toneOptions, toneValue, (value) => setSettings({ [PREFERENCE_KEY.BYOK_TONE]: value })),
        ),
        settingRow(el("span", {}, t("byokApiKey")), apiKeyInput),
        settingRow(el("span", {}, t("byokModel")), modelInput),
      );
      if (showBaseUrl) {
        baseUrlInput = el("input", {
          type: "url",
          className: "input",
          placeholder: defaultBaseUrl || "https://api.openai.com/v1",
          value: settings[PREFERENCE_KEY.BYOK_BASE_URL] || defaultBaseUrl,
          onchange: (event) =>
            setSettings({ [PREFERENCE_KEY.BYOK_BASE_URL]: event.target.value.trim() || defaultBaseUrl }),
        });
        byokBody.push(settingRow(el("span", {}, t("byokBaseUrl")), baseUrlInput));
      }

      const testStatusEl = el(
        "p",
        {
          className: `byok-test-msg${
            uiState.byokTestState === "ok"
              ? " is-ok"
              : uiState.byokTestState === "fail"
                ? " is-fail"
                : ""
          }`,
        },
        uiState.byokTestMsg,
      );

      const testBtn = el(
        "button",
        {
          type: "button",
          className: "btn-test",
          disabled: uiState.byokTestState === "testing",
          onclick: async () => {
            const key = apiKeyInput.value.trim();
            const model = modelInput.value.trim() || providerEntry[2];
            const baseUrl = baseUrlInput ? baseUrlInput.value.trim() : settings[PREFERENCE_KEY.BYOK_BASE_URL] || "";
            uiState.byokTestState = "testing";
            uiState.byokTestMsg = t("byokTesting");
            testBtn.disabled = true;
            testStatusEl.className = "byok-test-msg";
            testStatusEl.textContent = uiState.byokTestMsg;
            try {
              const res = await new Promise((resolve, reject) => {
                chrome.runtime.sendMessage(
                  {
                    target: "background",
                    type: MESSAGE.BYOK_TEST,
                    payload: { provider: providerKey, apiKey: key, model, baseUrl },
                  },
                  (response) => {
                    if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
                    else if (!response?.ok) reject(new Error(response?.error || "Test failed"));
                    else resolve(response.result);
                  },
                );
              });
              const resolvedModel = res.model || model;
              modelInput.value = resolvedModel;
              await setSettings({
                [PREFERENCE_KEY.BYOK_API_KEY]: key,
                [PREFERENCE_KEY.BYOK_MODEL]: resolvedModel,
                ...(baseUrlInput ? { [PREFERENCE_KEY.BYOK_BASE_URL]: baseUrl } : {}),
              });
              uiState.byokTestState = "ok";
              uiState.byokTestMsg = `${t("byokTestOk")} (${resolvedModel}, ${res.latencyMs}ms)`;
              testStatusEl.className = "byok-test-msg is-ok";
              testStatusEl.textContent = uiState.byokTestMsg;
            } catch (error) {
              uiState.byokTestState = "fail";
              uiState.byokTestMsg = `${t("byokTestFail")}: ${String(error?.message || error)}`;
              testStatusEl.className = "byok-test-msg is-fail";
              testStatusEl.textContent = uiState.byokTestMsg;
            } finally {
              testBtn.disabled = false;
            }
          },
        },
        t("byokTestBtn"),
      );

      const glossaryRaw = settings[PREFERENCE_KEY.BYOK_GLOSSARY] || "";
      const glossaryCountEl = el(
        "span",
        { className: "byok-glossary-count" },
        `${parseGlossary(glossaryRaw).length} ${t("byokGlossaryTerms")}`,
      );
      let glossarySaveTimer = 0;
      const saveGlossaryValue = (val) => {
        clearTimeout(glossarySaveTimer);
        setSettings({ [PREFERENCE_KEY.BYOK_GLOSSARY]: val });
      };
      const glossaryInput = el("textarea", {
        className: "textarea byok-glossary",
        rows: 4,
        spellcheck: false,
        placeholder: t("byokGlossaryPlaceholder"),
        value: glossaryRaw,
        oninput: (event) => {
          const val = event.target.value;
          glossaryCountEl.textContent = `${parseGlossary(val).length} ${t("byokGlossaryTerms")}`;
          clearTimeout(glossarySaveTimer);
          glossarySaveTimer = setTimeout(() => setSettings({ [PREFERENCE_KEY.BYOK_GLOSSARY]: val }), 300);
        },
        onchange: (event) => saveGlossaryValue(event.target.value),
        onblur: (event) => saveGlossaryValue(event.target.value),
      });

      const missingRequiredKey = requiresKey && !settings[PREFERENCE_KEY.BYOK_API_KEY]?.trim();
      byokBody.push(
        el("div", { className: "byok-actions" }, [
          testBtn,
          apiKeyUrl
            ? el(
                "a",
                {
                  className: "byok-link",
                  href: apiKeyUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                },
                isOllama ? t("byokGetOllama") : t("byokGetKey"),
              )
            : null,
        ]),
        testStatusEl,
        el("div", { className: "byok-glossary-wrap" }, [
          el("div", { className: "byok-glossary-head" }, [
            el("span", { className: "byok-glossary-label" }, t("byokGlossary")),
            glossaryCountEl,
          ]),
          glossaryInput,
          el("p", { className: "note" }, t("byokGlossaryHint")),
        ]),
        el(
          "p",
          { className: `note${missingRequiredKey ? " note-warn" : ""}` },
          missingRequiredKey ? t("byokMissingKey") : isOllama ? t("byokOllamaHint") : t("byokHint"),
        ),
      );
    } else {
      byokBody.push(el("p", { className: "note" }, t("quotaNote")));
    }

    main = el("main", { className: "panel settings-panel" }, [
      themePicker(theme),
      accordion({
        icon: ICON.text,
        title: t("sectionText"),
        open: uiState.textOpen,
        onToggle: () => {
          uiState.textOpen = !uiState.textOpen;
          render(root);
        },
        body: [
          settingRow(
            el("span", {}, t("fontFamily")),
            select(
              FONT_FAMILIES,
              FONT_FAMILIES.some(([code]) => code === settings[PREFERENCE_KEY.FONT_FAMILY])
                ? settings[PREFERENCE_KEY.FONT_FAMILY]
                : "wild-words",
              (value) => setSettings({ [PREFERENCE_KEY.FONT_FAMILY]: value }),
            ),
          ),
        ],
      }),
      el("hr", { className: "divider" }),
      accordion({
        icon: ICON.sliders,
        title: t("sectionReaderTools"),
        open: uiState.toolsOpen,
        onToggle: () => {
          uiState.toolsOpen = !uiState.toolsOpen;
          render(root);
        },
        body: [
          settingRow(
            tooltipLabel,
            toggleSwitch(settings[PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS], {
              label: t("tooltipsLabel"),
              onChange: (checked) => setSettings({ [PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS]: checked }),
            }),
          ),
          settingRow(
            el("span", {}, t("downloadButton")),
            toggleSwitch(settings[PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON], {
              label: t("downloadButton"),
              onChange: (checked) => setSettings({ [PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON]: checked }),
            }),
          ),
          settingRow(
            el("span", {}, t("retranslateButton")),
            toggleSwitch(settings[PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON], {
              label: t("retranslateButton"),
              onChange: (checked) => setSettings({ [PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON]: checked }),
            }),
          ),
          settingRow(
            bubblesOnlyLabel,
            toggleSwitch(Boolean(settings[PREFERENCE_KEY.BUBBLES_ONLY]), {
              label: t("bubblesOnly"),
              onChange: (checked) => setSettings({ [PREFERENCE_KEY.BUBBLES_ONLY]: checked }),
            }),
          ),
          settingRow(
            aiInpaintLabel,
            toggleSwitch(settings[PREFERENCE_KEY.AI_INPAINTING] !== false, {
              label: t("aiInpainting"),
              onChange: (checked) => setSettings({ [PREFERENCE_KEY.AI_INPAINTING]: checked }),
            }),
          ),
        ],
      }),
      el("hr", { className: "divider" }),
      accordion({
        icon: ICON.sparkles,
        title: t("sectionByok"),
        open: uiState.byokOpen,
        onToggle: () => {
          uiState.byokOpen = !uiState.byokOpen;
          render(root);
        },
        body: byokBody,
      }),
      el("hr", { className: "divider" }),
      el("div", { className: "row sys-row" }, [
        el("div", { className: "row-label with-icon" }, [
          svgIcon(ICON.globe),
          el("span", {}, t("systemLanguage")),
        ]),
        el(
          "div",
          { className: "row-ctrl" },
          select(SYSTEM_LANGS, settings[PREFERENCE_KEY.SYSTEM_LANGUAGE], async (value) => {
            await setSettings({ [PREFERENCE_KEY.SYSTEM_LANGUAGE]: value });
            setUiLang(value);
            render(root);
          }, t("systemLanguage")),
        ),
      ]),
    ]);
  }

  const nav = el("nav", { className: "tabs" }, [
    el(
      "button",
      {
        type: "button",
        className: `tab${uiState.tab === "translate" ? " is-active" : ""}`,
        title: t("tabTranslate"),
        "aria-label": t("tabTranslate"),
        "aria-pressed": String(uiState.tab === "translate"),
        onclick: () => {
          uiState.tab = "translate";
          render(root);
        },
      },
      [svgIcon(ICON.translate), el("span", { className: "tab-label" }, t("tabTranslate"))],
    ),
    el(
      "button",
      {
        type: "button",
        className: `tab${uiState.tab === "settings" ? " is-active" : ""}`,
        title: t("tabSettings"),
        "aria-label": t("tabSettings"),
        "aria-pressed": String(uiState.tab === "settings"),
        onclick: () => {
          uiState.tab = "settings";
          render(root);
        },
      },
      [svgIcon(ICON.settings), el("span", { className: "tab-label" }, t("tabSettings"))],
    ),
  ]);

  root.textContent = "";
  root.append(header, main, nav);
}

const style = document.createElement("style");
style.textContent = UI_THEME_CSS;
document.head.appendChild(style);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes[PREFERENCE_KEY.TO_LANG]) return;
  const target = document.querySelector('select[data-setting="toLang"]');
  const value = changes[PREFERENCE_KEY.TO_LANG].newValue;
  if (target && value && target.value !== value) target.value = value;
});

render(document.getElementById("root")).catch((error) => {
  document.getElementById("root").textContent = String(error);
});
