import assert from "node:assert/strict";
import {
  buildCbzBlob,
  buildCbzBytes,
  crc32,
  formatCbzEntryName,
  sanitizeCbzFilename,
} from "../src/shared/cbz.js";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function parseZipStoreArchive(bytes) {
  assert.ok(bytes instanceof Uint8Array, "Expected Uint8Array");
  assert.ok(bytes.length >= 22, "Archive must be at least EOCD size (22 bytes)");

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory at the end (no archive comment in cbz.js).
  const eocdOffset = bytes.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50, "EOCD signature mismatch");
  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const commentLen = view.getUint16(eocdOffset + 20, true);

  assert.equal(diskNumber, 0);
  assert.equal(cdStartDisk, 0);
  assert.equal(entriesOnDisk, totalEntries);
  assert.equal(commentLen, 0);
  assert.equal(cdOffset + cdSize, eocdOffset, "CD must end immediately before EOCD");

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50, `CDH signature mismatch at ${i}`);
    const versionMadeBy = view.getUint16(cursor + 4, true);
    const versionNeeded = view.getUint16(cursor + 6, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const dosTime = view.getUint16(cursor + 12, true);
    const dosDate = view.getUint16(cursor + 14, true);
    const cdCrc = view.getUint32(cursor + 16, true);
    const cdCompSize = view.getUint32(cursor + 20, true);
    const cdUncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const entryCommentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    assert.equal(versionMadeBy, 20);
    assert.equal(versionNeeded, 20);
    assert.equal(flags, 0x0800, "Expected UTF-8 general purpose bit flag");
    assert.equal(method, 0, "Expected STORE compression method 0");
    assert.equal(cdCompSize, cdUncompSize, "STORE compressed size must equal uncompressed size");
    assert.equal(extraLen, 0);
    assert.equal(entryCommentLen, 0);

    const cdName = utf8Decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + entryCommentLen;

    // Validate corresponding Local File Header at exact offset.
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, `LFH signature mismatch for ${cdName}`);
    const lfhVersion = view.getUint16(localOffset + 4, true);
    const lfhFlags = view.getUint16(localOffset + 6, true);
    const lfhMethod = view.getUint16(localOffset + 8, true);
    const lfhTime = view.getUint16(localOffset + 10, true);
    const lfhDate = view.getUint16(localOffset + 12, true);
    const lfhCrc = view.getUint32(localOffset + 14, true);
    const lfhCompSize = view.getUint32(localOffset + 18, true);
    const lfhUncompSize = view.getUint32(localOffset + 22, true);
    const lfhNameLen = view.getUint16(localOffset + 26, true);
    const lfhExtraLen = view.getUint16(localOffset + 28, true);

    assert.equal(lfhVersion, 20);
    assert.equal(lfhFlags, 0x0800);
    assert.equal(lfhMethod, 0);
    assert.equal(lfhTime, dosTime);
    assert.equal(lfhDate, dosDate);
    assert.equal(lfhCrc, cdCrc);
    assert.equal(lfhCompSize, cdCompSize);
    assert.equal(lfhUncompSize, cdUncompSize);
    assert.equal(lfhNameLen, nameLen);
    assert.equal(lfhExtraLen, 0);

    const lfhName = utf8Decoder.decode(
      bytes.subarray(localOffset + 30, localOffset + 30 + lfhNameLen),
    );
    assert.equal(lfhName, cdName);

    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + lfhUncompSize;
    const payload = bytes.slice(dataStart, dataEnd);
    assert.equal(crc32(payload), lfhCrc, `CRC-32 mismatch for ${cdName}`);

    entries.push({
      name: cdName,
      crc: lfhCrc,
      size: lfhUncompSize,
      dosTime,
      dosDate,
      localOffset,
      dataEnd,
      payload,
    });
  }

  assert.equal(cursor, eocdOffset, "Central Directory cursor must align with EOCD");
  return { entries, cdOffset, cdSize, eocdOffset };
}

