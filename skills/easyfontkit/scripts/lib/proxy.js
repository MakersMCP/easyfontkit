"use strict";

// The proxy everything a run's browser asks for goes through: a small HTTP
// proxy of the kit's own on 127.0.0.1, started before the browser, which is
// started with it as its proxy for every address, this machine's own among
// them, but those on the host of Chrome's own reports, with every name
// failing in its own lookup and with its own DNS over HTTPS off (see
// chrome.js launch). So the browser looks no name up and connects nowhere
// itself, unless a Chrome policy names a server of DNS over HTTPS for it at
// 127.0.0.1: whatever asks for an address, a page, a frame, a font, a
// script, the data a page fetches, a WebSocket, a service worker, a
// prefetch or the fetch of a site certificate's issuer, the request comes
// here, and one for the host of Chrome's own reports ends inside the browser
// with nothing sent (see rule.js REPORTS_HOST). It takes plain http
// requests, which the browser sends with the whole address, and CONNECT
// tunnels, which it opens for https and for WebSockets, and nothing else.
// Each is judged by the run's rule (see rule.js ruleFor), which looks each
// name up once a run, and is connected only to an address that rule took for
// it, without asking the DNS again. What the rule refuses gets a 403 and no
// connection, and is kept with its address and why for the kit's notes (see
// chrome.js proxyNotes).
//
// It listens on 127.0.0.1 alone, on a port the system picks, for as long as
// its browser runs. A request it gets that is not one of these, as one
// that names no host, gets a 400.

const fs = require("fs");
const http = require("http");
const crypto = require("crypto");
const { dialFirst } = require("./dial");
const { UNREADABLE } = require("./rule");
const { withoutUser } = require("./signed");

// The tables of this machine's TCP sockets on Linux, each with the uid of
// the user whose socket it is.
const TCP_TABLES = ["/proc/net/tcp", "/proc/net/tcp6"];
// 127.0.0.1 as those tables write an address, in either byte order, also
// mapped into IPv6 (::ffff:127.0.0.1).
const TABLE_LOOPBACK = /^(?:0100007F|7F000001|0000000000000000FFFF00000100007F|00000000000000000000FFFF7F000001):[0-9A-F]{4}$/;

// Whose program a connection to the proxy comes from, on Linux: the uid
// those tables give the socket at its other end, which is on 127.0.0.1 as
// well, as the proxy listens there alone, found by the ports the connection
// had when the proxy took it (see startProxy's hold), as a closed one has
// none. "gone" when the tables could be read and hold no such socket, as
// for a program that has closed it, and null where it cannot be told: on
// another system, or with no table to read.
async function ownerOf(socket) {
  const ports = socket.kitPorts || { remote: socket.remotePort, local: socket.localPort };
  if (process.platform !== "linux" || !ports.remote || !ports.local) return null;
  const hex = (port) => Number(port).toString(16).toUpperCase().padStart(4, "0");
  const [mine, theirs] = [hex(ports.remote), hex(ports.local)];
  let read = false;
  for (const file of TCP_TABLES) {
    let table;
    try {
      table = await fs.promises.readFile(file, "latin1");
    } catch {
      continue;
    }
    read = true;
    for (const line of table.split("\n")) {
      const fields = line.trim().split(/\s+/);
      if (fields.length > 7 && fields[1].endsWith(`:${mine}`) && fields[2].endsWith(`:${theirs}`) && TABLE_LOOPBACK.test(fields[1]) && TABLE_LOOPBACK.test(fields[2])) return Number(fields[7]);
    }
  }
  return read ? "gone" : null;
}

// Whose program a connection to the proxy comes from (see ownerOf). Tests
// put their own owners here.
const wire = { owner: ownerOf };

