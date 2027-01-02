"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { fontFaceRules, decodeDataUrl, dataKey } = require("../skills/easyfontkit/scripts/lib/scan");

test("@font-face rules: family, weight, style, range and absolute addresses", () => {
  const css = `
    /* @font-face { font-family: Commented; src: url(no.woff2) } */
    @font-face {
      font-family: "Acme Sans";
      src: url("../fonts/acme.woff2?v=2") format("woff2"), url(/fonts/acme.woff) format("woff");
      font-weight: 100 900;
      font-style: normal;
      unicode-range: U+0000-00FF, U+0131;
    }
    @media (min-width: 1px) { @font-face { font-family: 'Acme Mono'; src: url('mono.ttf'); } }
    @font-face { font-family: Inline; src: url(data:font/woff2;base64,d09GMgABAAAA) format("woff2"); font-style: italic }
    @font-face { font-family: NoSource; font-weight: 400 }`;
  const rules = fontFaceRules(css, "https://cdn.acme.com/css/site.css");
  assert.deepEqual(
    rules.map((rule) => rule.family),
    ["Acme Sans", "Acme Mono", "Inline"],
  );
  assert.deepEqual(rules[0].urls, ["https://cdn.acme.com/fonts/acme.woff2?v=2", "https://cdn.acme.com/fonts/acme.woff"]);
  assert.equal(rules[0].weight, "100 900");
  assert.equal(rules[0].unicodeRange, "U+0000-00FF, U+0131");
  assert.deepEqual(rules[1].urls, ["https://cdn.acme.com/css/mono.ttf"]);
  assert.equal(rules[2].style, "italic", "the semicolon inside the data URL does not end the declaration");
  assert.equal(rules[2].urls[0], "data:font/woff2;base64,d09GMgABAAAA");
});

test("an address whose host is longer than any a font comes from is left out unread, where the parser took over a second for each of many letters past ASCII, and a long path is not", () => {
  const host = Array.from({ length: 60_000 }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919) % 20_000))).join("");
  const path = `${"a".repeat(3_000)}.woff2`;
  for (const start of ["https://", "https:/", "//", "\\\\\\\\", "ht\ntps://", " https://acme:pw@"]) {
    const [rule] = fontFaceRules(`@font-face { font-family: Long; src: url("${start}${host}.example/a.woff2"), url("${path}"), url("//acme.example/${path}") }`, "https://acme.example/");
    assert.deepEqual(rule.urls, [`https://acme.example/${path}`, `https://acme.example/${path}`], JSON.stringify(start));
  }
});

test("a quoted address of megabytes in a src, as a font given as a data: address and as the CSS object model writes every address, is read, where the pattern ran the regular expression engine out of stack from about 8 MB", () => {
  for (const mb of [8, 16]) {
    const font = `data:font/woff2;base64,${"QUJD".repeat((mb << 20) / 4)}`;
    for (const quote of ['"', "'"]) {
      // A quote in an address is written after a backslash.
      const rules = fontFaceRules(`@font-face { font-family: Big; src: url(${quote}${font}${quote}) format("woff2"), url(${quote}/fonts/a\\${quote}b.woff${quote}) }`, "https://acme.example/");
      assert.equal(rules.length, 1);
      assert.equal(rules[0].urls.length, 2);
      assert.equal(rules[0].urls[0].length, font.length);
      assert.equal(rules[0].urls[1], `https://acme.example/fonts/a/${quote === '"' ? "%22" : "'"}b.woff`);
    }
  }
});

test("a style sheet of many comments or @font-face blocks that never close, or a src of many url( openings that never close, is read in a moment, where the run took seconds for 320 KB of them and would take hours for the 64 MB it reads of style sheets, during which a stop signal waited", () => {
  const rule = "@font-face { font-family: Acme; src: url(/acme.woff2) } /* a comment */ ";
  // The last two inside one block, whose src they make.
  for (const [opening, start, end] of [
    ["/* a", "", ""],
    ["@font-face{", "", ""],
    ["url(", "@font-face { font-family: Slow; src: ", " }"],
    ['url("x', "@font-face { font-family: Slow; src: ", " }"],
  ]) {
    const text = rule + start + opening.repeat(Math.ceil(320_000 / opening.length)) + end;
    const started = Date.now();
    const rules = fontFaceRules(text, "https://acme.example/");
    const took = Date.now() - started;
    assert.deepEqual(
      rules.map((one) => [one.family, one.urls]),
      [["Acme", ["https://acme.example/acme.woff2"]]],
    );
    assert.ok(took < 1_000, `${opening}: ${took} ms`);
  }
});

test("data URLs decode to their bytes", () => {
  assert.equal(decodeDataUrl("data:font/woff2;base64,d09GMg==").toString("latin1"), "wOF2");
  assert.equal(decodeDataUrl("data:text/plain,a%20b").toString("latin1"), "a b");
  assert.equal(decodeDataUrl("not a data url"), null);
});

// A page's tab as record() listens to it: what the browser tells is given
// to it by tell(), and each font file's body is fetched from `bodies`, by
// its request's id, in the order the fetches were asked, as the browser
// answers on its pipe; an Error there is the browser's answer that it has
// no such body. fetched lists the ids asked for.
function tab(bodies) {
  const listeners = new Map();
  const fetched = [];
  return {
    fetched,
    on: (method, listener) => listeners.set(method, [...(listeners.get(method) || []), listener]),
    tell: (method, params) => (listeners.get(method) || []).forEach((listener) => listener(params)),
    send: async (method, { requestId }) => {
      fetched.push(requestId);
      if (bodies[requestId] instanceof Error) throw bodies[requestId];
      return { body: bodies[requestId].toString("base64"), base64Encoded: true };
    },
  };
}

