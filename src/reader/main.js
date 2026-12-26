import { createSumi } from "../shared/sumi.js";
import { TENTACLE } from "./tentacle.js";
import { PREFERENCE_KEY, TARGET_LANGS } from "../shared/consts.js";
import { getSettings } from "../shared/storage.js";
import { setUiLang, t, uiLang } from "../shared/i18n.js";
import { normalizeUiTheme, UI_THEME_CSS } from "../shared/ui-theme.js";
import {
  clearAllChapters,
  deleteChapter,
  deleteSeriesMeta,
  getChapterWithPages,
  getSeriesMeta,
  listChapters,
  normalizeChapterId,
  normalizeChapterMode,
  renameChapter,
  saveSeriesMeta,
} from "../shared/chapter-db.js";
import { buildCbzBlob, sanitizeCbzFilename } from "../shared/cbz.js";
import { fetchBestSeriesMetadata } from "../shared/cover-fetcher.js";
import {
  chaptersForReading,
  findAdjacentChapters,
  findIncompleteSource,
  groupChaptersBySeries,
  isChapterComplete,
  normalizeSeriesKey,
} from "./series.js";
import {
  clearAllReadingProgress,
  clearChapterReadingProgress,
  clearSeriesReadingProgress,
  getChapterReadingProgress,
  getSeriesReadingProgress,
  migrateLanguageProgress,
  migrateSeriesReadingProgress,
  saveReadingProgress,
} from "./progress.js";

const MODE_STORAGE_KEY = "koma_reader_mode";
const ORDER_STORAGE_KEY = "koma_reader_order";
const OFFSET_STORAGE_KEY = "koma_reader_offset";
const SWIPE_STORAGE_KEY = "koma_reader_swipe";
const ZOOM_STORAGE_KEY = "koma_reader_zoom";
const CHAPTER_SORT_STORAGE_KEY = "koma_reader_chapter_sort";

const ICON = {
  single: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2"/></svg>',
  double: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M12 4v16"/></svg>',
  strip: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="2" width="14" height="8" rx="1"/><rect x="5" y="14" width="14" height="8" rx="1"/></svg>`,
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`,
  back: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  book: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17.5H4.5A2.5 2.5 0 0 0 2 22z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17.5h7.5A2.5 2.5 0 0 1 22 22z"/></svg>`,
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
  edit: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
  prev: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  next: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
  sort: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 15l5 5 5-5"/><path d="M7 9l5-5 5 5"/></svg>`,
  refresh: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  globe: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19"/><path d="M12 2.5a14 14 0 0 1 0 19"/><path d="M12 2.5a14 14 0 0 0 0 19"/></svg>`,
  star: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><polygon points="12 2.5 15.09 8.76 22 9.77 17 14.64 18.18 21.52 12 18.27 5.82 21.52 7 14.64 2 9.77 8.91 8.76 12 2.5"/></svg>`,
  chevronDown: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  coverFallback: `<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="11" y1="10" x2="11" y2="21"/></svg>`,
};

const activeObjectUrls = new Set();

function trackObjectUrl(blob) {
  if (!blob) return "";
  const url = URL.createObjectURL(blob);
  activeObjectUrls.add(url);
  return url;
}

function revokeTrackedUrls() {
  for (const url of activeObjectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
  activeObjectUrls.clear();
}

function readStoredChoice(key, allowed, fallback) {
  try {
    const val = localStorage.getItem(key);
    return allowed.includes(val) ? val : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredChoice(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function formatBytesMb(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return "0 MB";
  const mb = num / (1024 * 1024);
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

function formatCompactCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "";
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(num));
}

function localizeSeriesStatus(rawStatus) {
  const s = String(rawStatus || "").trim();
  if (!s) return "";
  if (uiLang() !== "id") return s;
  const low = s.toLowerCase();
  if (low === "finished") return "Tamat";
  if (low === "publishing") return "Berlangsung";
  if (low === "on hiatus") return "Hiatus";
  if (low === "cancelled") return "Dibatalkan";
  if (low === "upcoming") return "Segera Terbit";
  return s;
}

function formatDate(timestamp) {
  const ts = Number(timestamp) || 0;
  if (!ts) return "";
  try {
    return new Intl.DateTimeFormat(uiLang() === "id" ? "id-ID" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k.includes("-")) node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const child of [].concat(children)) {
    if (child != null) node.append(child);
  }
  return node;
}

function svgIcon(markup, className = "ico") {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = markup;
  return span;
}

function localizedExtra(key, param = "") {
  const isId = uiLang() === "id";
  if (key === "exportCbz") return isId ? "Ekspor .cbz" : "Export .cbz";
  if (key === "noSearchMatches") return isId ? "Tidak ada judul yang cocok." : "No titles match your search.";
  if (key === "resetSearch") return isId ? "Reset pencarian" : "Reset search";
  if (key === "chapterLabelPlaceholder") return isId ? "Label chapter (opsional)" : "Chapter label (optional)";
  if (key === "titlePlaceholder") return isId ? "Judul manga" : "Manga title";
  if (key === "titlesCount") return isId ? "judul" : param === 1 ? "title" : "titles";
  if (key === "chShort") return isId ? `${param} ch` : `${param} ch`;
  if (key === "chaptersHeading") return isId ? "Daftar Chapter" : "Downloaded Chapters";
  if (key === "sortAsc") return isId ? "Terlama" : "Oldest first";
  if (key === "sortDesc") return isId ? "Terbaru" : "Newest first";
  if (key === "deleteSeries") return isId ? "Hapus Seri" : "Delete Series";
  if (key === "deleteSeriesConfirm") {
    return isId
      ? `Hapus semua chapter tersimpan dari "${param}"? Tindakan ini tidak dapat dibatalkan.`
      : `Delete all saved chapters of "${param}"? This cannot be undone.`;
  }
  if (key === "deleteChapterConfirm") {
    return isId
      ? `Hapus "${param}" dari penyimpanan offline? Tindakan ini tidak dapat dibatalkan.`
      : `Delete "${param}" from offline storage? This cannot be undone.`;
  }
  if (key === "prevChapter") return isId ? "Chapter Sebelumnya" : "Prev Chapter";
  if (key === "nextChapter") return isId ? "Chapter Berikutnya" : "Next Chapter";
  if (key === "untitledChapter") return isId ? "Chapter" : "Chapter";
  if (key === "refreshCover") return isId ? "Pilih Sampul" : "Change Cover";
  if (key === "refreshingCover") return isId ? "Mencari sampul…" : "Searching covers…";
  if (key === "coverNotFound") return isId ? "Sampul resmi tidak ditemukan" : "No official covers found";
  if (key === "coverPickerTitle") return isId ? "Pilih Sampul Manga" : "Choose Manga Cover";
  if (key === "coverSearchBtn") return isId ? "Cari" : "Search";
  if (key === "usePageOne") return isId ? "Pakai Halaman 1" : "Use Page 1";
  if (key === "close") return isId ? "Tutup" : "Close";
  if (key === "storyLabel") return isId ? "Cerita" : "Story";
  if (key === "artLabel") return isId ? "Ilustrasi" : "Art";
  if (key === "authorLabel") return isId ? "Penulis" : "Author";
  if (key === "safeLabel") return isId ? "Aman" : "Safe";
  if (key === "showMore") return isId ? "Selengkapnya" : "Show more";
  if (key === "showLess") return isId ? "Tutup" : "Show less";
  if (key === "toggleAltTitles") return isId ? "Tampilkan judul alternatif" : "Toggle alternative titles";
  if (key === "genresHeading") return isId ? "Genre" : "Genres";
  if (key === "themesHeading") return isId ? "Tema" : "Themes";
  if (key === "tagsHeading") return isId ? "Tag" : "Tags";
  if (key === "trackersHeading") return isId ? "Tautan" : "Trackers";
  if (key === "moreInLibrary") return isId ? "Lainnya di Pustaka" : "More in Library";
  if (key === "chapterSearchPlaceholder") return isId ? "Cari chapter…" : "Chapter no.";
  if (key === "continueReading") return isId ? "Lanjutkan" : "Continue";
  if (key === "editionMissing") return isId ? "Versi ini belum tersimpan" : "This edition hasn't been saved";
  return key;
}

const state = {
  settings: {},
  routeSeq: 0,
  routeView: "library", // "library" | "series" | "reader"
  routeChapterId: "",
  routeSeriesKey: "",
  chapters: [],
  searchQuery: "",
  libraryPage: 1,
  librarySort: "recent",
  chapterSearch: "",
  chapterSort: readStoredChoice(CHAPTER_SORT_STORAGE_KEY, ["asc", "desc"], "asc"),
  editingSeriesTitle: false,
  editingChapterId: "",
  confirmDialogOpen: false,
  activeSeriesMeta: null,
  metaLoadingKey: "",
  altTitlesExpanded: false,
  synopsisExpanded: false,
  metaFetchedKeys: new Set(),
  activeChapter: null,
  activePages: [],
  activePageUrls: [],
  adjacent: { series: null, prevChapter: null, nextChapter: null, index: -1, total: 0 },
  readingMode: readStoredChoice(MODE_STORAGE_KEY, ["vertical", "single", "double"], "vertical"),
  pageOrder: readStoredChoice(ORDER_STORAGE_KEY, ["ltr", "rtl"], null),
  offsetPages: readStoredChoice(OFFSET_STORAGE_KEY, ["true", "false"], "false") === "true",
  swipePages: readStoredChoice(SWIPE_STORAGE_KEY, ["true", "false"], "true") === "true",
  spreads: [],
  zoomPreset: readStoredChoice(ZOOM_STORAGE_KEY, ["fit", "wide", "original"], "fit"),
  currentPageIndex: 0,
  topbarVisible: true,
  lastScrollY: 0,
  suppressProgressUntil: 0,
};

const dom = {
  root: null,
  libGrid: null,
  libStats: null,
  searchInput: null,
  readerTopbar: null,
  readerCounter: null,
  readerPageRail: null,
  readerStage: null,
  readerSingleIndicator: null,
};

let readerScrollRaf = 0;

function applyTheme(theme) {
  document.documentElement.dataset.mtTheme = normalizeUiTheme(theme);
}

function parseRoute() {
  const hash = String(window.location.hash || "");
  if (hash.startsWith("#chapter=")) {
    const raw = hash.slice("#chapter=".length);
    if (raw) {
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {}
      return { view: "reader", chapterId: normalizeChapterId(decoded), seriesKey: "" };
    }
  }
  if (hash.startsWith("#series=")) {
    const raw = hash.slice("#series=".length);
    if (raw) {
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {}
      return { view: "series", chapterId: "", seriesKey: decoded };
    }
  }
  if (hash.length > 1) {
    const params = new URLSearchParams(hash.slice(1));
    const fromHash = params.get("chapter");
    if (fromHash) {
      return { view: "reader", chapterId: normalizeChapterId(fromHash), seriesKey: "" };
    }
    const seriesFromHash = params.get("series");
    if (seriesFromHash) {
      return { view: "series", chapterId: "", seriesKey: seriesFromHash };
    }
  }
  const searchParams = new URLSearchParams(window.location.search || "");
  const fromQuery = searchParams.get("chapter");
  if (fromQuery) {
    return { view: "reader", chapterId: normalizeChapterId(fromQuery), seriesKey: "" };
  }
  return { view: "library", chapterId: "", seriesKey: "" };
}

function navigateToChapter(chapterId) {
  const targetHash = `#chapter=${encodeURIComponent(chapterId)}`;
  if (window.location.hash === targetHash) {
    void renderRoute();
  } else {
    window.location.hash = targetHash;
  }
}

