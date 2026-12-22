const DB_NAME = "koma-offline-chapters";
const DB_VERSION = 3;
const TARGET_SUFFIX = /::translated:([a-z]{2,3}(?:-[a-z]+)?)$/i;
const CHAPTERS_STORE = "chapters";
const PAGES_STORE = "pages";
const SERIES_META_STORE = "seriesMeta";
const BASE64_CHUNK_SIZE = 0x8000;
const ORIGINAL_ID_SUFFIX = "::original";

let cachedDbPromise = null;
let cachedIndexedDbRef = null;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

export function normalizeChapterMode(mode) {
  return mode === "original" ? "original" : "translated";
}

export function stripChapterModeSuffix(chapterId) {
  const raw = String(chapterId || "").trim();
  if (raw.endsWith(ORIGINAL_ID_SUFFIX)) {
    return raw.slice(0, -ORIGINAL_ID_SUFFIX.length);
  }
  return raw.replace(TARGET_SUFFIX, "");
}

function inferModeFromId(chapterId) {
  return String(chapterId || "").trim().endsWith(ORIGINAL_ID_SUFFIX) ? "original" : "translated";
}

function withNormalizedMode(record) {
  if (!record) return null;
  const mode = record.mode ? normalizeChapterMode(record.mode) : inferModeFromId(record.id);
  return { ...record, mode };
}

function safeHostOf(urlString) {
  try {
    const parsed = new URL(stripChapterModeSuffix(urlString));
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeChapterId(urlString) {
  const raw = String(urlString || "").trim();
  if (!raw) return "";
  const baseRaw = stripChapterModeSuffix(raw);
  if (!baseRaw) return "";
  let normalized;
  try {
    const parsed = new URL(baseRaw);
    parsed.hash = "";
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    }
    normalized = parsed.toString();
  } catch {
    const withoutHash = baseRaw.split("#")[0];
    if (withoutHash.length > 1) {
      normalized = withoutHash.replace(/\/+$/, "") || "/";
    } else {
      normalized = withoutHash;
    }
  }
  if (!normalized) return "";
  return normalized + raw.slice(baseRaw.length);
}

export function buildChapterStorageId(urlOrId, mode = "translated", toLang = "") {
  const base = normalizeChapterId(stripChapterModeSuffix(urlOrId));
  if (!base) return "";
  if (normalizeChapterMode(mode) === "original") return base + ORIGINAL_ID_SUFFIX;
  const target = toLang || String(urlOrId).match(TARGET_SUFFIX)?.[1];
  return target ? `${base}::translated:${target}` : base;
}

// Re-key legacy chapters and their page blobs in the same upgrade transaction.
// Entries without a known target stay readable under their old IDs.
function migrateTranslatedChapters(tx) {
  const chapters = tx.objectStore(CHAPTERS_STORE);
  const pages = tx.objectStore(PAGES_STORE);
  chapters.openCursor().onsuccess = ({ target }) => {
    const cursor = target.result;
    if (!cursor) return;
    const record = cursor.value;
    if (/^[a-z]{2,3}(?:-[a-z]+)?$/i.test(record.toLang || "") &&
        record.mode !== "original" && stripChapterModeSuffix(record.id) === record.id) {
      const id = buildChapterStorageId(record.id, "translated", record.toLang);
      chapters.add({ ...record, id, legacyId: record.id });
      cursor.delete();
      pages.index("chapterId").openCursor(record.id).onsuccess = (event) => {
        const page = event.target.result;
        if (!page) return;
        pages.add({ ...page.value, chapterId: id, key: `${id}#${page.value.pageIndex}` });
        page.delete();
        page.continue();
      };
    }
    cursor.continue();
  };
}

export function openChapterDb() {
  const idb = globalThis.indexedDB;
  if (!idb || typeof idb.open !== "function") {
    return Promise.reject(new Error("IndexedDB is not available in this context"));
  }

  if (cachedDbPromise && cachedIndexedDbRef === idb) {
    return cachedDbPromise;
  }

  cachedIndexedDbRef = idb;
  const openPromise = new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHAPTERS_STORE)) {
        const chapters = db.createObjectStore(CHAPTERS_STORE, { keyPath: "id" });
        chapters.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(PAGES_STORE)) {
        const pages = db.createObjectStore(PAGES_STORE, { keyPath: "key" });
        pages.createIndex("chapterId", "chapterId", { unique: false });
      }
      if (!db.objectStoreNames.contains(SERIES_META_STORE)) {
        db.createObjectStore(SERIES_META_STORE, { keyPath: "key" });
      }
      if (event.oldVersion > 0) migrateTranslatedChapters(req.transaction);
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        if (cachedDbPromise === openPromise) cachedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        if (cachedDbPromise === openPromise) cachedDbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      if (cachedDbPromise === openPromise) cachedDbPromise = null;
      reject(req.error || new Error("Failed to open chapter IndexedDB"));
    };

    req.onblocked = () => {
      if (cachedDbPromise === openPromise) cachedDbPromise = null;
      reject(new Error("Chapter IndexedDB upgrade blocked"));
    };
  });

  cachedDbPromise = openPromise;
  return openPromise;
}

