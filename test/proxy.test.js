"use strict";

// The kit's own proxy (see lib/proxy.js), which every request the run's
// browser sends goes through, without a browser: what it takes, what it refuses
// and keeps, and that it connects only to the addresses the rule took.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const test = require("node:test");
const { once } = require("node:events");
const { startProxy, wire, OWN_NAME } = require("../skills/easyfontkit/scripts/lib/proxy");
const dialLib = require("../skills/easyfontkit/scripts/lib/dial");

// A rule that takes what take says, at the addresses it gives, and refuses
// the rest as not on the public internet; each address it was asked for is
// kept in asked.
function ruleOf(take) {
  const asked = [];
  return {
    asked,
    route: async (raw) => {
      asked.push(raw);
      const addresses = take(new URL(raw));
      return addresses ? { why: "", addresses } : { why: "is not on the public internet", addresses: [] };
    },
  };
}

// Every connection the proxy makes, kept with the host it is for and the
// address it is made to, none for a host that is an IP address, and made to
// this machine's port that ports names for its host and port, or to the
// port asked: each address the rule took stands for a server of the test's
// own here.
function dialHere(t, ports = {}) {
  const dials = [];
  t.mock.method(dialLib.wire, "dial", (address, port, name) => {
    dials.push({ host: name, port, handed: name === address ? [] : [address] });
    return net.connect({ host: "127.0.0.1", port: ports[`${name}:${port}`] || port });
  });
  return dials;
}

// A request through the proxy, as a browser sends one: the whole address in
// its first line. Resolves to { status, headers, body }.
function viaProxy(proxy, url, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxy.port, method, path: url, headers: { host: new URL(url).host, ...headers }, agent: false, maxHeaderSize: 256 * 1024 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

// The same, its answer as the bytes that came of it until the proxy ended the
// connection, { text, code }, code that of the error that ended it, or "".
function bytesVia(proxy, url, { method = "GET", headers = {}, body = "" } = {}) {
  return new Promise((resolve) => {
    let text = "";
    let code = "";
    const lines = [`${method} ${url} HTTP/1.1`, `Host: ${new URL(url).host}`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)];
    const socket = net.connect(proxy.port, "127.0.0.1", () => socket.write(`${lines.join("\r\n")}\r\n\r\n${body}`));
    socket.on("data", (chunk) => (text += chunk.toString("latin1")));
    socket.on("error", (err) => (code = err.code));
    socket.on("close", () => resolve({ text, code }));
  });
}

// A CONNECT through the proxy: resolves to the proxy's answer's first line
// and the socket, which carries the tunnel once that answer is 200, or to
// no line when the proxy closes the connection with no answer.
function tunnel(proxy, authority) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, "127.0.0.1", () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let head = "";
    const onData = (chunk) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.removeListener("data", onData);
      resolve({ line: head.slice(0, head.indexOf("\r\n")), socket });
    };
    socket.on("data", onData);
    socket.on("close", () => resolve({ line: "", socket }));
    socket.on("error", reject);
  });
}

async function serve(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server.address().port;
}

test("the proxy listens on 127.0.0.1 alone, on a port the system picks, and stops with every connection it holds", async (t) => {
  const proxy = await startProxy(ruleOf(() => ["127.0.0.1"]));
  t.after(() => proxy.close());
  assert.ok(proxy.port > 0);
  const listening = await new Promise((resolve) => {
    const socket = net.connect(proxy.port, "127.0.0.1", () => resolve(socket));
  });
  proxy.close();
  await once(listening, "close");
  await assert.rejects(new Promise((resolve, reject) => net.connect(proxy.port, "127.0.0.1", resolve).on("error", reject)), (err) => err.code === "ECONNREFUSED");
});

test("a plain http request the rule takes is passed on to the address it took, for its own host, without the headers of the proxy's connection", async (t) => {
  let got = null;
  const port = await serve(t, (req, res) => {
    got = { url: req.url, headers: req.rawHeaders };
    res.writeHead(201, { "x-kept": "yes", "set-cookie": ["a=1", "b=2"], connection: "x-hop", "x-hop": "1", "keep-alive": "timeout=9" }).end("answer");
  });
  const rule = ruleOf(() => ["93.184.216.34"]);
  const dials = dialHere(t, { "acme.test:80": port });
  const proxy = await startProxy(rule);
  t.after(() => proxy.close());
  const answer = await viaProxy(proxy, "http://acme.test/a/b?c=1", { headers: { "proxy-connection": "keep-alive", "proxy-authorization": "Basic eDp5", "x-own": "1" } });
  assert.equal(answer.status, 201);
  assert.equal(answer.body, "answer");
  assert.equal(answer.headers["x-kept"], "yes");
  assert.deepEqual(answer.headers["set-cookie"], ["a=1", "b=2"]);
  assert.equal(answer.headers["x-hop"], undefined, "a header the answer's Connection names stays with that connection");
  assert.deepEqual(rule.asked, ["http://acme.test/a/b?c=1"]);
  assert.deepEqual(dials, [{ host: "acme.test", port: 80, handed: ["93.184.216.34"] }]);
  assert.equal(got.url, "/a/b?c=1");
  const sent = Object.fromEntries(got.headers.map((value, i, all) => (i % 2 ? null : [value.toLowerCase(), all[i + 1]])).filter(Boolean));
  assert.equal(sent.host, "acme.test");
  assert.equal(sent["x-own"], "1");
  assert.equal(sent["proxy-connection"], undefined);
  assert.equal(sent["proxy-authorization"], undefined);
  assert.deepEqual(proxy.refused, []);
});