function navigateToSeries(seriesKey) {
  const targetHash = `#series=${encodeURIComponent(seriesKey)}`;
  if (window.location.hash === targetHash) {
    void renderRoute();
  } else {
    window.location.hash = targetHash;
  }
}

function navigateToLibrary() {
  const hasQuery = new URLSearchParams(window.location.search).has("chapter");
  if (hasQuery) {
    history.pushState(null, "", window.location.pathname);
    void renderRoute();
  } else if (window.location.hash) {
    history.pushState(null, "", window.location.pathname + window.location.search);
    void renderRoute();
  } else {
    void renderRoute();
  }
}

async function triggerCbzExport(chapterId, buttonEl) {
  if (buttonEl) buttonEl.disabled = true;
  try {
    const record = await getChapterWithPages(chapterId);
    if (!record || !record.pages || record.pages.length === 0) return;
    const blob = await buildCbzBlob(record.pages);
    const filename = sanitizeCbzFilename(record.chapter?.title, record.chapter?.chapterLabel, {
      mode: normalizeChapterMode(record.chapter?.mode),
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }, 1500);
  } finally {
    if (buttonEl) buttonEl.disabled = false;
  }
}

function openConfirmDialog({ message, confirmLabel, onConfirm }) {
  if (state.confirmDialogOpen) return;
  state.confirmDialogOpen = true;
  const trigger = document.activeElement;

  const closeModal = () => {
    state.confirmDialogOpen = false;
    backdrop.remove();
    if (trigger?.isConnected) trigger.focus();
  };

  const confirmBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-danger",
      onclick: async () => {
        confirmBtn.disabled = true;
        try {
          await onConfirm();
        } finally {
          closeModal();
        }
      },
    },
    confirmLabel,
  );

  const cancelBtn = el(
    "button",
    {
      type: "button",
      className: "btn",
      onclick: closeModal,
    },
    t("cancel"),
  );

  const backdrop = el(
    "div",
    {
      className: "modal-backdrop",
      role: "alertdialog",
      "aria-modal": "true",
      onclick: (event) => {
        if (event.target === backdrop) closeModal();
      },
      onkeydown: (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeModal();
        }
      },
    },
    [
      el("div", { className: "modal-card" }, [
        el("p", { className: "modal-text" }, message),
        el("div", { className: "modal-actions" }, [cancelBtn, confirmBtn]),
      ]),
    ],
  );

  document.body.append(backdrop);
  cancelBtn.focus();
}

/* ---------- Library Bookshelf View (1 Card per Manga Series) ---------- */

function filterSeriesList(seriesList) {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return seriesList;
  return seriesList.filter((series) => {
    if (series.title.toLowerCase().includes(q)) return true;
    if (series.siteHost.toLowerCase().includes(q)) return true;
    return series.chapters.some((ch) => String(ch.chapterLabel || "").toLowerCase().includes(q));
  });
}

function chapterCountLabel(count) {
  return `${count} ${count === 1 ? "chapter" : t("readerChaptersCount")}`;
}

function updateLibraryStatsDisplay(seriesList = null) {
  const groups = seriesList || groupChaptersBySeries(state.chapters);
  if (dom.libStats) {
    const titleLabel = localizedExtra("titlesCount", groups.length);
    const totalBytes = groups.reduce((sum, series) => sum + series.totalBytes, 0);
    dom.libStats.textContent = `${groups.length} ${titleLabel} · ${chapterCountLabel(state.chapters.length)} · ${formatBytesMb(totalBytes)}`;
  }
}

function createSeriesCover(series, className = "series-cover") {
  const cover = el("div", { className });

  if (series.coverBlob && series.coverBlob.size > 0) {
    const img = el("img", {
      className: "series-cover-img",
      src: trackObjectUrl(series.coverBlob),
      alt: series.title || "Manga cover",
      loading: "lazy",
    });
    img.addEventListener("error", () => {
      img.remove();
      cover.prepend(
        el("div", { className: "series-cover-fallback" }, [svgIcon(ICON.coverFallback)]),
      );
    });
    cover.append(img);
  } else {
    cover.append(
      el("div", { className: "series-cover-fallback" }, [svgIcon(ICON.coverFallback)]),
    );
  }

  return cover;
}

function buildSeriesCard(series) {
  const cover = createSeriesCover(series, "series-cover");
  cover.append(
    el("span", { className: "series-count-pill" }, localizedExtra("chShort", series.chapterCount)),
  );
  if (series.hasPartial) {
    cover.append(
      el("span", { className: "series-partial-pill" }, t("readerBadgePartial")),
    );
  }

  const hostLabel = series.siteHost || "local";
  const metaText = `${hostLabel} · ${formatBytesMb(series.totalBytes)}`;

  return el(
    "button",
    {
      type: "button",
      className: "series-card",
      onclick: () => navigateToSeries(series.key),
    },
    [
      cover,
      el("div", { className: "series-card-body" }, [
        el("h2", { className: "series-card-title", title: series.title }, series.title),
        el("p", { className: "series-card-meta", title: metaText }, metaText),
      ]),
    ],
  );
}

function createBrowseLink() {
  return el("a", {
    href: chrome.runtime.getURL("src/sidepanel/sidepanel.html"),
    target: "_blank",
    rel: "noopener",
  }, [svgIcon(ICON.globe), t("readerBrowseSites"), el("span", { "aria-hidden": "true" }, "↗")]);
}

function createLibraryWelcome() {
  const step = (number, title, hint) => el("li", {}, [
    el("span", { "aria-hidden": "true" }, number),
    el("div", {}, [el("h3", {}, t(title)), el("p", {}, t(hint))]),
  ]);
  return el("section", { className: "library-welcome", "aria-labelledby": "welcome-title" }, [
    el("div", { className: "welcome-hero" }, [
      el("h2", { id: "welcome-title" }, t("readerEmptyLibrary")),
      el("p", {}, t("readerEmptyHint")),
      createBrowseLink(),
      createSumi("scan"),
    ]),
    el("ol", {}, [
      step("01", "readerPickChapter", "readerPickHint"),
      step("02", "readerDownloadChapter", "readerDownloadHint"),
      step("03", "readerReadOffline", "readerReadHint"),
    ]),
  ]);
}

async function populateFeatureDetails(heading, container, key) {
  // Only hydrate this card. Search or navigation may replace it during the read.
  const meta = await getSeriesMeta(key).catch(() => null);
  if (!container.isConnected || !meta) return;

  const facts = [meta.format, meta.year, localizeSeriesStatus(meta.status)].filter(Boolean);
  if (facts.length) {
    heading.append(el("div", { className: "feature-facts" },
      facts.map((fact) => el("span", {}, String(fact)))));
  }

  const names = (list) => Array.isArray(list) ? list.filter(Boolean).join(", ") : "";
  const story = names(meta.storyAuthors);
  const art = names(meta.artAuthors);
  const credits = story && story === art
    ? [[t("readerStoryAndArt"), story]]
    : [[localizedExtra("storyLabel"), story], [localizedExtra("artLabel"), art]];
  for (const [label, creators] of credits) {
    if (creators) container.append(el("span", { className: "feature-credit" }, [
      label + " ", el("strong", {}, creators),
    ]));
  }

  const synopsis = String(meta.synopsis || "").trim();
  if (synopsis) container.append(el("p", { className: "feature-synopsis" }, synopsis));
}

function createDownloadWarning(series, chapters, chapter) {
  if (!series.hasPartial) return null;
  const label = t("readerIncomplete");
  // Prefer the featured chapter, then its edition, then any incomplete edition.
  const source = findIncompleteSource([chapter, ...chapters]) || findIncompleteSource(series.chapters);
  return createIncompleteLink(source, label, "feature-warning");
}

function createIncompleteLink(source, label, className) {
  if (!source) return el("strong", { className }, label);
  const title = [t("readerOpenSource"), source.chapter.chapterLabel,
    editionLabel(source.chapter.mode, source.chapter.toLang)].filter(Boolean).join(" · ");
  return el("a", {
    className,
    href: source.href,
    target: "_blank",
    rel: "noopener noreferrer",
    title,
    "aria-label": `${label} — ${title}`,
  }, [label, el("span", { "aria-hidden": "true" }, " ↗")]);
}

function createLibraryFeature(series) {
  const params = new URLSearchParams(location.search);
  const chapters = chaptersForReading(series.chapters, params.get("downloadMode"), params.get("toLang"));
  const resume = getSeriesReadingProgress({ ...series, chapters });
  const chapter = resume?.chapter || chapters[0];
  const readable = chapter && isChapterComplete(chapter);
  const openSeries = () => navigateToSeries(series.key);
  const cover = createSeriesCover(series);
  const heading = el("div", { className: "feature-heading" }, [el("h2", {}, series.title)]);
  const details = el("div", { className: "feature-details" });
  void populateFeatureDetails(heading, details, series.key);
  const actions = el("div", { className: "feature-actions" }, [
    readable ? el("button", { type: "button", onclick: () => navigateToChapter(chapter.id) },
      [svgIcon(ICON.book), resume ? localizedExtra("continueReading") : t("offlineRead")]) : null,
    createDownloadWarning(series, chapters, chapter),
    el("button", { type: "button", onclick: openSeries }, [t("readerViewChapters"), svgIcon(ICON.next)]),
  ]);
  return el("div", { className: "library-feature" }, [
    el("article", { className: "feature-series" }, [
      el("div", { className: "feature-art" }, [
        el("button", { type: "button", className: "feature-cover", onclick: openSeries,
          "aria-label": t("readerViewChapters") + " · " + series.title }, cover),
      ]),
      el("div", { className: "feature-copy" }, [
        el("span", { className: "feature-label" }, t("readerLatestSeries")),
        heading,
        details,
        actions,
      ]),
    ]),
  ]);
}

const SERIES_PER_PAGE = 10;

