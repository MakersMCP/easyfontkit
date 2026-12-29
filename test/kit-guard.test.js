"use strict";

// The kit end to end in a real headless browser (skipped when none is
// installed), against pages served from this process: a page that loses a
// script, stays blank, is a bot check, answers with an error or moves itself
// on; what a page cannot make the browser do, as save a file, start a program
// of this machine or open an address that is not a web address, with the
// guard and the notes that name what it tried; the notes on font files, style
// sheets and scripts a run did not get and on a walk cut short; fonts whose
// names are too long for a file name; what reaches the terminal; the ports
// the browser listens on; and a kit made twice of one page alike.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const test = require("node:test");
const { makeFontKit, triedNotes, unreadNotes, skippedNotes, lostNotes, scriptNotes, walkNotes } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome, launch, openPage, navigate, triedSoFar, GUARD_WORLD } = require("../skills/easyfontkit/scripts/lib/chrome");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { fixture, interAs, shText, busText, socketFolder } = require("./helpers");
const { ruleFor } = require("../skills/easyfontkit/scripts/lib/rule");
const { CLI, serve, run, snapshot, earlierKitIn, sleep, onTheWeb, closingServer } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";

// A page whose script puts its heading in, in a web font, or builds it from
// data it asks for, where that script or that data is lost as its
// connection is closed under the browser: at an https address of a server
// that ends every connection, which Chrome 155 told as
// net::ERR_CONNECTION_CLOSED. Read without it, the page has its paragraph
// and no heading, and the heading's font is missing from the kit, which is
// made with a note that names what was lost. Where the page shows nothing
// without it, the run names it in place of saying the page has no text. A
// script lost otherwise, as one whose server sends no answer
// (net::ERR_EMPTY_RESPONSE), gets no note.
test("a script of the page, or data its script asked for, lost as its connection was closed under the browser is named in a note of the kit, which says the fonts of what it builds may be missing and to run again, and in the message of a run whose page shows nothing without it, where the kit was made in silence", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const { at } = await closingServer(t);
  const empty = net.createServer((socket) => {
    let got = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      got += chunk;
      if (got.includes("\r\n\r\n")) socket.end();
    });
  });
  await new Promise((resolve) => empty.listen(0, "127.0.0.1", resolve));
  t.after(() => empty.close());
  onTheWeb(t, { "empty.test:80": empty.address().port });
  const silent = "http://empty.test/silent.js";
  const built = interAs({ names: { 1: "Built Sans", 2: "Regular", 4: "Built Sans Regular", 6: "BuiltSans-Regular" } });
  const heading = `const h = document.createElement("h1"); h.textContent = "Built by a script"; h.style.fontFamily = '"Built Sans", sans-serif'; document.body.prepend(h);`;
  const page = (body) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Built</title><style>@font-face { font-family: "Built Sans"; src: url("/built.ttf") format("truetype"); } body { font-family: Georgia, serif; }</style></head><body>${body}</body></html>` });
  const { server, origin } = await serve({
    "/built.ttf": { type: "font/ttf", body: built },
    "/build.js": { type: "text/javascript", body: heading },
    "/kept": page(`<p>A page whose heading its script puts in.</p><script src="/build.js"></script>`),
    "/script": page(`<p>A page whose heading its script puts in.</p><script src="${at("build.js")}"></script><script src="${silent}"></script>`),
    "/data": page(`<p>A page whose heading its script builds from data.</p><script>fetch(${JSON.stringify(at("heading.json"))}).then((answer) => answer.json()).then(() => { ${heading} }).catch(() => {});</script>`),
    "/nothing": page(`<script src="${at("build.js")}"></script>`),
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-scripts-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const kitOf = async (route) => (await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1)), timeLimit: 60_000 })).kit;
  // With its script, the heading is in Built Sans, whose file is in the kit.
  const kept = await kitOf("/kept");
  assert.equal(kept.roles.heading && kept.roles.heading.family, "Built Sans");
  assert.deepEqual(kept.notes, []);
  const script = await kitOf("/script");
  assert.ok(!script.families.some((family) => family.name === "Built Sans"), "the heading's font is not in the kit");
  assert.deepEqual(script.notes, [`The script ${at("build.js")} did not load while the page was read (net::ERR_CONNECTION_CLOSED): fonts of what it puts on the page may be missing from the kit. Run easyfontkit again.`]);
  const data = await kitOf("/data");
  assert.deepEqual(data.notes, [`The data ${at("heading.json")} that a script of the page asked for did not load while the page was read (net::ERR_CONNECTION_CLOSED): fonts of what the script makes of it may be missing from the kit. Run easyfontkit again.`]);
  await assert.rejects(kitOf("/nothing"), { message: `${origin}/nothing lost its script ${at("build.js")} while it was read (net::ERR_CONNECTION_CLOSED), so no kit was made: read without it, the page showed no text and loaded no fonts. Try again, or check the page in a normal browser.` });
  assert.equal(fs.existsSync(path.join(parent, "nothing")), false, "nothing written");
});

test("a page that stays blank as its style sheet never comes is named by that sheet and not by a print sheet that never comes either, whose address is less by text", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Stalls</title><link rel="stylesheet" href="/held-s.css"><link rel="stylesheet" media="print" href="/held-p.css"></head><body><h1>Stalls</h1><p>Style sheets that never come.</p></body></html>` },
    "/held-s.css": { hold: true },
    "/held-p.css": { hold: true },
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stallsprint-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  await assert.rejects(makeFontKit(origin, { dir: path.join(parent, "kit"), timeLimit: 60_000 }), {
    message: `${origin}/ stayed blank: it waits for its style sheet ${origin}/held-s.css, which did not come, so no kit was made. Try again later, or check the page in a normal browser.`,
  });
});

test("the title of a bot check is quoted by its first hundred characters, as a page can give one of any length", { skip: noBrowser }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-title-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { server, origin } = await serve({ "/": { body: `<!doctype html><title>Just a moment... ${"title ".repeat(200_000)}</title><h1>Checking your browser</h1>` } });
  t.after(() => server.close());
  await assert.rejects(makeFontKit(origin, { dir: path.join(parent, "kit") }), (err) => {
    assert.match(err.message, /answered with a bot check \("Just a moment\.\.\. (?:title )+(?:t|ti|tit|titl|title)?…"\) instead of its page, so no kit was made\./);
    assert.ok(err.message.length < 400, String(err.message.length));
    return true;
  });
});