test("a request or a tunnel the rule refuses gets a 403 and no connection, and is kept once with why and the page the kit reads", async (t) => {
  const dials = dialHere(t);
  const proxy = await startProxy(ruleOf(() => null));
  t.after(() => proxy.close());
  proxy.reading = "https://acme.com/";
  assert.equal((await viaProxy(proxy, "http://127.0.0.1:9222/json/list")).status, 403);
  assert.equal((await viaProxy(proxy, "http://127.0.0.1:9222/json/list")).status, 403);
  const { line, socket } = await tunnel(proxy, "10.0.0.5:443");
  socket.destroy();
  assert.equal(line, "HTTP/1.1 403 Forbidden");
  assert.deepEqual(proxy.refused, [
    { what: "http://127.0.0.1:9222/json/list", why: "is not on the public internet", page: "https://acme.com/" },
    { what: "10.0.0.5:443", why: "is not on the public internet", page: "https://acme.com/" },
  ]);
  assert.deepEqual(dials, []);
});

test("a tunnel the rule takes carries its bytes both ways to the address it took, and one it cannot make is a 502, kept by its host and port", async (t) => {
  const echo = net.createServer((socket) => socket.pipe(socket));
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  t.after(() => echo.close());
  const rule = ruleOf((url) => (url.hostname === "closed.test" ? ["93.184.216.35"] : ["2606:4700::1111", "93.184.216.34"]));
  const dials = dialHere(t, { "acme.test:443": echo.address().port, "closed.test:443": 9 });
  const proxy = await startProxy(rule);
  t.after(() => proxy.close());
  const { line, socket } = await tunnel(proxy, "acme.test:443");
  assert.equal(line, "HTTP/1.1 200 Connection Established");
  socket.write("hello");
  const [echoed] = await once(socket, "data");
  assert.equal(echoed.toString(), "hello");
  socket.destroy();
  assert.deepEqual(rule.asked, ["https://acme.test/"]);
  assert.deepEqual(dials, [{ host: "acme.test", port: 443, handed: ["2606:4700::1111"] }], "the first address, which connected at once");
  const closed = await tunnel(proxy, "closed.test:443");
  closed.socket.destroy();
  assert.equal(closed.line, "HTTP/1.1 502 Bad Gateway");
  assert.deepEqual(proxy.failed, [{ n: 1, key: "closed.test:443", code: "ECONNREFUSED" }]);
  assert.equal(proxy.failedCount, 1);
  assert.deepEqual(proxy.refused, []);
});