test("the bodies of a page's font files are kept up to what a run keeps of one page, 200 MB: a file that what came over the network for it, with the bodies kept and those still coming, takes past that is not fetched, one whose body takes them past it is let go of as it comes, and their addresses are given apart, while a body that is no font file is let go of once read", async () => {
  const { record, readFiles } = require("../skills/easyfontkit/scripts/lib/scan");
  const { FONT_BYTES } = require("../skills/easyfontkit/scripts/lib/limits");
  const { unreadNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  const { fixture } = require("./helpers");
  const inter = fixture("inter-latin-400.woff2");
  // File 1 is Inter and files 2 to 6 are 400 bytes that are no font file,
  // with a run that keeps Inter and 1000 bytes more. Each comes over the
  // network as large as it is, but file 5, which comes packed to 100 bytes.
  // Files 1 to 5 are told of at once: 1, 2 and 3 come in what the run
  // keeps, 4 is not fetched, as with those still coming it would take more,
  // and 5 is fetched and let go of as it comes. File 6, told of once they
  // have come, is not fetched either.
  const junk = (n) => Buffer.alloc(400, n);
  const bodies = { 1: inter, 2: junk(2), 3: junk(3), 4: junk(4), 5: junk(5), 6: junk(6) };
  const sent = { 1: inter.length, 2: 400, 3: 400, 4: 400, 5: 100, 6: 400 };
  const cdp = tab(bodies);
  const recorded = record(cdp, inter.length + 1000);
  const url = (id) => `https://acme.example/fonts/${id}.woff2`;
  const finished = (id) => {
    cdp.tell("Network.requestWillBeSent", { requestId: id, type: "Font", request: { url: url(id) } });
    cdp.tell("Network.responseReceived", { requestId: id, type: "Font", response: { url: url(id), status: 200 } });
    cdp.tell("Network.loadingFinished", { requestId: id, encodedDataLength: sent[id] });
  };
  ["1", "2", "3", "4", "5"].forEach(finished);
  await new Promise((resolve) => setImmediate(resolve));
  finished("6");
  assert.deepEqual(cdp.fetched, ["1", "2", "3", "5"], "files 4 and 6 are not fetched");
  const read = await readFiles(recorded.fonts, recorded.inline);
  assert.deepEqual(
    read.files.map((file) => file.urls),
    [[url(1)]],
  );
  assert.deepEqual(read.skipped, [
    { url: url(2), label: url(2), reason: "not a font file" },
    { url: url(3), label: url(3), reason: "not a font file" },
  ]);
  assert.deepEqual(
    read.unread.map(({ url, why }) => [url, why]),
    [
      [url(4), "budget"],
      [url(5), "budget"],
      [url(6), "budget"],
    ],
  );
  assert.ok([...recorded.fonts.values()].every((font) => font.body === null), "no body is held once read");
  assert.equal(FONT_BYTES, 200 * 1024 * 1024);
  assert.deepEqual(unreadNotes(read.unread), [`3 font files, the first of them ${url(4)}, were not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page.`]);
  assert.deepEqual(unreadNotes(read.unread.slice(0, 1)), [`The font file ${url(4)} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page.`]);
});

test("the addresses that are not web addresses a page tries are kept each once, with each way it went, up to 50 addresses, so the notes count the rest of 26 frames at 26 such addresses as 23, and of 60 as at least 47, where 50 tellings of them were kept, which held 25 addresses as a frame tells of its address twice, and the notes counted 22 more for both", () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const { triedNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  // n frames, each at an address of its own, which the browser tells of as
  // asked and as started, and of which the first is asked again.
  const frames = (n) => {
    const cdp = tab({});
    const recorded = record(cdp);
    for (let i = 0; i < n; i++) {
      const url = `mailto:a${i}@example.invalid`;
      cdp.tell("Page.frameRequestedNavigation", { url });
      cdp.tell("Page.frameStartedNavigating", { url });
      cdp.tell("Page.frameRequestedNavigation", { url });
    }
    return recorded;
  };
  const counted = (n) => {
    const recorded = frames(n);
    return triedNotes(recorded.tried, { more: recorded.triedMore }).slice(3);
  };
  assert.deepEqual(counted(26), ["It tried 23 more addresses that are not web addresses as well."]);
  assert.deepEqual(counted(50), ["It tried 47 more addresses that are not web addresses as well."]);
  assert.deepEqual(counted(60), ["It tried at least 47 more addresses that are not web addresses as well."]);
  const sixty = frames(60);
  assert.equal(new Set(sixty.tried.map(({ url }) => url)).size, 50);
  assert.equal(sixty.tried.length, 100, "each of 50 addresses with each way it went once");
});

test("a font file whose body the browser no longer holds when it is asked for, as the browser lets go of the oldest it keeps once font files that come at the same moment pass its buffer, is given apart with that and noted apart from those past what a run keeps, where it was left out with no word", async () => {
  const { record, readFiles } = require("../skills/easyfontkit/scripts/lib/scan");
  const { unreadNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  const { fixture } = require("./helpers");
  const inter = fixture("inter-latin-400.woff2");
  // Files 1 and 2 come at once with Inter, file 3, and with file 5, which
  // the server answered with 404, and the browser has let go of their
  // bodies by the time they are asked for, as Chrome answers then. File 4,
  // told of once they have come, would take the run past what it keeps.
  const evicted = new Error("Request content was evicted from inspector cache");
  const cdp = tab({ 1: evicted, 2: evicted, 3: inter, 4: Buffer.alloc(1200, 4), 5: evicted });
  const recorded = record(cdp, inter.length + 1000);
  const url = (id) => `https://acme.example/fonts/${id}.ttf`;
  const finished = (id, size, status = 200) => {
    cdp.tell("Network.requestWillBeSent", { requestId: id, type: "Font", request: { url: url(id) } });
    cdp.tell("Network.responseReceived", { requestId: id, type: "Font", response: { url: url(id), status } });
    cdp.tell("Network.loadingFinished", { requestId: id, encodedDataLength: size });
  };
  finished("1", 400);
  finished("2", 400);
  finished("3", inter.length);
  finished("5", 100, 404);
  await new Promise((resolve) => setImmediate(resolve));
  finished("4", 1200);
  assert.deepEqual(cdp.fetched, ["1", "2", "3", "5"]);
  const read = await readFiles(recorded.fonts, recorded.inline);
  assert.deepEqual(
    read.files.map((file) => file.urls),
    [[url(3)]],
  );
  assert.deepEqual(read.skipped, [{ url: url(5), label: url(5), reason: "the server answered 404" }]);
  assert.deepEqual(
    read.unread.map(({ url: address, why }) => [address, why]),
    [
      [url(1), "dropped"],
      [url(2), "dropped"],
      [url(4), "budget"],
    ],
  );
  assert.deepEqual(unreadNotes(read.unread), [
    `The font file ${url(4)} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page.`,
    `2 font files, the first of them ${url(1)}, were not read, as the browser no longer held them when easyfontkit asked for them, which can happen when a page's font files come at the same moment.`,
  ]);
  assert.deepEqual(unreadNotes(read.unread.slice(0, 1)), [`The font file ${url(1)} was not read, as the browser no longer held it when easyfontkit asked for it, which can happen when a page's font files come at the same moment.`]);
});

test("a font file larger than a run reads of one, 64 MB, by its size as it comes unpacked, is not fetched and is given apart with why, as are those past what a run keeps of one page", async () => {
  const { record, readFiles } = require("../skills/easyfontkit/scripts/lib/scan");
  const { FILE_BYTES } = require("../skills/easyfontkit/scripts/lib/limits");
  const { unreadNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  const { fixture } = require("./helpers");
  const inter = fixture("inter-latin-400.woff2");
  assert.equal(FILE_BYTES, 64 * 1024 * 1024);
  // A run that reads 1000 bytes more than Inter of one file and keeps 1500
  // more than Inter in all. Files 1 and 2 come over the network packed to
  // 900 bytes, 1000 bytes more than a run reads of one as they come
  // unpacked, and are not fetched; file 3 is Inter, and file 4, Inter again
  // with bytes of its own after it, would take the run past what it keeps.
  const one = inter.length + 1000;
  const cdp = tab({ 1: Buffer.alloc(one + 1000), 2: Buffer.alloc(one + 1000), 3: inter, 4: Buffer.concat([inter, Buffer.alloc(900, 4)]) });
  const recorded = record(cdp, inter.length + 1500, one);
  const url = (id) => `https://acme.example/${id}.ttf`;
  for (const [id, size] of [["1", one + 1000], ["2", one + 1000], ["3", inter.length], ["4", inter.length + 900]]) {
    cdp.tell("Network.requestWillBeSent", { requestId: id, type: "Font", request: { url: url(id) } });
    cdp.tell("Network.responseReceived", { requestId: id, type: "Font", response: { url: url(id), status: 200 } });
    cdp.tell("Network.dataReceived", { requestId: id, dataLength: size, encodedDataLength: 900 });
    cdp.tell("Network.loadingFinished", { requestId: id, encodedDataLength: 900 });
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(cdp.fetched, ["3"], "files 1 and 2 are larger than a run reads of one, and file 4 takes it past what it keeps");
  const read = await readFiles(recorded.fonts, recorded.inline);
  assert.deepEqual(
    read.files.map((file) => file.urls),
    [[url(3)]],
  );
  assert.deepEqual(
    read.unread.map(({ url: address, label, why }) => [address, label, why]),
    [
      [url(1), url(1), "big"],
      [url(2), url(2), "big"],
      [url(4), url(4), "budget"],
    ],
  );
  assert.deepEqual(unreadNotes(read.unread), [
    `The font file ${url(4)} was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page.`,
    `2 font files, the first of them ${url(1)}, were not read, as each is larger than the 64 MB easyfontkit reads of one font file.`,
  ]);
  assert.deepEqual(unreadNotes(read.unread.slice(0, 1)), [`The font file ${url(1)} was not read, as it is larger than the 64 MB easyfontkit reads of one font file.`]);
});

test("a font the page gives as a data: address is read from the browser's request for it, once, within what a run keeps of one page and of one file, and known by a key: one past either is not read and is named by its media type and size, as is one that is no font file, and one the browser never asked for is not read", async () => {
  const { record, readFiles } = require("../skills/easyfontkit/scripts/lib/scan");
  const { unreadNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  const { fixture } = require("./helpers");
  const inter = fixture("inter-latin-400.woff2");
  const woff = fixture("inter-latin-400.woff");
  const data = (type, buffer) => `data:${type};base64,${buffer.toString("base64")}`;
  // A run that keeps Inter's WOFF2 and 4000 bytes more, and reads 1000
  // bytes more than its WOFF of one file. Inter's WOFF2 as a data: address,
  // asked for twice and told of as a face; a font of 3000 bytes that is no
  // font file; its WOFF, which takes the run past what it keeps; a file 1000
  // bytes larger than a run reads of one; and a font in the page's CSS the
  // browser never asks for.
  const one = woff.length + 1000;
  const good = data("font/woff2", inter);
  const junk = data("application/vnd.ms-fontobject", Buffer.alloc(3000, 1));
  const over = data("font/woff", woff);
  const big = data("font/ttf", Buffer.alloc(one + 1000, 2));
  const never = data("image/svg+xml", Buffer.alloc(100, 3));
  const cdp = tab({});
  const recorded = record(cdp, inter.length + 4000, one);
  [good, good, junk, over, big].forEach((address, i) => cdp.tell("Network.requestWillBeSent", { requestId: `d${i}`, type: "Font", request: { url: address } }));
  cdp.tell("CSS.fontsUpdated", { font: { fontFamily: "Inl", src: good } });
  assert.deepEqual(cdp.fetched, [], "nothing is fetched");
  assert.equal(recorded.faces[0].src, dataKey(good), "the face is known by the key");
  assert.ok(!JSON.stringify(recorded.faces).includes("base64"), "no data: address is kept");
  const read = await readFiles(recorded.fonts, recorded.inline);
  assert.deepEqual(
    read.files.map((file) => file.urls),
    [[dataKey(good)]],
  );
  assert.ok(!read.files.some((file) => file.urls.includes(dataKey(never))));
  assert.deepEqual(read.skipped, [{ url: dataKey(junk), label: "a font the page gave as a data: address (application/vnd.ms-fontobject, 3 KB)", reason: "not a font file" }]);
  // By their keys as text, not in the order the browser asked for them.
  assert.deepEqual(
    read.unread.map(({ url, label, why }) => [url, label, why]),
    [
      [dataKey(over), "a font the page gave as a data: address (font/woff, 30 KB)", "budget"],
      [dataKey(big), "a font the page gave as a data: address (font/ttf, 32 KB)", "big"],
    ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.ok([...recorded.inline.values()].every((font) => font.body === null), "no body is held once read");
  assert.deepEqual(unreadNotes(read.unread), [
    "A font the page gave as a data: address (font/woff, 30 KB) was not read, as the page's font files came to more than the 200 MB easyfontkit reads of one page.",
    "A font the page gave as a data: address (font/ttf, 32 KB) was not read, as it is larger than the 64 MB easyfontkit reads of one font file.",
  ]);
});

test("the @font-face rules the page's CSS object model gives stand a data: address in by its print and stop at the most characters given, so a page cannot make the run take its fonts' addresses whole", () => {
  const { cssomRules, dataPrint } = require("../skills/easyfontkit/scripts/lib/scan");
  const big = `data:font/woff2;base64,${"QUJD".repeat(1 << 18)}`;
  const rule = (family, src) => Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": family, src, "font-weight": "400", "font-style": "normal", "unicode-range": "" })[name] || "" } });
  class CSSFontFaceRule {}
  class CSSImportRule {}
  const sheet = { href: "https://acme.example/site.css", cssRules: [rule("Inl", `url("${big}") format("woff2"), url("https://acme.example/inl.woff2") format("woff2")`), rule("Plain", 'url("https://acme.example/plain.woff2")'), rule("Late", 'url("https://acme.example/late.woff2")')] };
  const run = (most) => new Function("CSSFontFaceRule", "CSSImportRule", "document", "location", `return (${cssomRules})(${most}, ${dataPrint});`)(CSSFontFaceRule, CSSImportRule, { styleSheets: [sheet] }, { href: "https://acme.example/" });
  const all = run(1e6);
  // Its length, and its first and last 64 characters.
  assert.equal(dataPrint(big), `data:easyfontkit,${big.length},data:font/woff2;base64,${"QUJD".repeat(10)}Q,${"QUJD".repeat(16)}`);
  assert.equal(dataPrint('data:font/ttf,a"b\\c)d e'), "data:easyfontkit,23,data:font/ttf,a_b_c_d_e,data:font/ttf,a_b_c_d_e");
  assert.deepEqual(
    all.map((one) => [one.family, one.src]),
    [
      ["Inl", `url("${dataPrint(big)}") format("woff2"), url("https://acme.example/inl.woff2") format("woff2")`],
      ["Plain", 'url("https://acme.example/plain.woff2")'],
      ["Late", 'url("https://acme.example/late.woff2")'],
    ],
  );
  // Given what the first two come to, the third is left out.
  const size = (one) => Object.values(one).reduce((sum, value) => sum + String(value).length, 0);
  assert.deepEqual(
    run(size(all[0]) + size(all[1])).map((one) => one.family),
    ["Inl", "Plain"],
  );
});

// A tab whose page has style sheets: what the browser tells is given to it
// by tell(), the text of a sheet is given from `texts` by its id, and a
// script run in the world of easyfontkit's own the tab gives, 7, is run on
// `page`, the stand-in for the page's own document with the classes of its
// rules, as the page would run it; in another world it gives nothing, as a
// page's own scripts can make it. asked lists the calls.
function sheetsTab(page, texts = {}) {
  const listeners = new Map();
  const asked = [];
  class CSSFontFaceRule {}
  class CSSImportRule {}
  return {
    asked,
    CSSFontFaceRule,
    on: (method, listener) => listeners.set(method, [...(listeners.get(method) || []), listener]),
    tell: (method, params) => (listeners.get(method) || []).forEach((listener) => listener(params)),
    send: async (method, params = {}) => {
      asked.push([method, params.styleSheetId || ""]);
      if (method === "CSS.getStyleSheetText") return { text: texts[params.styleSheetId] || "" };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Runtime.evaluate" && params.contextId !== 7) return { result: { value: [] } };
      if (method === "Runtime.evaluate") return { result: { value: new Function("CSSFontFaceRule", "CSSImportRule", "document", "location", `return ${params.expression};`)(CSSFontFaceRule, CSSImportRule, page(CSSFontFaceRule), { href: "https://acme.example/" }) } };
      return {};
    },
  };
}

test("a font the page gives as a data: address in a style sheet whose text is past what a run reads of style sheets is tied to the browser's request for it by the print the CSS object model gives of it, so a family whose font the browser could not use is no longer taken for one of the visitor's own", async () => {
  const { record, readRules, dataKey } = require("../skills/easyfontkit/scripts/lib/scan");
  const { CSS_BYTES } = require("../skills/easyfontkit/scripts/lib/limits");
  // A font of 3 MB that is no font file, as the browser asked for it, and
  // another the browser never asked for.
  const junk = `data:font/ttf;base64,${Buffer.alloc(3 << 20, 1).toString("base64")}`;
  const never = `data:font/ttf;base64,${Buffer.alloc(3 << 20, 2).toString("base64")}`;
  const rule = (CSSFontFaceRule, family, font) => Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": family, src: `url(${font}) format("truetype")` })[name] || "" } });
  // A small sheet's text gives a font as a data: address too, and is read.
  const small = "data:font/woff2;base64,d09GMgABAAAA";
  const cdp = sheetsTab((CSSFontFaceRule) => ({ styleSheets: [{ href: null, cssRules: [rule(CSSFontFaceRule, '"Junk"', junk), rule(CSSFontFaceRule, '"Never"', never)] }] }), { small: `@font-face { font-family: Small; src: url(${small}) format("woff2") } @font-face { font-family: Plain; src: url(/plain.woff2) }` });
  const recorded = record(cdp);
  cdp.tell("Network.requestWillBeSent", { requestId: "d1", type: "Font", request: { url: junk } });
  // The big sheet is longer than a run reads of style sheets, so its text
  // is not read and its rules come from the CSS object model alone.
  cdp.tell("CSS.styleSheetAdded", { header: { styleSheetId: "big", origin: "regular", length: CSS_BYTES + 1, sourceURL: "https://acme.example/" } });
  cdp.tell("CSS.styleSheetAdded", { header: { styleSheetId: "small", origin: "regular", length: 120, sourceURL: "https://acme.example/site.css" } });
  const rules = await readRules(cdp, recorded.sheets, "https://acme.example/", recorded.inline);
  assert.deepEqual(
    cdp.asked.filter(([method]) => method === "CSS.getStyleSheetText").map(([, id]) => id),
    ["small"],
  );
  assert.deepEqual(
    rules.map((one) => one.family),
    ["Small", "Plain", "Junk", "Never"],
  );
  assert.deepEqual(rules[0].urls, [dataKey(small)]);
  assert.deepEqual(rules[1].urls, ["https://acme.example/plain.woff2"]);
  assert.deepEqual(rules[2], { family: "Junk", weight: "400", style: "normal", unicodeRange: "", urls: [dataKey(junk)] });
  assert.ok(!rules[3].urls[0].includes("base64") && rules[3].urls[0] !== dataKey(never), "a font the browser never asked for is tied to nothing");
});

test("the text of a page's style sheets is read up to what a run reads of them, 64 MB, as their lengths tell, and the text of a sheet a script built is never read, as the page can give it new text of any length once the browser has told its length: their rules come from the CSS object model", async () => {
  const { record, readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const { CSS_BYTES } = require("../skills/easyfontkit/scripts/lib/limits");
  assert.equal(CSS_BYTES, 64 * 1024 * 1024);
  const face = (family) => `@font-face { font-family: ${family}; src: url(/${family.toLowerCase()}.woff2) format("woff2") }`;
  // Four sheets as the browser tells of them: one of 40 MB, one of 30 MB,
  // which would take the text read past 64 MB, one a script built, told of
  // with 19 characters, and one of 10 MB. The text of each is a rule. They
  // are read in the order of their addresses, which here is the order told.
  const MB = 1024 * 1024;
  const texts = { first: face("First"), past: face("Past"), built: face("Built"), last: face("Last") };
  const cdp = sheetsTab((CSSFontFaceRule) => ({
    styleSheets: [],
    // The sheet the script built, as the CSS object model has it.
    adoptedStyleSheets: [{ href: null, cssRules: [Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": "Built", src: 'url("https://acme.example/built.woff2") format("woff2")' })[name] || "" } })] }],
  }), texts);
  const recorded = record(cdp);
  const added = (styleSheetId, length, sourceURL, isConstructed = false) => cdp.tell("CSS.styleSheetAdded", { header: { styleSheetId, origin: "regular", length, isConstructed, sourceURL } });
  added("first", 40 * MB, "https://acme.example/a.css");
  added("past", 30 * MB, "https://acme.example/b.css");
  added("built", 19, "", true);
  added("last", 10 * MB, "https://acme.example/c.css");
  const rules = await readRules(cdp, recorded.sheets, "https://acme.example/");
  assert.deepEqual(
    cdp.asked.filter(([method]) => method === "CSS.getStyleSheetText").map(([, id]) => id),
    ["first", "last"],
  );
  assert.deepEqual(
    rules.map((rule) => [rule.family, rule.urls]),
    [
      ["First", ["https://acme.example/first.woff2"]],
      ["Last", ["https://acme.example/last.woff2"]],
      ["Built", ["https://acme.example/built.woff2"]],
    ],
  );
});

// Every order of a few things, or, of more than four, each turn of them and
// of them the other way round, so that each comes first and last.
function orders(items) {
  if (items.length > 4) return [items, [...items].reverse()].flatMap((list) => list.map((_, at) => [...list.slice(at), ...list.slice(0, at)]));
  if (items.length <= 1) return [items];
  return items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]));
}

test("readFiles gives the font files, and those skipped, refused and not read, in one order whatever order the browser's answers came in: the requests by their chains of addresses as text, a file's addresses chain by chain in that order, the fonts given as data: addresses after them by key, and each list by address, where the first answer decided a file's place, the order of its addresses and the order of the notes", async () => {
  const { readFiles, dataKey } = require("../skills/easyfontkit/scripts/lib/scan");
  const { fixture } = require("./helpers");
  const woff2 = fixture("inter-latin-400.woff2");
  const woff = fixture("inter-latin-400.woff");
  const page = Buffer.from("<!doctype html><title>Not here</title><p>No font lives at this address.</p>");
  const at = (name) => `https://acme.example/fonts/${name}`;
  const refusedBy = (why) => `the browser refused it (${why})`;
  // What record() keeps, made anew for each run, as readFiles lets go of the
  // bodies: the requests in the order given, as their answers came, then the
  // fonts given as data: addresses and the refusals, the same way.
  const read = (requests, inline, refusals) =>
    readFiles(
      new Map(requests.map(({ id, urls, status = 200, body = null, left }) => [id, { urls, status, body: body && Promise.resolve(body), size: body ? body.length : 0, finished: true, ...(left ? { left } : {}) }])),
      new Map(inline.map(({ key, label, body = null, left = "" }) => [key, { label, body, left }])),
      new Map(refusals.map(({ id, url, why }) => [id, { url, why, reason: refusedBy(why) }])),
      new Map(refusals.filter(({ status }) => status).map(({ id, status }) => [id, status])),
    );
  // The same four lists for the requests in every order, with the data:
  // fonts and the refusals as given and the other way round. A file is
  // compared by its digest and its addresses: its bytes and what was read of
  // them go with the digest, and would make a long message of a difference.
  const view = ({ files, skipped, refusedRead, unread }) => ({ files: files.map(({ sha, urls }) => ({ sha, urls })), skipped, refusedRead, unread });
  const same = async (what, requests, inline = [], refusals = []) => {
    const first = view(await read(requests, inline, refusals));
    for (const order of orders(requests)) {
      for (const turned of [false, true]) {
        const again = view(await read(order, turned ? [...inline].reverse() : inline, turned ? [...refusals].reverse() : refusals));
        assert.deepEqual(again, first, `${what}: ${order.map(({ id }) => id).join(" ")}${turned ? ", the others turned" : ""}`);
      }
    }
    return first;
  };

  // Two files of one weight, as the latin and latin-ext parts of a family:
  // which of them files/acme-sans-400 held followed the answers.
  const two = await same("two files of one weight", [
    { id: "1", urls: [at("acme-b.woff2")], body: woff2 },
    { id: "2", urls: [at("acme-a.woff")], body: woff },
  ]);
  assert.deepEqual(
    two.files.map((file) => file.urls),
    [[at("acme-a.woff")], [at("acme-b.woff2")]],
  );

  // One address that answered two requests with two files: by their digests.
  const digest = (buffer) => require("node:crypto").createHash("sha1").update(buffer).digest("hex");
  const changed = await same("one address with two files", [
    { id: "1", urls: [at("acme.woff2")], body: woff2 },
    { id: "2", urls: [at("acme.woff2")], body: woff },
  ]);
  assert.deepEqual(
    changed.files.map((file) => [file.sha, file.urls]),
    [digest(woff2), digest(woff)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((sha) => [sha, [at("acme.woff2")]]),
  );

  // One file under several addresses: from the site, from Adobe Fonts, by a
  // redirect, and as two data: addresses. Its first address is the least
  // first address of its chains; families.js picks where it was served from
  // among all of them.
  const given = (type, body) => ({ key: dataKey(`data:${type};base64,${body.toString("base64")}`), label: `a font the page gave as a data: address (${type}, ${Math.round(body.length / 1024)} KB)`, body });
  const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const twice = [given("font/woff2", woff2), given("application/font-woff2", woff2)];
  const one = await same(
    "one file under several addresses",
    [
      { id: "1", urls: ["https://www.acme.com/fonts/acme.woff2"], body: woff2 },
      { id: "2", urls: ["https://use.typekit.net/af/acme.woff2"], body: woff2 },
      { id: "3", urls: ["https://acme.example/old/acme.woff2", "https://cdn.acme.example/acme.woff2"], body: woff2 },
    ],
    twice,
  );
  assert.deepEqual(
    one.files.map((file) => file.urls),
    [["https://acme.example/old/acme.woff2", "https://cdn.acme.example/acme.woff2", "https://use.typekit.net/af/acme.woff2", "https://www.acme.com/fonts/acme.woff2", ...[...twice].sort(byKey).map(({ key }) => key)]],
  );

  // Two fonts given only as data: addresses stand by their keys.
  const fonts = [given("font/woff2", woff2), given("font/woff", woff)];
  const both = await same("two fonts given as data: addresses", [], fonts);
  assert.deepEqual(
    both.files.map((file) => file.urls),
    [...fonts].sort(byKey).map(({ key }) => [key]),
  );

  // A page sent in a font's place, a 404, a file too large to read, one past
  // what a run keeps, an empty one, two read, fonts given as data: addresses
  // that were not read or were no font file, and refusals: an address
  // refused for two reasons, one refused twice for one reason with an error
  // the second time, one refused twice with two errors, the two files read
  // and the 404 again.
  const cors = "CORS error: MissingAllowOriginHeader";
  const other = (name) => `https://other.example/fonts/${name}`;
  const tiny = `data:font/woff2;base64,${Buffer.alloc(600, 1).toString("base64")}`;
  const junk = `data:font/ttf;base64,${page.toString("base64")}`;
  const lists = await same(
    "a page with fonts skipped, refused and not read",
    [
      { id: "1", urls: [at("page.woff2")], body: page },
      { id: "2", urls: [at("gone.woff2")], status: 404 },
      { id: "3", urls: [at("huge.woff2")], left: "big" },
      { id: "4", urls: [at("late.woff2")], left: "budget" },
      { id: "5", urls: [at("empty.woff2")], body: Buffer.alloc(0) },
      { id: "6", urls: [at("read.woff2")], body: woff2 },
      { id: "0", urls: [at("also-read.woff")], body: woff },
    ],
    [
      { key: dataKey(tiny), label: "a font the page gave as a data: address (font/woff2, 1 KB)", left: "budget" },
      { key: dataKey(junk), label: "a font the page gave as a data: address (font/ttf, 1 KB)", body: page },
    ],
    [
      { id: "7", url: other("cors.woff2"), why: cors },
      { id: "8", url: other("cors.woff2"), why: "blocked: csp" },
      { id: "11", url: other("both.woff2"), why: cors },
      { id: "12", url: other("both.woff2"), why: cors, status: 404 },
      { id: "13", url: other("denied.woff2"), why: cors, status: 404 },
      { id: "14", url: other("denied.woff2"), why: cors, status: 403 },
      { id: "9", url: at("read.woff2"), why: cors },
      { id: "15", url: at("also-read.woff"), why: "blocked: csp" },
      { id: "10", url: at("gone.woff2"), why: cors, status: 404 },
    ],
  );
  assert.deepEqual(
    lists.files.map((file) => file.urls),
    [[at("also-read.woff")], [at("read.woff2")]],
  );
  assert.deepEqual(
    lists.skipped.map(({ url, label, reason }) => [url, label, reason]),
    [
      [dataKey(junk), "a font the page gave as a data: address (font/ttf, 1 KB)", "not a font file"],
      [at("empty.woff2"), at("empty.woff2"), "the server sent an empty file"],
      [at("gone.woff2"), at("gone.woff2"), "the server answered 404"],
      [at("page.woff2"), at("page.woff2"), "not a font file"],
      [other("both.woff2"), other("both.woff2"), "the server answered 404"],
      [other("cors.woff2"), other("cors.woff2"), refusedBy(cors)],
      [other("denied.woff2"), other("denied.woff2"), "the server answered 403"],
    ],
  );
  assert.deepEqual(
    lists.unread.map(({ url, why }) => [url, why]),
    [
      [dataKey(tiny), "budget"],
      [at("huge.woff2"), "big"],
      [at("late.woff2"), "budget"],
    ],
  );
  assert.deepEqual(lists.refusedRead, [
    { url: at("also-read.woff"), why: "blocked: csp" },
    { url: at("read.woff2"), why: cors },
  ]);

  // An address answered with five bytes and with a 404, an address asked
  // for twice and not read for two reasons, once through a redirect, and
  // fonts given as data: addresses that were no font file or were not read,
  // whose labels sort the other way from their keys: each list by address or
  // key, then by reason or why, as families.js takes the last entry of an
  // address for the reason it was not read. The walk alone would give the
  // five bytes' reason first, and the reasons of the address asked for twice
  // in the order of its chains.
  const labelled = (type, size) => `a font the page gave as a data: address (${type}, ${size} KB)`;
  const junks = ["One", "Two"].map((title) => ({ key: dataKey(`data:font/ttf;base64,${Buffer.from(`<!doctype html><title>${title}</title>`).toString("base64")}`), body: Buffer.from(`<!doctype html><title>${title}</title>`) })).sort(byKey);
  const lates = ["late-one", "late-two"].map((name) => ({ key: dataKey(`data:font/woff2;base64,${Buffer.from(name).toString("base64")}`), left: "budget" })).sort(byKey);
  const ties = await same(
    "one address with two reasons",
    [
      { id: "1", urls: [at("short.woff2")], body: Buffer.from("12345") },
      { id: "2", urls: [at("short.woff2")], status: 404 },
      { id: "3", urls: [at("both.woff2")], left: "dropped" },
      { id: "4", urls: [at("both.woff2"), at("moved.woff2")], left: "budget" },
    ],
    [
      { ...junks[0], label: labelled("font/woff2", 9) },
      { ...junks[1], label: labelled("font/ttf", 1) },
      { ...lates[0], label: labelled("font/woff2", 9) },
      { ...lates[1], label: labelled("font/ttf", 1) },
    ],
  );
  assert.deepEqual(
    ties.skipped.map(({ url, reason }) => [url, reason]),
    [
      [junks[0].key, "not a font file"],
      [junks[1].key, "not a font file"],
      [at("short.woff2"), "the server answered 404"],
      [at("short.woff2"), "too short to be a font"],
    ],
  );
  assert.deepEqual(
    ties.unread.map(({ url, why }) => [url, why]),
    [
      [lates[0].key, "budget"],
      [lates[1].key, "budget"],
      [at("both.woff2"), "budget"],
      [at("both.woff2"), "dropped"],
    ],
  );
});

// The @font-face rule of a family for one file, as a sheet's text has it
// and as the CSS object model does, the sheets Map record() fills, by id,
// and the sheets whose text was asked for.
test("a font the page made as a blob: address is known by the origin that address names and the digest of its bytes, or by the number of its bytes when they were not read, with a label that says the page made it, whatever id the browser drew for the address, so two runs give the same files in the same order under the same addresses, where the address with its id was kept", async () => {
  const { readFiles } = require("../skills/easyfontkit/scripts/lib/scan");
  const { UNREAD } = require("../skills/easyfontkit/scripts/lib/limits");
  const { fixture } = require("./helpers");
  const crypto = require("node:crypto");
  const digest = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const woff2 = fixture("inter-latin-400.woff2");
  const woff = fixture("inter-latin-400.woff");
  // Two fonts read and one past what a run keeps of one page, each made
  // from bytes a script fetched, under ids the browser draws anew in every
  // run, as record() keeps their requests.
  const requests = (ids) =>
    new Map([
      ["r1", { urls: [`blob:https://www.acme.com/${ids[0]}`], status: 200, body: Promise.resolve(woff2), size: woff2.length, finished: true }],
      ["r2", { urls: [`blob:https://www.acme.com/${ids[1]}`], status: 200, body: Promise.resolve(woff), size: woff.length, finished: true }],
      ["r3", { urls: [`blob:https://www.acme.com/${ids[2]}`], status: 200, body: null, size: 3 << 20, finished: true, left: "budget" }],
    ]);
  const view = ({ files, skipped, refusedRead, unread, blobs }) => ({ files: files.map(({ sha, urls }) => ({ sha, urls })), skipped, refusedRead, unread, blobs: [...blobs.values()].sort((a, b) => byText(a.key, b.key)) });
  const first = view(await readFiles(requests(["30b5b6ea-77a4-4d1e-9c1f-2b6d8e0a1f01", "363e5da4-1c2b-4f6e-8a9d-0e1f2a3b4c02", "0dd37a5b-ec11-4b22-8c33-4d55e6f7a803"])));
  const second = view(await readFiles(new Map([...requests(["beb3aeee-0f11-4a22-9b33-c44d55e66f04", "0a1b2c3d-4e5f-4a6b-8c7d-8e9fa0b1c205", "9f8e7d6c-5b4a-4392-8170-f6e5d4c3b206"])].reverse())));
  assert.deepEqual(second, first);
  assert.deepEqual(
    first.files,
    [digest(woff2), digest(woff)].sort(byText).map((sha) => ({ sha, urls: [`blob:https://www.acme.com/sha1,${sha}`] })),
  );
  const label = "a font the page made as a blob: address (3 MB)";
  assert.deepEqual(first.unread, [{ url: `blob:https://www.acme.com/bytes,${3 << 20}`, label, why: "budget", reason: UNREAD.budget[0] }]);
  assert.deepEqual(first.blobs.map(({ key }) => key), [`blob:https://www.acme.com/bytes,${3 << 20}`, ...first.files.map(({ urls }) => urls[0])]);
  // The note on it opens with its label, as one on a font given as a data:
  // address does.
  const { unreadNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  assert.deepEqual(unreadNotes(first.unread), [`A font the page made as a blob: address (3 MB) was not read, as ${UNREAD.budget[0]}.`]);
  // A rule that names a blob: address, in a style sheet's text or in the CSS
  // object model, names it in the form readFiles gave it, as scanPage hands
  // readRules those forms (unblob).
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const ids = ["30b5b6ea-77a4-4d1e-9c1f-2b6d8e0a1f01", "363e5da4-1c2b-4f6e-8a9d-0e1f2a3b4c02", "0dd37a5b-ec11-4b22-8c33-4d55e6f7a803"];
  const { blobs } = await readFiles(requests(ids));
  const unblob = (url) => (blobs.get(url) || { key: url }).key;
  const ext = (CSSFontFaceRule) => Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": '"Brand Ext"', src: `url("blob:https://www.acme.com/${ids[1]}")` })[name] || "" } });
  const cdp = sheetsTab((CSSFontFaceRule) => ({ styleSheets: [], adoptedStyleSheets: [{ href: null, cssRules: [ext(CSSFontFaceRule)] }] }), { latin: `@font-face { font-family: "Brand Latin"; src: url(blob:https://www.acme.com/${ids[0]}) }` });
  const rules = await readRules(cdp, new Map([["latin", { styleSheetId: "latin", origin: "regular", sourceURL: "https://www.acme.com/", length: 100 }]]), "https://www.acme.com/", new Map(), "frame", unblob);
  assert.deepEqual(
    rules.map((rule) => [rule.family, rule.urls]),
    [
      ["Brand Latin", [`blob:https://www.acme.com/sha1,${digest(woff2)}`]],
      ["Brand Ext", [`blob:https://www.acme.com/sha1,${digest(woff)}`]],
    ],
  );
});

const faceText = (family) => `@font-face { font-family: "${family}"; src: url(/fonts/acme.ttf) format("truetype") }`;
const faceRule = (CSSFontFaceRule, family) => Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": `"${family}"`, src: 'url("https://acme.example/fonts/acme.ttf") format("truetype")' })[name] || "" } });
const sheetsIn = (headers) => new Map(headers.map((header) => [header.styleSheetId, { origin: "regular", ...header }]));
const textsAsked = (cdp) => cdp.asked.filter(([method]) => method === "CSS.getStyleSheetText").map(([, id]) => id);

test("the @font-face rules of a page's style sheets come in one order whatever order the browser told of the sheets in, by address as text and then by the line and column a style element of the page's starts at, where they came in the order told, which Chrome 155 changed between runs of one page, and a file's CSS names swapped with it", async () => {
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  // A linked sheet each for two names of one file, and four style elements
  // of the page's: at lines 9 and 4, and two on line 2, at columns 3 and 40.
  // Their texts sort the other way from their places, so that only the line
  // and the column give their order. The ids go the other way from the
  // addresses: the browser gives them in the order it tells of the sheets.
  const texts = { s1: faceText("Acme Caption"), s2: faceText("Acme Text"), s3: faceText("Acme Alpha"), s4: faceText("Acme Zeta"), s5: faceText("Acme Ypsilon"), s6: faceText("Acme Beta") };
  const headers = [
    { styleSheetId: "s1", sourceURL: "https://acme.example/css/b.css" },
    { styleSheetId: "s2", sourceURL: "https://acme.example/css/a.css" },
    { styleSheetId: "s3", sourceURL: "https://acme.example/", startLine: 9, startColumn: 7 },
    { styleSheetId: "s4", sourceURL: "https://acme.example/", startLine: 4, startColumn: 7 },
    { styleSheetId: "s5", sourceURL: "https://acme.example/", startLine: 2, startColumn: 3 },
    { styleSheetId: "s6", sourceURL: "https://acme.example/", startLine: 2, startColumn: 40 },
  ].map((header) => ({ ...header, length: texts[header.styleSheetId].length }));
  for (const order of orders(headers)) {
    const rules = await readRules(sheetsTab(() => ({ styleSheets: [] }), texts), sheetsIn(order), "https://acme.example/");
    assert.deepEqual(
      rules.map((rule) => [rule.family, rule.urls]),
      ["Acme Ypsilon", "Acme Beta", "Acme Zeta", "Acme Alpha", "Acme Text", "Acme Caption"].map((family) => [family, ["https://acme.example/fonts/acme.ttf"]]),
      order.map(({ styleSheetId }) => styleSheetId).join(" "),
    );
  }
});

test("style elements a script made, which the browser tells of with no address, at line 0 and column 0, give their rules in the order of their own text whatever order they were told in, and before those of sheets with an address, where they and those of sheets with an address came in the order told", async () => {
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  // Three of one length, and a linked sheet.
  const texts = { x1: faceText("Script Cc"), x2: faceText("Script Aa"), x3: faceText("Script Bb"), site: faceText("Site") };
  assert.equal(new Set([texts.x1.length, texts.x2.length, texts.x3.length]).size, 1);
  const headers = ["x1", "x2", "x3", "site"].map((styleSheetId) => ({ styleSheetId, sourceURL: styleSheetId === "site" ? "https://acme.example/site.css" : "", startLine: 0, startColumn: 0, length: texts[styleSheetId].length }));
  for (const order of orders(headers)) {
    const rules = await readRules(sheetsTab(() => ({ styleSheets: [] }), texts), sheetsIn(order), "https://acme.example/");
    assert.deepEqual(
      rules.map((rule) => rule.family),
      ["Script Aa", "Script Bb", "Script Cc", "Site"],
      order.map(({ styleSheetId }) => styleSheetId).join(" "),
    );
  }
});

test("the @font-face rules only the CSS object model gives, of sheets a script built and adopted and of rules a script inserted, stand by family, addresses, weight, style and unicode-range as text whatever order the page added them in, where they stood in that order, which a page that adds them as its own fetches come takes from the network", async () => {
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const faceOf = (CSSFontFaceRule, family, range) => Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": `"${family}"`, src: 'url("https://acme.example/fonts/brand.woff2") format("woff2")', "unicode-range": range })[name] || "" } });
  // One file under two names, each with a unicode-range of its own: in two
  // sheets a script built, adopted in the order their answers came, and in a
  // style element whose rules a script inserted in that order. The first
  // rule of a file gives it its unicode-range, and its name when no stack
  // names one of them.
  const named = [
    ["Brand B", "U+0100-024F"],
    ["Brand A", "U+0000-00FF"],
  ];
  for (const order of orders(named)) {
    const page = (CSSFontFaceRule) => ({
      styleSheets: [{ href: null, cssRules: order.map(([family, range]) => faceOf(CSSFontFaceRule, `${family} Inserted`, range)) }],
      adoptedStyleSheets: order.map(([family, range]) => ({ href: null, cssRules: [faceOf(CSSFontFaceRule, family, range)] })),
    });
    const rules = await readRules(sheetsTab(page), new Map(), "https://acme.example/", new Map(), "frame");
    assert.deepEqual(
      rules.map((rule) => [rule.family, rule.unicodeRange, rule.urls]),
      [
        ["Brand A", "U+0000-00FF", ["https://acme.example/fonts/brand.woff2"]],
        ["Brand A Inserted", "U+0000-00FF", ["https://acme.example/fonts/brand.woff2"]],
        ["Brand B", "U+0100-024F", ["https://acme.example/fonts/brand.woff2"]],
        ["Brand B Inserted", "U+0100-024F", ["https://acme.example/fonts/brand.woff2"]],
      ],
      order.map(([family]) => family).join(", "),
    );
  }
  // Two rules of one family that differ in nothing but their addresses,
  // their weight, their style or their unicode-range, in two sheets a script
  // built and adopted in both orders: that term puts them in order, as text.
  // Of two that differ in their unicode-range alone the first stands, as the
  // rules are kept once by family, weight, style and addresses, and that
  // first one gives the file its unicode-range.
  const ruleOf = (CSSFontFaceRule, { src = "brand.woff2", weight = "400", style = "normal", range = "" }) =>
    Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": '"Brand C"', src: `url("https://acme.example/fonts/${src}") format("woff2")`, "font-weight": weight, "font-style": style, "unicode-range": range })[name] || "" } });
  const at = (src) => [`https://acme.example/fonts/${src}`];
  for (const [term, pair, expected] of [
    ["addresses", [{ src: "brand-b.woff2" }, { src: "brand-a.woff2" }], [["400", "normal", "", at("brand-a.woff2")], ["400", "normal", "", at("brand-b.woff2")]]],
    ["weight", [{ weight: "700" }, { weight: "400" }], [["400", "normal", "", at("brand.woff2")], ["700", "normal", "", at("brand.woff2")]]],
    ["style", [{ style: "normal" }, { style: "italic" }], [["400", "italic", "", at("brand.woff2")], ["400", "normal", "", at("brand.woff2")]]],
    ["unicode-range", [{ range: "U+0100-024F" }, { range: "U+0000-00FF" }], [["400", "normal", "U+0000-00FF", at("brand.woff2")]]],
  ]) {
    for (const order of orders(pair)) {
      const page = (CSSFontFaceRule) => ({ styleSheets: [], adoptedStyleSheets: order.map((one) => ({ href: null, cssRules: [ruleOf(CSSFontFaceRule, one)] })) });
      const rules = await readRules(sheetsTab(page), new Map(), "https://acme.example/", new Map(), "frame");
      assert.deepEqual(
        rules.map((rule) => [rule.weight, rule.style, rule.unicodeRange, rule.urls]),
        expected,
        `${term}: ${order.map((one) => JSON.stringify(one)).join(", ")}`,
      );
    }
  }
});

test("a page whose style sheets come to more than the 64 MB a run reads of them gets the same ones read as text whatever order the browser told of them in: sheets it cannot tell apart, as style elements a script made of one length, are read all or none, two such elements of two lengths are told apart by them, the shorter first, and those not read give their rules from the CSS object model, where the one told of first was read", async () => {
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const MB = 1024 * 1024;
  // Two style elements a script made, each told of as 40 MB, which come to
  // more than 64 MB together, a linked sheet of 10 MB and one of 20 MB. A
  // header can tell of any length: the texts are short.
  const texts = { one: faceText("Script One"), two: faceText("Script Two"), site: faceText("Site"), more: faceText("More") };
  const headers = [
    { styleSheetId: "one", sourceURL: "", length: 40 * MB },
    { styleSheetId: "two", sourceURL: "", length: 40 * MB },
    { styleSheetId: "site", sourceURL: "https://acme.example/site.css", length: 10 * MB },
    { styleSheetId: "more", sourceURL: "https://acme.example/z.css", length: 20 * MB },
  ];
  // The two style elements as the page's CSS object model has them.
  const page = (CSSFontFaceRule) => ({ styleSheets: ["Script One", "Script Two"].map((family) => ({ href: null, cssRules: [faceRule(CSSFontFaceRule, family)] })) });
  for (const order of orders(headers)) {
    const cdp = sheetsTab(page, texts);
    const rules = await readRules(cdp, sheetsIn(order), "https://acme.example/");
    const told = order.map(({ styleSheetId }) => styleSheetId).join(" ");
    assert.deepEqual(textsAsked(cdp), ["site", "more"], told);
    assert.deepEqual(
      rules.map((rule) => rule.family),
      ["Site", "More", "Script One", "Script Two"],
      told,
    );
  }
  // Two style elements a script made, told of as 40 MB and as 30 MB: two
  // lengths, so two groups, the shorter first. Only the 30 MB one fits, and
  // is read as text whatever order they were told in; the other gives its
  // rule from the CSS object model.
  const lengths = { big: faceText("Script Big"), small: faceText("Script Small") };
  const scripted = [
    { styleSheetId: "big", sourceURL: "", startLine: 0, startColumn: 0, length: 40 * MB },
    { styleSheetId: "small", sourceURL: "", startLine: 0, startColumn: 0, length: 30 * MB },
  ];
  const both = (CSSFontFaceRule) => ({ styleSheets: ["Script Big", "Script Small"].map((family) => ({ href: null, cssRules: [faceRule(CSSFontFaceRule, family)] })) });
  for (const order of orders(scripted)) {
    const cdp = sheetsTab(both, lengths);
    const rules = await readRules(cdp, sheetsIn(order), "https://acme.example/");
    const told = order.map(({ styleSheetId }) => styleSheetId).join(" ");
    assert.deepEqual(textsAsked(cdp), ["small"], told);
    assert.deepEqual(
      rules.map((rule) => rule.family),
      ["Script Small", "Script Big"],
      told,
    );
  }
});

test("when the run's time runs short among style sheets the browser cannot tell apart, what was read of them is let go, so the rules do not follow the order the sheets were told in", async () => {
  const { readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
  // Two style elements a script made, of one length.
  const texts = { one: faceText("Script One"), two: faceText("Script Two") };
  const headers = ["one", "two"].map((styleSheetId) => ({ styleSheetId, sourceURL: "", length: texts[styleSheetId].length }));
  try {
    for (const order of orders(headers)) {
      setTimeLimit(120_000);
      const cdp = sheetsTab(() => ({ styleSheets: [] }), texts);
      // The run's time runs short as the first text comes: 10 s are left,
      // less than the 15 s a run keeps for what follows the sheets.
      const send = cdp.send;
      cdp.send = async (method, params) => {
        const answer = await send(method, params);
        if (method === "CSS.getStyleSheetText") setTimeLimit(10_000);
        return answer;
      };
      const rules = await readRules(cdp, sheetsIn(order), "https://acme.example/");
      const told = order.map(({ styleSheetId }) => styleSheetId).join(" ");
      assert.equal(textsAsked(cdp).length, 1, told);
      assert.deepEqual(rules, [], told);
    }
  } finally {
    setTimeLimit(120_000);
  }
});

test("the faces a role's text was drawn with that drew as many glyphs stand in the order of the first node each drew, and two that first drew one node by their keys as text, a font of the visitor's own before a web font, each by its name, where they came in the order Chrome listed that node's fonts in", async () => {
  const { readRoles } = require("../skills/easyfontkit/scripts/lib/scan");
  const drawn = (...names) => names.map((familyName) => ({ familyName, postScriptName: `${familyName}-Regular`, isCustomFont: true, glyphCount: 5 }));
  // A heading of two nodes: the first drawn with Beta and Alpha, five glyphs
  // each, in the order given, and the second with Aardvark, five glyphs.
  const tab = (first) => ({
    send: async (method, params = {}) => {
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "DOM.querySelectorAll") return { nodeIds: params.selector.startsWith("h1,") ? [10, 11] : [] };
      if (method === "CSS.getPlatformFontsForNode") return { fonts: params.nodeId === 10 ? first : drawn("Aardvark") };
      if (method === "CSS.getComputedStyleForNode") return { computedStyle: [{ name: "font-family", value: "Beta, Alpha, Aardvark, sans-serif" }] };
      return {};
    },
  });
  for (const first of [drawn("Beta", "Alpha"), drawn("Alpha", "Beta")]) {
    const { roles, cut } = await readRoles(tab(first), "frame");
    assert.deepEqual(cut, []);
    assert.deepEqual(
      Object.entries(roles).map(([role, faces]) => [role, faces.map((face) => [face.familyName, face.glyphs])]),
      [["heading", [["Alpha", 5], ["Beta", 5], ["Aardvark", 5]]]],
    );
  }
});

test("a font stack is counted by its text whatever that is, also one that is __proto__ alone, a name a style sheet may give a font", async () => {
  const { readRoles } = require("../skills/easyfontkit/scripts/lib/scan");
  const tab = {
    send: async (method, params = {}) => {
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "DOM.querySelectorAll") return { nodeIds: params.selector.startsWith("h1,") ? [10, 11, 12] : [] };
      if (method === "CSS.getPlatformFontsForNode") return { fonts: [{ familyName: "Acme", postScriptName: "Acme-Regular", isCustomFont: true, glyphCount: 5 }] };
      if (method === "CSS.getComputedStyleForNode") return { computedStyle: [{ name: "font-family", value: params.nodeId === 12 ? "constructor" : "__proto__" }] };
      return {};
    },
  };
  const { roles } = await readRoles(tab, "frame");
  assert.deepEqual(Object.entries(roles.heading[0].stacks), [["__proto__", 10], ["constructor", 5]]);
});

test("a node drawn with a web font keeps its text with that font's face, as one drawn with a font of the visitor's own does, so that the families can tell which of two families whose files share one font name drew it, where a web font's face kept no text", async () => {
  const { readRoles } = require("../skills/easyfontkit/scripts/lib/scan");
  // A heading drawn with a stand-in alone, read in a world of easyfontkit's
  // own (7), whose text the page gives.
  const asked = [];
  const tab = {
    send: async (method, params = {}) => {
      asked.push(method);
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "DOM.querySelectorAll") return { nodeIds: params.selector.startsWith("h1,") ? [10] : [] };
      if (method === "CSS.getPlatformFontsForNode") return { fonts: [{ familyName: "Webfont for web use only", postScriptName: "Webfont", isCustomFont: true, glyphCount: 13 }] };
      if (method === "CSS.getComputedStyleForNode") return { computedStyle: [{ name: "font-family", value: '"Brand Display", "Brand Text", sans-serif' }] };
      if (method === "DOM.resolveNode") return { object: { objectId: "heading" } };
      if (method === "Runtime.callFunctionOn") return { result: { value: ["Plan and launch", 15] } };
      return {};
    },
  };
  const { roles, cut } = await readRoles(tab, "frame");
  assert.deepEqual(cut, []);
  assert.deepEqual(
    Object.entries(roles).map(([role, faces]) => [role, faces.map((face) => [face.familyName, face.custom, face.glyphs, face.nodes])]),
    [["heading", [["Webfont for web use only", true, 13, [{ text: "Plan and launch", length: 15, system: 0 }]]]]],
  );
  assert.equal(asked.filter((method) => method === "Runtime.callFunctionOn").length, 1);
});

test("of more than 50 addresses that are not web addresses a page tries, the 50 least by their text are kept, with each way each went, whatever order the browser told of them in, so the notes name the same three, where the first 50 told were kept", () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const { triedNotes } = require("../skills/easyfontkit/scripts/lib/kit");
  // 60 frames, each at an address of its own, which the browser tells of as
  // asked and as started.
  const addresses = Array.from({ length: 60 }, (_, i) => `mailto:a${String(i).padStart(2, "0")}@example.invalid`);
  const kept = (order) => {
    const cdp = tab({});
    const recorded = record(cdp);
    for (const url of order) {
      cdp.tell("Page.frameRequestedNavigation", { url });
      cdp.tell("Page.frameStartedNavigating", { url });
    }
    const ways = recorded.tried.map(({ url, how }) => `${url} ${how}`).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { ways, more: recorded.triedMore, notes: triedNotes(recorded.tried, { more: recorded.triedMore }) };
  };
  const up = kept(addresses);
  assert.deepEqual(kept([...addresses].reverse()), up);
  assert.deepEqual(kept([...addresses.slice(30), ...addresses.slice(0, 30)]), up);
  assert.deepEqual(up.ways, addresses.slice(0, 50).flatMap((url) => [`${url} asked`, `${url} started`]));
  assert.equal(up.more, true);
  assert.equal(up.notes[3], "It tried at least 47 more addresses that are not web addresses as well.");
});

test("a print that two fonts given as data: addresses share, as two of one length whose first and last 64 characters agree do, stands for the one whose key is the least as text, where it stood for the one the browser asked for last", async () => {
  const { readRules, dataKey, dataPrint } = require("../skills/easyfontkit/scripts/lib/scan");
  const font = (middle) => `data:font/woff2;base64,${"A".repeat(64)}${middle.repeat(100)}${"C".repeat(64)}`;
  const [one, two] = [font("B"), font("D")];
  assert.equal(dataPrint(one), dataPrint(two));
  const inline = [one, two].map((url) => [dataKey(url), { label: "", body: null, left: "", print: dataPrint(url) }]);
  // A sheet a script built whose rule gives the first of them, as the CSS
  // object model has it.
  const page = (CSSFontFaceRule) => ({ styleSheets: [], adoptedStyleSheets: [{ href: null, cssRules: [Object.assign(Object.create(CSSFontFaceRule.prototype), { style: { getPropertyValue: (name) => ({ "font-family": '"Inline"', src: `url("${one}") format("woff2")` })[name] || "" } })] }] });
  const least = [dataKey(one), dataKey(two)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
  for (const order of [inline, [...inline].reverse()]) {
    const rules = await readRules(sheetsTab(page), new Map(), "https://acme.example/", new Map(order));
    assert.deepEqual(rules.map((rule) => [rule.family, rule.urls]), [["Inline", [least]]]);
  }
});

test("the style sheets of the browser's own error page, which a page asked for once more can show first, are not kept with the page's own, so their text is not asked for and their bytes take nothing of the 64 MB a run reads of style sheets, where they were read first, as the browser told of them first, and left a page's own sheet near 64 MB unread", async () => {
  const { record, readRules } = require("../skills/easyfontkit/scripts/lib/scan");
  const { CSS_BYTES } = require("../skills/easyfontkit/scripts/lib/limits");
  const cdp = sheetsTab(() => ({ styleSheets: [], adoptedStyleSheets: [] }), { own: '@font-face { font-family: Acme; src: url(/acme.woff2) format("woff2") }' });
  const recorded = record(cdp);
  // Three sheets of the lengths Chrome 155 told for its error page after a
  // first try that failed, then the page's own sheet, 10,000 bytes short of
  // what a run reads.
  for (const [styleSheetId, length, startLine] of [["error1", 2716, 7], ["error2", 8895, 30], ["error3", 25824, 70]]) {
    cdp.tell("CSS.styleSheetAdded", { header: { styleSheetId, origin: "regular", sourceURL: "chrome-error://chromewebdata/", isInline: true, startLine, startColumn: 0, length } });
  }
  cdp.tell("CSS.styleSheetAdded", { header: { styleSheetId: "own", origin: "regular", sourceURL: "https://acme.example/site.css", startLine: 0, startColumn: 0, length: CSS_BYTES - 10_000 } });
  assert.deepEqual([...recorded.sheets.keys()], ["own"]);
  const rules = await readRules(cdp, recorded.sheets, "https://acme.example/");
  assert.deepEqual(textsAsked(cdp), ["own"]);
  assert.deepEqual(rules.map((rule) => [rule.family, rule.urls]), [["Acme", ["https://acme.example/acme.woff2"]]]);
});

test("the style sheets of the tab's own page that did not load while it was read are kept with the browser's error and the reason it blocked one for, by address as text whatever order the browser told of them in, those still on their way with no error, and not one called off, one answered with an error status, one the browser kept out by a policy of the page or of the sheet's server, one CORS refused or ORB blocked, one at a data: or blob: address, one of a frame or of a document the tab moved on from, or one the page loaded again later", () => {
  const { record, lostSheets } = require("../skills/easyfontkit/scripts/lib/scan");
  const at = (name) => `https://acme.example/${name}`;
  const closed = { errorText: "net::ERR_CONNECTION_CLOSED" };
  // Each sheet as the browser tells of it, asked for by the document the
  // main frame shows unless said, and how it ended: a redirect leads one on
  // (to), an answer came with a status (status), the network told a status
  // after the browser said the request failed (extra), it loaded (finished),
  // it failed (failed), or neither, as one still on its way. A request of
  // the same address loaded before it (before) or after it (again), the
  // later one led on by a redirect (againTo).
  const sheets = [
    { id: "closed", url: at("closed.css"), failed: closed },
    { id: "changed", url: at("changed.css"), failed: { errorText: "net::ERR_NETWORK_CHANGED" } },
    { id: "empty", url: at("empty.css"), failed: { errorText: "net::ERR_EMPTY_RESPONSE" } },
    { id: "kept-out", url: at("kept-out.css"), failed: { errorText: "net::ERR_BLOCKED_BY_CLIENT", blockedReason: "inspector" } },
    { id: "csp", url: "https://cdn.example/csp.css", failed: { errorText: "", blockedReason: "csp" } },
    { id: "mixed", url: "https://cdn.example/mixed.css", failed: { errorText: "", blockedReason: "mixed-content" } },
    { id: "type", url: "https://cdn.example/type.css", failed: { errorText: "", blockedReason: "content-type" } },
    { id: "coep", url: "https://cdn.example/coep.css", failed: { errorText: "", blockedReason: "coep-frame-resource-needs-coep-header" } },
    { id: "corp", url: "https://cdn.example/corp.css", failed: { errorText: "net::ERR_BLOCKED_BY_RESPONSE", blockedReason: "corp-not-same-origin" } },
    // Refused by CORS, as a sheet of another origin linked with crossorigin
    // whose server sends no Access-Control-Allow-Origin, and blocked by ORB,
    // as one of another origin served as text/plain with nosniff: Chrome 155
    // told both as failed, with no blocked reason.
    { id: "cors", url: "https://cdn.example/cors.css", failed: { errorText: "net::ERR_FAILED", corsErrorStatus: { corsError: "MissingAllowOriginHeader", failedParameter: "" } } },
    { id: "orb", url: "https://cdn.example/orb.css", failed: { errorText: "net::ERR_BLOCKED_BY_ORB" } },
    { id: "moved", url: at("moved.css"), to: at("moved-to.css"), failed: closed },
    { id: "called-off", url: at("called-off.css"), failed: { errorText: "net::ERR_ABORTED", canceled: true } },
    { id: "missing", url: at("missing.css"), status: 404, failed: closed },
    { id: "late-status", url: at("late-status.css"), failed: closed, extra: 500 },
    { id: "framed", url: at("framed.css"), frameId: "inner", failed: closed },
    { id: "earlier", url: at("earlier.css"), loaderId: "first", failed: closed },
    { id: "came", url: at("came.css"), finished: true },
    { id: "coming", url: at("coming.css") },
    { id: "data", url: `data:text/css;base64,@@@${"x".repeat(400)}`, failed: { errorText: "net::ERR_INVALID_URL" } },
    { id: "blob", url: "blob:https://acme.example/68f3fbbd-eb58-4abc-a87c-075766b6194b", failed: { errorText: "net::ERR_FILE_NOT_FOUND" } },
    { id: "again", url: at("again.css"), failed: closed, again: at("again.css") },
    { id: "again-moved", url: at("again-moved.css"), failed: closed, again: at("again-moved.css"), againTo: at("again-moved-to.css") },
    { id: "before", url: at("before.css"), failed: closed, before: true },
  ];
  const lostIn = (order) => {
    const cdp = tab({});
    const recorded = record(cdp);
    recorded.page.frame = "main";
    // The document the tab showed first asked for two sheets, one still on
    // its way when the tab moved on to the one it shows.
    cdp.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "first", url: at("first") } });
    cdp.tell("Network.requestWillBeSent", { requestId: "earlier", frameId: "main", loaderId: "first", type: "Stylesheet", request: { url: at("earlier.css") } });
    cdp.tell("Network.requestWillBeSent", { requestId: "earlier-coming", frameId: "main", loaderId: "first", type: "Stylesheet", request: { url: at("earlier-coming.css") } });
    cdp.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "shown", url: at("") } });
    for (const sheet of order) {
      const { id, url, to, status, extra, failed, finished, again, againTo, before, frameId = "main", loaderId = "shown" } = sheet;
      if (before) {
        cdp.tell("Network.requestWillBeSent", { requestId: `${id}-0`, frameId, loaderId, type: "Stylesheet", request: { url } });
        cdp.tell("Network.loadingFinished", { requestId: `${id}-0` });
      }
      if (id !== "earlier") cdp.tell("Network.requestWillBeSent", { requestId: id, frameId, loaderId, type: "Stylesheet", request: { url } });
      if (to) cdp.tell("Network.requestWillBeSent", { requestId: id, frameId, loaderId, type: "Stylesheet", request: { url: to }, redirectResponse: { status: 302, url } });
      if (status) cdp.tell("Network.responseReceived", { requestId: id, frameId, type: "Stylesheet", response: { status, url } });
      if (finished) cdp.tell("Network.loadingFinished", { requestId: id });
      if (failed) cdp.tell("Network.loadingFailed", { requestId: id, type: "Stylesheet", canceled: false, ...failed });
      if (extra) cdp.tell("Network.responseReceivedExtraInfo", { requestId: id, statusCode: extra });
      if (again) {
        cdp.tell("Network.requestWillBeSent", { requestId: `${id}-2`, frameId, loaderId, type: "Stylesheet", request: { url: again } });
        if (againTo) cdp.tell("Network.requestWillBeSent", { requestId: `${id}-2`, frameId, loaderId, type: "Stylesheet", request: { url: againTo }, redirectResponse: { status: 302, url: again } });
        cdp.tell("Network.loadingFinished", { requestId: `${id}-2` });
      }
    }
    assert.deepEqual([...recorded.due.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ["coming", "earlier-coming"], "the sheets still on their way");
    return lostSheets(recorded);
  };
  for (const order of orders(sheets)) {
    assert.deepEqual(
      lostIn(order),
      [
        { sheet: at("before.css"), error: "net::ERR_CONNECTION_CLOSED" },
        { sheet: at("changed.css"), error: "net::ERR_NETWORK_CHANGED" },
        { sheet: at("closed.css"), error: "net::ERR_CONNECTION_CLOSED" },
        { sheet: at("coming.css"), error: "" },
        { sheet: at("empty.css"), error: "net::ERR_EMPTY_RESPONSE" },
        { sheet: at("kept-out.css"), error: "net::ERR_BLOCKED_BY_CLIENT", blocked: "inspector" },
        { sheet: at("moved-to.css"), error: "net::ERR_CONNECTION_CLOSED" },
      ],
      order.map(({ id }) => id).join(" "),
    );
  }
});

test("a style sheet at an address the run does not take is in that list once, with why, whether its tunnel failed, the proxy answered for it or it is still on its way", () => {
  const { record, lostSheets } = require("../skills/easyfontkit/scripts/lib/scan");
  const cdp = tab({});
  const recorded = record(cdp);
  recorded.page.frame = "main";
  cdp.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "shown", url: "https://acme.example/" } });
  const at = (id) => `https://cdn.example:8443/${id}.css`;
  const ids = ["answered", "coming", "tunnel"];
  for (const id of ids) cdp.tell("Network.requestWillBeSent", { requestId: id, frameId: "main", loaderId: "shown", type: "Stylesheet", request: { url: at(id) } });
  cdp.tell("Network.responseReceived", { requestId: "answered", frameId: "main", type: "Stylesheet", response: { status: 403, url: at("answered") } });
  cdp.tell("Network.loadingFinished", { requestId: "answered" });
  cdp.tell("Network.loadingFailed", { requestId: "tunnel", type: "Stylesheet", canceled: false, errorText: "net::ERR_TUNNEL_CONNECTION_FAILED" });
  const outside = "is on port 8443, not 80 or 443";
  assert.deepEqual(lostSheets(recorded, new Map(ids.map((id) => [at(id), outside]))), ids.map((id) => ({ sheet: at(id), error: "", outside })));
});

