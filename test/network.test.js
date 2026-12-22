"use strict";

// What the kit's browser asks of the network by itself, with a real Chrome
// (skipped when none is installed) against servers of this process on
// 127.0.0.1, through the kit's own proxy (lib/proxy.js). Two of the tests
// read Chrome's own log of its network, which a wrapper in the browser's
// place has it write; the third puts a proxy of the test's own in the
// environment, which the browser does not use. While the kit holds, nothing
// here is sent beyond this machine: a test that fails can have had the
// browser ask a server of Google's, as the browser of 0.1.6 did. Two
// more tests, with no browser, hold that the certificate the second gives
// its server is one OpenSSL takes, and how the log's requests are read.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const tls = require("node:tls");
const { findChrome, launch, openPage, navigate, proxyFailure } = require("../skills/easyfontkit/scripts/lib/chrome");
const { OWN_NAME } = require("../skills/easyfontkit/scripts/lib/proxy");
const { ruleFor } = require("../skills/easyfontkit/scripts/lib/rule");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { shText, netLog, selfSigned } = require("./helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";
const noShell = process.platform === "win32" && "the wrapper in the browser's place is a shell script";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Takes out of this process's environment, which the browser is given, the
// variables by which Chrome on Linux finds a desktop, whose proxy settings
// it reads before the environment's, and every proxy variable, in both
// cases, as Chrome reads one in the other case when it is not set, so that
// a browser of a test that did not go through the kit's proxy would take no
// proxy but the one the test gives it, whatever the machine has. They are
// put back once the test has ended.
function noProxy(t) {
  const names = ["XDG_CURRENT_DESKTOP", "DESKTOP_SESSION", "GNOME_DESKTOP_SESSION_ID", "KDE_FULL_SESSION", "KDE_SESSION_VERSION", "auto_proxy", "AUTO_PROXY", "all_proxy", "ALL_PROXY", "http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "ftp_proxy", "FTP_PROXY", "SOCKS_SERVER", "socks_server", "SOCKS_VERSION", "socks_version", "no_proxy", "NO_PROXY"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) delete process.env[name];
}

// Opens `page` in the kit's browser, started through a wrapper in its place
// that has Chrome write its log of its network, keeps the browser `keep` ms
// after the browser answered, and closes it as a run does. Gives how the
// opening ended, what the kit's proxy keeps of it (its port, refused and
// failed) and what the log holds.
async function browse(t, page, { keep }) {
  noProxy(t);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-network-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const log = path.join(parent, "net.json");
  const wrapper = path.join(parent, "chrome");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${shText(findChrome())} ${shText(`--log-net-log=${log}`)} "$@"\n`, { mode: 0o755 });
  const saved = process.env.CHROME_PATH;
  process.env.CHROME_PATH = wrapper;
  let chrome;
  let ended = "opened";
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(page) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    try {
      await navigate(cdp, page);
    } catch (err) {
      ended = err.message;
    }
    await sleep(keep);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
    setTimeLimit(120_000);
  }
  return { ended, proxy: chrome.proxy, seen: netLog(log) };
}

// What the browser did by itself beyond the page, as a list of what the log
// holds that it may not: every request to the network but the page's own,
// those of the kit's check that they go through its proxy (chrome.js
// throughProxy) and for the icon of its addresses, which the proxy answers
// itself, those to port 9 of this machine that end inside the browser
// as Chrome refuses that port (Google's accounts and the check-in for its
// push messages), and Chrome's report of use, whose name fails in the
// browser's own lookup and which Chrome 155 made as it closed in some runs
// only; every name looked up; every connection but to the kit's proxy; any
// UDP sent and any QUIC session. A report of use that the browser's close cut short
// (cancelled, see netLog in helpers.js) sent nothing either: a name it
// looked up or a connection it made would be on the list.
function ownTraffic(seen, page, proxy) {
  const found = [];
  for (const { url, how } of seen.requests) {
    if (url === page || !/^(https?|wss?):/i.test(url)) continue;
    if (new RegExp(`^http://(${OWN_NAME.replace(/\./g, "\\.")}|(127\\.0\\.0\\.1|localhost|\\[::1\\]):${proxy.port})/(${proxy.token}/[1-4]|favicon\\.ico)$`).test(url)) continue;
    if (url.startsWith("http://127.0.0.1:9/") && how === "ERR_UNSAFE_PORT") continue;
    if (url.startsWith("https://update.googleapis.com/") && (how === "ERR_NAME_NOT_RESOLVED" || how === "cancelled")) continue;
    found.push(`asked for ${url} (${how})`);
  }
  for (const name of seen.lookups) found.push(`looked up ${name}`);
  for (const address of seen.connections) if (address !== `127.0.0.1:${proxy.port}`) found.push(`connected to ${address}`);
  if (seen.udpSent) found.push(`sent UDP (${seen.udpSent} events)`);
  if (seen.quic) found.push(`began ${seen.quic} QUIC sessions`);
  return [...new Set(found)];
}

// After a page's name was not found, Chrome 155 asked Google's public
// resolver (8.8.8.8) and the machine's resolver for google.com by itself,
// as part of the help of a web service on its error pages, which the
// throwaway profile's Preferences turn off (see preferencesIn in
// chrome.js). The name here, under .invalid, is found nowhere: the kit's
// proxy looks it up, and the browser is told of it as of a connection that
// ended unanswered, which the run says in Chrome's own word for it (see
// chrome.js proxyFailure). The browser is kept four seconds on its error
// page; Chrome 155 asked 14 ms after the error.
test("a page whose name is not found leaves the browser on its error page asking the network for nothing of its own: it looks up no name, connects to the kit's proxy alone, sends no UDP and asks for nothing but the page and what ends inside it", { skip: noBrowser || noShell, timeout: 60_000 }, async (t) => {
  const page = "http://easyfontkit-gone.invalid/";
  const { ended, proxy, seen } = await browse(t, page, { keep: 4_000 });
  assert.equal(ended, `Could not open ${page}: net::ERR_EMPTY_RESPONSE`);
  assert.equal(proxyFailure(proxy, page, "net::ERR_EMPTY_RESPONSE"), "net::ERR_NAME_NOT_RESOLVED");
  assert.ok(seen.requests.some(({ url }) => url === page), "the log holds the page's request");
  assert.deepEqual(proxy.refused, []);
  const found = ownTraffic(seen, page, proxy);
  assert.deepEqual(found, [], `the browser (${seen.browser}) ${found.join(", ")}`);
});

// After a certificate error, Chrome 155 asked for
// http://connectivitycheck.gstatic.com/generate_204 by itself, with the
// same help of a web service. The server here shows a certificate of its
// own for 127.0.0.1 that signs itself (see selfSigned in helpers.js).
test("a page whose certificate the browser does not trust leaves the browser asking the network for nothing of its own: it looks up no name, connects to the kit's proxy alone, sends no UDP and asks for nothing but the page and what ends inside it", { skip: noBrowser || noShell, timeout: 60_000 }, async (t) => {
  const { cert, key } = selfSigned();
  const server = https.createServer({ cert, key }, (req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Signed by itself</title><p>Not to be read.</p>"));
  server.on("tlsClientError", () => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const page = `https://127.0.0.1:${server.address().port}/`;
  const { ended, proxy, seen } = await browse(t, page, { keep: 4_000 });
  assert.equal(ended, `Could not open ${page}: net::ERR_CERT_AUTHORITY_INVALID`);
  assert.ok(seen.requests.some(({ url }) => url === page), "the log holds the page's request");
  assert.deepEqual(proxy.refused, []);
  const found = ownTraffic(seen, page, proxy);
  assert.deepEqual(found, [], `the browser (${seen.browser}) ${found.join(", ")}`);
});

// The serial of that certificate is made of eight random bytes. With the
// top bit of the first alone cleared, a first byte of 0 before a second
// under 0x80 would make an INTEGER with a byte it could do without, which
// OpenSSL refuses ("illegal padding"), so the test above would fail at its
// server in one run of 256. Here the first byte takes each of its 256
// values, before a second of 0x12.
test("the certificate the test above gives its server is one OpenSSL takes, whatever random bytes its serial is made of, as the serial is a positive INTEGER with no byte it could do without", () => {
  for (let first = 0; first < 256; first++) {
    const { cert, key } = selfSigned(new Date(), Buffer.from([first, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde]));
    const what = `a first random byte of ${first}`;
    let read;
    assert.doesNotThrow(() => (read = new crypto.X509Certificate(cert)), what);
    assert.match(read.serialNumber, /^[4-7][0-9A-F]{15}$/, what);
    assert.doesNotThrow(() => tls.createSecureContext({ cert, key }), what);
  }
});

// How netLog reads the end of a request, on a log written here as Chrome
// writes its own: an answered request ends with no error, a failed one with
// its error, one that the browser's close cut short logs CANCELLED and then
// ends with no error (as Chrome 155 did for a picture still waiting when
// the browser was closed), and one of a browser that was killed has no end.
test("netLog tells a request that the browser's close cut short from one that was answered, and both from one that a killed browser left, names the browser as the log does, and fails on a log that names a type of event it reads otherwise, which it would read as none", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-netlog-"));
  try {
    const file = path.join(parent, "net.json");
    const begin = (id, url) => ({ type: 1, phase: 1, source: { id }, params: { url } });
    const end = (id, params) => ({ type: 1, phase: 2, source: { id }, ...(params && { params }) });
    const events = [begin(1, "http://127.0.0.1:1/answered"), end(1), begin(2, "http://127.0.0.1:1/failed"), end(2, { net_error: -105 }), begin(3, "http://127.0.0.1:1/cut"), { type: 2, phase: 0, source: { id: 3 } }, end(3), begin(4, "http://127.0.0.1:1/left")];
    const logEventTypes = { REQUEST_ALIVE: 1, CANCELLED: 2, DNS_TRANSACTION: 3, HOST_RESOLVER_MANAGER_JOB: 4, TCP_CONNECT_ATTEMPT: 5, UDP_BYTES_SENT: 6, UDP_SEND_ERROR: 7, QUIC_SESSION: 8 };
    fs.writeFileSync(file, JSON.stringify({ constants: { logEventTypes, netError: { ERR_NAME_NOT_RESOLVED: -105 }, clientInfo: { name: "Google Chrome", version: "155.0.8059.84" } }, events }));
    const seen = netLog(file);
    assert.deepEqual(
      seen.requests.map(({ url, how }) => `${url} ${how}`),
      ["http://127.0.0.1:1/answered answered", "http://127.0.0.1:1/failed ERR_NAME_NOT_RESOLVED", "http://127.0.0.1:1/cut cancelled", "http://127.0.0.1:1/left not ended"],
    );
    assert.equal(seen.browser, "Google Chrome 155.0.8059.84");
    // A log whose browser names a type of event otherwise, here the lookups
    // of its own DNS client, which looked up google.com: read as none, it
    // would say the browser looked up nothing.
    const { DNS_TRANSACTION, ...renamed } = logEventTypes;
    fs.writeFileSync(file, JSON.stringify({ constants: { logEventTypes: { ...renamed, DNS_TRANSACTION_V2: DNS_TRANSACTION }, netError: {} }, events: [{ type: DNS_TRANSACTION, phase: 1, source: { id: 9 }, params: { hostname: "google.com", query_type: 1 } }] }));
    assert.throws(() => netLog(file), { message: "Chrome's log knows no event named DNS_TRANSACTION" });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A proxy that http_proxy and https_proxy name, as on a server or in CI, is
// not the browser's: what it asks for goes through the kit's own proxy,
// which connects to each site itself and holds each address to the run's
// rule, and what a page loads from the host its report of use goes to ends
// inside it. The page here loads a picture and a font from that host, and a
// picture from another name, which is found nowhere, so the kit's proxy
// refuses it. Chrome reads the desktop's proxy settings before the
// environment's where it finds a desktop, so the desktop's variables are
// taken out of the browser's environment here, and so are the machine's own
// proxy variables (see noProxy).
test("the browser takes no proxy that http_proxy and https_proxy name: it asks that proxy for nothing, what a page loads from another name goes to the kit's own, and a picture and a font from the host its report of use goes to end inside the browser", { skip: noBrowser, timeout: 60_000 }, async (t) => {
  const proxied = [];
  const proxy = http.createServer((req, res) => {
    proxied.push(`${req.method} ${req.url}`);
    res.writeHead(502, { "content-type": "text/plain" }).end("the test's proxy passes nothing on");
  });
  proxy.on("connect", (req, socket) => {
    proxied.push(`CONNECT ${req.url}`);
    socket.on("error", () => {});
    socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n");
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  const site = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><head><title>Behind a proxy</title><style>@font-face { font-family: "Update Sans"; src: url("https://update.googleapis.com/font.woff2") format("woff2"); } p { font-family: "Update Sans", sans-serif; }</style></head><body><p>A page read behind a proxy.</p><img src="http://update.googleapis.com/picture.png" alt=""><img src="http://easyfontkit-proxied.invalid/picture.png" alt=""></body></html>`);
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  noProxy(t);
  const through = `http://127.0.0.1:${proxy.address().port}`;
  Object.assign(process.env, { http_proxy: through, https_proxy: through });
  const page = `http://127.0.0.1:${site.address().port}/`;
  let chrome;
  let fonts;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(page) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, page);
    // The font is asked for here, if the page's layout has not asked for it
    // yet, and the answer comes once it has loaded or failed.
    const { result } = await cdp.send("Runtime.evaluate", { expression: "document.fonts.load('16px \"Update Sans\"').catch(() => []).then(() => [...document.fonts].map((font) => font.status).join(' '))", awaitPromise: true, returnByValue: true });
    fonts = result.value;
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    setTimeLimit(120_000);
  }
  assert.deepEqual(proxied, [], "the environment's proxy is asked for nothing");
  assert.equal(fonts, "error", "the page's font was asked for and did not load");
  assert.deepEqual(chrome.proxy.refused, [{ what: "http://easyfontkit-proxied.invalid/picture.png", why: "is on a host whose name could not be looked up", page }]);
});
