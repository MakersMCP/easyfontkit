"use strict";

// The kit's own proxy and the rule for the addresses it opens, end to end in
// a real headless browser (skipped when none is installed), against sites
// served from this process: the addresses MAKERSMCP_REFUSE_ADDRESSES
// refuses, a name looked up once, whatever makes a request of the browser's,
// WebRTC and WebTransport, a site under development on this machine, the
// notes on what was not reached, and a proxy of the user's own.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { once } = require("node:events");
const test = require("node:test");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { launch, openPage, navigate, proxyNotes } = require("../skills/easyfontkit/scripts/lib/chrome");
const { ruleFor } = require("../skills/easyfontkit/scripts/lib/rule");
const { mdLine } = require("../skills/easyfontkit/scripts/lib/text");
const { fixture } = require("./helpers");
const { run, snapshot, earlierKitIn } = require("./kit-helpers");
const { noBrowser, noShell, STARTED_WITH, setEnv, eachTest, page, folder, listen, serve, wholeKit, dialHere, WEB, lookUp, program, until, useRelay, madeOf, numberOf } = require("./proxy-helpers");

const noOpenssl = spawnSync("openssl", ["version"], { encoding: "utf8" }).status !== 0 && "no openssl to make the test site's certificate";
test.beforeEach(eachTest);

// The browser's resolver rules as the kit gives them (see chrome.js). Chrome
// reads the last --host-resolver-rules it is given, so a stand-in that gives
// rules of its own keeps these after its own.
const KIT_RESOLVER_RULES = "MAP * ^NOTFOUND, EXCLUDE 127.0.0.1";

// The names the browser that wrote the net log file looked up itself, by
// Chrome's own DNS client or by the system's resolver, once the log is seen
// to name both kinds of event. A browser that was killed leaves the log's
// list of events open, which is closed here.
function namesLookedUp(file) {
  const text = fs.readFileSync(file, "utf8");
  let log;
  try {
    log = JSON.parse(text);
  } catch {
    log = JSON.parse(`${text.trimEnd().replace(/,$/, "")}]}`);
  }
  const types = log.constants.logEventTypes;
  for (const name of ["DNS_TRANSACTION", "HOST_RESOLVER_MANAGER_JOB"]) assert.ok(Object.hasOwn(types, name), `the browser's log names ${name}`);
  return log.events.filter((event) => event.phase === 1 && event.params && ((event.type === types.DNS_TRANSACTION && event.params.hostname) || event.type === types.HOST_RESOLVER_MANAGER_JOB)).map((event) => event.params.hostname || String(event.params.host));
}

// A certificate of a test site's own names, and its key.
function certificate(dir, name) {
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2", "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`], { cwd: dir, encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return { key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) };
}

const SCREEN = { width: 1000, height: 700 };

// A browser of the kit's own for the address given, with a tab in it, which
// ends before the test's folders go, as one still at work writes into its
// profile.
async function browse(t, given) {
  const chrome = await launch(SCREEN, { rule: ruleFor(given) });
  t.after(() => chrome.close());
  return { chrome, cdp: await openPage(chrome, SCREEN) };
}

test("MAKERSMCP_REFUSE_ADDRESSES refuses the address given before a browser starts, and an address a site leads to, in words that name it, and the earlier kit stays as it was", { skip: noBrowser }, async (t) => {
  const parent = folder(t);
  let lead = "";
  const site = await serve(t, { answer: (req, res) => lead && req.url === "/" && res.writeHead(302, { location: lead }).end() });
  const dials = dialHere(t, (host, port) => (port === 80 ? site.port : null));
  lookUp(t, { "vm.test": "185.137.215.163" });
  setEnv({ MAKERSMCP_REFUSE_ADDRESSES: "127.0.0.0/8, 185.137.215.163" });
  const { dir } = madeOf(parent);
  earlierKitIn(dir);
  const before = snapshot(dir);
  // The address given, the user's own site on this machine included. There
  // is no browser to start here, so a refusal that came once one had
  // started would be told as that.
  setEnv({ CHROME_PATH: path.join(parent, "no-chrome") });
  for (const [given, at] of [[`${site.origin}/`, "127.0.0.1"], [`http://localhost:${site.port}/`, "127.0.0.1"], ["https://vm.test/", "185.137.215.163"]]) {
    await assert.rejects(makeFontKit(given, { dir }), { message: `${given} is at ${at}, an address MAKERSMCP_REFUSE_ADDRESSES refuses, so no kit was made.` });
  }
  assert.equal(site.connections, 0, "the site was not opened");
  assert.deepEqual(snapshot(dir), before);
  setEnv({ CHROME_PATH: STARTED_WITH.CHROME_PATH });
  // A site on the web that leads to a refused address is refused at that
  // hop, which is never reached.
  lead = "http://vm.test/inside";
  await assert.rejects(makeFontKit("http://brand.test/", { dir }), { message: "http://brand.test/ led to http://vm.test/inside, which is at 185.137.215.163, an address MAKERSMCP_REFUSE_ADDRESSES refuses, so no kit was made." });
  assert.ok(dials.to().includes("brand.test:80") && !dials.to().some((one) => one.startsWith("vm.test")), dials.to().join(" "));
  assert.deepEqual(snapshot(dir), before);
  lead = "";
  const { kit } = await makeFontKit("http://brand.test/", madeOf(parent, "web"));
  assert.equal(kit.url, "http://brand.test/");
  wholeKit(kit);
});

