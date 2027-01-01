// Official manga/manhwa/manhua cover & metadata resolver:
// 1) Site-provided page cover (og:image / twitter:image, excluding site logos)
// 2) AniList GraphQL (type: MANGA, isAdult: false) — fast & covers Manga/Manhwa/Manhua/One-shots
// 3) MyAnimeList (Jikan v4, SFW-filtered) fallback with short timeout
// Also exposes candidate search (with rich metadata) for the Cover Picker in Offline Library.

const JIKAN_MANGA_SEARCH = "https://api.jikan.moe/v4/manga";
const ANILIST_GRAPHQL = "https://graphql.anilist.co";
const MANGABAKA_API = "https://api.mangabaka.org/v1";
const MANGADEX_API = "https://api.mangadex.org/manga";
const DEFAULT_TIMEOUT_MS = 6000;
const JIKAN_TIMEOUT_MS = 3200;
const TRACKER_TIMEOUT_MS = 3500;
const MANGADEX_TIMEOUT_MS = 2500;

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

export function extractSlugSearchHint(sourceUrl = "", title = "") {
  if (!sourceUrl) return "";
  try {
    const parsed = new URL(sourceUrl);
    const segments = parsed.pathname.split("/").map((s) => decodeURIComponent(s).trim()).filter(Boolean);
    const containers = new Set(["title", "titles", "manga", "series", "comic", "manhwa", "manhua", "webtoon"]);
    let rawSlug = "";
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (containers.has(segments[i].toLowerCase())) {
        rawSlug = segments[i + 1];
        break;
      }
    }
    if (!rawSlug) return "";
    // Strip leading short alphanumeric site ID prefix containing at least one digit (e.g. "0m3m3-utopia-yugureuchusen").
    const stripped = rawSlug.replace(/^(?=[a-z0-9]*\d)[a-z0-9]{4,7}-(?=[a-z])/i, "");
    const hint = stripped.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    if (!hint) return "";
    const hintTokens = normalizeForMatch(hint).split(" ").filter(Boolean);
    const titleTokens = normalizeForMatch(cleanTitleForCoverSearch(title)).split(" ").filter(Boolean);
    return hintTokens.length > titleTokens.length ? hint : "";
  } catch {
    return "";
  }
}

