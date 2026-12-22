"use strict";

// From a page scan to families, without a browser: scans are built here the
// way scan.js reports them.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { buildFamilies } = require("../skills/easyfontkit/scripts/lib/families");
const { describeFont } = require("../skills/easyfontkit/scripts/lib/sfnt");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { interAs, cmap12 } = require("./helpers");

const PAGE = "https://www.acme.com/";

function file(url, names, fsType) {
  const buffer = interAs({ names, fsType });
  return { sha: crypto.createHash("sha1").update(buffer).update(url).digest("hex"), urls: [url], buffer, font: describeFont(buffer) };
}

// A face as readRole() reports it. A font of the visitor's own can carry
// the nodes it drew, each with the text Chrome counted there and how many
// glyphs the visitor's own fonts drew in it.
function face(familyName, glyphs, stack, { custom = true, postScriptName = "", weight = "400", nodes } = {}) {
  return { familyName, postScriptName, custom, glyphs, italicGlyphs: 0, weights: { [weight]: glyphs }, stacks: { [stack]: glyphs }, ...(nodes ? { nodes: nodes.map(([text, system]) => ({ text, length: text.length, system })) } : {}) };
}

const rule = (family, url) => ({ family, weight: "400", style: "normal", unicodeRange: "", urls: [url] });

test("files shipped under a stand-in name are told apart by the CSS that loads them", () => {
  const standIn = { 1: "TN Web Use Only", 6: "TN_Web_Use_Only", 8: "Acme Type" };
  const franklin = file("https://cdn.acme.com/fonts/franklin-700.woff2", standIn, 0x0004);
  const imperial = file("https://cdn.acme.com/fonts/imperial-400.woff2", standIn, 0x0004);
  const { roles, families } = buildFamilies({
    pageUrl: PAGE,
    roles: {
      heading: [face("TN Web Use Only", 120, "acme-franklin, helvetica, sans-serif", { postScriptName: "TN_Web_Use_Only", weight: "700" })],
      body: [face("TN Web Use Only", 400, "acme-imperial, georgia, serif", { postScriptName: "TN_Web_Use_Only" })],
    },
    files: [franklin, imperial],
    rules: [rule("acme-franklin", franklin.urls[0]), rule("acme-imperial", imperial.urls[0])],
    faces: [],
    loaded: [{ family: "acme-franklin" }, { family: "acme-imperial" }],
  });
  assert.equal(roles.heading.family, "acme-franklin");
  assert.equal(roles.body.family, "acme-imperial");
  assert.deepEqual(families.map((f) => f.files.length), [1, 1]);
  assert.equal(families[0].license.status, "commercial");
});

test("text a late web font left to a fallback counts as the web font, with a note", () => {
  const clean = file("https://use.typekit.net/af/abc/000/27/l", { 1: "Acme Clean", 8: "Acme Type" });
  const { roles, families, notes } = buildFamilies({
    pageUrl: PAGE,
    roles: {
      body: [face("Liberation Sans", 900, '"Acme Clean", acme-clean, "Trebuchet MS", sans-serif', { custom: false }), face("Acme Clean", 300, '"Acme Clean", acme-clean, sans-serif')],
      code: [face("DejaVu Sans Mono", 80, 'ui-monospace, "SF Mono", monospace', { custom: false })],
    },
    files: [clean],
    rules: [rule("acme-clean", clean.urls[0])],
    faces: [],
    loaded: [{ family: "acme-clean" }],
  });
  assert.equal(roles.body.family, "Acme Clean");
  assert.deepEqual(roles.body.also, [], "one family, not a system copy of it");
  assert.equal(families.find((f) => f.name === "Acme Clean").license.status, "commercial", "Adobe Fonts serves it");
  assert.deepEqual(notes, ["Some of the body text was drawn with Liberation Sans, a fallback, because Acme Clean loaded too late for it. That text is counted as Acme Clean, the font the site asks for."]);
  // A stack of system fonts only is the visitor's own font.
  assert.equal(roles.code.family, "System monospace font");
  assert.equal(families.find((f) => f.system).drawnWith, "DejaVu Sans Mono");
});

test("the note on text a late web font left to a fallback agrees with the roles and the fallbacks it names", () => {
  const clean = file("https://use.typekit.net/af/abc/000/27/l", { 1: "Acme Clean", 8: "Acme Type" });
  const note = (roles) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: Object.fromEntries(roles.map((role) => [role, [face("Liberation Sans", 100, '"Acme Clean", acme-clean, sans-serif', { custom: false })]])),
      files: [clean],
      rules: [rule("acme-clean", clean.urls[0])],
      faces: [],
      loaded: [{ family: "acme-clean" }],
    }).notes;
  const late = (roles, verb, them) => [`Some of the ${roles} ${verb} drawn with Liberation Sans, a fallback, because Acme Clean loaded too late for ${them}. That text is counted as Acme Clean, the font the site asks for.`];
  assert.deepEqual(note(["heading"]), late("headings", "were", "them"));
  assert.deepEqual(note(["button"]), late("buttons", "were", "them"));
  assert.deepEqual(note(["body"]), late("body text", "was", "it"));
  assert.deepEqual(note(["code"]), late("code", "was", "it"));
  assert.deepEqual(note(["body", "code"]), late("body text and code", "were", "them"));
  assert.deepEqual(note(["heading", "body", "button"]), late("headings, body text and buttons", "were", "them"));
  // Text drawn with two fallbacks names them both as fallbacks.
  const stack = '"Acme Clean", acme-clean, sans-serif';
  const two = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Sans", 100, stack, { custom: false }), face("DejaVu Sans", 60, stack, { custom: false })] },
    files: [clean],
    rules: [rule("acme-clean", clean.urls[0])],
    faces: [],
    loaded: [{ family: "acme-clean" }],
  }).notes;
  assert.deepEqual(two, ["Some of the headings were drawn with Liberation Sans and DejaVu Sans, fallbacks, because Acme Clean loaded too late for them. That text is counted as Acme Clean, the font the site asks for."]);
});

test("text a web font has no glyphs for, as Japanese or an emoji in a Latin font, is said to be drawn with a fallback for that, and text it has glyphs for that a fallback drew is said to have come too late", () => {
  // Inter's latin file, which has no Japanese and no emoji, as Lato has
  // none: the glyph counts are those Chrome gave for these texts.
  const inter = file("https://www.acme.com/fonts/inter.ttf", { 1: "Acme Latin", 13: "This Font Software is licensed under the SIL Open Font License, Version 1.1." });
  const stack = '"Acme Latin", "Noto Sans CJK JP", sans-serif';
  const read = (roles) =>
    buildFamilies({ pageUrl: PAGE, roles, files: [inter], rules: [rule("Acme Latin", inter.urls[0])], faces: [], loaded: [{ family: "Acme Latin" }] });
  const lacking = (roles, fonts = "Noto Sans CJK JP, a fallback") => `Some of the ${roles} drawn with ${fonts}, as Acme Latin has no glyphs for those characters. That text is counted as Acme Latin, the font the site asks for.`;
  const late = (roles, fonts, them) => `Some of the ${roles} drawn with ${fonts}, because Acme Latin loaded too late for ${them}. That text is counted as Acme Latin, the font the site asks for.`;
  // Japanese text alone, and Japanese with Latin words the web font drew.
  const japanese = read({
    heading: [face("Noto Sans CJK JP", 16, stack, { custom: false, nodes: [["日本語の見出しです", 9], ["二つ目の見出し", 7]] })],
    body: [face("Noto Sans CJK JP", 10, stack, { custom: false, nodes: [["Body text と日本語の本文です。Latin words come first here.", 10]] }), face("Acme Latin", 36, stack)],
  });
  assert.equal(japanese.roles.heading.family, "Acme Latin");
  assert.deepEqual(japanese.notes, [lacking("headings and body text were")]);
  // An emoji in a heading, which the emoji font draws.
  const emoji = read({ heading: [face("Acme Latin", 6, '"Acme Latin", sans-serif'), face("Noto Color Emoji", 2, '"Acme Latin", sans-serif', { custom: false, nodes: [["🌱 Grow 🌿", 2]] })] });
  assert.deepEqual(emoji.notes, [lacking("headings were", "Noto Color Emoji, a fallback")]);
  // The same Latin words drawn by the fallback too, as when the web font
  // came too late: they were late, though the fallback that drew them also
  // drew the Japanese.
  const mixed = read({ heading: [face("Noto Sans CJK JP", 13, stack, { custom: false, nodes: [["Lato で書かれた見出し", 13]] })] });
  assert.deepEqual(mixed.notes, [late("headings were", "Noto Sans CJK JP, a fallback", "them")]);
  // Latin text alone, and text that was not read, as before.
  assert.deepEqual(read({ body: [face("Liberation Sans", 14, stack, { custom: false, nodes: [["A late heading", 14]] })] }).notes, [late("body text was", "Liberation Sans, a fallback", "it")]);
  assert.deepEqual(read({ body: [face("Liberation Sans", 14, stack, { custom: false })] }).notes, [late("body text was", "Liberation Sans, a fallback", "it")]);
  // A late fallback and one for characters the web font lacks in one role.
  const both = read({
    heading: [
      face("Liberation Sans", 40, stack, { custom: false, nodes: [["A late heading 日本", 16]] }),
      face("Noto Sans CJK JP", 30, stack, { custom: false, nodes: [["A late heading 日本", 16], ["日本語の見出しです", 9]] }),
    ],
  });
  assert.deepEqual(both.notes, [late("headings were", "Liberation Sans and Noto Sans CJK JP, fallbacks", "them")]);
  const apart = read({
    heading: [
      face("Liberation Sans", 40, stack, { custom: false, nodes: [["A late heading", 14]] }),
      face("Noto Color Emoji", 30, stack, { custom: false, nodes: [["Grow 🌱", 1]] }),
    ],
  });
  assert.deepEqual(apart.notes, [late("headings were", "Liberation Sans, a fallback", "them"), lacking("headings were", "Noto Color Emoji, a fallback")]);
  // A file's unicode-range keeps the characters outside it from it, as the
  // browser does.
  const ranged = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Sans", 2, '"Acme Latin", sans-serif', { custom: false, nodes: [["Grow é", 2]] }), face("Acme Latin", 5, '"Acme Latin", sans-serif')] },
    files: [inter],
    rules: [{ ...rule("Acme Latin", inter.urls[0]), unicodeRange: "U+0000-007F" }],
    faces: [],
    loaded: [{ family: "Acme Latin" }],
  });
  assert.deepEqual(ranged.notes, ["Some of the headings were drawn with Liberation Sans, a fallback, as Acme Latin has no glyphs for those characters. That text is counted as Acme Latin, the font the site asks for."]);
});

test("text a fallback drew in characters that a file of the web font's for them, which had not come while the page was read, covers by its unicode-range, as a family split into latin and latin-ext or into Cyrillic, is said to have waited for that file, not to lack glyphs; characters no rule of the family covers still lack them, and an input button whose label was not read does not change that", () => {
  // Inter's latin file, as the family's file for U+0000-00FF, which was
  // read, and the family's other files, for latin-ext and for Cyrillic,
  // which the browser asked for and had not got.
  const latin = file("https://www.acme.com/fonts/latin.ttf", { 1: "Acme Latin", 13: "This Font Software is licensed under the SIL Open Font License, Version 1.1." });
  const ext = "https://www.acme.com/fonts/latin-ext.ttf";
  const cyrillic = "https://www.acme.com/fonts/cyrillic.ttf";
  const stack = '"Acme Latin", sans-serif';
  const rules = [
    { ...rule("Acme Latin", latin.urls[0]), unicodeRange: "U+0000-00FF" },
    { ...rule("Acme Latin", ext), unicodeRange: "U+0100-024F" },
    { ...rule("Acme Latin", cyrillic), unicodeRange: "U+0400-04FF" },
  ];
  const read = (roles, { asked = [latin.urls[0], ext, cyrillic], skipped = [] } = {}) => buildFamilies({ pageUrl: PAGE, roles, files: [latin], rules, faces: [], loaded: [{ family: "Acme Latin" }], asked, skipped });
  const polish = { heading: [face("Liberation Sans", 9, stack, { custom: false, nodes: [["Zażółć gęślą jaźń", 9]] }), face("Acme Latin", 8, stack)] };
  const waited = (urls, end = ": try again later") => `Some of the headings were drawn with Liberation Sans, a fallback, because Acme Latin's ${urls.length === 1 ? "file" : "files"} ${urls.join(" and ")} did not load while the page was read. That text is counted as Acme Latin, the font the site asks for. The kit has no file of it for those characters${end}.`;
  assert.deepEqual(read(polish).notes, [waited([ext])]);
  assert.deepEqual(read({ heading: [face("Liberation Sans", 10, stack, { custom: false, nodes: [["Hello Привет мир", 10]] }), face("Acme Latin", 5, stack)] }).notes, [waited([cyrillic])]);
  // One whose server answered with an error has a note of its own, and a
  // later run gets the same answer.
  assert.deepEqual(read(polish, { skipped: [{ url: ext, reason: "the server answered 503" }] }).notes, [waited([ext], "")]);
  // One that came and was not a usable font file, which another run gets
  // too.
  assert.deepEqual(read(polish, { skipped: [{ url: ext, reason: "not a font file" }] }).notes, [
    `Some of the headings were drawn with Liberation Sans, a fallback, because Acme Latin's file ${ext} was not a usable font file. That text is counted as Acme Latin, the font the site asks for. The kit has no file of it for those characters.`,
  ]);
  // A rule whose file the browser never asked for takes nothing, as the
  // browser asks for a file once the text needs it.
  const lacking = "Some of the headings were drawn with Liberation Sans, a fallback, as Acme Latin has no glyphs for those characters. That text is counted as Acme Latin, the font the site asks for.";
  assert.deepEqual(read(polish, { asked: [latin.urls[0]] }).notes, [lacking]);
  // Japanese, which no rule of the family covers, as on a page whose
  // latin-ext file had not come either.
  const japanese = (nodes) => read({ button: [face("Noto Sans CJK JP", 12, '"Acme Latin", "Noto Sans CJK JP", sans-serif', { custom: false, nodes })] }).notes;
  const buttons = ["Some of the buttons were drawn with Noto Sans CJK JP, a fallback, as Acme Latin has no glyphs for those characters. That text is counted as Acme Latin, the font the site asks for."];
  assert.deepEqual(japanese([["送信する", 4], ["次へ", 2]]), buttons);
  // An input button whose label the kit could not read, as one whose label
  // is the browser's own, among buttons whose labels it read.
  assert.deepEqual(japanese([["送信する", 4], ["次へ", 2], ["", 6]]), buttons);
  // With no label read at all, nothing tells, and the note is as before.
  assert.deepEqual(japanese([["", 6]]), ["Some of the buttons were drawn with Noto Sans CJK JP, a fallback, because Acme Latin loaded too late for them. That text is counted as Acme Latin, the font the site asks for."]);
});