// A browser test can make only net::ERR_CONNECTION_CLOSED, as Chrome 155
// told a sheet whose server ended its connection; net::ERR_NETWORK_CHANGED
// came when an address of the machine changed in two steps. So the choice
// is held here for each of the five.
test("a style sheet lost with any of the five errors a connection closed under it gives makes no kit, the least such address by text, and one lost with another error or still on its way does not, nor does any on a bot check, whatever order they are given in", () => {
  const { closedSheet } = require("../skills/easyfontkit/scripts/lib/scan");
  const { CLOSED_UNDER } = require("../skills/easyfontkit/scripts/lib/chrome");
  const at = (name) => `https://acme.example/${name}`;
  const five = ["net::ERR_CONNECTION_CLOSED", "net::ERR_SOCKET_NOT_CONNECTED", "net::ERR_CERT_VERIFIER_CHANGED", "net::ERR_NETWORK_CHANGED", "net::ERR_CONNECTION_ABORTED"];
  // On macOS a reset is such an answer too (see the next test).
  assert.deepEqual([...CLOSED_UNDER].filter((word) => word !== "net::ERR_CONNECTION_RESET").sort(), [...five].sort());
  for (const error of five) {
    const lost = [
      { sheet: at("a.css"), error: "net::ERR_EMPTY_RESPONSE" },
      { sheet: at("d.css"), error },
      { sheet: at("b.css"), error },
      { sheet: at("c.css"), error: "" },
    ];
    for (const order of orders(lost)) {
      assert.deepEqual(closedSheet(order, ""), { sheet: at("b.css"), error }, `${error}: ${order.map(({ sheet }) => sheet).join(" ")}`);
      assert.equal(closedSheet(order, "Just a moment..."), null, `${error} on a bot check`);
    }
  }
  assert.equal(closedSheet([{ sheet: at("a.css"), error: "net::ERR_EMPTY_RESPONSE" }, { sheet: at("b.css"), error: "net::ERR_CONNECTION_REFUSED" }, { sheet: at("c.css"), error: "" }], ""), null);
  assert.equal(closedSheet([], ""), null);
});

