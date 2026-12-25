import { elapsedMetric } from "../shared/deep-profile.js";
// Overlay bubbles drawn on top of each detected image, plus the status badge.
import { PREFERENCE_KEY, STATUS, TARGET_LANGS } from "../shared/consts.js";
import { normalizeChapterMode } from "../shared/chapter-db.js";
import { t } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";
import { resolveBubbleOverlaps } from "./layout.js";
import { layoutBubble, layoutPageBubbles } from "./typography.js";

const ROOT_CLASS = "mt-root";
const STYLE_ID = "mt-styles";

const CSS = `${UI_THEME_CSS}
.mt-root { position: absolute; inset: 0; pointer-events: none; z-index: 2147483000; }
.mt-root, .mt-layer {
  --mt-font: 14px;
  --mt-family: "Trebuchet MS", "Segoe UI", "Noto Sans", system-ui, sans-serif;
  --mt-text: #111;
  --mt-tooltip: #ffffff;
  --mt-border: #00000033;
  background: transparent !important;
}
.mt-layer[data-mt-scheme="dark"], .mt-root[data-mt-scheme="dark"] {
  --mt-text: #f5f5f5;
  --mt-tooltip: #1b1b1d;
  --mt-border: #ffffff40;
}
.mt-inpaint {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.mt-bubble {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  pointer-events: auto;
  cursor: pointer;
  font-family: var(--mt-family) !important;
  font-size: var(--mt-font);
  font-weight: 400;
  line-height: 1.15;
  text-align: center;
  color: #0d0d0d;
  background: #fff;
  border-radius: 8px;
  box-sizing: border-box;
  padding: 2px 4px;
  -webkit-font-smoothing: antialiased;
}
.mt-bubble-text {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 100%;
  font-family: var(--mt-family) !important;
  word-break: normal;
  overflow-wrap: normal;
  hyphens: none;
}
.mt-line {
  display: block;
  font-family: var(--mt-family) !important;
  white-space: nowrap;
}
.mt-layer[data-view="original"] .mt-inpaint,
.mt-layer[data-view="original"] .mt-bubble {
  opacity: 0;
  pointer-events: none;
}
.mt-bubble[data-inpaint="1"] {
  background: transparent;
  border-radius: 0;
  padding: 1px 2px;
}
.mt-bubble[data-manual-fs="1"] {
  overflow: visible;
  padding: 0 1px;
}
.mt-bubble[data-italic="1"] {
  font-style: italic;
}
.mt-bubble[data-weight="bold"] {
  font-weight: 700;
  letter-spacing: 0.01em;
}
.mt-bubble[data-weight="heavy"] {
  font-weight: 800;
  line-height: 1.06;
  letter-spacing: -0.01em;
}
.mt-bubble[data-style="halo"] {
  overflow: visible;
  color: #0d0d0d;
  text-shadow:
    -2px -2px 0 #fff,
     2px -2px 0 #fff,
    -2px  2px 0 #fff,
     2px  2px 0 #fff,
     0px -2px 0 #fff,
     0px  2px 0 #fff,
    -2px  0px 0 #fff,
     2px  0px 0 #fff,
     0px  0px 4px #fff;
}
.mt-bubble[data-style="sfx"] {
  overflow: visible;
  background: transparent;
  color: #0d0d0d;
  font-weight: 800;
  line-height: 1.04;
  letter-spacing: 0.03em;
  text-shadow:
    -2px -2px 0 #fff,
     2px -2px 0 #fff,
    -2px  2px 0 #fff,
     2px  2px 0 #fff,
     0px -2px 0 #fff,
     0px  2px 0 #fff,
    -2px  0px 0 #fff,
     2px  0px 0 #fff;
}
.mt-bubble[data-style="inverted"] {
  color: #fff;
  font-weight: 700;
}
.mt-bubble[data-style="outlined"] {
  overflow: visible;
  color: #fff;
  font-weight: 800;
  line-height: 1.06;
  text-shadow:
    -2px -2px 0 #111,
     2px -2px 0 #111,
    -2px  2px 0 #111,
     2px  2px 0 #111,
     0px -2px 0 #111,
     0px  2px 0 #111,
    -2px  0px 0 #111,
     2px  0px 0 #111,
     0px  0px 5px rgba(0, 0, 0, 0.85);
}
.mt-bubble[data-mode="original"] {
  background: transparent !important;
  color: transparent !important;
  text-shadow: none !important;
}
.mt-bubble[data-mode="original"]:hover {
  outline: 1.5px dashed rgba(180, 24, 61, 0.78);
  background: rgba(180, 24, 61, 0.08) !important;
}
.mt-bubble[dir="rtl"] { direction: rtl; }
.mt-bubble:hover { outline: 1px dashed var(--mt-border); }
.mt-tooltip {
  position: fixed;
  max-width: 280px;
  padding: 6px 8px;
  font: 12px/1.4 system-ui, sans-serif;
  color: var(--mt-text, #111111);
  background: var(--mt-tooltip, #ffffff);
  border: 1px solid var(--mt-border, #00000033);
  border-radius: 6px;
  box-shadow: 0 6px 20px #0003;
  pointer-events: none;
  z-index: 2147483647;
  white-space: pre-wrap;
}
.mt-badge {
  position: fixed;
  right: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font: 12px/1.2 system-ui, sans-serif;
  color: #fff;
  background: #b4183d;
  border-radius: 999px;
  box-shadow: 0 8px 24px #0004;
  pointer-events: auto;
  z-index: 2147483647;
  transition: opacity .2s;
}
.mt-badge[hidden] { display: none; }
.mt-badge button {
  all: unset;
  cursor: pointer;
  padding: 2px 8px;
  border: 1px solid #ffffff66;
  border-radius: 999px;
  font: inherit;
}
.mt-badge button:hover { background: #ffffff1a; }
.mt-spinner {
  width: 10px;
  height: 10px;
  border: 2px solid #ffffff66;
  border-top-color: #fff;
  border-radius: 50%;
  animation: mt-spin .8s linear infinite;
}
.mt-image-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 6px;
  pointer-events: auto;
  z-index: 2;
}
.mt-image-btn {
  all: unset;
  box-sizing: border-box;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #b4183d;
  color: #fff;
  border-radius: 5px;
  box-shadow: 0 2px 8px #0004;
  cursor: pointer;
  opacity: 0.9;
  transition: opacity .15s, transform .15s;
}
.mt-image-btn:hover { opacity: 1; transform: scale(1.04); }
.mt-image-btn:disabled { opacity: 0.65; cursor: wait; }
.mt-image-btn[data-loading="1"] svg { animation: mt-spin .8s linear infinite; }
@keyframes mt-spin { to { transform: rotate(360deg); } }
.mt-drawer {
  position: fixed;
  left: 0;
  top: 50%;
  transform: translate(calc(-100% + 30px), -50%);
  display: flex;
  align-items: center;
  pointer-events: auto;
  z-index: 2147483646;
  transition: transform .2s ease;
  font: 12px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
  color-scheme: light;
}
.mt-drawer[hidden] { display: none; }
.mt-drawer[data-open="1"] {
  transform: translate(0, -50%);
}
.mt-drawer-card {
  box-sizing: border-box;
  width: 204px;
  max-height: 96vh;
  overflow-y: auto;
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--mt-ui-paper);
  color: var(--mt-ui-ink);
  border: 2px solid var(--mt-ui-ink);
  box-shadow: 3px 3px var(--mt-ui-ink);
}
.mt-drawer-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mt-drawer-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 750;
  color: var(--mt-ui-muted);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.mt-drawer-select {
  width: 100%;
  box-sizing: border-box;
  min-height: 34px;
  padding: 6px 9px;
  border-radius: 0;
  border: 1px solid var(--mt-ui-ink);
  background: var(--mt-ui-surface);
  color: var(--mt-ui-ink);
  font: inherit;
  font-weight: 650;
  cursor: pointer;
}
.mt-drawer :focus-visible {
  outline: 2px solid var(--mt-ui-accent);
  outline-offset: 2px;
}
.mt-drawer-size { border-top: 1px solid var(--mt-ui-ink); margin-top: 8px; padding-top: 8px; }
.mt-drawer-size .mt-drawer-label { text-transform: none; font-size: 12px; letter-spacing: normal; color: var(--mt-ui-ink); }
.mt-drawer-size .mt-drawer-label > :last-child { color: var(--mt-ui-accent); }
.mt-drawer-range {
  width: 100%;
  margin: 2px 0 0;
  accent-color: var(--mt-ui-accent);
  cursor: pointer;
}
.mt-drawer-ticks {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--mt-ui-muted);
}
.mt-drawer-ticks .is-auto {
  color: var(--mt-ui-accent);
  font-weight: 750;
}
.mt-drawer-offline {
  border-top: 1px solid var(--mt-ui-ink);
  margin-top: 4px;
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mt-drawer-offline-status {
  font-size: 11px;
  font-weight: 650;
  color: var(--mt-ui-muted);
  line-height: 1.3;
  word-break: break-word;
}
.mt-drawer-offline-status[data-error="1"] {
  color: var(--mt-ui-accent);
}
.mt-drawer-progress {
  width: 100%;
  height: 6px;
  background: var(--mt-ui-wash);
  border: 1px solid var(--mt-ui-ink);
  overflow: hidden;
  box-sizing: border-box;
}
.mt-drawer-progress-fill {
  height: 100%;
  width: 0%;
  background: var(--mt-ui-accent);
  transition: width .15s ease;
}
.mt-drawer-btn-row {
  display: flex;
  gap: 5px;
}
.mt-drawer-btn {
  all: unset;
  box-sizing: border-box;
  flex: 1;
  min-height: 30px;
  padding: 5px 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  color: var(--mt-ui-ink);
  background: var(--mt-ui-surface);
  border: 1px solid var(--mt-ui-ink);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.mt-drawer-btn:hover { background: var(--mt-ui-wash); }
.mt-drawer-btn:disabled { opacity: 0.55; cursor: wait; }
.mt-drawer-btn--primary {
  background: var(--mt-ui-accent);
  color: var(--mt-ui-surface);
  border-color: var(--mt-ui-ink);
}
.mt-drawer-btn--primary:hover {
  background: var(--mt-ui-accent);
  filter: brightness(0.92);
}
.mt-drawer-btn--library {
  width: 100%;
  flex: none;
  min-height: 28px;
  font-size: 10.5px;
  color: var(--mt-ui-ink);
  background: var(--mt-ui-wash);
}
.mt-drawer-btn--library:hover { background: var(--mt-ui-surface); }
.mt-drawer-tab {
  all: unset;
  box-sizing: border-box;
  width: 30px;
  height: 80px;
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
  border-left: 0;
  box-shadow: 3px 3px var(--mt-ui-ink);
  cursor: pointer;
  user-select: none;
  transition: background .15s;
}
.mt-drawer-tab:hover { filter: brightness(0.92); }
.mt-drawer-tab:focus-visible { outline-offset: -4px; outline-color: var(--mt-ui-surface); }

.mt-batch-card {
  width: 340px;
  max-height: min(82dvh, 620px);
  padding: 14px;
  border-radius: 0 10px 10px 0;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 18%, transparent);
  border-left: 0;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.14);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mt-batch-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--mt-ui-ink) 12%, transparent);
}
.mt-batch-head-info {
  min-width: 0;
  flex: 1 1 auto;
}
.mt-batch-series-title {
  margin: 0;
  font: 800 15px/1.25 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-ink);
  text-wrap: balance;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.mt-batch-meta {
  margin: 3px 0 0;
  font: 600 11px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mt-batch-rescan {
  all: unset;
  box-sizing: border-box;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 18%, transparent);
  background: var(--mt-ui-surface);
  color: var(--mt-ui-muted);
  font: 600 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease-out, color 120ms ease-out, border-color 120ms ease-out;
}
.mt-batch-rescan:hover:not(:disabled) {
  background: var(--mt-ui-wash);
  color: var(--mt-ui-ink);
  border-color: color-mix(in srgb, var(--mt-ui-ink) 32%, transparent);
}
.mt-batch-rescan:disabled { opacity: 0.45; cursor: not-allowed; }
.mt-batch-rescan:focus-visible { outline: 2px solid var(--mt-ui-accent); outline-offset: 2px; }
.mt-batch-empty {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0 4px;
}
.mt-batch-empty-note {
  margin: 0;
  font: 600 11.5px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  text-wrap: pretty;
}
.mt-batch-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mt-batch-target:not([hidden]) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 0 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--mt-ui-ink) 12%, transparent);
  color: var(--mt-ui-muted);
  font: 600 11.5px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.mt-batch-target .mt-drawer-select {
  border-radius: 6px;
  border-color: color-mix(in srgb, var(--mt-ui-ink) 28%, transparent);
  font-size: 13px;
}
.mt-batch-target .mt-drawer-select:hover:enabled {
  border-color: var(--mt-ui-accent);
}
.mt-batch-target .mt-drawer-select:disabled {
  cursor: default;
  color: var(--mt-ui-muted);
}
.mt-batch-target-error {
  color: var(--mt-ui-accent);
  text-wrap: pretty;
}
.mt-batch-mode-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 16%, transparent);
  background: var(--mt-ui-wash);
}
.mt-batch-mode-btn {
  all: unset;
  box-sizing: border-box;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  font: 650 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease-out, color 120ms ease-out;
}
.mt-batch-mode-btn:hover:not(:disabled):not(.is-active) {
  color: var(--mt-ui-ink);
}
.mt-batch-mode-btn.is-active {
  background: var(--mt-ui-accent);
  color: var(--mt-ui-surface);
}
.mt-batch-mode-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.mt-batch-mode-btn:focus-visible {
  outline: 2px solid var(--mt-ui-accent);
  outline-offset: 1px;
}
.mt-batch-select-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font: 500 11.5px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  font-variant-numeric: tabular-nums;
}
.mt-batch-select-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.mt-batch-master-btn {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border-radius: 4px;
}
.mt-batch-master-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.mt-batch-master-btn:focus-visible { outline: 2px solid var(--mt-ui-accent); outline-offset: 2px; }
.mt-batch-sel-summary {
  white-space: nowrap;
}
.mt-batch-sel-num {
  color: var(--mt-ui-ink);
  font-weight: 700;
}
.mt-batch-link-group {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.mt-batch-link {
  all: unset;
  box-sizing: border-box;
  padding: 2px 4px;
  border-radius: 4px;
  font: 600 11.5px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  cursor: pointer;
  transition: color 120ms ease-out, background-color 120ms ease-out;
}
.mt-batch-link:hover {
  color: var(--mt-ui-accent);
  background: color-mix(in srgb, var(--mt-ui-accent) 10%, transparent);
}
.mt-batch-link:focus-visible { outline: 2px solid var(--mt-ui-accent); outline-offset: 1px; }
.mt-batch-range {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 18%, transparent);
  background: var(--mt-ui-surface);
  color: var(--mt-ui-ink);
  font: 500 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  transition: border-color 120ms ease-out, box-shadow 120ms ease-out;
}
.mt-batch-range::placeholder {
  color: color-mix(in srgb, var(--mt-ui-muted) 80%, transparent);
}
.mt-batch-range:focus {
  border-color: var(--mt-ui-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--mt-ui-accent) 18%, transparent);
}
.mt-batch-list {
  flex: 1 1 auto;
  min-height: 36px;
  max-height: 320px;
  overflow-y: auto;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 16%, transparent);
  background: var(--mt-ui-surface);
}
.mt-batch-row {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--mt-ui-ink) 8%, transparent);
  cursor: pointer;
  background: transparent;
  transition: background-color 120ms ease-out;
}
.mt-batch-row:last-child { border-bottom: 0; }
.mt-batch-row:hover:not(:disabled) {
  background: color-mix(in srgb, var(--mt-ui-accent) 8%, var(--mt-ui-surface));
}
.mt-batch-row:hover:not(:disabled):not(.is-selected) .mt-batch-check-box {
  border-color: var(--mt-ui-accent);
  background: color-mix(in srgb, var(--mt-ui-accent) 12%, var(--mt-ui-surface));
}
.mt-batch-row.is-selected {
  background: color-mix(in srgb, var(--mt-ui-accent) 12%, var(--mt-ui-surface));
}
.mt-batch-row.is-selected:hover:not(:disabled) {
  background: color-mix(in srgb, var(--mt-ui-accent) 17%, var(--mt-ui-surface));
}
.mt-batch-row:disabled { cursor: default; }
.mt-batch-row:focus-visible {
  outline: 2px solid var(--mt-ui-accent);
  outline-offset: -2px;
}
.mt-batch-check-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: 4px;
  border: 1.5px solid color-mix(in srgb, var(--mt-ui-ink) 32%, transparent);
  background: var(--mt-ui-surface);
  color: transparent;
  transition: background-color 120ms ease-out, border-color 120ms ease-out;
}
.mt-batch-row.is-selected .mt-batch-check-box,
.mt-batch-master-btn[data-state="checked"] .mt-batch-check-box,
.mt-batch-master-btn[data-state="mixed"] .mt-batch-check-box {
  background: var(--mt-ui-accent);
  border-color: var(--mt-ui-accent);
  color: #ffffff;
}
.mt-batch-row-num {
  min-width: 24px;
  text-align: right;
  flex: none;
  font: 600 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  font-variant-numeric: tabular-nums;
}
.mt-batch-row.is-selected .mt-batch-row-num {
  color: var(--mt-ui-accent);
  font-weight: 700;
}
.mt-batch-row-label {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font: 500 12.5px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-ink);
  font-variant-numeric: tabular-nums;
}
.mt-batch-row.is-saved .mt-batch-row-label {
  color: var(--mt-ui-muted);
}
.mt-batch-row.is-selected .mt-batch-row-label {
  color: var(--mt-ui-ink);
  font-weight: 700;
}
.mt-batch-pill {
  flex: none;
  padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 18%, transparent);
  font: 700 9.5px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--mt-ui-muted);
  background: var(--mt-ui-paper);
}
.mt-batch-pill.is-done,
.mt-batch-pill.is-saved {
  color: #15803d;
  border-color: color-mix(in srgb, #15803d 42%, transparent);
  background: #f0fdf4;
}
.mt-batch-pill.is-downloading {
  color: var(--mt-ui-accent);
  border-color: color-mix(in srgb, var(--mt-ui-accent) 45%, transparent);
  background: color-mix(in srgb, var(--mt-ui-accent) 8%, var(--mt-ui-surface));
}
.mt-batch-pill.is-failed {
  color: #b91c1c;
  border-color: color-mix(in srgb, #b91c1c 42%, transparent);
  background: #fef2f2;
}
.mt-batch-note {
  margin: 0;
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 14%, transparent);
  background: var(--mt-ui-paper);
  color: var(--mt-ui-muted);
  font: 500 10.5px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.mt-batch-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--mt-ui-ink) 12%, transparent);
}
.mt-batch-hint {
  margin: 0;
  font: 500 10.5px/1.25 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-muted);
  text-align: center;
}
.mt-batch-status {
  font: 600 11px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--mt-ui-ink);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mt-batch-timer:not([hidden]) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--mt-ui-muted);
  font: 500 12px/1.3 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}
.mt-batch-timer strong {
  color: var(--mt-ui-ink);
  font-size: 14px;
}
.mt-batch-profile {
  font: 600 12px/1.4 system-ui, sans-serif;
  color: var(--mt-ui-ink);
}
.mt-batch-profile summary {
  cursor: pointer;
  color: var(--mt-ui-accent);
}
.mt-batch-profile pre {
  max-height: min(30dvh, 220px);
  overflow: auto;
  white-space: pre-wrap;
  user-select: text;
  margin: 6px 0;
  padding: 8px;
  background: color-mix(in srgb, var(--mt-ui-accent) 6%, transparent);
  border-radius: 6px;
  font: 11px/1.5 ui-monospace, Consolas, monospace;
}
.mt-batch-tab-notice {
  margin: 0;
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--mt-ui-accent) 28%, transparent);
  background: color-mix(in srgb, var(--mt-ui-accent) 8%, var(--mt-ui-surface));
  color: var(--mt-ui-ink);
  font: 500 10.5px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
  text-wrap: pretty;
}
.mt-batch-error-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, #b91c1c 30%, transparent);
  background: #fef2f2;
}
.mt-batch-error-detail {
  margin: 0;
  font: 500 10.5px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #b91c1c;
  word-break: break-word;
  text-wrap: pretty;
}
.mt-batch-retry-btn {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  min-height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font: 700 11px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  border: 1px solid color-mix(in srgb, #b91c1c 45%, transparent);
  background: var(--mt-ui-surface);
  color: #b91c1c;
  cursor: pointer;
  transition: background-color 120ms ease-out, border-color 120ms ease-out;
}
.mt-batch-retry-btn:hover:not(:disabled) {
  background: #fee2e2;
  border-color: color-mix(in srgb, #b91c1c 65%, transparent);
}
.mt-batch-retry-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.mt-batch-retry-btn:focus-visible { outline: 2px solid #b91c1c; outline-offset: 2px; }
.mt-batch-primary-btn {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  min-height: 38px;
  padding: 0 14px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  font: 700 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 14%, transparent);
  background: var(--mt-ui-wash);
  color: var(--mt-ui-muted);
  cursor: not-allowed;
  opacity: 0.78;
  transition: background-color 140ms ease-out, color 140ms ease-out, border-color 140ms ease-out, filter 120ms ease-out;
}
.mt-batch-primary-btn.is-ready {
  background: var(--mt-ui-accent);
  border-color: var(--mt-ui-accent);
  color: #ffffff;
  cursor: pointer;
  opacity: 1;
}
.mt-batch-primary-btn.is-ready:hover:not(:disabled) {
  filter: brightness(0.93);
}
.mt-batch-primary-btn.is-cancel {
  background: var(--mt-ui-surface);
  border-color: color-mix(in srgb, #b91c1c 45%, transparent);
  color: #b91c1c;
  cursor: pointer;
  opacity: 1;
}
.mt-batch-primary-btn.is-cancel:hover:not(:disabled) {
  background: #fef2f2;
}
.mt-batch-primary-btn:disabled:not(.is-ready):not(.is-cancel) {
  cursor: not-allowed;
}
.mt-batch-primary-btn:focus-visible { outline: 2px solid var(--mt-ui-accent); outline-offset: 2px; }
.mt-batch-library-btn {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  min-height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font: 600 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  color: var(--mt-ui-muted);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--mt-ui-ink) 12%, transparent);
  cursor: pointer;
  transition: background-color 120ms ease-out, color 120ms ease-out;
}
.mt-batch-library-btn:hover {
  background: var(--mt-ui-wash);
  color: var(--mt-ui-ink);
}
.mt-batch-library-btn:focus-visible { outline: 2px solid var(--mt-ui-accent); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .mt-drawer, .mt-drawer-tab, .mt-drawer-progress-fill, .mt-batch-check-box, .mt-batch-row, .mt-batch-primary-btn, .mt-batch-retry-btn, .mt-batch-rescan, .mt-batch-library-btn, .mt-batch-link, .mt-batch-range { transition: none; }
}
`;

