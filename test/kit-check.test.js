"use strict";

// The check easyfontkit makes of its browser before it opens a site, that
// the browser sends every request through the kit's proxy and no UDP past it
// (chrome.js throughProxy): with a browser a program starts with switches of
// its own, one that closes its own connections, one that cannot reach the
// proxy or is slow to answer, and a machine that gives the kit no UDP port.

const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const test = require("node:test");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { launch, CLOSED_UNDER } = require("../skills/easyfontkit/scripts/lib/chrome");
const { snapshot, earlierKitIn, sleep } = require("./kit-helpers");
const { noBrowser, noShell, setEnv, eachTest, folder, serve, wholeKit, sh, useRelay, madeOf, numberOf } = require("./proxy-helpers");

test.beforeEach(eachTest);

const RISK = "so no kit was made: a page could have it reach an address easyfontkit does not open. Lift that policy, or point CHROME_PATH at the browser's own program or at another browser.";
const POLICY = "as a Chrome policy (ProxyMode, ProxySettings or ProxyBypassList) or a program that starts it with switches of its own makes it do";
const NOT_THROUGH = `The browser does not send its requests through easyfontkit's proxy, ${POLICY}, ${RISK}`;
const OWN_PAST = `The browser sends its requests for this machine's own addresses past easyfontkit's proxy, ${POLICY}, ${RISK}`;
const UDP_PAST = "The browser's WebRTC sends UDP past easyfontkit's proxy, as a Chrome policy (WebRtcIPHandling) or a program that starts it with switches of its own makes it do, so no kit was made: a page could have it send UDP to an address easyfontkit does not open. Lift that policy, or point CHROME_PATH at the browser's own program or at another browser.";

test("a browser that does not send every request through the kit's proxy, or whose WebRTC sends UDP past it, as one a program starts with switches of its own, is not used, and the site is not opened", { skip: noBrowser || noShell }, async (t) => {
  const site = await serve(t);
  const parent = folder(t);
  const { dir } = madeOf(parent);
  earlierKitIn(dir);
  const before = snapshot(dir);
  for (const [args, message] of [
    [["--no-proxy-server"], NOT_THROUGH],
    [["--proxy-bypass-list=*.example"], OWN_PAST],
    [["--proxy-server=http://127.0.0.1:9"], /^Error: The browser could not connect to the proxy its requests go through \(net::ERR_PROXY_CONNECTION_FAILED\), so no kit was made\. easyfontkit gives it a proxy of its own at 127\.0\.0\.1:\d+: /],
    [["--webrtc-ip-handling-policy=default"], UDP_PAST],
  ]) {
    useRelay(parent, args);
    await assert.rejects(makeFontKit(site.origin, { dir }), typeof message === "string" ? { message } : message, args[0]);
  }
  assert.equal(site.connections, 0, "the site was not opened");
  assert.deepEqual(snapshot(dir), before);
  // WebRTC's switch left out: the profile's own setting holds its UDP to a
  // proxy's, and the site is read.
  useRelay(parent, [], { STAND_IN_DROP: JSON.stringify(["--webrtc-ip-handling-policy"]) });
  wholeKit((await makeFontKit(site.origin, madeOf(parent, "dropped"))).kit);
});