function createLibraryPager(pageCount) {
  const page = state.libraryPage;
  const buttons = el("div", { className: "page-buttons" });
  function addButton(target, label, text, current = false) {
    buttons.append(el("button", {
      type: "button",
      disabled: target < 1 || target > pageCount,
      "aria-label": label,
      "aria-current": current ? "page" : null,
      onclick: () => {
        if (target === page) return;
        state.libraryPage = target;
        renderLibraryCards();
        const heading = dom.libGrid.querySelector(".shelf-title");
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start" });
      },
    }, text));
  }
  addButton(page - 1, t("readerPrevPage"), "←");
  const first = Math.max(1, Math.min(page - 1, pageCount - 2));
  for (let n = first; n <= Math.min(first + 2, pageCount); n++) {
    addButton(n, t("readerPageNumber") + " " + n, String(n), n === page);
  }
  addButton(page + 1, t("readerNextPage"), "→");
  return el("nav", { className: "library-pager", "aria-label": t("readerPageNumber") }, [
    svgIcon(TENTACLE, "pager-arm"), buttons, svgIcon(TENTACLE, "pager-arm"),
  ]);
}

function createShelfHeading(count) {
  const options = [
    ["recent", "readerLatestSeries"],
    ["title", "readerSortTitle"],
    ["chapters", "readerSortChapters"],
  ];
  const sort = el("select", {
    "aria-label": t("readerSortSeries"),
    onchange: (event) => {
      state.librarySort = event.target.value;
      state.libraryPage = 1;
      renderLibraryCards();
      dom.libGrid.querySelector(".shelf-heading select").focus({ preventScroll: true });
    },
  }, options.map(([value, label]) => el("option", {
    value, selected: value === state.librarySort,
  }, t(label))));
  return el("div", { className: "shelf-heading" }, [
    el("h2", { className: "shelf-title", tabIndex: -1 }, [
      t("readerAllSeries"), el("span", {}, String(count)),
    ]),
    sort,
  ]);
}

function renderLibraryCards() {
  if (!dom.libGrid) return;
  revokeTrackedUrls();
  dom.libGrid.textContent = "";

  const allSeries = groupChaptersBySeries(state.chapters);
  updateLibraryStatsDisplay(allSeries);

  if (allSeries.length === 0) {
    dom.libGrid.replaceWith((dom.libGrid = createLibraryWelcome()));
    return;
  }

  const visible = filterSeriesList(allSeries);
  if (visible.length === 0) {
    dom.libGrid.replaceWith(
      (dom.libGrid = el("div", { className: "lib-empty" }, [
        el("h2", { className: "lib-empty-title" }, localizedExtra("noSearchMatches")),
        el(
          "button",
          {
            type: "button",
            className: "btn",
            onclick: () => {
              state.searchQuery = "";
              if (dom.searchInput) dom.searchInput.value = "";
              renderLibraryCards();
            },
          },
          localizedExtra("resetSearch"),
        ),
      ])),
    );
    return;
  }

  const shelf = el("div", { className: "library-shelf" });
  const searching = Boolean(state.searchQuery.trim());
  if (!searching) shelf.append(createLibraryFeature(visible[0]));
  if (state.librarySort === "title") {
    visible.sort((a, b) => a.title.localeCompare(b.title, uiLang(), { numeric: true, sensitivity: "base" }));
  } else if (state.librarySort === "chapters") {
    visible.sort((a, b) => b.chapterCount - a.chapterCount);
  }

  const pageCount = Math.ceil(visible.length / SERIES_PER_PAGE);
  state.libraryPage = Math.min(state.libraryPage, pageCount);
  const offset = (state.libraryPage - 1) * SERIES_PER_PAGE;
  const pageSeries = visible.slice(offset, offset + SERIES_PER_PAGE);
  const grid = el("div", { className: "lib-grid" }, pageSeries.map(buildSeriesCard));
  shelf.append(createShelfHeading(visible.length), grid);
  if (pageCount > 1) shelf.append(createLibraryPager(pageCount));
  if (!searching) {
    const browse = el("aside", { className: "welcome-hero browse-series" }, [
      el("h2", {}, t("readerFindMore")), createBrowseLink(), createSumi("scan"),
    ]);
    if (visible.length <= 2) grid.append(browse);
    else shelf.append(browse);
    shelf.append(el("details", { className: "library-management" }, [
      el("summary", {}, t("readerManageLibrary")),
      el("div", { className: "library-delete-row" }, [
        el("p", {}, t("readerDeleteScope")),
        el("button", {
          type: "button",
          className: "btn btn-danger",
          onclick: openClearAllConfirm,
        }, [svgIcon(ICON.trash), t("readerClearAll")]),
      ]),
    ]));
  }
  dom.libGrid.replaceWith((dom.libGrid = shelf));
}

function openClearAllConfirm() {
  if (state.chapters.length === 0) return;
  openConfirmDialog({
    message: t("readerClearAllConfirm"),
    confirmLabel: t("readerClearAll"),
    onConfirm: async () => {
      await clearAllChapters();
      clearAllReadingProgress();
      await refreshLibraryData();
    },
  });
}

async function refreshLibraryData() {
  const seq = state.routeSeq;
  const chapters = await listChapters();
  if (seq !== state.routeSeq) return;
  state.chapters = chapters;
  if (state.routeView === "series") {
    mountSeriesDetailShell();
  } else {
    renderLibraryCards();
  }
}

function mountLibraryShell() {
  document.documentElement.lang = uiLang();
  document.title = `Koma Translator - ${t("readerLibraryTitle")}`;

  const emblem = el("div", { className: "emblem", "aria-hidden": "true" }, [
    el("div", { className: "emblem-front" }),
  ]);

  const statsEl = el("span", { className: "lib-stats-text" }, "");

  const searchInput = el("input", {
    type: "search",
    className: "lib-search-input",
    placeholder: t("readerSearchPlaceholder"),
    "aria-label": t("readerSearchPlaceholder"),
    value: state.searchQuery,
    oninput: (event) => {
      state.searchQuery = event.target.value;
      state.libraryPage = 1;
      renderLibraryCards();
    },
  });

  const header = el("header", { className: "lib-header" }, [
    el("div", { className: "lib-header-inner" }, [
      el("div", { className: "lib-brand" }, [
        emblem,
        el("div", { className: "lib-heading-wrap" }, [
          el("h1", { className: "lib-title" }, t("readerLibraryTitle")),
          statsEl,
        ]),
      ]),
      el("div", { className: "lib-header-actions", role: "search" }, [
        el("div", { className: "search-wrap" }, [svgIcon(ICON.search, "search-ico"), searchInput]),
      ]),
    ]),
  ]);

  const gridPlaceholder = el("div", { className: "lib-grid" });
  const main = el("main", { className: "lib-main" }, [gridPlaceholder]);

  dom.libStats = statsEl;
  dom.searchInput = searchInput;
  dom.libGrid = gridPlaceholder;

  dom.root.textContent = "";
  dom.root.append(el("div", { className: "lib-shell library-home" }, [header, main]));

  renderLibraryCards();
}

/* ---------- Series Detail View (Chapter List for One Manga) ---------- */

function buildChapterListRow(chapter, series) {
  const isEditing = state.editingChapterId === chapter.id;
  const complete = isChapterComplete(chapter);
  const totalPages = Number(chapter.pageCount) || 0;
  const completedPages = Number(chapter.completedPages) || 0;
  const pageText =
    !complete && totalPages > 0 && completedPages < totalPages
      ? `${completedPages} / ${totalPages} p`
      : `${completedPages || totalPages} p`;
  const chapterDisplay = chapter.chapterLabel || localizedExtra("untitledChapter");

  if (isEditing) {
    const labelInput = el("input", {
      type: "text",
      className: "inline-input",
      value: chapter.chapterLabel || "",
      placeholder: localizedExtra("chapterLabelPlaceholder"),
      "aria-label": localizedExtra("chapterLabelPlaceholder"),
      maxLength: 80,
    });
    const cancelEdit = () => {
      state.editingChapterId = "";
      mountSeriesDetailShell();
    };
    const form = el(
      "form",
      {
        className: "chapter-row chapter-row-editing",
        onsubmit: async (event) => {
          event.preventDefault();
          const updated = await renameChapter(chapter.id, {
            title: series.title,
            chapterLabel: labelInput.value,
          });
          if (updated) {
            state.chapters = state.chapters.map((item) =>
              item.id === chapter.id ? { ...item, ...updated } : item,
            );
          }
          state.editingChapterId = "";
          mountSeriesDetailShell();
        },
        onkeydown: (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancelEdit();
          }
        },
      },
      [
        labelInput,
        el("div", { className: "chapter-row-actions" }, [
          el("button", { type: "button", className: "btn btn-compact", onclick: cancelEdit }, t("cancel")),
          el("button", { type: "submit", className: "btn btn-primary btn-compact" }, t("readerSave")),
        ]),
      ],
    );
    queueMicrotask(() => {
      labelInput.focus();
      labelInput.select();
    });
    return form;
  }

  const chProgress = getChapterReadingProgress(chapter.id);
  const hasResume = Boolean(chProgress && chProgress.pageIndex > 0);
  const displayPageText = hasResume
    ? `p. ${chProgress.pageIndex + 1} / ${chProgress.totalPages || completedPages || totalPages}`
    : pageText;
  const metaParts = [displayPageText, formatBytesMb(chapter.totalBytes)];
  const dateStr = formatDate(chapter.updatedAt || chapter.createdAt);
  if (dateStr) metaParts.push(dateStr);

  const mode = normalizeChapterMode(chapter.mode);
  const modeLabel = editionLabel(mode, chapter.toLang);
  return el("div", { className: "chapter-row" }, [
    el("div", { className: "chapter-row-info" }, [
      el("div", { className: "chapter-row-title-line" }, [
        el(
          "button",
          {
            type: "button",
            className: "chapter-row-link",
            onclick: () => navigateToChapter(chapter.id),
          },
          chapterDisplay,
        ),
        el("span", { className: `chapter-mode-tag chapter-mode-tag--${mode}` }, modeLabel),
        !complete
          ? createIncompleteLink(findIncompleteSource([chapter]), t("readerBadgePartial"), "chapter-partial-tag")
          : null,
      ]),
      el("div", { className: "chapter-row-meta" }, metaParts.join(" · ")),
    ]),
    el("div", { className: "chapter-row-actions" }, [
      el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-compact",
          onclick: () => navigateToChapter(chapter.id),
        },
        [svgIcon(ICON.book), el("span", {}, hasResume ? localizedExtra("continueReading") : t("offlineRead"))],
      ),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-compact",
          title: localizedExtra("exportCbz"),
          onclick: (event) => void triggerCbzExport(chapter.id, event.currentTarget),
        },
        [svgIcon(ICON.download), el("span", {}, t("offlineExportCbz"))],
      ),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-icon",
          title: t("readerRename"),
          "aria-label": t("readerRename"),
          onclick: () => {
            state.editingSeriesTitle = false;
            state.editingChapterId = chapter.id;
            mountSeriesDetailShell();
          },
        },
        [svgIcon(ICON.edit)],
      ),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-icon btn-danger",
          title: t("readerDelete"),
          "aria-label": t("readerDelete"),
          onclick: () => {
            openConfirmDialog({
              message: localizedExtra("deleteChapterConfirm", `${series.title} - ${chapterDisplay}`),
              confirmLabel: t("readerDelete"),
              onConfirm: async () => {
                await deleteChapter(chapter.id);
                clearChapterReadingProgress(chapter.id, series.key);
                await refreshLibraryData();
              },
            });
          },
        },
        [svgIcon(ICON.trash)],
      ),
    ]),
  ]);
}

