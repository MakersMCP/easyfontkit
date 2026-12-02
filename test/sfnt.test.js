"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { describeFont, glyphsOf, readable } = require("../skills/easyfontkit/scripts/lib/sfnt");
const zlib = require("node:zlib");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { fixture, interAs, cmap12, packedZeros, woff2With, woffWith } = require("./helpers");

// What `script` prints as JSON, run in a Node.js process of its own with the
// heap given, in megabytes, and killed after `seconds`: a test of what a
// file costs, which on code that has no bound would take minutes or all the
// memory there is, ends in that time and fails.
function measured(script, { heap = 256, seconds = 60 } = {}) {
  const setup = `const { describeFont, glyphsOf } = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/sfnt"))});\nconst { interAs, cmap12 } = require(${JSON.stringify(path.join(__dirname, "helpers"))});\n`;
  const run = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, "-e", setup + script], { encoding: "utf8", timeout: seconds * 1000 });
  assert.equal(run.status, 0, `${run.error || ""} ${run.signal || ""} ${run.stderr}`);
  return JSON.parse(run.stdout);
}

test("reads WOFF2 and WOFF alike: names, license link, embedding and the measurements", () => {
  const woff2 = describeFont(fixture("inter-latin-400.woff2"));
  const woff = describeFont(fixture("inter-latin-400.woff"));
  assert.equal(woff2.format, "woff2");
  assert.equal(woff.format, "woff");
  for (const font of [woff2, woff]) {
    assert.equal(font.family, "Inter");
    assert.equal(font.licenseUrl, "https://openfontlicense.org");
    assert.equal(font.embedding, "installable");
    assert.equal(font.monospace, false);
    assert.equal(font.weight, 400);
    assert.equal(font.xHeight, 0.546);
    assert.equal(font.capHeight, 0.728);
    assert.equal(font.lowercaseWidth, 0.536);
    assert.equal(font.vendorId, "RSMS");
  }
});

test("reads a TrueType file, its license text and a restricted embedding", () => {
  const font = describeFont(
    interAs({
      names: { 0: "Copyright 2026 Acme Type. All rights reserved.", 1: "Acme Sans", 2: "Regular", 6: "AcmeSans-Regular", 8: "Acme Type", 13: "Webfont sold by Acme Type, for use of the licensee only.", 14: "https://acme.example/license" },
      fsType: 0x0004,
    }),
  );
  assert.equal(font.format, "ttf");
  assert.equal(font.family, "Acme Sans");
  assert.equal(font.postscriptName, "AcmeSans-Regular");
  assert.equal(font.manufacturer, "Acme Type");
  assert.equal(font.license, "Webfont sold by Acme Type, for use of the licensee only.");
  assert.equal(font.embedding, "preview and print");
  assert.equal(font.lowercaseWidth, 0.536, "the measurements survive the rebuild");
});

test("a name a font hides on purpose is no name", () => {
  const font = describeFont(interAs({ names: { 1: ".\u007f", 2: "\u007f", 6: "\u007f", 8: "Acme Type" } }));
  assert.equal(font.family, "");
  assert.equal(font.postscriptName, "");
  assert.equal(font.hiddenNames, true);
  assert.equal(font.manufacturer, "Acme Type");
});

// Thai and Devanagari write vowels as marks after a letter, and a name table
// can write a name decomposed, as Café with U+0301 after the e. In 0.1.6
// such a name was no name, as its pattern took no mark, and its file was
// named from the CSS. It is read now, and written composed (NFC) as soon as
// it is read, as the same name written composed is; read as written, Café
// written decomposed would stay decomposed in the kit.
test("a name with marks after its first character, as one in Thai or Devanagari or one written decomposed, is a name, written composed, and one that starts with a mark is not", () => {
  const decomposed = (text) => text.normalize("NFD");
  for (const name of ["กิน", "ฟอนต์ไทย", "मुक्त", "हिन्दी", decomposed("Caf\u00e9"), decomposed("Ελληνικά"), decomposed("ᾨδή")]) {
    const font = describeFont(interAs({ names: { 1: name, 2: decomposed("It\u00e1lico"), 6: "Acme-Regular" } }));
    assert.equal(font.family, name.normalize("NFC"), `${name} is read and written composed`);
    assert.equal(font.style, "It\u00e1lico", `the style of ${name} is read and written composed`);
    assert.equal(font.hiddenNames, false, `${name} is no name hidden`);
  }
  assert.equal(describeFont(interAs({ names: { 1: decomposed("Caf\u00e9") } })).family, "Caf\u00e9");
  for (const name of ["\u0301Acme", `${decomposed("Caf\u00e9")}\u0007`, `${decomposed("Caf\u00e9")}\u007f`]) {
    const font = describeFont(interAs({ names: { 1: name, 8: "Acme Type" } }));
    assert.equal(font.family, "", `${JSON.stringify(name)} is no name`);
    assert.equal(font.hiddenNames, true);
  }
});

