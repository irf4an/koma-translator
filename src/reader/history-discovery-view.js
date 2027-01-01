import { chapterPicker, describe } from "../popup/yomichi-resume.js";
import { t } from "../shared/i18n.js";
import { resolveResume } from "../shared/yomichi-resume.js";
import { readPositions } from "../shared/yomichi-position-db.js";
import { validPosition } from "../shared/yomichi-position.js";
import { createBrowseLink, el } from "./ui.js";

const messages = {
  access_disabled: "discoveryAccess", access_changed: "discoveryAccess",
  missing_visit: "resumeChanged", stale: "resumeChanged", stale_tab: "resumeChanged",
  unlinked_source: "resumeChanged", ambiguous_identity: "discoveryIdentity",
  ambiguous_match: "discoveryIdentity", changed_source: "resumeChanged",
  rate_limited: "discoveryLimit", network_error: "discoveryNetwork", timeout: "discoveryTimeout",
  http_error: "discoveryHttp", redirect: "discoveryHttp", not_html: "discoveryHttp",
  access_required: "discoveryLogin",
  too_many_links: "discoveryLarge", too_large: "discoveryLarge", too_complex: "discoveryLarge",
  missing_list: "discoveryList", multiple_lists: "discoveryList", list_not_ready: "discoveryWaiting",
  needs_rendered_list: "discoveryList", save_failed: "matchFailed", retry: "discoveryRetry",
};

function note(key) {
  return el("p", { className: "resume-note", role: "status" }, t(key));
}

function action(label, onclick, className = "resume-action") {
  return el("button", { type: "button", onclick, className }, label);
}

function resumeButton(scan, item, open) {
  const button = action(t("positionResume") + " · " + describe(item), () => open(item, "resume"));
  readPositions([{ sourceSeriesKey: scan.sourceKey, chapterKey: item.url }]).then(([point]) => {
    if (button.isConnected && validPosition(point)) button.append(" · " +
      (point.page ? t("positionPage") + " " + point.page : t("positionSaved")));
  }).catch(() => {});
  return button;
}

// Both HTML and tab discovery return a bounded scan with the same decision
// indices. Never turn a partial catalogue into an inferred next chapter.
export function discoveryResult({ response, row, confirmed, pick, open, choose, assist }) {
  const { scan, decision, choices, listUrl, tabId } = response;
  const { status, reason } = decision ?? response;
  const primary = "resume-action primary";
  if (status === "choose_tab") {
    return [note("resumeTab"), ...choices.map(tab => action(tab.listUrl, () => choose(tab.tabId), "resume-option"))];
  }
  if (status === "locked") return [note("discoveryLocked"), createBrowseLink()];
  if (status === "assisted" && reason === "open_reader") {
    return [note("discoveryReader"), action(t("discoveryOpenReader"), assist, primary)];
  }
  if (status === "assisted" && listUrl && (tabId === undefined || reason === "open_series")) {
    return [note("discoveryDynamic"), action(t("discoveryAssist"), assist, primary)];
  }
  if (!scan || status === "assisted") {
    const message = messages[reason] ?? (status === "incomplete" || reason === "incomplete" ?
      "discoveryPartial" : "resumeFailed");
    return [note(message), createBrowseLink()];
  }
  const nodes = [];
  const picker = (items, confirm) => chapterPicker({ items, confirm, chapterKey: row.chapterKey, t,
    openItem: item => open(item), useItem: pick });
  if (!confirmed && (status === "confirm_position" || status === "choose_edition")) {
    return [note(status === "choose_edition" ? "resumeEdition" : "resumeMatch"),
      ...picker(scan.entries, true)];
  }
  const same = confirmed ?? scan.entries[decision.same];
  let next = status === "ready" ? scan.entries[decision.next] : null;
  let explanation = status === "no_next_visible" ? "discoveryEnd" : "discoveryPartial";
  if (confirmed) {
    // Manual confirmation applies only to this exact list and edition.
    const match = resolveResume({ ...scan, reference: row, confirmedUrl: same.url,
      language: same.language, edition: same.edition });
    next = match.next;
    if (match.status === "no_next_visible") explanation = "discoveryEnd";
    else if (match.status === "choose_edition") explanation = "resumeEdition";
    if (response.workId && !response.anchor)
      nodes.push(action(t("matchSave"), () => open(same, "save"), "resume-text"));
  } else if (response.workId && response.anchor) nodes.push(el("strong", {}, t("matchUsing")));
  if (next) nodes.push(action(t("resumeNext") + " " + describe(next), () => open(next), primary));
  else nodes.push(note(explanation));
  if (same) nodes.push(resumeButton(scan, same, open));
  if (!next && explanation !== "discoveryEnd") {
    const others = scan.entries.filter(item => item.url !== same?.url);
    if (others.length) nodes.push(...picker(others, false));
  }
  return nodes;
}