// A browser can give a tunnel up at any point of it: Chrome closes its
// connections as it builds its certificate verifier anew, and the run then
// asks for its page once more (see chrome.js navigate). The proxy keeps
// nothing of such a tunnel, as nothing failed that the run should hear of:
// not while the rule judges its address, not while the proxy connects, and
// not once it carries bytes. A connection the proxy has not begun for one
// that has gone is not begun at all. Each client closes in both of the
// ways a browser's end can close: with its FIN, and with a reset.
test("a client that closes its end of a tunnel while the rule judges its address, while the proxy connects, or once the tunnel carries bytes, leaves nothing in what the proxy keeps for the run", { timeout: 30_000 }, async (t) => {
  const echo = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  t.after(() => echo.close());
  // The rule takes every address, once the test lets it answer.
  let answer = () => {};
  const asked = [];
  const proxy = await startProxy({
    route: async (raw) => {
      asked.push(raw);
      if (raw.startsWith("https://judged.test")) await new Promise((resolve) => (answer = resolve));
      return { why: "", addresses: ["93.184.216.35"] };
    },
  });
  t.after(() => proxy.close());
  // Where the proxy connects: the echo server, for echo.test; a connection
  // that is made when the test says, for held.test, failing as one to a
  // port where nothing listens; and port 9, where nothing does, for the
  // rest.
  const dials = [];
  const held = [];
  t.mock.method(dialLib.wire, "dial", (address, port, name) => {
    dials.push(name);
    if (name === "held.test") {
      const socket = new net.Socket();
      held.push(socket);
      return socket;
    }
    return net.connect({ host: "127.0.0.1", port: name === "echo.test" ? echo.address().port : 9 });
  });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (done, what) => {
    for (let waited = 0; !done(); waited += 10) {
      if (waited > 5_000) assert.fail(`${what} did not happen in 5 s`);
      await pause(10);
    }
  };
  const ask = (authority) => {
    const client = net.connect(proxy.port, "127.0.0.1", () => client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    client.on("error", () => {});
    return client;
  };
  const close = (client, how) => {
    if (how === "reset") client.resetAndDestroy();
    else client.destroy();
    return once(client, "close");
  };
  for (const how of ["fin", "reset"]) {
    // While the rule judges the address: the proxy then makes no
    // connection.
    const judged = ask(`judged.test:${how === "fin" ? 443 : 8443}`);
    await waitFor(() => asked.length === (how === "fin" ? 1 : 3), "the rule's question");
    await close(judged, how);
    await pause(50);
    answer();
    await pause(100);
    assert.ok(!dials.includes("judged.test"), `a connection for a client that had gone (${how}): ${dials.join(" ")}`);
    // While the proxy connects: the connection fails once the client has
    // gone.
    const connecting = ask("held.test:443");
    await waitFor(() => held.length === (how === "fin" ? 1 : 2), "the proxy's connection");
    await close(connecting, how);
    await pause(50);
    held[held.length - 1].destroy(Object.assign(new Error("connect ECONNREFUSED 93.184.216.35:443"), { code: "ECONNREFUSED", syscall: "connect" }));
    await pause(100);
  }
  // Once the tunnel carries bytes: the start of a TLS hello, then the
  // client is gone.
  for (const how of ["fin", "reset"]) {
    const { line, socket } = await tunnel(proxy, "echo.test:443");
    assert.equal(line, "HTTP/1.1 200 Connection Established");
    socket.on("error", () => {});
    socket.write(Buffer.from([0x16, 0x03, 0x01, 0x02, 0x00, 0x01]));
    await once(socket, "data");
    await close(socket, how);
    await pause(100);
  }
  assert.deepEqual(proxy.failed, []);
  assert.equal(proxy.failedCount, 0);
  assert.deepEqual(proxy.refused, []);
  assert.deepEqual(asked, ["https://judged.test/", "https://held.test/", "https://judged.test:8443/", "https://held.test/", "https://echo.test/", "https://echo.test/"]);
});

// A client that ends its side of a tunnel with its FIN alone, before the
// tunnel is made, gets the proxy's end at once: the proxy kept its side
// open until the run's end, a socket of the run's for each tunnel a browser
// gave up so.
test("a client that sends its FIN alone while the rule judges its address, or while the proxy connects, has the proxy end its side of the tunnel at once, and leaves nothing in what the proxy keeps", { timeout: 30_000 }, async (t) => {
  let answer = () => {};
  const proxy = await startProxy({
    route: async (raw) => {
      if (raw.startsWith("https://judged.test")) await new Promise((resolve) => (answer = resolve));
      return { why: "", addresses: ["93.184.216.35"] };
    },
  });
  t.after(() => proxy.close());
  // A connection that is never made, as to a host that does not answer.
  const dials = [];
  t.mock.method(dialLib.wire, "dial", (address, port, name) => {
    dials.push(name);
    const socket = new net.Socket();
    t.after(() => socket.destroy());
    return socket;
  });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // The client's FIN once the proxy has its request, then what it gets back
  // within 2 s: the proxy's end, and no line of an answer.
  const halfClose = async (authority, then = () => {}) => {
    const client = net.connect({ port: proxy.port, host: "127.0.0.1", allowHalfOpen: true }, () => client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    client.on("error", () => {});
    t.after(() => client.destroy());
    const got = [];
    client.on("data", (data) => got.push(String(data).split("\r\n")[0]));
    const ended = new Promise((resolve) => client.once("end", () => resolve(true)));
    await pause(200);
    client.end();
    then();
    const at = await Promise.race([ended, pause(2_000).then(() => false)]);
    return { ended: at, got };
  };
  assert.deepEqual(await halfClose("judged.test:443", () => setTimeout(() => answer(), 50)), { ended: true, got: [] }, "while the rule judges its address");
  assert.deepEqual(dials, [], "no connection for a client that had gone");
  assert.deepEqual(await halfClose("held.test:443"), { ended: true, got: [] }, "while the proxy connects");
  assert.deepEqual(dials, ["held.test"]);
  assert.deepEqual(proxy.failed, []);
  assert.equal(proxy.failedCount, 0);
  assert.deepEqual(proxy.refused, []);
});

test("an address the rule took that is an IP address is connected to as it is, and a request it cannot make is ended unanswered and kept", async (t) => {
  const port = await serve(t, (req, res) => res.end("ok"));
  const dials = dialHere(t, { "93.184.216.34:80": port, "93.184.216.36:80": 9 });
  const proxy = await startProxy(ruleOf((url) => [url.hostname]));
  t.after(() => proxy.close());
  assert.equal((await viaProxy(proxy, "http://93.184.216.34/")).body, "ok");
  await assert.rejects(viaProxy(proxy, "http://93.184.216.36/"), (err) => err.code === "ECONNRESET" || err.code === "ECONNABORTED" || /socket hang up/.test(err.message));
  assert.deepEqual(dials.map(({ host, port: at, handed }) => [host, at, handed]), [["93.184.216.34", 80, []], ["93.184.216.36", 80, []]]);
  assert.deepEqual(proxy.failed.map(({ key, code }) => [key, code]), [["93.184.216.36:80", "ECONNREFUSED"]]);
});

test("the proxy takes only requests for a whole address and tunnels: one that came to its port as an address of its own gets a 400, a probe too, and its own name and port are answered by it, the probes kept", async (t) => {
  const dials = dialHere(t);
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  for (const at of ["/index.html", `/${proxy.token}/2`]) {
    const direct = await new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: proxy.port, path: at, agent: false }, (res) => resolve(res.statusCode)).on("error", reject));
    assert.equal(direct, 400, at);
  }
  assert.deepEqual([...proxy.through], []);
  assert.equal((await viaProxy(proxy, `http://${OWN_NAME}/${proxy.token}/1`)).status, 200);
  assert.equal((await viaProxy(proxy, `http://[::1]:${proxy.port}/${proxy.token}/4`)).status, 200);
  assert.equal((await viaProxy(proxy, `http://${OWN_NAME}/favicon.ico`)).status, 404);
  assert.equal((await viaProxy(proxy, `http://localhost:${proxy.port}/favicon.ico`)).status, 404);
  const own = await tunnel(proxy, `${OWN_NAME}:443`);
  own.socket.destroy();
  assert.equal(own.line, "HTTP/1.1 403 Forbidden");
  assert.deepEqual([...proxy.through].sort(), [1, 4]);
  // A request in no form a browser sends a proxy, and a tunnel to an
  // address that cannot be read, reach nothing.
  for (const authority of ["acme.test", "acme.test:0", "acme.test:99999", "user@acme.test:443", "acme.test:443/x", "[::1:443", "acme%2etest:443"]) {
    const { line, socket } = await tunnel(proxy, authority);
    socket.destroy();
    assert.equal(line, "HTTP/1.1 403 Forbidden", authority);
  }
  assert.deepEqual(dials, []);
  assert.deepEqual(proxy.refused.map(({ why }) => why), Array(7).fill("is not an address easyfontkit can read"));
});

