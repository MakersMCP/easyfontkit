"use strict";

// Text from outside, as the kit prints it and writes it: a page's font names
// and addresses, a font file's own names, license text and addresses, a
// page's title, the user's folder. A control character can clear a
// terminal, set its title, write to its clipboard or hide lines, and a
// character that turns text around or does not show can hide words from a
// person who reads the kit while an assistant reads them (kit lessons
// 3.18), so none reaches the terminal, the JSON, FONTS.md or fonts.css as it
// is: each is escaped by that format's own rules, or left out where the
// format has no escape for it. withoutHidden, md, mdAddress and mdLine are
// easybrandkit 0.4.5's lib/text.js, but for the character references md
// keeps as text here.

// C0 and C1 controls, but for the line break.
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g;

// Text with its control characters out and its line breaks kept: what the
// kit prints, the user's own paths and names among it, as they were given.
const noControls = (text) => String(text === undefined || text === null ? "" : text).replace(CONTROLS, " ");

// Where a zero width joiner or non joiner (U+200D, U+200C) is needed, as the
// lookarounds of a pattern. Anywhere else one shows nothing, and a row of
// them can spell words no screen shows. The scripts written from right to
// left, those of India and South East Asia and Mongolian need one beside a
// letter, a mark or a digit of theirs, on either side, as Persian parts a
// word after a digit or a Latin name too, and an emoji needs the joiner
// between two of its parts. A mark or a sign that such a script shares with
// Latin, Greek, Cyrillic or Chinese, as the diaeresis of an ä written as two
// characters, needs none, and neither does a letter no screen shows.
const scripts = (names) => names.map((name) => `\\p{Script_Extensions=${name}}`).join("");
const JOINING = scripts(["Arabic", "Hebrew", "Syriac", "Thaana", "Nko", "Adlam", "Mandaic", "Mongolian", "Phags_Pa", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Tibetan", "Myanmar", "Khmer", "Balinese", "Javanese", "Chakma", "Meetei_Mayek", "Newa", "Tirhuta"]);
const NEEDS_JOINER = String.raw`(?![\ufff9-\ufffb\u{13430}-\u{1343f}\p{Default_Ignorable_Code_Point}${scripts(["Latin", "Greek", "Cyrillic", "Han"])}])[${JOINING}]`;
const JOINS = [
  String.raw`(?<=${NEEDS_JOINER})[\u200c\u200d]`,
  String.raw`(?<![\u200c\u200d])[\u200c\u200d](?=${NEEDS_JOINER})`,
  String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d(?=\p{Extended_Pictographic})`,
].join("|");
const UNNEEDED_JOINER = new RegExp(`(?=[\\u200c\\u200d])(?!${JOINS})[\\u200c\\u200d]`, "gu");

// Text a site wrote without the characters that do not show, which can hide
// words from a person who reads the kit while an agent reads them, or turn
// the words around. A byte order mark is a space, as between two words.
// Unicode tags spell ASCII no screen shows, so they go, but for the tag
// sequences of the flags of England, Scotland and Wales. Every other default
// ignorable character goes too (as the soft hyphen, the Hangul fillers, the
// zero width space, the marks, embeddings, overrides and isolates of bidi
// text, the word joiner and the code points kept for more of them), and so do
// the interlinear annotation characters and the format controls of Egyptian
// hieroglyphs. A variation selector stays only right after a character it is
// made for: the text and emoji presentation selectors after an emoji or a
// keycap's digit, # or *, the others after an ideograph, which keeps one, as
// Japanese names need it, Mongolian's free variation selectors after a
// Mongolian letter, and its vowel separator between two. One after any other
// character, or a run of them, which can carry bytes no screen shows, goes.
// The zero width joiner and non joiner stay, one at a time, where a script or
// an emoji needs them (JOINS). Each text is cleaned as a whole, so one that
// starts with a selector loses it, as a text node of a page does whose letter
// ends the node before it.
function withoutHidden(text) {
  return String(text)
    .replace(/\ufeff/g, " ")
    .replace(/(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u{e0000}-\u{e007f}]/gu, (all, flag) => flag || "")
    .replace(/(?![\u180b-\u180f\u200c\u200d\ufe00-\ufe0f\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}])[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb\u{13430}-\u{1343f}]/gu, "")
    .replace(/(\p{Extended_Pictographic}|[#*0-9])([\ufe0e\ufe0f])|(\p{Ideographic})([\ufe00-\ufe0f\u{e0100}-\u{e01ef}])|[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, (all, emoji, presentation, ideograph, variant) => (emoji ? emoji + presentation : ideograph ? ideograph + variant : ""))
    .replace(/((?=\p{L})\p{Script=Mongolian})([\u180b-\u180d\u180f])|((?=\p{L})\p{Script=Mongolian})\u180e(?=(?=\p{L})\p{Script=Mongolian})|[\u180b-\u180f]/gu, (all, letter, variant, before) => (letter ? letter + variant : before ? `${before}\u180e` : ""))
    .replace(/([\u200c\u200d])[\u200c\u200d]+/gu, "$1")
    .replace(UNNEEDED_JOINER, "");
}

// Text a site wrote, with its control characters and the characters that do
// not show out and its line breaks kept.
const siteText = (text) => withoutHidden(noControls(text));

// Text a site wrote, set into Markdown as plain text on one line: no link,
// emphasis, HTML, heading or table cell of its own can come out of it, nor
// the character a named reference in it, as &shy;, would be shown as.
const escapeMarkdown = (text) => text.replace(/[\\`*_[\]<>|#~]|&(?=[a-z][a-z0-9]*;)/gi, "\\$&");
const md = (text) => escapeMarkdown(siteText(text).replace(/\s+/g, " ").trim());

// An address set into Markdown: in angle brackets as the browser writes it,
// or as text, as md sets it, when it is no web address or would end the
// brackets.
function mdAddress(raw) {
  try {
    const url = new URL(String(raw));
    if (/^https?:$/.test(url.protocol) && !/[\s<>]/.test(url.href)) return `<${url.href}>`;
  } catch {
    // Not an address.
  }
  return md(raw);
}

// A line of the kit's own words that names what a site wrote, as a note does,
// set into Markdown as md sets text, but for each web address in it, which
// goes in angle brackets as it is, so it can still be copied as the address.
// An address ends at a space, < or >, and the end of a sentence or a closing
// bracket that it opened none for is not part of it, as in GitHub's Markdown.
const ADDRESS = /\bhttps?:\/\/[^\s<>]+/g;
function addressLength(address) {
  let end = address.length;
  let open = 0;
  let close = 0;
  for (const char of address) {
    if (char === "(") open++;
    else if (char === ")") close++;
  }
  while (end > 0) {
    const last = address[end - 1];
    if (".,;:!?'\"".includes(last)) end--;
    else if (last === ")" && close > open) {
      end--;
      close--;
    } else break;
  }
  return end;
}
function mdLine(text) {
  const line = siteText(text).replace(/\s+/g, " ").trim();
  let out = "";
  let at = 0;
  for (const found of line.matchAll(ADDRESS)) {
    const end = found.index + addressLength(found[0]);
    if (end <= found.index + "https://".length) continue;
    out += `${escapeMarkdown(line.slice(at, found.index))}<${line.slice(found.index, end)}>`;
    at = end;
  }
  return out + escapeMarkdown(line.slice(at));
}

// Text as one inline code span of Markdown, as a page's font stack is set
// into FONTS.md: on one line, without its control characters and the
// characters that do not show, between runs of backticks one longer than
// the longest run in it, with a space inside each end where it starts or
// ends with a backtick, so nothing in it ends the span.
function codeSpan(text) {
  const line = siteText(text).replace(/\s+/g, " ").trim();
  let longest = 0;
  for (const [ticks] of line.matchAll(/`+/g)) longest = Math.max(longest, ticks.length);
  const fence = "`".repeat(longest + 1);
  const pad = /^`|`$/.test(line) ? " " : "";
  return `${fence}${pad}${line}${pad}${fence}`;
}

// Every character that acts on a terminal or hides in text: C0 and C1
// controls, DEL, the line and paragraph separators, and all that Unicode has
// for characters no screen shows (Default_Ignorable_Code_Point: the zero
// width characters, the direction marks, embeddings, overrides and isolates,
// the soft hyphen, the Hangul fillers, the byte order mark, the variation
// selectors and the tags among them), with the interlinear annotation
// characters and the format controls of Egyptian hieroglyphs.
const ACTS = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufff9-\ufffb\u{13430}-\u{1343f}\p{Default_Ignorable_Code_Point}]/gu;

// Text for the terminal, on one line: each of those characters, a line
// break among them, as ?, so a value a line repeats, a page's font name or
// the user's folder, sets no title, writes to no clipboard and starts no
// line of its own. A variation selector right after a character it is made
// for and a joiner where it is needed stay, as withoutHidden keeps them: the user's
// folder can be named with an emoji or an ideograph that has one, and a
// page's font in Mongolian, Persian or a script of India.
const MADE_FOR = [
  String.raw`(?<=[\p{Extended_Pictographic}#*0-9])[\ufe0e\ufe0f]`,
  String.raw`(?<=\p{Ideographic})[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=(?=\p{L})\p{Script=Mongolian})(?:[\u180b-\u180d\u180f]|\u180e(?=(?=\p{L})\p{Script=Mongolian}))`,
  JOINS,
].join("|");
const UNSEEN = new RegExp(`(?!${MADE_FOR})${ACTS.source}`, "gu");
const oneLine = (text) => String(text).replace(UNSEEN, "?");

// A line of the summary: past LINE_MOST characters, as a font name of a
// megabyte makes one, it keeps its start and its end, where the kit's own
// words are. A refusal is printed whole, however long (test/params.test.js).
const LINE_MOST = 20_000;
const LINE_END = 4_000;
function shortLine(text) {
  const line = String(text);
  return oneLine(line.length > LINE_MOST ? `${line.slice(0, LINE_MOST - LINE_END)} ... ${line.slice(-LINE_END)}`.replace(/\p{Surrogate}/gu, "") : line);
}

// JSON as the kit writes it, on stdout and in fonts.json: each of those
// characters that JSON.stringify writes as it is, all but C0, which it
// escapes itself in a string and which is otherwise the line breaks of its
// own indent, written as a \u escape, as JSON's own rules allow, so every
// value reads back the same.
const HIDES = /[\x7f-\x9f\u2028\u2029\ufff9-\ufffb\u{13430}-\u{1343f}\p{Default_Ignorable_Code_Point}]/gu;
const toJson = (value, space) => JSON.stringify(value, null, space).replace(HIDES, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));

// A text as a CSS string in double quotes, as fonts.css names a family: a
// quote and a backslash after a backslash, and each of those characters as
// its hex escape with the space that ends one, which CSS reads back as that
// very character. So the name stays the one the page or the font gave, the
// @font-face rules and the variables name it alike, and nothing in it ends
// the string, a comment or a rule.
const cssString = (text) => `"${String(text).replace(/["\\]/g, "\\$&").replace(ACTS, (c) => `\\${c.codePointAt(0).toString(16)} `)}"`;

module.exports = { siteText, md, mdAddress, mdLine, codeSpan, oneLine, shortLine, toJson, cssString };
