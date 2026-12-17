// Custom Glossary parser, fingerprint, and token-efficient OCR-tolerant relevance filter.
// Shared across popup UI (count), content cache keys (fingerprint), and background LLM prompts.

const CJK_RE = /[\u3000-\u9fff\uac00-\ud7af]/;
const MAX_ENTRIES = 200;

function splitGlossaryLine(line) {
  for (const sep of ["=>", "->", "="]) {
    const idx = line.indexOf(sep);
    if (idx > 0) {
      return [line.slice(0, idx), line.slice(idx + sep.length)];
    }
  }
  const colonIdx = line.indexOf(":");
  if (colonIdx > 0) {
    return [line.slice(0, colonIdx), line.slice(colonIdx + 1)];
  }
  return null;
}

// Parse "Source = Target" lines (also accepts ->, =>, :), skipping blanks and # / // comments.
export function parseGlossary(rawText, { maxEntries = MAX_ENTRIES } = {}) {
  const text = String(rawText || "");
  if (!text.trim()) return [];
  const byKey = new Map();
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const parts = splitGlossaryLine(line);
    if (!parts) continue;
    const source = parts[0].trim().slice(0, 80);
    const target = parts[1].trim().slice(0, 100);
    if (!source || !target) continue;
    const key = source.toLowerCase();
    byKey.delete(key);
    byKey.set(key, { source, target });
    if (byKey.size >= maxEntries) break;
  }
  return [...byKey.values()];
}

// Short deterministic FNV-1a hash of normalized glossary entries for cache invalidation.
export function glossaryFingerprint(rawText) {
  const entries = Array.isArray(rawText) ? rawText : parseGlossary(rawText);
  if (!entries.length) return "0";
  const canonical = entries
    .map((e) => `${String(e.source || "").trim().toLowerCase()}=${String(e.target || "").trim()}`)
    .sort()
    .join("\n");
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function normalizeOcrHomoglyphs(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
    .replace(/cl/g, "d")
    .replace(/[1l|]/g, "i")
    .replace(/0/g, "o")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/8/g, "b");
}

function compactForm(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[\s\-_.'’"“”]+/g, "");
}

function boundedEditDistance(a, b, maxDist) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  let prev = new Int32Array(lb + 1);
  let curr = new Int32Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;
  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function tokenizeLatin(text) {
  return String(text || "")
    .toLowerCase()
    .match(/[a-z0-9\u00c0-\u024f]+/g) || [];
}

// Keep LLM prompts token-efficient: small glossaries (<= alwaysIncludeLimit) are always sent in
// full, while large glossaries filter down to entries matching page text or previous context
// (including minor OCR homoglyph/spelling typos like "Tang S4n" or "Spirt Ring").
export function selectRelevantGlossary(
  entriesOrRaw,
  texts = [],
  previousContext = [],
  { alwaysIncludeLimit = 15, maxSelected = 30 } = {},
) {
  const entries = Array.isArray(entriesOrRaw) ? entriesOrRaw : parseGlossary(entriesOrRaw);
  if (!entries.length) return [];
  if (entries.length <= alwaysIncludeLimit) return entries.slice(0, maxSelected);

  const chunks = [];
  for (const t of texts || []) {
    if (t) chunks.push(String(t));
  }
  for (const p of previousContext || []) {
    if (p?.s) chunks.push(String(p.s));
    if (p?.t) chunks.push(String(p.t));
  }
  if (!chunks.length) return [];

  const lowerJoined = chunks.join(" ").toLowerCase();
  const compactJoined = compactForm(lowerJoined);
  const homoCompactJoined = normalizeOcrHomoglyphs(compactJoined);
  const pageTokens = tokenizeLatin(lowerJoined).map(normalizeOcrHomoglyphs);

  const exactHits = [];
  const fuzzyHits = [];

  for (const entry of entries) {
    const srcLower = entry.source.toLowerCase();
    const srcCompact = compactForm(srcLower);
    if (!srcCompact) continue;

    if (lowerJoined.includes(srcLower) || (srcCompact.length >= 3 && compactJoined.includes(srcCompact))) {
      exactHits.push(entry);
      continue;
    }

    const srcHomoCompact = normalizeOcrHomoglyphs(srcCompact);
    if (srcHomoCompact.length >= 4 && homoCompactJoined.includes(srcHomoCompact)) {
      fuzzyHits.push(entry);
      continue;
    }

    if (CJK_RE.test(srcCompact)) {
      if (srcCompact.length >= 3) {
        const len = srcCompact.length;
        let matched = false;
        for (let pos = 0; pos <= compactJoined.length - len; pos += 1) {
          if (boundedEditDistance(srcCompact, compactJoined.slice(pos, pos + len), 1) <= 1) {
            matched = true;
            break;
          }
        }
        if (matched) fuzzyHits.push(entry);
      }
      continue;
    }

    const termTokens = tokenizeLatin(srcLower).map(normalizeOcrHomoglyphs);
    if (!termTokens.length || termTokens.length > 4 || srcHomoCompact.length < 4) continue;
    const maxDist = srcHomoCompact.length >= 8 ? 2 : 1;
    const k = termTokens.length;
    let matched = false;
    for (let i = 0; i <= pageTokens.length - k; i += 1) {
      let cand = "";
      for (let j = 0; j < k; j += 1) cand += pageTokens[i + j];
      if (boundedEditDistance(srcHomoCompact, cand, maxDist) <= maxDist) {
        matched = true;
        break;
      }
    }
    if (matched) fuzzyHits.push(entry);
  }

  exactHits.sort((a, b) => b.source.length - a.source.length);
  fuzzyHits.sort((a, b) => b.source.length - a.source.length);
  return [...exactHits, ...fuzzyHits].slice(0, maxSelected);
}
