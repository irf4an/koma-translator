import { findCovers } from "./history-cover-search.js";
import { coverControls, coverInitials } from "./history-covers.js";
import { createFocus } from "./history-focus.js";
import { t } from "../shared/i18n.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { RESULT_AGE, chooseContinuation, sameResult, validVisit } from "../shared/yomichi-continue.js";
import { readShelf, selectPrimary } from "../shared/yomichi-continue-db.js";
import { visitEnd } from "../shared/yomichi-matches.js";
import { markSeen } from "../shared/yomichi-watch-db.js";
import { checkingSource, watchControls } from "./history-watch.js";
import { openAt } from "./history-position.js";
import { findNext } from "./history-resume.js";
import { el, ICON, svgIcon } from "./ui.js";

const keyFor = group => group.workId || group.sources[0].key;
const host = row => row.sourceSeriesKey.split("|")[0];
function label(row) {
  const end = visitEnd(row);
  return [host(row), row.chapterLabel, end?.language?.toUpperCase(), end?.edition].filter(Boolean).join(" · ");
}
const endSites = new Set(["mangafire.to", "webtoons.com"]);

async function loadPermissions(groups) {
  const hosts = new Set(groups.flatMap(group => group.sources.map(s => s.host)));
  const [settings, access] = await Promise.all([
    chrome.storage.local.get([PREFERENCE_KEY.SITE_FEATURES, PREFERENCE_KEY.CUSTOM_SITES,
      ...[...endSites].map(name => "yomichi.end." + name)]),
    Promise.all([...hosts].map(async name => [name, await hasSiteAccess(name)])),
  ]);
  const grants = new Map(access);
  return group => ({
    settings,
    enabled: new Set(group.sources.filter(s => resolveSiteFeatures(s.host, settings,
      grants.get(s.host)).yomichi).map(s => s.key)),
  });
}

async function load(groups, verify = false, initialRows) {
  const [rows, permissions] = await Promise.all([initialRows ?? readShelf(groups, verify), loadPermissions(groups)]);
  return rows.map(item => {
    const { enabled, settings } = permissions(item.group);
    const decision = chooseContinuation(item.members, item.group.workId, item.matches, enabled, Date.now());
    return { ...item, decision, settings, enabled };
  });
}

