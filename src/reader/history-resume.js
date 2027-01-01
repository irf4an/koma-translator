import { resultFor, sameResult } from "../shared/yomichi-continue.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { t } from "../shared/i18n.js";
import { customListCandidate, hasSiteAccess, isResumePage, resolveSiteFeatures } from "../shared/site-features.js";
import { forgetMatch, matchWork, saveMatch, scanEnd, visitEnd } from "../shared/yomichi-matches.js";
import { mountResume } from "../popup/yomichi-resume.js";
import { createHistoryDiscovery } from "./history-discovery.js";
import { discoveryResult } from "./history-discovery-view.js";
import { openAt } from "./history-position.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { readReadingSnapshot } from "../shared/yomichi-db.js";
import { createBrowseLink, el } from "./ui.js";

function button(label, onclick, className = "btn") {
  return el("button", { type: "button", className, onclick }, t(label));
}

function openDialog(shell, title) {
  const body = el("div", { className: "history-resume" });
  const close = () => dialog.close();
  const actions = el("div", { className: "modal-actions" }, button("cancel", close));
  const dialog = el("dialog", { className: "history-dialog history-link-dialog", "aria-label": t(title),
    onclose: () => dialog.remove() }, [el("h2", {}, t(title)), body, actions]);
  shell.append(dialog);
  dialog.showModal();
  return { dialog, body, close, actions };
}

const describe = end => [end.key.split("|")[0], end.label, end.language?.toUpperCase(), end.edition]
  .filter(Boolean).join(" · ");

export function showMatches(shell, group, snapshot, finish) {
  const work = snapshot.works.find(item => item.workId === group.workId);
  const rows = group.chapters.map(row => ({ row, end: visitEnd(row) })).filter(item => item.end);
  const { dialog, body, close } = openDialog(shell, "matchChapters");
  const error = el("div", { role: "alert" });
  async function change(action, message) {
    const controls = dialog.querySelectorAll("button, select");
    controls.forEach(node => node.disabled = true);
    try {
      await action();
    } catch {
      controls.forEach(node => node.disabled = false);
      error.textContent = t("matchFailed");
      return;
    }
    close();
    await finish(message, group.sources[0].key);
  }
  for (const pair of snapshot.matches.filter(pair => pair.sources.every(key => work.members.includes(key)))) {
    body.append(el("div", { className: "resume-reference" }, [
      ...pair.ends.map(end => el("span", {}, describe(end))),
      button("matchForget", () => change(() => forgetMatch(work, pair.id), "matchForgot"), "history-text-button"),
    ]));
  }
  const first = el("select");
  const second = el("select");
  const option = ({ end }, index) => new Option(describe(end), String(index));
  function update() {
    second.replaceChildren(new Option(t("resumeOther"), ""));
    rows.forEach((item, i) => {
      if (matchWork(snapshot, rows[first.value].end, item.end)) second.add(option(item, i));
    });
    save.disabled = true;
  }
  const save = button("matchSave", () => change(() =>
    saveMatch(work, rows[first.value].row, rows[second.value].row), "matchSaved"), "btn history-accept");
  if (new Set(rows.map(item => item.end.key.split("|")[0])).size >= 2) {
    first.append(...rows.map(option));
    first.onchange = update;
    second.onchange = () => { save.disabled = !second.value; };
    update();
    body.append(el("label", {}, [t("matchFirst"), first]), el("label", {}, [t("matchSecond"), second]), save);
  } else body.append(el("p", {}, t("matchUnavailable")));
  body.append(error);
}