test("a rule that fails refuses, and a browser started with no rule reaches nothing", async (t) => {
  const dials = dialHere(t);
  const failing = await startProxy({ route: async () => { throw new Error("no answer"); } });
  t.after(() => failing.close());
  assert.equal((await viaProxy(failing, "http://acme.test/")).status, 403);
  assert.deepEqual(failing.refused.map(({ why }) => why), ["could not be judged"]);
  const none = await startProxy(null);
  t.after(() => none.close());
  assert.equal((await viaProxy(none, "http://acme.test/")).status, 403);
  const { line, socket } = await tunnel(none, "acme.test:443");
  socket.destroy();
  assert.equal(line, "HTTP/1.1 403 Forbidden");
  assert.deepEqual(none.refused.map(({ why }) => why), Array(2).fill("is not opened by a browser the kit gave no rule for the addresses it opens"));
  assert.deepEqual(dials, []);
});

test("the proxy keeps 50 refused addresses, each once, and says there were more", async (t) => {
  dialHere(t);
  const proxy = await startProxy(ruleOf(() => null));
  t.after(() => proxy.close());
  for (let i = 0; i < 52; i++) await viaProxy(proxy, `http://10.0.0.${i}/`);
  assert.equal(proxy.refused.length, 50);
  assert.equal(proxy.refusedMore, true);
});

// The proxy keeps an address once a page: a request the browser made by
// itself before the kit opened a page, as Chrome's updater's tunnel to its
// host, does not hide a page's request for the same host and port, which
// the kit's notes then name. An address refused on two pages is named once,
// with the first page that asked for it.
test("a refused address is kept once a page, so the browser's own request for it before any page does not hide the page's from the notes", async (t) => {
  const { proxyNotes } = require("../skills/easyfontkit/scripts/lib/chrome");
  dialHere(t);
  const proxy = await startProxy(ruleOf(() => null));
  t.after(() => proxy.close());
  const refuse = async (authority) => {
    const { line, socket } = await tunnel(proxy, authority);
    socket.destroy();
    assert.equal(line, "HTTP/1.1 403 Forbidden", authority);
  };
  await refuse("10.0.0.1:443");
  proxy.reading = "https://acme.example/";
  await refuse("10.0.0.1:443");
  await refuse("10.0.0.1:443");
  proxy.reading = "https://acme.example/pricing";
  await refuse("10.0.0.1:443");
  assert.deepEqual(proxy.refused.map(({ what, page }) => [what, page]), [
    ["10.0.0.1:443", ""],
    ["10.0.0.1:443", "https://acme.example/"],
    ["10.0.0.1:443", "https://acme.example/pricing"],
  ]);
  assert.deepEqual(proxyNotes(proxy.refused, proxy.refusedMore), ["While easyfontkit read https://acme.example/, the browser asked for 10.0.0.1:443, which is not on the public internet: it was not reached."]);
  // With the list full, a page's refusal of an address the notes name
  // already is no address more; one the notes do not name is.
  for (let i = 2; proxy.refused.length < 50; i++) await refuse(`10.0.0.${i}:443`);
  proxy.reading = "https://acme.example/about";
  await refuse("10.0.0.1:443");
  assert.equal(proxy.refusedMore, false, "an address the notes name already");
  await refuse("10.0.1.1:443");
  assert.equal(proxy.refusedMore, true, "an address the notes do not name");
  assert.equal(proxy.refused.length, 50);
});