// Persian, Sinhala and the scripts of India spell words with the zero width
// non-joiner U+200C and the zero width joiner U+200D. In 0.1.6 a name with
// either was no name, as its pattern took no format character, and its file
// was named from the CSS: files named ایران‌سنس and دست‌نویس under one CSS
// name were one family. Another format character still makes no name, as
// U+202E, which turns the text after it around, or the zero width space
// U+200B, and neither of the two starts a name.
test("a name spelled with the zero width non-joiner or joiner, as one in Persian or Sinhala, is a name, and one with another format character, or that starts with one of the two, is not", () => {
  for (const name of ["ایران\u200cسنس", "دست\u200cنویس", "ශ්\u200dරී", "क्\u200dष", "क्\u200cष"]) {
    const font = describeFont(interAs({ names: { 1: name, 6: "Acme-Regular" } }));
    assert.equal(font.family, name, `${JSON.stringify(name)} is read`);
    assert.equal(font.hiddenNames, false);
  }
  for (const name of ["Acme\u202e Sans", "Acme\u200b Sans", "Acme \u2066Sans\u2069", "\u200cAcme", "\u200dAcme"]) {
    const font = describeFont(interAs({ names: { 1: name, 8: "Acme Type" } }));
    assert.equal(font.family, "", `${JSON.stringify(name)} is no name`);
    assert.equal(font.hiddenNames, true);
  }
});

// A font gives its family name in name ID 16 and, for older software, in
// ID 1, and its style in ID 17 and in ID 2. Where the ID 16 or 17 name has a
// mark or the zero width non-joiner after its first character and the ID 1
// or 2 name has none, 0.1.6 took the ID 16 or 17 name for no name and read
// the ID 1 or 2 name in its place: a file with ID 16 กิน and ID 1 Kin Light
// was named Kin, and one with ID 17 Itálico written decomposed and ID 2
// Italic had the style Italic. The ID 16 and 17 names are read now.
test("a family or style name in name ID 16 or 17 with a mark or the zero width non-joiner after its first character is read before the ID 1 or 2 name, where 0.1.6 read the ID 1 or 2 name", () => {
  const persian = ["ایران", "سنس"].join(String.fromCodePoint(0x200c));
  for (const [names, family, style] of [
    [{ 1: "Kin Light", 2: "Regular", 16: "กิน", 17: "Light" }, "กิน", "Light"],
    [{ 1: "Acme", 2: "Italic", 17: "Itálico".normalize("NFD") }, "Acme", "Itálico"],
    [{ 1: "Acme", 2: "Bold", 17: "ตัวหนา" }, "Acme", "ตัวหนา"],
    [{ 1: "Iran Sans", 2: "Regular", 16: persian }, persian, "Regular"],
  ]) {
    const font = describeFont(interAs({ names: { ...names, 6: "Acme-Regular" } }));
    assert.equal(font.family, family, JSON.stringify(names));
    assert.equal(font.style, style, JSON.stringify(names));
  }
});