test("MAKERSMCP_REFUSE_ADDRESSES that refuses 127.0.0.1 and ::1 refuses the address given as 0.0.0.0 or ::, in every way of writing them and as a name found there, before anything is opened", async (t) => {
  const parent = folder(t);
  const site = await serve(t);
  lookUp(t, { "zero.test": "0.0.0.0", "zero6.test": "::", "zeromap.test": "::ffff:0.0.0.0" });
  setEnv({ MAKERSMCP_REFUSE_ADDRESSES: "127.0.0.1,::1", CHROME_PATH: path.join(parent, "no-chrome") });
  const { port } = site;
  for (const [given, asked, at] of [
    [`http://0:${port}/`, `http://0.0.0.0:${port}/`, "127.0.0.1"],
    [`http://0x0:${port}/`, `http://0.0.0.0:${port}/`, "127.0.0.1"],
    [`http://[::ffff:0.0.0.0]:${port}/`, `http://[::ffff:0:0]:${port}/`, "127.0.0.1"],
    [`http://zero.test:${port}/`, `http://zero.test:${port}/`, "127.0.0.1"],
    [`http://zeromap.test:${port}/`, `http://zeromap.test:${port}/`, "127.0.0.1"],
    [`http://[0:0:0:0:0:0:0:0]:${port}/`, `http://[::]:${port}/`, "::1"],
    [`http://zero6.test:${port}/`, `http://zero6.test:${port}/`, "::1"],
  ]) {
    await assert.rejects(makeFontKit(given, madeOf(parent)), { message: `${asked} is at ${at}, an address MAKERSMCP_REFUSE_ADDRESSES refuses, so no kit was made.` }, given);
  }
  assert.equal(site.connections, 0);
});

test("a host whose name answers with an address on the public internet and one that is not is not opened, as the address given and as one a site leads to", { skip: noBrowser }, async (t) => {
  const parent = folder(t);
  let lead = "";
  const site = await serve(t, { answer: (req, res) => lead && req.url === "/" && res.writeHead(302, { location: lead }).end() });
  const dials = dialHere(t, (host, port) => (port === 80 ? site.port : null));
  lookUp(t, { "mixed.test": [WEB, "127.0.0.1"] });
  const why = `is on a host whose name answers with an address on the public internet, ${WEB}, and with one that is not, 127.0.0.1, so no kit was made.`;
  await assert.rejects(makeFontKit("http://mixed.test/", madeOf(parent)), { message: `http://mixed.test/ ${why}` });
  lead = "http://mixed.test/x";
  await assert.rejects(makeFontKit("http://brand.test/", madeOf(parent)), { message: `http://brand.test/ led to http://mixed.test/x, which ${why}` });
  assert.ok(!dials.to().some((one) => one.startsWith("mixed.test")), dials.to().join(" "));
});