// Chrome on macOS 15 answered a page whose site closed the connection in its
// TLS handshake with net::ERR_CONNECTION_RESET, which on Linux is the site's
// own reset.
test("a reset is one of the words of a connection closed under a page on macOS and on no other system", () => {
  const chrome = path.join(__dirname, "..", "skills", "easyfontkit", "scripts", "lib", "chrome.js");
  const words = (platform) => {
    const r = spawnSync(process.execPath, ["-e", `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} }); console.log(JSON.stringify([...require(${JSON.stringify(chrome)}).CLOSED_UNDER].includes("net::ERR_CONNECTION_RESET")));`], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(["linux", "win32", "darwin"].map(words), [false, false, true]);
});

test("the scripts of the tab's own page, and the data its scripts asked for, that the browser lost with one of the five errors a connection closed under it gives are kept by address as text whatever order the browser told of them in, and not one lost otherwise, called off, of another frame or of a document the tab moved on from, nor one the same document loaded again after it was lost", () => {
  const { record, lostScripts } = require("../skills/easyfontkit/scripts/lib/scan");
  const at = (name) => `https://acme.example/${name}`;
  const requests = [
    { id: "built", type: "Script", url: at("built.js"), error: "net::ERR_CONNECTION_CLOSED" },
    { id: "moved", type: "Script", url: at("old.js"), to: at("moved.js"), error: "net::ERR_SOCKET_NOT_CONNECTED" },
    { id: "fetched", type: "Fetch", url: at("data.json"), error: "net::ERR_NETWORK_CHANGED" },
    { id: "asked", type: "XHR", url: at("asked.json"), error: "net::ERR_CERT_VERIFIER_CHANGED" },
    { id: "cut", type: "Script", url: at("cut.js"), error: "net::ERR_CONNECTION_ABORTED" },
    { id: "empty", type: "Script", url: at("empty.js"), error: "net::ERR_EMPTY_RESPONSE" },
    { id: "kept-out", type: "Script", url: "https://cdn.example/kept-out.js", error: "net::ERR_BLOCKED_BY_CLIENT" },
    { id: "called-off", type: "Fetch", url: at("called-off.json"), error: "net::ERR_CONNECTION_CLOSED", canceled: true },
    { id: "framed", type: "Script", url: at("framed.js"), frameId: "inner", error: "net::ERR_CONNECTION_CLOSED" },
    { id: "earlier", type: "Script", url: at("earlier.js"), loaderId: "first", error: "net::ERR_CONNECTION_CLOSED" },
    { id: "picture", type: "Image", url: at("logo.png"), error: "net::ERR_CONNECTION_CLOSED" },
    { id: "came", type: "Script", url: at("came.js") },
    { id: "again", type: "Fetch", url: at("again.json"), error: "net::ERR_CONNECTION_CLOSED", again: true },
  ];
  const lostIn = (order) => {
    const cdp = tab({});
    const recorded = record(cdp);
    recorded.page.frame = "main";
    cdp.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "first", url: at("first") } });
    cdp.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "shown", url: at("") } });
    for (const { id, type, url, to, error, canceled = false, frameId = "main", loaderId = "shown", again } of order) {
      cdp.tell("Network.requestWillBeSent", { requestId: id, frameId, loaderId, type, request: { url } });
      if (to) cdp.tell("Network.requestWillBeSent", { requestId: id, frameId, loaderId, type, request: { url: to }, redirectResponse: { status: 302, url } });
      if (error) cdp.tell("Network.loadingFailed", { requestId: id, type, errorText: error, canceled });
      else cdp.tell("Network.loadingFinished", { requestId: id });
      if (again) {
        cdp.tell("Network.requestWillBeSent", { requestId: `${id}-2`, frameId, loaderId, type, request: { url } });
        cdp.tell("Network.loadingFinished", { requestId: `${id}-2` });
      }
    }
    return lostScripts(recorded);
  };
  for (const order of orders(requests)) {
    assert.deepEqual(
      lostIn(order),
      [
        { url: at("asked.json"), kind: "data", error: "net::ERR_CERT_VERIFIER_CHANGED" },
        { url: at("built.js"), kind: "script", error: "net::ERR_CONNECTION_CLOSED" },
        { url: at("cut.js"), kind: "script", error: "net::ERR_CONNECTION_ABORTED" },
        { url: at("data.json"), kind: "data", error: "net::ERR_NETWORK_CHANGED" },
        { url: at("moved.js"), kind: "script", error: "net::ERR_SOCKET_NOT_CONNECTED" },
      ],
      order.map(({ id }) => id).join(" "),
    );
  }
});

