"use strict";

// What the tests of the kit's proxy share (kit-proxy.test.js and
// kit-check.test.js): the sites they serve, the names that stand for sites on
// the web, a program of this machine nothing may reach, the settings of a
// run, and a stand-in that starts the browser with switches of its own.

const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const dns = require("node:dns");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");
const { once } = require("node:events");
const { findChrome } = require("../skills/easyfontkit/scripts/lib/chrome");
const dialLib = require("../skills/easyfontkit/scripts/lib/dial");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { fixture } = require("./helpers");
const { sleep } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";
const noShell = process.platform === "win32" && "a shell script stands in for the browser";

// Each test starts with the time a run has by default, as a test before it
// can have used that up, and with the settings for the browser and its
// proxy this file started with.
const SETTINGS = ["CHROME_PATH", "MAKERSMCP_REFUSE_ADDRESSES", "STAND_IN_BROWSER", "STAND_IN_RELAY", "STAND_IN_ARGS", "STAND_IN_DROP", "STAND_IN_ANSWERS", "STAND_IN_ASKED", "https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"];
const STARTED_WITH = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
const setEnv = (values) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};
const eachTest = () => {
  setTimeLimit(120_000);
  setEnv(STARTED_WITH);
};

// A page whose text is drawn with a font of the site's own, and `more` in
// its body.
const page = (more = "", head = "") => `<!doctype html><html><head><title>Acme</title><style>@font-face { font-family: "Acme Sans"; src: url("/acme.woff2") format("woff2"); } body { font-family: "Acme Sans", sans-serif; }</style>${head}</head><body><h1>Acme</h1><p>The body text of the page.</p><button>Start</button>${more}</body></html>`;

function folder(t) {
  const parent = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), "efk-proxy-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}

async function listen(t, server, port = 0, host = "127.0.0.1") {
  server.listen(port, host);
  await once(server, "listening");
  t.after(() => {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  });
  return server.address().port;
}

// A site of the test's own: its page at every address but the font's, or
// what answer() writes for a request when it takes it. asked keeps each
// request as its host and path, and connections counts what reached it.
async function serve(t, { more = "", head = "", answer = () => false } = {}) {
  const site = { asked: [], connections: 0 };
  site.server = http.createServer((req, res) => {
    site.asked.push(`${req.headers.host} ${req.url}`);
    if (answer(req, res)) return;
    if (req.url === "/acme.woff2") return void res.writeHead(200, { "content-type": "font/woff2" }).end(fixture("inter-latin-400.woff2"));
    res.writeHead(200, { "content-type": "text/html" }).end(page(more, head));
  });
  site.server.on("connection", () => site.connections++);
  site.port = await listen(t, site.server);
  site.origin = `http://127.0.0.1:${site.port}`;
  return site;
}

// The site's own font is in the kit, so the page was read as it is.
const wholeKit = (kit) => assert.deepEqual(kit.families.flatMap((family) => family.files.map((file) => file.url.replace(/^https?:\/\/[^/]+/, ""))), ["/acme.woff2"]);

// Every connection of a run goes to an address the kit's own lookup judged
// (see lib/dial.js), which the lookups the tests stand in for put on the
// public internet. Here a name under .test stands for a server of the
// test's own on this machine: each connection to one goes to 127.0.0.1, on
// the port at() gives for its name and port, the port asked by default,
// where 9 is one nothing listens on. This machine's own names and an IP
// address are connected to as they are, and any other name reaches nothing.
// Gives each attempt as host:port, with the address it was for.
function dialHere(t, at = () => null) {
  const dials = [];
  t.mock.method(dialLib.wire, "dial", (address, port, name) => {
    dials.push({ to: `${name}:${port}`, address });
    if (net.isIP(name) || /(^|\.)localhost$/i.test(name)) return net.connect({ host: address, port });
    return net.connect({ host: "127.0.0.1", port: /(^|\.)test$/.test(name) ? at(name, port) || port : 9 });
  });
  return Object.assign(dials, { to: () => dials.map((one) => one.to) });
}

// The lookup of names as the test has it: addresses by name, the public
// internet's for a name it does not hold, and null for one found nowhere.
const WEB = "93.184.216.34";
function lookUp(t, names = {}) {
  return t.mock.method(dns.promises, "lookup", async (host) => {
    const found = Object.hasOwn(names, host) ? names[host] : WEB;
    const list = [].concat(typeof found === "function" ? found() : found);
    if (list[0] === null) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: net.isIP(address) }));
  });
}