// One font name written composed or decomposed is read by readable() as one
// text, the composed one; written in capitals or in small letters it is read
// as a name too; and every one of these spellings has one key. The names are
// drawn from a fixed seed out of the scripts the catalog
// and the tests of the key use: Latin with accents, Greek with its accents,
// breathings and iota subscript, Cyrillic, Thai, Devanagari, Bengali, Tamil,
// Arabic with its vowel marks, Persian with U+200C, Sinhala with U+200D,
// Hebrew with its points, Han, kana and Hangul, and the digits 0 to 9, some
// with the iota subscript and an accent after them, as the key's tests write
// "Acme1" with U+0345 and U+0301. Without each part of the rule some of them
// fail: read as written, a name written decomposed would be another text
// than the same name written composed; a name with U+200C or U+200D would be
// no name; and with the marks after a digit kept, "Acme1" with U+0345 and
// U+0301 would have a key apart from its capitals. Every 30th name is also
// read from a font file, in its decomposed spelling as the family and its
// capitals as the style.
test("a font's own name written composed or decomposed is read as one composed text, in capitals or in small letters as a name too, and all its spellings have one key, for 3000 names drawn from a fixed seed in the scripts of the catalog and of the key's tests", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  let seed = 20261201;
  const pick = (list) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return list[(seed >>> 16) % list.length];
  };
  const some = (min, max) => min + pick(Array.from({ length: max - min + 1 }, (_, at) => at));
  const of = (text) => [...text];
  // A word of a script: a first letter, then letters, each with a mark after
  // it one time in three.
  const script = (first, letters, marks = [""]) => () => {
    const marked = (letter) => letter + (pick([0, 1, 2]) === 0 ? pick(marks) : "");
    return marked(pick(first)) + Array.from({ length: some(0, 5) }, () => marked(pick(letters))).join("");
  };
  const latin = of("abcdefghijklmnopqrstuvwxyzáàâäãåçéèêëíìîïñóòôöõøúùûüýÿćčďěłńňőřśšťůűźżžßıæœðþạảấầẩẫậếềểễệ");
  const latinCapitals = of("ABCDEFGHIJKLMNOPQRSTUVWXYZÁÀÂÄÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕØÚÙÛÜÝĆČĎĚŁŃŇŐŘŚŠŤŮŰŹŻŽẞİÆŒÐÞǅ");
  const greek = of("αβγδεζηθικλμνξοπρστυφχψωςάέήίόύώϊϋΐΰἀἁἐἑἠἡἰἱὀὁὐὑὠὡᾶῆῖῦῶὰὲὴὶὸὺὼᾳῃῳᾴῄῴᾷῇῷᾀᾁᾐᾑᾠᾡ");
  const greekCapitals = of("ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΆΈΉΊΌΎΏἈἘἨἸὈὙὨᾼῌῼᾈᾘᾨ");
  const cyrillic = of("абвгдеёжзийклмнопрстуфхцчшщъыьэюяіїєґўђћџљњѕјѓќᲀᲂ");
  const cyrillicCapitals = of("АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯІЇЄҐЎЂЋЏЉЊЅЈЃЌ");
  const thai = of("กขคงจฉชซญดตถทนบปผพฟภมยรลวศษสหอฮ");
  const devanagari = [...of("कखगघचछजझटठडढणतथदधनपफबभमयरलवशषसह"), ..."\u0958\u0959\u095a\u095b\u095c\u095d\u095e\u095f"];
  const bengali = [...of("কখগঘঙচছজঝঞটঠডঢণতথদধনপফবভমযরলশষসহ"), ..."\u09dc\u09dd\u09df"];
  const tamil = of("கஙசஞடணதநபமயரலவழளறன");
  const arabic = of("ابتثجحخدذرزسشصضطظعغفقكلمنهوي\u0622\u0623\u0625\u0624\u0626");
  const persian = of("ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهی");
  const sinhala = of("කගචජටඩතදපබමයරලවසහ");
  const hebrew = [...of("אבגדהוזחטיכלמנסעפצקרשתךםןףץ"), ..."\ufb2a\ufb2b\ufb31\ufb3b\ufb44"];
  const SCRIPTS = [
    script([...latinCapitals, ...latin], latin, ["\u0301", "\u0300", "\u0308", "\u0303", "\u0323", "\u0301\u0323", "\u030c", "\u0345\u0301"]),
    script([...greekCapitals, ...greek], greek),
    script([...cyrillicCapitals, ...cyrillic], cyrillic, ["\u0301"]),
    script([...thai, ...of("เแโใไ")], [...thai, ...of("ะาำ")], of("ิีึืุู็่้๊๋์ั")),
    script([...of("अआइईउऊएऐओऔ"), ...devanagari], devanagari, ["ा", "ि", "ी", "ु", "ू", "े", "ै", "ो", "ौ", "ं", "्", "्\u200d", "्\u200c", "\u093c"]),
    script([...of("অআইঈউঊএঐওঔ"), ...bengali], bengali, ["া", "ি", "ী", "ু", "ূ", "ে", "ৈ", "\u09cb", "\u09cc", "ং", "্"]),
    script([...of("அஆஇஈஉஊஎஏஐஒஓஔ"), ...tamil], tamil, ["ா", "ி", "ீ", "ு", "ூ", "ெ", "ே", "ை", "\u0bca", "\u0bcb", "\u0bcc", "்"]),
    script(arabic, arabic, ["\u064e", "\u064f", "\u0650", "\u0651", "\u0652", "\u0651\u064e"]),
    () => script(persian, persian)() + (pick([0, 1]) ? `\u200c${script(persian, persian)()}` : ""),
    script(sinhala, sinhala, ["ා", "ි", "ී", "ු", "ූ", "ෙ", "\u0ddc", "්", "්\u200dර", "්\u200dය"]),
    script(hebrew, hebrew, ["\u05b0", "\u05b4", "\u05b5", "\u05b6", "\u05b7", "\u05b8", "\u05b9", "\u05bb", "\u05bc", "\u05c1", "\u05c2", "\u05bc\u05b8"]),
    script(of("思源黑体宋明朝游中文字型楷書\uf900\uf901\uf902"), of("思源黑体宋明朝游中文字型楷書\uf900\uf901\uf902")),
    script(of("かきくけこさしすせそたがぎぐアイウエオカキクガギ"), [...of("かきくけこさしすせそたがぎぐアイウエオカキクガギ"), "か\u3099", "カ\u3099"]),
    script(of("한글고딕명조바탕돋움굴림나눔"), of("한글고딕명조바탕돋움굴림나눔")),
  ];
  // Digits, with the iota subscript and an accent after them one time in two.
  const digits = () => Array.from({ length: some(1, 2) }, () => pick(of("0123456789"))).join("") + (pick([0, 1]) ? `\u0345${pick(["\u0301", "\u0300", "\u0342", "\u0308"])}` : "");
  const name = () => {
    const parts = Array.from({ length: some(1, 3) }, () => pick(SCRIPTS)());
    const digitsAt = pick([0, 1, 2]);
    if (digitsAt === 1) parts.push(digits());
    if (digitsAt === 2) parts[parts.length - 1] += digits();
    return parts.join(pick([" ", " ", "", "-"]));
  };
  const apart = [];
  const seen = { decomposed: 0, joined: 0, iotaAfterDigit: 0 };
  for (let at = 0; at < 3000; at++) {
    const written = name();
    const capitals = written.toUpperCase();
    const spellings = [written, capitals, written.toLowerCase()].flatMap((text) => [text, text.normalize("NFC"), text.normalize("NFD")]);
    const read = spellings.map(readable);
    const keys = new Set(read.map(k));
    const misread = spellings.filter((text, i) => read[i] !== text.normalize("NFC"));
    if (misread.length || keys.size !== 1) apart.push(`${JSON.stringify(written)}: misread ${JSON.stringify(misread)}, keys ${JSON.stringify([...keys])}`);
    if (at % 30 === 0) {
      const font = describeFont(interAs({ names: { 1: written.normalize("NFD"), 2: capitals.normalize("NFD"), 6: "Acme-Regular" } }));
      if (font.family !== written.normalize("NFC") || font.style !== capitals.normalize("NFC")) apart.push(`${JSON.stringify(written)}: read from a file as ${JSON.stringify(font.family)} and ${JSON.stringify(font.style)}`);
    }
    if (written.normalize("NFC") !== written.normalize("NFD")) seen.decomposed++;
    if (/[\u200c\u200d]/u.test(written)) seen.joined++;
    if (/[0-9]\u0345/u.test(written)) seen.iotaAfterDigit++;
  }
  assert.deepEqual(apart.slice(0, 5), [], `${apart.length} of 3000 names`);
  // The draw holds each part of the rule many times over.
  assert.ok(seen.decomposed > 1000 && seen.joined > 100 && seen.iotaAfterDigit > 100, JSON.stringify(seen));
});