export async function saveChapterStart({
  resumeManifest = null,
  id,
  title,
  chapterLabel,
  siteHost,
  sourceUrl,
  fromLang,
  toLang,
  pageCount = 0,
  mode,
} = {}) {
  const requestedMode =
    mode !== undefined && mode !== null
      ? normalizeChapterMode(mode)
      : inferModeFromId(id);
  const chapterId = buildChapterStorageId(id || sourceUrl || "", requestedMode, toLang);
  if (!chapterId) {
    throw new Error("saveChapterStart requires a valid id or sourceUrl");
  }

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(chapterId));
  const now = Date.now();
  const finalMode =
    mode !== undefined && mode !== null
      ? normalizeChapterMode(mode)
      : normalizeChapterMode(existing?.mode ?? requestedMode);
  const resolvedSourceUrl = stripChapterModeSuffix(
    String(sourceUrl || existing?.sourceUrl || chapterId),
  );
  const resolvedTitle = String(title ?? existing?.title ?? "").trim() || "Untitled";
  const resolvedLabel =
    chapterLabel !== undefined
      ? String(chapterLabel || "").trim()
      : String(existing?.chapterLabel || "").trim();
  const resolvedHost =
    String(siteHost || "").trim() || existing?.siteHost || safeHostOf(resolvedSourceUrl);
  const resolvedPageCount = Math.max(0, Number(pageCount) || 0);
  const resolvedFromLang =
    finalMode === "original"
      ? fromLang !== undefined
        ? String(fromLang)
        : String(existing?.fromLang ?? "")
      : String(fromLang || existing?.fromLang || "auto");
  const resolvedToLang =
    finalMode === "original"
      ? toLang !== undefined
        ? String(toLang)
        : String(existing?.toLang ?? "")
      : String(toLang || chapterId.match(TARGET_SUFFIX)?.[1] || existing?.toLang || "en");

  const record = existing
    ? {
        ...existing,
        id: chapterId,
        mode: finalMode,
        title: resolvedTitle,
        chapterLabel: resolvedLabel,
        siteHost: resolvedHost,
        sourceUrl: resolvedSourceUrl,
        fromLang: resolvedFromLang,
        toLang: resolvedToLang,
        pageCount: resolvedPageCount,
        completedPages: Number(existing.completedPages) || 0,
        status: "downloading",
        totalBytes: Number(existing.totalBytes) || 0,
        coverBlob: existing.coverBlob ?? null,
        createdAt: Number(existing.createdAt) || now,
        updatedAt: now,
      }
    : {
        id: chapterId,
        mode: finalMode,
        title: resolvedTitle,
        chapterLabel: resolvedLabel,
        siteHost: resolvedHost,
        sourceUrl: resolvedSourceUrl,
        fromLang: resolvedFromLang,
        toLang: resolvedToLang,
        pageCount: resolvedPageCount,
        completedPages: 0,
        status: "downloading",
        totalBytes: 0,
        coverBlob: null,
        createdAt: now,
        updatedAt: now,
      };

  record.resumeManifest = resumeManifest;
  await reqToPromise(store.put(record));
  await done;
  return record;
}