export function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  const fontFaceCss = chrome.runtime?.getURL
    ? `
@font-face {
  font-family: "MT Bangers";
  font-style: normal;
  font-weight: 400 800;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/bangers.woff2")}") format("woff2");
}
@font-face {
  font-family: "MT Comic Neue";
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/comic-neue-400.woff2")}") format("woff2");
}
@font-face {
  font-family: "MT Comic Neue";
  font-style: normal;
  font-weight: 700 800;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/comic-neue-700.woff2")}") format("woff2");
}
@font-face {
  font-family: "MT CC Wild Words";
  font-style: normal;
  font-weight: 400 800;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/cc-wild-words-roman.ttf")}") format("truetype");
}
@font-face {
  font-family: "MT CC Wild Words";
  font-style: italic;
  font-weight: 400;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/cc-wild-words-italic.ttf")}") format("truetype");
}
@font-face {
  font-family: "MT CC Wild Words";
  font-style: italic;
  font-weight: 700 800;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/cc-wild-words-bold-italic.ttf")}") format("truetype");
}
@font-face {
  font-family: "MT Komika Axis";
  font-style: normal;
  font-weight: 400 800;
  font-display: swap;
  src: url("${chrome.runtime.getURL("vendor/fonts/komika-axis.ttf")}") format("truetype");
}
`
    : "";
  style.textContent = fontFaceCss + CSS;
  (document.head || document.documentElement).appendChild(style);
}

