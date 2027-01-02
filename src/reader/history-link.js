import { t } from "../shared/i18n.js";
import { dismissReadingLink, linkReadingSources, previewReadingLink } from "../shared/yomichi-db.js";
import { normalizeReadingTitle } from "../shared/yomichi-identity.js";
import { el, ICON, svgIcon } from "./ui.js";

export function matchesHistoryQuery(group, query) {
  return !query || group.sources.some(({ title, host }) =>
    normalizeReadingTitle(title + " " + host).includes(query));
}

// Compare the snapshot the reader actually saw. The database checks it again
// on submission, even when the history tab refreshed behind the open dialog.
export function showLinkDialog({ shell, identity, snapshot, origin, suggestions, chapterDetails, readTime, finish }) {
  const suggested = suggestions !== undefined;
  const primary = origin.sources[0];
  const choices = suggestions ?? identity.groups.filter(group => group !== origin).flatMap(group => {
    // A shared host may contain different editions of the same series. Only
    // offer a cross-site pair, and preview all members on both sides.
    const to = group.sources.find(source => source.host !== primary.host);
    if (to) return [{ group, from: primary, to }];
    const from = origin.sources.find(source => source.host !== group.sources[0].host);
    return from ? [{ group, from, to: group.sources[0] }] : [];
  });
  const dialog = el("dialog", {
    className: "history-dialog history-link-dialog", "aria-labelledby": "link-question",
    oncancel: event => { if (busy) event.preventDefault(); },
    onclose: () => dialog.remove(),
  });
  const heading = el("h2", { id: "link-question", tabIndex: -1 });
  const cancel = el("button", {
    type: "button", className: "btn", onclick: () => dialog.close(),
  }, t("cancel"));
  let busy = false;
  let searchText = "";

  function show(title, contents, focus = heading) {
    heading.textContent = t(title);
    dialog.replaceChildren(heading, ...contents);
    if (!dialog.open) {
      shell.append(dialog);
      dialog.showModal();
    }
    dialog.scrollTop = 0;
    focus.focus({ preventScroll: true });
  }

  function choose(previous) {
    const results = el("div", { className: "history-options" });
    const search = el("input", {
      type: "search", className: "lib-search-input", value: searchText,
      placeholder: t("historySearch"), "aria-label": t("historySearch"),
      oninput: () => { searchText = search.value; render(); },
    });
    const input = el("div", { className: "search-wrap" }, [svgIcon(ICON.search, "search-ico"), search]);
    let last;
    function render() {
      const query = normalizeReadingTitle(searchText);
      const buttons = [];
      for (const option of choices) {
        const { group } = option;
        if (!matchesHistoryQuery(group, query)) continue;
        const button = el("button", {
          type: "button", className: "history-option", onclick: () => review(option),
        }, [
          el("span", { className: "history-info" }, [
            el("strong", { dir: "auto" }, group.title),
            ...group.sources.map(item => el("span", { className: "history-source" },
              [item.title !== group.title ? item.title + " · " : "", item.host, " · ", chapterDetails(item.latest).name])),
          ]),
          svgIcon(ICON.next),
        ]);
        buttons.push(button);
        if (option === previous) last = button;
      }
      results.replaceChildren(...(buttons.length ? buttons : [
        el("p", { role: "status" }, t(choices.length ? "historyNoMatch" : "historyNoOther")),
      ]));
    }
    render();
    show(suggested ? "historyReviewMany" : "historyConnect", [
      el("p", {}, [t(suggested ? "historyChooseMatch" : "historyChoose"), " ", el("strong", { dir: "auto" }, origin.title)]),
      ...(choices.length ? [input] : []), results, el("div", { className: "modal-actions" }, cancel),
    ], last ?? (choices.length ? search : cancel));
    last?.scrollIntoView({ block: "nearest" });
  }

  function sourceSection(label, sources) {
    return el("section", { className: "history-comparison" }, [
      el("h3", {}, t(label)),
      ...sources.map(source => el("div", { className: "history-comparison-row" }, [
        el("div", { className: "history-info" }, [
          el("strong", { dir: "auto" }, source.title),
          el("span", { className: "history-source" }, source.host),
        ]),
        el("div", { className: "history-info" }, [
          el("span", {}, chapterDetails(source.latest).name), readTime(source.latest),
        ]),
      ])),
    ]);
  }

  function review(option) {
    const plan = previewReadingLink(snapshot, option.from.key, option.to.key);
    const conflicts = plan.conflicts;
    const error = el("p", { className: "history-error", hidden: true, role: "alert" });
    const override = el("input", { type: "checkbox", onchange: () => { accept.disabled = !override.checked; } });
    const accept = el("button", {
      type: "button", className: "btn history-accept", disabled: conflicts.length > 0,
      onclick: () => commit(true),
    }, [svgIcon(ICON.link), t("historyLink")]);
    const separate = el("button", {
      type: "button", className: "btn", onclick: () => commit(false),
    }, t("historyKeepSeparate"));
    const back = el("button", {
      type: "button", className: "history-text-button history-back", onclick: () => choose(option),
    }, [svgIcon(ICON.prev), t("historyBack")]);
    const parts = [];
    if (suggested) parts.push(el("p", {}, t("historySameTitle")));
    parts.push(sourceSection("historyKeepTitle", [primary]));
    if (origin.sources.length > 1) parts.push(sourceSection("historyExisting", origin.sources.slice(1)));
    parts.push(sourceSection("historyAdding", option.group.sources));
    if (conflicts.length) {
      const labels = new Map([...origin.sources, ...option.group.sources].map(item => [item.key, item.title + " · " + item.host]));
      parts.push(el("div", { className: "history-conflicts" }, [
        el("strong", {}, t("historyRejected")),
        ...conflicts.map(([a, b]) => el("div", {}, [labels.get(a), " / ", labels.get(b)])),
        el("label", {}, [override, t("historyOverride")]),
      ]));
    }
    parts.push(error, el("div", { className: "modal-actions" }, [
      !suggested || choices.length > 1 ? back : null, cancel, suggested ? separate : null, accept,
    ]));
    show("historyCompare", parts);

    async function commit(link) {
      if (busy || (link && conflicts.length && !override.checked)) return;
      busy = true;
      error.hidden = true;
      dialog.setAttribute("aria-busy", "true");
      for (const control of dialog.querySelectorAll("button,input")) control.disabled = true;
      let result;
      try {
        if (link) result = await linkReadingSources(plan, { overrideDismissals: override.checked });
        else await dismissReadingLink(plan);
      } catch (failure) {
        if (failure.name === "YomichiStalePreview" || failure.name === "YomichiDismissalConflict") {
          dialog.close();
          finish("historyStale");
          return;
        }
        busy = false;
        dialog.removeAttribute("aria-busy");
        for (const control of dialog.querySelectorAll("button,input")) control.disabled = false;
        accept.disabled = !!conflicts.length && !override.checked;
        error.textContent = t("historyDecisionFailed");
        error.hidden = false;
        cancel.focus();
        return;
      }
      dialog.close();
      finish(link ? "historyLinked" : "historyKept", result?.undo);
    }
  }

  if (suggested && choices.length === 1) review(choices[0]);
  else choose();
}