test("text a fallback drew because the browser refused the web font's file to the page's @font-face rule, a file the kit read from another request, is said to be so, and not to have come too late", () => {
  const far = file("http://cdn.example/far.ttf", { 1: "Far Sans" });
  const { roles, families, notes } = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Serif", 20, '"Far Font", serif', { custom: false, weight: "800", nodes: [["A heading", 20]] })] },
    files: [far],
    rules: [rule("Far Font", far.urls[0])],
    faces: [],
    loaded: [],
    refusedRead: [{ url: far.urls[0], why: "CORS error: MissingAllowOriginHeader" }],
  });
  assert.equal(roles.heading.family, "Far Sans");
  assert.equal(families[0].files.length, 1, "the file is in the kit");
  assert.deepEqual(notes, [
    "Some of the headings were drawn with Liberation Serif, a fallback, because the browser refused Far Sans's file http://cdn.example/far.ttf to the page's @font-face rule (CORS error: MissingAllowOriginHeader), as it does on every visit. That text is counted as Far Sans, the font the site asks for. The kit has that file from another request the page made for it, such as a preload without crossorigin.",
  ]);
});

test("a web font whose file the browser asked for and did not get while the page was read is named as the CSS names it, with the file's address, an unknown license and a note, and is not taken for a font of the visitor's own", () => {
  const slow = "https://www.acme.com/fonts/slowpoke.woff2";
  const read = (asked, skipped = []) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: { heading: [face("Liberation Serif", 120, "Slowpoke, Georgia, serif", { custom: false, weight: "800" })] },
      files: [],
      // A file for characters the text does not use, which the browser does
      // not ask for.
      rules: [rule("Slowpoke", `${slow}#v1`), { ...rule("Slowpoke", "https://www.acme.com/fonts/slowpoke-cyrillic.woff2"), unicodeRange: "U+0400-04FF" }],
      faces: [],
      loaded: [],
      asked,
      skipped,
    });
  const { roles, families, notes } = read([slow]);
  assert.equal(roles.heading.family, "Slowpoke");
  assert.deepEqual(roles.heading.weights, [800]);
  assert.equal(families.length, 1);
  const [slowpoke] = families;
  assert.equal(slowpoke.system, false);
  assert.equal(slowpoke.missing, false);
  assert.deepEqual(slowpoke.notLoaded, [slow], "the file the browser asked for alone");
  assert.deepEqual(slowpoke.files, []);
  assert.deepEqual([slowpoke.license.status, slowpoke.license.basis], ["unknown", "its file did not load while the page was read, so nothing in it could be read"]);
  assert.deepEqual([slowpoke.source, slowpoke.host], ["self-hosted", "www.acme.com"]);
  assert.equal(slowpoke.category, "serif");
  assert.deepEqual(notes, [`Some of the headings were drawn with Liberation Serif, a fallback, because Slowpoke's file ${slow} did not load while the page was read. That text is counted as Slowpoke, the font the site asks for. The kit has no file of it, so its license is unknown: try again later.`]);
  // A file whose server answered, with an error or with no font, has a note
  // of its own that says why, and trying again later is not offered for it.
  assert.deepEqual(read([slow], [{ url: slow, reason: "the server answered 404" }]).notes, [
    `Some of the headings were drawn with Liberation Serif, a fallback, because Slowpoke's file ${slow} did not load while the page was read. That text is counted as Slowpoke, the font the site asks for. The kit has no file of it, so its license is unknown.`,
  ]);
  // Matched by its stack, as when it was taken for a font of the visitor's
  // own: Georgia's match.
  const before = read([]);
  assert.deepEqual(slowpoke.free.map((f) => f.family), before.families[0].free.map((f) => f.family));
  // A family whose files the browser never asked for is the visitor's own
  // font, as before.
  assert.equal(before.families[0].system, true);
  assert.equal(before.families[0].name, "Slowpoke");
  assert.equal("notLoaded" in before.families[0], false);
  assert.deepEqual(before.notes, []);
});

test("text whose stack asks for a font of the visitor's own before a web font whose file did not load is that font's, with no note, though other text made the browser ask for the web font's file", () => {
  const slow = "https://www.acme.com/fonts/slowpoke.woff2";
  const read = (stack) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: { heading: [face("Liberation Sans", 120, stack, { custom: false, weight: "800" })] },
      files: [],
      // A family for characters the text does not use, whose file the
      // browser does not ask for.
      rules: [rule("Slowpoke", slow), { ...rule("Slowpoke Cyrillic", "https://www.acme.com/fonts/slowpoke-cyrillic.woff2"), unicodeRange: "U+0400-04FF" }],
      faces: [],
      loaded: [],
      // Asked for by other text, whose stack names Slowpoke first.
      asked: [slow],
    });
  // Arial is no web font of the page's: the text was drawn with it, here as
  // Liberation Sans, and Slowpoke's file has nothing to do with it.
  const { roles, families, notes } = read('Arial, "Slowpoke", serif');
  assert.equal(roles.heading.family, "Arial");
  assert.deepEqual(roles.heading.weights, [800]);
  assert.equal(families.length, 1);
  const [arial] = families;
  assert.deepEqual([arial.name, arial.system, arial.license.status, arial.drawnWith], ["Arial", true, "system", "Liberation Sans"]);
  assert.equal("notLoaded" in arial, false);
  assert.equal(arial.free[0].family, "Arimo");
  assert.deepEqual(notes, []);
  // A family of the page's whose file the browser did not ask for is gone
  // past, as the browser goes past it, to the web font whose file did not
  // load.
  const past = read('"Slowpoke Cyrillic", "Slowpoke", serif');
  assert.equal(past.roles.heading.family, "Slowpoke");
  assert.deepEqual(past.families.map((f) => [f.name, f.system, f.notLoaded]), [["Slowpoke", false, [slow]]]);
  assert.equal(past.notes.length, 1);
});

test("a web font whose file easyfontkit did not read, as the page's font files came to more than a run keeps or the file to more than it reads of one, is named as the CSS names it, with an unknown license that says why and a note that does not say the file did not load or offer another try, also when Chrome drew with it, a font given as a data: address by its label, and a file of a split family for those characters", () => {
  const { UNREAD } = require("../skills/easyfontkit/scripts/lib/limits");
  const big = "https://www.acme.com/big/10.ttf";
  const unread = (url, why, label = url) => ({ url, label, why, reason: UNREAD[why][0] });
  // The browser loaded the file, and drew the text with a fallback, as for a
  // file that is no usable font.
  const fallback = buildFamilies({
    pageUrl: PAGE,
    roles: { body: [face("Liberation Serif", 300, "B10, serif", { custom: false })] },
    files: [],
    rules: [rule("B10", big)],
    faces: [],
    loaded: [],
    asked: [big],
    unread: [unread(big, "budget")],
  });
  assert.equal(fallback.roles.body.family, "B10");
  const [b10] = fallback.families;
  assert.deepEqual([b10.system, b10.missing, "notLoaded" in b10, b10.notRead], [false, false, false, [big]]);
  assert.deepEqual([b10.license.status, b10.license.basis], ["unknown", "its file was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page"]);
  assert.deepEqual(fallback.notes, [`Some of the body text was drawn with Liberation Serif, a fallback, in place of B10, whose file ${big} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page. That text is counted as B10, the font the site asks for. The kit has no file of it, so its license is unknown.`]);
  // Chrome drew with it, a file larger than a run reads of one.
  const drawn = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("B10", 120, "B10, serif")] },
    files: [],
    rules: [rule("B10", big)],
    faces: [{ family: "B10", src: big, platformFamily: "B10" }],
    loaded: [{ family: "B10" }],
    asked: [big],
    unread: [unread(big, "big")],
  });
  assert.deepEqual(drawn.families.map((f) => [f.name, f.missing, f.notRead, f.license.basis]), [["B10", false, [big], "its file was not read, as it is larger than the 64 MB easyfontkit reads of one font file"]]);
  assert.deepEqual(drawn.notes, []);
  // A font given as a data: address, known by its key, which Chrome drew
  // with under another name, as the CSS object model gives no address.
  const key = "data:sha1,0123456789abcdef0123456789abcdef01234567";
  const label = "a font the page gave as a data: address (font/woff2, 3 MB)";
  const inline = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Inl Display", 100, "Inl, sans-serif")] },
    files: [],
    rules: [rule("Inl", "data:sha1,ffffffffffffffffffffffffffffffffffffffff")],
    faces: [{ family: "Inl", src: key, platformFamily: "Inl Display" }],
    loaded: [],
    asked: [],
    unread: [unread(key, "budget", label)],
  });
  assert.deepEqual(inline.families.map((f) => [f.name, f.notRead, f.source]), [["Inl", [label], "inline"]]);
  // A file of a split family, for the characters the fallback drew.
  const latin = file("https://www.acme.com/fonts/latin.ttf", { 1: "Acme Latin", 13: "This Font Software is licensed under the SIL Open Font License, Version 1.1." });
  const ext = "https://www.acme.com/fonts/latin-ext.ttf";
  const stack = '"Acme Latin", sans-serif';
  const split = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Sans", 9, stack, { custom: false, nodes: [["Zażółć gęślą jaźń", 9]] }), face("Acme Latin", 8, stack)] },
    files: [latin],
    rules: [
      { ...rule("Acme Latin", latin.urls[0]), unicodeRange: "U+0000-00FF" },
      { ...rule("Acme Latin", ext), unicodeRange: "U+0100-024F" },
    ],
    faces: [],
    loaded: [{ family: "Acme Latin" }],
    asked: [latin.urls[0], ext],
    unread: [unread(ext, "budget")],
  });
  assert.deepEqual(split.notes, [`Some of the headings were drawn with Liberation Sans, a fallback, in place of Acme Latin, whose file ${ext} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page. That text is counted as Acme Latin, the font the site asks for. The kit has no file of it for those characters.`]);
  // One file that did not load and one that was not read.
  const slow = "https://www.acme.com/fonts/b10-italic.ttf";
  const both = buildFamilies({
    pageUrl: PAGE,
    roles: { body: [face("Liberation Serif", 300, "B10, serif", { custom: false })] },
    files: [],
    rules: [rule("B10", big), rule("B10", slow)],
    faces: [],
    loaded: [],
    asked: [big, slow],
    unread: [unread(big, "budget")],
  });
  assert.deepEqual([both.families[0].notLoaded, both.families[0].notRead, both.families[0].license.basis], [[slow], [big], "its file did not load while the page was read, so nothing in it could be read"]);
  assert.deepEqual(both.notes, [`Some of the body text was drawn with Liberation Serif, a fallback, because B10's file ${slow} did not load while the page was read, and its file ${big} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page. That text is counted as B10, the font the site asks for. The kit has no file of it, so its license is unknown: try again later.`]);
});

test("a web font given as a data: address that the browser asked for and could not use is named as the CSS names it, not taken for a font of the visitor's own, and the notes name its file by its label", () => {
  const key = "data:sha1,0123456789abcdef0123456789abcdef01234567";
  const label = "a font the page gave as a data: address (font/ttf, 3 MB)";
  const { roles, families, notes } = buildFamilies({
    pageUrl: PAGE,
    roles: { body: [face("Liberation Serif", 300, "I10, serif", { custom: false })] },
    files: [],
    rules: [rule("I10", key)],
    faces: [],
    loaded: [],
    asked: [key],
    labels: new Map([[key, label]]),
    skipped: [{ url: key, label, reason: "not a font file" }],
  });
  assert.equal(roles.body.family, "I10");
  assert.deepEqual(families.map((f) => [f.name, f.system, "notLoaded" in f, f.notUsable, f.source]), [["I10", false, false, [label], "inline"]]);
  assert.deepEqual(notes, [`Some of the body text was drawn with Liberation Serif, a fallback, because I10's file, ${label}, was not a usable font file. That text is counted as I10, the font the site asks for. The kit has no file of it, so its license is unknown.`]);
});

test("a web font whose file came and was not a usable font file, as a page a server sent with 200 in a font's place, an empty file or one cut short, is said to have a file that was not a usable font file, in its note, its license and fonts.json, where they said the file did not load while the page was read; one the server answered with an error, or the browser refused, did not load", () => {
  const junk = "https://www.acme.com/fonts/junk.woff2";
  const slow = "https://www.acme.com/fonts/slow.woff2";
  const read = (skipped, urls = [junk]) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: { heading: [face("Liberation Serif", 120, '"Net Junk", serif', { custom: false, weight: "700" })] },
      files: [],
      rules: urls.map((url) => rule("Net Junk", url)),
      faces: [],
      loaded: [],
      asked: urls,
      skipped,
    });
  const unusable = (end) => `Some of the headings were drawn with Liberation Serif, a fallback, because Net Junk's file ${junk} was not a usable font file. That text is counted as Net Junk, the font the site asks for. The kit has no file of it${end}.`;
  for (const reason of ["not a font file", "the server sent an empty file", "cut short or broken: its tables run past its 100 bytes"]) {
    const { roles, families, notes } = read([{ url: junk, label: junk, reason }]);
    assert.equal(roles.heading.family, "Net Junk", reason);
    assert.deepEqual(
      families.map((f) => [f.system, "notLoaded" in f, f.notUsable, f.license.status, f.license.basis]),
      [[false, false, [junk], "unknown", "its file was not a usable font file, so nothing in it could be read"]],
      reason,
    );
    assert.deepEqual(notes, [unusable(", so its license is unknown")], reason);
  }
  // A file the server answered with an error, or the browser refused, did
  // not load, as before, nor did one the kit's proxy kept from the browser.
  for (const [reason, outside] of [["the server answered 404"], ["the browser refused it (CORS error: MissingAllowOriginHeader)"], ["it is on port 8080, not 80 or 443", junk]]) {
    const { families, notes } = read([{ url: junk, label: junk, reason, ...(outside ? { outside } : {}) }]);
    assert.deepEqual(
      families.map((f) => [f.notLoaded, "notUsable" in f, f.license.basis]),
      [[[junk], false, "its file did not load while the page was read, so nothing in it could be read"]],
      reason,
    );
    assert.deepEqual(notes, [`Some of the headings were drawn with Liberation Serif, a fallback, because Net Junk's file ${junk} did not load while the page was read. That text is counted as Net Junk, the font the site asks for. The kit has no file of it, so its license is unknown.`], reason);
  }
  // One file that did not load and one that was not usable.
  const both = read([{ url: junk, label: junk, reason: "not a font file" }], [slow, junk]);
  assert.deepEqual(
    both.families.map((f) => [f.notLoaded, f.notUsable, f.license.basis]),
    [[[slow], [junk], "its file did not load while the page was read, so nothing in it could be read"]],
  );
  assert.deepEqual(both.notes, [`Some of the headings were drawn with Liberation Serif, a fallback, because Net Junk's file ${slow} did not load while the page was read, and its file ${junk} was not a usable font file. That text is counted as Net Junk, the font the site asks for. The kit has no file of it, so its license is unknown: try again later.`]);
});