test("refuses what is not a font", () => {
  assert.throws(() => describeFont(Buffer.from("<html>not found</html>")), /not a font file/);
  assert.throws(() => describeFont(Buffer.alloc(4)), /too short/);
});

test("a font file cut short is said to be cut short or broken, in plain words and not in Node's own about offsets, also a TrueType file cut after its directory, which the browser refuses too", () => {
  for (const font of [interAs(), fixture("inter-latin-400.woff"), fixture("inter-latin-400.woff2")]) {
    assert.throws(() => describeFont(font.subarray(0, 100)), { message: "cut short or broken: its tables run past its 100 bytes" });
  }
  const ttf = interAs();
  for (const share of [0.95, 0.5]) {
    const cut = ttf.subarray(0, Math.floor(ttf.length * share));
    assert.throws(() => describeFont(cut), { message: `cut short or broken: its tables run past its ${cut.length} bytes` }, `cut at ${share}`);
  }
});

test("a font file whose packed tables are garbled, as by a bad server or a mangled upload, is said to be cut short or broken, not in zlib's or brotli's own words", () => {
  // The first bytes of each packed table of the WOFF, and some of the
  // brotli stream of the WOFF2, written over.
  const woff = Buffer.from(fixture("inter-latin-400.woff"));
  for (let i = 0; i < woff.readUInt16BE(12); i++) {
    const entry = 44 + i * 20;
    if (woff.readUInt32BE(entry + 8) < woff.readUInt32BE(entry + 12)) woff.fill(0xff, woff.readUInt32BE(entry + 4), woff.readUInt32BE(entry + 4) + 8);
  }
  const woff2 = Buffer.from(fixture("inter-latin-400.woff2"));
  woff2.fill(0x55, woff2.length - 2000, woff2.length - 1940);
  for (const font of [woff, woff2]) assert.throws(() => describeFont(font), { message: "cut short or broken: its tables cannot be unpacked" });
});