function mountSeriesDetailShell() {
  document.documentElement.lang = uiLang();
  revokeTrackedUrls();
  const seriesList = groupChaptersBySeries(state.chapters);
  const series = seriesList.find((s) => s.key === state.routeSeriesKey) || null;

  if (!series) {
    navigateToLibrary();
    return;
  }

  document.title = `${series.title} - Koma Translator`;

  const header = el("header", { className: "lib-header" }, [
    el("div", { className: "lib-header-inner" }, [
      el("div", { className: "lib-brand" }, [
        el(
          "button",
          {
            type: "button",
            className: "btn btn-compact",
            onclick: navigateToLibrary,
          },
          [svgIcon(ICON.back), el("span", {}, t("readerBackToLibrary"))],
        ),
        el("span", { className: "series-header-crumb", title: series.title }, series.title),
      ]),
    ]),
  ]);

  let titleArea;
  if (state.editingSeriesTitle) {
    const titleInput = el("input", {
      type: "text",
      className: "inline-input series-title-input",
      value: series.title,
      placeholder: localizedExtra("titlePlaceholder"),
      "aria-label": localizedExtra("titlePlaceholder"),
      maxLength: 140,
    });
    const cancelRename = () => {
      state.editingSeriesTitle = false;
      mountSeriesDetailShell();
    };
    titleArea = el(
      "form",
      {
        className: "series-rename-form",
        onsubmit: async (event) => {
          event.preventDefault();
          const nextTitle = titleInput.value.trim();
          if (!nextTitle) return;
          for (const ch of series.chapters) {
            await renameChapter(ch.id, { title: nextTitle, chapterLabel: ch.chapterLabel });
          }
          state.editingSeriesTitle = false;
          const nextKey = normalizeSeriesKey({ title: nextTitle, siteHost: series.siteHost });
          migrateSeriesReadingProgress(series.key, nextKey);
          if (state.activeSeriesMeta) {
            const migrated = await saveSeriesMeta(nextKey, state.activeSeriesMeta).catch(() => null);
            await deleteSeriesMeta(series.key).catch(() => {});
            state.activeSeriesMeta = migrated;
          } else {
            state.metaFetchedKeys.delete(nextKey);
          }
          state.routeSeriesKey = nextKey;
          const chapters = await listChapters();
          state.chapters = chapters;
          history.replaceState(null, "", `#series=${encodeURIComponent(nextKey)}`);
          mountSeriesDetailShell();
        },
        onkeydown: (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancelRename();
          }
        },
      },
      [
        titleInput,
        el("div", { className: "series-rename-actions" }, [
          el("button", { type: "button", className: "btn btn-compact", onclick: cancelRename }, t("cancel")),
          el("button", { type: "submit", className: "btn btn-primary btn-compact" }, t("readerSave")),
        ]),
      ],
    );
    queueMicrotask(() => {
      titleInput.focus();
      titleInput.select();
    });
  } else {
    titleArea = el("div", { className: "series-hero-title-row" }, [
      el("h1", { className: "series-hero-title" }, series.title),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-icon",
          title: t("readerRename"),
          "aria-label": t("readerRename"),
          onclick: () => {
            state.editingChapterId = "";
            state.editingSeriesTitle = true;
            mountSeriesDetailShell();
          },
        },
        [svgIcon(ICON.edit)],
      ),
    ]);
  }

  const requestedMode = new URLSearchParams(location.search).get("downloadMode");
  const target = new URLSearchParams(location.search).get("toLang");
  const readingChapters = chaptersForReading(series.chapters, requestedMode, target);
  const firstChapter = readingChapters[0];
  const meta =
    state.activeSeriesMeta && state.activeSeriesMeta.key === series.key
      ? state.activeSeriesMeta
      : null;

  // 1. Metadata chips row (Format, Year, Status dot, Safe), or subtle skeleton while fetching.
  let badgesRow = null;
  if (!meta && state.metaLoadingKey === series.key) {
    badgesRow = el("div", { className: "series-meta-skeleton", "aria-hidden": "true" }, [
      el("span", { className: "series-skeleton-pill" }),
      el("span", { className: "series-skeleton-pill is-short" }),
      el("span", { className: "series-skeleton-pill" }),
    ]);
  } else if (meta && (meta.format || meta.year || meta.status || meta.safe)) {
    const chips = [];
    if (meta.format) {
      chips.push(el("span", { className: "series-badge" }, meta.format));
    }
    if (meta.year) {
      chips.push(el("span", { className: "series-badge" }, String(meta.year)));
    }
    if (meta.status) {
      const lowStatus = String(meta.status).toLowerCase();
      const dotClass =
        lowStatus === "finished"
          ? "is-finished"
          : lowStatus === "publishing"
            ? "is-publishing"
            : "is-other";
      chips.push(
        el("span", { className: "series-badge series-badge-status" }, [
          el("span", { className: `series-status-dot ${dotClass}`, "aria-hidden": "true" }),
          el("span", {}, localizeSeriesStatus(meta.status)),
        ]),
      );
    }
    if (meta.safe) {
      chips.push(el("span", { className: "series-badge" }, localizedExtra("safeLabel")));
    }
    if (chips.length) {
      badgesRow = el("div", { className: "series-badges-row" }, chips);
    }
  }

  // 2. Story & Art credits row.
  let creditsRow = null;
  const storyList = Array.isArray(meta?.storyAuthors) ? meta.storyAuthors.filter(Boolean) : [];
  const artList = Array.isArray(meta?.artAuthors) ? meta.artAuthors.filter(Boolean) : [];
  if (storyList.length || artList.length) {
    const items = [];
    if (storyList.length && storyList.join(", ") === artList.join(", ")) {
      items.push(el("span", { className: "series-credit-item" }, [
        el("span", { className: "series-credit-label" }, t("readerStoryAndArt")),
        el("span", { className: "series-credit-val" }, storyList.join(", ")),
      ]));
    } else if (storyList.length && artList.length) {
      items.push(
        el("span", { className: "series-credit-item" }, [
          el("span", { className: "series-credit-label" }, localizedExtra("storyLabel")),
          el("span", { className: "series-credit-val" }, storyList.join(", ")),
        ]),
      );
      items.push(
        el("span", { className: "series-credit-item" }, [
          el("span", { className: "series-credit-label" }, localizedExtra("artLabel")),
          el("span", { className: "series-credit-val" }, artList.join(", ")),
        ]),
      );
    } else if (storyList.length) {
      items.push(
        el("span", { className: "series-credit-item" }, [
          el("span", { className: "series-credit-label" }, localizedExtra("authorLabel")),
          el("span", { className: "series-credit-val" }, storyList.join(", ")),
        ]),
      );
    } else {
      items.push(
        el("span", { className: "series-credit-item" }, [
          el("span", { className: "series-credit-label" }, localizedExtra("artLabel")),
          el("span", { className: "series-credit-val" }, artList.join(", ")),
        ]),
      );
    }
    creditsRow = el("div", { className: "series-credits-row" }, items);
  }

  // 3. Expandable alternative titles row.
  let altTitlesRow = null;
  const altTitles = Array.isArray(meta?.altTitles) ? meta.altTitles.filter(Boolean) : [];
  if (altTitles.length) {
    const joinedAlt = altTitles.join(" / ");
    const canExpandAlt = altTitles.length > 1 || joinedAlt.length > 55;
    const altTextEl = el(
      "span",
      { className: `series-alt-text${state.altTitlesExpanded ? " is-expanded" : ""}` },
      joinedAlt,
    );
    const toggleAltBtn = canExpandAlt
      ? el(
          "button",
          {
            type: "button",
            className: `series-alt-toggle${state.altTitlesExpanded ? " is-expanded" : ""}`,
            "aria-label": localizedExtra("toggleAltTitles"),
            "aria-expanded": String(state.altTitlesExpanded),
            onclick: (event) => {
              state.altTitlesExpanded = !state.altTitlesExpanded;
              altTextEl.classList.toggle("is-expanded", state.altTitlesExpanded);
              event.currentTarget.classList.toggle("is-expanded", state.altTitlesExpanded);
              event.currentTarget.setAttribute("aria-expanded", String(state.altTitlesExpanded));
            },
          },
          [svgIcon(ICON.chevronDown)],
        )
      : null;
    altTitlesRow = el("div", { className: "series-alt-row" }, [
      svgIcon(ICON.globe, "ico series-alt-ico"),
      altTextEl,
      toggleAltBtn,
    ]);
  }

  // 4. Score & popularity row.
  let ratingRow = null;
  const hasScore = typeof meta?.score === "number" && meta.score > 0;
  const hasPop = typeof meta?.popularityCount === "number" && meta.popularityCount > 0;
  if (hasScore || hasPop) {
    const parts = [];
    if (hasScore) {
      parts.push(
        el("span", { className: "series-score-group" }, [
          svgIcon(ICON.star, "ico series-star-ico"),
          el("span", { className: "series-score-val" }, meta.score.toFixed(1)),
          meta.scoreCount
            ? el("span", { className: "series-score-count" }, `(${formatCompactCount(meta.scoreCount)})`)
            : null,
        ]),
      );
    }
    if (hasPop) {
      parts.push(
        el("span", { className: "series-pop-group" }, [
          el("span", { className: "series-pop-val" }, formatCompactCount(meta.popularityCount)),
          el("span", { className: "series-pop-label" }, meta.popularityLabel || "follows"),
        ]),
      );
    }
    ratingRow = el("div", { className: "series-rating-row" }, parts);
  }

  // Actions row keeps Read/Continue only (no Change Cover, no Bookmark, no 3 extra icons, no Share row).
  const resumeInfo = getSeriesReadingProgress({ ...series, chapters: readingChapters });
  const actionMode = resumeInfo?.chapter.mode || firstChapter?.mode || requestedMode;
  const edition = editionLabel(actionMode, resumeInfo?.chapter.toLang || firstChapter?.toLang || target);
  let primaryCtaBtn = null;
  if (resumeInfo) {
    const lang = resumeInfo.chapter.toLang;
    const continueLabel = localizedExtra("continueReading") +
      (actionMode !== "original" && lang ? ` tl:${lang}` : "");
    const resumeTip = resumeInfo.totalPages > 0
      ? `${localizedExtra("continueReading")} · ${resumeInfo.chapter.chapterLabel || localizedExtra("untitledChapter")} (${resumeInfo.pageIndex + 1} / ${resumeInfo.totalPages})`
      : `${localizedExtra("continueReading")} · ${resumeInfo.chapter.chapterLabel || localizedExtra("untitledChapter")}`;
    primaryCtaBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        title: resumeTip,
        onclick: () => navigateToChapter(resumeInfo.chapter.id),
      },
      [svgIcon(ICON.book), el("span", {}, continueLabel)],
    );
  } else if (firstChapter) {
    primaryCtaBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        onclick: () => navigateToChapter(firstChapter.id),
      },
      [
        svgIcon(ICON.book),
        el(
          "span",
          {},
          firstChapter.chapterLabel
            ? `${t("offlineRead")} · ${edition} · ${firstChapter.chapterLabel}`
            : `${t("offlineRead")} · ${edition}`,
        ),
      ],
    );
  }

  if (!firstChapter && requestedMode) {
    primaryCtaBtn = el("span", {}, `${edition} · ${localizedExtra("editionMissing")}`);
  }
  const ctaRow = primaryCtaBtn
    ? el("div", { className: "series-hero-cta" }, [primaryCtaBtn])
    : null;

  const hero = el("section", { className: "series-hero" }, [
    createSeriesCover(series, "series-hero-cover"),
    el("div", { className: "series-hero-info" }, [
      badgesRow,
      titleArea,
      creditsRow,
      altTitlesRow,
      ratingRow,
      ctaRow,
    ]),
  ]);

  const synopsisText = String(meta?.synopsis || "").trim();
  if (synopsisText) {
    const canClamp = synopsisText.length > 360;
    const isClamped = canClamp && !state.synopsisExpanded;
    const synopsisSection = el("section", { className: "series-synopsis-wrap", "aria-label": t("readerSynopsis") }, [
      el(
        "p",
        { className: `series-synopsis${isClamped ? " is-clamped" : ""}` },
        synopsisText,
      ),
      canClamp
        ? el(
            "button",
            {
              type: "button",
              className: "series-synopsis-toggle",
              "aria-expanded": String(state.synopsisExpanded),
              onclick: (event) => {
                state.synopsisExpanded = !state.synopsisExpanded;
                synopsisSection.querySelector(".series-synopsis").classList.toggle("is-clamped", !state.synopsisExpanded);
                event.currentTarget.setAttribute("aria-expanded", String(state.synopsisExpanded));
                event.currentTarget.textContent = localizedExtra(state.synopsisExpanded ? "showLess" : "showMore");
              },
            },
            state.synopsisExpanded ? localizedExtra("showLess") : localizedExtra("showMore"),
          )
        : null,
    ]);
    hero.append(synopsisSection);
  }

  const listEl = el("div", { className: "chapter-list" });
  if (series.chapterCount <= 3) state.chapterSearch = "";
  function renderChapters() {
    const query = state.chapterSearch.trim().toLowerCase();
    const visible = series.chapters.filter((ch) =>
      !query || String(ch.chapterLabel || "").toLowerCase().includes(query));
    if (state.chapterSort === "desc") visible.reverse();
    const rows = document.createDocumentFragment();
    for (const ch of visible) rows.append(buildChapterListRow(ch, series));
    if (!visible.length) rows.append(el("p", { className: "chapter-no-match", role: "status" }, t("readerNoChaptersFound")));
    listEl.replaceChildren(rows);
  }
  renderChapters();

  const listHeaderControls = [];
  if (series.chapterCount > 3) {
    listHeaderControls.push(
      el("div", { className: "chapter-search-wrap" }, [
        svgIcon(ICON.search, "search-ico"),
        el("input", {
          type: "search",
          className: "lib-search-input chapter-search-input",
          value: state.chapterSearch,
          placeholder: localizedExtra("chapterSearchPlaceholder"),
          "aria-label": localizedExtra("chapterSearchPlaceholder"),
          oninput: (event) => {
            state.chapterSearch = event.target.value;
            renderChapters();
          },
        }),
      ]),
    );
  }
  if (series.chapterCount > 1) {
    listHeaderControls.push(
      el(
        "button",
        {
          type: "button",
          className: "btn btn-compact",
          onclick: (event) => {
            state.chapterSort = state.chapterSort === "asc" ? "desc" : "asc";
            writeStoredChoice(CHAPTER_SORT_STORAGE_KEY, state.chapterSort);
            event.currentTarget.lastElementChild.textContent = localizedExtra(state.chapterSort === "asc" ? "sortAsc" : "sortDesc");
            renderChapters();
          },
        },
        [
          svgIcon(ICON.sort),
          el(
            "span",
            {},
            state.chapterSort === "asc" ? localizedExtra("sortAsc") : localizedExtra("sortDesc"),
          ),
        ],
      ),
    );
  }

  const listHeader = el("div", { className: "chapter-list-header" }, [
    el(
      "h2",
      { className: "chapter-list-heading" },
      `${localizedExtra("chaptersHeading")} (${series.chapterCount})`,
    ),
    listHeaderControls.length
      ? el("div", { className: "chapter-list-controls" }, listHeaderControls)
      : null,
  ]);

  // Right sidebar: Genres, Themes, Tags, Trackers, and other downloaded series in Library.
  const asideSections = [];
  const genres = Array.isArray(meta?.genres) ? meta.genres.filter(Boolean) : [];
  const themes = Array.isArray(meta?.themes) ? meta.themes.filter(Boolean) : [];
  const tags = Array.isArray(meta?.tags) ? meta.tags.filter(Boolean) : [];

  if (state.metaLoadingKey === series.key && !genres.length && !themes.length && !tags.length) {
    asideSections.push(
      el("section", { className: "aside-section", "aria-hidden": "true" }, [
        el("span", { className: "series-skeleton-pill" }),
        el("div", { className: "aside-pill-list" }, [
          el("span", { className: "series-skeleton-pill" }),
          el("span", { className: "series-skeleton-pill is-short" }),
          el("span", { className: "series-skeleton-pill" }),
          el("span", { className: "series-skeleton-pill is-short" }),
        ]),
      ]),
    );
  } else {
    for (const [heading, values] of [
      ["genresHeading", genres],
      ["themesHeading", themes],
      ["tagsHeading", tags],
    ]) {
      if (!values.length) continue;
      const pills = values.map(value => el("span", { className: "aside-pill" }, value));
      const list = el("div", { className: "aside-pill-list" }, pills);
      const extra = pills.slice(8);
      if (extra.length) {
        const toggle = el("button", { type: "button", className: "aside-pill aside-more" });
        const setExpanded = (expanded) => {
          for (const pill of extra) pill.hidden = !expanded;
          toggle.setAttribute("aria-expanded", String(expanded));
          toggle.textContent = expanded ? localizedExtra("showLess")
            : `+${extra.length} ${uiLang() === "id" ? "lainnya" : "more"}`;
        };
        setExpanded(false);
        toggle.onclick = () => setExpanded(toggle.getAttribute("aria-expanded") !== "true");
        list.append(toggle);
      }
      asideSections.push(el("section", { className: "aside-section" }, [
        el("h3", { className: "aside-heading" }, localizedExtra(heading)),
        list,
      ]));
    }
  }

  const trackerLinks = [];
  if (meta?.malUrl) {
    trackerLinks.push(
      el(
        "a",
        {
          className: "tracker-link tracker-mal",
          href: meta.malUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "MyAnimeList",
          "aria-label": "Open on MyAnimeList",
        },
        "MAL",
      ),
    );
  }
  if (meta?.anilistUrl) {
    trackerLinks.push(
      el(
        "a",
        {
          className: "tracker-link tracker-al",
          href: meta.anilistUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "AniList",
          "aria-label": "Open on AniList",
        },
        [el("span", { className: "tracker-al-a" }, "A"), el("span", { className: "tracker-al-l" }, "L")],
      ),
    );
  }
  if (meta?.mangaUpdatesUrl) {
    trackerLinks.push(
      el(
        "a",
        {
          className: "tracker-link tracker-mu",
          href: meta.mangaUpdatesUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "MangaUpdates",
          "aria-label": "Open on MangaUpdates",
        },
        "MU",
      ),
    );
  }
  if (meta?.mangadexUrl) {
    trackerLinks.push(
      el(
        "a",
        {
          className: "tracker-link tracker-md",
          href: meta.mangadexUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "MangaDex",
          "aria-label": "Open on MangaDex",
        },
        "MD",
      ),
    );
  }
  if (meta?.mangabakaUrl) {
    trackerLinks.push(
      el(
        "a",
        {
          className: "tracker-link tracker-mb",
          href: meta.mangabakaUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "MangaBaka",
          "aria-label": "Open on MangaBaka",
        },
        "MB",
      ),
    );
  }
  if (trackerLinks.length) {
    asideSections.push(
      el("section", { className: "aside-section" }, [
        el("h3", { className: "aside-heading" }, localizedExtra("trackersHeading")),
        el("div", { className: "aside-trackers" }, trackerLinks),
      ]),
    );
  }

  const otherSeries = seriesList.filter((s) => s.key !== series.key).slice(0, 6);
  if (otherSeries.length) {
    const heading = el("div", { className: "aside-library-heading" }, [
      el("h3", { className: "aside-heading aside-heading-lg" }, localizedExtra("moreInLibrary")),
    ]);
    const items = otherSeries.map(other => el("button", {
      type: "button",
      className: "aside-library-item",
      onclick: () => navigateToSeries(other.key),
    }, [
      createSeriesCover(other, "aside-library-thumb"),
      el("div", { className: "aside-library-info" }, [
        el("span", { className: "aside-library-title", title: other.title }, other.title),
        el("span", { className: "aside-library-sub" },
          `${localizedExtra("chShort", other.chapterCount)} ? ${formatBytesMb(other.totalBytes)}`),
      ]),
    ]));
    const list = el("div", { className: "aside-library-list", "aria-live": "polite" }, items[0]);
    if (items.length > 1) {
      let current = 0;
      const arrow = (step, icon, label) => el("button", {
        type: "button",
        className: "aside-library-arrow",
        "aria-label": label,
        onclick: () => {
          current = (current + step + items.length) % items.length;
          list.replaceChildren(items[current]);
        },
      }, svgIcon(icon));
      heading.append(arrow(-1, ICON.prev, t("readerPrevPage")), arrow(1, ICON.next, t("readerNextPage")));
    }
    asideSections.push(el("section", { className: "aside-section aside-library-section" }, [heading, list]));
  }

  const primaryCol = el("div", { className: "series-primary" }, [
    hero,
    el("section", { className: "series-chapters" }, [listHeader, listEl]),
    el("details", { className: "library-management" }, [
      el("summary", {}, t("readerManageSeries")),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-danger btn-compact",
          onclick: () => {
            openConfirmDialog({
              message: localizedExtra("deleteSeriesConfirm", series.title),
              confirmLabel: localizedExtra("deleteSeries"),
              onConfirm: async () => {
                const ids = series.chapters.map((ch) => ch.id);
                for (const ch of series.chapters) {
                  await deleteChapter(ch.id);
                }
                clearSeriesReadingProgress(series.key, ids);
                await deleteSeriesMeta(series.key).catch(() => {});
                state.activeSeriesMeta = null;
                await refreshLibraryData();
              },
            });
          },
        },
        [svgIcon(ICON.trash), el("span", {}, localizedExtra("deleteSeries"))],
      ),
    ]),
  ]);

  const layoutChildren = asideSections.length
    ? [primaryCol, el("aside", { className: "series-aside" }, asideSections)]
    : [primaryCol];

  const main = el("main", { className: "lib-main series-main" }, [
    el("div", { className: `series-layout${asideSections.length ? " has-aside" : ""}` }, layoutChildren),
  ]);

  dom.root.textContent = "";
  dom.root.append(el("div", { className: "lib-shell series-detail" }, [header, main]));
}

