"use strict";

// A site behind a sign-in (HTTP Basic), read by an address with the user name
// and the password in it. The browser opens the address without the two and is
// given them when the site asks (lib/signin.js, chrome.js navigate), so the
// page works as it does for a person who typed them into the browser's own
// window, and the two go to that site alone. What the kit writes and prints
// of such an address is in kit-told.test.js.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome } = require("../skills/easyfontkit/scripts/lib/chrome");
const { fixture } = require("./helpers");
const { onTheWeb } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";

// A password with each letter an address has to escape, and a "%40" that is
// meant as it stands: as the address has it, and as the site gets it.
const WRITTEN = "Zq%2540a%40b%3Ac%27d%22%C3%A9%25";
const MEANT = "Zq%40a@b:c'd\"é%";
const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

// A server that keeps the address and the Authorization header of each
// request it gets. answer(req, res, signed) answers one; signed says whether
// it came with the sign-in given, and none can be right where none is given.
async function site(t, signIn, answer) {
  const log = [];
  const server = http.createServer((req, res) => {
    const { authorization } = req.headers;
    log.push({ url: req.url, authorization });
    if (signIn && authorization !== signIn) return res.writeHead(401, { "www-authenticate": 'Basic realm="Acme"', "content-type": "text/html" }).end("<h1>Sign in</h1>");
    answer(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { log, port: server.address().port };
}

// The site staging.test behind the sign-in, and other.test, which asks for
// one of the same realm and lets nobody in: { staging, other }, the requests
// each got.
async function twoSites(t, answer) {
  const staging = await site(t, basic("ann", MEANT), answer);
  const other = await site(t, "none", () => {});
  onTheWeb(t, { "staging.test:80": staging.port, "other.test:80": other.port });
  return { staging: staging.log, other: other.log };
}

function outFolder(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-signin-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return path.join(parent, "kit");
}

const send = (res, type, body) => res.writeHead(200, { "content-type": type }).end(body);

// The files under a folder that hold one of the texts, and how many were
// looked at. No link is followed, as the profile has some that lead to this
// user's own folders. A file that goes meanwhile, or that cannot be read, is
// passed over.
function holding(folder, texts) {
  const wanted = texts.map((text) => Buffer.from(text));
  let looked = 0;
  const found = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      if (!entry.isFile()) continue;
      let bytes;
      try {
        bytes = fs.readFileSync(full);
      } catch {
        continue;
      }
      looked++;
      if (wanted.some((text) => bytes.includes(text))) found.push(path.relative(folder, full));
    }
  };
  walk(folder);
  return { looked, found };
}

// What the browser's profile holds as the browser has ended and written all
// it writes, right before the kit removes it.
function lookAtProfiles(t, texts) {
  const looks = [];
  const { rmSync } = fs;
  fs.rmSync = (folder, ...more) => {
    if (/easyfontkit-chrome-\w+$/.test(String(folder)) && fs.existsSync(folder)) looks.push(holding(folder, texts));
    return rmSync.call(fs, folder, ...more);
  };
  t.after(() => (fs.rmSync = rmSync));
  return looks;
}

// A page whose heading and button come with what it fetches by a relative
// address, itself and by a worker, each in the font that says whether it
// came. It has a frame and a picture of its own and a picture of the other
// site. /hold.svg holds the page's load event until both words have come or
// failed, which /all tells the server with the addresses the page sees.
const WORKER = `fetch("/api/words").then((res) => res.json()).then(({ button }) => postMessage(button), () => postMessage(""));`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title></head>
<body style="font-family: Georgia"><p>Body text of the page.</p>
<img src="/logo.svg"><img src="http://other.test/logo.svg"><iframe src="/frame"></iframe>
<script>
  const put = (name, font, text) => document.body.append(Object.assign(document.createElement(name), { textContent: text, style: "font-family: " + font }));
  const own = fetch("/api/words").then((res) => res.json()).then(({ heading }) => put("h1", "Verdana", heading), (err) => put("h1", "Courier", err.message));
  const threads = new Promise((done) => {
    const worker = new Worker("/worker.js");
    worker.onmessage = ({ data }) => done(data ? put("button", "Tahoma", data) : put("button", "Courier", "Refused"));
    worker.onerror = () => done(put("button", "Courier", "Failed"));
  }).catch((err) => put("button", "Courier", err.message));
  document.body.append(Object.assign(document.createElement("img"), { src: "/hold.svg" }));
  Promise.all([own, threads]).then(() => (document.createElement("img").src = "/all?sees=" + encodeURIComponent(JSON.stringify([document.URL, document.baseURI, location.href, document.querySelector("iframe").src]))));
</script></body></html>`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';

test("a page behind a sign-in is read with the words it and a worker of it fetch by a relative address, the user name and the password reach its site alone and as they were meant, and neither the page nor a file of the browser's holds them", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  let held = null;
  let all = false;
  const { staging, other } = await twoSites(t, (req, res) => {
    const at = req.url.split("?")[0];
    if (at === "/hold.svg" && !all) return void (held = res);
    if (at === "/all") {
      all = true;
      if (held) send(held, "image/svg+xml", SVG);
    }
    if (at === "/") return send(res, "text/html", PAGE);
    if (at === "/frame") return send(res, "text/html", "<p>Framed</p>");
    if (at === "/worker.js") return send(res, "text/javascript", WORKER);
    if (at === "/api/words") return send(res, "application/json", '{"heading":"Notes that light the way","button":"Start writing"}');
    send(res, "image/svg+xml", SVG);
  });
  const looks = lookAtProfiles(t, [WRITTEN, MEANT, encodeURIComponent(MEANT), basic("ann", MEANT).slice(6)]);
  const { kit } = await makeFontKit(`http://ann:${WRITTEN}@staging.test/`, { dir: outFolder(t) });

  assert.equal(kit.url, "http://staging.test/");
  assert.equal(kit.roles.heading.stack, "Verdana", "the page's own fetch");
  assert.equal(kit.roles.button.stack, "Tahoma", "the worker's");
  assert.deepEqual(kit.notes.filter((note) => /did not load|not reached/.test(note)), []);

  const sees = staging.map(({ url }) => new URL(url, "http://staging.test").searchParams.get("sees")).filter(Boolean);
  assert.deepEqual(sees, [JSON.stringify(["http://staging.test/", "http://staging.test/", "http://staging.test/", "http://staging.test/frame"])]);

  // Nothing but the two as they were meant reached the site, after the page's
  // first request, which is asked for them.
  assert.deepEqual([...new Set(staging.map(({ authorization }) => authorization))], [undefined, basic("ann", MEANT)]);
  assert.equal(staging.filter(({ url }) => url === "/").length, 2);
  for (const url of ["/frame", "/logo.svg", "/worker.js", "/api/words"]) assert.ok(staging.some((one) => one.url === url && one.authorization), url);
  assert.deepEqual(other, [{ url: "/logo.svg", authorization: undefined }]);

  // The kit tries the removal of the profile again where something in it is
  // still used, so there can be more looks than one.
  assert.ok(looks.length > 0);
  assert.ok(looks[0].looked > 10, `${looks[0].looked} files`);
  assert.deepEqual(looks.flatMap(({ found }) => found), []);
});

