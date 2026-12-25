// Adaptive left MANGA drawer for Series main pages: scan chapters, select ranges, and launch
// sequential background batch downloads into Offline Library.
import { BATCH_ERROR_CODE, MESSAGE, PREFERENCE_KEY, TARGET_LANGS } from "../shared/consts.js";
import { t, uiLang } from "../shared/i18n.js";
import { googleStageLabel } from "../shared/google-page-profile.js";
import { formatProfile } from "../shared/batch-profile.js";
import { normalizeUiTheme } from "../shared/ui-theme.js";
import { KOMA_EMBLEM } from "../shared/koma-emblem.js";
import { createDrawerSumi } from "../shared/sumi.js";
import { setSettings } from "../shared/storage.js";
import { normalizeChapterId, normalizeChapterMode } from "../shared/chapter-db.js";
import { drawerIcon } from "./drawer-icons.js";
import {
  extractSeriesTitleFromDocument,
  parseChapterRangeSelection,
  scanAllSeriesChapters,
} from "./series-scanner.js";

function formatDrawerMb(bytes) {
  const value = Math.max(0, Number(bytes) || 0) / (1024 * 1024);
  if (value === 0) return "0 MB";
  return value < 10 ? `${value.toFixed(1)} MB` : `${Math.round(value)} MB`;
}

export function formatDownloadCta(count, mode = "translated", partialCount = 0) {
  const isId = uiLang() === "id";
  if (count <= 0) {
    return isId ? `${t("batchDownloadSelected")} (0)` : "Select chapters";
  }
  if (partialCount > 0 && partialCount < count) {
    return `${t("offlineResume")} ${partialCount} + ${t("batchDownloadSelected")} ${count - partialCount}`;
  }
  const action = t(partialCount === count ? "offlineResume" : "batchDownloadSelected");
  const original = normalizeChapterMode(mode) === "original";
  const noun = original ? (isId ? "asli" : "original") : "chapter";
  return `${action} ${count} ${noun}${!isId && count > 1 ? "s" : ""}`;
}

export function formatBatchPhase(item) {
  const id = uiLang() === "id";
  const pending = googleStageLabel(item.phase, id);
  if (pending) return pending;
  if (item.phase === "verifying") return id ? "Memeriksa halaman" : "Verifying pages";
  const recovery = item.recovery;
  if (!recovery || recovery.resumed) return "";
  const action = recovery.page
    ? (id ? "Memulihkan halaman " : "Recovering page ") + recovery.page
    : recovery.timedOut
      ? (id ? "Memulai ulang tab yang macet" : "Restarting stalled tab")
      : (id ? "Memulihkan unduhan" : "Recovering download");
  return `${action} · ${id ? "Percobaan" : "Attempt"} ${recovery.attempt}/${recovery.limit}`;
}

export function formatBatchErrorText(item) {
  if (item?.errorCode === BATCH_ERROR_CODE.TAB_CLOSED) {
    return t("batchErrorTabClosed");
  }
  return String(item?.error || "");
}

export function formatRetryFailedCta(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return t("batchRetryFailed");
  if (uiLang() === "id") return `Coba lagi ${n} gagal`;
  return `Retry ${n} failed`;
}

function formatSelectionSummary(selCount, totalCount) {
  const isId = uiLang() === "id";
  return isId ? `dari ${totalCount} ${t("batchSelectedCount")}` : `of ${totalCount} ${t("batchSelectedCount")}`;
}

function sendBg(type, payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ target: "background", type, payload }, (res) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res || null);
      });
    } catch {
      resolve(null);
    }
  });
}

