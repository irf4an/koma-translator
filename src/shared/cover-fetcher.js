// Official manga/manhwa/manhua cover resolver:
// 1) Site-provided page cover (og:image / twitter:image, excluding site logos)
// 2) MyAnimeList (Jikan v4, SFW-filtered)
// 3) AniList GraphQL (type: MANGA, isAdult: false)
// Also exposes candidate search for the interactive Cover Picker in Offline Library.

const JIKAN_MANGA_SEARCH = "https://api.jikan.moe/v4/manga";
const ANILIST_GRAPHQL = "https://graphql.anilist.co";
const DEFAULT_TIMEOUT_MS = 6000;

const SITE_LOGO_RE =
  /(?:^|[/._-])(?:logo|favicon|apple-touch-icon|site-icon|brand|og[-_]?default|default[-_]?og|share[-_]?image|placeholder|avatar|banner[-_]?site)(?:[/._?-]|$)/i;
const ADULT_GENRE_RE = /\b(?:hentai|erotica)\b/i;

export function cleanTitleForCoverSearch(rawTitle = "") {
  return String(rawTitle || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:official|colored|color|raw|manga|manhwa|manhua|webtoon|digital|scan|scans)\)/gi, " ")
    .replace(/\b(?:read\s+online|manga\s+raw|raw\s+manga)\b/gi, " ")
    .replace(/\s*[-–—|•:]+\s*(?:chapter|chap|ch\.?|episode|ep\.?|bab)\s*#?\s*\d+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isValidPageCoverUrl(rawUrl = "", baseUrl = "") {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || /^(?:javascript|data|blob):/i.test(trimmed)) return false;
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (SITE_LOGO_RE.test(parsed.pathname)) return false;
    if (/\.svg(?:$|[?#])/i.test(parsed.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function extractPageCoverUrl(doc = null, baseUrl = "") {
  if (!doc || typeof doc.querySelector !== "function") return "";
  const selectors = [
    'meta[property="og:image"]',
    'meta[property="og:image:secure_url"]',
    'meta[name="twitter:image"]',
    'meta[name="twitter:image:src"]',
    'link[rel="image_src"]',
  ];
  for (const sel of selectors) {
    const node = doc.querySelector(sel);
    const raw = node?.getAttribute?.("content") || node?.getAttribute?.("href") || "";
    if (isValidPageCoverUrl(raw, baseUrl)) {
      try {
        return baseUrl ? new URL(raw, baseUrl).href : new URL(raw).href;
      } catch {}
    }
  }
  return "";
}

function normalizeForMatch(text = "") {
  return String(text || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreTitlePair(queryNorm, candNorm) {
  if (!queryNorm || !candNorm) return 0;
  if (queryNorm === candNorm) return 1.0;
  if (candNorm.includes(queryNorm) || queryNorm.includes(candNorm)) {
    const ratio = Math.min(queryNorm.length, candNorm.length) / Math.max(queryNorm.length, candNorm.length);
    return 0.72 + 0.25 * ratio;
  }
  const qTokens = new Set(queryNorm.split(" ").filter(Boolean));
  const cTokens = new Set(candNorm.split(" ").filter(Boolean));
  if (!qTokens.size || !cTokens.size) return 0;
  let hits = 0;
  for (const tok of qTokens) {
    if (cTokens.has(tok)) hits += 1;
  }
  if (!hits) return 0;
  const precision = hits / cTokens.size;
  const recall = hits / qTokens.size;
  return (2 * precision * recall) / (precision + recall);
}

export function pickBestCoverCandidate(queryTitle, candidates = [], { minScore = 0.45 } = {}) {
  const queryNorm = normalizeForMatch(cleanTitleForCoverSearch(queryTitle));
  if (!queryNorm || !Array.isArray(candidates) || !candidates.length) return null;

  let best = null;
  let bestScore = 0;

  for (const cand of candidates) {
    if (!cand?.coverUrl) continue;
    const titles = Array.isArray(cand.titles) ? cand.titles : [];
    let candBest = 0;
    for (const t of titles) {
      const s = scoreTitlePair(queryNorm, normalizeForMatch(t));
      if (s > candBest) candBest = s;
    }
    if (candBest > bestScore) {
      bestScore = candBest;
      best = cand;
    }
  }

  return best && bestScore >= minScore ? { ...best, score: bestScore } : null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const extSignal = options.signal;
  const onExtAbort = () => controller.abort();
  if (extSignal) {
    if (extSignal.aborted) throw new DOMException("aborted", "AbortError");
    extSignal.addEventListener("abort", onExtAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    extSignal?.removeEventListener("abort", onExtAbort);
  }
}

function isJikanItemAdult(item) {
  const genreLists = [item?.explicit_genres, item?.genres, item?.themes, item?.demographics];
  for (const list of genreLists) {
    if (!Array.isArray(list)) continue;
    if (list.some((g) => ADULT_GENRE_RE.test(String(g?.name || "")))) return true;
  }
  return false;
}

async function queryJikanMalCandidates(query, { signal } = {}) {
  const url = `${JIKAN_MANGA_SEARCH}?q=${encodeURIComponent(query)}&limit=6&sfw=true`;
  const res = await fetchWithTimeout(url, { signal, headers: { Accept: "application/json" } });
  if (!res.ok) return [];
  const json = await res.json();
  const rows = Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const item of rows) {
    if (isJikanItemAdult(item)) continue;
    const titles = [
      item.title,
      item.title_english,
      item.title_japanese,
      ...(Array.isArray(item.title_synonyms) ? item.title_synonyms : []),
      ...(Array.isArray(item.titles) ? item.titles.map((t) => t?.title) : []),
    ].filter(Boolean);
    const imgs = item.images || {};
    const coverUrl =
      imgs.webp?.large_image_url ||
      imgs.jpg?.large_image_url ||
      imgs.webp?.image_url ||
      imgs.jpg?.image_url ||
      "";
    if (!coverUrl) continue;
    out.push({
      title: item.title || item.title_english || query,
      titles,
      coverUrl,
      year: item.published?.prop?.from?.year || null,
      source: "MyAnimeList",
    });
  }
  return out;
}

async function queryAniListCandidates(query, { signal } = {}) {
  const gql = `
    query ($search: String) {
      Page(page: 1, perPage: 6) {
        media(search: $search, type: MANGA, isAdult: false) {
          title { romaji english native }
          synonyms
          startDate { year }
          coverImage { extraLarge large }
        }
      }
    }
  `;
  const res = await fetchWithTimeout(ANILIST_GRAPHQL, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query: gql, variables: { search: query } }),
  });
  if (!res.ok) return [];
  const json = await res.json();
  const rows = Array.isArray(json?.data?.Page?.media) ? json.data.Page.media : [];
  const out = [];
  for (const item of rows) {
    const titles = [
      item.title?.romaji,
      item.title?.english,
      item.title?.native,
      ...(Array.isArray(item.synonyms) ? item.synonyms : []),
    ].filter(Boolean);
    const coverUrl = item.coverImage?.extraLarge || item.coverImage?.large || "";
    if (!coverUrl) continue;
    out.push({
      title: item.title?.romaji || item.title?.english || item.title?.native || query,
      titles,
      coverUrl,
      year: item.startDate?.year || null,
      source: "AniList",
    });
  }
  return out;
}

export async function searchOfficialCoverCandidates(rawTitle, { signal } = {}) {
  const query = cleanTitleForCoverSearch(rawTitle);
  if (!query || query.toLowerCase() === "untitled" || query.length < 2) return [];

  const [malRes, aniRes] = await Promise.all([
    queryJikanMalCandidates(query, { signal }).catch(() => []),
    queryAniListCandidates(query, { signal }).catch(() => []),
  ]);

  const queryNorm = normalizeForMatch(query);
  const combined = [...malRes, ...aniRes].map((cand) => {
    let best = 0;
    for (const t of cand.titles || []) {
      const s = scoreTitlePair(queryNorm, normalizeForMatch(t));
      if (s > best) best = s;
    }
    return { ...cand, score: best };
  });

  combined.sort((a, b) => b.score - a.score);

  const deduped = [];
  const seenUrls = new Set();
  for (const item of combined) {
    if (!item.coverUrl || seenUrls.has(item.coverUrl)) continue;
    seenUrls.add(item.coverUrl);
    deduped.push(item);
    if (deduped.length >= 8) break;
  }
  return deduped;
}

export async function fetchCoverBlobFromUrl(coverUrl, { signal } = {}) {
  if (!coverUrl) return null;
  try {
    const imgRes = await fetchWithTimeout(coverUrl, { signal }, DEFAULT_TIMEOUT_MS + 2000);
    if (!imgRes.ok) return null;
    const contentType = String(imgRes.headers.get("content-type") || "").toLowerCase();
    if (contentType && !contentType.startsWith("image/")) return null;
    const blob = await imgRes.blob();
    if (!blob || blob.size < 1024) return null;
    return blob;
  } catch {
    return null;
  }
}

export async function fetchOfficialMangaCoverBlob(rawTitle, { pageCoverUrl = "", signal } = {}) {
  // Priority 1: Official series poster directly from the manga page metadata (og:image / twitter:image).
  if (pageCoverUrl && isValidPageCoverUrl(pageCoverUrl)) {
    const pageBlob = await fetchCoverBlobFromUrl(pageCoverUrl, { signal });
    if (pageBlob) {
      return { blob: pageBlob, source: "site", coverUrl: pageCoverUrl };
    }
  }

  const query = cleanTitleForCoverSearch(rawTitle);
  if (!query || query.toLowerCase() === "untitled" || query.length < 2) return null;

  // Priority 2: MyAnimeList (Jikan v4 SFW) -> Priority 3: AniList (isAdult: false).
  // For very generic single-word titles (e.g. "utopia"), require a high-confidence match
  // and skip ambiguous auto-picks so clean untranslated page-1 cover wins instead of a wrong manga.
  const queryNorm = normalizeForMatch(query);
  const tokenCount = queryNorm.split(" ").filter(Boolean).length;
  const minScore = tokenCount <= 1 && queryNorm.length <= 8 ? 0.95 : 0.45;

  let match = null;
  try {
    const malCands = await queryJikanMalCandidates(query, { signal });
    if (tokenCount <= 1 && queryNorm.length <= 8) {
      const exactCount = malCands.filter((c) =>
        (c.titles || []).some((t) => normalizeForMatch(t) === queryNorm),
      ).length;
      if (exactCount === 1) {
        match = pickBestCoverCandidate(query, malCands, { minScore });
      }
    } else {
      match = pickBestCoverCandidate(query, malCands, { minScore });
    }
  } catch {}

  if (!match) {
    try {
      const aniCands = await queryAniListCandidates(query, { signal });
      if (tokenCount <= 1 && queryNorm.length <= 8) {
        const exactCount = aniCands.filter((c) =>
          (c.titles || []).some((t) => normalizeForMatch(t) === queryNorm),
        ).length;
        if (exactCount === 1) {
          match = pickBestCoverCandidate(query, aniCands, { minScore });
        }
      } else {
        match = pickBestCoverCandidate(query, aniCands, { minScore });
      }
    } catch {}
  }

  if (!match?.coverUrl) return null;
  const blob = await fetchCoverBlobFromUrl(match.coverUrl, { signal });
  if (!blob) return null;
  return { blob, source: match.source, coverUrl: match.coverUrl };
}