test("behind a sign-in, a page that sends the browser on to another page of its site is read there, and one that leads to another site that asks for a sign-in ends the run in the words of a site that lets nobody in, with nothing of the two told to it, nor by a frame", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const { staging, other } = await twoSites(t, (req, res) => {
    if (req.url === "/moved-on") return res.writeHead(302, { location: "/script" }).end();
    if (req.url === "/script") return send(res, "text/html", '<script>location.href = "/home"</script>');
    if (req.url === "/away") return res.writeHead(302, { location: "http://other.test/in" }).end();
    send(res, "text/html", `<body style="font-family: Georgia"><h1>Acme</h1><p>Body text of the page.</p>${req.url === "/frames" ? '<iframe src="http://other.test/frame"></iframe><iframe src="/away"></iframe>' : ""}`);
  });
  const signed = `http://ann:${WRITTEN}@staging.test`;
  const { kit } = await makeFontKit(`${signed}/moved-on`, { dir: outFolder(t) });
  assert.equal(kit.url, "http://staging.test/home");
  assert.equal(kit.roles.body.stack, "Georgia");
  assert.ok(staging.some(({ url, authorization }) => url === "/home" && authorization));

  await assert.rejects(makeFontKit(`${signed}/away`, { dir: outFolder(t) }), (err) => {
    assert.match(err.message, /^http:\/\/staging\.test\/away led to http:\/\/other\.test\/in, which answered with an error, HTTP 401 Unauthorized, so no kit was made\./);
    return true;
  });
  // Two frames of a page, one its own site sends on to the other. Chrome
  // holds the load event of a page with a frame of another site that asks
  // for a sign-in, with a sign-in of its own or without one, so the page is
  // read as it stands, sooner with less time for the run.
  const framed = await makeFontKit(`${signed}/frames`, { dir: outFolder(t), timeLimit: 75_000 });
  assert.equal(framed.kit.roles.heading.stack, "Georgia");
  assert.deepEqual([...new Set(other.map(({ url }) => url))].sort(), ["/frame", "/in"]);
  assert.ok(other.filter(({ url }) => url === "/in").length > 1);
  assert.deepEqual(other.filter(({ authorization }) => authorization), []);
});

