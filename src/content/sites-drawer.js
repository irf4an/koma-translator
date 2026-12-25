import { PREFERENCE_KEY } from "../shared/consts.js";
import { prepareSiteOpen } from "../shared/sites.js";
import { setUiLang, t } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";
import { createSitesHub } from "../shared/sites-hub.js";
import { SITES_CSS } from "../shared/sites-style.js";
import { DRAWER_SIZE_CSS } from "./drawer-layout.js";

const HOST_ID = "mt-sites-drawer-host";
const DRAWER_CSS = `
:host {
  all: initial;
  position: fixed;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2147483647;
  pointer-events: none;
}
.mt-rdrawer {
  display: flex;
  align-items: center;
  pointer-events: auto;
  transform: translateX(calc(100% - 30px));
  transition: transform 160ms ease-out;
  color-scheme: light;
}
.mt-rdrawer[data-open="1"] { transform: translateX(0); }
.mt-rdrawer-tab {
  width: 30px;
  height: 68px;
  flex: none;
  background: var(--mt-ui-primary);
  color: black;
  font: 800 12px/1 system-ui, sans-serif;
  letter-spacing: .16em;
  writing-mode: vertical-rl;
  border: 2px solid black;
  border-right: 0;
  border-radius: 10px 0 0 10px;
  box-shadow: -3px 3px black;
}
.mt-rdrawer-tab:focus-visible { outline-offset: -5px; }
.mt-rdrawer-card {
  height: 88dvh;
  border: 2px solid black;
  border-right: 0;
  border-radius: 12px 0 0 12px;
  box-shadow: -3px 3px black;
  ${DRAWER_SIZE_CSS}
}
.mt-rdrawer[data-open="0"] .mt-rdrawer-card { box-shadow: none; }
@media (prefers-reduced-motion: reduce) {
  .mt-rdrawer { transition: none; }
}
`;

export function createSitesDrawer(initialSettings = {}) {
  document.getElementById(HOST_ID)?.remove();
  const settings = { ...initialSettings };
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all:initial;position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:2147483647;pointer-events:none;";
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = UI_THEME_CSS + SITES_CSS + DRAWER_CSS;
  const drawer = document.createElement("aside");
  drawer.className = "mt-rdrawer";
  drawer.dataset.mtTheme = normalizeUiTheme(settings[PREFERENCE_KEY.UI_THEME]);
  const tab = document.createElement("button");
  tab.className = "mt-rdrawer-tab";
  tab.type = "button";
  tab.textContent = "SITES";
  const card = document.createElement("div");
  card.id = "mt-sites-drawer-card";
  card.className = "mt-rdrawer-card sites-hub";
  tab.setAttribute("aria-controls", card.id);
  drawer.append(tab, card);
  shadow.append(style, drawer);

  let hub;
  function setOpen(open) {
    if (open && !hub) {
      hub = createSitesHub({
        root: card,
        settings,
        host: location.hostname,
        getCurrentTab: () => ({ url: location.href, title: document.title }),
        openSite,
      });
    }
    drawer.dataset.open = open ? "1" : "0";
    card.inert = !open;
    tab.setAttribute("aria-expanded", String(open));
    updateLabels();
  }

  function close() {
    setOpen(false);
    tab.focus({ preventScroll: true });
  }

  function updateLabels() {
    drawer.setAttribute("aria-label", t("sitesHubTitle"));
    tab.title = t(drawer.dataset.open === "1" ? "sitesClose" : "openSitesSidebar");
  }

  async function openSite(site, event) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
      await prepareSiteOpen(site);
      return;
    }
    event.preventDefault();
    const { url } = await prepareSiteOpen(site);
    window.location.assign(url);
  }
  setOpen(false);
  tab.onclick = () => setOpen(drawer.dataset.open !== "1");
  // Keep reader shortcuts on the host page from consuming input in this drawer.
  for (const type of ["keydown", "keyup", "keypress"]) {
    drawer.addEventListener(type, event => {
      if (drawer.dataset.open !== "1") return;
      event.stopPropagation();
      if (type === "keydown" && event.key === "Escape") close();
    });
  }
  document.documentElement.appendChild(host);

  return {
    open() { drawer.hidden = false; setOpen(true); },
    close() { setOpen(false); },
    toggle() {
      const open = drawer.hidden || drawer.dataset.open !== "1";
      drawer.hidden = false;
      setOpen(open);
    },
    isOpen() { return drawer.dataset.open === "1"; },
    show() { drawer.hidden = false; },
    hide() { setOpen(false); drawer.hidden = true; },
    setTheme(theme) {
      settings[PREFERENCE_KEY.UI_THEME] = theme;
      drawer.dataset.mtTheme = normalizeUiTheme(theme);
    },
    sync({ settings: next }) {
      if (next) {
        Object.assign(settings, next);
        drawer.dataset.mtTheme = normalizeUiTheme(settings[PREFERENCE_KEY.UI_THEME]);
      }
      hub?.refresh();
    },
    refreshLabels() {
      updateLabels();
      hub?.mountShell();
    },
    destroy() { host.remove(); },
  };
}