test("a font file whose tables would unpack to more than any web font, or to more than its own directory says, is not unpacked past that, and the process's memory stays low", async () => {
  // Files of a few hundred bytes to a few hundred kilobytes: two whose
  // directory says their table is 256 MB, and two that say 200 KB and
  // hold 128 MB.
  const over = [woff2With(256 * 1024 * 1024, await packedZeros(1, true)), woffWith(256 * 1024 * 1024, await packedZeros(1, false))];
  const more = [woff2With(200 * 1024, await packedZeros(128, true)), woffWith(200 * 1024, await packedZeros(128, false))];
  assert.ok(more.every((font) => font.length < 200 * 1024), "each holds far more than it is long");
  const before = process.resourceUsage().maxRSS;
  for (const font of over) assert.throws(() => describeFont(font), { message: "its tables would unpack to 256 MB, more than the 64 MB easyfontkit reads of one font file" });
  for (const font of more) assert.throws(() => describeFont(font), { message: "broken: its tables unpack to more than its directory says" });
  // In kilobytes: what 128 MB unpacked would have added.
  const grew = process.resourceUsage().maxRSS - before;
  assert.ok(grew < 64 * 1024, `the process grew by ${grew} KB at its peak`);
});

test("a font file is unpacked once: what says which characters it has glyphs for comes from the reading of its names and measurements", () => {
  const counted = { brotliDecompressSync: 0, inflateSync: 0 };
  const own = { brotliDecompressSync: zlib.brotliDecompressSync, inflateSync: zlib.inflateSync };
  for (const name of Object.keys(counted)) {
    zlib[name] = (...args) => {
      counted[name]++;
      return own[name](...args);
    };
  }
  try {
    for (const name of ["inter-latin-400.woff2", "inter-latin-400.woff"]) {
      const font = Buffer.from(fixture(name));
      describeFont(font);
      const unpacked = counted.brotliDecompressSync + counted.inflateSync;
      assert.ok(unpacked > 0, name);
      assert.equal(glyphsOf(font)("A".codePointAt(0)), true, name);
      assert.equal(counted.brotliDecompressSync + counted.inflateSync, unpacked, `${name}: not unpacked again`);
    }
  } finally {
    Object.assign(zlib, own);
  }
});

