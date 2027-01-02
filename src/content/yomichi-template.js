import { isElementHidden, isInDecorativeOrNavContainer } from "./series-scanner.js";
import { learnList, visibleSeriesHeading } from "./yomichi-pattern.js";
import { scanGeneric } from "./yomichi-generic.js";
import { MAX_ROWS } from "../shared/yomichi-list.js";

// Shared markup only. No domain registry, remote selectors or cross-site storage.
const layouts = [
  { root: ".hachikuji", row: 'a[href*="/lector/"]:has(.entry-title-h2)', heading: "h1", label: ".entry-title-h2" },
  { root: ".chapters tbody", row: '.chapter a[href]', heading: "h1", label: ".chapternum" },
  { root: ".listing-chapters_wrap, .main.version-chap", row: ".wp-manga-chapter a[href]",
    heading: ".post-title h1", label: ".chapter-name" },
  { root: "#chapterlist", row: ".eph-num a[href], a[href]:has(.chapternum)",
    heading: "h1.entry-title", label: ".chapternum" },
  { cards: true, row: "a.aqua-ch-item[data-num][href]", heading: "h1", label: ".aqua-ch-item__name" },
];
const excluded = ".related, .recommendations, .ad, aside, footer, nav, .mt-root, .mt-layer";
const visible = (node, checked) => node && !node.closest(excluded) && !isInDecorativeOrNavContainer(node, node.ownerDocument.body, checked?.ancestors) &&
  !isElementHidden(node, node.ownerDocument, checked?.styles);

export function detectTemplate(doc) {
  if (doc.location?.hostname === "w1.fireforcemanga.org" && doc.location.pathname === "/") {
    const root = doc.querySelector(".comics-table-wrap tbody");
    if (visible(root) && /^fire force manga online$/i.test(doc.querySelector("h1")?.innerText.trim()))
      return { root, title: "Fire Force", singleSeries: true };
  }
  for (const layout of layouts) {
    const selector = layout.root ? ":is(" + layout.root + ") :is(" + layout.row + ")" : layout.row;
    const first = doc.querySelector(selector);
    if (!first) continue;
    const root = layout.root ? first.closest(layout.root) :
      first.closest(".aqua-sp-chapters, .aqua-series-section") || first.parentElement;
    const heading = doc.querySelector(layout.heading) || doc.querySelector("h1");
    if (!visible(root) || !visibleSeriesHeading(heading) || root.matches("body, html")) continue;
    const title = heading.innerText.replace(/\s+/g, " ").trim();
    if (title.length < 2 || title.length > 300) continue;
    return { ...layout, selector, root, heading, title };
  }
  return null;
}

// The template identifies the rows. The same URL, order, lock and edition
// checks as automatic learning must still pass before suggesting a chapter.
export function scanTemplate(doc, page, layout) {
  const incomplete = { status: "incomplete", title: layout.title };
  if (page.hostname === "manga-oni.com" && layout.root?.matches(".hachikuji")) {
    const slug = /^\/manga\/([\w-]+)\/$/.exec(page.pathname)?.[1];
    const lists = doc.querySelectorAll(".hachikuji #c_list");
    if (slug && lists.length === 1) {
      const root = lists[0];
      const scan = scanGeneric(doc, page, { generic: true, root, title: layout.title,
        match(url) {
          if (/^\/lector\/([\w-]+)\/\d+$/.exec(url.pathname)?.[1] === slug)
            return { family: "lector", scope: slug };
        },
        label(node) {
          const text = node.querySelector(".entry-title-h2")?.innerText.trim().replace(/\s+Reciente$/i, "") || "";
          const n = /^Cap[ií]tulo\s+(\d+(?:\.\d+)?)(?:\s+—\s+.*)?$/iu.exec(text)?.[1];
          return n && n === node.querySelector("[data-num]")?.dataset.num ? "Chapter " + n : "";
        },
      });
      if (scan.entries?.length !== root.children.length) return incomplete;
      return scan;
    }
  }
  if (layout.singleSeries) {
    return scanGeneric(doc, page, { generic: true, root: layout.root, title: layout.title,
      label: a => a.innerText.trim().replace(/^Fire\s*Force\s*[-–—]\s*/i, ""),
      match(url) {
        const m = /^\/manga\/fire-?force-chapter-(\d+(?:\.\d+)?)$/i.exec(url.pathname);
        return m && { family: "chapter", scope: "fire-force", number: m[1] };
      },
    });
  }
  const rows = doc.querySelectorAll(layout.selector);
  if (rows.length < 2 || rows.length > MAX_ROWS) return incomplete;
  for (const row of rows) {
    if (!layout.root.contains(row) && visible(row)) return incomplete;
  }
  const structure = {
    ...layout,
    nodes: layout.cards ? layout.root.querySelectorAll("a[href]:not(.aqua-ch-quick-btn)") : undefined,
    text(node, checked) {
      const label = node.querySelector(layout.label);
      if (label && !visible(label, checked)) return "";
      return (label || node).textContent.replace(/\s+/g, " ").trim()
        .replace(/^(Chapter \d+(?:\.\d+)?): Special Extra\b.*/i, "$1 Special");
    },
    validate(node, number) {
      if (!node.matches(layout.row)) return false;
      const declared = node.getAttribute("data-num");
      return declared === null || declared.trim().replace(/^0+(?=\d)/, "") === number;
    },
  };
  const learned = learnList(doc, page, layout.title, { layout: structure });
  return learned?.scan ?? incomplete;
}
