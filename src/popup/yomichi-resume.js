import { MESSAGE } from "../shared/consts.js";
import { normalizeHostKey } from "../shared/sites.js";
import { readReadingSnapshot } from "../shared/yomichi-db.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { readPositions } from "../shared/yomichi-position-db.js";
import { validPosition } from "../shared/yomichi-position.js";
import { matchWork, savedPosition, saveMatch, scanEnd, visitEnd } from "../shared/yomichi-matches.js";
import { normalizeReadingTitle } from "../shared/yomichi-identity.js";
import { chooseResumeReference, resolveResume } from "../shared/yomichi-resume.js";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, style = "resume-action") {
  const node = element("button", text, style);
  node.type = "button";
  node.onclick = action;
  return node;
}

export const describe = item => [item.label, item.language?.toUpperCase(), item.edition].filter(Boolean).join(" · ");
const visit = row => row.sourceSeriesKey.split("|")[0] + " · " + row.chapterLabel;

export function chapterPicker({ items, candidate, confirm, chapterKey, t, openItem, useItem }) {
  const select = element("select");
  select.setAttribute("aria-label", t(confirm ? (chapterKey ? "matchSecond" : "resumeMatch") : "resumeOther"));
  select.add(new Option(t("resumeOther"), ""));
  for (const [index, item] of items.entries()) select.add(new Option(describe(item), String(index)));
  const selected = () => items[select.value];
  const open = button(t("resumeOpen"), () => openItem(selected()));
  const use = button(t("resumeConfirm"), () => useItem(selected()), "resume-action primary");
  select.onchange = () => {
    use.disabled = open.disabled = !selected();
    open.textContent = t("resumeOpen") + (selected() ? " " + selected().label : "");
  };
  if (candidate) select.value = String(items.findIndex(item => item.url === candidate.url));
  select.onchange();
  return confirm ? [select, use, open] : [select, open];
}