// A server of the test's own that reads each request a connection carries,
// up to its blank line, and answers it with what answers gives for its
// number on that connection and its number in all, written as it is.
// Resolves to { port, connections, heard }: heard keeps each request's
// first lines.
async function rawServer(t, answers) {
  const heard = [];
  let all = 0;
  const server = net.createServer((socket) => {
    server.connections++;
    server.open++;
    socket.on("close", () => server.open--);
    let held = "";
    let on = 0;
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      held += chunk.toString("latin1");
      for (let end = held.indexOf("\r\n\r\n"); end !== -1; end = held.indexOf("\r\n\r\n")) {
        heard.push(held.slice(0, end));
        held = held.slice(end + 4);
        answers(socket, ++on, ++all);
      }
    });
  });
  server.connections = 0;
  server.open = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return { port: server.address().port, heard, get connections() { return server.connections; }, get open() { return server.open; } };
}

test("an answer the browser reads though Node's strict reading does not is passed on, framed afresh", async (t) => {
  const shapes = {
    "lines ended by a line feed alone": "HTTP/1.1 200 OK\nContent-Type: text/plain\nContent-Length: 5\n\nhello",
    "a folded header": "HTTP/1.1 200 OK\r\nX-Folded: a\r\n b\r\nContent-Length: 5\r\n\r\nhello",
    "a length and chunks both": "HTTP/1.1 200 OK\r\nContent-Length: 50\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n",
    "a control character in a header": "HTTP/1.1 200 OK\r\nX-Odd: a\u0001b\r\nX-Kept: yes\r\nContent-Length: 5\r\n\r\nhello",
    "a status with no reason": "HTTP/1.1 200\r\nContent-Length: 5\r\n\r\nhello",
    "HTTP/1.0 with no length": "HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\nhello",
  };
  const hostOf = (name) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.test`;
  const ports = {};
  for (const [name, raw] of Object.entries(shapes)) {
    const site = await rawServer(t, (socket) => (raw.startsWith("HTTP/1.0") ? socket.end(raw, "latin1") : socket.write(raw, "latin1")));
    ports[`${hostOf(name)}:80`] = site.port;
  }
  dialHere(t, ports);
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  for (const name of Object.keys(shapes)) {
    const answer = await viaProxy(proxy, `http://${hostOf(name)}/`);
    assert.equal(answer.status, 200, name);
    assert.equal(answer.body, "hello", name);
    assert.equal(answer.headers["content-length"], undefined, `${name}: the proxy frames the answer itself`);
    if (name === "a control character in a header") {
      assert.equal(answer.headers["x-odd"], undefined, "a header Node does not write is left out");
      assert.equal(answer.headers["x-kept"], "yes");
    }
  }
  assert.deepEqual(proxy.failed, []);
});