/* ---------- Reader View ---------- */

function setTopbarVisible(visible) {
  state.topbarVisible = Boolean(visible);
  if (dom.readerTopbar) {
    dom.readerTopbar.classList.toggle("is-hidden", !state.topbarVisible);
  }
}

function updateReaderCounter() {
  const total = state.activePages.length;
  const spread = visiblePages();
  if (dom.readerCounter) dom.readerCounter.value = String(spread[0]);
  const rail = dom.readerPageRail;
  if (rail) {
    const previous = rail.querySelector('[aria-current="page"]');
    const current = rail.children[state.currentPageIndex];
    rail.querySelector(".is-facing")?.classList.remove("is-facing");
    if (spread.length === 2) {
      const facing = spread.find(index => index !== state.currentPageIndex);
      rail.children[facing].classList.add("is-facing");
    }
    if (previous !== current) {
      if (previous) {
        previous.removeAttribute("aria-current");
        previous.tabIndex = -1;
      }
      current.setAttribute("aria-current", "page");
      current.tabIndex = 0;
    }
  }
  dom.readerTopbar?.style.setProperty("--read-progress", String((spread.at(-1) + 1) / total));
  if (dom.readerSingleIndicator) dom.readerSingleIndicator.textContent = pageRangeLabel(spread);
}