test("a long stack of families reads each @font-face rule of the page and each font file read a number of times that does not grow with the stack's length, also when it names the same families over and over or in other cases", () => {
  const names = Array.from({ length: 3000 }, (_, i) => `F${i}`);
  const declared = (families, count) => Array.from({ length: count }, (_, i) => ({ ...rule(families[i % families.length], `https://www.acme.com/f${i}.woff2`), unicodeRange: "U+E000" }));
  // Body text drawn with a font of the visitor's own, and headings with a
  // web font no file read is named after.
  const read = (stack, rules, files = []) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: { body: [face("DejaVu Serif", 100, `${stack.join(", ")}, serif`, { custom: false })], heading: [face("Mystery", 100, `${stack.join(", ")}, serif`)] },
      files,
      rules,
      faces: [],
      loaded: [],
      asked: [],
    });
  // One family in 16384 spellings.
  const spellings = Array.from({ length: 1 << 14 }, (_, i) => [..."abcdefghijklmn"].map((letter, at) => (i & (1 << at) ? letter.toUpperCase() : letter)).join(""));
  // 2000 font files read, all Inter by their own name, so that they are one
  // family, Inter, under 2000 CSS names the stack does not name.
  const buffer = interAs();
  const font = describeFont(buffer);
  const files = Array.from({ length: 2000 }, (_, i) => ({ sha: `s${i}`, urls: [`https://www.acme.com/w${i}.woff2`], buffer, font }));
  // Every read of a rule's or a file's properties is counted, which neither
  // the machine nor its load changes, as they change the time a case takes:
  // the time on the clock failed under a quarter of a processor, and a
  // limit of 3 s of processor time, about three times what the cases took
  // here, would fail on a processor three times slower. A name that looks
  // through every rule or every file reads each of them once more for each
  // name of the stack, of which there are 3000 to 100000 here. Here a rule
  // is read twice, or three times where files are read, and once more for
  // each file read, as each file is matched with the rules that load it. A
  // file is read some tens of times on average, as the files are sorted as
  // well, and the family's first file eight times for each file, as the
  // picks of its license and of its regular file compare each file with it:
  // 20 reads of a rule besides two for each file, and 500 of a file, on
  // average, leave room for reads that do not grow with the stack. A read
  // past them throws, so such a case ends at once.
  const counted = (items, most, what) => {
    let reads = 0;
    return items.map(
      (item) =>
        new Proxy(item, {
          get: (target, property, receiver) => {
            if (++reads > most) throw new Error(`${what} read more than ${most} times`);
            return Reflect.get(target, property, receiver);
          },
        }),
    );
  };
  for (const [what, stack, rules, read2000 = []] of [
    ["3000 names", names, declared(names, 100_000)],
    ["10 names over and over", Array.from({ length: 100_000 }, (_, i) => names[i % 10]), declared(names.slice(0, 10), 60_000)],
    ["one name in 16384 spellings", spellings, declared(["abcdefghijklmn"], 60_000)],
    ["50000 names and 2000 files", Array.from({ length: 50_000 }, (_, i) => `N${i}`), files.map((file, i) => rule(`W${i}`, file.urls[0])), files],
  ]) {
    const { roles, families } = read(stack, counted(rules, (20 + 2 * read2000.length) * rules.length, `${what}: the rules were`), counted(read2000, 500 * read2000.length, `${what}: the files were`));
    // The body text was drawn with a font of the visitor's own, as the
    // browser went past every family it never asked for a file of, and the
    // headings with a web font whose file was not caught.
    assert.deepEqual(
      [roles.body.family, roles.heading.family, families.filter((family) => family.system).length, families.filter((family) => family.missing).length],
      [stack[0], "Mystery", 1, 1],
      what,
    );
    // The 2000 files are one family by their own name.
    if (read2000.length) assert.deepEqual(families.filter((family) => family.files.length).map((family) => [family.name, family.files.length, family.cssNames.length]), [["Inter", 2000, 2000]], what);
  }
});

test("a font on the visitor's computer keeps the name the CSS asks for it by", () => {
  const { roles, families } = buildFamilies({
    pageUrl: PAGE,
    roles: {
      heading: [face("Liberation Sans", 120, '"Arial Black", Arial, sans-serif', { custom: false, weight: "900" })],
      body: [face("Liberation Serif", 400, '"Times New Roman", Times, serif', { custom: false })],
      button: [face("Liberation Sans", 60, '"Arial Bold", Arial, sans-serif', { custom: false, weight: "700" })],
    },
    files: [],
    rules: [],
    faces: [],
    loaded: [],
  });
  assert.equal(roles.heading.family, "Arial Black");
  assert.equal(roles.body.family, "Times New Roman");
  const times = families.find((f) => f.name === "Times New Roman");
  assert.equal(times.category, "serif");
  assert.deepEqual(times.free.map((f) => f.family), ["Tinos"]);
  // Arial Black is its own name, not Arial: it does not borrow Arial's
  // metric-compatible match, which keeps Arial's line breaks and not its
  // own, also when Arial follows it in the stack. With no other match it
  // gets the plain default. Arial Bold is Arial, and keeps it.
  const black = families.find((f) => f.name === "Arial Black");
  assert.deepEqual(black.free.map((f) => f.family), ["Inter"]);
  assert.match(black.free[0].basis, /could not be measured/);
  assert.equal(roles.button.family, "Arial Bold");
  const bold = families.find((f) => f.name === "Arial Bold");
  assert.deepEqual(bold.free.map((f) => f.family), ["Arimo"]);
  assert.match(bold.free[0].basis, /^metric-compatible with Arial/);
});

test("a font on the visitor's computer that the CSS names as one word, like a PostScript name, is named and grouped as its family", () => {
  // Bootstrap's code stack, and a heading cut named next to its family.
  const { roles, families } = buildFamilies({
    pageUrl: PAGE,
    roles: {
      heading: [face("Liberation Sans", 120, '"HelveticaNeue-Bold", "Helvetica Neue", Helvetica, Arial, sans-serif', { custom: false, weight: "700" })],
      body: [face("Liberation Sans", 400, '"Helvetica Neue", Helvetica, Arial, sans-serif', { custom: false })],
      code: [face("DejaVu Sans Mono", 80, 'SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace', { custom: false })],
    },
    files: [],
    rules: [],
    faces: [],
    loaded: [],
  });
  assert.equal(roles.heading.family, "Helvetica Neue");
  assert.equal(roles.heading.key, roles.body.key, "the heading cut is one family with the body's");
  assert.equal(roles.code.family, "SF Mono");
  assert.deepEqual(families.map((f) => f.name), ["Helvetica Neue", "SF Mono"]);
  assert.deepEqual(families[1].free.map((f) => f.family), ["JetBrains Mono", "IBM Plex Mono"]);
});

test("a heavy cut the CSS names as one word, like Arial-Black, is a family of its own, and the free match of each family does not hang on the order of the roles", () => {
  const read = (heading, body) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: {
        heading: [face("Liberation Sans", 120, heading, { custom: false, weight: "700" })],
        body: [face("Liberation Sans", 400, body, { custom: false })],
      },
      files: [],
      rules: [],
      faces: [],
      loaded: [],
    });
  const match = ({ families }, name) => families.find((f) => f.name === name).free.map((f) => f.family);
  for (const [heading, body, names] of [
    ["Arial-Black, sans-serif", "Arial, sans-serif", ["Arial Black", "Arial"]],
    ["Arial, sans-serif", "Arial-Black, sans-serif", ["Arial", "Arial Black"]],
    ["Arial-BlackItalic, sans-serif", "Arial, sans-serif", ["Arial Black", "Arial"]],
  ]) {
    const kit = read(heading, body);
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family], names, `${heading} over ${body}`);
    assert.deepEqual(match(kit, "Arial"), ["Arimo"], `plain Arial keeps its metric match: ${heading} over ${body}`);
    assert.deepEqual(match(kit, "Arial Black"), ["Inter"], `Arial Black does not take Arial's: ${heading} over ${body}`);
  }
  // A heavy cut in one role's stack does not reach the names of another
  // role's stack: Helvetica in the body's stack follows no cut there.
  const kit = read('"Acme Display", "Arial Black", sans-serif', '"Acme Display", Helvetica, sans-serif');
  assert.equal(kit.roles.heading.key, kit.roles.body.key);
  assert.deepEqual(match(kit, "Acme Display"), ["Inter", "Arimo"]);
  // A cut that is no heavy weight still goes with its family.
  assert.equal(read('"HelveticaNeue-Bold", Helvetica, sans-serif', '"Helvetica Neue", sans-serif').roles.heading.family, "Helvetica Neue");
  assert.equal(read("HelveticaNeue-Black, sans-serif", '"Helvetica Neue", sans-serif').roles.heading.family, "Helvetica Neue Black");
});

test("families of one role with as many files stand in one order whichever of their files came first: the one that role draws the most text with, then by name, and families two roles use stand as the first of those roles uses them", () => {
  const alpha = file("https://cdn.acme.com/fonts/alpha.woff2", { 1: "Alpha Grotesk" });
  const beta = file("https://cdn.acme.com/fonts/beta.woff2", { 1: "Beta Serif" });
  const delta = file("https://cdn.acme.com/fonts/delta.woff2", { 1: "Delta Mono" });
  const gamma = file("https://cdn.acme.com/fonts/gamma.woff2", { 1: "Gamma Slab" });
  const named = new Map([
    [alpha, "Alpha Grotesk"],
    [beta, "Beta Serif"],
    [delta, "Delta Mono"],
    [gamma, "Gamma Slab"],
  ]);
  // The faces of a role come with the most text first, as readRole() gives them.
  const read = (files, alphaGlyphs, betaGlyphs) =>
    buildFamilies({
      pageUrl: PAGE,
      roles: {
        heading: [face("Alpha Grotesk", alphaGlyphs, '"Alpha Grotesk", sans-serif'), face("Beta Serif", betaGlyphs, '"Beta Serif", serif')].sort((a, b) => b.glyphs - a.glyphs),
      },
      files,
      rules: [...named].map(([f, name]) => rule(name, f.urls[0])),
      faces: [],
      loaded: [{ family: "Alpha Grotesk" }, { family: "Beta Serif" }],
    }).families.map((f) => f.name);
  // The two families no role uses come last, by name: nothing else tells them apart.
  for (const files of [
    [alpha, beta, delta, gamma],
    [beta, alpha, gamma, delta],
    [gamma, delta, beta, alpha],
    [delta, gamma, alpha, beta],
  ]) {
    const came = files.map((f) => named.get(f)).join(", ");
    assert.deepEqual(read(files, 60, 240), ["Beta Serif", "Alpha Grotesk", "Delta Mono", "Gamma Slab"], `the headings' main family first, files came as ${came}`);
    assert.deepEqual(read(files, 240, 60), ["Alpha Grotesk", "Beta Serif", "Delta Mono", "Gamma Slab"], `the headings' main family first, files came as ${came}`);
  }
  // Two roles use the two families the other way round: the first role that
  // uses them, the headings, decides. And of the two that no role uses, PT
  // Serif stands before Pacifico by name, where by key it would stand after.
  const pt = file("https://cdn.acme.com/fonts/pt.woff2", { 1: "PT Serif" });
  const pacifico = file("https://cdn.acme.com/fonts/pacifico.woff2", { 1: "Pacifico" });
  const names = new Map([[pt, "PT Serif"], [pacifico, "Pacifico"], [alpha, "Alpha Grotesk"], [beta, "Beta Serif"]]);
  for (const files of [
    [pt, pacifico, alpha, beta],
    [beta, alpha, pacifico, pt],
  ]) {
    const { families } = buildFamilies({
      pageUrl: PAGE,
      roles: {
        heading: [face("Beta Serif", 240, '"Beta Serif", serif'), face("Alpha Grotesk", 60, '"Alpha Grotesk", sans-serif')],
        body: [face("Alpha Grotesk", 900, '"Alpha Grotesk", sans-serif'), face("Beta Serif", 300, '"Beta Serif", serif')],
      },
      files,
      rules: [...names].map(([f, name]) => rule(name, f.urls[0])),
      faces: [],
      loaded: [{ family: "Alpha Grotesk" }, { family: "Beta Serif" }],
    });
    assert.deepEqual(families.map((f) => f.name), ["Beta Serif", "Alpha Grotesk", "PT Serif", "Pacifico"], `files came as ${files.map((f) => names.get(f)).join(", ")}`);
  }
});

test("the check of which characters a web font has glyphs for holds the run's time: four files whose cmap has 350000 groups and text in 20000 characters take a moment, and once the run's time has run out the note is the one on a late font, with no check", () => {
  // In a process of its own, killed after 60 s, as code that looks at
  // every group for every character takes minutes.
  const script = `
const crypto = require("node:crypto");
const { buildFamilies } = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/families"))});
const { describeFont } = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/sfnt"))});
const { interAs, cmap12 } = require(${JSON.stringify(path.join(__dirname, "helpers"))});
const font = interAs({ names: { 1: "Bomb" }, cmap: cmap12(350000) });
const files = [1, 2, 3, 4].map((n) => {
  const url = "https://www.acme.com/fonts/bomb-" + n + ".ttf";
  return { sha: crypto.createHash("sha1").update(font).update(url).digest("hex"), urls: [url], buffer: font, font: describeFont(font) };
});
let text = "";
for (let i = 0; i < 20000; i++) text += String.fromCodePoint(0x4e01 + 2 * i);
const stack = '"Bomb", sans-serif';
const face = { familyName: "Noto Sans CJK JP", postScriptName: "", custom: false, glyphs: 20000, italicGlyphs: 0, weights: { 400: 20000 }, stacks: { [stack]: 20000 }, nodes: [{ text, length: text.length, system: 20000 }] };
const started = Date.now();
const { notes } = buildFamilies({ pageUrl: "https://www.acme.com/", roles: { body: [face] }, files, rules: files.map((file) => ({ family: "Bomb", weight: "400", style: "normal", unicodeRange: "", urls: file.urls })), faces: [], loaded: [{ family: "Bomb" }] });
console.log(JSON.stringify({ ms: Date.now() - started, notes }));
`;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 0, `${run.error || ""} ${run.signal || ""} ${run.stderr}`);
  const { ms, notes } = JSON.parse(run.stdout);
  assert.deepEqual(notes, ["Some of the body text was drawn with Noto Sans CJK JP, a fallback, as Bomb has no glyphs for those characters. That text is counted as Bomb, the font the site asks for."]);
  assert.ok(ms < 10_000, `${ms} ms`);
  // A run whose time has run out by then: the files are not looked at, and
  // the note says what it said before the check.
  const inter = file("https://www.acme.com/fonts/inter.ttf", { 1: "Acme Latin" });
  const stack = '"Acme Latin", "Noto Sans CJK JP", sans-serif';
  setTimeLimit(-1);
  try {
    const { notes: late } = buildFamilies({ pageUrl: PAGE, roles: { heading: [face("Noto Sans CJK JP", 9, stack, { custom: false, nodes: [["日本語の見出しです", 9]] })] }, files: [inter], rules: [rule("Acme Latin", inter.urls[0])], faces: [], loaded: [{ family: "Acme Latin" }] });
    assert.deepEqual(late, ["Some of the headings were drawn with Noto Sans CJK JP, a fallback, because Acme Latin loaded too late for them. That text is counted as Acme Latin, the font the site asks for."]);
  } finally {
    setTimeLimit(120_000);
  }
});