test("a bot check served instead of the page fails with a reason and leaves nothing behind", { skip: noBrowser }, async () => {
  const html = "<!doctype html><html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>";
  // Also with the error status a bot check often comes with: it is still
  // told as a bot check, with its status, and after a redirect with the
  // address it led to.
  const { server, origin } = await serve({ "/": { body: html }, "/403": { status: 403, body: html }, "/to-403": { status: 302, headers: { location: "/403" } } });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-out-"));
  const dir = path.join(parent, "kit");
  const rest = "instead of its page, so no kit was made. Open the site in a normal browser and try again later.";
  try {
    for (const [url, message] of [
      [origin, `${origin}/ answered with a bot check ("Just a moment...") ${rest}`],
      [`${origin}/403`, `${origin}/403 answered with a bot check ("Just a moment..."), HTTP 403 Forbidden, ${rest}`],
      [`${origin}/to-403`, `${origin}/to-403 led to ${origin}/403, which answered with a bot check ("Just a moment..."), HTTP 403 Forbidden, ${rest}`],
    ]) {
      await assert.rejects(makeFontKit(url, { dir, timeLimit: 60_000 }), { message });
      assert.equal(fs.existsSync(dir), false, "no folder left behind");
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that moves itself on is read where it ends, and one that ends on an address that cannot be opened or on about:blank is refused, naming the address, and the earlier kit stays", { skip: noBrowser }, async (t) => {
  // A site on the web that takes no connection: its name leads to a port of
  // this machine nothing listens on, one a server had, once it has closed.
  const closed = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  onTheWeb(t, { "dead.test:80": closed });
  const dead = "http://dead.test/";
  const page = (head, body) => `<!doctype html><html><head><title>Moves on</title>${head}</head><body><h1>Moves on</h1><p>This page sends the browser elsewhere.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/meta": { body: page(`<meta http-equiv="refresh" content="0;url=${dead}">`, "") },
    "/script": { body: page("", `<script>setTimeout(() => (location.href = ${JSON.stringify(dead)}), 50)</script>`) },
    // A redirect, and one that leads to it.
    "/302": { status: 302, headers: { location: dead } },
    "/301": { status: 301, headers: { location: "/302" } },
    "/on": { body: page("", `<script>setTimeout(() => (location.href = "/next"), 50)</script>`) },
    // A redirect to an address whose server takes the connection and never
    // answers.
    "/to-hang": { status: 302, headers: { location: "/hang" } },
    "/hang": { hold: true },
    // On to about:blank at the load event, also after a redirect, and a
    // moment after a font has come.
    "/blank": { body: page("", `<script>addEventListener("load", () => (location.href = "about:blank"))</script>`) },
    "/to-blank": { status: 302, headers: { location: "/blank" } },
    "/blank-font": {
      body: page(
        `<style>@font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); } p { font-family: "Body Sans", sans-serif; }</style>`,
        `<script>document.fonts.ready.then(() => setTimeout(() => (location.href = "about:blank"), 300))</script>`,
      ),
    },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    // Code only here, so a kit with code was read from this page.
    "/next": { body: `<!doctype html><html><head><title>Next</title></head><body><h1>Next</h1><p>The page the other one leads to.</p><pre><code>npx acme init</code></pre></body></html>` },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-moved-"));
  const dir = path.join(parent, "kit");
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    for (const route of ["/meta", "/script", "/302", "/301"]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), {
        message: `${origin}${route} led to ${dead}, which could not be opened (net::ERR_CONNECTION_REFUSED), so no kit was made. Check the page in a normal browser.`,
      });
      assert.deepEqual(snapshot(dir), before, route);
    }
    // The address asked, when it is the one that cannot be opened, also one
    // that Chrome writes otherwise than it was given.
    for (const asked of [dead, `${dead}a|b`]) {
      await assert.rejects(makeFontKit(asked, { dir, timeLimit: 60_000 }), { message: `Could not open ${asked}: net::ERR_CONNECTION_REFUSED` });
      assert.deepEqual(snapshot(dir), before, asked);
    }
    // A short run, so the server it waits for has ten seconds at most.
    await assert.rejects(makeFontKit(`${origin}/to-hang`, { dir, timeLimit: 10_000 }), {
      message: new RegExp(`^${origin}/to-hang led to ${origin}/hang, which did not answer in \\d+ s, so no kit was made\\. The site may be down or slow; try again later, or give it more time with --timeout\\.$`),
    });
    assert.deepEqual(snapshot(dir), before, "/to-hang");
    const { kit } = await makeFontKit(`${origin}/on`, { dir: path.join(parent, "on"), timeLimit: 60_000 });
    assert.equal(kit.url, `${origin}/next`);
    assert.ok(kit.roles.code, "the code of the page it moved to was read");
    assert.match(fs.readFileSync(path.join(parent, "on", "FONTS.md"), "utf8"), new RegExp(`^Read from <${origin}/next> on `, "m"));
    // A page that moves itself on to about:blank shows nothing, also when it
    // loaded a font first, and the message names the address asked, and the
    // one a redirect led to.
    for (const [route, which] of [
      ["/blank", ""],
      ["/blank-font", ""],
      ["/to-blank", `led to ${origin}/blank, which `],
    ]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), {
        message: `${origin}${route} ${which}moved itself on to about:blank, an empty page, so no kit was made. Check the page in a normal browser.`,
      });
      assert.deepEqual(snapshot(dir), before, route);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("two addresses that redirect to each other are told as the address asked, as each of them answers, also when a script or a meta refresh leads to them, and the earlier kit stays", { skip: noBrowser }, async () => {
  const page = (head, body) => `<!doctype html><html><head><title>Moves on</title>${head}</head><body><h1>Moves on</h1><p>This page sends the browser elsewhere.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/a": { status: 302, headers: { location: "/b" } },
    "/b": { status: 302, headers: { location: "/a" } },
    // A redirect into the loop, and a page that loads and then goes there.
    "/in": { status: 302, headers: { location: "/a" } },
    "/script": { body: page("", `<script>setTimeout(() => (location.href = "/a"), 50)</script>`) },
    "/meta": { body: page(`<meta http-equiv="refresh" content="0;url=/a">`, "") },
    "/at-load": { body: page("", `<script>addEventListener("load", () => (location.href = "/a"))</script>`) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-loop-"));
  const dir = path.join(parent, "kit");
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    for (const route of ["/a", "/b", "/in", "/script", "/meta", "/at-load"]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), { message: `Could not open ${origin}${route}: net::ERR_TOO_MANY_REDIRECTS` });
      assert.deepEqual(snapshot(dir), before, route);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that moves itself on to a blob: address it made is read there and named by its last web address", { skip: noBrowser }, async () => {
  // Code only inside the blob, so a kit with code was read from it.
  const blob = `URL.createObjectURL(new Blob(["<!doctype html><title>Inside</title><h1>Inside</h1><p>Text the script made.</p><pre><code>npx acme init</code></pre>"], { type: "text/html" }))`;
  const page = (script) => `<!doctype html><html><head><title>Makes a blob</title></head><body><h1>Makes a blob</h1><p>This page goes on to a page it made.</p><script>${script}</script></body></html>`;
  const { server, origin } = await serve({
    "/timed": { body: page(`setTimeout(() => (location.href = ${blob}), 300)`) },
    "/at-load": { body: page(`addEventListener("load", () => (location.href = ${blob}))`) },
    "/moved": { status: 302, headers: { location: "/timed" } },
    "/not-found": { status: 404, body: page(`setTimeout(() => (location.href = ${blob}), 300)`) },
    // A file the browser refuses to save does not move the tab, so it is
    // not the page named when the page goes on.
    "/file.bin": { type: "application/octet-stream", headers: { "content-disposition": 'attachment; filename="from-the-site.txt"' }, body: "written by the site\n" },
    "/file-then-blob": { body: page(`setTimeout(() => (location.href = "/file.bin"), 100); setTimeout(() => (location.href = ${blob}), 800)`) },
    "/file-then-blank": { body: page(`setTimeout(() => (location.href = "/file.bin"), 100); setTimeout(() => (location.href = "about:blank"), 800)`) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-blob-"));
  // A home of its own, as these pages ask for a file.
  const env = { ...process.env, HOME: parent };
  try {
    for (const [route, named] of [
      ["/timed", "/timed"],
      ["/at-load", "/at-load"],
      ["/moved", "/timed"],
      ["/file-then-blob", "/file-then-blob"],
    ]) {
      const dir = path.join(parent, route.slice(1));
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 0, cli.stderr);
      assert.match(cli.stdout, /^Saved the fonts of 127\.0\.0\.1 to /, route);
      const kit = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8"));
      assert.equal(kit.url, `${origin}${named}`, route);
      assert.ok(kit.roles.code, "the code of the page it made was read");
      const fontsMd = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
      assert.ok(fontsMd.startsWith(`# Fonts of 127.0.0.1\n\nRead from <${origin}${named}> on `), fontsMd.slice(0, 200));
      assert.ok(fs.readFileSync(path.join(dir, "fonts.css"), "utf8").startsWith(`/* Fonts of 127.0.0.1, read from ${origin}${named} on `));
    }
    // The server's answer stands: a blob's own 200 is not the page's.
    await assert.rejects(makeFontKit(`${origin}/not-found`, { dir: path.join(parent, "not-found"), timeLimit: 60_000 }), {
      message: `${origin}/not-found answered with an error, HTTP 404 Not Found, so no kit was made. Give the address of a page that loads without an error, like the site's home page.`,
    });
    const blank = await run([`${origin}/file-then-blank`, "--out", path.join(parent, "file-then-blank")], env);
    assert.equal(blank.status, 1, blank.stdout);
    assert.ok(blank.stderr.includes(`easyfontkit: ${origin}/file-then-blank moved itself on to about:blank, an empty page, so no kit was made. Check the page in a normal browser.\n`), blank.stderr);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("fonts whose names are too long for a file name still get a kit, with short file names that stay apart", { skip: noBrowser }, async () => {
  const family = "Verylongfamilyname ".repeat(17).trim();
  const cssFamily = "Verylongcssname".repeat(20);
  assert.ok(family.length > 300 && cssFamily.length >= 300);
  const font = (names) => ({ type: "font/ttf", body: interAs({ names }) });
  const face = (name, file) => `@font-face { font-family: "${name}"; src: url("${file}") format("truetype"); }`;
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Long names</title><style>
        ${face("One", "/family.ttf")}
        ${face("Two", "/same-start.ttf")}
        ${face("Three", "/style.ttf")}
        ${face(cssFamily, "/hidden.ttf")}
        h1 { font-family: "One", sans-serif; }
        h2 { font-family: "Two", sans-serif; }
        p { font-family: "Three", sans-serif; }
        pre, code { font-family: "${cssFamily}", monospace; }
      </style></head><body><h1>Tools for teams</h1><h2>Plan and launch</h2><p>Every part of the work stays where the team can see it.</p><pre><code>npx acme init</code></pre></body></html>`,
    },
    // A family's name from its file, and one the same but for its end, which
    // lies past the cut, so both are cut to the same file name.
    "/family.ttf": font({ 1: family, 2: "Regular" }),
    "/same-start.ttf": font({ 1: `${family} Two`, 2: "Regular" }),
    // A style's name from its file.
    "/style.ttf": font({ 1: "Short Family", 2: "Stylish ".repeat(40).trim() }),
    // A file that hides its names is named from the CSS.
    "/hidden.ttf": font({ 1: ".\u007f", 2: "\u007f", 6: "\u007f" }),
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-long-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(`${origin}/`, { dir, timeLimit: 60_000 });
    const names = fs.readdirSync(path.join(dir, "files"));
    assert.equal(names.length, 4, names.join("\n"));
    for (const name of names) assert.ok(Buffer.byteLength(name) <= 150, name);
    // Only a number keeps the two families cut to one name apart.
    const cut = `${"verylongfamilyname-".repeat(4)}very-400`;
    assert.deepEqual(names.filter((name) => name.endsWith("-2.ttf")), [`${cut}-2.ttf`], names.join("\n"));
    assert.ok(names.includes(`${cut}.ttf`), names.join("\n"));
    // The kit lists each file under the name it was saved with.
    const listed = kit.families.flatMap((one) => one.files.map((file) => path.basename(file.file)));
    assert.deepEqual(listed.sort(), names.sort());
    // The names in the kit itself stay whole, one written as a single word
    // with its words set apart.
    const whole = kit.families.map((one) => one.name);
    for (const name of [family, `${family} Two`]) assert.ok(whole.includes(name), whole.join("\n"));
    assert.ok(whole.some((name) => name.replace(/ /g, "") === cssFamily), whole.join("\n"));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that sends the browser to a file served as an attachment, as a
// download link does. Chrome on Linux saves a download in the Downloads
// folder of the home it runs with, where nothing removes it.
const noDownloads = noBrowser || (process.platform !== "linux" && "Chrome reads where it saves a download from HOME on Linux only");
const savedIn = (home) =>
  fs
    .readdirSync(home, { recursive: true })
    .map(String)
    .filter((name) => /from-the-site|\.crdownload$/.test(name));
function attachment(onAsked) {
  return {
    type: "application/octet-stream",
    headers: { "content-disposition": 'attachment; filename="from-the-site.txt"' },
    get body() {
      onAsked();
      return "written by the site\n";
    },
  };
}
const startsDownload = (script) => `<!doctype html><html><head><title>Download</title></head><body><h1>Download</h1><p>A page that gets a file.</p><a id="file" href="/file.bin">The file</a><script>${script}</script></body></html>`;

test("a page cannot make the browser save a file and is read where it stays, and an address that is a file gets no kit and saves nothing, in the home the browser runs with or in its download folder in the temp folder", { skip: noDownloads }, async () => {
  let asked = 0;
  const { server, origin } = await serve({
    "/script": { body: startsDownload(`setTimeout(() => (location.href = "/file.bin"), 300)`) },
    "/click": { body: startsDownload(`setTimeout(() => document.getElementById("file").click(), 300)`) },
    "/file.bin": attachment(() => asked++),
    "/to-file": { status: 302, headers: { location: "/file.bin" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-download-"));
  const home = path.join(parent, "home");
  fs.mkdirSync(home);
  const tmp = path.join(parent, "tmp");
  fs.mkdirSync(tmp);
  const env = { ...process.env, HOME: home, TMPDIR: tmp };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DOWNLOAD_DIR;
  // A file saved in the temp folder while a run goes on, as in the
  // browser's download folder in its profile, which goes with the profile
  // once the run ends.
  const seen = new Set();
  const look = setInterval(() => {
    try {
      for (const name of savedIn(tmp)) seen.add(name);
    } catch {
      // A folder that went while it was read.
    }
  }, 25);
  try {
    for (const route of ["/script", "/click"]) {
      const was = asked;
      const dir = path.join(parent, route.slice(1));
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 0, cli.stderr);
      assert.ok(asked > was, `${route} sent the browser to the file`);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8")).url, `${origin}${route}`, "the page stayed where it was");
      assert.deepEqual(savedIn(home), [], route);
    }
    for (const [route, message] of [
      ["/file.bin", `Could not open ${origin}/file.bin: net::ERR_ABORTED`],
      ["/to-file", `${origin}/to-file led to ${origin}/file.bin, which could not be opened (net::ERR_ABORTED), so no kit was made. Check the page in a normal browser.`],
    ]) {
      const was = asked;
      const dir = path.join(parent, `asked${route.replace(/\W/g, "-")}`);
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 1, cli.stdout);
      assert.ok(cli.stderr.includes(`easyfontkit: ${message}\n`), cli.stderr);
      assert.ok(asked > was, `${route} sent the browser to the file`);
      assert.equal(fs.existsSync(dir), false, "nothing written");
      assert.deepEqual(savedIn(home), [], route);
    }
    assert.deepEqual([...seen], [], "no file was saved in the temp folder");
  } finally {
    clearInterval(look);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a download a page starts writes nothing in the Downloads folder of the home the browser runs with, not for a moment and not when the run is stopped then, as the browser's download folder is in its profile", { skip: noDownloads }, async () => {
  // Chrome writes the first bytes of a download into a hidden file in its
  // download folder before it refuses the download: the file that is held
  // keeps that moment going.
  let held = null;
  const asked = { file: 0, held: 0 };
  const server = http.createServer((req, res) => {
    const route = req.url.split("?")[0];
    if (route === "/file.bin") asked.file++;
    if (route === "/held.bin") asked.held++;
    if (route === "/file.bin") return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="from-the-site.txt"' }).end("written by the site\n".repeat(100));
    if (route === "/held.bin") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="from-the-site.txt"' });
      res.write(Buffer.alloc(65_536, 120));
      if (held) held(res);
      return;
    }
    const to = route === "/held" ? "/held.bin" : "/file.bin";
    res.writeHead(200, { "content-type": "text/html" }).end(startsDownload(`setTimeout(() => (location.href = "${to}"), 300)`));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-downloads-"));
  const home = path.join(parent, "home");
  const downloads = path.join(home, "Downloads");
  fs.mkdirSync(downloads, { recursive: true });
  const tmp = path.join(parent, "tmp");
  fs.mkdirSync(tmp);
  const env = { ...process.env, HOME: home, TMPDIR: tmp };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DOWNLOAD_DIR;
  // Every entry that shows up there, also one that goes again at once.
  const seen = [];
  const watcher = fs.watch(downloads, (event, name) => seen.push(`${event} ${name}`));
  try {
    const cli = await run([`${origin}/`, "--out", path.join(parent, "kit")], env);
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(asked.file, "the page sent the browser to the file");
    // A stop while the browser has the start of the file.
    const stopped = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, `${origin}/held`, "--out", path.join(parent, "stopped")], { env, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      held = (res) => setTimeout(() => {
        child.kill("SIGTERM");
        res.destroy();
      }, 500);
      child.on("close", (status, signal) => resolve({ status, signal, stderr }));
    });
    assert.equal(stopped.signal, "SIGTERM", stopped.stderr);
    assert.ok(asked.held, "the page sent the browser to the held file");
    await sleep(500);
    assert.deepEqual(seen, [], "nothing came into the Downloads folder");
    assert.deepEqual(fs.readdirSync(downloads), []);
    assert.deepEqual(savedIn(home), []);
    assert.deepEqual(fs.readdirSync(tmp), [], "the profile went, with the start of the file in it");
  } finally {
    watcher.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a temp folder whose path has a line feed in it, or is longer than what the browser reads of a line of user-dirs.dirs, has no part of a page's download written in the folder that the path before that names", { skip: noDownloads }, async () => {
  let asked = 0;
  const { server, origin } = await serve({
    "/": { body: startsDownload(`setTimeout(() => (location.href = "/file.bin"), 300)`) },
    "/file.bin": attachment(() => asked++),
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "efk-dirs-"));
  const home = path.join(parent, "home");
  fs.mkdirSync(home);
  // Chrome reads 511 bytes of a line, 493 of them the path after
  // XDG_DOWNLOAD_DIR=": this folder's path is as long as that, so a line cut
  // there names it, and the temp folder is one in it.
  const names = [];
  for (let left = 493 - Buffer.byteLength(parent); left > 0; ) {
    const name = "a".repeat(Math.min(200, left - 1 > 200 && left - 1 < 203 ? 100 : left - 1));
    names.push(name);
    left -= name.length + 1;
  }
  const cut = path.join(parent, ...names);
  assert.equal(Buffer.byteLength(cut), 493);
  const cases = [
    ["a line feed", path.join(parent, "before"), "\nafter"],
    ["a forged line", path.join(parent, "forged"), '\nXDG_DOWNLOAD_DIR="'],
    ["a long path", cut, "c".repeat(50)],
  ];
  const watchers = [];
  try {
    const runs = await Promise.all(
      cases.map(async ([what, folder, name]) => {
        const tmp = what === "a line feed" ? `${folder}${name}` : path.join(folder, name);
        fs.mkdirSync(folder, { recursive: true });
        fs.mkdirSync(tmp, { recursive: true });
        // Every entry that shows up there, also one that goes at once.
        const seen = [];
        watchers.push(fs.watch(folder, (event, entry) => seen.push(`${event} ${entry}`)));
        const env = { ...process.env, HOME: home, TMPDIR: tmp };
        delete env.XDG_CONFIG_HOME;
        delete env.XDG_DOWNLOAD_DIR;
        const cli = await run([`${origin}/`, "--out", path.join(parent, `kit ${what}`)], env);
        return { what, seen, cli, left: fs.readdirSync(tmp) };
      }),
    );
    await sleep(100);
    for (const { what, seen, cli, left } of runs) {
      assert.equal(cli.status, 0, `${what}: ${cli.stderr}`);
      assert.deepEqual(seen, [], what);
      assert.deepEqual(left, [], what);
    }
    assert.equal(asked, cases.length, "each page sent the browser to the file");
    assert.deepEqual(savedIn(home), []);
  } finally {
    for (const watcher of watchers) watcher.close();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Chrome ended as it started there until 0.2.2: it checks that the folder it
// makes for its socket has mode 700.
test("a kit is made with the temp folder on an NTFS disk, which gives every folder the same mode on Linux, and nothing of the run stays there", { skip: noBrowser || (["mkntfs", "ntfs-3g", "fusermount"].some((tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status !== 0) && "mkntfs, ntfs-3g or fusermount is not on this system") }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "efk-ntfs-"));
  const image = path.join(parent, "ntfs.img");
  const mount = path.join(parent, "disk");
  fs.mkdirSync(mount);
  fs.closeSync(fs.openSync(image, "w"));
  fs.truncateSync(image, 64 * 1048576);
  const { server, origin } = await serve({ "/": { body: `<!doctype html><title>t</title><style>@font-face { font-family: Inter; src: url(/inter.woff2) format("woff2"); } h1 { font-family: Inter; }</style><h1>Read there</h1>` }, "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") } });
  let mounted = false;
  try {
    const formatted = spawnSync("mkntfs", ["-F", "-f", "-Q", image], { encoding: "utf8" });
    assert.equal(formatted.status, 0, formatted.stderr);
    const tried = spawnSync("ntfs-3g", ["-o", `uid=${process.getuid()},gid=${process.getgid()}`, image, mount], { encoding: "utf8" });
    mounted = tried.status === 0;
    if (!mounted) return t.skip(`ntfs-3g could not mount the image here: ${tried.stderr.trim()}`);
    assert.notEqual(fs.statSync(fs.mkdtempSync(path.join(mount, "mode-"))).mode & 0o777, 0o700);
    for (const name of fs.readdirSync(mount)) fs.rmdirSync(path.join(mount, name));
    const cli = await run([`${origin}/`, "--out", path.join(parent, "kit"), "--json"], { ...process.env, TMPDIR: mount });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).roles.heading.family, "Inter");
    assert.deepEqual(fs.readdirSync(mount), []);
  } finally {
    server.close();
    if (mounted) spawnSync("fusermount", ["-u", "-z", mount]);
    fs.rmSync(image, { force: true });
    fs.rmSync(path.join(parent, "kit"), { recursive: true, force: true });
    try {
      fs.rmdirSync(mount);
      fs.rmdirSync(parent);
    } catch {
      // Still held by the mount.
    }
  }
});

test("the browser stays told to save nothing until it is closed, also once the session of its tab has been let go of", { skip: noDownloads }, async () => {
  let asked = 0;
  const { server, origin } = await serve({
    "/": { body: startsDownload(`setTimeout(() => (location.href = "/file.bin"), 400)`) },
    "/file.bin": attachment(() => asked++),
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-download-"));
  const saved = Object.fromEntries(["HOME", "XDG_CONFIG_HOME", "XDG_DOWNLOAD_DIR"].map((name) => [name, process.env[name]]));
  process.env.HOME = parent;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_DOWNLOAD_DIR;
  const screen = { width: 800, height: 600 };
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch(screen, { rule: ruleFor(`${origin}/`) });
    const cdp = await openPage(chrome, screen);
    await cdp.send("Page.navigate", { url: `${origin}/` });
    cdp.close();
    for (let waited = 0; waited < 10_000 && !asked; waited += 50) await sleep(50);
    assert.ok(asked, "the page sent the browser to the file");
    await sleep(1_000);
    assert.deepEqual(savedIn(parent), []);
  } finally {
    if (chrome) await chrome.close();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// The ports that the processes whose command line names the given text
// listen on, from /proc on Linux. A kernel with IPv6 turned off has no
// /proc/net/tcp6: the IPv4 table is read all the same.
function listening(named, tables = ["/proc/net/tcp", "/proc/net/tcp6"]) {
  const sockets = new Set();
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(named)) continue;
      for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
        const socket = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (socket) sockets.add(socket[1]);
      }
    } catch {
      // Gone, or not this user's.
    }
  }
  const ports = [];
  for (const table of tables) {
    let text;
    try {
      text = fs.readFileSync(table, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") continue;
      throw err;
    }
    for (const line of text.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      // The state 0A is LISTEN; the tenth field is the socket's inode.
      if (fields[3] === "0A" && sockets.has(fields[9])) ports.push(parseInt(fields[1].split(":")[1], 16));
    }
  }
  return ports;
}

// Stand-ins on PATH for the programs the browser hands an address that is
// not a web address to (mailto:, news:), each writing down that it was
// started, so that no test starts the user's own mail program, as a test of
// another kit's code once did on a desktop. Nor does a test run with a
// display or a session bus to reach, through which the desktop could open
// the address another way: its session bus is a socket that is never made,
// in a runtime folder of its own, where libdbus would look for one.
function recordingHandlers(root) {
  const dir = path.join(root, "handlers");
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(root, "started.log");
  for (const name of ["xdg-open", "xdg-email", "xdg-settings", "x-www-browser", "www-browser", "sensible-browser", "gio", "kde-open", "gnome-open", "exo-open"]) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "$0 $*" >> ${shText(log)}\n`, { mode: 0o755 });
  }
  const runtime = path.join(root, "run");
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=${busText(path.join(runtime, "no-bus"))}`, XDG_RUNTIME_DIR: runtime };
  for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP", "DESKTOP_SESSION", "BROWSER"]) delete env[name];
  return { env, started: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
}

// A stand-in for a desktop's portal: it owns the portal's names on a bus,
// prints each call it gets, answers it with an error and opens nothing.
const PORTAL = `import sys
import gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib
conn = Gio.DBusConnection.new_for_address_sync(sys.argv[1], Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
def calls(connection, message, incoming):
    if incoming and message.get_message_type() == Gio.DBusMessageType.METHOD_CALL and message.get_destination() != "org.freedesktop.DBus":
        print("CALL", message.get_interface(), message.get_member(), message.get_body(), flush=True)
        connection.send_message(message.new_method_error_literal("org.freedesktop.DBus.Error.NotSupported", "stand-in portal"), Gio.DBusSendMessageFlags.NONE)
        return None
    return message
conn.add_filter(calls)
for name in ("org.freedesktop.portal.Desktop", "org.freedesktop.FileManager1"):
    conn.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", GLib.Variant("(su)", (name, 4)), None, Gio.DBusCallFlags.NONE, -1, None)
print("owned", flush=True)
GLib.MainLoop().run()
`;

// A session bus of the test's own, that starts no service of the machine's,
// with the stand-in portal on it, as a desktop has: { address, runtime,
// calls, close }, calls giving each call the portal got so far, or { skip }
// with why there is none: no dbus-daemon, no Python with Gio, or no folder
// whose path leaves dbus-daemon room for its socket (socketFolder). The
// socket is the bus file of its runtime folder, where a desktop's is. The
// address writes the socket's path as D-Bus reads it (busText), whatever
// the temp folder's name holds. With a temp folder of 66 bytes or more, the
// socket's path passed the 99 bytes dbus-daemon takes, and the portal never
// came.
async function privateBus() {
  const python = spawnSync("python3", ["-I", "-c", "import gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio"], { stdio: "ignore" });
  if (python.status !== 0 || spawnSync("dbus-daemon", ["--version"], { stdio: "ignore" }).status !== 0) return { skip: "no dbus-daemon, or no Python with Gio, to make a bus with a portal on it" };
  const room = socketFolder("easyfontkit-portal-", "bus", 99);
  if (room.skip) return room;
  const runtime = room.folder;
  const socket = path.join(runtime, "bus");
  fs.writeFileSync(path.join(runtime, "bus.conf"), `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">\n<busconfig><type>session</type><listen>unix:path=${busText(socket)}</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
  fs.writeFileSync(path.join(runtime, "portal.py"), PORTAL);
  const bare = { PATH: "/usr/bin:/bin" };
  const daemon = spawn("dbus-daemon", [`--config-file=${path.join(runtime, "bus.conf")}`, "--nofork", "--nopidfile"], { stdio: "ignore", env: bare });
  let portal = null;
  const close = () => {
    if (portal) portal.kill();
    daemon.kill();
    fs.rmSync(runtime, { recursive: true, force: true });
  };
  for (let waited = 0; waited < 10_000 && !fs.existsSync(socket); waited += 50) await sleep(50);
  if (!fs.existsSync(socket)) {
    close();
    throw new Error(`dbus-daemon made no socket at ${socket}`);
  }
  const address = `unix:path=${busText(socket)}`;
  portal = spawn("python3", ["-I", path.join(runtime, "portal.py"), address], { stdio: ["ignore", "pipe", "ignore"], env: bare });
  let said = "";
  portal.stdout.on("data", (chunk) => (said += chunk));
  for (let waited = 0; waited < 20_000 && !said.includes("owned"); waited += 50) await sleep(50);
  if (!said.includes("owned")) {
    close();
    throw new Error("the stand-in portal did not take its names");
  }
  return { address, runtime, calls: () => said.split("\n").filter((line) => line.startsWith("CALL ")), close };
}

// A browser installed as a snap or a Flatpak runs in a sandbox of its own,
// which may not take the stand-ins or the bus it is started with: the note
// on an address that reached it says so, and one the page's own guard
// cancelled is still not opened.
test("a browser installed as a snap or a Flatpak is not said to have opened nothing that reached it, nor an address given that redirects to one that is not a web address", { skip: noBrowser || (process.platform !== "linux" && "snaps and Flatpaks are on Linux"), timeout: 180_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-flatpak-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // The browser through a link in a Flatpak's exports, as such an install
  // gives it.
  const exports = path.join(parent, "share", "flatpak", "exports", "bin");
  fs.mkdirSync(exports, { recursive: true });
  const browser = path.join(exports, "org.chromium.Chromium");
  fs.writeFileSync(browser, `#!/bin/sh\nexec ${shText(findChrome())} "$@"\n`, { mode: 0o755 });
  const { server, origin } = await serve({
    "/": { body: '<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p><iframe src="mailto:frame@example.com" style="width:1px;height:1px;border:0"></iframe><script>setTimeout(() => (location.href = "mailto:own@example.com"), 300);</script></body></html>' },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
  });
  t.after(() => server.close());
  const { env, started } = recordingHandlers(parent);
  const result = await run([`${origin}/`, "--out", path.join(parent, "kit"), "--json"], { ...env, CHROME_PATH: browser });
  assert.equal(result.status, 0, result.stderr);
  // The address that reached the browser is named first, as the notes stand.
  assert.deepEqual(JSON.parse(result.stdout).notes, [
    "The page tried to open mailto:frame@example.com, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.",
    "The page tried to open mailto:own@example.com, which is not a web address: it was not opened.",
  ]);
  // A redirect of the address given reached such a browser too.
  const redirect = await run([`${origin}/to-mail`, "--out", path.join(parent, "redirect")], { ...env, CHROME_PATH: browser });
  assert.equal(redirect.status, 1, redirect.stdout);
  assert.ok(redirect.stderr.endsWith(`easyfontkit: ${origin}/to-mail led to mailto:redirect@example.com, which is not a web address, so no kit was made, and the system may have opened it with a program of its own, such as the mail program. Give the address of a page of the site itself.\n`), redirect.stderr);
  assert.equal(fs.existsSync(path.join(parent, "redirect")), false, "nothing written");
  assert.equal(started(), "", "no program of the machine was started");
});

// Chrome on Linux hands a frame's mailto:, a redirect to one or a frame of
// another site that moves to one to the desktop's portal over the session
// bus when it finds one there, which opens the user's own mail program, and
// never looks on PATH. The run gives the browser a bus where nothing
// listens, whatever bus it has itself.
test("on Linux a site's mailto: reaches no desktop portal, also when this process has a session bus with one on it: not by a frame, a frame's redirect, another site's frame that moves there, the page's own move or a redirect of the address given", { skip: noBrowser || (process.platform !== "linux" && "the desktop's portal is on Linux"), timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-portal-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const bus = await privateBus();
  if (bus.skip) return t.skip(bus.skip);
  t.after(bus.close);
  // The bus works, and its portal writes down what it is asked to open.
  spawnSync("python3", ["-I", "-c", "import sys, gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio, GLib; c = Gio.DBusConnection.new_for_address_sync(sys.argv[1], Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None); c.call_sync('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.OpenURI', 'OpenURI', GLib.Variant('(ssa{sv})', ('', 'mailto:control@example.com', {})), None, Gio.DBusCallFlags.NONE, 5000, None)", bus.address], { stdio: "ignore", timeout: 10_000, env: { PATH: "/usr/bin:/bin" } });
  for (let waited = 0; waited < 5_000 && !bus.calls().length; waited += 50) await sleep(50);
  assert.equal(bus.calls().length, 1);
  assert.match(bus.calls()[0], /OpenURI OpenURI \('', 'mailto:control@example\.com'/);
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const frame = (src) => `<iframe src="${src}" style="width:1px;height:1px;border:0"></iframe>`;
  const routes = {
    "/frame": { body: page(frame("mailto:frame@example.com?subject=Hi")) },
    "/frame-redirect": { body: page(frame("/to-mail-frame")) },
    "/to-mail-frame": { status: 302, headers: { location: "mailto:frame-redirect@example.com" } },
    "/far": { body: page('<script>setTimeout(() => (location.href = "mailto:far@example.com"), 200);</script>') },
    "/moves": { body: page('<script>location.href = "mailto:own@example.com";</script>') },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
  };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name, whose frame runs apart
  // from the page, with no guard of the kit's in it.
  routes["/far-frame"] = { body: page(frame(`${origin.replace("127.0.0.1", "localhost")}/far`)) };
  const { env, started } = recordingHandlers(parent);
  Object.assign(env, { DBUS_SESSION_BUS_ADDRESS: bus.address, XDG_RUNTIME_DIR: bus.runtime });
  // Each way in a browser of its own: a browser that has handed one such
  // address on holds back the next ones for a while.
  for (const [way, route, status] of [
    ["a frame", "/frame", 0],
    ["a frame's redirect", "/frame-redirect", 0],
    ["another site's frame that moves there", "/far-frame", 0],
    ["the page's own move", "/moves", 0],
    ["a redirect of the address given", "/to-mail", 1],
  ]) {
    const result = await run([`${origin}${route}`, "--out", path.join(parent, route.slice(1)), "--json"], env);
    assert.equal(result.status, status, `${way}: ${result.stderr}`);
    if (way === "a frame" || way === "the page's own move") assert.match(JSON.parse(result.stdout).notes.join("\n"), /The page tried to open mailto:(frame|own)@example\.com.*, which is not a web address: it was not opened\./, way);
    assert.deepEqual(bus.calls().slice(1), [], `the browser did not reach the bus for ${way}`);
    assert.equal(started(), "", `nothing started for ${way}`);
  }
});

// A page that goes to mailto: as it loads, by a script and by a refresh,
// asks for a window at one and has a frame at news:, which Chrome on Linux
// handed to xdg-email and xdg-open, after asking xdg-settings, without
// asking anyone: the user's mail program would start with what the site
// wrote. A redirect to mailto: reaches the browser too, and is no page.
test("no page makes the browser start a program of this machine, by moving to mailto: as it loads, by a refresh, a window, a frame at news: or a frame that redirects to mailto:, and an address that redirects to mailto: gets no kit and says so", { skip: noBrowser || (process.platform !== "linux" && "the browser hands these addresses to programs on PATH on Linux and the like only"), timeout: 240_000 }, async () => {
  const page = (head, body) => `<!doctype html><html><head><title>Mail</title>${head}</head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/moves": { body: page("", '<iframe src="news:comp.lang.c"></iframe><iframe src="/frame-to-mail"></iframe><script>location.href = "mailto:hello@example.com?subject=Hi"; window.open("mailto:window@example.com");</script>') },
    "/refresh": { body: page('<meta http-equiv="refresh" content="0;url=mailto:refresh@example.com">', "") },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
    "/frame-to-mail": { status: 302, headers: { location: "mailto:frame@example.com" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-mailto-"));
  const { env, started } = recordingHandlers(parent);
  try {
    const moves = await run([`${origin}/moves`, "--out", path.join(parent, "moves"), "--json"], env);
    assert.equal(moves.status, 0, moves.stderr);
    const { notes } = JSON.parse(moves.stdout);
    // Of the four the page tried, the first three by their text are named,
    // whatever order the browser told of them in, which a busy machine can
    // change, and the fourth, news:comp.lang.c, is counted past them.
    const named = ["mailto:frame@example.com", "mailto:hello@example.com?subject=Hi", "mailto:window@example.com"];
    assert.deepEqual(
      notes.filter((note) => /^(The page tried to open|It tried) /.test(note)),
      [...named.map((url) => `The page tried to open ${url}, which is not a web address: it was not opened.`), "It tried 1 more address that is not a web address as well."],
      notes.join("\n"),
    );
    const refresh = await run([`${origin}/refresh`, "--out", path.join(parent, "refresh"), "--json"], env);
    assert.equal(refresh.status, 0, refresh.stderr);
    assert.ok(JSON.parse(refresh.stdout).notes.includes("The page tried to open mailto:refresh@example.com, which is not a web address: it was not opened."), refresh.stdout);
    const redirect = await run([`${origin}/to-mail`, "--out", path.join(parent, "redirect")], env);
    assert.equal(redirect.status, 1, redirect.stdout);
    assert.ok(redirect.stderr.includes(`easyfontkit: ${origin}/to-mail led to mailto:redirect@example.com, which is not a web address, so no kit was made. Give the address of a page of the site itself.\n`), redirect.stderr);
    assert.equal(fs.existsSync(path.join(parent, "redirect")), false, "nothing written");
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Where strace may follow a program and every program it starts, as Linux
// lets a process trace its own children (Yama's ptrace_scope 1, Ubuntu's
// own): false, else why not. Not null, which node:test reports as a skip
// of a test it runs all the same.
const noStrace = (() => {
  if (process.platform !== "linux") return "strace is for Linux";
  const probe = spawnSync("strace", ["-f", "-qq", "-e", "trace=execve", "-o", "/dev/null", "--", "true"], { encoding: "utf8", timeout: 30_000 });
  return probe.status === 0 ? false : `no strace that may follow a program here: ${(probe.stderr || String(probe.error)).trim()}`;
})();

// The browser, through a wrapper CHROME_PATH names, under strace, which
// writes down every program the browser and its helpers start or try to
// start, with its command line, as /proc read now and then cannot: true,
// which the stand-ins led to until 0.2.0, ran for a millisecond. One file
// for each process, `log` and its pid, so no line of one is cut by
// another's. strace hands the browser its pipe on file descriptors 3 and 4
// as it got them. Gives the wrapper.
function tracedChrome(folder, log) {
  const wrapper = path.join(folder, `traced-chrome-${path.basename(log)}`);
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec strace -f -ff -qq -e trace=execve -s 65536 -o ${shText(log)} -- ${shText(findChrome())} "$@"\n`, { mode: 0o755 });
  return wrapper;
}

// Each start of a program strace wrote down for the wrapper of `log`: the
// program, its command line as strace writes it and how it ended (0, or -1
// and the error's name).
function execs(log) {
  const files = fs.readdirSync(path.dirname(log)).filter((name) => name.startsWith(`${path.basename(log)}.`));
  return files
    .flatMap((name) => fs.readFileSync(path.join(path.dirname(log), name), "utf8").replace(/ <unfinished \.\.\.>\n<\.\.\. execve resumed>/g, "").split("\n"))
    .map((line) => /^execve\("((?:[^"\\]|\\.)*)", \[(.*)\](?:, 0x[0-9a-f]+ \/\* \d+ vars? \*\/)?\) = (0|-1 [A-Z]+)/.exec(line))
    .filter(Boolean)
    .map(([, program, args, result]) => ({ program, args, result }));
}

// Chrome on Linux hands a frame's mailto: address, a frame's redirect to
// one and a frame at a scheme of its own to xdg-settings and xdg-email,
// which it finds through PATH as glibc's execvp does, with no portal on its
// cut session bus, and the stand-ins come first there. Each is a link to
// itself, so the start fails with ELOOP and execvp looks no further: no
// program starts, and no process holds the page's address or scheme on its
// command line, where every user of the machine can read it. Until 0.2.0
// each stand-in was a link to true, which ran with them on its command line
// (seen on Chrome 155: xdg-settings check default-url-scheme-handler <the
// page's scheme> and xdg-email <the page's mailto: address>).
test("on Linux a page's mailto: frame, a frame's redirect to mailto: and a frame at a scheme of its own start no program: every start of a stand-in the browser tries fails with ELOOP, no program of that name is tried after it, and none starts with the page's address or scheme on its command line", { skip: noBrowser || noStrace, timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-traced-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const canary = `zqs${process.pid}k${Date.now().toString(36)}`;
  const page = (frame) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p><iframe src="${frame}" style="width:1px;height:1px;border:0"></iframe></body></html>`;
  const { server, origin } = await serve({
    "/mail": { body: page(`mailto:${canary}m@example.com?subject=${canary}`) },
    "/redirect": { body: page("/to-mail") },
    "/to-mail": { status: 302, headers: { location: `mailto:${canary}r@example.com` } },
    "/scheme": { body: page(`${canary}s:x`) },
  });
  t.after(() => server.close());
  // Programs by those names later on PATH, which write down that they ran.
  const { env, started } = recordingHandlers(parent);
  // Each way in a browser of its own: a browser that has handed one such
  // address on holds back the next ones for a while.
  for (const way of ["mail", "redirect", "scheme"]) {
    const log = path.join(parent, `${way}.strace`);
    const result = await run([`${origin}/${way}`, "--out", path.join(parent, way), "--json"], { ...env, CHROME_PATH: tracedChrome(parent, log) });
    assert.equal(result.status, 0, `${way}: ${result.stderr}`);
    const all = execs(log);
    const handed = all.filter(({ args }) => args.includes(canary));
    // The browser did try: for an address, xdg-email with it, after
    // xdg-settings; for a scheme, xdg-settings with its name.
    assert.ok(handed.some(({ args }) => (way === "scheme" ? /^"xdg-settings", /.test(args) : /^"xdg-email", "mailto:/.test(args))), `${way}: the browser tried to hand it on\n${handed.map((e) => e.args).join("\n")}`);
    for (const { program, args, result: ended } of handed) {
      assert.equal(path.basename(path.dirname(program)), "stand-ins", `${way}: ${program}`);
      assert.equal(ended, "-1 ELOOP", `${way}: ${args}`);
    }
    // No program of those names was tried anywhere else, nor started.
    assert.deepEqual(all.filter(({ program }) => /\/(xdg-[a-z]+|x-www-browser|www-browser|sensible-browser)$/.test(program) && path.basename(path.dirname(program)) !== "stand-ins"), [], way);
    assert.deepEqual(all.filter(({ args, result: ended }) => args.includes(canary) && ended === "0"), [], way);
  }
  assert.equal(started(), "", "no program of the machine was started");
});

// What a terminal or a reader takes as a command, and what turns text around
// (the train's rule of 2026-12-16, kit lessons 3.18): CSI, OSC 52, which
// writes to the clipboard, OSC 0, which sets the title, their 8-bit C1
// forms, DEL, NEL and U+202E.
const HOSTILE_TEXT = "\x1b[31m\x1b[2J\x1b]52;c;ZXZpbA==\x07\x1b]0;zqTITLE\x07\x9b31m\x9d0;zqC1\x9c\x7f\x85\u{202e}";
// Every character that acts on a terminal or hides in text, but the line
// feed between the lines of a file.
const RAW_TEXT = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}]/u;
const noRaw = (label, text) => {
  const at = String(text).search(RAW_TEXT);
  assert.equal(at, -1, `${label} holds ${JSON.stringify(String(text).slice(Math.max(0, at - 20), at + 20))}`);
};

test("no control character or character that turns text around reaches the terminal, the JSON, FONTS.md, fonts.css or fonts.json raw: CSI, OSC 52 and OSC 0, their 8-bit forms, DEL, NEL and U+202E in a FontFace's and a style sheet's font names, a font file's license text, maker, designer, copyright and license address, a bot check's title and the folder's name each come out escaped", { skip: noBrowser, timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-escape-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const evil = HOSTILE_TEXT;
  // A text as a CSS string writes it, every one of those characters as its
  // hex escape, so the page's own bytes are plain.
  const css = (text) => Array.from(text, (c) => (RAW_TEXT.test(c) || /["\\]/.test(c) ? `\\${c.codePointAt(0).toString(16)} ` : c)).join("");
  const face = interAs({ names: { 0: `Copyright 2026 ${evil} Face`, 1: `Face ${evil} Sans`, 2: "Regular", 4: `Face ${evil} Sans`, 6: "FaceSans-Regular", 8: `Maker ${evil}`, 9: `Designer ${evil}`, 13: `Licensed to the site only ${evil}`, 14: `https://license.example/${evil}` } });
  const sheet = interAs({ names: { 1: `Sheet ${evil} Grotesk`, 2: "Regular", 4: `Sheet ${evil} Grotesk`, 6: "SheetGrotesk-Regular", 8: "Sheet Type", 13: `Webfont sold by Sheet Type ${evil}` } });
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Fonts ${evil}</title>
      <style>@font-face { font-family: "${css(`Sheet ${evil} Name`)}"; src: url("/sheet.ttf") format("truetype"); }
      h1 { font-family: "${css(`Sheet ${evil} Name`)}", sans-serif; }</style></head>
      <body><h1>Words of the heading</h1><p>The body text of the page, drawn with a face its script made.</p><button>Start</button>
      <script>
        const face = new FontFace(${JSON.stringify(`Face ${evil} Name`)}, "url(/face.ttf)");
        document.fonts.add(face);
        face.load().then(() => { for (const el of document.querySelectorAll("p, button")) el.style.fontFamily = CSS.escape(face.family) + ", sans-serif"; });
      </script></body></html>`,
    },
    "/face.ttf": { type: "font/ttf", body: face },
    "/sheet.ttf": { type: "font/ttf", body: sheet },
    "/check": { body: `<!doctype html><html><head><meta charset="utf-8"><title>Just a moment... ${evil}</title></head><body><h1>Checking your browser</h1></body></html>` },
  });
  t.after(() => server.close());
  // A folder whose own name holds them too, but those below a space on
  // Windows, which takes them in no name.
  const ending = "\x1b]0;zqDIR\x07\x9b\x85\u{202e}";
  const folder = (name) => path.join(parent, name + (process.platform === "win32" ? ending.replace(/[\x00-\x1f]/g, "") : ending));
  const kit = folder("kit");
  const text = await run([`${origin}/`, "--out", kit]);
  assert.equal(text.status, 0, text.stderr);
  noRaw("the summary", text.stdout);
  noRaw("the progress lines", text.stderr);
  // The names are there, escaped, not left out: the OSC 0 title's words
  // stand on the lines of the roles drawn with them.
  assert.match(text.stdout, /^ {2}(Headings|Body) .*zqTITLE/m);
  assert.match(text.stdout, /zqDIR/);
  const json = await run([`${origin}/`, "--out", folder("json"), "--json"]);
  assert.equal(json.status, 0, json.stderr);
  noRaw("--json", json.stdout);
  const printed = JSON.parse(json.stdout);
  for (const file of ["FONTS.md", "fonts.css", "fonts.json"]) noRaw(file, fs.readFileSync(path.join(kit, file), "utf8"));
  // The JSON keeps every name as the page and the font gave it.
  const written = JSON.parse(fs.readFileSync(path.join(kit, "fonts.json"), "utf8"));
  for (const kitJson of [printed, written]) {
    const names = kitJson.families.flatMap((family) => [family.name, ...(family.cssNames || []), family.license.maker || "", family.license.text || "", family.license.url || ""]);
    assert.ok(names.some((name) => name.includes(evil)), JSON.stringify(names).slice(0, 400));
  }
  const fontsMd = fs.readFileSync(path.join(kit, "FONTS.md"), "utf8");
  assert.match(fontsMd, /zqTITLE/);
  // fonts.css names each family as a CSS string with those characters as
  // hex escapes, as CSS reads them back: the FontFace's name as the page
  // gave it, and the style sheet's as Chrome gives its CSS, which writes its
  // C0 and DEL as escapes of its own.
  const fontsCss = fs.readFileSync(path.join(kit, "fonts.css"), "utf8");
  for (const escaped of ["\\1b ]52;c;ZXZpbA==\\7 \\1b ]0;zqTITLE\\7 \\9b 31m\\9d 0;zqC1\\9c \\7f \\85 \\202e ", "\\9b 31m\\9d 0;zqC1\\9c "]) assert.ok(fontsCss.includes(escaped), `${escaped}\n${fontsCss.slice(0, 900)}`);
  // A bot check's title, in its refusal on stderr and in --json.
  for (const flags of [[], ["--json"]]) {
    const check = await run([`${origin}/check`, "--out", folder("check"), ...flags]);
    assert.equal(check.status, 1, check.stderr);
    // Chrome gives the title with its C0 controls as spaces, and its C1
    // controls and U+202E as they are, which the line gives as ?.
    assert.match(check.stderr, /bot check \("Just a moment\.\.\. .*zqTITLE \?31m\?0;zqC1\? \?\?"\)/);
    noRaw("a bot check's refusal", check.stderr);
    noRaw("a bot check's JSON", check.stdout);
  }
  // A refusal that names the folder.
  const theirs = folder("theirs");
  fs.mkdirSync(theirs);
  fs.writeFileSync(path.join(theirs, "notes.txt"), "mine");
  const refused = await run([`${origin}/`, "--out", theirs, "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  noRaw("a refusal of the folder", refused.stderr);
  noRaw("a refusal of the folder in JSON", refused.stdout);
  assert.match(JSON.parse(refused.stdout).error, /holds no earlier font kit/);
});

// The guard holds on every system, as it is the page's own browser that
// cancels the move: a script's move to mailto: never reaches the part of
// the browser that would hand it out.
test("a page's own move to an address that is not a web address is cancelled in the page before the browser acts on it, and the address is kept for the notes", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { server, origin } = await serve({
    "/": { body: '<!doctype html><html><head><title>Mail</title></head><body><h1>Hi</h1><script>location.href = "mailto:hello@example.com";</script></body></html>' },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-guard-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(`${origin}/`) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, `${origin}/`);
    await sleep(500);
    assert.deepEqual(await triedSoFar(cdp), [{ url: "mailto:hello@example.com", how: "cancelled" }]);
    cdp.close();
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that tries 55 addresses that are not web addresses, by a script
// that sets location.href to each, in one order, the other, and each twice:
// the guard cancels every one, and Chrome 155 told every one to the run's own
// record as asked as well. The guard's own list is read in its world, as
// triedSoFar reads no more than 50 of it: it holds 50 also when each address
// the page tries is less than all it holds, as in the second order.
test("of more than 50 addresses that are not web addresses one document tries, the guard keeps the 50 least by their text, each once, as the run's own list of them does, so the notes made of what it kept are the same whatever order the page tried them in and name no address the guard cancelled as one the system may have opened, where it kept the first 20 it cancelled and the notes said that of the 21st to the 23rd the page tried", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const addresses = Array.from({ length: 55 }, (_, i) => `mailto:a${String(i).padStart(2, "0")}@example.invalid`);
  const tries = (list) => ({ body: `<!doctype html><html><head><title>Tries</title></head><body><h1>Tries</h1><p>A page that tries addresses that are not web addresses.</p><script>for (const url of ${JSON.stringify(list)}) location.href = url;</script></body></html>` });
  const { server, origin } = await serve({ "/up": tries(addresses), "/down": tries([...addresses].reverse()), "/twice": tries([...addresses, ...addresses].reverse()) });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-tries-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(`${origin}/`) });
    const seen = {};
    for (const name of ["up", "down", "twice"]) {
      const cdp = await openPage(chrome, { width: 800, height: 600 });
      const recorded = record(cdp);
      await navigate(cdp, `${origin}/${name}`);
      await sleep(500);
      const kept = await triedSoFar(cdp);
      const tried = [...recorded.tried, ...kept];
      const { frameTree } = await cdp.send("Page.getFrameTree", {}, 5_000);
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: GUARD_WORLD }, 5_000);
      const { result } = await cdp.send("Runtime.evaluate", { expression: "globalThis.easyfontkitTried.length", contextId: executionContextId, returnByValue: true }, 5_000);
      seen[name] = { kept, holds: result.value, notes: triedNotes(tried), sandboxed: triedNotes(tried, { sandboxed: true }) };
      cdp.close();
    }
    // With a browser installed as a snap or a Flatpak, where an address the
    // guard did not keep is named first, as one the system may have opened.
    assert.deepEqual(seen.up.sandboxed.slice(0, 3), addresses.slice(0, 3).map((url) => `The page tried to open ${url}, which is not a web address: it was not opened.`));
    assert.deepEqual(seen.up.kept, addresses.slice(0, 50).map((url) => ({ url, how: "cancelled" })));
    assert.deepEqual([seen.up.holds, seen.down.holds, seen.twice.holds], [50, 50, 50], "the guard's own list holds 50");
    assert.deepEqual(seen.down, seen.up);
    assert.deepEqual(seen.twice, seen.up);
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that tries 55 addresses of the browser's own, at chrome-extension:,
// and then one at mailto:, by a script that sets location.href to each. The
// guard cancels every one and keeps those the run's own list keeps
// (handedOut in chrome.js), the mailto: address alone. In 0.1.6 the first
// 20 of the browser's own took its place in the guard, and the run's list,
// which keeps it, made it one the system may have opened.
test("the guard keeps only the addresses the run's own list of them keeps, and still cancels the others, so a page that tries more than 50 addresses of the browser's own, at chrome-extension:, and then one at mailto: gets that address named as not opened, where the guard kept the first 20 of the browser's own in its place and the notes said the system may have opened it", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const own = Array.from({ length: 55 }, (_, i) => `chrome-extension://${"a".repeat(32)}/${String(i).padStart(2, "0")}.html`);
  const mail = "mailto:a@example.invalid";
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Tries</title></head><body><h1>Tries</h1><p>A page that tries addresses that are not web addresses.</p><script>for (const url of ${JSON.stringify([...own, mail])}) location.href = url;</script></body></html>` },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-own-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(`${origin}/`) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    const recorded = record(cdp);
    await navigate(cdp, `${origin}/`);
    await sleep(500);
    const kept = await triedSoFar(cdp);
    cdp.close();
    assert.deepEqual(kept, [{ url: mail, how: "cancelled" }]);
    assert.deepEqual(triedNotes([...recorded.tried, ...kept], { sandboxed: true }), [`The page tried to open ${mail}, which is not a web address: it was not opened.`]);
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A frame of another site runs apart from the page, in a process of its
// own, which the page's guard does not reach: it is held as it starts until
// it has a guard of its own.
test("a frame of another site, which runs apart from the page, gets the guard too: its own move to an address that is not a web address is cancelled before the browser acts on it, on every system, and noted as not opened", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const routes = { "/far": { body: page('<script>setTimeout(() => (location.href = "mailto:far@example.com"), 200);</script>') } };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name.
  routes["/far-frame"] = { body: page(`<iframe src="${origin.replace("127.0.0.1", "localhost")}/far" style="width:1px;height:1px;border:0"></iframe>`) };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-farframe-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(`${origin}/`) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, `${origin}/far-frame`);
    let tried = [];
    for (let waited = 0; waited < 15_000 && !tried.length; waited += 500) {
      await sleep(500);
      tried = await triedSoFar(cdp);
    }
    assert.deepEqual(tried, [{ url: "mailto:far@example.com", how: "cancelled" }]);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
  }
  const result = await run([`${origin}/far-frame`, "--out", path.join(parent, "kit"), "--json"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).notes, ["The page tried to open mailto:far@example.com, which is not a web address: it was not opened."]);
  assert.equal(started(), "", "no program of the machine was started");
});

// A frame of another site tells what it does on a session of its own, and a
// redirect of a frame in it, which the browser hands on as it would the
// frame's first address, is told there alone.
test("a frame in a frame of another site that is redirected to an address that is not a web address is noted as one that reached the browser, which on Linux starts nothing, where FONTS.md said nothing of it", { skip: noBrowser || (process.platform !== "linux" && "the browser hands such an address to the system on macOS and Windows"), timeout: 180_000 }, async (t) => {
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const routes = {
    "/inner": { body: page('<iframe src="/to-mail" style="width:1px;height:1px;border:0"></iframe>') },
    "/to-mail": { status: 302, headers: { location: "mailto:inner-redirect@example.com" } },
  };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name.
  routes["/outer"] = { body: page(`<iframe src="${origin.replace("127.0.0.1", "localhost")}/inner" style="width:300px;height:100px;border:0"></iframe>`) };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-farredirect-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { env, started } = recordingHandlers(parent);
  const result = await run([`${origin}/outer`, "--out", path.join(parent, "kit"), "--json"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).notes, ["The page tried to open mailto:inner-redirect@example.com, which is not a web address: it was not opened."]);
  assert.equal(started(), "", "no program of the machine was started");
});

test("an address a page tried in more than one way is noted by the way that went furthest: one the browser began to go to, as a frame's first address, over a move of the page's the guard cancelled, so a browser in a sandbox of its own may have opened it; three are named and the rest counted", () => {
  const url = "mailto:same@example.com";
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = `The page tried to open ${url}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  const tries = [{ url, how: "asked" }, { url, how: "started" }, { url, how: "cancelled" }];
  assert.deepEqual(triedNotes(tries, { sandboxed: true }), [mayHave]);
  assert.deepEqual(triedNotes([...tries].reverse(), { sandboxed: true }), [mayHave]);
  assert.deepEqual(triedNotes([{ url, how: "window" }, { url, how: "started" }], { sandboxed: true }), [mayHave]);
  // A move the guard cancelled, and a window the browser does not open
  // without a click, were not opened in any browser.
  assert.deepEqual(triedNotes([{ url, how: "asked" }, { url, how: "cancelled" }], { sandboxed: true }), [notOpened(url)]);
  assert.deepEqual(triedNotes([{ url, how: "cancelled" }, { url, how: "window" }], { sandboxed: true }), [notOpened(url)]);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ url: `mailto:${i}@example.com`, how: "cancelled" }));
  assert.deepEqual(triedNotes(many(4)), [...many(3).map(({ url: address }) => notOpened(address)), "It tried 1 more address that is not a web address as well."]);
  assert.deepEqual(triedNotes(many(5)).slice(3), ["It tried 2 more addresses that are not web addresses as well."]);
});

test("of the addresses that are not web addresses a page tried, those the system may have opened, as in a browser installed as a snap or a Flatpak, are named before those that were not opened, so a note says the system may have opened one, where the first three tried were named and one that went further was counted with the rest", () => {
  const { STAND_INS } = require("../skills/easyfontkit/scripts/lib/chrome");
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = (address) => `The page tried to open ${address}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  const cancelled = ["a", "b", "c"].map((name) => ({ url: `mailto:${name}@example.invalid`, how: "cancelled" }));
  const started = { url: "mailto:d@example.invalid", how: "started" };
  const window = { url: "mailto:e@example.invalid", how: "window" };
  assert.deepEqual(triedNotes([...cancelled, window, started], { sandboxed: true }), [mayHave(started.url), notOpened(cancelled[0].url), notOpened(cancelled[1].url), "It tried 2 more addresses that are not web addresses as well."]);
  // Where every such address found the stand-ins, as on Linux in a browser
  // outside a sandbox, the first three by their text are named.
  if (STAND_INS) assert.deepEqual(triedNotes([...cancelled, started]), [...cancelled.map(({ url }) => notOpened(url)), "It tried 1 more address that is not a web address as well."]);
});

// Every order of a few things.
const orders = (items) => (items.length <= 1 ? [items] : items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest])));

test("the notes on the addresses that are not web addresses a page tried name the same three, by their text, whatever order the browser told of them in, those the system may have opened first, where the three named and their order followed the order told", () => {
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = (address) => `The page tried to open ${address}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  // The four addresses the page of the mailto test tries, each cancelled by
  // the guard, in every order several sessions of the browser can tell of
  // them in.
  const four = ["news:comp.lang.c", "mailto:window@example.com", "mailto:hello@example.com?subject=Hi", "mailto:frame@example.com"].map((url) => ({ url, how: "cancelled" }));
  for (const order of orders(four)) {
    assert.deepEqual(
      triedNotes(order),
      [...["mailto:frame@example.com", "mailto:hello@example.com?subject=Hi", "mailto:window@example.com"].map(notOpened), "It tried 1 more address that is not a web address as well."],
      order.map(({ url }) => url).join(" "),
    );
  }
  // In a browser in a sandbox of its own, two frames' first addresses reached
  // it: they are named first, each group by its text.
  const tried = [{ url: "mailto:b@example.com", how: "started" }, { url: "mailto:a@example.com", how: "cancelled" }, { url: "mailto:c@example.com", how: "started" }];
  for (const order of orders(tried)) {
    assert.deepEqual(triedNotes(order, { sandboxed: true }), [mayHave("mailto:b@example.com"), mayHave("mailto:c@example.com"), notOpened("mailto:a@example.com")], order.map(({ url }) => url).join(" "));
  }
});

test("the notes on the font files a run did not read name the first of each kind by address, or key, as text, and the notes on those that were not usable stand in that order, and one address's by reason, whatever order the files came in and however their labels sort, where both followed the order the browser's answers came in", () => {
  const key = (n) => `data:sha1,${String(n).repeat(40)}`;
  const at = (name) => `https://acme.example/fonts/${name}`;
  const unread = [
    { url: at("b.woff2"), label: at("b.woff2"), why: "big" },
    { url: at("c.woff2"), label: at("c.woff2"), why: "dropped" },
    { url: at("a.woff2"), label: at("a.woff2"), why: "big" },
    { url: key(7), label: "a font the page gave as a data: address (font/woff2, 3 KB)", why: "dropped" },
  ];
  for (const order of orders(unread)) {
    assert.deepEqual(
      unreadNotes(order),
      [
        `2 font files, the first of them ${at("a.woff2")}, were not read, as each is larger than the 64 MB easyfontkit reads of one font file.`,
        "2 font files, the first of them a font the page gave as a data: address (font/woff2, 3 KB), were not read, as the browser no longer held them when easyfontkit asked for them, which can happen when a page's font files come at the same moment.",
      ],
      order.map(({ url }) => url).join(" "),
    );
  }
  // Two fonts given as data: addresses whose labels sort the other way from
  // their keys: the first by key.
  const given = (size, type) => `a font the page gave as a data: address (${type}, ${size} KB)`;
  const keyed = [
    { url: key(1), label: given(9, "font/woff2"), why: "big" },
    { url: key(2), label: given(1, "font/ttf"), why: "big" },
  ];
  for (const order of orders(keyed)) {
    assert.deepEqual(unreadNotes(order), [`2 font files, the first of them ${given(9, "font/woff2")}, were not read, as each is larger than the 64 MB easyfontkit reads of one font file.`], order.map(({ url }) => url).join(" "));
  }
  const skipped = [
    { url: at("page.woff2"), label: at("page.woff2"), reason: "not a font file" },
    { url: at("gone.woff2"), label: at("gone.woff2"), reason: "the server answered 404" },
    { url: key(3), label: "a font the page gave as a data: address (font/ttf, 1 KB)", reason: "not a font file" },
  ];
  for (const order of orders(skipped)) {
    assert.deepEqual(
      skippedNotes(order),
      [
        "A font the page gave as a data: address (font/ttf, 1 KB) was not a usable font file: not a font file.",
        `${at("gone.woff2")} was not a usable font file: the server answered 404.`,
        `${at("page.woff2")} was not a usable font file: not a font file.`,
      ],
      order.map(({ url }) => url).join(" "),
    );
  }
  // The same two fonts that were no font file, and one address whose two
  // answers were not usable for two reasons.
  const twice = [
    { url: key(1), label: given(9, "font/woff2"), reason: "not a font file" },
    { url: key(2), label: given(1, "font/ttf"), reason: "not a font file" },
    { url: at("twice.woff2"), label: at("twice.woff2"), reason: "the server sent an empty file" },
    { url: at("twice.woff2"), label: at("twice.woff2"), reason: "not a font file" },
  ];
  for (const order of orders(twice)) {
    assert.deepEqual(
      skippedNotes(order),
      [
        `A font the page gave as a data: address (font/woff2, 9 KB) was not a usable font file: not a font file.`,
        `A font the page gave as a data: address (font/ttf, 1 KB) was not a usable font file: not a font file.`,
        `${at("twice.woff2")} was not a usable font file: not a font file.`,
        `${at("twice.woff2")} was not a usable font file: the server sent an empty file.`,
      ],
      order.map(({ url, reason }) => `${url} ${reason}`).join(" "),
    );
  }
});

test("the notes on the page's style sheets that did not load while it was read name each sheet once with the least of its errors, and of its blocked reasons, three by address as text and the rest counted, whatever order they came in, and a page the walk left with page below it, for lack of time, at its 40th screen or where it stopped moving, is noted with how far down it was read, in the page or in the element of it the walk ended in, which the note names, where a run said nothing of either", () => {
  const at = (name) => `https://acme.example/${name}`;
  const didNot = (sheet, why) => `The style sheet ${sheet} did not load while the page was read (${why}): fonts it asks for may be missing from the kit.`;
  const lost = [
    { sheet: at("d.css"), error: "net::ERR_EMPTY_RESPONSE" },
    { sheet: at("b.css"), error: "net::ERR_INVALID_CHUNKED_ENCODING" },
    { sheet: "https://cdn.example/fonts.css", error: "", blocked: "other" },
    { sheet: at("b.css"), error: "net::ERR_EMPTY_RESPONSE" },
    { sheet: at("a.css"), error: "net::ERR_CONTENT_LENGTH_MISMATCH" },
  ];
  for (const order of orders(lost)) {
    assert.deepEqual(
      lostNotes(order),
      [didNot(at("a.css"), "net::ERR_CONTENT_LENGTH_MISMATCH"), didNot(at("b.css"), "net::ERR_EMPTY_RESPONSE"), didNot(at("d.css"), "net::ERR_EMPTY_RESPONSE"), "1 more of the page's style sheets did not load while it was read."],
      order.map(({ sheet, error }) => `${sheet} ${error}`).join(" "),
    );
  }
  assert.deepEqual(lostNotes([{ sheet: "https://cdn.example/fonts.css", error: "", blocked: "other" }]), [didNot("https://cdn.example/fonts.css", "blocked: other")]);
  // One sheet blocked for two reasons with one error: the least reason.
  const blocked = [
    { sheet: at("x.css"), error: "", blocked: "other" },
    { sheet: at("x.css"), error: "", blocked: "inspector" },
  ];
  for (const order of orders(blocked)) assert.deepEqual(lostNotes(order), [didNot(at("x.css"), "blocked: inspector")], order.map(({ blocked: why }) => why).join(" "));
  // A sheet still on its way when the read ended, which has no error.
  assert.deepEqual(lostNotes([{ sheet: at("e.css"), error: "" }]), [`The style sheet ${at("e.css")} did not load while the page was read: fonts it asks for may be missing from the kit.`]);
  assert.deepEqual(lostNotes([]), []);
  assert.deepEqual(walkNotes({ stopped: "time", down: 14_580, height: 18_164 }), ["The run's time ran short before the page was scrolled to its end (read down to 14,580 of 18,164 pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout."]);
  assert.deepEqual(walkNotes({ stopped: "screens", down: 29_700, height: 1_061_000 }), ["The run scrolls at most 40 screens, which took it 29,700 of the page's 1,061,000 pixels down: fonts used only further down may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "wheel", down: 2_340, height: 6_114 }), ["The page stopped scrolling before its end (read down to 2,340 of 6,114 pixels), as when its script stops it on the way down: fonts used only further down may be missing from the kit."]);
  // Where the walk ended in an element that scrolls inside the page, the
  // note names it and gives its figures.
  assert.deepEqual(walkNotes({ stopped: "time", down: 2_340, height: 6_114, element: "div#app" }), ["The run's time ran short before the element div#app, which scrolls inside the page, was scrolled to its end (read down to 2,340 of its 6,114 pixels): fonts used only further down in it may be missing from the kit. Give it more time with --timeout."]);
  assert.deepEqual(walkNotes({ stopped: "screens", down: 9_540, height: 20_000, element: "section#small" }), ["The run scrolls at most 40 screens, of the page and of the elements that scroll inside it, which took it 9,540 of the 20,000 pixels of the element section#small down: fonts used only further down in it may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "wheel", down: 2_340, height: 6_114, element: "main.content" }), ["The element main.content, which scrolls inside the page, stopped moving before its end (read down to 2,340 of its 6,114 pixels), as when the page's script stops it on the way down: fonts used only further down in it may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "", down: 6_700, height: 6_700, element: "div" }), [], "an element read to its end");
  assert.deepEqual(walkNotes({ stopped: "", down: 900, height: 18_164 }), [], "a page that did not move under the wheel, which says the wheel cannot move it");
  assert.deepEqual(walkNotes({ stopped: "", down: 5_000, height: 5_000 }), [], "a page read to its end");
});

test("the notes on the page's scripts, and the data its scripts asked for, that the browser lost as their connections were closed under it name each address once with the least of its errors, three by address as text and the rest counted, whatever order they came in, and say the kit may lack the fonts of what they build and to run again", () => {
  const at = (name) => `https://acme.example/${name}`;
  const script = (url, error) => `The script ${url} did not load while the page was read (${error}): fonts of what it puts on the page may be missing from the kit. Run easyfontkit again.`;
  const data = (url, error) => `The data ${url} that a script of the page asked for did not load while the page was read (${error}): fonts of what the script makes of it may be missing from the kit. Run easyfontkit again.`;
  const lost = [
    { url: at("d.js"), kind: "script", error: "net::ERR_CONNECTION_CLOSED" },
    { url: at("b.json"), kind: "data", error: "net::ERR_NETWORK_CHANGED" },
    { url: at("b.json"), kind: "data", error: "net::ERR_CONNECTION_CLOSED" },
    { url: at("a.js"), kind: "script", error: "net::ERR_SOCKET_NOT_CONNECTED" },
    { url: at("e.js"), kind: "script", error: "net::ERR_CONNECTION_CLOSED" },
  ];
  for (const order of orders(lost)) {
    assert.deepEqual(
      scriptNotes(order),
      [script(at("a.js"), "net::ERR_SOCKET_NOT_CONNECTED"), data(at("b.json"), "net::ERR_CONNECTION_CLOSED"), script(at("d.js"), "net::ERR_CONNECTION_CLOSED"), "1 more of the page's scripts and data did not load while it was read."],
      order.map(({ url, error }) => `${url} ${error}`).join(" "),
    );
  }
  assert.deepEqual(scriptNotes([]), []);
  assert.deepEqual(scriptNotes(), []);
});

test("the browser listens on no port, so no other program on the machine can read or drive it, and is driven over its pipe", { skip: noBrowser || (process.platform !== "linux" && "a process's sockets are read from /proc on Linux only") }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-port-"));
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = parent;
  const screen = { width: 800, height: 600 };
  let chrome;
  try {
    // The ports are found: a listener of the test's own, named on its
    // command line, in the IPv4 table, also where the IPv6 one is missing.
    const tag = `easyfontkit-listener-${process.pid}`;
    const listener = spawn(process.execPath, ["-e", 'const s = require("net").createServer().listen(0, "127.0.0.1", () => console.log(s.address().port));', tag], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const port = Number(
        await new Promise((resolve, reject) => {
          listener.stdout.once("data", resolve);
          listener.once("exit", () => reject(new Error("the listener did not start")));
        }),
      );
      assert.deepEqual(listening(tag, ["/proc/net/tcp", "/proc/net/no-such-table"]), [port]);
    } finally {
      listener.kill("SIGKILL");
    }
    setTimeLimit(60_000);
    chrome = await launch(screen);
    const profile = fs.readdirSync(parent).find((name) => name.startsWith("easyfontkit-chrome-"));
    const cdp = await openPage(chrome, screen);
    const { result } = await cdp.send("Runtime.evaluate", { expression: "1 + 1", returnByValue: true });
    assert.equal(result.value, 2, "the tab answers over the pipe");
    assert.deepEqual(listening(profile), [], "ports the browser listens on");
    assert.equal(fs.existsSync(path.join(parent, profile, "DevToolsActivePort")), false);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    setTimeLimit(120_000);
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that answers with an error is refused, naming the status and the address the run ended on, and the earlier kit stays", { skip: noBrowser }, async () => {
  // Error pages as servers send them, drawn in the browser's default font.
  const error = (title) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><p>The page you asked for is not here.</p></body></html>`;
  const { server, origin } = await serve({
    // A frame that answers with an error is not the page.
    "/": { body: `<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1><p>A page that loads.</p><iframe src="/missing"></iframe></body></html>` },
    "/missing": { status: 404, body: error("Not Found") },
    "/moved": { status: 302, headers: { location: "/gone/page.html" } },
    "/empty": { status: 404 },
    "/broken": { status: 500, body: error("Internal Server Error") },
    "/private": { status: 403, body: error("Forbidden") },
    "/old-home": { status: 301, headers: { location: "/" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-error-"));
  const dir = path.join(parent, "kit");
  const elsewhere = "Give the address of a page that loads without an error, like the site's home page.";
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    const cli = await run([`${origin}/missing`, "--out", dir, "--json"]);
    const missing = `${origin}/missing answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`;
    assert.equal(cli.status, 1);
    assert.deepEqual(JSON.parse(cli.stdout), { ok: false, error: missing });
    assert.equal(cli.stderr, `easyfontkit: ${missing}\n`);
    assert.deepEqual(snapshot(dir), before);
    const refused = {
      // A #fragment is not sent to the server, so it is not a redirect; nor
      // is a | that Chrome writes as %7C.
      "/missing#top": `${origin}/missing#top answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/old|page": `${origin}/old|page answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/moved": `${origin}/moved led to ${origin}/gone/page.html, which answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      // No page of its own: Chrome shows its error page, and the status says more.
      "/empty": `${origin}/empty answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/broken": `${origin}/broken answered with an error, HTTP 500 Internal Server Error, so no kit was made. The site may be down or busy; try again later.`,
      "/private": `${origin}/private answered with an error, HTTP 403 Forbidden, so no kit was made. The page may need a login, or the site may turn away headless browsers; check the page in a normal browser.`,
    };
    for (const [route, message] of Object.entries(refused)) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), { message });
      assert.deepEqual(snapshot(dir), before, route);
    }
    // A redirect that ends on a page that loads makes a kit, as before.
    const { kit } = await makeFontKit(`${origin}/old-home`, { dir, timeLimit: 60_000 });
    assert.equal(kit.url, `${origin}/`);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run refused for an error page leaves nothing in the temp folder, also one too long for the socket Chrome makes there", { skip: noBrowser }, async () => {
  const { server, origin } = await serve({ "/missing": { status: 404, body: "<!doctype html><html><head><title>Not Found</title></head><body><h1>Not Found</h1></body></html>" } });
  // Over 32 bytes, so the profile's path leaves no room for the socket
  // Chrome makes in it, and over 70, so a folder of Chrome's own there
  // leaves none either.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "e"));
  const folder = (letter, bytes) => {
    const at = path.join(base, letter.repeat(Math.max(1, bytes - Buffer.byteLength(base) - 1)));
    fs.mkdirSync(at);
    return at;
  };
  try {
    for (const tmp of [folder("s", 40), folder("l", 100)]) {
      for (let i = 1; i <= 2; i++) {
        const child = spawn(process.execPath, [CLI, `${origin}/missing`, "--out", path.join(tmp, "kit")], { env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => (stderr += chunk));
        const status = await new Promise((resolve) => child.on("close", resolve));
        assert.equal(status, 1, stderr);
        assert.match(stderr, /answered with an error, HTTP 404 Not Found/);
        assert.deepEqual(fs.readdirSync(tmp), [], `run ${i} in ${tmp}`);
      }
    }
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a kit made twice of one page whose style sheets and font files answer in the opposite order is the same byte for byte, but for the moment it was made: two sheets, two files of one weight in one family, and a file that hides its name under a CSS name in each sheet", { skip: noBrowser }, async (t) => {
  const routes = {
    "/": {
      type: "text/html",
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <link rel="stylesheet" href="/css/a.css">
        <link rel="stylesheet" href="/css/b.css">
        <style>
          h1 { font-family: "Brand Text", sans-serif; }
          p { font-family: "Acme Sans", sans-serif; }
          button { font-family: "Brand Body", sans-serif; }
        </style></head>
        <body>
          <h1>Plan and launch</h1>
          <p>Zażółć gęślą jaźń: every part of the work stays where the team can see it, from the first sketch to the release notes.</p>
          <button>Start free</button>
        </body></html>`,
    },
    "/css/a.css": {
      type: "text/css",
      body: `@font-face { font-family: "Acme Sans"; src: url("/fonts/acme-latin.ttf") format("truetype"); unicode-range: U+0000-00FF; }
        @font-face { font-family: "Brand Body"; src: url("/fonts/brand.ttf") format("truetype"); }`,
    },
    "/css/b.css": {
      type: "text/css",
      body: `@font-face { font-family: "Acme Sans"; src: url("/fonts/acme-ext.ttf") format("truetype"); unicode-range: U+0100-024F; }
        @font-face { font-family: "Brand Text"; src: url("/fonts/brand.ttf") format("truetype"); }`,
    },
    // The latin and latin-ext parts of one weight, and a file whose name is
    // a stand-in, declared as Brand Body in one sheet and Brand Text in the
    // other.
    "/fonts/acme-latin.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Acme Sans", 5: "Version 1.0 latin" } }) },
    "/fonts/acme-ext.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Acme Sans", 5: "Version 1.0 latin-ext" } }) },
    "/fonts/brand.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Webfont for web use only", 6: "Webfont" } }) },
  };
  // Of each pair, the second's answer is held back until the first's has
  // gone out, and the pairs are turned for the second kit. went: the
  // addresses whose answers went out, in that order. A hold that lasts 20
  // s lets the answer go, so that a browser that waits for the held one
  // first ends the test with the order it saw, not with the run's time.
  let pairs = [
    ["/css/a.css", "/css/b.css"],
    ["/fonts/acme-latin.ttf", "/fonts/acme-ext.ttf"],
  ];
  let went = [];
  let gone = new Map();
  const goneOut = (at) => {
    if (!gone.has(at)) {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      gone.set(at, { promise, resolve });
    }
    return gone.get(at);
  };
  const server = http.createServer(async (req, res) => {
    const at = req.url.split("?")[0];
    const route = routes[at];
    if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    const pair = pairs.find(([, second]) => second === at);
    if (pair) {
      let timer;
      await Promise.race([goneOut(pair[0]).promise, new Promise((resolve) => (timer = setTimeout(resolve, 20_000)))]);
      clearTimeout(timer);
    }
    res.on("finish", () => {
      went.push(at);
      goneOut(at).resolve();
    });
    res.writeHead(200, { "content-type": route.type }).end(route.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-twice-"));
  // The kit as written, its moment left out: the time in fonts.json and the
  // day in the first lines of FONTS.md and fonts.css.
  const kitOf = async (name) => {
    went = [];
    gone = new Map();
    const dir = path.join(parent, name);
    await makeFontKit(`${origin}/`, { dir, timeLimit: 60_000 });
    const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
    const day = / on \d{4}-\d{2}-\d{2} by easyfontkit /;
    return {
      went,
      json: read("fonts.json").replace(/"capturedAt": "[^"]*"/, '"capturedAt": ""'),
      md: read("FONTS.md").replace(day, " on (the day) by easyfontkit "),
      css: read("fonts.css").replace(day, " on (the day) by easyfontkit "),
      files: fs
        .readdirSync(path.join(dir, "files"))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((file) => [file, crypto.createHash("sha1").update(fs.readFileSync(path.join(dir, "files", file))).digest("hex")]),
    };
  };
  try {
    const first = await kitOf("first");
    pairs = pairs.map(([a, b]) => [b, a]);
    const second = await kitOf("second");
    t.diagnostic(`the answers went out as ${first.went.join(", ")}, then as ${second.went.join(", ")}`);
    const before = (list, a, b) => list.includes(a) && list.includes(b) && list.indexOf(a) < list.indexOf(b);
    assert.ok(before(first.went, "/css/a.css", "/css/b.css") && before(first.went, "/fonts/acme-latin.ttf", "/fonts/acme-ext.ttf"), first.went.join(" "));
    assert.ok(before(second.went, "/css/b.css", "/css/a.css") && before(second.went, "/fonts/acme-ext.ttf", "/fonts/acme-latin.ttf"), second.went.join(" "));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    // What the kit says: the stand-in file is named as the headings' stack
    // names it, the first role whose stack names one of its CSS names, and
    // of the two parts of Acme Sans the latin one has the plain name, by its
    // unicode-range.
    const kit = JSON.parse(first.json);
    assert.deepEqual([kit.roles.heading.family, kit.roles.button.family, kit.roles.body.family], ["Brand Text", "Brand Text", "Acme Sans"]);
    const acme = kit.families.find((f) => f.name === "Acme Sans");
    assert.deepEqual(
      acme.files.map((f) => [f.file, f.url.split("/").pop(), f.unicodeRange]),
      [
        ["files/acme-sans-400.ttf", "acme-latin.ttf", "U+0000-00FF"],
        ["files/acme-sans-400-2.ttf", "acme-ext.ttf", "U+0100-024F"],
      ],
    );
    assert.deepEqual(acme.cssNames, ["Acme Sans"]);
    assert.deepEqual(kit.families.find((f) => f.name === "Brand Text").cssNames, ["Brand Body", "Brand Text"]);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A server on 127.0.0.1 for routes as serve() takes them, which answers the
// second address of each pair begin() was given only once the first one's
// answer has gone out, or after 20 s, so that a browser that waits for the
// held one ends the test with the order it saw, not with the run's time.
// went: the addresses whose answers went out since begin(), in that order.
async function heldInPairs(routes) {
  let pairs = [];
  let went = [];
  let gone = new Map();
  const goneOut = (at) => {
    if (!gone.has(at)) {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      gone.set(at, { promise, resolve });
    }
    return gone.get(at);
  };
  const server = http.createServer(async (req, res) => {
    const at = req.url.split("?")[0];
    const route = routes[at];
    if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    const pair = pairs.find(([, second]) => second === at);
    if (pair) {
      let timer;
      await Promise.race([goneOut(pair[0]).promise, new Promise((resolve) => (timer = setTimeout(resolve, 20_000)))]);
      clearTimeout(timer);
    }
    res.on("finish", () => {
      went.push(at);
      goneOut(at).resolve();
    });
    res.writeHead(200, { "content-type": route.type || "text/html" }).end(route.body || "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    begin(order) {
      pairs = order;
      went = [];
      gone = new Map();
    },
    get went() {
      return [...went];
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

// A kit made of a page and read back as written, its moment left out: the
// time in fonts.json and the day in the first lines of FONTS.md and
// fonts.css, with the names and digests of what files/ holds.
async function kitAsWritten(url, dir) {
  await makeFontKit(url, { dir, timeLimit: 60_000 });
  const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
  const day = / on \d{4}-\d{2}-\d{2} by easyfontkit /;
  const saved = path.join(dir, "files");
  return {
    json: read("fonts.json").replace(/"capturedAt": "[^"]*"/, '"capturedAt": ""'),
    md: read("FONTS.md").replace(day, " on (the day) by easyfontkit "),
    css: read("fonts.css").replace(day, " on (the day) by easyfontkit "),
    files: fs.existsSync(saved)
      ? fs
          .readdirSync(saved)
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          .map((file) => [file, crypto.createHash("sha1").update(fs.readFileSync(path.join(saved, file))).digest("hex")])
      : [],
  };
}

const before = (list, a, b) => list.includes(a) && list.includes(b) && list.indexOf(a) < list.indexOf(b);

test("a kit made twice of one page that adopts the style sheets a script built as each one's answer comes is the same byte for byte, but for the moment it was made, whichever sheet answered first: a file declared under a name in each, which no role's stack names, takes the least of the names and its unicode-range, where it took those of the sheet that came first", { skip: noBrowser }, async () => {
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <script>
          for (const name of ["/css/a.css", "/css/b.css"]) {
            fetch(name).then((answer) => answer.text()).then((text) => {
              const sheet = new CSSStyleSheet();
              sheet.replaceSync(text);
              document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
            });
          }
        </script>
        <style>h1, p, button { font-family: Georgia, serif; } .x { font-family: "Brand A", sans-serif; } .y { font-family: "Brand B", sans-serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Every part of the work stays where the team can see it.</p><button>Start free</button>
        <div class="x">Icons and a few words</div><div class="y">More words here</div></body></html>`,
    },
    "/css/a.css": { type: "text/css", body: '@font-face { font-family: "Brand A"; src: url(/fonts/brand.ttf) format("truetype"); unicode-range: U+0000-00FF; }' },
    "/css/b.css": { type: "text/css", body: '@font-face { font-family: "Brand B"; src: url(/fonts/brand.ttf) format("truetype"); unicode-range: U+0000-024F; }' },
    "/fonts/brand.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Webfont for web use only", 6: "Webfont" } }) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-adopted-"));
  try {
    server.begin([["/css/a.css", "/css/b.css"]]);
    const first = await kitAsWritten(`${server.origin}/`, path.join(parent, "first"));
    const firstWent = server.went;
    server.begin([["/css/b.css", "/css/a.css"]]);
    const second = await kitAsWritten(`${server.origin}/`, path.join(parent, "second"));
    const secondWent = server.went;
    assert.ok(before(firstWent, "/css/a.css", "/css/b.css"), firstWent.join(" "));
    assert.ok(before(secondWent, "/css/b.css", "/css/a.css"), secondWent.join(" "));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    // The CSS object model writes U+0000-00FF as U+0-FF.
    const brand = JSON.parse(first.json).families.find((family) => family.files && family.files.length);
    assert.deepEqual([brand.name, brand.cssNames, brand.files.map((file) => [file.file, file.unicodeRange])], ["Brand A", ["Brand A", "Brand B"], [["files/brand-a-400.ttf", "U+0-FF"]]]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a heading whose stack names first a family whose file has Greek capitals only, two files that hide their names behind one stand-in, is said to be set in the family whose file the browser drew its Latin text with, whichever file answered first, where it was said to be set in the first of the stack", { skip: noBrowser }, async () => {
  const { cmap12 } = require("./helpers");
  const standIn = { 1: "Webfont for web use only", 6: "Webfont" };
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <link rel="stylesheet" href="/css/fonts.css">
        <style>h1 { font-family: "Brand Display", "Brand Text", sans-serif; font-weight: 400; } p { font-family: "Brand Text", sans-serif; } button { font-family: Georgia, serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Every part of the work stays where the team can see it.</p><button>Start free</button></body></html>`,
    },
    "/css/fonts.css": {
      type: "text/css",
      body: `@font-face { font-family: "Brand Display"; src: url(/fonts/display.ttf) format("truetype"); }
        @font-face { font-family: "Brand Text"; src: url(/fonts/text.ttf) format("truetype"); }`,
    },
    // Α to Ω and nothing else, and the whole of the Latin part of Inter.
    "/fonts/display.ttf": { type: "font/ttf", body: interAs({ names: standIn, cmap: cmap12(25, (i) => 0x391 + i) }) },
    "/fonts/text.ttf": { type: "font/ttf", body: interAs({ names: standIn }) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-glyphs-"));
  try {
    const kits = [];
    for (const order of [[["/fonts/display.ttf", "/fonts/text.ttf"]], [["/fonts/text.ttf", "/fonts/display.ttf"]]]) {
      server.begin(order);
      const kit = await kitAsWritten(`${server.origin}/`, path.join(parent, `kit-${kits.length}`));
      kits.push({ kit, went: server.went });
    }
    assert.ok(before(kits[0].went, "/fonts/display.ttf", "/fonts/text.ttf"), kits[0].went.join(" "));
    assert.ok(before(kits[1].went, "/fonts/text.ttf", "/fonts/display.ttf"), kits[1].went.join(" "));
    assert.equal(kits[1].kit.json, kits[0].kit.json);
    assert.equal(kits[1].kit.md, kits[0].kit.md);
    const { roles, families } = JSON.parse(kits[0].kit.json);
    assert.deepEqual([roles.heading.family, roles.body.family], ["Brand Text", "Brand Text"]);
    assert.deepEqual(
      families.filter((family) => family.files && family.files.length).map((family) => [family.name, family.roles, family.files.map((file) => file.url.split("/").pop())]),
      [
        ["Brand Text", ["heading", "body"], ["text.ttf"]],
        ["Brand Display", [], ["display.ttf"]],
      ],
    );
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a kit made twice of one page that gives two fonts of one family and weight as blob: addresses it made is the same byte for byte, but for the moment it was made, though the browser draws new ids for those addresses in every run: each file is known by the page's origin and its digest, takes the unicode-range its face gives, and is served from the site itself, where its address with its id was written and it was said to be served from a data URL", { skip: noBrowser }, async () => {
  const latin = interAs({ names: { 1: "Brand Blob", 5: "Version 1.0 latin" } });
  const ext = interAs({ names: { 1: "Brand Blob", 5: "Version 1.0 latin-ext" } });
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <script>
          for (const [name, unicodeRange] of [["/raw/latin.bin", "U+0000-00FF"], ["/raw/ext.bin", "U+0100-024F"]]) {
            fetch(name).then((answer) => answer.blob()).then((bytes) => {
              const face = new FontFace("Brand Blob", "url(" + URL.createObjectURL(new Blob([bytes], { type: "font/ttf" })) + ")", { unicodeRange });
              document.fonts.add(face);
              return face.load();
            });
          }
        </script>
        <style>h1, p, button { font-family: "Brand Blob", sans-serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Zażółć gęślą jaźń: every part of the work stays where the team can see it.</p><button>Start free</button></body></html>`,
    },
    "/raw/latin.bin": { type: "application/octet-stream", body: latin },
    "/raw/ext.bin": { type: "application/octet-stream", body: ext },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-blob-"));
  try {
    server.begin([["/raw/latin.bin", "/raw/ext.bin"]]);
    const first = await kitAsWritten(`${server.origin}/`, path.join(parent, "first"));
    server.begin([["/raw/ext.bin", "/raw/latin.bin"]]);
    const second = await kitAsWritten(`${server.origin}/`, path.join(parent, "second"));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    const sha = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
    const [family] = JSON.parse(first.json).families.filter((one) => one.files && one.files.length);
    assert.deepEqual(
      [family.name, family.source, family.host, family.files.map((file) => [file.file, file.url])],
      [
        "Brand Blob",
        "self-hosted",
        "127.0.0.1",
        [
          ["files/brand-blob-400.ttf", `blob:${server.origin}/sha1,${sha(latin)}`],
          ["files/brand-blob-400-2.ttf", `blob:${server.origin}/sha1,${sha(ext)}`],
        ],
      ],
    );
    assert.ok(family.files.every((file) => file.unicodeRange) && family.files[0].unicodeRange !== family.files[1].unicodeRange, JSON.stringify(family.files.map((file) => file.unicodeRange)));
    assert.match(first.md, /- Served from: the site itself \(127\.0\.0\.1\)/);
    assert.doesNotMatch(first.md, /data URL/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
