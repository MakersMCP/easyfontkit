"use strict";

// Text from outside, as the kit prints it and writes it: a page's font names
// and addresses, a font file's own names, license text and addresses, a
// page's title, the user's folder. A control character can clear a
// terminal, set its title, write to its clipboard or hide lines, and a
// character that turns text around or does not show can hide words from a
// person who reads the kit while an assistant reads them (kit lessons
// 3.18), so none reaches the terminal, the JSON, FONTS.md or fonts.css as it
// is: each is escaped by that format's own rules, or left out where the
// format has no escape for it. Which characters no screen shows, and where a
// language or an emoji needs one, is in unseen.js, the same file in every kit.
// md, mdAddress and mdLine come from easybrandkit 0.4.5's lib/text.js.
const { UNSHOWN, unneeded, withoutHidden } = require("./unseen");

// C0 and C1 controls, but for the line break.
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g;

// Text with its control characters out and its line breaks kept: what the
// kit prints, the user's own paths and names among it, as they were given.
const noControls = (text) => String(text === undefined || text === null ? "" : text).replace(CONTROLS, " ");

// Text a site wrote, with its control characters and the characters that do
// not show out and its line breaks kept.
const siteText = (text) => withoutHidden(noControls(text));

// Text set into Markdown as plain text: no emphasis, HTML, heading or table
// cell of its own can come out of it, nor the character a named reference in
// it, as &shy;, would be shown as. A < and the & of such a reference become
// references themselves, never one after a backslash: GitHub makes a link of
// an address in words, www. ones too, and takes a backslash right after it for
// a part of the address. Until 0.2.4 the \< of a font's copyright line such as
// "www.acme.com/<img src=...>" so started HTML where FONTS.md is viewed on
// GitHub, a picture from any address.
const MARKDOWN = /[\\`*_[\]<>|#~]|&(?=[a-z][a-z0-9]*;)/gi;
const REFERENCES = { "<": "&lt;", "&": "&amp;" };
const escapeMarkdown = (text) => text.replace(MARKDOWN, (char) => REFERENCES[char] || `\\${char}`);

// A web address in angle brackets, which GitHub shows and links as it is but
// for a reference in it, as the &copy; of ?a=1&copy;=2, which it takes for the
// character there too. No backslash counts in them.
const inBrackets = (address) => `<${address.replace(/&(?=(?:[a-z][a-z0-9]*|#x?[0-9a-f]+);)/gi, "&amp;")}>`;

// A line set into Markdown so, but for each web address in it, which goes in
// angle brackets as it is: it can still be copied as the address, and what
// comes after it is no part of it. An address ends at a space, < or >, and the
// end of a sentence or a closing bracket that it opened none for is not part
// of it, as in GitHub's Markdown.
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
function setLine(text, addresses) {
  const line = siteText(text).replace(/\s+/g, " ").trim();
  let out = "";
  let at = 0;
  for (const found of line.matchAll(addresses)) {
    const end = found.index + addressLength(found[0]);
    if (end <= found.index + "https://".length) continue;
    out += `${escapeMarkdown(line.slice(at, found.index))}${inBrackets(line.slice(found.index, end))}`;
    at = end;
  }
  return out + escapeMarkdown(line.slice(at));
}

// Text a site wrote, set into Markdown on one line. An address in it ends at a
// | too, as the text goes into a table, whose cells a | parts in angle
// brackets as well.
const md = (text) => setLine(text, /(?<![a-z])https?:\/\/[^\s<>|]+/gi);

// A line of the kit's own words that names what a site wrote, as a note does.
const mdLine = (text) => setLine(text, /(?<![a-z])https?:\/\/[^\s<>]+/gi);

// An address set into Markdown: in angle brackets as the browser writes it,
// or as text, as md sets it, when it is no web address or would end the
// brackets.
function mdAddress(raw) {
  try {
    const url = new URL(String(raw));
    if (/^https?:$/.test(url.protocol) && !/[\s<>]/.test(url.href)) return inBrackets(url.href);
  } catch {
    // Not an address.
  }
  return md(raw);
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
// for characters no screen shows (unseen.js UNSHOWN).
const ACTING = String.raw`\x00-\x1f\x7f-\x9f\u2028\u2029${UNSHOWN}`;
const ACTS = new RegExp(`[${ACTING}]`, "gu");

// Text for the terminal, on one line: each of those characters, a line
// break among them, as ?, so a value a line repeats, a page's font name or
// the user's folder, sets no title, writes to no clipboard and starts no
// line of its own. One a language or an emoji needs where it stands stays, as
// withoutHidden keeps it: the user's folder can be named with an emoji or an
// ideograph that has a variation selector, and a page's font in Mongolian,
// Persian or a script of India.
const UNSEEN = unneeded(ACTING);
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
const HIDES = new RegExp(String.raw`[\x7f-\x9f\u2028\u2029${UNSHOWN}]`, "gu");
const toJson = (value, space) => JSON.stringify(value, null, space).replace(HIDES, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));

// A text as a CSS string in double quotes, as fonts.css names a family: a
// quote and a backslash after a backslash, and each of those characters as
// its hex escape with the space that ends one, which CSS reads back as that
// very character. So the name stays the one the page or the font gave, the
// @font-face rules and the variables name it alike, and nothing in it ends
// the string, a comment or a rule.
const cssString = (text) => `"${String(text).replace(/["\\]/g, "\\$&").replace(ACTS, (c) => `\\${c.codePointAt(0).toString(16)} `)}"`;

module.exports = { siteText, md, mdAddress, mdLine, codeSpan, oneLine, shortLine, toJson, cssString };
