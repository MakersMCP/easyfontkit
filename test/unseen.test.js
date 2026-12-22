"use strict";

// The kit's unseen.js: what stays of the characters no screen shows, and what
// goes. The test is the same in every kit, as that file is: a change to one is a
// change to all.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "unseen.js")).find((file) => fs.existsSync(file));
const { UNSHOWN, SOMEWHERE, UNSEEN, unneeded, withoutHidden, IN_PAGE } = require(LIB);

const flag = (letters) => `\u{1f3f4}${[...letters].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("")}\u{e007f}`;
const KEPT = [
  "caf\u00e9 \u65e5\u672c\u8a9e \u0e44\u0e1b plain",
  // Persian "I want", Hindi's kssa apart, a family, a heart, two keycaps.
  "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
  "\u0915\u094d\u200d\u0937",
  "The family \u{1f468}\u200d\u{1f469}\u200d\u{1f467} is here \u2764\ufe0f \u2764\ufe0e 1\ufe0f\u20e3 #\ufe0e\u20e3",
  // Persian: "20 years old", "Thursday", "PDFs", "books" in quotes, and an
  // abbreviation whose letter keeps its joined form.
  "\u06f2\u06f0\u200c\u0633\u0627\u0644\u0647",
  "\u06f5\u200c\u0634\u0646\u0628\u0647",
  "PDF\u200c\u0647\u0627",
  "\u00ab\u06a9\u062a\u0627\u0628\u00bb\u200c\u0647\u0627",
  "\u0647\u200d.\u0634",
  // The same letter with its vowel sign, and a letter of Syriac with the two
  // dots it shares with an "a" of German.
  "\u0647\u064f\u200d. \u0710\u0308\u200c.",
  // A flag, a person at a computer and a heart on fire, and the three flags
  // that tags spell.
  "\u{1f3f3}\ufe0f\u200d\u{1f308} \u{1f9d1}\u{1f3fd}\u200d\u{1f4bb} \u2764\ufe0f\u200d\u{1f525}",
  `${flag("gbeng")} ${flag("gbsct")}${flag("gbwls")}`,
  // The ideographs of names, by a standardized and by a registered selector,
  // the last of each among them.
  "\u8fbb\u{e0100}\u3055\u3093 \u845b\u{e0101} \u90a3\u{e011f} \u6d77\ufe00 \u6d77\ufe02",
  // Mongolian's vowel separator, after a letter and after its selector.
  "\u1820\u180e\u1820 \u182d\u180b\u180e\u1820 \u182d\u180f",
  // Where a mark of Chinese and Japanese stands in its square, and a letter of
  // Myanmar with its dotted form.
  "\u3001\ufe00\u3002\ufe01\uff01\ufe00 \u1000\ufe00",
  // Joined letters of Rohingya and Yezidi, and the points of Hebrew and Arabic
  // that a grapheme joiner keeps in their order.
  "\u{10d00}\u200c\u{10d01} \u{10e80}\u200d\u{10e81}",
  "\u05d9\u05b0\u05e8\u05d5\u05bc\u05e9\u05c1\u05b8\u05dc\u05b7\u034f\u05b4\u05dd \u0628\u064e\u034f\u0651",
];
const GONE = [
  // The soft hyphen, the zero width space, the Hangul fillers, the word joiner,
  // the direction marks, embeddings, overrides and isolates, the annotation
  // characters and the controls of hieroglyphs.
  ["in\u00advis\u200bi\u3164b\uffa0l\u2060e", "invisible"],
  ["\u202eabc\u202c \u2066d\u2069\u200e\u200f\u061c", "abc d"],
  ["\ufff9a\ufffab\ufffbc \u{13430}\u{1343f}d", "abc d"],
  // A byte order mark as a space.
  ["one\ufefftwo", "one two"],
  // Tags that spell ASCII, with and without a flag before them.
  [`Hi\u{e0053}\u{e0061}\u{e0079}`, "Hi"],
  [`${flag("gbx")}${flag("usca")}`, "\u{1f3f4}\u{1f3f4}"],
  // Two joiners, and any beside letters that need none, in Cyrillic, Greek or
  // Latin, or by a letter no screen shows: 112 of them spelled a sentence.
  ["\u0645\u06cc\u200c\u200d\u200c\u062e", "\u0645\u06cc\u200c\u062e"],
  ["\u043f\u0440\u0438\u200c\u0432\u200d\u0435\u0442", "\u043f\u0440\u0438\u0432\u0435\u0442"],
  ["\u03b1\u200d\u03b2 \u00e9\u200da 1\u200c2", "\u03b1\u03b2 \u00e9a 12"],
  ["ta\u3164\u200dke\u17b4\u200c", "take"],
  // Nor beside what Latin, Greek or Chinese only shares with a script that
  // needs one: the dots of an "a" and the tilde of an "n" as characters of
  // their own, a macron below, the narrow space of French, an apostrophe letter
  // and the Japanese comma.
  ["a\u0308\u200cn\u0303\u200d e\u0331\u200d \u03b1\u0304\u200c", "a\u0308n\u0303 e\u0331 \u03b1\u0304"],
  ["Oui\u202f\u200c! k\u02bc\u200do \u4e00\u3001\u200d\u4e8c\u3002\u200c", "Oui\u202f! k\u02bco \u4e00\u3001\u4e8c\u3002"],
  ["don\u2019\ufe00t say \u201cso\u201d\ufe01", "don\u2019t say \u201cso\u201d"],
  ["\u{1f468}\u200d", "\u{1f468}"],
  // A selector where it changes nothing: after a letter, a digit with no keycap,
  // kana, a second one, and after an ideograph one that no registered sequence
  // has, any of which spelled a letter there.
  ["5\ufe0f a\ufe00 \u3042\ufe00", "5 a \u3042"],
  ["\u2764\ufe0f\ufe0e\ufe0f!", "\u2764\ufe0f!"],
  ["\u6d77\ufe00\ufe00 \u6d77\ufe03 \u6d77\ufe0f \u90a3\u{e0120} \u90a3\u{e01ef}", "\u6d77\ufe00 \u6d77 \u6d77 \u90a3 \u90a3"],
  // Mongolian's signs in Latin and before its letters.
  ["a\u180b b\u180e \u180e\u1820\u180c\u180d", "a b \u1820\u180c"],
  // A grapheme joiner anywhere else, two at a time among them.
  ["a\u034fb \u05d0\u034f\u05d1 \u05d3\u05b7\u034f\u034f\u05b4 e\u0301\u034f\u0302", "ab \u05d0\u05d1 \u05d3\u05b7\u05b4 e\u0301\u0302"],
  // A text that starts with a selector or a joiner has nothing it belongs to.
  ["\ufe0f and \u200d", " and "],
];