export function cleanSynopsisText(raw = "") {
  return String(raw || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\[Written by MAL Rewrite\]/gi, "")
    .replace(/\(Source:[^)]+\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeAuthorName(raw = "") {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const commaParts = clean.split(",");
  if (commaParts.length === 2 && commaParts[0].trim() && commaParts[1].trim()) {
    return `${commaParts[1].trim()} ${commaParts[0].trim()}`;
  }
  return clean;
}

function dedupeStrings(items = [], exclude = "") {
  const excludeNorm = normalizeForMatch(exclude);
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const key = normalizeForMatch(clean);
    if (!key || key === excludeNorm || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function mapJikanStatus(raw = "") {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "finished") return "Finished";
  if (s === "publishing") return "Publishing";
  if (s.includes("hiatus")) return "On Hiatus";
  if (s.includes("discontinued")) return "Cancelled";
  if (s.includes("not yet")) return "Upcoming";
  return String(raw || "").trim();
}

function mapAniListFormat(format = "", country = "") {
  const fmt = String(format || "").toUpperCase();
  const c = String(country || "").toUpperCase();
  if (fmt === "ONE_SHOT") return "One-shot";
  if (fmt === "NOVEL") return "Novel";
  if (c === "KR") return "Manhwa";
  if (c === "CN" || c === "TW") return "Manhua";
  return "Manga";
}

function mapAniListStatus(raw = "") {
  const s = String(raw || "").toUpperCase();
  if (s === "FINISHED") return "Finished";
  if (s === "RELEASING") return "Publishing";
  if (s === "HIATUS") return "On Hiatus";
  if (s === "CANCELLED") return "Cancelled";
  if (s === "NOT_YET_RELEASED") return "Upcoming";
  return "";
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
    if (!cand?.coverUrl && !cand?.meta) continue;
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

function normalizeRomajiLoose(text = "") {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .replace(/uu+/g, "u")
    .replace(/ou+/g, "o")
    .replace(/oo+/g, "o")
    .replace(/aa+/g, "a")
    .replace(/ii+/g, "i")
    .replace(/ee+/g, "e");
}

export function pickBestMetadataCandidate(
  queryTitle,
  candidates = [],
  { sourceUrl = "", minScore = 0.45 } = {},
) {
  const queryNorm = normalizeForMatch(cleanTitleForCoverSearch(queryTitle));
  if (!queryNorm || !Array.isArray(candidates) || !candidates.length) return null;

  const queryTokens = new Set(queryNorm.split(" ").filter(Boolean));
  const slugHint = extractSlugSearchHint(sourceUrl, queryTitle);
  const extraHintTokens = slugHint
    ? normalizeForMatch(slugHint)
        .split(" ")
        .filter((tok) => tok.length >= 3 && !queryTokens.has(tok))
        .map((tok) => normalizeRomajiLoose(tok))
        .filter(Boolean)
    : [];

  let best = null;
  let bestScore = -1;

  for (const cand of candidates) {
    if (!cand?.coverUrl && !cand?.meta) continue;
    const titles = Array.isArray(cand.titles) ? cand.titles : [];
    let titleScore = 0;
    for (const t of titles) {
      const s = scoreTitlePair(queryNorm, normalizeForMatch(t));
      if (s > titleScore) titleScore = s;
    }
    if (titleScore < minScore) continue;

    let hintBonus = 0;
    if (extraHintTokens.length) {
      const haystack = [
        ...(Array.isArray(cand.meta?.storyAuthors) ? cand.meta.storyAuthors : []),
        ...(Array.isArray(cand.meta?.artAuthors) ? cand.meta.artAuthors : []),
        ...titles,
      ].map((s) => normalizeRomajiLoose(s));
      const matched = extraHintTokens.some((ht) =>
        haystack.some((h) => h && (h.includes(ht) || ht.includes(h))),
      );
      if (matched) hintBonus = 0.35;
    }

    const popCount = Number(cand.meta?.popularityCount) || 0;
    const popBonus = Math.min(0.06, Math.log10(popCount + 1) * 0.012);
    const synBonus = cand.meta?.synopsis ? 0.02 : 0;
    const recencyBonus = Number(cand.year) >= 2000 ? 0.02 : 0;
    const totalScore = titleScore + hintBonus + popBonus + synBonus + recencyBonus;

    if (totalScore > bestScore) {
      bestScore = totalScore;
      best = cand;
    }
  }

  return best ? { ...best, score: bestScore } : null;
}

async function queryJikanMalCandidates(query, { signal, timeoutMs = JIKAN_TIMEOUT_MS } = {}) {
  const url = `${JIKAN_MANGA_SEARCH}?q=${encodeURIComponent(query)}&limit=6&sfw=true`;
  const res = await fetchWithTimeout(
    url,
    { signal, headers: { Accept: "application/json" } },
    timeoutMs,
  );
  if (!res.ok) return [];
  const json = await res.json();
  const rows = Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const item of rows) {
    if (isJikanItemAdult(item)) continue;
    const displayTitle = item.title || item.title_english || query;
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

    const rawAuthors = Array.isArray(item.authors)
      ? item.authors.map((a) => normalizeAuthorName(a?.name)).filter(Boolean)
      : [];
    const authors = dedupeStrings(rawAuthors);
    const year = item.published?.prop?.from?.year || null;
    const score = typeof item.score === "number" && item.score > 0 ? Number(item.score.toFixed(1)) : null;

    const genres = dedupeStrings([
      ...(Array.isArray(item.demographics) ? item.demographics.map((g) => g?.name) : []),
      ...(Array.isArray(item.genres) ? item.genres.map((g) => g?.name) : []),
    ]);
    const themes = dedupeStrings(
      Array.isArray(item.themes) ? item.themes.map((t) => t?.name) : [],
    );

    const meta = {
      format: String(item.type || "Manga").trim() || "Manga",
      year,
      status: mapJikanStatus(item.status),
      safe: true,
      storyAuthors: authors,
      artAuthors: authors,
      altTitles: dedupeStrings(titles, displayTitle),
      score,
      scoreCount: Number(item.scored_by) || null,
      popularityCount: Number(item.members) || null,
      popularityLabel: Number(item.members) > 0 ? "members" : "",
      synopsis: cleanSynopsisText(item.synopsis || ""),
      genres,
      themes,
      tags: [],
      malId: Number(item.mal_id) || null,
      anilistId: null,
      malUrl: typeof item.url === "string" && item.url.startsWith("http") ? item.url : "",
      anilistUrl: "",
      mangaUpdatesUrl: "",
      mangadexUrl: "",
      mangabakaUrl: "",
      source: "MyAnimeList",
    };

    out.push({
      title: displayTitle,
      titles,
      coverUrl,
      year,
      source: "MyAnimeList",
      meta,
    });
  }
  return out;
}

async function queryAniListCandidates(query, { signal } = {}) {
  const gql = `
    query ($search: String) {
      Page(page: 1, perPage: 6) {
        media(search: $search, type: MANGA, isAdult: false) {
          id
          idMal
          siteUrl
          format
          countryOfOrigin
          status
          averageScore
          meanScore
          favourites
          popularity
          genres
          tags {
            name
            category
            rank
            isMediaSpoiler
            isGeneralSpoiler
          }
          description(asHtml: false)
          title { romaji english native }
          synonyms
          startDate { year }
          coverImage { extraLarge large }
          staff(perPage: 10) {
            edges {
              role
              node { name { full } }
            }
          }
        }
      }
    }
  `;
  const res = await fetchWithTimeout(ANILIST_GRAPHQL, {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query: gql, variables: { search: query } }),
  });
  if (!res.ok) throw new Error("AniList unavailable");
  const json = await res.json();
  if (json.errors?.length) throw new Error("AniList unavailable");
  const rows = Array.isArray(json?.data?.Page?.media) ? json.data.Page.media : [];
  const out = [];
  for (const item of rows) {
    const displayTitle = item.title?.romaji || item.title?.english || item.title?.native || query;
    const titles = [
      item.title?.romaji,
      item.title?.english,
      item.title?.native,
      ...(Array.isArray(item.synonyms) ? item.synonyms : []),
    ].filter(Boolean);
    const coverUrl = item.coverImage?.extraLarge || item.coverImage?.large || "";
    if (!coverUrl) continue;

    const storyAuthors = [];
    const artAuthors = [];
    const edges = Array.isArray(item.staff?.edges) ? item.staff.edges : [];
    for (const edge of edges) {
      const name = String(edge?.node?.name?.full || "").trim();
      if (!name) continue;
      const role = String(edge?.role || "").toLowerCase();
      if (/translator|lettering|editor|proofread|typeset/.test(role)) continue;
      if (role.includes("story") && role.includes("art")) {
        storyAuthors.push(name);
        artAuthors.push(name);
      } else if (role.includes("story") || role.includes("author") || role.includes("writer") || role.includes("original creator")) {
        storyAuthors.push(name);
      } else if (role.includes("art") || role.includes("illustrat")) {
        artAuthors.push(name);
      }
    }

    const year = item.startDate?.year || null;
    const rawScore =
      typeof item.averageScore === "number" && item.averageScore > 0
        ? item.averageScore
        : typeof item.meanScore === "number" && item.meanScore > 0
          ? item.meanScore
          : 0;
    const score = rawScore > 0 ? Number((rawScore / 10).toFixed(1)) : null;
    const favCount = Number(item.favourites) || 0;
    const popCount = Number(item.popularity) || 0;

    const rawTags = Array.isArray(item.tags)
      ? item.tags
          .filter((t) => t?.name && !t.isMediaSpoiler && !t.isGeneralSpoiler && (Number(t.rank) || 0) >= 55)
          .sort((a, b) => (Number(b.rank) || 0) - (Number(a.rank) || 0))
      : [];
    const demographicTags = rawTags
      .filter((t) => String(t.category || "").toLowerCase().startsWith("demographic"))
      .map((t) => t.name);
    const genres = dedupeStrings([
      ...demographicTags,
      ...(Array.isArray(item.genres) ? item.genres : []),
    ]);
    const themes = dedupeStrings(
      rawTags
        .filter((t) => String(t.category || "").toLowerCase().startsWith("theme"))
        .map((t) => t.name),
    ).slice(0, 6);
    const usedThemeSet = new Set([...genres, ...themes].map((s) => normalizeForMatch(s)));
    const tags = dedupeStrings(
      rawTags
        .filter((t) => {
          const cat = String(t.category || "").toLowerCase();
          if (cat.startsWith("demographic") || cat.startsWith("theme")) return false;
          return !usedThemeSet.has(normalizeForMatch(t.name));
        })
        .map((t) => t.name),
    ).slice(0, 10);

    const anilistUrl = typeof item.siteUrl === "string" && item.siteUrl.startsWith("http") ? item.siteUrl : "";
    const malUrl =
      typeof item.idMal === "number" && item.idMal > 0
        ? `https://myanimelist.net/manga/${item.idMal}`
        : "";

    const meta = {
      format: mapAniListFormat(item.format, item.countryOfOrigin),
      year,
      status: mapAniListStatus(item.status),
      safe: true,
      storyAuthors: dedupeStrings(storyAuthors),
      artAuthors: dedupeStrings(artAuthors),
      altTitles: dedupeStrings(titles, displayTitle),
      score,
      scoreCount: null,
      popularityCount: popCount > 0 ? popCount : favCount > 0 ? favCount : null,
      popularityLabel: popCount > 0 ? "members" : favCount > 0 ? "follows" : "",
      synopsis: cleanSynopsisText(item.description || ""),
      genres,
      themes,
      tags,
      anilistId: Number(item.id) || null,
      malId: Number(item.idMal) || null,
      malUrl,
      anilistUrl,
      mangaUpdatesUrl: "",
      mangadexUrl: "",
      mangabakaUrl: "",
      source: "AniList",
    };

    out.push({
      title: displayTitle,
      titles,
      coverUrl,
      year,
      source: "AniList",
      meta,
    });
  }
  return out;
}

export async function searchOfficialCoverCandidates(rawTitle, { signal, aniListOnly = false } = {}) {
  const query = cleanTitleForCoverSearch(rawTitle);
  if (!query || query.toLowerCase() === "untitled" || query.length < 2) return [];

  const ani = queryAniListCandidates(query, { signal });
  const aniPromise = aniListOnly ? ani : ani.catch(() => []);
  const malPromise = aniListOnly ? [] : queryJikanMalCandidates(query, { signal, timeoutMs: 2500 }).catch(() => []);
  const [aniRes, malRes] = await Promise.all([aniPromise, malPromise]);

  const queryNorm = normalizeForMatch(query);
  const combined = [...aniRes, ...malRes].map((cand) => {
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

function formatGenreTitleCase(raw = "") {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (/^sci-fi$/i.test(clean)) return "Sci-Fi";
  return clean.replace(/(^|[\s-])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
}

async function queryMangaBakaBySource(meta, query, { signal } = {}) {
  try {
    let series = null;
    if (meta?.anilistId) {
      const res = await fetchWithTimeout(
        `${MANGABAKA_API}/source/anilist/${meta.anilistId}`,
        { signal, headers: { Accept: "application/json" } },
        TRACKER_TIMEOUT_MS,
      );
      if (res.ok) {
        const json = await res.json();
        const list = Array.isArray(json?.data?.series) ? json.data.series : [];
        series = list[0] || null;
      }
    }
    if (!series && query) {
      const res = await fetchWithTimeout(
        `${MANGABAKA_API}/series/search?q=${encodeURIComponent(query)}&limit=3`,
        { signal, headers: { Accept: "application/json" } },
        TRACKER_TIMEOUT_MS,
      );
      if (res.ok) {
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        const queryNorm = normalizeForMatch(query);
        for (const row of rows) {
          if (row?.content_rating === "erotica" || row?.content_rating === "pornographic") continue;
          const names = [row?.title, row?.romanized_title, row?.native_title].filter(Boolean);
          if (names.some((n) => scoreTitlePair(queryNorm, normalizeForMatch(n)) >= 0.78)) {
            series = row;
            break;
          }
        }
      }
    }
    return series;
  } catch {
    return null;
  }
}

async function queryMangaDexUrl(meta, query, { signal } = {}) {
  if (!query) return "";
  try {
    const url =
      `${MANGADEX_API}?title=${encodeURIComponent(query)}&limit=5` +
      `&contentRating[]=safe&contentRating[]=suggestive`;
    const res = await fetchWithTimeout(
      url,
      { signal, headers: { Accept: "application/json" } },
      MANGADEX_TIMEOUT_MS,
    );
    if (!res.ok) return "";
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const queryNorm = normalizeForMatch(query);
    const targetAl = meta?.anilistId ? String(meta.anilistId) : "";
    const targetMal = meta?.malId ? String(meta.malId) : "";

    for (const row of rows) {
      const links = row?.attributes?.links || {};
      if ((targetAl && String(links.al || "") === targetAl) || (targetMal && String(links.mal || "") === targetMal)) {
        return row.id ? `https://mangadex.org/title/${row.id}` : "";
      }
    }
    for (const row of rows) {
      const attrs = row?.attributes || {};
      const titleVals = [
        ...Object.values(attrs.title || {}),
        ...(Array.isArray(attrs.altTitles) ? attrs.altTitles.flatMap((o) => Object.values(o || {})) : []),
      ].filter(Boolean);
      if (titleVals.some((t) => scoreTitlePair(queryNorm, normalizeForMatch(t)) >= 0.8)) {
        return row.id ? `https://mangadex.org/title/${row.id}` : "";
      }
    }
    return "";
  } catch {
    return "";
  }
}

export async function enrichMetaWithCrossTrackers(meta, rawTitle, { signal } = {}) {
  if (!meta) return null;
  const query = cleanTitleForCoverSearch(rawTitle);
  const [mbSeries, mdUrl] = await Promise.all([
    queryMangaBakaBySource(meta, query, { signal }),
    queryMangaDexUrl(meta, query, { signal }),
  ]);

  const out = { ...meta, trackersV2: true };

  if (mbSeries) {
    if (typeof mbSeries.canonical_url === "string" && mbSeries.canonical_url.startsWith("http")) {
      out.mangabakaUrl = mbSeries.canonical_url;
    } else if (mbSeries.id) {
      out.mangabakaUrl = `https://mangabaka.org/${mbSeries.id}`;
    }

    const src = mbSeries.source || {};
    const muId = src.manga_updates?.id;
    if (muId) {
      out.mangaUpdatesUrl = `https://www.mangaupdates.com/series/${encodeURIComponent(String(muId))}`;
    }
    if (!out.malUrl && src.my_anime_list?.id) {
      out.malUrl = `https://myanimelist.net/manga/${src.my_anime_list.id}`;
    }
    if (!out.anilistUrl && src.anilist?.id) {
      out.anilistUrl = `https://anilist.co/manga/${src.anilist.id}`;
    }

    if (Array.isArray(mbSeries.genres) && mbSeries.genres.length) {
      out.genres = dedupeStrings([
        ...(Array.isArray(out.genres) ? out.genres : []),
        ...mbSeries.genres.map(formatGenreTitleCase),
      ]);
    }
    if (Array.isArray(mbSeries.tags) && mbSeries.tags.length) {
      const existingNorm = new Set(
        [
          ...(Array.isArray(out.genres) ? out.genres : []),
          ...(Array.isArray(out.themes) ? out.themes : []),
        ].map((s) => normalizeForMatch(s)),
      );
      const mergedTags = dedupeStrings([
        ...(Array.isArray(out.tags) ? out.tags : []),
        ...mbSeries.tags.filter((t) => !existingNorm.has(normalizeForMatch(t))),
      ]);
      out.tags = mergedTags.slice(0, 10);
    }
  }

  out.mangadexUrl = mdUrl || (query ? `https://mangadex.org/search?q=${encodeURIComponent(query)}` : "");
  return out;
}

export async function fetchBestSeriesMetadata(rawTitle, { sourceUrl = "", signal } = {}) {
  const query = cleanTitleForCoverSearch(rawTitle);
  if (!query || query.toLowerCase() === "untitled" || query.length < 2) return null;

  // AniList first: responds in ~400ms with complete metadata for Manga, Manhwa, Manhua, and One-shots.
  let match = null;
  try {
    const aniCands = await queryAniListCandidates(query, { signal });
    match = pickBestMetadataCandidate(query, aniCands, { sourceUrl });
  } catch {}

  if (!match) {
    try {
      const malCands = await queryJikanMalCandidates(query, { signal, timeoutMs: JIKAN_TIMEOUT_MS });
      match = pickBestMetadataCandidate(query, malCands, { sourceUrl });
    } catch {}
  }

  if (!match?.meta) return null;
  return enrichMetaWithCrossTrackers(match.meta, query, { signal });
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

export async function fetchOfficialMangaCoverBlob(
  rawTitle,
  { pageCoverUrl = "", sourceUrl = "", signal } = {},
) {
  // Priority 1: Official series poster directly from the manga page metadata (og:image / twitter:image).
  if (pageCoverUrl && isValidPageCoverUrl(pageCoverUrl)) {
    const pageBlob = await fetchCoverBlobFromUrl(pageCoverUrl, { signal });
    if (pageBlob) {
      return { blob: pageBlob, source: "site", coverUrl: pageCoverUrl };
    }
  }

  const query = cleanTitleForCoverSearch(rawTitle);
  if (!query || query.toLowerCase() === "untitled" || query.length < 2) return null;

  let match = null;
  try {
    const aniCands = await queryAniListCandidates(query, { signal });
    match = pickBestMetadataCandidate(query, aniCands, { sourceUrl });
  } catch {}

  if (!match) {
    try {
      const malCands = await queryJikanMalCandidates(query, { signal, timeoutMs: JIKAN_TIMEOUT_MS });
      match = pickBestMetadataCandidate(query, malCands, { sourceUrl });
    } catch {}
  }

  if (!match?.coverUrl) return null;
  const blob = await fetchCoverBlobFromUrl(match.coverUrl, { signal });
  if (!blob) return null;
  const enrichedMeta = match.meta
    ? await enrichMetaWithCrossTrackers(match.meta, query, { signal }).catch(() => match.meta)
    : null;
  return { blob, source: match.source, coverUrl: match.coverUrl, meta: enrichedMeta };
}
