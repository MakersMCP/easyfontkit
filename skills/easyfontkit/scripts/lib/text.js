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
// easybrandkit 0.4.5's lib/text.js as it is.

// C0 and C1 controls, but for the line break.
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g;

// Text with its control characters out and its line breaks kept: what the
// kit prints, the user's own paths and names among it, as they were given.
const noControls = (text) => String(text === undefined || text === null ? "" : text).replace(CONTROLS, " ");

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
// The zero width joiner and non joiner stay, one at a time, after a letter
// outside ASCII, a mark such as a virama, an emoji or an emoji's skin tone,
// as Persian, the scripts of India and emoji need them. Each text is cleaned
// as a whole, so one that starts with a joiner or a selector loses it, as a
// text node of a page does whose letter ends the node before it. Its patterns
// are all in it, so the page model of --facts runs this very function in the
// page, in a JavaScript world of the kit's own
// (see facts.js PAGE_MODEL).
function withoutHidden(text) {
  return String(text)
    .replace(/\ufeff/g, " ")
    .replace(/(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u{e0000}-\u{e007f}]/gu, (all, flag) => flag || "")
    .replace(/(?![\u180b-\u180f\u200c\u200d\ufe00-\ufe0f\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}])[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb\u{13430}-\u{1343f}]/gu, "")
    .replace(/(\p{Extended_Pictographic}|[#*0-9])([\ufe0e\ufe0f])|(\p{Ideographic})([\ufe00-\ufe0f\u{e0100}-\u{e01ef}])|[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, (all, emoji, presentation, ideograph, variant) => (emoji ? emoji + presentation : ideograph ? ideograph + variant : ""))
    .replace(/((?=\p{L})\p{Script=Mongolian})([\u180b-\u180d\u180f])|((?=\p{L})\p{Script=Mongolian})\u180e(?=(?=\p{L})\p{Script=Mongolian})|[\u180b-\u180f]/gu, (all, letter, variant, before) => (letter ? letter + variant : before ? `${before}\u180e` : ""))
    .replace(/([\u200c\u200d])[\u200c\u200d]+/gu, "$1")
    .replace(/(?<=[\u0000-\u007f])[\u200c\u200d]|(?<![\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]/gu, "");
}

// Text a site wrote, with its control characters and the characters that do
// not show out and its line breaks kept.
const siteText = (text) => withoutHidden(noControls(text));

// Text a site wrote, set into Markdown as plain text on one line: no link,
// emphasis, HTML, heading or table cell of its own can come out of it.
const escapeMarkdown = (text) => text.replace(/[\\`*_[\]<>|#~]/g, "\\$&");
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
// controls, DEL, the zero width characters, the direction marks,
// embeddings, overrides and isolates, the line and paragraph separators, the
// byte order mark and Unicode's tags.
const ACTS = /[\x00-\x1f\x7f-\x9f\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}\u{e0000}-\u{e007f}]/gu;

// Text for the terminal, on one line: each of those characters, a line
// break among them, as ?, so a value a line repeats, a page's font name or
// the user's folder, sets no title, writes to no clipboard and starts no
// line of its own.
const oneLine = (text) => String(text).replace(ACTS, "?");

// JSON as the kit writes it, on stdout and in fonts.json: each of those
// characters that JSON.stringify writes as it is, all but C0, which it
// escapes itself in a string and which is otherwise the line breaks of its
// own indent, written as a \u escape, as JSON's own rules allow, so every
// value reads back the same.
const HIDES = /[\x7f-\x9f\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}\u{e0000}-\u{e007f}]/gu;
const toJson = (value, space) => JSON.stringify(value, null, space).replace(HIDES, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));

// A text as a CSS string in double quotes, as fonts.css names a family: a
// quote and a backslash after a backslash, and each of those characters as
// its hex escape with the space that ends one, which CSS reads back as that
// very character. So the name stays the one the page or the font gave, the
// @font-face rules and the variables name it alike, and nothing in it ends
// the string, a comment or a rule.
const cssString = (text) => `"${String(text).replace(/["\\]/g, "\\$&").replace(ACTS, (c) => `\\${c.codePointAt(0).toString(16)} `)}"`;

module.exports = { siteText, md, mdAddress, mdLine, codeSpan, oneLine, toJson, cssString };