// The digest of a file's bytes, as the kit gives a file's sha.
const digest = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// A file as the kit has it, known by the digest of its bytes.
const fileOf = (buffer, url) => ({ sha: digest(buffer), urls: [url], buffer, font: describeFont(buffer) });

// Inter with another weight class, and another x-height when one is given,
// in its OS/2 table.
function weighted(names, weight, xHeight) {
  const out = Buffer.from(interAs({ names }));
  const count = out.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    if (out.toString("latin1", at, at + 4) !== "OS/2") continue;
    const offset = out.readUInt32BE(at + 8);
    out.writeUInt16BE(weight, offset + 4);
    if (xHeight !== undefined) out.writeInt16BE(xHeight, offset + 86);
  }
  return out;
}

// Inter as weighted makes it, with the italic bit of its OS/2 table's
// fsSelection set where italic is given, and another cmap where one is.
function shaped(names, { weight = 400, italic = false, xHeight, cmap } = {}) {
  const out = Buffer.from(interAs({ names, cmap }));
  const count = out.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    if (out.toString("latin1", at, at + 4) !== "OS/2") continue;
    const offset = out.readUInt32BE(at + 8);
    out.writeUInt16BE(weight, offset + 4);
    if (italic) out.writeUInt16BE(out.readUInt16BE(offset + 62) | 1, offset + 62);
    if (xHeight !== undefined) out.writeInt16BE(xHeight, offset + 86);
  }
  return out;
}

// Every order of a list: all of them for up to four items, else each
// rotation of the list and of its reverse.
function orders(items) {
  if (items.length > 4) return [items, [...items].reverse()].flatMap((list) => list.map((_, at) => [...list.slice(at), ...list.slice(0, at)]));
  if (items.length <= 1) return [items];
  return items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]));
}

// What buildFamilies gives, each file without its bytes: its sha stands for
// them, and they would make a long message of a difference.
const view = ({ roles, families, notes }) => ({ roles, families: families.map((family) => ({ ...family, files: family.files.map(({ buffer, ...rest }) => rest) })), notes });

// buildFamilies for one scan with its files and the faces Chrome loaded in
// every order, and its rules as given and the other way round: one result,
// which is given back. The order of the files and of the faces is the
// network's and Chrome's, and means nothing; the rules come in the order
// readRules gives them, which decides where a file is declared under two
// names, so a scan with such a file keeps them as given (turnRules: false).
function inEveryOrder(what, scan, { turnRules = true } = {}) {
  const first = view(buildFamilies(scan));
  for (const files of orders(scan.files)) {
    for (const faces of orders(scan.faces)) {
      for (const rules of turnRules ? [scan.rules, [...scan.rules].reverse()] : [scan.rules]) {
        const name = (list, of) => list.map(of).join(" ");
        const said = `${what}: files ${name(files, (f) => f.urls[0].split("/").pop())}; faces ${name(faces, (f) => f.family)}${rules === scan.rules ? "" : "; rules turned"}`;
        assert.deepEqual(view(buildFamilies({ ...scan, files, faces, rules })), first, said);
      }
    }
  }
  return first;
}

test("a family's files stand by weight, slant and unicode-range, then by their first address, whatever order they came in, so that the latin and latin-ext parts of one weight keep their names in files/, and its CSS names stand by their text", () => {
  // The latin part's address sorts after the latin-ext part's.
  const latin = file("https://cdn.acme.com/fonts/z-latin.woff2", { 1: "Acme Sans", 5: "Version 1.0 latin" });
  const ext = file("https://cdn.acme.com/fonts/a-ext.woff2", { 1: "Acme Sans", 5: "Version 1.0 latin-ext" });
  const split = inEveryOrder("latin and latin-ext", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
    files: [latin, ext],
    rules: [
      { ...rule("Acme Sans", ext.urls[0]), unicodeRange: "U+0100-024F" },
      { ...rule("Acme Sans", latin.urls[0]), unicodeRange: "U+0000-00FF" },
    ],
    faces: [],
    loaded: [{ family: "Acme Sans" }],
  });
  assert.deepEqual(
    split.families[0].files.map((f) => [f.url, f.unicodeRange]),
    [
      [latin.urls[0], "U+0000-00FF"],
      [ext.urls[0], "U+0100-024F"],
    ],
  );
  // Two files of one weight and no unicode-range, each declared under a CSS
  // name of its own: by address, and the names by text, where the file
  // whose address sorts first gives the name that sorts last.
  const text = file("https://cdn.acme.com/fonts/a-text.woff2", { 1: "Acme Sans", 5: "Version 1.0 text" });
  const caption = file("https://cdn.acme.com/fonts/z-caption.woff2", { 1: "Acme Sans", 5: "Version 1.0 caption" });
  const plain = inEveryOrder("two files of one weight", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
    files: [text, caption],
    rules: [rule("Acme Sans", text.urls[0]), rule("Acme Caption", caption.urls[0])],
    faces: [],
    loaded: [{ family: "Acme Sans" }, { family: "Acme Caption" }],
  });
  assert.deepEqual(plain.families[0].files.map((f) => f.url), [text.urls[0], caption.urls[0]]);
  assert.deepEqual(plain.families[0].cssNames, ["Acme Caption", "Acme Sans"]);
});

test("a family's license is never more permissive than one of its files lets it be, whatever order its files came in: a file that states a commercial license stands before one that states an open license and says more, a file that states a license before one that states none, then the one that says the most, of files that say as much the more restrictive verdict and then the statement more files carry decide, and the embedding is the most restrictive a file gives", () => {
  const ofl = "This Font Software is licensed under the SIL Open Font License, Version 1.1.";
  const apache = "Licensed under the Apache License, Version 2.0.";
  const eula = "This font is licensed under the Acme Type EULA.";
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  const license = (what, files, name = "Acme Sans") =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face(name, 500, `"${name}", sans-serif`)] },
      files,
      rules: files.map((f) => rule(name, f.urls[0])),
      faces: [],
      loaded: [{ family: name }],
    }).families[0].license;
  // An open statement, its text and its address, which says more than a
  // commercial one, and whose address sorts first: 0.1.6 said open.
  const stated = license("an open and a commercial statement", [file(at("a-regular"), { 1: "Acme Sans", 13: ofl, 14: "https://openfontlicense.org" }), file(at("z-bold"), { 1: "Acme Sans", 13: eula })]);
  assert.deepEqual([stated.status, stated.basis, stated.text], ["commercial", `the font file says "${eula}"`, eula]);
  // Two open statements, one in two files: that one, though the other's
  // address sorts first.
  const carried = license("the statement more files carry", [file(at("a-one"), { 1: "Acme Sans", 13: ofl }), file(at("b-two"), { 1: "Acme Sans", 13: apache }), file(at("c-three"), { 1: "Acme Sans", 13: apache })]);
  assert.deepEqual([carried.status, carried.name], ["open", "Apache License"]);
  // A statement that is neither open nor commercial, and so unknown, and an
  // open one that says as much: the unknown one.
  const told = "Licensed to Acme for its web site.";
  const unknown = license("an open and an unknown statement", [file(at("a-open"), { 1: "Acme Sans", 13: ofl }), file(at("z-told"), { 1: "Acme Sans", 13: told })]);
  assert.deepEqual([unknown.status, unknown.text], ["unknown", told]);
  // Two files that state nothing, one for preview and print embedding: the
  // family is that, and commercial; both files are so with the family's
  // embedding, so the license is read from the one whose address sorts
  // first, which allows installing.
  const embedded = license("two files of other embedding", [
    file(at("z-print"), { 0: "Copyright 2019 Acme Type. All rights reserved.", 1: "Acme Sans", 9: "Ada Lovelace" }, 0x0004),
    file(at("a-install"), { 0: "Copyright 2024 The Acme Sans Project Authors", 1: "Acme Sans", 9: "Grace Hopper" }, 0x0000),
  ]);
  assert.deepEqual(
    [embedded.status, embedded.basis, embedded.embedding, embedded.copyright, embedded.designer],
    ["commercial", "the font file allows only preview and print embedding", "preview and print", "Copyright 2024 The Acme Sans Project Authors", "Grace Hopper"],
  );
  // A file that gives no embedding does not count.
  const none = file(at("a-none"), { 1: "Acme Sans" });
  assert.equal(license("a file with no embedding", [{ ...none, font: { ...none.font, embedding: "" } }, file(at("z-editable"), { 1: "Acme Sans" }, 0x0008)]).embedding, "editable");
  // A file's verdict is read as the family's is, with its source and its
  // listing. Two files from Google Fonts, an open library, one stating the
  // OFL and one a sentence that the source makes open: both open, so the
  // one whose address sorts first, and not the other, which without the
  // source would be unknown and more restrictive.
  const gstatic = (name) => `https://fonts.gstatic.com/s/acmesans/v1/${name}.woff2`;
  const served = license("an OFL file and one the source makes open", [file(gstatic("a"), { 1: "Acme Sans", 13: ofl }), file(gstatic("b"), { 1: "Acme Sans", 13: told })]);
  assert.deepEqual([served.status, served.name, served.basis, served.text], ["open", "SIL Open Font License", "the font file names the SIL Open Font License", ofl]);
  // The same for a family Fontsource lists under the OFL, from the site
  // itself: the listing makes the second open.
  const listed = license("an OFL file and one the listing makes open", [file(at("a-inter"), { 1: "Inter", 13: ofl }), file(at("b-inter"), { 1: "Inter", 13: told })], "Inter");
  assert.deepEqual([listed.status, listed.name, listed.basis, listed.text], ["open", "SIL Open Font License", "the font file names the SIL Open Font License", ofl]);
  // A file that states a license, here the address of the SIL Open Font
  // License alone, and one that states none and says as much, with a
  // copyright line and a maker: the first, though the second's verdict,
  // unknown, is the more restrictive. A file that states nothing never
  // overrules one that states a license. 0.1.6 took the file that came
  // first, so the family was open in one order and unknown in the other.
  const addressed = license("the address of a license and a file that states none", [file(at("a-address"), { 1: "Acme Sans", 14: "https://scripts.sil.org/OFL" }), file(at("z-silent"), { 0: "Copyright 2020 Acme", 1: "Acme Sans", 8: "Acme Type" })]);
  assert.deepEqual([addressed.status, addressed.url], ["open", "https://scripts.sil.org/OFL"]);
  // The OFL in a file whose address sorts last, beside one with a copyright
  // line alone.
  const plain = license("the OFL and a file that states none", [file(at("a-plain"), { 0: "Copyright 2020 Acme", 1: "Acme Sans" }), file(at("z-ofl"), { 1: "Acme Sans", 13: ofl })]);
  assert.deepEqual([plain.status, plain.basis], ["open", "the font file names the SIL Open Font License"]);
  // Of two files that state one license, the one that says more, with a
  // copyright line and a maker, though its address sorts last; and of two
  // that state none, the same.
  const fuller = license("one license, and more said beside it in one file", [file(at("a-ofl"), { 1: "Acme Sans", 13: ofl }), file(at("z-ofl-more"), { 0: "Copyright 2024 The Acme Sans Project Authors", 1: "Acme Sans", 8: "Acme Type", 13: ofl })]);
  assert.deepEqual([fuller.status, fuller.copyright], ["open", "Copyright 2024 The Acme Sans Project Authors"]);
  const silent = license("two files that state none, one with more said", [file(at("a-bare"), { 1: "Acme Sans" }), file(at("z-said"), { 0: "Copyright 2019 Acme Type", 1: "Acme Sans", 8: "Acme Type" })]);
  assert.deepEqual([silent.status, silent.copyright], ["unknown", "Copyright 2019 Acme Type"]);
});

test("a family's metrics come from the file CSS matching takes for weight 400 when two are as near to it, whatever order they came in: of a 300 and a 500 file the 500, of a 200 and a 600 file the 200", () => {
  const metricsOf = (what, files) =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
      files,
      rules: files.map((f) => ({ ...rule("Acme Sans", f.urls[0]), weight: String(f.font.weight) })),
      faces: [],
      loaded: [{ family: "Acme Sans" }],
    }).families[0].metrics;
  // The address of the file CSS matching does not take sorts first.
  const light = fileOf(weighted({ 1: "Acme Sans", 2: "Light" }, 300, 1000), "https://www.acme.com/fonts/a-light.woff2");
  const medium = fileOf(weighted({ 1: "Acme Sans", 2: "Medium" }, 500, 1200), "https://www.acme.com/fonts/z-medium.woff2");
  assert.notEqual(light.font.xHeight, medium.font.xHeight);
  assert.equal(metricsOf("300 and 500", [light, medium]).xHeight, medium.font.xHeight);
  const thin = fileOf(weighted({ 1: "Acme Sans", 2: "ExtraLight" }, 200, 1000), "https://www.acme.com/fonts/z-thin.woff2");
  const semibold = fileOf(weighted({ 1: "Acme Sans", 2: "SemiBold" }, 600, 1200), "https://www.acme.com/fonts/a-semibold.woff2");
  assert.equal(metricsOf("200 and 600", [thin, semibold]).xHeight, thin.font.xHeight);
});

test("a family's metrics come from an upright file before an italic one and from a file that can be measured before one that cannot, though it is nearer to 400 or as near, whatever order they came in and wherever their addresses sort", () => {
  const metricsOf = (what, files) =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
      files,
      rules: files.map((f) => ({ ...rule("Acme Sans", f.urls[0]), weight: String(f.font.weight), style: f.font.italic ? "italic" : "normal" })),
      faces: [],
      loaded: [{ family: "Acme Sans" }],
    }).families[0].metrics;
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  // An italic 400 whose address sorts first, beside an upright 400 of
  // another x-height.
  const italic = fileOf(shaped({ 1: "Acme Sans", 2: "Italic" }, { italic: true, xHeight: 1200 }), at("a-italic"));
  const upright = fileOf(shaped({ 1: "Acme Sans", 2: "Regular" }, { xHeight: 1000 }), at("z-upright"));
  assert.deepEqual([italic.font.italic, upright.font.italic], [true, false]);
  assert.notEqual(italic.font.xHeight, upright.font.xHeight);
  assert.equal(metricsOf("an italic and an upright 400", [italic, upright]).xHeight, upright.font.xHeight);
  // A 400 with no lowercase letters to measure, whose address sorts first,
  // beside a 700 that can be measured.
  const capitals = fileOf(shaped({ 1: "Acme Sans", 2: "Regular" }, { xHeight: 1200, cmap: cmap12(26, (i) => 0x41 + i) }), at("a-capitals"));
  const bold = fileOf(shaped({ 1: "Acme Sans", 2: "Bold" }, { weight: 700, xHeight: 1000 }), at("z-bold"));
  assert.deepEqual([capitals.font.lowercaseWidth, typeof bold.font.lowercaseWidth], [null, "number"]);
  assert.equal(metricsOf("a 400 that cannot be measured and a 700 that can", [capitals, bold]).xHeight, bold.font.xHeight);
});

