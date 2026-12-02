"use strict";

// What a font file says about itself, read with Node's own zlib: its names
// (family, maker, copyright, license), how it may be embedded, and the
// measurements a lookalike is matched on. WOFF2, WOFF, TrueType, OpenType
// and the first font of a collection. Glyph outlines are never decoded.
// A file is unpacked once, to no more than its own directory says and
// never to more than MOST.

const zlib = require("zlib");
const { FILE_BYTES, inMB } = require("./limits");

// The most the tables of one font file may unpack to, the most easyfontkit
// reads of one font file: well above any web font's, as the largest, for
// Chinese, Japanese or Korean, unpack to a few tens of megabytes. A page
// could serve a file of a few hundred bytes whose tables unpack to
// gigabytes, so one whose directory says more is not unpacked.
const MOST = FILE_BYTES;

// A file's tables said not to fit in MOST, before anything is unpacked.
function tooLarge(bytes) {
  if (bytes > MOST) throw new Error(`its tables would unpack to ${inMB(bytes)}, more than the ${inMB(MOST)} easyfontkit reads of one font file`);
}

// Data unpacked by zlib's inflate or brotli, to no more than `length`
// bytes, the size the file's directory gives it. What zlib and brotli say
// of data they cannot unpack, as one cut short, garbled on the way or
// mangled in an upload, is said plainly, and so is data that unpacks to
// more than its directory says.
function unpack(how, data, length) {
  try {
    return how(data, { maxOutputLength: Math.max(1, length) });
  } catch (err) {
    if (err.code === "ERR_BUFFER_TOO_LARGE") throw new Error("broken: its tables unpack to more than its directory says");
    throw new Error("cut short or broken: its tables cannot be unpacked");
  }
}

// WOFF2 names the common tables by index (WOFF2 spec, table 3).
const WOFF2_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ",
  "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS",
  "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc",
  "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop",
  "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

function base128(buf, pos) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = buf[pos.i++];
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  throw new Error("a WOFF2 length is malformed");
}

function sfntTables(buf, offset = 0) {
  const count = buf.readUInt16BE(offset + 4);
  const tables = {};
  for (let i = 0; i < count; i++) {
    const entry = offset + 12 + i * 16;
    const tag = buf.toString("latin1", entry, entry + 4);
    const start = buf.readUInt32BE(entry + 8);
    const length = buf.readUInt32BE(entry + 12);
    // A table that runs past the end, as in a file cut short after its
    // directory: the browser refuses such a file too.
    if (start + length > buf.length) throw new RangeError("a table runs past the file's end");
    tables[tag] = buf.subarray(start, start + length);
  }
  return tables;
}

function woffTables(buf) {
  const count = buf.readUInt16BE(12);
  const directory = [];
  for (let i = 0; i < count; i++) {
    const entry = 44 + i * 20;
    const tag = buf.toString("latin1", entry, entry + 4);
    const start = buf.readUInt32BE(entry + 4);
    const compressed = buf.readUInt32BE(entry + 8);
    const original = buf.readUInt32BE(entry + 12);
    if (start + compressed > buf.length) throw new RangeError("a WOFF table runs past the file's end");
    directory.push({ tag, data: buf.subarray(start, start + compressed), original });
  }
  tooLarge(directory.reduce((sum, { data, original }) => sum + Math.max(data.length, original), 0));
  const tables = {};
  for (const { tag, data, original } of directory) tables[tag] = data.length < original ? unpack(zlib.inflateSync, data, original) : data;
  return tables;
}

// Only glyf, loca and hmtx can be stored transformed; those come back as
// null, which no reader here needs except hmtx (and it has a fallback).
function woff2Tables(buf) {
  const count = buf.readUInt16BE(12);
  const compressedLength = buf.readUInt32BE(20);
  const pos = { i: 48 };
  const directory = [];
  for (let k = 0; k < count; k++) {
    const flags = buf[pos.i++];
    let tag = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = buf.toString("latin1", pos.i, pos.i + 4);
      pos.i += 4;
    }
    const version = (flags >> 6) & 3;
    const original = base128(buf, pos);
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    directory.push({ tag, length: transformed ? base128(buf, pos) : original, transformed });
  }
  if (buf.toString("latin1", 4, 8) === "ttcf") throw new Error("a WOFF2 font collection, which easyfontkit does not read yet");
  if (pos.i + compressedLength > buf.length) throw new RangeError("the WOFF2 tables run past the file's end");
  // The tables come in one brotli stream, which unpacks to their lengths
  // as the directory gives them, one after the other.
  const length = directory.reduce((sum, table) => sum + table.length, 0);
  tooLarge(length);
  const data = unpack(zlib.brotliDecompressSync, buf.subarray(pos.i, pos.i + compressedLength), length);
  const tables = {};
  let offset = 0;
  for (const table of directory) {
    tables[table.tag] = table.transformed ? null : data.subarray(offset, offset + table.length);
    offset += table.length;
  }
  return tables;
}