export function ensureRoot() {
  let root = document.querySelector(`.${ROOT_CLASS}`);
  if (root) return root;
  root = document.createElement("div");
  root.className = ROOT_CLASS;
  root.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;";
  document.documentElement.appendChild(root);
  return root;
}

export function setTheme(root) {
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  root.dataset.mtScheme = dark ? "dark" : "light";
}

export function resolveFontFamily(key) {
  const map = {
    bangers: '"MT Bangers", "Bangers", Impact, sans-serif',
    "wild-words": '"MT CC Wild Words", "CC Wild Words", "Trebuchet MS", sans-serif',
    "comic-neue": '"MT Comic Neue", "Comic Neue", "Trebuchet MS", sans-serif',
    "komika-axis": '"MT Komika Axis", "Komika Axis", "Trebuchet MS", sans-serif',
    "noto-sans": '"Noto Sans", "Segoe UI", system-ui, sans-serif',
  };
  return map[key] || map["wild-words"];
}

const FONT_SPECS_BY_KEY = {
  "wild-words": [
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-roman.ttf", descriptors: { style: "normal", weight: "400" } },
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-roman.ttf", descriptors: { style: "normal", weight: "700" } },
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-roman.ttf", descriptors: { style: "normal", weight: "800" } },
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-italic.ttf", descriptors: { style: "italic", weight: "400" } },
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-bold-italic.ttf", descriptors: { style: "italic", weight: "700" } },
    { family: "MT CC Wild Words", path: "vendor/fonts/cc-wild-words-bold-italic.ttf", descriptors: { style: "italic", weight: "800" } },
  ],
  bangers: [
    { family: "MT Bangers", path: "vendor/fonts/bangers.woff2", descriptors: { style: "normal", weight: "400" } },
    { family: "MT Bangers", path: "vendor/fonts/bangers.woff2", descriptors: { style: "normal", weight: "700" } },
    { family: "MT Bangers", path: "vendor/fonts/bangers.woff2", descriptors: { style: "normal", weight: "800" } },
  ],
  "comic-neue": [
    { family: "MT Comic Neue", path: "vendor/fonts/comic-neue-400.woff2", descriptors: { style: "normal", weight: "400" } },
    { family: "MT Comic Neue", path: "vendor/fonts/comic-neue-700.woff2", descriptors: { style: "normal", weight: "700" } },
    { family: "MT Comic Neue", path: "vendor/fonts/comic-neue-700.woff2", descriptors: { style: "normal", weight: "800" } },
  ],
  "komika-axis": [
    { family: "MT Komika Axis", path: "vendor/fonts/komika-axis.ttf", descriptors: { style: "normal", weight: "400" } },
    { family: "MT Komika Axis", path: "vendor/fonts/komika-axis.ttf", descriptors: { style: "normal", weight: "700" } },
    { family: "MT Komika Axis", path: "vendor/fonts/komika-axis.ttf", descriptors: { style: "normal", weight: "800" } },
  ],
};

