const DB_NAME = "koma-offline-chapters";
const DB_VERSION = 2;
const CHAPTERS_STORE = "chapters";
const PAGES_STORE = "pages";
const SERIES_META_STORE = "seriesMeta";
const BASE64_CHUNK_SIZE = 0x8000;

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

function safeHostOf(urlString) {
  try {
    const parsed = new URL(urlString);
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeChapterId(urlString) {
  const raw = String(urlString || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    parsed.hash = "";
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    }
    return parsed.toString();
  } catch {
    const withoutHash = raw.split("#")[0];
    if (withoutHash.length > 1) {
      return withoutHash.replace(/\/+$/, "") || "/";
    }
    return withoutHash;
  }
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

    req.onupgradeneeded = () => {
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
  id,
  title,
  chapterLabel,
  siteHost,
  sourceUrl,
  fromLang,
  toLang,
  pageCount = 0,
} = {}) {
  const chapterId = normalizeChapterId(id || sourceUrl || "");
  if (!chapterId) {
    throw new Error("saveChapterStart requires a valid id or sourceUrl");
  }

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(chapterId));
  const now = Date.now();
  const resolvedSourceUrl = String(sourceUrl || existing?.sourceUrl || chapterId);
  const resolvedTitle = String(title ?? existing?.title ?? "").trim() || "Untitled";
  const resolvedLabel =
    chapterLabel !== undefined
      ? String(chapterLabel || "").trim()
      : String(existing?.chapterLabel || "").trim();
  const resolvedHost =
    String(siteHost || "").trim() || existing?.siteHost || safeHostOf(resolvedSourceUrl);
  const resolvedPageCount = Math.max(0, Number(pageCount) || 0);

  const record = existing
    ? {
        ...existing,
        id: chapterId,
        title: resolvedTitle,
        chapterLabel: resolvedLabel,
        siteHost: resolvedHost,
        sourceUrl: resolvedSourceUrl,
        fromLang: String(fromLang || existing.fromLang || "auto"),
        toLang: String(toLang || existing.toLang || "en"),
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
        title: resolvedTitle,
        chapterLabel: resolvedLabel,
        siteHost: resolvedHost,
        sourceUrl: resolvedSourceUrl,
        fromLang: String(fromLang || "auto"),
        toLang: String(toLang || "en"),
        pageCount: resolvedPageCount,
        completedPages: 0,
        status: "downloading",
        totalBytes: 0,
        coverBlob: null,
        createdAt: now,
        updatedAt: now,
      };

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
  if (!blob || typeof blob.size !== "number") {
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
  const nextChapter = existingChapter
    ? {
        ...existingChapter,
        completedPages,
        totalBytes,
        coverBlob: pageIndex === 0 && coverBlob ? coverBlob : existingChapter.coverBlob ?? null,
        updatedAt: now,
      }
    : {
        id: cid,
        title: "Untitled",
        chapterLabel: "",
        siteHost: safeHostOf(cid),
        sourceUrl: cid,
        fromLang: "auto",
        toLang: "en",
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
  const tx = db.transaction([CHAPTERS_STORE], "readwrite");
  const done = txDone(tx);
  const store = tx.objectStore(CHAPTERS_STORE);

  const existing = await reqToPromise(store.get(cid));
  if (!existing) {
    await done;
    return null;
  }

  const updated = {
    ...existing,
    status,
    pageCount:
      pageCount !== undefined && pageCount !== null
        ? Math.max(0, Number(pageCount) || 0)
        : existing.pageCount,
    updatedAt: Date.now(),
  };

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
  return result || null;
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
  return { chapter, pages };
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

  return chapters.sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0));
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

  const updated = {
    ...existing,
    title: title !== undefined ? String(title || "").trim() || "Untitled" : existing.title,
    chapterLabel:
      chapterLabel !== undefined ? String(chapterLabel || "").trim() : existing.chapterLabel,
    updatedAt: Date.now(),
  };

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

  const updated = {
    ...existing,
    coverBlob,
    updatedAt: Date.now(),
  };

  await reqToPromise(store.put(updated));
  await done;
  return updated;
}

export async function deleteChapter(chapterId) {
  const cid = normalizeChapterId(chapterId);
  if (!cid) return;

  const db = await openChapterDb();
  const tx = db.transaction([CHAPTERS_STORE, PAGES_STORE], "readwrite");
  const done = txDone(tx);
  const chaptersStore = tx.objectStore(CHAPTERS_STORE);
  const pagesStore = tx.objectStore(PAGES_STORE);

  chaptersStore.delete(cid);
  const pageKeys = await reqToPromise(pagesStore.index("chapterId").getAllKeys(cid));
  for (const key of pageKeys) {
    pagesStore.delete(key);
  }
  await done;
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