// The headers that belong to one connection and not to the request or the
// answer it carries, which the proxy does not pass on, with those a
// Connection header names.
const HOP = new Set(["connection", "proxy-connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);

function passedOn(raw) {
  const named = new Set();
  for (let i = 0; i < raw.length; i += 2) {
    if (/^(proxy-)?connection$/i.test(raw[i])) for (const name of String(raw[i + 1]).split(",")) named.add(name.trim().toLowerCase());
  }
  const out = [];
  for (let i = 0; i < raw.length; i += 2) {
    const name = String(raw[i]).toLowerCase();
    if (!HOP.has(name) && !named.has(name)) out.push(raw[i], raw[i + 1]);
  }
  return out;
}

// The largest headers taken, of a request and of an answer: Node's own 16
// KB would refuse a site's large cookies or policies that the browser takes.
const HEADER_MOST = 256 * 1024;

// The headers of a site's answer that are passed on to the browser: those
// passedOn keeps that Node can write, and no Content-Length, as the proxy
// gives each answer its own framing (see answer). A site's answer is read
// the way the browser reads one (insecureHTTPParser), which takes headers
// Node does not write, as one with a control character in its value; such
// a header is left out, where it would end the whole answer.
function answerHeaders(raw) {
  const kept = passedOn(raw);
  const out = [];
  for (let i = 0; i < kept.length; i += 2) {
    if (/^content-length$/i.test(kept[i])) continue;
    try {
      http.validateHeaderName(kept[i]);
      http.validateHeaderValue(kept[i], kept[i + 1]);
    } catch {
      continue;
    }
    out.push(kept[i], kept[i + 1]);
  }
  return out;
}

// A reason phrase Node can write, else none, for which it writes the one it
// knows for the status.
const reasonOf = (text) => (/^[\t\x20-\x7e\x80-\xff]*$/.test(String(text)) ? text : undefined);

// How many refused addresses are kept, and how many failed connections.
const KEEP_REFUSED = 50;
const KEEP_FAILED = 100;

// The address a tunnel to authority is judged as, an https one on its host
// and port, or null for one that names none.
function tunnelUrl(authority) {
  const form = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._~!$&'()*+,;=-]+):(\d{1,5})$/.exec(authority);
  if (!form || Number(form[2]) < 1 || Number(form[2]) > 65535) return null;
  try {
    const url = new URL(`https://${authority}/`);
    const port = url.port || "443";
    return port === String(Number(form[2])) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

// The port of a web address, the scheme's own when it names none.
const portOf = (url) => url.port || (url.protocol === "https:" ? "443" : "80");

// What a request to a web address asks its server for: all that follows the
// host, up to a #. search gives "" for a query with nothing in it, and a site
// that sends / to /? would then be asked for / again, and again.
const pathOf = (url) => url.href.slice(url.href.indexOf("/", url.protocol.length + 2)).split("#")[0];

// A host as a connection names it: an IPv6 address without its brackets.
const plainHost = (url) => url.hostname.replace(/^\[|\]$/g, "");

// Where a failed connection is kept: its host and port.
const keyOf = (url) => `${plainHost(url).toLowerCase()}:${portOf(url)}`;

// How a refused address is kept and told in the kit's notes: a plain http
// request by its whole address, cut at 300 characters, and a tunnel, for
// https and WebSockets, by its host and port, which are all the proxy sees
// of it. A user name and a password in an address go before the cut, which can
// fall before the @ that ends them (see signed.js).
const LONG_ADDRESS = 300;
const askedAs = (url) => (url.protocol === "http:" ? withoutUser(url.href.split("#")[0]).slice(0, LONG_ADDRESS) : `${url.hostname}:${portOf(url)}`);

// The proxy's own name, under .invalid, which no DNS answers: the browser
// is asked for it to show that its requests come here (see chrome.js
// throughProxy). A request for it, or for this machine on the proxy's own
// port, is the proxy's own: answered here, and kept nowhere but as a probe.
const OWN_NAME = "easyfontkit-proxy.invalid";

// Why a request is refused when the browser was started with no rule.
const NO_RULE = "is not opened by a browser the kit gave no rule for the addresses it opens";
// Why one is refused when the rule itself failed.
const NOT_JUDGED = "could not be judged";

// The start of an answer Node.js cannot read, as the browser gets it: text,
// what has come of the answer so far, without the heads of status 1xx before
// its own head, and with Connection: close as the first header of that one,
// or null while more has to come first. By that header the browser asks for
// nothing more on its connection to the proxy: the proxy cannot answer there
// any more, and the browser would wait for it, or take what the site sends
// next for the answer. So the head is read as Chrome reads one: its first
// line starts with http, in any case, at most four bytes in, and ends at the
// first CR or LF, the status is the first number after a space, and a line
// feed right after another, a CR between them or not, ends a head. The comma
// keeps the word whole where the next line starts with a space, which goes on
// with the header before it. An answer with no such first line has no head,
// and the browser closes the connection after it.
function passedStart(text) {
  for (;;) {
    const [, line, rest] = /^[^]{0,4}?(http[^\r\n]*)([\r\n][^]*)$/i.exec(text) || [];
    if (!line) return text.length < 8 || /^[^]{0,4}?http/i.test(text) ? null : text;
    const status = Number((/^[^ ]* +(\d+)/.exec(line) || [])[1]);
    if (!(status >= 100 && status < 200)) return `${line}\r\nConnection: close,${rest}`;
    const end = /\n\r?\n/.exec(rest);
    if (!end) return null;
    text = rest.slice(end.index + end[0].length);
  }
}

// Ends one side of a request as the other was ended: with a reset where the
// other was reset, so the browser tells of it as of a connection of its own
// (net::ERR_CONNECTION_RESET), and else once what is still to be written to
// it has gone. Closed at once, the end of a body was lost now and then, when
// a site closed its connection as it had sent an answer that the browser had
// not read to its end.
function endAs(socket, err) {
  if (socket.destroyed) return;
  if (err && err.code === "ECONNRESET" && err.syscall) socket.resetAndDestroy();
  else socket.end(() => socket.destroy());
}

// Starts the proxy for a run's rule (rule, see rule.js ruleFor; null for a
// browser that is to open no web page) and resolves to it, once it listens:
//   port         the port it listens on, on 127.0.0.1
//   token        a word of its own, which the probes of chrome.js put in
//                their paths: a request for /<token>/<n> that comes to it
//                as a proxy request it answers itself, and keeps n in
//                through
//   accepted     how many connections it has taken
//   reading      the page the kit reads, which the kit sets as it opens one
//   refused      what it refused: { what, why, page }, what as askedAs gives
//                it, each address once a page, the first 50, refusedMore
//                saying that there were more
//   failed       the connections it could not make to addresses the rule
//                took, and those a server reset before it answered:
//                { n, key, code }, the last 100, key being host:port and n
//                counting them from 1, failedCount being the last n
//   close()      stops it and every connection it holds
function startProxy(rule) {
  const token = crypto.randomBytes(12).toString("hex");
  const sockets = new Set();
  const proxy = { port: 0, token, through: new Set(), accepted: 0, reading: "", refused: [], refusedMore: false, failed: [], failedCount: 0, closed: false };
  const hold = (socket) => {
    sockets.add(socket);
    socket.kitPorts = { remote: socket.remotePort, local: socket.localPort };
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (proxy.closed) socket.destroy();
    return socket;
  };
  const route = async (raw) => {
    if (!rule) return { why: NO_RULE, addresses: [] };
    try {
      return await rule.route(raw);
    } catch {
      return { why: NOT_JUDGED, addresses: [] };
    }
  };
  // A request refused, kept for the kit's notes when it came from a program
  // of this user's, as the browser is: any program of this machine can
  // connect to the proxy, as to any port of 127.0.0.1, and what another
  // user's asks is refused as any request is, but not named in the notes as
  // the browser's. Where that cannot be told, as on another system than
  // Linux, it is kept. The table is read before the refusal is answered,
  // while the connection is still there. Each address is kept once a page,
  // the page the kit read as it was refused (reading, "" before the kit
  // opened one), so one the browser asked for by itself before any page does
  // not hide a page's later request for it. Past KEEP_REFUSED, refusedMore
  // says that there were more. One refused once the proxy is closed, as one
  // whose name was still to be looked up then, is not kept: nothing said no
  // to it but the run's end.
  const own = process.getuid ? process.getuid() : null;
  const kept = (what, page) => proxy.refused.some((one) => one.what === what && one.page === page);
  const refuse = async (what, why, socket) => {
    const page = proxy.reading;
    if (proxy.closed || kept(what, page) || (proxy.refusedMore && proxy.refused.length >= KEEP_REFUSED)) return;
    if (own !== null && socket) {
      let owner = null;
      try {
        owner = await wire.owner(socket);
      } catch {
        // Cannot be told.
      }
      if (owner !== null && owner !== own) return;
    }
    if (kept(what, page)) return;
    if (proxy.refused.length < KEEP_REFUSED) proxy.refused.push({ what, why, page });
    else if (!proxy.refused.some((one) => one.what === what && one.page)) proxy.refusedMore = true;
  };
  const failed = (url, err) => {
    proxy.failed.push({ n: ++proxy.failedCount, key: keyOf(url), code: String((err && err.code) || "") });
    if (proxy.failed.length > KEEP_FAILED) proxy.failed.shift();
    if (err) err.kept = true;
  };
  // A connection to url's host and port at one of addresses, the ones the
  // rule took for it (see dial.js): the socket, once connected. Every
  // attempt is held, so close ends those still under way too.
  const connect = (url, addresses, signal = null) => dialFirst(addresses, Number(portOf(url)), { name: plainHost(url), hold, signal });
  // Whether an address is the proxy's own.
  const ownAddress = (url) => url.hostname === OWN_NAME || (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && portOf(url) === String(proxy.port));
  // The probes of chrome.js: /<token>/<n>, answered here.
  const probe = (path) => {
    const n = new RegExp(`^/${token}/(\\d)$`).exec(path);
    if (!n) return false;
    proxy.through.add(Number(n[1]));
    return true;
  };

  // The connections of plain http requests with no body, kept open between
  // requests to the same host and port, as the browser keeps its own: a
  // page of a site under development that loads its modules one request
  // each loads half as fast with a connection of its own for each. Agent
  // keeps them by the host as the request names it, a name or an IP address,
  // and its port, and makes each by connect, so to an address the rule took
  // for that host and held (see hold), which close ends; one idle for 5 s is
  // closed. The request's signal ends the attempts of a browser that gave
  // the request up (answer), and their failure is then not kept.
  const agent = new http.Agent({ keepAlive: true, timeout: 5_000 });
  agent.createConnection = (options, made) => {
    const { url, addresses, signal } = options.kitAsks;
    connect(url, addresses, signal).then(
      (socket) => made(null, socket),
      (err) => {
        if (!signal.aborted) failed(url, err);
        made(err);
      },
    );
  };

  // A plain http request, the whole address in its first line.
  const answer = async (req, res) => {
    res.sendDate = false;
    const target = String(req.url || "");
    // A request with no whole address came to this port as an address of
    // its own, past the proxy, and is answered with nothing.
    if (!/^http:\/\//i.test(target)) return res.writeHead(400, { "content-length": "0", connection: "close" }).end();
    let url;
    try {
      url = new URL(target);
    } catch {
      await refuse(withoutUser(target).slice(0, LONG_ADDRESS), UNREADABLE, req.socket);
      return res.writeHead(403, { "content-length": "0" }).end();
    }
    if (ownAddress(url)) {
      if (probe(url.pathname)) return res.writeHead(200, { "content-type": "text/plain", "content-length": "0" }).end();
      return res.writeHead(404, { "content-length": "0" }).end();
    }
    const { why, addresses } = await route(url.href);
    if (why) {
      await refuse(askedAs(url), why, req.socket);
      return res.writeHead(403, { "content-length": "0" }).end();
    }
    if (req.socket.destroyed) return;
    // The request as the browser sent it, for the address's own host, which
    // the connection already reaches.
    const headers = ["Host", url.host];
    const asked = passedOn(req.rawHeaders);
    for (let i = 0; i < asked.length; i += 2) if (!/^host$/i.test(asked[i])) headers.push(asked[i], asked[i + 1]);
    // A request with a body goes on a connection of its own, which is
    // closed after it: one kept open that the site has closed meanwhile
    // fails it, and its body cannot be sent again.
    const bodiless = req.headers["content-length"] === undefined && req.headers["transfer-encoding"] === undefined;
    // Aborted when the browser gives the request up: the connection under
    // way for it ends, and no failure of it is kept, as for a tunnel.
    const given = new AbortController();
    const options = { method: req.method, path: pathOf(url), headers, setHost: false, maxHeaderSize: HEADER_MOST, insecureHTTPParser: true, host: plainHost(url), port: Number(portOf(url)), kitAsks: { url, addresses, signal: given.signal } };
    let answered = null;
    let gone = false;
    // What the browser's request is under way on: the request to the site, or
    // the connection of asItIs.
    let sent = null;
    // The request once more, on a connection of its own, for an answer that
    // Node.js cannot read or write though the browser may: one with a space
    // before a header's colon, with a line that is no header or with its
    // length given twice. The browser gets the site's bytes as they are and
    // reads them itself, as it does without the proxy (see passedStart). Only
    // for a request that can be made twice.
    const asItIs = async () => {
      sent = null;
      const browser = req.socket;
      let site;
      try {
        site = await connect(url, addresses, given.signal);
      } catch (err) {
        if (!given.signal.aborted) failed(url, err);
        return endAs(browser, null);
      }
      if (gone) return site.destroy();
      sent = site;
      let start = "";
      let passed = false;
      let ending = null;
      const begin = (bytes) => {
        start += bytes.toString("latin1");
        const text = passedStart(start);
        // No head the browser takes is longer.
        if (text === null) return start.length < HEADER_MOST ? undefined : site.destroy();
        passed = true;
        site.removeListener("data", begin);
        browser.write(text, "latin1");
        site.pipe(browser, { end: false });
      };
      site.on("data", begin);
      site.on("error", (err) => (ending = err));
      site.on("close", () => {
        if (ending && !passed) failed(url, ending);
        // What came of a head that was cut short is the browser's to read too.
        else if (!passed && !browser.destroyed) browser.write(start, "latin1");
        endAs(browser, ending);
      });
      const lines = [`${req.method} ${options.path} HTTP/1.1`];
      for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`);
      site.write(`${lines.join("\r\n")}\r\nConnection: close\r\n\r\n`, "latin1");
    };
    const twice = bodiless && /^(?:GET|HEAD)$/.test(req.method);
    // A connection that was kept open can have been closed by the site just
    // as the request went out on it: the request is sent once more, on a
    // connection of its own. A request with no agent connects only through
    // createConnection; agent: false would have Node make one of its own,
    // which looks the name up again.
    const send = (again) => {
      const one = http.request(bodiless && !again ? { ...options, agent } : { ...options, headers: [...headers, "Connection", "close"], createConnection: (opts, made) => agent.createConnection(opts, made) });
      sent = one;
      one.on("response", (answer) => {
        answered = answer;
        try {
          res.writeHead(answer.statusCode, reasonOf(answer.statusMessage), answerHeaders(answer.rawHeaders));
        } catch {
          // A status Node does not write, as one under 100.
          sent = null;
          one.destroy();
          if (twice) return asItIs();
          failed(url, { code: "HPE_INVALID_STATUS" });
          return req.socket.destroy();
        }
        answer.pipe(res);
        // An answer cut short by the site, which Node.js tells as an error
        // of the answer, is cut short for the browser too.
        answer.on("error", () => res.destroy());
      });
      // A server that closes the connection before it answers is told by
      // the browser as an empty answer, as it is without the proxy. One that
      // resets it, a system error, is kept as that and passed on as a reset
      // (endAs), and an answer Node.js cannot read to a request that cannot
      // be made twice is kept too, which the browser is told nothing of (see
      // chrome.js proxyFailure). What a site sends after a whole answer, as
      // the end of a page whose length it counted in characters and not in
      // bytes, is no part of it, and the browser reads none of it either.
      // Node.js tells a request's error once.
      one.on("error", (err) => {
        if (one !== sent || (answered && answered.complete)) return;
        if (answered || gone) return res.destroy();
        if (bodiless && !again && one.reusedSocket && !err.kept) return send(true);
        if (twice && /^HPE_/.test(String(err.code))) return asItIs();
        const made = !err.kept;
        if (made && (err.syscall || /^HPE_/.test(String(err.code)))) failed(url, err);
        endAs(req.socket, made ? err : null);
      });
      if (bodiless) one.end();
      else req.pipe(one);
    };
    send(false);
    // The browser that gives the request up ends its connection too, closed
    // or ended from its side, which the server answers by closing it.
    res.on("close", () => {
      gone = true;
      if (res.writableFinished) return;
      given.abort();
      if (sent) sent.destroy();
    });
  };
  // A CONNECT tunnel to the host and port it names.
  const tunnel = async (req, socket, head) => {
    const authority = String(req.url || "");
    const url = tunnelUrl(authority);
    if (!url) {
      await refuse(authority.slice(0, LONG_ADDRESS), UNREADABLE, socket);
      return socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    }
    if (ownAddress(url)) return socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    // A browser that gives the tunnel up before it is made, as Chrome does
    // as it closes its connections by itself, ends the connection, or its
    // side of it, which the proxy's end keeps open (an http server's
    // connections are half open): no connection is made for it then, the
    // attempts under way end, and none that failed is kept, where it would
    // be told as the page's (chrome.js proxyFailure).
    const given = new AbortController();
    const up = () => given.abort();
    socket.once("end", up);
    socket.once("close", up);
    const letGo = () => {
      socket.removeListener("end", up);
      socket.removeListener("close", up);
    };
    // A tunnel carries https, or a WebSocket, to the host and port it
    // names: it is judged as an https address there.
    const { why, addresses } = await route(url.href);
    if (why) {
      letGo();
      await refuse(askedAs(url), why, socket);
      return socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    }
    let upstream;
    try {
      upstream = await connect(url, addresses, given.signal);
    } catch (err) {
      if (given.signal.aborted) return socket.destroy();
      letGo();
      failed(url, err);
      return socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n");
    }
    letGo();
    if (socket.destroyed) {
      upstream.destroy();
      return socket.destroy();
    }
    // Each end of the tunnel ends as the other did (endAs).
    let ending = null;
    let leaving = null;
    upstream.on("error", (err) => (ending = err));
    socket.on("error", (err) => (leaving = err));
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
    socket.on("close", () => endAs(upstream, leaving));
    upstream.on("close", () => endAs(socket, ending));
  };

  const server = http.createServer({ maxHeaderSize: HEADER_MOST });
  server.on("connection", (socket) => {
    proxy.accepted++;
    hold(socket);
  });
  server.on("clientError", (err, socket) => socket.destroy());
  // What fails on the way ends that connection, and nothing else.
  server.on("request", (req, res) => answer(req, res).catch(() => req.socket.destroy()));
  server.on("connect", (req, socket, head) => tunnel(req, socket, head).catch(() => socket.destroy()));
  // A request that asks for another protocol on its own connection is no
  // request the browser sends a proxy: it sends a WebSocket through a
  // tunnel.
  server.on("upgrade", (req, socket) => socket.end("HTTP/1.1 501 Not Implemented\r\ncontent-length: 0\r\n\r\n"));

  proxy.close = () => {
    if (proxy.closed) return;
    proxy.closed = true;
    if (rule && rule.letGo) rule.letGo();
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      server.on("error", () => {});
      proxy.port = server.address().port;
      resolve(proxy);
    });
  });
}

module.exports = { startProxy, wire, keyOf, askedAs, OWN_NAME };
