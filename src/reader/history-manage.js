import { t } from "../shared/i18n.js";
import {
  clearReadingHistory, deleteReadingSeries, deleteReadingWork, splitReadingSource,
} from "../shared/yomichi-db.js";
import { ICON, el, svgIcon, chapterCountLabel } from "./ui.js";

// Native light-dismiss and Escape keep the row actions inside the tab order
// while the popover itself clears the sheet's clipping and scroll boundaries.
export function seriesActions(title, linked, connect, manage) {
  const actions = el("div", { className: "history-menu", popover: "auto" });
  const trigger = el("button", {
    type: "button", className: "history-more", popoverTargetElement: actions,
    title: t("historyMore"), "aria-label": t("historyMore") + " · " + title,
  }, svgIcon(ICON.more));
  const item = (label, icon, callback) => el("button", {
    type: "button", onclick: () => {
      actions.hidePopover();
      trigger.focus({ preventScroll: true });
      callback();
    },
  }, [svgIcon(icon), t(label)]);
  function position() {
    if (!actions.matches(":popover-open")) return;
    const rect = trigger.getBoundingClientRect();
    const top = rect.bottom + 6;
    actions.style.left = scrollX + Math.max(8, rect.right - actions.offsetWidth) + "px";
    actions.style.top = scrollY + (top + actions.offsetHeight + 10 <= innerHeight
      ? top : Math.max(8, rect.top - actions.offsetHeight - 6)) + "px";
  }
  actions.addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    actions.replaceChildren(
      item("historyConnect", ICON.link, connect),
      item(linked ? "historyManage" : "historyRemove", linked ? ICON.edit : ICON.trash, manage),
    );
    requestAnimationFrame(() => {
      position();
      if (actions.matches(":popover-open")) actions.firstElementChild.focus({ preventScroll: true });
    });
  });
  return [trigger, actions];
}

export function confirmHistoryChange(shell, sources, work, onFinish, clearAll = false) {
  // A work passes all of its sources in primary order. Clear-all passes the
  // complete list and no source selection.
  let source = clearAll ? null : sources[0];
  const picker = work && el("select", {
    "aria-label": t("historySourcePicker"),
    onchange: () => { source = sources[picker.selectedIndex]; update(); },
  }, sources.map(item => el("option", {}, item.host + " · " + item.title)));
  const error = el("p", { className: "history-error", role: "alert", hidden: true });
  const close = el("button", {
    type: "button", className: "btn", autofocus: true, onclick: () => dialog.close(),
  }, t("cancel"));
  const question = el("h2", { id: "history-question" },
    t(work ? "historyManageSource" : source ? "historyRemoveConfirm" : "historyClearConfirm"));
  const scope = el("p", { id: "history-scope" });
  const summary = el("div", { className: "history-counts" });
  const choice = work && el("select", {
    "aria-label": t("historySourceAction"), onchange: update,
  }, [
    el("option", { value: "split" }, t("historySplit")),
    el("option", { value: "source" }, t("historyRemoveSource")),
    el("option", { value: "work" }, t("historyRemoveWork")),
  ]);
  const apply = el("button", { type: "button", onclick: submit });
  const dialog = el("dialog", {
    className: "history-dialog", "aria-labelledby": question.id, "aria-describedby": scope.id,
    oncancel: event => { if (apply.disabled) event.preventDefault(); },
    onclose: () => dialog.remove(),
  }, [
    question,
    work ? el("label", {}, [t("historySourcePicker"), picker]) :
      source && el("strong", { dir: "auto" }, [source.title, " · ", source.host]),
    work && el("label", {}, [t("historySourceAction"), choice]),
    summary, scope, error, el("div", { className: "modal-actions" }, [close, apply]),
  ]);

  let action, affected;
  function update() {
    action = choice?.value ?? (source ? "source" : "all");
    affected = action === "all" || action === "work" ? sources : [source];
    if (picker) picker.disabled = action === "work";
    const sites = new Map();
    for (const item of affected) sites.set(item.host, (sites.get(item.host) || 0) + item.chapters.length);
    summary.replaceChildren(...Array.from(sites, ([host, count]) =>
      el("div", {}, [action === "work" || action === "all" ? host + " · " : "", chapterCountLabel(count)])));
    const split = action === "split";
    apply.className = split ? "btn" : "btn btn-danger";
    apply.textContent = t(split ? "historySplit" : source ? "historyRemove" : "historyClear");
    scope.textContent = t({
      split: "historySplitScope", source: "historyRemoveScope", work: "historyWorkScope", all: "historyClearScope",
    }[action]);
    error.hidden = true;
  }
  async function submit() {
    close.disabled = apply.disabled = true;
    if (choice) picker.disabled = choice.disabled = true;
    error.hidden = true;
    try {
      if (action === "split") await splitReadingSource(work, source.key);
      if (action === "source") await deleteReadingSeries(source.key, source.chapters, work);
      if (action === "work") await deleteReadingWork(work, affected.flatMap(item => item.chapters));
      if (action === "all") await clearReadingHistory(affected.flatMap(item => item.chapters));
    } catch (failure) {
      if (failure.name === "YomichiStalePreview") {
        dialog.close();
        if (shell.isConnected) onFinish("historyStale", source?.key);
        return;
      }
      error.textContent = t(action === "split" ? "historySplitFailed" : "historyDeleteFailed");
      error.hidden = false;
      close.disabled = apply.disabled = false;
      if (choice) {
        choice.disabled = false;
        picker.disabled = action === "work";
      }
      close.focus();
      return;
    }
    dialog.close();
    const message = action === "split" ? "historySplitDone" : source ? "historyRemoved" : "historyCleared";
    if (shell.isConnected) onFinish(message, action === "source" ? sources.find(item => item !== source)?.key : source?.key);
  }
  update();
  shell.append(dialog);
  dialog.showModal();
}
