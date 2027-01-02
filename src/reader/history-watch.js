import { listAdapter, monitoringSupport } from "../shared/yomichi-capabilities.js";
import { t } from "../shared/i18n.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { watchRecords, canAddWatch, controlWatch, finishWatch, watchContext } from "../shared/yomichi-watch-db.js";
import { createHistoryDiscovery } from "./history-discovery.js";
import { el, ICON, svgIcon } from "./ui.js";

const pending = new Map();
export const checkingSource = key => pending.has(key);
const failureMessages = new Map(Object.entries({
  changed_list: "watchChangedList", disconnected_anchor: "watchChangedList", missing_anchor: "watchChangedList",
  offline: "watchOffline", network_error: "discoveryNetwork", timeout: "discoveryTimeout",
  rate_limited: "discoveryLimit", http_error: "discoveryHttp", access_disabled: "watchDisabled",
  locked_entries: "discoveryLocked", missing_match: "watchChoose", missing_confirmation: "watchChoose",
  uncertain_sequence: "discoveryPartial", disconnected_tip: "discoveryPartial", uncertain_order: "discoveryPartial",
}));
const accessFor = (item, { enabled, settings } = item) => ({
  enabled,
  enabledOrigins: new Set(item.members.filter(m => enabled.has(m.row.sourceSeriesKey))
    .map(m => new URL(m.row.readerUrl).origin)),
  customSites: settings[PREFERENCE_KEY.CUSTOM_SITES],
});

export function watchControls(item, { action, refresh, loadPermissions, readTime }) {
  const { group, decision } = item;
  const records = watchRecords(item);
  const primary = records.find(r => r.primarySource) || records[0];
  const box = el("div", { className: "watch-controls" });
  const select = el("select", { "aria-label": t("watchSource") });
  const note = el("div", { role: "status" });
  const buttons = el("div", { className: "continue-choice" });
  const access = accessFor(item);
  for (const source of group.sources) {
    const record = records.find(w => w.sourceKey === source.key);
    const role = record && !record.conflict && records.length > 1 ?
      t(record.primarySource ? "watchMain" : "watchBackup") : null;
    select.append(el("option", { value: source.key }, [source.host, source.latest.chapterLabel, role].filter(Boolean).join(" · ")));
  }
  select.value = primary?.sourceKey ?? decision.row.sourceSeriesKey;
  box.append(el("h3", {}, t("watchTitle")), select);
  if (group.sources.length > 1) box.append(el("span", { className: "watch-scope" }, t("watchScope")));
  box.append(note, buttons);
  async function run(key, command) {
    // Both writes already re-read and validate the group in their own
    // transaction. Only the external permission state needs a separate read.
    const freshAccess = async () => accessFor(item, (await loadPermissions([group]))(group));
    const ticket = await controlWatch(item, key, command, await freshAccess());
    pending.get(key)?.cancel();
    if (!ticket) return refresh();
    const channel = createHistoryDiscovery(true);
    pending.set(key, channel);
    try {
      const response = channel.check(ticket.chapterKey, key);
      await refresh();
      const reply = await response;
      await finishWatch(group, ticket, reply, await freshAccess());
    } finally {
      if (pending.get(key) === channel) pending.delete(key);
      channel.cancel();
      await refresh();
    }
  }
  function draw() {
    const key = select.value;
    const current = records.find(r => r.sourceKey === key);
    const active = current && !current.conflict;
    const { watch } = watchContext(item, key, access);
    const ready = watch.status === "ready";
    buttons.replaceChildren();
    note.replaceChildren();
    const line = text => note.append(el("div", {}, text));
    const site = group.sources.find(s => s.key === key);
    const support = ready ? (watch.capability.mode === "manual" ? "visit" :
      watch.capability.mode === "next" ? "neighbor" : "automatic") : monitoringSupport(site.host);
    const state = !item.enabled.has(key) ? "watchAccess" : !active ? "watchInactive" :
      current.paused ? "watchPaused" : current.failure ? "watchProblem" : "watchActive";
    note.append(el("strong", { className: "watch-state" }, t("watchSite_" + support) + " · " + t(state)));
    if (records.some(r => r.conflict)) line(t("watchConflict"));
    if (active && current.latestVerified?.label) line(t("watchLatest") + " · " + current.latestVerified.label);
    if (ready) {
      const { language, edition } = watch.plan.anchor;
      line([watch.plan.anchor.label, language?.toUpperCase(), edition, t(watch.capability.mode === "manual" ?
        "watchTab" : watch.capability.mode === "next" ? "watchNeighbor" : "watchList")].filter(Boolean).join(" · "));
    } else line(t(watch.reason === "access_disabled" ? "watchDisabled" : "watchChoose"));
    if (ready && !watch.capability.automatic && new URL(watch.plan.anchor.url).hostname === "mangafire.to")
      line(t("watchFilterEdition"));
    if (active) {
      if (!current.paused && watch.capability?.automatic) line(t(current.automatic ? "watchScheduled" : "watchTab"));
      if (ready && !watch.capability.automatic && listAdapter(new URL(watch.plan.anchor.url).hostname))
        line(t("watchVerifyList"));
      if (current.automatic && !current.paused) line(current.nextCheckAt ?
        [t("watchDue") + " · ", readTime({ lastReadAt: current.nextCheckAt })] : t("watchWaiting"));
      if (current.paused) {
        if (current.failure) line(t("watchHalted"));
      }
      else if (pending.has(key)) line(t("watchBusy"));
      else if (current.failure && !failureMessages.has(current.failure)) line(t(current.availability === "blocked" ? "watchBlocked" :
        ["open_reader", "needs_rendered_list", "multiple_lists", "open_series", "unsupported_site"].includes(current.failure)
          ? "watchOpen" : "watchFailed"));
      else if (current.failure || !current.lastSuccess || current.scope !== watch.scope) line(t("watchUnchecked"));
      else {
        const label = current.nextToRead?.label;
        line(label ? t("resumeNext") + " " + label : t("shelfLatest"));
      }
      const reason = failureMessages.get(current.failure);
      if (reason && ready) line(t(reason));
      if (current.lastSuccess) line([t("shelfChecked") + " · ", readTime({ lastReadAt: current.lastSuccess })]);
    }
    const add = (label, command, source = key) => {
      const button = action(t(label), () => run(source, command));
      button.dataset.control = command;
      button.setAttribute("aria-description", command === "stop" ? group.title :
        [site.host, watch.plan?.anchor?.label || site.latest.chapterLabel].join(" · "));
      buttons.append(button);
    };
    if (ready && !pending.has(key)) {
      if (!active) {
        if (canAddWatch(item, watch, access)) add("watchAdd", "add");
        add(records.length ? "watchReplace" : "watchStart", "start");
      }
      else if (current.paused) add("watchResume", "resume");
      else add("watchCheck", "check");
    }
    if (active && !current.paused && ready && watch.capability.automatic && !pending.has(key)) {
      line(select.selectedOptions[0].textContent + " · " + t("watchConsent") + " " + t("watchSeparate"));
      add(current.automatic ? "watchManual" : "watchAuto", current.automatic ? "manual" : "automatic");
    }
    if (active && !current.paused) add("watchPause", "pause");
    if (active && records.length > 1) {
      if (!current.primarySource && ready && !current.paused) add("watchMakeMain", "primary");
      add("watchRemove", "remove");
    }
    if (records.length) add("watchStop", "stop", records[0].sourceKey);
  }
  select.onchange = draw;
  draw();
  return box;
}