export function findNext(shell, row, finish, sources, shelf) {
  const { dialog, body, close, actions } = openDialog(shell, "resumeStart");
  const back = button("historyBack", null, "history-text-button history-back");
  actions.prepend(back);
  const client = createHistoryDiscovery();
  const original = row.sourceSeriesKey;
  let source = shelf?.hint?.sourceKey ?? shelf?.sourceKey ?? original;
  let expected = shelf?.hint;
  if (shelf) dialog.addEventListener("close", () => shelf.refresh(), { once: true });
  let lastView;
  let version = 0;
  const current = seq => dialog.open && dialog.isConnected && version === seq;
  dialog.addEventListener("close", () => client.cancel(), { once: true });
  dialog.classList.add("discovery-dialog");
  body.tabIndex = -1;
  const note = key => el("p", { className: "resume-note", role: "status" }, t(key));
  const action = (key, run) => button(key, run, "history-text-button");
  const host = () => source.split("|")[0];
  function show(nodes, previous) {
    back.hidden = !previous;
    back.onclick = previous ?? null;
    body.replaceChildren(el("div", { className: "discovery-heading" }, [
      el("strong", {}, row.title + " · " + row.chapterLabel),
      el("span", {}, source === original ? host() : original.split("|")[0] + " → " + host()),
    ]), ...nodes);
    body.scrollTop = 0;
    body.focus({ preventScroll: true });
  }
  function loading() {
    show([note("resumeLoading")]);
    return ++version;
  }
  const retry = () => search();
  function otherSources() {
    show([note("discoverySources"), ...sources.filter(item => item.key !== source).map(item =>
      el("button", { type: "button", className: "resume-option", onclick: () => {
        source = item.key;
        void search();
      } }, [item.title, el("span", {}, item.host)]))], lastView ?? retry);
  }
  function tools() {
    return el("div", { className: "discovery-tools" }, [
      action("resumeRetry", retry),
      sources.length > 1 ? action("discoveryOther", otherSources) : null,
      action("discoveryTabs", () => chooseTab()),
    ]);
  }
  function result(response, changed = false, confirmed) {
    const render = () => result(response, changed, confirmed);
    lastView = render;
    const nodes = discoveryResult({
      response, row, confirmed,
      pick: item => result(response, false, item),
      open: (item, mode) => search(response, item, mode),
      choose: id => search(null, null, null, id),
      assist: () => assisted(response),
    });
    const alreadyStale = ["missing_visit", "unlinked_source", "stale", "stale_tab"].includes(response.reason);
    show([changed && !alreadyStale ? note("resumeChanged") : null, ...nodes, tools()].filter(Boolean),
      confirmed ? () => result(response) : source !== original ? () => { source = original; retry(); } : null);
  }
  // Compare the actual list, choice, source and visit again. The transport
  // sequence changes on every check, including a successful repeat.
  function signature(reply) {
    return JSON.stringify(reply, (key, value) => key === "version" ? undefined : value);
  }
  async function search(previous, item, mode, tabId = previous?.tabId) {
    const seq = loading();
    try {
      const reply = await client.check(row.chapterKey, source, tabId);
      if (!current(seq)) return;
      if (expected) {
        const hint = expected;
        expected = null;
        if (hint.next && sameResult(hint, resultFor(reply, Date.now())) &&
            reply.visitedAt === row.lastReadAt && await shelf.current() && current(seq)) {
          await chrome.tabs.create({ url: hint.next.url, active: true });
          if (current(seq)) close();
          return;
        }
        if (!current(seq)) return;
      }
      if (reply.reason === "unsupported_site") return chooseTab(true);
      if (!previous) return result(reply);
      if (signature(previous) !== signature(reply)) return result(reply, true);
      const entry = reply.scan?.entries.find(candidate => candidate.url === item.url);
      if (!entry || readingUrl(item.url) !== item.url || new URL(item.url).origin !== reply.scan.origin)
        return result(reply, true);
      if (mode === "save") {
        const snapshot = await readReadingSnapshot({ includeMatches: true, chapterKey: row.chapterKey });
        const work = matchWork(snapshot, visitEnd(row), scanEnd(reply.scan, entry));
        if (!current(seq)) return;
        if (!work || work.workId !== reply.workId) return result(reply, true);
        await saveMatch(work, row, entry, reply.scan);
        await finish("matchSaved", original);
        if (current(seq)) retry();
        return;
      }
      if (mode === "resume") await openAt(item.url, "manual");
      else await chrome.tabs.create({ url: item.url, active: true });
      if (current(seq)) close();
    } catch {
      if (current(seq)) result({ reason: mode === "save" ? "save_failed" : "failed" });
    }
  }
  async function assisted(previous) {
    const seq = loading();
    try {
      const reply = await client.check(row.chapterKey, source, previous.tabId);
      if (!current(seq)) return;
      const reader = reply.reason === "open_reader";
      const url = reader ? reply.readerUrl : reply.listUrl;
      if (signature(previous) !== signature(reply) ||
          !(reader ? url && readingUrl(url) === url : isResumePage(url))) return result(reply, true);
      const tab = await chrome.tabs.create({ url, active: false });
      const deadline = setTimeout(() => {
        if (!current(seq)) return;
        ++version;
        client.cancel();
        result({ reason: "list_not_ready" });
      }, 8000);
      try {
        await waitForList(tab.id, url, seq, reader);
      } finally {
        clearTimeout(deadline);
      }
    } catch {
      if (current(seq)) result({ reason: "list_not_ready" });
    }
  }
  async function waitForList(tabId, expectedUrl, seq, reader) {
    let scans = 0;
    while (current(seq)) {
      const target = await chrome.tabs.get(tabId);
      if (!current(seq)) return;
      if (!target.pendingUrl && target.status === "complete" && target.url !== "about:blank") {
        if ((reader ? readingUrl(target.url) : target.url) !== expectedUrl) return result({ reason: "list_not_ready" });
        const scan = await client.check(row.chapterKey, source, tabId);
        if (!current(seq)) return;
        if (scan.status === "scanned" || !["unavailable", "incomplete", "stale_tab"].includes(scan.reason))
          return result(scan);
        if (reader && ++scans >= 3) return result(scan);
      }
      await new Promise(resolve => setTimeout(resolve, scans ? scans * 700 : 350));
    }
  }
  function open(tab) {
    const seq = ++version;
    back.hidden = false;
    mountResume({ tab, body, back, current: () => current(seq), t, close: () => chooseTab(), exit: close,
      chapterKey: row.chapterKey, onSaved: () => finish("matchSaved", row.sourceSeriesKey) });
  }
  async function chooseTab(unsupported = false) {
    if (unsupported) lastView = null;
    const seq = loading();
    try {
      const [tabs, local] = await Promise.all([chrome.tabs.query({}),
        chrome.storage.local.get([PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES])]);
      const candidates = tabs.filter(tab => !tab.incognito && !tab.discarded && !tab.pendingUrl &&
        tab.url && (isResumePage(tab.url) || customListCandidate(tab.url)));
      const hosts = new Set(candidates.map(tab => new URL(tab.url).host));
      const allowed = new Set();
      await Promise.all([...hosts].map(async host => {
        if (resolveSiteFeatures(host, local, await hasSiteAccess(host)).yomichi) allowed.add(host);
      }));
      if (!current(seq)) return;
      const choices = candidates.filter(tab => allowed.has(new URL(tab.url).host));
      show([...(unsupported ? [note("discoveryUnsupported")] : []),
        note(choices.length ? "resumeTab" : "resumeNoTab"),
        ...(choices.length ? [] : [createBrowseLink()]),
        ...choices.map(tab => el("button", { type: "button", className: "resume-option", onclick: () => open(tab) },
          [tab.title, el("span", {}, new URL(tab.url).host)])), action("resumeRetry", retry),
        ...(unsupported && sources.length > 1 ? [action("discoveryOther", otherSources)] : []),
      ], unsupported ? null : lastView);
    } catch {
      if (current(seq)) show([note("resumeFailed"), action("resumeRetry", retry)], lastView);
    }
  }
  retry();
}
