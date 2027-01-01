import { noticeSettings } from "./history-watch.js";
import { notifyHistoryChanged } from "../shared/yomichi-store.js";
import { createShelf } from "./history-continue.js";
import { readShelf, selectPrimary } from "../shared/yomichi-continue-db.js";
import { PREFERENCE_KEY, YOMICHI_HISTORY_CHANGED, YOMICHI_SAVE_FAILURE } from "../shared/consts.js";
import { t, uiLang } from "../shared/i18n.js";
import { normalizeHostKey } from "../shared/sites.js";
import { createSumi } from "../shared/sumi.js";
import { listReadingHistory, readReadingSnapshot, readSourceChapters } from "../shared/yomichi-db.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { readWorkMatches } from "../shared/yomichi-matches.js";
import { historyPosition, refreshPositions } from "./history-position.js";
import { buildReadingIdentity, compareReadingVisits, normalizeReadingTitle, summarizeReadingSources } from "../shared/yomichi-identity.js";
import { matchesHistoryQuery, showLinkDialog } from "./history-link.js";
import { confirmHistoryChange, seriesActions } from "./history-manage.js";
import { findNext, showMatches } from "./history-resume.js";
import { ICON, el, svgIcon, chapterCountLabel, createBrowseLink, createEmblem } from "./ui.js";

const PAGE_SIZE = 50;

function chapterDetails(row) {
  const href = readingUrl(row.readerUrl);
  if (!href || href !== row.chapterKey) return { name: row.chapterLabel };
  const url = new URL(href);
  if (normalizeHostKey(url.host) !== row.sourceSeriesKey.split("|")[0]) return { name: row.chapterLabel };
  const language = url.searchParams.get("lang") || url.searchParams.get("language") ||
    /\/([a-z]{2}(?:-[a-z]{2})?)\/(?:ch(?:apter)?|episode)[-_/]/i.exec(url.pathname)?.[1];
  const edition = ["edition", "group", "version", "variant", "scanlator", "team"]
    .map(key => url.searchParams.get(key)).find(Boolean);
  const name = [row.chapterLabel, language?.toUpperCase(), edition].filter(Boolean).join(" · ");
  return { href, name };
}

function chapterLink(title, { href, name }, compact = false) {
  if (!href) {
    const unavailable = el("span", { className: "history-unavailable" }, t("historyUnavailable"));
    return compact ? el("span", {}, [name, " · ", unavailable]) : unavailable;
  }
  return el("a", {
    className: compact ? "history-chapter-link" : "history-open",
    href, target: "_blank", rel: "noopener noreferrer",
    title: t("readerOpenSource"), "aria-label": [t("historyOpen"), title, name].join(" · "),
  }, [compact ? name : t("historyOpen"), svgIcon(ICON.external)]);
}

export async function openingChapter() {
  const tab = await chrome.tabs.getCurrent();
  if (!tab || tab.incognito) return null;
  const key = "yomichi.choose." + tab.id;
  const choice = (await chrome.storage.session.get(key))[key];
  if (choice) {
    await chrome.storage.session.remove(key);
    if (choice.until > Date.now()) return { choose: readingUrl(choice.chapter) };
  }
  if (tab.openerTabId == null) return null;
  const opener = await chrome.tabs.get(tab.openerTabId);
  return !opener.incognito && readingUrl(opener.url);
}