export function mountResume({ tab, body, back, current, t, close, chapterKey, onSaved, exit = close }) {
  let version = 0, snapshot, list, reference, initial;
  const origin = new URL(tab.url).origin;
  const valid = seq => current() && seq === version;
  function show(nodes, previous = close) {
    ++version;
    back.onclick = previous;
    body.replaceChildren(...nodes);
    body.scrollTop = 0;
    body.tabIndex = -1;
    body.focus({ preventScroll: true });
  }
  function error(key) {
    show([element("p", t(key), "resume-note"), button(t("resumeRetry"), load)]);
  }
  async function check(url, remember = false) {
    show([element("p", t("resumeLoading"), "resume-note")]);
    const seq = version;
    try {
      const [response, data] = await Promise.all([
        chrome.runtime.sendMessage({
          target: "background", type: MESSAGE.YOMICHI_SCAN_LIST,
          payload: { tabId: tab.id, url: tab.url, version: seq },
        }),
        readReadingSnapshot({ includeMatches: true, chapterKey }),
      ]);
      if (!valid(seq)) return;
      const active = chapterKey ? await chrome.tabs.get(tab.id) :
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      if (!valid(seq)) return;
      if (active?.id !== tab.id || active.url !== tab.url || active.incognito || active.pendingUrl ||
          response?.version !== seq || response.status === "stale") return error("resumeChanged");
      if (response.status === "incomplete") return error("resumePartial");
      if (response.status !== "scanned" || response.origin !== origin) return error("resumeFailed");
      // Request sequence is not part of the list identity.
      const destination = response;
      delete destination.version;
      if (url) {
        // Re-run the scan and the history read. A changed snapshot invalidates
        // the user's choice, including a split or reread in another window.
        if (readingUrl(url) !== url || new URL(url).origin !== origin) return error("resumeChanged");
        const item = destination.entries.find(entry => entry.url === url);
        if (!item || JSON.stringify(destination) !== JSON.stringify(list) ||
            JSON.stringify(data) !== JSON.stringify(snapshot)) return error("resumeChanged");
        if (remember) {
          const work = matchWork(data, visitEnd(reference), scanEnd(destination, item));
          await saveMatch(work, reference, item, destination);
          await onSaved();
          if (valid(seq)) load();
          return;
        }
        await chrome.tabs.create({ url, windowId: tab.windowId, openerTabId: tab.id });
        if (current()) exit();
        return;
      }
      list = destination;
      snapshot = data;
      initial = chooseResumeReference(snapshot, { ...list, chapterKey });
      if (chapterKey && !initial.reference) return error("resumeChanged");
      if (initial.reference) select(initial.reference);
      else choose();
    } catch {
      if (valid(seq)) error(remember ? "matchFailed" : "resumeFailed");
    }
  }
  function load() {
    reference = null;
    void check();
  }
  function header() {
    const host = new URL(origin).host;
    return [element("h3", list.title || host), element("p", host, "resume-site")];
  }
  function choose() {
    if (initial.reason === "empty_history") return error("resumeEmpty");
    const input = element("input");
    input.type = "search";
    input.placeholder = t("historySearch");
    input.setAttribute("aria-label", input.placeholder);
    const results = element("div", "", "resume-results");
    const suggested = new Set(initial.candidates ?? []);
    const rows = snapshot.rows.filter(row => row.chapterKey && readingUrl(row.readerUrl) === row.chapterKey &&
      normalizeHostKey(new URL(row.readerUrl).host) === row.sourceSeriesKey.split("|")[0]);
    function render() {
      const query = normalizeReadingTitle(input.value);
      const matches = rows.filter(row => normalizeReadingTitle(row.title + " " + visit(row)).includes(query));
      matches.sort((a, b) => Number(suggested.has(b)) - Number(suggested.has(a)));
      results.replaceChildren();
      let offset = 0;
      function more() {
        for (const row of matches.slice(offset, offset + 25)) {
          const option = button(row.title, () => select(row), "resume-option");
          option.append(element("span", visit(row)));
          results.append(option);
        }
        offset += 25;
        if (offset < matches.length) {
          const expand = button(t("resumeMore"), () => { expand.remove(); more(); }, "resume-text");
          results.append(expand);
        }
      }
      more();
      if (!matches.length) results.textContent = t("historyNoMatch");
    }
    input.oninput = render;
    render();
    show([...header(), element("strong", t("resumeChoose")), input, results],
      initial.reference ? () => select(initial.reference) : close);
    input.focus();
  }
  function select(row) {
    reference = row;
    position(savedPosition(snapshot, reference, list), true);
  }
  function context() {
    const info = element("div", "", "resume-reference");
    info.append(element("span", t(chapterKey ? "matchFirst" : "resumeFrom")), element("strong", reference.title),
      element("span", visit(reference)));
    if (!chapterKey) info.append(button(t("resumeChange"), choose, "resume-text"));
    return [...header(), info];
  }
  function picker(items, candidate, confirm) {
    return chapterPicker({ items, candidate, confirm, chapterKey, t,
      openItem: item => check(item.url), useItem: item => position(item) });
  }
  function position(confirmed, stored = false) {
    const result = resolveResume({ ...list, reference, confirmedUrl: confirmed?.url,
      language: confirmed?.language, edition: confirmed?.edition });
    const nodes = context();
    if (confirmed && stored) nodes.push(element("strong", t("matchUsing")));
    else if (confirmed && onSaved && matchWork(snapshot, visitEnd(reference), scanEnd(list, confirmed))) {
      nodes.push(button(t("matchSave"), () => check(confirmed.url, true), "resume-text"));
    }
    if (!result.same) {
      nodes.push(element("strong", t(chapterKey ? "matchSecond" : "resumeMatch")));
      if (result.status === "choose_edition") nodes.push(element("p", t("resumeEdition")));
      nodes.push(...picker(list.entries, result.candidate, true));
    } else {
      const open = item => check(item.url);
      const same = button(t("resumeOpen") + " " + describe(result.same), () => open(result.same));
      nodes.push(same);
      if (list.sourceKey) {
        // Only the destination's own position is meaningful, even for a confirmed pair.
        readPositions([{ sourceSeriesKey: list.sourceKey, chapterKey: result.same.url }]).then(([point]) => {
          if (!current() || !same.isConnected || !validPosition(point)) return;
          same.append(" · " + (point.page ? t("positionPage") + " " + point.page : t("positionSaved")));
        }).catch(() => {});
      }
      if (result.next) {
        nodes.push(button(t("resumeNext") + " " + describe(result.next), () => open(result.next), "resume-action primary"));
      } else {
        const note = result.status === "choose_edition" ? "resumeEdition" :
          result.status === "no_next_visible" ? "resumeEnd" : !list.complete ? "resumePartial" : "resumeManual";
        nodes.push(element("p", t(note), "resume-note"));
        const choices = result.choices.filter(item => item.url !== result.same.url);
        if (choices.length) nodes.push(...picker(choices, null, false));
      }
    }
    if (!list.complete) {
      if (!result.same) nodes.push(element("p", t("resumePartial"), "resume-note"));
      nodes.push(button(t("resumeRetry"), load, "resume-text"));
    }
    show(nodes, confirmed ? () => position() : initial.reference === reference ? close : choose);
  }
  load();
}
