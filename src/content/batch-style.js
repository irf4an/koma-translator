export const BATCH_STYLE = `
.mt-batch-drawer {
  --batch-sun: var(--mt-ui-primary);
  --batch-line: 2px solid #101010;
  --batch-shadow: 3px 3px #101010;
  transition: transform 90ms linear;
  width: max-content;
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  direction: ltr;
}
.mt-batch-card {
  width: min(404px, 100vw - 36px);
  max-height: calc(100dvh - 16px);
  padding: 0;
  gap: 0;
  overflow: hidden;
  border: var(--batch-line);
  border-radius: 0 16px 16px 0;
  box-shadow: var(--batch-shadow);
  color: #111;
  font: 14px/1.35 "Segoe UI", system-ui, sans-serif;
  text-align: left;
  container-type: inline-size;
}
.mt-batch-card * { box-sizing: border-box; }
.mt-batch-card [hidden] { display: none !important; }
.mt-batch-card :is(p, h2) { margin: 0; color: inherit; font: inherit; }
.mt-batch-card :is(button, input, select) {
  all: unset;
  box-sizing: border-box;
  min-width: 0;
  min-height: 40px;
  padding: 5px 10px;
  border-radius: 9px;
  border: var(--batch-line);
  background: white;
  cursor: pointer;
  font: inherit;
  font-weight: 700;
  color: #111;
  transition: transform 90ms linear, box-shadow 90ms linear, background-color 90ms linear;
}
.mt-batch-card button {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  text-align: center;
}
.mt-batch-card :disabled { cursor: default; opacity: .64; }
.mt-batch-card :focus-visible, .mt-batch-drawer .mt-drawer-tab:focus-visible {
  outline: 3px solid #2455c4;
  outline-offset: 2px;
}
.mt-batch-head, .mt-batch-footer {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 13px 16px;
  background: white;
  flex: none;
}
.mt-batch-head { border-bottom: var(--batch-line); }
.mt-batch-head > svg { width: 37px; height: 32px; flex: none; }
.mt-batch-head strong { font-size: 20px; letter-spacing: -.8px; font-weight: 900; }
.mt-batch-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px 18px 15px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.mt-batch-body > * { flex: none; }
.mt-batch-head-info, .mt-batch-toolbar, .mt-batch-chapters {
  background: white;
  border: var(--batch-line);
  box-shadow: var(--batch-shadow);
  border-radius: 12px;
}
.mt-batch-head-info {
  background: var(--batch-sun);
  padding: 14px 42% 14px 14px;
  min-height: 113px;
  position: relative;
  overflow: hidden;
}
.mt-batch-host {
  font-size: 11px;
  font-weight: 850;
  text-transform: uppercase;
  letter-spacing: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mt-batch-head-info .mt-batch-series-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  margin: 4px 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  font: 900 27px/1.2 "Segoe UI", system-ui, sans-serif;
  letter-spacing: -1px;
}
.mt-batch-head-info .mt-batch-meta { font-size: 13px; font-weight: 600; }
.mt-batch-head-info .mt-sumi-batch-art {
  position: absolute;
  right: 0;
  bottom: -2px;
  width: min(46%, 139px);
  height: auto;
  pointer-events: none;
}
.mt-batch-empty, .mt-batch-toolbar { display: grid; gap: 10px; }
.mt-batch-toolbar { padding: 10px; }
.mt-batch-mode-seg, .mt-batch-target {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
  gap: 8px;
  color: #111;
  text-align: center;
  font-weight: 650;
}
.mt-batch-mode-seg .is-active { background: #1d1d1f; color: white; }
.mt-batch-target select {
  appearance: auto;
  width: 100%;
  white-space: nowrap;
  text-align: left;
  text-overflow: ellipsis;
}
.mt-batch-target-error { grid-column: 1/-1; font-size: 13px; color: #a11031; }
.mt-batch-body .mt-batch-chapters {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-height: 212px;
  overflow: hidden;
}
.mt-batch-chapters:has(.mt-batch-row:only-child) { min-height: min-content; }
.mt-batch-select-row, .mt-batch-link-group {
  display: flex;
  gap: 6px;
  align-items: center;
}
.mt-batch-select-row { padding: 11px 12px 10px; flex-wrap: wrap; flex: none; }
.mt-batch-sel-summary { font-weight: 700; letter-spacing: -.35px; }
.mt-batch-link-group { margin-left: auto; }
.mt-batch-link-group button { min-height: 38px; font-size: 13px; border-radius: 8px; }
.mt-batch-link-group .mt-batch-rescan { width: 38px; padding: 0; }
.mt-batch-chapters .mt-batch-range {
  margin: 0 12px 11px;
  flex: none;
  cursor: text;
  font-weight: 500;
}
.mt-batch-range::placeholder { color: #555; opacity: 1; }
.mt-batch-list {
  min-height: 48px;
  max-height: 232px;
  overflow-y: auto;
  scrollbar-width: thin;
  border-top: var(--batch-line);
}
.mt-batch-list .mt-batch-row {
  width: 100%;
  min-height: 46px;
  justify-content: flex-start;
  padding: 6px 12px;
  border: 0;
  border-radius: 0;
  text-align: left;
  font-weight: 650;
  opacity: 1;
}
.mt-batch-row + .mt-batch-row { border-top: 1px solid #bbb; }
.mt-batch-list .mt-batch-row:focus-visible { outline-offset: -3px; }
.mt-batch-check-box {
  width: 19px;
  height: 19px;
  flex: none;
  display: grid;
  place-items: center;
  border: var(--batch-line);
  border-radius: 4px;
  background: white;
}
.mt-batch-list .is-selected { background: var(--mt-ui-selected); }
.mt-batch-row.is-selected .mt-batch-check-box { background: black; color: white; }
.mt-batch-row-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mt-batch-pill {
  flex: none;
  margin-left: auto;
  font-size: 12px;
  font-weight: 750;
  border-radius: 6px;
  padding: 2px 7px;
  border: 1.5px solid black;
  background: #eee;
}
.mt-batch-pill:is(.is-done, .is-saved) { background: color-mix(in srgb, var(--mt-ui-highlight) 49%, white); }
.mt-batch-pill.is-downloading { background: var(--batch-sun); }
.mt-batch-pill.is-partial { background: var(--mt-ui-secondary); }
.mt-batch-pill.is-failed { background: #ffb9b9; }
.mt-batch-footer {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  border-top: var(--batch-line);
  padding-bottom: 16px;
  max-height: 44dvh;
  overflow: auto;
  overscroll-behavior: contain;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.mt-batch-footer > :not(button) { grid-column: 1/-1; }
.mt-batch-footer .mt-batch-hint, .mt-batch-body .mt-batch-note { font-size: 12px; color: #50494c; }
.mt-batch-status { font-weight: 700; }
.mt-batch-timer { display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; }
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
.mt-batch-tab-notice, .mt-batch-error-box { padding: 8px; border: 1px solid; border-radius: 8px; background: var(--mt-ui-selected); }
.mt-batch-error-box { background: #ffe4e9; display: grid; gap: 8px; }
.mt-batch-error-box .mt-batch-retry-btn { background: var(--mt-ui-secondary); }
.mt-batch-footer .mt-drawer-progress { border-radius: 6px; height: 10px; border-color: black; background: white; }
.mt-batch-footer .mt-drawer-progress-fill { background: var(--mt-ui-highlight); transition: width 90ms linear; }
.mt-batch-card .mt-batch-primary-btn, .mt-batch-footer .mt-batch-library-btn {
  min-height: 46px;
  font-size: 15px;
  font-weight: 800;
  box-shadow: var(--batch-shadow);
}
.mt-batch-card .mt-batch-primary-btn.is-ready { background: var(--batch-sun); }
.mt-batch-card .mt-batch-primary-btn.is-cancel { background: var(--mt-ui-secondary); }
.mt-batch-primary-btn:not([hidden]) + .mt-batch-library-btn { width: 46px; padding: 0; }
.mt-batch-primary-btn:not([hidden]) + .mt-batch-library-btn span { display: none; }
.mt-batch-primary-btn[hidden] + .mt-batch-library-btn { grid-column: 1/-1; }
@media (max-height: 720px) {
  .mt-batch-body { gap: 10px; padding-block: 10px 14px; }
  .mt-batch-head-info { padding-block: 8px; min-height: 88px; }
  .mt-batch-head-info .mt-sumi-batch-art { max-width: 112px; }
  .mt-batch-head-info .mt-batch-series-title { font-size: 22px; }
  .mt-batch-head, .mt-batch-footer { padding-block: 8px 11px; }
  .mt-batch-footer .mt-batch-hint { display: none; }
}
@media (max-height: 610px) {
  .mt-batch-body .mt-batch-chapters { flex: none; }
  .mt-batch-list { max-height: none; }
}
@container (max-width: 365px) {
  .mt-batch-body { gap: 12px; padding: 12px 14px 14px 10px; }
  .mt-batch-head, .mt-batch-footer { padding: 11px; }
  .mt-batch-head strong { font-size: 18px; }
  .mt-batch-head-info .mt-batch-series-title { font-size: 23px; }
  .mt-batch-target { grid-template-columns: minmax(0, 1fr) minmax(0, 1.42fr); font-size: 13px; }
  .mt-batch-target select { padding-inline: 5px; }
  .mt-batch-mode-seg button { font-size: 13px; padding-inline: 3px; gap: 4px; }
  .mt-batch-select-row { padding-inline: 9px; font-size: 13px; }
  .mt-batch-link-group button { padding-inline: 7px; }
  .mt-batch-link-group { flex-wrap: wrap; }
}
@container (max-width: 316px) {
  .mt-batch-body .mt-batch-chapters { flex: none; }
  .mt-batch-link-group { width: 100%; }
  .mt-batch-link-group .mt-batch-link { flex: 1; }
  .mt-batch-mode-seg button { flex-wrap: wrap; align-self: stretch; }
}
@media (hover: hover) and (pointer: fine) {
  .mt-batch-list .mt-batch-row:enabled:hover { background: var(--mt-ui-hover); }
  .mt-batch-card button:not(.mt-batch-row):enabled:hover {
    transform: translate(-1px,-2px);
    box-shadow: 3px 4px black;
  }
}
.mt-batch-card button:not(.mt-batch-row):enabled:active {
  transform: translate(2px,2px);
  box-shadow: none;
}
@media (prefers-reduced-motion: reduce) {
  .mt-batch-card button, .mt-batch-footer .mt-drawer-progress-fill { transition: none; }
  .mt-batch-card button:not(.mt-batch-row):enabled:is(:hover,:active) { transform: none; }
}
`;