export function mountReadingHistory(root, saved, initialOpener) {
  // Chrome keeps openerTabId across reloads. Apply popup focus only on
  // a new navigation, so reloading the shelf keeps its selected view.
  const reload = performance.getEntriesByType("navigation")[0]?.type === "reload";
  const updatesRoute = location.hash === "#history-updates";
  if (updatesRoute) history.replaceState(null, "", "#history");
  let filter = updatesRoute ? "updates" : saved?.filter;
  let collectionKeys;
  let opening = updatesRoute || saved || reload ? null : (initialOpener ?? openingChapter().catch(() => null));
  document.documentElement.lang = uiLang();
  document.title = `Yomichi - ${t("readingHistory")}`;
  const formatter = new Intl.DateTimeFormat(uiLang() === "id" ? "id-ID" : "en-US", {
    dateStyle: "medium", timeStyle: "short",
  });
  function readTime(row) {
    const date = new Date(row.lastReadAt);
    return Number.isFinite(date.getTime()) ? el("time", { dateTime: date.toISOString() }, formatter.format(date)) : null;
  }
  let identity, snapshot, decisionKey, pendingUndo;
  let undoKey;
  const filters = saved?.filters ?? new Map();
  const rowElements = new Map();
  const detailLoads = new WeakMap();
  let revision = 0;
  const expanded = saved?.expanded ?? new Set();
  let visible = saved?.visible ?? PAGE_SIZE;

  let shelfMode = saved?.shelfMode ?? (localStorage.getItem("yomichi.historyView") !== "history");
  if (filter) shelfMode = true;
  function switchView(next, group, selection) {
    if (next) shelf.leave();
    else shelf.reset();
    filter = selection;
    shelfMode = next;
    localStorage.setItem("yomichi.historyView", next ? "continue" : "history");
    visible = PAGE_SIZE;
    const key = group?.sources[0].key;
    if (key) expanded.add(key);
    renderList(key);
    if (key) {
      focusSeries(key);
      rowElements.get(key)?.scrollIntoView({ block: "nearest" });
    }
  }
  const modes = el("div", { className: "history-modes", hidden: true, role: "group",
    "aria-label": t("readingHistory") }, [true, false].map(next => el("button", {
    type: "button", className: next ? "show-continue" : "show-history", onclick: () => switchView(next),
  }, t(next ? "shelfTitle" : "shelfAll"))));
  for (const key of ["watched", "updates"]) modes.append(el("button", {
    type: "button", className: "show-" + key, onclick: () => switchView(true, null, key),
  }, t(key === "watched" ? "watchWatched" : "watchUpdates")));
  const counts = {};
  for (const key of ["watched", "updates"]) {
    counts[key] = el("span", { className: "shelf-count", "aria-hidden": "true" });
    modes.querySelector(".show-" + key).append(counts[key]);
  }
  const layout = el("div", { className: "shelf-layout", role: "group", "aria-label": t("shelfLayout") },
    ["list", "grid"].map(mode => el("button", { type: "button", "data-mode": mode, onclick: event => {
      shelf.close();
      setLayout(mode);
      event.currentTarget.focus();
      localStorage.setItem("yomichi.shelfLayout", mode);
    } }, [svgIcon(ICON[mode]), t(mode === "list" ? "shelfList" : "shelfGrid")])));
  const findButton = el("button", { className: "find-covers", type: "button", hidden: true,
    "aria-haspopup": "dialog" }, t("shelfFindCovers"));
  function setLayout(mode) {
    modes.dataset.layout = mode;
    body.dataset.layout = mode;
    for (const button of layout.children) button.setAttribute("aria-pressed", String(mode === button.dataset.mode));
  }
  modes.append(findButton, layout);
  const stats = el("p", { className: "history-stats" }, t("historySavedHere"));
  const announcement = el("span", { className: "history-announcement", role: "status", "aria-atomic": "true" });
  let announceTimer;
  function announce(text, delay = 0) {
    clearTimeout(announceTimer);
    if (text === announcement.textContent) return;
    announceTimer = setTimeout(() => { announcement.textContent = text; }, delay);
  }
  const search = el("input", {
    className: "lib-search-input", type: "search", value: saved?.search || "", placeholder: t("historySearch"),
    "aria-label": t("historySearch"), oninput: () => {
      if (!pendingUndo) status.replaceChildren();
      visible = PAGE_SIZE;
      shelf.leave();
      renderList();
    },
  });
  const searchBox = el("div", { role: "search", className: "search-wrap", hidden: true }, [
    svgIcon(ICON.search, "search-ico"), search,
  ]);
  const status = el("div", { className: "history-status", role: "status" });
  const warning = el("div", { className: "history-warning", role: "alert", hidden: true }, [
    el("span", {}, t("historySaveWarning")),
    el("button", { type: "button", onclick: () => {
      warning.hidden = true;
      void chrome.storage.session.remove(YOMICHI_SAVE_FAILURE).catch(() => {});
    } }, t("historyDismiss")),
  ]);
  const body = el("div", { className: "history-body" }, t("historyLoading"));
  const heading = el("h1", { tabIndex: -1 }, t("readingHistory"));
  const artwork = createSumi("reading");
  const notices = noticeSettings();
  const shell = el("div", { className: "lib-shell library-home history-shell" }, [
    el("header", { className: "lib-header" }, [
      el("div", { className: "lib-header-inner" }, [
        el("div", { className: "lib-brand" }, [createEmblem(), el("span", { className: "lib-title" }, "Yomichi")]),
        el("div", { className: "history-links" }, [
          el("a", { className: "history-library", href: "reader.html" }, [svgIcon(ICON.book), t("offlineLibrary")]),
          notices,
        ]),
      ]),
    ]),
    el("main", { className: "lib-main history-main" }, [
      warning,
      el("div", { className: "history-tools" }, [
        artwork, el("div", { className: "history-heading" }, [heading, stats]), searchBox,
      ]),
      modes, status, announcement, body,
    ]),
  ]);

  setLayout(localStorage.getItem("yomichi.shelfLayout") === "grid" ? "grid" : "list");
  const shelf = createShelf({ shell, body, status, findButton, refresh, finish, readTime, manage, openMatches,
    hasCover: key => collectionKeys.covers.has(key), showAll: group => switchView(false, group) });

  function updateCounts() {
    for (const key of ["watched", "updates"]) {
      const groups = new Set();
      for (const source of collectionKeys[key]) {
        const group = identity.groupFor(source);
        if (group) groups.add(group);
      }
      const count = counts[key];
      if (count.textContent === String(groups.size)) continue;
      if (key === "updates" && count.textContent && !search.value && filter !== "updates")
        announce(t("watchUpdates") + " · " + groups.size);
      count.textContent = String(groups.size);
      count.parentElement.setAttribute("aria-description", groups.size + " " + t("historySeries"));
    }
  }

  function focusSeries(key) {
    const group = identity?.groupFor(key);
    const row = group && rowElements.get(group.sources[0].key);
    (row?.querySelector(".history-series") || heading).focus({ preventScroll: true });
  }

  async function finish(message, key, undo, restored = false) {
    if (!shell.isConnected) return;
    const coverChanged = message === "shelfCoverSaved" || message === "shelfCoverRemoved" || message === "shelfCoverPartial";
    if (coverChanged) shelf.invalidateCovers(key);
    if (!restored) notifyHistoryChanged(coverChanged ? "cover" : null);
    pendingUndo = undo;
    undoKey = key;
    status.replaceChildren(el("span", {}, t(message)));
    let button;
    if (undo) {
      button = el("button", {
        type: "button", className: "history-text-button history-undo",
        onclick: async () => {
          button.disabled = true;
          try {
            await undo();
          } catch (error) {
            if (pendingUndo !== undo) return;
            if (error.name === "YomichiStalePreview") return finish("historyStale", key);
            status.firstElementChild.textContent = t("historyUndoFailed");
            button.disabled = false;
            button.focus();
            return;
          }
          if (pendingUndo === undo) await finish("historyUndone", key);
        },
      }, t("historyUndo"));
      status.append(button);
    }
    await refresh();
    if (!shell.isConnected) return;
    if (button?.isConnected) button.focus();
    else if (!shelfMode) focusSeries(key);
  }

  async function manage(group) {
    const current = snapshot;
    const work = group?.workId ? snapshot.works.find(item => item.workId === group.workId) : null;
    try {
      // Materialize the exact keys the user is about to confirm, never just
      // the currently rendered page. Deletion rechecks them in its transaction.
      const sources = group ? await readSourceChapters(group.sources) :
        summarizeReadingSources(await listReadingHistory());
      if (current !== snapshot || !shell.isConnected || shell.querySelector("dialog[open]")) return;
      if (!sources.length) return refresh();
      confirmHistoryChange(shell, sources, work, finish, !group);
    } catch (error) {
      if (error.name === "YomichiStalePreview") return finish("historyStale", group?.sources[0].key);
      status.textContent = t("historyLoadFailed");
    }
  }

  function connect(group, suggested) {
    const key = group.sources[0].key;
    showLinkDialog({
      shell, identity, snapshot, origin: group, chapterDetails, readTime,
      suggestions: suggested ? identity.candidatesFor(key) : undefined,
      finish: (message, undo) => finish(message, key, undo),
    });
  }

  async function loadDetails(details, group) {
    details.textContent = t("historyLoading");
    try {
      const sources = await readSourceChapters(group.sources);
      if (!details.isConnected) return;
      details.replaceChildren();
      const chapters = sources.flatMap(source => source.chapters).sort(compareReadingVisits);
      renderDetails(details, { ...group, chapters });
    } catch (error) {
      if (!details.isConnected) return;
      if (error.name === "YomichiStalePreview") return refresh();
      details.replaceChildren(t("historyLoadFailed"), el("button", { type: "button", className: "history-text-button",
        onclick: () => loadDetails(details, group) }, t("historyRetry")));
    }
  }

  async function openMatches(group, button) {
    const current = snapshot;
    button.disabled = true;
    try {
      const work = current.works.find(item => item.workId === group.workId);
      const matches = await readWorkMatches(work);
      if (button.isConnected && current === snapshot && !shell.querySelector("dialog[open]")) {
        showMatches(shell, group, { ...current, matches }, finish);
      }
    } catch (error) {
      if (error.name === "YomichiStalePreview") return finish("historyStale", group.sources[0].key);
      status.textContent = t("historyLoadFailed");
    } finally {
      button.disabled = false;
    }
  }

  function reloadPositions() {
    decisionKey = null;
    void refresh();
  }

  function renderDetails(details, group) {
    const linked = !!group.workId;
    const key = group.sources[0].key;
    const hosts = new Map(group.sources.map(source => [source.key, source.host]));
    const list = el("ol", { className: "history-chapters", "aria-label": group.title });
    function showChapters(host) {
      const rows = host ? group.chapters.filter(row => hosts.get(row.sourceSeriesKey) === host) : group.chapters;
      const chapterItem = row => {
        const chapter = chapterDetails(row);
        return el("li", {}, [
          el("div", { className: "history-visit" }, [
            chapterLink(row.title, chapter, true),
            chapter.href ? historyPosition(row, true, reloadPositions) : null,
            chapter.href ? el("button", { type: "button", className: "history-text-button history-primary",
              onclick: async () => {
                try {
                  const [item] = await readShelf([group]);
                  await selectPrimary(item, row);
                  await finish("shelfSelected", key);
                } catch { await finish("historyStale", key); }
              } }, t("shelfPrimary")) : null,
            chapter.href ? el("button", { type: "button", className: "history-text-button history-next",
              "aria-label": [t("resumeStart"), chapter.name, hosts.get(row.sourceSeriesKey)].join(" · "),
              onclick: () => findNext(shell, row, finish, group.sources) }, t("resumeStart")) : null,
          ]),
          linked ? el("span", { className: "history-source" }, hosts.get(row.sourceSeriesKey)) : null,
          readTime(row),
        ]);
      };
      list.replaceChildren();
      details.querySelector(".history-load-more")?.remove();
      const more = appendPage(list, rows, chapterItem);
      if (more) list.after(more);
    }
    if (linked) {
      const sites = [...new Set(hosts.values())];
      const selector = el("select", {
        className: "history-filter", "aria-label": t("historyFilterSite"),
        onchange: () => {
          filters.set(key, selector.value);
          showChapters(selector.value);
        },
      }, [
        el("option", { value: "" }, t("historyAllSites")),
        ...sites.map(host => el("option", { value: host }, host)),
      ]);
      if (sites.includes(filters.get(key))) selector.value = filters.get(key);
      details.append(el("div", { className: "history-detail-tools" }, [
        selector, el("button", { type: "button", className: "history-text-button history-match",
          onclick: event => openMatches(group, event.currentTarget) }, t("matchChapters")), el("button", {
          className: "history-text-button history-manage", type: "button", onclick: () => manage(group),
        }, [svgIcon(ICON.edit), t("historyManage")]),
      ]));
      details.append(list);
      showChapters(selector.value);
    } else {
      details.append(list);
      showChapters("");
    }
  }

  function seriesItem(group, index) {
    const { sources, title, latest } = group;
    const key = sources[0].key;
    const linked = !!group.workId;
    const latestHost = sources.find(source => source.key === latest.sourceSeriesKey).host;
    const siteCount = new Set(sources.map(source => source.host)).size;
    const siteLabel = siteCount > 1 ? t("historySites").replace("{n}", siteCount) : latestHost;
    const total = sources.reduce((sum, source) => sum + source.count, 0);
    const count = linked ? t("historyEntries").replace("{n}", total) : chapterCountLabel(total);
    const chapter = chapterDetails(latest);
    const name = title + " · " + siteLabel;
    const details = el("div", { id: "history-chapters-" + index, className: "history-details" });
    function toggle(open) {
      disclosure.setAttribute("aria-expanded", String(open));
      details.hidden = !open;
      if (open && !details.hasChildNodes()) detailLoads.set(details, loadDetails(details, group));
      for (const source of sources) {
        if (open) expanded.add(source.key);
        else expanded.delete(source.key);
      }
    }
    const disclosure = el("button", {
      type: "button", className: "history-series", "aria-controls": details.id,
      "aria-label": [t("readerViewChapters"), name, count].join(" · "),
      onclick: () => toggle(details.hidden),
    }, [
      svgIcon(ICON.next),
      el("span", { className: "history-info" }, [
        el("strong", { dir: "auto" }, title),
        el("span", { className: "history-source" }, [siteLabel, " · ", count]),
      ]),
    ]);
    toggle(sources.some(source => expanded.has(source.key)));
    const review = identity.hasCandidatesFor(key) ? el("button", {
      type: "button", className: "history-review history-text-button",
      "aria-label": t("historyReview") + " · " + name,
      onclick: () => connect(group, true),
    }, [svgIcon(ICON.link), t("historyReview")]) : null;
    const row = el("li", { className: "history-item" }, [
      el("div", { className: "history-row" }, [
        el("div", { className: "history-title-cell" }, [disclosure, review]),
        el("div", { className: "history-info history-latest" }, [
          el("strong", {}, chapter.name),
          chapter.href ? historyPosition(latest, false, reloadPositions) : null,
          el("span", { className: "history-source" }, [linked ? latestHost + " · " : "", readTime(latest)]),
        ]),
        el("div", { className: "history-actions" }, [
          chapterLink(title, chapter),
          ...seriesActions(name, linked, () => connect(group, false), () => manage(group)),
        ]),
      ]),
      details,
    ]);
    rowElements.set(key, row);
    return row;
  }

  function appendPage(list, items, render, limit = PAGE_SIZE, onMore) {
    const append = (from, end) => list.append(...items.slice(from, end).map((item, i) => render(item, from + i)));
    append(0, limit);
    if (items.length <= limit) return null;
    const more = el("button", { type: "button", className: "history-text-button history-load-more",
      onclick: () => {
        const start = list.childElementCount;
        append(start, start + PAGE_SIZE);
        onMore?.(list.childElementCount);
        if (list.childElementCount === items.length) more.remove();
        list.children[start].querySelector("button, a")?.focus({ preventScroll: true });
      },
    }, t("resumeMore"));
    return more;
  }

  function renderList(focusKey, initialRows) {
    shelf.cancel();
    const title = t(!shelfMode ? "readingHistory" : filter === "watched" ? "watchWatched" :
      filter === "updates" ? "watchUpdates" : "shelfTitle");
    const changedSection = heading.textContent !== title;
    if (changedSection) heading.textContent = title;
    modes.hidden = false;
    layout.hidden = !shelfMode;
    modes.children[0].setAttribute("aria-pressed", String(shelfMode && !filter));
    modes.children[2].setAttribute("aria-pressed", String(filter === "watched"));
    modes.children[3].setAttribute("aria-pressed", String(filter === "updates"));
    modes.children[1].setAttribute("aria-pressed", String(!shelfMode));
    rowElements.clear();
    const query = normalizeReadingTitle(search.value);
    const matches = identity.groups.filter(group => matchesHistoryQuery(group, query) &&
      (!filter || group.sources.some(s => collectionKeys[filter].has(s.key))));
    const total = query ? t("shelfResults").replace("{n}", matches.length) :
      matches.length + " " + t("historySeries").toLowerCase();
    const summary = total + " · " + t("historySavedHere");
    if (changedSection || stats.textContent !== summary) {
      stats.textContent = summary;
      announce(title + " · " + total, query ? 250 : 0);
    }
    if (!matches.length) {
      const hadFocus = body.contains(document.activeElement);
      shelf.reset();
      body.replaceChildren(el("div", { className: "history-message" }, [
        el("p", {}, t(query ? "historyNoMatch" : filter === "watched" || !collectionKeys.watched.size ?
          "shelfNoWatches" : "shelfNoUpdates")),
        query ? el("button", { className: "btn", type: "button", onclick: () => {
          search.value = "";
          visible = PAGE_SIZE;
          renderList();
          search.focus();
        } }, t("historyReset")) : el("button", { className: "btn", type: "button", onclick: () => {
          switchView(true);
          modes.firstChild.focus();
        } }, t("shelfReturn")),
      ]));
      if (hadFocus) body.querySelector("button").focus();
      return;
    }
    if (shelfMode) {
      return shelf.render(matches, visible, () => {
        visible += PAGE_SIZE;
        renderList();
      }, initialRows);
    }
    const header = el("div", { className: "history-row history-head" }, [
      el("span", {}, t("historySeries")), el("span", {}, t("historyLastRead")),
      el("button", { type: "button", className: "history-clear", hidden: !!query, onclick: () => manage(null) },
        [svgIcon(ICON.trash), t("historyClear")]),
    ]);
    if (focusKey) visible = Math.max(visible, matches.indexOf(identity.groupFor(focusKey)) + 1);
    const list = el("ol", { className: "history-list" });
    const more = appendPage(list, matches, seriesItem, visible, count => { visible = count; });
    body.replaceChildren(el("div", { className: "history-sheet" }, [header, list, more]));
  }

  async function refresh() {
    const seq = ++revision;
    body.setAttribute("aria-busy", "true");
    try {
      const target = await opening;
      const chapter = target?.choose ?? target;
      const next = await readReadingSnapshot({ overview: true, chapterKey: chapter, shelfOverview: true,
        shelfLimit: !snapshot && shelfMode && !filter && !search.value ? visible : 0 });
      const { rows, works, dismissals } = next;
      if (!shell.isConnected || seq !== revision) return;
      collectionKeys = { watched: next.watched, updates: next.updates, covers: next.covers };
      opening = null;
      if (next.openingSource) {
        shelfMode = false;
        if (target?.choose) expanded.add(next.openingSource);
      }
      const decisions = JSON.stringify([works, dismissals]);
      if (decisionKey === decisions && snapshot.rows.length === rows.length && rows.every((row, i) =>
        row.chapterKey === snapshot.rows[i].chapterKey && row.lastReadAt === snapshot.rows[i].lastReadAt &&
        next.counts.get(row.sourceSeriesKey) === snapshot.counts.get(row.sourceSeriesKey))) {
        updateCounts();
        if (shelfMode && rows.length) await renderList();
        else refreshPositions(shell);
        return;
      }

      const active = document.activeElement;
      const focused = active.closest(".history-item");
      const focusKey = focused && [...rowElements].find(([, row]) => row === focused)?.[0];
      snapshot = next;
      decisionKey = decisions;
      identity = next.identity ?? buildReadingIdentity(rows, snapshot);
      updateCounts();
      for (const group of identity.groups) {
        for (const source of group.sources) source.count = next.counts.get(source.key);
      }
      searchBox.hidden = !identity.groups.length;
      for (const key of expanded) if (!identity.groupFor(key)) expanded.delete(key);
      for (const key of filters.keys()) if (!identity.groupFor(key)) filters.delete(key);
      if (identity.groups.length) {
        const initialRows = next.shelf;
        delete next.shelf;
        delete next.identity;
        await renderList(next.openingSource || focusKey, initialRows);
        if (!shell.isConnected || seq !== revision) return;
        if (chapter && active === document.body) {
          const group = identity.groupFor(next.openingSource);
          const row = group && rowElements.get(group.sources[0].key);
          const review = !group?.workId && row?.querySelector(".history-review");
          (review || row?.querySelector(".history-series"))?.focus();
        }
        if (focusKey) {
          const group = identity.groupFor(focusKey);
          const row = group && rowElements.get(group.sources[0].key);
          const loading = row && detailLoads.get(row.querySelector(".history-details"));
          if (loading) {
            await loading;
            // A second notification can see the same snapshot and keep this row
            // while its details load. Restore focus only if the row survived
            // and the user has not moved to another control.
            if (!row.isConnected || document.activeElement !== document.body) return;
          }
          const target = row && [...row.querySelectorAll("a,button,select")].find(node =>
            node.className === active.className && node.href === active.href && node.getClientRects().length);
          if (target) target.focus({ preventScroll: true });
          else focusSeries(focusKey);
        }
        return;
      }
      shelf.cancel();
      const hadFocus = body.contains(document.activeElement);
      shelf.reset();
      heading.textContent = t("readingHistory");
      const focusedNavigation = modes.contains(document.activeElement) || searchBox.contains(document.activeElement);
      modes.hidden = true;
      rowElements.clear();
      search.value = "";
      stats.textContent = t("historySavedHere");
      announce(t("historyEmpty"));
      body.replaceChildren(el("section", { className: "library-welcome history-empty" }, [
        el("div", { className: "welcome-hero" }, [
          el("h2", {}, t("historyEmpty")), el("p", {}, t("historyEmptyHint")), createBrowseLink(), createSumi("scan"),
        ]),
      ]));
      if (hadFocus || focusedNavigation) heading.focus();
    } catch (failure) {
      if (!shell.isConnected || seq !== revision) return;
      shelf.cancel();
      shelf.reset();
      modes.hidden = true;
      decisionKey = null;
      searchBox.hidden = true;
      body.replaceChildren(el("div", { className: "history-message" }, [
        el("p", { role: "alert" },
          t(failure.name === "YomichiUpgradeBlocked" ? "historyUpgradeBlocked" : "historyLoadFailed")),
        el("button", { type: "button", className: "btn", onclick: refresh }, [svgIcon(ICON.refresh), t("historyRetry")]),
      ]));
    } finally {
      if (seq === revision) body.removeAttribute("aria-busy");
    }
  }

  function onFailure(changes, area) {
    if (area === "local" && shelfMode && (changes[PREFERENCE_KEY.SITE_FEATURES] ||
        changes[PREFERENCE_KEY.CUSTOM_SITES])) void refresh();
    if (area === "session" && changes[YOMICHI_SAVE_FAILURE]) {
      warning.hidden = !changes[YOMICHI_SAVE_FAILURE].newValue;
    }
  }
  function closeMenu() {
    shell.querySelector(".history-menu:popover-open")?.hidePopover();
  }
  const updates = new BroadcastChannel(YOMICHI_HISTORY_CHANGED);
  const revoke = () => { if (shelfMode) void refresh(); };
  chrome.permissions.onAdded.addListener(revoke);
  chrome.permissions.onRemoved.addListener(revoke);
  updates.onmessage = ({ data }) => {
    if (data === "cover" && collectionKeys) shelf.invalidateCovers();
    if (!document.hidden) void refresh();
  };
  function dismissNotices(event) {
    if (!notices.open) return;
    if (event.type === "keydown") {
      if (event.key !== "Escape") return;
      event.preventDefault();
      notices.querySelector("summary").focus();
    } else if (notices.contains(event.target)) return;
    notices.open = false;
  }
  document.addEventListener("pointerdown", dismissNotices);
  document.addEventListener("keydown", dismissNotices);
  root.replaceChildren(shell);
  window.addEventListener("resize", closeMenu);
  chrome.storage.onChanged.addListener(onFailure);
  void chrome.storage.session.get(YOMICHI_SAVE_FAILURE).then(values => {
    warning.hidden = !values[YOMICHI_SAVE_FAILURE];
  }).catch(() => {});
  if (saved?.undo) void finish("historyLinked", saved.key, saved.undo, true);
  else void refresh();
  return {
    refresh,
    viewState: () => ({ filter, shelfMode, search: search.value, expanded, filters, visible, undo: pendingUndo, key: undoKey }),
    destroy() {
      clearTimeout(announceTimer);
      shelf.cancel();
      shelf.reset();
      document.removeEventListener("pointerdown", dismissNotices);
      document.removeEventListener("keydown", dismissNotices);
      updates.close();
      chrome.permissions.onAdded.removeListener(revoke);
      chrome.permissions.onRemoved.removeListener(revoke);
      shell.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
      window.removeEventListener("resize", closeMenu);
      chrome.storage.onChanged.removeListener(onFailure);
      shell.remove();
    },
  };
}