const loadedFontPromises = new Map();

// Load bundled fonts via ArrayBuffer + FontFace API so strict site CSP font-src rules
// (e.g. mangaplus.shueisha.co.jp blocking chrome-extension: @font-face URLs) cannot block them.
export function ensureFontsLoaded(fontKey = "wild-words") {
  const key = FONT_SPECS_BY_KEY[fontKey] ? fontKey : fontKey === "noto-sans" ? null : "wild-words";
  if (!key || typeof FontFace === "undefined" || !document.fonts?.add || !chrome?.runtime?.getURL) {
    return Promise.resolve();
  }
  if (loadedFontPromises.has(key)) return loadedFontPromises.get(key);
  const specs = FONT_SPECS_BY_KEY[key];
  const uniquePaths = [...new Set(specs.map((s) => s.path))];
  const task = Promise.all(
    uniquePaths.map(async (p) => {
      const res = await fetch(chrome.runtime.getURL(p));
      if (!res.ok) throw new Error(`Font fetch failed: ${p} (${res.status})`);
      return [p, await res.arrayBuffer()];
    }),
  )
    .then(async (entries) => {
      const byPath = new Map(entries);
      await Promise.all(
        specs.map(async (spec) => {
          const buf = byPath.get(spec.path);
          if (!buf) return;
          const face = new FontFace(spec.family, buf.slice(0), spec.descriptors);
          const loaded = await face.load();
          document.fonts.add(loaded);
        }),
      );
    })
    .catch(() => {
      loadedFontPromises.delete(key);
    });
  loadedFontPromises.set(key, task);
  return task;
}

export function applyFontSettings(root, settings) {
  const fontKey = settings?.[PREFERENCE_KEY.FONT_FAMILY];
  const family = resolveFontFamily(fontKey);
  const fontSizeOverride = settings?.[PREFERENCE_KEY.FONT_SIZE];
  for (const node of [root, ...document.querySelectorAll(".mt-layer")]) {
    node.style.setProperty("--mt-family", family);
  }
  const refitAll = () => {
    for (const layer of document.querySelectorAll(".mt-layer")) {
      fitBubbleFonts(layer, { fontSizeOverride, fontFamily: family });
    }
  };
  refitAll();
  const primary = family.split(",")[0]?.trim();
  const loaders = [ensureFontsLoaded(fontKey), document.fonts?.ready];
  if (primary && document.fonts?.load) {
    loaders.push(
      document.fonts.load(`400 16px ${primary}`).catch(() => {}),
      document.fonts.load(`italic 400 16px ${primary}`).catch(() => {}),
      document.fonts.load(`700 16px ${primary}`).catch(() => {}),
    );
  }
  Promise.all(loaders).then(refitAll).catch(() => {});
}

export function applyViewMode(viewMode) {
  const mode = viewMode === "original" ? "original" : "translated";
  for (const layer of document.querySelectorAll(".mt-layer")) {
    layer.dataset.view = mode;
  }
}