test("a page that waits for style sheets that do not come is named by the least of their addresses as text, whatever order the browser asked for them in, where the first asked for was named", () => {
  const { record, waitedFor } = require("../skills/easyfontkit/scripts/lib/scan");
  const urls = ["https://acme.example/b.css", "https://acme.example/a.css", "https://acme.example/c.css"];
  for (const order of orders(urls)) {
    const cdp = tab({});
    const recorded = record(cdp);
    recorded.page.frame = "main";
    order.forEach((url, at) => cdp.tell("Network.requestWillBeSent", { requestId: `r${at}`, frameId: "main", loaderId: "shown", type: "Stylesheet", request: { url } }));
    assert.equal(waitedFor(recorded), "https://acme.example/a.css", order.join(" "));
  }
});

test("the walk down a page gives how far down it read and why it stopped with page left below it, after 40 screens, with 30 s of the run left, or where the wheel moved nothing on a page that cannot be asked whether the wheel can move it, and no reason when it reached the end, where it gave nothing", async () => {
  const { walk, SCREENS } = require("../skills/easyfontkit/scripts/lib/scan");
  const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
  // A page of the given height in a window 900 pixels high, which moves as
  // far as the wheel says, or not at all (still).
  const page = (height, still = false) => {
    let scrollY = 0;
    return {
      on: () => {},
      send: async (method, params = {}) => {
        if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 1600, clientHeight: 900 }, cssVisualViewport: { pageY: scrollY }, cssContentSize: { height } };
        if (method === "Input.dispatchMouseEvent" && !still) scrollY = Math.max(0, Math.min(height - 900, scrollY + params.deltaY));
        return {};
      },
    };
  };
  try {
    setTimeLimit(120_000);
    assert.deepEqual(await walk(page(5_000)), { stopped: "", down: 5_000, height: 5_000 });
    // A page that does not move under the wheel and, with no world to be
    // had, cannot be asked whether the wheel can move it: the walk says
    // that the wheel moved nothing, as it says that the time ran short for
    // one that cannot be asked, where it gave no reason.
    assert.deepEqual(await walk(page(18_164, true)), { stopped: "wheel", down: 900, height: 18_164 });
    // A step is four fifths of the window, 720 pixels.
    assert.equal(SCREENS, 40);
    assert.deepEqual(await walk(page(61_000)), { stopped: "screens", down: 40 * 720 + 900, height: 61_000 });
    setTimeLimit(29_000);
    assert.deepEqual(await walk(page(18_164)), { stopped: "time", down: 900, height: 18_164 });
  } finally {
    setTimeLimit(120_000);
  }
});