test("a family's files stand by weight before slant, and by slant before their addresses, whatever order they came in, also where their addresses sort the other way", () => {
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  const regular = fileOf(shaped({ 1: "Acme Sans", 2: "Regular" }), at("z-regular"));
  const italic = fileOf(shaped({ 1: "Acme Sans", 2: "Italic" }, { italic: true }), at("m-italic"));
  const bold = fileOf(shaped({ 1: "Acme Sans", 2: "Bold" }, { weight: 700 }), at("a-bold"));
  const { families } = inEveryOrder("a regular, an italic and a bold file", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
    files: [regular, italic, bold],
    rules: [regular, italic, bold].map((f) => ({ ...rule("Acme Sans", f.urls[0]), weight: String(f.font.weight), style: f.font.italic ? "italic" : "normal" })),
    faces: [],
    loaded: [{ family: "Acme Sans" }],
  });
  assert.deepEqual(
    families[0].files.map((f) => [f.url, f.weight.min, f.italic]),
    [
      [regular.urls[0], 400, false],
      [italic.urls[0], 400, true],
      [bold.urls[0], 700, false],
    ],
  );
});

test("two files of a family at one address, as two answers of one address with other bytes, stand by their digests whatever order they came in", () => {
  const url = "https://www.acme.com/fonts/acme.woff2";
  const older = file(url, { 1: "Acme Sans", 5: "Version 1.0" });
  const newer = file(url, { 1: "Acme Sans", 5: "Version 1.1" });
  const { families } = inEveryOrder("two files at one address", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
    files: [older, newer],
    rules: [rule("Acme Sans", url)],
    faces: [],
    loaded: [{ family: "Acme Sans" }],
  });
  assert.deepEqual(
    families[0].files.map((f) => f.sha),
    [older.sha, newer.sha].sort(byText),
  );
});

test("families of one role stand with the one that has more files first, whatever order their files came in, and the one the role drew the most text with first only when they have as many", () => {
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  const alpha = file(at("alpha"), { 1: "Alpha Sans" });
  const betaLatin = file(at("beta-latin"), { 1: "Beta Sans", 5: "Version 1.0 latin" });
  const betaExt = file(at("beta-ext"), { 1: "Beta Sans", 5: "Version 1.0 latin-ext" });
  const { families } = inEveryOrder("a family of one file and one of two", {
    pageUrl: PAGE,
    roles: { body: [face("Alpha Sans", 600, '"Alpha Sans", sans-serif'), face("Beta Sans", 300, '"Beta Sans", sans-serif')] },
    files: [alpha, betaLatin, betaExt],
    rules: [rule("Alpha Sans", alpha.urls[0]), { ...rule("Beta Sans", betaLatin.urls[0]), unicodeRange: "U+0000-00FF" }, { ...rule("Beta Sans", betaExt.urls[0]), unicodeRange: "U+0100-024F" }],
    faces: [],
    loaded: [{ family: "Alpha Sans" }, { family: "Beta Sans" }],
  });
  assert.deepEqual(
    families.map((f) => [f.name, f.files.length]),
    [
      ["Beta Sans", 2],
      ["Alpha Sans", 1],
    ],
  );
});

test("the family of a face whose stack's one CSS name declares the files of two families is the one with more of the files found for it, whatever order they came in, also where the other's key sorts first", () => {
  const at = (name) => `https://cdn.acme.com/fonts/${name}.woff2`;
  const latin = file(at("brand-latin"), { 1: "Acme Sans" });
  const greek = file(at("brand-greek"), { 1: "Beta Serif", 5: "Version 1.0 greek" });
  const cyrillic = file(at("brand-cyrillic"), { 1: "Beta Serif", 5: "Version 1.0 cyrillic" });
  const counted = inEveryOrder("one CSS name over a file of one family and two of another", {
    pageUrl: PAGE,
    roles: { body: [face("Brand", 500, '"brand", sans-serif')] },
    files: [latin, greek, cyrillic],
    rules: [
      { ...rule("brand", latin.urls[0]), unicodeRange: "U+0000-00FF" },
      { ...rule("brand", greek.urls[0]), unicodeRange: "U+0370-03FF" },
      { ...rule("brand", cyrillic.urls[0]), unicodeRange: "U+0400-04FF" },
    ],
    faces: [],
    loaded: [{ family: "brand" }],
  });
  assert.equal(counted.roles.body.family, "Beta Serif");
});

test("a web font whose file was not caught, where the stack names no family the page declares or Chrome loaded, is named by the font's own name as Chrome tells it, read as a name in a font file is: trimmed, written composed, and Unnamed font where the font hides it or the name holds a symbol, where a hidden name gave a family named by what was left of it, a decomposed one stayed decomposed and one with the trade mark sign was a family of that name", () => {
  const named = (told) => {
    const { roles, families } = buildFamilies({ pageUrl: PAGE, roles: { body: [face(told, 100, '"Nowhere", sans-serif')] }, files: [], rules: [], faces: [], loaded: [] });
    return [roles.body.family, ...families.map((f) => [f.key, f.name, f.cssNames, f.missing])];
  };
  assert.deepEqual(named(".\u007f"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  assert.deepEqual(named("Cafe\u0301 Sans"), ["Caf\u00e9 Sans", ["cafesans", "Caf\u00e9 Sans", ["Caf\u00e9 Sans"], true]]);
  assert.deepEqual(named(".SF NS"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  assert.deepEqual(named("A\u202eB"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  // A name that holds a symbol other than +, as the trade mark sign, a
  // private-use character or a line separator is no name in a font file,
  // in 0.1.6 as now, and so none as Chrome tells it either. 0.1.6 named
  // the family of "Acme Sans" with the trade mark sign by it, key
  // acmesanstm.
  assert.deepEqual(named("Acme Sans\u2122"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  assert.deepEqual(named("Acme\ue000"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  assert.deepEqual(named("Acme\u2028Sans"), ["Unnamed font", ["unnamedfont", "Unnamed font", [], true]]);
  assert.deepEqual(named("Acme+Sans"), ["Acme+Sans", ["acmesans", "Acme+Sans", ["Acme+Sans"], true]]);
  assert.deepEqual(named("  Acme Sans  "), ["Acme Sans", ["acmesans", "Acme Sans", ["Acme Sans"], true]]);
  // A face Chrome gives no name keeps Unnamed font among its CSS names, as
  // in 0.1.6.
  assert.deepEqual(named(""), ["Unnamed font", ["unnamedfont", "Unnamed font", ["Unnamed font"], true]]);
});

test("where a family is served from is read from the address a rule picks, whatever order its files came in: a paid font service first, then the site itself, then another host, then an open library, then by text, and a web address before a data: address, so the license is never more permissive than one of its addresses lets it be", () => {
  const served = (what, files) => {
    const [family] = inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
      files,
      rules: files.map((f) => rule("Acme Sans", f.urls[0])),
      faces: [],
      loaded: [{ family: "Acme Sans" }],
    }).families;
    return [family.source, family.host, family.license.status];
  };
  const acme = (url, version) => file(url, { 1: "Acme Sans", 5: version });
  // In each pair the address the rule does not pick sorts first.
  assert.deepEqual(served("the site and another host", [acme("https://www.acme.com/fonts/acme-400.woff2", "own"), acme("https://a.example.net/acme-700.woff2", "other")]), ["self-hosted", "www.acme.com", "unknown"]);
  assert.deepEqual(served("a paid and an open source", [acme("https://fonts.gstatic.com/s/acmesans/v1/abc.woff2", "google"), acme("https://use.typekit.net/af/acme/000/l", "adobe")]), ["adobe", "use.typekit.net", "commercial"]);
  assert.deepEqual(served("another host and an open library", [acme("https://fonts.gstatic.com/s/acmesans/v1/abc.woff2", "google"), acme("https://z.example.net/acme.woff2", "other")]), ["third-party", "z.example.net", "unknown"]);
  // A font given as a data: address, whose key sorts before any web address
  // by text, and which has no host.
  const inline = { ...acme("https://www.acme.com/inline.woff2", "inline"), urls: ["data:sha1,0123456789abcdef0123456789abcdef01234567"] };
  assert.deepEqual(served("a data: address and the site", [inline, acme("https://www.acme.com/fonts/acme.woff2", "own")]), ["self-hosted", "www.acme.com", "unknown"]);
  // One file whose request was redirected from one host to another, both
  // other hosts: of two addresses of one rank, the least as text, though the
  // chain has it second.
  const redirected = { ...acme("https://z-cdn.example.net/acme.woff2", "redirected"), urls: ["https://z-cdn.example.net/acme.woff2", "https://a-cdn.example.org/acme.woff2"] };
  assert.deepEqual(served("a redirect from one other host to another", [redirected]), ["third-party", "a-cdn.example.org", "unknown"]);
});

test("a family of which no file was read lists the addresses of its files by their text, in fonts.json and in its note, is served from the address the rule picks, and says why its files were not read by the first of them, whatever order the page's rules gave them in", () => {
  const { UNREAD } = require("../skills/easyfontkit/scripts/lib/limits");
  const own = "https://www.acme.com/fonts/slowpoke-b.woff2";
  const other = "https://cdn.other.example/slowpoke-a.woff2";
  const slow = inEveryOrder("two files that did not load", {
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Serif", 120, "Slowpoke, Georgia, serif", { custom: false, weight: "800" })] },
    files: [],
    rules: [rule("Slowpoke", own), rule("Slowpoke", other)],
    faces: [],
    loaded: [],
    asked: [own, other],
  });
  const [slowpoke] = slow.families;
  assert.deepEqual([slowpoke.notLoaded, slowpoke.source, slowpoke.host], [[other, own], "self-hosted", "www.acme.com"]);
  assert.deepEqual(slow.notes, [
    `Some of the headings were drawn with Liberation Serif, a fallback, because Slowpoke's files ${other} and ${own} did not load while the page was read. That text is counted as Slowpoke, the font the site asks for. The kit has no file of it, so its license is unknown: try again later.`,
  ]);
  // Two files that came and were not usable font files, one an empty file.
  const empty = "https://www.acme.com/fonts/broken-b.woff2";
  const page = "https://cdn.other.example/broken-a.woff2";
  const broken = inEveryOrder("two files that were not usable", {
    pageUrl: PAGE,
    roles: { heading: [face("Liberation Serif", 120, "Broken, Georgia, serif", { custom: false, weight: "800" })] },
    files: [],
    rules: [rule("Broken", empty), rule("Broken", page)],
    faces: [],
    loaded: [],
    asked: [empty, page],
    skipped: [
      { url: page, label: page, reason: "it is not a font file" },
      { url: empty, label: empty, reason: "the server sent an empty file" },
    ],
  });
  const [unusable] = broken.families;
  assert.deepEqual([unusable.notUsable, unusable.source, unusable.host, unusable.license.basis], [[page, empty], "self-hosted", "www.acme.com", "its file was not a usable font file, so nothing in it could be read"]);
  assert.deepEqual(broken.notes, [
    `Some of the headings were drawn with Liberation Serif, a fallback, because Broken's files ${page} and ${empty} were not usable font files. That text is counted as Broken, the font the site asks for. The kit has no file of it, so its license is unknown.`,
  ]);
  // Two files not read, for two reasons.
  const big = "https://www.acme.com/big/a.ttf";
  const many = "https://www.acme.com/big/b.ttf";
  const notRead = inEveryOrder("two files not read", {
    pageUrl: PAGE,
    roles: { body: [face("Liberation Serif", 300, "B10, serif", { custom: false })] },
    files: [],
    rules: [rule("B10", many), rule("B10", big)],
    faces: [],
    loaded: [],
    asked: [many, big],
    unread: [
      { url: many, label: many, why: "budget", reason: UNREAD.budget[0] },
      { url: big, label: big, why: "big", reason: UNREAD.big[0] },
    ],
  });
  assert.deepEqual([notRead.families[0].notRead, notRead.families[0].license.basis], [[big, many], `its file was not read, as ${UNREAD.big[0]}`]);
  // Files Chrome loaded for a family, by its report of the faces, that were
  // not read: Adobe Fonts before the site, whatever order the faces came in.
  const typekit = "https://use.typekit.net/af/acme/000/l";
  const site = "https://www.acme.com/fonts/acme.woff2";
  const loaded = inEveryOrder("faces of files not read", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme", sans-serif')] },
    files: [],
    rules: [],
    faces: [site, typekit].map((src) => ({ family: "Acme", weight: "400", style: "normal", src, unicodeRange: "", platformFamily: "Acme Sans" })),
    loaded: [{ family: "Acme" }],
    asked: [site, typekit],
    unread: [site, typekit].map((url) => ({ url, label: url, why: "budget", reason: UNREAD.budget[0] })),
  });
  assert.deepEqual([loaded.families[0].notRead, loaded.families[0].source, loaded.families[0].host], [[typekit, site], "adobe", "use.typekit.net"]);
});

test("a family with no name is known by its file's digest, file- and its first 8 hex characters, or as many more as tell it from another such file, whatever order the files came in, where it was known by a count of the families made before it", () => {
  const first = file("https://cdn.acme.com/f/1001.woff2", { 1: "Webfont for web use only", 5: "first" });
  const second = file("https://cdn.acme.com/f/1002.woff2", { 1: "Webfont for web use only", 5: "second" });
  const named = file("https://cdn.acme.com/fonts/acme.woff2", { 1: "Acme Sans" });
  const { families } = inEveryOrder("two files with no name and one named", {
    pageUrl: PAGE,
    roles: { body: [face("Acme Sans", 500, '"Acme Sans", sans-serif')] },
    files: [first, second, named],
    rules: [rule("Acme Sans", named.urls[0])],
    faces: [],
    loaded: [{ family: "Acme Sans" }],
  });
  const ids = [first, second].map((f) => `file-${f.sha.slice(0, 8)}`).sort(byText);
  assert.deepEqual(
    families.map((f) => [f.key, f.name]),
    [["acmesans", "Acme Sans"], ...ids.map((id) => [id, "Unnamed font"])],
  );
  // Two digests that share their first 9 hex characters, and a third whose
  // address sorts between theirs, so that the files' own order does not
  // put the two side by side: each digest is told from its neighbours in
  // the digests' own order. Compared in the files' order, the two would be
  // one family, file-01234567, with two files.
  const twin = (sha, url) => ({ ...file(url, { 1: "Webfont for web use only" }), sha });
  const twins = [twin(`0123456789${"a".repeat(30)}`, "https://cdn.acme.com/f/a.woff2"), twin(`0123456780${"b".repeat(30)}`, "https://cdn.acme.com/f/c.woff2"), twin("f".repeat(40), "https://cdn.acme.com/f/b.woff2")];
  const shared = inEveryOrder("two digests that share 9 characters", { pageUrl: PAGE, roles: {}, files: twins, rules: [], faces: [], loaded: [] });
  assert.deepEqual(shared.families.map((f) => [f.key, f.files.length]), [["file-0123456780", 1], ["file-0123456789", 1], ["file-ffffffff", 1]]);
});

test("families with no name stand by their keys whatever order their files came in, where their files' addresses sort the other way round: the key is the last of what the families are put in order by, after the name, which they share", () => {
  // As in the kit, a file's sha is the digest of its bytes, which differ
  // here by a version string. Among the files at 1.woff2 to 12.woff2, the
  // first two whose order by address is the other way round from their
  // order by digest.
  const nameless = (n) => fileOf(interAs({ names: { 1: "", 5: `Version ${n}` } }), `https://cdn.acme.com/f/${n}.woff2`);
  const made = Array.from({ length: 12 }, (_, i) => nameless(i + 1)).sort((a, b) => byText(a.urls[0], b.urls[0]));
  let pair = null;
  for (let i = 0; i < made.length && !pair; i++) for (let j = i + 1; j < made.length && !pair; j++) if (made[i].sha > made[j].sha) pair = [made[i], made[j]];
  assert.ok(pair, "two files whose addresses and digests sort apart");
  const zeta = file("https://cdn.acme.com/f/zeta.woff2", { 1: "Zeta Sans" });
  const { families } = inEveryOrder("two files with no name beside a named one", { pageUrl: PAGE, roles: {}, files: [pair[0], pair[1], zeta], rules: [], faces: [], loaded: [] });
  assert.deepEqual(
    families.map((f) => [f.key, f.files[0].url]),
    [
      [`file-${pair[1].sha.slice(0, 8)}`, pair[1].urls[0]],
      [`file-${pair[0].sha.slice(0, 8)}`, pair[0].urls[0]],
      ["zetasans", zeta.urls[0]],
    ],
  );
});

test("a family whose files write its name in more than one way is named by the name most of its files carry, then by a file's own name before a CSS name, then by one in upper and lower case before one in one case, then by text, whatever order its files came in, where it took the name of the file that came first, and a name with ß or ı was a family apart from its capitals", () => {
  const nameOf = (what, files, css = "acme-sans") => {
    const { roles, families } = inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face("Acme Sans", 500, `"${css}", sans-serif`)] },
      files,
      rules: files.map((f) => rule(css, f.urls[0])),
      faces: [],
      loaded: [{ family: css }],
    });
    assert.deepEqual([families.length, roles.body.family], [1, families[0].name], what);
    return families[0].name;
  };
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  // In each case the file whose address sorts first carries the other name.
  assert.equal(nameOf("two cases", [file(at("a"), { 1: "ACME SANS" }), file(at("z"), { 1: "Acme Sans" })]), "Acme Sans");
  assert.equal(nameOf("two files in one case and one in two", [file(at("a"), { 1: "Acme Sans" }), file(at("b"), { 1: "ACME SANS" }), file(at("c"), { 1: "ACME SANS" })]), "ACME SANS");
  // A file that hides its name, named from the CSS as Acme Sans, and one
  // whose own name is in capitals.
  assert.equal(nameOf("a file's own name and a CSS name", [file(at("a"), { 1: "Webfont for web use only" }), file(at("z"), { 1: "ACME SANS" })], "Acme-Sans"), "ACME SANS");
  assert.equal(nameOf("two names in upper and lower case", [file(at("a"), { 1: "Acme sans" }), file(at("z"), { 1: "Acme Sans" })]), "Acme Sans");
  // One Greek name in capitals and in lower case: lower case writes Σ as ς
  // only at the end of the text, and the key writes ς as σ, so the two have
  // one key. In 0.1.6 every Greek name here had the empty key, so each pair
  // was one family then too, named by the file that came first.
  assert.equal(nameOf("one Greek name in capitals and in lower case", [file(at("a"), { 1: "ΟΔΟΣ ΣΑΝΣ" }), file(at("z"), { 1: "Οδος Σανς" })], "Odos Sans"), "Οδος Σανς");
  // One Greek name in lower case with its accents and in capitals, which
  // Greek writes without them: the marks after a Greek letter go as those
  // after a Latin letter do, so the two have one key.
  assert.equal(nameOf("one Greek name with its accents in lower case and in capitals", [file(at("a"), { 1: "ΕΛΛΗΝΙΚΑ" }), file(at("z"), { 1: "Ελληνικά" })], "Ellinika"), "Ελληνικά");
  assert.equal(nameOf("one Greek name of two words with its accents in lower case and in capitals", [file(at("a"), { 1: "ΕΛΛΗΝΙΚΟΣ ΣΑΝΣ" }), file(at("z"), { 1: "Ελληνικός Σανς" })], "Ellinikos Sans"), "Ελληνικός Σανς");
  // One Greek name in lower case with an iota subscript and in capitals,
  // which write the iota as a letter: the key writes the iota subscript as ι,
  // so both are ωιδη. Each is in one case, so the name is the first by text.
  assert.equal(nameOf("one Greek name with an iota subscript in lower case and in capitals", [file(at("a"), { 1: "ᾠδή" }), file(at("z"), { 1: "ὨΙΔΉ" })], "Odi"), "ὨΙΔΉ");
  // The same name in title case, whose ᾨ is a titlecase letter, neither
  // upper nor lower case, and counts as a capital: in upper and lower case,
  // it comes before the capitals, which sort first by text. So does ǅuro,
  // whose ǅ is one too, before DŽURO.
  assert.equal(nameOf("one Greek name in title case with a titlecase letter and in capitals", [file(at("a"), { 1: "ὨΙΔΉ" }), file(at("z"), { 1: "ᾨδή" })], "Odi"), "ᾨδή");
  assert.equal(nameOf("one name in title case with the titlecase letter ǅ and in capitals", [file(at("a"), { 1: "DŽURO" }), file(at("z"), { 1: "ǅuro" })], "Djuro"), "ǅuro");
  // One name with ß and one with ı, and each in capitals, which write them
  // SS and I, whose keys differed by those letters.
  assert.equal(nameOf("one name with ß and in capitals", [file(at("a"), { 1: "WEISS ANTIQUA" }), file(at("z"), { 1: "Weiß Antiqua" })], "Weiss"), "Weiß Antiqua");
  assert.equal(nameOf("one name with ı and in capitals", [file(at("a"), { 1: "KIRMIZI SANS" }), file(at("z"), { 1: "Kırmızı Sans" })], "Kirmizi"), "Kırmızı Sans");
});

// A file's own name with marks after its first letter was no name, so the
// file was named from the CSS: two files named กิน and กัน under one CSS name
// were one family, Kin, though their vowels, which Thai writes as marks, make
// them two names; and a file named ᾨδή written decomposed (Ω, U+0313, U+0345,
// δ, η, U+0301) was a family Odi apart from one named ὨΙΔΉ, though the two
// have one key, ωιδη.
test("a file whose own name has marks after its first letter, as a name in Thai or one written decomposed, is named by it, whatever order its files came in, where it was named from the CSS", () => {
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  const familiesOf = (what, files, css) =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [face(css, 500, `"${css}", sans-serif`)] },
      files,
      rules: files.map((f) => rule(css, f.urls[0])),
      faces: [],
      loaded: [{ family: css }],
    })
      .families.map((family) => [family.key, family.name, family.files.length])
      .sort((a, b) => byText(a[0], b[0]));
  assert.deepEqual(familiesOf("two names in Thai under one CSS name", [file(at("a"), { 1: "กิน" }), file(at("z"), { 1: "กัน" })], "Kin"), [
    ["กัน", "กัน", 1],
    ["กิน", "กิน", 1],
  ]);
  // The family is named by ᾨδή written composed, as a name is written as soon
  // as it is read; 0.1.6 named the file that writes it decomposed from the
  // CSS and gave ὨΙΔΉ a family of its own with the empty key.
  const odi = "ᾨδή".normalize("NFD");
  assert.deepEqual(familiesOf("one Greek name written decomposed and in capitals", [file(at("a"), { 1: "ὨΙΔΉ" }), file(at("z"), { 1: odi })], "Odi"), [["ωιδη", odi.normalize("NFC"), 2]]);
});