// An <img> is a replaced element: children never render. So every overlay lives in a page-level
// layer that is kept glued to the target's document rect.
export function createImageLayer(el, settings) {
  const layer = document.createElement("div");
  layer.className = "mt-layer";
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  layer.dataset.mtScheme = dark ? "dark" : "light";
  layer.style.cssText =
    "position:absolute;left:0;top:0;pointer-events:none;z-index:2147483000;overflow:visible;background:transparent;";
  layer.style.setProperty("--mt-family", resolveFontFamily(settings?.[PREFERENCE_KEY.FONT_FAMILY]));
  (document.body || document.documentElement).appendChild(layer);

  const isHiddenInDom = () => {
    let cur = el;
    let depth = 0;
    while (cur && cur !== document.documentElement && depth < 8) {
      const cs = getComputedStyle(cur);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) <= 0.05) {
        return true;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return false;
  };

  let lastW = 0;
  let lastH = 0;
  let onResizeCb = null;

  const place = () => {
    if (!el.isConnected) {
      layer.hidden = true;
      return;
    }
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || isHiddenInDom()) {
      layer.hidden = true;
      return;
    }
    const prevW = lastW;
    const prevH = lastH;
    layer.hidden = false;
    layer.style.left = `${rect.left + window.scrollX}px`;
    layer.style.top = `${rect.top + window.scrollY}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;
    lastW = rect.width;
    lastH = rect.height;
    if (
      onResizeCb &&
      prevW > 0 &&
      prevH > 0 &&
      (Math.abs(rect.width - prevW) >= 1 || Math.abs(rect.height - prevH) >= 1)
    ) {
      onResizeCb(rect.width, rect.height);
    }
  };

  place();
  const resizeObserver = new ResizeObserver(place);
  resizeObserver.observe(el);
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  };
  window.addEventListener("scroll", schedule, { passive: true, capture: true });
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);

  return {
    layer,
    place,
    setOnResize(cb) {
      onResizeCb = typeof cb === "function" ? cb : null;
    },
    destroy() {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      layer.remove();
    },
  };
}

export function buildBubbles(
  container,
  entries,
  settings,
  { inpaint = false, sourceWidth = 0, sourceHeight = 0, layerWidth = 0, layerHeight = 0 } = {},
) {
  const boxes = entries.map((entry, index) => ({
    entry,
    index,
    left: entry.x,
    top: entry.y,
    width: entry.width,
    height: entry.height,
  }));
  const resolved = inpaint ? boxes : resolveBubbleOverlaps(boxes);
  const refW = layerWidth || container.clientWidth || 0;
  const refH = layerHeight || container.clientHeight || 0;
  const frag = document.createDocumentFragment();
  for (const box of resolved) {
    const bubble = document.createElement("div");
    bubble.className = "mt-bubble";
    bubble.dataset.bubbleIndex = String(box.index);
    bubble.dataset.mode = "translated";
    if (inpaint) bubble.dataset.inpaint = "1";
    if (box.entry.style && box.entry.style !== "normal") bubble.dataset.style = box.entry.style;
    const effectiveWeight =
      box.entry.weight && box.entry.weight !== "normal"
        ? box.entry.weight
        : box.entry.emphasisUpper
          ? "bold"
          : "normal";
    if (effectiveWeight !== "normal") bubble.dataset.weight = effectiveWeight;
    if (box.entry.italic) bubble.dataset.italic = "1";
    if (box.entry.isUpper) bubble.dataset.upper = "1";
    if (box.entry.shape) bubble.dataset.shape = box.entry.shape;
    bubble.dir = box.entry.rtl ? "rtl" : "auto";
    bubble.lang = box.entry.toLang || "";
    const span = document.createElement("span");
    span.className = "mt-bubble-text";
    span.textContent = box.entry.text;
    bubble.appendChild(span);
    // Use percentage coordinates so bubbles stay locked pixel-for-pixel to speech bubbles
    // across browser zoom, reader Fit-Width sliders, Original mode, and viewport resizes.
    if (inpaint && sourceWidth > 0 && sourceHeight > 0 && Number.isFinite(box.entry.srcX)) {
      bubble.style.left = `${(box.entry.srcX / sourceWidth) * 100}%`;
      bubble.style.top = `${(box.entry.srcY / sourceHeight) * 100}%`;
      bubble.style.width = `${(box.entry.srcWidth / sourceWidth) * 100}%`;
      bubble.style.height = `${(box.entry.srcHeight / sourceHeight) * 100}%`;
    } else if (refW > 0 && refH > 0) {
      bubble.style.left = `${(box.left / refW) * 100}%`;
      bubble.style.top = `${(box.top / refH) * 100}%`;
      bubble.style.width = `${(box.width / refW) * 100}%`;
      bubble.style.height = `${(box.height / refH) * 100}%`;
    } else {
      bubble.style.left = `${Math.round(box.left)}px`;
      bubble.style.top = `${Math.round(box.top)}px`;
      bubble.style.width = `${Math.round(box.width)}px`;
      bubble.style.height = `${Math.round(box.height)}px`;
    }

    bubble.__mtMeta = {
      ...box.entry,
      weight: effectiveWeight,
      width: Math.round(box.width),
      height: Math.round(box.height),
      sourceWidth: sourceWidth || box.entry.sourceWidth || 0,
      sourceHeight: sourceHeight || box.entry.sourceHeight || 0,
    };

    const isDisplay = box.entry.style === "outlined" || box.entry.style === "inverted" || Boolean(box.entry.isLarge);
    const glyphH = Number(box.entry.glyphHeight) || 0;
    const origPx = glyphH > 0 ? Math.round(glyphH / 0.72) : 0;
    const maxFont = isDisplay
      ? Math.min(120, Math.max(origPx, Math.round(box.height * 0.85), 18))
      : origPx > 0
        ? Math.min(Math.round(box.height * 0.78), Math.max(11, Math.round(origPx * 1.12)))
        : Math.min(32, Math.round(box.height * 0.72));
    bubble.dataset.maxFont = String(Math.max(8, maxFont));
    bubble.dataset.isDisplay = isDisplay ? "1" : "0";
    const area = Math.max(1, (box.width - 4) * (box.height - 2));
    const initial = Math.sqrt(area / (Math.max(1, box.entry.text.length) * 0.85));
    bubble.style.fontSize = `${Math.max(8, Math.min(maxFont, Math.floor(initial)))}px`;

    if (box.entry.background) bubble.style.background = box.entry.background;
    if (box.entry.color) bubble.style.color = box.entry.color;
    if (settings[PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS]) {
      bubble.dataset.original = box.entry.source || "";
    }
    frag.appendChild(bubble);
  }
  container.appendChild(frag);
  return container;
}

function renderLinesIntoSpan(span, lines) {
  span.textContent = "";
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) span.appendChild(document.createTextNode("\n"));
    const lineEl = document.createElement("span");
    lineEl.className = "mt-line";
    lineEl.textContent = lines[i].text;
    if (lines[i].centerOffsetPx) {
      lineEl.style.transform = `translateX(${lines[i].centerOffsetPx}px)`;
    }
    span.appendChild(lineEl);
  }
}

// Contour-aware optimal text layout & page-level font harmony across all bubbles on an image.
export function fitBubbleFonts(container, { fontSizeOverride = "auto", fontFamily = null } = {}) {
  const bubbleNodes = [...container.querySelectorAll(".mt-bubble")];
  if (!bubbleNodes.length) return;

  const resolvedFamily =
    fontFamily ||
    getComputedStyle(bubbleNodes[0]).fontFamily ||
    '"MT CC Wild Words", "Trebuchet MS", sans-serif';

  const containerH = container.clientHeight || container.parentElement?.clientHeight || 0;
  const metas = bubbleNodes.map((bubble) => {
    const meta = bubble.__mtMeta || {
      text: bubble.textContent || "",
      width: bubble.clientWidth,
      height: bubble.clientHeight,
      style: bubble.dataset.style || "normal",
      weight: bubble.dataset.weight || "normal",
      italic: bubble.dataset.italic === "1",
      isLarge: bubble.dataset.isDisplay === "1",
    };
    const liveGlyphH =
      meta.srcGlyphHeight && meta.sourceHeight && containerH > 0
        ? meta.srcGlyphHeight * (containerH / meta.sourceHeight)
        : meta.glyphHeight;
    return {
      ...meta,
      width: bubble.clientWidth || meta.width,
      height: bubble.clientHeight || meta.height,
      glyphHeight: liveGlyphH,
    };
  });

  const isManualFs =
    typeof fontSizeOverride === "number" && Number.isFinite(fontSizeOverride) && fontSizeOverride >= 8;

  const layouts = layoutPageBubbles(metas, {
    fontFamily: resolvedFamily,
    fontSizeOverride,
    getPad: (meta, idx) => {
      const hasContour = Array.isArray(meta.contour) && meta.contour.length >= 3;
      const inpaint = bubbleNodes[idx].dataset.inpaint === "1";
      const isNarrow = (meta.width || 0) <= 75;
      if (isManualFs || (inpaint && isNarrow)) return { padX: 0, padY: 0 };
      return {
        padX: hasContour ? 1 : inpaint ? 2 : 5,
        padY: hasContour ? 1 : inpaint ? 2 : 4,
      };
    },
  });

  for (let idx = 0; idx < bubbleNodes.length; idx++) {
    const bubble = bubbleNodes[idx];
    const meta = metas[idx];
    const span = bubble.firstElementChild;
    if (!span) continue;
    bubble.dataset.manualFs = isManualFs ? "1" : "0";
    const hasContour = Array.isArray(meta.contour) && meta.contour.length >= 3;
    const isNarrow = (bubble.clientWidth || meta.width || 0) <= 75;
    const inpaint = bubble.dataset.inpaint === "1";
    const padX = isManualFs || (inpaint && isNarrow) ? 0 : hasContour ? 1 : inpaint ? 2 : 5;
    const padY = isManualFs || (inpaint && isNarrow) ? 0 : hasContour ? 1 : inpaint ? 2 : 4;
    const availW = bubble.clientWidth - padX * 2;
    const availH = bubble.clientHeight - padY * 2;
    if (availW <= 4 || availH <= 4) continue;

    const isSfx = meta.style === "sfx";
    const angleDeg = Number(meta.angleDeg) || 0;
    const rotateTransform = Math.abs(angleDeg) >= 2.5 ? ` rotate(${angleDeg.toFixed(1)}deg)` : "";

    let currentLayout = layouts[idx];
    const applyLayoutToDom = (lay) => {
      bubble.style.fontSize = `${lay.fontSize}px`;
      bubble.style.lineHeight = String(lay.lineHeight);
      span.style.overflowWrap = "normal";
      renderLinesIntoSpan(span, lay.lines);
      const opticalOffsetY = isSfx ? 0 : Math.round((lay.opticalCenterY - 0.5) * bubble.clientHeight);
      const transY = opticalOffsetY ? `translateY(${opticalOffsetY}px)` : "";
      span.style.transform = `${transY}${rotateTransform}`.trim();
    };
    applyLayoutToDom(currentLayout);

    // Live DOM verification guard: for speech bubbles, inspect each line's rendered bounding box.
    // In manual font-size mode, honor the user's chosen size with generous edge slack so the slider
    // visibly scales every bubble instead of snapping back down.
    const overflowsBubble = () => {
      if (isSfx) return false;
      const isFloatingStyle =
        meta.style === "halo" || meta.style === "outlined" || meta.style === "inverted";
      const curFs = Number.parseFloat(bubble.style.fontSize) || 16;
      const edgeSlackX = isManualFs
        ? Math.min(12, bubble.clientWidth * 0.16)
        : isFloatingStyle
          ? Math.min(28, Math.max(6, bubble.clientWidth * 0.08))
          : 1.5;
      const edgeSlackY = isManualFs
        ? Math.min(10, bubble.clientHeight * 0.14)
        : isFloatingStyle
          ? Math.max(6, Math.round(curFs * 0.26))
          : 2;
      if (span.offsetHeight > availH + edgeSlackY || span.scrollWidth > bubble.clientWidth + edgeSlackX) {
        return true;
      }
      const bRect = bubble.getBoundingClientRect();
      if (!bRect.width || !bRect.height) return false;
      for (const ln of span.querySelectorAll(".mt-line")) {
        const lr = ln.getBoundingClientRect();
        if (lr.left < bRect.left - edgeSlackX || lr.right > bRect.right + edgeSlackX) return true;
        if (lr.top < bRect.top - edgeSlackY || lr.bottom > bRect.bottom + edgeSlackY) return true;
      }
      return false;
    };

    if (overflowsBubble()) {
      for (const ln of span.querySelectorAll(".mt-line")) ln.style.transform = "";
    }
    let fs = currentLayout.fontSize;
    let rewrapGuard = 0;
    while (fs > 8 && overflowsBubble() && rewrapGuard < 6) {
      rewrapGuard += 1;
      fs -= 1;
      currentLayout = layoutBubble(meta, {
        fontFamily: resolvedFamily,
        pageBasePx: fs,
        manualPx: isManualFs ? fs : 0,
        maxFontCap: fs,
        padX,
        padY,
      });
      fs = currentLayout.fontSize;
      applyLayoutToDom(currentLayout);
      if (overflowsBubble()) {
        for (const ln of span.querySelectorAll(".mt-line")) ln.style.transform = "";
      }
    }
    while (fs > 7 && overflowsBubble()) {
      fs -= 1;
      bubble.style.fontSize = `${fs}px`;
    }
    if (overflowsBubble()) {
      for (const ln of span.querySelectorAll(".mt-line")) ln.style.transform = "";
      span.style.transform = rotateTransform.trim();
    }
    if (!isSfx && !isManualFs && span.offsetHeight > availH + 2) {
      bubble.style.lineHeight = "1.06";
    }
    if (!isSfx && !isManualFs && span.scrollWidth > bubble.clientWidth + 1.5) {
      for (const lineEl of span.querySelectorAll(".mt-line")) {
        lineEl.style.whiteSpace = "normal";
      }
      span.style.overflowWrap = "break-word";
    }

    bubble.dataset.fontSize = String(fs);
    bubble.dataset.lines = String(currentLayout.lines.length);
    bubble.dataset.midWordBroken = currentLayout.midWordBroken ? "1" : "0";
  }
}

export function attachTooltip(container) {
  let tip = null;
  const show = (event) => {
    const bubble = event.target.closest?.(".mt-bubble");
    if (!bubble) return;
    const isOriginal = bubble.dataset.mode === "original";
    const text = isOriginal ? t("clickTranslateHint") : bubble.dataset.original;
    if (!text) return;
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "mt-tooltip";
      (document.querySelector(`.${ROOT_CLASS}`) || document.documentElement).appendChild(tip);
    }
    tip.textContent = text;
    tip.hidden = false;
    const rect = bubble.getBoundingClientRect();
    const width = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)}px`;
    tip.style.top = `${Math.max(8, rect.top - tip.offsetHeight - 6)}px`;
  };
  const hide = () => {
    if (tip) tip.hidden = true;
  };
  container.addEventListener("mouseover", show);
  container.addEventListener("mouseout", hide);
  return hide;
}