// A program of this machine that counts each connection to it over TCP, and
// each UDP packet to the same port, as an address the run must not reach.
async function program(t) {
  const counts = { connections: 0, packets: 0 };
  for (let tries = 1; ; tries++) {
    const udp = dgram.createSocket("udp4");
    udp.bind(0, "127.0.0.1");
    await once(udp, "listening");
    const { port } = udp.address();
    const tcp = net.createServer((socket) => {
      counts.connections++;
      socket.on("error", () => {});
      socket.destroy();
    });
    const taken = await new Promise((resolve) => {
      tcp.once("error", resolve);
      tcp.listen(port, "127.0.0.1", () => resolve(null));
    });
    if (taken) {
      udp.close();
      if (taken.code === "EADDRINUSE" && tries < 20) continue;
      throw taken;
    }
    udp.on("message", () => counts.packets++);
    t.after(() => {
      tcp.close();
      udp.close();
    });
    return Object.assign(counts, { port });
  }
}

async function until(has, ms = 20_000) {
  for (const end = Date.now() + ms; !has() && Date.now() < end; ) await sleep(100);
}

const sh = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

// Stands in for the browser between the kit and a real one: it starts the
// browser STAND_IN_BROWSER names with the arguments it got, without those
// that start with one of STAND_IN_DROP and with those of STAND_IN_ARGS, two
// JSON lists, as a program that starts the browser with switches of its own
// can do, and passes the calls on the pipe to it and its answers back.
// STAND_IN_RELAY names, as JSON, the methods whose first answer is passed on
// 16 s after the browser gave it, as on a busy machine.
const RELAY = `"use strict";
const fs = require("fs");
const { spawn } = require("child_process");
const slow = new Set(JSON.parse(process.env.STAND_IN_RELAY || "[]"));
const dropped = JSON.parse(process.env.STAND_IN_DROP || "[]");
const args = [...process.argv.slice(2).filter((arg) => !dropped.some((start) => arg.startsWith(start))), ...JSON.parse(process.env.STAND_IN_ARGS || "[]")];
const browser = spawn(process.env.STAND_IN_BROWSER, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
browser.on("exit", (code) => process.exit(code === null ? 1 : code));
const back = fs.createWriteStream(null, { fd: 4 });
const late = new Set();
const callOf = (msg) => (msg.sessionId || "") + " " + msg.id;
const parts = (stream, take) => {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    const all = (rest + chunk).split("\\0");
    rest = all.pop();
    all.forEach(take);
  });
};
parts(browser.stdio[4], (part) => {
  const msg = JSON.parse(part);
  if (msg.id !== undefined && late.delete(callOf(msg))) setTimeout(() => back.write(part + "\\0"), 16000);
  else back.write(part + "\\0");
});
const asked = fs.createReadStream(null, { fd: 3 });
parts(asked, (part) => {
  const msg = JSON.parse(part);
  if (slow.delete(msg.method)) late.add(callOf(msg));
  browser.stdio[3].write(part + "\\0");
});
asked.on("end", () => browser.stdio[3].end());
`;
function useRelay(dir, args = [], more = {}) {
  const relay = path.join(dir, "relay.js");
  const chrome = path.join(dir, "chrome");
  const real = process.env.STAND_IN_BROWSER || findChrome();
  fs.writeFileSync(relay, RELAY);
  fs.writeFileSync(chrome, `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(relay)} "$@"\n`, { mode: 0o755 });
  setEnv({ CHROME_PATH: chrome, STAND_IN_BROWSER: real, STAND_IN_ARGS: JSON.stringify(args), STAND_IN_DROP: undefined, STAND_IN_RELAY: undefined, ...more });
}

const madeOf = (parent, name = "kit") => ({ dir: path.join(parent, name) });

// The number this system has for an error, by its code, without its sign.
const numberOf = (code) => -[...util.getSystemErrorMap()].find(([, [name]]) => name === code)[0];

module.exports = { noBrowser, noShell, STARTED_WITH, setEnv, eachTest, page, folder, listen, serve, wholeKit, dialHere, WEB, lookUp, program, until, sh, useRelay, madeOf, numberOf };