test("a page that did not draw is named by the least of the style sheets it waits for that hold up its drawing, so a print sheet or a preload whose address is less by text is not named, and by the least of all it waits for when none holds it up, where the first asked for was named", () => {
  const { record, waitedFor } = require("../skills/easyfontkit/scripts/lib/scan");
  const at = (name) => `https://acme.example/${name}`;
  const named = (due) => {
    const found = [];
    for (const order of orders(due)) {
      const cdp = tab({});
      const recorded = record(cdp);
      recorded.page.frame = "main";
      order.forEach(([name, blocking], step) => cdp.tell("Network.requestWillBeSent", { requestId: `r${step}`, frameId: "main", loaderId: "shown", type: "Stylesheet", request: { url: at(name) }, ...(blocking ? { renderBlockingBehavior: blocking } : {}) }));
      found.push(waitedFor(recorded));
    }
    return [...new Set(found)];
  };
  assert.deepEqual(named([["b.css", "Blocking"], ["a.css", "NonBlocking"], ["a-pre.css", "NonBlocking"]]), [at("b.css")]);
  assert.deepEqual(named([["c.css", "Blocking"], ["b.css", "Blocking"], ["a.css", "NonBlocking"]]), [at("b.css")]);
  assert.deepEqual(named([["b.css", "NonBlockingDynamic"], ["a.css", "NonBlocking"], ["c.css", "InBodyParserBlocking"]]), [at("a.css")]);
  // As an older browser tells them, with no word of the drawing.
  assert.deepEqual(named([["b.css"], ["a.css"]]), [at("a.css")]);
});

