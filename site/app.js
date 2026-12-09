// Theme switcher matching the extension's Classic Paper / Shounen Cobalt / Shoujo Iris palettes
const themeButtons = document.querySelectorAll("[data-set-theme]");
for (const btn of themeButtons) {
  btn.addEventListener("click", () => {
    const theme = btn.dataset.setTheme;
    document.documentElement.dataset.theme = theme;
    for (const b of themeButtons) {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    }
  });
}

// Extension popup screenshot switcher (Translate vs Settings)
const previewImg = document.getElementById("preview-img");
const previewTabs = document.querySelectorAll("[data-preview]");
const PREVIEW_MAP = {
  translate: {
    src: "assets/ui-translate.png",
    alt: "Koma Translator Translate popup interface",
  },
  settings: {
    src: "assets/ui-settings.png",
    alt: "Koma Translator Settings popup interface",
  },
};

for (const tab of previewTabs) {
  tab.addEventListener("click", () => {
    const key = tab.dataset.preview;
    const target = PREVIEW_MAP[key];
    if (!target || !previewImg) return;
    previewImg.src = target.src;
    previewImg.alt = target.alt;
    for (const t of previewTabs) {
      const active = t === tab;
      t.classList.toggle("is-active", active);
      t.setAttribute("aria-selected", String(active));
    }
  });
}

// Interactive comic panel Original / Translated toggle
const comicPanel = document.getElementById("comic-panel");
const demoButtons = document.querySelectorAll("[data-demo-view]");
const bubbleTexts = document.querySelectorAll(".bubble-text");

for (const btn of demoButtons) {
  btn.addEventListener("click", () => {
    const view = btn.dataset.demoView;
    if (comicPanel) comicPanel.dataset.view = view;
    for (const el of bubbleTexts) {
      el.textContent = view === "original" ? el.dataset.orig : el.dataset.trans;
    }
    for (const b of demoButtons) {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    }
  });
}

// One-click copy for install commands
const copyBtn = document.getElementById("copy-cmd");
const installCmd = document.getElementById("install-cmd");
if (copyBtn && installCmd) {
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(installCmd.textContent.trim());
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy commands";
      }, 1800);
    } catch {
      copyBtn.textContent = "Copy failed";
    }
  });
}
