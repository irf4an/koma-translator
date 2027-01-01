// Used in the isolated drawer shadow root and the extension side panel.
export const SITES_CSS = `
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; min-width: 0; }
button, select { cursor: pointer; }
button { background: none; border: 0; padding: 0; font-weight: 700; }
:focus-visible { outline: 3px solid #2448b1; outline-offset: 2px; }
h1, h2, p { margin: 0; }
.sites-hub {
  --sun: var(--mt-ui-primary);
  --line: 2px solid black;
  --lift: 3px 3px 0 black;
  container-type: inline-size;
  font: 14px/1.35 "Segoe UI", system-ui, sans-serif;
  color: #111;
  background: var(--mt-ui-paper);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.head, button, .current-label, .list-heading, .site-row,
.site-entry, .field-head, .form-actions, .monogram {
  display: flex;
  align-items: center;
}
button { justify-content: center; gap: 5px; }
.ico, .site-arrow, .brand, .search-ico { display: flex; flex: none; }
.ico svg, .site-arrow svg, .search-ico svg { width: 16px; height: 16px; }
.brand { width: 29px; align-items: center; }
.brand svg { width: 100%; }
.head { gap: 8px; padding: 7px 12px 8px 10px; border-bottom: var(--line); flex: none; background: white; }
h1 { font-size: 16px; font-weight: 850; letter-spacing: -.5px; }
.add-toggle-btn, .open-library, .form-actions button, .empty-reset-btn {
  border: var(--line);
  border-radius: 7px;
  background: white;
  box-shadow: var(--lift);
  min-height: 36px;
  padding: 0 10px;
  font-size: 13px;
}
.add-toggle-btn { margin-left: auto; min-height: 32px; padding-inline: 8px; font-size: 12px; white-space: nowrap; }
.browse { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.toolbar { padding: 9px 12px 0 10px; flex: none; }
.current-site {
  border: var(--line);
  border-radius: 9px;
  box-shadow: var(--lift);
  background: var(--sun);
  position: relative;
  overflow: hidden;
  padding: 6px 76px 6px 10px;
  margin-bottom: 10px;
}
.current-label { font-size: 10px; text-transform: uppercase; letter-spacing: 1px; font-weight: 850; gap: 5px; }
.current-label::before {
  content: "";
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid black;
  background: var(--mt-ui-highlight);
}
.current-site strong, .current-site > span, .site-text > * {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.current-site strong { margin-top: 1px; font-size: 18px; letter-spacing: -.5px; font-weight: 850; line-height: 1.15; }
.current-site > span { font-size: 11px; font-weight: 550; }
.mt-sumi-sidebar-art {
  position: absolute;
  width: 65px;
  bottom: -5px;
  right: 5px;
  overflow: hidden;
  pointer-events: none;
}
.search-wrap { position: relative; }
.search-ico { position: absolute; top: 50%; transform: translateY(-50%); left: 10px; pointer-events: none; }
.input, .select {
  background: white;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: var(--line);
  border-radius: 7px;
  font-weight: 500;
  font-size: 13px;
}
.input::placeholder { color: #605b60; }
.search-input { padding-left: 32px; }
.filter-tabs { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; margin-top: 7px; }
.filter-tab { font-size: 12px; font-weight: 650; min-height: 32px; border: 1.5px solid; border-radius: 6px; background: white; }
.filter-tab.is-active { background: #111; border-color: black; color: white; }
.list-heading, .field-head { justify-content: space-between; }
.list-heading { margin: 9px 0 4px; }
.list-heading h2 { font-size: 14px; letter-spacing: -.3px; font-weight: 800; }
.list-heading output { font-size: 12px; color: var(--mt-ui-muted); font-weight: 600; }
.site-list { flex: 1 0 64px; overflow: auto; padding: 2px 12px 10px 10px; scroll-padding: 6px; }
.site-list, .browse, .add-form { scrollbar-width: thin; overscroll-behavior: contain; }
.site-group { border: var(--line); background: white; border-radius: 9px; box-shadow: var(--lift); overflow: hidden; }
.site-entry + .site-entry { border-top: 1px solid black; }
.site-row {
  flex: 1;
  min-width: 0;
  gap: 7px;
  min-height: 46px;
  padding: 5px 8px;
  color: inherit;
  text-decoration: none;
}
.site-entry :focus-visible { outline-offset: -4px; }
.monogram {
  justify-content: center;
  flex: none;
  font-size: 12px;
  font-weight: 900;
  width: 30px;
  height: 30px;
  letter-spacing: -.8px;
  background: var(--mt-ui-wash);
  border: 1.6px solid;
  border-radius: 6px;
}
.site-row[aria-current=true] .monogram { background: var(--sun); }
.site-row[aria-current=true] { background: var(--mt-ui-selected); }
.site-row[aria-current=true] .site-arrow { color: var(--mt-ui-accent); }
.site-text { flex: 1; min-width: 0; }
.site-monitor { font-size: 11px; line-height: 1.35; font-weight: 650; color: #645c61; }
.site-monitor::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 5px;
  border-radius: 50%; background: currentColor; vertical-align: 1px; }
.site-monitor[data-support=automatic] { color: #12603b; }
.site-monitor[data-support=neighbor] { color: #2457a6; }
.site-monitor[data-support=visit] { color: #805000; }
.site-text strong { font-size: 14px; font-weight: 750; letter-spacing: -.3px; }
.site-text span { font-size: 11px; color: #5c5256; }
.site-format { font-size: 11px; font-weight: 650; border: 1px solid; border-radius: 5px; padding: 2px 5px; background: var(--mt-ui-paper); }
.site-format[data-raw=true] { background: color-mix(in srgb, var(--mt-ui-secondary) 45%, white); }
.site-row:not(:last-child) .site-arrow { display: none; }
.custom-del-btn { width: 38px; height: 44px; color: #941d37; }
.empty-state { text-align: center; padding: 24px 8px; }
.empty-reset-btn { margin: 14px auto 0; }
footer { padding: 8px 12px 10px 10px; border-top: var(--line); flex: none; background: white; }
.open-library { background: #1d1d1f; color: white; width: 100%; justify-content: start; gap: 8px; }
.open-library .ico:last-child { margin-left: auto; color: var(--sun); }
.add-form { flex: 1; overflow: auto; padding: 12px; }
.add-form h2 { font-size: 18px; letter-spacing: -.5px; }
.field { display: grid; gap: 4px; font-size: 13px; font-weight: 700; margin-top: 12px; min-width: 0; }
.field-grid, .form-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.link-btn { font-size: 12px; text-decoration: underline; min-height: 28px; }
.form-actions button { margin-top: 16px; }
.form-actions .btn-primary { background: var(--sun); }
.form-error:not(:empty) { color: #962445; margin-top: 10px; }

/* Also respect the user-selected width of the browser's native side panel. */
@media (min-height: 800px) {
  @container (min-width: 350px) {
    .head { padding: 9px 15px 10px 13px; }
    .brand { width: 32px; }
    h1 { font-size: 18px; }
    .add-toggle-btn { min-height: 36px; padding-inline: 10px; font-size: 13px; }
    .toolbar { padding: 12px 15px 0 13px; }
    .current-site { padding: 9px 92px 9px 12px; margin-bottom: 13px; }
    .current-label { font-size: 11px; }
    .current-site strong { margin-top: 2px; font-size: 21px; }
    .current-site > span { font-size: 12px; }
    .mt-sumi-sidebar-art { width: 78px; }
    .input, .select { height: 40px; font-size: 14px; }
    .filter-tabs { gap: 6px; margin-top: 9px; }
    .filter-tab { min-height: 36px; font-size: 13px; }
    .list-heading { margin: 12px 0 6px; }
    .list-heading h2 { font-size: 15px; }
    .site-list { padding: 2px 15px 13px 13px; }
    .site-row { min-height: clamp(48px, 6dvh, 52px); gap: 9px; padding: 5px 10px; }
    .site-text strong { font-size: 15px; }
    .site-text span, .site-format { font-size: 12px; }
    .monogram { width: 34px; height: 34px; font-size: 14px; }
    footer { padding: 10px 15px 13px 13px; }
    .open-library, .form-actions button { min-height: 42px; font-size: 14px; }
    .add-form { padding: 16px 14px; }
    .field { margin-top: 16px; font-size: 14px; }
  }
}
@container (max-width: 319px) {
  .filter-tab { font-size: 11px; letter-spacing: -.2px; }
}
@container (max-width: 279px) {
  .filter-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .add-toggle-btn { width: 32px; }
  .add-toggle-btn span:not(.ico) { display: none; }
}
@media (max-height: 650px) {
  .current-site { padding: 4px 54px 4px 10px; }
  .current-site strong { font-size: 15px; margin: 0; }
  .current-site > span { display: none; }
  .mt-sumi-sidebar-art { width: 43px; bottom: -3px; }
  .site-row { min-height: 42px; padding-block: 4px; }
  .site-text strong { font-size: 13px; }
  .custom-del-btn { height: 42px; }
}
@media (max-height: 450px) {
  .site-list { flex: none; overflow: visible; }
}
@media (hover: hover) and (pointer: fine) {
  .site-row:hover, .filter-tab:not(.is-active):hover { background: var(--mt-ui-hover); }
  .custom-del-btn:hover { background: var(--mt-ui-wash); }
}
@media (prefers-reduced-motion: no-preference) {
  :is(.add-toggle-btn, .open-library, .form-actions button, .empty-reset-btn) {
    transition: transform 90ms linear, box-shadow 90ms linear;
  }
  @media (hover: hover) and (pointer: fine) {
    :is(.add-toggle-btn, .open-library, .form-actions button, .empty-reset-btn):hover {
      transform: translate(-2px, -2px);
      box-shadow: 5px 5px black;
    }
  }
  :is(.add-toggle-btn, .open-library, .form-actions button, .empty-reset-btn):active {
    transform: translate(3px, 3px);
    box-shadow: none;
  }
}
`;
