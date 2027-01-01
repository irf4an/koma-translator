import { normalizeHostKey } from "./sites.js";
import { readingUrl } from "./yomichi-history.js";
import { buildReadingIdentity, compareReadingVisits, normalizeReadingTitle } from "./yomichi-identity.js";

// Keep decimal suffixes verbatim. Unknown text must never become a guessed
// chapter number (including a scanner-generated ordinal).
export function parseResumeLabel(raw) {
  const label = { raw, kind: null, number: null, volume: null, season: null, part: null, special: null };
  if (typeof raw !== "string" || raw.length > 200) return label;
  const text = raw.normalize("NFKC").toLowerCase().trim();
  const rest = text.replace(/\b(chapter|ch|episode|ep|volume|vol|season|part)\.?\s*#?(\d+(?:\.\d+)?)\b/g,
    (token, type, number) => {
      const field = ({ ch: "number", chapter: "number", ep: "number", episode: "number", vol: "volume" })[type] ?? type;
      if (label[field] !== null) return token;
      label[field] = number.replace(/^0+(?=\d)/, "");
      if (field === "number") label.kind = type.startsWith("e") ? "episode" : "chapter";
      return " ";
    }).replace(/\b(special|extra|bonus|one[- ]shot|prologue|epilogue|side story)(?:\s*#?(\d+(?:\.\d+)?))?\b/,
      (_, name, number) => {
        label.special = number ? name + " " + number : name;
        return " ";
      });
  if (/[^\s·:()\[\]–—]/.test(rest)) label.kind = null;
  return label;
}

function targetOrigin(url) {
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password) return parsed.origin;
  } catch { /* Invalid destination. */ }
  return null;
}

// sourceKey is trusted only after the site adapter resolves a stable local
// identity. An explicit chapterKey selects one stored visit for this search.
export function chooseResumeReference(snapshot, { origin, sourceKey, chapterKey, title } = {}) {
  const target = targetOrigin(origin);
  if (!target) return { status: "unsupported", reason: "invalid_origin" };
  const host = normalizeHostKey(new URL(target).host);
  const rows = (snapshot?.rows ?? []).filter(row => {
    if (!row?.sourceSeriesKey || !Number.isSafeInteger(row.lastReadAt) || row.lastReadAt <= 0) return false;
    const url = readingUrl(row.readerUrl);
    return url && url === row.chapterKey && normalizeHostKey(new URL(url).host) === row.sourceSeriesKey?.split("|")[0];
  });
  const identity = buildReadingIdentity(rows, snapshot ?? {});
  const choose = (reason, candidates = []) => ({ status: "choose_series", reason, candidates });
  if (chapterKey) {
    const reference = rows.find(row => row.chapterKey === chapterKey);
    return reference ? { status: "selected", reason: "explicit", reference } : choose("missing_visit");
  }
  if (!rows.length) return choose("empty_history");
  const group = identity.groupFor(sourceKey);
  if (group) {
    const current = group.sources.find(source => source.key === sourceKey);
    if (current.host !== host) return choose("wrong_host");
    const other = group.sources.filter(source => source.host !== host)
      .map(source => source.latest).sort(compareReadingVisits)[0];
    if (other) return { status: "selected", reason: "other_site", reference: other };
    const matches = identity.candidatesFor(sourceKey);
    if (matches.length) return { ...choose("possible_match", matches.map(match => match.to.latest)),
      local: current.latest };
    return { status: "selected", reason: "same_site", reference: current.latest };
  }
  const name = normalizeReadingTitle(title);
  // Without a stable key a title could refer to an already dismissed source.
  if (!sourceKey && identity.groups.some(item => item.sources.some(source =>
    source.host === host && normalizeReadingTitle(source.title) === name))) return choose("ambiguous_series");
  if (sourceKey && normalizeHostKey(sourceKey.split("|")[0]) !== host) return choose("wrong_host");
  const candidates = [];
  for (const item of identity.groups) {
    const match = item.sources.filter(source => source.host !== host && name && normalizeReadingTitle(source.title) === name)
      .map(source => source.latest).sort(compareReadingVisits)[0];
    if (match) candidates.push(match);
  }
  return choose(candidates.length ? "possible_match" : "unknown_series", candidates.sort(compareReadingVisits));
}

function sameScope(a, b) {
  return a.kind && a.kind === b.kind && !a.special && !b.special &&
    a.season === b.season && a.volume === b.volume && a.part === b.part;
}

export function adjacent(a, b) {
  if (!sameScope(a, b)) return false;
  const [base, suffix] = a.number.split(".");
  const [next, fraction] = b.number.split(".");
  if (fraction === undefined) return BigInt(next) === BigInt(base) + 1n;
  // Decimal installments follow site order, never floating-point arithmetic.
  return base === next && (suffix === undefined ||
    (suffix.length === fraction.length && BigInt(fraction) > BigInt(suffix)));
}

