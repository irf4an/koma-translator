import { readingUrl } from "../shared/yomichi-history.js";
import { MAX_ROWS } from "../shared/yomichi-list.js";
import { parseResumeLabel } from "../shared/yomichi-resume.js";
import { isElementHidden, isInDecorativeOrNavContainer } from "./series-scanner.js";
import { labelFor, scanGeneric } from "./yomichi-generic.js";

const excluded = ".related, .recommendations, .ad, aside, nav, footer, .mt-root, .mt-layer";
const clean = value => value.replace(/\s+/g, " ").trim();
const visible = (node, checked) => node && !node.closest(excluded) && !isInDecorativeOrNavContainer(node, node.ownerDocument.body, checked?.ancestors) &&
  !isElementHidden(node, node.ownerDocument, checked?.styles);

// A post header is valid only for the title, never for chapter links.
export function visibleSeriesHeading(node) {
  return visible(node) || !!(node?.matches(".entry-header h1, .aqua-sp-head h1.aqua-sp-title") &&
    !node.closest(excluded + ", [role=banner], body > header") &&
    !isElementHidden(node, node.ownerDocument));
}

export function chapterWords(text) {
  return text.replace(/\b(?:bab|chap|cap[ií]tulo|cap|chapitre|kapitel)\.?\s*#?\s*(?=\d)/gi, "Chapter ")
    .replace(/(?<![\p{L}\p{N}])(?:eps|epis[oó]dio|épisode)\.?\s*#?\s*(?=\d)/giu, "Episode ");
}

function label(node, manual, layout, selected, checked) {
  const text = chapterWords((selected ?? (layout ? layout.text(node, checked) : labelFor(node))).normalize("NFKC"))
    .replace(/^Hace (?:un[ao]?|\d+) (?:minutos?|horas?|días?|semanas?|meses|mes|años?)\s+(?=Chapter )/i, "");
  return (manual || layout) && /^\d+(?:\.\d+)?$/.test(text) ? "Chapter " + text : text;
}

// Store only structural paths. Do not persist titles, selectors supplied by
// the page, hrefs, chapter numbers or opaque identifiers.
function pathOf(node, root = node.ownerDocument.body) {
  const path = [];
  while (node && node !== root && path.length < 16) {
    let index = 0;
    for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling)
      if (prev.localName === node.localName) index++;
    path.unshift([node.localName, index]);
    node = node.parentElement;
  }
  return node === root && path.length ? path : null;
}

function locate(doc, path, root = doc.body) {
  if (!Array.isArray(path) || path.length > 16) return null;
  let node = root;
  for (const [tag, index] of path) {
    if (!node) return null;
    let n = 0;
    node = Array.prototype.find.call(node.children, child => child.localName === tag && n++ === index);
  }
  return node;
}

export function patternTitle(doc, pattern) {
  const node = locate(doc, pattern?.heading);
  if (!visibleSeriesHeading(node)) return "";
  const text = clean(node.textContent);
  return text.length >= 2 && text.length <= 300 ? text : "";
}

function commonList(a, b) {
  let root = a.parentElement;
  while (root && !root.contains(b)) root = root.parentElement;
  return root && !root.matches("body, html") ? root : null;
}

// Both clicks must identify the same field within their own links. Keep
// metadata such as dates out of the number without storing any row text.
function selectedField(picks, fields) {
  if (!fields || fields.some((el, i) => el === picks[i + 1])) return null;
  const paths = fields.map((el, i) => pathOf(el, picks[i + 1]));
  return JSON.stringify(paths[0]) === JSON.stringify(paths[1]) ? paths[0] : null;
}

function fieldText(node, path) {
  const field = locate(node.ownerDocument, path, node);
  if (!visible(field) || field.closest("time, .date, .views, .badge, .version")) return "";
  const full = chapterWords(clean(node.innerText.normalize("NFKC")));
  if (full.length > 512) return "";
  // In MangaOni rows the em dash introduces the Spanish chapter title.
  const prefix = field.matches(".entry-title-h2") && node.pathname.startsWith("/lector/")
    ? full.split(/\s+—\s+/)[0] : full;
  const special = /\b(?:special|extra|bonus|prologue|epilogue|part|season|vol(?:ume)?|side story)\b/i;
  const text = chapterWords(clean((field.innerText || "").normalize("NFKC")));
  const volume = /^vol(?:ume)?\.?\s*\d+\s+/i;
  const numbered = text.replace(volume, "");
  if (special.test(numbered === text ? prefix : prefix.replace(text, numbered))) return "";
  const number = /^(?:(?:ch(?:apter)?|ep(?:isode)?)\.?\s*#?)?(\d+(?:\.\d+)?)(?=$|[\s:])/i.exec(numbered);
  if (!number) return "";
  const labels = [...prefix.matchAll(/\b(ch(?:apter)?|ep(?:isode)?)\.?\s*#?(\d+(?:\.\d+)?)/gi)];
  if (labels.length > 1 || (labels.length && labels[0][2] !== number[1])) return "";
  if (labels.length && /^\d/.test(text)) return (/^ep/i.test(labels[0][1]) ? "Episode " : "Chapter ") + text;
  return text;
}

// Split the path at the *displayed* number. A long post ID may follow it.
// No match ever produces a URL. Navigation uses the original validated link.
function parts(url, number, manual, page) {
  const path = url.pathname.replace(/\/$/, "").replace(/\.html?$/i, "");
  // A source page selects one edition. Its reader IDs are not ordinals.
  if (manual && !/^\/chapter\/(?:latest|random|search|trending|popular|archive|newest)$/i.test(path) &&
      /^\/source\/[\w-]+\/?$/i.test(page.pathname) &&
      /^\/chapter\/(?!(?:chapter|ch|episode|ep)\d+$)(?=[a-z\d]*[a-z])(?:(?=[a-z\d]*\d)[a-z\d]{5,64}|[a-z]{6,7})$/i.test(path))
    return { prefix: "/chapter/", separator: "opaque" };
  // A scoped reader ID is never a chapter number, even if they happen to coincide.
  const lector = /^(\/lector\/[^/]+\/)\d{4,}$/i.exec(path);
  if (lector) return { prefix: lector[1], separator: "opaque" };
  const decimal = /^(.+\/chapter-)(\d+)-(\d+)$/i.exec(path);
  if (decimal && number === decimal[2] + "." + decimal[3]) return { prefix: decimal[1], separator: "" };
  // The common chapter-N path needs no per-number regular expression.
  const simple = /^(.*(?:[/_.-]|\/c))(\d+)$/.exec(path);
  if (simple && simple[2].replace(/^0+(?=\d)/, "") === number)
    return { prefix: simple[1], separator: "" };
  const suffix = new RegExp("^(.*(?:[/_.-]|/c))0*" + number.replace(".", "\\.") + "(?:([._-])(\\d{4,}))?$");
  const found = suffix.exec(path);
  if (found) return { prefix: found[1], separator: found[2] || "", id: found[3] };
  // Opaque IDs need explicit teaching and a visible label on every row.
  const opaque = manual && /^(\/.+\/)\d{4,}$/.exec(path);
  if (opaque && !/\/(?:chapter|ch|episode|ep|bab)\/$/i.test(opaque[1]))
    return { prefix: opaque[1], separator: "opaque" };
}

function shape(prefix, separator) {
  const marker = /(?:^|[/_.-])(chapter|chap|ch|bab|episode|eps|ep)[-_.\/]$/i.exec(prefix);
  return { depth: prefix.split("/").length, marker: marker?.[1].toLowerCase() || "",
    delimiter: prefix.at(-1), separator };
}

// Chrome storage can return object properties in a different order.
function sameShape(a, b) {
  return !!b && a.depth === b.depth && a.marker === b.marker &&
    a.delimiter === b.delimiter && a.separator === b.separator;
}

export function samePattern(a, b) {
  return !!a && a.manual === b.manual && a.scoped === b.scoped && sameShape(b.route, a.route) &&
    JSON.stringify(a.field) === JSON.stringify(b.field) &&
    JSON.stringify(a.list) === JSON.stringify(b.list) && JSON.stringify(a.heading) === JSON.stringify(b.heading);
}

export function learnedNumber(url, pattern) {
  const route = pattern?.route;
  if (!route || route.separator === "opaque") return null;
  let path = url.pathname.replace(/\/$/, "").replace(/\.html?$/i, "");
  if (route.separator) {
    const id = /([._-])\d{4,}$/.exec(path);
    if (!id || id[1] !== route.separator) return null;
    path = path.slice(0, id.index);
  }
  const match = /^(.*?(?:[/_.-]|\/c))(\d+(?:\.\d+)?)$/.exec(path);
  if (!match) return null;
  const current = shape(match[1], route.separator);
  if (!sameShape(current, route)) return null;
  return match[2].replace(/^0+(?=\d)/, "");
}

function inferRoot(doc) {
  const links = doc.links;
  if (!links || links.length > MAX_ROWS * 3) return null;
  let first, root;
  for (const node of links) {
    if (node.tagName !== "A" || !/^(?:ch(?:apter)?|ep(?:isode)?)\.?\s*#?\d/i.test(label(node, false)) ||
        !visible(node)) continue;
    if (!first) first = node;
    else if (!root?.contains(node)) {
      root = commonList(first, node);
      if (!root) return null;
    }
  }
  return root;
}

export function learnList(doc, page, title, { pattern, picks, layout, fields, onFailure } = {}) {
  function fail(key) {
    onFailure?.(key);
    return null;
  }
  const manual = !!(picks || pattern?.manual);
  const heading = layout?.heading ?? picks?.[0] ?? (manual ? locate(doc, pattern.heading) : doc.querySelector("h1"));
  if ((!visibleSeriesHeading(heading) && (manual || !doc.querySelector('meta[property="og:title"]'))) ||
      !title || title.length > 300 || title.length < 2) return fail("teachBadTitle");
  const root = layout?.root ?? (picks ? commonList(picks[1], picks[2]) :
    pattern ? locate(doc, pattern.list) : inferRoot(doc));
  if (!visible(root) || heading?.contains(root)) return fail("teachMixed");
  const nodes = layout?.nodes ?? root.querySelectorAll("a[href]");
  if (nodes.length < 2 || nodes.length > MAX_ROWS) return null;
  const field = picks ? selectedField(picks, fields) : pattern?.field;
  const checked = { styles: new WeakSet(), ancestors: new WeakSet() };
  const rows = new Map();
  const routes = new Map(), ids = new Set(), numbers = new Set();
  let template, kind;
  for (const node of nodes) {
    const text = label(node, manual, layout, field ? fieldText(node, field) : undefined, checked);
    const token = /^(?:ch(?:apter)?|ep(?:isode)?)\.?\s*#?(\d+(?:\.\d+)?)(?=$|[\s:])/i.exec(manual ? text.replace(/^vol(?:ume)?\.?\s*\d+\s+/i, "") : text);
    const href = node.href;
    const raw = readingUrl(href);
    if (!visible(node, checked) || node.closest('.locked,.is-locked,[data-locked=true],[aria-disabled=true]'))
      return fail("teachBlocked");
    if (!token) return fail("teachBadLabel");
    if (!raw || node.contains(heading) || node.hasAttribute("download")) return fail("teachMixed");
    const url = new URL(raw);
    if (url.origin !== page.origin || url.pathname === page.pathname) return fail("teachMixed");
    if (routes.has(raw)) return fail("teachDuplicate");
    const number = token[1].replace(/^0+(?=\d)/, "");
    if (layout && !layout.validate(node, number)) return null;
    const declared = manual && node.getAttribute("data-num");
    if (declared && declared.trim().replace(/^0+(?=\d)/, "") !== number) return fail("teachBadLabel");
    const family = /^ep/i.test(text) ? "episode" : "chapter";
    if (numbers.has(number)) return fail("teachDuplicate");
    if (kind && kind !== family) return fail("teachMixed");
    numbers.add(number);
    kind = family;
    const current = parts(url, number, manual, page);
    if (!current || (template && (template.prefix !== current.prefix ||
        template.separator !== current.separator))) return fail("teachMixed");
    if (current.id && ids.has(current.id)) return fail("teachDuplicate");
    if (current.id) ids.add(current.id);
    template = current;
    rows.set(node, { href, url, text });
    routes.set(raw, { family: "learned", scope: current.prefix, number });
  }
  // A repeated shape alone could be a feed of unrelated manga. Require
  // the series identity in the shared path unless the user picked this list.
  const slug = page.pathname.split("/").filter(Boolean).at(-1);
  const titleSlug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  const base = template.prefix.toLowerCase().replace(/\/c$/, "/").replace(/[/_.-](chapter|chap|ch|bab|episode|eps|ep)[/_.-]$/, "/").slice(0, -1);
  const scoped = [slug, titleSlug].some(s => s && base.endsWith("/" + s.toLowerCase()));
  if (!scoped && !manual) return null;
  const scan = scanGeneric(doc, page, { generic: true, title, root, nodes, verifiedRows: rows,
    match: url => routes.get(url.href) });
  if (scan.hasLocks) return fail("teachBlocked");
  if ((layout || manual) && [...doc.querySelectorAll(
    ".aqua-ch-load-more, #aqua-ch-load-more, .chapter-more, .show-more-chapters")].some(node => visible(node))) {
    scan.paginated = true;
    scan.complete = false;
  }
  if (scan.status !== "scanned" || !scan.sourceKey || scan.entries.length !== nodes.length ||
      scan.order === "unknown" || scan.entries.some(item => {
        const parsed = parseResumeLabel(item.label);
        return !parsed.kind || (!layout && !manual && parsed.special) || parsed.part || (!manual && parsed.volume) || parsed.season;
      })) return null;
  const route = shape(template.prefix, template.separator);
  if (route.marker && (route.marker.startsWith("ep") !== (kind === "episode"))) return null;
  if (layout) return { scan };
  const profile = { manual, list: pathOf(root), heading: manual ? pathOf(heading) : null, route, scoped };
  if (field) profile.field = field;
  if (!profile.list || (manual && !profile.heading)) return null;
  if (pattern && !picks && ((pattern.scoped && !scoped) || !sameShape(route, pattern.route))) return null;
  return { scan, profile };
}