// Files that write one name composed and decomposed. 0.1.6 read no name
// with a mark after its first character, so it named the file that writes
// the name decomposed from the CSS, as one that hides its name. A name is
// written composed as soon as it is read, so the two spellings are one text
// and name the family.
test("a family whose files write its name composed and decomposed is named by the composed spelling, whatever order its files came in, where a file that wrote it decomposed was named from the CSS, as one that hides its name", () => {
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  for (const [css, name] of [["Cafe", "Café"], ["Viet", "Tiếng Việt"], ["Odi", "ᾨδή"], ["Rubik", "Rubík Sans"], ["Greek", "Ελληνικά"]]) {
    for (const [first, last] of [["NFC", "NFD"], ["NFD", "NFC"]]) {
      const files = [file(at("a"), { 1: name.normalize(first) }), file(at("z"), { 1: name.normalize(last) })];
      const { roles, families } = inEveryOrder(`${name}, the file that sorts first written ${first}`, {
        pageUrl: PAGE,
        roles: { body: [face(css, 500, `"${css}", sans-serif`)] },
        files,
        rules: files.map((f) => rule(css, f.urls[0])),
        faces: [],
        loaded: [{ family: css }],
      });
      assert.deepEqual(families.map((family) => [family.name, family.files.length]), [[name.normalize("NFC"), 2]], `${name}, ${first} first`);
      assert.equal(roles.body.family, name.normalize("NFC"), `${name}, ${first} first`);
    }
  }
});

// Persian spells words with the zero width non-joiner U+200C. A file whose
// own name had one was taken for one that hides its name and was named from
// the CSS, so files named ایران‌سنس and دست‌نویس under one CSS name were one
// family, Fa, with both files.
test("files whose own names are spelled with the zero width non-joiner, as two Persian names under one CSS name, are two families named by them, whatever order they came in, where they were one family named from the CSS", () => {
  const at = (name) => `https://www.acme.com/fonts/${name}.woff2`;
  const files = [file(at("a"), { 1: "ایران\u200cسنس" }), file(at("z"), { 1: "دست\u200cنویس" })];
  const { families } = inEveryOrder("two Persian names under one CSS name", {
    pageUrl: PAGE,
    roles: { body: [face("Fa", 500, '"Fa", sans-serif')] },
    files,
    rules: files.map((f) => rule("Fa", f.urls[0])),
    faces: [],
    loaded: [{ family: "Fa" }],
  });
  assert.deepEqual(
    families.map((family) => [family.key, family.name, family.files.length]).sort((a, b) => byText(a[0], b[0])),
    [
      ["ایرانسنس", "ایران\u200cسنس", 1],
      ["دستنویس", "دست\u200cنویس", 1],
    ],
  );
});

test("the family of a role is the one whose files drew the most of its text, then the one its stack names first, as the browser draws with the first family of a stack that has the glyphs, then by key, whatever order the files and the faces came in", () => {
  // Two families whose files hide their names behind one stand-in, with one
  // PostScript name, so that Chrome's name for the font finds both. Real
  // Chrome 155 gave the body Brand Display in 6 of 6 runs with the files in
  // one order, for a paragraph whose stack names Brand Text first.
  const display = file("https://cdn.acme.com/fonts/display.woff2", { 1: "Webfont for web use only", 5: "Version 1.0 display", 6: "Webfont" });
  const text = file("https://cdn.acme.com/fonts/text.woff2", { 1: "Webfont for web use only", 5: "Version 1.0 text", 6: "Webfont" });
  const hidden = inEveryOrder("two families behind one stand-in", {
    pageUrl: PAGE,
    roles: {
      heading: [face("Webfont for web use only", 100, '"Brand Display", sans-serif', { postScriptName: "Webfont" })],
      body: [face("Webfont for web use only", 500, '"Brand Text", "Brand Display", sans-serif', { postScriptName: "Webfont" })],
    },
    files: [display, text],
    rules: [rule("Brand Display", display.urls[0]), rule("Brand Text", text.urls[0])],
    faces: [],
    loaded: [{ family: "Brand Display" }, { family: "Brand Text" }],
  });
  assert.deepEqual([hidden.roles.heading.family, hidden.roles.body.family], ["Brand Display", "Brand Text"]);
  // One CSS family over the files of two families, split by unicode-range,
  // the face found by the stack: as many files each, at one place in it, so
  // by key. Text a font of the visitor's own drew under that stack counts as
  // the same family.
  const latin = file("https://cdn.acme.com/fonts/brand-latin.woff2", { 1: "Acme Sans" });
  const greek = file("https://cdn.acme.com/fonts/brand-greek.woff2", { 1: "Beta Serif" });
  const brand = (what, drawn) =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { body: [drawn] },
      files: [latin, greek],
      rules: [
        { ...rule("brand", latin.urls[0]), unicodeRange: "U+0000-00FF" },
        { ...rule("brand", greek.urls[0]), unicodeRange: "U+0370-03FF" },
      ],
      faces: [],
      loaded: [{ family: "brand" }],
    }).roles.body.family;
  assert.equal(brand("a web font found by the stack", face("Brand", 500, '"brand", sans-serif')), "Acme Sans");
  assert.equal(brand("a font of the visitor's own under the stack", face("Arial", 500, '"brand", sans-serif', { custom: false })), "Acme Sans");
  // Two families that drew as many glyphs of the headings in one node, in
  // either order of their faces: the one the stack names first, and with a
  // stack that names neither, by key.
  const alpha = file("https://cdn.acme.com/fonts/alpha.woff2", { 1: "Alpha Grotesk" });
  const beta = file("https://cdn.acme.com/fonts/beta.woff2", { 1: "Beta Serif" });
  const heading = (stack) =>
    [
      [face("Alpha Grotesk", 5, stack), face("Beta Serif", 5, stack)],
      [face("Beta Serif", 5, stack), face("Alpha Grotesk", 5, stack)],
    ].map((faces) => {
      const { roles } = buildFamilies({ pageUrl: PAGE, roles: { heading: faces }, files: [alpha, beta], rules: [rule("Alpha Grotesk", alpha.urls[0]), rule("Beta Serif", beta.urls[0])], faces: [], loaded: [{ family: "Alpha Grotesk" }, { family: "Beta Serif" }] });
      return [roles.heading.family, ...roles.heading.also];
    });
  assert.deepEqual(heading('"Beta Serif", "Alpha Grotesk", sans-serif'), [
    ["Beta Serif", "Alpha Grotesk"],
    ["Beta Serif", "Alpha Grotesk"],
  ]);
  assert.deepEqual(heading("sans-serif"), [
    ["Alpha Grotesk", "Beta Serif"],
    ["Alpha Grotesk", "Beta Serif"],
  ]);
  // A font of the visitor's own and a web font that drew as much of the
  // headings under one stack, in either order of their faces: the font of
  // the visitor's own stands where the name it was asked by stands, first,
  // and Acme Sans third, after the browser's sans serif.
  const acme = file("https://cdn.acme.com/fonts/acme.woff2", { 1: "Acme Sans" });
  const stack = '"Helvetica Neue", sans-serif, "Acme Sans"';
  const asked = [
    [face("Acme Sans", 50, stack), face("Liberation Sans", 50, stack, { custom: false, nodes: [] })],
    [face("Liberation Sans", 50, stack, { custom: false, nodes: [] }), face("Acme Sans", 50, stack)],
  ].map((faces) => {
    const { roles } = buildFamilies({ pageUrl: PAGE, roles: { heading: faces }, files: [acme], rules: [rule("Acme Sans", acme.urls[0])], faces: [], loaded: [{ family: "Acme Sans" }] });
    return [roles.heading.family, ...roles.heading.also];
  });
  assert.deepEqual(asked, [
    ["Helvetica Neue", "Acme Sans"],
    ["Helvetica Neue", "Acme Sans"],
  ]);
});

