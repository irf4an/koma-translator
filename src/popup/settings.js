import {
  BYOK_PROVIDERS,
  ENGINE_MODES,
  FONT_FAMILIES,
  GROQ_MODELS,
  MESSAGE,
  PREFERENCE_KEY,
  SYSTEM_LANGS,
  TRANSLATION_TONES,
} from "../shared/consts.js";
import { getSettings, setSettings } from "../shared/storage.js";
import { parseGlossary } from "../shared/glossary.js";
import { setUiLang, t } from "../shared/i18n.js";
import { DEFAULT_UI_THEME, normalizeUiTheme, UI_THEMES } from "../shared/ui-theme.js";
import { el, engineInfo, fillSelect, ICON, setSelectValue, svgIcon } from "./ui.js";

const uiState = {
  section: "",
  cacheNote: "",
  byokTestState: "", // "", "testing", "ok", "fail"
  byokTestMsg: "",
};

function select(options, value, onChange, label) {
  const node = el("select", {
    className: "select",
    onchange: (event) => onChange(event.target.value),
  });
  fillSelect(node, options);
  setSelectValue(node, value);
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
  return el("span", { className: `switch${disabled ? " is-disabled" : ""}` }, [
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

function accordion({ id, icon, title, body }) {
  const open = uiState.section === id;
  const head = el(
    "button",
    {
      type: "button",
      className: `acc-head${open ? " is-open" : ""}`,
      "aria-expanded": String(open),
      "aria-controls": id,
      onclick: () => {
        uiState.section = content.hidden ? id : "";
        for (const button of head.closest("main").querySelectorAll(".acc-head")) {
          const expanded = button.getAttribute("aria-controls") === uiState.section;
          button.classList.toggle("is-open", expanded);
          button.setAttribute("aria-expanded", String(expanded));
          button.nextElementSibling.hidden = !expanded;
        }
        head.parentElement.scrollIntoView({ block: "nearest" });
        head.scrollIntoView({ block: "nearest" });
      },
    },
    [
      el("span", { className: "acc-title" }, [svgIcon(icon), el("span", {}, title)]),
      svgIcon(ICON.chevron, "chev"),
    ],
  );
  const content = el("div", { id, className: "acc-body", hidden: !open }, body);
  return el("section", { className: "acc" }, [head, content]);
}

function themePicker(theme, applyTheme) {
  const status = el("p", { className: "theme-status", role: "status" });
  const choices = el("div", { className: "theme-options" });
  for (const { id, label } of UI_THEMES) {
    const input = el("input", {
      type: "radio",
      name: "theme",
      "aria-label": id === DEFAULT_UI_THEME ? label + " (" + t("themeDefault") + ")" : label,
      value: id,
      checked: id === theme,
      onchange: async () => {
        if (!input.checked) return;
        applyTheme(id);
        status.textContent = "";
        try {
          await setSettings({ [PREFERENCE_KEY.UI_THEME]: id });
        } catch {
          if (!input.checked) return;
          const saved = normalizeUiTheme((await getSettings([PREFERENCE_KEY.UI_THEME]).catch(() => ({})))[PREFERENCE_KEY.UI_THEME]);
          if (!input.checked) return;
          applyTheme(saved);
          choices.querySelector(`input[value="${saved}"]`).checked = true;
          status.textContent = t("themeSaveFailed");
        }
      },
    });
    choices.append(el("label", { className: "theme-option", title: input.getAttribute("aria-label") }, [
      input,
      el("span", { className: "theme-swatch", "data-mt-theme-option": id, "aria-hidden": "true" }),
    ]));
  }
  return el("fieldset", { className: "theme-picker" }, [
    el("legend", { className: "theme-title" }, [svgIcon(ICON.palette), t("popupAppearance")]),
    choices,
    status,
  ]);
}

export function createSettingsPanel(settings, { refresh, openEngine, applyTheme }) {
  if (openEngine) uiState.section = "engine";
  const theme = normalizeUiTheme(settings[PREFERENCE_KEY.UI_THEME]);
  const { isByok, providerEntry, requiresKey, missingRequiredKey } = engineInfo(settings);
  const engineMode = isByok ? "byok" : "local";
  const changeEngine = async (value) => {
    await setSettings({ [PREFERENCE_KEY.ENGINE_MODE]: value });
    refresh();
  };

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

  const providerKey = providerEntry[0];
  const defaultBaseUrl = providerEntry[4] || "";

  const byokBody = [
    settingRow(
      el("span", {}, t("engineMode")),
      select(ENGINE_MODES, engineMode, changeEngine),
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
            refresh();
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
      "aria-label": t("byokGlossary"),
      spellcheck: false,
      placeholder: t("byokGlossaryPlaceholder"),
      value: glossaryRaw,
      onfocus: (event) => event.currentTarget.scrollIntoView({ block: "nearest" }),
      oninput: (event) => {
        const val = event.target.value;
        glossaryCountEl.textContent = `${parseGlossary(val).length} ${t("byokGlossaryTerms")}`;
        clearTimeout(glossarySaveTimer);
        glossarySaveTimer = setTimeout(() => setSettings({ [PREFERENCE_KEY.BYOK_GLOSSARY]: val }), 300);
      },
      onchange: (event) => saveGlossaryValue(event.target.value),
      onblur: (event) => saveGlossaryValue(event.target.value),
    });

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

  const main = el("main", { className: "panel settings-panel" }, [
    el("section", { className: "appearance" }, [
      themePicker(theme, applyTheme),
      settingRow(
        el("span", {}, t("popupFont")),
        select(
          FONT_FAMILIES,
          FONT_FAMILIES.some(([code]) => code === settings[PREFERENCE_KEY.FONT_FAMILY])
            ? settings[PREFERENCE_KEY.FONT_FAMILY]
            : "wild-words",
          (value) => setSettings({ [PREFERENCE_KEY.FONT_FAMILY]: value }),
        ),
      ),
    ]),
    accordion({
      id: "tools",
      icon: ICON.library,
      title: t("sectionReaderTools"),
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
    accordion({
      id: "engine",
      icon: ICON.engine,
      title: t("sectionByok"),
      body: byokBody,
    }),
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
          refresh();
        }, t("systemLanguage")),
      ),
    ]),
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
          const status = main.querySelector(".status");
          if (status) status.textContent = uiState.cacheNote;
        },
      },
      [svgIcon(ICON.trash), t("clearCache")],
    ),
    el("p", { className: "status", role: "status" }, uiState.cacheNote),
  ]);
  return main;
}