function readTables(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) throw new Error("too short to be a font");
  const signature = buf.toString("latin1", 0, 4);
  if (signature === "wOF2") return { format: "woff2", tables: woff2Tables(buf) };
  if (signature === "wOFF") return { format: "woff", tables: woffTables(buf) };
  if (signature === "ttcf") return { format: "ttc", tables: sfntTables(buf, buf.readUInt32BE(12)) };
  if (signature === "OTTO") return { format: "otf", tables: sfntTables(buf) };
  if (buf.readUInt32BE(0) === 0x00010000 || signature === "true") return { format: "ttf", tables: sfntTables(buf) };
  throw new Error("not a font file");
}

// The names easyfontkit reads of a file, by their name ID: its copyright,
// family, style, full name, PostScript name, maker, designer, the maker's
// and the designer's links, its license and the license's link, and its
// typographic family and style. The rest, as a description or sample text,
// is never decoded.
const READ = new Set([0, 1, 2, 4, 6, 8, 9, 11, 12, 13, 14, 16, 17]);
// The names Chrome can name a face by, in any language: its family, full
// name and PostScript name, and its typographic and WWS family.
const FACE_NAMES = new Set([1, 4, 6, 16, 21]);
// What is kept of a name: its first 2000 characters, which hold the whole
// of any of them but a license written out whole, and of the names Chrome
// can name a face by, the first 200 of at most 100 characters each, out of
// the first 2000 records that hold one. A name table can have 65535 records
// that each point at the same 64 KB, in a file of a few kilobytes.
const LONGEST = 2_000;
const FACES_KEPT = 200;
const FACES_READ = 2_000;

// A name record's bytes as text: UTF-16 on the Unicode and Windows
// platforms, a byte a character on the Mac's.
const decode = (platform, raw) => (platform === 1 ? raw.toString("latin1") : Buffer.from(raw.subarray(0, raw.length - (raw.length % 2))).swap16().toString("utf16le"));

// Name records, Windows English first, then any Windows, then Mac Roman,
// each decoded only when it is one easyfontkit reads and better than the one
// it has. The names Chrome can name a face by, on any platform and in any
// language, also go into `all` when given.
function readNames(table, all) {
  const names = {};
  if (!table || table.length < 6) return names;
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  const rank = {};
  let faces = 0;
  for (let i = 0; i < count; i++) {
    const record = 6 + i * 12;
    if (record + 12 > table.length) break;
    const platform = table.readUInt16BE(record);
    if (platform !== 0 && platform !== 1 && platform !== 3) continue;
    const language = table.readUInt16BE(record + 4);
    const id = table.readUInt16BE(record + 6);
    const length = table.readUInt16BE(record + 8);
    const start = strings + table.readUInt16BE(record + 10);
    if (start + length > table.length) continue;
    const score = platform === 3 && language === 0x409 ? 3 : platform === 3 ? 2 : 1;
    const better = READ.has(id) && (!(id in names) || score > rank[id]);
    const face = all && FACE_NAMES.has(id) && length <= 200 && all.size < FACES_KEPT && faces < FACES_READ;
    if (!better && !face) continue;
    const text = decode(platform, table.subarray(start, start + Math.min(length, platform === 1 ? LONGEST : LONGEST * 2))).trim();
    if (face) {
      faces++;
      if (text && text.length <= 100) all.add(text);
    }
    if (better) {
      names[id] = text;
      rank[id] = score;
    }
  }
  return names;
}

// A name a font hides on purpose (".\x7f", control characters) is no name.
// A mark after the first character is part of a name: Thai and Devanagari
// write vowels as marks (กิน, हिन्दी), and a name table can write a name
// decomposed, as Café with U+0301 after the e. 0.1.6's pattern took no
// mark, so such a name was no name there and its file was named from the
// CSS: a file named ᾨδή written decomposed was a family apart from one
// named ὨΙΔΉ, though the two have one key, and files named กิน and กัน under
// one CSS name were one family. The zero width non-joiner and joiner,
// U+200C and U+200D, are part of a name too: Persian, Sinhala and the
// scripts of India spell words with them (ایران‌سنس, ශ්‍රී). 0.1.6's pattern
// took neither, so files named ایران‌سنس and دست‌نویس under one CSS name were
// one family named from the CSS. Every other format character, as U+202E,
// which turns the text after it around, still makes no name.
// A name is written composed (NFC) as soon as it is read, so a name a file
// writes decomposed is one text with the same name written composed. 0.1.6
// read no name with a mark, so it named the file that writes Café
// decomposed from the CSS, and the family of two files under one CSS name,
// one naming itself Café composed and one decomposed, took the name of the
// file that came first: under the CSS name Cafe, Cafe in one order and Café
// written composed in the other. Chrome 155 matches a family name as it is
// written: text whose CSS asks for Café composed was not drawn with an
// @font-face rule that writes Café decomposed.
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}\p{P}\p{Zs}\u200c\u200d+&'’-]*$/u;
const readable = (text) => {
  const name = text ? text.normalize("NFC") : "";
  return NAME.test(name) ? name : "";
};