test("of two families that drew as much of a role's text under two stacks, as two paragraphs of as much text, the role is the one whose face readRole gives first, as the page has its first node first; of three, the families of one stack take the places its faces hold, in the order the stack names them, where they stood in the order of their first nodes", () => {
  const zeta = file("https://cdn.acme.com/fonts/zeta.woff2", { 1: "Zeta Sans" });
  const alpha = file("https://cdn.acme.com/fonts/alpha.woff2", { 1: "Alpha Sans" });
  const body = (faces) => {
    const { roles, families } = buildFamilies({ pageUrl: PAGE, roles: { body: faces }, files: [zeta, alpha], rules: [rule("Zeta Sans", zeta.urls[0]), rule("Alpha Sans", alpha.urls[0])], faces: [], loaded: [{ family: "Zeta Sans" }, { family: "Alpha Sans" }] });
    return [roles.body.family, ...roles.body.also, roles.body.stack, ...families.map((f) => f.name)];
  };
  // The first paragraph in Zeta Sans, the second in Alpha Sans: readRole
  // gives Zeta Sans first, as its first node comes first.
  const zetaFirst = face("Zeta Sans", 40, '"Zeta Sans", sans-serif');
  const alphaSecond = face("Alpha Sans", 40, '"Alpha Sans", sans-serif');
  assert.deepEqual(body([zetaFirst, alphaSecond]), ["Zeta Sans", "Alpha Sans", '"Zeta Sans", sans-serif', "Zeta Sans", "Alpha Sans"]);
  // The page the other way round.
  assert.deepEqual(body([alphaSecond, zetaFirst]), ["Alpha Sans", "Zeta Sans", '"Alpha Sans", sans-serif', "Alpha Sans", "Zeta Sans"]);
  // Three paragraphs of as much text: the first in Zeta Sans and the third
  // in Gamma Sans, under one stack that names Zeta Sans first, and the
  // second in Alpha Sans under its own. The families of that stack take the
  // places its paragraphs hold, the first and the third, Zeta Sans first as
  // the stack names it, and Alpha Sans keeps the second place: the body is
  // Zeta Sans, also Alpha Sans and Gamma Sans, as every run of 0.1.6 said
  // of such a page in real Chrome 155.
  const gamma = file("https://cdn.acme.com/fonts/gamma.woff2", { 1: "Gamma Sans" });
  const three = (faces) => {
    const named = [zeta, alpha, gamma];
    const { roles, families } = buildFamilies({ pageUrl: PAGE, roles: { body: faces }, files: named, rules: named.map((one) => rule(one.font.family, one.urls[0])), faces: [], loaded: named.map((one) => ({ family: one.font.family })) });
    return [roles.body.family, ...roles.body.also, roles.body.stack, ...families.map((f) => f.name)];
  };
  const shared = '"Zeta Sans", "Gamma Sans", sans-serif';
  const zetaOne = face("Zeta Sans", 4, shared);
  const alphaTwo = face("Alpha Sans", 4, '"Alpha Sans", sans-serif');
  const gammaThree = face("Gamma Sans", 4, shared);
  assert.deepEqual(three([zetaOne, alphaTwo, gammaThree]), ["Zeta Sans", "Alpha Sans", "Gamma Sans", shared, "Zeta Sans", "Alpha Sans", "Gamma Sans"]);
  // The page the other way round, Gamma Sans's paragraph first: the stack
  // still names Zeta Sans first, which takes the first of its places.
  // 0.1.6's buildFamilies gave the body Gamma Sans, also Alpha Sans and Zeta
  // Sans, the order of their first nodes.
  assert.deepEqual(three([gammaThree, alphaTwo, zetaOne]), ["Zeta Sans", "Alpha Sans", "Gamma Sans", shared, "Zeta Sans", "Alpha Sans", "Gamma Sans"]);
});

test("of two families whose files share the font name Chrome drew a role with, as files behind one stand-in do, the role is the one whose files have the glyphs of its text, as the browser draws each character with the first family of the stack that has it, whatever order the files came in, where it was the family of the file that came first", () => {
  // display.ttf has glyphs for Α to Ω and nothing else, text.ttf for the
  // printable ASCII characters and for Α to Ω. Real Chrome 155 drew the
  // Latin headings with text.ttf under a stack that names Brand Display
  // first. A character both files have a glyph for is drawn with the one
  // the stack names first, as CSS matches fonts.
  const standIn = { 1: "Webfont for web use only", 6: "Webfont" };
  const display = fileOf(interAs({ names: standIn, cmap: cmap12(25, (i) => 0x391 + i) }), "https://www.acme.com/fonts/display.ttf");
  const text = fileOf(interAs({ names: standIn, cmap: cmap12(120, (i) => (i < 95 ? 0x20 + i : 0x391 + i - 95)) }), "https://www.acme.com/fonts/text.ttf");
  const drawn = (glyphs, stack, words) => ({ ...face("Webfont for web use only", glyphs, stack, { postScriptName: "Webfont" }), nodes: words.map((one) => ({ text: one, length: one.length, system: 0 })) });
  const rolesOf = (what, heading, stack = '"Brand Display", "Brand Text", sans-serif') =>
    inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { heading: [drawn(15, stack, [heading])], body: [drawn(99, '"Brand Text", sans-serif', ["Every part of the work stays where the team can see it."])] },
      files: [display, text],
      rules: [rule("Brand Display", display.urls[0]), rule("Brand Text", text.urls[0])],
      faces: [],
      loaded: [{ family: "Brand Display" }, { family: "Brand Text" }],
    }).roles;
  const latin = rolesOf("a Latin heading", "Plan and launch");
  assert.deepEqual([latin.heading.family, latin.body.family], ["Brand Text", "Brand Text"]);
  // Greek capitals both files have: the family the stack names first draws
  // them, whichever it is, and not the one first by key.
  const greek = rolesOf("a heading in Greek capitals", "ΑΘΗΝΑ");
  assert.deepEqual([greek.heading.family, greek.body.family], ["Brand Display", "Brand Text"]);
  const textFirst = rolesOf("a heading in Greek capitals, Brand Text first", "ΑΘΗΝΑ", '"Brand Text", "Brand Display", sans-serif');
  assert.deepEqual([textFirst.heading.family, textFirst.body.family], ["Brand Text", "Brand Text"]);
});

test("a file that hides its name under more than one CSS name takes the one a role's stack names first, the roles in their order, whatever order Chrome told of the faces in, and with no stack naming any the first of its rules, then of the faces by family", () => {
  const hidden = file("https://www.acme.com/fonts/brand.woff2", { 1: "Webfont for web use only", 6: "Webfont" });
  const loadedAs = (family) => ({ family, weight: "400", style: "normal", src: hidden.urls[0], unicodeRange: "", platformFamily: "Webfont for web use only" });
  const drawn = (stack) => face("Webfont for web use only", 500, stack, { postScriptName: "Webfont" });
  const named = (what, roles, { rules = [], faces = [loadedAs("Brand Body"), loadedAs("Brand Text")] } = {}) =>
    inEveryOrder(what, { pageUrl: PAGE, roles, files: [hidden], rules, faces, loaded: [{ family: "Brand Body" }, { family: "Brand Text" }] }, { turnRules: false })
      .families.filter((f) => f.files.length)
      .map((f) => [f.key, f.name]);
  // Two names the page gave the file by script (new FontFace), which Chrome
  // tells of in an order of its own.
  assert.deepEqual(named("the body's stack names Brand Text", { body: [drawn('"Brand Text", "Brand Body", sans-serif')] }), [["brandtext", "Brand Text"]]);
  assert.deepEqual(named("a stack that names neither", { body: [drawn("sans-serif")] }), [["brandbody", "Brand Body"]]);
  assert.deepEqual(named("the headings before the body", { heading: [drawn('"Brand Body", sans-serif')], body: [drawn('"Brand Text", sans-serif')] }), [["brandbody", "Brand Body"]]);
  // Two @font-face rules of the page for the file: their order, the one
  // readRules gives them in, where no stack names either.
  const rules = [rule("Brand Text", hidden.urls[0]), rule("Brand Body", hidden.urls[0])];
  assert.deepEqual(named("two rules", { body: [drawn("sans-serif")] }, { rules, faces: [] }), [["brandtext", "Brand Text"]]);
  assert.deepEqual(named("two rules, the stack naming the second", { body: [drawn('"Brand Body", sans-serif')] }, { rules, faces: [] }), [["brandbody", "Brand Body"]]);
  // Only the faces a role is read with name it: the headings drew 90 glyphs
  // with a font of the visitor's own and 10, under MIN_SHARE, with the file
  // under a stack naming Brand Text.
  const own = face("Liberation Serif", 90, "serif", { custom: false, nodes: [] });
  assert.deepEqual(named("a face under MIN_SHARE", { heading: [own, face("Webfont for web use only", 10, '"Brand Text", serif', { postScriptName: "Webfont" })], body: [drawn('"Brand Body", sans-serif')] }), [["brandbody", "Brand Body"]]);
  // A face's stacks the most used first: 70 glyphs under a stack naming
  // Brand Text, 30 under one naming Brand Body.
  const twoStacks = { ...drawn('"Brand Body", serif'), glyphs: 100, weights: { 400: 100 }, stacks: { '"Brand Body", serif': 30, '"Brand Text", serif': 70 } };
  assert.deepEqual(named("a face drawn under two stacks", { heading: [twoStacks] }), [["brandtext", "Brand Text"]]);
});

test("a file that hides its name takes the CSS name of a stack the browser drew it under, any of them, or, when no web font face drew with it, of the stack whose text a font of the visitor's own drew in its place, not one that lists that name only after a family the browser drew all of that text with, whatever order the files, the rules and the faces came in, where the body was said to be set in the name of the file's first rule", () => {
  // The headings are drawn with Acme Sans, whose stack lists Brand Body
  // after it; the body is drawn with the file that hides its name, under
  // a stack that names Brand Text. Real Chrome 155 drew it so.
  const acme = file("https://www.acme.com/fonts/acme.woff2", { 1: "Acme Sans" });
  const hidden = file("https://www.acme.com/fonts/brand.woff2", { 1: "Webfont for web use only", 6: "Webfont" });
  const { roles, families } = inEveryOrder("a fallback that names the file", {
    pageUrl: PAGE,
    roles: {
      heading: [face("Acme Sans", 15, '"Acme Sans", "Brand Body", sans-serif', { postScriptName: "OTS-derived-font" })],
      body: [face("Webfont for web use only", 99, '"Brand Text", sans-serif', { postScriptName: "Webfont" })],
    },
    files: [acme, hidden],
    rules: [rule("Acme Sans", acme.urls[0]), rule("Brand Text", hidden.urls[0]), rule("Brand Body", hidden.urls[0])],
    faces: [],
    loaded: [{ family: "Acme Sans" }, { family: "Brand Text" }, { family: "Brand Body" }],
  });
  assert.deepEqual(
    [roles.heading.family, roles.body.family, families.map((f) => [f.key, f.name, f.cssNames])],
    ["Acme Sans", "Brand Text", [["acmesans", "Acme Sans", ["Acme Sans"]], ["brandtext", "Brand Text", ["Brand Body", "Brand Text"]]]],
  );
  // The body drawn with the file under two stacks, the one it drew the most
  // text under naming none of the file's names: the other one names it.
  const twoStacks = { ...face("Webfont for web use only", 100, "sans-serif", { postScriptName: "Webfont" }), stacks: { "sans-serif": 70, '"Brand Text", sans-serif': 30 } };
  const second = inEveryOrder("the file drawn under two stacks", {
    pageUrl: PAGE,
    roles: { body: [twoStacks] },
    files: [hidden],
    rules: [rule("Brand Body", hidden.urls[0]), rule("Brand Text", hidden.urls[0])],
    faces: [],
    loaded: [{ family: "Brand Body" }, { family: "Brand Text" }],
  });
  assert.deepEqual(second.families.map((f) => [f.key, f.name]), [["brandtext", "Brand Text"]]);
  // The file came too late for all of the body's text, as with
  // font-display: optional on a first visit, so no web font face drew with
  // it: a font of the visitor's own drew the body under a stack that names
  // Brand Text, and that text counts as Brand Text. Real Chrome 155 drew a
  // page so; with the rule for Brand Body first the kit said the text was
  // set in Brand Body, the font the site asks for. Chrome had said it loaded
  // the two faces by the time the page was read, or had not.
  const text = "Every part of the work stays where the team can see it.";
  for (const loaded of [[], [{ family: "Brand Body" }, { family: "Brand Text" }]]) {
    const late = inEveryOrder(`a file that came too late${loaded.length ? ", its faces loaded" : ""}`, {
      pageUrl: PAGE,
      roles: { body: [face("Liberation Sans", 99, '"Brand Text", sans-serif', { custom: false, nodes: [[text, 99]] })] },
      files: [hidden],
      rules: [rule("Brand Body", hidden.urls[0]), rule("Brand Text", hidden.urls[0])],
      faces: [],
      loaded,
      asked: [hidden.urls[0]],
    });
    assert.deepEqual([late.roles.body.family, late.families.map((f) => [f.key, f.name])], ["Brand Text", [["brandtext", "Brand Text"]]]);
    assert.match(late.notes.join("\n"), /That text is counted as Brand Text, the font the site asks for/);
  }
  // A web font face drew with the file, and a font of the visitor's own
  // drew text whose stack asks for another of its names: the stack the
  // browser drew the file under names it, though the headings come first.
  const both = inEveryOrder("a web font face and a font of the visitor's own", {
    pageUrl: PAGE,
    roles: {
      heading: [face("Liberation Serif", 15, '"Brand Body", serif', { custom: false, nodes: [["Plan and launch", 15]] })],
      body: [face("Webfont for web use only", 99, '"Brand Text", sans-serif', { postScriptName: "Webfont" })],
    },
    files: [hidden],
    rules: [rule("Brand Body", hidden.urls[0]), rule("Brand Text", hidden.urls[0])],
    faces: [],
    loaded: [{ family: "Brand Body" }, { family: "Brand Text" }],
    asked: [hidden.urls[0]],
  });
  assert.deepEqual([both.roles.heading.family, both.roles.body.family, both.families.map((f) => [f.key, f.name])], ["Brand Text", "Brand Text", [["brandtext", "Brand Text"]]]);
});

