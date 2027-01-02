import { readingRecord, readingUrl } from "./yomichi-history.js";
import { compareReadingVisits } from "./yomichi-identity.js";
import { validPosition } from "./yomichi-position.js";
import { sameEndpoint, visitEnd } from "./yomichi-matches.js";
import { resolveResume } from "./yomichi-resume.js";

export const RESULT_AGE = 24 * 60 * 60 * 1000;

export function validVisit(row) {
  const saved = readingRecord(row, row?.lastReadAt);
  return !!saved && saved.chapterKey === row.chapterKey && saved.readerUrl === row.readerUrl &&
    saved.sourceSeriesKey === row.sourceSeriesKey;
}

export function currentResult(hint, from, now) {
  return hint?.from === from && Number.isSafeInteger(hint?.checkedAt) &&
    now >= hint.checkedAt && now - hint.checkedAt < RESULT_AGE;
}

// A clicked Next is useful only after Y1 confirms the destination. Apply the
// same adjacency, season and edition checks as discovery, including decimals.
function followsClick(from, to, click) {
  if (!click || !from || click.from !== from.chapterKey || click.to !== to.chapterKey ||
      !Number.isSafeInteger(click.at) || click.stamp !== from.lastReadAt || click.at < from.lastReadAt || click.at > to.lastReadAt ||
      to.lastReadAt - click.at > 60000 || from.sourceSeriesKey !== to.sourceSeriesKey) return false;
  const a = visitEnd(from), b = visitEnd(to);
  if (!a || !b) return false;
  return resolveResume({ reference: from, origin: new URL(a.url).origin, entries: [a, b],
    order: "ascending", complete: false }, click).status === "ready";
}

export function afterVisit(state, latest, primary, row, click) {
  const key = row.sourceSeriesKey;
  if (latest && compareReadingVisits(latest, row) < 0) return state;
  const old = state ?? { sourceSeriesKey: key, primary: latest?.chapterKey, revision: 0 };
  const next = { ...old, revision: old.revision + 1 };
  const hint = old.hint;
  if (next.hint && !currentResult(next.hint, old.primary, row.lastReadAt)) delete next.hint;
  if (old.primary === row.chapterKey) {
    if (primary && primary.chapterLabel !== row.chapterLabel) delete next.hint;
    return next;
  }
  const verified = currentResult(hint, old.primary, row.lastReadAt) &&
    hint.sourceKey === key && hint.next?.url === row.chapterKey;
  if (!old.primary || verified || followsClick(primary, row, click)) {
    next.primary = row.chapterKey;
    next.alternate = old.primary ?? null;
    delete next.hint;
  } else {
    // No verified edge. Preserve both choices even for a higher number.
    next.alternate = row.chapterKey;
  }
  return next;
}

export function resultFor(reply, now) {
  const { decision, scan, chapterKey, sourceKey } = reply;
  const same = scan?.entries[decision?.same];
  if (!same || !readingUrl(same.url) || !sourceKey || !chapterKey) return null;
  const next = scan.entries[decision.next];
  if (decision.status === "ready") {
    if (!next || readingUrl(next.url) !== next.url || new URL(next.url).origin !== scan.origin) return null;
  } else if (decision.status !== "no_next_visible" || scan.generic ||
      (!scan.complete && decision.reason !== "verified_latest")) return null;
  return { from: chapterKey, sourceKey, workId: reply.workId ?? null, anchor: same.url,
    checkedAt: now, reason: decision.reason, next: next ?? null };
}

export function sameResult(a, b) {
  return !!a && !!b && a.from === b.from && a.sourceKey === b.sourceKey &&
    a.workId === b.workId && a.anchor === b.anchor && a.reason === b.reason &&
    ["url", "label", "language", "edition"].every(key => a.next?.[key] === b.next?.[key]);
}