function persistCurrentReaderProgress() {
  if (state.routeView !== "reader" || !state.activeChapter || state.activePages.length === 0) return;
  const seriesKey =
    state.adjacent.series?.key ||
    normalizeSeriesKey({
      title: state.activeChapter.title,
      siteHost: state.activeChapter.siteHost,
    });
  saveReadingProgress({
    seriesKey,
    chapterId: state.activeChapter.id,
    pageIndex: state.currentPageIndex,
    totalPages: state.activePages.length,
  });
}

// Reader-initiated jumps should keep the current navbar visibility.
function scrollReaderTo(top) {
  window.scrollTo({ top, behavior: "instant" });
  state.lastScrollY = window.scrollY;
}

function scrollToReaderPage(pageIndex) {
  if (!dom.readerStage) return;
  const target = dom.readerStage.querySelector(`[data-page-index="${pageIndex}"]`);
  if (!target) return;
  const inset = state.topbarVisible ? dom.readerTopbar.offsetHeight + 8 : 0;
  const rect = target.getBoundingClientRect();
  const top = Math.max(0, window.scrollY + rect.top - inset);
  // A queued scroll update must not override an explicit page selection.
  cancelAnimationFrame(readerScrollRaf);
  readerScrollRaf = 0;
  scrollReaderTo(top);
}

function jumpToReaderPage(index) {
  if (state.readingMode !== "vertical") return showPagedIndex(index);
  state.suppressProgressUntil = 0;
  state.currentPageIndex = index;
  scrollToReaderPage(index);
  updateReaderCounter();
  persistCurrentReaderProgress();
}

function createPageRail(pages) {
  const rail = el("nav", { className: "reader-page-rail", "aria-label": t("readerJumpPage") });
  pages.forEach((_, index) => {
    const marker = el("button", {
      type: "button",
      tabIndex: -1,
      "aria-label": `${t("readerPageNumber")} ${index + 1}`,
      "data-page": index + 1,
      onclick: () => jumpToReaderPage(index),
    });
    marker.style.setProperty("--page-center", `${(index + 0.5) * 100 / pages.length}%`);
    rail.append(marker);
  });
  // Only the current page is in the tab order, even for long chapters.
  rail.onkeydown = (event) => {
    const index = state.currentPageIndex;
    let next;
    switch (event.key) {
      case "ArrowUp": next = Math.max(0, index - 1); break;
      case "ArrowDown": next = Math.min(pages.length - 1, index + 1); break;
      case "Home": next = 0; break;
      case "End": next = pages.length - 1; break;
      default: return;
    }
    event.preventDefault();
    rail.children[next].focus({ preventScroll: true });
    jumpToReaderPage(next);
  };
  return rail;
}

function sizeReaderControls() {
  if (dom.readerTopbar?.querySelector(".layout-panel:popover-open")) positionLayoutPanel();
  if (dom.readerPageRail) {
    dom.readerPageRail.style.setProperty("--bar-height", `${dom.readerTopbar.offsetHeight}px`);
  }
}

function pageOrder() {
  return state.pageOrder || (state.readingMode === "double" ? "rtl" : "ltr");
}

function isWidePage(page) {
  return page.height > 0 && page.width > page.height;
}

// Index by the original page so selecting either half keeps the exact reading position.
function buildSpreads(pages, offset) {
  const spreads = [];
  for (let i = 0; i < pages.length;) {
    const pair = !(offset && i === 0) && i + 1 < pages.length &&
      !isWidePage(pages[i]) && !isWidePage(pages[i + 1]);
    const spread = pair ? [i, i + 1] : [i];
    for (const index of spread) spreads[index] = spread;
    i += spread.length;
  }
  return spreads;
}

function visiblePages(index = state.currentPageIndex) {
  return state.spreads[index] || [index];
}

function pageRangeLabel(spread) {
  return `${spread.map(index => index + 1).join("\u2013")} / ${state.activePages.length}`;
}

function turnPage(step) {
  const spread = visiblePages();
  const target = step > 0 ? spread.at(-1) + 1 : spread[0] - 1;
  if (target < 0 || target >= state.activePages.length) return;
  showPagedIndex(visiblePages(target)[0]);
  if (state.swipePages && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const shift = (pageOrder() === "rtl" ? -1 : 1) * step * 20;
    for (const img of dom.readerStage.querySelectorAll(".reader-page-img")) {
      img.animate([{ transform: `translateX(${shift}px)` }, { transform: "none" }], { duration: 110, easing: "ease-out" });
    }
  }
}

function turnFromSide(side) {
  turnPage(pageOrder() === "rtl" ? -side : side);
}

function renderPagedImages() {
  const spread = visiblePages();
  const canvas = dom.readerStage.querySelector(".reader-single-canvas");
  canvas.dir = pageOrder();
  canvas.classList.toggle("is-pair", spread.length === 2);
  canvas.replaceChildren(...spread.map(index => {
    const page = state.activePages[index];
    const img = el("img", {
      className: "reader-page-img",
      src: state.activePageUrls[index],
      alt: `${t("readerPageNumber")} ${index + 1}`,
      width: page.width || undefined,
      height: page.height || undefined,
      decoding: "async",
      draggable: false,
    });
    // Older downloads can lack dimensions. Only inspect pages already on screen.
    if (!page.width || !page.height) {
      img.onload = () => {
        if (!img.isConnected) return;
        page.width = img.naturalWidth;
        page.height = img.naturalHeight;
        if (state.readingMode === "double" && isWidePage(page)) renderReaderStage();
      };
    }
    return img;
  }));
  canvas.scrollLeft = 0;
  const prev = dom.readerStage.querySelector(".page-prev");
  const next = dom.readerStage.querySelector(".page-next");
  const focused = document.activeElement;
  prev.disabled = spread[0] === 0;
  next.disabled = spread.at(-1) === state.activePages.length - 1;
  if (focused === prev && prev.disabled) next.focus({ preventScroll: true });
  if (focused === next && next.disabled) prev.focus({ preventScroll: true });
}

function showPagedIndex(index) {
  if (index === state.currentPageIndex) return;
  const sameSpread = visiblePages().includes(index);
  state.currentPageIndex = index;
  persistCurrentReaderProgress();
  if (!sameSpread) renderPagedImages();
  updateReaderCounter();
  scrollReaderTo(0);
}

function createPageCanvas() {
  const canvas = el("div", { className: "reader-single-canvas" });
  canvas.classList.toggle("allow-swipe", state.swipePages);
  let start = null;
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || dom.readerTopbar.querySelector(":popover-open")) {
      start = null;
      return;
    }
    start = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointercancel = () => { start = null; };
  canvas.onpointerup = event => {
    if (!start || !event.isPrimary) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = null;
    if (Math.hypot(dx, dy) < 8) {
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      if (x < 0.3 || x > 0.7) turnFromSide(x < 0.3 ? -1 : 1);
      else setTopbarVisible(!state.topbarVisible);
    } else if (state.swipePages && Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      turnFromSide(dx < 0 ? 1 : -1);
    }
  };
  return canvas;
}

function navigateBackFromReader() {
  persistCurrentReaderProgress();
  if (state.adjacent.series) {
    navigateToSeries(state.adjacent.series.key);
  } else {
    navigateToLibrary();
  }
}

function readerBackLabel() {
  return t(state.adjacent.series ? "readerBackSeries" : "readerBackToLibrary");
}

function buildAdjacentChapterButtons() {
  const out = [];
  if (state.adjacent.prevChapter) {
    const prev = state.adjacent.prevChapter;
    out.push(
      el(
        "button",
        {
          type: "button",
          className: "btn btn-compact",
          title: prev.chapterLabel || localizedExtra("prevChapter"),
          onclick: () => navigateToChapter(prev.id),
        },
        [svgIcon(ICON.prev), el("span", {}, prev.chapterLabel || localizedExtra("prevChapter"))],
      ),
    );
  }
  if (state.adjacent.nextChapter) {
    const next = state.adjacent.nextChapter;
    out.push(
      el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-compact",
          title: next.chapterLabel || localizedExtra("nextChapter"),
          onclick: () => navigateToChapter(next.id),
        },
        [el("span", {}, next.chapterLabel || localizedExtra("nextChapter")), svgIcon(ICON.next)],
      ),
    );
  }
  return out;
}