test("a font file whose cmap unpacks to more than the file itself is read, but its cmap is not kept for the glyph check, so many such files, as a page could serve, leave the process's memory as it was", async () => {
  // A cmap with one subtable, of format 4, which maps no character, then
  // 24 MB of zeros, in a WOFF2 file of a few kilobytes.
  const cmap = Buffer.alloc(36);
  cmap.writeUInt16BE(1, 2);
  cmap.writeUInt16BE(3, 4);
  cmap.writeUInt16BE(1, 6);
  cmap.writeUInt32BE(12, 8);
  for (const [at, value] of [[12, 4], [14, 24], [18, 2], [20, 2], [26, 0xffff], [30, 0xffff], [32, 1]]) cmap.writeUInt16BE(value, at);
  const font = woff2With(cmap.length + 24 * 1024 * 1024, await packedZeros(24, true, cmap), 0);
  assert.ok(font.length < 64 * 1024, `${font.length} bytes`);
  require("node:v8").setFlagsFromString("--expose-gc");
  const collect = require("node:vm").runInNewContext("gc");
  // What every buffer no longer held leaves, once V8 has swept them, which
  // it does a moment after it collects them.
  const held = async () => {
    for (let i = 0; i < 3; i++) {
      collect();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return process.memoryUsage().arrayBuffers;
  };
  const before = await held();
  // Kept, as the kit keeps the files a page loaded until the run ends.
  const kept = [];
  for (let i = 0; i < 8; i++) {
    const copy = Buffer.from(font);
    assert.equal(describeFont(copy).format, "woff2");
    assert.equal(glyphsOf(copy), null, "nothing to look up");
    kept.push(copy);
  }
  const grew = (await held()) - before;
  assert.ok(grew < 16 * 1024 * 1024, `${kept.length} files hold ${Math.round(grew / 1024 / 1024)} MB`);
});

test("a font file's cmap says which characters it has glyphs for", () => {
  for (const font of [fixture("inter-latin-400.woff2"), fixture("inter-latin-400.woff"), interAs()]) {
    const has = glyphsOf(font);
    assert.deepEqual([..."Ag é"].map((c) => has(c.codePointAt(0))), [true, true, true, true]);
    assert.deepEqual([..."日本🌱"].map((c) => has(c.codePointAt(0))), [false, false, false]);
  }
  assert.equal(glyphsOf(Buffer.from("<html>not found</html>")), null);
});

test("a font file's name table costs a run a moment and little memory however many records it has, as a page can serve one of 65535 records that each point at the same 64 KB in a file of a few kilobytes: only the names easyfontkit reads are decoded, a few times each at most, each kept to its first 2000 characters, and of the names Chrome can name a face by, 200 at most", () => {
  const result = measured(`
// 65535 records, each with a name ID of its own or all with ID 1 (the
// family), whose strings start where the records do, 64 KB long or 100
// bytes long at offsets of their own.
function names(count, { id, length, step = 0 }) {
  const table = Buffer.alloc(6 + count * 12);
  table.writeUInt16BE(count, 2);
  table.writeUInt16BE(6, 4);
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    table.writeUInt16BE(3, at);
    table.writeUInt16BE(1, at + 2);
    table.writeUInt16BE(0x409, at + 4);
    table.writeUInt16BE(id === undefined ? i : id, at + 6);
    table.writeUInt16BE(length, at + 8);
    table.writeUInt16BE((i * step) % 60000, at + 10);
  }
  return table;
}
const fonts = [interAs({ name: names(65535, { length: 65534 }) }), interAs({ name: names(65535, { id: 1, length: 100, step: 7 }) })];
const out = [];
for (const font of fonts) {
  global.gc && global.gc();
  const before = process.memoryUsage().heapUsed;
  const started = Date.now();
  const read = describeFont(font);
  out.push({ ms: Date.now() - started, heap: process.memoryUsage().heapUsed - before, names: read.names.length, license: read.license.length, copyright: read.copyright.length, kept: read });
}
console.log(JSON.stringify(out.map(({ kept, ...rest }) => rest)));
`);
  for (const [i, { ms, heap, names, license, copyright }] of result.entries()) {
    assert.ok(ms < 5_000, `font ${i}: ${ms} ms`);
    assert.ok(heap < 32 * 1024 * 1024, `font ${i}: the heap grew by ${Math.round(heap / 1024 / 1024)} MB`);
    assert.ok(names <= 200, `font ${i}: ${names} names kept`);
    assert.ok(license <= 2000 && copyright <= 2000, `font ${i}: a license of ${license} and a copyright of ${copyright} characters`);
  }
  assert.ok(result[0].license > 1000, "a long name keeps its first 2000 characters");
});

test("a character is looked up in a cmap by halves, as the browser looks it up, in a format 12 and a format 4 subtable alike, so text in tens of thousands of characters looked up in a cmap of hundreds of thousands of groups takes a moment", () => {
  // Format 12, against a lookup that walks every group.
  const groups = 1000;
  const twelve = glyphsOf(interAs({ cmap: cmap12(groups, (i) => 3 * i + 1) }));
  for (let code = 0; code < 3 * groups + 10; code++) assert.equal(twelve(code), code % 3 === 1 && code < 3 * groups, `U+${code.toString(16)}`);
  // Format 4: four segments, by idDelta and by idRangeOffset, and the last
  // one, at U+FFFF, which the format asks for.
  const segments = [
    [0x41, 0x46, 0, 0],
    [0x61, 0x63, 10, 0],
    [0x4e00, 0x4e02, 0, 1],
    [0xffff, 0xffff, 1, 0],
  ];
  const n = segments.length;
  const four = Buffer.alloc(12 + 16 + n * 8 + 6);
  four.writeUInt16BE(1, 2);
  four.writeUInt16BE(3, 4);
  four.writeUInt16BE(1, 6);
  four.writeUInt32BE(12, 8);
  const t = 12;
  four.writeUInt16BE(4, t);
  four.writeUInt16BE(16 + n * 8 + 6, t + 2);
  four.writeUInt16BE(n * 2, t + 6);
  segments.forEach(([start, end, delta, ranged], s) => {
    four.writeUInt16BE(end, t + 14 + s * 2);
    four.writeUInt16BE(start, t + 16 + n * 2 + s * 2);
    four.writeInt16BE(delta, t + 16 + n * 4 + s * 2);
    // The third segment's glyphs come from the array after the offsets:
    // 7, 0 (none) and 9.
    if (ranged) four.writeUInt16BE((n - s) * 2, t + 16 + n * 6 + s * 2);
  });
  [7, 0, 9].forEach((glyph, k) => four.writeUInt16BE(glyph, t + 16 + n * 8 + k * 2));
  const has = glyphsOf(interAs({ cmap: four }));
  const expect = { 0x40: false, 0x41: true, 0x46: true, 0x47: false, 0x60: false, 0x61: true, 0x63: true, 0x64: false, 0x4e00: true, 0x4e01: false, 0x4e02: true, 0x4e03: false, 0xfffe: false, 0x10000: false };
  for (const [code, glyph] of Object.entries(expect)) assert.equal(has(Number(code)), glyph, `U+${Number(code).toString(16)}`);
  // 350000 groups, and 20000 characters looked up in them.
  const { ms, found } = measured(`
const has = glyphsOf(interAs({ cmap: cmap12(350000) }));
const started = Date.now();
let found = 0;
for (let i = 0; i < 20000; i++) if (has(0x4e00 + i)) found++;
console.log(JSON.stringify({ ms: Date.now() - started, found }));
`);
  assert.equal(found, 10000);
  assert.ok(ms < 5_000, `${ms} ms`);
});

test("a variable font's axes are read up to 64, as no font has more than a few tens and a page could serve one whose fvar names 65535", () => {
  const count = 65535;
  const fvar = Buffer.alloc(16 + count * 20);
  fvar.writeUInt16BE(1, 0);
  fvar.writeUInt16BE(16, 4);
  fvar.writeUInt16BE(2, 6);
  fvar.writeUInt16BE(count, 8);
  fvar.writeUInt16BE(20, 10);
  for (let i = 0; i < count; i++) fvar.write("wght", 16 + i * 20, "latin1");
  // Inter's latin file has no fvar of its own.
  const axes = describeFont(interAs({ fvar })).axes;
  assert.equal(axes.length, 64);
  assert.deepEqual(axes[0], { tag: "wght", min: 0, default: 0, max: 0 });
});