export async function saveChapterPage({
  chapterId,
  pageIndex,
  sourceUrl = "",
  width = 0,
  height = 0,
  blob,
  coverBlob = null,
} = {}) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) {
    throw new Error("saveChapterPage requires a valid chapterId");
  }
  if (!Number.isInteger(pageIndex) || pageIndex < 0) {
    throw new Error("saveChapterPage requires a non-negative integer pageIndex");
  }
  if (!blob || typeof blob.size !== "number" || !blob.size) {
    throw new Error("saveChapterPage requires a valid Blob");
  }

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE, PAGES_STORE], "readwrite");
  const done = txDone(tx);
  const chaptersStore = tx.objectStore(CHAPTERS_STORE);
  const pagesStore = tx.objectStore(PAGES_STORE);

  const pageRecord = {
    key: `${cid}#${pageIndex}`,
    chapterId: cid,
    pageIndex,
    sourceUrl: String(sourceUrl || ""),
    width: Math.max(0, Number(width) || 0),
    height: Math.max(0, Number(height) || 0),
    blob,
    bytes: Number(blob.size) || 0,
  };

  await reqToPromise(pagesStore.put(pageRecord));

  const chapterPages = await reqToPromise(pagesStore.index("chapterId").getAll(cid));
  const completedPages = chapterPages.length;
  const totalBytes = chapterPages.reduce(
    (sum, page) => sum + (Number(page?.bytes) || Number(page?.blob?.size) || 0),
    0,
  );

  const existingChapter = await reqToPromise(chaptersStore.get(cid));
  const now = Date.now();
  const fallbackMode = inferModeFromId(cid);
  const nextChapter = existingChapter
    ? {
        ...existingChapter,
        mode: normalizeChapterMode(existingChapter.mode ?? fallbackMode),
        completedPages,
        totalBytes,
        coverBlob: pageIndex === 0 && coverBlob ? coverBlob : existingChapter.coverBlob ?? null,
        updatedAt: now,
      }
    : {
        id: cid,
        mode: fallbackMode,
        title: "Untitled",
        chapterLabel: "",
        siteHost: safeHostOf(cid),
        sourceUrl: stripChapterModeSuffix(cid),
        fromLang: fallbackMode === "original" ? "" : "auto",
        toLang: fallbackMode === "original" ? "" : cid.match(TARGET_SUFFIX)?.[1] || "en",
        pageCount: Math.max(completedPages, pageIndex + 1),
        completedPages,
        status: "downloading",
        totalBytes,
        coverBlob: pageIndex === 0 && coverBlob ? coverBlob : null,
        createdAt: now,
        updatedAt: now,
      };

  await reqToPromise(chaptersStore.put(nextChapter));
  await done;
  return nextChapter;
}

export async function finalizeChapter(chapterId, { status, pageCount } = {}) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return null;
  if (status !== "complete" && status !== "partial") {
    throw new Error(`Invalid finalizeChapter status: ${String(status)}`);
  }

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE, PAGES_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(cid));
  if (!existing) {
    await done;
    if (status === "complete") throw new Error("Chapter missing during verification");
    return null;
  }

  // Check the actual keys in the same transaction that publishes "complete".
  // A matching count alone can hide a hole and an out-of-range page.
  if (status === "complete") {
    const expected = Number(pageCount ?? existing.pageCount);
    const keys = new Set(await reqToPromise(tx.objectStore(PAGES_STORE).index("chapterId").getAllKeys(cid)));
    let missing = 0;
    while (missing < expected && keys.has(`${cid}#${missing}`)) missing++;
    if (!expected || keys.size !== expected || missing !== expected) {
      await done;
      throw new Error(missing < expected
        ? `Verification failed: missing page ${missing + 1} of ${expected}`
        : "Verification failed: unexpected page count");
    }
  }
  const updated = withNormalizedMode({
    ...existing,
    status,
    resumeManifest: status === "complete" ? null : existing.resumeManifest,
    pageCount:
      pageCount !== undefined && pageCount !== null
        ? Math.max(0, Number(pageCount) || 0)
        : existing.pageCount,
    updatedAt: Date.now(),
  });

  await reqToPromise(store.put(updated));
  await done;
  return updated;
}