// localhost is connected to at ::1 first, as this machine's resolver and
// the browser order its addresses.
test("a site given as localhost that listens on ::1 alone is read, and not another program that listens on 127.0.0.1 on the same port", { skip: noBrowser }, async (t) => {
  const reached = [];
  const answer = (at) => (req, res) => {
    reached.push(`${at} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Dev</title><h1>Acme</h1><p>Text of the page.</p>");
  };
  let six;
  for (let tries = 1; ; tries++) {
    six = http.createServer(answer("::1"));
    const unbound = await new Promise((resolve) => {
      six.once("error", resolve);
      six.listen(0, "::1", () => resolve(null));
    });
    if (unbound) return t.skip(`no ::1 to listen on here (${unbound.code})`);
    const four = http.createServer(answer("127.0.0.1"));
    const taken = await new Promise((resolve) => {
      four.once("error", resolve);
      four.listen(six.address().port, "127.0.0.1", () => resolve(null));
    });
    t.after(() => four.close());
    if (!taken) break;
    six.close();
    if (taken.code !== "EADDRINUSE" || tries >= 20) throw taken;
  }
  t.after(() => six.close());
  const given = `http://localhost:${six.address().port}/`;
  const { kit } = await makeFontKit(given, madeOf(folder(t)));
  assert.equal(kit.url, given);
  assert.ok(reached.length && reached.every((line) => line.startsWith("::1 ")), reached.join("\n"));
});

test("a MAKERSMCP_REFUSE_ADDRESSES that does not parse stops the run before any work, in words that name it, and a parameters file stays; empty, it changes nothing", async (t) => {
  const parent = folder(t);
  const { dir } = madeOf(parent);
  earlierKitIn(dir);
  const before = snapshot(dir);
  const said = 'MAKERSMCP_REFUSE_ADDRESSES holds "10.0.0.0/33", which is neither an IP address nor a range such as 10.0.0.0/8, so nothing was read. Give IP addresses and ranges parted by commas, or leave it empty.';
  setEnv({ MAKERSMCP_REFUSE_ADDRESSES: "185.137.215.163, 10.0.0.0/33", CHROME_PATH: path.join(parent, "no-chrome") });
  await assert.rejects(makeFontKit("https://acme.com/", { dir }), { message: said });
  const flags = await run(["https://acme.com/", "--out", dir, "--json"]);
  assert.equal(flags.status, 2, flags.stderr);
  assert.deepEqual(JSON.parse(flags.stdout), { ok: false, error: said });
  const params = path.join(parent, "job.json");
  fs.writeFileSync(params, JSON.stringify({ url: "https://acme.com/", out: dir }));
  const once = await run(["--params-once", params]);
  assert.equal(once.status, 2, once.stderr);
  assert.ok(once.stderr.startsWith(`easyfontkit: ${said.slice(0, -1)}`), once.stderr);
  assert.ok(fs.existsSync(params), "the parameters stay");
  assert.equal((await run(["--version"])).status, 0);
  assert.deepEqual(snapshot(dir), before);
  // Empty, the run goes on to the browser, which here is not there.
  lookUp(t);
  for (const value of ["", " , "]) {
    setEnv({ MAKERSMCP_REFUSE_ADDRESSES: value });
    await assert.rejects(makeFontKit("https://acme.com/", { dir }), /No Chrome, Chromium, Edge or Brave found|CHROME_PATH/, JSON.stringify(value));
  }
});

// Node.js throws the error of such a reading with its number alone.
test("a run whose system does not let it read this machine's network interfaces stops before any work, saying why and what to do", async (t) => {
  const parent = folder(t);
  const { dir } = madeOf(parent);
  earlierKitIn(dir);
  const before = snapshot(dir);
  setEnv({ CHROME_PATH: path.join(parent, "no-chrome") });
  const real = os.networkInterfaces;
  for (const [errno, words] of [
    [numberOf("EAFNOSUPPORT"), /: address family not supported \(EAFNOSUPPORT\)\. Without them easyfontkit cannot tell this machine's own addresses from those on the public internet, so no kit was made\. Run it where the system lets a program read them: on Linux, a service needs AF_NETLINK among its RestrictAddressFamilies\.$/],
    [numberOf("EMFILE"), /: this process has as many files open as it may \(too many open files\)\. Raise that limit, as ulimit -n does, and run it again\. Without them easyfontkit cannot tell this machine's own addresses from those on the public internet, so no kit was made\.$/],
  ]) {
    const reader = t.mock.method(os, "networkInterfaces", () => {
      throw Object.assign(new Error(`A system error occurred: uv_interface_addresses returned Unknown system error ${errno} (Unknown system error ${errno})`), { code: "ERR_SYSTEM_ERROR", errno, syscall: "uv_interface_addresses" });
    });
    for (const url of ["https://acme.com/", "http://localhost:3000/"]) {
      await assert.rejects(makeFontKit(url, { dir }), (err) => err.message.startsWith("This machine's network interfaces could not be read: ") && words.test(err.message), `${errno} ${url}`);
    }
    reader.mock.restore();
  }
  assert.equal(os.networkInterfaces, real);
  assert.deepEqual(snapshot(dir), before);
});

test("every page comes through the kit's proxy, which connects only where the kit's own lookup found the name, and the browser looks no name up itself, also where it would find it on this machine", { skip: noBrowser || noShell }, async (t) => {
  const parent = folder(t);
  let lead = "";
  const site = await serve(t, { answer: (req, res) => lead && String(req.headers.host).startsWith("brand.test") && req.url === "/" && res.writeHead(302, { location: lead }).end() });
  // Where the browser's own lookup would find each name: a program of this
  // machine, which counts what reaches it.
  const trap = await program(t);
  const netLog = path.join(parent, "net.json");
  useRelay(parent, [`--host-resolver-rules=MAP *.test 127.0.0.1:${trap.port}, ${KIT_RESOLVER_RULES}`, `--log-net-log=${netLog}`]);
  const dials = dialHere(t, (host, port) => (port === 80 ? site.port : null));
  lookUp(t, { "intranet.test": "10.0.0.5" });
  const given = `http://brand.test:${site.port}/`;
  lead = "http://www.brand.test/";
  const { kit } = await makeFontKit(given, madeOf(parent, "www"));
  assert.equal(kit.url, lead);
  wholeKit(kit);
  assert.deepEqual([...new Set(dials.filter((one) => one.to === "www.brand.test:80").map((one) => one.address))], [WEB]);
  assert.deepEqual(namesLookedUp(netLog), [], "the browser looked no name up itself");
  // One on a name found on a private network, or at such an address, is not
  // read, nor reached by the proxy.
  for (const [to, why] of [["http://intranet.test/inside", "is at 10.0.0.5, an address not on the public internet"], ["http://127.0.0.1/inside", "is not on the public internet"]]) {
    lead = to;
    await assert.rejects(makeFontKit(given, madeOf(parent)), { message: `${given} led to ${to}, which ${why}, so no kit was made.` }, to);
    assert.ok(!dials.to().includes(`${new URL(to).hostname}:80`), dials.to().join(" "));
  }
  assert.equal(trap.connections, 0, "the browser's own lookup was never used");
  // Nor where the setting refuses this machine: the site is read from where
  // the kit's lookup found it.
  lead = "";
  setEnv({ MAKERSMCP_REFUSE_ADDRESSES: "127.0.0.0/8" });
  assert.equal((await makeFontKit(given, madeOf(parent, "web"))).kit.url, given);
  assert.equal(trap.connections, 0);
});

test("every request the browser sends, whatever makes it, goes through the kit's proxy: a page's picture, style, font, data, beacon, WebSocket, frame and service worker's fetch on another port or address reach nothing", { skip: noBrowser }, async (t) => {
  const other = await program(t);
  const at = `127.0.0.1:${other.port}`;
  const site = await serve(t, {
    more: `<img src="http://${at}/pic.png"><link rel="stylesheet" href="http://${at}/s.css"><iframe src="http://${at}/frame"></iframe><script>
      new FontFace("x", "url(http://${at}/f.woff2)").load().catch(() => {});
      fetch("http://far.test/data").catch(() => {});
      navigator.sendBeacon("http://${at}/beacon", "x");
      new WebSocket("ws://${at}/socket").onerror = () => {};
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    </script>`,
    answer: (req, res) => req.url === "/sw.js" && res.writeHead(200, { "content-type": "text/javascript" }).end(`fetch("http://${at}/from-worker").catch(() => {});`),
  });
  dialHere(t);
  lookUp(t, { "far.test": "10.0.0.5" });
  const given = `${site.origin}/`;
  const { chrome, cdp } = await browse(t, given);
  await navigate(cdp, given);
  const wanted = [`http://${at}/pic.png`, `http://${at}/s.css`, `http://${at}/frame`, `http://${at}/f.woff2`, "http://far.test/data", `http://${at}/beacon`, at, `http://${at}/from-worker`];
  await until(() => wanted.every((what) => chrome.proxy.refused.some((one) => one.what === what)));
  for (const what of wanted) {
    const one = chrome.proxy.refused.find((kept) => kept.what === what);
    assert.ok(one, `${what} was asked of the proxy: ${JSON.stringify(chrome.proxy.refused)}`);
    assert.deepEqual([one.why, one.page], [what === "http://far.test/data" ? "is at 10.0.0.5, an address not on the public internet" : `is on port ${other.port}, not 80 or 443`, given], what);
  }
  assert.equal(other.connections, 0, "nothing reached the other program");
  // The notes name the first three, and count the rest.
  const notes = proxyNotes(chrome.proxy.refused, chrome.proxy.refusedMore);
  assert.equal(notes.length, 4, notes.join("\n"));
  assert.equal(notes[3], `${chrome.proxy.refused.length - 3} more addresses the browser asked for were not reached either.`);
});

test("a run whose page asks for a program of this machine on another port, by a picture, a font, a style sheet, data, a WebSocket, WebRTC and WebTransport, reaches it by neither TCP nor UDP, and FONTS.md says of each what was not reached and why", { skip: noBrowser }, async (t) => {
  const other = await program(t);
  const at = `127.0.0.1:${other.port}`;
  const why = `is on port ${other.port}, not 80 or 443`;
  const site = await serve(t, {
    head: `<link rel="stylesheet" href="http://${at}/s.css"><style>@font-face { font-family: "Other"; src: url("http://${at}/f.woff2") format("woff2"); } button { font-family: "Other", "Acme Sans"; }</style>`,
    more: `<img src="http://${at}/pic.png"><img src="http://pixel.gone.test/p.png"><script>
      new WebSocket("ws://${at}/socket").onerror = () => {};
      const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:${at}" }, { urls: "turn:${at}?transport=tcp", username: "u", credential: "p" }] });
      peer.createDataChannel("x");
      peer.createOffer().then((offer) => peer.setLocalDescription(offer));
      try { new WebTransport("https://${at}/").ready.catch(() => {}); } catch {}
    </script>`,
  });
  // The picture of a host that is not found, as a page's tracker that is
  // gone, is in no note: it reaches nothing anyway.
  const looked = lookUp(t, { "pixel.gone.test": null });
  const { kit, dir } = await makeFontKit(`${site.origin}/`, madeOf(folder(t)));
  assert.deepEqual({ tcp: other.connections, udp: other.packets }, { tcp: 0, udp: 0 }, "nothing reached the other program");
  wholeKit(kit);
  assert.ok(looked.mock.calls.some((call) => call.arguments[0] === "pixel.gone.test"), "the proxy looked the picture's name up");
  assert.deepEqual(kit.notes.slice().sort(), [
    `The style sheet http://${at}/s.css did not load while the page was read (it ${why}): fonts it asks for may be missing from the kit.`,
    `While easyfontkit read ${site.origin}/, the browser asked for ${at}, which ${why}: it was not reached.`,
    `While easyfontkit read ${site.origin}/, the browser asked for http://${at}/pic.png, which ${why}: it was not reached.`,
    `http://${at}/f.woff2 was not reached: it ${why}.`,
  ].sort());
  const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
  for (const note of kit.notes) assert.ok(md.includes(`- ${mdLine(note)}\n`), note);
});

test("a font and a style sheet the kit's proxy kept from the browser are told once each, by the address the page asked for and the one a redirect led to, over https too, and what the proxy refused past the 50 it keeps is counted as at least that many", { skip: noBrowser }, async (t) => {
  const other = await program(t);
  const at = `127.0.0.1:${other.port}`;
  const why = `is on port ${other.port}, not 80 or 443`;
  let all;
  const failed = new Promise((resolve) => (all = resolve));
  const site = await serve(t, {
    head: `<link rel="stylesheet" href="/moved.css"><link rel="stylesheet" href="https://${at}/s.css"><style>@font-face { font-family: "Moved"; src: url("/moved.woff2") format("woff2"); } button { font-family: "Moved", "Acme Sans"; }</style>`,
    // The pictures once the font has been asked for, and the page's load
    // event, which the kit waits for, once each of them has failed, as the
    // browser of a busy machine asks for the last of them late.
    more: `<img src="/held.png"><script>document.fonts.load("16px Moved").catch(() => {}).then(() => Promise.all(Array.from({ length: 60 }, (_, i) => new Promise((done) => { const one = new Image(); one.onerror = done; one.src = "http://${at}/" + i + ".png"; })))).then(() => fetch("/all"));</script>`,
    answer: (req, res) => {
      if (req.url === "/all") all();
      if (req.url === "/held.png") return failed.then(() => res.writeHead(404).end());
      const led = { "/moved.css": "/a.css", "/moved.woff2": "/f.woff2" }[req.url];
      if (led) res.writeHead(302, { location: `http://${at}${led}` }).end();
      return Boolean(led);
    },
  });
  const { kit, dir } = await makeFontKit(`${site.origin}/`, madeOf(folder(t)));
  assert.equal(other.connections, 0, "nothing reached the other program");
  wholeKit(kit);
  const [pictures, rest] = [/^While easyfontkit read \S+, the browser asked for http:\/\/127\.0\.0\.1:\d+\/\d+\.png, which is on port \d+, not 80 or 443: it was not reached\.$/, /^At least \d+ more addresses the browser asked for were not reached either\.$/];
  assert.deepEqual(kit.notes.map((note) => (pictures.test(note) ? "a picture" : rest.test(note) ? "the rest" : note)).sort(), [
    ...["a picture", "a picture", "a picture", "the rest"],
    `The style sheet http://${at}/a.css did not load while the page was read (it ${why}): fonts it asks for may be missing from the kit.`,
    `The style sheet https://${at}/s.css did not load while the page was read (it ${why}): fonts it asks for may be missing from the kit.`,
    `${site.origin}/moved.woff2 was not reached: it led to http://${at}/f.woff2, which ${why}.`,
  ].sort());
  // What the next run into the folder knows its files by.
  const { families } = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8"));
  const files = families.flatMap((family) => family.files);
  assert.equal(files.length, 1);
  for (const { file, bytes, sha256 } of files) {
    const saved = fs.readFileSync(path.join(dir, file));
    assert.deepEqual([bytes, sha256], [saved.length, crypto.createHash("sha256").update(saved).digest("hex")]);
  }
});

test("a style sheet, a font and a picture that the page's own policy keeps the browser from asking for are in no note as not reached", { skip: noBrowser }, async (t) => {
  const other = await program(t);
  const at = `http://127.0.0.1:${other.port}`;
  const site = await serve(t, { head: `<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'"><link rel="stylesheet" href="${at}/s.css"><style>@font-face { font-family: "Other"; src: url("${at}/f.woff2"); } button { font-family: "Other", "Acme Sans"; }</style>`, more: `<img src="${at}/pic.png">` });
  const { kit } = await makeFontKit(`${site.origin}/`, madeOf(folder(t)));
  wholeKit(kit);
  assert.deepEqual(kit.notes.filter((note) => /reached|port/.test(note.replace(at, ""))), []);
  assert.equal(other.connections, 0);
});

test("the notes of what the kit's proxy refused leave out a name that could not be looked up and what the browser asked for before any page, and count the rest past the first three", () => {
  const read = "https://acme.com/";
  const refused = [
    { what: "http://update.example:8080/check", why: "is on port 8080, not 80 or 443", page: "" },
    { what: "http://pixel.gone.example/p.png", why: "is on a host whose name could not be looked up", page: read },
    ...["10.0.0.5", "10.0.0.6", "10.0.0.7", "10.0.0.8", "10.0.0.9"].map((ip) => ({ what: `http://${ip}/p.png`, why: "is not on the public internet", page: read })),
  ];
  const named = (ip) => `While easyfontkit read ${read}, the browser asked for http://${ip}/p.png, which is not on the public internet: it was not reached.`;
  const three = [named("10.0.0.5"), named("10.0.0.6"), named("10.0.0.7")];
  assert.deepEqual(proxyNotes(refused.slice(0, 2)), []);
  assert.deepEqual(proxyNotes(refused.slice(0, 3)), [named("10.0.0.5")]);
  assert.deepEqual(proxyNotes(refused.slice(0, 6)), [...three, "1 more address the browser asked for was not reached either."]);
  assert.deepEqual(proxyNotes(refused), [...three, "2 more addresses the browser asked for were not reached either."]);
  // Past the 50 the proxy keeps, at least one more.
  assert.deepEqual(proxyNotes(refused.slice(0, 3), true), [named("10.0.0.5"), "At least 1 more address the browser asked for was not reached either."]);
  assert.deepEqual(proxyNotes(refused, true), [...three, "At least 3 more addresses the browser asked for were not reached either."]);
});

test("the fetch of a site certificate's issuer, from the address the certificate names on a port of this machine, reaches nothing but the kit's proxy, which refuses it", { skip: noBrowser || noOpenssl }, async (t) => {
  const other = await program(t);
  const parent = folder(t);
  // A site whose certificate an issuer of its own signed, which it does not
  // send, so the browser fetches it from the address the certificate names.
  fs.writeFileSync(path.join(parent, "ext.cnf"), `[inter]\nbasicConstraints = critical,CA:true\nkeyUsage = critical,keyCertSign,cRLSign\n[leaf]\nbasicConstraints = CA:false\nkeyUsage = critical,digitalSignature\nextendedKeyUsage = serverAuth\nsubjectAltName = IP:127.0.0.1\nauthorityInfoAccess = caIssuers;URI:http://127.0.0.1:${other.port}/issuer.crt\n`);
  const openssl = (...args) => {
    const made = spawnSync("openssl", args, { cwd: parent, encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
  };
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  openssl("req", "-x509", ...key, "-keyout", "root-key.pem", "-out", "root.pem", "-days", "2", "-subj", "/CN=Root");
  openssl("req", ...key, "-keyout", "inter-key.pem", "-out", "inter.csr", "-subj", "/CN=Issuer");
  openssl("x509", "-req", "-in", "inter.csr", "-CA", "root.pem", "-CAkey", "root-key.pem", "-CAcreateserial", "-out", "inter.pem", "-days", "2", "-extfile", "ext.cnf", "-extensions", "inter");
  openssl("req", ...key, "-keyout", "leaf-key.pem", "-out", "leaf.csr", "-subj", "/CN=127.0.0.1");
  openssl("x509", "-req", "-in", "leaf.csr", "-CA", "inter.pem", "-CAkey", "inter-key.pem", "-CAcreateserial", "-out", "leaf.pem", "-days", "2", "-extfile", "ext.cnf", "-extensions", "leaf");
  const port = await listen(t, https.createServer({ key: fs.readFileSync(path.join(parent, "leaf-key.pem")), cert: fs.readFileSync(path.join(parent, "leaf.pem")) }, (req, res) => res.writeHead(200, { "content-type": "text/html" }).end(page())));
  const given = `https://127.0.0.1:${port}/`;
  const { chrome, cdp } = await browse(t, given);
  await assert.rejects(navigate(cdp, given), { message: `Could not open ${given}: net::ERR_CERT_AUTHORITY_INVALID` });
  assert.deepEqual(chrome.proxy.refused.map(({ what, why }) => [what, why]), [[`http://127.0.0.1:${other.port}/issuer.crt`, `is on port ${other.port}, not 80 or 443`]]);
  assert.equal(other.connections, 0, "nothing reached the program the certificate's address names");
});

test("a page's WebAuthn check of another name, which the browser asks for at its well-known address, and its speculation rules go through the kit's proxy, which refuses them, also in a browser that preloads pages", { skip: noBrowser || noShell || noOpenssl }, async (t) => {
  const other = await program(t);
  const parent = folder(t);
  // Another port of the site's own name, which the browser preloads as a
  // page of the same site.
  const away = `https://site.test:${other.port}`;
  const rules = JSON.stringify({ prefetch: [{ source: "list", urls: [`${away}/x`] }], prerender: [{ source: "list", urls: [`${away}/y`] }] });
  const more = `<script type="speculationrules">${rules}</script><script>navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: "rp.test", timeout: 5000 } }).catch(() => {});</script>`;
  const port = await listen(t, https.createServer(certificate(parent, "site.test"), (req, res) => res.writeHead(200, { "content-type": "text/html" }).end(page(more))));
  // A profile of its own, where preloading is on as it is by default. The
  // browser takes the site's certificate as a machine that trusts it would,
  // the site is on the web, and rp.test is found on this machine.
  useRelay(parent, [`--user-data-dir=${path.join(parent, "its-own")}`, "--ignore-certificate-errors"]);
  dialHere(t);
  lookUp(t, { "rp.test": "127.0.0.1" });
  const given = `https://site.test:${port}/`;
  const { chrome, cdp } = await browse(t, given);
  await navigate(cdp, given);
  const why = (what) => chrome.proxy.refused.filter((one) => one.what === what).map((one) => one.why);
  await until(() => why("rp.test:443").length && why(`site.test:${other.port}`).length);
  assert.deepEqual(why("rp.test:443"), ["is at 127.0.0.1, an address not on the public internet"]);
  assert.deepEqual(why(`site.test:${other.port}`), [`is on port ${other.port}, not 80 or 443`]);
  assert.equal(other.connections, 0, "nothing reached the other program");
  // Its profile is in the test's folder, which goes first.
  await chrome.close();
});

test("a name whose DNS answer changes between two lookups is looked up once: every connection goes to the first answer, which the rule judged, and the browser's own lookup is never used", { skip: noBrowser || noShell }, async (t) => {
  // The name's first answer is on the web, where a server of the test's own
  // stands for it; its later answers would be this machine, as would the
  // browser's own lookup, where a program counts what reaches it.
  const trap = await program(t);
  const web = await serve(t);
  const site = await serve(t, { more: '<img src="http://rebind.test/a.png"><iframe src="http://rebind.test/frame"></iframe><img src="http://rebind.test/b.png">' });
  const parent = folder(t);
  const netLog = path.join(parent, "net.json");
  useRelay(parent, [`--host-resolver-rules=MAP rebind.test 127.0.0.1:${trap.port}, ${KIT_RESOLVER_RULES}`, `--log-net-log=${netLog}`]);
  const dials = dialHere(t, (host) => (host === "rebind.test" ? web.port : null));
  let answers = 0;
  const found = lookUp(t, { "rebind.test": () => (answers++ ? "127.0.0.1" : WEB) });
  const { kit } = await makeFontKit(`${site.origin}/`, madeOf(parent));
  wholeKit(kit);
  const rebound = dials.filter((one) => one.to === "rebind.test:80");
  assert.ok(rebound.length >= 1, dials.to().join(" "));
  assert.deepEqual([...new Set(rebound.map((one) => one.address))], [WEB]);
  assert.equal(found.mock.calls.filter((call) => call.arguments[0] === "rebind.test").length, 1);
  assert.ok(web.asked.includes("rebind.test /a.png"), web.asked.join(", "));
  assert.equal(trap.connections, 0, "the browser's own lookup was never used");
  assert.deepEqual(namesLookedUp(netLog), []);
});

test("a local site under development given as http://localhost:<port> is read through the kit's proxy with its own font, pictures, scripts and WebSocket, and so is the same site at 127.0.0.1", { skip: noBrowser }, async (t) => {
  const site = await serve(t, {
    more: '<img src="/pic.png"><script src="/app.js"></script>',
    answer: (req, res) => {
      if (req.url === "/app.js") return res.writeHead(200, { "content-type": "text/javascript" }).end('new WebSocket("ws://" + location.host + "/hot").onopen = () => fetch("/opened");');
      return req.url === "/opened" && res.writeHead(204).end();
    },
  });
  // A WebSocket that opens, as a dev server's for its reloads.
  site.server.on("upgrade", (req, socket) => {
    site.asked.push(`${req.headers.host} upgrade ${req.url}`);
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("error", () => {});
    t.after(() => socket.destroy());
  });
  const parent = folder(t);
  for (const host of ["localhost", "127.0.0.1"]) {
    site.asked.length = 0;
    const { kit } = await makeFontKit(`http://${host}:${site.port}/`, madeOf(parent, host));
    assert.equal(kit.url, `http://${host}:${site.port}/`);
    wholeKit(kit);
    assert.deepEqual(kit.notes, [], host);
    for (const want of ["/acme.woff2", "/pic.png", "/app.js", "upgrade /hot", "/opened"]) assert.ok(site.asked.includes(`${host}:${site.port} ${want}`), `${want}: ${site.asked.join(", ")}`);
  }
});

test("the name of the address given is looked up by the kit's proxy, as every name: one not found and one whose server takes no connection are told as the browser tells them", { skip: noBrowser }, async (t) => {
  lookUp(t, { "gone.test": null });
  dialHere(t, () => 9);
  const { dir } = madeOf(folder(t));
  earlierKitIn(dir);
  const before = snapshot(dir);
  for (const [url, error] of [["https://gone.test/", "NAME_NOT_RESOLVED"], ["http://gone.test:8080/", "NAME_NOT_RESOLVED"], ["https://closed.test/", "CONNECTION_REFUSED"], ["http://closed.test:8080/", "CONNECTION_REFUSED"]]) {
    await assert.rejects(makeFontKit(url, { dir }), { message: `Could not open ${url}: net::ERR_${error}` });
  }
  assert.deepEqual(snapshot(dir), before);
});

test("a plain http site whose answers the browser takes though Node.js does not is read through the kit's proxy, and one whose answer the browser does not take either is told as that, with no https tried in its place", { skip: noBrowser }, async (t) => {
  // Servers written by hand and devices: with lines ended by a line feed
  // alone and a header folded; with a space in a header's name, a line that
  // is no header and the length given twice, which Node.js does not read;
  // with a length counted in characters, so that the page goes on past it;
  // and one that speaks another protocol.
  const answers = {
    lines: (type, body) => `HTTP/1.1 200 OK\nContent-Type: ${type}\nX-Folded: a\n b\nContent-Length: ${body.length}\n\n`,
    headers: (type, body) => `http/1.1  200 OK\r\nServer : old\r\nhello\r\nContent-Type: ${type}\r\nContent-Length: ${body.length}\r\nContent-Length: ${body.length}\r\n\r\n`,
    characters: (type, body) => `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\nContent-Length: ${body.length - (type === "text/html" ? 4 : 0)}\r\n\r\n`,
    mail: () => "220 mail.test ready\r\n",
  };
  const rawSite = (kind) =>
    listen(
      t,
      net.createServer((socket) => {
        let held = "";
        socket.on("error", () => {});
        socket.on("data", (chunk) => {
          held += chunk.toString("latin1");
          for (let end = held.indexOf("\r\n\r\n"); end !== -1; end = held.indexOf("\r\n\r\n")) {
            const first = held.slice(0, held.indexOf("\r\n"));
            held = held.slice(end + 4);
            const font = / \/acme\.woff2 /.test(first);
            const body = font ? fixture("inter-latin-400.woff2") : Buffer.from(/ \/ /.test(first) ? page() : "");
            socket.write(Buffer.concat([Buffer.from(answers[kind](font ? "font/woff2" : "text/html", body), "latin1"), body]));
          }
        });
      }),
    );
  const parent = folder(t);
  for (const kind of ["lines", "headers", "characters"]) {
    const { kit } = await makeFontKit(`http://127.0.0.1:${await rawSite(kind)}/`, madeOf(parent, kind));
    wholeKit(kit);
  }
  const mail = await rawSite("mail");
  lookUp(t);
  const dials = dialHere(t, () => mail);
  await assert.rejects(makeFontKit("http://acme.test:8080/", madeOf(parent, "mail")), { message: "Could not open http://acme.test:8080/: net::ERR_INVALID_HTTP_RESPONSE" });
  assert.deepEqual([...new Set(dials.to())], ["acme.test:8080"]);
});

// The browser uses a connection to the kit's proxy again for the next plain
// http request to the same host. One that carried an answer as the site sent
// it, which Node.js could not read, is no longer the proxy's to answer on, so
// the browser has to be done with it, however the site writes the head: each
// of these also says that the connection stays open.
test("the browser asks for nothing more on a connection that carried a site's answer as it came, however the site wrote its head", { skip: noBrowser }, async (t) => {
  const starts = {
    "a header name with a space": "HTTP/1.1 200 OK\r\n",
    "a carriage return alone after the status": "HTTP/1.1 200 OK\rConnection: keep-alive\r\n",
    "a first line that goes on with the one before it": "HTTP/1.1 200 OK\r\n , x\r\n",
    "a status of 1xx written with a zero": "HTTP/1.1 0100 Continue\r\nOdd : 1\r\n\r\nHTTP/1.1 200 OK\r\n",
    "a status of 1xx with a line feed alone": "HTTP/1.1  103 Hints\nOdd : 1\n\nHTTP/1.1 200 OK\r\n",
    "line ends before the status": "\r\n\r\nHTTP/1.1 200 OK\r\n",
    "no words after the status": "HTTP/1.1 200\r\n",
  };
  const names = Object.keys(starts);
  const port = await listen(
    t,
    net.createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        const [, n] = /^GET \/odd\/(\d+) /.exec(chunk.toString("latin1")) || [];
        const head = n === undefined ? "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n" : `${starts[names[n]]}Odd : 1\r\nConnection: keep-alive\r\n`;
        socket.write(`${head}Content-Length: 4\r\n\r\n${n === undefined ? "next" : "this"}`, "latin1");
      });
    }),
  );
  lookUp(t);
  dialHere(t, () => port);
  const { cdp } = await browse(t, "http://odd.test/");
  await navigate(cdp, "http://odd.test/");
  const expression = `(async () => {
    const said = [];
    const ask = (url) => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000) }).then((answer) => answer.text()).catch((err) => err.name);
    for (let n = 0; n < ${names.length}; n++) said.push((await ask("/odd/" + n)) + " " + (await ask("/next/" + n)));
    return said;
  })()`;
  const { result } = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, 100_000);
  assert.deepEqual(Object.fromEntries(names.map((name, n) => [name, (result.value || [])[n]])), Object.fromEntries(names.map((name) => [name, "this next"])));
});

test("a proxy that HTTPS_PROXY or another such setting names is not used, and a run that cannot reach the address given says so, naming the setting and not its value; one that reaches it is read as before", { skip: noBrowser }, async (t) => {
  let asked = 0;
  const named = await listen(
    t,
    net.createServer((socket) => {
      asked++;
      socket.destroy();
    }),
  );
  const site = await serve(t);
  setEnv(Object.fromEntries(["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"].map((name) => [name, undefined])));
  lookUp(t, { "gone.test": null, "gone.local": null, gone: null });
  dialHere(t, () => 9);
  const made = madeOf(folder(t));
  // Windows has one setting for the two spellings of its name, which the kit
  // finds by the first.
  const said = (name) => `easyfontkit does not use the proxy ${process.platform === "win32" ? name.toLowerCase() : name} names: its browser connects to each site itself, so on a network that reaches the web only through that proxy, no site can be read.`;
  await assert.rejects(makeFontKit("https://gone.test/", made), { message: "Could not open https://gone.test/: net::ERR_NAME_NOT_RESOLVED" });
  setEnv({ HTTPS_PROXY: `http://user:secret@127.0.0.1:${named}` });
  await assert.rejects(makeFontKit("https://gone.test/", made), { message: `Could not open https://gone.test/: net::ERR_NAME_NOT_RESOLVED. ${said("HTTPS_PROXY")}` });
  await assert.rejects(makeFontKit("https://closed.test/", made), { message: `Could not open https://closed.test/: net::ERR_CONNECTION_REFUSED. ${said("HTTPS_PROXY")}` });
  // With the setting that refuses addresses, the name is looked up before a
  // browser starts.
  setEnv({ HTTPS_PROXY: undefined, all_proxy: `socks5://127.0.0.1:${named}`, MAKERSMCP_REFUSE_ADDRESSES: "192.0.2.1" });
  await assert.rejects(makeFontKit("https://gone.test/", made), { message: `https://gone.test/ is on a host whose name could not be looked up, so no kit was made. ${said("all_proxy")}` });
  setEnv({ MAKERSMCP_REFUSE_ADDRESSES: undefined });
  // A site of this machine or of a private network by its form, as a server
  // under development that is not running, is no proxy's business. The port
  // is one the system gives to nobody who asks for any: a port that a server
  // had a moment before went to one of another test file meanwhile.
  const down = 4;
  for (const name of [`127.0.0.1:${down}`, "devbox:3000", "gone.local:3000"]) {
    await assert.rejects(makeFontKit(`http://${name}/`, made), { message: `Could not open http://${name}/: net::ERR_${name.startsWith("gone") ? "NAME_NOT_RESOLVED" : "CONNECTION_REFUSED"}` });
  }
  // A site it reaches is read, and the setting changes nothing there.
  const { kit } = await makeFontKit(`${site.origin}/`, made);
  wholeKit(kit);
  assert.deepEqual(kit.notes, []);
  assert.equal(asked, 0, "the proxy the setting names was asked nothing");
});