export function createShelf({ shell, body, status, refresh, finish, readTime, showAll, openMatches, manage, hasCover, findButton }) {
  const focus = createFocus(shell, body);
  let version = 0, expiry;
  let rendered = new Map();
  let settingsKey;
  let missing = [];
  findButton.onclick = () => findCovers(shell, missing, finish);
  function updateMissing(sources) {
    missing = sources;
    findButton.hidden = !sources.length;
  }
  function reset() {
    rendered.clear();
    updateMissing([]);
    focus.reset();
  }
  // Limit reuse to the current page. Actions close over the original data,
  // including authorization, saved matches and the watch check in flight.
  function reconcile(items) {
    const settings = JSON.stringify(items[0]?.settings);
    if (settingsKey !== settings) rendered.clear();
    settingsKey = settings;
    const next = new Map();
    const sources = [];
    const cards = items.map(item => {
      const { group, members, decision, enabled } = item;
      const key = keyFor(group);
      const old = rendered.get(key);
      const source = decision.row?.sourceSeriesKey;
      // Borrow only from a confirmed group. No blobs move when a group is split.
      const covered = source && (hasCover(source) ? source :
        group.workId && group.sources.find(s => hasCover(s.key))?.key);
      if (source && !covered) sources.push(group.sources.find(s => s.key === source));
      const signature = JSON.stringify([group, members, decision.action, decision.hint, [...enabled],
        group.sources.map(s => checkingSource(s.key)), covered]);
      const entry = old?.signature === signature ? old : { signature, source, covered, card: card(item, covered) };
      next.set(key, entry);
      return entry.card;
    });
    updateMissing(sources);
    rendered = next;
    return cards;
  }
  function cancel() {
    version++;
    clearTimeout(expiry);
  }
  function report(key) { status.textContent = t(key); }
  function action(text, handler, className = "history-text-button") {
    return el("button", { className, type: "button", onclick: async event => {
      const button = event.currentTarget;
      if (button.getAttribute("aria-disabled") === "true") return;
      button.setAttribute("aria-disabled", "true");
      try { await handler(button); }
      catch { report("historyStale"); await refresh(); }
      finally { button.removeAttribute("aria-disabled"); }
    } }, text);
  }
  function card(item, displayKey) {
    const { group, members, decision, enabled, settings } = item;
    const { row, position, hint, alternate } = decision;
    const id = keyFor(group);
    const endpoint = row && visitEnd(row);
    const source = row && [host(row), endpoint?.language?.toUpperCase(), endpoint?.edition]
      .filter(Boolean).join(" · ");
    const tile = el("li", { className: "continue-card", "data-shelf-key": id });
    const title = group.title;
    const monogram = coverInitials(title);
    const coverSource = group.sources.find(s => s.key === row?.sourceSeriesKey);
    const covered = coverSource && hasCover(coverSource.key);
    const art = () => el("span", { className: "shelf-art", "aria-hidden": "true",
      "data-cover": displayKey || null,
      "data-tint": [...title].reduce((n, ch) => n + ch.codePointAt(0), 0) % 4 }, [
      el("span", {}, monogram), el("span", { className: "cover-title", dir: "auto" }, title),
    ]);
    const open = selector => focus.open(tile, build, selector);
    const toggle = el("button", { type: "button", className: "continue-title", "aria-expanded": "false",
      onclick: () => row ? open(".continue-title") : showAll(group) }, [
      art(), el("span", { className: "shelf-identity" }, [
        el("strong", {}, title), el("span", {}, source || t("shelfHistory")),
      ]),
    ]);
    tile.append(toggle);
    if (!row) return { tile };
    const check = async (afterDiscovery = false) => {
      const [fresh] = await load([group], true);
      const result = fresh.decision;
      return result.row?.chapterKey === row.chapterKey && result.action === decision.action &&
        result.position?.revision === position?.revision &&
        (!hint || sameResult(hint, result.hint)) &&
        (afterDiscovery || members.every((m, i) => m.state.revision === fresh.members[i].state.revision));
    };
    function discover(target, cached, sourceKey) {
      findNext(shell, target, finish, group.sources, { sourceKey, hint: cached, refresh, current: () => check(true) });
    }
    const progress = position?.reachedEnd ? t("shelfEnd") : position?.page ?
      t("positionPage") + " " + position.page + (position.total ? "/" + position.total : "") :
      position ? t("positionSaved") : t("shelfOpened");
    const texts = {
      choose: t("shelfChoose"), open: t("historyOpen"),
      resume: position?.page ? t("shelfResumePage") + " " + position.page : t("positionResume"),
      find: t("resumeStart"), check: t("resumeRetry"), next: t("resumeNext") + " " + hint?.next?.label,
    };
    const primary = action(texts[decision.action], async () => {
      if (decision.action === "choose") return open(".continue-primary");
      if (!await check()) { report("historyStale"); await refresh(); return; }
      if (decision.action === "open" || decision.action === "resume") {
        await openAt(row.chapterKey, decision.action === "resume" ? "manual" : "start");
      } else discover(row, hint);
    }, "history-open continue-primary");
    primary.dataset.action = decision.action;
    primary.setAttribute("aria-label", [texts[decision.action], title, label(row), progress, hint?.next && hint.sourceKey.split("|")[0]].filter(Boolean).join(" · "));
    if (decision.action !== "choose") primary.append(svgIcon(ICON.arrow));
    const context = el("div", { className: "shelf-context" });
    const info = el("div", { className: "continue-info" }, [
      el("strong", {}, row.chapterLabel), el("span", {}, decision.action === "choose" ?
        t("shelfPositions") + " · " + members.length : progress),
    ]);
    if (position?.page && position.total) context.append(el("progress", {
      max: position.total, value: position.page, "aria-label": progress,
    }));
    if (alternate && decision.action !== "choose") context.append(action(
      t("shelfOther") + " · " + label(alternate), async () => {
        if (!await check()) { report("historyStale"); await refresh(); return; }
        await openAt(alternate.chapterKey, "manual");
      }, "history-text-button continue-alternate"));
    if (hint?.next && decision.action !== "next") context.append(action(
      t("resumeNext") + " " + hint.next.label, async () => {
        if (!await check()) { report("historyStale"); await refresh(); return; }
        discover(row, hint);
      }, "history-text-button continue-next"));
    if (decision.fallback) context.append(el("strong", {}, t("watchFallback") + " · " + hint.sourceKey.split("|")[0]));
    if (hint) context.append(el("span", {}, [
      (hint.next ? t("shelfChecked") : t("shelfLatest")) + " · " + hint.sourceKey.split("|")[0] + " · ",
      readTime({ lastReadAt: hint.checkedAt }),
    ]));
    for (const { watch } of members) {
      if (!watch || (!watch.failure && enabled.has(watch.sourceKey))) continue;
      const selector = '[data-control="' + CSS.escape(watch.sourceKey) + '"]';
      const problem = enabled.has(watch.sourceKey) ? "watchProblem" : "watchAccess";
      const fix = action(t(problem) + " · " + watch.sourceKey.split("|")[0], button => {
        if (tile.contains(button)) open(selector);
        const select = shell.querySelector(".watch-controls select");
        select.value = watch.sourceKey;
        select.dispatchEvent(new Event("change"));
        select.focus();
      }, "history-text-button shelf-problem");
      fix.dataset.control = watch.sourceKey;
      context.append(fix);
    }
    const update = members.find(m => m.watch?.unseen)?.watch;
    if (update) {
      toggle.append(el("span", { className: "cover-release", "aria-hidden": "true" }, update.releaseLabel || t("watchUpdates")));
      context.prepend(el("strong", { className: "watch-badge" }, update.releaseLabel ? t("watchRelease") + " · " + update.releaseLabel + " · " + update.sourceKey.split("|")[0] : t("watchUpdates")));
      context.append(action(t("watchSeen"), async () => {
        await markSeen(update);
        await refresh();
      }));
    }
    for (const button of context.querySelectorAll("button")) {
      if (button.classList.contains("shelf-problem")) continue;
      const scope = button.classList.contains("continue-alternate") ? label(alternate) :
        button.classList.contains("continue-next") ? hint.sourceKey.split("|")[0] :
        [update?.sourceKey.split("|")[0], update?.releaseLabel].filter(Boolean).join(" · ");
      if (scope) button.setAttribute("aria-description", scope);
    }
    function releaseActions() {
      if (!update) return null;
      const extra = el("div", { className: "focus-release" });
      if (!hint || hint.sourceKey !== update.sourceKey)
        extra.append(action(t("resumeStart") + " · " + update.sourceKey.split("|")[0], () => discover(row, null, update.sourceKey)));
      if (decision.action !== "choose") for (const source of group.sources) {
        if (source.key === update.sourceKey || source.key === hint?.sourceKey || !item.enabled.has(source.key)) continue;
        extra.append(action(t("watchCheckSite") + " " + source.host, async () => {
          if (!await check()) return refresh();
          discover(row, null, source.key);
        }));
      }
      for (const button of extra.querySelectorAll("button"))
        button.setAttribute("aria-label", button.textContent + " · " + row.chapterLabel);
      return extra;
    }
    const more = el("button", { type: "button", className: "shelf-more",
      "aria-label": t("shelfDetails") + " · " + title, onclick: () => open(".shelf-more") }, svgIcon(ICON.next));
    const actions = el("div", { className: "shelf-actions" }, [primary, more]);
    info.append(context);
    tile.append(info, readTime(group.latest), actions);
    function build() {
      const choosing = decision.action === "choose";
      const details = el("div", { className: "focus-positions" }, [
        el("h3", {}, t(choosing ? "shelfChoose" : "shelfPositions")),
        choosing ? el("p", {}, t("shelfKeep")) : null,
      ]);
      const controls = el("div", { className: "focus-tools" });
      const positions = members.flatMap(m => [m.row, m.alternate].filter(validVisit));
      positions.sort((a, b) => Number(b.chapterKey === row.chapterKey) - Number(a.chapterKey === row.chapterKey));
      for (const candidate of positions) {
        const pick = decision.action === "choose" || candidate.chapterKey !== row.chapterKey;
        const choice = el("div", { className: "continue-choice", "data-chapter": candidate.chapterKey }, [
          action(label(candidate), async () => {
            if (!await check()) { report("historyStale"); await refresh(); return; }
            await openAt(candidate.chapterKey, "manual");
          }),
          pick ? action(t("shelfPrimary"), async () => {
            await selectPrimary(item, candidate);
            await finish("shelfSelected", candidate.sourceSeriesKey);
          }, "history-text-button continue-select") : el("strong", {}, t("shelfMain")),
          action(t("resumeStart"), () => discover(candidate)),
        ]);
        for (const button of choice.querySelectorAll("button")) {
          if (button !== choice.firstChild)
            button.setAttribute("aria-label", button.textContent + " · " + label(candidate));
        }
        if (choosing) choice.querySelector(".continue-select").dataset.choice = "true";
        details.append(choice);
      }
      const sites = new Set(group.sources.filter(s => enabled.has(s.key) && endSites.has(s.host)).map(s => s.host));
      for (const site of sites) {
        const key = "yomichi.end." + site;
        const box = el("input", { type: "checkbox", checked: settings[key] === true, onchange: async () => {
          try {
            await chrome.storage.local.set({ [key]: box.checked });
            report("shelfReload");
          } catch { box.checked = !box.checked; report("historyLoadFailed"); }
        } });
        box.dataset.control = key;
        controls.append(el("label", { className: "continue-opt" }, [box, t("shelfDetect") + " · " + site]));
      }
      if (group.workId) {
        controls.append(action(t("matchChapters"), button => openMatches(group, button), "history-text-button history-match"),
          action(t("historyManage"), () => manage(group), "history-text-button history-manage"));
      }
      if (!covered) controls.append(action(t("shelfFindCovers"), () => findCovers(shell, [coverSource], finish),
        "history-text-button cover-search-one"));
      for (const element of coverControls(coverSource, covered, { action, finish, report }))
        if (element) controls.append(element);
      return [
        el("div", { className: "focus-title" }, [art(), el("div", {}, [
          el("h2", { tabIndex: -1 }, title), el("span", {}, source),
        ])]),
        el("div", { className: "focus-current" }, [
          el("span", {}, row.chapterLabel + " · " + progress), actions,
        ]), context, details, releaseActions(), watchControls(item, { action, refresh, loadPermissions, readTime }),
        el("div", { className: "focus-tools" }, [action(t("shelfHistory"), () => showAll(group), "history-text-button focus-history")]),
        el("details", { className: "focus-advanced" }, [el("summary", {}, t("shelfAdvanced")), controls]),
      ];
    }
    return { tile, build };
  }

  async function render(groups, visible, more, initialRows) {
    cancel();
    const seq = version;
    const items = [];
    try {
      for (let offset = 0; offset < Math.min(visible, groups.length); offset += 50) {
        const page = groups.slice(offset, offset + 50);
        const cached = initialRows?.length === page.length && page.every((g, i) => initialRows[i].group === g);
        items.push(...await load(page, false, cached ? initialRows : undefined));
        if (seq !== version || !shell.isConnected) return;
      }
    } catch {
      if (seq !== version || !shell.isConnected) return;
      reset();
      report("historyLoadFailed");
      body.replaceChildren(...groups.slice(0, visible).filter(g => validVisit(g.latest)).map(g =>
        action(g.title + " · " + label(g.latest), () => openAt(g.latest.chapterKey, "start"))));
      return;
    }
    focus.mount(reconcile(items), groups.length > visible ?
      action(t("resumeMore"), more, "history-text-button history-load-more") : null);
    const times = items.flatMap(item => item.decision.hint ? [item.decision.hint.checkedAt] : []);
    if (times.length) expiry = setTimeout(refresh, Math.max(1, Math.min(...times) + RESULT_AGE - Date.now()));
  }
  return { render, cancel, reset, leave: focus.leave, close: focus.close,
    invalidateCovers(source) {
      for (const [key, entry] of rendered) {
        if (source ? entry.source === source || entry.covered === source : entry.covered) rendered.delete(key);
      }
    } };
}