test("a page the wheel cannot move gets no reason from a walk whose run is short of time before its first step, as it gets none when the walk tries the wheel and nothing moves, and one the wheel can move or that cannot be asked is said to have run short, or with time enough to have stopped where neither the wheel nor a step made in easyfontkit's world moved it, where none of them got a reason", async () => {
  const { walk } = require("../skills/easyfontkit/scripts/lib/scan");
  const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
  // A page 18,164 pixels high in a window 900 high that answers in its own
  // world whether it can be scrolled (canScroll), and gives that answer to
  // every other question, which the walk takes for no element and for no
  // step, or, with no world to be had, nothing; the wheel moves it only when
  // it can, and neither the wheel nor a step made in its world moves it
  // where its script undoes each scroll (moves false). What it was sent, in
  // order, says when the wheel was tried and when the page was asked whether
  // it can be scrolled.
  const page = (canScroll, worlds = true, moves = canScroll) => {
    let scrollY = 0;
    const asked = [];
    const expressions = [];
    const sent = [];
    return {
      asked,
      expressions,
      sent,
      on: () => {},
      send: async (method, params = {}) => {
        asked.push(method);
        if (method === "Runtime.evaluate") expressions.push(params.expression);
        sent.push(method !== "Runtime.evaluate" ? method : params.expression.includes("innerHeight") ? "can scroll" : "evaluate");
        if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 1600, clientHeight: 900 }, cssVisualViewport: { pageY: scrollY }, cssContentSize: { height: 18_164 } };
        if (method === "Page.createIsolatedWorld") return worlds && params.frameId === "main" ? { executionContextId: 5 } : {};
        if (method === "Runtime.evaluate" && params.contextId === 5) return { result: { value: canScroll } };
        if (method === "Input.dispatchMouseEvent" && moves) scrollY = Math.max(0, Math.min(18_164 - 900, scrollY + params.deltaY));
        return {};
      },
    };
  };
  try {
    setTimeLimit(29_000);
    const still = page(false);
    assert.deepEqual(await walk(still, "main"), { stopped: "", down: 900, height: 18_164 });
    assert.ok(still.asked.includes("Runtime.evaluate"), "the page was asked");
    assert.deepEqual(await walk(page(true), "main"), { stopped: "time", down: 900, height: 18_164 });
    assert.deepEqual(await walk(page(false, false), "main"), { stopped: "time", down: 900, height: 18_164 });
    // With time enough the walk tries the wheel and then asks whether the
    // page can be scrolled: one that cannot gets no reason, as a visitor
    // cannot scroll it either.
    setTimeLimit(120_000);
    const tried = page(false);
    assert.deepEqual(await walk(tried, "main"), { stopped: "", down: 900, height: 18_164 });
    const wheeled = tried.sent.indexOf("Input.dispatchMouseEvent");
    const askedCan = tried.sent.indexOf("can scroll");
    assert.ok(wheeled >= 0 && askedCan > wheeled, `the wheel, then whether the window can move: ${tried.sent.join(", ")}`);
    // One the page says can be scrolled, where neither the wheel nor a step
    // made in its world moves it, as a page whose script undoes each scroll:
    // the walk says so, where it gave no reason and the kit said nothing.
    const framed = page(true, true, false);
    assert.deepEqual(await walk(framed, "main"), { stopped: "wheel", down: 900, height: 18_164 });
    assert.ok(framed.sent.includes("can scroll"), "whether the window can move was asked");
  } finally {
    setTimeLimit(120_000);
  }
});