export function attachBubbleToggle(container, onToggle) {
  const onClick = (event) => {
    const bubble = event.target.closest?.(".mt-bubble");
    if (!bubble) return;
    const sel = window.getSelection?.();
    if (sel && String(sel).trim().length > 0) return;
    event.preventDefault();
    event.stopPropagation();
    const idx = Number(bubble.dataset.bubbleIndex);
    if (!Number.isInteger(idx)) return;
    const nextOriginal = bubble.dataset.mode !== "original";
    bubble.dataset.mode = nextOriginal ? "original" : "translated";
    onToggle?.(idx, nextOriginal, bubble);
  };
  container.addEventListener("click", onClick);
  return () => container.removeEventListener("click", onClick);
}

export function createImageActions(
  container,
  { onRetranslate, onDownload = null, showDownload = true, showRetranslate = true },
) {
  const bar = document.createElement("div");
  bar.className = "mt-image-actions";

  let downloadBtn = null;
  if (onDownload) {
    downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    downloadBtn.className = "mt-image-btn";
    downloadBtn.dataset.action = "download";
    downloadBtn.title = t("downloadImage");
    downloadBtn.setAttribute("aria-label", t("downloadImage"));
    downloadBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
    downloadBtn.hidden = !showDownload;
    downloadBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onDownload();
    });
    bar.appendChild(downloadBtn);
  }

  const retranslateBtn = document.createElement("button");
  retranslateBtn.type = "button";
  retranslateBtn.className = "mt-image-btn";
  retranslateBtn.dataset.action = "retranslate";
  retranslateBtn.title = t("retranslate");
  retranslateBtn.setAttribute("aria-label", t("retranslate"));
  retranslateBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
  retranslateBtn.hidden = !showRetranslate;
  retranslateBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onRetranslate?.();
  });
  bar.appendChild(retranslateBtn);
  container.appendChild(bar);

  const syncBar = () => {
    const anyVisible = (!retranslateBtn.hidden) || (downloadBtn && !downloadBtn.hidden);
    bar.hidden = !anyVisible;
  };
  syncBar();

  return {
    setLoading(loading) {
      retranslateBtn.disabled = Boolean(loading);
      retranslateBtn.dataset.loading = loading ? "1" : "0";
    },
    setDownloading(loading) {
      if (!downloadBtn) return;
      downloadBtn.disabled = Boolean(loading);
      downloadBtn.dataset.loading = loading ? "1" : "0";
    },
    updateVisibility({ showDownload: nextDl, showRetranslate: nextRe }) {
      if (downloadBtn && typeof nextDl === "boolean") downloadBtn.hidden = !nextDl;
      if (typeof nextRe === "boolean") retranslateBtn.hidden = !nextRe;
      syncBar();
    },
    refreshLabels() {
      retranslateBtn.title = t("retranslate");
      retranslateBtn.setAttribute("aria-label", t("retranslate"));
      if (downloadBtn) {
        downloadBtn.title = t("downloadImage");
        downloadBtn.setAttribute("aria-label", t("downloadImage"));
      }
    },
  };
}

const MAX_WEBP_DIM = 16383;