function embeddingOf(fsType) {
  if (fsType & 0x0002) return "restricted";
  if (fsType & 0x0004) return "preview and print";
  if (fsType & 0x0008) return "editable";
  return "installable";
}

// Glyph id for a character, from a format 4 or 12 cmap subtable, or null
// when the cmap has neither. The segments of a format 4 subtable come in
// the order of their last code point, and the groups of a format 12 one in
// the order of their first, so a character is looked for by halves, as the
// browser looks for it, and never past what the subtable holds: a cmap can
// have hundreds of thousands of groups, and the glyph check looks up every
// character of the text a fallback drew.
function glyphLookup(cmap) {
  if (!cmap || cmap.length < 4) return null;
  const count = cmap.readUInt16BE(2);
  let best = null;
  for (let i = 0; i < count; i++) {
    const record = 4 + i * 8;
    const platform = cmap.readUInt16BE(record);
    const encoding = cmap.readUInt16BE(record + 2);
    const offset = cmap.readUInt32BE(record + 4);
    if (offset + 2 > cmap.length) continue;
    const format = cmap.readUInt16BE(offset);
    const score = format === 12 && platform === 3 && encoding === 10 ? 3 : format === 4 && platform === 3 && encoding === 1 ? 2 : format === 4 || format === 12 ? 1 : 0;
    if (score && (!best || score > best.score)) best = { offset, format, score };
  }
  if (!best) return null;
  const t = cmap.subarray(best.offset);
  if (best.format === 12) {
    if (t.length < 16) return null;
    const groups = Math.min(t.readUInt32BE(12), Math.floor((t.length - 16) / 12));
    return (code) => {
      let low = 0;
      let high = groups - 1;
      while (low <= high) {
        const g = (low + high) >>> 1;
        const at = 16 + g * 12;
        const start = t.readUInt32BE(at);
        if (code < start) high = g - 1;
        else if (code > t.readUInt32BE(at + 4)) low = g + 1;
        else return t.readUInt32BE(at + 8) + (code - start);
      }
      return 0;
    };
  }
  if (t.length < 16) return null;
  const segments = Math.min(Math.floor(t.readUInt16BE(6) / 2), Math.floor((t.length - 16) / 8));
  const ends = 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  return (code) => {
    // The first segment whose last code point is not below the character's.
    let low = 0;
    let high = segments;
    while (low < high) {
      const s = (low + high) >>> 1;
      if (t.readUInt16BE(ends + s * 2) < code) low = s + 1;
      else high = s;
    }
    if (low >= segments) return 0;
    const s = low;
    const start = t.readUInt16BE(starts + s * 2);
    if (code < start) return 0;
    const delta = t.readInt16BE(deltas + s * 2);
    const rangeOffset = t.readUInt16BE(ranges + s * 2);
    if (!rangeOffset) return (code + delta) & 0xffff;
    const at = ranges + s * 2 + rangeOffset + (code - start) * 2;
    if (at + 2 > t.length) return 0;
    const glyph = t.readUInt16BE(at);
    return glyph ? (glyph + delta) & 0xffff : 0;
  };
}

// The mean advance width of a to z, as a share of the em: one width that
// means the same thing in every font, unlike OS/2's average, which each
// maker counts over a different set of glyphs.
function lowercaseWidth(tables, upm) {
  const { cmap, hhea, hmtx } = tables;
  if (!cmap || !hhea || !hmtx || !upm) return null;
  const metrics = hhea.readUInt16BE(34);
  if (!metrics) return null;
  const glyph = glyphLookup(cmap);
  if (!glyph) return null;
  let sum = 0;
  let found = 0;
  for (let code = 97; code <= 122; code++) {
    const id = glyph(code);
    if (!id) continue;
    const at = Math.min(id, metrics - 1) * 4;
    if (at + 2 > hmtx.length) continue;
    sum += hmtx.readUInt16BE(at);
    found++;
  }
  return found >= 20 ? Math.round((sum / found / upm) * 1000) / 1000 : null;
}

