import { t } from "../shared/i18n.js";
import { learnList } from "./yomichi-pattern.js";

// Keep the picker outside the page's styles. No site listener receives a
// selection click and no link is followed while the user is choosing rows.
export function teachSite(onSave, onClose) {
  const page = new URL(location.href);
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const host = document.createElement("div");
  host.className = "koma-yomichi-teach";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = '<style>' +
    ':host{all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important}' +
    'section{pointer-events:auto;position:absolute;bottom:18px;right:16px;width:min(320px,calc(100vw - 66px));' +
    'font:14px/1.5 system-ui;color:#201e19;background:#fffdf6;border:2px solid;border-radius:16px;padding:16px;box-shadow:4px 4px #171610}' +
    'strong{font-size:16px}p{margin:8px 0 12px;overflow-wrap:anywhere}button{cursor:pointer;font:inherit;font-weight:600;color:inherit;' +
    'border:1.5px solid;border-radius:8px;padding:5px 12px;background:white;margin-right:8px}button:first-of-type{background:#ffda61}' +
    'i{position:absolute;border-radius:6px;outline:3px solid #ffbe00;background:#ffda6133}</style>' +
    '<i hidden></i><section role="dialog"><strong></strong><p role="status"></p><button hidden></button><button hidden></button><button></button></section>';
  const [save, back, cancel] = root.querySelectorAll("button");
  const mark = root.querySelector("i");
  const status = root.querySelector("p");
  const heading = root.querySelector("strong");
  heading.textContent = t("teachStart");
  cancel.textContent = t("teachCancel");
  save.textContent = t("teachSave");
  document.documentElement.append(host);
  back.textContent = t("teachBack");
  const picks = [], fields = [];
  let preview, failure;
  back.onclick = () => {
    if (picks.length > 1) fields.pop();
    picks.pop();
    preview = null;
    prompt();
  };
  function close() {
    controller.abort();
    host.remove();
    onClose();
  }
  function prompt(reason) {
    mark.hidden = save.hidden = true;
    back.hidden = !picks.length;
    const step = ["teachTitle", "teachFirst", "teachSecond"][picks.length];
    status.textContent = (reason ? t(reason) + " " : "") + (picks.length + 1) + "/3 · " + t(step);
  }
  function target(event) {
    if (event.target === host || !event.target.closest || event.target.closest(".mt-root,.mt-layer,button,input,textarea,select")) return null;
    return picks.length ? event.target.closest("a[href]") :
      event.target.closest(".entry-header h1") || event.target;
  }
  function inspect() {
    failure = "teachChanged";
    if (page.href !== location.href || picks.some(node => !node.isConnected) ||
        fields.some((el, i) => !picks[i + 1].contains(el))) return null;
    failure = "teachInvalid";
    const title = picks[0].textContent.trim().replace(/\s+/g, " ");
    const result = learnList(document, page, title, { picks, fields, onFailure: key => { failure = key; } });
    return result?.scan.complete ? result : null;
  }
  function retry(reason) {
    preview = null;
    fields.length = 0;
    picks.length = reason === "teachChanged" || reason === "teachBadTitle" ? 0 : 1;
    prompt(reason);
  }
  prompt();
  window.addEventListener("pointerover", event => {
    const node = target(event);
    mark.hidden = !node || picks.length === 3;
    if (mark.hidden) return;
    const r = event.target.getBoundingClientRect();
    Object.assign(mark.style, { top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px" });
  }, options);
  window.addEventListener("scroll", () => { mark.hidden = true; }, options);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && event.isTrusted && !save.disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
  }, options);
  window.addEventListener("click", event => {
    if (event.target === host || !event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (location.href !== page.href) return close();
    const node = target(event);
    if (picks.length === 3) return;
    if (!node) return prompt(picks.length ? "teachLink" : "teachBadTitle");
    if (picks.includes(node)) return prompt("teachDuplicate");
    if (picks.length) fields.push(event.target);
    picks.push(node);
    mark.hidden = true;
    if (picks.length < 3) return prompt();
    preview = inspect();
    if (!preview) return retry(failure);
    const { title, entries } = preview.scan;
    status.textContent = title + " · " + t("teachFound").replace("{n}", entries.length) +
      " (" + entries[0].label + " – " + entries.at(-1).label + ")";
    save.hidden = false;
    save.focus();
  }, options);
  save.onclick = async event => {
    if (!event.isTrusted || save.disabled || !preview) return;
    const fresh = inspect();
    if (!fresh || JSON.stringify(preview) !== JSON.stringify(fresh)) return retry("teachChanged");
    save.disabled = back.disabled = cancel.disabled = true;
    try {
      await onSave(fresh.profile);
      close();
    } catch {
      status.textContent = t("teachError");
      save.disabled = back.disabled = cancel.disabled = false;
    }
  };
  cancel.onclick = close;
  window.addEventListener("pagehide", close, { once: true, signal: controller.signal });
  return close;
}
