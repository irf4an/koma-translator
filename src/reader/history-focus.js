import { coverLoader } from "./history-covers.js";
import { t } from "../shared/i18n.js";
import { el, ICON, svgIcon } from "./ui.js";

// Keep the same reading controls when moving between the list and the split view.
// Only the selected series mounts its watch controls and source choices.
export function createFocus(shell, body) {
  const covers = coverLoader();
  let selected, origin, panel, root, rail;
  const activeRow = () => [...body.querySelectorAll(".continue-card")]
    .find(row => row.dataset.shelfKey === selected);

  function reset() {
    covers.reset();
    selected = origin = panel = root = rail = null;
  }

  // Keep the rail mounted when searching or changing filters. The input or
  // tab already has focus, so don't send the cursor back to the previous row.
  function leave() {
    if (selected) collapse(activeRow());
    selected = origin = null;
  }

  function close() {
    if (!selected) return;
    const row = activeRow();
    const saved = origin;
    if (!row || !saved) return;
    collapse(row);
    const original = [...rail.querySelectorAll(".continue-card")].find(c => c.dataset.shelfKey === saved.id);
    const target = original?.querySelector(saved.selector);
    selected = origin = null;
    const trigger = target || row.querySelector(".continue-title");
    trigger.focus({ preventScroll: true });
    window.scrollTo(0, saved.scroll);
    const rect = trigger.getBoundingClientRect();
    if (rect.top < 68 || rect.bottom > innerHeight) trigger.scrollIntoView({ block: "nearest" });
  }

  function collapse(row) {
    row.querySelector(".continue-title").setAttribute("aria-expanded", "false");
    row.querySelector(".continue-info").append(panel.querySelector(".shelf-context"));
    row.append(panel.querySelector(".shelf-actions"));
    covers.clear(panel);
    panel.replaceChildren();
    panel.hidden = true;
    root.classList.remove("in-focus");
  }

  function open(row, build, trigger, restore = false) {
    const id = row.dataset.shelfKey;
    if (!restore && selected === id) return close();
    if (!restore && selected) collapse(activeRow());
    const scroll = rail.scrollTop;
    origin ??= { id, selector: trigger, scroll: window.scrollY };
    selected = id;
    row.querySelector(".continue-title").setAttribute("aria-expanded", "true");
    const back = el("button", { type: "button", className: "focus-back", onclick: close },
      [svgIcon(ICON.back), t(body.dataset.layout === "grid" ? "shelfBackGrid" : "shelfBack")]);
    panel.replaceChildren(back, ...build().filter(Boolean));
    root.classList.add("in-focus");
    panel.hidden = false;
    covers.observe(panel);
    rail.scrollTop = scroll;
    if (restore) return;
    const target = panel.querySelector(".continue-select[data-choice]") || panel.querySelector("h2");
    panel.scrollTop = 0;
    if (row.offsetHeight && (row.offsetTop < rail.scrollTop ||
        row.offsetTop + row.offsetHeight > rail.scrollTop + rail.clientHeight))
      row.scrollIntoView({ block: "nearest" });
    if (root.getBoundingClientRect().top < 70 || target.getBoundingClientRect().bottom > innerHeight)
      root.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
    if (target.getBoundingClientRect().bottom > innerHeight) target.scrollIntoView({ block: "nearest" });
  }

  shell.addEventListener("keydown", event => {
    if (!selected || event.key !== "Escape" || event.defaultPrevented ||
        shell.querySelector("dialog[open], .watch-settings[open], :popover-open") ||
        event.target.matches("input[type=search]")) return;
    event.preventDefault();
    close();
  });

  // Capture the current control just before replacing the DOM, after async reads.
  function mount(cards, more) {
    const active = document.activeElement;
    const focused = body.contains(active);
    const previous = active.closest(".continue-card");
    const inPanel = panel?.contains(active);
    const wasWatch = !!active.closest(".watch-controls");
    const advanced = panel?.querySelector(".focus-advanced")?.open;
    const source = panel?.querySelector(".watch-controls select")?.value;
    const local = active.closest("[data-chapter]")?.dataset.chapter;
    const control = active.dataset.control || active.className;
    const oldCards = [...body.querySelectorAll(".continue-card")];
    const wasMore = focused && active.classList.contains("history-load-more") && cards.length > oldCards.length;
    const anchor = previous || (selected && activeRow()) || oldCards.find(c => c.getBoundingClientRect().bottom > 0);
    const top = anchor?.getBoundingClientRect().top;
    const scroll = { list: rail?.scrollTop, detail: panel?.scrollTop };
    const current = cards.find(c => c.build && c.tile.dataset.shelfKey === selected);
    const removed = selected && !current;
    const rebuild = current && current.tile !== activeRow();
    if (removed) leave();
    if (!root) {
      const list = el("ol", { className: "continue-list", "aria-label": t("shelfTitle") });
      rail = el("div", { className: "shelf-rail" }, list);
      panel = el("section", { className: "continue-details", hidden: true, "aria-label": t("shelfDetails") });
      const headings = ["historySeries", "shelfPosition", "historyLastRead", "shelfAction"];
      root = el("div", { className: "shelf-sheet" }, [
        el("div", { className: "shelf-columns", "aria-hidden": "true" },
          headings.map(key => el("span", {}, t(key)))), rail, panel,
      ]);
      body.replaceChildren(root);
    }

    const list = rail.firstElementChild;
    const keep = new Set(cards.map(c => c.tile));
    for (const row of oldCards) {
      if (keep.has(row)) continue;
      covers.clear(row);
      row.remove();
    }
    let cursor = list.firstElementChild;
    for (const { tile } of cards) {
      if (tile === cursor) cursor = cursor.nextElementSibling;
      else if (tile.parentNode === list && list.moveBefore) list.moveBefore(tile, cursor);
      else {
        list.insertBefore(tile, cursor);
        covers.observe(tile);
      }
    }
    const previousMore = rail.querySelector(".history-load-more");
    if (!more) previousMore?.remove();
    else if (!previousMore) rail.append(more);
    if (rebuild) {
      covers.clear(panel);
      open(current.tile, current.build, null, true);
      if (advanced) panel.querySelector(".focus-advanced").open = true;
      const select = panel.querySelector(".watch-controls select");
      if (select && source && select.value !== source && [...select.options].some(o => o.value === source)) {
        select.value = source;
        select.dispatchEvent(new Event("change"));
      }
      rail.scrollTop = scroll.list || 0;
      panel.scrollTop = scroll.detail || 0;
    }
    const row = cards.find(c => c.tile.dataset.shelfKey === anchor?.dataset.shelfKey)?.tile;
    if (row && !removed && !wasMore && window.scrollY && row.offsetHeight)
      window.scrollBy(0, row.getBoundingClientRect().top - top);
    if (!focused || (!wasMore && active === document.activeElement && active.isConnected)) return;
    const container = inPanel && current ? panel : row;
    const match = container && [...container.querySelectorAll("button, input, select, summary")].find(node =>
      (node.dataset.control || node.className) === control && node.tagName === active.tagName &&
      node.closest("[data-chapter]")?.dataset.chapter === local && node.getClientRects().length);
    const nearest = cards[Math.min(Math.max(oldCards.indexOf(anchor), 0), cards.length - 1)]?.tile;
    const fallback = wasMore ? cards[oldCards.length]?.tile : row || nearest;
    let replacement;
    if (inPanel && current && !match) {
      if (active.matches(".cover-remove")) replacement = panel.querySelector(".cover-pick");
      else if (wasWatch) replacement = panel.querySelector(".watch-controls select");
      else if (local) replacement = [...panel.querySelectorAll("[data-chapter]")]
        .find(node => node.dataset.chapter === local)?.querySelector("button");
      replacement ??= panel.querySelector("h2");
    }
    const target = match || replacement || fallback?.querySelector(".continue-title");
    target?.focus({ preventScroll: !!match });
  }

  return { open, close, leave, mount, reset };
}