// A declared direction is not sufficient when a site mixes pinned entries
// into its list. Never sort the input to manufacture a neighboring pair.
function contradictsOrder(items, anchor) {
  let previous;
  for (const { parsed } of items) {
    if (!sameScope(anchor, parsed)) continue;
    const [whole] = parsed.number.split(".");
    if (previous && previous.number !== parsed.number) {
      const base = BigInt(whole);
      if (base < previous.base) return true;
      if (base === previous.base && !adjacent(previous.label, parsed)) {
        const fraction = parsed.number.split(".")[1];
        const before = previous.number.split(".")[1];
        if (!fraction || !before || fraction.replace(/0+$/, "") !== before.replace(/0+$/, "") ||
            base >= BigInt(anchor.number.split(".")[0])) return true;
      }
    }
    previous = { base: BigInt(whole), number: parsed.number, label: parsed };
  }
  return false;
}

// entries must be scoped to one series by the adapter, in original list
// order. A user confirmation is the exact target URL, never a numeric offset.
export function resolveResume({ reference, origin, entries = [], order, complete, confirmedUrl, language, edition, generic } = {},
  navigation = null) {
  const target = targetOrigin(origin);
  const result = (status, reason, choices = [], same = null, next = null) =>
    ({ status, reason, choices, same, next });
  if (!target || !Array.isArray(entries)) return result("unsupported", "invalid_list");
  if (!reference) return result("choose_series", "missing_reference");
  const seen = new Set();
  const list = [];
  let blocked = false;
  for (const entry of entries) {
    const url = readingUrl(entry?.url);
    if (!url || new URL(url).origin !== target || entry.locked || typeof entry.label !== "string" || !entry.label.trim()) {
      blocked = true;
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    const params = new URL(url).searchParams;
    list.push({
      url, label: entry.label, parsed: parseResumeLabel(entry.label),
      language: entry.language || params.get("lang") || params.get("language"),
      edition: entry.edition || params.get("edition") || params.get("version"),
    });
  }
  if (!list.length) return result("unsupported", "no_links");
  if (order === "descending") list.reverse();
  const compatible = item => (!language || !item.language || item.language === language) &&
    (!edition || !item.edition || item.edition === edition);
  const selected = list.filter(compatible);
  if (!selected.length) return result("choose_edition", "unavailable_edition", list);
  const key = confirmedUrl ? readingUrl(confirmedUrl) : readingUrl(reference.readerUrl);
  const same = selected.find(item => item.url === key);
  if (!same) {
    if (confirmedUrl) return result("confirm_position", "missing_confirmation", selected);
    const anchor = parseResumeLabel(reference.chapterLabel);
    const matches = selected.filter(({ parsed }) => sameScope(anchor, parsed) && anchor.number === parsed.number);
    if (matches.length > 1) return result("choose_edition", "multiple_positions", matches);
    return { ...result("confirm_position", matches.length ? "matching_number" : "manual_position", selected),
      candidate: matches[0] ?? null };
  }
  const stop = (status, reason, choices = selected) => result(status, reason, choices, same);
  // An exact reader navigation edge can prove a local pair, never the end
  // of a paginated list. Apply every ordering and edition guard below.
  const local = navigation?.from === same.url && !!navigation.to;
  if ((!local && complete !== true) || blocked) return stop("incomplete", "partial_list");
  if (!["ascending", "descending"].includes(order)) return stop("incomplete", "unknown_order");
  if (contradictsOrder(selected, same.parsed)) return stop("incomplete", "conflicting_order");
  const rest = selected.slice(selected.indexOf(same) + 1);
  if (!rest.length) return local || generic ? stop("incomplete", "partial_list") : stop("no_next_visible", "end_of_list", []);
  const first = rest[0];
  if (sameScope(same.parsed, first.parsed) && same.parsed.number === first.parsed.number) {
    return stop("choose_edition", "multiple_positions", [same, first]);
  }
  if (!adjacent(same.parsed, first.parsed)) {
    return stop("incomplete", first.parsed.special ? "special" : "uncertain_sequence", rest);
  }
  const variants = selected.filter(({ parsed }) => sameScope(first.parsed, parsed) && first.parsed.number === parsed.number);
  if (variants.length > 1 || (same.language || language) !== (first.language || language) ||
      (same.edition || edition) !== (first.edition || edition) ||
      (language && !first.language) || (edition && !first.edition)) {
    return stop("choose_edition", "variant_change", variants);
  }
  if (local && navigation.to !== first.url) return stop("incomplete", "conflicting_navigation");
  return result("ready", "verified_neighbor", [], same, first);
}