test("an answer Node.js cannot read is asked for once more and passed on as the site sends it, to end the browser's connection with it, but for a request that cannot be made twice", async (t) => {
  const bad = "Server : old\r\nContent-Length: 5\r\n\r\nhello";
  const closing = "\r\nConnection: close,";
  // What each site sends, the bytes the browser gets for it, and whether the
  // site closes the connection itself. One that is not is closed by the
  // browser, which this client leaves to the test's end.
  const shapes = {
    "a header name with a space": [`HTTP/1.1 200 OK\r\n${bad}`, `HTTP/1.1 200 OK${closing}\r\n${bad}`],
    "bytes of every kind in the body": [`HTTP/1.1 200 OK\r\nServer : old\r\n\r\n\x00\x80\xff\r\n`, `HTTP/1.1 200 OK${closing}\r\nServer : old\r\n\r\n\x00\x80\xff\r\n`],
    "heads of status 1xx before it": [`HTTP/1.1 100 Continue\r\nServer : a\r\n\r\nHTTP/1.1 0103 Hints\nLink: </x>\n\nHTTP/1.1 200 OK\r\n${bad}`, `HTTP/1.1 200 OK${closing}\r\n${bad}`],
    "a status under 100": ["HTTP/1.1 099 Early\r\nContent-Length: 0\r\n\r\n", `HTTP/1.1 099 Early${closing}\r\nContent-Length: 0\r\n\r\n`],
    "junk before it": [`\0\0\0\0http/1.1 200\r\n${bad}`, `http/1.1 200${closing}\r\n${bad}`],
    "no head at all": ["220 mail.test ready\r\n", "220 mail.test ready\r\n"],
    "a head cut short": ["HTTP/1.1 200 OK\r\nServer : old\r\nX", `HTTP/1.1 200 OK${closing}\r\nServer : old\r\nX`],
    "a first line cut short": ["HTTP/x", "HTTP/x"],
  };
  const hostOf = (name) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.test`;
  const ports = {};
  const sites = {};
  for (const [name, [raw]] of Object.entries(shapes)) {
    // The first line in two parts, as a slow site sends it.
    sites[name] = await rawServer(t, (socket) => {
      socket.write(raw.slice(0, 5), "latin1");
      setTimeout(() => socket.end(raw.slice(5), "latin1"), 30);
    });
    ports[`${hostOf(name)}:80`] = sites[name].port;
  }
  // A site that never ends its first line, and one that resets the
  // connection it is asked on again.
  const endless = await rawServer(t, (socket) => socket.write(`HTTP/9${"x".repeat(300 * 1024)}`));
  const resets = await rawServer(t, (socket, on, all) => (all === 1 ? socket.end(`HTTP/1.1 200 OK\r\n${bad}`) : socket.resetAndDestroy()));
  Object.assign(ports, { "endless.test:80": endless.port, "resets.test:80": resets.port });
  dialHere(t, ports);
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  for (const [name, [, want]] of Object.entries(shapes)) {
    assert.deepEqual(await bytesVia(proxy, `http://${hostOf(name)}/a?b`, { headers: { Accept: "text/x", Connection: "keep-alive" } }), { text: want, code: "" }, name);
    const [first, again, ...more] = sites[name].heard;
    assert.match(first, /^GET \/a\?b HTTP\/1\.1\r\nHost: [^\r]+\r\nAccept: text\/x\r\nConnection: keep-alive$/, name);
    assert.equal(again, first.replace("keep-alive", "close"), name);
    assert.deepEqual(more, [], name);
  }
  assert.deepEqual(proxy.failed, []);
  assert.equal((await bytesVia(proxy, "http://endless.test/")).code, "", "a head longer than any the browser takes ends the connection");
  assert.deepEqual(proxy.failed, []);
  const reset = await bytesVia(proxy, "http://resets.test/");
  assert.deepEqual([reset.text, reset.code], ["", "ECONNRESET"]);
  assert.deepEqual(proxy.failed.splice(0).map(({ key, code }) => [key, code]), [["resets.test:80", "ECONNRESET"]]);
  // A form is sent once, whatever the answer.
  const site = sites["a header name with a space"];
  site.heard.length = 0;
  const form = `http://${hostOf("a header name with a space")}/form`;
  assert.deepEqual(await bytesVia(proxy, form, { method: "POST", headers: { "Content-Length": "2" }, body: "hi" }), { text: "", code: "" });
  assert.equal(site.heard.length, 1);
  assert.deepEqual(proxy.failed.splice(0).map(({ key, code }) => [key, code]), [["a-header-name-with-a-space.test:80", "HPE_INVALID_HEADER_TOKEN"]]);
  assert.deepEqual(await bytesVia(proxy, form, { method: "DELETE" }), { text: "", code: "" });
  assert.equal(site.heard.length, 2);
});

test("a browser that gives up an answer that comes as the site sends it ends the site's connection", async (t) => {
  const site = await rawServer(t, (socket) => socket.write("HTTP/1.1 200 OK\r\nServer : old\r\n\r\npart"));
  dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  await new Promise((resolve) => {
    const client = net.connect(proxy.port, "127.0.0.1", () => client.write("GET http://acme.test/ HTTP/1.1\r\nHost: acme.test\r\n\r\n"));
    client.on("data", () => client.destroy());
    client.on("close", resolve);
  });
  for (let waited = 0; site.open && waited < 5_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([site.connections, site.open], [2, 0]);
  assert.deepEqual(proxy.failed, []);
});

test("what a site sends after a whole answer is no part of it: the answer reaches the browser whole", async (t) => {
  const site = await rawServer(t, (socket, on, all) => socket.write(`HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\n${all}: and more`));
  dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  for (let i = 1; i <= 3; i++) assert.equal((await viaProxy(proxy, "http://acme.test/")).body, `${i}: `);
  assert.deepEqual(proxy.failed, []);
});

test("a plain http request asks the site for all that follows its host in the address, an empty query too", async (t) => {
  const site = await rawServer(t, (socket) => socket.write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"));
  dialHere(t, { "acme.test:80": site.port, "acme.test:8080": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  const asked = { "http://acme.test": "/", "http://acme.test?": "/?", "http://acme.test/x?": "/x?", "http://acme.test:8080/x//y?a=/b?": "/x//y?a=/b?", "http://user:pass@acme.test/x?a=http://b/": "/x?a=http://b/", "http://acme.test/%23?%23": "/%23?%23" };
  for (const url of Object.keys(asked)) await bytesVia(proxy, url, { headers: { Connection: "close" } });
  assert.deepEqual(site.heard.map((head) => head.split(" ")[1]), Object.values(asked));
});

test("an answer framed in two ways is framed afresh for the browser, so the next answer on the browser's connection is its own", async (t) => {
  const site = await rawServer(t, (socket, on) => socket.write(`HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n6\r\nanswer\r\n1\r\n${on}\r\n0\r\n\r\n`, "latin1"));
  dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  // One connection to the proxy for both, as the browser keeps one.
  const kept = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => kept.destroy());
  const get = (at) => new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: proxy.port, path: at, headers: { host: new URL(at).host }, agent: kept }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve(body));
    }).on("error", reject);
  });
  assert.equal(await get("http://acme.test/a"), "answer1");
  assert.equal(await get("http://acme.test/b"), "answer2");
});