// Stands in for the browser's end of its DevTools pipe: it reads the calls
// on file descriptor 3 and answers on 4. A page it is told to open is asked
// for through the proxy its arguments name, and the call answered once that
// is done. STAND_IN_ANSWERS says what becomes of the Page.navigate calls in
// turn, the last for all after, and of Runtime.evaluate: an error text of
// the browser's, as "net::ERR_CONNECTION_CLOSED", for a page not asked for,
// as when the browser's own connection was closed before it reached the
// proxy; "through:" and the text for one asked for through the proxy and
// then answered with it; "past:" and the text for one asked of the proxy's
// port as an address of its own; "never" for no answer; and udp for what the
// check of the browser's WebRTC meets: a number for a browser that sends a
// datagram to its STUN server after that many ms and has gathered its ways to
// a peer half a second later, "none" for one with no WebRTC, "" for one that
// answers with nothing, and else the words of an error. STAND_IN_ASKED names
// a file the address of each Page.navigate is added to.
const ANSWERER = `"use strict";
const dgram = require("dgram");
const fs = require("fs");
const http = require("http");
const rules = JSON.parse(process.env.STAND_IN_ANSWERS || "{}");
const proxy = new URL(process.argv.find((arg) => arg.startsWith("--proxy-server=")).slice("--proxy-server=".length));
const results = { "Browser.getVersion": { product: "StandIn/1", userAgent: "StandIn/1" }, "Target.createTarget": { targetId: "x" }, "Target.attachToTarget": { sessionId: "s" } };
const out = fs.createWriteStream(null, { fd: 4 });
let navigated = 0;
let rest = "";
new (require("net").Socket)({ fd: 3, readable: true, writable: false }).on("data", (chunk) => {
  const parts = (rest + chunk).split("\\0");
  rest = parts.pop();
  for (const part of parts) {
    const { id, method, sessionId, params } = JSON.parse(part);
    const reply = (result = results[method] || {}) => out.write(JSON.stringify({ id, result, ...(sessionId ? { sessionId } : {}) }) + "\\0", () => method === "Browser.close" && process.exit(0));
    if (method === "Runtime.evaluate") {
      const { udp } = rules;
      if (udp === "") reply({});
      else if (typeof udp === "string" && udp !== "none") reply({ result: { type: "object", subtype: "error" }, exceptionDetails: { text: "Uncaught (in promise)", exception: { description: udp } } });
      else {
        // The check's own code, in a page whose WebRTC is this one.
        if (udp !== "none") {
          globalThis.RTCPeerConnection = class {
            iceGatheringState = "new";
            constructor({ iceServers: [{ urls }] }) { this.port = Number(/^stun:127\\.0\\.0\\.1:(\\d+)$/.exec(urls)[1]); }
            createDataChannel() {}
            async createOffer() { return {}; }
            async setLocalDescription() {
              this.iceGatheringState = "gathering";
              const over = () => { this.iceGatheringState = "complete"; this.onicegatheringstatechange && this.onicegatheringstatechange(); };
              if (udp === undefined) return void setImmediate(over);
              setTimeout(() => {
                const socket = dgram.createSocket("udp4");
                socket.send("stand-in", this.port, "127.0.0.1", () => socket.close());
                setTimeout(over, 500);
              }, udp);
            }
            close() {}
          };
        }
        (0, eval)(params.expression).then((value) => reply({ result: { type: "string", value } }));
      }
      continue;
    }
    if (method !== "Page.navigate") {
      reply();
      continue;
    }
    fs.appendFileSync(process.env.STAND_IN_ASKED, params.url + "\\n");
    out.write(JSON.stringify({ method: "Network.requestWillBeSent", sessionId, params: { requestId: "r", loaderId: "r", type: "Document", frameId: "x", request: { url: params.url } } }) + "\\0");
    const list = rules.navigate || [""];
    const now = list[Math.min(navigated++, list.length - 1)];
    if (now === "never") continue;
    const [, way, errorText] = /^(?:(through|past):)?(.*)$/.exec(now);
    const answer = () => reply({ frameId: "x", loaderId: "l", ...(errorText ? { errorText } : {}) });
    if (errorText && !way) {
      answer();
      continue;
    }
    const page = new URL(params.url);
    const req = http.request({ host: proxy.hostname, port: proxy.port, path: way === "past" ? page.pathname : params.url, headers: { host: page.host }, agent: false }, (res) => {
      res.resume();
      res.on("end", answer);
    });
    req.on("error", answer);
    req.end();
  }
});
`;