test("a character no screen shows stays where a language or an emoji needs it, one at a time", () => {
  for (const text of KEPT) assert.equal(withoutHidden(text), text, JSON.stringify(text));
});

test("it goes anywhere else, so that no row of them spells words nobody sees", () => {
  for (const [text, left] of GONE) assert.equal(withoutHidden(text), left, JSON.stringify(text));
  assert.equal(withoutHidden(undefined), "undefined");
  assert.equal(withoutHidden(12), "12");
});

test("every one of the characters no screen shows goes from between two letters of English, and behind an ideograph all but those of registered sequences", () => {
  const any = new RegExp(`[${UNSHOWN}]`, "u");
  const left = [];
  let all = 0;
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = String.fromCodePoint(code);
    if (!any.test(c)) continue;
    all++;
    assert.equal(withoutHidden(`a${c}b`), code === 0xfeff ? "a b" : "ab", code.toString(16));
    if (withoutHidden(`\u4e00${c}b`) !== "\u4e00b") left.push(code);
  }
  assert.ok(all > 4000, `${all}`);
  assert.deepEqual(left, [0xfe00, 0xfe01, 0xfe02, 0xfeff, ...Array.from({ length: 32 }, (_, i) => 0xe0100 + i)]);
});

test("a text cleaned twice is the text cleaned once, whatever stands beside what", () => {
  const parts = ["\u200c", "\u200d", "\u034f", "\ufe00", "\ufe0e", "\ufe0f", "\u{e0100}", "\u{e01ef}", "\u180b", "\u180e", "\u200b", "\u3164", "\u{e0067}", "\u{e0062}", "\u{e007f}", "\ufeff", "\u200e",
    "a", "1", "\u20e3", " ", "\u0301", "\u0308", "\u0645", "\u064e", "\u05d0", "\u05b7", "\u0915", "\u094d", "\u1820", "\u182d", "\u4e00", "\u3001", "\u2764", "\u{1f468}", "\u{1f3fd}", "\u{1f3f4}", "\u1000", "\u0710"];
  let seed = 7;
  const next = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  for (let n = 0; n < 60000; n++) {
    const text = Array.from({ length: 2 + next(9) }, () => parts[next(parts.length)]).join("");
    const once = withoutHidden(text);
    assert.equal(withoutHidden(once), once, JSON.stringify(text));
  }
});