function formatDrawerMb(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 MB";
  const mb = value / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

export async function renderTranslatedImageBlob(
  baseSource,
  inpaintImg,
  entries,
  {
    sourceWidth,
    sourceHeight,
    fontFamily,
    fontSizeOverride = "auto",
    mimeType = "image/png",
    quality,
    deep,
  } = {},
) {
  const canvasStart = deep && performance.now();
  const srcW = Math.max(1, Math.round(Number(sourceWidth) || 0));
  const srcH = Math.max(1, Math.round(Number(sourceHeight) || 0));
  const needsClamp = mimeType === "image/webp" && Math.max(srcW, srcH) > MAX_WEBP_DIM;
  const clampScale = needsClamp ? MAX_WEBP_DIM / Math.max(srcW, srcH) : 1;
  const outWidth = needsClamp ? Math.max(1, Math.round(srcW * clampScale)) : srcW;
  const outHeight = needsClamp ? Math.max(1, Math.round(srcH * clampScale)) : srcH;

  const baseW = Number(baseSource?.naturalWidth || baseSource?.videoWidth || baseSource?.width || 0);
  const baseH = Number(baseSource?.naturalHeight || baseSource?.videoHeight || baseSource?.height || 0);
  if (!baseSource || baseW <= 0 || baseH <= 0) {
    throw new Error("Base manga image is empty or not yet decoded");
  }

  const canvas = document.createElement("canvas");
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext("2d");
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.save();
  if (needsClamp) {
    ctx.scale(outWidth / srcW, outHeight / srcH);
  }
  ctx.drawImage(baseSource, 0, 0, srcW, srcH);
  if (inpaintImg) {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.drawImage(inpaintImg, 0, 0, srcW, srcH);
  }

  elapsedMetric(deep, "renderCanvas", canvasStart);
  const rawEntries = Array.isArray(entries) ? entries : [];
  if (rawEntries.length > 0) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const layoutStart = deep && performance.now();
    const normalizedEntries = rawEntries.map((entry) => ({
      ...entry,
      width: Math.max(20, entry.width),
      height: Math.max(16, entry.height),
    }));
    const isManualFs =
      typeof fontSizeOverride === "number" && Number.isFinite(fontSizeOverride) && fontSizeOverride >= 8;
    const layouts = layoutPageBubbles(normalizedEntries, {
      ctx,
      fontFamily,
      fontSizeOverride,
      getPad: (entry) => {
        const hasContour = Array.isArray(entry.contour) && entry.contour.length >= 3;
        if (isManualFs || (inpaintImg && entry.width <= 75)) return { padX: 0, padY: 0 };
        return {
          padX: hasContour ? 1 : inpaintImg ? 2 : 5,
          padY: hasContour ? 1 : inpaintImg ? 2 : 4,
        };
      },
    });

    elapsedMetric(deep, "layout", layoutStart);
    const drawStart = deep && performance.now();
    for (let idx = 0; idx < normalizedEntries.length; idx++) {
      const entry = normalizedEntries[idx];
      const text = (entry.translated || entry.text || "").trim();
      if (!text) continue;
      const x = entry.x;
      const y = entry.y;
      const w = entry.width;
      const h = entry.height;
      const style = entry.style || "normal";

      if (!inpaintImg) {
        ctx.fillStyle = style === "inverted" ? "#111111" : "#ffffff";
        ctx.fillRect(x, y, w, h);
      }

      const layout = layouts[idx];

      const bestSize = layout.fontSize;
      const lineH = bestSize * layout.lineHeight;
      const bestLines = layout.lines;
      const isSfx = style === "sfx";
      const angleDeg = Number(entry.angleDeg) || 0;
      const centerY = isSfx ? y + h / 2 : y + h * layout.opticalCenterY;
      const startY = centerY - ((bestLines.length - 1) * lineH) / 2;
      ctx.font = `${layout.fontStyle} ${layout.fontWeight} ${bestSize}px ${fontFamily}`;

      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      if (Math.abs(angleDeg) >= 2.5) {
        ctx.translate(x + w / 2, centerY);
        ctx.rotate((angleDeg * Math.PI) / 180);
        ctx.translate(-(x + w / 2), -centerY);
      }
      for (let i = 0; i < bestLines.length; i++) {
        const ly = startY + i * lineH;
        const cx = x + w / 2 + (isSfx ? 0 : bestLines[i].centerOffsetPx || 0);
        const lineText = bestLines[i].text;
        if (style === "sfx") {
          ctx.lineJoin = "round";
          ctx.lineWidth = Math.max(4, bestSize * 0.24);
          ctx.strokeStyle = "#ffffff";
          ctx.strokeText(lineText, cx, ly);
          ctx.fillStyle = entry.color || "#0d0d0d";
          ctx.fillText(lineText, cx, ly);
        } else if (style === "outlined") {
          ctx.lineWidth = Math.max(3, bestSize * 0.16);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#111111";
          ctx.strokeText(lineText, cx, ly);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(lineText, cx, ly);
        } else if (style === "halo") {
          ctx.lineWidth = Math.max(3.5, bestSize * 0.22);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#ffffff";
          ctx.strokeText(lineText, cx, ly);
          ctx.fillStyle = entry.color || "#0d0d0d";
          ctx.fillText(lineText, cx, ly);
        } else if (style === "inverted") {
          ctx.fillStyle = "#ffffff";
          ctx.fillText(lineText, cx, ly);
        } else {
          ctx.fillStyle = entry.color || "#0d0d0d";
          ctx.fillText(lineText, cx, ly);
        }
      }
      ctx.restore();
    }
    elapsedMetric(deep, "draw", drawStart);
  }
  ctx.restore();

  return new Promise((resolve, reject) => {
    const encodeStart = deep && performance.now();
    const onBlob = (blob) => {
      elapsedMetric(deep, "webp", encodeStart);
      if (blob) resolve(blob);
      else reject(new Error(`${mimeType} export failed`));
    };
    if (quality !== undefined) {
      canvas.toBlob(onBlob, mimeType, quality);
    } else {
      canvas.toBlob(onBlob, mimeType);
    }
  });
}

