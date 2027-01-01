import { t } from "../shared/i18n.js";
import { readPositions, changePosition } from "../shared/yomichi-position-db.js";
import { validPosition } from "../shared/yomichi-position.js";
import { el } from "./ui.js";

export async function openAt(url, mode) {
  const tab = await chrome.tabs.create({ url: "about:blank", active: true });
  const key = "yomichi.open." + tab.id;
  try {
    await chrome.storage.session.set({ [key]: { url, mode, until: Date.now() + 30000 } });
    await chrome.tabs.update(tab.id, { active: true, url });
  } catch (error) {
    await chrome.storage.session.remove(key);
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current?.url === "about:blank" && !current.pendingUrl) await chrome.tabs.remove(tab.id);
    throw error;
  }
}

export function historyPosition(row, detail, refresh) {
  const node = el("span", { className: "position-tools", hidden: true });
  const item = { row, node, detail, refresh };
  bindings.set(node, item);
  pending.push(item);
  if (pending.length === 1) queueMicrotask(load);
  return node;
}

let pending = [];
const bindings = new WeakMap();
export function refreshPositions(shell) {
  for (const node of shell.querySelectorAll(".position-tools")) {
    const item = bindings.get(node);
    if (item && !node.closest("[hidden]:not(.position-tools)")) pending.push(item);
  }
  if (pending.length) void load();
}
async function load() {
  const batch = pending;
  pending = [];
  try {
    const records = await readPositions(batch.map(item => item.row));
    batch.forEach(({ row, node, detail, refresh }, index) => {
      const point = records[index];
      if (!node.isConnected || node.dataset.revision === String(point?.revision)) return;
      node.dataset.revision = String(point?.revision);
      node.replaceChildren();
      node.hidden = true;
      if (!validPosition(point)) return;
      const label = point.page ? t("positionPage") + " " + point.page +
        (point.total ? "/" + point.total : "") : t("positionSaved");
      const action = (name, run, style) => el("button", { type: "button",
        className: "history-text-button " + style, onclick: async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try { await run(); } catch { button.textContent = t("historyRetry"); }
          finally { button.disabled = false; }
        } }, name);
      node.append(action(t("positionResume") + " · " + label, () => openAt(row.chapterKey, "manual"), "position-open"));
      if (detail) node.append(
        action(t("positionSkip"), () => openAt(row.chapterKey, "start"), "position-skip"),
        action(t("positionForget"), async () => {
          if (!await changePosition(row, point.revision)) throw Error("stale");
          refresh();
        }, "position-forget"));
      node.hidden = false;
    });
  } catch { /* Ordinary chapter links remain available. */ }
}