// A window 1,600 pixels wide and 900 high whose content is `content` pixels
// high, standing at `scrollY` when the walk starts, as a page opened at a
// fragment does. The wheel moves it as far as it says, save where something
// at the window's middle takes the wheel (takes, given where the window
// stands), as a map, a frame or a block of code with room below does, and
// scrollBy in easyfontkit's own world moves it wherever it stands. Neither
// moves it where it does not scroll (scrolls), nor once it has moved `lock`
// times, as a page that hides its overflow on the way down. The page's own
// world says whether the window can be scrolled (canScroll; by default where
// it scrolls, has not locked and its content is higher than the window) and
// gives the large elements that scroll one at a time as the walk asks for
// the next, in the order of `elements`, as the page's world puts the largest
// first: each has `height` pixels inside a box `box` high, stands at `top`
// when found, is named `name`, is moved by no step past `lock`, as one whose
// overflow the page hides there, and leaves the document after `gone` steps.
// With no world to be had (worlds false) the page answers nothing. sent lists
// what the walk did, in order: each wheel with its point and how far, and
// "start", "can", "by", "next", "step" and "back" for the window taken to
// its top, the question whether it can be scrolled, its step in
// easyfontkit's world, the next element, a step of that element, and each
// element walked and the window taken back to their tops.
const walkPage = ({ content = 900, scrollY: start = 0, scrolls = true, takes = () => false, lock = Infinity, canScroll, worlds = true, elements = [] } = {}) => {
  let scrollY = start;
  let moves = 0;
  let kept = -1;
  const tops = elements.map(({ top = 0 }) => top);
  const steps = elements.map(() => 0);
  const sent = [];
  const expressions = [];
  const free = () => scrolls && moves < lock;
  const move = (by) => {
    if (!free()) return;
    const to = Math.max(0, Math.min(content - 900, scrollY + by));
    if (to > scrollY) moves += 1;
    scrollY = to;
  };
  const read = (at) => ({ top: tops[at], height: elements[at].height, box: elements[at].box });
  const value = (answer) => ({ result: { value: answer } });
  return {
    sent,
    expressions,
    at: () => [scrollY, ...tops],
    on: () => {},
    send: async (method, params = {}) => {
      if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 1600, clientHeight: 900 }, cssVisualViewport: { pageY: scrollY }, cssContentSize: { height: content } };
      if (method === "Page.createIsolatedWorld") return worlds && params.frameId === "main" ? { executionContextId: 5 } : {};
      if (method === "Input.dispatchMouseEvent") {
        sent.push(`wheel ${params.x} ${params.deltaY}`);
        if (params.deltaY < 0) scrollY = free() ? 0 : scrollY;
        else if (!takes(scrollY)) move(params.deltaY);
        return {};
      }
      if (method !== "Runtime.evaluate" || params.contextId !== 5) return {};
      const { expression } = params;
      expressions.push(expression);
      if (expression.includes("querySelectorAll")) {
        sent.push("next");
        if (kept + 1 >= elements.length) return value(null);
        kept += 1;
        tops[kept] = 0;
        return value({ ...read(kept), name: elements[kept].name || "div" });
      }
      if (expression.includes("for (const node of")) {
        sent.push("back");
        for (let at = 0; at <= kept; at++) tops[at] = 0;
        scrollY = 0;
        return value(true);
      }
      if (expression.includes("easyfontkitWalked = [];")) {
        sent.push("start");
        scrollY = 0;
        return value(true);
      }
      const by = expression.match(/scrollBy\(\{ top: (\d+)/);
      if (by) {
        sent.push("by");
        move(Number(by[1]));
        return value(true);
      }
      if (expression.includes("innerHeight")) {
        sent.push("can");
        return value(canScroll ?? (free() && content > 900));
      }
      const step = expression.match(/node\.scrollTop \+ (\d+)/);
      if (step) {
        sent.push("step");
        const element = elements[kept];
        steps[kept] += 1;
        if (tops[kept] < (element.lock ?? Infinity)) tops[kept] = Math.max(0, Math.min(element.height - element.box, tops[kept] + Number(step[1])));
        return value(true);
      }
      if (expression.includes("easyfontkitScroller")) return value(kept < 0 || steps[kept] >= (elements[kept].gone ?? Infinity) ? null : read(kept));
      return {};
    },
  };
};

// 0.1.6 wheeled at the window's middle, tried once more at its left edge,
// stopped where neither moved the window, and walked no element. On Chrome
// 155 a block of code as wide as the body or a frame as wide as the window
// across the window's middle stopped it, so a code block a script adds
// further down was never drawn and its font was missing from the kit, with
// no note (kit-walk.test.js's /mid-pre and /frame). A page asked for with a
// fragment opens at the element the fragment names, and 0.1.6 went down from
// there: on Chrome 155 a page whose fragment named its foot gave a kit
// without the font of the code block a script adds 3,000 pixels down
// (/end-anchor#end).
test("the window is walked from its top by the wheel at its middle, a step the wheel does not make made by scrollBy where the page can be scrolled, with no look at any point of the window, and one that hides its overflow is not walked, where the walk went down from where the window stood and stopped where neither wheel moved it", async () => {
  const { walk, SCREENS } = require("../skills/easyfontkit/scripts/lib/scan");
  const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
  const steps = (count) => Array(count).fill("wheel 800 720");
  try {
    setTimeLimit(120_000);
    // A block of code at the window's middle takes the wheel while the window
    // is above 720: that step is made by scrollBy, and the window walked on
    // to its end by the wheel, then wheeled back to its top. No element of the
    // page is large enough to be walked, so the figures are the window's.
    const pre = walkPage({ content: 18_164, takes: (y) => y < 720 });
    assert.deepEqual(await walk(pre, "main"), { stopped: "", down: 18_164, height: 18_164 });
    assert.deepEqual(pre.sent, ["start", "wheel 800 720", "can", "by", ...steps(23), "next", "back", "wheel 8 -19064"]);
    assert.ok(!pre.expressions.some((expression) => expression.includes("elementFromPoint")), "no point of the window looked at");
    // Opened 20,130 pixels down a page of 72,164, as at a fragment: walked
    // from its top, 40 steps, to 29,700.
    assert.equal(SCREENS, 40);
    const fragment = walkPage({ content: 72_164, scrollY: 20_130 });
    assert.deepEqual(await walk(fragment, "main"), { stopped: "screens", down: 40 * 720 + 900, height: 72_164 });
    assert.deepEqual(fragment.sent.slice(0, 2), ["start", "wheel 800 720"]);
    // A page that hides what overflows it, with time enough: the wheel moves
    // nothing, the page says it cannot be scrolled, and it is not stepped by
    // scrollBy, as a visitor cannot scroll it either; no reason.
    const still = walkPage({ content: 18_164, scrolls: false });
    assert.deepEqual(await walk(still, "main"), { stopped: "", down: 900, height: 18_164 });
    assert.deepEqual(still.sent, ["start", "wheel 800 720", "can", "can", "next", "back", "wheel 8 -19064"]);
    // One the page says can be scrolled, where neither the wheel nor scrollBy
    // moves it, as a page whose script undoes each scroll: the wheel's reason.
    const undone = walkPage({ content: 18_164, scrolls: false, canScroll: true });
    assert.deepEqual(await walk(undone, "main"), { stopped: "wheel", down: 900, height: 18_164 });
    // One that moved three times and then hides its overflow: the wheel's
    // reason and the window's figures, as it was moving.
    const locked = walkPage({ content: 18_164, lock: 3 });
    assert.deepEqual(await walk(locked, "main"), { stopped: "wheel", down: 3 * 720 + 900, height: 18_164 });
    assert.deepEqual(locked.sent, ["start", ...steps(4), "can", "back", "wheel 8 -19064"]);
    // Short of time at its second step: the window's figures.
    setTimeLimit(120_000);
    let wheels = 0;
    const short = walkPage({ content: 18_164 });
    const send = short.send;
    short.send = async (method, params) => {
      if (method === "Input.dispatchMouseEvent" && ++wheels === 1) setTimeLimit(29_000);
      return send(method, params);
    };
    assert.deepEqual(await walk(short, "main"), { stopped: "time", down: 720 + 900, height: 18_164 });
    assert.deepEqual(short.at(), [0], "the window back at its top");
  } finally {
    setTimeLimit(120_000);
  }
});

// An app shell as many are: html and body hide what overflows them and the
// content scrolls in an element that fills the window. Its window has
// nothing below it, so 0.1.6, which walked the window alone, sent it no
// step: on Chrome 155 a code block a script adds further down such an
// element was never drawn, and its font was missing from the kit, with no
// note (kit-walk.test.js's /shell-frame and /shell-map).
test("the large elements that scroll are walked after the window, each from its top to its end by its scrollTop, four fifths of its box a step, or of the window where the box is higher, the steps counted with the window's toward the 40, and the walk gives the figures and the name of the element it ended in, its reason where one stops moving with page below its box, and takes each back to its top, then sends the wheel up at the window's left edge, which waits for the page to draw", async () => {
  const { walk } = require("../skills/easyfontkit/scripts/lib/scan");
  const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
  try {
    setTimeLimit(120_000);
    // The element fills the window, which is no higher than its content, and
    // the page has scrolled it 1,500 down: taken to its top, nine steps of
    // 720 take it to its end. The one wheel is the last, up at the window's
    // left edge, though the window has nothing below it: it waits for the
    // page to draw, which the steps by scrollTop do not, so a page that waits
    // for a style sheet that never comes is told by it.
    const shell = walkPage({ elements: [{ height: 6_700, box: 900, top: 1_500, name: "div.app" }] });
    assert.deepEqual(await walk(shell, "main"), { stopped: "", down: 6_700, height: 6_700, element: "div.app" });
    assert.deepEqual(shell.sent, ["start", "next", ...Array(9).fill("step"), "next", "back", "wheel 8 -1800"]);
    assert.deepEqual(shell.at(), [0, 0], "the element back at its top");
    // An element 1,800 pixels high, higher than the window, of which only
    // 900 show: steps of 720, four fifths of the window, so that what passes
    // through its box passes through the window too; six take it to its end.
    const high = walkPage({ elements: [{ height: 6_000, box: 1_800, name: "div.table" }] });
    assert.deepEqual(await walk(high, "main"), { stopped: "", down: 6_000, height: 6_000, element: "div.table" });
    assert.deepEqual(high.sent, ["start", "next", ...Array(6).fill("step"), "next", "back", "wheel 8 -1800"]);
    assert.ok(high.expressions.filter((expression) => /node\.scrollTop \+ \d+/.test(expression)).every((expression) => expression.includes("node.scrollTop + 720")), "each step 720 pixels");
    // Cut at the 40th step in the element: its figures and its name.
    const tall = walkPage({ elements: [{ height: 72_170, box: 900, name: "div#app" }] });
    assert.deepEqual(await walk(tall, "main"), { stopped: "screens", down: 40 * 720 + 900, height: 72_170, element: "div#app" });
    // A window 916 pixels high, as under the body's default margins, whose
    // element at the middle takes the wheel: scrollBy takes the window to its
    // end, a step, then the element, which the wheel had moved to 720, is
    // walked from its top. With 72,170 pixels inside, the element gets the
    // other 39 steps.
    const margin = (height) => walkPage({ content: 916, takes: () => true, elements: [{ height, box: 900, top: 720, name: "main" }] });
    const nav = margin(6_100);
    assert.deepEqual(await walk(nav, "main"), { stopped: "", down: 6_100, height: 6_100, element: "main" });
    assert.deepEqual(nav.sent, ["start", "wheel 800 720", "can", "by", "next", ...Array(8).fill("step"), "next", "back", "wheel 8 -1816"]);
    assert.deepEqual(nav.at(), [0, 0], "the window and the element back at their tops");
    assert.deepEqual(await walk(margin(72_170), "main"), { stopped: "screens", down: 39 * 720 + 900, height: 72_170, element: "main" });
    // Two elements, the larger first: the outer one, 900 high with 6,900
    // inside, takes nine steps, the inner one, 600 high with 1,400 inside, two
    // of 480; with 72,000 inside the inner one gets the other 31.
    const nested = (height) => walkPage({ elements: [{ height: 6_900, box: 900, name: "div.outer" }, { height, box: 600, name: "div.inner" }] });
    const two = nested(1_400);
    assert.deepEqual(await walk(two, "main"), { stopped: "", down: 1_400, height: 1_400, element: "div.inner" });
    assert.deepEqual(two.sent, ["start", "next", ...Array(9).fill("step"), "next", "step", "step", "next", "back", "wheel 8 -1800"]);
    assert.deepEqual(two.at(), [0, 0, 0]);
    assert.deepEqual(await walk(nested(72_000), "main"), { stopped: "screens", down: 31 * 480 + 600, height: 72_000, element: "div.inner" });
    // An element whose overflow the page hides once it is 1,440 down: the
    // third step leaves it there, and the walk ends with the wheel's reason
    // and its figures.
    const locked = walkPage({ elements: [{ height: 6_114, box: 900, lock: 1_440, name: "div#app" }] });
    assert.deepEqual(await walk(locked, "main"), { stopped: "wheel", down: 1_440 + 900, height: 6_114, element: "div#app" });
    assert.deepEqual(locked.sent, ["start", "next", "step", "step", "step", "back", "wheel 8 -1800"]);
    // An element that leaves the document after two steps, as one a script
    // builds anew: the walk goes on to the next.
    const anew = walkPage({ elements: [{ height: 6_700, box: 900, gone: 2, name: "div.old" }, { height: 3_000, box: 900, name: "div.new" }] });
    assert.deepEqual(await walk(anew, "main"), { stopped: "", down: 3_000, height: 3_000, element: "div.new" });
    assert.deepEqual(anew.sent, ["start", "next", "step", "step", "next", "step", "step", "step", "next", "back", "wheel 8 -1800"]);
    // Short of time before the first step: no step, the element's figures.
    setTimeLimit(29_000);
    const short = walkPage({ elements: [{ height: 72_170, box: 900, name: "div#app" }] });
    assert.deepEqual(await walk(short, "main"), { stopped: "time", down: 900, height: 72_170, element: "div#app" });
    assert.deepEqual(short.sent, ["start", "next", "back", "wheel 8 -1800"]);
  } finally {
    setTimeLimit(120_000);
  }
});