export function createSideDrawer(
  root,
  settings,
  {
    onToChange,
    onViewChange,
    onFontSizeChange,
    onOfflineDownload = () => {},
    onOfflineCancel = () => {},
    onOfflineResume = () => {},
    onOfflineRead = () => {},
    onOfflineExportCbz = () => {},
    onOfflineClear = () => {},
    onOpenLibrary = () => {},
  } = {},
) {
  const drawer = document.createElement("aside");
  drawer.className = "mt-drawer";
  drawer.dataset.open = "0";
  const setTheme = (theme) => { drawer.dataset.mtTheme = normalizeUiTheme(theme); };
  setTheme(settings[PREFERENCE_KEY.UI_THEME]);

  const card = document.createElement("div");
  card.className = "mt-drawer-card";
  card.id = "mt-reader-controls";
  card.inert = true;

  const makeSelectField = (labelKey, options, value, onChange) => {
    const wrap = document.createElement("label");
    wrap.className = "mt-drawer-field";
    const title = document.createElement("span");
    title.className = "mt-drawer-label";
    title.textContent = t(labelKey);
    const select = document.createElement("select");
    select.className = "mt-drawer-select";
    for (const [code, name] of options) {
      const opt = document.createElement("option");
      opt.value = code;
      opt.textContent = name;
      select.appendChild(opt);
    }
    select.value = value;
    select.addEventListener("change", () => onChange(select.value));
    wrap.append(title, select);
    return { wrap, title, select };
  };

  const toField = makeSelectField(
    "drawerTo",
    TARGET_LANGS,
    settings[PREFERENCE_KEY.TO_LANG],
    onToChange,
  );
  let currentViewMode = "translated";
  const viewField = makeSelectField(
    "drawerView",
    [
      ["translated", t("viewTranslated")],
      ["original", t("viewOriginal")],
    ],
    "translated",
    (mode) => {
      currentViewMode = normalizeChapterMode(mode);
      renderOffline();
      onViewChange?.(currentViewMode);
    },
  );

  // Font size slider: value 7 means Auto; 8..24 means exact max pixel size.
  const sizeWrap = document.createElement("div");
  sizeWrap.className = "mt-drawer-field mt-drawer-size";
  const sizeLabelRow = document.createElement("div");
  sizeLabelRow.className = "mt-drawer-label";
  const sizeLabel = document.createElement("span");
  sizeLabel.textContent = t("fontSize");
  const sizeReadout = document.createElement("span");
  const range = document.createElement("input");
  range.type = "range";
  range.className = "mt-drawer-range";
  range.min = "7";
  range.max = "24";
  range.step = "1";
  range.setAttribute("aria-label", t("fontSize"));
  const ticks = document.createElement("div");
  ticks.className = "mt-drawer-ticks";
  const tickAuto = document.createElement("span");
  tickAuto.textContent = t("fontSizeAuto");
  const tickMax = document.createElement("span");
  tickMax.textContent = "24";
  ticks.append(tickAuto, tickMax);

  const syncSliderDisplay = (rawSize) => {
    const num = typeof rawSize === "number" && rawSize >= 8 && rawSize <= 24 ? Math.round(rawSize) : 7;
    range.value = String(num);
    const isAuto = num <= 7;
    sizeReadout.textContent = isAuto ? t("fontSizeAuto") : `${num}px`;
    range.setAttribute("aria-valuetext", sizeReadout.textContent);
    tickAuto.classList.toggle("is-auto", isAuto);
  };
  syncSliderDisplay(settings[PREFERENCE_KEY.FONT_SIZE]);

  let saveTimer = null;
  range.addEventListener("input", () => {
    const val = Number(range.value);
    const next = val <= 7 ? "auto" : val;
    syncSliderDisplay(next);
    onFontSizeChange(next, { persist: false });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => onFontSizeChange(next, { persist: true }), 180);
  });

  sizeLabelRow.append(sizeLabel, sizeReadout);
  sizeWrap.append(sizeLabelRow, range, ticks);

  const offlineWrap = document.createElement("div");
  offlineWrap.className = "mt-drawer-offline";
  const offlineTitle = document.createElement("span");
  offlineTitle.className = "mt-drawer-label";
  offlineTitle.textContent = t("offlineChapter");
  const offlineStatus = document.createElement("div");
  offlineStatus.className = "mt-drawer-offline-status";
  offlineStatus.hidden = true;
  const offlineProgress = document.createElement("div");
  offlineProgress.className = "mt-drawer-progress";
  offlineProgress.hidden = true;
  const offlineProgressFill = document.createElement("div");
  offlineProgressFill.className = "mt-drawer-progress-fill";
  offlineProgress.appendChild(offlineProgressFill);
  const offlineActions = document.createElement("div");
  offlineActions.className = "mt-drawer-btn-row";
  const libraryBtn = document.createElement("button");
  libraryBtn.type = "button";
  libraryBtn.className = "mt-drawer-btn mt-drawer-btn--library";
  libraryBtn.addEventListener("click", (event) => {
    event.preventDefault();
    onOpenLibrary?.();
  });
  offlineWrap.append(offlineTitle, offlineStatus, offlineProgress, offlineActions, libraryBtn);

  let offlineState = {
    status: "idle",
    phase: "",
    mode: "translated",
    completedPages: 0,
    pageCount: 0,
    totalBytes: 0,
    error: "",
    libraryCount: 0,
    libraryBytes: 0,
  };

  const makeOfflineButton = (label, { primary = false, action = "", mode = "", onClick } = {}) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = primary ? "mt-drawer-btn mt-drawer-btn--primary" : "mt-drawer-btn";
    if (action) btn.dataset.offlineAction = action;
    if (mode) btn.dataset.offlineMode = mode;
    btn.textContent = label;
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      onClick?.();
    });
    return btn;
  };

  const renderOffline = () => {
    const st = offlineState;
    const activeMode =
      st.status === "idle" ? currentViewMode : normalizeChapterMode(st.mode || currentViewMode);
    const modeLabel = activeMode === "original" ? t("viewOriginal") : t("viewTranslated");
    offlineTitle.textContent = t("offlineChapter");
    offlineActions.textContent = "";
    offlineStatus.dataset.error = st.error ? "1" : "0";
    offlineStatus.title = st.error || "";

    if (st.status === "downloading") {
      if (st.phase === "scanning" || st.pageCount === 0) {
        const baseScan =
          st.pageCount > 0 ? `${t("offlineScanning")} (${st.pageCount})` : t("offlineScanning");
        offlineStatus.textContent = `${baseScan} · ${modeLabel}`;
        offlineProgressFill.style.width = "12%";
      } else {
        offlineStatus.textContent = `${t("offlineDownloading")} ${st.completedPages} / ${st.pageCount} · ${modeLabel}`;
        const pct = Math.min(100, Math.round((st.completedPages / st.pageCount) * 100));
        offlineProgressFill.style.width = `${pct}%`;
      }
      offlineStatus.hidden = false;
      offlineProgress.hidden = false;
      offlineActions.append(
        makeOfflineButton(t("offlineCancel"), { action: "cancel", onClick: onOfflineCancel }),
      );
    } else if (st.status === "partial") {
      offlineProgress.hidden = true;
      const baseText = `${st.completedPages} / ${st.pageCount} ${t("offlineSavedShort")} · ${modeLabel}`;
      offlineStatus.textContent = st.error ? `${baseText} · ${st.error}` : baseText;
      offlineStatus.hidden = false;
      offlineActions.append(
        makeOfflineButton(t("offlineResume"), { primary: true, action: "resume", onClick: onOfflineResume }),
        makeOfflineButton(t("offlineRead"), { action: "read", onClick: onOfflineRead }),
        makeOfflineButton(t("offlineClear"), { action: "clear", onClick: onOfflineClear }),
      );
    } else if (st.status === "complete") {
      offlineProgress.hidden = true;
      const pageTotal = st.pageCount || st.completedPages;
      offlineStatus.textContent = `${t("offlineSavedBadge")} · ${modeLabel} · ${pageTotal}p · ${formatDrawerMb(st.totalBytes)}`;
      offlineStatus.hidden = false;
      offlineActions.append(
        makeOfflineButton(t("offlineRead"), { primary: true, action: "read", onClick: onOfflineRead }),
        makeOfflineButton(t("offlineExportCbz"), { action: "export-cbz", onClick: onOfflineExportCbz }),
        makeOfflineButton(t("offlineClear"), { action: "clear", onClick: onOfflineClear }),
      );
    } else {
      offlineProgress.hidden = true;
      if (st.error) {
        offlineStatus.textContent = st.error;
        offlineStatus.hidden = false;
      } else {
        offlineStatus.textContent = "";
        offlineStatus.hidden = true;
      }
      const downloadLabel =
        currentViewMode === "original" ? t("offlineDownloadOriginal") : t("offlineDownload");
      offlineActions.append(
        makeOfflineButton(downloadLabel, {
          primary: true,
          action: "download",
          mode: currentViewMode,
          onClick: onOfflineDownload,
        }),
      );
    }

    libraryBtn.textContent = `${t("offlineLibraryShort")} (${st.libraryCount} · ${formatDrawerMb(st.libraryBytes)})`;
  };

  const setOfflineState = (nextState = {}) => {
    const rawStatus = nextState?.status;
    const status =
      rawStatus === "downloading" || rawStatus === "partial" || rawStatus === "complete"
        ? rawStatus
        : "idle";
    offlineState = {
      status,
      phase: nextState?.phase ? String(nextState.phase) : "",
      mode: nextState?.mode ? normalizeChapterMode(nextState.mode) : currentViewMode,
      completedPages: Math.max(0, Number(nextState?.completedPages) || 0),
      pageCount: Math.max(0, Number(nextState?.pageCount) || 0),
      totalBytes: Math.max(0, Number(nextState?.totalBytes) || 0),
      error: nextState?.error ? String(nextState.error) : "",
      libraryCount: Math.max(0, Number(nextState?.libraryCount) || 0),
      libraryBytes: Math.max(0, Number(nextState?.libraryBytes) || 0),
    };
    renderOffline();
  };

  renderOffline();

  card.append(toField.wrap, viewField.wrap, sizeWrap, offlineWrap);

  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "mt-drawer-tab";
  tab.textContent = "MANGA";
  tab.title = t("popupTitle");
  tab.setAttribute("aria-controls", card.id);
  tab.setAttribute("aria-expanded", "false");
  const setOpen = (open) => {
    drawer.dataset.open = open ? "1" : "0";
    card.inert = !open;
    tab.setAttribute("aria-expanded", String(open));
  };
  tab.addEventListener("click", () => setOpen(drawer.dataset.open !== "1"));
  drawer.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || drawer.dataset.open !== "1") return;
    setOpen(false);
    tab.focus();
  });

  drawer.append(card, tab);
  root.appendChild(drawer);

  return {
    setTheme,
    setOfflineState,
    sync(nextSettings, viewMode) {
      if (nextSettings) {
        toField.select.value = nextSettings[PREFERENCE_KEY.TO_LANG];
        syncSliderDisplay(nextSettings[PREFERENCE_KEY.FONT_SIZE]);
        setTheme(nextSettings[PREFERENCE_KEY.UI_THEME]);
      }
      if (viewMode) {
        currentViewMode = normalizeChapterMode(viewMode);
        viewField.select.value = currentViewMode;
        renderOffline();
      }
    },
    refreshLabels() {
      toField.title.textContent = t("drawerTo");
      viewField.title.textContent = t("drawerView");
      viewField.select.options[0].textContent = t("viewTranslated");
      viewField.select.options[1].textContent = t("viewOriginal");
      sizeLabel.textContent = t("fontSize");
      range.setAttribute("aria-label", t("fontSize"));
      tickAuto.textContent = t("fontSizeAuto");
      tab.title = t("popupTitle");
      const val = Number(range.value);
      syncSliderDisplay(val <= 7 ? "auto" : val);
      renderOffline();
    },
    hide() {
      drawer.hidden = true;
    },
    show() {
      drawer.hidden = false;
    },
    destroy() {
      clearTimeout(saveTimer);
      drawer.remove();
    },
  };
}

export function createBadge(root) {
  const badge = document.createElement("div");
  badge.className = "mt-badge";
  badge.hidden = true;
  badge.innerHTML = `<span class="mt-spinner" hidden></span><span class="mt-badge-text"></span><button type="button" class="mt-badge-action"></button>`;
  root.appendChild(badge);
  return {
    show({ status, text, detail = "", action }) {
      badge.hidden = false;
      badge.title = detail || "";
      badge.querySelector(".mt-spinner").hidden = status !== STATUS.LOADING;
      badge.querySelector(".mt-badge-text").textContent = text;
      const button = badge.querySelector(".mt-badge-action");
      if (action) {
        button.hidden = false;
        button.textContent = action.label;
        button.onclick = action.onClick;
      } else {
        button.hidden = true;
        button.onclick = null;
      }
    },
    hide() {
      badge.hidden = true;
    },
    destroy() {
      badge.remove();
    },
  };
}

export function statusText(status, count) {
  if (status === STATUS.LOADING) return t("translating");
  if (status === STATUS.DONE) return `${t("translated")} · ${count}`;
  if (status === STATUS.FAILED) return t("failed");
  return t("translate");
}
