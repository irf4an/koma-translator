import { readPopupReading } from "../shared/yomichi-db.js";
import { validPosition } from "../shared/yomichi-position.js";
import { buildReadingIdentity, compareReadingVisits } from "../shared/yomichi-identity.js";

// Keep only what the popup can display. Never pick a winner among several
// suggestions, or use the current site's newer visit as the other site's.
export function popupHint(snapshot) {
  if (!snapshot) return null;
  const { sourceKey, rows } = snapshot;
  const identity = buildReadingIdentity(rows, snapshot);
  const group = identity.groupFor(sourceKey);
  if (!group) return null;
  let source;
  if (group.workId) {
    const current = group.sources.find(item => item.key === sourceKey);
    source = group.sources.filter(item => item.host !== current.host)
      .sort((a, b) => compareReadingVisits(a.latest, b.latest))[0];
  } else {
    const matches = identity.candidatesFor(sourceKey);
    if (matches.length > 1) return { count: matches.length };
    source = matches[0]?.to;
  }
  if (!source) return null;
  const { chapterLabel, lastReadAt } = source.latest;
  if (!source.host || !chapterLabel || !Number.isSafeInteger(lastReadAt) ||
      lastReadAt <= 0 || !Number.isFinite(new Date(lastReadAt).getTime())) return null;
  return { linked: !!group.workId, host: source.host, chapterLabel, lastReadAt };
}

export async function lookupHint(url, reading, onPosition) {
  const snapshot = await readPopupReading(url, reading, !!onPosition);
  if (onPosition && validPosition(snapshot?.position)) onPosition(snapshot.position);
  return popupHint(snapshot);
}
