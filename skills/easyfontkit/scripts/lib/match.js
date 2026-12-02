"use strict";

// The closest free fonts to one that is not free. Well-known paid fonts
// have hand-picked matches (data/lookalikes.json). Any other font is
// matched on its proportions against every free text font on Fontsource
// (data/fonts.json): x-height, cap height and the width of its lowercase,
// within the same kind of font (sans, serif or monospace). The index also
// says whether a family is itself free, and under which license.

const INDEX = require("../data/fonts.json");
const LOOKALIKES = require("../data/lookalikes.json");

const FONTS = INDEX.fonts.map((row) => Object.fromEntries(INDEX.fields.map((field, i) => [field, row[i]])));
const BY_ID = new Map(FONTS.map((font) => [font.id, font]));

// Words a file or a style sheet adds to a family's name: its weight, its
// style, or that it is the variable or web version.
const EXTRA = new Set([
  "vf", "var", "variable", "web", "webfont", "wf", "regular", "normal", "book", "roman", "italic", "oblique",
  "thin", "hairline", "extralight", "ultralight", "light", "medium", "semibold", "demibold", "bold", "extrabold",
  "ultrabold", "black", "heavy", "extrablack", "ultrablack", "semi", "demi", "extra", "ultra",
  // Klim and other German foundries name their weights in German.
  "extraleicht", "leicht", "buch", "kraftig", "kräftig", "halbfett", "dreiviertelfett", "fett", "extrafett", "kursiv",
]);

