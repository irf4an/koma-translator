// Route recognition is separate from permission checks. A route can nominate
// an open tab, but cannot prove that a chapter belongs to a saved series.
const segment = /^[\p{L}\p{N}_.~%-]+$/u;
const listSection = /^(?:manga|manhwa|manhua|comic|series|titles?|webtoon|books?|works?|content|detail|info|topics?)$/i;
const readerSection = /^(?:read|viewer|reader|chapters?|episodes?|ch|ep|watch|view|comics)$/i;
const chapter = /^(chapter|ch|episode|ep)[-_.]?(\d+(?:\.\d+)?)$/i;
const numbered = /^\d+(?:\.\d+)?$/;

function parts(url) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
      /%(?:2f|5c|00|3f|23)/i.test(url.pathname)) return null;
  const path = url.pathname.slice(1).replace(/\/$/, "").split("/");
  if (path.some(part => !segment.test(part))) return null;
  const language = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(path[0]) && !/^(?:ch|ep)$/i.test(path[0])
    ? path.shift() : null;
  return { path, language };
}

function naverId(url) {
  const id = url.searchParams.get("titleId");
  return url.hostname === "comic.naver.com" && /^\d+$/.test(id) &&
    url.searchParams.getAll("titleId").length === 1 ? id : null;
}

export function seriesRoute(url) {
  const route = parts(url);
  if (!route || url.hash) return null;
  const { path, language } = route;
  const [section, slug, tail] = path;
  if (url.hostname === "www.kuaikanmanhua.com" && /^\/web\/topic\/\d+\/?$/.test(url.pathname))
    return { scope: "topic/" + tail, language };
  if (url.hostname === "www.colamanga.com" && /^\/manga-[\w-]+\/?$/.test(url.pathname))
    return { scope: section, language };
  if (section === "webtoon" && url.hostname === "comic.naver.com") {
    if (slug !== "list" || path.length !== 2 || !naverId(url) || url.searchParams.has("no")) return null;
    return { scope: "naver/" + naverId(url), language };
  }
  if (!slug || !listSection.test(section) || path.length > 3) return null;
  if (tail && !/^(?:chapters|episodes|list|info)$/.test(tail) &&
      !(section === "title" && url.hostname === "mangadex.org") &&
      !(section === "series" && url.hostname === "weebcentral.com")) return null;
  return { scope: section + "/" + slug, language };
}

// Kiryuu appends a numeric post ID even to decimal chapters (19.5.304367).
// Keep the entire slug in the URL. Other sites can have real decimal suffixes.
export function kiryuuChapterNumber(url) {
  if (!/(^|\.)kiryuu\.to$/i.test(url.hostname)) return null;
  return /^\/manga\/[^/]+\/chapter-(\d+(?:\.\d+)?)\.\d{4,}\/?$/i.exec(url.pathname)?.[1] ?? null;
}

// An opaque identifier (/chapter/<uuid>, /episode/<id>, etc.) is never
// interpreted as a chapter number. Require an explicit label from the site.
export function readerRoute(url) {
  const route = parts(url);
  if (!route) return null;
  const { path, language } = route;
  const [section, slug] = path;
  if (url.hostname === "www.kuaikanmanhua.com" && /^\/webs\/comic-next\/\d+\/?$/.test(url.pathname))
    return { scope: null, family: "comic-next", language };
  if (url.hostname === "www.colamanga.com" && /^\/manga-[\w-]+\/[\w.-]+\.html$/i.test(url.pathname))
    return { scope: section, family: "colamanga", language };
  if (section === "webtoon" && slug === "detail" && path.length === 2 && naverId(url) &&
      url.searchParams.getAll("no").length === 1 &&
      /^\d+$/.test(url.searchParams.get("no"))) {
    return { scope: "naver/" + naverId(url), language, family: "naver" };
  }
  if (path.length === 2 && readerSection.test(section))
    return { scope: null, language, family: section };
  // WordPress readers sometimes serve /<series>-chapter-12 alongside /manga/<series>.
  const flat = path.length === 1 && /^(.+)-(chapter|episode)-(\d+(?:\.\d+)?)$/i.exec(section);
  if (flat) return { scope: "manga/" + flat[1], family: flat[2], number: flat[3], language };
  if (path.length < 3 || !(listSection.test(section) || section === "read")) return null;
  const tail = path.slice(2);
  const lang = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(tail[0]) && !/^(ch|ep)$/i.test(tail[0])
    ? tail.shift() : language;
  const match = chapter.exec(tail[0]);
  const scope = section + "/" + slug;
  const kiryuu = kiryuuChapterNumber(url);
  if (kiryuu) return { scope, language: lang, family: "chapter", number: kiryuu };
  if (url.hostname === "manhuaplus.com" && tail.length === 1) {
    const decimal = /^chapter-(\d+)-(\d+)$/i.exec(tail[0]);
    if (decimal) return { scope, language: lang, family: "chapter", number: decimal[1] + "." + decimal[2] };
  }
  if (tail.length === 1 && (match || numbered.test(tail[0])))
    return { scope, language: lang, family: match?.[1] ?? section, number: match?.[2] ?? tail[0] };
  if (tail.length === 2 && readerSection.test(tail[0]))
    return { scope, language: lang, family: tail[0] };
  return null;
}

export function fitsSeries(list, reader) {
  return !!list && !!reader && (!reader.scope || list.scope === reader.scope ||
    (reader.scope.startsWith("read/") && reader.scope.slice(5) === list.scope.split("/")[1])) &&
    (!list.language || !reader.language || list.language === reader.language);
}

// Y1 strips trailing slashes. The public WordPress reader requires the
// slash on this exact route. Never change a slug, chapter ID or selector.
export function manhuaPlusReader(url) {
  if (url.origin !== "https://manhuaplus.com" || url.username || url.password || url.search || url.hash ||
      !/^\/manga\/[a-z0-9][a-z0-9-]*\/chapter-\d+(?:-\d+)?$/i.test(url.pathname)) return null;
  return url.href + "/";
}

export function genericSeries(page) {
  const list = seriesRoute(page);
  if (!list) return null;
  return {
    generic: true,
    selector: "#chapterlist, #chapter-list, #chapters, .chapter-list, .chapters-list, .chapters, " +
      ".chapter-feed, .chapter-feed__container, .listing-chapters_wrap, " +
      ".wp-manga-chapter, .episode-list, .episode_lst, #episode-list, [data-chapter-list], [data-episode-list], " +
      "[class*=EpisodesTabContents_episodeList], [class*=EpisodeListList__episode_list]",
    match(url) {
      const route = readerRoute(url);
      if (fitsSeries(list, route)) return route;
    },
  };
}
