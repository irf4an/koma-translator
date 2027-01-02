import { customListCandidate, isResumePage } from "../shared/site-features.js";
import { isKnownComicHost } from "../shared/sites.js";
import { extractSeriesTitleFromDocument } from "./series-scanner.js";
import { scanResumeList } from "./yomichi-resume.js";
import { learnList, patternTitle, samePattern } from "./yomichi-pattern.js";
import { detectTemplate, scanTemplate } from "./yomichi-template.js";
import { teachSite } from "./yomichi-teach.js";

export function createSiteDetector() {
  const custom = !isKnownComicHost(location.hostname);
  const key = "yomichi.pattern.v1." + location.origin;
  let pattern, loading, closePicker, pickerUrl, forgottenAt, generation = 0;
  function start(signal) {
    if (!custom) return;
    const seq = ++generation;
    loading = chrome.storage.local.get(key).then(data => {
      if (!signal.aborted && generation === seq) pattern = data[key];
    }).catch(() => {});
  }
  function changed(changes) {
    if (!loading || !changes[key]) return;
    generation++;
    pattern = changes[key].newValue;
    forgottenAt = pattern ? null : location.href;
  }
  const eligible = url => custom && customListCandidate(url);
  function title(url, layout = !pattern?.manual && eligible(url) && detectTemplate(document)) {
    if (layout) return layout.title;
    if (pattern?.manual && eligible(url)) {
      const chosen = patternTitle(document, pattern);
      if (chosen) return chosen;
    }
    const title = extractSeriesTitleFromDocument(document, url)?.trim().slice(0, 300);
    if (eligible(url)) {
      const heading = document.querySelector("h1")?.innerText.trim();
      if (heading && title?.startsWith(heading + " — leer manga ")) return heading;
    }
    return title;
  }
  // A recognized template has no profile to learn. If the local title probe
  // missed, leave its chapter rows untouched until a match or explicit scan.
  function needsLearning(url) {
    return eligible(url) && !pattern && !detectTemplate(document);
  }
  function scan(url) {
    if (!eligible(url)) return scanResumeList(document, url);
    const page = new URL(url);
    const layout = !pattern?.manual && detectTemplate(document);
    if (layout) return scanTemplate(document, page, layout);
    const original = isResumePage(url) ? scanResumeList(document, url) : { status: "incomplete" };
    if (!pattern?.manual && (original.entries?.length || original.hasLocks || original.truncated)) return original;
    const name = title(url, null);
    const learned = learnList(document, page, name, { pattern }) ||
      (pattern && !pattern.manual && learnList(document, page, name));
    if (!learned) return original;
    if (!loading || pattern?.manual || !learned.scan.complete || closePicker || forgottenAt === url) return learned.scan;
    if (!samePattern(pattern, learned.profile)) {
      pattern = learned.profile;
      void chrome.storage.local.set({ [key]: pattern }).catch(() => {});
    }
    return learned.scan;
  }
  async function teach(url, forget, refresh) {
    await loading;
    if (!loading || !eligible(url) || location.href !== url || closePicker) return false;
    if (forget) {
      await chrome.storage.local.remove(key);
      pattern = null;
      forgottenAt = url;
      refresh();
      return true;
    }
    pickerUrl = url;
    closePicker = teachSite(async profile => {
      if (!loading || location.href !== url) throw Error("stale");
      await chrome.storage.local.set({ [key]: profile });
      pattern = profile;
    }, () => {
      closePicker = null;
      if (loading && location.href === url) refresh();
    });
    return true;
  }
  return { start, title, scan, teach, eligible, needsLearning, changed, ready: () => loading, pattern: () => pattern,
    picking: () => !!closePicker, navigate() {
      if (pickerUrl !== location.href) closePicker?.();
      if (forgottenAt !== location.href) forgottenAt = null;
    },
    cancel() { closePicker?.(); },
    stop() { loading = null; pattern = null; closePicker?.(); } };
}
