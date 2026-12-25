export const UI_THEMES = [
  { id: "koma-pop", sumi: "#ffdb64", scan: "#54cfc1", label: "Koma Pop", primary: "#ffc900", accent: "#ff90e8", highlight: "#23a094", paper: "#f7f4ec", libraryCard: "#d8f5df", strong: "#941d37" },
  { id: "tangerine", sumi: "#ffad70", scan: "#73dded", label: "Tangerine", primary: "#ff914d", accent: "#c5a1ff", highlight: "#46b9cc", paper: "#fff3e8", libraryCard: "#fff0b9", strong: "#923607" },
  { id: "matcha", sumi: "#bce680", scan: "#58bdb0", label: "Matcha", primary: "#a5de61", accent: "#ffac83", highlight: "#4eaa98", paper: "#f0f6e8", libraryCard: "#d6ebff", strong: "#306027" },
  { id: "taro", sumi: "#c49fff", scan: "#ff9ab9", label: "Taro", primary: "#bb94ff", accent: "#87ebce", highlight: "#ff94b5", paper: "#f5efff", libraryCard: "#e9e2ff", strong: "#60329b" },
];

export const DEFAULT_UI_THEME = UI_THEMES[0].id;

export function normalizeUiTheme(theme) {
  return UI_THEMES.some(({ id }) => id === theme) ? theme : DEFAULT_UI_THEME;
}

// The same palette drives the live UI and each popup swatch.
export const UI_THEME_CSS = UI_THEMES.map(({ id, sumi, scan, primary, accent, highlight, paper, libraryCard, strong }) => `
[data-mt-theme="${id}"], [data-mt-theme-option="${id}"] {
  --sumi-body: ${sumi};
  --sumi-contrast: ${scan};
  --mt-ui-primary: ${primary};
  --mt-ui-secondary: ${accent};
  --mt-ui-highlight: ${highlight};
  --mt-ui-paper: ${paper};
  --mt-ui-library-card: ${libraryCard};
  --mt-ui-accent: ${strong};
  --mt-ui-surface: ${id === DEFAULT_UI_THEME ? "#fffdf8" : "#fff"};
  --mt-ui-ink: #19151a;
  --mt-ui-muted: #52434a;
  --mt-ui-wash: ${id === DEFAULT_UI_THEME ? "#ede5df" : "color-mix(in srgb, var(--mt-ui-primary) 18%, white)"};
  --mt-ui-selected: color-mix(in srgb, var(--mt-ui-primary) 20%, white);
  --mt-ui-hover: color-mix(in srgb, var(--mt-ui-primary) 32%, white);
  --mt-ui-header: var(--mt-ui-paper);
  --mt-ui-emblem: var(--mt-ui-secondary);
  --mt-ui-active: var(--mt-ui-ink);
}
`).join("");
