// Browser fixture only. Inspect all visits in the same transaction as the
// link decisions so tests can detect changes to non-primary chapters too.
import { result, withHistory } from "../../src/shared/yomichi-store.js";

export function fullSnapshot({ includeMatches = false } = {}) {
  return withHistory(["chapters", "works", "dismissals", "matches"], "readonly", async db => {
    const [rows, works, dismissals, matches] = await Promise.all([
      result(db.chapters.index("recent").getAll()), result(db.works.getAll()),
      result(db.dismissals.getAllKeys()), includeMatches && result(db.matches.getAll()),
    ]);
    const snapshot = { rows: rows.reverse(), works, dismissals };
    if (includeMatches) snapshot.matches = matches;
    return snapshot;
  });
}