// 1. crc32: standard IEEE 802.3 test vectors and binary/WebP buffers.
{
  assert.equal(crc32(new Uint8Array(0)), 0);
  assert.equal(crc32(utf8Encoder.encode("123456789")), 0xcbf43926);

  const webpLike = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x00, 0xff, 0x80, 0x7f, 0x01, 0xfe, 0xab, 0xcd,
  ]);
  const c1 = crc32(webpLike);
  assert.equal(typeof c1, "number");
  assert.ok(Number.isInteger(c1) && c1 >= 0 && c1 <= 0xffffffff);
  assert.equal(crc32(webpLike.buffer), c1, "ArrayBuffer input must produce identical CRC-32");

  const mutated = webpLike.slice();
  mutated[mutated.length - 1] ^= 0x01;
  assert.notEqual(crc32(mutated), c1);

  assert.throws(() => crc32("not-binary"), TypeError);
}

// 2. formatCbzEntryName: 0-based pageIndex -> 1-based sequential padding.
{
  const cases = [
    [0, 1, undefined, "001.webp"],
    [0, 12, "webp", "001.webp"],
    [9, 12, "webp", "010.webp"],
    [99, 100, "webp", "100.webp"],
    [0, 1000, "webp", "0001.webp"],
    [999, 1000, "webp", "1000.webp"],
    [2, 5, ".PNG", "003.png"],
    [-3, 0, "jpg", "001.jpg"],
  ];
  for (const [pageIndex, totalPages, ext, expected] of cases) {
    assert.equal(formatCbzEntryName(pageIndex, totalPages, ext), expected);
  }
}

// 3. sanitizeCbzFilename: sanitization, chapter deduplication, fallbacks, length cap.
{
  assert.equal(
    sanitizeCbzFilename("Solo Leveling", "Chapter 12"),
    "Solo Leveling - Chapter 12.cbz",
  );
  assert.equal(
    sanitizeCbzFilename("Solo Leveling - Chapter 12", "chapter 12"),
    "Solo Leveling - Chapter 12.cbz",
    "Must deduplicate chapter if already contained in title",
  );
  assert.equal(
    sanitizeCbzFilename('  ..--Bad\\/:*?"<>|Title\x00\x1f\x7f..  ', "  Ep: 4/5 -- "),
    "Bad Title - Ep 4 5.cbz",
  );
  assert.equal(sanitizeCbzFilename("", ""), "Koma Chapter.cbz");
  assert.equal(sanitizeCbzFilename('///:**?"<>|..--   ', "   "), "Koma Chapter.cbz");
  assert.equal(sanitizeCbzFilename("", "Chapter 7"), "Chapter 7.cbz");
  assert.equal(
    sanitizeCbzFilename("Solo Leveling", "Chapter 12", { mode: "original" }),
    "Solo Leveling - Chapter 12 (Original).cbz",
  );
  assert.equal(
    sanitizeCbzFilename("Solo Leveling (Original)", "", { mode: "original" }),
    "Solo Leveling (Original).cbz",
  );
  assert.equal(
    sanitizeCbzFilename("Solo Leveling", "Chapter 12", { mode: "translated" }),
    "Solo Leveling - Chapter 12.cbz",
  );

  const longTitle = "A".repeat(200);
  const capped = sanitizeCbzFilename(longTitle, "Chapter 99");
  assert.ok(capped.endsWith(".cbz"));
  assert.equal(capped.length, 164, "Base name must cap at 160 chars + '.cbz'");
}

