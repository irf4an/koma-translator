import { compareReadingVisits } from "./yomichi-identity.js";

// Only a new chapter can announce a first visit or a change of site.
// Progress selection and chapter numbering are independent of visit order.
export function readerNotice(row, previous) {
  if (!previous.every(Boolean)) return false;
  if (!previous.length) return true;
  const latest = previous.reduce((a, b) => compareReadingVisits(a, b) < 0 ? a : b);
  return latest.lastReadAt < row.lastReadAt &&
    latest.sourceSeriesKey.split("|")[0] !== row.sourceSeriesKey.split("|")[0];
}