function renderReaderStage() {
  if (!dom.readerStage) return;
  const stage = dom.readerStage;
  stage.className = `reader-stage mode-${state.readingMode} zoom-${state.zoomPreset}`;
  stage.textContent = "";
  dom.readerSingleIndicator = null;

  const pages = state.activePages;
  const urls = state.activePageUrls;

  state.spreads = state.readingMode === "double" ? buildSpreads(pages, state.offsetPages) : [];
  const options = [];
  for (let i = 0; i < pages.length;) {
    const spread = visiblePages(i);
    options.push(el("option", { value: String(i) }, pageRangeLabel(spread)));
    i += spread.length;
  }
  dom.readerCounter.replaceChildren(...options);

  if (state.readingMode === "vertical") {
    const strip = el("div", { className: "reader-strip" });
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      const img = el("img", {
        className: "reader-page-img",
        src: urls[i],
        alt: `${t("readerPageNumber")} ${i + 1}`,
        width: page.width || undefined,
        height: page.height || undefined,
        loading: Math.abs(i - state.currentPageIndex) <= 3 ? "eager" : "lazy",
        decoding: "async",
      });
      fragment.append(
        el("figure", { className: "reader-page-frame", "data-page-index": String(i) }, [img]),
      );
    }
    strip.append(fragment);

    const footerBar = el("div", { className: "reader-footer-bar" }, [
      el(
        "button",
        {
          type: "button",
          className: "btn btn-compact",
          onclick: navigateBackFromReader,
        },
        [svgIcon(ICON.back), el("span", {}, readerBackLabel())],
      ),
      ...buildAdjacentChapterButtons(),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-compact",
          onclick: (event) => void triggerCbzExport(state.activeChapter.id, event.currentTarget),
        },
        [svgIcon(ICON.download), el("span", {}, localizedExtra("exportCbz"))],
      ),
    ]);

    stage.append(strip, footerBar);
  } else {
    const rtl = pageOrder() === "rtl";
    const prevBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-compact page-prev",
        "aria-label": t("readerPrevPage"),
        onclick: () => turnPage(-1),
      },
      [svgIcon(rtl ? ICON.next : ICON.prev), el("span", {}, t("readerPrevPage"))],
    );

    const nextBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-primary btn-compact page-next",
        "aria-label": t("readerNextPage"),
        onclick: () => turnPage(1),
      },
      [el("span", {}, t("readerNextPage")), svgIcon(rtl ? ICON.prev : ICON.next)],
    );

    const indicator = el(
      "span",
      { className: "reader-single-indicator", "aria-live": "polite" },
      pageRangeLabel(visiblePages()),
    );
    dom.readerSingleIndicator = indicator;

    const navBar = el("div", { className: "reader-single-nav" }, [
      el("div", { className: "reader-page-nav", dir: pageOrder() }, [prevBtn, indicator, nextBtn]),
      ...buildAdjacentChapterButtons(),
    ]);
    stage.append(
      el("div", { className: "reader-single" }, [
        createPageCanvas(),
        navBar,
      ]),
    );
    renderPagedImages();
  }

  updateReaderCounter();
}

function positionLayoutPanel() {
  const trigger = dom.readerTopbar?.querySelector(".layout-trigger");
  if (!trigger?.isConnected) return;
  const panel = trigger.nextElementSibling;
  const rect = trigger.getBoundingClientRect();
  panel.style.setProperty("--layout-center", `${rect.left + rect.width / 2}px`);
  panel.style.setProperty("--layout-top", `${rect.bottom + 10}px`);
}

function createLayoutControl() {
  const modes = [
    ["single", t("readerSingle"), ICON.single],
    ["double", t("readerDouble"), ICON.double],
    ["vertical", t("readerStrip"), ICON.strip],
  ];
  const trigger = el("button", { type: "button", className: "btn layout-trigger" });
  trigger.setAttribute("popovertarget", "reader-layout-panel");

  function choices(label, options, onChoose) {
    return el("div", { className: "layout-choices", role: "group", "aria-label": label },
      options.map(([value, name, icon]) => el("button", {
        type: "button", value,
        onclick: () => onChoose(value),
      }, [icon ? svgIcon(icon) : null, name])));
  }

  function toggle(label, hint, checked, onChange) {
    return el("label", { className: "layout-toggle" }, [
      el("strong", {}, label),
      el("input", { type: "checkbox", role: "switch", checked, "aria-label": label,
        onchange: event => onChange(event.target.checked) }),
      el("small", {}, hint),
    ]);
  }

  const modeGroup = choices(t("readerModeLabel"), modes, mode => {
    if (state.readingMode === mode) return;
    state.readingMode = mode;
    writeStoredChoice(MODE_STORAGE_KEY, mode);
    refresh();
  });
  const orderGroup = choices(t("readerPageOrder"), [
    ["ltr", t("readerLTR")], ["rtl", t("readerRTL")],
  ], order => {
    state.pageOrder = order;
    writeStoredChoice(ORDER_STORAGE_KEY, order);
    refresh();
  });
  const orderRow = el("div", { className: "layout-setting" }, [
    el("strong", {}, t("readerPageOrder")), orderGroup, el("small", {}, t("readerOrderHint")),
  ]);
  const offset = toggle(t("readerOffset"), t("readerOffsetHint"), state.offsetPages, checked => {
    state.offsetPages = checked;
    writeStoredChoice(OFFSET_STORAGE_KEY, String(checked));
    refresh();
  });
  const swipe = toggle(t("readerSwipe"), t("readerSwipeHint"), state.swipePages, checked => {
    state.swipePages = checked;
    writeStoredChoice(SWIPE_STORAGE_KEY, String(checked));
    dom.readerStage.querySelector(".reader-single-canvas").classList.toggle("allow-swipe", checked);
  });
  const panel = el("div", {
    id: "reader-layout-panel", className: "layout-panel", popover: "auto",
    role: "group", "aria-label": t("readerLayout"),
  }, [
    el("div", { className: "layout-setting" }, [el("strong", {}, t("readerModeLabel")), modeGroup]),
    orderRow, offset, swipe,
  ]);
  panel.addEventListener("beforetoggle", positionLayoutPanel);

  function sync() {
    const [, name, icon] = modes.find(([mode]) => mode === state.readingMode);
    trigger.replaceChildren(svgIcon(icon), el("span", { className: "layout-prefix" }, t("readerLayout") + " ·"),
      name, svgIcon(ICON.chevronDown));
    for (const button of modeGroup.children) button.setAttribute("aria-pressed", String(button.value === state.readingMode));
    for (const button of orderGroup.children) button.setAttribute("aria-pressed", String(button.value === pageOrder()));
    orderRow.hidden = swipe.hidden = state.readingMode === "vertical";
    offset.hidden = state.readingMode !== "double";
  }

  function refresh() {
    sync();
    renderReaderStage();
    sizeReaderControls();
    if (state.readingMode === "vertical") scrollToReaderPage(state.currentPageIndex);
    else scrollReaderTo(0);
  }

  sync();
  return el("div", { className: "reader-layout" }, [trigger, panel]);
}

function mountReaderShell({ preserveScroll = false } = {}) {
  document.documentElement.lang = uiLang();
  const chapter = state.activeChapter;
  const pages = state.activePages;

  if (!chapter || pages.length === 0) {
    document.title = `Koma Translator - ${t("readerNotFound")}`;
    dom.root.textContent = "";
    dom.root.append(
      el("div", { className: "reader-shell" }, [
        el("div", { className: "reader-not-found" }, [
          el("p", {}, t("readerNotFound")),
          el(
            "button",
            {
              type: "button",
              className: "btn btn-primary",
              onclick: navigateToLibrary,
            },
            [svgIcon(ICON.back), el("span", {}, t("readerBackToLibrary"))],
          ),
        ]),
      ]),
    );
    return;
  }

  const fullTitle = chapter.chapterLabel
    ? `${chapter.title} - ${chapter.chapterLabel}`
    : chapter.title || "Untitled";
  document.title = `${fullTitle} - Koma Translator`;

  const layout = createLayoutControl();
  const zoomButtons = new Map();
  const zoomGroup = el(
    "div",
    { className: "seg-group", role: "group", "aria-label": t("readerZoomLabel") },
    [
      ["fit", t("readerZoomFit")],
      ["wide", t("readerZoomWide")],
      ["original", t("readerZoomOriginal")],
    ].map(([preset, label]) => {
      const btn = el(
        "button",
        {
          type: "button",
          className: `seg-btn${state.zoomPreset === preset ? " is-active" : ""}`,
          "aria-pressed": String(state.zoomPreset === preset),
          onclick: () => {
            if (state.zoomPreset === preset) return;
            state.zoomPreset = preset;
            writeStoredChoice(ZOOM_STORAGE_KEY, preset);
            for (const [p, b] of zoomButtons.entries()) {
              b.classList.toggle("is-active", p === preset);
              b.setAttribute("aria-pressed", String(p === preset));
            }
            if (dom.readerStage) {
              const frame = state.readingMode === "vertical"
                ? dom.readerStage.querySelector(`[data-page-index="${state.currentPageIndex}"]`)
                : null;
              const before = frame?.getBoundingClientRect();
              const top = dom.readerTopbar.offsetHeight;
              const anchor = before && before.top >= top ? before.top : Math.max(top, window.innerHeight * 0.35);
              dom.readerStage.className = `reader-stage mode-${state.readingMode} zoom-${state.zoomPreset}`;
              if (before?.height) {
                const after = frame.getBoundingClientRect();
                const fraction = (anchor - before.top) / before.height;
                window.scrollBy({ top: after.top + fraction * after.height - anchor, behavior: "auto" });
                state.lastScrollY = window.scrollY;
              } else if (!frame) {
                scrollReaderTo(0);
              }
            }
          },
        },
        label,
      );
      zoomButtons.set(preset, btn);
      return btn;
    }),
  );

  const counterEl = el("select", {
    className: "reader-page-counter",
    "aria-label": t("readerJumpPage"),
    title: t("readerJumpPage"),
    onchange: event => jumpToReaderPage(Number(event.target.value)),
  });

  const topbar = el("header", { className: "reader-topbar" }, [
    el("div", { className: "reader-topbar-inner" }, [
      el("div", { className: "reader-top-left" }, [
        el(
          "button",
          {
            type: "button",
            className: "btn btn-compact reader-back",
            "aria-label": readerBackLabel(),
            title: readerBackLabel(),
            onclick: navigateBackFromReader,
          },
          [svgIcon(ICON.back), el("span", {}, readerBackLabel())],
        ),
        el("div", { className: "reader-chapter-meta", title: fullTitle }, [
          el("span", { className: "reader-chapter-title" }, chapter.title || "Untitled"),
          el("div", { className: "reader-chapter-sub-row" }, [
            chapter.chapterLabel
              ? el("span", { className: "reader-chapter-sub" }, chapter.chapterLabel)
              : null,
            el(
              "span",
              {
                className: `chapter-mode-tag chapter-mode-tag--${normalizeChapterMode(chapter.mode)}`,
              },
              normalizeChapterMode(chapter.mode) === "original"
                ? t("readerBadgeOriginal")
                : [t("readerBadgeTranslated"), chapter.toLang?.toUpperCase()].filter(Boolean).join(" · "),
            ),
          ]),
        ]),
      ]),
      counterEl,
      el("div", { className: "reader-top-right" }, [
        layout,
        zoomGroup,
        el(
          "button",
          {
            type: "button",
            className: "btn btn-compact reader-export",
            "aria-label": localizedExtra("exportCbz"),
            title: localizedExtra("exportCbz"),
            onclick: (event) => void triggerCbzExport(chapter.id, event.currentTarget),
          },
          [svgIcon(ICON.download), el("span", {}, localizedExtra("exportCbz"))],
        ),
      ]),
    ]),
  ]);

  const stage = el("main", {
    className: `reader-stage mode-${state.readingMode} zoom-${state.zoomPreset}`,
    onclick: (event) => {
      if (event.target.closest("button, a, input, select, .reader-single-canvas, .reader-single-nav, .reader-footer-bar")) {
        return;
      }
      setTopbarVisible(!state.topbarVisible);
    },
  });

  dom.readerTopbar = topbar;
  dom.readerCounter = counterEl;
  dom.readerPageRail = pages.length > 1 ? createPageRail(pages) : null;
  dom.readerStage = stage;
  dom.readerSingleIndicator = null;

  dom.root.textContent = "";
  dom.root.append(el("div", { className: "reader-shell" }, [topbar, dom.readerPageRail, stage]));
  sizeReaderControls();

  state.topbarVisible = true;
  renderReaderStage();
  if (!preserveScroll) {
    if (state.readingMode === "vertical" && state.currentPageIndex > 0) {
      const targetIndex = state.currentPageIndex;
      state.suppressProgressUntil = Date.now() + 500;
      const align = () => {
        if (stage !== dom.readerStage || state.currentPageIndex !== targetIndex ||
            state.routeView !== "reader" || state.readingMode !== "vertical") return;
        scrollToReaderPage(targetIndex);
      };
      align();
      requestAnimationFrame(align);
      const targetImg = dom.readerStage?.querySelector(
        `[data-page-index="${targetIndex}"] img`,
      );
      if (targetImg && !targetImg.complete) {
        targetImg.addEventListener("load", align, { once: true });
      }
    } else {
      scrollReaderTo(0);
    }
  }
}