test("the kit's check that the browser sends its requests through the kit's proxy asks an address once more when the browser closed that connection itself before the proxy saw it, and nothing else passes or is asked again", { skip: noShell, timeout: 120_000 }, async (t) => {
  const parent = folder(t);
  // A browser started for a run whose Page.navigate calls are answered in
  // turn as navigate says: how the start ended, and the numbers of the
  // check's addresses in the order they were asked. The cases run side by
  // side, each with a stand-in of its own.
  let count = 0;
  const check = async (navigate, udp) => {
    const own = path.join(parent, String(++count));
    fs.mkdirSync(own);
    const asked = path.join(own, "asked.log");
    fs.writeFileSync(path.join(own, "answerer.js"), ANSWERER);
    const chrome = path.join(own, "chrome");
    fs.writeFileSync(chrome, `#!/bin/sh\nSTAND_IN_ANSWERS=${sh(JSON.stringify({ navigate, udp }))} STAND_IN_ASKED=${sh(asked)}\nexport STAND_IN_ANSWERS STAND_IN_ASKED\nexec ${sh(process.execPath)} ${sh(path.join(own, "answerer.js"))} "$@"\n`, { mode: 0o755 });
    setEnv({ CHROME_PATH: chrome });
    let ended = "used";
    try {
      await (await launch({ width: 800, height: 600 })).close();
    } catch (err) {
      ended = err.message;
    }
    return { ended, asks: fs.existsSync(asked) ? fs.readFileSync(asked, "utf8").trim().split("\n").map((url) => Number(url.slice(-1))) : [] };
  };
  // Each of the five errors of such a connection at the first ask of one of
  // the four addresses: that address is asked once more, the proxy sees it,
  // and the browser is used.
  const errors = [...CLOSED_UNDER];
  assert.equal(errors.length, 5);
  for (const [i, errorText] of errors.entries()) {
    const at = (i % 4) + 1;
    assert.deepEqual(await check([...Array(at - 1).fill(""), errorText, ""]), { ended: "used", asks: [1, 2, 3, 4].flatMap((n) => (n === at ? [n, n] : [n])) }, `${errorText} at address ${at}`);
  }
  // A second failure with one of the five ends the run, as the proxy saw
  // nothing, in words that say the browser closed that connection itself.
  const twice = (errorText) => `easyfontkit could not check that the browser sends its requests through easyfontkit's proxy: the browser closed the connection of the check's request twice before the proxy saw it (${errorText}), as Chrome does when it builds its certificate verifier anew or when an address of this machine changes, so no kit was made. Try again.`;
  assert.deepEqual(await check([errors[0], errors[1]]), { ended: twice(errors[1]), asks: [1, 1] });
  assert.deepEqual(await check(["", "", errors[2], errors[3]]), { ended: twice(errors[3]), asks: [1, 2, 3, 3] });
  // One answered otherwise at the second ask is told by that answer, and an
  // address the proxy saw passes whatever the browser answered. No other
  // error is asked again, nor a request that came past the proxy.
  const noProxy = /^The browser could not connect to the proxy its requests go through \(net::ERR_PROXY_CONNECTION_FAILED\), so no kit was made\. easyfontkit gives it a proxy of its own at 127\.0\.0\.1:\d+: /;
  for (const [navigate, ended, asks] of [
    [[errors[0], "net::ERR_NAME_NOT_RESOLVED"], NOT_THROUGH, [1, 1]],
    [["", errors[3], "past:net::ERR_HTTP_RESPONSE_CODE_FAILURE"], OWN_PAST, [1, 2, 2]],
    [[errors[0], "net::ERR_PROXY_CONNECTION_FAILED"], noProxy, [1, 1]],
    [["", "", "", `through:${errors[3]}`], "used", [1, 2, 3, 4]],
    [["", "past:net::ERR_HTTP_RESPONSE_CODE_FAILURE"], OWN_PAST, [1, 2]],
    [["net::ERR_EMPTY_RESPONSE"], NOT_THROUGH, [1]],
    [["", "net::ERR_ABORTED"], OWN_PAST, [1, 2]],
    [["net::ERR_PROXY_CONNECTION_FAILED"], noProxy, [1]],
  ]) {
    const told = await check(navigate);
    if (typeof ended === "string") assert.equal(told.ended, ended, navigate.join(" "));
    else assert.match(told.ended, ended, navigate.join(" "));
    assert.deepEqual(told.asks, asks, navigate.join(" "));
  }
  // A datagram past the proxy ends the run once the four have passed, also
  // one that comes late, from a browser a busy machine holds still: the check
  // waits for as long as the browser looks for its ways to a peer. One that
  // does not carry the check out is not used either, and one with no WebRTC
  // is.
  const odd = (words) => `easyfontkit could not check that the browser's WebRTC sends no UDP past its proxy, as the browser did not carry the check out (${words}), so no kit was made: a page could have such a browser send UDP to an address easyfontkit does not open. Point CHROME_PATH at the browser's own program or at another browser.`;
  assert.deepEqual(await check([""], 0), { ended: UDP_PAST, asks: [1, 2, 3, 4] });
  assert.equal((await check([""], 3_000)).ended, UDP_PAST);
  assert.equal((await check([""], "NotSupportedError: no\n    at page")).ended, odd("NotSupportedError: no"));
  assert.equal((await check([""], "")).ended, odd("no answer"));
  assert.equal((await check([""], "none")).ended, "used");
  // The second ask of the first address waits for the proxy as the first
  // did: a browser whose connection to it gets no answer is told so once
  // the proxy has had no connection for 15 s.
  const deaf = await check([errors[2], "never"]);
  assert.match(deaf.ended, /^The browser could not connect to the proxy its requests go through \(its connection to 127\.0\.0\.1:\d+ got no answer in 15 s\), so no kit was made\. /);
  assert.deepEqual(deaf.asks, [1, 1]);
});