test("1000 files that hide their names under two CSS names, drawn under a stack of 100000 names, all take the name that stack gives first, or with none the first of their rules' names, as do those a font of the visitor's own drew in their place", () => {
  const buffer = interAs({ names: { 1: "Webfont for web use only", 6: "Webfont" } });
  const font = describeFont(buffer);
  const files = Array.from({ length: 1000 }, (_, i) => ({ sha: `h${i}`, urls: [`https://www.acme.com/h${i}.woff2`], buffer, font }));
  const rules = files.flatMap((f) => ["Brand A", "Brand B"].map((family) => rule(family, f.urls[0])));
  const names = Array.from({ length: 100_000 }, (_, i) => `N${i}`);
  for (const [what, stack, custom, name] of [
    ["a font of the visitor's own, the stack naming neither", [...names, "serif"], false, "Brand A"],
    ["the files, the stack naming neither", [...names, "serif"], true, "Brand A"],
    ["the files, the stack naming Brand B last", [...names, "Brand B", "serif"], true, "Brand B"],
  ]) {
    const drawn = face(custom ? "Webfont for web use only" : "DejaVu Serif", 100, stack.join(", "), { custom, postScriptName: custom ? "Webfont" : "" });
    const { families } = buildFamilies({ pageUrl: PAGE, roles: { body: [drawn] }, files, rules, faces: [], loaded: [], asked: [] });
    assert.deepEqual(
      families.filter((f) => f.files.length).map((f) => [f.name, f.files.length]),
      [[name, 1000]],
      what,
    );
  }
});

test("the unicode-range a file takes from the faces Chrome loaded for it is that of the first face by family, address, weight, style and unicode-range, each as text, whatever order Chrome told of them in", () => {
  const brand = { ...file("https://www.acme.com/fonts/brand.woff2", { 1: "Brand Sans" }), urls: ["https://www.acme.com/fonts/brand.woff2", "https://www.acme.com/fonts/copy.woff2"] };
  const loadedAs = (more) => ({ family: "Brand Sans", weight: "400", style: "normal", src: brand.urls[0], unicodeRange: "", platformFamily: "Brand Sans", ...more });
  const rangeOf = (what, faces) =>
    inEveryOrder(what, { pageUrl: PAGE, roles: { body: [face("Brand Sans", 500, '"Brand Sans", sans-serif')] }, files: [brand], rules: [], faces, loaded: [{ family: "Brand Sans" }] }).families[0].files[0].unicodeRange;
  // In each pair, the face first by the term gives the range that sorts
  // last.
  assert.equal(rangeOf("by address", [loadedAs({ src: brand.urls[1], unicodeRange: "U+0000-00FF" }), loadedAs({ src: brand.urls[0], unicodeRange: "U+0100-024F" })]), "U+0100-024F");
  assert.equal(rangeOf("by weight", [loadedAs({ weight: "700", unicodeRange: "U+0000-00FF" }), loadedAs({ weight: "400", unicodeRange: "U+0100-024F" })]), "U+0100-024F");
  assert.equal(rangeOf("by style", [loadedAs({ style: "normal", unicodeRange: "U+0000-00FF" }), loadedAs({ style: "italic", unicodeRange: "U+0100-024F" })]), "U+0100-024F");
  assert.equal(rangeOf("by unicode-range", [loadedAs({ unicodeRange: "U+0100-024F" }), loadedAs({ unicodeRange: "U+0000-00FF" })]), "U+0000-00FF");
});

test("names written in another script are families of their own, as are two that share only a part in ASCII and two fonts of the visitor's own, and a name of symbols only, of a web font or of a font of the visitor's own, is known by its code points, where each two were one family, under the empty key, the key of their ASCII part, the key system or the name Unnamed font", () => {
  const two = (what, [a, b], at = "https://cdn.acme.com/fonts/") => {
    const one = file(`${at}one.woff2`, { 1: a });
    const other = file(`${at}other.woff2`, { 1: b });
    return inEveryOrder(what, {
      pageUrl: PAGE,
      roles: { heading: [face(a, 100, `"${a}", sans-serif`)], body: [face(b, 500, `"${b}", serif`)] },
      files: [one, other],
      rules: [rule(a, one.urls[0]), rule(b, other.urls[0])],
      faces: [],
      loaded: [{ family: a }, { family: b }],
    });
  };
  const seen = ({ roles, families }) => [roles.heading.family, roles.body.family, families.map((f) => [f.key, f.name, f.files.length])];
  assert.deepEqual(seen(two("two names in another script", ["思源黑体", "思源宋体"])), ["思源黑体", "思源宋体", [["思源黑体", "思源黑体", 1], ["思源宋体", "思源宋体", 1]]]);
  assert.deepEqual(seen(two("two names that share their ASCII part", ["思源黑体 CN", "思源宋体 CN"])), ["思源黑体 CN", "思源宋体 CN", [["思源黑体cn", "思源黑体 CN", 1], ["思源宋体cn", "思源宋体 CN", 1]]]);
  assert.deepEqual(seen(two("two names of symbols only", ["★", "☆"])), ["★", "☆", [["name-2605", "★", 1], ["name-2606", "☆", 1]]]);
  // The same two web families with no file caught, and with their files not
  // read: named as their CSS names are, where both were one family, Unnamed
  // font, with both roles.
  const { UNREAD } = require("../skills/easyfontkit/scripts/lib/limits");
  const star = "https://cdn.acme.com/fonts/star.woff2";
  const white = "https://cdn.acme.com/fonts/white-star.woff2";
  const symbols = (what, more) =>
    seenAs(
      inEveryOrder(what, {
        pageUrl: PAGE,
        roles: { heading: [face("★", 100, '"★", serif')], body: [face("☆", 500, '"☆", serif')] },
        files: [],
        rules: [],
        faces: [],
        loaded: [{ family: "★" }, { family: "☆" }],
        ...more,
      }),
    );
  const seenAs = ({ roles, families }) => [roles.heading.family, roles.body.family, families.map((f) => [f.key, f.name, f.cssNames, f.roles])];
  const expected = ["★", "☆", [["name-2605", "★", ["★"], ["heading"]], ["name-2606", "☆", ["☆"], ["body"]]]];
  assert.deepEqual(symbols("two names of symbols only, no file caught", {}), expected);
  assert.deepEqual(symbols("two names of symbols only, their files not read", { rules: [rule("★", star), rule("☆", white)], asked: [star, white], unread: [star, white].map((url) => ({ url, label: url, why: "budget", reason: UNREAD.budget[0] })) }), expected);
  // Two fonts of the visitor's own, which both had the key system.
  const { roles, families } = buildFamilies({
    pageUrl: PAGE,
    roles: { heading: [face("Noto Serif CJK JP", 100, '"游明朝", serif', { custom: false })], body: [face("Noto Sans CJK JP", 500, '"游ゴシック", sans-serif', { custom: false })] },
    files: [],
    rules: [],
    faces: [],
    loaded: [],
  });
  assert.deepEqual([roles.heading.family, roles.body.family, families.map((f) => [f.name, f.roles])], ["游明朝", "游ゴシック", [["游明朝", ["heading"]], ["游ゴシック", ["body"]]]]);
  // Two fonts of the visitor's own asked for by names of symbols only, the
  // headings by one and the body by the other, in both orders: two
  // families, known by system and the code points of their names, where
  // both had the id system and were one family with both roles, named after
  // the font of the headings.
  const ids = { "★": "systemname-2605", "☆": "systemname-2606" };
  for (const [a, b] of [
    ["★", "☆"],
    ["☆", "★"],
  ]) {
    const own = buildFamilies({
      pageUrl: PAGE,
      roles: { heading: [face("Liberation Serif", 100, `"${a}", serif`, { custom: false })], body: [face("Liberation Sans", 500, `"${b}", sans-serif`, { custom: false })] },
      files: [],
      rules: [],
      faces: [],
      loaded: [],
    });
    assert.deepEqual(
      [own.roles.heading.family, own.roles.body.family, own.families.map((f) => [f.key, f.name, f.roles])],
      [a, b, [[ids[a], a, ["heading"]], [ids[b], b, ["body"]]]],
      `${a} for the headings, ${b} for the body`,
    );
  }
  // A blank name keys empty too and keeps the id system: only a name that
  // is not empty is known by its code points.
  const blank = buildFamilies({ pageUrl: PAGE, roles: { heading: [face("", 100, '" "', { custom: false })] }, files: [], rules: [], faces: [], loaded: [] });
  assert.deepEqual(blank.families.map((f) => f.key), ["system"]);
});

test("a font the page made as a blob: address, known by its origin and its digest, is served from the site the origin names, or from the site itself when the origin has no host, as a sandboxed frame's, not from a data URL, and takes no name from its address, whatever order its files came in", () => {
  // As scanPage gives them: the faces Chrome loaded and the files under one
  // form of each blob: address (scan.js blobKey).
  const blob = (buffer) => ({ ...fileOf(buffer, ""), urls: [`blob:https://www.acme.com/sha1,${digest(buffer)}`] });
  const latin = blob(interAs({ names: { 1: "Brand Blob", 5: "latin" } }));
  const ext = blob(interAs({ names: { 1: "Brand Blob", 5: "ext" } }));
  const { families } = inEveryOrder("two blob files of one family and weight", {
    pageUrl: PAGE,
    roles: { body: [face("Brand Blob", 500, '"Brand Blob", sans-serif')] },
    files: [latin, ext],
    rules: [],
    faces: [
      { family: "Brand Blob", weight: "400", style: "normal", src: latin.urls[0], unicodeRange: "U+0000-00FF", platformFamily: "Brand Blob" },
      { family: "Brand Blob", weight: "400", style: "normal", src: ext.urls[0], unicodeRange: "U+0100-024F", platformFamily: "Brand Blob" },
    ],
    loaded: [{ family: "Brand Blob" }],
  });
  assert.deepEqual(
    [families.length, families[0].source, families[0].host, families[0].files.map((f) => [f.url, f.unicodeRange])],
    [1, "self-hosted", "www.acme.com", [[latin.urls[0], "U+0000-00FF"], [ext.urls[0], "U+0100-024F"]]],
  );
  // A file that hides its name, under no CSS name: a family with no name,
  // known by its digest, as the last part of its address is no name.
  const hidden = blob(interAs({ names: { 1: "Webfont for web use only" } }));
  const nameless = inEveryOrder("a blob file that hides its name", { pageUrl: PAGE, roles: {}, files: [hidden], rules: [], faces: [], loaded: [] });
  assert.deepEqual(nameless.families.map((f) => [f.key, f.name, f.source, f.host]), [[`file-${hidden.sha.slice(0, 8)}`, "Unnamed font", "self-hosted", "www.acme.com"]]);
  // A sandboxed frame's blob: address names the origin null, which has no
  // host: the page made the font all the same, so it is served from the
  // site itself, from no host the kit can name, and is no data URL.
  const framed = { ...fileOf(interAs({ names: { 1: "Brand Frame" } }), "") };
  framed.urls = [`blob:null/sha1,${framed.sha}`];
  const frame = inEveryOrder("a blob file a sandboxed frame made", {
    pageUrl: PAGE,
    roles: { body: [face("Brand Frame", 500, '"Brand Frame", sans-serif')] },
    files: [framed],
    rules: [],
    faces: [{ family: "Brand Frame", weight: "400", style: "normal", src: framed.urls[0], unicodeRange: "", platformFamily: "Brand Frame" }],
    loaded: [{ family: "Brand Frame" }],
  });
  assert.deepEqual(frame.families.map((f) => [f.name, f.source, f.host]), [["Brand Frame", "self-hosted", ""]]);
});

test("of a family's addresses the browser refused, the note names the least as text, where it named the first of them", () => {
  const far = file("http://cdn.example/far-b.ttf", { 1: "Far Sans" });
  for (const urls of [
    ["http://cdn.example/far-b.ttf", "http://cdn.example/far-a.ttf"],
    ["http://cdn.example/far-a.ttf", "http://cdn.example/far-b.ttf"],
  ]) {
    const { notes } = buildFamilies({
      pageUrl: PAGE,
      roles: { heading: [face("Liberation Serif", 20, '"Far Font", serif', { custom: false, weight: "800", nodes: [["A heading", 20]] })] },
      files: [{ ...far, urls }],
      rules: urls.map((url) => rule("Far Font", url)),
      faces: [],
      loaded: [],
      refusedRead: urls.map((url) => ({ url, why: `CORS error: ${url.split("/").pop()}` })),
    });
    assert.match(notes[0], /refused Far Sans's file http:\/\/cdn\.example\/far-a\.ttf to the page's @font-face rule \(CORS error: far-a\.ttf\)/, urls.join(" "));
  }
});

test("a file that hides its name, answered under two addresses, is named after the same address, with the same key and the same name in files/, whatever order the answers came in", () => {
  // In a process of its own, with a stand-in for the browser, the requests
  // as readFiles gets them, and the kit as makeFontKit writes it.
  const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib");
  const script = `
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const chrome = require(${JSON.stringify(path.join(lib, "chrome.js"))});
const scan = require(${JSON.stringify(path.join(lib, "scan.js"))});
const { interAs } = require(${JSON.stringify(path.join(__dirname, "helpers"))});
let made = null;
chrome.launch = async () => ({ name: "chrome", sandboxed: false, proxy: { refused: [], refusedMore: 0 }, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => made;
const { makeFontKit } = require(${JSON.stringify(path.join(lib, "kit.js"))});
const body = interAs({ names: { 1: "Brand Web Use Only", 6: "BrandWebUseOnly" } });
const requests = [["1", "https://www.acme.com/fonts/brand-display.woff2"], ["2", "https://www.acme.com/assets/headline-font.woff2"]];
if (process.argv[1] === "turned") requests.reverse();
(async () => {
  const read = await scan.readFiles(new Map(requests.map(([id, url]) => [id, { urls: [url], status: 200, body: Promise.resolve(body), size: body.length, finished: true }])), new Map(), new Map(), new Map());
  const face = { familyName: "Brand Web Use Only", postScriptName: "BrandWebUseOnly", custom: true, glyphs: 100, italicGlyphs: 0, weights: { 400: 100 }, stacks: { "brand, sans-serif": 100 } };
  made = { pageUrl: "https://www.acme.com/", first: "https://www.acme.com/", answer: { status: 200, url: "https://www.acme.com/" }, failed: null, left: "", stalled: null, title: "Acme", challenge: "", roles: { body: [face] }, cut: [], ...read, rules: [], faces: [], loaded: [], asked: requests.map(([, url]) => url), labels: new Map(), tried: [], triedMore: 0 };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-hidden-"));
  try {
    const { dir } = await makeFontKit("https://www.acme.com/", { dir: path.join(parent, "kit") });
    const json = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8"));
    console.log(JSON.stringify({ body: json.roles.body.family, families: json.families.map((f) => [f.key, f.name, f.files.map((x) => [x.file, x.url])]), saved: fs.readdirSync(path.join(dir, "files")) }));
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
})();
`;
  const kits = ["as they came", "turned"].map((order) => {
    const run = spawnSync(process.execPath, ["-e", script, order], { encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `${order}: ${run.error || ""} ${run.signal || ""} ${run.stderr}`);
    return JSON.parse(run.stdout);
  });
  assert.deepEqual(kits[1], kits[0]);
  assert.deepEqual(kits[0], {
    body: "headline font",
    families: [["headlinefont", "headline font", [["files/headline-font-400.ttf", "https://www.acme.com/assets/headline-font.woff2"]]]],
    saved: ["headline-font-400.ttf"],
  });
});