// A variable font's axes, the first 64 of them: no font has more than a
// few tens, and a page could serve one whose fvar names 65535.
function readAxes(fvar) {
  if (!fvar || fvar.length < 16) return [];
  const start = fvar.readUInt16BE(4);
  const count = Math.min(fvar.readUInt16BE(8), 64);
  const size = fvar.readUInt16BE(10);
  const fixed = (at) => Math.round((fvar.readInt32BE(at) / 65536) * 100) / 100;
  const axes = [];
  for (let i = 0; i < count; i++) {
    const at = start + i * size;
    if (at + 20 > fvar.length) break;
    axes.push({ tag: fvar.toString("latin1", at, at + 4), min: fixed(at + 4), default: fixed(at + 8), max: fixed(at + 12) });
  }
  return axes;
}

// A file whose tables, or the header that says where they are, run past its
// end, as in a file cut short or broken, makes Node's buffer reads throw
// their own words, which name offsets: they are said plainly instead.
function plainly(buf, read) {
  try {
    return read();
  } catch (err) {
    if (err instanceof RangeError || err.code === "ERR_OUT_OF_RANGE" || err.code === "ERR_BUFFER_OUT_OF_BOUNDS") {
      throw new Error(`cut short or broken: its tables run past its ${buf.length} bytes`);
    }
    throw err;
  }
}

// Everything easyfontkit uses from a font file. Throws on a file that is not
// a font; returns empty fields for tables a file leaves out. Its cmap is
// kept for glyphsOf, so the file is not unpacked again, when it is no
// longer than the file itself, as a font's own is: the largest, of a font
// for Chinese, Japanese and Korean, is a few hundred kilobytes in a file of
// megabytes. A page could serve many small files whose cmap unpacks to tens
// of megabytes each, which the kit would hold until the run ends.
const cmaps = new WeakMap();
function describeFont(buf) {
  return plainly(buf, () => describeTables(buf));
}

function describeTables(buf) {
  const { format, tables } = readTables(buf);
  cmaps.set(buf, tables.cmap && tables.cmap.length <= buf.length ? Buffer.from(tables.cmap) : null);
  const all = new Set();
  const names = readNames(tables.name, all);
  const upm = tables.head && tables.head.length >= 20 ? tables.head.readUInt16BE(18) : 0;
  const share = (n) => (upm && Number.isFinite(n) && n > 0 ? Math.round((n / upm) * 1000) / 1000 : null);
  const os2 = tables["OS/2"];
  const fsType = os2 && os2.length >= 10 ? os2.readUInt16BE(8) : 0;
  const version = os2 && os2.length >= 2 ? os2.readUInt16BE(0) : 0;
  const post = tables.post;
  const family = readable(names[16]) || readable(names[1]);
  return {
    format,
    family,
    style: readable(names[17]) || readable(names[2]),
    fullName: readable(names[4]),
    postscriptName: readable(names[6]),
    hiddenNames: !family && Boolean(names[1] || names[16]),
    copyright: names[0] || "",
    manufacturer: names[8] || "",
    designer: names[9] || "",
    vendorUrl: names[11] || "",
    designerUrl: names[12] || "",
    license: names[13] || "",
    licenseUrl: names[14] || "",
    vendorId: os2 && os2.length >= 62 ? os2.toString("latin1", 58, 62).replace(/[^\x20-\x7e]/g, "").trim() : "",
    embedding: embeddingOf(fsType),
    fsType,
    weight: os2 && os2.length >= 6 ? os2.readUInt16BE(4) : null,
    italic: Boolean((os2 && os2.length >= 64 && os2.readUInt16BE(62) & 1) || (post && post.length >= 8 && post.readInt32BE(4) !== 0)),
    monospace: Boolean(post && post.length >= 16 && post.readUInt32BE(12)),
    panose: os2 && os2.length >= 42 ? [...os2.subarray(32, 42)] : [],
    unitsPerEm: upm,
    xHeight: version >= 2 && os2.length >= 90 ? share(os2.readInt16BE(86)) : null,
    capHeight: version >= 2 && os2.length >= 90 ? share(os2.readInt16BE(88)) : null,
    averageWidth: os2 && os2.length >= 4 ? share(os2.readInt16BE(2)) : null,
    lowercaseWidth: lowercaseWidth(tables, upm),
    axes: readAxes(tables.fvar),
    names: [...all],
  };
}

// Whether a font file has a glyph for a character, by its code point, read
// from its cmap, the one describeFont kept when it read the file: a
// function of the code point, or null when the file has no cmap that can
// be read, or one longer than the file, which describeFont did not keep.
function glyphsOf(buf) {
  try {
    const glyph = glyphLookup(cmaps.has(buf) ? cmaps.get(buf) : readTables(buf).tables.cmap);
    if (!glyph) return null;
    return (code) => {
      try {
        return glyph(code) > 0;
      } catch {
        return false;
      }
    };
  } catch {
    return null;
  }
}

module.exports = { describeFont, glyphsOf, readable };