test("a run where the kit cannot listen for UDP on 127.0.0.1, which it checks the browser's WebRTC with, stops before the site is opened, and says why and what to do", { skip: noBrowser }, async (t) => {
  const site = await serve(t);
  let failing = null;
  const { bind } = dgram.Socket.prototype;
  t.mock.method(dgram.Socket.prototype, "bind", function (...args) {
    if (!failing) return bind.apply(this, args);
    process.nextTick(() => this.emit("error", failing));
    return this;
  });
  const start = "No kit was made: easyfontkit could not check that the browser's WebRTC sends no UDP past its proxy, as it could not listen for UDP on 127.0.0.1";
  for (const [code, said] of [
    ["EMFILE", `${start}: this process has as many files open as it may (too many open files). Raise that limit, as ulimit -n does, and run it again.`],
    ["EPERM", `${start}: operation not permitted. Try again.`],
  ]) {
    failing = Object.assign(new Error(`bind ${code} 127.0.0.1`), { code, errno: -numberOf(code), syscall: "bind" });
    await assert.rejects(makeFontKit(site.origin, madeOf(folder(t))), { message: said });
  }
  assert.equal(site.connections, 0, "the site was not opened");
});

// A port of this machine whose connections get no answer, as behind a
// firewall that drops them: a listener whose queue of connections is full,
// held by a process that takes none, so the system drops the next one.
async function noAnswerPort(t) {
  const hold = `const s = require("net").createServer(); s.listen({ port: 0, host: "127.0.0.1", backlog: 1 }, () => { process.stdout.write(s.address().port + "\\n"); setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600000), 50); });`;
  const child = spawn(process.execPath, ["-e", hold], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  const [line] = await once(child.stdout, "data");
  const port = Number(String(line).trim());
  await sleep(300);
  const queued = [];
  t.after(() => queued.forEach((one) => one.destroy()));
  for (let i = 0; i < 4; i++) queued.push(net.connect(port, "127.0.0.1").on("error", () => {}));
  await sleep(300);
  return port;
}

test("a browser whose connection to the kit's proxy gets no answer, as behind a firewall that drops it, ends the run within seconds of its first request, in the words for a proxy it cannot connect to, and one that connects at once but answers the check after more than 15 s is used", { skip: noBrowser || noShell || (process.platform !== "linux" && "a full queue of connections is dropped on Linux") }, async (t) => {
  const site = await serve(t);
  const parent = folder(t);
  useRelay(parent, [`--proxy-server=http://127.0.0.1:${await noAnswerPort(t)}`]);
  const started = Date.now();
  await assert.rejects(makeFontKit(site.origin, { ...madeOf(parent), timeLimit: 90_000 }), /^Error: The browser could not connect to the proxy its requests go through \((net::ERR_TIMED_OUT|its connection to 127\.0\.0\.1:\d+ got no answer in 15 s)\), so no kit was made\. easyfontkit gives it a proxy of its own at 127\.0\.0\.1:\d+: let the browser connect to 127\.0\.0\.1, which a firewall of this machine can keep it from/);
  assert.ok(Date.now() - started < 60_000, `${Date.now() - started} ms`);
  assert.equal(site.connections, 0, "the site was not opened");
  useRelay(parent, [], { STAND_IN_RELAY: JSON.stringify(["Page.navigate"]) });
  const again = Date.now();
  wholeKit((await makeFontKit(site.origin, madeOf(parent))).kit);
  assert.ok(Date.now() - again >= 16_000, `${Date.now() - again} ms: the check's first answer came late`);
});