// 4. buildCbzBytes: ZIP structure, offsets, UTF-8 filenames, ordering, roundtrip extraction.
{
  const p1 = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);
  const p2 = utf8Encoder.encode("page-two-binary-payload-\x00\xff");
  const p3 = new Uint8Array(1024).map((_, i) => (i * 37) & 0xff);
  const mtime = new Date(2026, 5, 15, 14, 30, 40);

  const archive = buildCbzBytes([
    { name: "001.webp", data: p1, mtime },
    { name: "/002.webp", data: p2.buffer, mtime },
    { name: "003-日本語-vol1.webp", data: p3, mtime },
  ]);

  const parsed = parseZipStoreArchive(archive);
  assert.deepEqual(
    parsed.entries.map((e) => e.name),
    ["001.webp", "002.webp", "003-日本語-vol1.webp"],
  );

  // Verify contiguous local file layout and exact offsets.
  assert.equal(parsed.entries[0].localOffset, 0);
  assert.equal(parsed.entries[1].localOffset, parsed.entries[0].dataEnd);
  assert.equal(parsed.entries[2].localOffset, parsed.entries[1].dataEnd);
  assert.equal(parsed.entries[2].dataEnd, parsed.cdOffset);

  // Verify roundtrip byte payloads.
  assert.deepEqual(parsed.entries[0].payload, p1);
  assert.deepEqual(parsed.entries[1].payload, p2);
  assert.deepEqual(parsed.entries[2].payload, p3);

  // Verify empty entries produces a valid empty ZIP archive (22-byte EOCD).
  const emptyArchive = buildCbzBytes([]);
  assert.equal(emptyArchive.length, 22);
  const parsedEmpty = parseZipStoreArchive(emptyArchive);
  assert.equal(parsedEmpty.entries.length, 0);

  assert.throws(() => buildCbzBytes(null), TypeError);
  assert.throws(() => buildCbzBytes([{ name: "", data: p1 }]), /empty name/);
}

// 5. buildCbzBlob: MIME type, Blob & raw data mixing, sequential naming, roundtrip bytes.
{
  const pageBytes = [
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]),
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0xaa]),
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x30, 0x00, 0x00, 0x00, 0xbb, 0xcc]),
  ];

  const cbzBlob = await buildCbzBlob([
    { blob: new Blob([pageBytes[0]], { type: "image/webp" }) },
    { data: pageBytes[1] },
    { blob: new Blob([pageBytes[2]], { type: "image/webp" }) },
  ]);

  assert.ok(cbzBlob instanceof Blob);
  assert.equal(cbzBlob.type, "application/vnd.comicbook+zip");

  const roundtripBytes = new Uint8Array(await cbzBlob.arrayBuffer());
  const parsed = parseZipStoreArchive(roundtripBytes);
  assert.deepEqual(
    parsed.entries.map((e) => e.name),
    ["001.webp", "002.webp", "003.webp"],
  );
  for (let i = 0; i < pageBytes.length; i += 1) {
    assert.deepEqual(parsed.entries[i].payload, pageBytes[i]);
  }

  // MIME-based extensions for original chapters (jpg, png, webp).
  const mixedMimeBlob = await buildCbzBlob([
    { blob: new Blob([pageBytes[0]], { type: "image/jpeg" }) },
    { blob: new Blob([pageBytes[1]], { type: "image/png" }) },
    { blob: new Blob([pageBytes[2]], { type: "image/webp" }) },
  ]);
  const parsedMixed = parseZipStoreArchive(new Uint8Array(await mixedMimeBlob.arrayBuffer()));
  assert.deepEqual(
    parsedMixed.entries.map((e) => e.name),
    ["001.jpg", "002.png", "003.webp"],
  );

  // Custom entry name override is honored.
  const customNamedBlob = await buildCbzBlob([
    { name: "cover.webp", data: pageBytes[0] },
    { data: pageBytes[1] },
  ]);
  const parsedCustom = parseZipStoreArchive(new Uint8Array(await customNamedBlob.arrayBuffer()));
  assert.deepEqual(
    parsedCustom.entries.map((e) => e.name),
    ["cover.webp", "002.webp"],
  );

  await assert.rejects(() => buildCbzBlob(null), TypeError);
  await assert.rejects(() => buildCbzBlob([{}]), /missing binary data/);
}

console.log("PASS cbz unit tests (crc32, filenames, ZIP STORE layout, and Blob roundtrip)");