function updateActivePageFromScroll() {
  if (state.routeView !== "reader" || state.readingMode !== "vertical" || !dom.readerStage) return;
  const frames = dom.readerStage.querySelectorAll(".reader-page-frame");
  if (!frames.length) return;

  // A short final page may never reach the normal reading position.
  const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
  const anchorY = atEnd ? window.innerHeight : window.innerHeight * 0.35;
  let bestIndex = state.currentPageIndex;
  let bestDistance = Infinity;

  for (let i = 0; i < frames.length; i += 1) {
    const rect = frames[i].getBoundingClientRect();
    if (rect.top <= anchorY && rect.bottom >= anchorY) {
      bestIndex = i;
      break;
    }
    const dist = Math.min(Math.abs(rect.top - anchorY), Math.abs(rect.bottom - anchorY));
    if (dist < bestDistance) {
      bestDistance = dist;
      bestIndex = i;
    }
  }

  if (Date.now() < state.suppressProgressUntil) return;
  if (bestIndex !== state.currentPageIndex) {
    state.currentPageIndex = bestIndex;
    updateReaderCounter();
    persistCurrentReaderProgress();
  }
}

function handleWindowScroll() {
  if (state.routeView !== "reader" || !state.activeChapter || state.activePages.length === 0) return;

  const y = window.scrollY || 0;
  if (y === state.lastScrollY) return;
  state.lastScrollY = y;
  if (state.topbarVisible && !dom.readerTopbar.querySelector(":popover-open")) {
    if (dom.readerTopbar.contains(document.activeElement)) document.activeElement.blur();
    setTopbarVisible(false);
  }
  if (state.readingMode === "vertical" && !readerScrollRaf) {
    readerScrollRaf = requestAnimationFrame(() => {
      readerScrollRaf = 0;
      updateActivePageFromScroll();
    });
  }
}

function handleFocusIn(event) {
  if (state.routeView !== "reader" || !dom.readerTopbar) return;
  if (dom.readerTopbar.contains(event.target)) {
    setTopbarVisible(true);
  }
}

function handleKeyDown(event) {
  if (state.routeView !== "reader" || !state.activeChapter || state.activePages.length === 0) return;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;

  const target = event.target;
  const tag = target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
    return;
  }

  if (dom.readerTopbar.querySelector(":popover-open")) return;
  if (state.readingMode !== "vertical" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    turnFromSide(event.key === "ArrowLeft" ? -1 : 1);
  }
}

/* ---------- Routing & Lifecycle ---------- */

function editionLabel(mode, target) {
  if (mode === "original") return t("readerBadgeOriginal");
  const language = TARGET_LANGS.find(([code]) => code === target)?.[1];
  return [t("readerBadgeTranslated"), language].filter(Boolean).join(" · ");
}

async function renderRoute() {
  const loadSeq = ++state.routeSeq;
  const route = parseRoute();

  revokeTrackedUrls();
  dom.readerPageRail = null;
  state.routeView = route.view;
  state.routeChapterId = route.chapterId;
  state.routeSeriesKey = route.seriesKey;
  state.editingChapterId = "";
  state.editingSeriesTitle = false;
  state.activeChapter = null;
  state.activePages = [];
  state.activePageUrls = [];
  state.adjacent = { series: null, prevChapter: null, nextChapter: null, index: -1, total: 0 };
  state.currentPageIndex = 0;

  if (route.view === "reader" && route.chapterId) {
    const [data, allChapters] = await Promise.all([
      getChapterWithPages(route.chapterId),
      listChapters().catch(() => []),
    ]);
    if (loadSeq !== state.routeSeq) return;

    migrateLanguageProgress(allChapters);
    const migrated = !data && allChapters.find((ch) => ch.legacyId === route.chapterId);
    if (migrated) return navigateToChapter(migrated.id);
    state.chapters = allChapters;
    if (data && data.chapter) {
      state.activeChapter = data.chapter;
      state.activePages = Array.isArray(data.pages) ? data.pages : [];
      state.activePageUrls = state.activePages.map((page) => trackObjectUrl(page.blob));
      state.adjacent = findAdjacentChapters(allChapters, data.chapter.id);
      const savedProgress = getChapterReadingProgress(data.chapter.id);
      if (savedProgress && state.activePages.length > 0) {
        state.currentPageIndex = Math.max(
          0,
          Math.min(state.activePages.length - 1, savedProgress.pageIndex),
        );
      }
      persistCurrentReaderProgress();
    }
    mountReaderShell();
    return;
  }

  const chapters = await listChapters();
  if (loadSeq !== state.routeSeq) return;

  migrateLanguageProgress(chapters);
  state.chapters = chapters;

  if (route.view === "series" && route.seriesKey) {
    state.altTitlesExpanded = false;
    state.synopsisExpanded = false;
    state.chapterSearch = "";
    state.activeSeriesMeta = await getSeriesMeta(route.seriesKey).catch(() => null);
    if (loadSeq !== state.routeSeq) return;
    mountSeriesDetailShell();

    const needsMetaFetch =
      !state.activeSeriesMeta ||
      !Array.isArray(state.activeSeriesMeta.genres) ||
      !state.activeSeriesMeta.trackersV2;
    if (needsMetaFetch && !state.metaFetchedKeys.has(route.seriesKey)) {
      state.metaFetchedKeys.add(route.seriesKey);
      const series = groupChaptersBySeries(state.chapters).find((s) => s.key === route.seriesKey);
      if (series) {
        state.metaLoadingKey = series.key;
        mountSeriesDetailShell();
        const hintUrl = series.chapters[0]?.sourceUrl || "";
        void fetchBestSeriesMetadata(series.title, { sourceUrl: hintUrl })
          .then(async (fetched) => {
            if (!fetched) return;
            const saved = await saveSeriesMeta(series.key, fetched).catch(() => null);
            if (loadSeq !== state.routeSeq || state.routeSeriesKey !== series.key) return;
            state.activeSeriesMeta = saved || { ...fetched, key: series.key };
          })
          .catch(() => {})
          .finally(() => {
            if (state.metaLoadingKey === series.key) state.metaLoadingKey = "";
            if (loadSeq === state.routeSeq && state.routeSeriesKey === series.key) {
              mountSeriesDetailShell();
            }
          });
        return;
      }
    }
    return;
  }

  mountLibraryShell();
}

function handleStorageChanged(changes, areaName) {
  if (!changes || areaName !== "sync") return;

  let shouldRefreshLanguage = false;
  if (PREFERENCE_KEY.UI_THEME in changes) {
    const nextTheme = changes[PREFERENCE_KEY.UI_THEME].newValue;
    state.settings[PREFERENCE_KEY.UI_THEME] = nextTheme;
    applyTheme(nextTheme);
  }

  if (PREFERENCE_KEY.SYSTEM_LANGUAGE in changes) {
    const nextLang = changes[PREFERENCE_KEY.SYSTEM_LANGUAGE].newValue;
    state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE] = nextLang;
    setUiLang(nextLang);
    shouldRefreshLanguage = true;
  }

  if (shouldRefreshLanguage) {
    if (state.routeView === "reader") {
      const preservedPage = state.currentPageIndex;
      const preservedScrollY = window.scrollY || 0;
      mountReaderShell({ preserveScroll: true });
      if (state.activePages.length > 0) {
        state.currentPageIndex = Math.min(preservedPage, state.activePages.length - 1);
        renderReaderStage();
        if (state.readingMode === "vertical" && preservedScrollY > 0) {
          scrollReaderTo(preservedScrollY);
        }
      }
    } else if (state.routeView === "series") {
      mountSeriesDetailShell();
    } else {
      mountLibraryShell();
    }
  }
}

async function init() {
  const style = document.createElement("style");
  style.textContent = UI_THEME_CSS;
  document.head.appendChild(style);

  dom.root = document.getElementById("root");
  state.settings = await getSettings();

  applyTheme(state.settings[PREFERENCE_KEY.UI_THEME]);
  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);

  window.addEventListener("hashchange", () => void renderRoute());
  window.addEventListener("popstate", () => void renderRoute());
  window.addEventListener("scroll", handleWindowScroll, { passive: true });
  window.addEventListener("resize", sizeReaderControls);
  window.addEventListener("focusin", handleFocusIn);
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("pagehide", () => {
    persistCurrentReaderProgress();
    revokeTrackedUrls();
  });
  window.addEventListener("beforeunload", () => {
    persistCurrentReaderProgress();
    revokeTrackedUrls();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      persistCurrentReaderProgress();
    } else if (state.routeView !== "reader" && !state.editingChapterId && !state.editingSeriesTitle) {
      void refreshLibraryData();
    }
  });

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChanged);
  }

  await renderRoute();
}

init().catch((error) => {
  const root = document.getElementById("root");
  if (root) root.textContent = String(error);
});