test("a wrong password is told as before, and the site is asked for the page once without it and once with it", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const { staging } = await twoSites(t, (req, res) => send(res, "text/html", "<h1>Acme</h1>"));
  await assert.rejects(makeFontKit("http://ann:other@staging.test/", { dir: outFolder(t) }), { message: /^http:\/\/staging\.test\/ answered with an error, HTTP 401 Unauthorized, so no kit was made\./ });
  assert.deepEqual(staging.filter(({ url }) => url === "/").map(({ authorization }) => authorization), [undefined, basic("ann", "other")]);
});

// The browser asks the kit about the site's other requests too (signin.js
// patterns). Without that nobody answered for them, and the page waited for its
// style sheet until the run's time was up.
test("a page open to all whose style sheet, font, picture and data are behind the sign-in is read with them", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const open = await site(t, null, (req, res) => {
    if (req.url === "/") return send(res, "text/html", `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title><link rel="stylesheet" href="/s.css"></head>
<body><h1>Notes that light the way</h1><p>Body text of the page.</p><img src="/i.svg">
<script>fetch("/api/words").then((res) => res.json()).then(({ button }) => document.body.append(Object.assign(document.createElement("button"), { textContent: button })), () => {});</script></body></html>`);
    if (req.headers.authorization !== basic("ann", MEANT)) return res.writeHead(401, { "www-authenticate": 'Basic realm="Acme"', "content-type": "text/html" }).end("Sign in");
    if (req.url === "/s.css") return send(res, "text/css", '@font-face { font-family: "Acme Sans"; src: url("/f.woff2") format("woff2"); } h1 { font-family: "Acme Sans"; } body { font-family: Georgia; } button { font-family: Tahoma; }');
    if (req.url === "/f.woff2") return send(res, "font/woff2", fixture("inter-latin-400.woff2"));
    if (req.url === "/api/words") return send(res, "application/json", '{"button":"Start writing"}');
    send(res, "image/svg+xml", SVG);
  });
  onTheWeb(t, { "open.test:80": open.port });
  const { kit } = await makeFontKit(`http://ann:${WRITTEN}@open.test/`, { dir: outFolder(t) });
  assert.deepEqual(["heading", "body", "button"].map((role) => kit.roles[role].stack), ['"Acme Sans"', "Georgia", "Tahoma"]);
  assert.equal(kit.families.find(({ cssNames }) => (cssNames || []).includes("Acme Sans")).files.length, 1);
  assert.deepEqual(kit.notes, []);
  for (const url of ["/s.css", "/f.woff2", "/i.svg", "/api/words"]) assert.ok(open.log.some((one) => one.url === url && one.authorization), url);
  assert.equal(open.log.filter(({ url }) => url === "/").length, 1);
});