test("an answer's headers of 40 KB, and a request's, pass the proxy, as the browser takes such headers", async (t) => {
  let cookie = "";
  // A server that takes such a request itself, past Node's own 16 KB.
  const server = http.createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
    cookie = req.headers.cookie || "";
    res.writeHead(200, { "set-cookie": Array.from({ length: 10 }, (_, i) => `c${i}=${"x".repeat(4_000)}`) }).end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const port = server.address().port;
  dialHere(t, { "acme.test:80": port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  const answer = await viaProxy(proxy, "http://acme.test/", { headers: { cookie: `big=${"y".repeat(40_000)}` } });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, "ok");
  assert.equal(answer.headers["set-cookie"].length, 10);
  assert.equal(cookie.length, 40_004);
});

// The browser tells of a site that reset its connection by the reset itself,
// net::ERR_CONNECTION_RESET, and of one that closed it by another.
test("a tunnel whose site resets its connection is reset for the browser, and one whose site ends it is ended", async (t) => {
  for (const [how, wanted] of [["resetAndDestroy", ["ECONNRESET"]], ["end", ["end"]]]) {
    const site = await rawServer(t, (socket) => socket[how]());
    dialHere(t, { "acme.test:443": site.port });
    const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
    t.after(() => proxy.close());
    const { socket } = await tunnel(proxy, "acme.test:443");
    const told = [];
    socket.on("error", (err) => told.push(err.code));
    socket.on("end", () => told.push("end"));
    socket.write("hello, and an empty line\r\n\r\n");
    await new Promise((resolve) => socket.on("close", resolve));
    assert.deepEqual(told, wanted, how);
    t.mock.restoreAll();
  }
});

test("a server that resets the connection before it answers is kept as that, as the browser would tell it", async (t) => {
  const site = await rawServer(t, (socket) => socket.resetAndDestroy());
  dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  await assert.rejects(viaProxy(proxy, "http://acme.test/"), (err) => err.code === "ECONNRESET" || /socket hang up/.test(err.message));
  assert.deepEqual(proxy.failed.map(({ key, code }) => [key, code]), [["acme.test:80", "ECONNRESET"]]);
});

test("requests with no body to one host and port go on one connection the proxy keeps open, one with a body on a connection of its own, and one on a kept connection the site has closed is sent again", async (t) => {
  const site = await rawServer(t, (socket, on, all) => {
    // The fifth request in all is the first on a connection the site has
    // given up: it closes that connection unanswered.
    if (all === 5) return socket.destroy();
    socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${String(all).length}\r\n\r\n${all}`, "latin1");
  });
  const dials = dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  for (let i = 1; i <= 4; i++) assert.equal((await viaProxy(proxy, `http://acme.test/${i}`)).body, String(i));
  assert.equal(site.connections, 1, "four requests on one connection");
  assert.equal((await viaProxy(proxy, "http://acme.test/again")).body, "6", "sent again on a connection of its own");
  assert.equal(site.connections, 2);
  const posted = await viaProxy(proxy, "http://acme.test/form", { method: "POST", headers: { "content-length": "0" } });
  assert.equal(posted.body, "7");
  assert.equal(site.connections, 3, "a request with a body on a connection of its own");
  assert.match(site.heard[site.heard.length - 1], /\r\nConnection: close(\r\n|$)/i);
  assert.ok(dials.every((one) => one.host === "acme.test" && one.port === 80 && one.handed.join() === "93.184.216.34"), JSON.stringify(dials));
  assert.deepEqual(proxy.failed, []);
  // A connection kept open goes with the proxy, once those closed after
  // their request have gone.
  assert.equal((await viaProxy(proxy, "http://acme.test/last")).body, "8");
  const settled = async (count) => {
    for (let waited = 0; site.open !== count && waited < 2_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    return site.open;
  };
  assert.equal(await settled(1), 1);
  proxy.close();
  assert.equal(await settled(0), 0);
});

test("what a program of another user asks of the proxy and is refused is not kept for the notes, and where the owner cannot be told it is", async (t) => {
  const dials = dialHere(t);
  const proxy = await startProxy(ruleOf(() => null));
  t.after(() => proxy.close());
  const own = process.getuid ? process.getuid() : 0;
  let owner = own + 4242;
  t.mock.method(wire, "owner", async () => owner);
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/a-note-of-another-program")).status, 403);
  const other = await tunnel(proxy, "10.0.0.5:9222");
  other.socket.destroy();
  assert.equal(other.line, "HTTP/1.1 403 Forbidden");
  owner = "gone";
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/asked-and-gone")).status, 403);
  assert.deepEqual(proxy.refused, []);
  owner = own;
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/the-browser")).status, 403);
  owner = null;
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/cannot-be-told")).status, 403);
  assert.deepEqual(proxy.refused.map(({ what }) => what), ["http://10.0.0.5/the-browser", "http://10.0.0.5/cannot-be-told"]);
  assert.deepEqual(dials, []);
});

test("the owner of a connection to the proxy is read from the kernel's tables of TCP sockets on Linux: this user's program, and one that has closed its end", { skip: process.platform !== "linux" && "the tables are read on Linux only" }, async (t) => {
  // A rule that takes a moment to refuse, as one that looks a name up does.
  const proxy = await startProxy({ route: async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { why: "is not on the public internet", addresses: [] };
  } });
  t.after(() => proxy.close());
  const read = wire.owner;
  const seen = [];
  t.mock.method(wire, "owner", async (socket) => {
    const owner = await read(socket);
    seen.push(owner);
    return owner;
  });
  // A program of this user's, which waits for the answer.
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/waits")).status, 403);
  assert.deepEqual(seen, [process.getuid()]);
  // A program that sends its request and closes its end at once has gone
  // from the tables by the time the proxy reads them.
  const sent = net.connect(proxy.port, "127.0.0.1", () => {
    sent.write("GET http://10.0.0.5/gone HTTP/1.1\r\nHost: 10.0.0.5\r\n\r\n");
    sent.resetAndDestroy();
  });
  sent.on("error", () => {});
  for (let waited = 0; seen.length < 2 && waited < 3_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(seen, [process.getuid(), "gone"]);
  assert.deepEqual(proxy.refused.map(({ what }) => what), ["http://10.0.0.5/waits"]);
});

test("the owner of a connection is read from the client's own end in the kernel's tables, only on 127.0.0.1, and in the IPv6 table as well", { skip: process.platform !== "linux" && "the tables are read on Linux only" }, async (t) => {
  // A client on port 40000 (9C40) of 127.0.0.1, connected to the proxy on
  // port 8080 (1F90). Each end of a connection is a line of its own, with
  // the uid of the user whose socket it is: the proxy's own end is the
  // kit's, and the client's end another user's. A line with the same two
  // ports on other addresses is no end of that connection.
  const line = (local, remote, uid) => `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 4242 1 0000000000000000 20 4 30 10 -1`;
  const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
  let tables = {};
  t.mock.method(fs.promises, "readFile", async (file) => {
    if (tables[file] === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: "ENOENT" });
    return tables[file];
  });
  const socket = { kitPorts: { remote: 40000, local: 8080 } };
  tables = {
    "/proc/net/tcp": [head, line("0500000A:9C40", "0600000A:1F90", 1003), line("0100007F:1F90", "0100007F:9C40", 1001), line("0100007F:9C40", "0100007F:1F90", 1002)].join("\n"),
  };
  assert.equal(await wire.owner(socket), 1002);
  // The client's end in the IPv6 table, as 127.0.0.1 mapped into IPv6.
  tables = {
    "/proc/net/tcp": [head, line("0100007F:1F90", "0100007F:9C40", 1001)].join("\n"),
    "/proc/net/tcp6": [head, line("0000000000000000FFFF00000100007F:9C40", "0000000000000000FFFF00000100007F:1F90", 1004)].join("\n"),
  };
  assert.equal(await wire.owner(socket), 1004);
  // No such end: gone; no table: cannot be told.
  tables = { "/proc/net/tcp": [head, line("0100007F:1F90", "0100007F:9C40", 1001)].join("\n") };
  assert.equal(await wire.owner(socket), "gone");
  tables = {};
  assert.equal(await wire.owner(socket), null);
});

test("a refusal keeps the page the kit was reading when it came, though the kit moves on to another while the owner is read", async (t) => {
  dialHere(t);
  const proxy = await startProxy(ruleOf(() => null));
  t.after(() => proxy.close());
  const own = process.getuid ? process.getuid() : null;
  proxy.reading = "https://acme.com/";
  t.mock.method(wire, "owner", async () => {
    proxy.reading = "https://acme.com/pricing";
    return own;
  });
  assert.equal((await viaProxy(proxy, "http://10.0.0.5/pixel.png")).status, 403);
  assert.deepEqual(proxy.refused, [{ what: "http://10.0.0.5/pixel.png", why: "is not on the public internet", page: "https://acme.com/" }]);
});

test("a reason phrase Node.js does not write is left out, and a browser that gives up mid-answer ends the site's request", async (t) => {
  let heldClosed = null;
  const site = await rawServer(t, (socket) => {
    const path = site.heard[site.heard.length - 1].split(" ")[1];
    if (path === "/odd-reason") return socket.write("HTTP/1.1 200 O\u0001K\r\nContent-Length: 5\r\n\r\nhello", "latin1");
    // Half of an answer, the rest held back.
    heldClosed = once(socket, "close");
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\npart", "latin1");
  });
  dialHere(t, { "acme.test:80": site.port });
  const proxy = await startProxy(ruleOf(() => ["93.184.216.34"]));
  t.after(() => proxy.close());
  const reason = await viaProxy(proxy, "http://acme.test/odd-reason");
  assert.deepEqual([reason.status, reason.body], [200, "hello"]);
  // The browser takes the start of the answer and gives the request up:
  // the site's connection is ended with it.
  await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: proxy.port, path: "http://acme.test/slow", headers: { host: "acme.test" }, agent: false }, (res) => {
      res.once("data", () => {
        req.destroy();
        resolve();
      });
    });
    req.on("error", () => {});
    req.end();
  });
  assert.ok(heldClosed, "the site was asked for the slow answer");
  assert.equal(await Promise.race([heldClosed.then(() => "ended"), new Promise((resolve) => setTimeout(resolve, 5_000, "still open"))]), "ended");
});