export function noticeSettings() {
  const desktop = el("input", { type: "checkbox", disabled: true });
  const privacy = el("input", { type: "checkbox", checked: true, disabled: true });
  const feedback = el("span", { role: "status" });
  const controls = el("details", { className: "watch-settings" }, [
    el("summary", { title: t("watchNotices"), "aria-label": t("watchNotices") }, svgIcon(ICON.bell)),
    el("div", { className: "notice-options" }, [
      el("strong", {}, t("watchNotices")),
      el("label", { className: "continue-opt" }, [desktop, t("watchDesktop")]),
      el("label", { className: "continue-opt" }, [privacy, t("watchHide")]), feedback,
    ]),
  ]);
  const permission = { permissions: ["notifications"] };
  async function load() {
    const prefs = await chrome.storage.local.get(["watchDesktop", "watchPrivate"]);
    desktop.checked = prefs.watchDesktop === true && await chrome.permissions.contains(permission);
    privacy.checked = prefs.watchPrivate !== false;
    desktop.disabled = privacy.disabled = false;
  }
  controls.ontoggle = () => { if (controls.open) void load(); };
  desktop.onchange = async () => {
    desktop.disabled = true;
    feedback.textContent = "";
    try {
      if (desktop.checked && !await chrome.permissions.request(permission)) {
        desktop.checked = false;
        feedback.textContent = t("watchDenied");
      }
      await chrome.storage.local.set({ watchDesktop: desktop.checked });
    } catch {
      desktop.checked = false;
      feedback.textContent = t("watchDenied");
    } finally { desktop.disabled = false; }
  };
  privacy.onchange = () => chrome.storage.local.set({ watchPrivate: privacy.checked });
  return controls;
}
