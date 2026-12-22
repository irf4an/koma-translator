const utf8Encoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  throw new TypeError("CBZ entry data must be a Uint8Array or ArrayBuffer");
}

function toDosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function cleanFilenamePart(value) {
  return String(value || "")
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "");
}

export function crc32(uint8Array) {
  const bytes = toUint8Array(uint8Array);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function formatCbzEntryName(pageIndex, totalPages, ext = "webp") {
  const idx = Math.max(0, Number(pageIndex) || 0) + 1;
  const total = Math.max(1, Number(totalPages) || 1);
  const width = Math.max(3, String(total).length);
  const cleanExt = String(ext || "webp").replace(/^\.+/, "").toLowerCase() || "webp";
  return `${String(idx).padStart(width, "0")}.${cleanExt}`;
}

function extensionFromMimeType(mimeType) {
  const clean = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpeg" || clean === "image/jpg") return "jpg";
  if (clean === "image/png") return "png";
  if (clean === "image/webp") return "webp";
  if (clean === "image/avif") return "avif";
  if (clean === "image/gif") return "gif";
  return "webp";
}

export function sanitizeCbzFilename(title, chapterLabel = "", { mode } = {}) {
  const cleanTitle = cleanFilenamePart(title);
  const cleanChapter = cleanFilenamePart(chapterLabel);

  let base;
  if (cleanTitle && cleanChapter) {
    if (cleanTitle.toLowerCase().includes(cleanChapter.toLowerCase())) {
      base = cleanTitle;
    } else {
      base = `${cleanTitle} - ${cleanChapter}`;
    }
  } else {
    base = cleanTitle || cleanChapter || "Koma Chapter";
  }

  const suffix = mode === "original" && !/\(original\)\s*$/i.test(base) ? " (Original)" : "";
  const maxBaseLen = 160 - suffix.length;
  if (base.length > maxBaseLen) {
    base = base.slice(0, maxBaseLen).replace(/[.\s-]+$/g, "") || "Koma Chapter";
  }

  return `${base}${suffix}.cbz`;
}

export function buildCbzBytes(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError("buildCbzBytes expects an array of entries");
  }

  const records = entries.map((entry, index) => {
    const rawName = String(entry?.name || "").replace(/^\/+/, "");
    if (!rawName) {
      throw new Error(`CBZ entry at index ${index} has an empty name`);
    }
    const nameBytes = utf8Encoder.encode(rawName);
    const dataBytes = toUint8Array(entry.data);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime);
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      dosTime,
      dosDate,
      localHeaderOffset: 0,
    };
  });

  let localSectionSize = 0;
  let cdSectionSize = 0;
  for (const rec of records) {
    localSectionSize += 30 + rec.nameBytes.length + rec.dataBytes.length;
    cdSectionSize += 46 + rec.nameBytes.length;
  }

  const totalSize = localSectionSize + cdSectionSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let offset = 0;

  // Local File Headers + raw STORE payload.
  for (const rec of records) {
    rec.localHeaderOffset = offset;
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 0x0800, true);
    view.setUint16(offset + 8, 0, true);
    view.setUint16(offset + 10, rec.dosTime, true);
    view.setUint16(offset + 12, rec.dosDate, true);
    view.setUint32(offset + 14, rec.crc, true);
    view.setUint32(offset + 18, rec.dataBytes.length, true);
    view.setUint32(offset + 22, rec.dataBytes.length, true);
    view.setUint16(offset + 26, rec.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true);
    out.set(rec.nameBytes, offset + 30);
    offset += 30 + rec.nameBytes.length;
    out.set(rec.dataBytes, offset);
    offset += rec.dataBytes.length;
  }

  // Central Directory File Headers.
  const cdOffset = offset;
  for (const rec of records) {
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 20, true);
    view.setUint16(offset + 8, 0x0800, true);
    view.setUint16(offset + 10, 0, true);
    view.setUint16(offset + 12, rec.dosTime, true);
    view.setUint16(offset + 14, rec.dosDate, true);
    view.setUint32(offset + 16, rec.crc, true);
    view.setUint32(offset + 20, rec.dataBytes.length, true);
    view.setUint32(offset + 24, rec.dataBytes.length, true);
    view.setUint16(offset + 28, rec.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, rec.localHeaderOffset, true);
    out.set(rec.nameBytes, offset + 46);
    offset += 46 + rec.nameBytes.length;
  }

  // End of Central Directory Record.
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, records.length, true);
  view.setUint16(offset + 10, records.length, true);
  view.setUint32(offset + 12, cdSectionSize, true);
  view.setUint32(offset + 16, cdOffset, true);
  view.setUint16(offset + 20, 0, true);

  return out;
}

export async function buildCbzBlob(pages) {
  if (!Array.isArray(pages)) {
    throw new TypeError("buildCbzBlob expects an array of pages");
  }

  const entries = [];
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    let data;
    if (page?.data != null) {
      data = page.data;
    } else if (page?.blob && typeof page.blob.arrayBuffer === "function") {
      data = await page.blob.arrayBuffer();
    } else {
      throw new Error(`Page at index ${i} is missing binary data or Blob`);
    }

    const ext = extensionFromMimeType(page?.mimeType || page?.blob?.type);
    const name = page?.name || formatCbzEntryName(i, pages.length, ext);
    entries.push({ name, data, mtime: page?.mtime });
  }

  const bytes = buildCbzBytes(entries);
  return new Blob([bytes], { type: "application/vnd.comicbook+zip" });
}