test("a kit's own class of characters and its own exception go by the same rule", () => {
  const controls = unneeded(String.raw`\x00-\x1f\x7f-\x9f\u2028\u2029${UNSHOWN}`);
  assert.equal("\u0645\u06cc\u200c\u062e a\u200cb\u001b[2J\n\u{1f468}\u200d\u{1f469}".replace(controls, "?"), "\u0645\u06cc\u200c\u062e a?b?[2J?\u{1f468}\u200d\u{1f469}");
  // As a zero width space between two letters of Thai or Khmer.
  const thai = unneeded(UNSHOWN, String.raw`(?<=\p{Script=Thai})\u200b(?=\p{Script=Thai})`);
  assert.equal("\u0e01\u200b\u0e02 a\u200bb".replace(thai, "?"), "\u0e01\u200b\u0e02 a?b");
  assert.equal("\u0e01\u200b\u0e02 a\u200bb".replace(UNSEEN, "?"), "\u0e01?\u0e02 a?b");
  // Of a row of joiners before a letter that needs one, each is told.
  assert.equal("a\u200c\u0647 a\u200c\u200d\u200c\u0647".replace(UNSEEN, "?"), "a\u200c\u0647 a???\u0647");
  // Those that are needed somewhere are all that MADE_FOR lets through.
  assert.ok(KEPT.join("").match(new RegExp(`[${UNSHOWN}]`, "gu")).every((c) => new RegExp(`[${SOMEWHERE}]`, "u").test(c)));
});

test("the expression for a page does the same", () => {
  const inPage = (0, eval)(IN_PAGE);
  for (const text of [...KEPT, ...GONE.flat()]) assert.equal(inPage(text), withoutHidden(text), JSON.stringify(text));
});

test("a megabyte of any of them is read in time that grows with its length alone", () => {
  for (const unit of ["\u200c", "\ufe0f", "\u034f", "\u05b7\u034f", "\u200f", "\u05d0\u200f\u200e", "\u{e0041}", "\u{1f3f4}\u{e0067}", "a\u200d", "\u2764\ufe0f\u200d", "\u4e00\u{e0100}", "\u182d\u180b\u180e"]) {
    const text = `\u05d0${unit.repeat(Math.floor(1048576 / unit.length))}`;
    // One of three reads, as a busy machine can hold any one of them.
    const took = [];
    while (took.length < 3 && !took.some((ms) => ms < 2000)) {
      const from = performance.now();
      withoutHidden(text);
      took.push(performance.now() - from);
    }
    assert.ok(took.some((ms) => ms < 2000), `${JSON.stringify(unit)}: ${took.map(Math.round).join(", ")} ms`);
  }
});