export async function getChapter(chapterId) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return null;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readonly");
  const done = txDone(tx);
  const result = await reqToPromise(tx.objectStore(CHAPTERS_STORE).get(cid));
  await done;
  return withNormalizedMode(result);
}

export async function getChapterPage(chapterId, pageIndex) {
  const cid = normalizeChapterId(chapterId);
  if (!cid || !Number.isInteger(pageIndex) || pageIndex < 0) return null;

  const db = await openChapterDb();
  const tx = db.transaction([PAGES_STORE], "readonly");
  const done = txDone(tx);
  const result = await reqToPromise(tx.objectStore(PAGES_STORE).get(`${cid}#${pageIndex}`));
  await done;
  return result || null;
}

export async function getChapterWithPages(chapterId) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return null;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE, PAGES_STORE], "readonly");
  const done = txDone(tx);
  const chaptersStore = tx.objectStore(CHAPTERS_STORE);
  const pagesStore = tx.objectStore(PAGES_STORE);

  const chapter = await reqToPromise(chaptersStore.get(cid));
  if (!chapter) {
    await done;
    return null;
  }

  const pages = await reqToPromise(pagesStore.index("chapterId").getAll(cid));
  await done;

  pages.sort((a, b) => (a.pageIndex || 0) - (b.pageIndex || 0));
  return { chapter: withNormalizedMode(chapter), pages };
}

export async function getSavedPageIndices(chapterId) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return [];

  const db = await openChapterDb();
  const tx = db.transaction([PAGES_STORE], "readonly");
  const done = txDone(tx);
  const pages = await reqToPromise(tx.objectStore(PAGES_STORE).index("chapterId").getAll(cid));
  await done;

  return pages
    .map((page) => page?.pageIndex)
    .filter((index) => Number.isInteger(index) && index >= 0)
    .sort((a, b) => a - b);
}

export async function listChapters() {
  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readonly");
  const done = txDone(tx);
  const chapters = await reqToPromise(tx.objectStore(CHAPTERS_STORE).getAll());
  await done;

  return chapters
    .map(withNormalizedMode)
    .sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0));
}

export async function renameChapter(chapterId, { title, chapterLabel } = {}) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return null;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(cid));
  if (!existing) {
    await done;
    return null;
  }

  const updated = withNormalizedMode({
    ...existing,
    title: title !== undefined ? String(title || "").trim() || "Untitled" : existing.title,
    chapterLabel:
      chapterLabel !== undefined ? String(chapterLabel || "").trim() : existing.chapterLabel,
    updatedAt: Date.now(),
  });

  await reqToPromise(store.put(updated));
  await done;
  return updated;
}

export async function updateChapterCover(chapterId, coverBlob) {
  const cid = normalizeChapterId(chapterId);
  if (!cid || !coverBlob || typeof coverBlob.size !== "number" || coverBlob.size <= 0) return null;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(cid));
  if (!existing) {
    await done;
    return null;
  }

  const updated = withNormalizedMode({
    ...existing,
    coverBlob,
    updatedAt: Date.now(),
  });

  await reqToPromise(store.put(updated));
  await done;
  return updated;
}

