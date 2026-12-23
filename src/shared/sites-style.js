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
.head, button, .filter-tabs, .current-label, .list-heading, .site-row,
.site-entry, .field-head, .form-actions, .monogram {
  display: flex;
  align-items: center;
}
button { justify-content: center; gap: 5px; }
.ico, .site-arrow, .brand, .search-ico { display: flex; flex: none; }
.ico svg, .site-arrow svg, .search-ico svg { width: 18px; height: 18px; }
.brand { width: 36px; }
.brand svg { width: 100%; }
.head { gap: 9px; padding: 12px 11px 12px 14px; border-bottom: var(--line); flex: none; }
h1 { font-size: 20px; font-weight: 850; letter-spacing: -.8px; }
.add-toggle-btn, .open-library, .form-actions button, .empty-reset-btn {
  border: var(--line);
  border-radius: 9px;
  background: white;
  box-shadow: var(--lift);
  min-height: 40px;
  padding: 0 10px;
  font-size: 13px;
}
.add-toggle-btn { margin-left: auto; white-space: nowrap; }
.add-toggle-btn svg { width: 16px; }
.close-btn { width: 32px; height: 40px; flex: none; border-radius: 8px; }
.browse { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.toolbar { padding: 14px 15px 0 13px; flex: none; }
.current-site {
  min-height: 113px;
  border: var(--line);
  border-radius: 12px;
  box-shadow: var(--lift);
  background: var(--sun);
  position: relative;
  overflow: hidden;
  padding: 13px 14px 15px;
  margin-bottom: 16px;
}
.current-label { font-size: 11px; text-transform: uppercase; letter-spacing: 1.2px; font-weight: 850; gap: 6px; }
.current-label::before {
  content: "";
  width: 10px;
  height: 10px;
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
.current-site strong { margin-top: 6px; font-size: 25px; letter-spacing: -.9px; font-weight: 850; line-height: 1.15; max-width: 63%; }
.current-site > span { max-width: 63%; margin-top: 3px; font-size: 13px; font-weight: 550; }
.mt-sumi-sidebar-art {
  position: absolute;
  width: min(40%, 117px);
  bottom: -9px;
  right: 5px;
  overflow: hidden;
  pointer-events: none;
}
.search-wrap { position: relative; }
.search-ico { position: absolute; top: 14px; left: 13px; pointer-events: none; }
.input, .select {
  background: white;
  width: 100%;
  height: 44px;
  padding: 0 10px;
  border: var(--line);
  border-radius: 9px;
  font-weight: 500;
  font-size: 14px;
}
.input::placeholder { color: #605b60; }
.search-input { padding-left: 39px; height: 46px; }
.filter-tabs { gap: 5px; margin-top: 12px; flex-wrap: wrap; }
.filter-tab { flex: auto; font-size: 12px; font-weight: 650; min-height: 36px; border: 1.5px solid; border-radius: 7px; padding: 0 6px; background: white; }
.filter-tab.is-active { background: #111; border-color: black; color: white; }
.list-heading, .field-head { justify-content: space-between; }
.list-heading { margin: 15px 0 8px; }
.list-heading h2 { font-size: 15px; letter-spacing: -.3px; font-weight: 800; }
.list-heading output { font-size: 12px; color: var(--mt-ui-muted); font-weight: 600; }
.site-list { flex: 1 0 84px; overflow: auto; padding: 2px 15px 12px 13px; scroll-padding: 8px; }
.site-list, .browse, .add-form { scrollbar-width: thin; overscroll-behavior: contain; }
.site-group { border: var(--line); background: white; border-radius: 11px; box-shadow: var(--lift); overflow: hidden; }
.site-entry + .site-entry { border-top: 1px solid black; }
.site-row {
  flex: 1;
  min-width: 0;
  gap: 10px;
  min-height: 64px;
  padding: 9px 11px;
  color: inherit;
  text-decoration: none;
}
.site-entry :focus-visible { outline-offset: -4px; }
.monogram {
  justify-content: center;
  flex: none;
  font-size: 15px;
  font-weight: 900;
  width: 36px;
  height: 36px;
  letter-spacing: -.8px;
  background: var(--mt-ui-wash);
  border: 1.6px solid;
  border-radius: 8px;
}
.site-row[aria-current=true] .monogram { background: var(--sun); }
.site-row[aria-current=true] { background: var(--mt-ui-selected); }
.site-row[aria-current=true] .site-arrow { color: var(--mt-ui-accent); }
.site-text { flex: 1; min-width: 0; }
.site-text strong { font-size: 15px; font-weight: 750; letter-spacing: -.3px; }
.site-text span { font-size: 12px; margin-top: 2px; color: #5c5256; }
.site-format { font-size: 11px; font-weight: 650; border: 1px solid; border-radius: 5px; padding: 2px 5px; background: var(--mt-ui-paper); }
.site-format[data-raw=true] { background: color-mix(in srgb, var(--mt-ui-secondary) 45%, white); }
.site-row:not(:last-child) .site-arrow { display: none; }
.custom-del-btn { width: 38px; height: 44px; color: #941d37; }
.empty-state { text-align: center; padding: 24px 8px; }
.empty-reset-btn { margin: 14px auto 0; }
footer { padding: 12px 14px 14px; border-top: var(--line); flex: none; }
.open-library { background: #1d1d1f; color: white; width: 100%; justify-content: start; min-height: 49px; gap: 10px; font-size: 15px; padding: 0 14px; }
.open-library .ico:last-child { margin-left: auto; color: var(--sun); }
.add-form { flex: 1; overflow: auto; padding: 16px 14px; }
.add-form h2 { font-size: 22px; letter-spacing: -.6px; }
.field { display: grid; gap: 6px; font-size: 13px; font-weight: 700; margin-top: 16px; min-width: 0; }
.field-grid, .form-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.link-btn { font-size: 12px; text-decoration: underline; min-height: 28px; }
.form-actions button { margin-top: 20px; min-height: 44px; }
.form-actions .btn-primary { background: var(--sun); }
.form-error:not(:empty) { color: #962445; margin-top: 10px; }

@container (max-width: 335px) {
  .filter-tabs { gap: 4px; }
  .filter-tab { padding-inline: 3px; }
  .head { gap: 5px; }
  h1 { font-size: 18px; }
  .brand { width: 30px; }
  .site-row { gap: 7px; padding: 9px; }
  .monogram { width: 32px; height: 32px; font-size: 13px; }
  .close-btn { width: 27px; }
  .add-toggle-btn { padding-inline: 7px; }
}
@container (max-width: 325px) {
  .head:has(.close-btn) .add-toggle-btn { width: 40px; }
  .head:has(.close-btn) .add-toggle-btn span:not(.ico) { display: none; }
}
@container (max-width: 300px) {
  .filter-tab { font-size: 11px; padding-inline: 2px; }
  .site-format { max-width: 72px; }
}
@media (max-height: 590px) {
  .current-site { display: flex; align-items: center; gap: 10px; padding: 8px 48px 8px 10px; margin-bottom: 10px; min-height: 44px; }
  .current-site strong { font-size: 15px; margin: 0; }
  .current-label { flex: none; font-size: 10px; letter-spacing: .5px; }
  .current-site > span { display: none; }
  .mt-sumi-sidebar-art { width: 42px; bottom: -3px; }
  .head, footer { padding-block: 8px; }
  .toolbar { padding-top: 10px; }
  .list-heading, .filter-tabs { margin-top: 8px; }
}
@media (max-height: 450px) {
  .site-list { flex: none; overflow: visible; }
}
@media (hover: hover) and (pointer: fine) {
  .site-row:hover, .filter-tab:not(.is-active):hover { background: var(--mt-ui-hover); }
  .close-btn:hover, .custom-del-btn:hover { background: var(--mt-ui-wash); }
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