// A name in words. One written without spaces ("SFMono-Regular",
// "InterVariable") is split where its capitals start a word, each capital
// looked at once, so a name of a long run of capitals, which a page can
// give, costs a moment.
function words(name) {
  let text = String(name || "").trim().replace(/^(['"])(.*)\1$/, "$2");
  if (!/\s/.test(text)) text = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ");
  return text.split(/[\s_\-.,]+/).filter(Boolean);
}

// A name as a key, so that one family written in other ways is found as
// one: its letters, marks and digits in lower case, without its spaces and
// punctuation. The accents of a Latin letter go, as people write a Latin
// name with them and without ("Café" and "Cafe" are one key). Those of a
// Greek letter go too, as a Greek name in capitals is written without the
// accents and breathings it has in lower case: "Ελληνικά" and "ΕΛΛΗΝΙΚΑ"
// are one key, ελληνικα, and one family. In other scripts a mark is part of
// the letter and stays: か and が, กิน and กัน, и and й are different names.
// Letters and digits of every script are kept, where only a to z and 0 to 9
// were, which gave every name written in another script, 思源黑体 and 思源宋体
// alike, the empty key, so that all such families were one. The key ends
// composed, as people write the name (Hangul as syllables), so a name
// written composed or decomposed has one key. None of the 2157 keys of the
// catalog below changes with it. A name all in ASCII, as most are, takes a
// shorter way to the same key: a page can give a stack of tens of thousands
// of names, each looked up.
// Every letter has the key of its capitals and of its small form. Lower
// case alone does not give that for a few letters, which a key writes as
// Unicode's case folding does (CaseFolding.txt). The final sigma ς is σ, as
// lower case writes Σ as ς only at the end of a word: with lower case alone
// "ΟΔΟΣ ΣΑΝΣ" and "Οδος Σανς" would be keyed οδοσσανς and οδοςσανς. The
// iota subscript is ι, written so before the marks go, as capitals write it
// as a letter: ᾠδή is ὨΙΔΉ in capitals, and the two would be keyed ωδη and
// ωιδη. ß is ss, as capitals write it SS: "Weiß Antiqua" and "WEISS
// ANTIQUA" would be keyed weißantiqua and weissantiqua. The Old Cyrillic
// forms ᲀ to ᲈ are the letters their capitals are: ᲀ, the rounded ve, is в,
// as its capital is В. The dotless ı is i, which case folding leaves as it
// is, as its capital is I and İ loses its dot as a mark after a Latin
// letter: "Kırmızı Sans" and "KIRMIZI SANS" would be keyed kırmızısans and
// kirmizisans, each such pair two families. With these, every letter of
// Unicode 17, which Node 22.22.1 has, has the key of its capitals and of its
// small form. 0.1.6, which kept a to z and 0 to 9 only, keyed "Weiß Antiqua"
// weiantiqua and "Kırmızı Sans" krmzsans, each a family apart from its
// capitals, and gave the Greek names the empty key.
// A spacing accent, as ´ written for an apostrophe in "Acme´s Sans", comes
// apart into a space and a mark: once the space has gone, the mark stands
// after a Latin letter and goes too, so the name is keyed acmessans, as
// "Acme's Sans" is. A key that took a mark away only where it stood after
// the letter from the start would key it acméssans; 0.1.6, which kept a to
// z and 0 to 9 only, keyed it acmessans. A mark that comes to stand after a
// Greek letter that way goes too, so a key keyed again keeps itself.
// The marks after a digit 0 to 9 go as those after a Latin letter do, also
// after a digit NFKD writes so, as ¹ or １. NFKD puts U+0301 before the iota
// subscript U+0345, so a key that kept the marks after a digit would key
// "Acme1" with U+0345 and U+0301 after it acme1, U+0301 and ι, the accent
// standing after the 1, while the capitals write the iota as Ι, after which
// the accent goes, and would be keyed acme1ι: two families. 0.1.6 keyed both
// acme1. A digit of another script, as ١ or ३, keeps its marks, as the
// letters of its script keep theirs.
// The marks go once before the lower case and the folds as well: a mark
// after a symbol of the Greek script, as U+0301 after the lower numeral sign
// ͵ (U+0375), goes with the symbol, where it would come to stand after the
// letter before the symbol once the symbol has gone, and stay there after a
// letter of another script: ж͵́ is keyed ж, not ж́. After a letter, the
// second pass drops the same marks.
const ACCENTED = /([\p{Script=Latin}\p{Script=Greek}0-9])\p{M}+/gu;
const FOLDED = new Map([
  ["ß", "ss"],
  ["ς", "σ"],
  ["ı", "i"],
  ["ᲀ", "в"],
  ["ᲁ", "д"],
  ["ᲂ", "о"],
  ["ᲃ", "с"],
  ["ᲄ", "т"],
  ["ᲅ", "т"],
  ["ᲆ", "ъ"],
  ["ᲇ", "ѣ"],
  ["ᲈ", "ꙋ"],
]);
const FOLDS = new RegExp(`[${[...FOLDED.keys()].join("")}]`, "g");
const key = (parts) => {
  const text = parts.join("");
  if (/^[\x00-\x7f]*$/.test(text)) return text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return text
    .normalize("NFKD")
    .replace(/\u0345/g, "ι")
    .replace(ACCENTED, "$1")
    .toLowerCase()
    .replace(FOLDS, (letter) => FOLDED.get(letter))
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "")
    .replace(ACCENTED, "$1")
    .normalize("NFC");
};

// Optical sizes ("Google Sans 18pt") go too.
function strip(parts) {
  const out = [...parts];
  while (out.length > 1 && (EXTRA.has(out[out.length - 1].toLowerCase()) || /^\d+pt$/i.test(out[out.length - 1]))) out.pop();
  return out;
}

const BY_KEY = new Map(FONTS.map((font) => [key(words(font.family)), font]));
const CURATED = new Map(LOOKALIKES.fonts.flatMap((entry) => entry.names.map((name) => [key(words(name)), entry])));

// The Fontsource family a name stands for: as written ("Archivo Black" is a
// family of its own), else without its weight and version words ("Inter
// Medium" and "Inter Variable" are Inter).
function lookup(name) {
  const parts = words(name);
  if (!parts.length) return null;
  return BY_KEY.get(key(parts)) || BY_KEY.get(key(strip(parts))) || null;
}

// The hand-picked entry for a name: as written, else without the words a
// file adds, dropped one at a time from the end ("Times New Roman Bold" is
// Times New Roman, "Gotham Book" is Gotham, "Arial Black" is Arial).
function curated(name) {
  const parts = words(name);
  for (let n = parts.length; n > 0; n--) {
    const entry = CURATED.get(key(parts.slice(0, n)));
    if (entry) return entry;
    const last = parts[n - 1];
    if (n === 1 || !(EXTRA.has(last.toLowerCase()) || /^\d+pt$/i.test(last))) break;
  }
  return null;
}

// Cuts that are a design of their own under a family's name: Arial Black is
// not Arial drawn heavier, nor Arial Narrow Arial drawn narrower, and
// neither keeps Arial's widths or its line breaks. A name is such a cut when
// a word after its first is a heavy weight or another width.
const HEAVY = new Set(["black", "heavy", "extrablack", "ultrablack"]);
const WIDTH = /^(semi|extra|ultra)?(narrow|condensed|compressed|extended|expanded)$/;
const ownWidths = (name) => words(name).slice(1).some((word) => HEAVY.has(word.toLowerCase()) || WIDTH.test(word.toLowerCase()));

// An entry without the free fonts that keep its family's widths, the ones
// its metric list names, and with the reason for the others: null when it
// has no others.
function withoutMetric(entry) {
  const metric = new Set(entry.metric || []);
  if (!metric.size) return entry;
  const free = entry.free.filter((id) => !metric.has(id));
  return free.length ? { ...entry, free, basis: entry.basisWithoutMetric } : null;
}

// A family's name as people write it: Fontsource's own spelling when it
// lists the family, else without the words a file adds ("Söhne VF" is
// Söhne, "Lyon Text Web" is Lyon Text). With keepCut, a heavy weight and
// the words before it stay, for a font on the visitor's computer: Arial-Black
// is Arial Black, a design of its own, not Arial drawn heavier.
function cleanName(name, { keepCut = false } = {}) {
  const listed = lookup(name);
  if (listed) return listed.family;
  const parts = strip(words(name));
  if (keepCut) {
    const all = words(name);
    const heavy = all.findLastIndex((word, i) => i > 0 && HEAVY.has(word.toLowerCase()));
    if (heavy >= parts.length) return all.slice(0, heavy + 1).join(" ");
  }
  return parts.join(" ");
}

// The words of a style name that are not a weight or a slant: "Grid" in
// Geist Pixel Grid, "Condensed" in "Condensed Bold". Empty for "Bold Italic".
const styleWords = (style) => words(style).filter((word) => !EXTRA.has(word.toLowerCase()) && !/^\d+pt$/i.test(word));

const KIND = { sans: "sans serif", serif: "serif", mono: "monospaced" };
const DEFAULTS = { sans: "inter", serif: "source-serif-4", mono: "jetbrains-mono" };
const MEASURES = [
  ["xHeight", 3, "x-height"],
  ["capHeight", 1.5, "cap height"],
  ["lowercaseWidth", 2.5, "lowercase width"],
];

function described(font, basis) {
  return {
    id: font.id,
    family: font.family,
    from: font.type === "g" ? "Google Fonts" : "Fontsource",
    license: font.license,
    weights: String(font.weights || "")
      .split(",")
      .map(Number)
      .filter(Boolean),
    basis,
  };
}

// A free family of the index by its id, as freeMatches gives one, or null.
const indexed = (id, basis = "") => (BY_ID.has(id) ? described(BY_ID.get(id), basis) : null);

const round = (n) => Math.round(n * 100) / 100;

// Families made for one use are poor stand-ins for a text face: small caps,
// condensed or decorative cuts, and the Latin side of a font made for
// another script (filtered by the index's script field).
const NOT_TEXT = /\b(SC|Unjoined|Expanded|Condensed|Narrow|Wide|Stencil|Outline|Shadow|Inline|Caption|Hairline|Math|Symbols|Icons?|Emoji)\b/;
// Among fonts of near the same proportions, the well-made, well-known ones
// come first: Google Fonts' popularity rank weighs in, gently. A family with
// one or two weights is kept, after the fuller ones.
// Google files some slab serifs as plain serifs: the ones named so, and a
// few well-known ones that are not.
const isSlab = (font) => Boolean(font.slab) || /\b(Slab|Bitter|Crete Round|Kreon)\b/i.test(font.family);
const PREFER = 0.006;
const UNRANKED = 3000;
const FEW_WEIGHTS = 0.005;

// metrics: { xHeight, capHeight, lowercaseWidth }, each a share of the em,
// as sfnt.describeFont reads them. names: every name the font goes by (its
// family, its CSS names), tried in order on the hand-picked list; or stacks,
// the CSS font stacks a font on the visitor's computer is asked for by, one
// for each role. stack: the names are CSS font stacks, so a free family one
// names (a site asking for Inter where Inter is not installed) is the match
// itself. slab: the font is a slab serif itself; slab serifs are matched
// only then.
function freeMatches({ names = [], stacks = [names], category = "sans", metrics = null, count = 3, stack = false, slab = false } = {}) {
  const kind = DEFAULTS[category] ? category : "sans";
  // A free font that keeps a family's widths holds for the family's own
  // weights only: not for a cut drawn to other widths, nor for the names
  // after one in a stack, which are its fallbacks. In "Arial Black", Arial
  // or "Arial Black", Helvetica, no name gets Arimo. Another role's stack
  // follows no cut, so it starts again.
  for (const list of stacks) {
    let cut = false;
    for (const name of list) {
      cut = cut || ownWidths(name);
      const found = curated(name);
      const entry = found && cut ? withoutMetric(found) : found;
      if (entry) return entry.free.map((id) => BY_ID.get(id)).filter(Boolean).map((font) => described(font, entry.basis));
      const listed = stack ? lookup(name) : null;
      if (listed) return [described(listed, "the site's font stack names it, and it is free")];
    }
  }
  const m = metrics || {};
  const have = MEASURES.filter(([field]) => typeof m[field] === "number" && m[field] > 0);
  if (have.length >= 2) {
    const total = have.reduce((sum, [, weight]) => sum + weight, 0);
    const scored = FONTS.filter(
      (font) =>
        font.category === kind &&
        !font.script &&
        !font.display &&
        isSlab(font) === slab &&
        !NOT_TEXT.test(font.family) &&
        have.every(([field]) => typeof font[field] === "number"),
    )
      .map((font) => {
        const spread = Math.sqrt(have.reduce((sum, [field, weight]) => sum + weight * (font[field] - m[field]) ** 2, 0) / total);
        return { font, score: spread + PREFER * Math.log10(font.popularity || UNRANKED) + (String(font.weights || "").split(",").length < 3 ? FEW_WEIGHTS : 0) };
      })
      // Of fonts as near, by id as text: the index is sorted so, and some
      // fonts in it share every measure and their popularity.
      .sort((a, b) => a.score - b.score || (a.font.id < b.font.id ? -1 : a.font.id > b.font.id ? 1 : 0))
      .slice(0, count);
    return scored.map(({ font }) =>
      described(font, `close in proportions: ${have.map(([field, , label]) => `${label} ${round(font[field])} against ${round(m[field])}`).join(", ")}`),
    );
  }
  return [described(BY_ID.get(DEFAULTS[kind]), `a plain free ${KIND[kind]} font; this one could not be measured`)];
}

module.exports = { freeMatches, indexed, lookup, cleanName, styleWords, words, key, FONTS };