export async function deleteChapter(chapterId, { incompleteOnly = false } = {}) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE, PAGES_STORE], "readwrite");
  const done = txDone(tx);
  const chaptersStore = tx.objectStore(CHAPTERS_STORE);
  const pagesStore = tx.objectStore(PAGES_STORE);

  // Check and delete in one transaction so a just-completed chapter survives Cancel.
  if (incompleteOnly) {
    const chapter = await reqToPromise(chaptersStore.get(cid));
    if (chapter?.status === "complete") {
      await done;
      return false;
    }
  }
  chaptersStore.delete(cid);
  const pageKeys = await reqToPromise(pagesStore.index("chapterId").getAllKeys(cid));
  for (const key of pageKeys) {
    pagesStore.delete(key);
  }
  await done;
  return true;
}

export async function clearAllChapters() {
  const db = await openChapterDb();
  const storeNames = db.objectStoreNames.contains(SERIES_META_STORE)
    ? [CHAPTERS_STORE, PAGES_STORE, SERIES_META_STORE]
    : [CHAPTERS_STORE, PAGES_STORE];
  const tx = db.transaction(storeNames, "readwrite");
  const done = txDone(tx);
  tx.objectStore(CHAPTERS_STORE).clear();
  tx.objectStore(PAGES_STORE).clear();
  if (db.objectStoreNames.contains(SERIES_META_STORE)) {
    tx.objectStore(SERIES_META_STORE).clear();
  }
  await done;
}

export async function getSeriesMeta(seriesKey) {
  const key = String(seriesKey || "").trim();
  if (!key) return null;
  const db = await openChapterDb();
  if (!db.objectStoreNames.contains(SERIES_META_STORE)) return null;
  const tx = db.transaction([SERIES_META_STORE], "readonly");
  const done = txDone(tx);
  const record = await reqToPromise(tx.objectStore(SERIES_META_STORE).get(key));
  await done;
  return record || null;
}

export async function saveSeriesMeta(seriesKey, meta = {}) {
  const key = String(seriesKey || "").trim();
  if (!key || !meta || typeof meta !== "object") return null;
  const db = await openChapterDb();
  if (!db.objectStoreNames.contains(SERIES_META_STORE)) return null;
  const tx = db.transaction([SERIES_META_STORE], "readwrite");
  const done = txDone(tx);
  const record = {
    ...meta,
    key,
    updatedAt: Date.now(),
  };
  await reqToPromise(tx.objectStore(SERIES_META_STORE).put(record));
  await done;
  return record;
}

export async function deleteSeriesMeta(seriesKey) {
  const key = String(seriesKey || "").trim();
  if (!key) return;
  const db = await openChapterDb();
  if (!db.objectStoreNames.contains(SERIES_META_STORE)) return;
  const tx = db.transaction([SERIES_META_STORE], "readwrite");
  const done = txDone(tx);
  tx.objectStore(SERIES_META_STORE).delete(key);
  await done;
}

export async function getStorageStats() {
  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readonly");
  const done = txDone(tx);
  const chapters = await reqToPromise(tx.objectStore(CHAPTERS_STORE).getAll());
  await done;

  const chapterCount = chapters.length;
  const totalBytes = chapters.reduce(
    (sum, chapter) => sum + (Number(chapter?.totalBytes) || 0),
    0,
  );
  return { chapterCount, totalBytes };
}

export async function blobToBase64(blob) {
  if (!blob || typeof blob.arrayBuffer !== "function") {
    throw new Error("blobToBase64 requires a valid Blob");
  }
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  const base64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return {
    base64,
    mimeType: blob.type || "image/webp",
  };
}

export function base64ToBlob(base64, mimeType = "image/webp") {
  const raw = String(base64 || "");
  const clean = raw.includes(",") && raw.startsWith("data:") ? raw.split(",", 2)[1] : raw;
  let bytes;
  if (typeof atob === "function") {
    const binary = atob(clean);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    bytes = new Uint8Array(Buffer.from(clean, "base64"));
  }
  return new Blob([bytes], { type: mimeType || "image/webp" });
}
