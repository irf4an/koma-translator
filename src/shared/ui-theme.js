export const UI_THEMES = [
  { id: "classic", label: "Classic Paper" },
  { id: "shounen", label: "Shounen Cobalt" },
  { id: "shoujo", label: "Shoujo Iris" },
];

export function normalizeUiTheme(theme) {
  return UI_THEMES.some(({ id }) => id === theme) ? theme : "classic";
}

export const UI_THEME_CSS = `
[data-mt-theme="classic"], [data-mt-theme-option="classic"] {
  --mt-ui-paper: #f7f4ec;
  --mt-ui-surface: #fffdf8;
  --mt-ui-ink: #19151a;
  --mt-ui-muted: #52434a;
  --mt-ui-wash: #ede5df;
  --mt-ui-accent: #941d37;
  --mt-ui-header: var(--mt-ui-paper);
  --mt-ui-halftone: var(--mt-ui-ink);
  --mt-ui-emblem: var(--mt-ui-accent);
  --mt-ui-feature: var(--mt-ui-surface);
  --mt-ui-active: var(--mt-ui-ink);
}
[data-mt-theme="shounen"], [data-mt-theme-option="shounen"] {
  --mt-ui-paper: #eef4ff;
  --mt-ui-surface: #fdfeff;
  --mt-ui-ink: #15254b;
  --mt-ui-muted: #394c70;
  --mt-ui-wash: #dce7fa;
  --mt-ui-accent: #2448b1;
  --mt-ui-header: var(--mt-ui-paper);
  --mt-ui-halftone: var(--mt-ui-accent);
  --mt-ui-emblem: #ffd456;
  --mt-ui-feature: var(--mt-ui-emblem);
  --mt-ui-active: var(--mt-ui-accent);
}
[data-mt-theme="shoujo"], [data-mt-theme-option="shoujo"] {
  --mt-ui-paper: #fbf1f7;
  --mt-ui-surface: #fffbfd;
  --mt-ui-ink: #492440;
  --mt-ui-muted: #633c5a;
  --mt-ui-wash: #edddf5;
  --mt-ui-accent: #9a286c;
  --mt-ui-header: #ebd7f4;
  --mt-ui-halftone: var(--mt-ui-accent);
  --mt-ui-emblem: var(--mt-ui-accent);
  --mt-ui-feature: var(--mt-ui-wash);
  --mt-ui-active: var(--mt-ui-ink);
}
`;