export function createBatchDrawer(root, settings, { onOpenLibrary = () => {} } = {}) {
  const drawer = document.createElement("aside");
  drawer.className = "mt-drawer mt-batch-drawer";
  drawer.dataset.open = "0";
  const setTheme = (theme) => {
    drawer.dataset.mtTheme = normalizeUiTheme(theme);
  };
  setTheme(settings?.[PREFERENCE_KEY.UI_THEME]);

  const card = document.createElement("div");
  card.className = "mt-drawer-card mt-batch-card";
  card.id = "mt-batch-controls";
  card.inert = true;

  // Header
  const head = document.createElement("div");
  head.className = "mt-batch-head";
  head.innerHTML = KOMA_EMBLEM;
  head.firstElementChild.setAttribute("aria-hidden", "true");
  const heading = document.createElement("strong");
  head.append(heading);

  const headInfo = document.createElement("div");
  headInfo.className = "mt-batch-head-info";
  const seriesTitleEl = document.createElement("h2");
  seriesTitleEl.className = "mt-batch-series-title";
  const metaEl = document.createElement("p");
  metaEl.className = "mt-batch-meta";
  const site = document.createElement("div");
  site.className = "mt-batch-host";
  headInfo.append(site, seriesTitleEl, metaEl);

  const rescanBtn = document.createElement("button");
  rescanBtn.type = "button";
  rescanBtn.className = "mt-batch-rescan";
  rescanBtn.append(drawerIcon("refresh", 20));

  // Empty / pre-scan state
  const emptyWrap = document.createElement("div");
  emptyWrap.className = "mt-batch-empty";
  const emptyNote = document.createElement("p");
  emptyNote.className = "mt-batch-empty-note";
  emptyNote.hidden = true;
  const scanBtn = document.createElement("button");
  scanBtn.type = "button";
  scanBtn.className = "mt-batch-primary-btn is-ready";
  const scanLabel = document.createElement("span");
  scanBtn.append(drawerIcon("refresh", 14), scanLabel);
  emptyWrap.append(emptyNote, scanBtn);

  // Edition settings and chapter selection
  const toolbar = document.createElement("div");
  toolbar.className = "mt-batch-toolbar";
  toolbar.hidden = true;

  const selectRow = document.createElement("div");
  selectRow.className = "mt-batch-select-row";

  const selectedWrap = document.createElement("span");
  selectedWrap.setAttribute("aria-live", "polite");
  selectedWrap.className = "mt-batch-sel-summary";
  const selectedStrong = document.createElement("strong");
  selectedStrong.className = "mt-batch-sel-num";
  const selectedTail = document.createElement("span");
  selectedWrap.append(selectedStrong, document.createTextNode(" "), selectedTail);

  const linkGroup = document.createElement("span");
  linkGroup.className = "mt-batch-link-group";
  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "mt-batch-link";
  const noneBtn = document.createElement("button");
  noneBtn.type = "button";
  noneBtn.className = "mt-batch-link";
  linkGroup.append(allBtn, noneBtn, rescanBtn);
  selectRow.append(selectedWrap, linkGroup);

  const modeSeg = document.createElement("div");
  modeSeg.className = "mt-batch-mode-seg";
  modeSeg.setAttribute("role", "group");

  const makeModeBtn = (mode, label) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mt-batch-mode-btn";
    btn.dataset.batchMode = mode;
    btn.lang = "en";
    btn.append(drawerIcon(mode, 18), label);
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => {
      if (downloadMode === mode || (isRunning() && matchesCurrentSeries())) return;
      downloadMode = mode;
      partialIds.clear();
      renderHeaderAndFooter();
      void refreshSavedBadges();
    });
    return btn;
  };
  const modeTranslatedBtn = makeModeBtn("translated", "Translate");
  const modeOriginalBtn = makeModeBtn("original", "Original");
  modeSeg.append(modeTranslatedBtn, modeOriginalBtn);

  const targetRow = document.createElement("label");
  targetRow.className = "mt-batch-target";
  const targetSelect = document.createElement("select");
  targetSelect.className = "mt-drawer-select";
  for (const [code, name] of TARGET_LANGS) targetSelect.add(new Option(name, code));
  const targetError = document.createElement("span");
  targetError.className = "mt-batch-target-error";
  targetError.setAttribute("role", "alert");
  targetError.hidden = true;
  targetRow.append(targetSelect);

  const rangeInput = document.createElement("input");
  rangeInput.type = "text";
  rangeInput.className = "mt-batch-range";
  rangeInput.setAttribute("aria-label", t("batchRangePlaceholder"));
  const versionSelect = document.createElement("select");
  versionSelect.className = "mt-drawer-select";
  versionSelect.lang = "en";
  versionSelect.hidden = true;
  toolbar.append(modeSeg, targetRow, versionSelect, targetError);
  const chaptersPanel = document.createElement("div");
  chaptersPanel.className = "mt-batch-chapters";

  // Scrollable checklist
  const listEl = document.createElement("div");
  listEl.className = "mt-batch-list";
  chaptersPanel.append(selectRow, rangeInput, listEl);

  const appNoteEl = document.createElement("p");
  appNoteEl.className = "mt-batch-note";
  appNoteEl.hidden = true;

  // Footer
  const footer = document.createElement("div");
  footer.className = "mt-batch-footer";
  const hintEl = document.createElement("p");
  hintEl.className = "mt-batch-hint";
  hintEl.hidden = true;
  const statusEl = document.createElement("div");
  statusEl.className = "mt-batch-status";
  statusEl.setAttribute("role", "status");
  statusEl.hidden = true;
  const timerRow = document.createElement("div");
  timerRow.className = "mt-batch-timer";
  timerRow.hidden = true;
  const timerLabel = document.createElement("span");
  const timerValue = document.createElement("strong");
  timerValue.setAttribute("role", "timer");
  timerRow.append(timerLabel, timerValue);
  const report = document.createElement("details");
  report.className = "mt-batch-profile";
  report.hidden = true;
  const reportSummary = document.createElement("summary");
  const breakdown = document.createElement("pre");
  const copyReport = document.createElement("button");
  copyReport.type = "button";
  copyReport.className = "mt-batch-link";
  copyReport.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(breakdown.textContent);
      copyReport.textContent = uiLang() === "id" ? "Tersalin" : "Copied";
    } catch {
      copyReport.textContent = uiLang() === "id" ? "Pilih teks untuk menyalin" : "Select text to copy";
    }
  });
  report.append(reportSummary, breakdown, copyReport);
  report.addEventListener("toggle", () => {
    if (report.open) updateElapsedTime();
  });
  let timerId = null;
  const bgTabNoticeEl = document.createElement("p");
  bgTabNoticeEl.className = "mt-batch-tab-notice";
  bgTabNoticeEl.hidden = true;
  const errorBoxEl = document.createElement("div");
  errorBoxEl.className = "mt-batch-error-box";
  errorBoxEl.hidden = true;
  const errorDetailEl = document.createElement("p");
  errorDetailEl.className = "mt-batch-error-detail";
  const retryFailedBtn = document.createElement("button");
  retryFailedBtn.type = "button";
  retryFailedBtn.className = "mt-batch-retry-btn";
  const retryFailedLabel = document.createElement("span");
  retryFailedBtn.append(drawerIcon("refresh", 12), retryFailedLabel);
  retryFailedBtn.hidden = true;
  errorBoxEl.append(errorDetailEl, retryFailedBtn);
  const progressBar = document.createElement("div");
  progressBar.className = "mt-drawer-progress";
  progressBar.setAttribute("role", "progressbar");
  progressBar.hidden = true;
  const progressFill = document.createElement("div");
  progressFill.className = "mt-drawer-progress-fill";
  progressBar.appendChild(progressFill);

  const primaryBtn = document.createElement("button");
  primaryBtn.type = "button";
  primaryBtn.className = "mt-batch-primary-btn";
  primaryBtn.hidden = true;

  const libraryBtn = document.createElement("button");
  libraryBtn.type = "button";
  libraryBtn.className = "mt-batch-library-btn";
  const libraryLabel = document.createElement("span");
  libraryBtn.append(drawerIcon("library", 21), libraryLabel);
  libraryBtn.addEventListener("click", (event) => {
    event.preventDefault();
    onOpenLibrary?.(downloadMode);
  });

  footer.append(hintEl, statusEl, timerRow, report, bgTabNoticeEl, errorBoxEl, progressBar, primaryBtn, libraryBtn);
  const body = document.createElement("div");
  body.className = "mt-batch-body";
  body.append(headInfo, emptyWrap, toolbar, chaptersPanel, appNoteEl);
  card.append(head, body, footer);

  // Left-edge MANGA tab
  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "mt-drawer-tab";
  tab.textContent = "MANGA";
  tab.title = t("batchTitle");
  tab.setAttribute("aria-controls", card.id);
  tab.setAttribute("aria-expanded", "false");

  const setOpen = (open) => {
    if (open && drawer.dataset.open !== "1") {
      if (!headInfo.querySelector(".mt-sumi-batch-art")) headInfo.append(createDrawerSumi("batch"));
      void refreshSavedBadges();
    }
    drawer.dataset.open = open ? "1" : "0";
    card.inert = !open;
    tab.setAttribute("aria-expanded", String(open));
  };
  tab.addEventListener("click", () => setOpen(drawer.dataset.open !== "1"));
  drawer.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || drawer.dataset.open !== "1") return;
    setOpen(false);
    tab.focus();
  });

  drawer.append(card, tab);
  root.appendChild(drawer);

  // State
  let scanned = null; // { seriesTitle, siteHost, seriesUrl, pageCoverUrl, chapters }
  let hasScanned = false;
  let scanning = false;
  let scanProgress = { page: 0, totalFound: 0 };
  let savedIds = new Set();
  let partialIds = new Set();
  let selectedIds = new Set();
  let lastClickedIndex = -1;
  let libraryStats = { chapterCount: 0, totalBytes: 0 };
  let batchState = { status: "idle", mode: "translated", items: [] };
  let downloadMode = "translated";
  let targetLang = settings?.[PREFERENCE_KEY.TO_LANG];
  let pendingTarget = "";
  targetSelect.addEventListener("change", async () => {
    if (targetSelect.disabled || !targetSelect.value) return;
    pendingTarget = targetSelect.value;
    targetError.textContent = "";
    targetError.hidden = true;
    ++checkSeq;
    renderHeaderAndFooter();
    try {
      await setSettings({ [PREFERENCE_KEY.TO_LANG]: pendingTarget });
      targetLang = pendingTarget;
    } catch {
      targetError.textContent = t("targetSaveFailed");
      targetError.hidden = false;
    } finally {
      pendingTarget = "";
      renderHeaderAndFooter();
      void refreshSavedBadges();
    }
  });
  const matchesEdition = () => normalizeChapterMode(batchState.mode) === downloadMode &&
    (downloadMode === "original" || !batchState.toLang || batchState.toLang === targetLang);
  let checkSeq = 0;

  const isRunning = () => batchState?.status === "running";
  const matchesCurrentSeries = () => {
    if (!batchState?.seriesUrl) return false;
    return batchState.seriesUrl === normalizeChapterId(location.href);
  };

  function updateModeToggle() {
    const locked = isRunning() && matchesCurrentSeries();
    const code = locked && batchState.toLang ? batchState.toLang : pendingTarget || targetLang;
    targetRow.hidden = downloadMode !== "translated" || !code;
    targetSelect.setAttribute("aria-label", t("batchTranslateTo"));
    targetError.hidden = targetRow.hidden || !targetError.textContent;
    modeSeg.setAttribute("aria-label", t("batchMode"));
    targetSelect.disabled = locked || Boolean(pendingTarget);
    if (code && targetSelect.value !== code) targetSelect.value = code;
    targetSelect.title = [t("batchTranslateTo"), targetSelect.selectedOptions[0]?.text].join(" ");
    const isOrig = downloadMode === "original";
    modeTranslatedBtn.classList.toggle("is-active", !isOrig);
    modeTranslatedBtn.setAttribute("aria-pressed", String(!isOrig));
    modeTranslatedBtn.disabled = locked;
    modeOriginalBtn.classList.toggle("is-active", isOrig);
    modeOriginalBtn.setAttribute("aria-pressed", String(isOrig));
    modeOriginalBtn.disabled = locked;
  }

  function getSelectableChapters() {
    if (!scanned?.chapters?.length) return [];
    const unsaved = scanned.chapters.filter((ch) => !savedIds.has(ch.id));
    return unsaved.length ? unsaved : scanned.chapters;
  }

  function getItemStatusMap() {
    const map = new Map();
    if (
      matchesCurrentSeries() &&
      matchesEdition() &&
      Array.isArray(batchState?.items)
    ) {
      for (const item of batchState.items) {
        if (item?.id) map.set(item.id, item);
      }
    }
    return map;
  }

  function updateElapsedTime() {
    const elapsed = Math.max(0, (batchState.finishedAt ?? Date.now()) - batchState.startedAt);
    const seconds = Math.floor(elapsed / 1000);
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    const value = parts.map((part) => String(part).padStart(2, "0")).join(":");
    if (timerValue.textContent !== value) timerValue.textContent = value;
    if (report.open && !report.hidden) {
      const id = uiLang() === "id";
      const active = batchState.items?.[batchState.currentIndex];
      const stage = isRunning() && googleStageLabel(active?.phase, id);
      const text = (stage ? (id ? "Sedang diproses  " : "In progress  ") + stage + "\n" : "") +
        formatProfile(batchState.profile, elapsed, id);
      if (breakdown.textContent !== text) {
        breakdown.textContent = text;
        copyReport.textContent = uiLang() === "id" ? "Salin laporan" : "Copy report";
      }
    }
  }

  function renderHeaderAndFooter() {
    versionSelect.disabled = scanning || (isRunning() && matchesCurrentSeries());
    const fallbackTitle = extractSeriesTitleFromDocument(document, location.href) || t("batchTitle");
    heading.textContent = t("batchTitle");
    tab.title = heading.textContent;
    drawer.setAttribute("aria-label", heading.textContent);
    seriesTitleEl.textContent = scanned?.seriesTitle || fallbackTitle;
    seriesTitleEl.title = seriesTitleEl.textContent;
    const host = scanned?.siteHost || location.hostname || "";
    site.textContent = host;
    const chCount = scanned?.chapters?.length || 0;
    if (scanning && scanProgress.page > 0) {
      const scanText = uiLang() === "id"
        ? `Memindai hal. ${scanProgress.page}… (${scanProgress.totalFound})`
        : `Scanning p.${scanProgress.page}… (${scanProgress.totalFound})`;
      metaEl.textContent = scanText;
      scanLabel.textContent = scanText;
    } else {
      metaEl.textContent = hasScanned
        ? `${chCount} ${uiLang() === "en" && chCount === 1 ? "chapter" : t("readerChaptersCount")}`
        : "";
      scanLabel.textContent = scanning ? t("batchScanning") : t("batchScanBtn");
    }

    rescanBtn.title = scanning ? t("batchScanning") : t("batchRescanBtn");
    rescanBtn.setAttribute("aria-label", rescanBtn.title);
    rescanBtn.disabled = scanning || (isRunning() && matchesCurrentSeries());
    rescanBtn.hidden = !hasScanned;

    scanBtn.disabled = scanning;

    allBtn.textContent = t("batchSelectAll");
    noneBtn.textContent = t("batchSelectNone");
    rangeInput.placeholder = t("batchRangePlaceholder");
    rangeInput.title = uiLang() === "id"
      ? "Shift+klik untuk pilih rentang chapter"
      : "Shift+click selects a chapter range";
    rangeInput.setAttribute("aria-label", t("batchRangePlaceholder"));
    libraryLabel.textContent = `${t("offlineLibraryShort")} · ${libraryStats.chapterCount} · ${formatDrawerMb(libraryStats.totalBytes)}`;

    libraryBtn.title = libraryLabel.textContent;
    libraryBtn.setAttribute("aria-label", libraryLabel.textContent);
    updateModeToggle();
    const running = isRunning() && matchesCurrentSeries();
    allBtn.disabled = noneBtn.disabled = rangeInput.disabled = running;
    const summary = formatSelectionSummary(selectedIds.size, chCount);
    if (selectedStrong.textContent !== String(selectedIds.size)) selectedStrong.textContent = String(selectedIds.size);
    if (selectedTail.textContent !== summary) selectedTail.textContent = summary;
    if (running) {
      hintEl.hidden = true;
      const items = batchState.items || [];
      const total = items.length;
      const doneAll =
        (Number(batchState.completedCount) || 0) +
        (Number(batchState.failedCount) || 0) +
        (Number(batchState.skippedCount) || 0);
      const activeItem =
        batchState.currentIndex >= 0 && batchState.currentIndex < total
          ? items[batchState.currentIndex]
          : null;

      let statusLine = "";
      if (batchState.phase === "waiting") {
        statusLine = `${t("batchWaiting")} (${doneAll}/${total})`;
      } else if (activeItem) {
        const pageStr =
          activeItem.pageCount > 0
            ? ` · ${activeItem.completedPages}/${activeItem.pageCount}p`
            : activeItem.phase === "opening"
              ? ` · ${t("batchOpeningTab")}`
              : activeItem.phase === "scanning"
                ? ` · ${t("offlineScanning")}`
                : "";
        const phase = formatBatchPhase(activeItem);
        statusLine = phase ? `${phase}${activeItem.pageCount ? pageStr : ""}`
          : `${doneAll + 1}/${total} · ${activeItem.label}${pageStr}`;
      } else {
        statusLine = `${doneAll}/${total}`;
      }

      statusEl.textContent = statusLine;
      statusEl.hidden = false;
      if (batchState.usingBackgroundTab) {
        bgTabNoticeEl.textContent = t("batchBgTabNotice");
        bgTabNoticeEl.hidden = false;
      } else {
        bgTabNoticeEl.hidden = true;
        bgTabNoticeEl.textContent = "";
      }
      errorBoxEl.hidden = true;
      errorDetailEl.textContent = "";
      retryFailedBtn.hidden = true;
      progressBar.hidden = false;
      const activeFrac =
        activeItem && activeItem.pageCount > 0
          ? Math.min(1, Math.max(0, (Number(activeItem.completedPages) || 0) / activeItem.pageCount))
          : 0;
      const pct = total > 0 ? Math.min(100, Math.round(((doneAll + activeFrac) / total) * 100)) : 4;
      progressBar.setAttribute("aria-label", t("batchTitle"));
      progressBar.setAttribute("aria-valuenow", String(pct));
      progressFill.style.width = `${Math.max(4, pct)}%`;

      primaryBtn.hidden = false;
      primaryBtn.disabled = false;
      primaryBtn.className = "mt-batch-primary-btn is-cancel";
      primaryBtn.textContent = t("offlineCancel");
    } else {
      bgTabNoticeEl.hidden = true;
      bgTabNoticeEl.textContent = "";
      const modeMatches = matchesEdition();
      const failedItems =
        matchesCurrentSeries() && modeMatches && Array.isArray(batchState.items)
          ? batchState.items.filter((it) => it?.status === "failed")
          : [];

      if (matchesCurrentSeries() && modeMatches && batchState.status === "done") {
        const okCount = Number(batchState.completedCount) || 0;
        const failCount = Number(batchState.failedCount) || 0;
        const skipCount = Number(batchState.skippedCount) || 0;
        statusEl.textContent = `${t("batchFinished")}: ${okCount} ${t("batchDone").toLowerCase()}` +
          (skipCount ? ` · ${skipCount} ${t("batchSkipped").toLowerCase()}` : "") +
          (failCount ? ` · ${failCount} ${t("batchFailed").toLowerCase()}` : "");
        statusEl.hidden = false;
      } else if (matchesCurrentSeries() && modeMatches && batchState.status === "cancelled") {
        statusEl.textContent = t("batchCancelled");
        statusEl.hidden = false;
      } else {
        statusEl.hidden = true;
      }

      if (
        matchesCurrentSeries() &&
        modeMatches &&
        (batchState.status === "done" || batchState.status === "cancelled") &&
        failedItems.length > 0
      ) {
        const firstFailed = failedItems.find((it) => it.errorCode || it.error) || failedItems[0];
        const errMsg = formatBatchErrorText(firstFailed);
        errorDetailEl.textContent = errMsg;
        errorDetailEl.title = errMsg;
        retryFailedLabel.textContent = formatRetryFailedCta(failedItems.length);
        retryFailedBtn.disabled = Boolean(pendingTarget);
        retryFailedBtn.hidden = false;
        errorBoxEl.hidden = false;
      } else {
        errorBoxEl.hidden = true;
        errorDetailEl.textContent = "";
        retryFailedBtn.hidden = true;
      }
      progressBar.hidden = true;

      if (hasScanned && chCount > 0) {
        hintEl.hidden = chCount <= 1 || !statusEl.hidden;
        hintEl.textContent = rangeInput.title;
        const count = selectedIds.size;
        primaryBtn.hidden = false;
        primaryBtn.disabled = count === 0 || Boolean(pendingTarget);
        primaryBtn.className = count > 0 ? "mt-batch-primary-btn is-ready" : "mt-batch-primary-btn";
        primaryBtn.textContent = "";
        if (count > 0) {
          primaryBtn.appendChild(drawerIcon("download", 19));
        }
        const label = document.createElement("span");
        const partialCount = [...selectedIds].filter((id) => partialIds.has(id)).length;
        label.textContent = formatDownloadCta(count, downloadMode, partialCount);
        primaryBtn.appendChild(label);
      } else {
        hintEl.hidden = true;
        primaryBtn.hidden = true;
      }
    }
    timerRow.hidden = statusEl.hidden || !batchState.startedAt;
    report.hidden = timerRow.hidden || !batchState.profile;
    reportSummary.textContent = uiLang() === "id" ? "Rincian performa" : "Performance breakdown";
    if (!timerRow.hidden) {
      timerLabel.textContent = t(running ? "batchElapsed" : "batchDuration");
      updateElapsedTime();
    }
    if (running && !timerRow.hidden) {
      timerId ??= setInterval(updateElapsedTime, 1000);
    } else {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function applyRowVisual(rowEl, boxEl, isSelected) {
    rowEl.classList.toggle("is-selected", isSelected);
    rowEl.setAttribute("aria-checked", String(isSelected));
    boxEl.textContent = "";
    if (isSelected) {
      boxEl.appendChild(drawerIcon("check", 11));
    }
  }

  function syncVisibleRowsSelection() {
    const rowNodes = listEl.querySelectorAll(".mt-batch-row");
    for (const node of rowNodes) {
      const chId = node.dataset.chapterId;
      const box = node.querySelector(".mt-batch-check-box");
      if (chId && box) {
        applyRowVisual(node, box, selectedIds.has(chId));
      }
    }
  }

  function createChapterRow(ch, idx) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "mt-batch-row";
    row.setAttribute("role", "checkbox");
    row.dataset.chapterId = ch.id;

    const box = document.createElement("span");
    box.className = "mt-batch-check-box";

    const labelEl = document.createElement("span");
    labelEl.className = "mt-batch-row-label";
    const label = ch.version && !ch.label.includes(ch.version) ? ch.label + " — " + ch.version : ch.label;
    labelEl.textContent = label;
    labelEl.addEventListener("mouseenter", () => {
      labelEl.title = labelEl.scrollHeight > labelEl.clientHeight ? label : "";
    });

    row.append(box, labelEl);

    row.addEventListener("click", (event) => {
      if (row.disabled) return;
      const targetState = !selectedIds.has(ch.id);
      if (event.shiftKey && lastClickedIndex >= 0 && lastClickedIndex < scanned.chapters.length) {
        const start = Math.min(lastClickedIndex, idx);
        const end = Math.max(lastClickedIndex, idx);
        for (let i = start; i <= end; i += 1) {
          const spanId = scanned.chapters[i].id;
          if (targetState) selectedIds.add(spanId);
          else selectedIds.delete(spanId);
        }
        syncVisibleRowsSelection();
      } else {
        if (targetState) selectedIds.add(ch.id);
        else selectedIds.delete(ch.id);
        applyRowVisual(row, box, targetState);
      }
      lastClickedIndex = idx;
      renderHeaderAndFooter();
    });

    return row;
  }

  let renderedChapters = null;
  function renderList() {
    const hasResults = hasScanned && Boolean(scanned?.chapters?.length);
    card.classList.toggle("mt-batch-results", hasResults);
    if (!hasResults) {
      emptyWrap.hidden = false;
      emptyNote.hidden = !hasScanned;
      emptyNote.textContent = hasScanned
        ? ((Number(scanned?.lockedCount) || 0) > 0 ? t("batchAppOnlyNote") : t("batchNoChapters"))
        : "";
      toolbar.hidden = true;
      chaptersPanel.hidden = true;
      appNoteEl.hidden = true;
      renderHeaderAndFooter();
      return;
    }

    emptyWrap.hidden = true;
    toolbar.hidden = false;
    chaptersPanel.hidden = false;
    const hasLocked = (Number(scanned?.lockedCount) || 0) > 0;
    appNoteEl.hidden = !hasLocked;
    appNoteEl.textContent = hasLocked ? t("batchAppOnlyNote") : "";

    const itemMap = getItemStatusMap();
    const running = isRunning() && matchesCurrentSeries();

    // Keep the pointer target and focus intact across badge and progress updates.
    if (renderedChapters !== scanned.chapters) {
      renderedChapters = scanned.chapters;
      listEl.replaceChildren(...renderedChapters.map(createChapterRow));
    }
    for (let idx = 0; idx < scanned.chapters.length; idx += 1) {
      const ch = scanned.chapters[idx];
      const qItem = itemMap.get(ch.id);
      const isSaved = savedIds.has(ch.id) || qItem?.status === "done" || qItem?.status === "skipped";
      const isPartial = !isSaved && partialIds.has(ch.id);
      const isSelected = selectedIds.has(ch.id);

      const row = listEl.children[idx];
      row.disabled = running;
      row.classList.toggle("is-saved", isSaved);
      if (row.getAttribute("aria-checked") !== String(isSelected)) {
        applyRowVisual(row, row.querySelector(".mt-batch-check-box"), isSelected);
      }

      let pillText = "";
      let pillClass = "mt-batch-pill";
      let pillTitle = "";
      if (qItem) {
        if (qItem.status === "queued") {
          pillText = t("batchQueued");
        } else if (qItem.status === "downloading") {
          pillClass += " is-downloading";
          pillText =
            qItem.pageCount > 0
              ? `${qItem.completedPages}/${qItem.pageCount}`
              : t("offlineScanning");
        } else if (qItem.status === "done") {
          pillClass += " is-done";
          pillText = t("batchDone");
        } else if (qItem.status === "skipped") {
          pillClass += " is-saved";
          pillText = t("batchSkipped");
        } else if (qItem.status === "failed") {
          pillClass += " is-failed";
          pillText =
            qItem.completedPages > 0 && qItem.pageCount > 0
              ? `${t("batchFailed")} · ${qItem.completedPages}/${qItem.pageCount}`
              : t("batchFailed");
          pillTitle = qItem.error || "";
        } else if (qItem.status === "cancelled") {
          pillText = t("batchCancelled");
        }
      } else if (isSaved) {
        pillClass += " is-saved";
        pillText = t("batchSkipped");
      } else if (isPartial) {
        pillClass += " is-partial";
        pillText = t("readerBadgePartial");
      }

      const existing = row.querySelector(".mt-batch-pill");
      if (pillText) {
        const pill = existing || document.createElement("span");
        pill.className = pillClass;
        if (pill.textContent !== pillText) pill.textContent = pillText;
        pill.title = pillTitle;
        if (!existing) row.append(pill);
      } else {
        existing?.remove();
      }
    }

    renderHeaderAndFooter();
  }

  let allChapters = [];

  function applyVersion() {
    const version = versionSelect.value;
    scanned.chapters = version ? allChapters.filter(ch => ch.version === version) : allChapters;
    lastClickedIndex = -1;
    rangeInput.value = "";
  }

  versionSelect.addEventListener("change", () => {
    applyVersion();
    selectedIds.clear();
    listEl.scrollTop = 0;
    renderList();
  });

  async function refreshSavedBadges() {
    if (!hasScanned && drawer.dataset.open !== "1") return;
    const seq = ++checkSeq;
    const requestedMode = downloadMode;
    if (!scanned?.chapters?.length) {
      const statsRes = await sendBg(MESSAGE.CHAPTER_DB_STATS);
      if (seq !== checkSeq) return;
      if (statsRes?.stats) {
        libraryStats = {
          chapterCount: Number(statsRes.stats.chapterCount) || 0,
          totalBytes: Number(statsRes.stats.totalBytes) || 0,
        };
      }
      renderHeaderAndFooter();
      return;
    }

    const res = await sendBg(MESSAGE.CHAPTER_DB_CHECK_SAVED, {
      chapterIds: allChapters.map((c) => c.id),
      mode: requestedMode,
    });
    if (seq !== checkSeq || requestedMode !== downloadMode) return;
    if (res?.ok) {
      if (res.toLang) targetLang = res.toLang;
      savedIds = new Set(Array.isArray(res.savedIds) ? res.savedIds : []);
      partialIds = new Set(Array.isArray(res.partialIds) ? res.partialIds : []);
      if (res.stats) {
        libraryStats = {
          chapterCount: Number(res.stats.chapterCount) || 0,
          totalBytes: Number(res.stats.totalBytes) || 0,
        };
      }
      renderList();
    }
  }

  async function runScan() {
    if (scanning) return;
    scanning = true;
    scanProgress = { page: 1, totalFound: 0 };
    lastClickedIndex = -1;
    renderHeaderAndFooter();

    try {
      const result = await scanAllSeriesChapters(document, location.href, {
        onProgress: ({ page, totalFound }) => {
          scanProgress = { page, totalFound };
          renderHeaderAndFooter();
        },
      });
      allChapters = result.chapters;
      scanned = { ...result };
      const previous = versionSelect.value;
      const id = uiLang() === "id";
      versionSelect.setAttribute("aria-label", id ? "Versi chapter" : "Chapter version");
      versionSelect.replaceChildren(new Option("All types", ""));
      for (const version of ["Official", "Unofficial"]) {
        const count = allChapters.filter(ch => ch.version === version).length;
        if (count) versionSelect.add(new Option(`${version} (${count})`, version));
      }
      versionSelect.hidden = versionSelect.options.length === 1;
      versionSelect.value = previous;
      if (versionSelect.selectedIndex < 0) versionSelect.selectedIndex = 0;
      applyVersion();
      hasScanned = true;

      const checkRes = result.chapters.length
        ? await sendBg(MESSAGE.CHAPTER_DB_CHECK_SAVED, {
            chapterIds: result.chapters.map((c) => c.id),
            mode: downloadMode,
          })
        : await sendBg(MESSAGE.CHAPTER_DB_STATS);

      if (checkRes?.ok) {
        if (checkRes.toLang) targetLang = checkRes.toLang;
        savedIds = new Set(Array.isArray(checkRes.savedIds) ? checkRes.savedIds : []);
        partialIds = new Set(Array.isArray(checkRes.partialIds) ? checkRes.partialIds : []);
        if (checkRes.stats) {
          libraryStats = {
            chapterCount: Number(checkRes.stats.chapterCount) || 0,
            totalBytes: Number(checkRes.stats.totalBytes) || 0,
          };
        }
      }

      const validIds = new Set(scanned.chapters.map((c) => c.id));
      selectedIds = new Set([...selectedIds].filter((id) => validIds.has(id)));
    } finally {
      scanning = false;
      scanProgress = { page: 0, totalFound: 0 };
      renderList();
    }
  }

  scanBtn.addEventListener("click", (event) => {
    event.preventDefault();
    void runScan();
  });
  rescanBtn.addEventListener("click", (event) => {
    event.preventDefault();
    void runScan();
  });

  allBtn.addEventListener("click", () => {
    if (!scanned?.chapters?.length || (isRunning() && matchesCurrentSeries())) return;
    selectedIds = new Set(getSelectableChapters().map((ch) => ch.id));
    rangeInput.value = "";
    syncVisibleRowsSelection();
    renderHeaderAndFooter();
  });

  noneBtn.addEventListener("click", () => {
    if (isRunning() && matchesCurrentSeries()) return;
    selectedIds = new Set();
    rangeInput.value = "";
    syncVisibleRowsSelection();
    renderHeaderAndFooter();
  });

  const applyRange = () => {
    if (!scanned?.chapters?.length || (isRunning() && matchesCurrentSeries())) return;
    const expr = rangeInput.value.trim();
    if (!expr) return;
    selectedIds = parseChapterRangeSelection(expr, scanned.chapters);
    syncVisibleRowsSelection();
    renderHeaderAndFooter();
  };
  rangeInput.addEventListener("input", applyRange);
  rangeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyRange();
    }
  });

  retryFailedBtn.addEventListener("click", async (event) => {
    event.preventDefault();
    if (isRunning() && matchesCurrentSeries()) return;
    const failedItems = Array.isArray(batchState?.items)
      ? batchState.items.filter((it) => it?.status === "failed" && it.id && it.url)
      : [];
    if (!failedItems.length) return;
    const byId = new Map((scanned?.chapters || []).map((ch) => [ch.id, ch]));
    const retryChapters = failedItems.map((it) => byId.get(it.id) || {
      id: it.id,
      url: it.url,
      number: it.number ?? null,
      label: it.label || "Chapter",
    });
    const retryMode = normalizeChapterMode(batchState?.mode);
    downloadMode = retryMode;
    retryFailedBtn.disabled = true;
    const res = await sendBg(MESSAGE.BATCH_START, {
      startedAt: Date.now(),
      seriesTitle: scanned?.seriesTitle || batchState.seriesTitle || "",
      seriesUrl: scanned?.seriesUrl || batchState.seriesUrl || "",
      seriesCoverUrl: scanned?.pageCoverUrl || "",
      siteHost: scanned?.siteHost || batchState.siteHost || "",
      mode: retryMode,
      chapters: retryChapters,
    });
    if (res?.state) syncBatchState(res.state);
    else renderHeaderAndFooter();
  });

  primaryBtn.addEventListener("click", async (event) => {
    event.preventDefault();
    if (isRunning() && matchesCurrentSeries()) {
      primaryBtn.disabled = true;
      const res = await sendBg(MESSAGE.BATCH_CANCEL);
      if (res?.state) syncBatchState(res.state);
      else renderHeaderAndFooter();
      return;
    }

    if (!scanned?.chapters?.length || selectedIds.size === 0) return;
    const chosen = scanned.chapters.filter((ch) => selectedIds.has(ch.id));
    primaryBtn.disabled = true;
    const res = await sendBg(MESSAGE.BATCH_START, {
      startedAt: Date.now(),
      seriesTitle: scanned.seriesTitle,
      seriesUrl: scanned.seriesUrl,
      seriesCoverUrl: scanned.pageCoverUrl || "",
      siteHost: scanned.siteHost,
      mode: downloadMode,
      chapters: chosen,
    });
    if (res?.state) syncBatchState(res.state);
    else renderHeaderAndFooter();
  });

  function syncBatchState(nextState) {
    if (!nextState) return;
    const ended = isRunning() && ["done", "cancelled"].includes(nextState.status);
    batchState = nextState;
    if (nextState.stats) {
      libraryStats = {
        chapterCount: Number(nextState.stats.chapterCount) || libraryStats.chapterCount,
        totalBytes: Number(nextState.stats.totalBytes) || libraryStats.totalBytes,
      };
    }
    if (matchesCurrentSeries() && nextState.status === "running" && nextState.mode) {
      downloadMode = normalizeChapterMode(nextState.mode);
    }
    if (
      Array.isArray(nextState.items) &&
      matchesCurrentSeries() &&
      matchesEdition()
    ) {
      for (const item of nextState.items) {
        if (item.status === "done" || item.status === "skipped") {
          savedIds.add(item.id);
          partialIds.delete(item.id);
          selectedIds.delete(item.id);
        }
      }
    }
    renderList();
    if (ended && matchesCurrentSeries()) void refreshSavedBadges();
  }

  function resetForNewPage() {
    scanned = null;
    hasScanned = false;
    savedIds = new Set();
    partialIds = new Set();
    selectedIds = new Set();
    lastClickedIndex = -1;
    rangeInput.value = "";
    void refreshSavedBadges();
    renderList();
  }

  renderList();

  return {
    setTheme,
    syncBatchState,
    setTargetLanguage(code) {
      targetLang = code;
      targetError.textContent = "";
      targetError.hidden = true;
      updateModeToggle();
      if (!pendingTarget) void refreshSavedBadges();
    },
    isVisible: () => drawer.isConnected && !drawer.hidden,
    refreshSavedBadges,
    resetForNewPage,
    isScanning: () => scanning,
    refreshLabels() {
      tab.title = t("batchTitle");
      updateModeToggle();
      renderList();
    },
    show() {
      drawer.hidden = false;
    },
    hide() {
      drawer.hidden = true;
    },
    open() {
      setOpen(true);
    },
    close() {
      setOpen(false);
    },
    destroy() {
      clearInterval(timerId);
      drawer.remove();
    },
  };
}