// Only propose another source when a linked, consented watch proved a
// successor for this exact reading decision. Never transfer progress here.
function fallbackHint(members, row, workId, matches, enabled, now, groupId) {
  if (!workId) return;
  const from = visitEnd(row);
  let best;
  for (const { watch, row: target } of members) {
    if (!watch || !groupId || watch.groupId !== groupId || watch.primarySource !== false || watch.paused || watch.conflict || watch.failure ||
        !watch.scope || !watch.verifiedAnchor || !watch.nextToRead?.url ||
        watch.anchorKey !== row.sourceSeriesKey || watch.chapterKey !== row.chapterKey ||
        watch.sourceKey !== target.sourceSeriesKey || !enabled.has(watch.sourceKey) ||
        readingUrl(watch.nextToRead.url) !== watch.nextToRead.url ||
        new URL(watch.nextToRead.url).origin !== new URL(target.readerUrl).origin ||
        !matches.some(pair => pair.ends.some(e => sameEndpoint(e, from)) && pair.ends.some(e =>
          e.key === watch.sourceKey && e.url === watch.verifiedAnchor &&
          e.language === watch.language && e.edition === watch.edition))) continue;
    const candidate = { from: row.chapterKey, sourceKey: watch.sourceKey, workId, anchor: watch.verifiedAnchor,
      next: watch.nextToRead, reason: "verified_neighbor", checkedAt: watch.lastSuccess };
    if (currentResult(candidate, row.chapterKey, now) && (!best || best.checkedAt < candidate.checkedAt)) best = candidate;
  }
  return best;
}

// Each member is a separately validated local source. Only a direct match
// between the two primary URLs can remove ambiguity without an explicit pick.
export function chooseContinuation(members, workId, matches, enabled, now) {
  const ordered = members.filter(m => validVisit(m.row)).sort((a, b) => compareReadingVisits(a.row, b.row));
  if (!ordered.length) return { action: "unavailable", reason: "invalid_visit" };
  const selected = workId && ordered.find(m => m.state?.selectedWork === workId);
  const main = selected || ordered[0];
  const { row, point, state } = main;
  const ambiguous = !selected && ordered.some(other => other !== main &&
    !matches.some(pair => [main, other].every(m => {
      const endpoint = visitEnd(m.row);
      return pair.ends.some(end => sameEndpoint(end, endpoint));
    })));
  const position = validPosition(point) && point.chapterKey === row.chapterKey &&
    point.sourceSeriesKey === row.sourceSeriesKey ? point : null;
  const base = { row, position, alternate: main.alternate, sourceKey: row.sourceSeriesKey };
  if (ambiguous) return { ...base, action: "choose", reason: "different_sources" };
  if (!enabled.has(row.sourceSeriesKey)) return { ...base, action: "open", reason: "access_disabled" };
  let hint = state?.hint;
  let usable = currentResult(hint, row.chapterKey, now) && enabled.has(hint.sourceKey) &&
    (hint.sourceKey === row.sourceSeriesKey ? hint.anchor === row.chapterKey :
      workId && hint.workId === workId && matches.some(pair =>
        pair.ends.some(e => e.key === hint.sourceKey && e.url === hint.anchor) &&
        pair.ends.some(e => sameEndpoint(e, visitEnd(row)))));
  const primaryWatch = members.find(m => m.watch?.primarySource)?.watch;
  if (primaryWatch && !primaryWatch.conflict && (!usable || !hint.next || primaryWatch.failure || primaryWatch.paused ||
      !enabled.has(primaryWatch.sourceKey))) {
    const other = fallbackHint(members, row, workId, matches, enabled, now, primaryWatch.groupId);
    if (other) {
      base.fallback = true;
      hint = other;
      usable = true;
    }
  }
  // Keep a verified successor as an optional choice on readers where
  // the end cannot be proved. The primary action remains the saved chapter.
  if (usable) base.hint = hint;
  if (!position) return { ...base, action: "open", reason: "visit_only" };
  if (position.reachedEnd !== true) return { ...base, action: "resume", reason: "position" };
  if (!usable) return { ...base, action: "find", reason: "reached_end" };
  return { ...base, hint, sourceKey: hint.sourceKey, action: hint.next ? "next" : "check", reason: hint.reason };
}
